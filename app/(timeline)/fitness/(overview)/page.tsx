import { Activity } from 'lucide-react'
import { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { FC } from 'react'

import { ActorFitnessDashboard } from '@/app/(timeline)/fitness/ActorFitnessDashboard'
import { FitnessOverviewActions } from '@/app/(timeline)/fitness/FitnessOverviewActions'
import { OverviewHeaderSlot } from '@/app/(timeline)/fitness/FitnessOverviewHeader'
import { RecentFitnessActivities } from '@/app/(timeline)/fitness/RecentFitnessActivities'
import {
  UnfinishedActivitiesNotice,
  type UnfinishedActivity
} from '@/app/(timeline)/fitness/UnfinishedActivitiesNotice'
import {
  readActivityTypeParam,
  readRecentLimitParam,
  resolveActivityTypeFilter
} from '@/app/(timeline)/fitness/activityFilter'
import { PageHeader } from '@/lib/components/page-header'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { Button } from '@/lib/components/ui/button'
import { getConfig } from '@/lib/config'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import {
  getUnfinishedFileState,
  getUnfinishedRetryTarget
} from '@/lib/services/fitness-files/unfinishedState'
import { prepareStatusesForWeb } from '@/lib/services/statuses/prepareWebStatuses'
import { getActorProfile } from '@/lib/types/domain/actor'
import { cleanJson } from '@/lib/utils/cleanJson'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'
import { MAX_SEARCH_QUERY_LENGTH } from '@/lib/utils/searchQueryLimits'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Fitness'
}

// The notice names how many activities are not counted yet; past this many the
// count is still a fair picture and Files lists them all.
const UNFINISHED_LIMIT = 200

// The range is the viewer's to choose (year to date by default), so the empty
// state's description names what the page holds, not a fixed span.
const OVERVIEW_DESCRIPTION = 'Your totals and training calendar'

interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

