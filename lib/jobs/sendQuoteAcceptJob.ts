import { z } from 'zod'

import { sendQuoteAccept } from '@/lib/activities'
import { getActorPerson } from '@/lib/activities/getActorPerson'
import { createJobHandle } from '@/lib/jobs/createJobHandle'
import { SEND_QUOTE_ACCEPT_JOB_NAME } from '@/lib/jobs/names'
import { canFederateWithDomain } from '@/lib/services/federation/domainPolicy'
import { getFederationSigningActor } from '@/lib/services/federation/getFederationSigningActor'
import { JobHandle } from '@/lib/services/queue/type'
import { isBlueskyHostUrl } from '@/lib/utils/blueskyHost'
import { isBlueskyId } from '@/lib/utils/blueskyId'
import { withSpan } from '@/lib/utils/trace'

export const JobData = z.object({
  // The quoted author (inbox owner) who approves the quote.
  actorId: z.string(),
  // The quoter we reply to.
  quotingActorId: z.string(),
  // The received QuoteRequest fields, echoed back as the Accept `object`.
  quoteRequestId: z.string(),
  quotedStatusId: z.string(),
  instrumentId: z.string(),
  // The hosted QuoteAuthorization stamp id (the Accept `result`).
  stampId: z.string()
})

// Author side of the handshake: send Accept + the hosted stamp to the quoter.
export const sendQuoteAcceptJob: JobHandle = createJobHandle(
  SEND_QUOTE_ACCEPT_JOB_NAME,
  async (database, message) => {
    await withSpan('job', 'sendQuoteAccept', {}, async () => {
      const {
        actorId,
        quotingActorId,
        quoteRequestId,
        quotedStatusId,
        instrumentId,
        stampId
      } = JobData.parse(message.data)

      if (
        isBlueskyId(quotingActorId) ||
        isBlueskyHostUrl(quotingActorId) ||
        isBlueskyId(quotedStatusId) ||
        isBlueskyHostUrl(quotedStatusId)
      ) {
        return
      }
      if (!(await canFederateWithDomain(database, quotingActorId))) {
        return
      }

      const currentActor = await database.getActorFromId({ id: actorId })
      if (!currentActor) {
        return
      }
      const signingActor = await getFederationSigningActor(
        database,
        currentActor
      )

      const person = await getActorPerson({
        actorId: quotingActorId,
        signingActor
      })
      const inbox = person?.inbox ?? `${quotingActorId}/inbox`

      await sendQuoteAccept({
        currentActor,
        inbox,
        quoteRequest: {
          id: quoteRequestId,
          type: 'QuoteRequest',
          actor: quotingActorId,
          object: quotedStatusId,
          instrument: instrumentId
        },
        stampId
      })
    })
  }
)
