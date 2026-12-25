import { trace } from '@opentelemetry/api'

import { getInboxJobId } from '@/app/api/inbox/getInboxJobId'
import { compactActivityPub } from '@/lib/activities/jsonld'
import { StatusActivity } from '@/lib/activities/statusAction'
import { RELAY_ANNOUNCE_JOB_NAME } from '@/lib/jobs/names'
import { isLocalDomain } from '@/lib/services/domains/localDomains'
import { canFederateWithDomain } from '@/lib/services/federation/domainPolicy'
import { scheduleFollowersSync } from '@/lib/services/federation/followersSync/inbound'
import { withSigningDomain } from '@/lib/services/federation/getFederationSigningActor'
import { rethrowIfFederationPolicyUnavailable } from '@/lib/services/federation/policyUnavailable'
import { ActivityPubVerifySenderGuard } from '@/lib/services/guards/ActivityPubVerifyGuard'
import { headerHost } from '@/lib/services/guards/headerHost'
import {
  annotateInboxRejection,
  getActivityTraceAttributes
} from '@/lib/services/guards/inboxRejectionTrace'
import { publishSurfacingErrors } from '@/lib/services/queue/publishSurfacingErrors'
import { AnnounceAction } from '@/lib/types/activitypub/activities'
import {
  extractActivityPubId,
  isSameActivityPubOrigin,
  normalizeActorId
} from '@/lib/utils/activitypub'
import { HttpMethod } from '@/lib/utils/http-headers'
import { logger } from '@/lib/utils/logger'
import {
  DEFAULT_202,
  ERROR_400,
  ERROR_403,
  ERROR_500,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'
import { isRecord } from '@/lib/utils/typeGuards'

import { getForwardedJobMessage } from './getForwardedJobMessage'
import { getJobMessage } from './getJobMessage'
import { handleSharedInboxRelationshipActivity } from './handleRelationshipActivity'

const getHostFromUrl = (value: string): string | undefined => {
  try {
    return new URL(value).host || undefined
  } catch {
    return undefined
  }
}

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.POST]

export const OPTIONS = defaultOptions(CORS_HEADERS)

