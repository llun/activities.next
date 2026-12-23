import { type EmailBrand, brandHost } from '@/lib/services/email/brand'
import {
  getShortName,
  toQuoteAuthor
} from '@/lib/services/email/layout/actorDisplay'
import {
  button,
  headline,
  label,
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

export interface PostEditedEmailParams {
  /** Who reposted the post — receives this email. */
  recipient: ActorProfile
  /** The post's author, who edited it. */
  actor: ActorProfile
  /** The post as it reads after the edit. */
  status: EditableStatus
  /** The visited or recipient domain's name and host; the primary's when omitted. */
  brand?: EmailBrand
}

/**
 * A post the recipient reposted was edited (the `update` notification). Off by
 * default. The quote block shows the post as it reads now.
 */
export const buildPostEditedEmail = ({
  recipient,
  actor,
  status,
  brand
}: PostEditedEmailParams): RenderedEmail =>
  renderEmail({
    brand,
    subject: `@${actor.username} edited a post you reposted in ${brandHost(brand)}`,
    preheader: `${getShortName(actor)} edited a post you reposted.`,
    blocks: [
      typeIcon('update', brand),
      headline([
        getEmailActorName(actor, brand),
        ' edited a post you reposted'
      ]),
      label('The post now reads:'),
      quote({
        author: toQuoteAuthor(status.actor ?? actor),
        profileUrl: getEmailActorProfileUrl(status.actor ?? actor, brand),
        body: getStatusBody(status, brand)
      }),
      button({ label: 'View post', url: getEmailStatusUrl(status, brand) })
    ],
    footer: {
      kind: 'notification',
      eventLabel: 'edits',
      handle: getMention(recipient, true)
    }
  })
