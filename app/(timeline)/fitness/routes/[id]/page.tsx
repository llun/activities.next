import { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'

import { getBaseURL } from '@/lib/config'
import { getPublicMapProvider } from '@/lib/config/mapProvider'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getFitnessPrivacyLocations } from '@/lib/services/fitness-files/privacy'
import { toPlannedRouteEntity } from '@/lib/services/fitness-planned-routes/entities'
import { routeTouchesPrivacyLocation } from '@/lib/services/fitness-planned-routes/privacyCheck'
import { PlannedRouteIdSchema } from '@/lib/services/fitness-planned-routes/requests'
import { getPlannedRouteSpeeds } from '@/lib/services/fitness-planned-routes/speeds'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import { RouteDetailView } from './RouteDetailView'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Fitness Route'
}

interface PageProps {
  params: Promise<{ id: string }>
}

const Page = async ({ params }: PageProps) => {
  const database = getDatabase()
  if (!database) throw new Error('Database is not available')

  const session = await getServerAuthSession()
  const actor = await getActorFromSession(database, session)
  if (!actor) {
    return redirect('/auth/signin')
  }

  // A route id is a UUID, as the API checks: anything else (a NUL byte that
  // PostgreSQL would refuse, among others) is a 404 before any query.
  const parsedId = PlannedRouteIdSchema.safeParse((await params).id)
  if (!parsedId.success) {
    return notFound()
  }
  const id = parsedId.data
  // Owner-scoped: another actor's route is the same 404 as a missing one.
  const row = await database.getFitnessPlannedRoute({ id, actorId: actor.id })
  if (!row) {
    return notFound()
  }

  const currentTime = Date.now()
  const [speeds, settings] = await Promise.all([
    getPlannedRouteSpeeds(database, actor.id, currentTime),
    database.getFitnessSettings({ actorId: actor.id, serviceType: 'general' })
  ])

  // The actor's own canonical domain, falling back to the instance base URL,
  // as the heatmap page builds its share links.
  let shareOrigin: string
  try {
    shareOrigin = new URL(actor.id).origin
  } catch {
    shareOrigin = getBaseURL()
  }

  return (
    <RouteDetailView
      route={toPlannedRouteEntity(row)}
      mapProvider={getPublicMapProvider()}
      speeds={speeds}
      currentTime={currentTime}
      // Only the answer crosses to the client, never the locations themselves.
      touchesPrivacyLocation={routeTouchesPrivacyLocation(
        row.route,
        getFitnessPrivacyLocations(settings)
      )}
      shareOrigin={shareOrigin}
    />
  )
}

export default Page