export const POST = traceApiRoute(
  'sharedInbox',
  ActivityPubVerifySenderGuard(
    async (
      request,
      { activityBody, database, forwarded, verifiedSenderActorId }
    ) => {
      // FEP-8fcf: handled after the response, never failing this request.
      scheduleFollowersSync(request, { database, verifiedSenderActorId })
      let retryableOnError = false
      try {
        // Canonicalise the activity (and its embedded object) via JSON-LD
        // compaction before matching on `type`/`object.type`, so dialect
        // variations (array/IRI types, single vs array recipients, inline id
        // references) collapse to the predictable shape the job matcher expects.
        const body = await compactActivityPub(activityBody)
        // Validate the sender identity from the original (pre-compaction) body. A
        // malformed `actor` (empty string, number, bare object) must be rejected
        // as a bad request rather than turned into a relative-reference artifact
        // (e.g. `./`) by compaction's IRI resolution.
        const actor = isRecord(activityBody)
          ? extractActivityPubId(activityBody.actor)
          : undefined

        const validationErrors: string[] = []
        if (!isRecord(body)) {
          validationErrors.push('compacted_body_not_an_object')
        } else {
          if (typeof body.id !== 'undefined' && typeof body.id !== 'string') {
            validationErrors.push('invalid_id')
          }
          if (typeof body.type !== 'string') {
            validationErrors.push(
              typeof body.type === 'undefined' ? 'missing_type' : 'invalid_type'
            )
          }
        }
        if (!actor) {
          validationErrors.push('missing_actor')
        } else if (!normalizeActorId(actor)) {
          validationErrors.push('invalid_actor')
        }

        // The guard enforces signed POST actors; keep route validation before casting unknown JSON.
        if (
          validationErrors.length > 0 ||
          !isRecord(body) ||
          (typeof body.id !== 'undefined' && typeof body.id !== 'string') ||
          typeof body.type !== 'string' ||
          !actor ||
          !normalizeActorId(actor)
        ) {
          const validationErrorStr =
            validationErrors.join(', ') || 'invalid_activity_body'
          annotateInboxRejection('invalid_activity_body', {
            error: validationErrorStr,
            sender_actor_id: verifiedSenderActorId,
            ...getActivityTraceAttributes(activityBody)
          })
          logger.warn({
            message: 'Invalid activity body received in shared inbox',
            error: validationErrorStr,
            senderActorId: verifiedSenderActorId,
            activityActor: actor,
            activityType:
              isRecord(body) && typeof body.type === 'string'
                ? body.type
                : isRecord(activityBody) &&
                    typeof activityBody.type === 'string'
                  ? activityBody.type
                  : undefined,
            activityId:
              isRecord(body) && typeof body.id === 'string'
                ? body.id
                : isRecord(activityBody) && typeof activityBody.id === 'string'
                  ? activityBody.id
                  : undefined
          })
          return apiResponse({
            req: request,
            allowedMethods: CORS_HEADERS,
            data: ERROR_400,
            responseStatusCode: 400
          })
        }
        const activity = { ...body, actor } as unknown as StatusActivity
        if (!(await canFederateWithDomain(database, activity.actor))) {
          annotateInboxRejection('domain_not_federatable', {
            actor_id: activity.actor,
            sender_actor_id: verifiedSenderActorId,
            ...getActivityTraceAttributes(activity)
          })
          return apiResponse({
            req: request,
            allowedMethods: CORS_HEADERS,
            data: ERROR_403,
            responseStatusCode: 403
          })
        }

        // Swallow activities from a suspended remote actor: acknowledge with 202
        // but never queue them. A 403 would leak the moderation decision back to
        // the sender.
        const senderStates = await database.getModerationStatesForActors({
          actorIds: [verifiedSenderActorId]
        })
        if (senderStates.get(verifiedSenderActorId)?.suspendedAt) {
          return apiResponse({
            req: request,
            allowedMethods: CORS_HEADERS,
            data: DEFAULT_202,
            responseStatusCode: 202
          })
        }

        // A FORWARDED delivery (HTTP signer !== activity actor — AP §7.1.2
        // inbox forwarding, e.g. Mastodon fanning a reply's Create/Delete out
        // to the thread owner's followers) carries an unverified payload. It
        // must never reach the payload-trusting pipeline below; route it to
        // the origin re-fetch job instead, and answer 202 either way —
        // Mastodon treats a 4xx here as an unsalvageable delivery failure.
        if (forwarded) {
          const forwardedJobMessage = getForwardedJobMessage(activity)
          if (forwardedJobMessage) {
            await publishSurfacingErrors(
              await withSigningDomain(
                database,
                forwardedJobMessage,
                headerHost(request.headers)
              )
            )
          } else {
            annotateInboxRejection('forwarded_activity_dropped', {
              activity_id: activity.id,
              activity_type: activity.type,
              sender_actor_id: verifiedSenderActorId
            })
          }
          return apiResponse({
            req: request,
            allowedMethods: CORS_HEADERS,
            data: DEFAULT_202,
            responseStatusCode: 202
          })
        }

        // A relay forwards third-party posts as an Announce signed by the relay
        // itself (so the signer === actor check already passed). When the verified
        // sender is an accepted relay, route its Announce to the relay-ingest job
        // (which re-fetches the wrapped note from origin and federates it) instead
        // of the normal boost path — we never want a relay-attributed Announce row.
        if (activity.type === AnnounceAction) {
          const relay = await database.getRelayByActorId({
            actorId: verifiedSenderActorId
          })
          // Any Announce from a KNOWN relay is relay traffic, never a normal
          // boost. Accepted relays are ingested into the Federated timeline; a
          // known-but-not-accepted relay (pending/rejected/unsubscribed) is
          // acknowledged without falling through to the boost path, so it can
          // never create a relay-attributed Announce row.
          if (relay) {
            if (
              relay.state === 'accepted' &&
              activity.id &&
              isSameActivityPubOrigin(activity.id, verifiedSenderActorId) &&
              !(await isLocalDomain(database, activity.id))
            ) {
              await publishSurfacingErrors({
                id: getInboxJobId(activity.id),
                name: RELAY_ANNOUNCE_JOB_NAME,
                data: activity
              })
            }
            return apiResponse({
              req: request,
              allowedMethods: CORS_HEADERS,
              data: DEFAULT_202,
              responseStatusCode: 202
            })
          }
        }

        const jobMessage = getJobMessage(activity, verifiedSenderActorId)
        if (!jobMessage) {
          retryableOnError = true
          const outcome = await handleSharedInboxRelationshipActivity({
            database,
            activity: { ...body, actor },
            verifiedSenderActorId
          })
          retryableOnError = false

          if (outcome.kind === 'handled') {
            return apiResponse({
              req: request,
              allowedMethods: CORS_HEADERS,
              data: DEFAULT_202,
              responseStatusCode: 202
            })
          }

          if (outcome.kind === 'forbidden') {
            annotateInboxRejection(outcome.rejectReason, {
              verified_sender: outcome.verifiedSender,
              ...getActivityTraceAttributes(activity),
              activity_actor: outcome.activityActor
            })
            return apiResponse({
              req: request,
              allowedMethods: CORS_HEADERS,
              data: ERROR_403,
              responseStatusCode: 403
            })
          }

          if (
            outcome.kind === 'not_found' ||
            (outcome.kind === 'ignored' && outcome.rejectReason)
          ) {
            annotateInboxRejection(outcome.rejectReason!, {
              sender_actor_id: verifiedSenderActorId,
              ...getActivityTraceAttributes(activity)
            })
            return apiResponse({
              req: request,
              allowedMethods: CORS_HEADERS,
              data: DEFAULT_202,
              responseStatusCode: 202
            })
          }

          // One fixed line per dropped activity, so the shapes this inbox does
          // not know can be counted.
          const traceAttributes = getActivityTraceAttributes(activity)
          annotateInboxRejection('unsupported_activity_shape', {
            sender_actor_id: verifiedSenderActorId,
            ...traceAttributes
          })
          logger.info({
            message: 'Shared inbox dropped unsupported activity shape',
            activityType: traceAttributes.activity_type?.slice(0, 100),
            objectType: traceAttributes.activity_object_type?.slice(0, 100),
            senderHost: getHostFromUrl(verifiedSenderActorId)
          })
          return apiResponse({
            req: request,
            allowedMethods: CORS_HEADERS,
            data: DEFAULT_202,
            responseStatusCode: 202
          })
        }

        await publishSurfacingErrors(
          await withSigningDomain(
            database,
            jobMessage,
            headerHost(request.headers)
          )
        )
        return apiResponse({
          req: request,
          allowedMethods: CORS_HEADERS,
          data: DEFAULT_202,
          responseStatusCode: 202
        })
      } catch (error) {
        // A 5xx, so the sender retries; every other failure here is a 400.
        rethrowIfFederationPolicyUnavailable(error)
        const span = trace.getActiveSpan()
        const err = error instanceof Error ? error : new Error(String(error))
        span?.recordException(err)
        annotateInboxRejection('handler_exception', {
          sender_actor_id: verifiedSenderActorId,
          ...getActivityTraceAttributes(activityBody),
          error: err.message
        })
        logger.error({
          err: toLoggableError(error),
          message: 'Shared inbox handler threw',
          senderActorId: verifiedSenderActorId
        })
        return apiResponse({
          req: request,
          allowedMethods: CORS_HEADERS,
          data: retryableOnError ? ERROR_500 : ERROR_400,
          responseStatusCode: retryableOnError ? 500 : 400
        })
      }
    },
    CORS_HEADERS
  )
)
