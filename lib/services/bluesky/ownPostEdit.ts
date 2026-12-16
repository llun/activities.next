// Editing the actor's own Bluesky-only post (a post written on Bluesky, or a
// reply written here to a Bluesky post). Bluesky takes one edit per post in
// its first five minutes, of text, language and image alt text only
// (lib/utils/blueskyEditEligibility.ts). The edit is not stored here: it
// claims the post's one edit in `bluesky_post_edits` with the edited text in
// its snapshot, and EditBlueskyPostJob (postEdit.ts) writes it, waits for the
// AppView to show it and refreshes the stored post, or tells the author why
// Bluesky kept the earlier version.
import { isBlueskyEditSendingEnabled } from '@/lib/config/bluesky'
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

import { BlueskyActionError } from './actionErrors'
import { isActorUsable } from './crosspost'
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
  buildBlueskyPostText,
  isTooLongForBluesky
} from './reply'
import { normalizeBlueskyMentions } from './richText'

export const BLUESKY_OWN_EDIT_EMPTY_MESSAGE = 'Post text cannot be empty.'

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
  if (
    !record ||
    !record.cid ||
    !at ||
    at.did !== did ||
    at.collection !== POST_COLLECTION
  ) {
    throw new BlueskyActionError('Record not found', 404)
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

  // The images stay as they are; only their alt text may change.
  const requested = input.mediaIds?.map((id) =>
    findAttachment(status.attachments, id)
  )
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
    editReason: edit?.state === 'skipped' ? edit.error : null,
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
  // Unless the text changes, the record keeps its own, facets included.
  const written =
    typed === null ? null : await buildBlueskyPostText(database, actor, typed)
  const language =
    input.language === undefined ? status.language : input.language?.trim()
  const content: OwnBlueskyPostEditContent = {
    kind: 'own',
    text: written?.text ?? null,
    facets: written?.facets ?? null,
    langs: input.language === undefined ? null : language ? [language] : [],
    alts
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
  await publishBlueskyPostEdit(record.uri)

  return {
    ...status,
    text: written
      ? blueskyPostToHtml(written.text, written.facets)
      : status.text,
    language: language ?? null,
    attachments: status.attachments.map((attachment, index) => ({
      ...attachment,
      name: alts[index] ?? attachment.name
    })),
    updatedAt: Date.now()
  }
}
