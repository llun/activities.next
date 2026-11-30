import { NextRequest } from 'next/server'

import { Database } from '@/lib/database/types'
import { ACTOR1_ID, seedActor1 } from '@/lib/stub/seed/actor1'

const mockGetServerSession = vi.fn()
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockGetServerSession()
}))

const mockRouting = vi.hoisted(() => ({
  endpoint: 'https://valhalla.test' as string | null,
  apiKey: 's3cret' as string | null
}))
vi.mock('@/lib/config', () => ({
  getBaseURL: vi.fn().mockReturnValue('https://llun.test'),
  getConfig: vi.fn(() => ({
    host: 'llun.test',
    secretPhase: 'test-secret-for-encryption',
    allowEmails: [],
    allowActorDomains: [],
    fitnessRouting: { ...mockRouting }
  }))
}))

const mockGetRouteDirections = vi.fn()
vi.mock('@/lib/services/fitness-planned-routes/valhalla', () => ({
  getRouteDirections: (...args: unknown[]) => mockGetRouteDirections(...args)
}))

const mockLoggerError = vi.fn()
vi.mock('@/lib/utils/logger', () => ({
  logger: {
    error: (...args: unknown[]) => mockLoggerError(...args),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn()
  }
}))

type MockDatabase = Pick<
  Database,
  'getAccountFromEmail' | 'getActorsForAccount' | 'getActorFromId'
>

let mockDatabase: MockDatabase | null = null
vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ get: () => undefined })
}))

const POINTS = [
  { lat: 52.358, lng: 4.8686 },
  { lat: 52.3579, lng: 4.8813 }
]
const LEGS = [{ kind: 'snapped', line: 'abc', elevation: null }]

describe('Fitness route directions API', () => {
  const mockDb: jest.Mocked<MockDatabase> = {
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

  // Re-imported per test so the module-level per-actor counter starts empty,
  // with the LookupError class the route itself sees.
  let POST: typeof import('./route').POST
  let LookupError: typeof import('@/lib/services/gallery/lookups/lookupRequest').LookupError

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.resetModules()
    ;({ POST } = await import('./route'))
    ;({ LookupError } =
      await import('@/lib/services/gallery/lookups/lookupRequest'))
    mockRouting.endpoint = 'https://valhalla.test'
    mockRouting.apiKey = 's3cret'
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor1.email }
    })
    mockDb.getAccountFromEmail.mockResolvedValue(mockAccount)
    mockDb.getActorsForAccount.mockResolvedValue([mockActor])
    mockDb.getActorFromId.mockResolvedValue(mockActor)
    mockGetRouteDirections.mockResolvedValue({ status: 'ok', legs: LEGS })
  })

  // Only this route's own log lines; the session code logs unrelated ones.
  const routeLogs = () =>
    mockLoggerError.mock.calls.filter(
      ([entry]) => entry?.message === 'Route directions lookup failed'
    )

  const post = (body: unknown = { sport: 'ride', points: POINTS }) =>
    POST(
      new NextRequest('http://llun.test/api/v1/fitness/routes/directions', {
        method: 'POST',
        headers: { Origin: 'https://llun.test' },
        body: typeof body === 'string' ? body : JSON.stringify(body)
      }),
      { params: Promise.resolve({}) }
    )

  it('answers the snapped legs from the routing service', async () => {
    const response = await post()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ legs: LEGS })
    expect(mockGetRouteDirections).toHaveBeenCalledWith({
      sport: 'ride',
      points: POINTS,
      endpoint: 'https://valhalla.test',
      apiKey: 's3cret',
      host: 'llun.test'
    })
  })

  it('answers 422 when no route joins the points', async () => {
    mockGetRouteDirections.mockResolvedValue({ status: 'no-route' })

    const response = await post()

    expect(response.status).toBe(422)
    expect(await response.json()).toEqual({
      error: 'No route found between these points'
    })
  })

  it('answers 503 when no routing service is set up', async () => {
    mockRouting.endpoint = null

    const response = await post()

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      error: 'Route snapping is not set up on this server'
    })
    expect(mockGetRouteDirections).not.toHaveBeenCalled()
  })

  it.each([
    { description: 'one point', body: { sport: 'ride', points: [POINTS[0]] } },
    { description: 'an unknown sport', body: { sport: 'swim', points: POINTS } }
  ])('answers 422 for $description', async ({ body }) => {
    const response = await post(body)

    expect(response.status).toBe(422)
    expect(mockGetRouteDirections).not.toHaveBeenCalled()
  })

  it('answers 400 for a body that is not JSON', async () => {
    const response = await post('{')

    expect(response.status).toBe(400)
  })

  it.each([
    { description: 'rate limited', code: 'rate-limited' as const },
    { description: 'behind an open circuit', code: 'circuit-open' as const }
  ])(
    'answers 429 when the routing service is $description',
    async ({ code }) => {
      mockGetRouteDirections.mockRejectedValue(new LookupError(code, 'busy'))

      const response = await post()

      expect(response.status).toBe(429)
      expect(response.headers.get('Retry-After')).toBe('5')
      expect(routeLogs()).toHaveLength(0)
    }
  )

  it('answers 502 and logs once, without the address, key or points, when the service fails', async () => {
    mockGetRouteDirections.mockRejectedValue(
      new LookupError('network', 'Valhalla request failed: [url]')
    )

    const response = await post()

    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({
      error: 'The routing service did not answer'
    })
    expect(routeLogs()).toHaveLength(1)
    const [{ err, ...rest }] = routeLogs()[0]
    expect(err).toBeInstanceOf(LookupError)
    const logged = JSON.stringify({ ...rest, errMessage: err.message })
    expect(logged).not.toContain('valhalla.test')
    expect(logged).not.toContain('s3cret')
    expect(logged).not.toContain('52.358')
  })

  it('answers 429 after 120 calls in a minute from one actor', async () => {
    for (let call = 0; call < 120; call += 1) {
      expect((await post()).status).toBe(200)
    }

    const response = await post()

    expect(response.status).toBe(429)
    expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect(mockGetRouteDirections).toHaveBeenCalledTimes(120)
  })
})
