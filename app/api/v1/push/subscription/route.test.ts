import { NextRequest } from 'next/server'

import { type Config, getConfig } from '@/lib/config'
import { Database } from '@/lib/database/types'
import { ACTOR1_ID, seedActor1 } from '@/lib/stub/seed/actor1'
import { Scope } from '@/lib/types/database/operations'

import { DELETE, GET, POST, PUT } from './route'

const mockGetConfig = vi.mocked(getConfig)

const mockOAuthGuard = vi.fn()
const mockCurrentActor = { ...seedActor1, id: ACTOR1_ID }

vi.mock('@/lib/config', () => ({
  getConfig: vi.fn().mockReturnValue({
    host: 'llun.test',
    allowEmails: [],
    allowActorDomains: [],
    push: { vapidPublicKey: 'test-vapid-public-key' }
  })
}))

type MockDatabase = Pick<
  Database,
  | 'createPushSubscription'
  | 'updatePushSubscription'
  | 'deletePushSubscription'
  | 'getPushSubscriptionForActor'
>

let mockDatabase: MockDatabase | null = null
vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

vi.mock('@/lib/services/guards/OAuthGuard', () => ({
  corsErrorResponse: () => () => new Response(null, { status: 401 }),
  // Mirror the real parser in OAuthGuard.ts exactly (trim + split on \s+,
  // require exactly two parts, case-insensitive scheme) so the route tests
  // exercise the same token-extraction behavior as production.
  getTokenFromHeader: (header: string | null) => {
    if (!header) return null
    const parts = header.trim().split(/\s+/)
    if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') return null
    return parts[1] || null
  },
  OAuthGuard:
    (
      scopes: Scope[],
      handle: (
        req: NextRequest,
        context: {
          currentActor: typeof mockCurrentActor
          database: MockDatabase
          params: Promise<{}>
        }
      ) => Promise<Response> | Response
    ) =>
    (req: NextRequest, context: { params: Promise<{}> }) => {
      mockOAuthGuard(scopes, handle)
      return handle(req, {
        currentActor: mockCurrentActor,
        database: mockDatabase!,
        params: context.params
      })
    }
}))

const endpoint = 'https://push.example.com/endpoint/test'
const p256dh =
  'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8'
const auth = 'tBHItJI5svbpez7KI4CCXg'

const storedSubscription = {
  id: 'sub1',
  actorId: ACTOR1_ID,
  endpoint,
  p256dh,
  auth,
  alerts: {
    mention: true,
    status: false,
    reblog: true,
    follow: true,
    follow_request: false,
    favourite: true,
    poll: true,
    update: false,
    quote: false,
    quoted_update: false,
    'admin.sign_up': false,
    'admin.report': false
  },
  policy: 'all' as const,
  standard: false,
  createdAt: Date.now(),
  updatedAt: Date.now()
}

beforeEach(() => {
  // A name's resolution arms a deadline; the mocked name servers answer at
  // once, so it is cleared before it could fire.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.clearAllMocks()
  mockDatabase = {
    createPushSubscription: vi.fn().mockResolvedValue(storedSubscription),
    updatePushSubscription: vi.fn().mockResolvedValue(storedSubscription),
    deletePushSubscription: vi.fn().mockResolvedValue(undefined),
    getPushSubscriptionForActor: vi.fn().mockResolvedValue(storedSubscription)
  }
})

afterEach(() => {
  vi.useRealTimers()
})

