import { redirect } from 'next/navigation'

import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { OWNER_GALLERY_AUDIENCE } from '@/lib/services/gallery/galleryAudience'
import type { GalleryLifeListResponse } from '@/lib/services/gallery/galleryEntities'
import { getGalleryLifeList } from '@/lib/services/gallery/galleryQueries'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import { GalleryLifeListView } from './GalleryLifeListView'
import Page from './page'

vi.mock('@/lib/database', () => ({
  getDatabase: vi.fn()
}))

vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: vi.fn()
}))

vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: vi.fn()
}))

vi.mock('@/lib/services/gallery/galleryQueries', () => ({
  getGalleryLifeList: vi.fn()
}))

vi.mock('next/navigation', () => ({
  redirect: vi.fn()
}))

const actor = { id: 'https://llun.test/users/owner', account: { id: 'a1' } }

const listFor = (
  year: number | null,
  country: string | null
): GalleryLifeListResponse => ({
  total: 0,
  byCategory: {},
  entries: [],
  truncated: false,
  filters: {
    year,
    country,
    years: [2026, 2025],
    countries: ['GB', 'NO'],
    newSpecies: 0
  }
})

const open = (searchParams: Record<string, string>) =>
  Page({ searchParams: Promise.resolve(searchParams) })

describe('gallery/life-list page', () => {
  const database = { name: 'database' }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getDatabase).mockReturnValue(database as never)
    vi.mocked(getServerAuthSession).mockResolvedValue(null)
    vi.mocked(getActorFromSession).mockResolvedValue(actor as never)
  })

  it('redirects to sign-in when signed out, reading nothing', async () => {
    vi.mocked(getActorFromSession).mockResolvedValue(null)
    await open({})
    expect(redirect).toHaveBeenCalledWith('/auth/signin')
    expect(getGalleryLifeList).not.toHaveBeenCalled()
  })

  it("reads the owner's list for the year and country in the address", async () => {
    vi.mocked(getGalleryLifeList).mockResolvedValue(listFor(2026, 'GB'))
    const element = await open({ year: '2026', country: 'gb' })
    expect(getGalleryLifeList).toHaveBeenCalledWith({
      database,
      owner: actor,
      audience: OWNER_GALLERY_AUDIENCE,
      withFirstPhotos: true,
      filter: { year: 2026, country: 'GB' }
    })
    expect(redirect).not.toHaveBeenCalled()
    expect(element).toMatchObject({
      type: GalleryLifeListView,
      props: { data: listFor(2026, 'GB') }
    })
  })

  it('drops a year with no sightings, keeping the country', async () => {
    vi.mocked(getGalleryLifeList).mockResolvedValue(listFor(2019, 'NO'))
    await open({ year: '2019', country: 'NO' })
    expect(redirect).toHaveBeenCalledWith('/gallery/life-list?country=NO')
  })

  it('drops a country with no sightings', async () => {
    vi.mocked(getGalleryLifeList).mockResolvedValue(listFor(null, 'FR'))
    await open({ country: 'FR' })
    expect(redirect).toHaveBeenCalledWith('/gallery/life-list')
  })

  it('keeps a pick past the row ceiling, where the oldest years were not read', async () => {
    vi.mocked(getGalleryLifeList).mockResolvedValue({
      ...listFor(2009, null),
      truncated: true
    })
    await open({ year: '2009' })
    expect(redirect).not.toHaveBeenCalled()
  })
})
