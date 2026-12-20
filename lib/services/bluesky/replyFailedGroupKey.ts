// A `bluesky_reply_failed` notification names the failed reply through its
// group key: the notification's own statusId is the post it answered, so the
// reply's text and the reason stay readable after the reply itself is gone.
const BLUESKY_REPLY_FAILED_GROUP_PREFIX = 'bluesky_reply_failed:'

export const blueskyReplyFailedGroupKey = (statusId: string) =>
  `${BLUESKY_REPLY_FAILED_GROUP_PREFIX}${statusId}`

/**
 * Whether a stored write's record (JSON) is a reply, or a quote that replies
 * to nothing: what its failure calls it.
 */
export const blueskyWriteKind = (record: string): 'reply' | 'quote' => {
  try {
    const parsed: unknown = JSON.parse(record)
    return parsed &&
      typeof parsed === 'object' &&
      !('reply' in parsed) &&
      'embed' in parsed
      ? 'quote'
      : 'reply'
  } catch {
    return 'reply'
  }
}

/** The failed reply a `bluesky_reply_failed` notification names, if any. */
export const failedBlueskyReplyStatusIdOf = (
  groupKey: string | null | undefined
): string | null =>
  groupKey?.startsWith(BLUESKY_REPLY_FAILED_GROUP_PREFIX)
    ? groupKey.slice(BLUESKY_REPLY_FAILED_GROUP_PREFIX.length)
    : null
