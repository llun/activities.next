import { SpanStatusCode, trace } from '@opentelemetry/api'
import type { Receiver } from '@upstash/qstash'
import { memoize } from 'lodash'
import { NextRequest } from 'next/server'

import { Config, getConfig } from '@/lib/config'
import { headerHost } from '@/lib/services/guards/headerHost'
import { getQueue } from '@/lib/services/queue'
import { jobLogFields } from '@/lib/services/queue/jobLogFields'
import { JobMessage } from '@/lib/services/queue/type'
import {
  isRequestBodyTooLargeError,
  readRequestTextWithLimit
} from '@/lib/utils/boundedRequestBody'
import { dynamicImport } from '@/lib/utils/dynamicImport'
import { HttpMethod } from '@/lib/utils/http-headers'
import { logger } from '@/lib/utils/logger'
import { apiErrorResponse, apiResponse } from '@/lib/utils/response'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { traceApiRoute } from '@/lib/utils/traceApiRoute'

// The signature covers the body, so the body is read before the caller is
// known to be QStash. 10 MiB is the largest message a pay-as-you-go QStash plan
// carries, far above any job this app publishes.
const QSTASH_MAX_BODY_BYTES = 10 * 1024 * 1024

const getReceiver = memoize(async (config: Config): Promise<Receiver> => {
  const { Receiver: QStashReceiver } = await dynamicImport<{
    Receiver: typeof Receiver
  }>('@upstash/qstash')
  return new QStashReceiver({
    currentSigningKey:
      config.queue?.type === 'qstash' ? config.queue.currentSigningKey : '',
    nextSigningKey:
      config.queue?.type === 'qstash' ? config.queue.nextSigningKey : ''
  })
})

export const POST = traceApiRoute(
  'processQueueJob',
  async (request: NextRequest) => {
    const config = getConfig()
    if (config.queue?.type !== 'qstash') {
      return apiErrorResponse(404)
    }

    const signature = request.headers.get('upstash-signature')
    if (!signature) {
      return apiErrorResponse(400)
    }

    let body: string
    try {
      body = await readRequestTextWithLimit(request, QSTASH_MAX_BODY_BYTES)
    } catch (error) {
      if (!isRequestBodyTooLargeError(error)) throw error
      return apiErrorResponse(413)
    }

    const receiver = await getReceiver(config)

    const isValid = await receiver.verify({
      body,
      signature,
      url: `https://${headerHost(request.headers)}/api/v1/queue/qstash`
    })
    if (!isValid) {
      return apiErrorResponse(400)
    }

    let jsonBody: unknown
    try {
      jsonBody = JSON.parse(body)
    } catch {
      return apiResponse({
        req: request,
        allowedMethods: [HttpMethod.enum.POST],
        data: { error: 'Invalid JSON payload' },
        responseStatusCode: 400
      })
    }

    const retriedHeader = request.headers.get('upstash-retried')
    const retriedCount = retriedHeader ? parseInt(retriedHeader, 10) : 0
    const maxRetries = config.queue.maxRetries ?? 3

    try {
      logger.debug(
        { body: jsonBody, retriedCount },
        'Received message from qstash'
      )
      await getQueue().handle(jsonBody as JobMessage)
    } catch (e) {
      const span = trace.getActiveSpan()
      const err = toLoggableError(e)
      span?.recordException(err)
      span?.setStatus({
        code: SpanStatusCode.ERROR,
        message: err.message
      })

      if (retriedCount < maxRetries) {
        logger.warn({
          err,
          retriedCount,
          ...jobLogFields(jsonBody),
          message: 'Failed to process qstash message, returning 500 for retry'
        })
      } else {
        logger.error({
          err,
          retriedCount,
          ...jobLogFields(jsonBody),
          message:
            'QStash job failed terminally, returning 500 for native DLQ capture'
        })
      }

      return apiResponse({
        req: request,
        allowedMethods: [HttpMethod.enum.POST],
        data: {
          error: err.message,
          stack: err.stack ?? null
        },
        responseStatusCode: 500
      })
    }

    return apiResponse({
      req: request,
      allowedMethods: [HttpMethod.enum.POST],
      data: {}
    })
  }
)
