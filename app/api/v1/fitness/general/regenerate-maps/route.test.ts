import { NextRequest } from 'next/server'

import { Database } from '@/lib/database/types'
import { REGENERATE_FITNESS_MAPS_JOB_NAME } from '@/lib/jobs/names'
import { ACTOR1_ID } from '@/lib/stub/seed/actor1'
import { seedActor1 } from '@/lib/stub/seed/actor1'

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

const mockPublish = vi.fn()
vi.mock('@/lib/services/queue', () => ({
  getQueue: vi.fn(() => ({
    publish: (...args: unknown[]) => mockPublish(...args)
  }))
}))

type MockDatabase = Pick<
  Database,
  | 'getFitnessFilesByActor'
  | 'updateFitnessFilesProcessingStatus'
  | 'updateFitnessFileProcessingStatus'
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

describe('POST /api/v1/fitness/general/regenerate-maps', () => {
  const mockDb: jest.Mocked<MockDatabase> = {
    getBillingSubscription: vi.fn().mockResolvedValue(null),
    getFitnessFilesByActor: vi.fn(),
    updateFitnessFilesProcessingStatus: vi.fn(),
    updateFitnessFileProcessingStatus: vi.fn(),
    getAccountFromEmail: vi.fn(),
    getActorsForAccount: vi.fn(),
    getActorFromId: vi.fn()
  }

  beforeAll(() => {
    mockDatabase = mockDb
  })

  beforeEach(() => {
    vi.clearAllMocks()
    // clearAllMocks keeps queued mockResolvedValueOnce values. Each test queues
    // an empty second page that the route, stopping at a short first page, does
    // not read. Without a reset it would answer the next test's first call.
    for (const fn of Object.values(mockDb)) {
      fn.mockReset()
    }
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor1.email }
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

    mockDb.getAccountFromEmail.mockResolvedValue(mockAccount)
    mockDb.getActorsForAccount.mockResolvedValue([mockActor])
    mockDb.getActorFromId.mockResolvedValue(mockActor)
    mockDb.updateFitnessFilesProcessingStatus.mockResolvedValue(0)
    mockDb.updateFitnessFileProcessingStatus.mockResolvedValue(true)
    mockPublish.mockResolvedValue(undefined)
  })

  it('queues regeneration only for old statuses not already processing', async () => {
    mockDb.getFitnessFilesByActor
      .mockResolvedValueOnce([
        {
          id: 'fitness-1',
          actorId: ACTOR1_ID,
          statusId: `${ACTOR1_ID}/statuses/1`,
          fileName: 'one.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 1024,
          path: 'fitness/one.fit',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          processingStatus: 'completed'
        },
        {
          id: 'fitness-2',
          actorId: ACTOR1_ID,
          statusId: `${ACTOR1_ID}/statuses/2`,
          fileName: 'two.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 1024,
          path: 'fitness/two.fit',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          processingStatus: 'processing'
        },
        {
          id: 'fitness-3',
          actorId: ACTOR1_ID,
          statusId: undefined,
          fileName: 'three.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 1024,
          path: 'fitness/three.fit',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          processingStatus: 'completed'
        },
        {
          id: 'fitness-4',
          actorId: ACTOR1_ID,
          statusId: `${ACTOR1_ID}/statuses/4`,
          fileName: 'four.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 1024,
          path: 'fitness/four.fit',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          processingStatus: 'pending'
        }
      ])
      .mockResolvedValueOnce([])

    const request = new NextRequest(
      'http://llun.test/api/v1/fitness/general/regenerate-maps',
      {
        method: 'POST',
        headers: { Origin: 'https://llun.test' }
      }
    )

    const response = await POST(request, { params: Promise.resolve({}) })
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(data.success).toBe(true)
    expect(data.queuedCount).toBe(1)
    expect(mockDb.updateFitnessFilesProcessingStatus).toHaveBeenCalledWith({
      fitnessFileIds: ['fitness-1'],
      processingStatus: 'processing'
    })
    expect(mockPublish).toHaveBeenCalledWith(
      expect.objectContaining({
        name: REGENERATE_FITNESS_MAPS_JOB_NAME,
        data: expect.objectContaining({
          actorId: ACTOR1_ID,
          fitnessFileIds: ['fitness-1']
        })
      })
    )
  })

  it('returns zero when there are no eligible old statuses', async () => {
    mockDb.getFitnessFilesByActor.mockResolvedValueOnce([
      {
        id: 'fitness-2',
        actorId: ACTOR1_ID,
        statusId: `${ACTOR1_ID}/statuses/2`,
        fileName: 'two.fit',
        fileType: 'fit',
        mimeType: 'application/vnd.ant.fit',
        bytes: 1024,
        path: 'fitness/two.fit',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        processingStatus: 'processing'
      }
    ])
    mockDb.getFitnessFilesByActor.mockResolvedValueOnce([])

    const request = new NextRequest(
      'http://llun.test/api/v1/fitness/general/regenerate-maps',
      {
        method: 'POST',
        headers: { Origin: 'https://llun.test' }
      }
    )

    const response = await POST(request, { params: Promise.resolve({}) })
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(data.success).toBe(true)
    expect(data.queuedCount).toBe(0)
    expect(mockDb.updateFitnessFilesProcessingStatus).not.toHaveBeenCalled()
    expect(mockPublish).not.toHaveBeenCalled()
  })
})
