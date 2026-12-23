import { NextRequest } from 'next/server'

import { getBillingConfig } from '@/lib/config/billing'
import { getDatabase } from '@/lib/database'
import {
  StripeEvent,
  handleStripeEvent
} from '@/lib/services/billing/stripe/handleEvent'
import { isStripeSignatureValid } from '@/lib/services/billing/stripe/signature'
import {
  isRequestBodyTooLargeError,
  readRequestTextWithLimit
} from '@/lib/utils/boundedRequestBody'
import { logger } from '@/lib/utils/logger'
import {
  HTTP_STATUS,
  type StatusCode,
  apiErrorResponse,
  apiResponse
} from '@/lib/utils/response'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

export const dynamic = 'force-dynamic'

// An event carries a whole invoice or subscription.
const MAX_EVENT_BYTES = 1024 * 1024

const parseEvent = (payload: string) => {
  try {
    return StripeEvent.safeParse(JSON.parse(payload)).data ?? null
  } catch {
    return null
  }
}

/**
 * Where Stripe reports payments. The signature over the raw body is the only
 * credential. Any answer but a 200 makes Stripe send the event again, for
 * three days.
 */
export const POST = traceApiRoute('stripeWebhook', async (req: NextRequest) => {
  const refuse = (status: StatusCode) => apiErrorResponse(status)
  const { secretKey, webhookSecret } = getBillingConfig()
  if (!secretKey || !webhookSecret) return refuse(HTTP_STATUS.NOT_FOUND)

  let payload: string
  try {
    payload = await readRequestTextWithLimit(req, MAX_EVENT_BYTES)
  } catch (error) {
    if (!isRequestBodyTooLargeError(error)) throw error
    return refuse(HTTP_STATUS.PAYLOAD_TOO_LARGE)
  }
  const signature = req.headers.get('stripe-signature')
  if (!isStripeSignatureValid(payload, signature, webhookSecret)) {
    return refuse(HTTP_STATUS.BAD_REQUEST)
  }
  const event = parseEvent(payload)
  if (!event) return refuse(HTTP_STATUS.BAD_REQUEST)

  const database = getDatabase()
  if (!database) return refuse(HTTP_STATUS.INTERNAL_SERVER_ERROR)

  const done = () =>
    apiResponse({ req, allowedMethods: [], data: { success: true } })
  const record = { provider: 'stripe', eventId: event.id } as const
  if ((await database.getBillingEventStatus(record)) === 'done') return done()
  await database.saveBillingEvent({
    ...record,
    type: event.type,
    status: 'received'
  })
  try {
    const accountId = await handleStripeEvent(database, event)
    await database.saveBillingEvent({
      ...record,
      type: event.type,
      status: 'done',
      accountId
    })
    return done()
  } catch (error) {
    const err = toLoggableError(error)
    logger.error({
      message: 'A Stripe event could not be applied; Stripe sends it again',
      eventId: event.id,
      type: event.type,
      err
    })
    await database.saveBillingEvent({
      ...record,
      type: event.type,
      status: 'failed',
      error: err.message
    })
    return refuse(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  }
})
