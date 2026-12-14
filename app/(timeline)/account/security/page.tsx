import { Metadata } from 'next'
import { headers } from 'next/headers'
import Link from 'next/link'
import { redirect } from 'next/navigation'

import { ChangePasswordForm } from '@/app/(timeline)/account/security/ChangePasswordForm'
import { PasskeyManager } from '@/app/(timeline)/account/security/PasskeyManager'
import { TwoFactorManager } from '@/app/(timeline)/account/security/TwoFactorManager'
import { PageHeader } from '@/lib/components/page-header'
import { FormRow } from '@/lib/components/surface/FormRow'
import { Frame } from '@/lib/components/surface/Frame'
import { Section } from '@/lib/components/surface/Section'
import { Badge } from '@/lib/components/ui/badge'
import { Button } from '@/lib/components/ui/button'
import { getConfig } from '@/lib/config'
import { getDatabase } from '@/lib/database'
import { resolveAuthServiceName } from '@/lib/services/auth/authServiceName'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { resolveAuthBaseURL } from '@/lib/services/auth/requestOrigin'
import {
  ensureDomainListed,
  getServedDomains
} from '@/lib/services/auth/servedDomains'
import { toTotpIssuer } from '@/lib/services/auth/totpIssuer'
import {
  ensureServedDomainsFresh,
  getServedHostConfig
} from '@/lib/services/domains/servedDomainSnapshot'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Password & sign-in'
}

const Page = async () => {
  const database = getDatabase()
  if (!database) {
    throw new Error('Failed to load database')
  }

  const session = await getServerAuthSession()
  const actor = await getActorFromSession(database, session)
  if (!actor || !actor.account) {
    return redirect('/auth/signin')
  }

  const account = actor.account
  const hasPassword = Boolean(account.passwordHash)
  const config = getConfig()
  // The reset link is the only way to set a first password, and a server with
  // no email settings sends nothing (the request still succeeds).
  const canEmailResetLink = Boolean(config.email)

  // Passkeys are scoped per domain; offer the domains this instance serves and
  // tell the manager which one the user is currently on so it can register here
  // directly and send cross-domain registrations to the right origin.
  await ensureServedDomainsFresh()
  const servedHostConfig = getServedHostConfig(config)
  const authBaseURL = resolveAuthBaseURL(await headers(), servedHostConfig)
  const currentDomain = new URL(authBaseURL).hostname
  // The authenticator app labels the code with this domain's name, the same
  // name /api/auth gives this domain's instance (see resolveAuthServiceName).
  const issuer = toTotpIssuer(
    await resolveAuthServiceName(database, authBaseURL)
  )
  // A wildcard trusted host resolves to a concrete subdomain that the served
  // list (which drops wildcards) won't include, so make sure the current domain
  // is always a chooser option.
  const servedDomains = ensureDomainListed(
    getServedDomains(servedHostConfig),
    currentDomain
  )

  return (
    <div className="space-y-6">
      <PageHeader
        title="Password & sign-in"
        description="Protect how you sign in to this account."
      />

      {hasPassword ? (
        <Section
          title="Password"
          description="Change your password to keep your account secure."
        >
          <ChangePasswordForm />
        </Section>
      ) : (
        // An account made with a passkey or another sign-in service has no
        // current password to confirm, so there is nothing to change: it can
        // set one through the reset link sent to its email address.
        <Section
          title="Password"
          description="Your account signs in without a password, with a passkey or another sign-in service."
        >
          <Frame form>
            <FormRow
              label="Password"
              hint={
                canEmailResetLink
                  ? 'Set one to sign in with your email and password, and to turn on two-factor authentication. We email you a link to set it. Setting it signs you out on every device and disconnects connected apps.'
                  : 'This server can’t send email, so a password can’t be set here. Ask the server’s admin.'
              }
            >
              {({ describedBy }) => (
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="gray">Not set</Badge>
                  {canEmailResetLink ? (
                    <Button asChild variant="outline" size="sm">
                      <Link
                        href="/auth/forgot-password"
                        aria-describedby={describedBy}
                      >
                        Set a password
                      </Link>
                    </Button>
                  ) : null}
                </div>
              )}
            </FormRow>
          </Frame>
        </Section>
      )}

      <Section
        title="Two-factor authentication"
        description="Add a verification code after password sign-in."
      >
        <TwoFactorManager
          enabled={account.twoFactorEnabled}
          issuer={issuer}
          hasPassword={hasPassword}
        />
      </Section>

      <PasskeyManager
        domains={servedDomains}
        currentDomain={currentDomain}
        handlePrefix={actor.username}
      />
    </div>
  )
}

export default Page
