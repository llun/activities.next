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
//
// Dynamic params can arrive still percent-encoded (other pages here call
// decodeURIComponent on theirs), so decode once before encoding: a segment is
// then encoded exactly once whichever form it came in.
const pathSegment = (segment: string) => {
  try {
    return encodeURIComponent(decodeURIComponent(segment))
  } catch {
    return encodeURIComponent(segment)
  }
}

const Page = async ({ params, searchParams }: PageProps) => {
  const { path = [] } = await params
  permanentRedirect(
    movedPagePath(
      ['/feeds', ...path.map(pathSegment)].join('/'),
      await searchParams
    )
  )
}

export default Page
