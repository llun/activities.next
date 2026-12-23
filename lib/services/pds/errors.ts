import type { PdsRepoStatus } from '@/lib/database/domains/pds/types'

export class PdsError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly statusCode: number = 400,
    options?: ErrorOptions
  ) {
    super(message, options)
    this.name = new.target.name
  }
}

export class PdsDisabledError extends PdsError {
  constructor(domain: string) {
    super(
      `Bluesky PDS is not enabled for domain: ${domain}`,
      'PdsDisabled',
      404
    )
  }
}

export class PdsNotAllowedError extends PdsError {
  constructor(actorId: string) {
    super(
      `Bluesky PDS is not allowed for actor: ${actorId}`,
      'PdsNotAllowed',
      403
    )
  }
}

export class PdsValidationError extends PdsError {
  constructor(
    message: string,
    code = 'InvalidRequest',
    options?: ErrorOptions
  ) {
    super(message, code, 400, options)
  }
}

export class PdsBlobTooLargeError extends PdsValidationError {
  constructor(size: number, maxSize: number) {
    super(
      `Blob size ${size} bytes exceeds maximum allowed size of ${maxSize} bytes`,
      'BlobTooLarge'
    )
    Object.defineProperty(this, 'statusCode', { value: 413 })
  }
}

export class PdsRepoNotFoundError extends PdsError {
  constructor(did: string) {
    super(`Could not find repo for DID: ${did}`, 'RepoNotFound', 400)
  }
}

export class PdsRepoUnavailableError extends PdsError {
  constructor(
    readonly did: string,
    readonly repoStatus: Exclude<PdsRepoStatus, 'active'>
  ) {
    super(
      repoStatus === 'takendown'
        ? `Repo has been takendown: ${did}`
        : repoStatus === 'deleted'
          ? `Repo has been deleted: ${did}`
          : `Repo has been deactivated: ${did}`,
      repoStatus === 'takendown'
        ? 'RepoTakendown'
        : repoStatus === 'deleted'
          ? 'RepoNotFound'
          : 'RepoDeactivated',
      400
    )
  }
}

/** The DID has no hosted account on this PDS. */
export class PdsAccountNotFoundError extends PdsError {
  constructor(did: string) {
    super(`Account not found: ${did}`, 'AccountNotFound', 400)
  }
}

/** The hosted account is suspended or disabled. */
export class PdsAccountTakedownError extends PdsError {
  constructor(did: string) {
    super(`Account has been takendown: ${did}`, 'AccountTakedown', 400)
  }
}

/** The hosted account is deactivated, deleting, unapproved, unconfirmed or moved out. */
export class PdsAccountDeactivatedError extends PdsError {
  constructor(did: string) {
    super(`Account has been deactivated: ${did}`, 'AccountDeactivated', 400)
  }
}

export class PdsRecordNotFoundError extends PdsError {
  constructor(uri: string) {
    super(`Could not locate record: ${uri}`, 'RecordNotFound', 400)
  }
}

export class PdsRecordConflictError extends PdsError {
  constructor(uri: string) {
    super(`Record already exists: ${uri}`, 'InvalidRequest', 400)
  }
}

export class PdsInvalidSwapError extends PdsError {
  constructor(
    message: string,
    readonly currentCid: string | null = null
  ) {
    super(message, 'InvalidSwap', 400)
  }
}

export class PdsBlocksNotFoundError extends PdsError {
  constructor(readonly missingCids: string[]) {
    super(
      `Could not find cids: ${missingCids.join(', ')}`,
      'InvalidRequest',
      400
    )
  }
}

export class PdsLockTimeoutError extends PdsError {
  constructor(readonly did: string) {
    super(`Timed out waiting for PDS repo lock for ${did}`, 'LockTimeout', 503)
  }
}

export class PdsStorageNotConfiguredError extends PdsError {
  constructor() {
    super(
      'Media storage backend is not configured for PDS blobs',
      'StorageNotConfigured',
      500
    )
  }
}

/**
 * A hosted Bluesky account cannot be created because the instance has no
 * `ACTIVITIES_BLUESKY_PDS_ROTATION_KEY`. The message names the variable only;
 * the key itself is never included.
 */
