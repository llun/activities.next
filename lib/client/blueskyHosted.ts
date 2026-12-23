import { throwApiError } from '@/lib/client/http'
import type {
  HostedBlueskyAccountState,
  HostedBlueskyAppPassword,
  HostedBlueskyCreatedAppPassword,
  HostedBlueskyMoveOutBlobsResult,
  HostedBlueskyMoveOutCancelResult,
  HostedBlueskyMoveOutFinishResult,
  HostedBlueskyMoveOutPreferencesResult,
  HostedBlueskyMoveOutRepoResult,
  HostedBlueskyMoveOutStartResult,
  HostedBlueskyMoveOutState,
  HostedBlueskyOAuthApp,
  HostedBlueskySpacesKeyReview
} from '@/lib/utils/blueskyHosted'

const HOSTED_PATH = '/api/v1/bluesky/hosted'
const MOVE_PATH = '/api/v1/bluesky/hosted/move'

const send = async <T>(
  path: string,
  method: 'POST' | 'PATCH' | 'DELETE',
  fallback: string,
  body?: unknown
): Promise<T> => {
  const response = await fetch(path, {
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

/** Returns the viewer's hosted Bluesky account state, or null on failure. */
export const getHostedBlueskyAccount =
  async (): Promise<HostedBlueskyAccountState | null> => {
    const response = await fetch(HOSTED_PATH, {
      method: 'GET',
      headers: { Accept: 'application/json' }
    })
    if (!response.ok) return null
    return response.json()
  }

export const createHostedBlueskyAccount = (
  handle: string
): Promise<HostedBlueskyAccountState> =>
  send(HOSTED_PATH, 'POST', 'Unable to create the hosted Bluesky account.', {
    handle
  })

export const updateHostedBlueskyAccount = (input: {
  handle?: string
  recoveryKeyDid?: string | null
  /** Required with `recoveryKeyDid`. */
  currentPassword?: string
  active?: boolean
}): Promise<HostedBlueskyAccountState> =>
  send(
    HOSTED_PATH,
    'PATCH',
    'Unable to update the hosted Bluesky account.',
    input
  )

export const deleteHostedBlueskyAccount = (
  confirmHandle: string
): Promise<HostedBlueskyAccountState> =>
  send(HOSTED_PATH, 'DELETE', 'Unable to delete the hosted Bluesky account.', {
    confirmHandle
  })

/** The stored move's progress and the account state, or null progress. */
export const getHostedBlueskyMoveOut =
  async (): Promise<HostedBlueskyMoveOutState> => {
    const response = await fetch(MOVE_PATH, {
      method: 'GET',
      headers: { Accept: 'application/json' }
    })
    if (!response.ok) await throwApiError(response, 'Unable to load the move.')
    return response.json()
  }

/** Creates the account on the destination server and stores the move. */
export const startHostedBlueskyMoveOut = (input: {
  pdsUrl: string
  handle: string
  email: string
  password: string
  /** The profile's own password, checked before anything is sent. */
  currentPassword: string
  inviteCode?: string
}): Promise<HostedBlueskyMoveOutStartResult> =>
  send(MOVE_PATH, 'POST', 'Unable to start the move.', {
    step: 'start',
    ...input
  })

/** Sends this server's repo to the destination server. */
export const sendHostedBlueskyMoveOutRepo =
  (): Promise<HostedBlueskyMoveOutRepoResult> =>
    send(MOVE_PATH, 'POST', 'Unable to copy your posts.', { step: 'repo' })

/** Copies one batch of missing blobs; pass the returned cursor until `done`. */
export const copyHostedBlueskyMoveOutBlobs = (
  input: { cursor?: string; limit?: number } = {}
): Promise<HostedBlueskyMoveOutBlobsResult> =>
  send(MOVE_PATH, 'POST', 'Unable to copy your media.', {
    step: 'blobs',
    ...input
  })

/** Copies the account's preferences to the destination server. */
export const copyHostedBlueskyMoveOutPreferences =
  (): Promise<HostedBlueskyMoveOutPreferencesResult> =>
    send(MOVE_PATH, 'POST', 'Unable to copy your settings.', {
      step: 'preferences'
    })

/** Switches the account's PLC identity to the destination server. */
export const finishHostedBlueskyMoveOut = (
  currentPassword: string
): Promise<HostedBlueskyMoveOutFinishResult> =>
  send(MOVE_PATH, 'POST', 'Unable to switch to the new server.', {
    step: 'finish',
    currentPassword
  })

/** Cancels a move before the switch, leaving the account here working. */
export const cancelHostedBlueskyMoveOut =
  (): Promise<HostedBlueskyMoveOutCancelResult> =>
    send(MOVE_PATH, 'DELETE', 'Unable to cancel the move.')

const SPACES_KEY_PATH = '/api/v1/bluesky/hosted/spaces-key'

/** What publishing the Spaces key would add; nothing is signed or sent. */
export const reviewHostedBlueskySpacesKey =
  (): Promise<HostedBlueskySpacesKeyReview> =>
    send(SPACES_KEY_PATH, 'POST', 'Unable to review the Spaces key.', {
      step: 'review'
    })

/** Publishes the reviewed Spaces key; `reviewedPrev` is the review's `prev`. */
export const publishHostedBlueskySpacesKey = (input: {
  reviewedPrev: string
  currentPassword: string
}): Promise<HostedBlueskyAccountState> =>
  send(SPACES_KEY_PATH, 'POST', 'Unable to publish the Spaces key.', {
    step: 'publish',
    ...input
  })

const APP_PASSWORDS_PATH = '/api/v1/bluesky/hosted/app-passwords'

/** The hosted account's app passwords, newest first. */
export const getHostedBlueskyAppPasswords = async (): Promise<
  HostedBlueskyAppPassword[]
> => {
  const response = await fetch(APP_PASSWORDS_PATH, {
    method: 'GET',
    headers: { Accept: 'application/json' }
  })
  if (!response.ok) {
    await throwApiError(response, 'Unable to load app passwords.')
  }
  return (await response.json()).appPasswords
}

/** Creates an app password; the answer is the only time it is shown. */
export const createHostedBlueskyAppPassword = (input: {
  name: string
  privileged: boolean
  /** The site password; left out by a profile that has none. */
  currentPassword?: string
}): Promise<HostedBlueskyCreatedAppPassword> =>
  send(APP_PASSWORDS_PATH, 'POST', 'Unable to create the app password.', input)

/** Revokes an app password and signs out the apps it signed in. */
export const revokeHostedBlueskyAppPassword = async (
  name: string
): Promise<HostedBlueskyAppPassword[]> =>
  (
    await send<{ appPasswords: HostedBlueskyAppPassword[] }>(
      APP_PASSWORDS_PATH,
      'DELETE',
      'Unable to revoke the app password.',
      { name }
    )
  ).appPasswords

const OAUTH_APPS_PATH = '/api/v1/bluesky/hosted/oauth/apps'

/** The apps signed in to the hosted account with Bluesky sign-in. */
export const getHostedBlueskyOAuthApps = async (): Promise<
  HostedBlueskyOAuthApp[]
> => {
  const response = await fetch(OAUTH_APPS_PATH, {
    method: 'GET',
    headers: { Accept: 'application/json' }
  })
  if (!response.ok) {
    await throwApiError(response, 'Unable to load signed-in apps.')
  }
  return (await response.json()).apps
}

/** Signs an app out on every device; it must ask again to sign in. */
export const signOutHostedBlueskyOAuthApp = async (
  clientId: string
): Promise<void> => {
  await send<unknown>(
    OAUTH_APPS_PATH,
    'DELETE',
    'Unable to sign the app out.',
    { clientId }
  )
}

/**
 * Answers a Bluesky sign-in request from the sign-in screen; the answer is the
 * app's redirect URL to send the browser to. Allow names the account.
 */
export const answerHostedBlueskyOAuthRequest = async (
  input:
    | { requestUri: string; decision: 'allow'; did: string }
    | { requestUri: string; decision: 'deny' }
): Promise<string> =>
  (
    await send<{ redirect: string }>(
      '/api/v1/bluesky/hosted/oauth/consent',
      'POST',
      'Unable to answer the sign-in request.',
      {
        request_uri: input.requestUri,
        decision: input.decision,
        ...(input.decision === 'allow' ? { did: input.did } : {})
      }
    )
  ).redirect
