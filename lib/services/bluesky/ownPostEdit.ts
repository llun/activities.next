// Editing the actor's own Bluesky-only post (a post written on Bluesky, or a
// reply written here to a Bluesky post). Bluesky takes one edit per post in
// its first five minutes, of text, language and media alt text only, keeping
// its links, mentions and tags (lib/utils/blueskyEditEligibility.ts,
// postEditRule.ts). The edit is not stored here: it
// claims the post's one edit in `bluesky_post_edits` with the edited text in
// its snapshot, and EditBlueskyPostJob (postEdit.ts) writes it, waits for the
// AppView to show it and refreshes the stored post, or tells the author why
// Bluesky kept the earlier version.
import crypto from 'node:crypto'

import { isBlueskyEditSendingEnabled } from '@/lib/config/bluesky'
import { APP_RATE_LIMIT_KEY_PREFIX } from '@/lib/database/domains/rateLimit/types'
import type { Database } from '@/lib/database/types'
import type { Actor } from '@/lib/types/domain/actor'
import type { Attachment } from '@/lib/types/domain/attachment'
import { type Status, StatusType } from '@/lib/types/domain/status'
import { isBlueskyStatus } from '@/lib/types/domain/statusHelpers'
import {
  BLUESKY_EDIT_REASONS,
  type BlueskyEditSnapshot,
  getBlueskyEditEligibility
} from '@/lib/utils/blueskyEditEligibility'
import { BLUESKY_PROFILE_PREFIX } from '@/lib/utils/blueskyId'
import { BLUESKY_TOO_LONG_MESSAGE } from '@/lib/utils/blueskyText'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { BlueskyActionError } from './actionErrors'
import { isActorUsable, normalizeBlueskyLanguage } from './crosspost'
import { BLUESKY_NOT_ALLOWED_MESSAGE, isBlueskyAllowed } from './policy'
import {
  type OwnBlueskyPostEditContent,
  publishBlueskyPostEdit,
  toBlueskyEditSnapshot
} from './postEdit'
import { POST_COLLECTION } from './postRecord'
import { blueskyPostToHtml, parseAtUri } from './records'
import {
  BLUESKY_EDIT_REFUSED_MESSAGE,
  BLUESKY_REPLY_RATE_LIMIT,
  BlueskyReplyRateLimitError,
  buildBlueskyPostText,
  isTooLongForBluesky
} from './reply'
import { normalizeBlueskyMentions } from './richText'

export const BLUESKY_OWN_EDIT_EMPTY_MESSAGE = 'Post text cannot be empty.'
export const BLUESKY_OWN_EDIT_RATE_LIMIT_MESSAGE =
  'Too many Bluesky edits. Try again in a few minutes.'
export const BLUESKY_OWN_EDIT_LANGUAGE_MESSAGE =
  'Bluesky can’t use that language code.'

/** A request to edit a Bluesky post the actor does not own. */
export class BlueskyNotOwnPostError extends Error {
  constructor() {
    super('Not your Bluesky post')
    this.name = 'BlueskyNotOwnPostError'
  }
}

/** The DID a Bluesky status's author id names, or null. */
export const blueskyStatusDid = (status: Status): string | null =>
  status.actorId.startsWith(BLUESKY_PROFILE_PREFIX)
    ? status.actorId.slice(BLUESKY_PROFILE_PREFIX.length) || null
    : null

export type OwnBlueskyPostEditInput = {
  // Each absent field keeps the post's own.
  text?: string
  language?: string | null
  spoilerText?: string
  sensitive?: boolean
  // The post's attachment ids (or their media ids), in order.
  mediaIds?: string[]
  mediaAttributes?: { id: string; description?: string | null }[]
}

const attachmentKey = (attachment: Attachment) =>
  `${attachment.mediaId ?? ''}|${attachment.url}`

const findAttachment = (attachments: Attachment[], id: string) =>
  attachments.find(
    (attachment) => attachment.id === id || attachment.mediaId === id
  )

/**
 * Claims the one edit of the actor's own Bluesky post `status` and queues its
 * job. Returns the post as the edit makes it (not stored: the stored post is
 * refreshed once Bluesky shows the edit). Throws BlueskyNotOwnPostError for
 * another account's post, and BlueskyActionError with the reason for an edit
 * Bluesky would not take.
 */
