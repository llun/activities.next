export type PdsRepoStatus = 'active' | 'deactivated' | 'takendown' | 'deleted'

export type PdsEventType = 'commit' | 'sync' | 'identity' | 'account'

export interface PdsRepo {
  did: string
  actorId: string
  domain: string
  signingKeyDid: string
  rootCid: string | null
  rev: string | null
  status: PdsRepoStatus
  /** The account's current atproto handle, or null while it has none. */
  handle: string | null
  /** The `did:key` added as the first rotation key, or null. */
  recoveryKeyDid: string | null
  /** The latest signed `did:plc` operation as JSON, or null. */
  plcOperation: string | null
  createdAt: number
  updatedAt: number
}

export interface PdsBlock {
  did: string
  cid: string
  bytes: Buffer
  repoRev: string
  createdAt: number
}

export interface PdsRecord {
  did: string
  collection: string
  rkey: string
  cid: string
  repoRev: string
  indexedAt: number
}

export interface PdsEvent {
  seq: number
  did: string
  type: PdsEventType
  payload: Buffer
  createdAt: number
}

export interface PdsBlob {
  did: string
  cid: string
  mimeType: string
  size: number
  storageKey: string
  createdAt: number
}

export type CreatePdsRepoParams = {
  did: string
  actorId: string
  domain: string
  signingKey: string
  signingKeyDid: string
  rootCid?: string | null
  rev?: string | null
  status?: PdsRepoStatus
  /** The account's atproto handle, or null while it has none. */
  handle?: string | null
  /** The latest signed `did:plc` operation as JSON, or null. */
  plcOperation?: string | null
}

export type GetPdsRepoParams =
  { did: string; actorId?: never } | { actorId: string; did?: never }

export type GetPdsRepoByHandleParams = {
  handle: string
  /** The served domain the repo belongs to; any domain when omitted. */
  domain?: string
}

export type UpdatePdsRepoIdentityParams = {
  did: string
  /** Omitted leaves the stored handle unchanged; `null` clears it. */
  handle?: string | null
  /** Omitted leaves the stored recovery key unchanged; `null` clears it. */
  recoveryKeyDid?: string | null
  /** Omitted leaves the stored PLC operation unchanged; `null` clears it. */
  plcOperation?: string | null
}

export type PublishPdsRepoKemKeyParams = {
  did: string
  kemKeyDid: string
  plcOperation: string
  event: Omit<AppendPdsEventParams, 'did'>
}

export type PdsRepoContentCounts = {
  blocks: number
  records: number
  /** Distinct blobs the repo's records reference. */
  expectedBlobs: number
  /** Blobs stored for the repo. */
  importedBlobs: number
}

/** A per-DID JSON array of preferences for the app features on a hosted account. */
export type PdsPreferences = unknown[]

// A hosted account signed but not created here yet (see the
// add_pds_pending_accounts migration): the DID, handle, encrypted signing key
// and signed genesis operation a create resumes with.
export type PdsPendingAccount = {
  actorId: string
  did: string
  domain: string
  handle: string
  signingKey: string
  plcOperation: string
  createdAt: number
}

export type CreatePdsPendingAccountResult =
  | 'created'
  // Another pending account, or a live repo, has the handle.
  | 'handle_taken'
  // This actor already has a pending account.
  | 'actor_pending'

export type GetPdsPreferencesParams = {
  did: string
}

export type PutPdsPreferencesParams = {
  did: string
  preferences: PdsPreferences
}

export type ListPdsReposParams = {
  domain?: string
  cursor?: string
  limit?: number
}

/** Tombstone rows (`status = 'deleted'`) last touched before `before`. */
export type ListDeletedPdsReposBeforeParams = {
  before: Date | number
  limit?: number
}

export type UpdatePdsRepoHeadParams = {
  did: string
  rootCid: string
  rev: string
  expectedRev: string | null
}

export type PutPdsBlocksParams = {
  did: string
  blocks: Array<{
    cid: string
    bytes: Uint8Array
    repoRev: string
  }>
}

export type ListPdsBlocksParams = {
  did: string
  sinceRev?: string
  cursor?: string
  limit?: number
  maxBytes?: number
}

export type UpsertPdsRecordParams = {
  did: string
  collection: string
  rkey: string
  cid: string
  repoRev: string
  indexedAt?: Date | number
}

export type ListPdsRecordsParams = {
  did: string
  collection: string
  cursor?: string
  limit?: number
  reverse?: boolean
}

export type ListPdsRecordsSinceRevParams = {
  did: string
  sinceRev: string
  collections?: string[]
  limit?: number
}

export type AppendPdsEventParams = {
  did: string
  type: PdsEventType
  payload: Uint8Array
  createdAt?: Date | number
}

export type ListPdsEventsParams = {
  afterSeq?: number
  limit?: number
  maxBytes?: number
  did?: string
  domain?: string
  activeReposOnly?: boolean
}

export type PdsEventSeqBounds = {
  oldest: number | null
  newest: number | null
}

export type CreatePdsBlobParams = {
  did: string
  cid: string
  mimeType: string
  size: number
  storageKey: string
  createdAt?: Date | number
}

