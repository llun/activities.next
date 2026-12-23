import { type EmailBrand, brandHost } from '@/lib/services/email/brand'
import { toQuoteAuthor } from '@/lib/services/email/layout/actorDisplay'
import {
  button,
  headline,
  label,
  paragraph,
  quote,
  typeIcon
} from '@/lib/services/email/layout/blocks'
import { renderEmail } from '@/lib/services/email/layout/renderEmail'
import { RenderedEmail } from '@/lib/services/email/types'
import { getPollResultSummary } from '@/lib/services/polls/pollResult'
import { ActorProfile, getMention } from '@/lib/types/domain/actor'
import { StatusPoll } from '@/lib/types/domain/status'

import { getStatusBody } from './statusBody'
import { getEmailActorProfileUrl, getEmailStatusUrl } from './statusUrl'

export interface PollEndedEmailParams {
  /** A voter, or the poll's author — receives this email. */
  recipient: ActorProfile
  /** The poll's author. */
  actor: ActorProfile
  status: StatusPoll
  /** The visited or recipient domain's name and host; the primary's when omitted. */
  brand?: EmailBrand
}

/**
 * A poll the recipient voted in, or wrote, has ended (the `poll`
 * notification). Off by default. Shows the question and how it came out.
 */
export const buildPollEndedEmail = ({
  recipient,
  actor,
  status,
  brand
}: PollEndedEmailParams): RenderedEmail => {
  const own = recipient.id === actor.id
  const title = own ? 'Your poll has ended' : 'A poll you voted in has ended'
  const result = getPollResultSummary(status)
  return renderEmail({
    brand,
    subject: `${title} in ${brandHost(brand)}`,
    preheader: result,
    blocks: [
      typeIcon('poll', brand),
      headline(title),
      label('Poll:'),
      quote({
        author: toQuoteAuthor(status.actor ?? actor),
        profileUrl: getEmailActorProfileUrl(status.actor ?? actor, brand),
        body: getStatusBody(status, brand)
      }),
      paragraph(result),
      button({ label: 'View results', url: getEmailStatusUrl(status, brand) })
    ],
    footer: {
      kind: 'notification',
      eventLabel: 'ended polls',
      handle: getMention(recipient, true)
    }
  })
}
