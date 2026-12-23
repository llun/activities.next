import { NextRequest } from 'next/server'

import { Database } from '@/lib/database/types'
import { ACTOR1_ID, seedActor1 } from '@/lib/stub/seed/actor1'

import { GET, POST } from './route'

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
  | 'updateFitnessSettings'
  | 'getAccountFromEmail'
  | 'getActorsForAccount'
  | 'getActorFromId'
  | 'recordFitnessThresholds'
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

describe('Fitness General Settings API', () => {
  const mockDb: jest.Mocked<MockDatabase> = {
    getBillingSubscription: vi.fn().mockResolvedValue(null),
    getFitnessSettings: vi.fn(),
    createFitnessSettings: vi.fn(),
    updateFitnessSettings: vi.fn(),
    getAccountFromEmail: vi.fn(),
    getActorsForAccount: vi.fn(),
    getActorFromId: vi.fn(),
    // Every save dates the thresholds; route.zones.test.ts covers what it
    // records.
    recordFitnessThresholds: vi.fn()
  }

  beforeAll(async () => {
    mockDatabase = mockDb
  })

  beforeEach(async () => {
    mockGetServerSession.mockReset()
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor1.email }
    })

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

    mockDb.getFitnessSettings.mockResolvedValue(null)
    mockDb.createFitnessSettings.mockResolvedValue({
      id: 'general-settings-id',
      actorId: ACTOR1_ID,
      serviceType: 'general',
      privacyLocations: [],
      privacyHideRadiusMeters: 0,
      createdAt: Date.now(),
      updatedAt: Date.now()
    })
    mockDb.updateFitnessSettings.mockResolvedValue({
      id: 'general-settings-id',
      actorId: ACTOR1_ID,
      serviceType: 'general',
      privacyLocations: [],
      privacyHideRadiusMeters: 0,
      createdAt: Date.now(),
      updatedAt: Date.now()
    })
    mockDb.getAccountFromEmail.mockResolvedValue(mockAccount)
    mockDb.getActorsForAccount.mockResolvedValue([mockActor])
    mockDb.getActorFromId.mockResolvedValue(mockActor)
  })

  describe('GET /api/v1/fitness/general', () => {
    it('returns default values when no settings exist', async () => {
      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/general',
        {
          method: 'GET'
        }
      )

      const response = await GET(request, { params: Promise.resolve({}) })
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.privacyLocations).toEqual([])
      expect(data.privacyHomeLatitude).toBeNull()
      expect(data.privacyHomeLongitude).toBeNull()
      expect(data.privacyHideRadiusMeters).toBe(0)
      expect(data.generateRouteDescription).toBe(false)
      expect(data.captionAverages).toBe(false)
    })

    it('returns saved privacy settings when configured', async () => {
      mockDb.getFitnessSettings.mockResolvedValue({
        id: 'general-settings-id',
        actorId: ACTOR1_ID,
        serviceType: 'general',
        privacyLocations: [
          {
            latitude: 13.7563,
            longitude: 100.5018,
            hideRadiusMeters: 200
          }
        ],
        privacyHomeLatitude: 13.7563,
        privacyHomeLongitude: 100.5018,
        privacyHideRadiusMeters: 200,
        generateRouteDescription: true,
        createdAt: Date.now(),
        updatedAt: Date.now()
      })

      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/general',
        {
          method: 'GET'
        }
      )

      const response = await GET(request, { params: Promise.resolve({}) })
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.privacyLocations).toEqual([
        {
          latitude: 13.7563,
          longitude: 100.5018,
          hideRadiusMeters: 200
        }
      ])
      expect(data.privacyHomeLatitude).toBe(13.7563)
      expect(data.privacyHomeLongitude).toBe(100.5018)
      expect(data.privacyHideRadiusMeters).toBe(200)
      expect(data.generateRouteDescription).toBe(true)
    })

    it('snaps a zone saved under the older option set up to 50m', async () => {
      // A 20m zone predates the 50m floor. It must keep hiding something
      // rather than sanitize to 0 and silently expose the home location.
      mockDb.getFitnessSettings.mockResolvedValue({
        id: 'general-settings-id',
        actorId: ACTOR1_ID,
        serviceType: 'general',
        privacyLocations: [
          {
            latitude: 13.7563,
            longitude: 100.5018,
            hideRadiusMeters: 20
          }
        ],
        privacyHomeLatitude: 13.7563,
        privacyHomeLongitude: 100.5018,
        privacyHideRadiusMeters: 20,
        createdAt: Date.now(),
        updatedAt: Date.now()
      })

      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/general',
        {
          method: 'GET'
        }
      )

      const response = await GET(request, { params: Promise.resolve({}) })
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.privacyLocations).toEqual([
        {
          latitude: 13.7563,
          longitude: 100.5018,
          hideRadiusMeters: 50
        }
      ])
      expect(data.privacyHideRadiusMeters).toBe(50)
    })
  })

  describe('POST /api/v1/fitness/general', () => {
    it('saves valid privacy settings', async () => {
      mockDb.createFitnessSettings.mockResolvedValue({
        id: 'general-settings-id',
        actorId: ACTOR1_ID,
        serviceType: 'general',
        privacyHomeLatitude: 13.7563,
        privacyHomeLongitude: 100.5018,
        privacyHideRadiusMeters: 100,
        createdAt: Date.now(),
        updatedAt: Date.now()
      })

      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/general',
        {
          method: 'POST',
          headers: { Origin: 'https://llun.test' },
          body: JSON.stringify({
            privacyHomeLatitude: 13.7563,
            privacyHomeLongitude: 100.5018,
            privacyHideRadiusMeters: 100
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
          serviceType: 'general',
          privacyLocations: [
            {
              latitude: 13.7563,
              longitude: 100.5018,
              hideRadiusMeters: 100
            }
          ],
          privacyHomeLatitude: 13.7563,
          privacyHomeLongitude: 100.5018,
          privacyHideRadiusMeters: 100
        })
      )
    })

    it.each([
      {
        name: 'creates settings with the toggle on',
        existing: null,
        value: true
      },
      {
        name: 'turns the toggle on for existing settings',
        existing: false,
        value: true
      },
      {
        name: 'turns the toggle off for existing settings',
        existing: true,
        value: false
      }
    ])('$name (generateRouteDescription)', async ({ existing, value }) => {
      const settings = (generateRouteDescription: boolean) => ({
        id: 'general-settings-id',
        actorId: ACTOR1_ID,
        serviceType: 'general' as const,
        privacyLocations: [],
        privacyHideRadiusMeters: 0,
        generateRouteDescription,
        createdAt: Date.now(),
        updatedAt: Date.now()
      })
      if (existing === null) {
        mockDb.createFitnessSettings.mockResolvedValue(settings(value))
      } else {
        mockDb.getFitnessSettings.mockResolvedValue(settings(existing))
        mockDb.updateFitnessSettings.mockResolvedValue(settings(value))
      }

      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/general',
        {
          method: 'POST',
          headers: { Origin: 'https://llun.test' },
          body: JSON.stringify({ generateRouteDescription: value })
        }
      )

      const response = await POST(request, { params: Promise.resolve({}) })
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      expect(data.generateRouteDescription).toBe(value)
      if (existing === null) {
        expect(mockDb.createFitnessSettings).toHaveBeenCalledWith(
          expect.objectContaining({
            actorId: ACTOR1_ID,
            serviceType: 'general',
            generateRouteDescription: value
          })
        )
        expect(mockDb.updateFitnessSettings).not.toHaveBeenCalled()
      } else {
        expect(mockDb.updateFitnessSettings).toHaveBeenCalledWith(
          expect.objectContaining({
            id: 'general-settings-id',
            generateRouteDescription: value
          })
        )
        expect(mockDb.createFitnessSettings).not.toHaveBeenCalled()
      }
    })

    it.each([
      {
        name: 'creates settings with the averages on',
        existing: null,
        value: true
      },
      { name: 'turns the averages on', existing: false, value: true },
      { name: 'turns the averages off', existing: true, value: false }
    ])('$name (captionAverages)', async ({ existing, value }) => {
      const settings = (captionAverages: boolean) => ({
        id: 'general-settings-id',
        actorId: ACTOR1_ID,
        serviceType: 'general' as const,
        privacyLocations: [],
        privacyHideRadiusMeters: 0,
        generateRouteDescription: true,
        captionAverages,
        createdAt: Date.now(),
        updatedAt: Date.now()
      })
      if (existing === null) {
        mockDb.createFitnessSettings.mockResolvedValue(settings(value))
      } else {
        mockDb.getFitnessSettings.mockResolvedValue(settings(existing))
        mockDb.updateFitnessSettings.mockResolvedValue(settings(value))
      }

      const response = await POST(
        new NextRequest('http://llun.test/api/v1/fitness/general', {
          method: 'POST',
          headers: { Origin: 'https://llun.test' },
          body: JSON.stringify({ captionAverages: value })
        }),
        { params: Promise.resolve({}) }
      )
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.captionAverages).toBe(value)
      // Saving one switch leaves the other as it was.
      expect(data.generateRouteDescription).toBe(true)
      if (existing === null) {
        expect(mockDb.createFitnessSettings).toHaveBeenCalledWith(
          expect.objectContaining({ captionAverages: value })
        )
      } else {
        const update = mockDb.updateFitnessSettings.mock.calls[0][0]
        expect(update).toMatchObject({
          id: 'general-settings-id',
          captionAverages: value
        })
        expect(update).not.toHaveProperty('generateRouteDescription')
      }
    })

    it.each([
      {
        name: 'a privacy list save',
        body: {
          privacyLocations: [
            { latitude: 46.05, longitude: 14.5, hideRadiusMeters: 200 }
          ]
        }
      },
      {
        name: 'a home location save',
        body: {
          privacyHomeLatitude: 46.05,
          privacyHomeLongitude: 14.5,
          privacyHideRadiusMeters: 200
        }
      }
    ])('keeps the averages switch sent with $name', async ({ body }) => {
      const settings = {
        id: 'general-settings-id',
        actorId: ACTOR1_ID,
        serviceType: 'general' as const,
        privacyLocations: [],
        privacyHideRadiusMeters: 0,
        generateRouteDescription: false,
        captionAverages: false,
        createdAt: Date.now(),
        updatedAt: Date.now()
      }
      mockDb.getFitnessSettings.mockResolvedValue(settings)
      mockDb.updateFitnessSettings.mockResolvedValue({
        ...settings,
        captionAverages: true
      })

      const response = await POST(
        new NextRequest('http://llun.test/api/v1/fitness/general', {
          method: 'POST',
          headers: { Origin: 'https://llun.test' },
          body: JSON.stringify({ ...body, captionAverages: true })
        }),
        { params: Promise.resolve({}) }
      )

      expect(response.status).toBe(200)
      expect(mockDb.updateFitnessSettings.mock.calls[0][0]).toMatchObject({
        id: 'general-settings-id',
        captionAverages: true
      })
    })

    it.each([
      {},
      { captionAverages: 'yes' },
      { captionAverages: true, other: 1 }
    ])('refuses the post switches body %j with 422', async (body) => {
      const response = await POST(
        new NextRequest('http://llun.test/api/v1/fitness/general', {
          method: 'POST',
          headers: { Origin: 'https://llun.test' },
          body: JSON.stringify(body)
        }),
        { params: Promise.resolve({}) }
      )

      expect(response.status).toBe(422)
      expect(mockDb.createFitnessSettings).not.toHaveBeenCalled()
      expect(mockDb.updateFitnessSettings).not.toHaveBeenCalled()
    })

    it('rejects invalid generateRouteDescription type with 422', async () => {
      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/general',
        {
          method: 'POST',
          headers: { Origin: 'https://llun.test' },
          body: JSON.stringify({
            generateRouteDescription: 'true'
          })
        }
      )

      const response = await POST(request, { params: Promise.resolve({}) })

      expect(response.status).toBe(422)
      expect(mockDb.createFitnessSettings).not.toHaveBeenCalled()
      expect(mockDb.updateFitnessSettings).not.toHaveBeenCalled()
    })

    it('rejects malformed legacy coordinates even when generateRouteDescription is present', async () => {
      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/general',
        {
          method: 'POST',
          headers: { Origin: 'https://llun.test' },
          body: JSON.stringify({
            privacyHomeLatitude: 999,
            privacyHomeLongitude: 10,
            privacyHideRadiusMeters: 50,
            generateRouteDescription: true
          })
        }
      )

      const response = await POST(request, { params: Promise.resolve({}) })

      expect(response.status).toBe(422)
      expect(mockDb.createFitnessSettings).not.toHaveBeenCalled()
      expect(mockDb.updateFitnessSettings).not.toHaveBeenCalled()
    })

    it('saves multiple privacy locations using the list payload', async () => {
      mockDb.createFitnessSettings.mockResolvedValue({
        id: 'general-settings-id',
        actorId: ACTOR1_ID,
        serviceType: 'general',
        privacyLocations: [
          {
            latitude: 13.7563,
            longitude: 100.5018,
            hideRadiusMeters: 200
          },
          {
            latitude: 35.6764,
            longitude: 139.65,
            hideRadiusMeters: 100
          }
        ],
        privacyHomeLatitude: 13.7563,
        privacyHomeLongitude: 100.5018,
        privacyHideRadiusMeters: 200,
        createdAt: Date.now(),
        updatedAt: Date.now()
      })

      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/general',
        {
          method: 'POST',
          headers: { Origin: 'https://llun.test' },
          body: JSON.stringify({
            privacyLocations: [
              {
                latitude: 13.7563,
                longitude: 100.5018,
                hideRadiusMeters: 200
              },
              {
                latitude: 35.6764,
                longitude: 139.65,
                hideRadiusMeters: 100
              }
            ]
          })
        }
      )

      const response = await POST(request, { params: Promise.resolve({}) })
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      expect(data.privacyLocations).toHaveLength(2)
      expect(mockDb.createFitnessSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: ACTOR1_ID,
          serviceType: 'general',
          privacyLocations: [
            {
              latitude: 13.7563,
              longitude: 100.5018,
              hideRadiusMeters: 200
            },
            {
              latitude: 35.6764,
              longitude: 139.65,
              hideRadiusMeters: 100
            }
          ],
          privacyHomeLatitude: 13.7563,
          privacyHomeLongitude: 100.5018,
          privacyHideRadiusMeters: 200
        })
      )
    })

    it('clears all privacy locations with an empty list payload', async () => {
      mockDb.getFitnessSettings.mockResolvedValue({
        id: 'general-settings-id',
        actorId: ACTOR1_ID,
        serviceType: 'general',
        privacyLocations: [
          {
            latitude: 13.7563,
            longitude: 100.5018,
            hideRadiusMeters: 200
          }
        ],
        privacyHomeLatitude: 13.7563,
        privacyHomeLongitude: 100.5018,
        privacyHideRadiusMeters: 200,
        createdAt: Date.now(),
        updatedAt: Date.now()
      })
      mockDb.updateFitnessSettings.mockResolvedValue({
        id: 'general-settings-id',
        actorId: ACTOR1_ID,
        serviceType: 'general',
        privacyLocations: [],
        privacyHideRadiusMeters: 0,
        createdAt: Date.now(),
        updatedAt: Date.now()
      })

      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/general',
        {
          method: 'POST',
          headers: { Origin: 'https://llun.test' },
          body: JSON.stringify({
            privacyLocations: []
          })
        }
      )

      const response = await POST(request, { params: Promise.resolve({}) })
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      expect(data.privacyLocations).toEqual([])
      expect(mockDb.updateFitnessSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'general-settings-id',
          privacyLocations: [],
          privacyHomeLatitude: null,
          privacyHomeLongitude: null,
          privacyHideRadiusMeters: 0
        })
      )
    })

    it('prioritizes privacyLocations when list and legacy fields are both sent', async () => {
      mockDb.createFitnessSettings.mockResolvedValue({
        id: 'general-settings-id',
        actorId: ACTOR1_ID,
        serviceType: 'general',
        privacyLocations: [
          {
            latitude: 13.7563,
            longitude: 100.5018,
            hideRadiusMeters: 200
          },
          {
            latitude: 35.6764,
            longitude: 139.65,
            hideRadiusMeters: 100
          }
        ],
        privacyHomeLatitude: 13.7563,
        privacyHomeLongitude: 100.5018,
        privacyHideRadiusMeters: 200,
        createdAt: Date.now(),
        updatedAt: Date.now()
      })

      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/general',
        {
          method: 'POST',
          headers: { Origin: 'https://llun.test' },
          body: JSON.stringify({
            privacyLocations: [
              {
                latitude: 13.7563,
                longitude: 100.5018,
                hideRadiusMeters: 200
              },
              {
                latitude: 35.6764,
                longitude: 139.65,
                hideRadiusMeters: 100
              }
            ],
            privacyHomeLatitude: 1,
            privacyHomeLongitude: 2,
            // Deliberately a radius the current option set rejects: when
            // `privacyLocations` is present the legacy fields must be ignored
            // outright, not validated or applied.
            privacyHideRadiusMeters: 5
          })
        }
      )

      const response = await POST(request, { params: Promise.resolve({}) })

      expect(response.status).toBe(200)
      expect(mockDb.createFitnessSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: ACTOR1_ID,
          serviceType: 'general',
          privacyLocations: [
            {
              latitude: 13.7563,
              longitude: 100.5018,
              hideRadiusMeters: 200
            },
            {
              latitude: 35.6764,
              longitude: 139.65,
              hideRadiusMeters: 100
            }
          ],
          privacyHomeLatitude: 13.7563,
          privacyHomeLongitude: 100.5018,
          privacyHideRadiusMeters: 200
        })
      )
    })

    it('falls back to legacy settings when no privacyLocations payload is sent', async () => {
      mockDb.createFitnessSettings.mockResolvedValue({
        id: 'general-settings-id',
        actorId: ACTOR1_ID,
        serviceType: 'general',
        privacyHomeLatitude: 13.7563,
        privacyHomeLongitude: 100.5018,
        privacyHideRadiusMeters: 100,
        createdAt: Date.now(),
        updatedAt: Date.now()
      })

      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/general',
        {
          method: 'POST',
          headers: { Origin: 'https://llun.test' },
          body: JSON.stringify({
            privacyHomeLatitude: 13.7563,
            privacyHomeLongitude: 100.5018,
            privacyHideRadiusMeters: 100
          })
        }
      )

      const response = await POST(request, { params: Promise.resolve({}) })

      expect(response.status).toBe(200)
      expect(mockDb.createFitnessSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          privacyLocations: [
            {
              latitude: 13.7563,
              longitude: 100.5018,
              hideRadiusMeters: 100
            }
          ],
          privacyHomeLatitude: 13.7563,
          privacyHomeLongitude: 100.5018,
          privacyHideRadiusMeters: 100
        })
      )
    })

    it('rejects invalid privacyLocations instead of falling back to legacy fields', async () => {
      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/general',
        {
          method: 'POST',
          headers: { Origin: 'https://llun.test' },
          body: JSON.stringify({
            privacyLocations: [{ latitude: 13.7563 }],
            privacyHomeLatitude: 13.7563,
            privacyHomeLongitude: 100.5018,
            privacyHideRadiusMeters: 100
          })
        }
      )

      const response = await POST(request, { params: Promise.resolve({}) })

      expect(response.status).toBe(422)
      expect(mockDb.createFitnessSettings).not.toHaveBeenCalled()
    })

    // The Zod schemas are the only thing keeping an out-of-set radius out of
    // the database, and this is the release that redefined the set.
    it.each([
      { description: 'rejects a legacy 5m radius', hideRadiusMeters: 5 },
      { description: 'rejects a legacy 10m radius', hideRadiusMeters: 10 },
      { description: 'rejects a legacy 20m radius', hideRadiusMeters: 20 },
      {
        description: 'rejects an unlisted in-between radius',
        hideRadiusMeters: 75
      },
      {
        description: 'rejects a radius above the 1km cap',
        hideRadiusMeters: 2000
      }
    ])(
      '$description',
      async ({ hideRadiusMeters }: { hideRadiusMeters: number }) => {
        const request = new NextRequest(
          'http://llun.test/api/v1/fitness/general',
          {
            method: 'POST',
            headers: { Origin: 'https://llun.test' },
            body: JSON.stringify({
              privacyLocations: [
                {
                  latitude: 13.7563,
                  longitude: 100.5018,
                  hideRadiusMeters
                }
              ]
            })
          }
        )

        const response = await POST(request, { params: Promise.resolve({}) })

        expect(response.status).toBe(422)
        expect(mockDb.createFitnessSettings).not.toHaveBeenCalled()
        expect(mockDb.updateFitnessSettings).not.toHaveBeenCalled()
      }
    )

    it('accepts the 1km radius at the top of the option set', async () => {
      mockDb.getFitnessSettings.mockResolvedValue(null)

      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/general',
        {
          method: 'POST',
          headers: { Origin: 'https://llun.test' },
          body: JSON.stringify({
            privacyLocations: [
              {
                latitude: 13.7563,
                longitude: 100.5018,
                hideRadiusMeters: 1000
              }
            ]
          })
        }
      )

      const response = await POST(request, { params: Promise.resolve({}) })

      expect(response.status).toBe(200)
      expect(mockDb.createFitnessSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          privacyLocations: [
            {
              latitude: 13.7563,
              longitude: 100.5018,
              hideRadiusMeters: 1000
            }
          ],
          privacyHideRadiusMeters: 1000
        })
      )
    })

    it('rejects request when only one coordinate is provided', async () => {
      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/general',
        {
          method: 'POST',
          headers: { Origin: 'https://llun.test' },
          body: JSON.stringify({
            privacyHomeLatitude: 13.7563,
            privacyHomeLongitude: null,
            privacyHideRadiusMeters: 0
          })
        }
      )

      const response = await POST(request, { params: Promise.resolve({}) })
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.error).toContain('Latitude and longitude')
    })

    it('rejects privacy radius without a home location', async () => {
      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/general',
        {
          method: 'POST',
          headers: { Origin: 'https://llun.test' },
          body: JSON.stringify({
            privacyHomeLatitude: null,
            privacyHomeLongitude: null,
            privacyHideRadiusMeters: 200
          })
        }
      )

      const response = await POST(request, { params: Promise.resolve({}) })
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.error).toContain('home location')
    })

    it('returns 422 when the settings payload fails schema validation', async () => {
      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/general',
        {
          method: 'POST',
          headers: { Origin: 'https://llun.test' },
          body: JSON.stringify({
            privacyHomeLatitude: '13.7563',
            privacyHomeLongitude: 100.5018,
            privacyHideRadiusMeters: 100
          })
        }
      )

      const response = await POST(request, { params: Promise.resolve({}) })
      const data = await response.json()

      expect(response.status).toBe(422)
      expect(data.error).toBe('Unprocessable entity')
      expect(mockDb.createFitnessSettings).not.toHaveBeenCalled()
      expect(mockDb.updateFitnessSettings).not.toHaveBeenCalled()
    })

    it('returns a bad request error for invalid JSON body', async () => {
      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/general',
        {
          method: 'POST',
          body: 'not-json',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://llun.test'
          }
        }
      )

      const response = await POST(request, { params: Promise.resolve({}) })

      expect(response.status).toBe(400)
      await expect(response.json()).resolves.toEqual({ error: 'Bad Request' })
      expect(mockDb.createFitnessSettings).not.toHaveBeenCalled()
      expect(mockDb.updateFitnessSettings).not.toHaveBeenCalled()
    })

    it('returns an internal server error when saving settings fails', async () => {
      mockDb.createFitnessSettings.mockRejectedValue(
        new Error('database failed')
      )

      const request = new NextRequest(
        'http://llun.test/api/v1/fitness/general',
        {
          method: 'POST',
          headers: { Origin: 'https://llun.test' },
          body: JSON.stringify({
            privacyHomeLatitude: 13.7563,
            privacyHomeLongitude: 100.5018,
            privacyHideRadiusMeters: 100
          })
        }
      )

      const response = await POST(request, { params: Promise.resolve({}) })

      expect(response.status).toBe(500)
      await expect(response.json()).resolves.toEqual({
        error: 'Internal Server Error'
      })
      expect(mockDb.createFitnessSettings).toHaveBeenCalled()
    })
  })
})
