import { z } from 'zod'

import { PER_PAGE_LIMIT } from '@/lib/database/constants'
import { isHostedBlueskyActorPublic } from '@/lib/services/bluesky/hostedPublic'
import { loadBlueskyAuthorFeed } from '@/lib/services/bluesky/profiles'
import {
  OptionalOAuthGuard,
  corsErrorResponse
} from '@/lib/services/guards/OAuthGuard'
import { headerHost } from '@/lib/services/guards/headerHost'
import { getMastodonStatuses } from '@/lib/services/mastodon/getMastodonStatus'
import { getRemoteActorStatuses } from '@/lib/services/mastodon/getRemoteActorStatuses'
import { resolveActorIdParam } from '@/lib/services/mastodon/resolveClientId'
import {
  type ProfileStatusSource,
  dropMergedProfileCopies,
  getBlueskyRepliesTabStatusIds,
  getMergedBlueskyActor,
  readProfileStatuses
} from '@/lib/services/profiles/mergedProfile'
import {
  canActorReadStatus,
  resolveActorStatusesAudience
} from '@/lib/services/statusAccess'
import { prepareStatusesForWeb } from '@/lib/services/statuses/prepareWebStatuses'
import { getProfileRepliesTabStatusIds } from '@/lib/services/statuses/repliesTab'
import { TimelineFormat } from '@/lib/services/timelines/const'
import { getTimelineContext } from '@/lib/services/timelines/getTimelineContext'
import {
  decodeCursor,
  resolveStatusCursor
} from '@/lib/services/timelines/request'
import { Scope } from '@/lib/types/database/operations'
import { FollowStatus } from '@/lib/types/domain/follow'
import { type Status, StatusType } from '@/lib/types/domain/status'
import { isBlueskyId, isLocalAccountActor } from '@/lib/utils/blueskyId'
import { clampedLimit } from '@/lib/utils/clampedLimit'
import { cleanJson } from '@/lib/utils/cleanJson'
import { HttpMethod } from '@/lib/utils/http-headers'
import { logger } from '@/lib/utils/logger'
import {
  ERROR_400,
  apiCorsError,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.GET]
const MAX_STATUS_SCAN_BATCHES = 10

export const OPTIONS = defaultOptions(CORS_HEADERS)

interface Params {
  id: string
}

const StatusQueryParams = z.object({
  max_id: z.string().optional(),
  since_id: z.string().optional(),
  min_id: z.string().optional(),
  limit: clampedLimit(40, 20),
  only_media: z
    .enum(['true', 'false', '1', '0'])
    .transform((val) => val === 'true' || val === '1')
    .optional(),
  // Not in Mastodon: only posts with a processed fitness activity.
  only_fitness: z
    .enum(['true', 'false', '1', '0'])
    .transform((val) => val === 'true' || val === '1')
    .optional(),
  exclude_replies: z
    .enum(['true', 'false', '1', '0'])
    .transform((val) => val === 'true' || val === '1')
    .optional(),
  exclude_reblogs: z
    .enum(['true', 'false', '1', '0'])
    .transform((val) => val === 'true' || val === '1')
    .optional(),
  pinned: z
    .enum(['true', 'false', '1', '0'])
    .transform((val) => val === 'true' || val === '1')
    .optional(),
  tagged: z.string().optional(),
  // The web profile pages with this, like the home timeline does with
  // `/api/v1/timelines/:timeline?format=activities_next`: same Mastodon
  // cursor semantics, but the body carries the app's own status shape and the
  // next `max_id` instead of a Link header.
  format: TimelineFormat.optional(),
  // A merged profile's network switch; read only with format=activities_next.
  network: z.enum(['all', 'activitypub', 'bluesky']).optional()
})

