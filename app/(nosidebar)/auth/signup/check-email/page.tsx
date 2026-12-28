import { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { FC } from 'react'

import {
  AuthCard,
  AuthCardActions,
  AuthCardBody,
  AuthCardFooter,
  BackToSignInButton
} from '@/app/(nosidebar)/AuthCard'
import { getAuthLogoSrc } from '@/app/(nosidebar)/getAuthLogoSrc'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getReturnPath } from '@/lib/utils/getReturnPath'
import { signInHref, withRedirectBack } from '@/lib/utils/signInHref'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = {
  title: 'Check your email'
}

// Where a new account lands when the server sends a confirmation email: the
// account cannot sign in until its link is opened, so say so, and offer to
// send the email again. The address is not repeated here, so it never sits in
// a URL.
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
      title="Check your email"
      description="Your account is almost ready."
    >
      <AuthCardBody>
        <p className="text-sm">
          We sent you an email with a link to confirm your account. Open it and
          press Confirm account, then sign in.
        </p>
        <p className="text-muted-foreground text-sm">
          It can take a few minutes. Check your spam folder if it doesn&apos;t
          arrive.
        </p>
      </AuthCardBody>
      <AuthCardActions>
        <BackToSignInButton returnPath={returnPath} />
        <AuthCardFooter>
          Didn&apos;t get it?{' '}
          <Link
            href={withRedirectBack('/auth/confirmation/new', returnPath)}
            className="text-primary-text hover:underline"
          >
            Send it again
          </Link>
        </AuthCardFooter>
      </AuthCardActions>
    </AuthCard>
  )
}

export default Page
