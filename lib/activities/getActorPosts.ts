import { Span } from '@opentelemetry/api'

import { getNote } from '@/lib/activities'
import { compactActivityPub } from '@/lib/activities/jsonld'
import { BaseNote, BaseNoteSchema } from '@/lib/activities/note'
import { toCollectionItems } from '@/lib/activities/orderedCollection'
import { getConfig } from '@/lib/config'
import { Database } from '@/lib/database/types'
import { isPixelfedActor } from '@/lib/services/federation/serverSoftware'
import { detectLanguageFromHtml } from '@/lib/services/language-detection'
import { enrichStatusAttachments } from '@/lib/services/medias/animationMetadata'
import { isPublicOrUnlisted } from '@/lib/services/statusAccess'
import { Actor } from '@/lib/types/activitypub'
import {
  Announce,
  AnnounceAction,
  CreateAction
} from '@/lib/types/activitypub/activities'
import { ActorProfile, Actor as DomainActor } from '@/lib/types/domain/actor'
import {
  Status,
  StatusType,
  fromAnnounce,
  fromNote
} from '@/lib/types/domain/status'
import {
  isSameActivityPubOrigin,
  normalizeActivityPubAnnounce,
  normalizeActivityPubContent
} from '@/lib/utils/activitypub'
import {
  getActorProfileFromPerson,
  isOpaqueActorUsername
} from '@/lib/utils/activitypubActor'
import {
  ACTIVITY_STREAM_PUBLIC,
  ACTIVITY_STREAM_PUBLIC_COMPACT
} from '@/lib/utils/activitystream'
import { logger } from '@/lib/utils/logger'
import { mapWithConcurrency } from '@/lib/utils/mapWithConcurrency'
import { processStatusTextContent } from '@/lib/utils/text/processStatusText'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { withSpan } from '@/lib/utils/trace'
import { isRecord } from '@/lib/utils/typeGuards'

import {
  getActorCollections,
  isFederatedUrlForActor
} from './getActorCollections'
import { getActorPerson } from './getActorPerson'
import { getActorPostsFromAtomFeed } from './getActorPostsFromAtomFeed'
import { getPixelfedPosts } from './getPixelfedPosts'
import {
  MAX_INHERITED_CONTEXT_ENTRIES,
  applyInheritedContext,
  countActivityPubContextEntries
} from './inheritActivityPubContext'

// An outbox page is the remote server's to size. Mastodon serves 20 items; a
// page is never displayed past this, so a longer one is truncated rather than
// compacted (and possibly fetched) item by item.
export const MAX_OUTBOX_PAGE_ITEMS = 40
// Items are compacted and resolved (possibly with a getNote each) this many at
// a time, so one page cannot hold every item's JSON-LD work in memory at once.
const OUTBOX_ITEM_CONCURRENCY = 4

type GetActorPostsFunction = (params: {
  database: Database
  person: Actor
  signingActor?: DomainActor
  pageUrl?: string
}) => Promise<{
  statusesCount: number | null
  statuses: Status[]
  nextPageUrl: string | null
  prevPageUrl: string | null
}>

const getStatusFromNote = async (note: BaseNote, span?: Span) => {
  try {
    const status = fromNote(note)
    // Ephemeral status (not persisted), so content-detected language is
    // computed here rather than read from status_detected_languages.
    status.detectedLanguage =
      (await detectLanguageFromHtml(status.text))?.language ?? null
    status.sanitizedHtml = processStatusTextContent(
      getConfig().host,
      status.text,
      status.tags,
      status.isLocalActor
    )
    return status
  } catch (error) {
    span?.recordException(toLoggableError(error))
    return null
  }
}