export class PdsRotationKeyMissingError extends PdsError {
  constructor() {
    super(
      'Hosted Bluesky accounts are not set up on this server: ACTIVITIES_BLUESKY_PDS_ROTATION_KEY is missing or invalid.',
      'RotationKeyMissing',
      422
    )
  }
}

/** The actor already has a hosted repo (any status but `deleted`). */
export class PdsHostedAccountExistsError extends PdsError {
  constructor() {
    super(
      'This profile already has a hosted Bluesky account.',
      'HostedAccountExists',
      409
    )
  }
}

/** The actor has a linked outside Bluesky account; it must be unlinked first. */
export class PdsHostedAccountLinkedError extends PdsError {
  constructor() {
    super(
      'Unlink the Bluesky account linked to this profile before creating a hosted one.',
      'HostedAccountLinked',
      409
    )
  }
}

/** The actor has no hosted repo to act on. */
export class PdsHostedAccountNotFoundError extends PdsError {
  constructor() {
    super(
      'This profile has no hosted Bluesky account.',
      'HostedAccountNotFound',
      422
    )
  }
}

/** Another account took the profile's place while an update waited its turn. */
export class PdsHostedAccountReplacedError extends PdsError {
  constructor() {
    super(
      'This profile’s Bluesky account changed meanwhile, so nothing was updated. Reload the page and check it.',
      'HostedAccountReplaced',
      409
    )
  }
}

/** The hosted repo is turned off; its handle changes once it is back on. */
export class PdsHostedAccountInactiveError extends PdsError {
  constructor(
    message = 'Turn the Bluesky account on before changing its handle.'
  ) {
    super(message, 'HostedAccountInactive', 409)
  }
}

/** A handle is not one of the choices a new account may take. */
export class PdsHandleNotAllowedError extends PdsError {
  constructor(message: string) {
    super(message, 'HandleNotAllowed', 422)
  }
}

/** Another live hosted repo on this server holds the handle. */
export class PdsHandleTakenError extends PdsError {
  constructor() {
    super(
      'That handle is already used by another account on this server.',
      'HandleTaken',
      409
    )
  }
}

/** A custom handle does not resolve to the account's DID. */
export class PdsHandleNotResolvedError extends PdsError {
  constructor(handle: string) {
    super(
      `${handle} does not point at this account. Add the _atproto DNS record or the /.well-known/atproto-did answer first.`,
      'HandleNotResolved',
      422
    )
  }
}

/** A recovery key is not a supported `did:key`. */
export class PdsRecoveryKeyInvalidError extends PdsError {
  constructor() {
    super(
      'Enter a did:key recovery key with a supported curve (secp256k1 or p256).',
      'RecoveryKeyInvalid',
      422
    )
  }
}

/** The typed handle did not match the account's current handle. */
export class PdsConfirmHandleMismatchError extends PdsError {
  constructor() {
    super(
      'Type the account’s current handle to confirm deleting it.',
      'ConfirmHandleMismatch',
      422
    )
  }
}

/** The actor ran out of hosted-account actions of this kind for the day. */
export class PdsHostedRateLimitedError extends PdsError {
  constructor() {
    super('Too many tries. Try again later.', 'RateLimited', 429)
  }
}

/**
 * The directory's last operation no longer lists this server's rotation key:
 * the owner moved the DID away, so this server cannot change it.
 */
export class PdsIdentityMovedError extends PdsError {
  constructor() {
    super(
      'This account’s identity no longer lists this server’s rotation key, so it can’t be changed here.',
      'IdentityMoved',
      409
    )
  }
}

/** `spaces.allowDids` does not list the account, or its domain has no Spaces. */
export class PdsSpacesKeyNotAllowedError extends PdsError {
  constructor() {
    super('Spaces are not on for this account.', 'SpacesNotAllowed', 403)
  }
}

/** The DID's record is not what the Spaces key's publish was reviewed for. */
export class PdsSpacesKeyConflictError extends PdsError {
  constructor(message: string) {
    super(message, 'SpacesKeyConflict', 409)
  }
}

/** An update would drop or replace the published Spaces key. */
export class PdsSpacesKeyKeptError extends PdsError {
  constructor() {
    super(
      'This change would remove the account’s Spaces key, so it was not made.',
      'SpacesKeyKept',
      409
    )
  }
}

/** A move to another Bluesky PDS is already in progress for this account. */
export class PdsMoveOutInProgressError extends PdsError {
  constructor() {
    super(
      'A move to another Bluesky server is already in progress for this account.',
      'MoveOutInProgress',
      409
    )
  }
}