export type ListPdsBlobsParams = {
  did: string
  since?: string
  cursor?: string
  limit?: number
}

export interface PdsBacklinkInput {
  path: string
  linkTo: string
}

export interface PdsBacklinkRecord {
  did: string
  collection: string
  rkey: string
  cid: string
}

export type PdsCommitRecordWrite =
  | {
      action: 'create' | 'update'
      collection: string
      rkey: string
      cid: string
      recordUri?: string
      blobCids?: string[]
      backlinks?: PdsBacklinkInput[]
    }
  | {
      action: 'delete'
      collection: string
      rkey: string
      recordUri?: string
    }

export type CommitPdsRepoWriteParams = {
  did: string
  rootCid: string
  rev: string
  expectedRev: string | null
  blocks: Array<{
    cid: string
    bytes: Uint8Array
  }>
  removedBlockCids?: string[]
  recordWrites: PdsCommitRecordWrite[]
  event?: {
    type: PdsEventType
    payload: Uint8Array
    createdAt?: Date | number
  }
  indexedAt?: Date | number
}

export type CommitPdsRepoWriteResult =
  | {
      committed: true
      event: PdsEvent | null
      deletedBlobStorageKeys: string[]
    }
  | {
      committed: false
      event: null
      deletedBlobStorageKeys: []
    }

export type InitializePdsRepoParams = {
  did: string
  // The hosting profile. The repo is stored under the Bluesky actor of the
  // DID, which it is merged with (blueskyAccount/ownership.ts).
  actorId: string
  domain: string
  signingKey: string
  signingKeyDid: string
  rootCid: string
  rev: string
  status?: PdsRepoStatus
  handle?: string | null
  plcOperation?: string | null
  blocks: Array<{
    cid: string
    bytes: Uint8Array
  }>
  events: Array<{
    type: PdsEventType
    payload: Uint8Array
    createdAt?: Date | number
  }>
}

export type InitializePdsRepoResult = {
  repo: PdsRepo
  events: PdsEvent[]
}

/** An app password as listed: never its hashes. */
export interface PdsAppPasswordSummary {
  id: string
  did: string
  name: string
  privileged: boolean
  createdAt: number
  lastUsedAt: number | null
}

export interface PdsAppPassword extends PdsAppPasswordSummary {
  prefix: string
  passwordHash: string
}

export type CreatePdsAppPasswordParams = {
  id: string
  did: string
  name: string
  prefix: string
  passwordHash: string
  privileged: boolean
}

export interface PdsSession {
  id: string
  did: string
  appPasswordId: string
  currentRefreshJti: string
  createdAt: number
  refreshedAt: number | null
  expiresAt: number
}

export type CreatePdsSessionParams = {
  id: string
  did: string
  appPasswordId: string
  currentRefreshJti: string
  expiresAt: Date | number
}

export type RotatePdsSessionRefreshParams = {
  id: string
  /** Rotates only while this is still the session's current refresh jti. */
  expectedJti: string
  nextJti: string
  graceExpiresAt: Date | number
  expiresAt: Date | number
}

/** A refresh token a rotation replaced, and the token that replaced it. */
export interface PdsReplacedRefreshToken {
  jti: string
  sessionId: string
  nextJti: string
  graceExpiresAt: number
}

/** How an OAuth client authenticated at the authorization server. */
export type PdsOAuthClientAuth =
  { method: 'none' } | { method: 'private_key_jwt'; kid: string }

/** A pushed authorization request, before and after consent. */
export interface PdsOAuthRequest {
  id: string
  domain: string
  clientId: string
  clientAuth: PdsOAuthClientAuth
  parameters: Record<string, unknown>
  dpopJkt: string
  did: string | null
  codeHash: string | null
  codeExpiresAt: number | null
  expiresAt: number
  createdAt: number
}

export type CreatePdsOAuthRequestParams = {
  id: string
  domain: string
  clientId: string
  clientAuth: PdsOAuthClientAuth
  parameters: Record<string, unknown>
  dpopJkt: string
  expiresAt: Date | number
}

export type AuthorizePdsOAuthRequestParams = {
  id: string
  did: string
  codeHash: string
  codeExpiresAt: Date | number
}

/** An authorized OAuth client session; only the refresh token's hash is kept. */
export interface PdsOAuthSession {
  id: string
  did: string
  domain: string
  clientId: string
  clientAuth: PdsOAuthClientAuth
  scope: string
  dpopJkt: string
  refreshTokenHash: string
  refreshExpiresAt: number
  expiresAt: number
  createdAt: number
  updatedAt: number
  lastUsedAt: number | null
}

export type CreatePdsOAuthSessionParams = {
  id: string
  did: string
  domain: string
  clientId: string
  clientAuth: PdsOAuthClientAuth
  scope: string
  dpopJkt: string
  refreshTokenHash: string
  refreshExpiresAt: Date | number
  expiresAt: Date | number
}

export type CreateApprovedPdsOAuthSessionParams =
  CreatePdsOAuthSessionParams & {
    /**
     * What the approval must cover, when the session's own `scope` is a form
     * of it (a `space:` permission's `authority=self` resolved to the DID, or
     * one dropped); `scope` otherwise.
     */
    approvedScope?: string
  }

