// Bluesky accounts and posts stored as `actors` / `statuses` rows with
// `network = 'bluesky'` (lib/services/bluesky/records.ts builds their ids),
// the at:// record behind each post, and the follows an actor made on
// Bluesky.
import type { PrunableBlueskyPostCursor } from '@/lib/database/domains/bluesky/prune'
import type { CreateQueueJobParams } from '@/lib/database/domains/queueJob/types'
import type { BlueskyLabel } from '@/lib/utils/blueskyLabels'

export type UpsertBlueskyActorParams = {
  did: string
  handle: string
  name?: string | null
  summary?: string | null
  iconUrl?: string | null
  headerImageUrl?: string | null
  followersCount?: number | null
  followingCount?: number | null
  postsCount?: number | null
}

export type BlueskyPostAttachment = {
  url: string
  thumbnailUrl?: string | null
  mediaType: string
  width?: number
  height?: number
  description?: string
  // The author's own media row the image is read from: set only on a reply
  // written from here, so a media delete sees the reply uses it.
  mediaId?: string
}

export type UpsertBlueskyPostParams = {
  uri: string
  cid: string
  did: string
  rkey: string
  actorId: string
  // Already-rendered HTML (blueskyPostToHtml).
  text: string
  createdAt: number
  replyToStatusId?: string | null
  attachments: BlueskyPostAttachment[]
  // A content-warning label (adult or graphic media): media shown blurred.
  sensitive?: boolean
  // The post's Bluesky labels (lib/utils/blueskyLabels.ts), stored as JSON.
  // Undefined leaves the stored column untouched.
  labels?: BlueskyLabel[]
  // When the AppView indexed this version of an edited post. A post stored
  // under another cid is rewritten in place from these values when this is
  // newer than the stored version; a view without it never rewrites one.
  editedAt?: number
  // Who may read it, as recipients; the public collection when absent. A reply
  // still being written to Bluesky is addressed to its local author only.
  addressedTo?: string[]
  // A hosted post already stored under another cid is rewritten in place from
  // these values, only when `cid` is the record a repo hosted here holds now.
  // A post not stored yet is stored as without it.
  refresh?: boolean
}

// An earlier version of a Bluesky post (app.bsky.feed.getPostVersions), as
// stored in its edit history.
export type BlueskyPostVersion = {
  // Already-rendered HTML, as UpsertBlueskyPostParams.text.
  text: string
  sensitive: boolean
  // The alt text of each image, in order, or null when the version's images
  // do not line up with the stored ones.
  descriptions: string[] | null
  // When the next version replaced this one (that version's editedAt).
  supersededAt: number
}

export type AddBlueskyPostVersionsParams = {
  uri: string
  // The stored version these come before; nothing is written once the post
  // is stored under another cid.
  cid: string
  // Oldest first.
  versions: BlueskyPostVersion[]
}

export type BlueskyRecord = {
  statusId: string
  uri: string
  cid: string
  createdAt: number
}

export type BlueskyFollow = {
  actorId: string
  targetActorId: string
  uri: string
  createdAt: number
}

export type BlueskyInteractionKind = 'like' | 'repost'

export type BlueskyInteraction = {
  actorId: string
  statusId: string
  kind: BlueskyInteractionKind
  uri: string
  createdAt: number
}

export type BlueskyCrosspostState = 'pending' | 'posting' | 'posted' | 'failed'

export type BlueskyCrosspost = {
  statusId: string
  actorId: string
  // The DID of the Bluesky account this row was claimed for; null on a row
  // written before the column existed.
  did: string | null
  // The Bluesky record, once it exists.
  uri: string | null
  cid: string | null
  state: BlueskyCrosspostState
  error: string | null
  createdAt: number
  updatedAt: number
  // The state of the one edit sent to the copy (postEdits.ts), read only by
  // getBlueskyCrosspostsByStatusIds; null when none was. `editReason` is the
  // row's reason when it is `skipped` or `not_shown`.
  editState?: BlueskyPostEditState | null
  editReason?: string | null
  // Whether the author's link to the copy's account may rewrite a post (see
  // canSendBlueskyPostEdits), read only by getBlueskyCrosspostsByStatusIds.
  editGranted?: boolean
}

