import { buildBaseURL, getBaseURL } from '@/lib/config'
import { type EmailBrand, brandHost } from '@/lib/services/email/brand'
import {
  button,
  fallbackUrl,
  headline,
  note,
  paragraph
} from '@/lib/services/email/layout/blocks'
import { renderEmail } from '@/lib/services/email/layout/renderEmail'
import { RenderedEmail } from '@/lib/services/email/types'
import { withRedirectBack } from '@/lib/utils/signInHref'

export interface VerifyEmailParams {
  recipientEmail: string
  /** The signed code (`signConfirmationCode`), not the stored one. */
  verificationCode: string
  /**
   * The domain of the account's actor, already checked to be one this server
   * serves (`getServedLinkDomain`). The link and the copy name it so the
   * account is confirmed where it lives; omitted or null means the primary
   * host.
   */
  domain?: string | null
  /** The visited or recipient domain's name and host; the primary's when omitted. */
  brand?: EmailBrand
  /** The page to come back to once signed in, carried by the link. */
  returnPath?: string
}

/**
 * Registration confirmation. Sent on sign-up and on every resend through the
 * confirmations endpoint; the link opens the page whose Confirm account
 * button has `verifyAccount` clear the pending code (opening it does not).
 */
export const buildVerifyEmail = ({
  recipientEmail,
  verificationCode,
  domain,
  brand,
  returnPath
}: VerifyEmailParams): RenderedEmail => {
  // The brand's domain wins; `domain` alone (no brand) keeps its own link and copy.
  const linkDomain = brand?.domain || domain
  const host = linkDomain || brandHost(brand)
  // getBaseURL()/buildBaseURL() honour the configured scheme and port, so the
  // link is correct on http/local/custom-port deployments rather than assuming
  // https. The code is base64url and a dot, so encoding is a no-op today — it
  // is here so a future code format cannot silently produce a broken query
  // string.
  const baseURL = linkDomain ? buildBaseURL(linkDomain) : getBaseURL()
  const url = `${baseURL}${withRedirectBack(
    `/auth/confirmation?verificationCode=${encodeURIComponent(verificationCode)}`,
    returnPath
  )}`

  return renderEmail({
    brand,
    subject: 'Confirm your account',
    preheader: `Confirm your email address to finish creating your account on ${host}.`,
    blocks: [
      headline('Confirm your account'),
      paragraph(
        `You're almost done. Confirm this email address to finish creating your account on ${host}.`
      ),
      button({ label: 'Confirm account', url }),
      fallbackUrl(url),
      note(
        `If you didn't create an account on ${host}, you can safely ignore this email.`
      )
    ],
    footer: { kind: 'account', recipientEmail }
  })
}
