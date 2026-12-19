import { ReactElement, ReactNode } from 'react'

import { getTestDatabaseWithInstance } from '@/lib/database/testUtils'
import {
  GalleryAlbumMatrix,
  seedGalleryAlbumMatrix
} from '@/lib/services/gallery/galleryAlbumMatrixFixtures'
import { Actor } from '@/lib/types/domain/actor'

import { PublicSpeciesView } from './PublicSpeciesView'
import Page, { generateMetadata } from './page'

let mockDatabase:
  ReturnType<typeof getTestDatabaseWithInstance>['database'] | null = null
vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

vi.mock('@/lib/config', () => ({
  getBaseURL: () => 'https://llun.test',
  getConfig: () => ({ host: 'llun.test', mediaStorage: null })
}))

const mockSession = vi.fn()
// `resolveOptionalSessionActor` reads the session first: a signed-in viewer
// needs both.
const signIn = (actor: Actor) => {
  mockCurrentActor = actor
  mockSession.mockResolvedValue({ user: { email: 'viewer@llun.test' } })
}
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockSession()
}))

let mockCurrentActor: Actor | null = null
vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: async () => mockCurrentActor
}))

// Mirrors the real notFound(), which throws to unwind the render.
class NotFoundError extends Error {}
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new NotFoundError('NEXT_HTTP_ERROR_FALLBACK;404')
  }
}))

vi.mock('@/lib/components/layout/mobile-compact-header', () => ({
  MobileCompactHeader: () => null
}))

vi.mock('./PublicSpeciesView', () => ({
  PublicSpeciesView: () => null
}))

type ViewProps = Parameters<typeof PublicSpeciesView>[0]

// The page is a server component: call it, then find the client view in the
// tree it returns and read the props the server gave it.
const findView = (node: ReactNode): ReactElement<ViewProps> | null => {
  if (!node || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findView(child)
      if (found) return found
    }
    return null
  }
  const element = node as ReactElement<{ children?: ReactNode }>
  if (element.type === PublicSpeciesView) {
    return element as unknown as ReactElement<ViewProps>
  }
  return findView(element.props?.children)
}

