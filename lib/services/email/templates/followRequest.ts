import {
  type EmailBrand,
  brandBaseURL,
  brandHost
} from '@/lib/services/email/brand'
import { toQuoteAuthor } from '@/lib/services/email/layout/actorDisplay'
import {
  button,
  headline,
  paragraph,
  quote,
  typeIcon
} from '@/lib/services/email/layout/blocks'
import { renderEmail } from '@/lib/services/email/layout/renderEmail'
import { RenderedEmail } from '@/lib/services/email/types'
import { ActorProfile, getMention } from '@/lib/types/domain/actor'

import { getEmailActorName, getEmailActorUrl } from './statusUrl'

export interface FollowRequestEmailParams {
  /** The locked account being asked — receives this email. */
  recipient: ActorProfile
  /** The actor requesting to follow. */
  actor: ActorProfile
  /** The visited or recipient domain's name and host; the primary's when omitted. */
  brand?: EmailBrand
}

/** Someone asked to follow a manually-approved account. */
export const buildFollowRequestEmail = ({
  recipient,
  actor,
  brand
}: FollowRequestEmailParams): RenderedEmail => {
  const author = toQuoteAuthor(actor)

  return renderEmail({
    brand,
    subject: `@${actor.username} wants to follow you in ${brandHost(brand)}`,
    preheader: `${author.displayName} (${author.handle}) has requested to follow you.`,
    blocks: [
      typeIcon('follow_request', brand),
      headline([getEmailActorName(actor, brand), ' wants to follow you']),
      paragraph(
        'Your account approves followers manually. Review this request to approve or reject it.'
      ),
      quote({ author, profileUrl: getEmailActorUrl(author.handle, brand) }),
      // Notifications, not the profile: the approve/reject controls live there.
      button({
        label: 'Review request',
        url: `${brandBaseURL(brand)}/notifications`
      })
    ],
    footer: {
      kind: 'notification',
      eventLabel: 'follow requests',
      handle: getMention(recipient, true)
    }
  })
}
