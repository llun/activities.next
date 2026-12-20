import type { PdsRepoStatusActor } from '@/lib/services/pds/effectiveStatus'

// A Bluesky account linked to an actor (lib/services/bluesky/), the encrypted
// session the atproto client keeps for it, and pending OAuth sign-ins. The
// session and state values are stored as given: the service encrypts them.

// `hosted`: the account is on this server's embedded PDS
// (lib/services/pds/accounts.ts), so it has no stored session.
export type BlueskyAuthType = 'oauth' | 'app_password' | 'hosted'

export interface BlueskyAccount {
  actorId: string
  did: string
  handle: string
  pdsUrl: string
  authType: BlueskyAuthType
  // The handle is the user's own domain, not one their PDS hands out, so it
  // needs a DNS record (or /.well-known/atproto-did) on that domain.
  domainHandle: boolean
  // The server host this actor answers /.well-known/atproto-did for.
  instanceHandle: string | null
  // The last Home sync that finished, and why the latest one failed.
  lastSyncedAt: number | null
  syncError: string | null
  // When Bluesky notifications were last polled/seen for this account.
  notificationsSeenAt: number | null
  // Whether new posts are cross-posted to Bluesky without asking each time.
  crosspostByDefault: boolean
  // When its owner last opened Home here, written at most hourly; null syncs
  // as if just opened (lib/services/bluesky/homeOpened.ts).
  homeOpenedAt: number | null
  createdAt: number
  updatedAt: number
}

export type SaveBlueskyAccountParams = Omit<
  BlueskyAccount,
  | 'instanceHandle'
  | 'lastSyncedAt'
  | 'syncError'
  | 'notificationsSeenAt'
  | 'crosspostByDefault'
  | 'homeOpenedAt'
  | 'createdAt'
  | 'updatedAt'
> & {
  // Left out, a new row cross-posts by default and a relink keeps its choice.
  crosspostByDefault?: boolean
}

// Joins a fediverse profile to the Bluesky actor row of the DID it hosts while
// the two act as one profile (lib/database/domains/blueskyAccount/owner.ts).
export interface BlueskyProfileMerge {
  apActorId: string
  blueskyActorId: string
  // A random UUID per association: a re-merge of the same pair gets a new one.
  generation: string
  createdAt: number
}

export interface BlueskyAccountDatabase {
  getBlueskyProfileMerge(
    params: { apActorId: string } | { blueskyActorId: string }
  ): Promise<BlueskyProfileMerge | null>
  /**
   * The actor that holds the Bluesky rows of an acting actor: the Bluesky
   * actor it is merged with, or itself.
   */
  getBlueskyOwnerActorId(params: { actorId: string }): Promise<string>
  /**
   * The fediverse profile whose domain, username, e-mail and role decide the
   * hosting policy and handle eligibility of an owner: the profile it is
   * merged with, or itself.
   */
  getBlueskyHostingProfileId(params: { actorId: string }): Promise<string>
  /**
   * The actor and account state behind a hosted repo's effective status (see
   * `getPdsRepoStatusActors` in owner.ts); null fails closed.
   */
  getPdsRepoStatusActor(params: {
    did: string
  }): Promise<PdsRepoStatusActor | null>
  getPdsRepoStatusActors(params: {
    dids: string[]
  }): Promise<Map<string, PdsRepoStatusActor | null>>
  /**
   * Ends a merge an interrupted delete left behind (its Bluesky identity has
   * no live repo and no hosted account row); answers whether it did.
   */
  clearStaleHostedOwnership(params: { apActorId: string }): Promise<boolean>
  getBlueskyAccount(params: { actorId: string }): Promise<BlueskyAccount | null>
  getBlueskyAccountByDid(params: {
    did: string
  }): Promise<BlueskyAccount | null>
  /** Only a claim an active admin's actor holds. */
  getBlueskyAccountByInstanceHandle(params: {
    host: string
  }): Promise<BlueskyAccount | null>
  /**
   * Links the DID to the actor, replacing the actor's earlier link (and that
   * link's session, follows and interactions when it was another DID). Returns
   * `did_taken` without writing when another actor already holds the DID.
   * Throws for an outside link of a profile merged with a hosted identity.
   */
  saveBlueskyAccount(
    params: SaveBlueskyAccountParams
  ): Promise<'saved' | 'did_taken'>
  /**
   * Whether the actor may hold `host` as a handle now: an active admin's actor
   * on that domain, neither disabled nor suspended.
   */
  isEligibleInstanceHandleHolder(params: {
    actorId: string
    host: string
  }): Promise<boolean>
  /**
   * Whether the actor may take `host` as a handle: an eligible holder, with no
   * other eligible holder's claim on it.
   */
  canHoldInstanceHandle(params: {
    actorId: string
    host: string
  }): Promise<boolean>
  updateBlueskyAccountIdentity(params: {
    actorId: string
    handle: string
    pdsUrl: string
    domainHandle: boolean
  }): Promise<void>
  updateBlueskyNotificationsSeenAt(params: {
    actorId: string
    seenAt: number | null
  }): Promise<void>
  updateBlueskyCrosspostDefault(params: {
    actorId: string
    crosspostByDefault: boolean
  }): Promise<void>
  /**
   * Records that the owner opened Home at `openedAt`, only when the stored
   * time is unset or before `ifBefore`; true when it wrote.
   */
  setBlueskyHomeOpenedAt(params: {
    actorId: string
    openedAt: number
    ifBefore: number
  }): Promise<boolean>
  /**
   * `false` when another active admin's actor already answers for `host`, or a
   * live hosted Bluesky account of an eligible holder holds it as its handle; a
   * claim whose holder lost that is freed first.
   */
  setBlueskyInstanceHandle(params: {
    actorId: string
    host: string | null
  }): Promise<boolean>
  /**
   * Profiles whose linked account still has a stored session, or is hosted on
   * this server, leaving out ones that are suspended, being deleted, disabled,
   * unapproved or unconfirmed. A merged Bluesky owner is listed as its
   * profile.
   */
  listBlueskyAccountsToSync(): Promise<string[]>
  /**
   * Removes the link, its stored session, its follows and its interactions.
   * With `hostedDid`, only while the row is still the hosted account of that
   * DID, read in the same transaction: a row written meanwhile (a link, or a
   * new hosted account) stays; the DID's ownership ends either way
   * (`endHostedOwnership`). With `did`, only while the row is still that DID's
   * and not a hosted one. Answers whether a row was removed.
   */
  deleteBlueskyAccount(params: {
    actorId: string
    hostedDid?: string
    did?: string
  }): Promise<boolean>

  getBlueskySession(params: { did: string }): Promise<string | null>
  // `canEditPosts`: whether the session may rewrite a post (its grant covers
  // putRecord), read by canSendBlueskyPostEdits.
  setBlueskySession(params: {
    did: string
    session: string
    canEditPosts?: boolean
  }): Promise<void>
  // Sets `canEditPosts` (true unless given) on a session stored before that
  // column, or whose grant no longer counts, while the row still holds
  // `session`.
  markBlueskySessionCanEditPosts(params: {
    did: string
    session: string
    canEditPosts?: boolean
  }): Promise<void>
  deleteBlueskySession(params: { did: string }): Promise<void>

  /** Returns null for a missing or expired state. */
  getBlueskyOAuthState(params: {
    key: string
    now?: number
  }): Promise<string | null>
  /** Also prunes expired states. */
  setBlueskyOAuthState(params: {
    key: string
    state: string
    expiresAt: number
    now?: number
  }): Promise<void>
  deleteBlueskyOAuthState(params: { key: string }): Promise<void>
}