const Page: FC<Props> = async ({ searchParams }) => {
  const database = getDatabase()
  if (!database) throw new Error('Database is not available')

  // A missing/expired session on this first-class signed-in section should take
  // the login path (like Files/Privacy), not look like a missing route.
  const session = await getServerAuthSession()
  const currentActor = await getActorFromSession(database, session)
  if (!currentActor || !currentActor.account) {
    return redirect('/auth/signin')
  }

  const [hasFitnessData, unfinished] = await Promise.all([
    database.getActorHasFitnessData({ actorId: currentActor.id }),
    // The actor's own activities (primary files) that the totals below do not
    // count yet: still importing or processing, failed, or stopped.
    database.getUnfinishedFitnessFiles({
      actorId: currentActor.id,
      primaryOnly: true,
      // In SQL, so refused recordings never crowd real ones out of the limit.
      countableOnly: true,
      limit: UNFINISHED_LIMIT
    })
  ])
  const now = Date.now()
  const unfinishedActivities = unfinished.items.flatMap(
    (file): UnfinishedActivity[] => {
      // A Strava archive's ZIP holds many activities and is listed on Files
      // while they import; each one gets its own row here.
      if (file.fileType === 'zip') return []
      const state = getUnfinishedFileState(file, now)
      // A refused recording is one its post already has: nothing to count.
      if (!state || state === 'refused') return []
      return [
        {
          id: file.id,
          fileName: file.fileName,
          state,
          retry: getUnfinishedRetryTarget(file, state, currentActor.id)
        }
      ]
    }
  )

  // No activity yet: show a discoverable empty state (instead of a 404) so a
  // new user can reach the import / Strava setup pages from the section itself.
  if (!hasFitnessData) {
    return (
      <div className="space-y-6">
        <PageHeader title="Overview" description={OVERVIEW_DESCRIPTION} />
        <UnfinishedActivitiesNotice
          activities={unfinishedActivities}
          total={unfinished.total}
          isFirst
        />
        <EmptyState
          icon={Activity}
          title="No activity yet"
          titleAs="h2"
          action={
            <div className="flex flex-wrap gap-2">
              <Button asChild>
                <Link href="/fitness/files">Import activities</Link>
              </Button>
              <Button variant="outline" asChild>
                <Link href="/fitness/connections/strava">Connect Strava</Link>
              </Button>
            </div>
          }
        >
          Import a FIT, GPX, or TCX file — or connect Strava — to start tracking
          your fitness here.
        </EmptyState>
      </div>
    )
  }

  // Actor-scoped (matching the dashboard + the hasFitnessData gate above) so a
  // multi-actor account shows the signed-in actor's own recent activities.
  // A `?activity=` value is honoured only when it names one of this actor's own
  // stored activity types — see `resolveActivityTypeFilter` for why an unchecked
  // one is not merely useless but unsafe. The extra read is paid for only by a
  // request that asked for a filter.
  const resolvedSearchParams = await searchParams
  const requestedActivityType = readActivityTypeParam(resolvedSearchParams)
  // `?q=`: words the recent activities must match (type, description, gear).
  const rawQuery = resolvedSearchParams.q
  const activityQuery = (Array.isArray(rawQuery) ? rawQuery[0] : rawQuery)
    ?.trim()
    .slice(0, MAX_SEARCH_QUERY_LENGTH)
  // `?show=`: how many of them "Show more" has reached.
  const recentLimit = readRecentLimitParam(resolvedSearchParams)
  const readRecentStatuses = async () => {
    const activityType = requestedActivityType
      ? resolveActivityTypeFilter(
          requestedActivityType,
          await database.getDistinctActivityTypesForActor({
            actorId: currentActor.id
          })
        )
      : undefined
    const filters = {
      actorId: currentActor.id,
      processingStatus: 'completed',
      isPrimary: true,
      // Each row is drawn as its post, so one whose post was deleted would only
      // leave a hole in the list and in "5 of 49".
      hasStatus: true as const,
      // Spread rather than a plain key so "no filter" passes no `activityType` at
      // all. The database method happens to read an explicit `undefined` the same
      // way, but `null` means something else entirely there — "activities with no
      // recorded type" — so the narrowing stays something this call states only
      // when it means it.
      ...(activityType ? { activityType } : {}),
      ...(activityQuery ? { query: activityQuery } : {})
    }
    const recentFiles = await database.getFitnessFilesByActor({
      ...filters,
      limit: recentLimit
    })
    // A page that is not full already holds every match.
    const total =
      recentFiles.length < recentLimit
        ? recentFiles.length
        : await database.countFitnessFilesByActor(filters)
    const statusIds = Array.from(
      new Set(
        recentFiles
          .map((file) => file.statusId)
          .filter((id): id is string => Boolean(id))
      )
    )
    // This page is signed-in only, and these statuses render the same
    // interactive chips as everywhere else — without the viewer their reaction
    // (and like/bookmark) state reads false.
    const statuses =
      statusIds.length > 0
        ? await database.getStatusesByIds({
            statusIds,
            currentActorId: currentActor.id
          })
        : []
    return { activityType, statuses, total }
  }

  // The year chooser's bounds do not depend on the recent activities, so the
  // two are read together rather than one round trip after the other.
  const [
    { activityType, statuses, total },
    { earliest: earliestActivityTime }
  ] = await Promise.all([
    readRecentStatuses(),
    // Bounds the year chooser: the earliest year with a countable activity.
    // An epoch-millisecond number, not a Date, because it crosses into a
    // Client Component.
    database.getFitnessActivityTimeBounds({ actorId: currentActor.id })
  ])

  const currentTime = now
  const host = getConfig().host

  return (
    <div className="space-y-6">
      {/* On wide containers the dashboard fills these slots with the applied
          dates and the range picker, as the desktop and tablet designs lay
          out the heading. They are empty here: the dates are the viewer's
          local days, which only the client knows. On a compact container the
          dashboard keeps its own heading and leaves them empty for good.
          PageHeader cannot tell an empty slot from a filled one, so its
          description and actions wrappers still render: about 4px under
          "Overview" and one unused gap in the row. Accepted; hiding them
          would need the client's width on the server. */}
      <PageHeader
        // Below `md` the section bar already names the page, and the
        // dashboard's own period heading follows, so "Overview" stays in the
        // outline only: one visible heading on a phone.
        title={<span className="max-md:sr-only">Overview</span>}
        description={<OverviewHeaderSlot slot="dates" />}
        actions={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <FitnessOverviewActions
              canSearch={
                statuses.length > 0 ||
                Boolean(activityType) ||
                Boolean(activityQuery?.trim())
              }
            />
            <OverviewHeaderSlot slot="range" />
          </div>
        }
      />

      <UnfinishedActivitiesNotice
        activities={unfinishedActivities}
        total={unfinished.total}
      />

      <ActorFitnessDashboard
        actorId={currentActor.id}
        currentTime={currentTime}
        selectedActivityType={activityType}
        activityQuery={activityQuery}
        earliestActivityTime={earliestActivityTime}
      />

      {/* `getActorProfile`, never the raw `Actor` and never `cleanJson`, which
          is a JSON round-trip that clones without narrowing. This prop crosses
          into a Client Component, and React serialises whatever it is handed
          into the flight payload embedded in the HTML — `Actor` carries
          `privateKey`, `publicKey` and the whole `account` row (email,
          passwordHash, reset codes), which is exactly why those fields are kept
          off `ActorProfile`. Every other page in this group strips the same way. */}
      <RecentFitnessActivities
        host={host}
        currentTime={currentTime}
        currentActor={getActorProfile(currentActor)}
        statuses={prepareStatusesForWeb(statuses, host).map((status) =>
          cleanJson(status)
        )}
        activityType={activityType}
        query={activityQuery}
        limit={recentLimit}
        total={total}
      />
    </div>
  )
}

export default Page
