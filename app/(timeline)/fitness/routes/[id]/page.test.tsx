import { encodeLeg } from '@/lib/fitness/plannedRoute/geometry'

import Page from './page'

const mockNotFound = vi.fn(() => {
  throw new Error('NEXT_NOT_FOUND')
})
const mockRedirect = vi.fn((_url: string) => {
  throw new Error('NEXT_REDIRECT')
})
vi.mock('next/navigation', () => ({
  notFound: () => mockNotFound(),
  redirect: (url: string) => mockRedirect(url)
}))

const mockDb = {
  getFitnessPlannedRoute: vi.fn(),
  getFitnessActivitySummary: vi.fn(),
  getFitnessSettings: vi.fn()
}
vi.mock('@/lib/database', () => ({ getDatabase: () => mockDb }))
vi.mock('@/lib/config', () => ({ getBaseURL: () => 'https://base.test' }))
vi.mock('@/lib/config/mapProvider', () => ({
  getPublicMapProvider: () => ({ type: 'osm' })
}))
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: vi.fn(async () => ({ user: { id: 'user-1' } }))
}))
const mockGetActorFromSession = vi.fn()
vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: () => mockGetActorFromSession()
}))
vi.mock('./RouteDetailView', () => ({ RouteDetailView: () => null }))

const ACTOR_ID = 'https://llun.test/users/alice'
const ROUTE_ID = '3f1c9a52-6d1e-4b8a-9c2d-7e5f4a1b0c9d'

const row = {
  id: ROUTE_ID,
  actorId: ACTOR_ID,
  name: 'Sunday Loop',
  sport: 'ride',
  distanceMeters: 1112,
  elevationGainMeters: undefined,
  elevationLossMeters: undefined,
  previewPolyline: '',
  route: {
    version: 1,
    waypoints: [
      { lat: 52, lng: 5 },
      { lat: 52.01, lng: 5 }
    ],
    legs: [
      encodeLeg('straight', [
        { lat: 52, lng: 5, elevation: null },
        { lat: 52.01, lng: 5, elevation: null }
      ])
    ]
  },
  shareToken: 'tok-1',
  createdAt: 1,
  updatedAt: 2
}

type DetailProps = {
  route: Record<string, unknown>
  touchesPrivacyLocation: boolean
  shareOrigin: string
  currentTime: number
  speeds: Record<string, number>
}

const renderPage = async () =>
  (await Page({ params: Promise.resolve({ id: ROUTE_ID }) })) as unknown as {
    props: DetailProps
  }

describe('Route page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetActorFromSession.mockResolvedValue({ id: ACTOR_ID })
    mockDb.getFitnessPlannedRoute.mockResolvedValue(row)
    mockDb.getFitnessActivitySummary.mockResolvedValue([])
    mockDb.getFitnessSettings.mockResolvedValue(null)
  })

  it('sends a signed-out visitor to sign in', async () => {
    mockGetActorFromSession.mockResolvedValue(null)

    await expect(renderPage()).rejects.toThrow('NEXT_REDIRECT')
    expect(mockRedirect).toHaveBeenCalledWith('/auth/signin')
  })

  it('answers not found for a route that is not the actor’s', async () => {
    mockDb.getFitnessPlannedRoute.mockResolvedValue(null)

    await expect(renderPage()).rejects.toThrow('NEXT_NOT_FOUND')
    expect(mockDb.getFitnessPlannedRoute).toHaveBeenCalledWith({
      id: ROUTE_ID,
      actorId: ACTOR_ID
    })
  })

  it('hands the view plain data and the share origin of the actor’s domain', async () => {
    const { props } = await renderPage()

    expect(props.route).not.toHaveProperty('actorId')
    expect(props.route.shareToken).toBe('tok-1')
    expect(typeof props.currentTime).toBe('number')
    expect(props.shareOrigin).toBe('https://llun.test')
    expect(props.touchesPrivacyLocation).toBe(false)
    expect(mockDb.getFitnessSettings).toHaveBeenCalledWith({
      actorId: ACTOR_ID,
      serviceType: 'general'
    })
  })

  it('hands the view the owner’s own speeds', async () => {
    // Four weeks at 10 m/s on the bike.
    mockDb.getFitnessActivitySummary.mockResolvedValue([
      {
        activityType: 'Ride',
        totalDistanceMeters: 36_000,
        totalDurationSeconds: 3600
      }
    ])

    const { props } = await renderPage()

    expect(props.speeds).toEqual({ ride: 10 })
    expect(mockDb.getFitnessActivitySummary).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: ACTOR_ID })
    )
  })

  it.each([
    {
      description: 'starts inside a privacy location',
      settings: {
        privacyLocations: [
          { latitude: 52, longitude: 5, hideRadiusMeters: 200 }
        ]
      },
      expected: true
    },
    {
      description: 'stays clear of every privacy location',
      settings: {
        privacyLocations: [
          { latitude: 40, longitude: 5, hideRadiusMeters: 200 }
        ]
      },
      expected: false
    }
  ])(
    'reports whether the route $description',
    async ({ settings, expected }) => {
      mockDb.getFitnessSettings.mockResolvedValue(settings)

      const { props } = await renderPage()

      expect(props.touchesPrivacyLocation).toBe(expected)
      // The locations themselves never cross to the client.
      expect(JSON.stringify(props)).not.toContain('latitude')
    }
  )
})

describe('Route page id', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetActorFromSession.mockResolvedValue({ id: ACTOR_ID })
  })

  it.each(['route-1', 'abc\u0000def'])(
    'answers not found for %j without asking the database',
    async (id) => {
      await expect(Page({ params: Promise.resolve({ id }) })).rejects.toThrow(
        'NEXT_NOT_FOUND'
      )
      expect(mockDb.getFitnessPlannedRoute).not.toHaveBeenCalled()
    }
  )
})
