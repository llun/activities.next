import { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'

import { RoutePlanner } from '@/app/(timeline)/fitness/routes/planner/RoutePlanner'
import { getConfig } from '@/lib/config'
import { getPublicMapProvider } from '@/lib/config/mapProvider'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { toPlannedRouteEntity } from '@/lib/services/fitness-planned-routes/entities'
import { getPlannedRouteSpeeds } from '@/lib/services/fitness-planned-routes/speeds'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Edit route'
}

interface PageProps {
  params: Promise<{ id: string }>
}

const Page = async ({ params }: PageProps) => {
  const database = getDatabase()
  if (!database) {
    throw new Error('Fail to load database')
  }

  const session = await getServerAuthSession()
  const actor = await getActorFromSession(database, session)
  if (!actor) {
    return redirect('/auth/signin')
  }

  const { id } = await params
  // Scoped to the actor, so another person's route id is a 404.
  const stored = await database.getFitnessPlannedRoute({
    id,
    actorId: actor.id
  })
  if (!stored) {
    return notFound()
  }
  const route = toPlannedRouteEntity(stored)

  return (
    <RoutePlanner
      mapProvider={getPublicMapProvider()}
      routingEnabled={Boolean(getConfig().fitnessRouting.endpoint)}
      speeds={await getPlannedRouteSpeeds(database, actor.id, Date.now())}
      initial={{
        id: route.id,
        name: route.name,
        description: route.description,
        sport: route.sport,
        route: route.route
      }}
    />
  )
}

export default Page
