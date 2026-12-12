export const EXPIRED_SIGN_IN_LINK_MESSAGE =
  'This sign-in link has expired. Go back to the app and start signing in again.'

export const REFRESHED_SIGN_IN_LINK_MESSAGE =
  'This sign-in link expired, so we refreshed it. Please sign in again.'

export const isInvalidSignatureError = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') return false
  return Reflect.get(error, 'error') === 'invalid_signature'
}

/**
 * better-auth's answer to a correct password on an account whose email is not
 * confirmed yet. It comes only after the password matched, so naming it tells
 * nothing about which accounts exist.
 */
export const isEmailNotVerifiedError = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') return false
  return Reflect.get(error, 'code') === 'EMAIL_NOT_VERIFIED'
}

export const EMAIL_NOT_VERIFIED_TITLE = 'Confirm your email first'

export const signInErrorMessage = (
  error: { message?: string } | null | undefined
): string => {
  if (isInvalidSignatureError(error)) {
    return EXPIRED_SIGN_IN_LINK_MESSAGE
  }
  if (error?.message) {
    return error.message
  }
  return 'Sign in failed'
}

/** Shown when sign-up lands here because no confirmation email is sent. */
export const SIGNED_UP_MESSAGE = 'Your account is ready. Sign in to continue.'
