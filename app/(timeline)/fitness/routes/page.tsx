import { ChevronRight, Plus, Route } from 'lucide-react'
import { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'

import { RouteOutline } from '@/lib/components/fitness/RouteOutline'
import { PageHeader } from '@/lib/components/page-header'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { FramedList, FramedListItem } from '@/lib/components/surface/FramedList'
import { Badge } from '@/lib/components/ui/badge'
import { Button } from '@/lib/components/ui/button'
import { getDatabase } from '@/lib/database'
import {
  estimatePlannedRouteSeconds,
  formatPlannedRouteFacts
} from '@/lib/fitness/plannedRoute/summary'
import { formatRelativeTime } from '@/lib/fitness/relativeTime'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { toPlannedRouteSummaryEntity } from '@/lib/services/fitness-planned-routes/entities'
import { getPlannedRouteSpeeds } from '@/lib/services/fitness-planned-routes/speeds'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Fitness Routes'
}

const createRouteAction = (
  <Button asChild size="sm">
    <Link href="/fitness/routes/new">
      <Plus />
      Create route
    </Link>
  </Button>
)

const Page = async () => {
  const database = getDatabase()
  if (!database) throw new Error('Database is not available')

  const session = await getServerAuthSession()
  const actor = await getActorFromSession(database, session)
  if (!actor) {
    return redirect('/auth/signin')
  }

  const currentTime = Date.now()
  const [rows, speeds] = await Promise.all([
    database.getFitnessPlannedRoutesByActor({ actorId: actor.id }),
    getPlannedRouteSpeeds(database, actor.id, currentTime)
  ])
  const routes = rows.map(toPlannedRouteSummaryEntity)

  return (
    <div className="space-y-6">
      <PageHeader
        title="Routes"
        description="Plan a ride, run or walk on the map, then save it and take it with you as a GPX file."
        actions={createRouteAction}
      />

      {routes.length === 0 ? (
        <EmptyState
          icon={Route}
          title="No routes yet"
          action={createRouteAction}
        >
          Draw one on the map or start from a GPX or TCX file.
        </EmptyState>
      ) : (
        <FramedList aria-label="Routes">
          {routes.map((route) => (
            <FramedListItem
              key={route.id}
              href={`/fitness/routes/${encodeURIComponent(route.id)}`}
              prefetch={false}
              className="flex items-center gap-3"
            >
              <span className="flex h-[52px] w-[72px] shrink-0 items-center justify-center rounded-md border bg-muted/40">
                <RouteOutline
                  polyline={route.previewPolyline}
                  className="h-full w-full"
                />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">
                  {route.name}
                </span>
                <span className="block truncate text-sm text-muted-foreground">
                  {formatPlannedRouteFacts(
                    route,
                    estimatePlannedRouteSeconds(
                      route.distanceMeters,
                      route.sport,
                      speeds
                    )
                  )}
                </span>
                <span className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
                  Edited {formatRelativeTime(currentTime - route.updatedAt)}
                  {route.shared && <Badge>Shared</Badge>}
                </span>
              </span>
              <ChevronRight
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground"
              />
            </FramedListItem>
          ))}
        </FramedList>
      )}
    </div>
  )
}

export default Page
