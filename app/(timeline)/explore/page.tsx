import { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { getConfig } from '@/lib/config'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getActorProfile } from '@/lib/types/domain/actor'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import { ExplorePageClient } from './ExplorePageClient'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = {
  title: 'Explore'
}

const Page = async () => {
  const { host, mediaStorage } = getConfig()
  const database = getDatabase()
  if (!database) {
    throw new Error('Failed to load database')
  }

  const session = await getServerAuthSession()
  const actor = await getActorFromSession(database, session)
  if (!actor) {
    return redirect('/auth/signin')
  }

  const [settings, accountActors] = await Promise.all([
    database.getActorSettings({ actorId: actor.id }),
    actor.account?.id
      ? database.getActorsForAccount({ accountId: actor.account.id })
      : []
  ])

  // `currentTime` is passed from the server (a number, not a Date) so the
  // trending-post rows render identical relative timestamps on the server and
  // the client and never trip a hydration mismatch.
  return (
    <ExplorePageClient
      host={host}
      currentTime={Date.now()}
      currentActor={getActorProfile(actor)}
      ownActorIds={accountActors.map((accountActor) => accountActor.id)}
      isMediaUploadEnabled={Boolean(mediaStorage)}
      postLineLimit={settings?.postLineLimit}
    />
  )
}

export default Page
