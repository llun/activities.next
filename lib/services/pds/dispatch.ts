import { isValidNsid } from '@atproto/syntax'
import type { NextRequest } from 'next/server'

import type { BlueskyPdsDomainConfig } from '@/lib/config/blueskyPds'
import type { Database } from '@/lib/database/types'

import {
  handleAccountManagement,
  handleCheckAccountStatus,
  handleGetPreferences,
  handleGetServiceAuth,
  handlePutPreferences,
  handleResolveHandle
} from './accountXrpc'
import { isPdsClientSignInEnabled } from './hostingPolicy'
import { handlePublicReadXrpc } from './publicRead'
import { handleRepoReadXrpc, handleServiceProxy } from './serviceProxy'
import {
  handleCreateSession,
  handleDeleteSession,
  handleGetSession,
  handleManageAppPasswords,
  handleRefreshSession
} from './sessionXrpc'
import {
  handleApplySpaceWrites,
  handleAuthorizeSpaceSync,
  handleClearSpaceRecords,
  handleCreateSpace,
  handleCreateSpaceRecord,
  handleDeleteSpace,
  handleDeleteSpaceRecord,
  handleGetSpace,
  handleGetSpaceBlob,
  handleGetSpaceDelegationToken,
  handleGetSpaceLatestCommit,
  handleGetSpaceRecord,
  handleGetSpaceRepo,
  handleListSpaceBlobs,
  handleListSpaceMembers,
  handleListSpaceRecords,
  handleListSpaceRepoOps,
  handleListSpaceWriters,
  handleListSpaces,
  handleNotifySpaceCredentialsRevoked,
  handleNotifySpaceRepoUpdate,
  handlePutSpaceMembers,
  handlePutSpaceRecord,
  handleRemoveSpaceMembers,
  handleRemoveSpaceWriter,
  handleUpdateSpace
} from './spaces/xrpc'
import {
  handleApplyWrites,
  handleCreateRecord,
  handleDeleteRecord,
  handlePutRecord,
  handleUploadBlob
} from './writeXrpc'

/**
 * What a dispatched method may do, and therefore what gates it:
 *
 * - `public-read`: anonymous reads a relay, AppView or client makes today,
 *   `identity.resolveHandle` among them.
 * - `session`: sign-in and session management (`com.atproto.server.*`).
 * - `authed-read`: session-only methods served locally
 *   (`app.bsky.actor.getPreferences` and `putPreferences`).
 * - `proxy`: calls forwarded to another service: `app.bsky.*` to the AppView,
 *   `chat.bsky.*` to the chat service, `createReport` and the moderation inbox
 *   (`tools.ozone.inbox.*`) to moderation.
 * - `write`: repo and blob writes (`com.atproto.repo.*`).
 * - `space`: atproto Spaces (`com.atproto.space.*`), only on a domain whose
 *   `spaces` and `oauth` flags are on (see `isPdsXrpcCategoryEnabled`).
 */
export type PdsXrpcCategory =
  'public-read' | 'session' | 'authed-read' | 'proxy' | 'write' | 'space'

export type PdsXrpcHttpMethod = 'GET' | 'POST'

export type PdsXrpcHandlerContext = {
  req: NextRequest
  pdsDomain: BlueskyPdsDomainConfig
  nsid: string
  isHead: boolean
}

export type PdsXrpcHandler = (
  context: PdsXrpcHandlerContext
) => Promise<Response>

export type PdsXrpcDispatchEntry = {
  method: PdsXrpcHttpMethod
  nsid: string
  category: PdsXrpcCategory
  /** `null` answers 501. */
  handler: PdsXrpcHandler | null
}

const publicRead = (
  nsid: string,
  handler: PdsXrpcHandler = handlePublicReadXrpc
): PdsXrpcDispatchEntry => ({
  method: 'GET',
  nsid,
  category: 'public-read',
  handler
})

const session = (
  method: PdsXrpcHttpMethod,
  nsid: string,
  handler: PdsXrpcHandler
): PdsXrpcDispatchEntry => ({ method, nsid, category: 'session', handler })

const write = (
  nsid: string,
  handler: PdsXrpcHandler
): PdsXrpcDispatchEntry => ({
  method: 'POST',
  nsid,
  category: 'write',
  handler
})

