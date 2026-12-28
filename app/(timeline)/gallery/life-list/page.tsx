import { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { FC } from 'react'

import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { OWNER_GALLERY_AUDIENCE } from '@/lib/services/gallery/galleryAudience'
import { getGalleryLifeList } from '@/lib/services/gallery/galleryQueries'
import {
  LIFE_LIST_PATH,
  parseLifeListFilter,
  toLifeListSearch
} from '@/lib/services/gallery/lifeListFilter'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import { GalleryLifeListView } from './GalleryLifeListView'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Gallery life list'
}

interface Props {
  searchParams: Promise<{
    year?: string | string[]
    country?: string | string[]
  }>
}

const Page: FC<Props> = async ({ searchParams }) => {
  const database = getDatabase()
  if (!database) {
    throw new Error('Fail to load database')
  }

  const session = await getServerAuthSession()
  const actor = await getActorFromSession(database, session)
  if (!actor || !actor.account) {
    return redirect('/auth/signin')
  }

  const filter = parseLifeListFilter(await searchParams)
  const data = await getGalleryLifeList({
    database,
    owner: actor,
    audience: OWNER_GALLERY_AUDIENCE,
    filter,
    withFirstPhotos: true
  })

  // A year or country with no sighting (an old link, a deleted photo) is not
  // in the menus: drop it rather than show a pick the menus cannot. Past the
  // row ceiling the oldest years were never read, so a pick is kept.
  const filters = data.filters
  if (filters && !data.truncated) {
    const year =
      filters.year !== null && filters.years.includes(filters.year)
        ? filters.year
        : null
    const country =
      filters.country !== null && filters.countries.includes(filters.country)
        ? filters.country
        : null
    if (year !== filters.year || country !== filters.country) {
      return redirect(`${LIFE_LIST_PATH}${toLifeListSearch({ year, country })}`)
    }
  }

  return <GalleryLifeListView data={data} />
}

export default Page
