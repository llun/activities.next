import { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { FC } from 'react'

import { AuthCard, AuthCardFooter } from '@/app/(nosidebar)/AuthCard'
import { getAuthLogoSrc } from '@/app/(nosidebar)/getAuthLogoSrc'
import { getServerAuthSession } from '@/lib/services/auth/getSession'

import { ResendConfirmationForm } from './ResendConfirmationForm'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = {
  title: 'Send confirmation email'
}

// The signed-out way to get the confirmation email again: an account waiting
// for it cannot sign in to ask.
const Page: FC = async () => {
  const session = await getServerAuthSession()
  if (session?.user) return redirect('/')

  return (
    <AuthCard
      logoSrc={await getAuthLogoSrc()}
      title="Send confirmation email"
      description="Enter the email you signed up with and we'll send the link again."
    >
      <ResendConfirmationForm
        footer={
          <AuthCardFooter>
            Already confirmed?{' '}
            <Link
              href="/auth/signin"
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
