import { sendPollVotes } from '@/lib/activities'
import { AuthenticatedGuard } from '@/lib/services/guards/AuthenticatedGuard'
import { queuePollEndedNotification } from '@/lib/services/polls/queuePollEndedNotification'
import { canActorReadStatus } from '@/lib/services/statusAccess'
import { StatusType } from '@/lib/types/domain/status'
import { HttpMethod } from '@/lib/utils/http-headers'
import {
  ERROR_400,
  ERROR_404,
  ERROR_422,
  apiResponse,
  defaultOptions
} from '@/lib/utils/response'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

import { VotePollRequest } from './types'

const CORS_HEADERS = [HttpMethod.enum.OPTIONS, HttpMethod.enum.POST]

export const OPTIONS = defaultOptions(CORS_HEADERS)

export const POST = traceApiRoute(
  'voteToAccount',
  AuthenticatedGuard(async (req, context) => {
    const { database, currentActor } = context
    let body: unknown
    try {
      // This UI-only endpoint is JSON-only; Mastodon clients use
      // /api/v1/polls/:id/votes for form-encoded compatibility.
      body = await req.json()
    } catch {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_400,
        responseStatusCode: 400
      })
    }

    const parsed = VotePollRequest.safeParse(body)
    if (!parsed.success) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_422,
        responseStatusCode: 422
      })
    }

    const { statusId } = parsed.data
    const choices = [...new Set(parsed.data.choices)]

    const status = await database.getStatus({ statusId, withReplies: false })
    // An unreadable poll answers exactly like a missing one, as in
    // /api/v1/polls/:id/votes: without this, anyone signed in who knew a
    // followers-only or direct poll's id could vote in it and read the raw
    // status back.
    if (
      !status ||
      status.type !== StatusType.enum.Poll ||
      !(await canActorReadStatus({ database, status, currentActor }))
    ) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_404,
        responseStatusCode: 404
      })
    }

    if (Date.now() > status.endAt) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_422,
        responseStatusCode: 422
      })
    }

    const hasValidChoices = choices.every(
      (choice) => choice < status.choices.length
    )
    if (
      !hasValidChoices ||
      (status.pollType === 'oneOf' && choices.length > 1)
    ) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_422,
        responseStatusCode: 422
      })
    }

    const votesRecorded = await database.recordPollVotes({
      statusId,
      actorId: currentActor.id,
      choices
    })
    if (!votesRecorded) {
      return apiResponse({
        req,
        allowedMethods: CORS_HEADERS,
        data: ERROR_422,
        responseStatusCode: 422
      })
    }

    // A remote poll's local voters are known only now: queue its `poll`
    // notification for the deadline (one job per poll and deadline).
    await queuePollEndedNotification(status)
    await sendPollVotes({ currentActor, status, choices })

    // Return the locally-updated status WITHOUT syncing from the remote here.
    // `recordPollVotes` already incremented this instance's own
    // `poll_choices.totalVotes`, but the remote origin has almost certainly
    // not processed the vote we just delivered — so `syncRemotePoll` would
    // overwrite the local tallies with the origin's stale count and make the
    // voter watch their own vote vanish from the response. Reconciliation is
    // deferred to the next independent read: GET /api/v1/polls/:id is the one
    // path that syncs (timeline serialization never does), and clients issue
    // that per-poll GET when they re-render a poll, so the origin's
    // authoritative count is picked up once it reflects the vote.
    const updatedStatus = await database.getStatus({
      statusId,
      withReplies: false
    })
    return apiResponse({
      req,
      allowedMethods: CORS_HEADERS,
      data: { status: updatedStatus }
    })
  })
)