export type RotatePdsOAuthSessionParams = {
  id: string
  /** Rotates only while this is still the session's refresh token hash. */
  expectedRefreshTokenHash: string
  nextRefreshTokenHash: string
  refreshExpiresAt: Date | number
  lastUsedAt?: Date | number
}

/** The scopes a DID has already approved for a client. */
export interface PdsOAuthAuthorizedClient {
  did: string
  clientId: string
  scope: string
  createdAt: number
  updatedAt: number
}

/**
 * The account's P-256 KEM key (`#atproto_kem`): the encrypted private key and
 * its `did:key`. Read only through `getPdsRepoKemKey`, never logged.
 */
export interface PdsRepoKemKey {
  kemKey: string
  kemKeyDid: string
  /** When the key went into the DID document; null until then. */
  kemPublishedAt: number | null
}

/**
 * One account's repo in one permissioned space, and the space's
 * policy when the account is its authority. Private: only the space methods
 * read it.
 */
export interface PdsSpace {
  /** The short id every other space table uses. */
  id: number
  did: string
  /** `at:space/{authorityDid}/{spaceType}/{skey}`. */
  uri: string
  authorityDid: string
  spaceType: string
  skey: string
  /** Normalised policy JSON; null when the account is not the authority. */
  policy: string | null
  /** LtHash state of the account's records in the space; null before a write. */
  setHash: Buffer | null
  rev: string | null
  createdAt: number
  /** Set on an owned space that was deleted (a tombstone). */
  deletedAt: number | null
}

/** A listed space with its newest `spaceRev` (null before its first write). */
export type PdsListedSpace = PdsSpace & { spaceRev: string | null }

/** An account that wrote to a space, as the space's authority tracks it. */
export interface PdsSpaceWriter {
  writerDid: string
  /** The account's latest commit in the space. */
  repoRev: string
  /** That commit's set hash (the 32-byte digest). */
  data: Buffer
  /** Where the write, or the removal, stands in the space's own order. */
  spaceRev: string
  /** Set once the authority removed the writer. */
  removedAt: number | null
}

/** One account on a space's member list, and what the list lets it do. */
export interface PdsSpaceMember {
  memberDid: string
  canRead: boolean
  canWrite: boolean
}

/** One change of a space's writers, as the services that sync it hear of it. */
export type PdsSpaceUpdate = {
  /** The authority's own space, never a writer's copy of it. */
  spaceId: number
  spaceRev: string
  /** The space's `spaceRev` before; null for its first change. */
  prevSpaceRev: string | null
}

/** The next `spaceRev` after the space's current one (null before any). */
export type NextPdsSpaceRev = (current: string | null) => string

/**
 * Where a sync service hears of a space's updates (stored as an https origin),
 * and its token for them.
 */
export type PdsSpaceNotifyEndpoint = { endpoint: string; token: string }

export type PdsSpaceNotifyRegistration = { id: number } & PdsSpaceNotifyEndpoint

/**
 * Notices owed to a space's registrations since one moment (the space's
 * deletion, or an update that found registrations lapsed): the rows they are
 * pending on share `noticeUntil`, the time they are owed until.
 */
export type PdsSpaceNotices = { spaceId: number; noticeUntil: number }

export interface PdsSpaceRecord {
  spaceId: number
  did: string
  collection: string
  rkey: string
  cid: string
  /** DRISL bytes; left out when a listing asks for no values. */
  value?: Buffer
  repoRev: string
  indexedAt: number
}

export interface PdsSpaceRecordOp {
  spaceId: number
  rev: string
  idx: number
  collection: string
  rkey: string
  /** The record's CID after the op; null for a delete. */
  cid: string | null
  /** The record's CID before the op; null for a create. */
  prev: string | null
  createdAt: number
  /** DRISL bytes, when asked for and the record still has `cid`. */
  value?: Buffer
}

export type CreatePdsSpaceParams = {
  did: string
  uri: string
  authorityDid: string
  spaceType: string
  skey: string
  policy?: string | null
  createdAt?: Date | number
  /** The new space's first commit, made with it or not at all. */
  commit?: PdsSpaceCommit
}

export type CreatePdsSpaceResult =
  /** A new row, or a tombstone brought back with no records. */
  | { created: true; space: PdsSpace }
  /** A live row already holds `(did, uri)`. */
  | { created: false; space: PdsSpace }

export type ListPdsSpacesParams = {
  did: string
  spaceType?: string
  authorityDid?: string
  /** The last `uri` of the previous page. */
  cursor?: string
  limit?: number
}

export type ListPdsSpaceRecordsParams = {
  spaceId: number
  collection?: string
  /** The last `{collection}/{rkey}` path of the previous page. */
  cursor?: string
  limit?: number
  /** Leave `value` out of each record. */
  excludeValues?: boolean
  /** Descending path order; `cursor` is then the page's upper bound. */
  reverse?: boolean
}

export type ListPdsSpaceRecordOpsParams = {
  spaceId: number
  /** Ops of commits after this rev. */
  since?: string
  /** The last op of the previous page. */
  after?: { rev: string; idx: number }
  limit?: number
  /** Add each op's record value while the record still has the op's CID. */
  includeValues?: boolean
  /** Only ops at or before this rev: a page never runs past a commit read first. */
  untilRev?: string
}

