import { z } from 'zod'

import {
  createNoteFromUserInput,
  getVisibilityFromReplyStatus,
  resolveExistingIdempotentStatus,
  resolveStatusMentions
} from '@/lib/actions/createNote'
import { createPollFromUserInput } from '@/lib/actions/createPoll'
import type {
  HeldPost,
  PostDraft
} from '@/lib/database/domains/contentCheck/types'
import {
  IdempotencyConflictError,
  IdempotencyDeletedError,
  IdempotencyInProgressError,
  StatusPublishFailedError
} from '@/lib/database/domains/idempotency/types'
import { toMediaRowId } from '@/lib/database/domains/media/rows'
import { Database } from '@/lib/database/types'
import { PUBLISH_SCHEDULED_STATUS_JOB_NAME } from '@/lib/jobs/names'
import { movedAccountResponse } from '@/lib/services/accounts/movedAccount'
import {
  actionLimitResponse,
  checkPostLimits
} from '@/lib/services/billing/checkActionLimits'
import { blueskyActionFailure } from '@/lib/services/bluesky/actionErrors'
import {
  BLUESKY_REPLY_BUSY_MESSAGE,
  BLUESKY_REPLY_LOCK_PREFIX,
  BLUESKY_REPLY_POSTED_NOT_STORED_MESSAGE,
  BlueskyReplyRateLimitError,
  isDeletedBlueskyReply,
  replyToBlueskyPost
} from '@/lib/services/bluesky/reply'
import { BLUESKY_REPLY_REFUSED_MESSAGE } from '@/lib/services/bluesky/replyWrite'
import { MediaChangedError } from '@/lib/services/contentChecks/checkMedia'
import {
  decideChange,
  recheckIfNeeded
} from '@/lib/services/contentChecks/existingPosts'
import {
  decideNewPost,
  describeHeldPost,
  getDraftContent
} from '@/lib/services/contentChecks/newPosts'
import { rethrowIfFederationPolicyUnavailable } from '@/lib/services/federation/policyUnavailable'
import {
  OAuthGuardAnyScope,
  OptionalOAuthGuard,
  corsErrorResponse
} from '@/lib/services/guards/OAuthGuard'
import {
  DIRECT_POST_WITHOUT_MENTION_ERROR,
  MIN_POLL_OPTIONS,
  MIN_SCHEDULED_STATUS_AHEAD_MS,
  POLL_OPTIONS_CEILING,
  POLL_OPTION_CHARS_CEILING,
  SCHEDULED_AT_TOO_SOON_ERROR,
  SCHEDULED_STATUSES_UNAVAILABLE_ERROR,
  getMaxStatusMediaAttachments
} from '@/lib/services/mastodon/constants'
import { getMastodonStatus } from '@/lib/services/mastodon/getMastodonStatus'
import {
  resolveStatusIdParam,
  resolveStatusIdParams
} from '@/lib/services/mastodon/resolveClientId'
import { getQueue } from '@/lib/services/queue'
import { resolveQuoteForCreate } from '@/lib/services/quotes/resolveQuoteForCreate'
import { getResolvedServerSettings } from '@/lib/services/serverSettings'
import { canActorReadStatus } from '@/lib/services/statusAccess'
import {
  CREATED_AT_WITH_SCHEDULED_AT_ERROR,
  parseBackdatedCreatedAt
} from '@/lib/services/statuses/backdatedCreatedAt'
import { validateStatusContentLimits } from '@/lib/services/statuses/contentLimits'
import { expectedActorMismatchResponse } from '@/lib/services/statuses/expectedActorMismatch'
import { getReadableStatusForAction } from '@/lib/services/statuses/getReadableStatusForAction'
import {
  getAttachmentsFromMediaIds,
  toCanonicalMediaId
} from '@/lib/services/statuses/mediaIds'
import { parseStatusRequestBody } from '@/lib/services/statuses/parseStatusRequestBody'
import {
  buildScheduledParams,
  scheduledDelaySeconds,
  toMastodonScheduledStatus
} from '@/lib/services/statuses/scheduledStatusSerializer'
import { Mastodon } from '@/lib/types/activitypub'
import { Scope } from '@/lib/types/database/operations'
import { Actor } from '@/lib/types/domain/actor'
import { PostBoxAttachment } from '@/lib/types/domain/attachment'
import {
  QuoteApprovalPolicy,
  Status,
  StatusType,
  getOriginalStatus,
  isBlueskyStatus
} from '@/lib/types/domain/status'
import { isBlueskyId } from '@/lib/utils/blueskyId'
import { BLUESKY_REPLY_SAVED_NOT_SHOWN_MESSAGE } from '@/lib/utils/blueskyText'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { HttpMethod } from '@/lib/utils/http-headers'
import { logger } from '@/lib/utils/logger'
import { getClientStatusId } from '@/lib/utils/publicId'
import {
  ERROR_400,
  ERROR_422,
  ERROR_500,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'
import { Booleanish } from '@/lib/utils/zodBooleanish'

const CORS_HEADERS = [
  HttpMethod.enum.OPTIONS,
  HttpMethod.enum.GET,
  HttpMethod.enum.POST
]

// Mastodon does not document a cap; bound the batch to keep per-request work
// predictable. Exported so the route test can exercise the truncation.
export const MAX_BATCH_STATUSES = 100

const MAX_IDEMPOTENCY_KEY_LENGTH = 255
const IDEMPOTENCY_KEY_TOO_LONG_ERROR = `Idempotency-Key must be at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters`

export const OPTIONS = defaultOptions(CORS_HEADERS)

const VisibilitySchema = z.enum(['public', 'unlisted', 'private', 'direct'])

// The precise option-count/length/expiry bounds are the admin-configured poll
// settings, enforced at runtime after parsing (see validateStatusContentLimits).
// The schema only applies the structural floor and absolute safety ceilings.
const PollSchema = z.object({
  options: z
    .array(z.string().trim().min(1).max(POLL_OPTION_CHARS_CEILING))
    .min(MIN_POLL_OPTIONS)
    .max(POLL_OPTIONS_CEILING),
  expires_in: z.coerce.number().int().positive(),
  multiple: Booleanish.optional().default(false),
  hide_totals: Booleanish.optional().default(false)
})

const NoteSchema = z
  .object({
    status: z.string().optional().default(''),
    in_reply_to_id: z.string().optional(),
    quoted_status_id: z.string().optional(),
    quote_approval_policy: QuoteApprovalPolicy.optional(),
    spoiler_text: z.string().optional(),
    media_ids: z.array(z.coerce.string()).optional().default([]),
    // Activities.next extension: attach an uploaded fitness activity file.
    fitness_file_id: z.string().trim().min(1).optional(),
    visibility: VisibilitySchema.optional(),
    language: z.string().trim().min(1).optional(),
    // Omitted means the author's "Mark media as sensitive by default"
    // (Mastodon's default_sensitive), resolved after the replay check below.
    sensitive: Booleanish.optional(),
    scheduled_at: z.string().optional(),
    // Activities.next extension: cross-post this public post to the author's
    // linked Bluesky account. Omitted means the account's crosspostByDefault.
    bluesky_crosspost: Booleanish.optional(),
    // Activities.next extension: backdate an immediate status. Validated
    // (format, not in the future) by parseBackdatedCreatedAt below.
    created_at: z.string().optional(),
    poll: PollSchema.optional()
  })
  .refine(
    (note) =>
      note.status.trim().length > 0 ||
      note.media_ids.length > 0 ||
      Boolean(note.fitness_file_id) ||
      (note.poll?.options.length ?? 0) > 0
  )

type ParsedNote = z.infer<typeof NoteSchema>

const computeStatusIdempotencyHash = (note: ParsedNote): string =>
  getHashFromString(
    JSON.stringify({
      status: note.status,
      in_reply_to_id: note.in_reply_to_id ?? null,
      quoted_status_id: note.quoted_status_id ?? null,
      quote_approval_policy: note.quote_approval_policy ?? null,
      spoiler_text: note.spoiler_text ?? null,
      media_ids: note.media_ids,
      fitness_file_id: note.fitness_file_id ?? null,
      visibility: note.visibility ?? null,
      language: note.language ?? null,
      // An omitted sensitive hashes as false on purpose, so existing keys stay stable.
      sensitive: note.sensitive ?? false,
      scheduled_at: note.scheduled_at?.trim() || null,
      created_at: note.created_at?.trim() || null,
      // Only when sent, so the hash of every other request is unchanged.
      ...(note.bluesky_crosspost !== undefined
        ? { bluesky_crosspost: note.bluesky_crosspost }
        : {}),
      poll: note.poll
        ? {
            options: note.poll.options,
            expires_in: note.poll.expires_in,
            multiple: note.poll.multiple,
            hide_totals: note.poll.hide_totals
          }
        : null
    })
  )

// Dedupe, enforce the stored-media ceiling, and resolve media ids to
// attachments. Returns null when the set exceeds the ceiling or any id can't be
// resolved for the actor — both the scheduled and immediate POST paths treat
// that as a 422. Shared so the two paths can't drift apart. The ceiling bounds
// the media a status created here stores, and so how much its outbound note
// carries (getNoteFromStatus federates every non-fitness attachment). A
// fitness file counts as one slot, since its processing job attaches the
// generated route map after this check: a create with one takes at most
// MAX_STORED_MEDIA_ATTACHMENTS - 1 photos, so photos plus map never pass
// MAX_STORED_MEDIA_ATTACHMENTS and an edit can send every id back. Import
// paths apply their own lower caps.
// The Bluesky post a `quoted_status_id` names, a local boost of one included
// (a Mastodon app may send the boost's id): a quote of it is a Bluesky post.
// Undefined for any other post.
const resolveQuotedBlueskyId = async (
  database: Database,
  quotedStatusId: string | null | undefined
): Promise<string | undefined> => {
  if (!quotedStatusId) return undefined
  const resolved = await resolveStatusIdParam(database, quotedStatusId)
  if (isBlueskyId(resolved)) return resolved
  const local = await database.getStatus({
    statusId: resolved,
    withReplies: false
  })
  return local &&
    local.type === StatusType.enum.Announce &&
    isBlueskyStatus(local)
    ? getOriginalStatus(local).id
    : undefined
}

const resolveStatusMedia = async (
  database: Database,
  currentActor: Actor,
  mediaIds: string[],
  hasFitnessFile: boolean
): Promise<PostBoxAttachment[] | null> => {
  const maxAttachments = getMaxStatusMediaAttachments(hasFitnessFile)
  // A media can arrive twice (its attachment uuid and its row id), so more
  // than twice the cap of distinct ids is over it whatever they resolve to;
  // refuse before looking any of them up.
  if (new Set(mediaIds).size > maxAttachments * 2) return null
  const nonRowIds = [
    ...new Set(mediaIds.filter((id) => toMediaRowId(id) === null))
  ]
  const deletedMediaIds =
    nonRowIds.length > 0
      ? await database.getDeletedAttachmentMediaIds({
          actorId: currentActor.id,
          attachmentIds: nonRowIds
        })
      : new Map<string, string>()
  const resolvedIds = [
    ...new Set(
      mediaIds.map((id) => toCanonicalMediaId(deletedMediaIds.get(id) ?? id))
    )
  ]
  if (resolvedIds.length > maxAttachments) return null
  return getAttachmentsFromMediaIds(database, currentActor, resolvedIds)
}

// GET /api/v1/statuses?id[]=1&id[]=2 — batch-fetch multiple statuses at once.
// https://docs.joinmastodon.org/methods/statuses/#index
export const GET = traceApiRoute(
  'getStatusesByIds',
  OptionalOAuthGuard(
    [Scope.enum.read, Scope.enum['read:statuses']],
    async (req, context) => {
      const { database, currentActor } = context
      const searchParams = new URL(req.url).searchParams
      const requestedIds = [
        ...searchParams.getAll('id[]'),
        ...searchParams.getAll('id')
      ]
      const uniqueIds = [...new Set(requestedIds)].slice(0, MAX_BATCH_STATUSES)
      // Hydrate every requested status in a single batched round-trip instead of
      // calling getStatus per id, which would fan out into a large N+1 of
      // recipient/attachment/like/bookmark queries for a 100-id batch.
      const statusesData = await database.getStatusesByIds({
        // One batched publicId lookup for the whole list, not one per id.
        statusIds: await resolveStatusIdParams(database, uniqueIds),
        currentActorId: currentActor?.id
      })
      const resolved = await Promise.all(
        statusesData.map(async (status) => {
          const hasAccess = await canActorReadStatus({
            database,
            status,
            currentActor
          })
          if (!hasAccess) return null
          return getMastodonStatus(database, status, currentActor?.id)
        })
      )
      const statuses = resolved.filter((s): s is Mastodon.Status => s !== null)
      return apiResponse({ req, allowedMethods: CORS_HEADERS, data: statuses })
    },
    { errorResponse: corsErrorResponse(CORS_HEADERS), matchMode: 'any' }
  )
)

export const POST = traceApiRoute(
  'createStatus',
  OAuthGuardAnyScope(
    [Scope.enum.write, Scope.enum['write:statuses']],
    async (req, context) => {
      const { currentActor, database, clientId } = context
      // Web-client extension: a queued post names the profile it was written
      // as. Checked before anything else (the Idempotency-Key claim, the body,
      // a replay), because keys are per actor: a resend under another
      // profile's cookie would otherwise create a second post as that profile.
      const actorMismatch = expectedActorMismatchResponse(
        req,
        currentActor.id,
        CORS_HEADERS
      )
      if (actorMismatch) return actorMismatch
      const moved = movedAccountResponse(req, CORS_HEADERS, currentActor)
      if (moved) return moved
      const idempotencyKey = req.headers.get('Idempotency-Key')?.trim()
      // idempotency_keys.key is varchar(255); PostgreSQL rejects a longer
      // value at the claim, so refuse it before doing anything.
      if (
        idempotencyKey &&
        idempotencyKey.length > MAX_IDEMPOTENCY_KEY_LENGTH
      ) {
        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: { error: IDEMPOTENCY_KEY_TOO_LONG_ERROR },
          responseStatusCode: 422
        })
      }
      // Set once the post exists: a failure after it must not reach the 400
      // below, which tells the client nothing was kept.
      let statusSaved = false
      try {
        const content = await parseStatusRequestBody(req)
        const parsed = NoteSchema.safeParse(content)
        if (!parsed.success) {
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: ERROR_422,
            responseStatusCode: 422
          })
        }
        const note = parsed.data

        // Honor Idempotency-Key: a repeated key with matching normalized
        // content returns the original status rather than creating a duplicate
        // (sending it first if its federation job was never queued); different
        // content returns 422; a deleted status returns 410; a create still
        // running elsewhere returns 409. It runs before the checks below: the
        // hash binds the payload a kept post was accepted with, so a retry is
        // answered even after an admin tightened a limit. Scheduled requests
        // claim their key only when they publish.
        const idempotency = idempotencyKey
          ? {
              key: idempotencyKey,
              contentHash: computeStatusIdempotencyHash(note)
            }
          : undefined
        if (idempotency && !note.scheduled_at?.trim()) {
          const existingStatus = await resolveExistingIdempotentStatus({
            database,
            actorId: currentActor.id,
            idempotency,
            blueskyCrosspost: note.bluesky_crosspost
          })
          if (existingStatus) {
            statusSaved = true
            const existingMastodonStatus = await getMastodonStatus(
              database,
              existingStatus,
              currentActor.id
            )
            if (!existingMastodonStatus) {
              throw new Error('The saved status could not be serialized')
            }
            return apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data: existingMastodonStatus
            })
          }
        }

        // Mastodon: an omitted `sensitive` takes the author's "Mark media as
        // sensitive by default" setting, for an immediate and a scheduled post.
        const actorSettings = await database.getActorSettings({
          actorId: currentActor.id
        })
        const sensitive =
          note.sensitive ?? actorSettings?.defaultSensitive ?? false

        // The post's one audience, for everything below: what the client asked
        // for, else the audience of the post it answers, else the author's
        // "Posting privacy" setting. (Mastodon gives a reply the setting too.)
        const resolveVisibility = (parent: Status | null) =>
          note.visibility ??
          getVisibilityFromReplyStatus(parent) ??
          actorSettings?.defaultPrivacy ??
          'public'

        // A status carries either media/fitness or a poll, never both.
        if (
          note.poll &&
          (note.media_ids.length > 0 || Boolean(note.fitness_file_id))
        ) {
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: ERROR_422,
            responseStatusCode: 422
          })
        }

        // Enforce the admin-configured status/poll limits (server settings).
        const serverSettings = await getResolvedServerSettings(database)
        const limitError = validateStatusContentLimits(note, serverSettings)
        if (limitError) {
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: { error: limitError },
            responseStatusCode: 422
          })
        }

        // created_at backdates an immediate status (an Activities.next
        // extension). A scheduled status is published at its scheduled time,
        // so the two cannot be combined.
        const backdated = parseBackdatedCreatedAt(note.created_at, Date.now())
        if (!backdated.ok) {
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: { error: backdated.error },
            responseStatusCode: 422
          })
        }
        const createdAt = backdated.createdAt
        if (createdAt !== undefined && note.scheduled_at?.trim()) {
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: { error: CREATED_AT_WITH_SCHEDULED_AT_ERROR },
            responseStatusCode: 422
          })
        }

        const planLimit = await checkPostLimits(
          database,
          currentActor,
          async () => {
            const parent = note.in_reply_to_id
              ? await getReadableStatusForAction({
                  database,
                  statusId: await resolveStatusIdParam(
                    database,
                    note.in_reply_to_id
                  ),
                  currentActor
                })
              : null
            return {
              text: note.status,
              summary: note.spoiler_text,
              visibility: resolveVisibility(parent),
              parent
            }
          }
        )
        if (planLimit) return actionLimitResponse(req, CORS_HEADERS, planLimit)

        // A scheduled_at at least five minutes ahead stores the status for later
        // publication instead of posting it now. Media is validated
        // here too, so a scheduled status never references nonexistent media.
        // A blank/whitespace-only scheduled_at is treated as "not scheduled"
        // (immediate post), matching Mastodon's blank-aware check; a non-blank
        // but unparseable value still falls through to the 422 below.
        const scheduledAtInput = note.scheduled_at?.trim()
        if (scheduledAtInput) {
          if (getQueue().dropsDelayedJobs) {
            return apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data: { error: SCHEDULED_STATUSES_UNAVAILABLE_ERROR },
              responseStatusCode: 422
            })
          }
          if (note.fitness_file_id) {
            return apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data: ERROR_422,
              responseStatusCode: 422
            })
          }
          const scheduledAt = Date.parse(scheduledAtInput)
          if (
            Number.isNaN(scheduledAt) ||
            scheduledAt - Date.now() < MIN_SCHEDULED_STATUS_AHEAD_MS
          ) {
            return apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data: { error: SCHEDULED_AT_TOO_SOON_ERROR },
              responseStatusCode: 422
            })
          }

          let scheduledMediaIds = note.media_ids
          if (!note.poll) {
            // Validate media up front so a scheduled status never references
            // media that is missing or over the cap (same rules as an immediate
            // post). Store the resolved media row ids in params so redrafted
            // attachment UUIDs hydrate immediately and publish even after the
            // 7-day redraft mapping expires.
            // A scheduled status never carries a fitness file (refused above).
            const attachments = await resolveStatusMedia(
              database,
              currentActor,
              note.media_ids,
              false
            )
            if (!attachments) {
              return apiResponse({
                req,
                allowedMethods: CORS_HEADERS,
                data: ERROR_422,
                responseStatusCode: 422
              })
            }
            scheduledMediaIds = attachments.map((attachment) => attachment.id)
          }

          // A scheduled reply is authorized now exactly as an immediate one is
          // (404 when the parent is missing or unreadable), and the publish
          // path re-checks: createNoteFromUserInput refuses an unreadable
          // parent at publish time.
          let replyStatus: Status | null = null
          if (note.in_reply_to_id) {
            replyStatus = await getReadableStatusForAction({
              database,
              statusId: await resolveStatusIdParam(
                database,
                note.in_reply_to_id
              ),
              currentActor
            })
            if (!replyStatus) {
              return apiResponse({
                req,
                allowedMethods: CORS_HEADERS,
                data: { error: 'Record not found' },
                responseStatusCode: 404
              })
            }
            if (isBlueskyStatus(replyStatus)) {
              return apiResponse({
                req,
                allowedMethods: CORS_HEADERS,
                data: {
                  error: 'Replying to Bluesky posts is not supported yet.'
                },
                responseStatusCode: 422
              })
            }
          }
          // A quote of a Bluesky post is posted on Bluesky right away, never
          // scheduled. One the actor cannot read is a 404, as for a parent.
          const scheduledBlueskyQuoteId = await resolveQuotedBlueskyId(
            database,
            note.quoted_status_id
          )
          if (scheduledBlueskyQuoteId) {
            const readable = await getReadableStatusForAction({
              database,
              statusId: scheduledBlueskyQuoteId,
              currentActor
            })
            if (!readable) {
              return apiResponse({
                req,
                allowedMethods: CORS_HEADERS,
                data: { error: 'Record not found' },
                responseStatusCode: 404
              })
            }
            return apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data: {
                error: 'Quotes of Bluesky posts cannot be scheduled.'
              },
              responseStatusCode: 422
            })
          }

          const scheduled = await database.createScheduledStatus({
            actorId: currentActor.id,
            scheduledAt,
            // Store the parent's client-facing publicId, not the raw request
            // value or the stored ActivityPub id: the request may name the
            // parent by a permalink alias, and clients must only ever see
            // publicIds. The publish job maps it back through
            // resolveStatusIdParam.
            params: buildScheduledParams(
              {
                ...note,
                sensitive,
                media_ids: scheduledMediaIds,
                ...(replyStatus
                  ? { in_reply_to_id: getClientStatusId(replyStatus) }
                  : {})
              },
              idempotencyKey ?? null,
              // Resolved now, as the reply target is known to be readable.
              resolveVisibility(replyStatus),
              clientId ?? null
            )
          })
          // Enqueue the publish job with a delay until the scheduled time. On
          // QStash the delay is honored natively; the in-process NoQueue has no
          // scheduler and drops delayed messages, so scheduled statuses only
          // auto-fire when a real queue is configured. The dedup id folds in
          // scheduledAt so a later reschedule to a new time is not dropped by
          // QStash deduplication while retries of the same schedule still are.
          try {
            await getQueue().publish({
              id: getHashFromString(`${scheduled.id}-${scheduled.scheduledAt}`),
              name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
              data: {
                scheduledStatusId: scheduled.id,
                scheduledAt: scheduled.scheduledAt
              },
              delaySeconds: scheduledDelaySeconds(scheduled.scheduledAt)
            })
          } catch (error) {
            // The row is committed but the delayed job failed to enqueue. With
            // no cron poller yet it would never fire, so roll the row back and
            // surface the failure rather than leave an orphan that silently
            // never publishes. Log the enqueue failure first and guard the
            // rollback so a cleanup failure cannot mask the original error.
            logger.error(
              { error, scheduledStatusId: scheduled.id },
              'createStatus: failed to enqueue scheduled status publish job'
            )
            try {
              await database.deleteScheduledStatus({
                id: scheduled.id,
                actorId: currentActor.id
              })
            } catch (cleanupError) {
              logger.error(
                { cleanupError, scheduledStatusId: scheduled.id },
                'createStatus: failed to roll back orphaned scheduled status'
              )
            }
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
            data: await toMastodonScheduledStatus(
              database,
              scheduled,
              currentActor.account?.id
            )
          })
        }

        // When the request authenticated via an OAuth app token, record the
        // owning client as the status's Mastodon "application". Web-session
        // creates have no clientId and leave application null.
        const client = clientId
          ? await database.getClientFromId({ clientId })
          : null
        const application = client?.name
          ? { name: client.name, website: client.website ?? null }
          : undefined

        // A reply to a Bluesky post, a quote of one, or both: posted to the
        // viewer's linked Bluesky account only (reply.ts), never federated.
        const postToBluesky = async (target: {
          parentStatusId?: string
          quotedStatusId?: string
        }) => {
          const kind = target.parentStatusId ? 'replies' : 'quotes'
          // A quote is a new post, so the author's setting counts as if it was
          // asked for: a followers-only or direct one is refused below, never
          // made public on Bluesky.
          const visibility = target.parentStatusId
            ? note.visibility
            : resolveVisibility(null)
          if (note.fitness_file_id) {
            return apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data: {
                error: `Fitness files in Bluesky ${kind} are not supported.`
              },
              responseStatusCode: 422
            })
          }
          if (createdAt !== undefined) {
            return apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data: { error: `Backdating Bluesky ${kind} is not supported.` },
              responseStatusCode: 422
            })
          }
          // It is on Bluesky at once, so it is refused where a post here is kept
          // back.
          const check = await decideChange(
            database,
            currentActor,
            visibility ?? 'public',
            async () =>
              getDraftContent(database, currentActor, {
                text: note.status,
                summary: note.spoiler_text,
                mediaIds: note.media_ids,
                poll: note.poll
              })
          )
          if (!check.allowed) {
            return apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data: { error: check.error },
              responseStatusCode: check.status
            })
          }
          let blueskyReplySaved = false
          try {
            const replyResult = await replyToBlueskyPost(
              database,
              currentActor,
              {
                ...target,
                text: note.status,
                visibility,
                mediaIds: note.media_ids,
                poll: note.poll,
                spoilerText: note.spoiler_text,
                sensitive: sensitive || check.sensitive,
                language: note.language,
                idempotency
              }
            )
            blueskyReplySaved = true
            if (!replyResult.stored) {
              return apiResponse({
                req,
                allowedMethods: CORS_HEADERS,
                data: { error: BLUESKY_REPLY_POSTED_NOT_STORED_MESSAGE },
                responseStatusCode: 503
              })
            }
            const blueskyStatus = await database.getStatus({
              statusId: replyResult.statusId,
              currentActorId: currentActor.id
            })
            await recheckIfNeeded(
              database,
              check,
              blueskyStatus,
              currentActor.id
            )
            if (!blueskyStatus) {
              // Under the inline NoQueue the write runs in the request, so Bluesky
              // may already have refused it and the reply be gone: say why,
              // and keep the composer editable, instead of "saved".
              const refused = await database.getBlueskyReplyWrite({
                statusId: replyResult.statusId
              })
              if (refused?.state === 'failed') {
                return apiResponse({
                  req,
                  allowedMethods: CORS_HEADERS,
                  data: {
                    error: refused.error ?? BLUESKY_REPLY_REFUSED_MESSAGE
                  },
                  responseStatusCode: 422
                })
              }
              throw new Error('The saved status could not be loaded')
            }
            statusSaved = true
            const mastodonStatus = await getMastodonStatus(
              database,
              blueskyStatus,
              currentActor.id
            )
            if (!mastodonStatus) {
              throw new Error('The saved status could not be serialized')
            }
            return apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data: mastodonStatus
            })
          } catch (error) {
            if (blueskyReplySaved) {
              logger.error(
                { err: toLoggableError(error) },
                'createStatus: request failed after the Bluesky post was saved'
              )
              return apiResponse({
                req,
                allowedMethods: CORS_HEADERS,
                data: { error: BLUESKY_REPLY_SAVED_NOT_SHOWN_MESSAGE },
                responseStatusCode: 503
              })
            }
            if (error instanceof BlueskyReplyRateLimitError) {
              return apiResponse({
                req,
                allowedMethods: CORS_HEADERS,
                data: { error: error.message },
                responseStatusCode: error.status
              })
            }
            const failure = blueskyActionFailure(error, {
              lockPrefix: BLUESKY_REPLY_LOCK_PREFIX,
              busy: BLUESKY_REPLY_BUSY_MESSAGE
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
        }

        // A quoted Bluesky post: a quote of it is a Bluesky post too. Read
        // here, ahead of the reply, so a reply to a Bluesky post can quote one.
        const quotedBlueskyId = await resolveQuotedBlueskyId(
          database,
          note.quoted_status_id
        )
        let quotedBlueskyStatus: Status | null = null
        if (quotedBlueskyId) {
          quotedBlueskyStatus = await getReadableStatusForAction({
            database,
            statusId: quotedBlueskyId,
            currentActor
          })
          if (!quotedBlueskyStatus || !isBlueskyStatus(quotedBlueskyStatus)) {
            return apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data: { error: 'Record not found' },
              responseStatusCode: 404
            })
          }
        }

        // Resolve in_reply_to_id (raw URI, publicId, or legacy colon/apurl_
        // form) to the parent status's stored URI and authorize readability
        // before proceeding. Return 404 when target is not found or not readable.
        let replyStatusId: string | undefined
        let replyTarget: Status | null = null
        if (note.in_reply_to_id) {
          const resolvedReplyId = await resolveStatusIdParam(
            database,
            note.in_reply_to_id
          )
          const targetStatus = await getReadableStatusForAction({
            database,
            statusId: resolvedReplyId,
            currentActor
          })
          if (!targetStatus) {
            return apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data: { error: 'Record not found' },
              responseStatusCode: 404
            })
          }
          if (isBlueskyStatus(targetStatus)) {
            if (note.quoted_status_id && !quotedBlueskyStatus) {
              return apiResponse({
                req,
                allowedMethods: CORS_HEADERS,
                data: {
                  error: 'A Bluesky reply can quote only a Bluesky post.'
                },
                responseStatusCode: 422
              })
            }
            return postToBluesky({
              parentStatusId: targetStatus.id,
              ...(quotedBlueskyStatus
                ? { quotedStatusId: quotedBlueskyStatus.id }
                : {})
            })
          }
          replyStatusId = targetStatus.id
          replyTarget = targetStatus
        }
        if (!note.in_reply_to_id && quotedBlueskyStatus) {
          return postToBluesky({ quotedStatusId: quotedBlueskyStatus.id })
        }
        // A reply to a fediverse post cannot quote a Bluesky post; checked
        // here too so a poll reply does not drop the quote.
        if (quotedBlueskyStatus) {
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: {
              error: 'A reply to a fediverse post cannot quote a Bluesky post.'
            },
            responseStatusCode: 422
          })
        }

        const visibility = resolveVisibility(replyTarget)

        // An account on a plan may have its posts checked before they are made.
        const decide = (
          draft: Pick<
            PostDraft,
            'mediaIds' | 'quotedStatusId' | 'quoteApprovalPolicy'
          >
        ) =>
          decideNewPost({
            database,
            actor: currentActor,
            visibility,
            draft: {
              ...draft,
              text: note.status,
              summary: note.spoiler_text ?? null,
              visibility,
              replyStatusId,
              fitnessFileId: note.fitness_file_id,
              poll: note.poll
                ? {
                    options: note.poll.options,
                    expiresIn: note.poll.expires_in,
                    multiple: note.poll.multiple,
                    hideTotals: note.poll.hide_totals
                  }
                : null,
              sensitive,
              language: note.language ?? null,
              applicationId: clientId ?? null,
              createdAt,
              blueskyCrosspost: note.bluesky_crosspost,
              idempotency
            }
          })
        const heldResponse = (post: HeldPost) =>
          apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            // `held_post`: the post is saved, so a client can let go of it.
            data: {
              error: describeHeldPost(post),
              held_post: { id: post.id, state: post.state }
            },
            responseStatusCode: 422
          })

        let status
        if (note.poll) {
          // Who may quote it, as for a note (resolveQuoteForCreate).
          const quoteApprovalPolicy =
            note.quote_approval_policy ?? actorSettings?.defaultQuotePolicy
          const decision = await decide({ mediaIds: [], quoteApprovalPolicy })
          if (decision.action === 'hold') return heldResponse(decision.post)
          status = await createPollFromUserInput({
            text: note.status,
            summary: note.spoiler_text,
            replyStatusId,
            currentActor,
            choices: note.poll.options,
            endAt: Date.now() + note.poll.expires_in * 1000,
            pollType: note.poll.multiple ? 'anyOf' : 'oneOf',
            hideTotals: note.poll.hide_totals,
            quoteApprovalPolicy,
            visibility,
            sensitive: decision.sensitive,
            language: note.language ?? null,
            application,
            createdAt,
            idempotency,
            blueskyCrosspost: note.bluesky_crosspost,
            database
          })
        } else {
          const attachments = await resolveStatusMedia(
            database,
            currentActor,
            note.media_ids,
            Boolean(note.fitness_file_id)
          )
          if (!attachments) {
            return apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data: ERROR_422,
              responseStatusCode: 422
            })
          }

          // Resolve and authorize the quote target, if any. 404 when it is
          // invisible to the caller; 422 when the quoted author's policy denies.
          // Also defaults an omitted quote_approval_policy to the actor's
          // configured default (Mastodon 4.5 posting:default:quote_policy).
          const resolvedQuotedStatusId = note.quoted_status_id
            ? await resolveStatusIdParam(database, note.quoted_status_id)
            : undefined
          const quoteResolution = await resolveQuoteForCreate({
            database,
            currentActor,
            quotedStatusId: resolvedQuotedStatusId,
            requestedPolicy: note.quote_approval_policy
          })
          if (!quoteResolution.ok) {
            return apiResponse({
              req,
              allowedMethods: CORS_HEADERS,
              data:
                quoteResolution.reason === 'not_found'
                  ? { error: 'Record not found' }
                  : quoteResolution.reason === 'bluesky'
                    ? {
                        error:
                          'A reply to a fediverse post cannot quote a Bluesky post.'
                      }
                    : { error: 'Quoting is not allowed for this post' },
              responseStatusCode:
                quoteResolution.reason === 'not_found' ? 404 : 422
            })
          }
          const { quotedStatusId, quoteApprovalPolicy } = quoteResolution

          const decision = await decide({
            mediaIds: attachments.map(({ id }) => id),
            quotedStatusId,
            quoteApprovalPolicy
          })
          if (decision.action === 'hold') return heldResponse(decision.post)

          status = await createNoteFromUserInput({
            currentActor,
            text: note.status,
            summary: note.spoiler_text,
            replyNoteId: replyStatusId,
            quotedStatusId,
            quoteApprovalPolicy,
            visibility,
            attachments,
            fitnessFileId: note.fitness_file_id,
            sensitive: decision.sensitive,
            language: note.language ?? null,
            application,
            createdAt,
            idempotency,
            blueskyCrosspost: note.bluesky_crosspost,
            requiresPassedMedia: decision.checked,
            database
          })
          await recheckIfNeeded(database, decision, status)
        }
        if (!status) {
          // "Posting privacy" may be Direct, so say what such a post lacks.
          const lacksMention =
            visibility === 'direct' &&
            !replyTarget &&
            (
              await resolveStatusMentions({
                text: note.status,
                currentActor,
                replyStatus: null,
                visibility
              })
            ).explicitMentions.length === 0
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: lacksMention
              ? { error: DIRECT_POST_WITHOUT_MENTION_ERROR }
              : ERROR_422,
            responseStatusCode: 422
          })
        }
        statusSaved = true

        // Re-read with the viewer: the created status was hydrated without one,
        // so the owner's cross-post state (claimed by the create before this
        // response) would otherwise serialize as null.
        const ownerStatus =
          (await database.getStatus({
            statusId: status.id,
            withReplies: false,
            currentActorId: currentActor.id
          })) ?? status
        const mastodonStatus = await getMastodonStatus(
          database,
          ownerStatus,
          currentActor.id
        )
        if (!mastodonStatus) {
          throw new Error('The saved status could not be serialized')
        }

        return apiResponse({
          req,
          allowedMethods: CORS_HEADERS,
          data: mastodonStatus
        })
      } catch (error) {
        // A 5xx to try again, not a 400 for a request that may well be valid.
        rethrowIfFederationPolicyUnavailable(error)
        if (error instanceof IdempotencyConflictError) {
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: { error: error.message },
            responseStatusCode: 422
          })
        }
        if (error instanceof IdempotencyDeletedError) {
          if (isBlueskyId(error.statusId)) {
            // A reply Bluesky refused is gone here too: say why, so the
            // client does not wait for a sync that will never store it.
            const refused = await database.getBlueskyReplyWrite({
              statusId: error.statusId
            })
            if (refused?.state === 'failed') {
              return apiResponse({
                req,
                allowedMethods: CORS_HEADERS,
                data: {
                  error: refused.error ?? BLUESKY_REPLY_REFUSED_MESSAGE
                },
                responseStatusCode: 422
              })
            }
            // Deleted (tombstoned): a 410 like any deleted status below.
            if (!(await isDeletedBlueskyReply(database, error.statusId))) {
              return apiResponse({
                req,
                allowedMethods: CORS_HEADERS,
                data: { error: BLUESKY_REPLY_POSTED_NOT_STORED_MESSAGE },
                responseStatusCode: 503
              })
            }
          }
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: { error: error.message },
            responseStatusCode: 410
          })
        }
        if (error instanceof MediaChangedError) {
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: { error: error.message },
            // Not a 503, which tells the composer that the post was saved.
            responseStatusCode: 422
          })
        }
        if (error instanceof IdempotencyInProgressError) {
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: { error: error.message },
            responseStatusCode: 409
          })
        }
        // The post is saved; a retry with the same key sends it (or answers
        // with it). The client locks the draft under its key on a 503, where a
        // 400 would let an edit post it again under a new key.
        if (error instanceof StatusPublishFailedError || statusSaved) {
          const failure =
            error instanceof StatusPublishFailedError
              ? error
              : new StatusPublishFailedError(Boolean(idempotencyKey))
          if (failure !== error) {
            logger.error(
              { err: toLoggableError(error) },
              'createStatus: request failed after the status was saved'
            )
          }
          return apiResponse({
            req,
            allowedMethods: CORS_HEADERS,
            data: { error: failure.message },
            responseStatusCode: 503
          })
        }
        logger.error(
          { err: toLoggableError(error) },
          'createStatus: request failed'
        )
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
