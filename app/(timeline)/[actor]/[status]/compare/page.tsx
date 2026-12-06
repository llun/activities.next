import { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'

import { resolveStatusFromPath } from '@/app/(timeline)/[actor]/[status]/resolveStatusFromPath'
import { statusMatchesPathActor } from '@/app/(timeline)/[actor]/[status]/statusPathActor'
import { getDatabase } from '@/lib/database'
import { parseCompareFileIds } from '@/lib/fitness/compareStreams'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import {
  canCompareStatusRecordings,
  getComparePageData
} from '@/lib/services/fitness-files/compareFiles'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'
import { getStatusDetailPath } from '@/lib/utils/getStatusDetailPath'

import { CompareView } from './CompareView'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Compare Recordings'
}

interface Props {
  params: Promise<{ actor: string; status: string }>
  searchParams: Promise<{ files?: string | string[] }>
}

/**
 * Compares the recordings merged into one activity (several devices on the
 * same ride), for the activity's owner only. Anyone else, or an activity with
 * fewer than two processed recordings, gets what the activity page would give
 * them: a 404, or the activity itself.
 */
const Page = async ({ params, searchParams }: Props) => {
  const database = getDatabase()
  if (!database) {
    throw new Error('Fail to load database')
  }

  const [{ actor: actorParam, status: statusParam }, query] = await Promise.all(
    [params, searchParams]
  )
  const session = await getServerAuthSession()
  const actor = await getActorFromSession(database, session)
  if (!actor || !actor.account) {
    // Before any lookup, so a signed-out request learns nothing about the
    // status. The sign-in page only follows a same-site path. The recordings
    // asked for come back too (only well-formed ids).
    const fileIds = parseCompareFileIds(query.files)
    const back = `/${actorParam}/${statusParam}/compare${
      fileIds.length > 0 ? `?files=${fileIds.join(',')}` : ''
    }`
    return redirect(`/auth/signin?redirectBack=${encodeURIComponent(back)}`)
  }

  const resolved = await resolveStatusFromPath({
    database,
    actorParam,
    statusParam,
    currentActorId: actor.id
  })
  const status = resolved?.status
  if (
    !resolved ||
    !status ||
    !canCompareStatusRecordings(status, actor) ||
    !(await statusMatchesPathActor({
      database,
      status,
      pathActor: resolved.pathActor
    }))
  ) {
    return notFound()
  }

  const statusPath = getStatusDetailPath(status)
  if (!statusPath) return notFound()

  const data = await getComparePageData(database, {
    actor,
    status,
    fileIds: parseCompareFileIds(query.files)
  })
  if (data.recordingCount < 2) {
    return redirect(statusPath)
  }

  return <CompareView {...data} statusPath={statusPath} />
}

export default Page