/** One record change of a space commit, in commit order. */
export type PdsSpaceWriteOp = {
  collection: string
  rkey: string
  /** The new CID; null deletes the record. */
  cid: string | null
  /** The CID before the op, as the caller read it under the repo lock. */
  prev: string | null
  /** DRISL bytes; required unless `cid` is null. */
  value?: Uint8Array
  /** The blobs the new record names (checked in `pds_blobs` by the caller). */
  blobCids?: string[]
}

/** The account's first copy of another authority's space. */
export type NewPdsSpaceCopy = Pick<
  CreatePdsSpaceParams,
  'uri' | 'authorityDid' | 'spaceType' | 'skey'
>

/**
 * How many copies of other authorities' spaces the account may hold records
 * in: a copy with none takes no place.
 */
export type PdsSpaceCopyCap = {
  /** The authority of the space written to, never the account itself. */
  authorityDid: string
  maxSpaces: number
  maxSpacesPerAuthority: number
}

/**
 * Whether the space's `policy` lets an account in, given its entry in the
 * member list. Asked with both read while the space's row is held, so it calls
 * nobody: `unanswered` is a policy that leaves it to an app that was not asked,
 * and lets nobody in.
 */
export type MayAccessPdsSpace = (
  policy: string | null,
  member: PdsSpaceMember | null
) => boolean | 'unanswered'

/** One commit of an account's repo in a space. */
export type PdsSpaceCommit = {
  /** Commits only while the space's `rev` still equals this. */
  expectedRev: string | null
  rev: string
  /** LtHash state after the ops. */
  setHash: Uint8Array
  ops: PdsSpaceWriteOp[]
  /**
   * First delete every op and blob reference of the space, and every record
   * but those of the `keep` collections (which name no blobs).
   */
  clear?: { keep: readonly string[] }
  /**
   * For a space whose authority is hosted here: `did` becomes a writer of it
   * at this commit, whose set hash digest is `data`, if the authority's space
   * is live and its policy allows it.
   */
  writer?: {
    data: Uint8Array
    nextSpaceRev: NextPdsSpaceRev
    mayWrite: MayAccessPdsSpace
    maxWriters: number
  }
}

export type CommitPdsSpaceWriteParams = PdsSpaceCommit & {
  did: string
  /** The account's copy of the space, or what to create it from. */
  space: { id: number } | NewPdsSpaceCopy
  /** For a space of another authority: checked when its first record comes. */
  copyCap?: PdsSpaceCopyCap
  now?: Date | number
}

export type CommitPdsSpaceWriteResult =
  | {
      committed: true
      /** The account's copy of the space, created by this commit or before. */
      spaceId: number
      /** The change in the authority's space, when `writer` made one. */
      update: PdsSpaceUpdate | null
      /** Whether that space's app is still to be asked if the account writes. */
      isWriterUnanswered: boolean
      /** Files of blobs that no public or space record names any more. */
      deletedBlobStorageKeys: string[]
    }
  | {
      committed: false
      /**
       * `conflict`: the space is missing, deleted, or its rev moved on.
       * `tooManySpaces`: one more copy with records would pass `copyCap`.
       */
      reason: 'conflict' | 'tooManySpaces'
    }

export type RecordPdsSpaceWriterParams = {
  authorityDid: string
  uri: string
  writerDid: string
  repoRev: string
  data: Uint8Array
  nextSpaceRev: NextPdsSpaceRev
  mayWrite: MayAccessPdsSpace
  /** Past this many writers, only the authority and members become new ones. */
  maxWriters: number
}

/**
 * `recorded` has no `update` when the stored commit was already as new; `full`
 * is a new writer the member list does not name, past `maxWriters`.
 */
export type RecordPdsSpaceWriterResult =
  | { status: 'recorded'; update: PdsSpaceUpdate | null }
  | { status: 'notFound' | 'forbidden' | 'unanswered' | 'full' }

/** A change of a space's configuration by its authority, all or nothing. */
export type ConfigurePdsSpaceParams = {
  /** The authority, whose own space this is; the caller holds its repo lock. */
  did: string
  spaceId: number
  /** The new policy; the stored one stays when absent. */
  policy?: string
  /** Empties the member list, before `putMembers`. */
  clearMembers?: boolean
  /** Added, or given this access instead. One without write access is no writer. */
  putMembers?: PdsSpaceMember[]
  /** Members to take off the list, and out of the writers. */
  removeMembers?: string[]
  nextSpaceRev: NextPdsSpaceRev
  /** The commit that publishes the change to the space's readers. */
  commit?: PdsSpaceCommit
}

/** `updates` are the writers removed and the commit, in `spaceRev` order. */
export type ConfigurePdsSpaceResult =
  { configured: false } | { configured: true; updates: PdsSpaceUpdate[] }

