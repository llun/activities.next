import type { NotificationType } from '@/lib/types/database/operations'

/**
 * The web's notification type tiles (`NotificationTypeBadge`), for the
 * notification emails. Each tone is the `Badge` tint over the email card and
 * its `-text` token for the glyph, pinned as hex because Outlook reads no
 * `hsl()` and an email can't layer a translucent fill. `theme.test.ts`
 * checks them against `app/globals.css` and the web's tones per type.
 */
export type EmailIconTone =
  'primary' | 'info' | 'destructive' | 'success' | 'warning'

export const EMAIL_ICON_TONES: Record<
  EmailIconTone,
  { readonly tile: string; readonly glyph: string }
> = {
  primary: { tile: '#fbede4', glyph: '#b84c05' },
  info: { tile: '#e7eefb', glyph: '#1842b4' },
  destructive: { tile: '#fcebeb', glyph: '#b7282e' },
  success: { tile: '#e6f0ea', glyph: '#116931' },
  warning: { tile: '#fcefd9', glyph: '#833f0c' }
}

/** The notification types that send an email. */
export type EmailIconType = Extract<
  NotificationType,
  | 'follow'
  | 'follow_request'
  | 'like'
  | 'mention'
  | 'reply'
  | 'reblog'
  | 'activity_import'
  | 'gear_service_due'
  | 'bluesky_reply_failed'
  | 'bluesky_edit_not_shown'
  | 'status'
  | 'poll'
  | 'update'
  | 'admin_report'
>

export const EMAIL_ICON_TYPES: Record<EmailIconType, EmailIconTone> = {
  follow: 'info',
  follow_request: 'info',
  like: 'destructive',
  mention: 'primary',
  reply: 'primary',
  reblog: 'success',
  activity_import: 'primary',
  gear_service_due: 'primary',
  bluesky_reply_failed: 'warning',
  bluesky_edit_not_shown: 'warning',
  status: 'primary',
  poll: 'info',
  update: 'success',
  admin_report: 'destructive'
}

// File names avoid the protocol's words: a repost email must not carry
// "reblog" anywhere, its image address included. The repost icon keeps its
// older name, `boost`, because emails already sent link to that address.
const EMAIL_ICON_FILES: Record<EmailIconType, string> = {
  follow: 'follow',
  follow_request: 'follow-request',
  like: 'like',
  mention: 'mention',
  reply: 'reply',
  reblog: 'boost',
  activity_import: 'activity',
  gear_service_due: 'gear-service',
  bluesky_reply_failed: 'bluesky-reply-failed',
  // The same glyph as a reply Bluesky did not take; a kept edit is that kind of
  // notice too.
  bluesky_edit_not_shown: 'bluesky-reply-failed',
  status: 'new-post',
  poll: 'poll',
  update: 'edit',
  admin_report: 'report'
}

/**
 * The glyph image, served from `public/`; `generateEmailIcons.ts` draws it from
 * the web's own icon at three times its 15px size.
 */
export const getEmailIconPath = (type: EmailIconType): string =>
  `/email-icons/${EMAIL_ICON_FILES[type]}.png`
