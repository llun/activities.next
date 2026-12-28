import { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { FC } from 'react'

import { AuthCard } from '@/app/(nosidebar)/AuthCard'
import { getAuthLogoSrc } from '@/app/(nosidebar)/getAuthLogoSrc'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getReturnPath } from '@/lib/utils/getReturnPath'
import { signInHref } from '@/lib/utils/signInHref'

import { ConfirmAccountForm, InvalidCode } from './ConfirmAccountForm'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = {
  title: 'Confirm account'
}

interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

// The page the sign-up email links to. Opening it changes nothing: mail
// scanners and link previews open links too, and used to spend the code before
// the person did. The account is confirmed by the button (a POST, the
// `confirmAccount` server action). A signed-in visitor with a code still gets
// the button, so a re-pointed or rotated code can be used from any session.
const Page: FC<Props> = async ({ searchParams }) => {
  const { verificationCode, redirectBack } = await searchParams
  const code = Array.isArray(verificationCode)
    ? verificationCode[0]
    : verificationCode
  // From the link in the email, which may open in another browser than the one
  // that signed up.
  const returnPath = getReturnPath(redirectBack)

  if (!code) {
    const session = await getServerAuthSession()
    if (session?.user)
      return redirect(returnPath ? signInHref(returnPath) : '/')
  }

  return (
    <AuthCard logoSrc={await getAuthLogoSrc()} title="Confirm your account">
      {code ? (
        <ConfirmAccountForm verificationCode={code} returnPath={returnPath} />
      ) : (
        <InvalidCode returnPath={returnPath} />
      )}
    </AuthCard>
  )
}

export default Page