export const GET = traceApiRoute(
  'getAccountStatuses',
  OptionalOAuthGuard<Params>(
    [Scope.enum.read, Scope.enum['read:statuses']],
    async (req, context) => {
      const { database, currentActor, params } = context
      const encodedAccountId = (await params).id
      if (!encodedAccountId) return apiCorsError(req, CORS_HEADERS, 400)
      const id = await resolveActorIdParam(database, encodedAccountId)

      const actor = await database.getActorFromId({ id })
      // Bluesky accounts and posts are shown to signed-in viewers only,
      // except an account hosted here while it is active (decision 3).
      if (
        !actor ||
        (!currentActor &&
          isBlueskyId(actor.id) &&
          !(await isHostedBlueskyActorPublic(database, actor.id)))
      ) {
        return apiCorsError(req, CORS_HEADERS, 404)
      }

      const url = new URL(req.url)
      const queryParams = Object.fromEntries(url.searchParams.entries())
      const parsed = StatusQueryParams.safeParse(queryParams)
      if (!parsed.success) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_400,
          responseStatusCode: 400
        })
      }
      const parsedParams = parsed.data
      const isActivitiesNextFormat =
        parsedParams.format === TimelineFormat.enum.activities_next

      const {
        limit,
        max_id: encodedMaxId,
        min_id: encodedMinId,
        since_id: encodedSinceId
      } = parsedParams

      // Clients echo back the ids this endpoint has handed out (a status
      // publicId, or the legacy urlToId-encoded status URL for a row that has
      // none — and for anything a client cached before the flip), so decode
      // the cursors before querying — the database stores raw status URLs and
      // silently ignores an unknown cursor, which would serve the same first
      // page over and over. An undecodable cursor is a deliberate 400, using
      // the same decodeCursor rule as the timeline endpoints; an empty cursor
      // param means "no cursor" there too. A decoded publicId is then resolved
      // to its stored status URL — the SQL layer must never see a raw publicId.
      const decodedMaxId = decodeCursor(encodedMaxId || undefined)
      const decodedMinId = decodeCursor(encodedMinId || undefined)
      const decodedSinceId = decodeCursor(encodedSinceId || undefined)
      if (
        decodedMaxId === null ||
        decodedMinId === null ||
        decodedSinceId === null
      ) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_400,
          responseStatusCode: 400
        })
      }
      const maxId = await resolveStatusCursor(database, decodedMaxId)
      const minId = await resolveStatusCursor(database, decodedMinId)
      const sinceId = await resolveStatusCursor(database, decodedSinceId)
      const isFirstPage = !maxId && !minId && !sinceId

      // For a Bluesky account, load the author's recent posts from the public
      // AppView the way the web profile does (gated on server policy, a linked
      // Bluesky account on the viewer, the shared per-actor rate window, and
      // the budget of the viewer's account), then read the stored page below. Best-effort:
      // a failure or an exhausted budget keeps whatever is already stored.
      if (
        currentActor &&
        isBlueskyId(actor.id) &&
        isFirstPage &&
        parsedParams.pinned !== true &&
        parsedParams.only_fitness !== true
      ) {
        await loadBlueskyAuthorFeed(database, currentActor, actor.id, {
          limit: Math.max(limit, PER_PAGE_LIMIT)
        }).catch((error: unknown) => {
          logger.warn({
            message: 'Failed to load Bluesky author feed',
            actorId: actor.id,
            err: toLoggableError(error)
          })
        })
      }

      const audience = await resolveActorStatusesAudience({
        database,
        targetActor: actor,
        currentActor
      })
      const { isFollower, isOwner } = audience
      const followerStateByActorId = currentActor
        ? new Map<string, boolean>()
        : undefined
      if (currentActor && !isOwner) {
        followerStateByActorId?.set(id, isFollower)
      }

      // A merged profile's network switch, for the web profile only (like
      // the timelines route): Mastodon apps keep the profile and its Bluesky
      // account as two accounts. Without the parameter, or on any other
      // profile, the page is this actor's own statuses as before.
      const network =
        isActivitiesNextFormat && parsedParams.network
          ? parsedParams.network
          : 'activitypub'
      const blueskyActor =
        network === 'activitypub'
          ? null
          : await getMergedBlueskyActor(database, actor.id, currentActor)
      const blueskySource: ProfileStatusSource | null = blueskyActor
        ? {
            actorId: blueskyActor.id,
            audience: await resolveActorStatusesAudience({
              database,
              targetActor: blueskyActor,
              currentActor
            })
          }
        : null
      const ownSource: ProfileStatusSource = { actorId: id, audience }
      const sources = !blueskySource
        ? [ownSource]
        : network === 'bluesky'
          ? [blueskySource]
          : [ownSource, blueskySource]
      if (blueskySource && currentActor) {
        followerStateByActorId?.set(
          blueskySource.actorId,
          blueskySource.audience.isFollower
        )
      }

      const readableStatuses: Status[] = []
      // Signed out, each hosted Bluesky author is checked once per request.
      const hostedBlueskyMemo = new Map<string, Promise<boolean>>()
      let nextMaxId = maxId
      let scannedBatches = 0
      let isExhausted = false

      while (
        readableStatuses.length < limit &&
        scannedBatches < MAX_STATUS_SCAN_BATCHES
      ) {
        scannedBatches += 1

        const statuses = await readProfileStatuses(database, sources, {
          // Only the app's own format carries the viewer's like/bookmark/
          // reaction state on the status itself; the Mastodon serializer
          // looks it up on its own.
          ...(isActivitiesNextFormat
            ? { currentActorId: currentActor?.id }
            : {}),
          maxStatusId: nextMaxId,
          minStatusId: minId || sinceId,
          limit,
          onlyMedia: parsedParams.only_media === true,
          onlyFitness: parsedParams.only_fitness === true,
          excludeReplies: parsedParams.exclude_replies === true,
          excludeReblogs: parsedParams.exclude_reblogs === true,
          tagged: parsedParams.tagged,
          pinned: parsedParams.pinned === true
        })

        if (statuses.length === 0) {
          isExhausted = true
          break
        }

        const originalAuthorIds: string[] = []
        if (currentActor) {
          const seen = new Set<string>()
          for (const status of statuses) {
            if (status.type !== StatusType.enum.Announce) continue

            const { actorId } = status.originalStatus
            if (
              actorId !== currentActor.id &&
              !followerStateByActorId?.has(actorId) &&
              !seen.has(actorId)
            ) {
              seen.add(actorId)
              originalAuthorIds.push(actorId)
            }
          }
        }

        await Promise.all(
          originalAuthorIds.map(async (targetActorId) => {
            if (!currentActor) return
            const originalFollow = await database.getAcceptedOrRequestedFollow({
              actorId: currentActor.id,
              targetActorId
            })
            const originalIsFollower =
              originalFollow?.status === FollowStatus.enum.Accepted
            followerStateByActorId?.set(targetActorId, originalIsFollower)
          })
        )

        const readableBatch = (
          await Promise.all(
            statuses.map(async (status) =>
              (await canActorReadStatus({
                database,
                status,
                currentActor,
                isFollower:
                  status.actorId === blueskySource?.actorId
                    ? blueskySource.audience.isFollower
                    : isFollower,
                followerStateByActorId,
                hostedBlueskyMemo
              }))
                ? status
                : null
            )
          )
        ).filter((status): status is Status => status !== null)

        readableStatuses.push(
          ...(sources.length > 1
            ? await dropMergedProfileCopies({
                database,
                profile: actor,
                audience,
                currentActor,
                statuses: readableBatch,
                scanned: statuses
              })
            : readableBatch)
        )

        if (statuses.length < limit) {
          isExhausted = true
          break
        }
        nextMaxId = statuses[statuses.length - 1].id
      }

      // A remote actor's posts only exist locally once they federate here, so
      // the local store usually can't fill a profile's first page. Fetch the
      // actor's recent public posts live from their outbox instead — display
      // only, nothing is persisted. Gated on an authenticated viewer (like
      // remote lookups) and a first-page request; failures fall back to the
      // locally-stored statuses.
      let liveRemoteStatuses: Status[] = []
      // Internal actors (account-backed users and the headless signer, which
      // always carries a private key) never live-fetch their own outbox; the
      // actor row loaded above already answers this without an
      // extra lookup.
      if (
        currentActor &&
        isFirstPage &&
        readableStatuses.length < limit &&
        parsedParams.pinned !== true &&
        !parsedParams.tagged &&
        // Fitness activities exist only on this server's own posts.
        parsedParams.only_fitness !== true &&
        !isLocalAccountActor(actor) &&
        !actor.privateKey &&
        // A Bluesky account has no outbox: its stored posts are the answer.
        !isBlueskyId(actor.id)
      ) {
        liveRemoteStatuses = await getRemoteActorStatuses({
          database,
          actorId: id,
          currentActor,
          limit,
          excludeReplies: parsedParams.exclude_replies === true,
          excludeReblogs: parsedParams.exclude_reblogs === true,
          onlyMedia: parsedParams.only_media === true
        })
      }
      const servedLiveStatuses = liveRemoteStatuses.length > 0

      // Merge live statuses with the locally-stored ones instead of replacing
      // them — the outbox only exposes public/unlisted posts, so a follower's
      // locally-federated followers-only statuses must survive. On id
      // collisions keep the local copy: it carries viewer interaction state
      // (favourited/bookmarked/own reblog). Every readable local status is
      // kept (the live-fetch gate guarantees there are fewer than `limit` of
      // them) and the newest live statuses top up the remaining slots — a
      // live page carries no pagination links, so a follower-only local post
      // pushed off the page would otherwise become unreachable.
      const localStatusIds = new Set(
        readableStatuses.map((status) => status.id)
      )
      const visibleStatuses = servedLiveStatuses
        ? [
            ...readableStatuses,
            ...liveRemoteStatuses
              .filter((status) => !localStatusIds.has(status.id))
              .slice(0, Math.max(0, limit - readableStatuses.length))
          ].sort((a, b) => b.createdAt - a.createdAt)
        : readableStatuses.slice(0, limit)

      if (isActivitiesNextFormat) {
        // The next cursor is the last status SCANNED, not the last one served,
        // so a page whose tail was unreadable to this viewer is not scanned
        // again. When more readable statuses were found than fit the page, the
        // page ends at its last served status instead. A live remote page has
        // no usable cursor (see the Link header note below).
        const lastServedStatus = visibleStatuses[visibleStatuses.length - 1]
        const nextMaxStatusId = servedLiveStatuses
          ? null
          : readableStatuses.length > limit
            ? lastServedStatus.id
            : isExhausted
              ? null
              : (nextMaxId ?? null)
        // The web profile's tab for each self-thread is decided here, not by
        // the browser from whichever parents it has loaded, so a follow-up
        // never moves tabs when another page arrives. Web payload only: the
        // Mastodon response below is unchanged. Only a local actor's profile
        // has a Replies tab (a remote profile keeps the plain split in the
        // browser), so a remote actor's stored statuses, whose ids, urls and
        // reply targets another server chose, are never walked.
        //
        // The same local profile shows each reply's parent preview, as Home
        // and lists do. `getTimelineContext` keeps only the parents THIS
        // viewer may read (signed out: publicly readable ones), so a profile
        // seen by a stranger never previews a followers-only or direct parent.
        // A remote profile gets no `context`.
        // A merged profile's Bluesky posts are split by their parent alone.
        const blueskyRepliesTabStatusIds = blueskySource
          ? getBlueskyRepliesTabStatusIds(
              blueskySource.actorId,
              visibleStatuses
            )
          : []
        const [repliesTabStatusIds, context] = actor.privateKey
          ? await Promise.all([
              getProfileRepliesTabStatusIds({
                database,
                actorId: id,
                statuses: visibleStatuses,
                audience: {
                  publicOnly: audience.publicOnly,
                  visibleToActorId: audience.visibleToActorId,
                  includeFollowersOnly: audience.includeFollowersOnly,
                  followersAudience: audience.followersAudience
                }
              }).then((ids) => [...ids, ...blueskyRepliesTabStatusIds]),
              getTimelineContext({
                database,
                currentActor,
                statuses: visibleStatuses
              })
            ])
          : [[], null]
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: {
            statuses: prepareStatusesForWeb(visibleStatuses).map((status) =>
              cleanJson(status)
            ),
            nextMaxStatusId,
            repliesTabStatusIds,
            ...(context ? { context: cleanJson(context) } : {})
          }
        })
      }

      const visibleStatusIds = visibleStatuses.map((status) => status.id)
      const pinnedStatusIds =
        currentActor?.id === id && parsedParams.pinned === true
          ? new Set(visibleStatusIds)
          : undefined

      const mastodonStatuses = await getMastodonStatuses(
        database,
        visibleStatuses,
        currentActor?.id,
        pinnedStatusIds ? { pinnedStatusIds } : undefined
      )

      const host = headerHost(req.headers)
      // Percent-encode the id: the router hands it over already decoded, and
      // the resolver accepts a raw http(s) URI as an id form, so interpolating
      // it verbatim emits a Link URL whose path does not route back here.
      const pathBase = `/api/v1/accounts/${encodeURIComponent(encodedAccountId)}/statuses`

      const linkBaseParams = new URLSearchParams()
      linkBaseParams.set('limit', `${limit}`)
      for (const key of [
        'only_media',
        'only_fitness',
        'exclude_replies',
        'exclude_reblogs',
        'pinned',
        'tagged'
      ]) {
        const value = url.searchParams.get(key)
        if (value !== null) linkBaseParams.set(key, value)
      }

      const buildLink = (
        cursorName: 'max_id' | 'min_id',
        cursorValue: string
      ) => {
        const linkParams = new URLSearchParams(linkBaseParams)
        linkParams.set(cursorName, cursorValue)
        return `<https://${host}${pathBase}?${linkParams.toString()}>; rel="${cursorName === 'max_id' ? 'next' : 'prev'}"`
      }

      // Live-fetched statuses carry remote ids the local store can't use as
      // cursors (getActorStatuses ignores unknown max_id/min_id, which would
      // make clients loop over the same page), so a live page is served
      // without pagination links. The local scan was exhausted before the
      // live fetch ran, so no stored statuses hide behind the missing links.
      const includePaginationLinks =
        !servedLiveStatuses && mastodonStatuses.length > 0
      const nextLink = includePaginationLinks
        ? buildLink('max_id', mastodonStatuses[mastodonStatuses.length - 1].id)
        : null

      const prevLink = includePaginationLinks
        ? buildLink('min_id', mastodonStatuses[0].id)
        : null

      const links = [nextLink, prevLink].filter(Boolean).join(', ')

      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: mastodonStatuses,
        additionalHeaders: [
          ...(links.length > 0 ? [['Link', links] as [string, string]] : [])
        ]
      })
    },
    {
      errorResponse: corsErrorResponse(CORS_HEADERS),
      matchMode: 'any'
    }
  ),
  {
    addAttributes: async (_req, context) => {
      const params = await context.params
      return { accountId: params?.id || 'unknown' }
    }
  }
)