export const getActorPosts: GetActorPostsFunction = async ({
  database,
  person,
  signingActor,
  pageUrl
}) =>
  withSpan(
    'activity',
    'getActorPosts',
    {
      actorId: person.id
    },
    async (span) => {
      const actor = await database.getActorFromId({ id: person.id })
      const actorProfileCache = new Map<string, Promise<ActorProfile | null>>()
      const getActorProfile = (actorId: string) => {
        let actorProfile = actorProfileCache.get(actorId)
        if (!actorProfile) {
          actorProfile = (async () => {
            const persistedActor = await database.getActorFromId({
              id: actorId
            })
            if (
              persistedActor &&
              !isOpaqueActorUsername(actorId, persistedActor.username)
            ) {
              return ActorProfile.parse(persistedActor)
            }

            // An author id comes from a remote document (a boosted note's
            // `attributedTo`), so its host must pass policy before the fetch.
            if (!(await isFederatedUrlForActor(actorId, person.id))) {
              return persistedActor ? ActorProfile.parse(persistedActor) : null
            }
            const actorPerson = await getActorPerson({
              actorId,
              signingActor
            })
            if (!actorPerson) {
              return persistedActor ? ActorProfile.parse(persistedActor) : null
            }

            return getActorProfileFromPerson(actorPerson)
          })()
          actorProfileCache.set(actorId, actorProfile)
        }

        return actorProfile
      }

      const value = await getActorCollections({
        person,
        field: 'outbox',
        signingActor,
        pageUrl
      })
      if (!value) {
        return {
          statusesCount: null,
          statuses: [],
          nextPageUrl: null,
          prevPageUrl: null
        }
      }

      const pageContext = value.page?.['@context']
      // Every item inherits a copy of the page context, so an oversized one is
      // refused outright rather than multiplied across the page.
      if (
        countActivityPubContextEntries(pageContext) >
        MAX_INHERITED_CONTEXT_ENTRIES
      ) {
        span.setAttribute('contextTooLarge', true)
        return {
          statusesCount: value.totalItems,
          statuses: [],
          nextPageUrl: null,
          prevPageUrl: null
        }
      }
      const items = toCollectionItems(value.page?.orderedItems).slice(
        0,
        MAX_OUTBOX_PAGE_ITEMS
      )
      const statuses = await mapWithConcurrency(
        items,
        OUTBOX_ITEM_CONCURRENCY,
        async (item) => {
          try {
            // This should be impossible for status api
            if (typeof item === 'string') return null

            const itemToCompact = isRecord(item)
              ? applyInheritedContext(pageContext, item)
              : item

            // Canonicalise the activity (and any embedded object) via JSON-LD
            // compaction before validating, so dialect variations in `type`,
            // recipients and id references collapse to a predictable shape.
            const activity = await compactActivityPub(itemToCompact)

            if (activity.type === AnnounceAction) {
              const announceResult = Announce.safeParse(
                normalizeActivityPubAnnounce(activity)
              )
              if (!announceResult.success) return null

              const announce = announceResult.data
              const localStatus = await database.getStatus({
                statusId: announce.object
              })

              let originalStatus =
                localStatus?.type !== StatusType.enum.Announce
                  ? localStatus
                  : null

              if (originalStatus) {
                const isPublic =
                  originalStatus.to.includes(ACTIVITY_STREAM_PUBLIC) ||
                  originalStatus.cc.includes(ACTIVITY_STREAM_PUBLIC) ||
                  originalStatus.to.includes(ACTIVITY_STREAM_PUBLIC_COMPACT) ||
                  originalStatus.cc.includes(ACTIVITY_STREAM_PUBLIC_COMPACT)
                if (!isPublic) return null
              }

              if (!originalStatus) {
                // The announced object is named by the remote outbox, so it can
                // point at another host. Refuse it before the signed fetch when
                // federation policy does not allow that host.
                if (
                  !(await isFederatedUrlForActor(announce.object, person.id))
                ) {
                  return null
                }
                const note = await getNote({
                  statusId: announce.object,
                  signingActor
                })
                if (
                  !note ||
                  !isSameActivityPubOrigin(announce.object, note.id)
                ) {
                  return null
                }

                const noteResult = BaseNoteSchema.safeParse(
                  normalizeActivityPubContent(note)
                )
                if (!noteResult.success) return null

                originalStatus = await getStatusFromNote(noteResult.data, span)
                if (!originalStatus) return null
                // The note's author must share its origin, or a boost would
                // render a note under a forged author (as dispatch requires).
                if (
                  !isSameActivityPubOrigin(
                    originalStatus.actorId,
                    originalStatus.id
                  )
                ) {
                  return null
                }
                // Fetched with the instance actor's signature, like the Create
                // branch below, so a server that filters by signer can hand
                // back a followers-only or direct original. The stored-original
                // arm above refuses those; this arm must too.
                if (!isPublicOrUnlisted(originalStatus)) return null
              }

              const originalStatusWithActor = {
                ...originalStatus,
                actor: await getActorProfile(originalStatus.actorId)
              }
              const announceStatus = fromAnnounce(
                announce,
                originalStatusWithActor
              )
              if (actor) announceStatus.actor = actor
              return announceStatus
            }

            // Unsupported activity
            if (activity.type !== CreateAction) return null
            // Unsupported Object
            if (!activity.object) return null

            let rawObject: unknown = activity.object
            if (typeof rawObject === 'string') {
              if (!isSameActivityPubOrigin(person.id, rawObject)) {
                return null
              }

              const localStatus = await database.getStatus({
                statusId: rawObject
              })
              if (
                localStatus &&
                localStatus.type !== StatusType.enum.Announce
              ) {
                if (
                  localStatus.actorId === person.id &&
                  isPublicOrUnlisted(localStatus)
                ) {
                  if (actor) localStatus.actor = actor
                  return localStatus
                }
                return null
              }
              const fetchedNote = await getNote({
                statusId: rawObject,
                signingActor
              })
              if (
                !fetchedNote ||
                !isSameActivityPubOrigin(rawObject, fetchedNote.id)
              ) {
                return null
              }
              rawObject = fetchedNote
            }

            if (!rawObject || typeof rawObject !== 'object') return null
            const noteResult = BaseNoteSchema.safeParse(
              normalizeActivityPubContent(rawObject as Record<string, unknown>)
            )
            if (!noteResult.success) return null

            const status = await getStatusFromNote(noteResult.data, span)
            if (!status) return null

            // An inline object's `id` is only the outbox's claim, as its author
            // is: both must be on the actor's origin.
            if (
              (status.actorId !== person.id &&
                !isSameActivityPubOrigin(person.id, status.actorId)) ||
              !isSameActivityPubOrigin(person.id, status.id)
            ) {
              return null
            }

            // The outbox is fetched signed by the instance actor, which may follow
            // this author (follows left by the removed collection ingest), so a server that
            // filters its outbox by signer can hand us followers-only and direct
            // notes. Every caller serves these to some local viewer the remote
            // never authorised, so only public and unlisted notes come back.
            if (!isPublicOrUnlisted(status)) return null

            if (actor) status.actor = actor
            return status
          } catch (error) {
            span.recordException(toLoggableError(error))
            return null
          }
        }
      )

      let validStatuses: Status[] = statuses.filter(
        (item): item is NonNullable<typeof item> => item !== null
      )

      if (validStatuses.length === 0) {
        const isPixelfed = await isPixelfedActor(person)
        if (isPixelfed) {
          try {
            const pixelfedResult = await getPixelfedPosts({
              person,
              pageUrl,
              actor
            })
            if (pixelfedResult && pixelfedResult.statuses.length > 0) {
              return pixelfedResult
            }
          } catch (err) {
            span.recordException(toLoggableError(err))
            logger.warn({
              message:
                'Failed to fetch Pixelfed posts via API, falling back to Atom feed',
              actorId: person.id,
              err: toLoggableError(err)
            })
          }

          if (!pageUrl) {
            validStatuses = await getActorPostsFromAtomFeed({
              person,
              signingActor,
              actor
            })
          }
        }
      }

      if (validStatuses.length > 0) {
        await Promise.all(
          validStatuses.map((s) => {
            if (s.type === StatusType.enum.Note) {
              return enrichStatusAttachments(s)
            }
          })
        )
      }

      return {
        statusesCount: value.totalItems,
        statuses: validStatuses,
        nextPageUrl: value.page?.next ?? null,
        prevPageUrl: value.page?.prev ?? null
      }
    }
  )
