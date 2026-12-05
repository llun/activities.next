import { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { getDatabase } from '@/lib/database'
import { parseCompareFileIds } from '@/lib/fitness/compareStreams'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getComparePageData } from '@/lib/services/fitness-files/compareFiles'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import { CompareView } from './CompareView'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Compare Activities'
}

type PageSearchParams = {
  files?: string | string[]
  /** The Add activity picker's search words. */
  q?: string | string[]
}

const Page = async ({
  searchParams
}: {
  searchParams: PageSearchParams | Promise<PageSearchParams>
}) => {
  const database = getDatabase()
  if (!database) {
    throw new Error('Fail to load database')
  }

  const params = await Promise.resolve(searchParams)
  const fileIds = parseCompareFileIds(params.files)
  const session = await getServerAuthSession()
  const actor = await getActorFromSession(database, session)
  if (!actor || !actor.account) {
    const back =
      fileIds.length > 0
        ? `/fitness/compare?files=${encodeURIComponent(fileIds.join(','))}`
        : '/fitness/compare'
    return redirect(`/auth/signin?redirectBack=${encodeURIComponent(back)}`)
  }

  const query = typeof params.q === 'string' ? params.q.slice(0, 200) : ''
  const data = await getComparePageData(database, {
    actor,
    fileIds,
    query
  })

  return <CompareView {...data} query={query} />
}

export default Page
