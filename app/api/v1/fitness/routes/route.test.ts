import { NextRequest } from 'next/server'

import { Database } from '@/lib/database/types'
import { encodeLeg } from '@/lib/fitness/plannedRoute/geometry'
import { PLANNED_ROUTE_LIMITS } from '@/lib/fitness/plannedRoute/types'
import { ACTOR1_ID, seedActor1 } from '@/lib/stub/seed/actor1'
import { FitnessPlannedRoute } from '@/lib/types/database/fitnessPlannedRoute'

import { POST } from './route'

const mockGetServerSession = vi.fn()
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockGetServerSession()
}))

vi.mock('@/lib/config', () => ({
  getBaseURL: vi.fn().mockReturnValue('https://llun.test'),
  getConfig: vi.fn().mockReturnValue({
    host: 'llun.test',
    secretPhase: 'test-secret-for-encryption',
    allowEmails: [],
    allowActorDomains: []
  })
}))

type MockDatabase = Pick<
  Database,
  | 'createFitnessPlannedRouteWithinLimit'
  | 'getAccountFromEmail'
  | 'getActorsForAccount'
  | 'getActorFromId'
  | 'getBillingSubscription'
>

let mockDatabase: MockDatabase | null = null
vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ get: () => undefined })
}))

const A = { lat: 52.358, lng: 4.8686 }
const B = { lat: 52.3579, lng: 4.8813 }
const document = {
  version: 1 as const,
  waypoints: [A, B],
  legs: [
    encodeLeg('straight', [
      { ...A, elevation: null },
      { ...B, elevation: null }
    ])
  ]
}

const storedRoute = (
  overrides: Partial<FitnessPlannedRoute> = {}
): FitnessPlannedRoute => ({
  id: '0f8fad5b-d9cb-469f-a165-70867728950e',
  actorId: ACTOR1_ID,
  name: 'Loop',
  sport: 'ride',
  distanceMeters: 864,
  previewPolyline: 'preview',
  route: document,
  createdAt: 1000,
  updatedAt: 1000,
  ...overrides
})

describe('Fitness planned routes collection API', () => {
  const mockDb: jest.Mocked<MockDatabase> = {
    getBillingSubscription: vi.fn().mockResolvedValue(null),
    createFitnessPlannedRouteWithinLimit: vi.fn(),
    getAccountFromEmail: vi.fn(),
    getActorsForAccount: vi.fn(),
    getActorFromId: vi.fn()
  }

  beforeAll(() => {
    mockDatabase = mockDb
  })

  const mockAccount = {
    id: 'account-1',
    email: seedActor1.email,
    defaultActorId: ACTOR1_ID,
    twoFactorEnabled: false,
    emailVerified: true,
    createdAt: 1000,
    updatedAt: 1000
  }

  const mockActor = {
    ...seedActor1,
    id: ACTOR1_ID,
    followersUrl: `${ACTOR1_ID}/followers`,
    inboxUrl: `${ACTOR1_ID}/inbox`,
    sharedInboxUrl: 'https://llun.test/inbox',
    statusCount: 0,
    lastStatusAt: null,
    createdAt: 1000,
    updatedAt: 1000,
    account: mockAccount
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor1.email }
    })
    mockDb.getAccountFromEmail.mockResolvedValue(mockAccount)
    mockDb.getActorsForAccount.mockResolvedValue([mockActor])
    mockDb.getActorFromId.mockResolvedValue(mockActor)
    mockDb.createFitnessPlannedRouteWithinLimit.mockImplementation(
      async (params) =>
        storedRoute({
          name: params.name,
          description: params.description ?? undefined,
          distanceMeters: params.distanceMeters,
          previewPolyline: params.previewPolyline
        })
    )
  })

  const postRequest = (body: string) =>
    new NextRequest('http://llun.test/api/v1/fitness/routes', {
      method: 'POST',
      headers: { Origin: 'https://llun.test' },
      body
    })
  const post = (body: unknown) =>
    POST(postRequest(JSON.stringify(body)), { params: Promise.resolve({}) })

  const validBody = {
    name: ' Loop ',
    description: '',
    sport: 'ride',
    route: document
  }

  it('creates a route with server-computed totals for the current actor', async () => {
    const response = await post({ ...validBody, distanceMeters: 1 })
    const data = await response.json()

    expect(response.status).toBe(200)
    const params = mockDb.createFitnessPlannedRouteWithinLimit.mock.calls[0][0]
    expect(params).toMatchObject({
      actorId: ACTOR1_ID,
      name: 'Loop',
      description: null,
      sport: 'ride',
      route: document,
      elevationGainMeters: null,
      elevationLossMeters: null
    })
    expect(params.distanceMeters).toBeGreaterThan(800)
    expect(params.previewPolyline).not.toBe('')
    expect(data.route).toMatchObject({
      id: '0f8fad5b-d9cb-469f-a165-70867728950e',
      name: 'Loop',
      description: null,
      shareToken: null
    })
    expect(data.route.actorId).toBeUndefined()
  })

  it('answers 400 for a body that is not JSON', async () => {
    const response = await POST(postRequest('{'), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(400)
    expect(mockDb.createFitnessPlannedRouteWithinLimit).not.toHaveBeenCalled()
  })

  it.each([
    { description: 'a blank name', body: { ...validBody, name: '  ' } },
    { description: 'an unknown sport', body: { ...validBody, sport: 'swim' } },
    {
      description: 'a route whose legs do not match its waypoints',
      body: { ...validBody, route: { ...document, legs: [] } }
    }
  ])('answers 422 for $description', async ({ body }) => {
    const response = await post(body)

    expect(response.status).toBe(422)
    expect(mockDb.createFitnessPlannedRouteWithinLimit).not.toHaveBeenCalled()
  })

  it('answers 422 when the database refuses the route at the limit', async () => {
    mockDb.createFitnessPlannedRouteWithinLimit.mockResolvedValue(null)

    const response = await post(validBody)

    expect(response.status).toBe(422)
    expect(await response.json()).toEqual({ error: 'Route limit reached' })
    expect(mockDb.createFitnessPlannedRouteWithinLimit).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: ACTOR1_ID,
        maxRoutes: PLANNED_ROUTE_LIMITS.maxRoutesPerActor
      })
    )
  })

  it('rejects a cross-site request with 403', async () => {
    const response = await POST(
      new NextRequest('http://llun.test/api/v1/fitness/routes', {
        method: 'POST',
        headers: { Origin: 'https://evil.test' },
        body: JSON.stringify(validBody)
      }),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(403)
  })
})
