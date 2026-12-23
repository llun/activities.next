import { NextRequest } from 'next/server'

import { Database } from '@/lib/database/types'
import { ACTOR1_ID, seedActor1 } from '@/lib/stub/seed/actor1'

import { DELETE, PATCH } from './[id]/route'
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
  | 'getFitnessThresholdHistoryEntries'
  | 'savePastFitnessThresholds'
  | 'deleteFitnessThresholds'
  | 'getFitnessSettings'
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

describe('/api/v1/fitness/zones/history', () => {
  const mockDb: jest.Mocked<MockDatabase> = {
    getBillingSubscription: vi.fn().mockResolvedValue(null),
    getFitnessThresholdHistoryEntries: vi.fn(),
    savePastFitnessThresholds: vi.fn(),
    deleteFitnessThresholds: vi.fn(),
    getFitnessSettings: vi.fn(),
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

  const VALUES = {
    effectiveFrom: Date.UTC(2026, 1, 2),
    functionalThresholdPower: 235,
    maxHeartRate: 188,
    restingHeartRate: 52
  }
  const ENTRY = { id: 'entry-1', ...VALUES, source: 'manual' as const }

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
    mockDb.getFitnessThresholdHistoryEntries.mockResolvedValue([ENTRY])
    mockDb.getFitnessSettings.mockResolvedValue({
      functionalThresholdPower: 260,
      maxHeartRate: 186,
      restingHeartRate: null
    } as unknown as Awaited<ReturnType<Database['getFitnessSettings']>>)
    mockDb.savePastFitnessThresholds.mockResolvedValue({
      ok: true,
      entry: ENTRY
    })
    mockDb.deleteFitnessThresholds.mockResolvedValue({ ok: true })
  })

  const URL = 'http://llun.test/api/v1/fitness/zones/history'
  const send = (method: string, body: unknown, path = '') =>
    new NextRequest(`${URL}${path}`, {
      method,
      body: JSON.stringify(body),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://llun.test'
      }
    })
  const idParams = (id: string) => ({ params: Promise.resolve({ id }) })

  it('sends a signed-out request to sign in and touches nothing', async () => {
    mockGetServerSession.mockResolvedValue(null)

    expect(
      (await GET(new NextRequest(URL), { params: Promise.resolve({}) })).status
    ).toBe(307)
    expect(
      (await POST(send('POST', VALUES), { params: Promise.resolve({}) })).status
    ).toBe(307)
    expect(
      (await DELETE(send('DELETE', {}, '/entry-1'), idParams('entry-1'))).status
    ).toBe(307)
    expect(mockDb.getFitnessThresholdHistoryEntries).not.toHaveBeenCalled()
    expect(mockDb.savePastFitnessThresholds).not.toHaveBeenCalled()
    expect(mockDb.deleteFitnessThresholds).not.toHaveBeenCalled()
  })

  it('lists the session actor’s own entries, whatever the query names', async () => {
    const other = encodeURIComponent('https://llun.test/users/other')
    const response = await GET(new NextRequest(`${URL}?actorId=${other}`), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ entries: [ENTRY] })
    expect(mockDb.getFitnessThresholdHistoryEntries).toHaveBeenCalledWith({
      actorId: ACTOR1_ID
    })
  })

  it('adds a past value with the zones in use now', async () => {
    const response = await POST(send('POST', VALUES), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ entry: ENTRY })
    expect(mockDb.savePastFitnessThresholds).toHaveBeenCalledWith({
      actorId: ACTOR1_ID,
      ...VALUES,
      current: {
        functionalThresholdPower: 260,
        maxHeartRate: 186,
        restingHeartRate: null
      },
      now: expect.any(Number)
    })
  })

  it.each([
    [{ ...VALUES, functionalThresholdPower: 5 }],
    [{ ...VALUES, effectiveFrom: -1 }],
    [{ ...VALUES, restingHeartRate: 190 }],
    [
      {
        effectiveFrom: VALUES.effectiveFrom,
        functionalThresholdPower: null,
        maxHeartRate: null,
        restingHeartRate: null
      }
    ],
    [{ ...VALUES, actorId: 'https://llun.test/users/other' }]
  ])('refuses %o with a message', async (body) => {
    const response = await POST(send('POST', body), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(422)
    expect(typeof (await response.json()).error).toBe('string')
    expect(mockDb.savePastFitnessThresholds).not.toHaveBeenCalled()
  })

  it.each([
    ['in_use', 422],
    ['not_before_current', 422],
    ['date_taken', 422],
    ['not_found', 404]
  ] as const)('answers %s with %i', async (error, status) => {
    mockDb.savePastFitnessThresholds.mockResolvedValue({ ok: false, error })

    const response = await PATCH(
      send('PATCH', VALUES, '/entry-1'),
      idParams('entry-1')
    )

    expect(response.status).toBe(status)
    expect(typeof (await response.json()).error).toBe('string')
    expect(mockDb.savePastFitnessThresholds).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: ACTOR1_ID, id: 'entry-1' })
    )
  })

  it('removes one of the session actor’s entries, refusing the one in use', async () => {
    let response = await DELETE(
      send('DELETE', {}, '/entry-1'),
      idParams('entry-1')
    )
    expect(response.status).toBe(200)
    expect(mockDb.deleteFitnessThresholds).toHaveBeenCalledWith({
      actorId: ACTOR1_ID,
      id: 'entry-1'
    })

    mockDb.deleteFitnessThresholds.mockResolvedValue({
      ok: false,
      error: 'in_use'
    })
    response = await DELETE(send('DELETE', {}, '/entry-2'), idParams('entry-2'))
    expect(response.status).toBe(422)

    mockDb.deleteFitnessThresholds.mockResolvedValue({
      ok: false,
      error: 'not_found'
    })
    response = await DELETE(send('DELETE', {}, '/entry-3'), idParams('entry-3'))
    expect(response.status).toBe(404)
  })
})
