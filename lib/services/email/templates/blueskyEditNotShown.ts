import { type EmailBrand, brandHost } from '@/lib/services/email/brand'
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

export interface BlueskyEditNotShownEmailParams {
  /** The post's author, who receives this email. */
  recipient: ActorProfile
  /** Why Bluesky kept the earlier version, as the notification row shows it. */
  reason: string
  /** The post as it reads here now, the version Bluesky did not show. */
  text: string
  /** The post's copy on Bluesky, which kept the earlier version. */
  url: string
  /** The visited or recipient domain's name and host; the primary's when omitted. */
  brand?: EmailBrand
}

// A reason from Bluesky often ends without a full stop, or is cut short.
const withFullStop = (reason: string): string =>
  /[.!?…]$/.test(reason.trim()) ? reason.trim() : `${reason.trim()}.`

/**
 * A post cross-posted here was edited, and Bluesky kept the earlier version (or
 * did not take the edit). The author is told why, shown the post as it reads
 * here, and given a link to its copy.
 */
export const buildBlueskyEditNotShownEmail = ({
  recipient,
  reason,
  text,
  url,
  brand
}: BlueskyEditNotShownEmailParams): RenderedEmail =>
  renderEmail({
    brand,
    subject: `Bluesky kept the earlier version of your post from ${brandHost(brand)}`,
    preheader: reason,
    blocks: [
      typeIcon('bluesky_edit_not_shown', brand),
      headline('Bluesky kept the earlier version of your post'),
      paragraph(
        `${withFullStop(reason)} The version edited here is below, and in Notifications.`
      ),
      label('Your post:'),
      // One paragraph per line, tight within a block, so the quote keeps both
      // its line breaks and its blank lines.
      ...text
        .split(/\n\s*\n/)
        .map((block) => block.split('\n').filter((line) => line.trim()))
        .filter((lines) => lines.length > 0)
        .flatMap((lines) =>
          lines.map((line, index) =>
            paragraph(line, { tight: index < lines.length - 1 })
          )
        ),
      button({ label: 'View on Bluesky', url })
    ],
    footer: {
      kind: 'notification',
      eventLabel: 'Bluesky kept an earlier version',
      handle: getMention(recipient, true)
    }
  })
