import { z } from 'zod'

import { deleteStatusFromUserInput } from '@/lib/actions/deleteStatus'
import {
  assertEditedMediaPassed,
  updateNoteFromUserInput
} from '@/lib/actions/updateNote'
import { updateNoteVisibilityFromUserInput } from '@/lib/actions/updateNoteVisibility'
import { updatePollFromUserInput } from '@/lib/actions/updatePoll'
import { movedAccountResponse } from '@/lib/services/accounts/movedAccount'
import {
  actionLimitResponse,
  checkPostLimits
} from '@/lib/services/billing/checkActionLimits'
import { blueskyActionFailure } from '@/lib/services/bluesky/actionErrors'
import {
  blueskyInteractionFailure,
  unrepostBlueskyPost
} from '@/lib/services/bluesky/interactions'
import {
  BlueskyNotOwnPostError,
  blueskyStatusDid,
  editOwnBlueskyPost
} from '@/lib/services/bluesky/ownPostEdit'
import { BLUESKY_EDIT_LOCK_PREFIX } from '@/lib/services/bluesky/postEdit'
import { blueskyActorId } from '@/lib/services/bluesky/records'
import {
  BLUESKY_DELETE_BUSY_MESSAGE,
  BLUESKY_EDIT_REFUSED_MESSAGE,
  BLUESKY_REPLY_LOCK_PREFIX,
  BlueskyReplyRateLimitError,
  deleteOwnBlueskyPost
} from '@/lib/services/bluesky/reply'
import {
  type PostContent,
  isCheckedAudience
} from '@/lib/services/contentChecks/checkContent'
import {
  MediaChangedError,
  getAttachmentFiles
} from '@/lib/services/contentChecks/checkMedia'
import {
  CHANGE_NOT_CHECKED,
  type ChangeDecision,
  decideChange,
  getHistoryContent,
  getStatusContent,
  recheckIfNeeded
} from '@/lib/services/contentChecks/existingPosts'
import { getDraftContent } from '@/lib/services/contentChecks/newPosts'
import {
  annotateMastodonStatusesWithFilters,
  getActiveFilters
} from '@/lib/services/filters/applyFilters'
import { deleteEmailMapImage } from '@/lib/services/fitness-files/emailMapImage'
import { getMediaFilePaths } from '@/lib/services/fitness-files/mapAttachments'
import {
  OAuthGuardAnyScope,
  OptionalOAuthGuard
} from '@/lib/services/guards/OAuthGuard'
import {
  MAX_STORED_MEDIA_ATTACHMENTS,
  MIN_POLL_OPTIONS,
  POLL_OPTIONS_CEILING,
  POLL_OPTION_CHARS_CEILING,
  getMaxStatusMediaAttachments
} from '@/lib/services/mastodon/constants'
import { getMastodonStatus } from '@/lib/services/mastodon/getMastodonStatus'
import { resolveStatusIdParam } from '@/lib/services/mastodon/resolveClientId'
import { deleteMediaFile } from '@/lib/services/medias'
import {
  showsEarlierFile,
  withAttachmentMediaMetadata
} from '@/lib/services/medias/attachmentMediaMetadata'
import { MAX_MEDIA_DESCRIPTION_LENGTH } from '@/lib/services/medias/constants'
import { FocusSchema } from '@/lib/services/medias/types'
import { getResolvedServerSettings } from '@/lib/services/serverSettings'
import { canActorReadStatus } from '@/lib/services/statusAccess'
import { validateStatusContentLimits } from '@/lib/services/statuses/contentLimits'
import {
  getAttachmentsFromMediaIds,
  resolveStatusAttachmentMediaIds,
  toCanonicalMediaId,
  withStatusAttachmentFile
} from '@/lib/services/statuses/mediaIds'
import { parseStatusRequestBody } from '@/lib/services/statuses/parseStatusRequestBody'
import { prepareStatusForWeb } from '@/lib/services/statuses/prepareWebStatuses'
import { TimelineFormat } from '@/lib/services/timelines/const'
import { Scope } from '@/lib/types/database/operations'
import { isFitnessAttachment } from '@/lib/types/domain/attachment'
import {
  type StatusNote,
  type StatusPoll,
  StatusType,
  getOriginalStatus,
  isBlueskyStatus
} from '@/lib/types/domain/status'
import { BLUESKY_EDIT_REASONS } from '@/lib/utils/blueskyEditEligibility'
import { cleanJson } from '@/lib/utils/cleanJson'
import { getStatusVisibility } from '@/lib/utils/getVisibility'
import { HttpMethod } from '@/lib/utils/http-headers'
import { logger } from '@/lib/utils/logger'
import {
  ERROR_400,
  ERROR_403,
  ERROR_422,
  ERROR_500,
  apiCorsError,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'
import { widensStatusAudience } from '@/lib/utils/widensStatusAudience'
import { Booleanish } from '@/lib/utils/zodBooleanish'

interface Params {
  id: string
}

const CORS_HEADERS = [
  HttpMethod.enum.OPTIONS,
  HttpMethod.enum.GET,
  HttpMethod.enum.PUT,
  HttpMethod.enum.DELETE
]

export const OPTIONS = defaultOptions(CORS_HEADERS)

export const GET = traceApiRoute(
  'getStatus',
  OptionalOAuthGuard<Params>(
    [Scope.enum.read, Scope.enum['read:statuses']],
    async (req, context) => {
      const { database, currentActor, params } = context
      const encodedStatusId = (await params).id
      if (!encodedStatusId) return apiCorsError(req, CORS_HEADERS, 404)
      const statusId = await resolveStatusIdParam(database, encodedStatusId)

      const status = await database.getStatus({
        statusId,
        currentActorId: currentActor?.id
      })
      if (!status) return apiCorsError(req, CORS_HEADERS, 404)

      const hasAccess = await canActorReadStatus({
        database,
        status,
        currentActor
      })
      if (!hasAccess) return apiCorsError(req, CORS_HEADERS, 404)

      // The web client's own shape, the same domain Status the timelines'
      // `format=activities_next` branch returns, so a feed can replace one
      // card's body in place. An unknown or absent format keeps Mastodon's.
      const format = TimelineFormat.safeParse(
        new URL(req.url).searchParams.get('format')
      )
      if (
        format.success &&
        format.data === TimelineFormat.enum.activities_next
      ) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: { status: cleanJson(prepareStatusForWeb(status)) }
        })
      }

      const mastodonStatus = await getMastodonStatus(
        database,
        status,
        currentActor?.id
      )
      if (!mastodonStatus) return apiCorsError(req, CORS_HEADERS, 404)

      // Mastodon annotates the `filtered` field on single-status reads using
      // the `thread` filter context (the status detail view). Per-account
      // filters are skipped for unauthenticated requests, but instance-wide
      // server filters still apply to anonymous viewers (see getActiveFilters).
      const filterRecords = await getActiveFilters(
        database,
        currentActor?.id,
        'thread'
      )
      const [annotatedStatus] = annotateMastodonStatusesWithFilters(
        [mastodonStatus],
        [status],
        filterRecords
      )

      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: annotatedStatus
      })
    },
    { matchMode: 'any' }
  )
)