// Account administration an app may ask for; each answers 403 pointing to the
// website's Settings.
const ACCOUNT_MANAGEMENT_METHODS: readonly [PdsXrpcHttpMethod, string][] = [
  ['POST', 'com.atproto.server.createAccount'],
  ['POST', 'com.atproto.server.deleteAccount'],
  ['POST', 'com.atproto.server.requestAccountDelete'],
  ['POST', 'com.atproto.server.updateEmail'],
  ['POST', 'com.atproto.server.requestEmailUpdate'],
  ['POST', 'com.atproto.server.requestEmailConfirmation'],
  ['POST', 'com.atproto.server.confirmEmail'],
  ['POST', 'com.atproto.server.requestPasswordReset'],
  ['POST', 'com.atproto.server.resetPassword'],
  ['POST', 'com.atproto.server.deactivateAccount'],
  ['POST', 'com.atproto.server.activateAccount'],
  ['POST', 'com.atproto.identity.updateHandle'],
  ['POST', 'com.atproto.identity.requestPlcOperationSignature'],
  ['POST', 'com.atproto.identity.signPlcOperation'],
  ['POST', 'com.atproto.identity.submitPlcOperation'],
  ['GET', 'com.atproto.identity.getRecommendedDidCredentials']
]

/**
 * The Spaces methods, only on a domain with Spaces on: the owner's own spaces,
 * their members and the owner's records in any space, the repo reads a space
 * credential may make too, issuing those credentials, the spaces' writers, and
 * the notices of a revoked credential and of a write from another server. The
 * rest of `com.atproto.space.*` (a sync service's notices, export and import)
 * and `com.atproto.managedspace.checkAccess`, which a space's app serves, have no
 * entry, so they answer 501.
 */
export const PDS_SPACE_METHODS: readonly [
  PdsXrpcHttpMethod,
  string,
  PdsXrpcHandler
][] = [
  ['POST', 'com.atproto.space.createSpace', handleCreateSpace],
  ['POST', 'com.atproto.space.updateSpace', handleUpdateSpace],
  ['POST', 'com.atproto.space.deleteSpace', handleDeleteSpace],
  ['GET', 'com.atproto.space.getSpace', handleGetSpace],
  ['GET', 'com.atproto.space.listSpaces', handleListSpaces],
  ['POST', 'com.atproto.memberspace.putMembers', handlePutSpaceMembers],
  ['POST', 'com.atproto.memberspace.removeMembers', handleRemoveSpaceMembers],
  ['GET', 'com.atproto.memberspace.listMembers', handleListSpaceMembers],
  ['POST', 'com.atproto.space.createRecord', handleCreateSpaceRecord],
  ['POST', 'com.atproto.space.putRecord', handlePutSpaceRecord],
  ['POST', 'com.atproto.space.deleteRecord', handleDeleteSpaceRecord],
  ['POST', 'com.atproto.space.applyWrites', handleApplySpaceWrites],
  ['POST', 'com.atproto.space.clearRecords', handleClearSpaceRecords],
  ['GET', 'com.atproto.space.getRecord', handleGetSpaceRecord],
  ['GET', 'com.atproto.space.listRecords', handleListSpaceRecords],
  ['GET', 'com.atproto.space.getLatestCommit', handleGetSpaceLatestCommit],
  ['GET', 'com.atproto.space.getRepo', handleGetSpaceRepo],
  ['GET', 'com.atproto.space.listRepoOps', handleListSpaceRepoOps],
  ['GET', 'com.atproto.space.getBlob', handleGetSpaceBlob],
  ['GET', 'com.atproto.space.listBlobs', handleListSpaceBlobs],
  [
    'GET',
    'com.atproto.space.getDelegationToken',
    handleGetSpaceDelegationToken
  ],
  ['POST', 'com.atproto.space.authorizeSpaceSync', handleAuthorizeSpaceSync],
  ['GET', 'com.atproto.space.listWriters', handleListSpaceWriters],
  ['POST', 'com.atproto.space.removeWriter', handleRemoveSpaceWriter],
  [
    'POST',
    'com.atproto.space.notifyCredentialsRevoked',
    handleNotifySpaceCredentialsRevoked
  ],
  ['POST', 'com.atproto.space.notifyRepoUpdate', handleNotifySpaceRepoUpdate]
]

