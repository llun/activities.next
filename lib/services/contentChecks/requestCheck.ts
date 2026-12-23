import type { z } from 'zod'

import { safeRemoteFetch } from '@/lib/utils/safeRemoteFetch'

import { ContentCheckUnavailableError } from './verdict'

const MAX_ANSWER_BYTES = 1024 * 1024

/**
 * Posts `body` to a configured check service and answers with its parsed
 * JSON. Anything but a well-formed 200 is a `ContentCheckUnavailableError`.
 */
export const requestCheck = async <Answer>({
  name,
  endpoint,
  apiKey,
  body,
  schema,
  timeoutMs
}: {
  name: string
  endpoint: string
  apiKey: string
  body: unknown
  schema: z.ZodType<Answer>
  timeoutMs: number
}): Promise<Answer> => {
  let response
  try {
    response = await safeRemoteFetch({
      url: endpoint,
      reuseConnections: true,
      // The body is a member's post: it goes to the configured host only.
      allowCrossHostRedirects: false,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body),
      timeoutInMilliseconds: timeoutMs,
      maxBodyBytes: MAX_ANSWER_BYTES
    })
  } catch (error) {
    throw new ContentCheckUnavailableError(
      `The ${name} check could not be reached: ${error instanceof Error ? error.message : 'unknown error'}`
    )
  }
  if (response.statusCode !== 200) {
    throw new ContentCheckUnavailableError(
      `The ${name} check answered with status ${response.statusCode}`
    )
  }
  let json: unknown
  try {
    json = JSON.parse(response.body)
  } catch {
    json = undefined
  }
  const answer = schema.safeParse(json)
  if (!answer.success) {
    throw new ContentCheckUnavailableError(
      `The ${name} check answered something unusable`
    )
  }
  return answer.data
}
