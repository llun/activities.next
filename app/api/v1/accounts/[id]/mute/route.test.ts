import { NextRequest } from 'next/server'

import { applyMute } from '@/lib/actions/applyMute'
import { getRelationship } from '@/lib/services/accounts/relationship'
import { enqueueBlueskyRelationSync } from '@/lib/services/bluesky/moderation'
import { urlToId } from '@/lib/utils/urlToId'

import { POST } from './route'

const mockDatabase = {
  getActorFromId: vi.fn()
}
const mockCurrentActor = {
  id: 'https://local.test/users/me',
  domain: 'local.test'
}

vi.mock('@/lib/services/guards/OAuthGuard', () => ({
  OAuthGuard:
    (
      _scopes: unknown,
      handle: (
        req: NextRequest,
        context: {
          database: typeof mockDatabase
          currentActor: typeof mockCurrentActor
          params: Promise<{ id: string }>
        }
      ) => Promise<Response> | Response
    ) =>
    (req: NextRequest, context: { params: Promise<{ id: string }> }) =>
      handle(req, {
        database: mockDatabase,
        currentActor: mockCurrentActor,
        params: context.params
      }),
  OAuthGuardAnyScope:
    (
      _scopes: unknown,
      handle: (
        req: NextRequest,
        context: {
          database: typeof mockDatabase
          currentActor: typeof mockCurrentActor
          params: Promise<{ id: string }>
        }
      ) => Promise<Response> | Response
    ) =>
    (req: NextRequest, context: { params: Promise<{ id: string }> }) =>
      handle(req, {
        database: mockDatabase,
        currentActor: mockCurrentActor,
        params: context.params
      })
}))

vi.mock('@/lib/actions/applyMute', () => ({
  applyMute: vi.fn()
}))

vi.mock('@/lib/services/bluesky/moderation', () => ({
  enqueueBlueskyRelationSync: vi.fn()
}))

vi.mock('@/lib/services/accounts/relationship', () => ({
  getRelationship: vi.fn()
}))

const createRequest = (
  targetActorId: string,
  body?: Record<string, unknown>
) => {
  const req = new NextRequest(
    `https://local.test/api/v1/accounts/${urlToId(targetActorId)}/mute`,
    {
      method: 'POST',
      body: body ? JSON.stringify(body) : undefined,
      headers: body ? { 'content-type': 'application/json' } : {}
    }
  )
  return req
}

const createFormRequest = (targetActorId: string, body: string) =>
  new NextRequest(
    `https://local.test/api/v1/accounts/${urlToId(targetActorId)}/mute`,
    {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/x-www-form-urlencoded' }
    }
  )

