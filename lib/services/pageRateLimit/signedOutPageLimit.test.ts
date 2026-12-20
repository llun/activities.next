import { serializeSignedCookie } from 'better-call'
import { NextRequest } from 'next/server'

import { resetTrustProxyIpHeadersConfigCacheForTests } from '@/lib/config/trustProxyIpHeaders'
import {
  markSessionLive,
  resetLiveSessionsForTests
} from '@/lib/services/auth/liveSessions'

import {
  SIGNED_OUT_PAGE_BLOCK_MS,
  SIGNED_OUT_PAGE_LIMIT,
  SIGNED_OUT_PAGE_WINDOW_MS,
  checkSignedOutPageLimit,
  isPublicPagePath,
  resetSignedOutPageLimitForTests
} from './signedOutPageLimit'

const SECRET = 'a-secret-of-at-least-thirty-two-characters'
const PAGE = '/@ada@example.com'

const check = (
  path: string,
  ip: string,
  headers: Record<string, string> = {}
) =>
  checkSignedOutPageLimit(
    new NextRequest(`https://example.com${path}`, {
      headers: { 'x-forwarded-for': ip, ...headers }
    })
  )

const signedCookie = async (token: string) =>
  (
    await serializeSignedCookie('better-auth.session_token', token, SECRET)
  ).split(';')[0]

const open = async (
  count: number,
  ip: string,
  headers: Record<string, string> = {}
) => {
  for (let i = 0; i < count; i += 1) await check(PAGE, ip, headers)
}

