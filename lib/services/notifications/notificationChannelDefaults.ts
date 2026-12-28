// Which notification kinds email the recipient until they say otherwise. Read by
// the server when it decides whether to send (`emailNotificationSettings.ts`)
// and by Settings › Notifications for the switch it shows, so the two always
// agree. Dependency-free on purpose: the settings page is a client component.
//
// Every kind emails by default except these, which come often (a like, a
// repost or a reaction, from Bluesky too, which uses the same kinds; a post
// from an account with post alerts on, a poll that ended, an edit of a post you
// reposted) and stay in-app and push only until the member turns email on.
// Push has no such list: every kind pushes by default.
export const EMAIL_OFF_BY_DEFAULT: ReadonlySet<string> = new Set([
  'like',
  'reblog',
  'emoji_reaction',
  'status',
  'poll',
  'update'
])

/** Whether `type` emails, given the stored per-kind email switches. */
export const isEmailNotificationOn = (
  settings: Record<string, boolean | undefined> | undefined,
  type: string
): boolean => {
  const stored = settings?.[type]
  if (stored !== undefined) return stored
  return !EMAIL_OFF_BY_DEFAULT.has(type)
}