// `skipped`: an edit here Bluesky can't take, so the copy no longer matches
// the post and takes no later edit either.
export type BlueskyPostEditState =
  'pending' | 'sent' | 'shown' | 'not_shown' | 'skipped'

// The one edit Bluesky takes of a post, sent to its copy by a queue job
// (postEdits.ts, lib/services/bluesky/postEdit.ts).
export type BlueskyPostEdit = {
  uri: string
  statusId: string
  actorId: string
  did: string
  // The record being edited (swapRecord) and, once written, the new one.
  baseCid: string
  newCid: string | null
  // A hash of the record about to be written, set before putRecord.
  recordHash: string | null
  // The claimed edit's BlueskyEditSnapshot, as JSON.
  snapshot: string | null
  state: BlueskyPostEditState
  // Why Bluesky does not show it (for its author's notification), or why it
  // was skipped.
  error: string | null
  createdAt: number
  updatedAt: number
}

export type BlueskyReplyWriteState = 'pending' | 'posting' | 'posted' | 'failed'

// A reply stored here and written to the author's PDS by a queue job
// (replyWrites.ts).
export type BlueskyReplyWrite = {
  statusId: string
  actorId: string
  did: string
  uri: string
  parentStatusId: string
  // The app.bsky.feed.post record to write, as JSON.
  record: string
  // The reply as typed.
  text: string
  state: BlueskyReplyWriteState
  cid: string | null
  error: string | null
  createdAt: number
  updatedAt: number
}

export type CreatePendingBlueskyReplyParams = {
  // The stored copy, with an empty cid until the PDS accepts it, addressed to
  // `write.actorId` only until then.
  post: Omit<UpsertBlueskyPostParams, 'addressedTo'>
  write: {
    actorId: string
    parentStatusId: string
    record: string
    text: string
  }
  // The Bluesky post a quote quotes: stored as an accepted quote edge.
  quotedStatusId?: string
  idempotency?: { actorId: string; key: string; contentHash: string }
}

// A fediverse post and its Bluesky copy (nativeCopies.ts). `blueskyStatusId`
// is null while the copy is not stored here yet.
export type BlueskyPostPair = {
  apStatusId: string
  blueskyStatusId: string | null
  uri: string
}

