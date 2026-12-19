import { NextRequest } from 'next/server'

import type { Database } from '@/lib/database/types'
import { OWNER_GALLERY_AUDIENCE } from '@/lib/services/gallery/galleryAudience'
import type { GalleryLifeListResponse } from '@/lib/services/gallery/galleryEntities'
import { MockActor } from '@/lib/stub/actor'
import { Actor } from '@/lib/types/domain/actor'

import { GET } from './route'

const mockDatabase = {} as Database
const actor: Actor = MockActor({ id: 'https://llun.test/users/llun' })
let mockCurrentActor: Actor | null = actor

const mockGetGalleryLifeList = vi.fn(
  async (_params: unknown): Promise<GalleryLifeListResponse> => ({
    total: 0,
    byCategory: {},
    entries: [],
    truncated: false
  })
)

vi.mock('@/lib/services/gallery/galleryQueries', () => ({
  getGalleryLifeList: (params: unknown) => mockGetGalleryLifeList(params)
}))

vi.mock('@/lib/services/guards/AuthenticatedGuard', () => ({
  AuthenticatedGuard:
    (
      handle: (
        req: NextRequest,
        context: { database: Database; currentActor: Actor }
      ) => Promise<Response> | Response
    ) =>
    (req: NextRequest) => {
      if (!mockCurrentActor) {
        return Response.redirect(new URL('/auth/signin', req.url), 307)
      }
      return handle(req, {
        database: mockDatabase,
        currentActor: mockCurrentActor
      })
    }
}))

const get = (search = '') =>
  GET(
    new NextRequest(
      `https://llun.test/api/v1/gallery/life-list/export${search}`
    ),
    { params: Promise.resolve({}) }
  )

describe('GET /api/v1/gallery/life-list/export', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockCurrentActor = actor
  })

  it("downloads the owner's whole list as CSV", async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('text/csv; charset=utf-8')
    expect(response.headers.get('Content-Disposition')).toBe(
      'attachment; filename="life-list.csv"'
    )
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await response.text()).toBe(
      'Number,Name,Scientific name,Group,First seen,Country,Place,Photos\n'
    )
    expect(mockGetGalleryLifeList).toHaveBeenCalledWith({
      database: mockDatabase,
      owner: actor,
      audience: OWNER_GALLERY_AUDIENCE,
      filter: { year: null, country: null }
    })
  })

  it('follows the year and country picked', async () => {
    const response = await get('?year=2026&country=gb')
    expect(response.headers.get('Content-Disposition')).toBe(
      'attachment; filename="life-list-2026-GB.csv"'
    )
    expect(mockGetGalleryLifeList).toHaveBeenCalledWith(
      expect.objectContaining({ filter: { year: 2026, country: 'GB' } })
    )
  })

  it('sends a signed-out visitor to sign in', async () => {
    mockCurrentActor = null
    const response = await get()
    expect(response.status).toBe(307)
    expect(mockGetGalleryLifeList).not.toHaveBeenCalled()
  })
})