export interface PdsDatabase {
  createPdsRepo(params: CreatePdsRepoParams): Promise<PdsRepo>
  getPdsRepo(params: GetPdsRepoParams): Promise<PdsRepo | null>
  getPdsRepoByHandle(params: GetPdsRepoByHandleParams): Promise<PdsRepo | null>
  getPdsPendingAccount(params: {
    actorId: string
  }): Promise<PdsPendingAccount | null>
  // The pending account holding `handle`, while its actor still exists.
  getPdsPendingAccountByHandle(params: {
    handle: string
  }): Promise<PdsPendingAccount | null>
  // Inserts the pending account unless a live repo or another pending account
  // holds its handle (checked in the same transaction; the unique index on
  // the handle settles a race).
  createPdsPendingAccount(
    params: Omit<PdsPendingAccount, 'createdAt'>
  ): Promise<CreatePdsPendingAccountResult>
  deletePdsPendingAccount(params: {
    actorId: string
    did: string
  }): Promise<void>
  getPdsRepoSigningKey(params: { did: string }): Promise<string | null>
  /** The encrypted KEM key, or null while the account has none. */
  getPdsRepoKemKey(params: { did: string }): Promise<PdsRepoKemKey | null>
  /**
   * Stores the KEM key only while the repo has none and is not deleted; false
   * otherwise (another call stored one first).
   */
  setPdsRepoKemKey(params: {
    did: string
    kemKey: string
    kemKeyDid: string
  }): Promise<boolean>
  /**
   * Records that the DID document lists the stored KEM key, with the PLC
   * operation that says so, and sequences `event` in the same transaction.
   * False, and nothing written, when the repo is deleted or holds another key.
   */
  publishPdsRepoKemKey(params: PublishPdsRepoKemKeyParams): Promise<boolean>
  listPdsRepos(
    params?: ListPdsReposParams
  ): Promise<{ repos: PdsRepo[]; cursor?: string }>
  listDeletedPdsReposBefore(
    params: ListDeletedPdsReposBeforeParams
  ): Promise<string[]>
  updatePdsRepoHead(params: UpdatePdsRepoHeadParams): Promise<boolean>
  updatePdsRepoIdentity(params: UpdatePdsRepoIdentityParams): Promise<boolean>
  updatePdsRepoStatus(params: {
    did: string
    status: PdsRepoStatus
    /** Also deletes the DID's app sessions, or its app passwords too, atomically. */
    revokeCredentials?: 'sessions' | 'all'
    /**
     * Sequenced in the same transaction, when a row was updated (a missing
     * repo or a tombstone appends none; the same status still counts).
     */
    events?: Omit<AppendPdsEventParams, 'did'>[]
  }): Promise<boolean>

  getPdsPreferences(
    params: GetPdsPreferencesParams
  ): Promise<PdsPreferences | null>
  putPdsPreferences(params: PutPdsPreferencesParams): Promise<PdsPreferences>

  putPdsBlocks(params: PutPdsBlocksParams): Promise<void>
  getPdsBlocks(params: { did: string; cids: string[] }): Promise<PdsBlock[]>
  getPdsBlockSizes(params: {
    did: string
    cids: string[]
  }): Promise<Array<{ cid: string; byteLength: number }>>
  getPdsBlocksByRev(params: {
    did: string
    repoRev?: string
    sinceRev?: string
  }): Promise<PdsBlock[]>
  listPdsBlocks(
    params: ListPdsBlocksParams
  ): Promise<{ blocks: PdsBlock[]; cursor?: string }>

  upsertPdsRecord(params: UpsertPdsRecordParams): Promise<PdsRecord>
  deletePdsRecord(params: {
    did: string
    collection: string
    rkey: string
  }): Promise<boolean>
  getPdsRecord(params: {
    did: string
    collection: string
    rkey: string
  }): Promise<PdsRecord | null>
  listPdsRecords(
    params: ListPdsRecordsParams
  ): Promise<{ records: PdsRecord[]; cursor?: string }>
  listPdsRecordsSinceRev(
    params: ListPdsRecordsSinceRevParams
  ): Promise<PdsRecord[]>
  listPdsCollections(params: { did: string; limit?: number }): Promise<string[]>

  appendPdsEvent(params: AppendPdsEventParams): Promise<PdsEvent>
  listPdsEvents(params?: ListPdsEventsParams): Promise<PdsEvent[]>
  getPdsEventSeqBounds(): Promise<PdsEventSeqBounds>
  deletePdsEventsBefore(params: { before: Date | number }): Promise<number>

  createPdsBlob(params: CreatePdsBlobParams): Promise<PdsBlob>
  getPdsBlob(params: {
    did: string
    cid: string
    includeUnreferenced?: boolean
  }): Promise<PdsBlob | null>
  listPdsBlobs(
    params: ListPdsBlobsParams
  ): Promise<{ blobs: PdsBlob[]; cursor?: string }>
  listPdsBlobStorageKeys(params: { did: string }): Promise<string[]>
  deletePdsBlob(params: {
    did: string
    cid: string
    storageKey?: string
    /** Delete only while no record references the blob. */
    onlyUnreferenced?: boolean
    /** Delete only a row created before this time. */
    createdBefore?: Date | number
  }): Promise<boolean>
  refreshPdsBlobCreatedAt(params: {
    did: string
    cid: string
    createdAt?: Date | number
  }): Promise<void>
  getPdsBlobUsage(params: {
    did: string
  }): Promise<{ totalBytes: number; stagedBytes: number }>
  listStalePdsBlobs(params: {
    before: Date | number
    limit: number
    excludeDids?: string[]
  }): Promise<Array<{ did: string; cid: string; storageKey: string }>>

