import { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { PageHeader } from '@/lib/components/page-header'
import { getDatabase } from '@/lib/database'
import { getFallbackBlockedAccount } from '@/lib/services/accounts/getFallbackBlockedAccount'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import { BlocksList } from './BlocksList'

export const dynamic = 'force-dynamic'
const BLOCKS_PAGE_LIMIT = 80

export const metadata: Metadata = {
  title: 'Blocked accounts'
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

  const blocks = await database.getBlocks({
    actorId: actor.id,
    limit: BLOCKS_PAGE_LIMIT
  })
  const accounts = await Promise.all(
    blocks.map(async (block) => {
      const account = await database.getMastodonActorFromId({
        id: block.targetActorId
      })
      return account ?? getFallbackBlockedAccount(block)
    })
  )

  return (
    <div className="space-y-6">
      <PageHeader
        title="Blocked accounts"
        description="They can’t follow you or see your followers-only posts, and their posts stay out of your timelines. Your public posts stay visible to anyone."
      />

      <BlocksList
        accounts={accounts}
        nextMaxId={
          blocks.length === BLOCKS_PAGE_LIMIT
            ? (blocks[blocks.length - 1]?.id ?? null)
            : null
        }
      />
    </div>
  )
}

export default Page
