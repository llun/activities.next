import { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { FC } from 'react'

import { AuthCard, BackToSignInButton } from '@/app/(nosidebar)/AuthCard'
import { getAuthLogoSrc } from '@/app/(nosidebar)/getAuthLogoSrc'
import { getBillingConfig } from '@/lib/config/billing'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getPlanIncluded } from '@/lib/services/billing/planIncluded'
import { getPlanPrices } from '@/lib/services/billing/stripe/prices'
import { getVisitedDomainIdentity } from '@/lib/services/domains/domainIdentity'
import { getVisitedSignUpDomain } from '@/lib/services/domains/visitedSignUpDomain'
import { getReturnPath } from '@/lib/utils/getReturnPath'
import { signInHref } from '@/lib/utils/signInHref'

import { SignUpForm } from './SignUpForm'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = {
  title: 'Create account'
}

interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

const Page: FC<Props> = async ({ searchParams }) => {
  // The page "Create account" was pressed on.
  const returnPath = getReturnPath((await searchParams).redirectBack)
  const database = getDatabase()
  if (!database) throw new Error('Database is not available')

  // Sign-up creates the first profile on the domain this page is visited on,
  // under that domain's settings. When they are closed there is no sign-up to
  // show; send visitors to the landing, whose auth card says so.
  const signUpDomain = await getVisitedSignUpDomain(database)
  if (!signUpDomain.open && !signUpDomain.full) {
    return redirect('/')
  }

  const session = await getServerAuthSession()
  if (session && session.user) {
    // The sign-in page sends a signed-in visitor on, if the session is usable.
    return redirect(returnPath ? signInHref(returnPath) : '/')
  }

  if (signUpDomain.full) {
    return (
      <AuthCard
        logoSrc={await getAuthLogoSrc()}
        title="Sign-ups are full for today"
        description="Come back tomorrow."
        footer={<BackToSignInButton returnPath={returnPath} />}
      />
    )
  }

  // The terms of service and privacy policy of the domain being joined (its
  // own, or the server's). Sign-up requires accepting whichever it has; the
  // server enforces it too, this only asks.
  const { termsOfService, privacyPolicy } = await getVisitedDomainIdentity()
  const prices = signUpDomain.plan
    ? await getPlanPrices(signUpDomain.plan)
    : null
  // Nobody could pay for the account now.
  if (signUpDomain.plan && !prices) return redirect('/')
  const hasAgreement = Boolean(termsOfService || privacyPolicy)

  return (
    <AuthCard
      logoSrc={await getAuthLogoSrc()}
      title={`Join ${signUpDomain.displayName}`}
      description={`Create your profile on ${signUpDomain.domain}`}
    >
      <SignUpForm
        domain={signUpDomain.domain}
        displayName={signUpDomain.displayName}
        returnPath={returnPath}
        payment={
          signUpDomain.plan
            ? {
                prices,
                included: getPlanIncluded({
                  plan: signUpDomain.plan,
                  storageBytes:
                    getBillingConfig().storageBytes[signUpDomain.plan]
                })
              }
            : null
        }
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
