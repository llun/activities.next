import {
  Activity,
  AtSign,
  BarChart3,
  Bell,
  Flag,
  Heart,
  type LucideIcon,
  MessageSquareX,
  Pencil,
  PencilLine,
  Quote,
  Repeat2,
  Reply,
  Smile,
  UserPlus,
  Wrench
} from 'lucide-react'

import type { NotificationType } from '@/lib/types/database/operations'

// How a notification row is laid out:
// - 'status'       — post-linking types (like/mention/reply/reblog). Line 1 is
//                    just the verb; the actor avatar + name move to their own
//                    line above the quoted post.
// - 'relationship' — follow / follow request. The actor name lives inline with
//                    the verb on line 1, followed by the handle + action buttons.
// - 'system'       — activity import. A bold headline on line 1 plus an inline
//                    activity card, and a fallback line when the status behind
//                    it is gone.
// - 'plain'        — a self-addressed notice about the account's own data, with
//                    no status and no other actor involved (gear service
//                    reminders). A bold headline plus a link to the surface it
//                    is about. Distinct from 'system' precisely because that
//                    branch treats a missing status as a deleted one.
// - 'reply_failed' — a reply Bluesky did not take. A bold headline, the reason,
//                    and the reply's text (it is gone from the thread) with a
//                    Copy text action; the row opens the post it answered.
// - 'edit_not_shown' — an edit Bluesky kept the earlier version of. A bold
//                    headline, the reason, the post as it reads here now, and
//                    a link to its copy; the row opens the post.
// - 'poll'         — a poll the recipient voted in or wrote has ended. The
//                    poll author's avatar, "A poll you voted in has ended" (or
//                    "Your poll has ended"), then the question and how it came
//                    out; the row opens the poll.
// - 'report'       — a report was filed (admins only). "<Reporter> reported
//                    @handle" with an Admin badge, then the category, attached
//                    posts and the server it came from; the row opens the
//                    report in Admin › Reports.
export type NotificationKind =
  | 'status'
  | 'poll'
  | 'report'
  | 'relationship'
  | 'system'
  | 'plain'
  | 'reply_failed'
  | 'edit_not_shown'

export type NotificationBadgeTone =
  'primary' | 'success' | 'warning' | 'info' | 'destructive'

export interface NotificationTypeConfig {
  // Type badge glyph shown to the left of every row.
  icon: LucideIcon
  // Heart renders filled; the rest keep their outline stroke.
  iconFilled?: boolean
  // `Badge` tone for the glyph tile (per-type accent).
  badgeTone: NotificationBadgeTone
  // The notification text shown on line 1. For status/relationship types it is
  // the verb phrase; for system types it is the full headline.
  verb: string
  kind: NotificationKind
}

// The badge tints are `Badge`'s own tones, so the glyph tiles and the pills
// elsewhere share one set of fills.
const RELATIONSHIP_BADGE: NotificationBadgeTone = 'info'
const PRIMARY_BADGE: NotificationBadgeTone = 'primary'
const LIKE_BADGE: NotificationBadgeTone = 'destructive'
const BOOST_BADGE: NotificationBadgeTone = 'success'
const REACTION_BADGE: NotificationBadgeTone = 'warning'
const POLL_BADGE: NotificationBadgeTone = 'info'
const REPORT_BADGE: NotificationBadgeTone = 'destructive'

export const NOTIFICATION_TYPE_CONFIG: Record<
  NotificationType,
  NotificationTypeConfig
> = {
  follow_request: {
    icon: UserPlus,
    badgeTone: RELATIONSHIP_BADGE,
    verb: 'requested to follow you',
    kind: 'relationship'
  },
  follow: {
    icon: UserPlus,
    badgeTone: RELATIONSHIP_BADGE,
    verb: 'followed you',
    kind: 'relationship'
  },
  like: {
    icon: Heart,
    iconFilled: true,
    badgeTone: LIKE_BADGE,
    verb: 'liked your post',
    kind: 'status'
  },
  mention: {
    icon: AtSign,
    badgeTone: PRIMARY_BADGE,
    verb: 'mentioned you',
    kind: 'status'
  },
  reply: {
    icon: Reply,
    badgeTone: PRIMARY_BADGE,
    verb: 'replied to your post',
    kind: 'status'
  },
  reblog: {
    icon: Repeat2,
    badgeTone: BOOST_BADGE,
    verb: 'reposted your post',
    kind: 'status'
  },
  quote: {
    icon: Quote,
    badgeTone: BOOST_BADGE,
    verb: 'quoted your post',
    kind: 'status'
  },
  quoted_update: {
    icon: PencilLine,
    badgeTone: PRIMARY_BADGE,
    verb: 'edited a post you quoted',
    kind: 'status'
  },
  emoji_reaction: {
    icon: Smile,
    badgeTone: REACTION_BADGE,
    verb: 'reacted to your post',
    kind: 'status'
  },
  activity_import: {
    icon: Activity,
    badgeTone: PRIMARY_BADGE,
    verb: 'Your fitness activity is ready',
    kind: 'system'
  },
  gear_service_due: {
    icon: Wrench,
    badgeTone: PRIMARY_BADGE,
    verb: 'Your gear is due for service',
    kind: 'plain'
  },
  bluesky_reply_failed: {
    icon: MessageSquareX,
    badgeTone: REACTION_BADGE,
    verb: 'Your reply was not posted to Bluesky',
    kind: 'reply_failed'
  },
  bluesky_edit_not_shown: {
    icon: MessageSquareX,
    badgeTone: REACTION_BADGE,
    verb: 'Bluesky kept the earlier version of your post',
    kind: 'edit_not_shown'
  },
  status: {
    icon: Bell,
    badgeTone: PRIMARY_BADGE,
    verb: 'posted',
    kind: 'status'
  },
  poll: {
    icon: BarChart3,
    badgeTone: POLL_BADGE,
    verb: 'A poll you voted in has ended',
    kind: 'poll'
  },
  update: {
    icon: Pencil,
    badgeTone: BOOST_BADGE,
    verb: 'edited a post you reposted',
    kind: 'status'
  },
  admin_report: {
    icon: Flag,
    badgeTone: REPORT_BADGE,
    verb: 'reported',
    kind: 'report'
  }
}

// The poll row's line 1 for the poll's own author.
export const OWN_POLL_ENDED_VERB = 'Your poll has ended'

// "Ride", "Ride and 1 other", "Ride and 2 others" — collapses a grouped row's
// many actors down to the lead actor's name plus a count.
export const getGroupedName = (name: string, groupedCount?: number) => {
  const others = (groupedCount ?? 1) - 1
  if (others <= 0) return name
  return `${name} and ${others} ${others === 1 ? 'other' : 'others'}`
}

// Two-letter monogram for the avatar fallback: initials of the first two words,
// or the first two letters of a single-word name. Uses Array.from so emoji /
// multi-byte code points (common in Fediverse display names) are not split.
export const getInitials = (name: string) => {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return '?'
  if (words.length === 1) {
    return Array.from(words[0]).slice(0, 2).join('').toUpperCase()
  }
  const firstInitial = Array.from(words[0])[0] ?? ''
  const secondInitial = Array.from(words[1])[0] ?? ''
  return (firstInitial + secondInitial).toUpperCase()
}