  putPdsRecordBlobs(params: {
    did: string
    recordUri: string
    blobCids: string[]
  }): Promise<void>
  deletePdsRecordBlobs(params: {
    did: string
    recordUri: string
  }): Promise<void>
  getPdsRecordBlobs(params: {
    did: string
    recordUri: string
  }): Promise<string[]>
  putPdsRecordBacklinks(params: {
    did: string
    collection: string
    rkey: string
    backlinks: PdsBacklinkInput[]
  }): Promise<void>
  deletePdsRecordBacklinks(params: {
    did: string
    collection: string
    rkey: string
  }): Promise<void>
  findPdsBacklinkRecords(params: {
    did: string
    collection: string
    path: string
    linkTo: string
  }): Promise<PdsBacklinkRecord[]>
  countPdsBlobReferences(params: {
    did: string
    blobCid: string
  }): Promise<number>
  countPdsRepoContents(params: { did: string }): Promise<PdsRepoContentCounts>

  initializePdsRepo(
    params: InitializePdsRepoParams
  ): Promise<InitializePdsRepoResult>
  commitPdsRepoWrite(
    params: CommitPdsRepoWriteParams
  ): Promise<CommitPdsRepoWriteResult>
  deletePdsRepoData(params: {
    did: string
  }): Promise<{ blobStorageKeys: string[] }>
  deletePdsRepoContent(params: {
    did: string
  }): Promise<{ blobStorageKeys: string[] }>

