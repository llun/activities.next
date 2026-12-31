import crypto from 'crypto'

import { getConfig } from '@/lib/config'
import { timingSafeStringEqual } from '@/lib/utils/timingSafeStringEqual'

// Keeps this signature from standing for anything else keyed with the same
// server secret.
const SIGNATURE_CONTEXT = 'confirm-account'

const signatureOf = (storedCode: string): string =>
  crypto
    .createHmac('sha256', getConfig().secretPhase)
    .update(`${SIGNATURE_CONTEXT}:${storedCode}`)
    .digest('base64url')

/**
 * The sign-up confirmation code as it is mailed: the code the account row
 * holds, a dot, and its HMAC-SHA256 keyed with the server secret
 * (`secretPhase`).
 *
 * `accounts.verificationCode` stays readable because a resend mails the same
 * link again, so the stored value must not be enough to confirm the account:
 * whoever reads the database lacks the secret that signs it. Base64url has no
 * dot, so the last dot always starts the signature.
 */
export const signConfirmationCode = (storedCode: string): string =>
  `${storedCode}.${signatureOf(storedCode)}`

/**
 * The stored code of a mailed one, to look the account up with, or null when
 * the signature is missing or not this server's.
 */
export const readConfirmationCode = (mailedCode: string): string | null => {
  const separator = mailedCode.lastIndexOf('.')
  if (separator < 1) return null

  const storedCode = mailedCode.slice(0, separator)
  const signature = mailedCode.slice(separator + 1)
  return timingSafeStringEqual(signature, signatureOf(storedCode))
    ? storedCode
    : null
}
