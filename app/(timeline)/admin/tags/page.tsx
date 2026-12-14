import { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { PageHeader } from '@/lib/components/page-header'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { HashtagSortOrder } from '@/lib/types/database/operations'
import { getAdminFromSession } from '@/lib/utils/getAdminFromSession'

import { AdminHashtagsContent } from './AdminHashtagsContent'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Hashtags'
}

const ITEMS_PER_PAGE = 20
const MAX_QUERY_LENGTH = 100

interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

// A repeated parameter (`?q=a&q=b`) arrives as a list: the first one counts.
const firstParam = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value

const Page = async ({ searchParams }: Props) => {
  const database = getDatabase()
  if (!database) throw new Error('Failed to load database')

  const session = await getServerAuthSession()
  const admin = await getAdminFromSession(database, session)
  if (!admin) return redirect('/')

  const params = await searchParams
  const page = Math.max(1, parseInt(firstParam(params.page) ?? '1', 10) || 1)
  const sortParam = firstParam(params.sort)
  const sort: HashtagSortOrder =
    sortParam === 'recent' || sortParam === 'count' ? sortParam : 'alphabetical'
  const offset = Math.min((page - 1) * ITEMS_PER_PAGE, Number.MAX_SAFE_INTEGER)
  const query = (firstParam(params.q) ?? '').trim().slice(0, MAX_QUERY_LENGTH)

  const { hashtags, total } = await database.getAllHashtags({
    limit: ITEMS_PER_PAGE,
    offset,
    sort,
    ...(query ? { query } : null)
  })

  const totalPages = Math.ceil(total / ITEMS_PER_PAGE)

  return (
    <div className="space-y-6">
      <PageHeader
        title="Hashtags"
        description={`${total} hashtag${total !== 1 ? 's' : ''} ${query ? 'found' : 'in public posts'}.`}
      />
      <AdminHashtagsContent
        hashtags={hashtags}
        sort={sort}
        query={query}
        page={page}
        totalPages={totalPages}
      />
    </div>
  )
}

export default Page
