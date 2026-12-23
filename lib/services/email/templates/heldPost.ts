import type { HeldPostState } from '@/lib/database/domains/contentCheck/types'
import {
  type EmailBrand,
  brandBaseURL,
  brandHost
} from '@/lib/services/email/brand'
import {
  button,
  fallbackUrl,
  headline,
  label,
  paragraph
} from '@/lib/services/email/layout/blocks'
import { renderEmail } from '@/lib/services/email/layout/renderEmail'
import { RenderedEmail } from '@/lib/services/email/types'

export interface HeldPostEmailParams {
  recipientEmail: string
  state: Exclude<HeldPostState, 'waiting' | 'released'>
  /** What the check found. */
  reasons: string[]
  /** The post's text; empty for one that is only pictures. */
  text: string
  /** Where a post that went out is, under the recipient's server. */
  statusPath?: string | null
  /** The recipient domain's name and host; the primary's when omitted. */
  brand?: EmailBrand
}

/** What became of a post that a check kept back, for its author. */
export const buildHeldPostEmail = ({
  recipientEmail,
  state,
  reasons,
  text,
  statusPath,
  brand
}: HeldPostEmailParams): RenderedEmail => {
  const host = brandHost(brand)
  const reason = reasons.length > 0 ? ` Reason: ${reasons.join(', ')}.` : ''
  const { subject, title, body } = {
    held: {
      subject: `A moderator has to look at your post on ${host}`,
      title: 'A moderator has to look at your post',
      body: `Your post is saved, but it is not out yet.${reason} You don't have to do anything. In Drafts you can add a note for the moderator, or delete the post.`
    },
    upheld: {
      subject: `Your post on ${host} was not published`,
      title: 'A moderator decided not to publish your post',
      body: `Nobody but you and the moderators can see it.${reason} In Drafts you can read it.`
    },
    published: {
      subject: `Your post on ${host} is out`,
      title: 'Your post is out',
      body: 'A moderator looked at your post and published it.'
    },
    failed: {
      subject: `Your post on ${host} could not be published`,
      title: 'Your post could not be published',
      body: 'Your post may go out, but it could not be made any more, for example because the post it replies to is gone. Its text is still in Drafts.'
    }
  }[state]
  const isOut = state === 'published' && statusPath
  const url = `${brandBaseURL(brand)}${isOut ? statusPath : '/drafts'}`
  const lines = text.split('\n').filter((line) => line.trim())

  return renderEmail({
    brand,
    subject,
    preheader: body,
    blocks: [
      headline(title),
      paragraph(body),
      ...(lines.length > 0
        ? [
            label('Your post:'),
            ...lines.map((line, index) =>
              paragraph(line, { tight: index < lines.length - 1 })
            )
          ]
        : []),
      button({ label: isOut ? 'Open post' : 'Open Drafts', url }),
      fallbackUrl(url)
    ],
    footer: { kind: 'account', recipientEmail }
  })
}
