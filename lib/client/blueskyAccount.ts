import { throwApiError } from '@/lib/client/http'
import type {
  BlueskyAccountState,
  BlueskyHandleCheck
} from '@/lib/utils/blueskyAccount'
import {
  type BlueskyLabelPrefs,
  DEFAULT_BLUESKY_LABEL_PREFS
} from '@/lib/utils/blueskyLabels'

const send = async <T>(
  path: string,
  method: 'POST' | 'PATCH' | 'DELETE',
  fallback: string,
  body?: unknown
): Promise<T> => {
  const response = await fetch(`/api/v1/bluesky/account${path}`, {
    method,
    ...(body !== undefined
      ? {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        }
      : {})
  })
  if (!response.ok) await throwApiError(response, fallback)
  return response.json()
}

/** Returns the viewer's linked Bluesky account state, or null on failure. */
export const getBlueskyAccount =
  async (): Promise<BlueskyAccountState | null> => {
    const response = await fetch('/api/v1/bluesky/account', {
      method: 'GET',
      headers: { Accept: 'application/json' }
    })
    if (!response.ok) return null
    return response.json()
  }

/** The viewer's Bluesky label preferences; Bluesky's defaults on failure. */
export const getBlueskyLabelPreferences =
  async (): Promise<BlueskyLabelPrefs> => {
    try {
      const response = await fetch('/api/v1/bluesky/label-preferences', {
        method: 'GET',
        headers: { Accept: 'application/json' }
      })
      if (!response.ok) return DEFAULT_BLUESKY_LABEL_PREFS
      return await response.json()
    } catch {
      return DEFAULT_BLUESKY_LABEL_PREFS
    }
  }

/** Returns the Bluesky authorization URL to open. */
export const startBlueskySignIn = async (handle: string): Promise<string> =>
  (
    await send<{ url: string }>(
      '/oauth',
      'POST',
      'Unable to start Bluesky sign-in.',
      { handle }
    )
  ).url

export const linkBlueskyAppPassword = (
  identifier: string,
  password: string
): Promise<BlueskyAccountState> =>
  send('/app-password', 'POST', 'Unable to link the Bluesky account.', {
    identifier,
    password
  })

export const unlinkBlueskyAccount = (): Promise<BlueskyAccountState> =>
  send('', 'DELETE', 'Unable to unlink the Bluesky account.')

export const checkBlueskyHandle = (): Promise<BlueskyHandleCheck> =>
  send('/handle-check', 'POST', 'Unable to check the handle.')

export const setBlueskyInstanceHandle = (
  enabled: boolean
): Promise<BlueskyAccountState> =>
  send('/instance-handle', 'POST', 'Unable to update the server handle.', {
    enabled
  })

// The caller applies the value itself, so the answer's shape does not matter.
export const setBlueskyCrosspostByDefault = async (
  crosspostByDefault: boolean
): Promise<void> => {
  await send('', 'PATCH', 'Unable to update the Bluesky setting.', {
    crosspostByDefault
  })
}
