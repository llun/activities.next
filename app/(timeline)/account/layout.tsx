import { FC, ReactNode } from 'react'

import { SectionLayout } from '@/lib/components/section-nav'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getAccountPlan } from '@/lib/services/billing/accountPlan'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import { getAccountFooter, getAccountGroups } from './sections'

interface Props {
  children: ReactNode
}

const Layout: FC<Props> = async ({ children }) => {
  const database = getDatabase()
  const actor = database
    ? await getActorFromSession(database, await getServerAuthSession())
    : null
  const account = actor?.account
  const [actors, plan] =
    database && account
      ? await Promise.all([
          database.getActorsForAccount({ accountId: account.id }),
          getAccountPlan(database, account.id)
        ])
      : [[], null]
  const handle = actor ? `@${actor.username}@${actor.domain}` : undefined

  // Signed out (verify-email opened from the change-email mail on another
  // device): the page is its own auth card, with no Account section header
  // or dropdown around it.
  if (!account) return <>{children}</>

  return (
    <SectionLayout
      label="Account & security"
      shortLabel="Account"
      title="Account & security"
      // The email is not repeated here: the index's identity card and Email &
      // name already show it.
      description="Shared across your profiles."
      indexUrl="/account"
      groups={getAccountGroups(
        handle ? { handle, profileCount: actors.length } : null,
        Boolean(plan)
      )}
      footer={getAccountFooter(handle)}
    >
      {children}
    </SectionLayout>
  )
}

export default Layout