describe('signed-out page limit', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-20T12:00:00Z'))
    vi.stubEnv('ACTIVITIES_SECRET_PHASE', SECRET)
    vi.stubEnv('ACTIVITIES_TRUST_PROXY_IP_HEADERS', 'true')
    vi.stubEnv('ACTIVITIES_TRUST_PROXY_IP_HEADER', 'x-forwarded-for')
    resetTrustProxyIpHeadersConfigCacheForTests()
    resetSignedOutPageLimitForTests()
    resetLiveSessionsForTests()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    resetTrustProxyIpHeadersConfigCacheForTests()
  })

  it('allows 60 pages a minute, then refuses for 10 minutes', async () => {
    expect(SIGNED_OUT_PAGE_LIMIT).toBe(60)
    await open(59, '192.0.2.1')
    expect(await check(PAGE, '192.0.2.1')).toEqual({ allowed: true })
    expect(await check(PAGE, '192.0.2.1')).toEqual({
      allowed: false,
      retryAfterSeconds: 600
    })

    vi.advanceTimersByTime(SIGNED_OUT_PAGE_BLOCK_MS - 1000)
    expect(await check(PAGE, '192.0.2.1')).toMatchObject({ allowed: false })
    vi.advanceTimersByTime(1000)
    expect(await check(PAGE, '192.0.2.1')).toEqual({ allowed: true })
  })

  it('starts a fresh count each minute for an address under the limit', async () => {
    await open(60, '192.0.2.1')
    vi.advanceTimersByTime(59_999)
    expect(SIGNED_OUT_PAGE_WINDOW_MS).toBe(60_000)
    vi.advanceTimersByTime(1)
    expect(await check(PAGE, '192.0.2.1')).toEqual({ allowed: true })
  })

  it('counts each address on its own, and one IPv6 /64 as one address', async () => {
    await open(61, '2001:db8:1:2::1')
    expect(await check(PAGE, '2001:db8:1:2::99')).toMatchObject({
      allowed: false
    })
    expect(await check(PAGE, '2001:db8:1:3::1')).toEqual({ allowed: true })
    expect(await check(PAGE, '192.0.2.1')).toEqual({ allowed: true })
  })

  it('keeps a blocked address blocked through a flood of new addresses', async () => {
    await open(61, '192.0.2.1')
    for (let i = 0; i < 10_100; i += 1) {
      await check(PAGE, `10.1.${i >> 8}.${i & 255}`)
    }
    expect(await check(PAGE, '192.0.2.1')).toMatchObject({ allowed: false })
  })

  it('reads the address the proxy appended, not one the client sent', async () => {
    for (let i = 0; i < 61; i += 1) {
      await check(PAGE, `198.51.100.${i}, 192.0.2.1`)
    }
    expect(await check(PAGE, '192.0.2.1')).toMatchObject({ allowed: false })
  })

  it('neither counts nor refuses a signed-in visitor', async () => {
    const cookie = await signedCookie('token')
    markSessionLive('token')
    await open(61, '192.0.2.1', { cookie })
    expect(await check(PAGE, '192.0.2.1')).toEqual({ allowed: true })

    await open(61, '192.0.2.1')
    expect(await check(PAGE, '192.0.2.1')).toMatchObject({ allowed: false })
    expect(await check(PAGE, '192.0.2.1', { cookie })).toEqual({
      allowed: true
    })
  })

  it('lets someone who just signed in at a blocked address through', async () => {
    await open(61, '192.0.2.1')
    const cookie = await signedCookie('token')
    expect(await check(PAGE, '192.0.2.1', { cookie })).toEqual({
      allowed: true
    })
  })

  it('gives cookies no page has confirmed one more allowance in 10 minutes', async () => {
    // What an ended session, or a passkey challenge cookie sent under the
    // session cookie's name, looks like. A fresh one each time does not help.
    const openWithCookie = async (i: number) =>
      check(PAGE, '192.0.2.1', { cookie: await signedCookie(`challenge-${i}`) })

    for (let i = 0; i < 120; i += 1) {
      expect(await openWithCookie(i)).toEqual({ allowed: true })
    }
    expect(await openWithCookie(120)).toMatchObject({ allowed: false })
    vi.advanceTimersByTime(SIGNED_OUT_PAGE_BLOCK_MS - 1000)
    expect(await openWithCookie(121)).toMatchObject({ allowed: false })
    vi.advanceTimersByTime(1000)
    for (let i = 0; i < 120; i += 1) {
      expect(await openWithCookie(200 + i)).toEqual({ allowed: true })
    }
    expect(await openWithCookie(320)).toMatchObject({ allowed: false })
  })

  it("tells a visitor with such a cookie when the address's block ends", async () => {
    const cookie = await signedCookie('challenge')
    await open(61, '192.0.2.1')
    vi.advanceTimersByTime(9 * 60_000)
    await open(60, '192.0.2.1', { cookie })
    expect(await check(PAGE, '192.0.2.1', { cookie })).toEqual({
      allowed: false,
      retryAfterSeconds: 60
    })
  })

  it('counts pages opened with such a cookie against the address too', async () => {
    const cookie = await signedCookie('challenge')
    await open(60, '192.0.2.1', { cookie })
    expect(await check(PAGE, '192.0.2.1')).toMatchObject({ allowed: false })
  })

  it('counts a visitor with a made-up session cookie', async () => {
    const cookie = `better-auth.session_token=token.${btoa('x'.repeat(32))}`
    await open(60, '192.0.2.1', { cookie })
    expect(await check(PAGE, '192.0.2.1', { cookie })).toMatchObject({
      allowed: false
    })
  })

  it.each([
    ['proxy headers are not trusted', 'ACTIVITIES_TRUST_PROXY_IP_HEADERS', ''],
    ['the header name is invalid', 'ACTIVITIES_TRUST_PROXY_IP_HEADER', 'nope']
  ])('limits nobody when %s', async (_, name, value) => {
    vi.stubEnv(name, value)
    resetTrustProxyIpHeadersConfigCacheForTests()
    await open(60, '192.0.2.1')
    expect(await check(PAGE, '192.0.2.1')).toEqual({ allowed: true })
  })

  it.each([
    '/',
    '/explore',
    '/tags/birds',
    '/@ada',
    '/%40ada',
    '/ada@example.com',
    '/@ada@example.com/0197',
    '/@ada@example.com/followers',
    '/u/routes/token',
    '/u/heatmaps/token',
    '/embed/@ada/0197',
    '/embed/heatmap/token',
    // The router splits before it decodes, so each of these renders a page.
    '/x%2F@ada@example.com/0197',
    '/embed/heatmap/token/other',
    '/embed/heatmap/token%2Ftiles',
    '/embed/heatmap%2Ftoken/tiles',
    '/%40ada@example.com/%zz',
    '/%74ags/birds'
  ])('counts %s', (path) => {
    expect(isPublicPagePath(path)).toBe(true)
  })

  it.each([
    '/auth/signin',
    '/auth/signup',
    '/oauth/authorize',
    '/authorize_interaction',
    '/api/v1/timelines/public',
    '/users/ada',
    '/inbox',
    '/app',
    '/robots.txt',
    '/manifest.webmanifest',
    '/icon-192.png',
    '/embed.js',
    '/embed/heatmap/token/tiles',
    '/embed/heatmap/token/image',
    '/%zz'
  ])('does not count %s', (path) => {
    expect(isPublicPagePath(path)).toBe(false)
  })
})