export interface BlueskyDatabase {
  /**
   * Stores a reply to (or quote of) a Bluesky post and its pending write in
   * one transaction (with its quote edge and Idempotency-Key, when given).
   * Null when its uri is taken.
   */
  createPendingBlueskyReply(
    params: CreatePendingBlueskyReplyParams
  ): Promise<string | null>
  getBlueskyReplyWrite(params: {
    statusId: string
  }): Promise<BlueskyReplyWrite | null>
  /** Claims a pending (or stale posting) write; the attempt id, or null. */
  beginBlueskyReplyWriteAttempt(params: {
    statusId: string
  }): Promise<string | null>
  releaseBlueskyReplyWriteAttempt(params: {
    statusId: string
    attemptId: string
  }): Promise<boolean>
  /** Records the accepted record's cid on the write and the stored copy. */
  markBlueskyReplyWritePosted(params: {
    statusId: string
    attemptId: string
    cid: string
    // The images Bluesky's copy carries, when fewer than the reply was stored
    // with (a PDS that refused the gallery took the first ones): the rest are
    // removed here too.
    imageCount?: number
  }): Promise<boolean>
  /** Marks the write failed and removes its stored reply. */
  failBlueskyReplyWrite(params: {
    statusId: string
    error: string
    attemptId: string
  }): Promise<boolean>
  getStaleBlueskyReplyWrites(params: {
    updatedBefore: number
    limit?: number
  }): Promise<BlueskyReplyWrite[]>
  touchBlueskyReplyWrite(params: { statusId: string }): Promise<void>
  deleteBlueskyReplyWrite(params: { statusId: string }): Promise<void>
  pruneBlueskyReplyWrites(params: { olderThan: number }): Promise<number>
  /**
   * Inserts the `pending` (or `skipped`, with its reason) edit of the Bluesky
   * post `uri`, or leaves the row there alone: Bluesky takes one edit per
   * post. Whether this call claimed it.
   */
  claimBlueskyPostEdit(params: {
    uri: string
    statusId: string
    actorId: string
    did: string
    baseCid: string
    snapshot?: string
    skippedReason?: string
  }): Promise<boolean>
  getBlueskyPostEdit(params: { uri: string }): Promise<BlueskyPostEdit | null>
  /** Notes the hash of the record a `pending` edit is about to write. */
  setBlueskyPostEditRecordHash(params: {
    uri: string
    recordHash: string
  }): Promise<void>
  /** A `pending` edit was written as `newCid`; false when it is not pending. */
  markBlueskyPostEditSent(params: {
    uri: string
    newCid: string
  }): Promise<boolean>
  /**
   * Bluesky shows the edit: the row becomes `shown` and the cross-post of its
   * status takes the new cid, in one transaction. False when it was not sent.
   */
  markBlueskyPostEditShown(params: { uri: string }): Promise<boolean>
  /**
   * A `pending` or `sent` edit Bluesky does not show; false when it is
   * neither (another run finished it).
   */
  markBlueskyPostEditNotShown(params: {
    uri: string
    error: string
  }): Promise<boolean>
  /** Removes a `pending` edit that changed nothing on Bluesky, so the post can still take one. */
  deleteUnsentBlueskyPostEdit(params: { uri: string }): Promise<boolean>
  /** `pending` and `sent` edits that have not changed since `updatedBefore`. */
  getStaleBlueskyPostEdits(params: {
    updatedBefore: number
    limit?: number
  }): Promise<BlueskyPostEdit[]>
  /**
   * Creates or refreshes the actor row of a Bluesky account and returns its
   * id, or null when a non-Bluesky row already holds that id. Writes nothing
   * when every given value is already stored.
   */
  upsertBlueskyActor(params: UpsertBlueskyActorParams): Promise<string | null>
  /**
   * Idempotent on `uri`: `created` is false when the post was stored. A record
   * whose status is gone is replaced. Null for a tombstoned `uri` (a copy
   * removed with its fediverse post), which is never stored again.
   */
  upsertBlueskyPost(
    params: UpsertBlueskyPostParams
  ): Promise<{ statusId: string; created: boolean } | null>
  /**
   * Writes the earlier versions of a stored Bluesky post to its edit history,
   * under the URI's lock, only while it is stored under `cid` and has no
   * history yet. Returns how many versions were written.
   */
  addBlueskyPostVersions(params: AddBlueskyPostVersionsParams): Promise<number>
  isBlueskyRecordTombstoned(params: { uri: string }): Promise<boolean>
  /**
   * Every grouped pair either half of which is among `statusIds`: a posted
   * cross-post whose author still holds the DID it was posted to.
   */
  getBlueskyPostPairs(params: {
    statusIds: string[]
  }): Promise<BlueskyPostPair[]>
  /**
   * Tombstones `uri`, then deletes its stored Bluesky status in a
   * transaction of its own (so a failed delete keeps the tombstone). Returns
   * whether a status was deleted; safe to repeat.
   */
  deleteBlueskyNativeCopy(params: { uri: string }): Promise<boolean>
  /** Removes and tombstones the stored copy of every post of a hosted DID. */
  deleteBlueskyNativeCopiesOfDid(params: { did: string }): Promise<void>
  /**
   * Matches the copy of a post in a repo hosted here to the repo now, under
   * the URI's lock: the record's cid with its tombstone cleared, or null with
   * its copy removed and tombstoned when the record is gone.
   */
  alignBlueskyCopyWithRepo(params: { uri: string }): Promise<string | null>
  /** The URIs of `posts` stored here under another cid than the given one. */
  getStaleBlueskyPostUris(params: {
    posts: { uri: string; cid: string }[]
  }): Promise<string[]>
  /**
   * Up to `limit` stored Bluesky posts stored and posted before `before`
   * that nothing here points at directly, oldest stored first, after `after`
   * (bluesky/prune.ts).
   */
  getUnreferencedBlueskyPosts(params: {
    before: number
    limit: number
    after?: PrunableBlueskyPostCursor
  }): Promise<PrunableBlueskyPostCursor[]>
  /** The ones of `statusIds` not in a thread someone here posted in. */
  filterBlueskyPostsOutsideOwnThreads(params: {
    statusIds: string[]
  }): Promise<string[]>
  /**
   * Deletes those of `statusIds` that are still unused and older than
   * `before`, with their records, checking every rule again (the thread rule
   * and open reports included). Returns how many were deleted.
   */
  deleteUnreferencedBlueskyPosts(params: {
    statusIds: string[]
    before: number
  }): Promise<number>
  /** `uris`, in order, less the stored and the tombstoned ones. */
  getUnstoredBlueskyPostUris(params: { uris: string[] }): Promise<string[]>
  /**
   * The URIs of the actor's posted cross-posts to `did`, newest first; none
   * for a limit below 1.
   */
  getPostedBlueskyCrosspostUris(params: {
    actorId: string
    did: string
    limit?: number
  }): Promise<string[]>
  getBlueskyRecordByStatusId(params: {
    statusId: string
  }): Promise<BlueskyRecord | null>
  getBlueskyRecordByUri(params: { uri: string }): Promise<BlueskyRecord | null>
  /** Whether the status is in the actor's Home (the MAIN timeline). */
  isBlueskyPostInHome(params: {
    actorId: string
    statusId: string
  }): Promise<boolean>
  /**
   * Removes from the actor's Home (the MAIN timeline) any timeline row of a
   * boost (Announce) whose original status is `statusId`. Leaves the Announce
   * status itself and other timelines untouched.
   */
  removeBoostsOfStatusFromHome(params: {
    actorId: string
    statusId: string
  }): Promise<void>