// Matches PUT /api/v1/media/:id's update rules: description capped at
// MAX_MEDIA_DESCRIPTION_LENGTH (the same cap the media details dialog and the
// upload path use, so an alt text the dialog accepts can be saved as a status
// edit) with blank/explicit-null normalised to null (clears alt text), focus
// parsed from Mastodon's "x,y" string form. `.optional()` stays
// OUTERMOST on description so an omitted field short-circuits to undefined
// (leave untouched) instead of running the transform and clearing alt text.
const EditMediaAttributeSchema = z.object({
  id: z.coerce.string(),
  description: z
    .string()
    .max(MAX_MEDIA_DESCRIPTION_LENGTH)
    .nullable()
    .transform((value) => (value && value.trim() ? value : null))
    .optional(),
  focus: FocusSchema.optional()
})

// Same bounds as the POST route's PollSchema; expires_in is optional on edit
// (omitted keeps the current expiry, provided rebases it from now — Mastodon
// edit semantics).
const EditPollSchema = z.object({
  options: z
    .array(z.string().trim().min(1).max(POLL_OPTION_CHARS_CEILING))
    .min(MIN_POLL_OPTIONS)
    .max(POLL_OPTIONS_CEILING),
  expires_in: z.coerce.number().int().positive().optional(),
  multiple: Booleanish.optional(),
  hide_totals: Booleanish.optional()
})

const EditNoteSchema = z.object({
  status: z.string().optional(),
  spoiler_text: z.string().nullish(),
  media_ids: z.array(z.coerce.string()).optional(),
  media_attributes: z.array(EditMediaAttributeSchema).optional(),
  poll: EditPollSchema.optional(),
  visibility: z.enum(['public', 'unlisted', 'private', 'direct']).optional(),
  language: z.string().trim().min(1).optional(),
  sensitive: Booleanish.optional()
})

const isFitnessStatusAttachment = (attachment: {
  mediaType: string
  url: string
  name?: string | null
}) =>
  isFitnessAttachment({
    mediaType: attachment.mediaType,
    url: attachment.url,
    name: attachment.name ?? ''
  })

