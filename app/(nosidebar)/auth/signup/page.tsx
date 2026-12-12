import { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { FC } from 'react'

import { AuthCard } from '@/app/(nosidebar)/AuthCard'
import { getAuthLogoSrc } from '@/app/(nosidebar)/getAuthLogoSrc'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getVisitedDomainIdentity } from '@/lib/services/domains/domainIdentity'
import { getVisitedSignUpDomain } from '@/lib/services/domains/visitedSignUpDomain'

import { SignUpForm } from './SignUpForm'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = {
  title: 'Create account'
}

const Page: FC = async () => {
  const database = getDatabase()
  if (!database) throw new Error('Database is not available')

  // Sign-up creates the first profile on the domain this page is visited on,
  // under that domain's settings. When they are closed there is no sign-up to
  // show; send visitors to the landing, whose auth card says so.
  const signUpDomain = await getVisitedSignUpDomain(database)
  if (!signUpDomain.open) {
    return redirect('/')
  }

  const session = await getServerAuthSession()
  if (session && session.user) {
    return redirect('/')
  }

  // The terms of service and privacy policy of the domain being joined (its
  // own, or the server's). Sign-up requires accepting whichever it has; the
  // server enforces it too, this only asks.
  const { termsOfService, privacyPolicy } = await getVisitedDomainIdentity()
  const hasAgreement = Boolean(termsOfService || privacyPolicy)

  return (
    <AuthCard
      logoSrc={getAuthLogoSrc()}
      title={`Join ${signUpDomain.displayName}`}
      description={`Create your profile on ${signUpDomain.domain}`}
    >
      <SignUpForm
        domain={signUpDomain.domain}
        displayName={signUpDomain.displayName}
        agreement={
          hasAgreement
            ? {
                terms: Boolean(termsOfService),
                privacy: Boolean(privacyPolicy)
              }
            : null
        }
      />
    </AuthCard>
  )
}

export default Page
