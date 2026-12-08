import { permanentRedirect } from 'next/navigation'

import { type PageSearchParams, movedPagePath } from '@/lib/utils/movedPagePath'

export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ path?: string[] }>
  searchParams: Promise<PageSearchParams>
}

// Lists became Custom feeds (Mastodon 5's name) at `/feeds`. Old links and
// bookmarks to `/lists`, `/lists/new`, `/lists/<id>` and `/lists/<id>/edit`
// keep working.
const Page = async ({ params, searchParams }: PageProps) => {
  const { path = [] } = await params
  permanentRedirect(
    movedPagePath(
      ['/feeds', ...path.map((segment) => encodeURIComponent(segment))].join(
        '/'
      ),
      await searchParams
    )
  )
}

export default Page
