import { serializeSignedCookie } from 'better-call'
import { NextRequest } from 'next/server'

import { getSignedSessionToken } from './getSignedSessionToken'

const SECRET = 'a-secret-of-at-least-thirty-two-characters'
const NAME = 'better-auth.session_token'

const requestWith = (cookie?: string) =>
  new NextRequest('https://example.com/', {
    headers: cookie ? { cookie } : {}
  })

// The cookie as better-auth writes it: its own serializer, name and value only.
const signedCookie = async (name: string, secret: string) =>
  (await serializeSignedCookie(name, 'session-token-value', secret)).split(
    ';'
  )[0]

describe('getSignedSessionToken', () => {
  beforeEach(() => {
    vi.stubEnv('ACTIVITIES_SECRET_PHASE', SECRET)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it.each([NAME, `__Secure-${NAME}`])(
    'accepts a %s cookie this server signed',
    async (name) => {
      const request = requestWith(await signedCookie(name, SECRET))
      expect(await getSignedSessionToken(request)).toBe('session-token-value')
    }
  )

  it.each([
    ['no cookie', undefined],
    ['no signature', `${NAME}=made-up`],
    ['a made-up signature', `${NAME}=made-up.${btoa('x'.repeat(32))}`],
    ['a signature that is not base64', `${NAME}=made-up.%25%25%25`],
    ['a value that is not URL-encoded', `${NAME}=made-up.%zz`],
    ['an empty token', `${NAME}=.${btoa('x'.repeat(32))}`]
  ])('refuses %s', async (_, cookie) => {
    expect(await getSignedSessionToken(requestWith(cookie))).toBeNull()
  })

  it('refuses a cookie signed with another secret', async () => {
    const request = requestWith(await signedCookie(NAME, `${SECRET}-other`))
    expect(await getSignedSessionToken(request)).toBeNull()
  })

  it('refuses a token swapped under a real signature', async () => {
    const cookie = await signedCookie(NAME, SECRET)
    const request = requestWith(cookie.replace('session-token', 'other-token'))
    expect(await getSignedSessionToken(request)).toBeNull()
  })

  it('reads the first of two cookies with one name, as better-auth does', async () => {
    const cookie = await signedCookie(NAME, SECRET)
    expect(
      await getSignedSessionToken(requestWith(`${cookie}; ${NAME}=other`))
    ).toBe('session-token-value')
    expect(
      await getSignedSessionToken(requestWith(`${NAME}=other; ${cookie}`))
    ).toBeNull()
  })

  it('refuses everything while no secret is set', async () => {
    const cookie = await signedCookie(NAME, SECRET)
    vi.stubEnv('ACTIVITIES_SECRET_PHASE', '')
    expect(await getSignedSessionToken(requestWith(cookie))).toBeNull()
  })
})
