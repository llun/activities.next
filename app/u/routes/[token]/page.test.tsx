import { encodeLeg } from '@/lib/fitness/plannedRoute/geometry'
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
  getFitnessPlannedRouteByShareToken: vi.fn(),
  getActorFromId: vi.fn()
}
vi.mock('@/lib/database', () => ({ getDatabase: () => mockDb }))
vi.mock('@/lib/config', () => ({ getBaseURL: () => 'https://llun.test' }))
vi.mock('@/lib/config/mapProvider', () => ({
  getPublicMapProvider: () => ({ type: 'osm' })
}))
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
vi.mock('./SharedRoutePage', () => ({
  SharedRoutePage: () => null
}))

const line = encodeLeg('snapped', [
  { lat: 52, lng: 5, elevation: null },
  { lat: 52.01, lng: 5, elevation: null }
])

const route = (overrides: Record<string, unknown> = {}) => ({
  id: 'route-1',
  actorId: 'https://llun.test/users/user1',
  name: 'Sunday Loop',
  sport: 'ride',
  distanceMeters: 1112,
  previewPolyline: '',
  route: {
    version: 1,
    waypoints: [
      { lat: 52, lng: 5 },
      { lat: 52.01, lng: 5 }
    ],
    legs: [line]
  },
  shareToken: 'tok123',
  createdAt: 1,
  updatedAt: 2,
  ...overrides
})

describe('shared route page', () => {
  // A fresh token per case: `loadSharedRoute` is memoized with React `cache`,
  // and reusing a token could answer one case from another's row.
  let token = 'tok0'
  let tokenSeq = 0

  const render = () => Page({ params: Promise.resolve({ token }) } as never)
  const metadata = () =>
    generateMetadata({ params: Promise.resolve({ token }) } as never)

  beforeEach(() => {
    vi.clearAllMocks()
    tokenSeq += 1
    token = `tok${tokenSeq}`
    mockDb.getFitnessPlannedRouteByShareToken.mockResolvedValue(route())
    mockDb.getActorFromId.mockResolvedValue({
      name: 'User',
      username: 'user1',
      domain: 'llun.test',
      suspendedAt: null,
      account: { disabledAt: null }
    })
  })

  it('comes back here from signing in and from a new account', async () => {
    const element = (await render()) as {
      props: { signinUrl: string; signupUrl: string }
    }

    expect(element.props).toMatchObject({
      signinUrl: `/auth/signin?redirectBack=%2Fu%2Froutes%2F${token}`,
      signupUrl: `/auth/signup?redirectBack=%2Fu%2Froutes%2F${token}`
    })
  })

  it('renders a shared route with the owner line and its public URL', async () => {
    const element = (await render()) as {
      props: { view: Record<string, unknown>; logoSrc: string }
    }

    expect(mockDb.getFitnessPlannedRouteByShareToken).toHaveBeenCalledWith({
      shareToken: token
    })
    expect(element.props.view).toMatchObject({
      name: 'Sunday Loop',
      owner: { name: 'User', handle: '@user1@llun.test', initials: 'U' },
      publicUrl: `https://llun.test/u/routes/${token}`
    })
    expect(element.props.logoSrc).toBe('https://llun.test/logo-nav.png')
    expect(mockNotFound).not.toHaveBeenCalled()
  })

  it.each([
    { description: 'an unknown or revoked token', row: null },
    {
      description: 'a route with fewer than 2 points',
      row: route({ route: { version: 1, waypoints: [], legs: [] } })
    }
  ])('answers not found for $description', async ({ row }) => {
    mockDb.getFitnessPlannedRouteByShareToken.mockResolvedValue(row)

    await expect(render()).rejects.toThrow('NEXT_NOT_FOUND')
  })

  it.each([
    { description: 'no longer exists', owner: null },
    { description: 'is suspended', owner: { suspendedAt: 1 } },
    {
      description: 'has a disabled account',
      owner: { suspendedAt: null, account: { disabledAt: 1 } }
    }
  ])('answers not found when the owner $description', async ({ owner }) => {
    mockDb.getActorFromId.mockResolvedValue(owner)

    await expect(render()).rejects.toThrow('NEXT_NOT_FOUND')
  })

  it('answers not found when the owner lookup fails', async () => {
    mockDb.getActorFromId.mockRejectedValue(new Error('actors table down'))

    await expect(render()).rejects.toThrow('NEXT_NOT_FOUND')
  })

  it('never logs the token', async () => {
    mockDb.getActorFromId.mockRejectedValue(new Error('actors table down'))

    await expect(render()).rejects.toThrow('NEXT_NOT_FOUND')
    await metadata()

    const logged = JSON.stringify(
      Object.values(logger).flatMap((fn) => vi.mocked(fn).mock.calls)
    )
    expect(logged).not.toContain(token)
  })

  describe('generateMetadata', () => {
    it('builds a text card for a renderable share', async () => {
      const result = await metadata()

      expect(result.title).toBe('Sunday Loop')
      expect(result.description).toBe('Ride · 1.11 km')
      expect(result.openGraph?.url).toBe(`https://llun.test/u/routes/${token}`)
      expect(result.openGraph?.siteName).toBe('llun.social')
      expect(result.robots).toEqual({ index: false, follow: false })
    })

    it.each([
      { description: 'a revoked token', row: null, owner: undefined },
      {
        description: 'a suspended owner',
        row: undefined,
        owner: { suspendedAt: 1 }
      }
    ])('publishes no card for $description', async ({ row, owner }) => {
      if (row !== undefined) {
        mockDb.getFitnessPlannedRouteByShareToken.mockResolvedValue(row)
      }
      if (owner !== undefined) mockDb.getActorFromId.mockResolvedValue(owner)

      const result = await metadata()

      expect(result.openGraph).toBeUndefined()
      expect(result.description).toBeUndefined()
      expect(result.title).toBe('Route')
      expect(result.robots).toEqual({ index: false, follow: false })
    })
  })
})