describe('POST /api/v1/push/subscription', () => {
  it('uses the push scope', async () => {
    const req = new NextRequest('http://localhost/api/v1/push/subscription', {
      method: 'POST',
      body: JSON.stringify({
        subscription: { endpoint, keys: { p256dh, auth } },
        data: { alerts: { mention: true }, policy: 'all' }
      }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost'
      }
    })
    await POST(req, { params: Promise.resolve({}) })
    expect(mockOAuthGuard).toHaveBeenCalledWith(
      [Scope.enum.push],
      expect.any(Function)
    )
  })

  it('returns 422 for invalid body', async () => {
    const req = new NextRequest('http://localhost/api/v1/push/subscription', {
      method: 'POST',
      body: JSON.stringify({ subscription: { endpoint } }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost'
      }
    })
    const res = await POST(req, { params: Promise.resolve({}) })
    expect(res.status).toBe(422)
  })

  it('returns 422 for an unsupported policy value', async () => {
    const req = new NextRequest('http://localhost/api/v1/push/subscription', {
      method: 'POST',
      body: JSON.stringify({
        subscription: { endpoint, keys: { p256dh, auth } },
        data: { policy: 'everyone' }
      }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost'
      }
    })
    const res = await POST(req, { params: Promise.resolve({}) })
    expect(res.status).toBe(422)
    expect(mockDatabase!.createPushSubscription).not.toHaveBeenCalled()
  })

  // Regression (F125): the endpoint is POSTed to by the server on every
  // notification, so it may not name this server's own network.
  it.each([
    'http://push.example.com/endpoint',
    'https://10.0.0.5/endpoint',
    'https://169.254.169.254/latest/meta-data',
    'https://[::1]/endpoint'
  ])(
    'returns 422 for the restricted endpoint %s',
    async (restricted: string) => {
      const req = new NextRequest('http://localhost/api/v1/push/subscription', {
        method: 'POST',
        body: JSON.stringify({
          subscription: { endpoint: restricted, keys: { p256dh, auth } }
        }),
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://localhost'
        }
      })
      const res = await POST(req, { params: Promise.resolve({}) })
      expect(res.status).toBe(422)
      expect(mockDatabase!.createPushSubscription).not.toHaveBeenCalled()
    }
  )

  it('creates a subscription and returns the WebPushSubscription shape', async () => {
    const req = new NextRequest('http://localhost/api/v1/push/subscription', {
      method: 'POST',
      body: JSON.stringify({
        subscription: { endpoint, keys: { p256dh, auth }, standard: true },
        data: { alerts: { mention: true }, policy: 'followed' }
      }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost'
      }
    })
    const res = await POST(req, { params: Promise.resolve({}) })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual({
      id: 'sub1',
      endpoint,
      standard: false,
      alerts: storedSubscription.alerts,
      policy: 'all',
      server_key: 'test-vapid-public-key'
    })
    expect(mockDatabase!.createPushSubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: ACTOR1_ID,
        endpoint,
        p256dh,
        auth,
        standard: true,
        policy: 'followed'
      })
    )
  })

  it('stores the bearer token as the subscription access token', async () => {
    const req = new NextRequest('http://localhost/api/v1/push/subscription', {
      method: 'POST',
      body: JSON.stringify({
        subscription: { endpoint, keys: { p256dh, auth }, standard: true }
      }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost',
        Authorization: 'Bearer device-access-token'
      }
    })
    const res = await POST(req, { params: Promise.resolve({}) })
    expect(res.status).toBe(200)
    expect(mockDatabase!.createPushSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ accessToken: 'device-access-token' })
    )
  })
})

