import { NextRequest } from 'next/server'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { SEND_UPDATE_NOTE_JOB_NAME } from '@/lib/jobs/names'
import { getQueue } from '@/lib/services/queue'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID, seedActor1 } from '@/lib/stub/seed/actor1'
import { ACTOR2_ID } from '@/lib/stub/seed/actor2'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { urlToId } from '@/lib/utils/urlToId'

import { PUT } from './route'

const mockGetServerSession = vi.fn()
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockGetServerSession()
}))

let mockDatabase: Database | null = null
vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({
    get: vi.fn().mockReturnValue(undefined)
  })
}))

vi.mock('better-auth/oauth2', () => ({
  verifyBearerToken: vi.fn()
}))

vi.mock('@/lib/services/queue', () => ({
  getQueue: vi.fn().mockReturnValue({
    publish: vi.fn().mockResolvedValue(undefined)
  })
}))

vi.mock('@/lib/config', () => ({
  getBaseURL: vi.fn().mockReturnValue('https://llun.test'),
  getConfig: vi.fn().mockReturnValue({
    allowEmails: [],
    host: 'llun.test',
    secretPhase: 'test-secret'
  })
}))

const putRequest = (encodedId: string, body: unknown) =>
  new NextRequest(
    `https://llun.test/api/v1/statuses/${encodedId}/interaction_policy`,
    {
      method: 'PUT',
      body: JSON.stringify(body),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://llun.test'
      }
    }
  )

describe('PUT /api/v1/statuses/[id]/interaction_policy', () => {
  const { database, prepare } = createTestDatabase()

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    mockDatabase = database
  })

  afterAll(async () => {
    if (!database) return
    mockDatabase = null
    await database.destroy()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor1.email }
    })
  })

  it('sets who may quote the status without recording an edit and re-federates', async () => {
    const statusId = `${ACTOR1_ID}/statuses/interaction-policy-1`
    await database.createNote({
      id: statusId,
      url: statusId,
      actorId: ACTOR1_ID,
      text: 'my post',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: []
    })

    const response = await PUT(
      putRequest(urlToId(statusId), { quote_approval_policy: 'followers' }),
      { params: Promise.resolve({ id: urlToId(statusId) }) }
    )

    expect(response.status).toBe(200)
    const status = await response.json()
    expect(status.quote_approval.automatic).toEqual(['followers'])
    // Changing the interaction policy is not an edit — edited_at must stay null.
    expect(status.edited_at).toBeNull()
    expect(getQueue().publish).toHaveBeenCalledWith(
      expect.objectContaining({ name: SEND_UPDATE_NOTE_JOB_NAME })
    )
  })

  it('answers a queue failure with a CORS 500 in the error shape', async () => {
    const statusId = `${ACTOR1_ID}/statuses/interaction-policy-queue-down`
    await database.createNote({
      id: statusId,
      url: statusId,
      actorId: ACTOR1_ID,
      text: 'my post',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: []
    })
    vi.mocked(getQueue().publish).mockRejectedValueOnce(new Error('queue down'))

    const response = await PUT(
      putRequest(urlToId(statusId), { quote_approval_policy: 'nobody' }),
      { params: Promise.resolve({ id: urlToId(statusId) }) }
    )

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: expect.any(String) })
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeTruthy()
  })

  it('returns 403 when the caller is not the status author', async () => {
    const statusId = `${ACTOR2_ID}/statuses/interaction-policy-not-mine`
    await database.createNote({
      id: statusId,
      url: statusId,
      actorId: ACTOR2_ID,
      text: 'someone elses post',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: []
    })

    const response = await PUT(
      putRequest(urlToId(statusId), { quote_approval_policy: 'nobody' }),
      { params: Promise.resolve({ id: urlToId(statusId) }) }
    )

    expect(response.status).toBe(403)
    expect(getQueue().publish).not.toHaveBeenCalled()
  })

  it('returns 422 for an invalid quote_approval_policy value', async () => {
    const statusId = `${ACTOR1_ID}/statuses/interaction-policy-invalid`
    await database.createNote({
      id: statusId,
      url: statusId,
      actorId: ACTOR1_ID,
      text: 'my post',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: []
    })

    const response = await PUT(
      putRequest(urlToId(statusId), { quote_approval_policy: 'everyone' }),
      { params: Promise.resolve({ id: urlToId(statusId) }) }
    )

    expect(response.status).toBe(422)
  })

  it('preserves job id on redelivery with operation_id or operationId', async () => {
    const statusId = `${ACTOR1_ID}/statuses/interaction-policy-redelivery`
    await database.createNote({
      id: statusId,
      url: statusId,
      actorId: ACTOR1_ID,
      text: 'my post',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: []
    })

    const publish = getQueue().publish as jest.Mock

    const res1 = await PUT(
      putRequest(urlToId(statusId), {
        quote_approval_policy: 'followers',
        operation_id: 'op-fixed-id'
      }),
      { params: Promise.resolve({ id: urlToId(statusId) }) }
    )
    expect(res1.status).toBe(200)
    const firstJobId = publish.mock.calls[0][0].id

    publish.mockClear()
    const res2 = await PUT(
      putRequest(urlToId(statusId), {
        quote_approval_policy: 'followers',
        operation_id: 'op-fixed-id'
      }),
      { params: Promise.resolve({ id: urlToId(statusId) }) }
    )
    expect(res2.status).toBe(200)
    const secondJobId = publish.mock.calls[0][0].id

    expect(secondJobId).toBe(firstJobId)

    // Also test camelCase operationId
    publish.mockClear()
    const res3 = await PUT(
      putRequest(urlToId(statusId), {
        quote_approval_policy: 'followers',
        operationId: 'op-fixed-id'
      }),
      { params: Promise.resolve({ id: urlToId(statusId) }) }
    )
    expect(res3.status).toBe(200)
    const thirdJobId = publish.mock.calls[0][0].id
    expect(thirdJobId).toBe(firstJobId)
  })

  it('generates distinct job ids for successive policy changes without operation_id', async () => {
    const statusId = `${ACTOR1_ID}/statuses/interaction-policy-successive`
    await database.createNote({
      id: statusId,
      url: statusId,
      actorId: ACTOR1_ID,
      text: 'my post',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: []
    })

    const publish = getQueue().publish as jest.Mock

    await PUT(
      putRequest(urlToId(statusId), { quote_approval_policy: 'followers' }),
      { params: Promise.resolve({ id: urlToId(statusId) }) }
    )
    const firstJobId = publish.mock.calls[0][0].id

    publish.mockClear()
    await PUT(
      putRequest(urlToId(statusId), { quote_approval_policy: 'nobody' }),
      { params: Promise.resolve({ id: urlToId(statusId) }) }
    )
    const secondJobId = publish.mock.calls[0][0].id

    expect(secondJobId).not.toBe(firstJobId)
  })
})
