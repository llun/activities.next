'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { ComponentProps, FC } from 'react'

import { signUpHref } from '@/lib/utils/signInHref'

type Props = Omit<ComponentProps<typeof Link>, 'href'>

/**
 * A link to sign up that returns the visitor to the current page once the new
 * account is confirmed and signed in. Use it for every "Create account" on a
 * page a logged-out visitor can reach, beside `SignInLink`.
 */
export const SignUpLink: FC<Props> = (props) => {
  const pathname = usePathname()
  return <Link {...props} href={signUpHref(pathname)} />
}