describe('GET /api/v1/push/subscription', () => {
  it('returns the current subscription', async () => {
    const req = new NextRequest('http://localhost/api/v1/push/subscription')
    const res = await GET(req, { params: Promise.resolve({}) })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.id).toBe('sub1')
    expect(body.server_key).toBe('test-vapid-public-key')
  })

  it('returns 404 with the Mastodon "Record not found" body when there is no subscription', async () => {
    mockDatabase!.getPushSubscriptionForActor = vi.fn().mockResolvedValue(null)
    const req = new NextRequest('http://localhost/api/v1/push/subscription')
    const res = await GET(req, { params: Promise.resolve({}) })
    expect(res.status).toBe(404)
    // Mastodon-API clients (e.g. Phanpy) detect the "no subscription yet" case
    // by matching the error message; masto.js reads that message from `error`,
    // so the body must be `{ error: 'Record not found' }`, not `{ status: … }`.
    expect(await res.json()).toEqual({ error: 'Record not found' })
  })

  it('scopes the lookup to the requesting bearer token', async () => {
    const req = new NextRequest('http://localhost/api/v1/push/subscription', {
      headers: { Authorization: 'Bearer token-a' }
    })
    await GET(req, { params: Promise.resolve({}) })
    expect(mockDatabase!.getPushSubscriptionForActor).toHaveBeenCalledWith({
      actorId: ACTOR1_ID,
      accessToken: 'token-a'
    })
  })

  it('passes no token for web-session requests', async () => {
    const req = new NextRequest('http://localhost/api/v1/push/subscription')
    await GET(req, { params: Promise.resolve({}) })
    expect(mockDatabase!.getPushSubscriptionForActor).toHaveBeenCalledWith({
      actorId: ACTOR1_ID,
      accessToken: undefined
    })
  })
})

describe('PUT /api/v1/push/subscription', () => {
  it('updates preferences and returns the subscription', async () => {
    const req = new NextRequest('http://localhost/api/v1/push/subscription', {
      method: 'PUT',
      body: JSON.stringify({ data: { alerts: { mention: false } } }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost'
      }
    })
    const res = await PUT(req, { params: Promise.resolve({}) })
    expect(res.status).toBe(200)
    expect(mockDatabase!.updatePushSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: ACTOR1_ID })
    )
  })

  it('returns 422 for an unsupported policy value', async () => {
    const req = new NextRequest('http://localhost/api/v1/push/subscription', {
      method: 'PUT',
      body: JSON.stringify({ policy: 'everyone' }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost'
      }
    })
    const res = await PUT(req, { params: Promise.resolve({}) })
    expect(res.status).toBe(422)
    expect(mockDatabase!.updatePushSubscription).not.toHaveBeenCalled()
  })

  it('returns 422 for a malformed body', async () => {
    const req = new NextRequest('http://localhost/api/v1/push/subscription', {
      method: 'PUT',
      body: 'not json',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost'
      }
    })
    const res = await PUT(req, { params: Promise.resolve({}) })
    expect(res.status).toBe(422)
    expect(mockDatabase!.updatePushSubscription).not.toHaveBeenCalled()
  })

  it('scopes the update to the requesting bearer token', async () => {
    const req = new NextRequest('http://localhost/api/v1/push/subscription', {
      method: 'PUT',
      body: JSON.stringify({ data: { policy: 'followed' } }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost',
        Authorization: 'Bearer token-a'
      }
    })
    await PUT(req, { params: Promise.resolve({}) })
    expect(mockDatabase!.updatePushSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: ACTOR1_ID, accessToken: 'token-a' })
    )
  })

  it('returns 404 with the Mastodon "Record not found" body when there is no subscription to update', async () => {
    mockDatabase!.updatePushSubscription = vi.fn().mockResolvedValue(null)
    const req = new NextRequest('http://localhost/api/v1/push/subscription', {
      method: 'PUT',
      body: JSON.stringify({ data: { policy: 'none' } }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost'
      }
    })
    const res = await PUT(req, { params: Promise.resolve({}) })
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Record not found' })
  })
})