export const PUT = traceApiRoute(
  'updateStatus',
  OAuthGuardAnyScope<Params>(
    [Scope.enum.write, Scope.enum['write:statuses']],
    async (req, context) => {
      const { params } = context
      const encodedStatusId = (await params).id
      if (!encodedStatusId) return apiCorsError(req, CORS_HEADERS, 404)

      const { database, currentActor } = context
      const moved = movedAccountResponse(req, CORS_HEADERS, currentActor)
      if (moved) return moved
      const statusId = await resolveStatusIdParam(database, encodedStatusId)
      try {
        const parsed = EditNoteSchema.safeParse(
          await parseStatusRequestBody(req)
        )
        if (!parsed.success) {
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: ERROR_400,
            responseStatusCode: 400
          })
        }
        const changes = parsed.data

        // Enforce the admin-configured status/poll limits (server settings).
        const serverSettings = await getResolvedServerSettings(database)
        const limitError = validateStatusContentLimits(changes, serverSettings)
        if (limitError) {
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: { error: limitError },
            responseStatusCode: 422
          })
        }

        const mediaAttributes = changes.media_attributes
        const mediaIds =
          changes.media_ids === undefined
            ? undefined
            : [...new Set(changes.media_ids)]
        if (
          mediaIds !== undefined &&
          mediaIds.length > MAX_STORED_MEDIA_ATTACHMENTS
        ) {
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: ERROR_422,
            responseStatusCode: 422
          })
        }
        // Bound media_attributes the same way as media_ids: each entry drives a
        // database.updateMedia write below, so an unbounded array would fan out
        // an unbounded number of writes.
        if (
          mediaAttributes !== undefined &&
          mediaAttributes.length > MAX_STORED_MEDIA_ATTACHMENTS
        ) {
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: ERROR_422,
            responseStatusCode: 422
          })
        }

        let updatedNote

        const shouldUpdateContent =
          changes.status !== undefined ||
          changes.spoiler_text !== undefined ||
          mediaIds !== undefined ||
          mediaAttributes !== undefined ||
          changes.poll !== undefined ||
          changes.sensitive !== undefined ||
          changes.language !== undefined
        const visibility = changes.visibility

        if (!shouldUpdateContent && visibility === undefined) {
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: ERROR_422,
            responseStatusCode: 422
          })
        }

        const checkEditLimits = (status: StatusNote | StatusPoll) =>
          checkPostLimits(database, currentActor, async () => ({
            text: changes.status ?? status.text,
            summary: changes.spoiler_text ?? status.summary,
            visibility: visibility ?? getStatusVisibility(status),
            previous: {
              text: status.text,
              summary: status.summary,
              visibility: getStatusVisibility(status),
              mentionedActorIds: status.tags
                .filter((tag) => tag.type === 'mention')
                .map((tag) => tag.value)
            },
            parent: status.reply
              ? await database.getStatus({ statusId: status.reply })
              : null
          }))

        // The whole post as the change makes it, and not only what changes: a
        // post marked sensitive by an earlier check stays so. What the change
        // takes out is not read, so that a post can be put right.
        const getEditedContent = async (
          status: StatusNote | StatusPoll,
          newMediaIds?: string[]
        ): Promise<PostContent> => {
          const described = new Set(
            resolveStatusAttachmentMediaIds(
              status,
              (mediaAttributes ?? []).flatMap(({ id, description }) =>
                description === undefined ? [] : [id]
              )
            ).map(toCanonicalMediaId)
          )
          const ids = resolveStatusAttachmentMediaIds(
            status,
            newMediaIds ?? getStatusContent(status).mediaIds
          ).map(toCanonicalMediaId)
          const named = ids.filter((id) => !described.has(id))
          const kept = status.attachments.filter(
            ({ mediaId }) =>
              mediaId == null ||
              ids.includes(toCanonicalMediaId(String(mediaId)))
          )
          // More people get to see its earlier versions too.
          const history = isCheckedAudience(getStatusVisibility(status))
            ? null
            : await getHistoryContent(database, currentActor, status.id)
          const { texts } = await getDraftContent(database, currentActor, {
            text: changes.status ?? status.text,
            summary:
              changes.spoiler_text === undefined
                ? status.summary
                : changes.spoiler_text,
            poll: changes.poll ?? null,
            mediaIds: named
          })
          return {
            texts: [
              ...texts,
              ...(mediaAttributes ?? []).map(({ description }) => description),
              ...status.attachments.flatMap(({ mediaId, name }) =>
                mediaId == null ||
                named.includes(toCanonicalMediaId(String(mediaId)))
                  ? [name]
                  : []
              ),
              ...(status.type === StatusType.enum.Poll && !changes.poll
                ? status.choices.map(({ title }) => title)
                : []),
              ...(history?.texts ?? [])
            ],
            mediaIds: ids,
            files: [...getAttachmentFiles(kept), ...(history?.files ?? [])]
          }
        }
        const decideEdit = async (
          status: StatusNote | StatusPoll,
          newMediaIds?: string[]
        ): Promise<ChangeDecision> => {
          const before = getStatusVisibility(status)
          const saysTheSame =
            isCheckedAudience(before) &&
            changes.status === undefined &&
            changes.spoiler_text === undefined &&
            changes.poll === undefined &&
            newMediaIds === undefined &&
            mediaAttributes === undefined &&
            changes.sensitive !== false
          // Marking a post as sensitive, say: a moderator may have let it out
          // against the checks.
          if (saysTheSame) {
            return CHANGE_NOT_CHECKED
          }
          return decideChange(
            database,
            currentActor,
            visibility ?? before,
            () => getEditedContent(status, newMediaIds)
          )
        }
        const refuseEdit = (error: string, status: 422 | 503) =>
          apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: { error },
            responseStatusCode: status
          })

        const existingStatus = await database.getStatus({ statusId })
        if (existingStatus && isBlueskyStatus(existingStatus)) {
          const refused = (error = BLUESKY_EDIT_REFUSED_MESSAGE) =>
            apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data: { error },
              responseStatusCode: 422
            })
          // Only the author's own post, in Bluesky's edit window, and only
          // its text, language and alt text (ownPostEdit.ts).
          // Clients that send their whole form echo the post's own
          // visibility: only a change is refused.
          if (
            (visibility !== undefined &&
              visibility !== getStatusVisibility(existingStatus)) ||
            changes.poll !== undefined
          ) {
            return refused()
          }
          if (existingStatus.type !== StatusType.enum.Announce) {
            const planLimit = await checkEditLimits(existingStatus)
            if (planLimit) {
              return actionLimitResponse(req, CORS_HEADERS, planLimit)
            }
          }
          // The author of a Bluesky post is its account there, never the
          // profile linked to it. Another account's post gets no check here:
          // editOwnBlueskyPost refuses it below.
          const linkedDid = (
            await database.getBlueskyAccount({ actorId: currentActor.id })
          )?.did
          const decision =
            existingStatus.type === StatusType.enum.Announce ||
            !linkedDid ||
            blueskyStatusDid(existingStatus) !== linkedDid
              ? null
              : await decideEdit(existingStatus, mediaIds)
          if (decision && !decision.allowed) {
            return refuseEdit(decision.error, decision.status)
          }
          // An edit there cannot mark the post as sensitive.
          if (
            decision?.sensitive &&
            existingStatus.type !== StatusType.enum.Announce &&
            !existingStatus.sensitive
          ) {
            return refuseEdit(
              'This would have to be marked as sensitive, which an edit on Bluesky cannot do.',
              422
            )
          }
          let edited
          try {
            edited = await editOwnBlueskyPost(
              database,
              currentActor,
              existingStatus,
              {
                text: changes.status,
                language: changes.language,
                spoilerText: changes.spoiler_text ?? undefined,
                sensitive: changes.sensitive,
                mediaIds,
                mediaAttributes
              }
            )
          } catch (error) {
            if (error instanceof BlueskyNotOwnPostError) return refused()
            if (error instanceof BlueskyReplyRateLimitError) {
              return apiResponse({
                req,
                allowedMethods: CORS_HEADERS,
                data: { error: error.message },
                responseStatusCode: error.status
              })
            }
            const failure = blueskyActionFailure(error, {
              lockPrefix: BLUESKY_EDIT_LOCK_PREFIX,
              busy: BLUESKY_EDIT_REASONS.alreadyEdited
            })
            if (failure) {
              return apiResponse({
                req,
                allowedMethods: CORS_HEADERS,
                data: { error: failure.error },
                responseStatusCode: failure.status
              })
            }
            logger.error({
              message: 'Could not edit an own Bluesky post',
              statusId,
              err: toLoggableError(error)
            })
            return apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data: ERROR_500,
              responseStatusCode: 500
            })
          }
          if (decision) {
            await recheckIfNeeded(database, decision, edited, currentActor.id)
          }
          // The post as the edit makes it: stored once Bluesky shows it.
          const mastodonEdited = await getMastodonStatus(
            database,
            edited,
            currentActor.id
          )
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: mastodonEdited ?? ERROR_500,
            responseStatusCode: mastodonEdited ? 200 : 500
          })
        }
        if (
          !existingStatus ||
          (existingStatus.type !== StatusType.enum.Note &&
            existingStatus.type !== StatusType.enum.Poll) ||
          existingStatus.actorId !== currentActor.id
        ) {
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: ERROR_403,
            responseStatusCode: 403
          })
        }

        const planLimit = await checkEditLimits(existingStatus)
        if (planLimit) return actionLimitResponse(req, CORS_HEADERS, planLimit)

        if (existingStatus.type === StatusType.enum.Poll) {
          // Poll statuses carry no media, and visibility editing is only
          // implemented for notes (updateNoteVisibility rejects polls). Only a
          // non-empty media set is a real conflict — many clients send an empty
          // `media_ids: []`/`media_attributes: []` by default on every edit, and
          // rejecting those would break ordinary poll edits.
          if (
            (mediaIds !== undefined && mediaIds.length > 0) ||
            (mediaAttributes !== undefined && mediaAttributes.length > 0) ||
            visibility !== undefined
          ) {
            return apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data: ERROR_422,
              responseStatusCode: 422
            })
          }
          const decision = await decideEdit(existingStatus)
          if (!decision.allowed) {
            return refuseEdit(decision.error, decision.status)
          }
          const updatedPoll = await updatePollFromUserInput({
            statusId,
            currentActor,
            text: changes.status,
            summary: changes.spoiler_text,
            sensitive: decision.sensitive || changes.sensitive,
            language: changes.language,
            ...(changes.poll
              ? {
                  poll: {
                    options: changes.poll.options,
                    expiresIn: changes.poll.expires_in,
                    multiple: changes.poll.multiple,
                    hideTotals: changes.poll.hide_totals
                  }
                }
              : {}),
            status: existingStatus,
            database
          })
          if (!updatedPoll) {
            return apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data: ERROR_403,
              responseStatusCode: 403
            })
          }
          await recheckIfNeeded(database, decision, updatedPoll)
          // Re-read with the viewer so the owner's cross-post state is
          // hydrated (the edit's status was loaded without one).
          const ownerPoll =
            (await database.getStatus({
              statusId: updatedPoll.id,
              withReplies: false,
              currentActorId: currentActor.id
            })) ?? updatedPoll
          const mastodonPollStatus = await getMastodonStatus(
            database,
            ownerPoll,
            currentActor.id
          )
          if (!mastodonPollStatus) {
            return apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data: ERROR_500,
              responseStatusCode: 500
            })
          }
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: mastodonPollStatus
          })
        }

        // Notes cannot gain a poll after the fact (Mastodon's note→poll
        // conversion on edit is not supported here).
        if (changes.poll !== undefined) {
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: ERROR_422,
            responseStatusCode: 422
          })
        }

        // A client can only hand back the ids this status published, and
        // `media_attachments[].id` is the ATTACHMENT row's uuid while every
        // media path addresses the `medias` row id. Resolve both inputs
        // through the status's own attachments so a third-party client's edit
        // reaches the same row the composer's does; an id that is already a
        // media id passes through untouched.
        // Deduped again after resolution, not only on the raw ids above: two
        // ids a client sent for one attachment — the uuid it read off the
        // status and the media id it uploaded with — collapse to one row here.
        // Nothing downstream double-attaches today (a uuid only resolves for
        // media already on this status, so the pair lands in the kept set
        // rather than the inserted one), so this keeps the resolved list
        // well-formed rather than fixing a live duplicate.
        const resolvedMediaIds =
          mediaIds === undefined
            ? undefined
            : [
                ...new Set(
                  resolveStatusAttachmentMediaIds(existingStatus, mediaIds)
                )
              ]

        // A fitness post keeps one slot for its route map, as its create did
        // (getMaxStatusMediaAttachments): processFitnessFileJob attaches the
        // map after the create, and a retry or a map regeneration can attach
        // one later still, so filling that slot here would leave the status
        // one over MAX_STORED_MEDIA_ATTACHMENTS. A map the edit keeps is not
        // counted. It is recognised by its fitness file's mapImagePath, the
        // file the map was stored at, among the files of the media sent: the
        // media's live file, or, once the photo editor has re-rendered it,
        // one its edits keep (the uploaded original stays in the original
        // slot, and a revert makes it the live file again), read by
        // getMediaFilePaths, which the map jobs share. Not by the name, which
        // an edit does not preserve, nor by the attachment's url, which
        // "Update posts" moves to the render. Every id sent counts: a second
        // spelling of a media new to the status becomes a row of its own, and
        // for media the post already shows the count only errs on the safe
        // side. Checked before any media row is written, so a refused edit
        // changes nothing.
        if (resolvedMediaIds !== undefined && existingStatus.fitness) {
          const routeMapPaths = new Set(
            (await database.getFitnessFilesByStatus({ statusId }))
              .map((fitnessFile) => fitnessFile.mapImagePath)
              .filter((path): path is string => Boolean(path))
          )
          let sentRouteMaps = 0
          if (routeMapPaths.size > 0) {
            const sentMedia = await getMediaFilePaths({
              database,
              accountId: currentActor.account?.id,
              mediaIds: resolvedMediaIds.map(String)
            })
            const sentFilePaths = new Set(
              [...sentMedia.values()].flatMap((paths) => [...paths])
            )
            sentRouteMaps = [...routeMapPaths].filter((path) =>
              sentFilePaths.has(path)
            ).length
          }
          if (
            resolvedMediaIds.length - sentRouteMaps >
            getMaxStatusMediaAttachments(true)
          ) {
            return apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data: ERROR_422,
              responseStatusCode: 422
            })
          }
        }

        const decision = await decideEdit(
          existingStatus,
          resolvedMediaIds?.map(String)
        )
        if (!decision.allowed) {
          return refuseEdit(decision.error, decision.status)
        }
        // Showing the post to more people can take marking it as sensitive.
        const updatesContent =
          shouldUpdateContent ||
          (decision.sensitive && !existingStatus.sensitive)

        // Apply per-attachment metadata edits (Mastodon media_attributes[])
        // before resolving attachments so the refreshed description/focus flow
        // into the status's attachment rows below. Reuses the same updateMedia
        // path as PUT /api/v1/media/:id, including its owner check.
        // The media rows whose alt text this request sets, by media row id.
        const describedMediaIds = new Set<string>()
        // Focal points set on a photo the post still shows on an earlier file
        // (edited "Gallery only"), by media row id. The client measured the
        // point on the post's image, so it goes onto the post's attachment row
        // (the snapshot of that file) and not onto the media row, whose file
        // is the render.
        const earlierFileFocus = new Map<string, { x: number; y: number }>()
        if (mediaAttributes !== undefined && mediaAttributes.length > 0) {
          const account = currentActor.account
          if (!account) {
            return apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data: ERROR_422,
              responseStatusCode: 422
            })
          }
          const resolvedAttributeIds = resolveStatusAttachmentMediaIds(
            existingStatus,
            mediaAttributes.map((attribute) => attribute.id)
          )
          const focusedMediaIds = mediaAttributes.flatMap((attribute, index) =>
            attribute.focus !== undefined
              ? [String(resolvedAttributeIds[index])]
              : []
          )
          const focusedMedias =
            focusedMediaIds.length > 0
              ? await database.getMediaByIdsForAccount({
                  mediaIds: focusedMediaIds,
                  accountId: account.id
                })
              : []
          for (const [index, attribute] of mediaAttributes.entries()) {
            // Canonical (so "007" and "7" are one media), as the attachment
            // ids compared against below are.
            const mediaId = toCanonicalMediaId(
              String(resolvedAttributeIds[index])
            )
            if (attribute.description !== undefined) {
              describedMediaIds.add(mediaId)
            }
            const media = focusedMedias.find(
              (item) => String(item.id) === mediaId
            )
            const shown = existingStatus.attachments.find(
              (item) =>
                item.mediaId != null &&
                toCanonicalMediaId(String(item.mediaId)) === mediaId
            )
            const focusOnEarlierFile =
              attribute.focus !== undefined &&
              media !== undefined &&
              shown !== undefined &&
              media.actorId === currentActor.id &&
              showsEarlierFile(shown.url, media)
            if (focusOnEarlierFile && attribute.focus) {
              earlierFileFocus.set(mediaId, attribute.focus)
            }
            // Without a description or a focus to write, this still checks
            // that the actor owns the media.
            const updatedMedia = await database.updateMedia({
              mediaId: resolvedAttributeIds[index],
              accountId: account.id,
              actorId: currentActor.id,
              ...(attribute.description !== undefined
                ? { description: attribute.description }
                : {}),
              ...(attribute.focus !== undefined && !focusOnEarlierFile
                ? { focus: attribute.focus }
                : {})
            })
            if (!updatedMedia) {
              return apiResponse({
                req,
                allowedMethods: CORS_HEADERS,
                data: ERROR_422,
                responseStatusCode: 422
              })
            }
          }
        }

        // media_attributes without media_ids re-resolves the status's current
        // media set so the updated metadata is copied onto the attachment rows.
        const attachmentMediaIds =
          resolvedMediaIds ??
          (mediaAttributes !== undefined && mediaAttributes.length > 0
            ? existingStatus.attachments
                .filter(
                  (attachment) =>
                    !isFitnessStatusAttachment(attachment) &&
                    attachment.mediaId !== null &&
                    attachment.mediaId !== undefined
                )
                .map((attachment) => String(attachment.mediaId))
            : undefined)
        const resolvedAttachments =
          attachmentMediaIds === undefined
            ? undefined
            : await getAttachmentsFromMediaIds(
                database,
                currentActor,
                attachmentMediaIds
              )
        // The media set is re-read from the media rows to check them, but each
        // photo the post already shows keeps the file the post shows for it
        // (`withStatusAttachmentFile`): the media row's file is the live one,
        // and a photo edited "Gallery only" must not reach the post through an
        // edit of the post, whether an alt-text or focal-point edit, a text
        // edit from a Mastodon client (which resends `media_ids`) or the
        // composer adding, removing or reordering photos. Only a photo new to
        // the post takes the live file.
        //
        // When only `media_attributes` came, the alt text is not always what
        // the post publishes either (the composer stores the alt text on the
        // attachment, and a details save can run ahead of a post edit that
        // was cancelled), so only the photos this request describes take
        // their alt text from the row; every other photo keeps the post's.
        // The route map keeps its alt text by that rule on the media_ids path
        // too: its media row usually has no description, so a client resending
        // media_ids would otherwise rename it to ''.
        const attachments =
          resolvedAttachments === undefined || resolvedAttachments === null
            ? resolvedAttachments
            : resolvedAttachments.map((attachment) => {
                const attachmentMediaId = toCanonicalMediaId(attachment.id)
                const existing = existingStatus.attachments.find(
                  (candidate) =>
                    candidate.mediaId != null &&
                    toCanonicalMediaId(String(candidate.mediaId)) ===
                      attachmentMediaId
                )
                if (!existing) return attachment
                const kept = withStatusAttachmentFile(attachment, existing)
                if (resolvedMediaIds !== undefined && !existing.isRouteMap) {
                  return kept
                }
                const { name: rowName, ...rest } = kept
                const name = describedMediaIds.has(attachmentMediaId)
                  ? rowName
                  : existing.name || undefined
                return { ...rest, ...(name ? { name } : {}) }
              })
        if (attachments === null) {
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: ERROR_422,
            responseStatusCode: 422
          })
        }
        const changesTextOrMedia =
          changes.status !== undefined || attachmentMediaIds !== undefined
        if (changesTextOrMedia) {
          const effectiveText =
            changes.status === undefined ? existingStatus.text : changes.status
          const effectiveAttachments = (
            attachments === undefined
              ? existingStatus.attachments
              : [
                  ...attachments,
                  ...existingStatus.attachments.filter(
                    (attachment) =>
                      (attachment.mediaId === null ||
                        attachment.mediaId === undefined) &&
                      !isFitnessStatusAttachment(attachment)
                  )
                ]
          ).filter((attachment) => !isFitnessStatusAttachment(attachment))

          if (
            effectiveText.trim().length === 0 &&
            effectiveAttachments.length === 0
          ) {
            return apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data: ERROR_422,
              responseStatusCode: 422
            })
          }
        }

        const requiresPassedMedia = decision.checked && !decision.recheck
        const refuseChangedMedia = (error: unknown) => {
          if (error instanceof MediaChangedError) {
            return refuseEdit(error.message, 422)
          }
          throw error
        }
        // Before anybody new can see the post: its present content may be for
        // fewer people, and nobody looked at it.
        if (visibility !== undefined && requiresPassedMedia && attachments) {
          const refused = await withAttachmentMediaMetadata({
            database,
            currentActor,
            attachments,
            existingAttachments: existingStatus.attachments
          })
            .then((resolved) =>
              assertEditedMediaPassed(database, existingStatus, resolved, {
                sensitive: decision.sensitive || changes.sensitive
              })
            )
            .catch(refuseChangedMedia)
          if (refused) return refused
        }
        if (visibility !== undefined) {
          updatedNote = await updateNoteVisibilityFromUserInput({
            statusId,
            currentActor,
            visibility,
            publish: !updatesContent,
            status: existingStatus,
            database
          })
          if (!updatedNote)
            return apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data: ERROR_403,
              responseStatusCode: 403
            })
        }

        if (updatesContent) {
          const statusBeforeEdit =
            updatedNote?.type === StatusType.enum.Note
              ? updatedNote
              : existingStatus
          const edited = await updateNoteFromUserInput({
            statusId,
            currentActor,
            text: changes.status,
            summary: changes.spoiler_text,
            attachments,
            sensitive: decision.sensitive || changes.sensitive,
            language: changes.language,
            publish: true,
            // A focal point set on a photo kept on an earlier file becomes
            // that attachment's stored snapshot, which the edit then keeps.
            status:
              earlierFileFocus.size === 0
                ? statusBeforeEdit
                : {
                    ...statusBeforeEdit,
                    attachments: statusBeforeEdit.attachments.map(
                      (attachment) => {
                        const focus =
                          attachment.mediaId != null
                            ? earlierFileFocus.get(
                                toCanonicalMediaId(String(attachment.mediaId))
                              )
                            : undefined
                        return focus ? { ...attachment, focus } : attachment
                      }
                    )
                  },
            // With the audience changed already, the edit has to go through;
            // `recheckIfNeeded` looks at what changed since the check above.
            requiresPassedMedia:
              requiresPassedMedia && visibility === undefined,
            database
          }).catch(refuseChangedMedia)
          if (edited instanceof Response) return edited
          updatedNote = edited
          if (!updatedNote)
            return apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data: ERROR_403,
              responseStatusCode: 403
            })

          // The visibility change ran first and already dropped the history
          // if it widened the audience, but this edit then snapshotted the
          // pre-edit version — written for the old, narrower audience — as a
          // new revision. Drop that too.
          if (
            visibility !== undefined &&
            widensStatusAudience(existingStatus, updatedNote)
          ) {
            await database.deleteStatusEditHistory({ statusId })
            updatedNote =
              (await database.getStatus({ statusId, withReplies: false })) ??
              updatedNote
          }
        }

        if (!updatedNote)
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: ERROR_403,
            responseStatusCode: 403
          })
        if (updatedNote.type === StatusType.enum.Announce) {
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: ERROR_500,
            responseStatusCode: 500
          })
        }

        await recheckIfNeeded(database, decision, updatedNote)

        // Re-read with the viewer: the edit's status was hydrated without one,
        // so the owner's cross-post state would otherwise serialize as null.
        const ownerStatus =
          (await database.getStatus({
            statusId: updatedNote.id,
            withReplies: false,
            currentActorId: currentActor.id
          })) ?? updatedNote
        const mastodonStatus = await getMastodonStatus(
          database,
          ownerStatus,
          currentActor.id
        )
        if (!mastodonStatus)
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: ERROR_500,
            responseStatusCode: 500
          })

        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: mastodonStatus
        })
      } catch {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_400,
          responseStatusCode: 400
        })
      }
    }
  )
)

