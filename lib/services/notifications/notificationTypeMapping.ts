import { NotificationType } from '@/lib/types/database/operations'

/**
 * The internal notification types Mastodon groups by default when a client does
 * not pass `grouped_types[]`. Mastodon only groups favourites, reblogs and
 * follows by default; mentions/replies and "status" (a followed account posted)
 * stay individual unless the client explicitly opts into grouping them.
 */
export const DEFAULT_GROUPABLE_TYPES: ReadonlySet<NotificationType> = new Set([
  NotificationType.enum.like,
  NotificationType.enum.reblog,
  NotificationType.enum.follow
])

/**
 * Maps a Mastodon notification type name to this codebase's internal
 * NotificationType values. Returns an array because some Mastodon types cover
 * multiple internal types: Mastodon `mention` maps to both internal `mention`
 * and `reply` since both are serialised as `mention` in the Mastodon API.
 * Unknown Mastodon types are passed through unchanged and cast — callers use
 * these for SQL `whereIn`/`whereNotIn`, so an unrecognised value matches zero
 * rows.
 *
 * Note on `status`: Mastodon's `status` type means "an account you turned on
 * post alerts for posted", which is the internal `status`. The account's own
 * notices (`activity_import`, `gear_service_due` and the Bluesky ones) are
 * serialised as `status` too, having no Mastodon type of their own, so they
 * come back with it.
 */
export const mastodonTypeToInternal = (type: string): NotificationType[] => {
  switch (type) {
    case 'favourite':
      return [NotificationType.enum.like]
    case 'reblog':
      return [NotificationType.enum.reblog]
    // Both internal types serialize as Mastodon `status`, so both have to come
    // back — otherwise `exclude_types[]=status` fails to exclude gear reminders
    // that `types[]=status` also fails to include.
    case 'status':
      return [
        NotificationType.enum.status,
        NotificationType.enum.activity_import,
        NotificationType.enum.gear_service_due,
        NotificationType.enum.bluesky_reply_failed,
        NotificationType.enum.bluesky_edit_not_shown
      ]
    case 'mention':
      return [NotificationType.enum.mention, NotificationType.enum.reply]
    case 'quote':
      return [NotificationType.enum.quote]
    case 'quoted_update':
      return [NotificationType.enum.quoted_update]
    case 'poll':
      return [NotificationType.enum.poll]
    case 'update':
      return [NotificationType.enum.update]
    case 'admin.report':
      return [NotificationType.enum.admin_report]
    // Pleroma dialect (there is no core Mastodon emoji-reaction type), so
    // clients can filter reactions with `types[]`/`exclude_types[]`.
    case 'pleroma:emoji_reaction':
      return [NotificationType.enum.emoji_reaction]
    default:
      return [type as NotificationType]
  }
}

export const mastodonTypesToInternal = (
  types: string[] | undefined
): NotificationType[] | undefined => {
  if (!types) return undefined
  return [...new Set(types.flatMap(mastodonTypeToInternal))]
}

// Mastodon notification entity type names.
export type MastodonNotificationType =
  | 'mention'
  | 'status'
  | 'reblog'
  | 'quote'
  | 'quoted_update'
  | 'follow'
  | 'follow_request'
  | 'favourite'
  | 'poll'
  | 'update'
  | 'admin.sign_up'
  | 'admin.report'
  // Ecosystem dialect (Pleroma/Akkoma), not core Mastodon.
  | 'pleroma:emoji_reaction'

/**
 * Maps this codebase's internal NotificationType to the Mastodon entity type.
 * Inverse direction of mastodonTypeToInternal (see the `status` note there).
 */
export const internalTypeToMastodon = (
  type: NotificationType
): MastodonNotificationType => {
  switch (type) {
    case 'like':
      return 'favourite'
    case 'reply':
      return 'mention'
    case 'reblog':
      return 'reblog'
    case 'quote':
      return 'quote'
    case 'quoted_update':
      return 'quoted_update'
    case 'follow':
      return 'follow'
    case 'follow_request':
      return 'follow_request'
    case 'mention':
      return 'mention'
    case 'status':
    case 'activity_import':
    case 'gear_service_due':
    case 'bluesky_reply_failed':
    case 'bluesky_edit_not_shown':
      return 'status'
    case 'poll':
      return 'poll'
    case 'update':
      return 'update'
    case 'admin_report':
      return 'admin.report'
    case 'emoji_reaction':
      return 'pleroma:emoji_reaction'
    default:
      return 'mention'
  }
}