describe('public species page', () => {
  const { database, prepare } = getTestDatabaseWithInstance()
  let matrix: GalleryAlbumMatrix
  let owner: Actor
  let handle: string

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    matrix = await seedGalleryAlbumMatrix(database)
    mockDatabase = database
    owner = (await database.getActorFromId({ id: matrix.ownerId }))!
    handle = encodeURIComponent(`@${owner.username}@${owner.domain}`)
  })

  afterAll(async () => {
    mockDatabase = null
    await database.destroy()
  })

  beforeEach(async () => {
    vi.clearAllMocks()
    mockSession.mockResolvedValue(null)
    mockCurrentActor = null
    await database.updateGallerySettings({
      actorId: matrix.ownerId,
      lifeListPublic: true
    })
  })

  const params = (name: string, actor = handle) => ({
    params: Promise.resolve({ actor, name })
  })
  const render = async (name: string, actor?: string) =>
    findView(await Page(params(name, actor)))!.props
  const expectNotFound = (name: string, actor?: string) =>
    expect(Page(params(name, actor))).rejects.toBeInstanceOf(NotFoundError)

  it('shows a species on a public life list to a logged-out visitor', async () => {
    const view = await render('alcedo-atthis')

    expect(view.entry.name).toBe('Common Kingfisher')
    expect(view.entry.scientificName).toBe('Alcedo atthis')
    expect(view.entry.count).toBe(1)
    expect(view.liferNumber).toBe(1)
    expect(view.where).toBe('United Kingdom')
    expect(view.initialPage.items.map((item) => item.mediaId)).toEqual([
      matrix.media.public
    ])
    expect(view.pageUrl).toBe(
      `${new URL(owner.id).origin}/@${owner.username}@${owner.domain}/species/alcedo-atthis`
    )
    expect(view.profileHref).toBe(`/@${owner.username}@${owner.domain}`)
    expect(view.ownerNotice).toBeUndefined()
    expect(view.commonTag).toBe('CommonKingfisher')
  })

  it('finds the page whatever the case or spacing of the address', async () => {
    expect((await render('Alcedo-Atthis')).entry.key).toBe('sci:alcedo atthis')
    expect((await render('alcedo%20atthis')).entry.key).toBe(
      'sci:alcedo atthis'
    )
  })

  it('is not found while the life list is not on the profile', async () => {
    await database.updateGallerySettings({
      actorId: matrix.ownerId,
      lifeListPublic: false
    })
    await expectNotFound('alcedo-atthis')
    signIn(matrix.viewers.follower)
    await expectNotFound('alcedo-atthis')
  })

  it('counts and numbers only the posts the visitor may read', async () => {
    // The heron is on a followers-only post.
    await expectNotFound('ardea-cinerea')

    signIn(matrix.viewers.follower)
    const heron = await render('ardea-cinerea')
    expect(heron.entry.count).toBe(1)
    expect(heron.initialPage.items.map((item) => item.mediaId)).toEqual([
      matrix.media.followers
    ])
    // The kingfisher (January) comes first, then the heron (March).
    expect(heron.liferNumber).toBe(2)
  })

  it('treats a suspended viewer as logged out', async () => {
    signIn({ ...matrix.viewers.follower, suspendedAt: Date.now() })
    await expectNotFound('ardea-cinerea')
  })

  it('shows a visitor only the places the public place rules allow', async () => {
    // Snow leopard: critically endangered, so its place is withheld.
    const threatened = await render('panthera-uncia')
    expect(threatened.where).toBeNull()
    expect(
      threatened.initialPage.items.map((item) => item.place ?? null)
    ).toEqual([null])

    // Leopard: an exact place the public may see, with its country.
    const leopard = await render('panthera-pardus')
    expect(leopard.where).toBe('South Africa')

    // The owner sees the withheld place and its country.
    signIn(owner)
    expect((await render('panthera-uncia')).where).toBe('India')
  })

  it('numbers a species by the visitor’s own list', async () => {
    // Logged out, the heron is not on the list, so the leopard (September)
    // is the second species; a follower also sees the heron before it.
    expect((await render('panthera-pardus')).liferNumber).toBe(2)
    signIn(matrix.viewers.follower)
    expect((await render('panthera-pardus')).liferNumber).toBe(3)
  })

  it('is not found for a species with no photo, a bad address or another account', async () => {
    await expectNotFound('vulpes-vulpes')
    await expectNotFound('%E0%A4%A')
    await expectNotFound(
      'alcedo-atthis',
      encodeURIComponent('@nobody@llun.test')
    )
    await expectNotFound('alcedo-atthis', 'not-a-handle')
  })

  it('shows the owner their own page with a note on who else can open it', async () => {
    signIn(owner)
    expect((await render('alcedo-atthis')).ownerNotice).toBe('public')

    await database.updateGallerySettings({
      actorId: matrix.ownerId,
      lifeListPublic: false
    })
    const view = await render('alcedo-atthis')
    expect(view.ownerNotice).toBe('not-public')
    // The owner's list counts every photo, the followers-only heron too.
    expect((await render('ardea-cinerea')).entry.count).toBe(1)
  })

  it.each([
    ['an unknown species', 'vulpes-vulpes', undefined],
    ['a malformed escape', '%E0%A4%A', undefined],
    [
      'a missing owner',
      'alcedo-atthis',
      encodeURIComponent('@nobody@llun.test')
    ],
    ['a followers-only species, logged out', 'ardea-cinerea', undefined]
  ])('gives %s bare, unindexed tags', async (_, name, actor) => {
    expect(await generateMetadata(params(name, actor))).toEqual({
      title: 'Species',
      robots: { index: false, follow: false }
    })
  })

  it('lets the shell decide the desktop padding, as the skeleton does', async () => {
    const padding = 'md:pt-8 group-data-[shell=public]/shell:md:pt-0'
    expect((await render('alcedo-atthis')).className).toBe(padding)
    // A session the page reads as logged out still gets the signed-in shell.
    signIn({ ...matrix.viewers.stranger, suspendedAt: Date.now() })
    expect((await render('alcedo-atthis')).className).toBe(padding)
  })

  it('names the page after the species and the owner', async () => {
    const metadata = await generateMetadata(params('alcedo-atthis'))
    expect(metadata.title).toMatch(/^Common Kingfisher · .+'s life list$/)

    await database.updateGallerySettings({
      actorId: matrix.ownerId,
      lifeListPublic: false
    })
    expect(await generateMetadata(params('alcedo-atthis'))).toEqual({
      title: 'Species',
      robots: { index: false, follow: false }
    })
  })
})