export const DELETE = traceApiRoute(
  'deleteStatus',
  OAuthGuardAnyScope<Params>(
    [Scope.enum.write, Scope.enum['write:statuses']],
    async (req, context) => {
      const { database, currentActor, params } = context
      const encodedStatusId = (await params).id
      if (!encodedStatusId) return apiCorsError(req, CORS_HEADERS, 404)

      const statusId = await resolveStatusIdParam(database, encodedStatusId)
      const status = await database.getStatus({ statusId, withReplies: false })
      if (!status) return apiCorsError(req, CORS_HEADERS, 404)

      if (isBlueskyStatus(status)) {
        if (status.type === StatusType.enum.Announce) {
          if (status.actorId !== currentActor.id) {
            return apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data: ERROR_403,
              responseStatusCode: 403
            })
          }
          const mastodonStatus = await getMastodonStatus(
            database,
            status,
            currentActor.id
          )
          try {
            await unrepostBlueskyPost(
              database,
              currentActor,
              getOriginalStatus(status).id
            )
          } catch (error) {
            const failure = blueskyInteractionFailure(error)
            if (failure) {
              return apiResponse({
                req,
                allowedMethods: CORS_HEADERS,
                data: { error: failure.error },
                responseStatusCode: failure.status
              })
            }
            throw error
          }
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: mastodonStatus ?? {}
          })
        }

        const blueskyAccount = await database.getBlueskyAccount({
          actorId: currentActor.id
        })
        if (
          !blueskyAccount ||
          blueskyActorId(blueskyAccount.did) !== status.actorId
        ) {
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: ERROR_403,
            responseStatusCode: 403
          })
        }
        const mastodonStatus = await getMastodonStatus(
          database,
          status,
          currentActor.id
        )
        try {
          await deleteOwnBlueskyPost(database, currentActor, statusId)
        } catch (error) {
          const failure = blueskyActionFailure(error, {
            lockPrefix: BLUESKY_REPLY_LOCK_PREFIX,
            busy: BLUESKY_DELETE_BUSY_MESSAGE
          })
          if (failure) {
            return apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data: { error: failure.error },
              responseStatusCode: failure.status
            })
          }
          throw error
        }
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: mastodonStatus ?? {}
        })
      }

      // Only owner can delete
      if (status.actorId !== currentActor.id) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: ERROR_403,
          responseStatusCode: 403
        })
      }

      // Mastodon's delete_media param: when truthy the status's uploaded media
      // is destroyed immediately instead of being kept for redrafting. An
      // absent param means false; Booleanish mirrors Mastodon's string
      // boolean coercion for query/form values.
      const deleteMediaRaw = new URL(req.url).searchParams.get('delete_media')
      const deleteMediaParsed = Booleanish.safeParse(deleteMediaRaw ?? 'false')
      const shouldDeleteMedia =
        deleteMediaParsed.success && deleteMediaParsed.data

      // Capture the media-manager ids before deletion — the attachment rows
      // are removed with the status. Fitness attachments are not media-manager
      // uploads and are never storage-deleted here.
      const mediaIdsToDelete =
        shouldDeleteMedia && status.type !== StatusType.enum.Announce
          ? [
              ...new Set(
                status.attachments
                  .filter(
                    (attachment) =>
                      !isFitnessStatusAttachment(attachment) &&
                      attachment.mediaId !== null &&
                      attachment.mediaId !== undefined
                  )
                  .map((attachment) => String(attachment.mediaId))
              )
            ]
          : []

      // An older route map's JPEG copy for the import email has no `medias` row, so
      // it is not in `status.attachments` and the media-manager flow below
      // cannot reach it. Capture it while the fitness files are still linked to
      // this status — deleting the status only nulls their `statusId`. Without
      // this, delete_media removes the map the post showed while the copy of
      // the same map stays fetchable at its unchanged URL.
      const emailMapImagesToDelete = shouldDeleteMedia
        ? (await database.getFitnessFilesByStatus({ statusId }))
            .filter((fitnessFile) => Boolean(fitnessFile.mapImageEmailPath))
            .map((fitnessFile) => ({
              fitnessFileId: fitnessFile.id,
              mapImageEmailPath: fitnessFile.mapImageEmailPath
            }))
        : []

      // Get the status for return before deletion
      const mastodonStatus = await getMastodonStatus(
        database,
        status,
        currentActor.id
      )

      // Delete the status and send Delete activity
      await deleteStatusFromUserInput({ currentActor, statusId, database })

      // With the status (and its attachment rows) gone, reuse the media-manager
      // DELETE flow: row + usage counters inside a transaction, then
      // best-effort storage cleanup. deleteMediaForAccount still reports
      // 'in-use' when the media is attached to another status, so shared media
      // is never destroyed from under a surviving status.
      const account = currentActor.account
      if (mediaIdsToDelete.length > 0 && account) {
        for (const mediaId of mediaIdsToDelete) {
          const result = await database.deleteMediaForAccount({
            mediaId,
            accountId: account.id
          })
          if (result.status !== 'deleted') {
            logger.warn({
              message: 'Skipped media cleanup while deleting status',
              statusId,
              mediaId,
              reason: result.status
            })
            continue
          }
          const deletions = await Promise.allSettled(
            result.files.map((filePath) => deleteMediaFile(database, filePath))
          )
          deletions.forEach((deletion, index) => {
            if (deletion.status === 'rejected' || !deletion.value) {
              logger.warn({
                message:
                  'Failed to delete storage file for deleted status media',
                filePath: result.files[index],
                statusId,
                mediaId
              })
            }
          })
        }
      }

      for (const emailMapImage of emailMapImagesToDelete) {
        // Best-effort, like the media loop above: the status is already gone, so
        // a storage or database hiccup here must not turn a completed delete
        // into a 500 the client reads as "your post is still there".
        try {
          // Drop the reference BEFORE the file. Nulling is the only step here
          // that can throw, and this order makes both failure modes benign: a
          // failed null skips the delete and leaves a consistent row, while a
          // failure after it leaves a plain orphan that cleanupMediaStorage
          // reclaims, because only live rows count as references. The reverse
          // order can strand a live row pointing at a deleted object, which
          // makes productionArchive abort under its default referenced scope.
          await database.updateFitnessFileActivityData(
            emailMapImage.fitnessFileId,
            { mapImageEmailPath: null }
          )
          await deleteEmailMapImage({ database, ...emailMapImage })
        } catch (error) {
          logger.warn({
            message:
              'Failed to clean up route map email copy for deleted status',
            statusId,
            fitnessFileId: emailMapImage.fitnessFileId,
            error: (error as Error).message
          })
        }
      }

      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: mastodonStatus ?? {}
      })
    }
  )
)
