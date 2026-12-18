import { NextRequest } from 'next/server'

import { Database } from '@/lib/database/types'
import { ACTOR1_ID, seedActor1 } from '@/lib/stub/seed/actor1'

import { GET } from './route'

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

const mockSummary = vi.fn()
vi.mock('@/lib/services/fitness-files/trainingSummary', () => ({
  getFitnessTrainingSummary: (...args: unknown[]) => mockSummary(...args)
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

describe('GET /api/v1/fitness/training', () => {
  const mockDb: jest.Mocked<MockDatabase> = {
    getAccountFromEmail: vi.fn(),
    getActorsForAccount: vi.fn(),
    getActorFromId: vi.fn()
  }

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

  beforeAll(() => {
    mockDatabase = mockDb
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor1.email }
    })
    mockDb.getAccountFromEmail.mockResolvedValue(mockAccount)
    mockDb.getActorsForAccount.mockResolvedValue([mockActor])
    mockDb.getActorFromId.mockResolvedValue(mockActor)
    mockSummary.mockResolvedValue({ range: '6m', days: [], weeks: [] })
  })

  const get = (query = '') =>
    GET(new NextRequest(`http://llun.test/api/v1/fitness/training${query}`), {
      params: Promise.resolve({})
    })

  it('sends a signed-out request to sign in and reads nothing', async () => {
    mockGetServerSession.mockResolvedValue(null)
    const response = await get('?range=6m&time_zone=Europe/Ljubljana')
    expect(response.status).toBe(307)
    expect(mockSummary).not.toHaveBeenCalled()
  })

  it('reads the session actor’s own training in their zone, whatever the query names', async () => {
    const other = encodeURIComponent('https://llun.test/users/other')
    const response = await get(
      `?range=1y&time_zone=Europe/Ljubljana&actorId=${other}`
    )

    expect(response.status).toBe(200)
    expect(mockSummary).toHaveBeenCalledWith(expect.anything(), {
      actorId: ACTOR1_ID,
      range: '1y',
      timeZone: 'Europe/Ljubljana'
    })
  })

  it('defaults to six months', async () => {
    await get('?time_zone=UTC')
    expect(mockSummary).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ range: '6m', timeZone: 'UTC' })
    )
  })

  it.each([
    ['?range=week&time_zone=UTC'],
    ['?range=6m'],
    ['?range=6m&time_zone=Not/AZone'],
    ['?range=6m&time_zone=%2B05:30']
  ])('refuses %s', async (query) => {
    const response = await get(query)
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Bad Request' })
    expect(mockSummary).not.toHaveBeenCalled()
  })
})
