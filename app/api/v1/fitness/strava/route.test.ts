import { NextRequest } from 'next/server'

import { Database } from '@/lib/database/types'
import { ACTOR1_ID, seedActor1 } from '@/lib/stub/seed/actor1'
import type { FitnessSettings } from '@/lib/types/database/fitnessSettings'

import { DELETE, GET, POST } from './route'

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
  | 'getFitnessSettings'
  | 'createFitnessSettings'
  | 'deleteFitnessSettings'
  | 'updateFitnessSettings'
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
  cookies: vi.fn().mockResolvedValue({
    get: () => undefined
  })
}))

const mockGetSubscription = vi.fn()
const mockDeleteSubscription = vi.fn()
vi.mock('@/lib/services/strava/webhookSubscription', () => ({
  getSubscription: (...args: unknown[]) => mockGetSubscription(...args),
  deleteSubscription: (...args: unknown[]) => mockDeleteSubscription(...args),
  createSubscription: vi.fn(),
  ensureWebhookSubscription: vi.fn().mockResolvedValue({ success: true })
}))

const mockFitnessSettings = (
  overrides: Partial<FitnessSettings> = {}
): FitnessSettings => ({
  id: 'fitness-settings-1',
  actorId: ACTOR1_ID,
  serviceType: 'strava',
  createdAt: 1000,
  updatedAt: 1000,
  ...overrides
})

