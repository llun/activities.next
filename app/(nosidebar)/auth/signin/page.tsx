import { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { FC } from 'react'

import {
  AuthCard,
  AuthCardActions,
  AuthCardFooter
} from '@/app/(nosidebar)/AuthCard'
import { getAuthLogoSrc } from '@/app/(nosidebar)/getAuthLogoSrc'
import { hasExpiredBetterAuthSignature } from '@/app/(nosidebar)/oauth/authorize/authorizeQuery'
import { Alert } from '@/lib/components/surface/Alert'
import { getConfig } from '@/lib/config'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getDomainDisplayName } from '@/lib/services/domains/domainDisplayName'
import { getVisitedDomainIdentity } from '@/lib/services/domains/domainIdentity'
import { getVisitedSignUpDomain } from '@/lib/services/domains/visitedSignUpDomain'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'
import { getReturnPath } from '@/lib/utils/getReturnPath'
import { signUpHref } from '@/lib/utils/signInHref'
import { Booleanish } from '@/lib/utils/zodBooleanish'

import { CredentialForm } from './CredentialForm'
import { PasskeySigninButton } from './PasskeySigninButton'
import {
  resolveSignInRedirect,
  resolveSignInRestartPath
} from './resolveSignInRedirect'
import {
  REFRESHED_SIGN_IN_LINK_MESSAGE,
  SIGNED_UP_MESSAGE
} from './signInErrorMessage'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = {
  title: 'Sign in'
}

// Refresh a link that would expire while the visitor types.
const SIGN_IN_LINK_EXPIRY_MARGIN_SECONDS = 60

interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

// The sign-in forms resume an in-flight OAuth/OIDC request after a fresh login
// (see resolveSignInRedirect). A relying party that targets better-auth's
// authorize endpoint (the advertised authorization_endpoint), or a custom
// /oauth/authorize link, can also land an *already-authenticated* visitor here
// — better-auth bounces a logged-out authorize to /auth/signin, and the user may
// have signed in elsewhere in between. Build the same URLSearchParams the forms
// see so this server entrypoint resumes the request identically instead of
// dropping it on the home timeline.
const toSearchParams = (
  raw: Record<string, string | string[] | undefined>
): URLSearchParams => {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(raw)) {
    if (Array.isArray(value))
      value.forEach((entry) => params.append(key, entry))
    else if (value != null) params.append(key, value)
  }
  return params
}

const Page: FC<Props> = async ({ searchParams }) => {
  const database = getDatabase()
  const session = await getServerAuthSession()

  if (!database) throw new Error('Database is not available')
  const params = toSearchParams(await searchParams)
  // Mastodon `force_login`: /oauth/authorize forwards force_login=true when
  // the client demands a fresh interactive login. Skip the
  // already-authenticated auto-resume so the form renders; the eventual
  // sign-in resumes via the accompanying redirectBack (which omits
  // force_login). safeParse fails on a missing param, which reads as false.
  const forceLoginParam = Booleanish.safeParse(params.get('force_login'))
  const forceLogin = forceLoginParam.success && forceLoginParam.data
  if (session && session.user && !forceLogin) {
    const target = resolveSignInRedirect(params)
    // Only forward to the consent page when the session has a usable actor —
    // /oauth/authorize bounces an actor-less session straight back here, so
    // resuming without one would loop. Plain logins (target '/') skip the lookup.
    if (target === '/') return redirect('/')
    const actor = await getActorFromSession(database, session)
    return redirect(actor ? target : '/')
  }

  if (
    params.get('sig') &&
    hasExpiredBetterAuthSignature(
      params.get('exp') ?? '',
      SIGN_IN_LINK_EXPIRY_MARGIN_SECONDS
    )
  ) {
    const restartPath = resolveSignInRestartPath(params)
    if (restartPath) return redirect(restartPath)
  }

  const linkRefreshedParam = Booleanish.safeParse(params.get('link_refreshed'))
  const refreshed = linkRefreshedParam.success && linkRefreshedParam.data
  // The sign-up route lands here with signedUp=1 when the server sends no
  // confirmation email, so the account can sign in at once.
  const signedUpParam = Booleanish.safeParse(params.get('signedUp'))
  const signedUp = signedUpParam.success && signedUpParam.data
  const notice = refreshed ? (
    <Alert tone="info" title={REFRESHED_SIGN_IN_LINK_MESSAGE} />
  ) : signedUp ? (
    <Alert tone="success" title={SIGNED_UP_MESSAGE} />
  ) : null

  const { auth } = getConfig()
  // The name and sign-ups of the domain this page is visited on (see
  // resolveDomainIdentity and resolveSignUpDomain).
  const [identity, { open: registrationOpen }] = await Promise.all([
    getVisitedDomainIdentity(),
    getVisitedSignUpDomain(database)
  ])
  const serviceName = getDomainDisplayName(identity)
  const credentialEnabled = auth?.enableCredential !== false

  const signUpLine = registrationOpen ? (
    <AuthCardFooter>
      Don&apos;t have an account?{' '}
      <Link
        href={signUpHref(getReturnPath(params.get('redirectBack')))}
        className="text-primary-text hover:underline"
      >
        Create account
      </Link>
    </AuthCardFooter>
  ) : null
  const passkeyButton = (
    <PasskeySigninButton credentialEnabled={credentialEnabled} />
  )

  return (
    <AuthCard
      logoSrc={await getAuthLogoSrc()}
      title={`Sign in to ${serviceName}`}
      description={
        identity.isPaid
          ? undefined
          : 'Your self-hosted corner of the Fediverse.'
      }
    >
      {credentialEnabled ? (
        <CredentialForm
          notice={notice}
          actions={
            <>
              {passkeyButton}
              {signUpLine}
            </>
          }
        />
      ) : (
        <AuthCardActions afterHeader>
          {notice}
          {passkeyButton}
          {signUpLine}
        </AuthCardActions>
      )}
    </AuthCard>
  )
}

export default Page