  /** Replaces the record URI of an existing follow. */
  createBlueskyFollow(params: {
    actorId: string
    targetActorId: string
    uri: string
  }): Promise<void>
  deleteBlueskyFollow(params: {
    actorId: string
    targetActorId: string
  }): Promise<void>
  getBlueskyFollow(params: {
    actorId: string
    targetActorId: string
  }): Promise<BlueskyFollow | null>
  getBlueskyFollowTargetIds(params: { actorId: string }): Promise<string[]>

  getBlueskyInteraction(params: {
    actorId: string
    statusId: string
    kind: BlueskyInteractionKind
  }): Promise<BlueskyInteraction | null>
  /** Idempotent on `(actorId, statusId, kind)`: keeps the stored record URI. */
  createBlueskyInteraction(params: {
    actorId: string
    statusId: string
    kind: BlueskyInteractionKind
    uri: string
  }): Promise<void>
  deleteBlueskyInteraction(params: {
    actorId: string
    statusId: string
    kind: BlueskyInteractionKind
  }): Promise<void>
  /**
   * Sets the post's like, repost and reply counters to the given counts,
   * skipping any value that is missing, negative or not an integer.
   */
  setBlueskyPostCounts(params: {
    statusId: string
    likes?: number | null
    reposts?: number | null
    replies?: number | null
  }): Promise<void>

  /**
   * Makes a stored Bluesky post's quote edge `quote`, or removes it for null;
   * a new or changed edge also swaps a `legacyLinkHtml` form in the post's
   * text for `linkHtml`.
   * Does nothing for a status that is not a Bluesky post.
   */
  setBlueskyPostQuote(params: SetBlueskyPostQuoteParams): Promise<void>

  /** Leaves a field out to keep it; `syncError: null` clears it. */
  updateBlueskyAccountSync(params: {
    actorId: string
    lastSyncedAt?: number | null
    syncError?: string | null
  }): Promise<void>

