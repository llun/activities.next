// Whether an edit of a post can reach its Bluesky copy. Bluesky's AppView
// takes one edit per post, in the post's first five minutes, that changes
// only text, language, image alt text or adds a self-label; any other edit
// stays here. Shared by the server (lib/services/bluesky/postEdit.ts), which
// decides, and the composer, which says why before the edit is saved.

export const BLUESKY_EDIT_WINDOW_MS = 5 * 60 * 1000

export const BLUESKY_EDIT_REASONS = {
  poll: 'Bluesky copies of polls aren’t edited.',
  alreadyEdited: 'Bluesky already took an edit of this post.',
  windowOver: 'Bluesky only takes edits in its first 5 minutes.',
  media: 'Bluesky can’t change images or video.',
  contentWarning: 'Bluesky can’t change a content warning.',
  sensitiveOff: 'Bluesky can’t remove a content warning.'
} as const

// The parts of a post an edit may not change on Bluesky. `attachments` holds
// one key per attachment, in order; only equality between the two sides
// matters, so each caller picks the key it can read.
export type BlueskyEditSnapshot = {
  isPoll: boolean
  summary: string | null
  sensitive: boolean
  attachments: string[]
}

export type BlueskyEditEligibility =
  { ok: true; remainingMs: number } | { ok: false; reason: string }

export const getBlueskyEditEligibility = ({
  windowStart,
  edited,
  editReason,
  before,
  after,
  now
}: {
  // When the copy was made (the cross-post row's createdAt), in ms.
  windowStart: number
  // Whether the copy already took its edit, or an earlier edit here made it
  // stop matching the post (then `editReason` says how).
  edited: boolean
  editReason?: string | null
  before: BlueskyEditSnapshot
  after: BlueskyEditSnapshot
  now: number
}): BlueskyEditEligibility => {
  if (before.isPoll || after.isPoll) {
    return { ok: false, reason: BLUESKY_EDIT_REASONS.poll }
  }
  if (edited) {
    return {
      ok: false,
      reason: editReason || BLUESKY_EDIT_REASONS.alreadyEdited
    }
  }
  const remainingMs = windowStart + BLUESKY_EDIT_WINDOW_MS - now
  if (remainingMs <= 0) {
    return { ok: false, reason: BLUESKY_EDIT_REASONS.windowOver }
  }
  const reason = getBlueskyEditChangeReason(before, after)
  return reason ? { ok: false, reason } : { ok: true, remainingMs }
}

/** Why Bluesky can't take the change from `before` to `after`, or null. */
export const getBlueskyEditChangeReason = (
  before: BlueskyEditSnapshot,
  after: BlueskyEditSnapshot
): string | null => {
  if (
    before.attachments.length !== after.attachments.length ||
    before.attachments.some((key, index) => key !== after.attachments[index])
  ) {
    return BLUESKY_EDIT_REASONS.media
  }
  // Changing the warning's own text is a text edit: the copy's text is it.
  if (Boolean(before.summary?.trim()) !== Boolean(after.summary?.trim())) {
    return BLUESKY_EDIT_REASONS.contentWarning
  }
  if (before.sensitive && !after.sensitive && after.attachments.length > 0) {
    return BLUESKY_EDIT_REASONS.sensitiveOff
  }
  return null
}

/** `m:ss`, rounded up to the second like Bluesky's own countdown. */
export const formatBlueskyEditTimeLeft = (remainingMs: number): string => {
  const seconds = Math.max(0, Math.ceil(remainingMs / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}
