import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH
} from '@/lib/services/auth/constants'
import { isSafeInternalPath } from '@/lib/utils/isSafeInternalPath'

import { throwApiError } from './http'

export interface RemoteFollowParams {
  account: string
  target: string
}

export interface RemoteFollowResponse {
  url: string
}

/**
 * Resolves where to send a logged-out visitor so they can follow a local
 * account from their own fediverse server. The lookup runs server-side (the
 * visitor's WebFinger document is not readable from the browser), and the
 * returned URL is always absolute and https.
 */
export const getRemoteFollowUrl = async ({
  account,
  target
}: RemoteFollowParams): Promise<string> => {
  const params = new URLSearchParams({ account, target })
  const response = await fetch(`/api/v1/remote-follow?${params.toString()}`, {
    method: 'GET',
    headers: {
      Accept: 'application/json'
    }
  })
  if (!response.ok) {
    await throwApiError(response, 'Unable to reach that server')
  }

  const data = await response.json()
  if (typeof data?.url !== 'string') {
    throw new Error('Unable to reach that server')
  }
  return data.url
}

export interface RequestEmailChangeParams {
  newEmail: string
  /**
   * The account's current password. Always required: an account without a
   * password cannot change its address (the route refuses it), so the form
   * only renders for a password account.
   */
  currentPassword?: string
}

export interface RequestEmailChangeResponse {
  message: string
}

export const requestEmailChange = async ({
  newEmail,
  currentPassword
}: RequestEmailChangeParams): Promise<RequestEmailChangeResponse> => {
  const response = await fetch('/api/v1/accounts/email', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ newEmail, currentPassword })
  })
  if (!response.ok) {
    await throwApiError(response, 'Failed to request email change')
  }
  return response.json()
}

export interface UpdateAccountNameParams {
  name: string
}

export interface UpdateAccountNameResponse {
  success: boolean
}

export const updateAccountName = async ({
  name
}: UpdateAccountNameParams): Promise<UpdateAccountNameResponse> => {
  const response = await fetch('/api/v1/accounts/name', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ name })
  })
  if (!response.ok) {
    await throwApiError(response, 'Failed to update name')
  }
  return response.json()
}

export interface UpdateAccountBirthDateParams {
  /** `YYYY-MM-DD`, or `''` to clear it. */
  birthDate: string
}

export interface UpdateAccountBirthDateResponse {
  success: boolean
}

export const updateAccountBirthDate = async ({
  birthDate
}: UpdateAccountBirthDateParams): Promise<UpdateAccountBirthDateResponse> => {
  const response = await fetch('/api/v1/accounts/birthdate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ birthDate })
  })
  if (!response.ok) {
    await throwApiError(response, 'Failed to update birthdate')
  }
  return response.json()
}

export interface ChangeAccountPasswordParams {
  currentPassword: string
  newPassword: string
  /** Revoke connected apps' OAuth tokens too. Defaults to true on the server. */
  signOutApps?: boolean
}

export interface ChangeAccountPasswordResponse {
  success: boolean
  message?: string
}

export const changeAccountPassword = async ({
  currentPassword,
  newPassword,
  signOutApps
}: ChangeAccountPasswordParams): Promise<ChangeAccountPasswordResponse> => {
  const response = await fetch('/api/v1/accounts/password', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ currentPassword, newPassword, signOutApps })
  })
  if (!response.ok) {
    await throwApiError(response, 'Failed to change password')
  }
  return response.json()
}

export interface RequestPasswordResetParams {
  email: string
}

export interface RequestPasswordResetResponse {
  success: boolean
  message: string
}

export const requestPasswordReset = async ({
  email
}: RequestPasswordResetParams): Promise<RequestPasswordResetResponse> => {
  const response = await fetch('/api/v1/accounts/password/reset/request', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ email })
  })
  if (!response.ok) {
    await throwApiError(response, 'Failed to request password reset')
  }
  return response.json()
}

/** The sign-up form's fields, as `POST /api/v1/accounts` names them. */
export type SignUpField =
  'username' | 'name' | 'email' | 'password' | 'agreement'

export type SignUpResult =
  /** Created: `next` is where the server sent the browser (path and query). */
  | { type: 'created'; next: string }
  /** Refused field by field (422): one readable message per field. */
  | { type: 'invalid'; fieldErrors: Partial<Record<SignUpField, string>> }

const SIGN_UP_FIELDS: SignUpField[] = [
  'username',
  'name',
  'email',
  'password',
  'agreement'
]

interface SignUpErrorDetail {
  error?: unknown
  description?: unknown
}

