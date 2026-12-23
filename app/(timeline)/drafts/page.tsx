import { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { getConfig } from '@/lib/config'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getAuthorHeldPosts } from '@/lib/services/contentChecks/serializeHeldPosts'
import { getActorProfile } from '@/lib/types/domain/actor'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import { DraftsPage } from './DraftsPage'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = {
  title: 'Drafts'
}

// The drafts themselves live in this browser's IndexedDB, so the server only
// resolves who is looking and hands the client what the composers need, and the
// posts a check kept back, which are the server's.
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

  const currentTime = Date.now()
  return (
    <DraftsPage
      host={host}
      profile={getActorProfile(actor)}
      currentTime={currentTime}
      isMediaUploadEnabled={Boolean(mediaStorage)}
      heldPosts={await getAuthorHeldPosts(database, actor, currentTime)}
    />
  )
}

export default Page