describe('DELETE /api/v1/push/subscription', () => {
  it('removes the subscription and returns an empty object', async () => {
    const req = new NextRequest('http://localhost/api/v1/push/subscription', {
      method: 'DELETE',
      headers: { Origin: 'http://localhost' }
    })
    const res = await DELETE(req, { params: Promise.resolve({}) })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual({})
    expect(mockDatabase!.deletePushSubscription).toHaveBeenCalledWith({
      endpoint,
      actorId: ACTOR1_ID
    })
  })

  it('deletes the requesting token own subscription', async () => {
    const tokenEndpoint = 'https://push.example.com/endpoint/token-a'
    mockDatabase!.getPushSubscriptionForActor = vi
      .fn()
      .mockResolvedValue({ ...storedSubscription, endpoint: tokenEndpoint })
    const req = new NextRequest('http://localhost/api/v1/push/subscription', {
      method: 'DELETE',
      headers: {
        Origin: 'http://localhost',
        Authorization: 'Bearer token-a'
      }
    })
    const res = await DELETE(req, { params: Promise.resolve({}) })
    expect(res.status).toBe(200)
    expect(mockDatabase!.getPushSubscriptionForActor).toHaveBeenCalledWith({
      actorId: ACTOR1_ID,
      accessToken: 'token-a'
    })
    expect(mockDatabase!.deletePushSubscription).toHaveBeenCalledWith({
      endpoint: tokenEndpoint,
      actorId: ACTOR1_ID
    })
  })

  it('returns an empty object even without an existing subscription', async () => {
    mockDatabase!.getPushSubscriptionForActor = vi.fn().mockResolvedValue(null)
    const req = new NextRequest('http://localhost/api/v1/push/subscription', {
      method: 'DELETE',
      headers: { Origin: 'http://localhost' }
    })
    const res = await DELETE(req, { params: Promise.resolve({}) })
    expect(res.status).toBe(200)
    expect(mockDatabase!.deletePushSubscription).not.toHaveBeenCalled()
  })
})

describe('push subscription when push is not configured', () => {
  it('POST/GET/PUT return 404', async () => {
    const noPushConfig = {
      host: 'llun.test',
      allowEmails: [],
      allowActorDomains: []
    } as unknown as Config
    mockGetConfig.mockReturnValue(noPushConfig)

    const post = new NextRequest('http://localhost/api/v1/push/subscription', {
      method: 'POST',
      body: JSON.stringify({
        subscription: { endpoint, keys: { p256dh, auth } }
      }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost'
      }
    })
    const postRes = await POST(post, { params: Promise.resolve({}) })
    expect(postRes.status).toBe(404)
    expect(await postRes.json()).toEqual({ error: 'Record not found' })
    expect(mockDatabase!.createPushSubscription).not.toHaveBeenCalled()

    const get = new NextRequest('http://localhost/api/v1/push/subscription')
    const getRes = await GET(get, { params: Promise.resolve({}) })
    expect(getRes.status).toBe(404)
    // Same Mastodon "Record not found" shape as the no-subscription case, so
    // clients treat a push-disabled server as simply "no subscription".
    expect(await getRes.json()).toEqual({ error: 'Record not found' })

    const put = new NextRequest('http://localhost/api/v1/push/subscription', {
      method: 'PUT',
      body: JSON.stringify({ policy: 'none' }),
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost'
      }
    })
    expect((await PUT(put, { params: Promise.resolve({}) })).status).toBe(404)

    mockGetConfig.mockReturnValue({
      ...noPushConfig,
      push: {
        vapidPublicKey: 'test-vapid-public-key',
        vapidPrivateKey: 'test-vapid-private-key',
        vapidEmail: 'test@llun.test'
      }
    } as unknown as Config)
  })

  it('DELETE still succeeds when push is not configured (cleanup is always allowed)', async () => {
    const noPushConfig = {
      host: 'llun.test',
      allowEmails: [],
      allowActorDomains: []
    } as unknown as Config
    mockGetConfig.mockReturnValue(noPushConfig)

    const del = new NextRequest('http://localhost/api/v1/push/subscription', {
      method: 'DELETE',
      headers: { Origin: 'http://localhost' }
    })
    const res = await DELETE(del, { params: Promise.resolve({}) })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({})

    mockGetConfig.mockReturnValue({
      ...noPushConfig,
      push: {
        vapidPublicKey: 'test-vapid-public-key',
        vapidPrivateKey: 'test-vapid-private-key',
        vapidEmail: 'test@llun.test'
      }
    } as unknown as Config)
  })
})
