import crypto from 'node:crypto'

import { timingSafeStringEqual } from '@/lib/utils/timingSafeStringEqual'

const TOLERANCE_SECONDS = 5 * 60

/**
 * Whether `payload` (the raw body, byte for byte) was signed by Stripe with
 * the endpoint's `secret` within the last five minutes. The header reads
 * `t=<seconds>,v1=<hex>`, with more than one `v1` while a secret is replaced.
 */
export const isStripeSignatureValid = (
  payload: string,
  header: string | null,
  secret: string,
  now: number = Date.now()
): boolean => {
  if (!header) return false
  const entries = header.split(',').map((entry) => {
    const [name, ...value] = entry.trim().split('=')
    return { name, value: value.join('=') }
  })
  const timestamp = entries.find(({ name }) => name === 't')?.value ?? ''
  if (!/^\d+$/.test(timestamp)) return false
  if (Math.abs(now / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) return false

  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${payload}`, 'utf8')
    .digest('hex')
  return entries
    .filter(({ name }) => name === 'v1')
    .some(({ value }) => timingSafeStringEqual(value, expected))
}
