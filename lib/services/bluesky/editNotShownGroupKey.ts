// A `bluesky_edit_not_shown` notification names the Bluesky copy whose edit
// was not shown through its group key: the notification's own statusId is the
// local post that was edited, so the copy's row (and the reason it holds) stays
// reachable from the notification.
const BLUESKY_EDIT_NOT_SHOWN_GROUP_PREFIX = 'bluesky_edit_not_shown:'

export const blueskyEditNotShownGroupKey = (uri: string) =>
  `${BLUESKY_EDIT_NOT_SHOWN_GROUP_PREFIX}${uri}`

/** The Bluesky copy a `bluesky_edit_not_shown` notification names, if any. */
export const blueskyEditNotShownUriOf = (
  groupKey: string | null | undefined
): string | null =>
  groupKey?.startsWith(BLUESKY_EDIT_NOT_SHOWN_GROUP_PREFIX)
    ? groupKey.slice(BLUESKY_EDIT_NOT_SHOWN_GROUP_PREFIX.length)
    : null