describe('Strava Settings API', () => {
  // Mock database object
  const mockDb: jest.Mocked<MockDatabase> = {
    getBillingSubscription: vi.fn().mockResolvedValue(null),
    getFitnessSettings: vi.fn(),
    createFitnessSettings: vi.fn(),
    deleteFitnessSettings: vi.fn(),
    updateFitnessSettings: vi.fn(),
    getAccountFromEmail: vi.fn(),
    getActorsForAccount: vi.fn(),
    getActorFromId: vi.fn()
  }

  beforeAll(async () => {
    mockDatabase = mockDb
  })

  afterAll(async () => {
    // No cleanup needed for mock
  })

  beforeEach(async () => {
    mockGetServerSession.mockReset()
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor1.email }
    })

    // Reset mocks
    vi.clearAllMocks()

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

    // Default mock implementations
    mockDb.getFitnessSettings.mockResolvedValue(null)
    mockDb.createFitnessSettings.mockResolvedValue(mockFitnessSettings())
    mockDb.deleteFitnessSettings.mockResolvedValue(undefined)
    mockDb.updateFitnessSettings.mockResolvedValue(mockFitnessSettings())
    mockDb.getAccountFromEmail.mockResolvedValue(mockAccount)
    mockDb.getActorsForAccount.mockResolvedValue([mockActor])
    mockDb.getActorFromId.mockResolvedValue(mockActor)
  })

  describe('GET /api/v1/fitness/strava', () => {
    it('returns configured: false when no settings exist', async () => {
      mockDb.getFitnessSettings.mockResolvedValue(null)

      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/strava',
        {
          method: 'GET'
        }
      )

      const response = await GET(request, { params: Promise.resolve({}) })
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.configured).toBe(false)
      expect(data.actorId).toBe(ACTOR1_ID)
      expect(data.defaultVisibility).toBe('private')
      expect(data.actorHandle).toBe(
        `@${seedActor1.username}@${seedActor1.domain}`
      )
    })

    it('returns clientId without secret when configured', async () => {
      mockDb.getFitnessSettings.mockResolvedValue(
        mockFitnessSettings({
          clientId: '12345',
          clientSecret: 'secret123'
        })
      )

      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/strava',
        {
          method: 'GET'
        }
      )

      const response = await GET(request, { params: Promise.resolve({}) })
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.configured).toBe(true)
      expect(data.actorId).toBe(ACTOR1_ID)
      expect(data.actorHandle).toBe(
        `@${seedActor1.username}@${seedActor1.domain}`
      )
      expect(data.clientId).toBe('12345')
      expect(data.clientSecret).toBeUndefined()
      expect(data.defaultVisibility).toBe('private')
    })

    it('returns saved default visibility when configured', async () => {
      mockDb.getFitnessSettings.mockResolvedValue(
        mockFitnessSettings({
          clientId: '12345',
          clientSecret: 'secret123',
          defaultVisibility: 'unlisted'
        })
      )

      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/strava',
        {
          method: 'GET'
        }
      )

      const response = await GET(request, { params: Promise.resolve({}) })
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.defaultVisibility).toBe('unlisted')
    })
  })

  describe('POST /api/v1/fitness/strava', () => {
    it('saves valid Strava settings', async () => {
      mockDb.getFitnessSettings.mockResolvedValue(null)

      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/strava',
        {
          method: 'POST',
          headers: { Origin: 'https://llun.test' },
          body: JSON.stringify({
            clientId: '54321',
            clientSecret: 'newsecret456',
            defaultVisibility: 'unlisted'
          })
        }
      )

      const response = await POST(request, { params: Promise.resolve({}) })
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)

      expect(mockDb.createFitnessSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: ACTOR1_ID,
          serviceType: 'strava',
          clientId: '54321',
          clientSecret: 'newsecret456',
          defaultVisibility: 'unlisted'
        })
      )
    })

    it('updates visibility without requiring credentials for existing settings', async () => {
      mockDb.getFitnessSettings.mockResolvedValue(
        mockFitnessSettings({
          clientId: '12345',
          clientSecret: 'secret123'
        })
      )

      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/strava',
        {
          method: 'POST',
          headers: { Origin: 'https://llun.test' },
          body: JSON.stringify({
            defaultVisibility: 'direct'
          })
        }
      )

      const response = await POST(request, { params: Promise.resolve({}) })
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      expect(data.authorizeUrl).toBeUndefined()
      expect(mockDb.updateFitnessSettings).toHaveBeenCalledWith({
        id: 'fitness-settings-1',
        defaultVisibility: 'direct'
      })
      expect(mockDb.createFitnessSettings).not.toHaveBeenCalled()
    })

    it('rejects non-numeric client ID', async () => {
      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/strava',
        {
          method: 'POST',
          headers: { Origin: 'https://llun.test' },
          body: JSON.stringify({
            clientId: 'abc123',
            clientSecret: 'secret'
          })
        }
      )

      const response = await POST(request, { params: Promise.resolve({}) })
      const data = await response.json()

      expect(response.status).toBe(422)
      expect(data.error).toBe('Unprocessable entity')
    })

    it('rejects empty client secret when creating a connection', async () => {
      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/strava',
        {
          method: 'POST',
          headers: { Origin: 'https://llun.test' },
          body: JSON.stringify({
            clientId: '12345',
            clientSecret: ''
          })
        }
      )

      const response = await POST(request, { params: Promise.resolve({}) })
      const data = await response.json()

      expect(response.status).toBe(422)
      expect(data.error).toBe('Unprocessable entity')
    })

    it('rejects invalid visibility values', async () => {
      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/strava',
        {
          method: 'POST',
          headers: { Origin: 'https://llun.test' },
          body: JSON.stringify({
            clientId: '12345',
            clientSecret: 'secret',
            defaultVisibility: 'followers_only'
          })
        }
      )

      const response = await POST(request, { params: Promise.resolve({}) })
      const data = await response.json()

      expect(response.status).toBe(422)
      expect(data.error).toBe('Unprocessable entity')
    })

    it('returns a bad request response for malformed JSON bodies', async () => {
      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/strava',
        {
          method: 'POST',
          body: '{',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test'
          }
        }
      )

      const response = await POST(request, { params: Promise.resolve({}) })
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.error).toBe('Bad Request')
      expect(mockDb.getFitnessSettings).not.toHaveBeenCalled()
      expect(mockDb.createFitnessSettings).not.toHaveBeenCalled()
      expect(mockDb.updateFitnessSettings).not.toHaveBeenCalled()
    })
  })

  describe('DELETE /api/v1/fitness/strava', () => {
    it('removes existing Strava settings', async () => {
      mockDb.getFitnessSettings.mockResolvedValue(
        mockFitnessSettings({
          clientId: '99999',
          clientSecret: 'deleteme'
        })
      )

      mockGetSubscription.mockResolvedValueOnce({
        id: 12345
      })

      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/strava',
        {
          method: 'DELETE',
          headers: { Origin: 'https://llun.test' }
        }
      )

      const response = await DELETE(request, { params: Promise.resolve({}) })
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)

      // Verified delete was called
      expect(mockDb.deleteFitnessSettings).toHaveBeenCalledWith({
        actorId: ACTOR1_ID,
        serviceType: 'strava'
      })

      // Verify webhook logic
      expect(mockGetSubscription).toHaveBeenCalledWith('99999', 'deleteme')
      expect(mockDeleteSubscription).toHaveBeenCalledWith(
        '99999',
        'deleteme',
        12345
      )
    })

    it('returns 404 when no settings exist', async () => {
      mockDb.getFitnessSettings.mockResolvedValue(null)

      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/strava',
        {
          method: 'DELETE',
          headers: { Origin: 'https://llun.test' }
        }
      )

      const response = await DELETE(request, { params: Promise.resolve({}) })
      const data = await response.json()

      expect(response.status).toBe(404)
      expect(data.error).toContain('No Strava settings')
    })
  })
})
