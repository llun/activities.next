import { NextRequest } from 'next/server'

import { comparePassword } from '@/lib/services/auth/passwordHash'
import { checkPasswordChangeRateLimit } from '@/lib/services/auth/routeRateLimits'
import {
  PdsHostedRateLimitedError,
  PdsSpacesKeyConflictError,
  PdsSpacesKeyNotAllowedError
} from '@/lib/services/pds/errors'
import { PlcDirectoryError } from '@/lib/services/pds/plc'
import {
  publishPdsKemKey,
  reviewPdsKemPublish
} from '@/lib/services/pds/spaces/kemPublish'
import type {
  HostedBlueskyAccountState,
  HostedBlueskySpacesKeyReview
} from '@/lib/utils/blueskyHosted'

import { POST } from './route'

const currentActor: {
  id: string
  account: { id: string; passwordHash: string | null }
} = {
  id: 'actor-a',
  account: { id: 'account-a', passwordHash: 'stored-hash' }
}
const database = {}
let signedIn = true

vi.mock('@/lib/services/guards/AuthenticatedGuard', () => ({
  AuthenticatedGuard:
    (handle: (req: NextRequest, context: unknown) => unknown) =>
    (req: NextRequest, context: object) =>
      signedIn
        ? handle(req, { ...context, currentActor, database })
        : new Response(null, { status: 401 })
}))
vi.mock('@/lib/config', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getConfig: () => ({ host: 'social.example' }),
  getBaseURL: () => 'https://social.example'
}))
vi.mock('@/lib/services/auth/passwordHash', () => ({
  comparePassword: vi.fn()
}))
vi.mock('@/lib/services/auth/routeRateLimits', () => ({
  checkPasswordChangeRateLimit: vi.fn()
}))
vi.mock('@/lib/services/pds/spaces/kemPublish', () => ({
  publishPdsKemKey: vi.fn(),
  reviewPdsKemPublish: vi.fn()
}))

const review: HostedBlueskySpacesKeyReview = {
  key: 'did:key:zDnaeKey',
  prev: 'bafyreiprev',
  alreadyPublished: false,
  checks: {
    canSign: true,
    hostedHere: true,
    unchanged: true,
    noOtherKey: true
  }
}
const state = {
  spacesKey: { publishedAt: 1 }
} as unknown as HostedBlueskyAccountState

const call = (body?: unknown) =>
  POST(
    new NextRequest('https://social.example/api/v1/bluesky/hosted/spaces-key', {
      method: 'POST',
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    }),
    { params: Promise.resolve({}) }
  )

const PUBLISH = {
  step: 'publish',
  reviewedPrev: 'bafyreiprev',
  currentPassword: 'right-password'
}

describe('/api/v1/bluesky/hosted/spaces-key', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    signedIn = true
    vi.mocked(reviewPdsKemPublish).mockResolvedValue(review)
    vi.mocked(publishPdsKemKey).mockResolvedValue(state)
    vi.mocked(checkPasswordChangeRateLimit).mockResolvedValue({ allowed: true })
    vi.mocked(comparePassword).mockImplementation(
      async (password) => password === 'right-password'
    )
    currentActor.account.passwordHash = 'stored-hash'
  })

  it('reviews the signed-in actor’s own account without a password', async () => {
    const response = await call({ step: 'review', did: 'did:plc:other' })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(review)
    expect(reviewPdsKemPublish).toHaveBeenCalledExactlyOnceWith({
      database,
      actor: currentActor
    })
    expect(publishPdsKemKey).not.toHaveBeenCalled()
  })

  it('publishes what was reviewed after the current password', async () => {
    const response = await call({ ...PUBLISH, did: 'did:plc:other' })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(state)
    expect(publishPdsKemKey).toHaveBeenCalledExactlyOnceWith({
      database,
      actor: currentActor,
      reviewedPrev: 'bafyreiprev'
    })
  })

  it.each([
    ['no', undefined],
    ['an empty', ''],
    ['a wrong', 'wrong-password']
  ])('refuses to publish with %s password', async (_name, currentPassword) => {
    const response = await call({ ...PUBLISH, currentPassword })

    expect(response.status).toBe(403)
    expect(JSON.stringify(await response.json())).not.toContain(
      'wrong-password'
    )
    expect(publishPdsKemKey).not.toHaveBeenCalled()
  })

  it('refuses to publish for an account without a password', async () => {
    currentActor.account.passwordHash = null
    const response = await call(PUBLISH)

    expect(response.status).toBe(403)
    expect((await response.json()).error).toContain('Set a password')
    expect(publishPdsKemKey).not.toHaveBeenCalled()
  })

  it('refuses after too many password attempts', async () => {
    vi.mocked(checkPasswordChangeRateLimit).mockResolvedValue({
      allowed: false,
      retryAfterSeconds: 60
    } as never)
    expect((await call(PUBLISH)).status).toBe(429)
    expect(publishPdsKemKey).not.toHaveBeenCalled()
  })

  it('asks for a session', async () => {
    signedIn = false
    expect((await call({ step: 'review' })).status).toBe(401)
    expect((await call(PUBLISH)).status).toBe(401)
    expect(reviewPdsKemPublish).not.toHaveBeenCalled()
    expect(publishPdsKemKey).not.toHaveBeenCalled()
  })

  it.each([
    ['nothing', undefined],
    ['an unknown step', { step: 'unpublish' }],
    ['no step', { currentPassword: 'right-password' }],
    ['no reviewed operation', { ...PUBLISH, reviewedPrev: undefined }],
    ['an empty reviewed operation', { ...PUBLISH, reviewedPrev: '' }]
  ])('answers 400 to %s', async (_name, body) => {
    expect((await call(body)).status).toBe(400)
    expect(reviewPdsKemPublish).not.toHaveBeenCalled()
    expect(publishPdsKemKey).not.toHaveBeenCalled()
  })

  it.each([
    [
      new PdsSpacesKeyNotAllowedError(),
      403,
      'Spaces are not on for this account.'
    ],
    [new PdsSpacesKeyConflictError('Review it again.'), 409, 'Review it again.']
  ])('answers %s', async (error, status, message) => {
    vi.mocked(reviewPdsKemPublish).mockRejectedValue(error)
    vi.mocked(publishPdsKemKey).mockRejectedValue(error)
    for (const body of [{ step: 'review' }, PUBLISH]) {
      const response = await call(body)
      expect(response.status).toBe(status)
      expect(await response.json()).toEqual({ error: message })
    }
  })

  it('maps the daily limit and a directory failure', async () => {
    vi.mocked(publishPdsKemKey).mockRejectedValueOnce(
      new PdsHostedRateLimitedError()
    )
    expect((await call(PUBLISH)).status).toBe(429)

    vi.mocked(publishPdsKemKey).mockRejectedValueOnce(
      new PlcDirectoryError('PLC directory could not be reached', 0)
    )
    const response = await call(PUBLISH)
    expect(response.status).toBeGreaterThanOrEqual(500)
    expect(JSON.stringify(await response.json())).not.toContain('sig')
  })
})
