import {
  type EmailBrand,
  brandBaseURL,
  brandHost
} from '@/lib/services/email/brand'
import {
  button,
  headline,
  label,
  paragraph,
  typeIcon
} from '@/lib/services/email/layout/blocks'
import { renderEmail } from '@/lib/services/email/layout/renderEmail'
import { RenderedEmail } from '@/lib/services/email/types'
import { ActorProfile, getMention } from '@/lib/types/domain/actor'

export interface BlueskyReplyFailedEmailParams {
  /** The reply's author, who receives this email. */
  recipient: ActorProfile
  /** Why the reply was not posted, as the notification row shows it. */
  reason: string
  /** The reply's text, so it is not lost with the reply. */
  text: string
  /** The visited or recipient domain's name and host; the primary's when omitted. */
  brand?: EmailBrand
  /** A quote that replied to nothing is called a quote; a reply otherwise. */
  kind?: 'reply' | 'quote'
}

// A reason from Bluesky often ends without a full stop, or is cut short.
const withFullStop = (reason: string): string =>
  /[.!?…]$/.test(reason.trim()) ? reason.trim() : `${reason.trim()}.`

/**
 * A reply written here to a Bluesky post was not posted to Bluesky and has
 * been removed. The text goes with it, so the author can post it again.
 */
export const buildBlueskyReplyFailedEmail = ({
  recipient,
  reason,
  text,
  brand,
  kind = 'reply'
}: BlueskyReplyFailedEmailParams): RenderedEmail =>
  renderEmail({
    brand,
    subject: `Your ${kind} was not posted to Bluesky from ${brandHost(brand)}`,
    preheader: reason,
    blocks: [
      typeIcon('bluesky_reply_failed', brand),
      headline(`Your ${kind} was not posted to Bluesky`),
      // A reply may be images alone: then there is no text to keep.
      ...(text.trim()
        ? [
            paragraph(
              `${withFullStop(reason)} The ${kind} was removed, and its text is below and in Notifications.`
            ),
            label(`Your ${kind}:`),
            // One paragraph per line, tight within a block, so the copied text
            // keeps both its line breaks and its blank lines.
            ...text
              .split(/\n\s*\n/)
              .map((block) => block.split('\n').filter((line) => line.trim()))
              .filter((lines) => lines.length > 0)
              .flatMap((lines) =>
                lines.map((line, index) =>
                  paragraph(line, { tight: index < lines.length - 1 })
                )
              )
          ]
        : [
            paragraph(
              `${withFullStop(reason)} The ${kind} was removed. It had images and no text.`
            )
          ]),
      button({
        label: 'Open notifications',
        url: `${brandBaseURL(brand)}/notifications`
      })
    ],
    footer: {
      kind: 'notification',
      eventLabel: 'Bluesky replies not posted',
      handle: getMention(recipient, true)
    }
  })