export const editOwnBlueskyPost = async (
  database: Database,
  actor: Actor,
  status: Status,
  input: OwnBlueskyPostEditInput
): Promise<Status> => {
  const did = blueskyStatusDid(status)
  if (
    !isBlueskyStatus(status) ||
    status.type !== StatusType.enum.Note ||
    !did
  ) {
    throw new BlueskyNotOwnPostError()
  }
  const link = await database.getBlueskyAccount({ actorId: actor.id })
  if (!link || link.did !== did) throw new BlueskyNotOwnPostError()
  const record = await database.getBlueskyRecordByStatusId({
    statusId: status.id
  })
  const at = record ? parseAtUri(record.uri) : null
  // A reply still being written has no cid yet: nothing to edit on Bluesky.
  if (
    !record ||
    !record.cid ||
    !at ||
    at.did !== did ||
    at.collection !== POST_COLLECTION
  ) {
    throw new BlueskyActionError(BLUESKY_EDIT_REFUSED_MESSAGE)
  }
  // A cross-post's Bluesky copy takes its edit from the post it copies
  // (postEdit.ts): editing the copy would spend it and split the pair.
  if (await database.getBlueskyCrosspostByUri({ uri: record.uri })) {
    throw new BlueskyActionError(BLUESKY_EDIT_REFUSED_MESSAGE)
  }

  if (!(await isBlueskyAllowed(database))) {
    throw new BlueskyActionError(BLUESKY_NOT_ALLOWED_MESSAGE)
  }
  if (
    !isBlueskyEditSendingEnabled() ||
    !isActorUsable(actor) ||
    !(await database.canSendBlueskyPostEdits({ actorId: actor.id, did }))
  ) {
    throw new BlueskyActionError(BLUESKY_EDIT_REFUSED_MESSAGE)
  }

  // An edit Bluesky sees as no change frees the claim, so each try costs a
  // budget: building the text may look up mentions on the AppView.
  const actorDigest = crypto.createHash('sha256').update(actor.id).digest('hex')
  const budget = await database.consumeRateLimit({
    key: `${APP_RATE_LIMIT_KEY_PREFIX}bluesky-edit:${actorDigest}`,
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    ...BLUESKY_REPLY_RATE_LIMIT
  })
  if (!budget.allowed) {
    throw new BlueskyReplyRateLimitError(BLUESKY_OWN_EDIT_RATE_LIMIT_MESSAGE)
  }

  // The images stay as they are; only their alt text may change.
  // Many clients send an empty `media_ids` on every edit: that keeps them.
  const requested = input.mediaIds?.length
    ? input.mediaIds.map((id) => findAttachment(status.attachments, id))
    : undefined
  const before = toBlueskyEditSnapshot(status) as BlueskyEditSnapshot
  const after: BlueskyEditSnapshot = {
    ...before,
    summary:
      input.spoilerText === undefined ? before.summary : input.spoilerText,
    attachments: requested
      ? requested.map((attachment) =>
          attachment ? attachmentKey(attachment) : ''
        )
      : before.attachments
  }
  const edit = await database.getBlueskyPostEdit({ uri: record.uri })
  const eligibility = getBlueskyEditEligibility({
    windowStart: status.createdAt,
    // An edit Bluesky already showed is in the post's history.
    edited: Boolean(edit) || status.edits.length > 0,
    // Another holder's reason (a relinked DID) is not this actor's to see.
    editReason:
      edit?.state === 'skipped' && edit.actorId === actor.id
        ? edit.error
        : null,
    before,
    after,
    now: Date.now()
  })
  if (!eligibility.ok) throw new BlueskyActionError(eligibility.reason)
  // Bluesky takes no change to a post's labels from here.
  if (
    input.sensitive !== undefined &&
    input.sensitive !== (status.sensitive ?? false)
  ) {
    throw new BlueskyActionError(BLUESKY_EDIT_REASONS.contentWarning)
  }

  const typed =
    input.text === undefined ? null : normalizeBlueskyMentions(input.text)
  if (typed !== null && typed.trim().length === 0) {
    throw new BlueskyActionError(BLUESKY_OWN_EDIT_EMPTY_MESSAGE)
  }
  if (typed !== null && isTooLongForBluesky(typed)) {
    throw new BlueskyActionError(BLUESKY_TOO_LONG_MESSAGE)
  }

  const alts = status.attachments.map((attachment) => {
    const attribute = input.mediaAttributes?.find(
      (item) => findAttachment(status.attachments, item.id) === attachment
    )
    return attribute?.description === undefined
      ? (attachment.name ?? '')
      : (attribute.description ?? '')
  })
  // The alt text is written only when a description changed, and then every
  // one (the stored ones match the record the edit swaps from, its baseCid).
  const altsChanged = alts.some(
    (alt, index) => alt !== (status.attachments[index]?.name ?? '')
  )
  let langs: string[] | null = null
  if (input.language !== undefined) {
    const typedLanguage = input.language?.trim() ?? ''
    const normalized = normalizeBlueskyLanguage(typedLanguage)
    if (typedLanguage && !normalized) {
      throw new BlueskyActionError(BLUESKY_OWN_EDIT_LANGUAGE_MESSAGE)
    }
    langs = normalized ? [normalized] : []
  }
  // Unless the text changes, the record keeps its own, facets included.
  const written =
    typed === null ? null : await buildBlueskyPostText(database, actor, typed)
  const content: OwnBlueskyPostEditContent = {
    kind: 'own',
    text: written?.text ?? null,
    facets: written?.facets ?? null,
    langs,
    alts: altsChanged ? alts : null
  }

  // The unique uri is the claim: a concurrent edit that lost it was the
  // post's second edit.
  const claimed = await database.claimBlueskyPostEdit({
    uri: record.uri,
    statusId: status.id,
    actorId: actor.id,
    did,
    baseCid: record.cid,
    snapshot: JSON.stringify(content)
  })
  if (!claimed) {
    throw new BlueskyActionError(BLUESKY_EDIT_REASONS.alreadyEdited)
  }
  try {
    await publishBlueskyPostEdit(record.uri)
  } catch (error) {
    // The edit is claimed: a row never queued is given up, and its author
    // told, by the maintenance sweep.
    logger.error({
      message: 'Could not queue an edit of an own Bluesky post',
      statusId: status.id,
      err: toLoggableError(error)
    })
  }

  return {
    ...status,
    text: written
      ? blueskyPostToHtml(written.text, written.facets)
      : status.text,
    // The record's languages are not shown here (and a lone one may not
    // replace them, buildOwnEditedRecord), so the answer keeps the post's.
    language: status.language,
    attachments: status.attachments.map((attachment, index) => ({
      ...attachment,
      name: alts[index] ?? attachment.name
    })),
    updatedAt: Date.now()
  }
}
