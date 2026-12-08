import { permanentRedirect } from 'next/navigation'

import { type PageSearchParams, movedPagePath } from '@/lib/utils/movedPagePath'

export const dynamic = 'force-dynamic'

interface PageProps {
  searchParams: Promise<PageSearchParams>
}

// Bookmarks became Saved posts (Mastodon 5's name) at `/saved`. Old links keep
// working, with their `?folder=`.
const Page = async ({ searchParams }: PageProps) =>
  permanentRedirect(movedPagePath('/saved', await searchParams))

export default Page
