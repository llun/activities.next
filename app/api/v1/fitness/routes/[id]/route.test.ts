import { NextRequest } from 'next/server'

import { Database } from '@/lib/database/types'
import { encodeLeg } from '@/lib/fitness/plannedRoute/geometry'
import { ACTOR1_ID, seedActor1 } from '@/lib/stub/seed/actor1'
import { FitnessPlannedRoute } from '@/lib/types/database/fitnessPlannedRoute'

import { DELETE, PATCH } from './route'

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
  | 'updateFitnessPlannedRoute'
  | 'deleteFitnessPlannedRoute'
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

describe('Fitness planned route API', () => {
  const mockDb: jest.Mocked<MockDatabase> = {
    getBillingSubscription: vi.fn().mockResolvedValue(null),
    getFitnessPlannedRoute: vi.fn(),
    updateFitnessPlannedRoute: vi.fn(),
    deleteFitnessPlannedRoute: vi.fn(),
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
    mockDb.updateFitnessPlannedRoute.mockImplementation(async (params) =>
      storedRoute({ name: params.name ?? 'Loop' })
    )
    mockDb.deleteFitnessPlannedRoute.mockResolvedValue(true)
  })

  const request = (method: string, body?: string) =>
    new NextRequest('http://llun.test/api/v1/fitness/routes/x', {
      method,
      headers: { Origin: 'https://llun.test' },
      body
    })
  const context = (id = ROUTE_ID) => ({ params: Promise.resolve({ id }) })

  describe('PATCH', () => {
    const patch = (body: unknown, id?: string) =>
      PATCH(request('PATCH', JSON.stringify(body)), context(id))

    it('renames the route without touching the stored totals', async () => {
      const response = await patch({ name: ' Renamed ' })
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(mockDb.getFitnessPlannedRoute).toHaveBeenCalledWith({
        id: ROUTE_ID,
        actorId: ACTOR1_ID
      })
      expect(mockDb.updateFitnessPlannedRoute).toHaveBeenCalledWith({
        id: ROUTE_ID,
        actorId: ACTOR1_ID,
        name: 'Renamed'
      })
      expect(data.route).toMatchObject({ id: ROUTE_ID, name: 'Renamed' })
    })

    it('recomputes the totals and preview when the route changes', async () => {
      await patch({ route: document, description: null })

      const params = mockDb.updateFitnessPlannedRoute.mock.calls[0][0]
      expect(params).toMatchObject({
        id: ROUTE_ID,
        actorId: ACTOR1_ID,
        description: null,
        route: document,
        elevationGainMeters: null,
        elevationLossMeters: null
      })
      expect(params.distanceMeters).toBeGreaterThan(800)
      expect(params.previewPolyline).not.toBe('')
    })

    it.each([
      { description: 'a malformed id', id: 'not-a-uuid', stored: true },
      { description: "another actor's route", id: ROUTE_ID, stored: false }
    ])(
      'answers 404 for $description before reading the body',
      async ({ id, stored }) => {
        if (!stored) mockDb.getFitnessPlannedRoute.mockResolvedValue(null)

        const response = await patch({ name: '' }, id)

        expect(response.status).toBe(404)
        expect(mockDb.updateFitnessPlannedRoute).not.toHaveBeenCalled()
      }
    )

    it('answers 422 for an invalid body', async () => {
      const response = await patch({ route: { ...document, version: 2 } })

      expect(response.status).toBe(422)
      expect(mockDb.updateFitnessPlannedRoute).not.toHaveBeenCalled()
    })

    it('answers 400 for a body that is not JSON', async () => {
      const response = await PATCH(request('PATCH', '{'), context())

      expect(response.status).toBe(400)
    })
  })

  describe('DELETE', () => {
    it('deletes the route of the current actor', async () => {
      const response = await DELETE(request('DELETE'), context())

      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ success: true })
      expect(mockDb.deleteFitnessPlannedRoute).toHaveBeenCalledWith({
        id: ROUTE_ID,
        actorId: ACTOR1_ID
      })
    })

    it('answers 404 for a malformed id without asking the database', async () => {
      const response = await DELETE(request('DELETE'), context('1 or 1=1'))

      expect(response.status).toBe(404)
      expect(mockDb.deleteFitnessPlannedRoute).not.toHaveBeenCalled()
    })

    it("answers 404 for another actor's route", async () => {
      mockDb.deleteFitnessPlannedRoute.mockResolvedValue(false)

      const response = await DELETE(request('DELETE'), context())

      expect(response.status).toBe(404)
    })
  })
})
