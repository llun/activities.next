import { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { FC } from 'react'

import { AuthCard, AuthCardFooter } from '@/app/(nosidebar)/AuthCard'
import { getAuthLogoSrc } from '@/app/(nosidebar)/getAuthLogoSrc'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getReturnPath } from '@/lib/utils/getReturnPath'
import { signInHref } from '@/lib/utils/signInHref'

import { ResendConfirmationForm } from './ResendConfirmationForm'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = {
  title: 'Send confirmation email'
}

// The signed-out way to get the confirmation email again: an account waiting
// for it cannot sign in to ask.
interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

const Page: FC<Props> = async ({ searchParams }) => {
  const returnPath = getReturnPath((await searchParams).redirectBack)
  const session = await getServerAuthSession()
  if (session?.user) return redirect(returnPath ? signInHref(returnPath) : '/')

  return (
    <AuthCard
      logoSrc={await getAuthLogoSrc()}
      title="Send confirmation email"
      description="Enter the email you signed up with and we'll send the link again."
    >
      <ResendConfirmationForm
        returnPath={returnPath}
        footer={
          <AuthCardFooter>
            Already confirmed?{' '}
            <Link
              href={signInHref(returnPath)}
              className="text-primary-text hover:underline"
            >
              Sign in
            </Link>
          </AuthCardFooter>
        }
      />
    </AuthCard>
  )
}

export default Page
