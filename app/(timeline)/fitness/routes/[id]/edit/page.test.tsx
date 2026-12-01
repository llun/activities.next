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
  getFitnessActivitySummary: vi.fn()
}
vi.mock('@/lib/database', () => ({ getDatabase: () => mockDb }))
vi.mock('@/lib/config', () => ({
  getConfig: () => ({ fitnessRouting: { endpoint: 'https://valhalla.test' } })
}))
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
vi.mock('@/app/(timeline)/fitness/routes/planner/RoutePlanner', () => ({
  RoutePlanner: () => null
}))

const ACTOR_ID = 'https://llun.test/users/alice'
const ROUTE_ID = '3f1c9a52-6d1e-4b8a-9c2d-7e5f4a1b0c9d'

const route = {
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
}

const row = {
  id: ROUTE_ID,
  actorId: ACTOR_ID,
  name: 'Sunday Loop',
  description: 'Coffee stop',
  sport: 'ride',
  distanceMeters: 1112,
  elevationGainMeters: undefined,
  elevationLossMeters: undefined,
  previewPolyline: '',
  route,
  shareToken: null,
  createdAt: 1,
  updatedAt: 2
}

type PlannerProps = {
  routingEnabled: boolean
  speeds: Record<string, number>
  initial: Record<string, unknown>
}

const renderPage = async (id = ROUTE_ID) =>
  (await Page({ params: Promise.resolve({ id }) })) as unknown as {
    props: PlannerProps
  }

describe('Edit route page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetActorFromSession.mockResolvedValue({ id: ACTOR_ID })
    mockDb.getFitnessPlannedRoute.mockResolvedValue(row)
    mockDb.getFitnessActivitySummary.mockResolvedValue([])
  })

  it('sends a signed-out visitor to sign in', async () => {
    mockGetActorFromSession.mockResolvedValue(null)

    await expect(renderPage()).rejects.toThrow('NEXT_REDIRECT')
    expect(mockRedirect).toHaveBeenCalledWith('/auth/signin')
  })

  it('answers not found for a route that is not the actor’s', async () => {
    // The lookup is scoped to the actor, so another actor's route is missing.
    mockDb.getFitnessPlannedRoute.mockResolvedValue(null)

    await expect(renderPage()).rejects.toThrow('NEXT_NOT_FOUND')
    expect(mockDb.getFitnessPlannedRoute).toHaveBeenCalledWith({
      id: ROUTE_ID,
      actorId: ACTOR_ID
    })
  })

  it('hands the planner the actor’s route and speeds', async () => {
    mockDb.getFitnessActivitySummary.mockResolvedValue([
      {
        activityType: 'Ride',
        totalDistanceMeters: 36_000,
        totalDurationSeconds: 3600
      }
    ])

    const { props } = await renderPage()

    expect(mockDb.getFitnessPlannedRoute).toHaveBeenCalledWith({
      id: ROUTE_ID,
      actorId: ACTOR_ID
    })
    expect(props.routingEnabled).toBe(true)
    expect(props.speeds).toEqual({ ride: 10 })
    expect(props.initial).toEqual({
      id: ROUTE_ID,
      name: 'Sunday Loop',
      description: 'Coffee stop',
      sport: 'ride',
      route
    })
  })

  it.each(['route-1', 'abc\u0000def'])(
    'answers not found for %j without asking the database',
    async (id) => {
      await expect(renderPage(id)).rejects.toThrow('NEXT_NOT_FOUND')
      expect(mockDb.getFitnessPlannedRoute).not.toHaveBeenCalled()
    }
  )
})
