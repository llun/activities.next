import { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { FC } from 'react'

import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getGallerySuggestionAccuracy } from '@/lib/services/gallery/getGallerySuggestionAccuracy'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import { GallerySuggestionsView } from './GallerySuggestionsView'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Gallery suggestions'
}

const Page: FC = async () => {
  const database = getDatabase()
  if (!database) {
    throw new Error('Fail to load database')
  }

  const session = await getServerAuthSession()
  const actor = await getActorFromSession(database, session)
  if (!actor || !actor.account) {
    return redirect('/auth/signin')
  }

  const data = await getGallerySuggestionAccuracy({ database, owner: actor })

  return <GallerySuggestionsView data={data} />
}

export default Page