  /**
   * Space methods. Space data is private: none of these tables is read by a
   * public path (`spaceTableReaders.test.ts`).
   */
  createPdsSpace(params: CreatePdsSpaceParams): Promise<CreatePdsSpaceResult>
  /** The row for `(did, uri)`, a tombstone included. */
  getPdsSpace(params: { did: string; uri: string }): Promise<PdsSpace | null>
  getPdsSpaceById(params: { spaceId: number }): Promise<PdsSpace | null>
  /** Live spaces in `uri` order. */
  listPdsSpaces(
    params: ListPdsSpacesParams
  ): Promise<{ spaces: PdsListedSpace[]; cursor?: string }>
  /** Changes a live space's policy and member list; not `configured` when gone. */
  configurePdsSpace(
    params: ConfigurePdsSpaceParams
  ): Promise<ConfigurePdsSpaceResult>
  /** The account's entry in the space's member list. */
  getPdsSpaceMember(params: {
    spaceId: number
    memberDid: string
  }): Promise<PdsSpaceMember | null>
  /** Members after `cursor` (a DID), in the order of their DIDs' bytes. */
  listPdsSpaceMembers(params: {
    spaceId: number
    cursor?: string
    limit?: number
  }): Promise<PdsSpaceMember[]>
  countPdsSpaceMembers(params: { spaceId: number }): Promise<number>
  /**
   * Deletes the space's records, ops and blob references, and the blobs no
   * record names any more, and keeps the row as a tombstone with no policy.
   * Its members and writers go too; each notification registration stays,
   * marked as owed a deletion notice for `PDS_SPACE_NOTICE_WINDOW_MS`
   * (`notices`, null when there is none).
   */
  deletePdsSpace(params: {
    did: string
    uri: string
    deletedAt?: Date | number
  }): Promise<{
    deleted: boolean
    blobStorageKeys: string[]
    notices: PdsSpaceNotices | null
  }>
  getPdsSpaceRecord(params: {
    spaceId: number
    collection: string
    rkey: string
  }): Promise<PdsSpaceRecord | null>
  /** Records in path byte order (the order of a STAR archive). */
  listPdsSpaceRecords(
    params: ListPdsSpaceRecordsParams
  ): Promise<{ records: PdsSpaceRecord[]; cursor?: string }>
  listPdsSpaceCollections(params: { spaceId: number }): Promise<string[]>
  /** Applies one space commit in one transaction. */
  commitPdsSpaceWrite(
    params: CommitPdsSpaceWriteParams
  ): Promise<CommitPdsSpaceWriteResult>
  listPdsSpaceRecordOps(
    params: ListPdsSpaceRecordOpsParams
  ): Promise<{ ops: PdsSpaceRecordOp[]; cursor?: { rev: string; idx: number } }>
  /**
   * Moves the account's writer row in the authority's live space to `repoRev`,
   * if the space's policy lets it write; an older commit changes nothing. A
   * new writer the member list does not name, in a managed space any but the
   * authority, needs room under `maxWriters`.
   */
  recordPdsSpaceWriter(
    params: RecordPdsSpaceWriterParams
  ): Promise<RecordPdsSpaceWriterResult>
  /** The space's newest `spaceRev`; null before its first write. */
  getPdsSpaceRev(params: { spaceId: number }): Promise<string | null>
  /**
   * Marks a writer as removed at the space's next `spaceRev`; null when the
   * space is gone or the account is not one of its writers.
   */
  removePdsSpaceWriter(params: {
    spaceId: number
    writerDid: string
    nextSpaceRev: NextPdsSpaceRev
  }): Promise<PdsSpaceUpdate | null>
  /** The writer whose latest change is at `spaceRev`; null once it has a newer. */
  getPdsSpaceWriterAt(params: {
    spaceId: number
    spaceRev: string
  }): Promise<PdsSpaceWriter | null>
  /** Writers after `cursor` (a `spaceRev`), removed ones too, in that order. */
  listPdsSpaceWriters(params: {
    spaceId: number
    cursor?: string
    limit?: number
  }): Promise<PdsSpaceWriter[]>
  /** Whether this endpoint and token are registered and have not lapsed. */
  hasPdsSpaceNotifyRegistration(
    params: { spaceId: number } & PdsSpaceNotifyEndpoint
  ): Promise<boolean>
  /** The space's registrations that have not lapsed, or those of `endpoint`. */
  countPdsSpaceNotifyRegistrations(params: {
    spaceId: number
    endpoint?: string
  }): Promise<number>
  /**
   * Registers or renews an endpoint until `expiresAt`, with no notice owed.
   * Nothing is stored when the space is gone (`notFound`), when its policy no
   * longer lets `reader` in (`forbidden`), or when the endpoint is not
   * registered now and `maxRegistrations` others are, or
   * `maxRegistrationsPerEndpoint` others at the same address (`full`).
   */
  putPdsSpaceNotifyRegistration(
    params: {
      spaceId: number
      expiresAt: Date | number
      maxRegistrations: number
      maxRegistrationsPerEndpoint?: number
      reader?: { did: string | undefined; mayRead: MayAccessPdsSpace }
    } & PdsSpaceNotifyEndpoint
  ): Promise<'registered' | 'notFound' | 'forbidden' | 'unanswered' | 'full'>
  /** Withdraws a registration, unless a notice is still owed to it. */
  deletePdsSpaceNotifyRegistration(
    params: { spaceId: number } & PdsSpaceNotifyEndpoint
  ): Promise<void>
  /**
   * Whether an update of the space has anyone to go to: a registration that has
   * not lapsed, or one that has and was not told so.
   */
  hasPdsSpaceUpdateAudience(params: { spaceId: number }): Promise<boolean>
  /** The registrations that have not lapsed at `now`, at most `limit`. */
  listPdsSpaceNotifyRegistrations(params: {
    spaceId: number
    now: Date | number
    limit: number
  }): Promise<PdsSpaceNotifyRegistration[]>
  /**
   * Marks each registration that lapsed by `now`, once, as owed an expiry
   * notice until `noticeUntil`, and answers how many.
   */
  claimLapsedPdsSpaceNotifyRegistrations(
    params: PdsSpaceNotices & { now: Date | number }
  ): Promise<number>
  /** Registrations still owed one of `notices`, tried at most `attempt` times. */
  listPdsSpaceNotices(
    params: PdsSpaceNotices & { attempt: number; limit: number }
  ): Promise<PdsSpaceNotifyRegistration[]>
  /**
   * Notices never tried, whose delivery window ends between `after` and
   * `before`: the soonest first, one per space and window.
   */
  listUntriedPdsSpaceNotices(params: {
    after: Date | number
    before: Date | number
    cursor?: PdsSpaceNotices
    limit: number
  }): Promise<(PdsSpaceNotices & { authorityDid: string })[]>
  /**
   * Records what a try of `notices` came to. `delivered` owe nothing more,
   * `dropped` are deleted and `failed` have been tried `attempt + 1` times; a
   * registration that owes another notice since, or none, is left alone.
   */
  settlePdsSpaceNotices(
    params: PdsSpaceNotices & {
      attempt: number
      delivered: number[]
      dropped: number[]
      failed: number[]
    }
  ): Promise<void>
  deletePdsSpaceRecordOpsBefore(params: {
    before: Date | number
  }): Promise<number>
  /** Records space credentials as revoked until `expiresAt`. */
  addPdsSpaceRevokedCredentials(params: {
    space: string
    jtis: string[]
    expiresAt: Date | number
  }): Promise<void>
  isPdsSpaceCredentialRevoked(params: {
    space: string
    jti: string
    now?: Date | number
  }): Promise<boolean>
  /** Retention: revoked credentials that expired before `before`. */
  deleteExpiredPdsSpaceRevokedCredentials(params: {
    before: Date | number
  }): Promise<number>
  /**
   * Retention: registrations with no notice pending that lapsed before
   * `lapsedBefore`, and ones whose notice was owed only until `noticeBefore`.
   */
  deleteExpiredPdsSpaceNotifyRegistrations(params: {
    lapsedBefore: Date | number
    noticeBefore: Date | number
  }): Promise<number>
  /**
   * Retention: accounts' copies of other authorities' spaces with no record and
   * no op, last written before the rev `before`.
   */
  listEmptyPdsSpaceCopies(params: {
    before: string
    limit: number
  }): Promise<{ spaceId: number; did: string }[]>
  /** Deletes the copies among `spaceIds` still so; under the repo's lock. */
  deleteEmptyPdsSpaceCopies(params: {
    did: string
    spaceIds: number[]
    before: string
  }): Promise<number>
  /** The blob, only while a record of that space names it. */
  getPdsSpaceBlob(params: {
    did: string
    spaceId: number
    cid: string
  }): Promise<PdsBlob | null>
  listPdsSpaceBlobs(params: {
    spaceId: number
    cursor?: string
    limit?: number
  }): Promise<{ cids: string[]; cursor?: string }>

