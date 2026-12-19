import { NextRequest } from 'next/server'

import { getTestDatabaseWithInstance } from '@/lib/database/testUtils'
import {
  GalleryAlbumMatrix,
  MATRIX_OWNER_EMAIL,
  seedGalleryAlbumMatrix
} from '@/lib/services/gallery/galleryAlbumMatrixFixtures'
import { GALLERY_LIFERS_MAX_MEDIA_IDS } from '@/lib/services/gallery/gallerySpecies'
import { seedActor2 } from '@/lib/stub/seed/actor2'
import { seedActor3 } from '@/lib/stub/seed/actor3'
import { EXTERNAL_ACTOR1 } from '@/lib/stub/seed/external1'
import { urlToId } from '@/lib/utils/urlToId'

import { GET } from './route'

const mockGetServerSession = vi.fn()
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockGetServerSession()
}))

let mockDatabase:
  ReturnType<typeof getTestDatabaseWithInstance>['database'] | null = null
vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

vi.mock('next/headers', () => ({
  cookies: vi
    .fn()
    .mockResolvedValue({ get: vi.fn().mockReturnValue(undefined) })
}))

vi.mock('better-auth/oauth2', () => ({ verifyBearerToken: vi.fn() }))

vi.mock('@/lib/config', () => ({
  getBaseURL: vi.fn().mockReturnValue('https://llun.test'),
  getConfig: vi.fn().mockReturnValue({
    allowEmails: [],
    host: 'llun.test',
    secretPhase: 'test-secret'
  })
}))

const signIn = (email: string | null) =>
  mockGetServerSession.mockResolvedValue(email ? { user: { email } } : null)

const call = (accountId: string, mediaIds: string[]) => {
  const query = new URLSearchParams()
  for (const id of mediaIds) query.append('media_ids[]', id)
  return GET(
    new NextRequest(
      `https://llun.test/api/v1/accounts/${urlToId(accountId)}/gallery/lifers?${query}`,
      { method: 'GET' }
    ),
    { params: Promise.resolve({ id: urlToId(accountId) }) }
  )
}

describe('GET /api/v1/accounts/:id/gallery/lifers', () => {
  const { database, prepare } = getTestDatabaseWithInstance()
  let matrix: GalleryAlbumMatrix
  let handle: string

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    matrix = await seedGalleryAlbumMatrix(database)
    mockDatabase = database
    const owner = (await database.getActorFromId({ id: matrix.ownerId }))!
    handle = `@${owner.username}@${owner.domain}`
  })

  afterAll(async () => {
    mockDatabase = null
    await database.destroy()
  })

  beforeEach(async () => {
    vi.clearAllMocks()
    signIn(null)
    await database.updateGallerySettings({
      actorId: matrix.ownerId,
      lifeListPublic: true
    })
  })

  const allMedia = () => Object.values(matrix.media)
  const lifersOf = async (mediaIds: string[]) => {
    const response = await call(matrix.ownerId, mediaIds)
    expect(response.status).toBe(200)
    return (await response.json()).lifers
  }

  it('tags each first sighting of a species with its number, for a logged-out visitor', async () => {
    expect(await lifersOf(allMedia())).toEqual([
      {
        mediaId: matrix.media.public,
        number: 1,
        key: 'sci:alcedo atthis',
        name: 'Common Kingfisher',
        scientificName: 'Alcedo atthis',
        path: `/${handle}/species/alcedo-atthis`
      },
      expect.objectContaining({
        mediaId: matrix.media['place-exact'],
        number: 2,
        name: 'Leopard'
      }),
      expect.objectContaining({
        mediaId: matrix.media['place-area'],
        number: 3
      }),
      expect.objectContaining({
        mediaId: matrix.media['place-threatened'],
        number: 4
      })
      // The pangolin's taxon check failed, so it is not a confirmed species.
    ])
  })

  it('answers only the photos it was asked about', async () => {
    expect(
      await lifersOf([matrix.media['place-exact'], matrix.media.unlisted])
    ).toEqual([
      expect.objectContaining({
        mediaId: matrix.media['place-exact'],
        number: 2
      })
    ])
    expect(await lifersOf([])).toEqual([])
  })

  it('numbers by the caller’s own list and never tags a photo they may not see', async () => {
    // The heron is on a followers-only post: no tag for a logged-out caller,
    // even asked by id, and the leopard is the second species.
    const heron = matrix.media.followers
    expect(await lifersOf([heron])).toEqual([])

    signIn(seedActor3.email)
    expect(await lifersOf([heron, matrix.media['place-exact']])).toEqual([
      expect.objectContaining({ mediaId: heron, number: 2 }),
      expect.objectContaining({
        mediaId: matrix.media['place-exact'],
        number: 3
      })
    ])
  })

  it('tags nothing for anyone but the owner while the life list is private', async () => {
    await database.updateGallerySettings({
      actorId: matrix.ownerId,
      lifeListPublic: false
    })
    const hidden = { lifers: [], lifeListHidden: true }
    expect(await (await call(matrix.ownerId, allMedia())).json()).toEqual(
      hidden
    )
    signIn(seedActor2.email)
    expect(await (await call(matrix.ownerId, allMedia())).json()).toEqual(
      hidden
    )

    signIn(MATRIX_OWNER_EMAIL)
    expect(
      await lifersOf([matrix.media.public, matrix.media.followers])
    ).toEqual([
      expect.objectContaining({ mediaId: matrix.media.public, number: 1 }),
      expect.objectContaining({ mediaId: matrix.media.followers, number: 2 })
    ])
  })

  it.each([
    ['a missing actor', 'https://llun.test/users/nobody'],
    ['a remote actor', EXTERNAL_ACTOR1]
  ])('answers 404 for %s', async (_, accountId) => {
    expect((await call(accountId, allMedia())).status).toBe(404)
  })

  it('ignores ids that are not media ids and reads at most the cap', async () => {
    const padding = Array.from(
      { length: GALLERY_LIFERS_MAX_MEDIA_IDS },
      (_, index) => String(900000 + index)
    )
    expect(
      await lifersOf(['nope', '-1', ...padding, matrix.media.public])
    ).toEqual([])
    expect(await lifersOf(['nope', `0${matrix.media.public}`])).toEqual([
      expect.objectContaining({ mediaId: matrix.media.public, number: 1 })
    ])
  })
})
