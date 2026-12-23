// Client-safe shape of a profile's hosted Bluesky account, as Settings ›
// Bluesky shows it. Built by lib/services/pds/accounts.ts.

export type HostedBlueskyRepoStatus =
  'active' | 'deactivated' | 'takendown' | 'deleted'

export interface HostedBlueskyHandleChoice {
  handle: string
  // instance: the bare served domain, offered to an admin's profile that may
  // hold it; pds: <username>.<PDS host>.
  kind: 'instance' | 'pds'
}

export interface HostedBlueskyRepoSummary {
  did: string
  handle: string | null
  status: HostedBlueskyRepoStatus
  recoveryKeyDid: string | null
}

export interface HostedBlueskyMoveOutSummary {
  pdsUrl: string
  handle: string
  stage: 'started' | 'switched'
}

export interface HostedBlueskyAccountState {
  // Whether the Settings card should show at all: the domain's PDS is on, the
  // actor is allowed, and the account is confirmed, approved and not blocked.
  available: boolean
  // Whether the actor's domain has its PDS switched on, independent of the
  // allowlist: a move out needs it, so the card offers one only while it holds.
  pdsEnabled: boolean
  // The PDS hostname (with port) the account lives on, or null when the
  // actor's domain has no PDS.
  pdsHostname: string | null
  // Whether ACTIVITIES_BLUESKY_PDS_ROTATION_KEY is set and valid.
  rotationKeyConfigured: boolean
  // The hosted repo, or null when the profile has none (or only a tombstone).
  repo: HostedBlueskyRepoSummary | null
  // The handles a new account may take. A custom domain handle is only
  // accepted when changing an existing account's handle.
  handleChoices: HostedBlueskyHandleChoice[]
  customHandleAllowed: boolean
  // The destination PDS hostname when this repo's PLC operation points away
  // from this server, or null while it is hosted here.
  movedTo: string | null
  // Summary of an in-progress move to another PDS, or null when none.
  moveOut: HostedBlueskyMoveOutSummary | null
  // Whether the domain's "Sign in from Bluesky apps" switch is on, so the
  // card offers app passwords.
  clientSignIn: boolean
  // Whether Bluesky sign-in (atproto OAuth) is on for the repo's domain, so
  // the card lists signed-in apps.
  oauth: boolean
  // The account's atproto Spaces key: when it was published in its public
  // identity record, null while it was not. Null for an account that may not
  // use Spaces, whose card has no row for it.
  spacesKey: { publishedAt: number | null } | null
}

// `POST /api/v1/bluesky/hosted/spaces-key`, step `review`: what publishing the
// key would add, and whether each check on the identity record passed. Public
// data only.
export interface HostedBlueskySpacesKeyReview {
  // The key's did:key.
  key: string
  // The record's last operation; publishing sends it back.
  prev: string
  // The record lists the key already: publishing only notes it here.
  alreadyPublished: boolean
  checks: {
    // This server's rotation key may change the record.
    canSign: boolean
    // The record names this server and the account's signing key here.
    hostedHere: boolean
    // Nobody else changed the record in the last 72 hours.
    unchanged: boolean
    // The record lists no other Spaces key.
    noOtherKey: boolean
  }
}

// One app password as Settings › Other networks lists it; the password itself
// is never readable after it is created.
export interface HostedBlueskyAppPassword {
  name: string
  privileged: boolean
  createdAt: number
  lastUsedAt: number | null
}

// One app signed in with Bluesky sign-in, as Settings › Other networks lists
// it: `name` comes from the app's own metadata (its address when that fails).
export interface HostedBlueskyOAuthApp {
  clientId: string
  name: string
  host: string
  allowedAt: number
}

// `POST /api/v1/bluesky/hosted/app-passwords`: the new password, shown once,
// and what the Bluesky app's sign-in screen asks for.
export interface HostedBlueskyCreatedAppPassword {
  name: string
  password: string
  privileged: boolean
  createdAt: number
  pdsUrl: string
  handle: string
}

// The destination server's own account status, as
// `com.atproto.server.checkAccountStatus` answers it for a move in progress.
export interface HostedBlueskyMoveOutAccountStatus {
  activated: boolean
  validDid: boolean
  repoCommit: string | null
  repoRev: string | null
  repoBlocks: number
  indexedRecords: number
  privateStateValues: number
  expectedBlobs: number
  importedBlobs: number
}

// `GET /api/v1/bluesky/hosted/move`: the stored move's progress, or null when
// no move is in progress.
export interface HostedBlueskyMoveOutProgress {
  pdsUrl: string
  handle: string
  stage: 'started' | 'switched'
  importedRev: string | null
  localRev: string | null
  switchedAt: number | null
  status: HostedBlueskyMoveOutAccountStatus
}

export interface HostedBlueskyMoveOutState {
  progress: HostedBlueskyMoveOutProgress | null
  state: HostedBlueskyAccountState
}

export interface HostedBlueskyMoveOutStartResult {
  moveOut: HostedBlueskyMoveOutSummary
  state: HostedBlueskyAccountState
}

export interface HostedBlueskyMoveOutRepoResult {
  importedRev: string | null
  bytes: number
}

export interface HostedBlueskyMoveOutBlobFailure {
  cid: string
  reason: string
}

export interface HostedBlueskyMoveOutBlobsResult {
  copied: number
  failed: HostedBlueskyMoveOutBlobFailure[]
  cursor: string | null
  done: boolean
}

export interface HostedBlueskyMoveOutPreferencesResult {
  count: number
}

export interface HostedBlueskyMoveOutFinishResult {
  movedTo: string
  handle: string
  /** Blobs the post-switch copy could not send. */
  missingBlobs: number
  /** The catch-up copy after the switch stopped on an error. */
  copyIncomplete: boolean
  state: HostedBlueskyAccountState
}

export interface HostedBlueskyMoveOutCancelResult {
  cancelled: true
  pdsUrl: string
  handle: string
  remoteAccountRemains: true
  message: string
  state: HostedBlueskyAccountState
}
