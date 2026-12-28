import { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { FC } from 'react'

import { HEATMAP_ADDRESS_PARAMS } from '@/lib/components/fitness/heatmapFilterMenus'
import { PageHeader } from '@/lib/components/page-header'
import { getBaseURL } from '@/lib/config'
import { getPublicMapProvider } from '@/lib/config/mapProvider'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import type { RouteHeatmapFilterOptions } from '@/lib/types/database/fitnessRouteHeatmap'
import { pickAddressParams } from '@/lib/utils/addressParams'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { FitnessHeatmapView } from './FitnessHeatmapView'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Fitness heatmap'
}

interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

const Page: FC<Props> = async ({ searchParams }) => {
  const database = getDatabase()
  if (!database) throw new Error('Database is not available')

  const session = await getServerAuthSession()
  const currentActor = await getActorFromSession(database, session)
  if (!currentActor) {
    return redirect('/auth/signin')
  }

  // Reserve notFound for unavailable data — there is no heatmap without activity.
  const hasFitnessData = await database.getActorHasFitnessData({
    actorId: currentActor.id
  })
  if (!hasFitnessData) {
    return notFound()
  }

  const mapProvider = getPublicMapProvider()

  // The Sport and Year menus list only what has routes. A failed read costs
  // the menus their entries, not the page: they still offer All sports and
  // All time, and the next load asks again.
  const filterOptions: RouteHeatmapFilterOptions = await database
    .getRouteHeatmapFilterOptions({ actorId: currentActor.id })
    .catch((error) => {
      logger.error({
        message: 'Failed to read the route heatmap filter options',
        actorId: currentActor.id,
        err: toLoggableError(error)
      })
      return { sports: [], years: [] }
    })

  // Compute the embed origin on the server (the actor's own canonical domain,
  // falling back to the instance base URL) so the share snippets are identical
  // in SSR and on the client — no `window`, no hydration mismatch.
  let embedOrigin: string
  try {
    embedOrigin = new URL(currentActor.id).origin
  } catch {
    embedOrigin = getBaseURL()
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Heatmaps"
        description="Route density maps aggregated from your activities — one per region."
      />

      <FitnessHeatmapView
        actorId={currentActor.id}
        mapProvider={mapProvider}
        embedOrigin={embedOrigin}
        filterOptions={filterOptions}
        initialParams={pickAddressParams(
          await searchParams,
          HEATMAP_ADDRESS_PARAMS
        )}
      />
    </div>
  )
}

export default Page
