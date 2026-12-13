import { type EmailBrand, brandHost } from '@/lib/services/email/brand'
import { headline, note, paragraph } from '@/lib/services/email/layout/blocks'
import { renderEmail } from '@/lib/services/email/layout/renderEmail'
import { RenderedEmail } from '@/lib/services/email/types'
import { ActorProfile, getMention } from '@/lib/types/domain/actor'

export interface ActorDeletedParams {
  /** The actor that was removed. */
  recipient: ActorProfile
  recipientEmail: string
  /** Instance contact address, if the admin has configured one. */
  contactEmail?: string
  /** The visited or recipient domain's name and host; the primary's when omitted. */
  brand?: EmailBrand
}

/**
 * Deletion receipt. The only email with no call to action: there is nothing
 * left to open, so the card closes on who to contact if this was unexpected.
 */
export const buildActorDeletedEmail = ({
  recipient,
  recipientEmail,
  contactEmail,
  brand
}: ActorDeletedParams): RenderedEmail => {
  const host = brandHost(brand)
  const handle = getMention(recipient, true)

  return renderEmail({
    brand,
    subject: `Your profile ${handle} has been deleted from ${host}`,
    preheader: `Your profile ${handle} and all associated data have been permanently removed.`,
    blocks: [
      headline('Your profile was deleted'),
      paragraph([
        'Your profile ',
        { strong: handle },
        ' has been successfully deleted.'
      ]),
      paragraph(
        `All data associated with this profile, including posts, follows, and media, has been permanently removed from ${host}.`,
        { tight: true }
      ),
      note(
        contactEmail
          ? [
              'If you did not request this deletion, contact your server admin immediately at ',
              { label: contactEmail, href: `mailto:${contactEmail}` },
              '.'
            ]
          : 'If you did not request this deletion, contact your server admin immediately.'
      )
    ],
    footer: { kind: 'account', recipientEmail }
  })
}
