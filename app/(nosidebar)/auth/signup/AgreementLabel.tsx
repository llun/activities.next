import { FC, ReactNode } from 'react'

interface AgreementLinksProps {
  terms: boolean
  privacy: boolean
  termsLabel?: string
  privacyLabel?: string
}

const PolicyLink: FC<{ href: string; children: ReactNode }> = ({
  href,
  children
}) => (
  <a
    href={href}
    target="_blank"
    rel="noopener noreferrer"
    className="text-primary-text underline hover:no-underline"
  >
    {children}
  </a>
)

// The domain's terms of service and privacy policy, naming only the documents
// it has (a page for one it lacks is a 404). They open in a new tab so what the
// visitor is doing stays as it is.
export const AgreementLinks: FC<AgreementLinksProps> = ({
  terms,
  privacy,
  termsLabel = 'terms of service',
  privacyLabel = 'privacy policy'
}) => (
  <>
    {terms ? (
      <PolicyLink href="/terms-of-service">{termsLabel}</PolicyLink>
    ) : null}
    {terms && privacy ? ' and ' : null}
    {privacy ? (
      <PolicyLink href="/privacy-policy">{privacyLabel}</PolicyLink>
    ) : null}
  </>
)

interface AgreementLabelProps {
  terms: boolean
  privacy: boolean
  // What the person is joining ("Run Club").
  name: string
}

// "I agree to the terms of service and privacy policy of Run Club."
export const AgreementLabel: FC<AgreementLabelProps> = ({
  terms,
  privacy,
  name
}) => (
  <>
    I agree to the <AgreementLinks terms={terms} privacy={privacy} /> of {name}.
  </>
)
