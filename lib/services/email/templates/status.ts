import { type EmailBrand, brandHost } from '@/lib/services/email/brand'
import {
  getShortName,
  toQuoteAuthor
} from '@/lib/services/email/layout/actorDisplay'
import {
  button,
  headline,
  quote,
  typeIcon
} from '@/lib/services/email/layout/blocks'
import { renderEmail } from '@/lib/services/email/layout/renderEmail'
import { RenderedEmail } from '@/lib/services/email/types'
import { ActorProfile, getMention } from '@/lib/types/domain/actor'
import { EditableStatus } from '@/lib/types/domain/status'

import { getStatusBody } from './statusBody'
import {
  getEmailActorName,
  getEmailActorProfileUrl,
  getEmailStatusUrl
} from './statusUrl'

export interface NewPostEmailParams {
  /** Who turned on post alerts for `actor` — receives this email. */
  recipient: ActorProfile
  /** The account that posted. */
  actor: ActorProfile
  /** The new post. */
  status: EditableStatus
  /** The visited or recipient domain's name and host; the primary's when omitted. */
  brand?: EmailBrand
}

/**
 * An account the recipient turned on post alerts for posted (the `status`
 * notification). Off by default: the member turns it on in Settings ›
 * Notifications. The quote block shows the new post.
 */
export const buildNewPostEmail = ({
  recipient,
  actor,
  status,
  brand
}: NewPostEmailParams): RenderedEmail =>
  renderEmail({
    brand,
    subject: `New post from @${actor.username} in ${brandHost(brand)}`,
    preheader: `${getShortName(actor)} posted.`,
    blocks: [
      typeIcon('status', brand),
      headline([getEmailActorName(actor, brand), ' posted']),
      quote({
        author: toQuoteAuthor(status.actor ?? actor),
        profileUrl: getEmailActorProfileUrl(status.actor ?? actor, brand),
        body: getStatusBody(status, brand)
      }),
      button({ label: 'View post', url: getEmailStatusUrl(status, brand) })
    ],
    footer: {
      kind: 'notification',
      eventLabel: 'new posts',
      handle: getMention(recipient, true)
    }
  })