/** A move is stored for this account; finish or cancel it before other changes. */
export class PdsMoveOutPendingError extends PdsError {
  constructor() {
    super('Finish or cancel the move first.', 'MoveOutPending', 409)
  }
}

/** There is no stored move in progress for this account. */
export class PdsMoveOutNotFoundError extends PdsError {
  constructor() {
    super(
      'There is no move in progress for this account.',
      'MoveOutNotFound',
      409
    )
  }
}

/** The PLC switch has already happened; pre-switch steps and cancel are refused. */
export class PdsMoveOutSwitchedError extends PdsError {
  constructor(
    message = 'This account has already switched to the new server and can no longer be cancelled.'
  ) {
    super(message, 'MoveOutSwitched', 409)
  }
}

/** The repo has not been copied to the destination yet, so the switch would lose it. */
export class PdsMoveOutNotCopiedError extends PdsError {
  constructor() {
    super('Copy your posts first.', 'MoveOutNotCopied', 409)
  }
}

/** The destination PDS URL is not a valid external https origin. */
export class PdsMoveOutInvalidServerUrlError extends PdsError {
  constructor(
    message = 'Enter a valid https:// server address without a path, query, or credentials.'
  ) {
    super(message, 'MoveOutInvalidServerUrl', 400)
  }
}

/** The destination PDS refused a move request or could not be reached. */
export class PdsMoveOutRemoteError extends PdsError {
  constructor(
    message: string,
    readonly remoteStatus: number = 0,
    readonly remoteError: string | null = null,
    readonly remoteMessage: string | null = null,
    options?: ErrorOptions
  ) {
    super(message, 'MoveOutRemoteError', 502, options)
  }
}

/** The destination PDS returned invalid recommended DID credentials. */
export class PdsMoveOutInvalidCredentialsError extends PdsError {
  constructor(
    message = 'The destination server returned invalid account credentials.'
  ) {
    super(message, 'MoveOutInvalidCredentials', 502)
  }
}

/** The hosted repo's stored PLC operation already points to another PDS. */
export class PdsAccountMovedError extends PdsError {
  constructor(readonly movedTo?: string) {
    super(
      movedTo
        ? `This Bluesky account has moved to ${movedTo} and can’t be turned back on here.`
        : 'This Bluesky account has moved to another server and can’t be turned back on here.',
      'AccountMoved',
      409
    )
  }
}

/** The DID already has an app password with this name. */
export class PdsAppPasswordNameTakenError extends PdsError {
  constructor() {
    super(
      'An app password with that name already exists.',
      'AppPasswordNameTaken',
      409
    )
  }
}

/** The DID already has the most app passwords allowed. */
export class PdsAppPasswordLimitError extends PdsError {
  constructor(limit: number) {
    super(
      `An account can have at most ${limit} app passwords. Revoke one first.`,
      'AppPasswordLimit',
      409
    )
  }
}

/** A session token that is malformed, tampered with, revoked or not for this PDS. */
export class PdsInvalidTokenError extends PdsError {
  constructor(message = 'Token could not be verified') {
    super(message, 'InvalidToken', 400)
  }
}

/**
 * An OAuth access token whose granted scopes do not cover the method: an
 * `atproto`-only token may read its own session, nothing else.
 */
export class PdsInsufficientScopeError extends PdsError {
  constructor(message = 'This app was not granted access to this method') {
    super(message, 'InsufficientScope', 403)
  }
}

/** A session-only XRPC method was called without a bearer token. */
export class PdsAuthenticationRequiredError extends PdsError {
  constructor(message = 'Authentication Required') {
    super(message, 'AuthenticationRequired', 401)
  }
}

/**
 * A correctly signed session token whose `exp` has passed, or a replaced
 * refresh token past its grace.
 */
export class PdsExpiredTokenError extends PdsError {
  constructor() {
    super('Token has expired', 'ExpiredToken', 400)
  }
}

/**
 * Bluesky app sign-in is unavailable because the instance has no valid session
 * keys. The public message names no configuration; the server logs which.
 */
export class PdsSessionKeysMissingError extends PdsError {
  constructor() {
    super(
      'Signing in from Bluesky apps is not configured on this server.',
      'SessionKeysMissing',
      503
    )
  }
}