describe('POST /api/v1/accounts/:id/mute', () => {
  const applyMuteMock = applyMute as jest.Mock
  const getRelationshipMock = getRelationship as jest.Mock

  beforeEach(() => {
    vi.clearAllMocks()
    mockDatabase.getActorFromId.mockResolvedValue({
      id: 'https://remote.test/users/alice'
    })
    getRelationshipMock.mockResolvedValue({
      id: 'target-id',
      muting: true,
      muting_notifications: true
    })
  })

  it('calls applyMute with notifications=true by default', async () => {
    const targetActorId = 'https://remote.test/users/alice'
    applyMuteMock.mockResolvedValue({})

    await POST(createRequest(targetActorId), {
      params: Promise.resolve({ id: urlToId(targetActorId) })
    })

    expect(applyMuteMock).toHaveBeenCalledWith({
      database: mockDatabase,
      actorId: mockCurrentActor.id,
      targetActorId,
      notifications: true,
      endsAt: null
    })
  })

  it('calls applyMute with notifications=false when specified', async () => {
    const targetActorId = 'https://remote.test/users/alice'
    applyMuteMock.mockResolvedValue({})

    await POST(createRequest(targetActorId, { notifications: false }), {
      params: Promise.resolve({ id: urlToId(targetActorId) })
    })

    expect(applyMuteMock).toHaveBeenCalledWith(
      expect.objectContaining({ notifications: false })
    )
  })

  it.each([
    { name: 'a positive duration', duration: 3600, seconds: 3600 },
    {
      name: 'a fractional duration (floored to whole seconds)',
      duration: 3600.9,
      seconds: 3600
    },
    { name: 'a negative duration (no expiry)', duration: -60, seconds: null },
    {
      name: 'a null duration (no expiry)',
      duration: null,
      seconds: null
    }
  ])('computes endsAt from $name', async ({ duration, seconds }) => {
    const targetActorId = 'https://remote.test/users/alice'
    applyMuteMock.mockResolvedValue({})
    const before = Date.now()

    await POST(createRequest(targetActorId, { duration }), {
      params: Promise.resolve({ id: urlToId(targetActorId) })
    })

    const call = applyMuteMock.mock.calls[0][0]
    if (seconds === null) {
      expect(call.endsAt).toBeNull()
    } else {
      expect(call.endsAt).toBeGreaterThanOrEqual(before + seconds * 1000)
      expect(call.endsAt).toBeLessThan(before + (seconds + 1) * 1000)
    }
  })

  it('skips applyMute when muting self', async () => {
    await POST(createRequest(mockCurrentActor.id), {
      params: Promise.resolve({ id: urlToId(mockCurrentActor.id) })
    })

    expect(applyMuteMock).not.toHaveBeenCalled()
    expect(getRelationshipMock).toHaveBeenCalled()
  })

  it('reads notifications and duration from a urlencoded body (native clients)', async () => {
    const targetActorId = 'https://remote.test/users/alice'
    applyMuteMock.mockResolvedValue({})
    const before = Date.now()

    await POST(
      createFormRequest(targetActorId, 'notifications=false&duration=3600'),
      { params: Promise.resolve({ id: urlToId(targetActorId) }) }
    )

    const call = applyMuteMock.mock.calls[0][0]
    // The string "false" must become boolean false, not be coerced to true.
    expect(call.notifications).toBe(false)
    expect(call.endsAt).toBeGreaterThanOrEqual(before + 3600 * 1000)
    expect(call.endsAt).toBeLessThan(before + 3601 * 1000)
  })

  it('keeps notifications enabled for a urlencoded notifications=true', async () => {
    const targetActorId = 'https://remote.test/users/alice'
    applyMuteMock.mockResolvedValue({})

    await POST(createFormRequest(targetActorId, 'notifications=true'), {
      params: Promise.resolve({ id: urlToId(targetActorId) })
    })

    expect(applyMuteMock).toHaveBeenCalledWith(
      expect.objectContaining({ notifications: true, endsAt: null })
    )
  })

  it.each([
    ['0', false],
    ['no', false],
    ['off', false],
    ['1', true],
    ['yes', true],
    ['on', true]
  ])('coerces a urlencoded notifications=%s to %s', async (value, expected) => {
    const targetActorId = 'https://remote.test/users/alice'
    applyMuteMock.mockResolvedValue({})

    await POST(createFormRequest(targetActorId, `notifications=${value}`), {
      params: Promise.resolve({ id: urlToId(targetActorId) })
    })

    expect(applyMuteMock).toHaveBeenCalledWith(
      expect.objectContaining({ notifications: expected })
    )
  })

  it('returns 404 when target actor does not exist', async () => {
    const targetActorId = 'https://remote.test/users/unknown'
    mockDatabase.getActorFromId.mockResolvedValue(null)

    const response = await POST(createRequest(targetActorId), {
      params: Promise.resolve({ id: urlToId(targetActorId) })
    })

    expect(response.status).toBe(404)
    expect(applyMuteMock).not.toHaveBeenCalled()
  })

  it('preserves valid notifications:false when duration is invalid', async () => {
    const targetActorId = 'https://remote.test/users/alice'
    applyMuteMock.mockResolvedValue({})

    await POST(
      createRequest(targetActorId, { notifications: false, duration: -1 }),
      {
        params: Promise.resolve({ id: urlToId(targetActorId) })
      }
    )

    // notifications:false must be preserved even though duration is invalid
    expect(applyMuteMock).toHaveBeenCalledWith(
      expect.objectContaining({ notifications: false, endsAt: null })
    )
  })

  it('passes the mute on to the linked Bluesky account', async () => {
    const targetActorId = 'https://remote.test/users/alice'
    applyMuteMock.mockResolvedValue({})

    await POST(createRequest(targetActorId), {
      params: Promise.resolve({ id: urlToId(targetActorId) })
    })

    expect(enqueueBlueskyRelationSync).toHaveBeenCalledWith(
      mockDatabase,
      mockCurrentActor.id,
      targetActorId,
      'mute'
    )
  })

  it('queues no Bluesky mute for an unknown target or yourself', async () => {
    mockDatabase.getActorFromId.mockResolvedValue(null)
    await POST(createRequest('https://remote.test/users/unknown'), {
      params: Promise.resolve({
        id: urlToId('https://remote.test/users/unknown')
      })
    })
    await POST(createRequest(mockCurrentActor.id), {
      params: Promise.resolve({ id: urlToId(mockCurrentActor.id) })
    })

    expect(enqueueBlueskyRelationSync).not.toHaveBeenCalled()
  })
})
