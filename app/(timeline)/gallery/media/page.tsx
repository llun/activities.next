import { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { getConfig } from '@/lib/config'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { OWNER_GALLERY_AUDIENCE } from '@/lib/services/gallery/galleryAudience'
import { getGalleryMediaPage } from '@/lib/services/gallery/galleryQueries'
import {
  GALLERY_SHOWS,
  type GalleryShow,
  MEDIA_SUBJECT_CATEGORIES,
  type MediaSubjectCategory
} from '@/lib/types/database/gallery'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'
import { MAX_SEARCH_QUERY_LENGTH } from '@/lib/utils/searchQueryLimits'

import { GalleryAllMediaView } from './GalleryAllMediaView'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Gallery all media'
}

interface PageProps {
  searchParams: Promise<{
    category?: string | string[]
    show?: string | string[]
    q?: string | string[]
  }>
}

const first = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value

const Page = async ({ searchParams }: PageProps) => {
  const database = getDatabase()
  if (!database) {
    throw new Error('Fail to load database')
  }

  const session = await getServerAuthSession()
  const actor = await getActorFromSession(database, session)
  if (!actor || !actor.account) {
    return redirect('/auth/signin')
  }

  const { category: rawCategory, show: rawShow, q: rawQ } = await searchParams
  const categoryCandidate = first(rawCategory)
  const category = MEDIA_SUBJECT_CATEGORIES.find(
    (value) => value === categoryCandidate
  )
  const showCandidate = first(rawShow)
  // Everything unless the URL names one of the other lists.
  const show: GalleryShow =
    GALLERY_SHOWS.find((value) => value === showCandidate) ?? 'all'
  const queryCandidate = first(rawQ)?.trim().slice(0, MAX_SEARCH_QUERY_LENGTH)
  const query = queryCandidate || undefined

  const page = await getGalleryMediaPage({
    database,
    owner: actor,
    audience: OWNER_GALLERY_AUDIENCE,
    limit: 24,
    category,
    show,
    ...(query ? { query } : {}),
    sort: 'taken_desc',
    includeTotal: true,
    includeDays: true
  })

  return (
    // The page's root stays outside the key, so another choice does not settle
    // the page in again (see `[data-page-slot]` in globals.css).
    <div>
      <GalleryAllMediaView
        // A different filter in the URL is a different page of results.
        key={`${category ?? 'all'}:${show}`}
        actorId={actor.id}
        initialCategory={(category ?? null) as MediaSubjectCategory | null}
        initialShow={show}
        initialQuery={query ?? null}
        initialPage={page}
        isMediaUploadEnabled={Boolean(getConfig().mediaStorage)}
      />
    </div>
  )
}

export default Page
