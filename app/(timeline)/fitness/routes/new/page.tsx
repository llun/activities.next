import { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { RoutePlanner } from '@/app/(timeline)/fitness/routes/planner/RoutePlanner'
import { getConfig } from '@/lib/config'
import { getPublicMapProvider } from '@/lib/config/mapProvider'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getPlannedRouteSpeeds } from '@/lib/services/fitness-planned-routes/speeds'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'New route'
}

const Page = async () => {
  const database = getDatabase()
  if (!database) {
    throw new Error('Fail to load database')
  }

  const session = await getServerAuthSession()
  const actor = await getActorFromSession(database, session)
  if (!actor) {
    return redirect('/auth/signin')
  }

  return (
    <RoutePlanner
      mapProvider={getPublicMapProvider()}
      routingEnabled={Boolean(getConfig().fitnessRouting.endpoint)}
      speeds={await getPlannedRouteSpeeds(database, actor.id, Date.now())}
    />
  )
}

export default Page