  getBlueskyCrosspost(params: {
    statusId: string
  }): Promise<BlueskyCrosspost | null>
  getBlueskyCrosspostByUri(params: {
    uri: string
  }): Promise<BlueskyCrosspost | null>
  /**
   * Whether the actor's link to `did` may rewrite a post: an account hosted
   * here, or a stored session whose grant covers putRecord.
   */
  canSendBlueskyPostEdits(params: {
    actorId: string
    did: string
  }): Promise<boolean>
  /** The cross-post rows of a page of statuses, keyed by statusId. */
  getBlueskyCrosspostsByStatusIds(params: {
    statusIds: string[]
  }): Promise<Map<string, BlueskyCrosspost>>
  /**
   * Inserts a 'pending' row for the status, or leaves the existing one alone.
   * Returns whether this call created it, so only one caller posts the status.
   * `did` is the account the row is pinned to; omit it only for a legacy row.
   */
  claimBlueskyCrosspost(params: {
    statusId: string
    actorId: string
    did?: string | null
  }): Promise<boolean>
  /**
   * Pins a row that has no DID yet to `did`, before its first post. Never
   * overwrites a DID already recorded. Returns the DID the row holds after the
   * write: `did`, or the one a concurrent writer set first.
   */
  setBlueskyCrosspostDid(params: {
    statusId: string
    did: string
  }): Promise<string | null>
  /**
   * Atomically claims an exclusive posting attempt for a 'pending' row (or a
   * stale 'posting' row older than STALE_CROSSPOST_MS) and returns the new
   * attempt token, or null when another attempt owns it or it is already
   * done/failed.
   */
  beginBlueskyCrosspostAttempt(params: {
    statusId: string
  }): Promise<string | null>
  /**
   * Moves the attempt owner's 'posting' row back to 'pending' with a fresh
   * updatedAt and clears attemptId so the next retry can begin. No-op when
   * another attempt owns it or the row is no longer 'posting'.
   */
  releaseBlueskyCrosspostAttempt(params: {
    statusId: string
    attemptId: string
  }): Promise<boolean>
  /**
   * Records the posted record for the attempt owner's 'posting' row, clears
   * attemptId and the URI's tombstone (the record is live again). Returns whether a row was updated: false when the post was
   * deleted or another attempt took over while the record was being created.
   */
  markBlueskyCrosspostPosted(params: {
    statusId: string
    attemptId: string
    uri: string
    cid: string
  }): Promise<boolean>
  /**
   * Marks the attempt owner's 'posting' row failed and clears attemptId.
   * No-op when another attempt took over or the row is no longer 'posting'.
   */
  markBlueskyCrosspostFailed(params: {
    statusId: string
    attemptId: string
    error: string
  }): Promise<boolean>
  /**
   * Marks a 'pending' row or a stale 'posting' row (older than
   * STALE_CROSSPOST_MS) failed without touching a fresh 'posting' or 'posted'
   * row (for failures before an attempt has been claimed).
   */
  markBlueskyCrosspostFailedIfAttemptable(params: {
    statusId: string
    error: string
  }): Promise<boolean>
  /**
   * Moves a failed cross-post, or a stale pending/posting one (older than
   * STALE_CROSSPOST_MS), back to 'pending'; false otherwise.
   */
  resetBlueskyCrosspostForRetry(params: { statusId: string }): Promise<boolean>
  /**
   * Deletes the cross-post row and returns what was deleted, or null if absent.
   */
  deleteBlueskyCrosspost(params: {
    statusId: string
  }): Promise<BlueskyCrosspost | null>
  /**
   * Deletes the cross-post row and, when `buildQueueJob` returns a job for the
   * deleted row, inserts that queue job in the same transaction. Returns the
   * deleted row, or null if absent.
   */
  deleteBlueskyCrosspostWithQueueJob(params: {
    statusId: string
    buildQueueJob: (crosspost: BlueskyCrosspost) => CreateQueueJobParams | null
  }): Promise<BlueskyCrosspost | null>
  /**
   * Locks the cross-post row in a transaction (`SELECT ... FOR UPDATE` on
   * PostgreSQL), then deletes an in-flight row (pending, posting, or posted
   * without a uri) and returns `{ crosspost, deleted: true }`, or leaves a
   * failed row or a posted row with a uri intact and returns
   * `{ crosspost, deleted: false }` so a non-database queue can publish the
   * delete job before removing the row. Returns null when no row exists.
   */
  deleteBlueskyCrosspostUnlessPosted(params: {
    statusId: string
  }): Promise<{ crosspost: BlueskyCrosspost; deleted: boolean } | null>
  /**
   * Deletes a row only while it is 'pending' or a stale 'posting' row (older
   * than STALE_CROSSPOST_MS), never a fresh 'posting' or 'posted' row whose
   * remote copies are owned by an active attempt or delete/visibility handlers.
   */
  deleteBlueskyCrosspostIfAttemptable(params: {
    statusId: string
  }): Promise<boolean>
}

export type SetBlueskyPostQuoteParams = {
  statusId: string
  quote: {
    quotedStatusId: string
    state: 'accepted' | 'deleted' | 'revoked'
    // Each form an older version stored the link to the quoted post as.
    legacyLinkHtml: string[]
    linkHtml: string
  } | null
}