// The server answers with Mastodon's codes and, for schema failures, Zod's own
// wording ("Too big: expected string to have <=50 characters"); the form says
// what to do instead. A message the server wrote for people (the username rules) is
// kept.
const signUpFieldMessage = (
  field: SignUpField,
  { error, description }: SignUpErrorDetail
): string => {
  const code = typeof error === 'string' ? error : ''
  const text = typeof description === 'string' ? description : ''
  if (field === 'email') {
    if (code === 'ERR_TAKEN')
      return 'An account already uses this email. Sign in, or reset your password.'
    if (code === 'ERR_BLOCKED')
      return "This server doesn't take sign-ups from this email address."
    return 'Enter a full email address, like name@example.com.'
  }
  if (field === 'password')
    return `Use ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters.`
  if (field === 'agreement') return 'Agree to the terms to sign up.'
  if (field === 'name') return 'Use 255 characters or fewer.'
  if (code === 'ERR_TAKEN') return 'This username is taken. Try another one.'
  if (/^Username /.test(text)) return text
  if (/too big|too_big|at most|<=/i.test(text))
    return 'Use 50 characters or fewer.'
  return 'Choose a username.'
}

/**
 * Creates an account from the sign-up form, as the form itself would post it,
 * so the server answers as it does to the browser, except that success names
 * the next page (`{ next }`) instead of redirecting to it. A refusal is a 422
 * with Mastodon's `details` per field. Anything else throws.
 */
export const signUp = async (form: FormData): Promise<SignUpResult> => {
  const response = await fetch('/api/v1/accounts', {
    method: 'POST',
    // The web form's answer rather than the API's, which needs an app token;
    // the second header asks for the next page by name, not a redirect.
    headers: { Accept: 'text/html', 'X-Sign-Up-Form': '1' },
    body: form
  })
  if (response.ok) {
    const data = await response.json().catch(() => undefined)
    const next = data && typeof data.next === 'string' ? data.next : ''
    // Only a page of this site.
    return {
      type: 'created',
      next: isSafeInternalPath(next) ? next : '/auth/signin'
    }
  }
  if (response.status === 422) {
    const data = await response.json().catch(() => undefined)
    const details: Record<string, unknown> =
      data && typeof data.details === 'object' && data.details
        ? data.details
        : {}
    const fieldErrors: Partial<Record<SignUpField, string>> = {}
    for (const field of SIGN_UP_FIELDS) {
      const entries = details[field]
      if (!Array.isArray(entries) || entries.length === 0) continue
      fieldErrors[field] = signUpFieldMessage(field, entries[0] ?? {})
    }
    if (Object.keys(fieldErrors).length > 0) {
      return { type: 'invalid', fieldErrors }
    }
  }
  if (response.status === 429) {
    // A domain takes only so many sign-ups from one address in a day.
    throw new Error(
      Number(response.headers.get('Retry-After')) > 60 * 60
        ? 'Too many accounts were created from your network today. Try again tomorrow.'
        : 'Too many requests. Try again in a few minutes.'
    )
  }
  await throwApiError(response, "Couldn't create your account")
  // throwApiError always throws; this keeps the return type honest.
  throw new Error("Couldn't create your account")
}

export interface RequestConfirmationEmailResponse {
  message: string
}

/**
 * Asks for the confirmation email again by address, signed out. The answer is
 * the same whether or not an account is waiting on that address.
 */
export const requestConfirmationEmail = async ({
  email
}: {
  email: string
}): Promise<RequestConfirmationEmailResponse> => {
  const response = await fetch('/api/v1/accounts/confirmation/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email })
  })
  // The browser's email check lets `name@example` through; the server's
  // does not, and its answer is only "Bad Request".
  if (response.status === 400) {
    throw new Error('Enter a full email address, like name@example.com.')
  }
  if (response.status === 429) {
    throw new Error('Too many requests. Try again in a few minutes.')
  }
  if (!response.ok) {
    await throwApiError(response, "Couldn't send the email")
  }
  return response.json()
}

export interface ResetPasswordParams {
  code: string
  newPassword: string
}

export interface ResetPasswordResponse {
  success: boolean
  message: string
}

export const resetPassword = async ({
  code,
  newPassword
}: ResetPasswordParams): Promise<ResetPasswordResponse> => {
  const response = await fetch('/api/v1/accounts/password/reset', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ code, newPassword })
  })
  if (!response.ok) {
    await throwApiError(response, 'Failed to reset password')
  }
  return response.json()
}

export interface OAuthConsentResponse {
  redirect?: boolean
  url?: string
  // Legacy shape from the original custom consent handler.
  redirect_uri?: string
}

export type ConsentResponse = OAuthConsentResponse

export interface SubmitOAuthConsentParams {
  accept: boolean
  scope?: string
  oauth_query: string
}

export type OAuthConsentAction = 'approve' | 'deny'

export const submitOAuthConsent = async ({
  accept,
  scope,
  oauth_query
}: SubmitOAuthConsentParams): Promise<OAuthConsentResponse> => {
  const response = await fetch('/api/auth/oauth2/consent', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      accept,
      ...(scope !== undefined ? { scope } : {}),
      oauth_query
    })
  })
  if (!response.ok) {
    await throwApiError(response, 'Failed to submit consent')
  }
  return response.json()
}
