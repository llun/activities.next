import { z } from 'zod'

import { getBillingConfig } from '@/lib/config/billing'
import { safeRemoteFetch } from '@/lib/utils/safeRemoteFetch'

const API = 'https://api.stripe.com/v1'
// Pinned, so an answer keeps its shape whatever version the Stripe account
// defaults to. Managed Payments needs 2025-03-31.basil or later.
const API_VERSION = '2026-12-16.endive'
const TIMEOUT_MS = 8_000
const MAX_ANSWER_BYTES = 2 * 1024 * 1024

export class StripeError extends Error {
  constructor(
    message: string,
    // Null when Stripe could not be reached.
    readonly status: number | null,
    readonly code: string | null = null
  ) {
    super(message)
    this.name = 'StripeError'
  }
}

export type StripeParams = {
  [key: string]:
    | string
    | number
    | boolean
    | null
    | undefined
    | StripeParams
    | (string | StripeParams)[]
}

/** Stripe's form encoding: `{ a: [{ b: 1 }] }` is `a[0][b]=1`. */
export const encodeStripeParams = (params: StripeParams): string => {
  const form = new URLSearchParams()
  const add = (key: string, value: StripeParams[string]) => {
    if (value === undefined || value === null) return
    if (typeof value !== 'object') {
      form.append(key, String(value))
      return
    }
    for (const [name, inner] of Object.entries(value)) {
      add(`${key}[${name}]`, inner)
    }
  }
  for (const [key, value] of Object.entries(params)) add(key, value)
  return form.toString()
}

const ErrorAnswer = z.object({
  error: z.object({ code: z.string().nullish(), type: z.string().nullish() })
})

/**
 * Calls the Stripe API with the configured key and answers with what `schema`
 * keeps of the reply. Throws a `StripeError` for anything else. Its message
 * never holds Stripe's own, which can quote what was sent.
 */
export const requestStripe = async <Answer>(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  schema: z.ZodType<Answer>,
  params: StripeParams = {},
  // Stripe answers a repeated key with the first answer for a day.
  idempotencyKey?: string
): Promise<Answer> => {
  const { secretKey } = getBillingConfig()
  if (!secretKey) throw new StripeError('Stripe is not set up', null)

  const encoded = encodeStripeParams(params)
  const isPost = method === 'POST'
  const what = `Stripe ${method} ${path.split('/')[0]}`
  let response
  try {
    response = await safeRemoteFetch({
      url: `${API}/${path}${encoded && !isPost ? `?${encoded}` : ''}`,
      method,
      reuseConnections: true,
      allowCrossHostRedirects: false,
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Stripe-Version': API_VERSION,
        ...(isPost
          ? { 'Content-Type': 'application/x-www-form-urlencoded' }
          : {}),
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {})
      },
      ...(isPost ? { body: encoded } : {}),
      timeoutInMilliseconds: TIMEOUT_MS,
      maxBodyBytes: MAX_ANSWER_BYTES
    })
  } catch (error) {
    throw new StripeError(
      `${what} could not be sent: ${error instanceof Error ? error.message : 'unknown error'}`,
      null
    )
  }

  let json: unknown
  try {
    json = JSON.parse(response.body)
  } catch {
    json = undefined
  }
  if (response.statusCode !== 200) {
    const error = ErrorAnswer.safeParse(json).data?.error
    const code = error?.code ?? error?.type ?? null
    throw new StripeError(
      `${what} was answered with ${response.statusCode}${code ? ` (${code})` : ''}`,
      response.statusCode,
      code
    )
  }
  const answer = schema.safeParse(json)
  if (!answer.success) {
    throw new StripeError(`${what} was answered with something unusable`, 200)
  }
  return answer.data
}
