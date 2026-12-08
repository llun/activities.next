import { permanentRedirect } from 'next/navigation'

import { type PageSearchParams, movedPagePath } from '@/lib/utils/movedPagePath'

export const dynamic = 'force-dynamic'

interface PageProps {
  searchParams: Promise<PageSearchParams>
}

// Favorites became Liked posts (Mastodon 5's name) at `/liked`. Old links keep
// working.
const Page = async ({ searchParams }: PageProps) =>
  permanentRedirect(movedPagePath('/liked', await searchParams))

export default Page
