import { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { PageHeader } from '@/lib/components/page-header'
import { getDatabase } from '@/lib/database'
import { getFallbackMutedAccount } from '@/lib/services/accounts/getFallbackMutedAccount'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import { MutesList } from './MutesList'

export const dynamic = 'force-dynamic'
const MUTES_PAGE_LIMIT = 80

export const metadata: Metadata = {
  title: 'Muted accounts'
}

const Page = async () => {
  const database = getDatabase()
  if (!database) {
    throw new Error('Failed to load database')
  }

  const session = await getServerAuthSession()
  const actor = await getActorFromSession(database, session)
  if (!actor || !actor.account) {
    return redirect('/auth/signin')
  }

  const mutes = await database.getMutes({
    actorId: actor.id,
    limit: MUTES_PAGE_LIMIT
  })
  const targetActorIds = mutes.map((mute) => mute.targetActorId)
  const hydratedAccounts =
    targetActorIds.length > 0
      ? await database.getMastodonActorsFromIds({ ids: targetActorIds })
      : []
  const accountsByUrl = new Map(
    hydratedAccounts.map((account) => [account.url, account])
  )
  const accounts = mutes.map(
    (mute) =>
      accountsByUrl.get(mute.targetActorId) ?? getFallbackMutedAccount(mute)
  )

  return (
    <div className="space-y-6">
      <PageHeader
        title="Muted accounts"
        description="Hidden from your timelines and notifications. They aren’t told, and can still follow you and see your posts."
      />

      <MutesList
        accounts={accounts}
        nextMaxId={
          mutes.length === MUTES_PAGE_LIMIT
            ? (mutes[mutes.length - 1]?.id ?? null)
            : null
        }
      />
    </div>
  )
}

export default Page
