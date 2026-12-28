import { logger } from '@/lib/utils/logger'

import Page, { generateMetadata } from './page'

// The page reads the sign-ups of the domain it is visited on, which needs a
// request; these tests render the page directly, so answer for the primary.
vi.mock('@/lib/services/domains/visitedSignUpDomain', () => ({
  getVisitedSignUpDomain: vi.fn(async () => ({
    domain: 'test.llun.dev',
    displayName: 'Activities',
    source: 'primary',
    open: true,
    allowEmails: []
  }))
}))

vi.mock('@/lib/utils/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

const mockNotFound = vi.fn(() => {
  throw new Error('NEXT_NOT_FOUND')
})
vi.mock('next/navigation', () => ({
  notFound: () => mockNotFound()
}))

const mockDb = {
  getFitnessRouteHeatmapByShareToken: vi.fn(),
  getActorFromId: vi.fn(),
  getFitnessRouteHeatmapRegionNames: vi.fn(),
  getFitnessRouteHeatmapPyramid: vi.fn()
}
vi.mock('@/lib/database', () => ({ getDatabase: () => mockDb }))
vi.mock('@/lib/config', () => ({ getBaseURL: () => 'https://llun.test' }))
vi.mock('@/lib/config/mapProvider', () => ({
  getPublicMapProvider: () => ({ type: 'osm' })
}))
// The card is named after the visited domain (see getVisitedDomainIdentity).
vi.mock('@/lib/services/domains/domainIdentity', () => ({
  getVisitedDomainIdentity: async () => ({
    domain: 'llun.test',
    source: 'primary',
    name: 'llun.social',
    description: '',
    contactEmail: '',
    termsOfService: null,
    privacyPolicy: null
  })
}))
vi.mock('./SharedHeatmapPage', () => ({
  SharedHeatmapPage: () => null
}))

describe('shared heatmap page', () => {
  const heatmap = (region: string) => ({
    id: 'heatmap-1',
    actorId: 'https://llun.test/users/user1',
    periodType: 'all_time',
    periodKey: 'all',
    region,
    status: 'completed',
    bounds: null,
    segments: [],
    activityCount: 3,
    pointCount: 4,
    totalCount: 3,
    cursorOffset: 0,
    isPartial: false,
    shareToken: 'tok123',
    createdAt: 1,
    updatedAt: 2
  })

  // A fresh token per case: `loadSharedHeatmap` is memoized with React `cache`
  // so one request's metadata and page share their reads, and reusing a token
  // across cases would risk answering the next one from the previous one's row.
  let token = 'tok123'

  const render = () => Page({ params: Promise.resolve({ token }) } as never)

  const metadata = () =>
    generateMetadata({ params: Promise.resolve({ token }) } as never)

  let tokenSeq = 0

  beforeEach(() => {
    vi.clearAllMocks()
    tokenSeq += 1
    token = `tok${tokenSeq}`
    mockDb.getActorFromId.mockResolvedValue({
      name: 'User',
      username: 'user1',
      domain: 'llun.test',
      suspendedAt: null,
      account: { disabledAt: null }
    })
    mockDb.getFitnessRouteHeatmapRegionNames.mockResolvedValue([])
    mockDb.getFitnessRouteHeatmapPyramid.mockResolvedValue(null)
  })

  it('comes back here from signing in and from a new account', async () => {
    mockDb.getFitnessRouteHeatmapByShareToken.mockResolvedValue(heatmap(''))
    const element = (await render()) as {
      props: { signinUrl: string; signupUrl: string }
    }

    expect(element.props).toMatchObject({
      signinUrl: `/auth/signin?redirectBack=%2Fu%2Fheatmaps%2F${token}`,
      signupUrl: `/auth/signup?redirectBack=%2Fu%2Fheatmaps%2F${token}`
    })
  })

  it.each([
    {
      description: 'a rectangle rounding had collapsed',
      region: 'rect:52.00,5.00,52.00,5.00'
    },
    { description: 'an unparseable token', region: 'rect:not-a-number,5,4,6' }
  ])('refuses a share whose region is $description', async ({ region }) => {
    // The stored geometry for such a row was built with NO clipping — the job
    // reads the same unresolvable region as world scope — so rendering it
    // publishes the actor's whole history under a small area's label. There is
    // nothing left to clip; refusing is the only remedy short of regenerating.
    mockDb.getFitnessRouteHeatmapByShareToken.mockResolvedValue(heatmap(region))

    await expect(render()).rejects.toThrow('NEXT_NOT_FOUND')
    expect(mockNotFound).toHaveBeenCalled()
  })

  it.each([
    { description: 'the world sentinel', region: '' },
    {
      description: 'a resolvable rectangle',
      region: 'rect:52.00,5.00,51.00,6.00'
    }
  ])('renders a share scoped to $description', async ({ region }) => {
    mockDb.getFitnessRouteHeatmapByShareToken.mockResolvedValue(heatmap(region))

    await expect(render()).resolves.toBeDefined()
    expect(mockNotFound).not.toHaveBeenCalled()
  })

  it.each([
    { description: 'a suspended actor', owner: { suspendedAt: 1 } },
    {
      description: 'an actor whose account is disabled',
      owner: { suspendedAt: null, account: { disabledAt: 1 } }
    }
  ])('refuses a share owned by $description', async ({ owner }) => {
    // The token is a capability the owner handed out; a moderation action
    // withdraws it, which is the same answer a revoked token gets. Without the
    // owner check this page keeps publishing a share the owner may no longer
    // act on.
    mockDb.getFitnessRouteHeatmapByShareToken.mockResolvedValue(heatmap(''))
    mockDb.getActorFromId.mockResolvedValue(owner)

    await expect(render()).rejects.toThrow('NEXT_NOT_FOUND')
    expect(mockNotFound).toHaveBeenCalled()
  })

  it('refuses a share whose owner no longer exists', async () => {
    // Fail closed like the embed routes: a share belonging to an actor this
    // instance no longer has has nothing legitimate left to publish.
    mockDb.getFitnessRouteHeatmapByShareToken.mockResolvedValue(heatmap(''))
    mockDb.getActorFromId.mockResolvedValue(null)

    await expect(render()).rejects.toThrow('NEXT_NOT_FOUND')
    expect(mockNotFound).toHaveBeenCalled()
  })

  it('refuses a share when the owner lookup fails', async () => {
    mockDb.getFitnessRouteHeatmapByShareToken.mockResolvedValue(heatmap(''))
    mockDb.getActorFromId.mockRejectedValue(new Error('actors table down'))

    await expect(render()).rejects.toThrow('NEXT_NOT_FOUND')
    expect(mockNotFound).toHaveBeenCalled()
  })

  // A root-relative logo src is redirected away on a CDN alias domain, so the
  // top bar takes one on the canonical origin.
  it('hands the top bar an absolute canonical-origin logo', async () => {
    mockDb.getFitnessRouteHeatmapByShareToken.mockResolvedValue(heatmap(''))

    const element = (await render()) as { props: { logoSrc: string } }
    expect(element.props.logoSrc).toBe('https://llun.test/logo-nav.png')
  })

  it('still renders when the pyramid read fails, and records it', async () => {
    // Tile work must never cost the reader the untiled map. Degrading silently
    // would make a pyramid-table outage look identical to an actor with no
    // build at all.
    mockDb.getFitnessRouteHeatmapByShareToken.mockResolvedValue(heatmap(''))
    mockDb.getFitnessRouteHeatmapPyramid.mockRejectedValue(
      new Error('pyramid table unavailable')
    )

    await expect(render()).resolves.toBeDefined()
    expect(mockNotFound).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        heatmapId: 'heatmap-1',
        err: expect.objectContaining({ message: 'pyramid table unavailable' })
      })
    )
  })

  describe('generateMetadata', () => {
    it('builds a link preview card for a renderable share', async () => {
      mockDb.getFitnessRouteHeatmapByShareToken.mockResolvedValue(heatmap(''))

      const result = await metadata()

      expect(result.openGraph?.images).toEqual([
        expect.objectContaining({
          url: `https://llun.test/embed/heatmap/${token}/image?w=1200&h=600&format=png`
        })
      ])
      expect(result.openGraph?.url).toBe(
        `https://llun.test/u/heatmaps/${token}`
      )
      expect(result.openGraph?.siteName).toBe('llun.social')
      expect(result.robots).toEqual({ index: false, follow: false })
    })

    it.each([
      {
        description: 'a revoked token',
        row: null
      },
      {
        description: 'a share re-queued for generation',
        row: { ...heatmap(''), status: 'generating', segments: null }
      },
      {
        description: 'a region that cannot be resolved',
        row: heatmap('rect:not-a-number,5,4,6')
      }
    ])('publishes no card for $description', async ({ row }) => {
      // Each of these renders as a 404, so a card would describe a page that
      // refuses to serve it — the region name, the handle and a thumbnail.
      mockDb.getFitnessRouteHeatmapByShareToken.mockResolvedValue(row)

      const result = await metadata()

      expect(result.openGraph).toBeUndefined()
      expect(result.twitter).toBeUndefined()
      expect(result.title).toBe('Route heatmap')
      expect(result.robots).toEqual({ index: false, follow: false })
    })

    it('publishes no card for a share owned by a suspended actor', async () => {
      // The page 404s, so a card would describe a page that refuses to serve
      // it — the region name, the handle and a thumbnail.
      mockDb.getFitnessRouteHeatmapByShareToken.mockResolvedValue(heatmap(''))
      mockDb.getActorFromId.mockResolvedValue({ suspendedAt: 1 })

      const result = await metadata()

      expect(result.openGraph).toBeUndefined()
      expect(result.twitter).toBeUndefined()
      expect(result.title).toBe('Route heatmap')
    })

    it('describes the same share the page renders', async () => {
      // Both surfaces go through the one loader, so the card cannot describe a
      // share the page would refuse — the failure this replaced was a second
      // lookup path that drifted from the first.
      //
      // The loader is additionally memoized with React `cache`, so Next runs
      // those reads once per request rather than once per surface. That memo is
      // deliberately NOT asserted here: `cache` only dedupes inside a React
      // request scope, which Vitest has none of, so a call-count assertion
      // would be testing the harness rather than the route.
      mockDb.getFitnessRouteHeatmapByShareToken.mockResolvedValue(heatmap(''))

      const [card] = await Promise.all([metadata(), render()])

      expect(card.openGraph?.url).toBe(`https://llun.test/u/heatmaps/${token}`)
      expect(mockNotFound).not.toHaveBeenCalled()
    })
  })
})