  createPdsAppPassword(
    params: CreatePdsAppPasswordParams
  ): Promise<PdsAppPasswordSummary>
  countPdsAppPasswords(params: { did: string }): Promise<number>
  listPdsAppPasswords(params: { did: string }): Promise<PdsAppPasswordSummary[]>
  getPdsAppPassword(params: {
    did: string
    id: string
  }): Promise<PdsAppPasswordSummary | null>
  // The account's app passwords whose first 4 characters are `prefix`,
  // with their bcrypt hashes (normally one, at most the 25 the account has).
  listPdsAppPasswordsByPrefix(params: {
    did: string
    prefix: string
  }): Promise<PdsAppPassword[]>
  /** Deletes the app password and its sessions; false when there was none. */
  deletePdsAppPassword(params: { did: string; name: string }): Promise<boolean>
  updatePdsAppPasswordLastUsed(params: {
    id: string
    lastUsedAt?: Date | number
  }): Promise<void>

  createPdsSession(params: CreatePdsSessionParams): Promise<PdsSession>
  getPdsSession(params: { id: string }): Promise<PdsSession | null>
  /**
   * Compare-and-set on `currentRefreshJti`; false when it no longer matches.
   * Keeps the replaced jti (with `nextJti` until `graceExpiresAt`) and tidies
   * the session's replaced tokens past their grace.
   */
  rotatePdsSessionRefresh(
    params: RotatePdsSessionRefreshParams
  ): Promise<boolean>
  getPdsReplacedRefreshToken(params: {
    sessionId: string
    jti: string
  }): Promise<PdsReplacedRefreshToken | null>
  /** Deletes the session only when it belongs to `did`. */
  deletePdsSession(params: { id: string; did: string }): Promise<boolean>
  deletePdsSessionsByAppPassword(params: {
    appPasswordId: string
  }): Promise<number>
  deleteExpiredPdsSessions(params: { before: Date | number }): Promise<number>

  createPdsOAuthRequest(
    params: CreatePdsOAuthRequestParams
  ): Promise<PdsOAuthRequest>
  getPdsOAuthRequest(params: { id: string }): Promise<PdsOAuthRequest | null>
  /** Records consent: the DID and the single-use code's hash and expiry. */
  authorizePdsOAuthRequest(
    params: AuthorizePdsOAuthRequestParams
  ): Promise<boolean>
  /**
   * Atomically claims a code: deletes the request row when `id`, `codeHash`,
   * `clientId` and `domain` match and it has not expired, and returns it.
   * Null means the code was already used or never existed.
   */
  claimPdsOAuthRequest(params: {
    id: string
    codeHash: string
    clientId: string
    domain: string
    now: Date | number
  }): Promise<PdsOAuthRequest | null>
  deletePdsOAuthRequest(params: { id: string }): Promise<boolean>
  deleteExpiredPdsOAuthRequests(params: {
    before: Date | number
  }): Promise<number>

  createPdsOAuthSession(
    params: CreatePdsOAuthSessionParams
  ): Promise<PdsOAuthSession>
  /**
   * Creates the session only while the DID still approves the client for
   * every scope in it (or in `approvedScope`); null otherwise (the app was
   * signed out).
   */
  createApprovedPdsOAuthSession(
    params: CreateApprovedPdsOAuthSessionParams
  ): Promise<PdsOAuthSession | null>
  getPdsOAuthSession(params: { id: string }): Promise<PdsOAuthSession | null>
  getPdsOAuthSessionByRefreshTokenHash(params: {
    refreshTokenHash: string
  }): Promise<PdsOAuthSession | null>
  /** Compare-and-set on `refreshTokenHash`; false when it no longer matches. */
  rotatePdsOAuthSession(params: RotatePdsOAuthSessionParams): Promise<boolean>
  deletePdsOAuthSession(params: { id: string }): Promise<boolean>
  /** Deletes sessions past their lifetime or whose refresh token lapsed. */
  deleteExpiredPdsOAuthSessions(params: {
    before: Date | number
  }): Promise<number>

  getPdsOAuthAuthorizedClient(params: {
    did: string
    clientId: string
  }): Promise<PdsOAuthAuthorizedClient | null>
  upsertPdsOAuthAuthorizedClient(params: {
    did: string
    clientId: string
    scope: string
  }): Promise<void>
  /** The DID's approved clients, newest approval first. */
  listPdsOAuthAuthorizedClients(params: {
    did: string
  }): Promise<PdsOAuthAuthorizedClient[]>
  /**
   * Signs a client out of a DID: its sessions, its answered requests and its
   * approval, in one transaction.
   */
  deletePdsOAuthAuthorizedClient(params: {
    did: string
    clientId: string
  }): Promise<void>
}
