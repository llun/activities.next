'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { ComponentProps, FC } from 'react'

import { signInHref } from '@/lib/utils/signInHref'

type Props = Omit<ComponentProps<typeof Link>, 'href'>

/**
 * A link to sign in that returns the visitor to the current page afterwards
 * (`redirectBack`). Use it for every "Sign in" on a page a logged-out visitor
 * can reach; the path alone is kept, not the query.
 */
export const SignInLink: FC<Props> = (props) => {
  const pathname = usePathname()
  return <Link {...props} href={signInHref(pathname)} />
}
