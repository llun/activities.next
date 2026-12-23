import { NextRequest } from 'next/server'

import { Database } from '@/lib/database/types'
import { encodeLeg } from '@/lib/fitness/plannedRoute/geometry'
import { ACTOR1_ID, seedActor1 } from '@/lib/stub/seed/actor1'
import { FitnessPlannedRoute } from '@/lib/types/database/fitnessPlannedRoute'

import { DELETE, POST } from './route'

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
  | 'getFitnessPlannedRoute'
  | 'setFitnessPlannedRouteShareToken'
  | 'clearFitnessPlannedRouteShareToken'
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

const ROUTE_ID = '0f8fad5b-d9cb-469f-a165-70867728950e'

describe('Fitness planned route share API', () => {
  const mockDb: jest.Mocked<MockDatabase> = {
    getBillingSubscription: vi.fn().mockResolvedValue(null),
    getFitnessPlannedRoute: vi.fn(),
    setFitnessPlannedRouteShareToken: vi.fn(),
    clearFitnessPlannedRouteShareToken: vi.fn(),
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
    mockDb.getFitnessPlannedRoute.mockResolvedValue(storedRoute())
    mockDb.setFitnessPlannedRouteShareToken.mockResolvedValue(true)
    mockDb.clearFitnessPlannedRouteShareToken.mockResolvedValue(true)
  })

  const request = (method: string, body?: string) =>
    new NextRequest('http://llun.test/api/v1/fitness/routes/x', {
      method,
      headers: { Origin: 'https://llun.test' },
      body
    })
  const context = (id = ROUTE_ID) => ({ params: Promise.resolve({ id }) })

  const share = (id?: string) => POST(request('POST'), context(id))
  const TOKEN = /^[A-Za-z0-9_-]{22}$/

  describe('POST', () => {
    it('mints a token for an unshared route', async () => {
      const response = await share()
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.shareToken).toMatch(TOKEN)
      expect(mockDb.setFitnessPlannedRouteShareToken).toHaveBeenCalledWith({
        id: ROUTE_ID,
        actorId: ACTOR1_ID,
        shareToken: data.shareToken
      })
    })

    it('answers the existing token of a shared route', async () => {
      mockDb.getFitnessPlannedRoute.mockResolvedValue(
        storedRoute({ shareToken: 'existing-token' })
      )

      const data = await (await share()).json()

      expect(data).toEqual({ shareToken: 'existing-token' })
      expect(mockDb.setFitnessPlannedRouteShareToken).not.toHaveBeenCalled()
    })

    it('answers the stored token when a concurrent request set it first', async () => {
      mockDb.setFitnessPlannedRouteShareToken.mockResolvedValue(false)
      mockDb.getFitnessPlannedRoute
        .mockResolvedValueOnce(storedRoute())
        .mockResolvedValueOnce(storedRoute({ shareToken: 'winner-token' }))

      const data = await (await share()).json()

      expect(data).toEqual({ shareToken: 'winner-token' })
    })

    it('mints a new token once after a unique-constraint clash', async () => {
      mockDb.setFitnessPlannedRouteShareToken
        .mockRejectedValueOnce(
          Object.assign(new Error('UNIQUE constraint failed'), {
            code: 'SQLITE_CONSTRAINT_UNIQUE'
          })
        )
        .mockResolvedValueOnce(true)

      const response = await share()
      const data = await response.json()

      expect(response.status).toBe(200)
      const calls = mockDb.setFitnessPlannedRouteShareToken.mock.calls
      expect(calls).toHaveLength(2)
      expect(calls[0][0].shareToken).not.toBe(calls[1][0].shareToken)
      expect(data.shareToken).toBe(calls[1][0].shareToken)
    })

    it('answers 500 without the driver error after two clashes', async () => {
      const clash = Object.assign(new Error('duplicate key'), { code: '23505' })
      mockDb.setFitnessPlannedRouteShareToken.mockRejectedValue(clash)

      const response = await share()

      expect(response.status).toBe(500)
      expect(mockDb.setFitnessPlannedRouteShareToken).toHaveBeenCalledTimes(2)
    })

    it('rethrows an error that is not a clash', async () => {
      mockDb.setFitnessPlannedRouteShareToken.mockRejectedValue(
        new Error('connection lost')
      )

      await expect(share()).rejects.toThrow('connection lost')
    })

    it.each([
      { description: 'a malformed id', id: 'nope', stored: true },
      { description: "another actor's route", id: ROUTE_ID, stored: false }
    ])('answers 404 for $description', async ({ id, stored }) => {
      if (!stored) mockDb.getFitnessPlannedRoute.mockResolvedValue(null)

      const response = await share(id)

      expect(response.status).toBe(404)
      expect(mockDb.setFitnessPlannedRouteShareToken).not.toHaveBeenCalled()
    })
  })

  describe('DELETE', () => {
    it('clears the token of the current actor', async () => {
      const response = await DELETE(request('DELETE'), context())

      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ shared: false })
      expect(mockDb.clearFitnessPlannedRouteShareToken).toHaveBeenCalledWith({
        id: ROUTE_ID,
        actorId: ACTOR1_ID
      })
    })

    it("answers 404 for another actor's route", async () => {
      mockDb.clearFitnessPlannedRouteShareToken.mockResolvedValue(false)

      const response = await DELETE(request('DELETE'), context())

      expect(response.status).toBe(404)
    })

    it('answers 404 for a malformed id without asking the database', async () => {
      const response = await DELETE(request('DELETE'), context('x'))

      expect(response.status).toBe(404)
      expect(mockDb.clearFitnessPlannedRouteShareToken).not.toHaveBeenCalled()
    })
  })
})