/** Every XRPC method the PDS answers, by HTTP method and NSID. */
export const PDS_XRPC_DISPATCH: readonly PdsXrpcDispatchEntry[] = [
  publicRead('com.atproto.server.describeServer'),
  publicRead('com.atproto.repo.describeRepo'),
  // A signed-in app's read of another server's record goes to the AppView.
  publicRead('com.atproto.repo.getRecord', handleRepoReadXrpc),
  publicRead('com.atproto.repo.listRecords'),
  publicRead('com.atproto.sync.getRepo'),
  publicRead('com.atproto.sync.getRecord'),
  publicRead('com.atproto.sync.getBlocks'),
  publicRead('com.atproto.sync.getLatestCommit'),
  publicRead('com.atproto.sync.getRepoStatus'),
  publicRead('com.atproto.sync.listRepos'),
  publicRead('com.atproto.sync.listBlobs'),
  publicRead('com.atproto.sync.getBlob'),
  publicRead('com.atproto.identity.resolveHandle', handleResolveHandle),

  session('POST', 'com.atproto.server.createSession', handleCreateSession),
  session('POST', 'com.atproto.server.refreshSession', handleRefreshSession),
  session('GET', 'com.atproto.server.getSession', handleGetSession),
  session('POST', 'com.atproto.server.deleteSession', handleDeleteSession),
  session(
    'GET',
    'com.atproto.server.listAppPasswords',
    handleManageAppPasswords
  ),
  session(
    'POST',
    'com.atproto.server.revokeAppPassword',
    handleManageAppPasswords
  ),
  session(
    'POST',
    'com.atproto.server.createAppPassword',
    handleManageAppPasswords
  ),
  session('GET', 'com.atproto.server.getServiceAuth', handleGetServiceAuth),
  session(
    'GET',
    'com.atproto.server.checkAccountStatus',
    handleCheckAccountStatus
  ),
  ...ACCOUNT_MANAGEMENT_METHODS.map(([method, nsid]) =>
    session(method, nsid, handleAccountManagement)
  ),

  {
    method: 'GET',
    nsid: 'app.bsky.actor.getPreferences',
    category: 'authed-read',
    handler: handleGetPreferences
  },
  {
    method: 'POST',
    nsid: 'app.bsky.actor.putPreferences',
    category: 'authed-read',
    handler: handlePutPreferences
  },
  {
    method: 'POST',
    nsid: 'com.atproto.moderation.createReport',
    category: 'proxy',
    handler: handleServiceProxy
  },

  write('com.atproto.repo.createRecord', handleCreateRecord),
  write('com.atproto.repo.putRecord', handlePutRecord),
  write('com.atproto.repo.deleteRecord', handleDeleteRecord),
  write('com.atproto.repo.applyWrites', handleApplyWrites),
  write('com.atproto.repo.uploadBlob', handleUploadBlob),

  ...PDS_SPACE_METHODS.map(([method, nsid, handler]): PdsXrpcDispatchEntry => ({
    method,
    nsid,
    category: 'space',
    handler
  }))
]

/**
 * `app.bsky.*` (to the AppView), `chat.bsky.*` (to the chat service) and the
 * app's moderation inbox `tools.ozone.inbox.*` (to the moderation service):
 * one entry covers each whole namespace. The rest of `tools.ozone.*` is a
 * moderator's own tooling and is not answered.
 */
export const PDS_XRPC_PROXY_NSID_PREFIXES = [
  'app.bsky.',
  'chat.bsky.',
  'tools.ozone.inbox.'
] as const

const dispatchIndex = new Map(
  PDS_XRPC_DISPATCH.map((entry) => [`${entry.method} ${entry.nsid}`, entry])
)

const dispatchNsids = new Set(PDS_XRPC_DISPATCH.map((entry) => entry.nsid))

/**
 * The entry for `method` + `nsid`, an exact match first and then the generic
 * proxy namespace, or `null` for a method the PDS does not answer. A locally
 * owned NSID never falls through to the proxy prefix on the other verb.
 */
export const getPdsXrpcDispatchEntry = (
  method: PdsXrpcHttpMethod,
  nsid: string
): PdsXrpcDispatchEntry | null => {
  if (!isValidNsid(nsid)) return null
  const exact = dispatchIndex.get(`${method} ${nsid}`)
  if (exact) return exact
  if (dispatchNsids.has(nsid)) return null
  if (PDS_XRPC_PROXY_NSID_PREFIXES.some((prefix) => nsid.startsWith(prefix))) {
    return { method, nsid, category: 'proxy', handler: handleServiceProxy }
  }
  return null
}

/**
 * Whether `entry` may run on `pdsDomain`: public reads always, every other
 * category only while the domain's "Sign in from Bluesky apps" switch is on
 * (its row's value, else ACTIVITIES_BLUESKY_PDS's `clientSignIn`), read now.
 * Spaces also need the domain's `oauth` and `spaces.enabled` flags.
 */
export const isPdsXrpcCategoryEnabled = async (
  entry: PdsXrpcDispatchEntry,
  pdsDomain: Pick<BlueskyPdsDomainConfig, 'domain' | 'oauth' | 'spaces'>,
  // Called only for a non-public method, so public reads never touch it.
  loadDatabase: () => Database | null
): Promise<boolean> => {
  if (entry.category === 'public-read') return true
  if (
    entry.category === 'space' &&
    !(pdsDomain.oauth && pdsDomain.spaces.enabled)
  ) {
    return false
  }
  const database = loadDatabase()
  return (
    database !== null &&
    (await isPdsClientSignInEnabled(database, pdsDomain.domain))
  )
}
