// A `bluesky_reply_failed` notification names the failed reply through its
// group key: the notification's own statusId is the post it answered, so the
// reply's text and the reason stay readable after the reply itself is gone.
const BLUESKY_REPLY_FAILED_GROUP_PREFIX = 'bluesky_reply_failed:'

export const blueskyReplyFailedGroupKey = (statusId: string) =>
  `${BLUESKY_REPLY_FAILED_GROUP_PREFIX}${statusId}`

/** The failed reply a `bluesky_reply_failed` notification names, if any. */
export const failedBlueskyReplyStatusIdOf = (
  groupKey: string | null | undefined
): string | null =>
  groupKey?.startsWith(BLUESKY_REPLY_FAILED_GROUP_PREFIX)
    ? groupKey.slice(BLUESKY_REPLY_FAILED_GROUP_PREFIX.length)
    : null
