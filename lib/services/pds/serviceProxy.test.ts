import { Secp256k1Keypair, verifySignature } from '@atproto/crypto'
import { NextRequest } from 'next/server'
import crypto from 'node:crypto'

import { getPdsConfig } from '@/lib/config/blueskyPds'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { logger } from '@/lib/utils/logger'
import {
  type SafeRemoteFetchOptions,
  type SafeRemoteFetchResult,
  safeRemoteFetch
} from '@/lib/utils/safeRemoteFetch'

import { createAppPassword } from './appPasswords'
import { type PdsXrpcHandler, getPdsXrpcDispatchEntry } from './dispatch'
import {
  OUTSIDE_SERVICE_MAX_BODY_BYTES,
  OUTSIDE_SERVICE_TIMEOUT_MS
} from './outsideService'
import { PLC_DIRECTORY_MAX_BODY_BYTES } from './plc'
import {
  PDS_OUTSIDE_LOOKUP_RATE_LIMIT,
  PDS_PROXY_RATE_LIMIT,
  PDS_PROXY_RATE_LIMIT_WINDOW_MS
} from './rateLimit'
import { createPdsRecord, createPdsRepo } from './repo'
import {
  PDS_PROXY_MAX_REQUEST_BYTES,
  forwardPdsXrpc,
  handleServiceProxy
} from './serviceProxy'
import { handleCreateSession } from './sessionXrpc'

const holder = vi.hoisted(() => ({ db: null as Database | null }))
vi.mock('@/lib/database', () => ({ getDatabase: () => holder.db }))
vi.mock('@/lib/utils/safeRemoteFetch', () => {
  const safeRemoteFetch = vi.fn()
  return {
    safeRemoteFetch,
    // A fetch built with a resolver of its own (`outsideServiceFetch`, for
    // hosts an app chose): its calls are recorded with the others, marked.
    createSafeRemoteFetch:
      ({ resolveHost }: { resolveHost?: unknown } = {}) =>
      (options: object) =>
        safeRemoteFetch({
          ...options,
          ...(resolveHost ? { outsideResolver: true } : {})
        })
  }
})
vi.mock('@/lib/services/auth/passwordHash', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/services/auth/passwordHash')>()
  const bcrypt = (await import('bcrypt')).default
  return {
    ...actual,
    hashPassword: (password: string) => bcrypt.hash(password, 4)
  }
})

const PDS_HOSTNAME = `pds.${TEST_DOMAIN}`
const OTHER_DOMAIN = 'other.test'
const APPVIEW = 'https://api.bsky.app'
const CHAT = 'https://api.bsky.chat'
const MODERATION = 'https://mod.bsky.app'

const answer = (
  body: unknown,
  {
    statusCode = 200,
    headers = { 'content-type': 'application/json; charset=utf-8' }
  }: {
    statusCode?: number
    headers?: SafeRemoteFetchResult['headers']
  } = {}
): SafeRemoteFetchResult => ({
  body: typeof body === 'string' ? body : JSON.stringify(body),
  bodyTruncated: false,
  headers,
  statusCode,
  url: ''
})

const decodeJwt = (token: string) => {
  const [header, payload, signature] = token.split('.')
  return {
    header: JSON.parse(Buffer.from(header, 'base64url').toString('utf8')),
    payload: JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')),
    signingInput: Buffer.from(`${header}.${payload}`, 'utf8'),
    signature: Buffer.from(signature, 'base64url')
  }
}

const fetchCalls = (): SafeRemoteFetchOptions[] =>
  vi.mocked(safeRemoteFetch).mock.calls.map(([options]) => options)

describe('PDS service proxy', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  const saved = {
    pds: process.env.ACTIVITIES_BLUESKY_PDS,
    keys: process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS
  }

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    holder.db = database
    process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
      [TEST_DOMAIN]: { enabled: true, hostname: PDS_HOSTNAME },
      [OTHER_DOMAIN]: { enabled: true, hostname: `pds.${OTHER_DOMAIN}` }
    })
    process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS = JSON.stringify([
      { kid: 'k1', secret: crypto.randomBytes(32).toString('base64') }
    ])
    for (const domain of [TEST_DOMAIN, OTHER_DOMAIN]) {
      await database.createServedDomain({
        domain,
        status: 'on',
        blueskyHostingPolicy: 'everyone',
        blueskyClientSignIn: true
      })
    }
  })

  beforeEach(() => {
    vi.mocked(safeRemoteFetch).mockReset()
    vi.mocked(safeRemoteFetch).mockResolvedValue(answer({ ok: true }))
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  afterAll(async () => {
    for (const [name, value] of [
      ['ACTIVITIES_BLUESKY_PDS', saved.pds],
      ['ACTIVITIES_BLUESKY_PDS_SESSION_KEYS', saved.keys]
    ] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await testDb.destroy()
  })

  // A hosted account on `domain` with a real signing key.
  const hosted = async (username: string, domain = TEST_DOMAIN) => {
    await database.createAccount({
      email: `${username}@${domain}`,
      username,
      passwordHash: TEST_PASSWORD_HASH,
      domain,
      privateKey: `priv-${username}`,
      publicKey: `pub-${username}`
    })
    const actor = (await database.getActorFromUsername({ username, domain }))!
    const did = `did:plc:${username
      .replace(/[^a-z]/g, '')
      .padEnd(24, 'a')
      .slice(0, 24)}`
    const handle = `${username}.pds.${domain}`
    const keypair = await Secp256k1Keypair.create({ exportable: true })
    await createPdsRepo(database, {
      did,
      actorId: actor.id,
      domain,
      handle,
      signingKey: keypair
    })
    return { did, handle, keypair }
  }

  // A hosted account here, signed in with an app password.
  const signIn = async (username: string, { privileged = false } = {}) => {
    const { did, handle, keypair } = await hosted(username)
    const { password } = await createAppPassword({
      database,
      did,
      name: 'Phone',
      privileged
    })
    const res = await handleCreateSession({
      req: new NextRequest(
        `https://${PDS_HOSTNAME}/xrpc/com.atproto.server.createSession`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ identifier: handle, password })
        }
      ),
      pdsDomain: getPdsConfig()![TEST_DOMAIN],
      nsid: 'com.atproto.server.createSession',
      isHead: false
    })
    const { accessJwt } = (await res.json()) as { accessJwt: string }
    return { did, handle, keypair, token: accessJwt }
  }

  const call = (
    handler: PdsXrpcHandler,
    nsid: string,
    {
      method = 'GET',
      token,
      query = '',
      body,
      headers = {}
    }: {
      method?: 'GET' | 'POST' | 'HEAD'
      token?: string
      query?: string
      body?: string
      headers?: Record<string, string>
    } = {}
  ) =>
    handler({
      req: new NextRequest(`https://${PDS_HOSTNAME}/xrpc/${nsid}${query}`, {
        method,
        headers: {
          ...headers,
          ...(token ? { authorization: `Bearer ${token}` } : {})
        },
        ...(body !== undefined ? { body } : {})
      }),
      pdsDomain: getPdsConfig()![TEST_DOMAIN],
      nsid,
      isHead: method === 'HEAD'
    })

  const proxy = (nsid: string, options: Parameters<typeof call>[2]) =>
    call(handleServiceProxy, nsid, options)

  // Answers each outbound call by its URL: an Error is thrown, and a URL not
  // listed gets the upstream's `{ ok: true }`.
  const answerByUrl = (
    answers: Record<string, SafeRemoteFetchResult | Error>
  ) =>
    vi.mocked(safeRemoteFetch).mockImplementation(async ({ url }) => {
      const found = answers[url]
      if (found instanceof Error) throw found
      return found ?? answer({ ok: true })
    })

  // A did:plc no other test uses, so a cached answer never crosses tests.
  const plcDid = (name: string) =>
    `did:plc:${name
      .replace(/[^a-z2-7]/g, '')
      .padEnd(24, 'a')
      .slice(0, 24)}`

  const plcDataUrl = (did: string) => `https://plc.directory/${did}/data`

  const plcData = (
    did: string,
    services: Record<string, { type: string; endpoint: string }>
  ) =>
    answer({
      did,
      rotationKeys: [],
      alsoKnownAs: [],
      verificationMethods: {},
      services
    })

  // What `safeRemoteFetch` throws when it refuses a URL before connecting.
  const unsafeUrlError = () =>
    Object.assign(new Error('Refused an unsafe remote URL'), {
      name: 'SafeRemoteFetchError',
      code: 'ERR_UNSAFE_REMOTE_URL'
    })

  const serviceToken = (options: SafeRemoteFetchOptions) =>
    decodeJwt(
      (options.headers as Record<string, string>).Authorization.replace(
        /^Bearer /,
        ''
      )
    ).payload

  const xrpcCalls = () =>
    fetchCalls().filter(({ url }) => url.includes('/xrpc/'))

  it('forwards app.bsky, chat.bsky and createReport to their configured service with a 60-second token for the method', async () => {
    const plain = await signIn('proxy-targets')
    const privileged = await signIn('proxy-targets-dm', { privileged: true })

    const profile = await proxy('app.bsky.actor.getProfile', {
      token: plain.token,
      query: '?actor=alice.bsky.social'
    })
    expect(profile.status).toBe(200)
    expect(await profile.json()).toEqual({ ok: true })

    const convos = await proxy('chat.bsky.convo.listConvos', {
      token: privileged.token,
      query: '?limit=10'
    })
    expect(convos.status).toBe(200)

    const report = await proxy('com.atproto.moderation.createReport', {
      method: 'POST',
      token: plain.token,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reasonType: 'spam' })
    })
    expect(report.status).toBe(200)

    const [profileCall, convosCall, reportCall] = fetchCalls()
    expect(profileCall).toMatchObject({
      url: `${APPVIEW}/xrpc/app.bsky.actor.getProfile?actor=alice.bsky.social`,
      method: 'GET',
      maxRedirects: 0,
      allowCrossHostRedirects: false,
      maxBodyBytes: 5 * 1024 * 1024,
      timeoutInMilliseconds: 15_000
    })
    expect(profileCall.bodyBytes).toBeUndefined()
    // Bluesky's own services are called with the default fetch.
    for (const call of [profileCall, convosCall, reportCall]) {
      expect(call).not.toHaveProperty('outsideResolver')
    }
    expect(convosCall.url).toBe(
      `${CHAT}/xrpc/chat.bsky.convo.listConvos?limit=10`
    )
    expect(reportCall).toMatchObject({
      url: `${MODERATION}/xrpc/com.atproto.moderation.createReport`,
      method: 'POST'
    })
    expect(Buffer.from(reportCall.bodyBytes!).toString('utf8')).toBe(
      JSON.stringify({ reasonType: 'spam' })
    )

    for (const [options, account, aud, lxm] of [
      [profileCall, plain, 'did:web:api.bsky.app', 'app.bsky.actor.getProfile'],
      [
        convosCall,
        privileged,
        'did:web:api.bsky.chat',
        'chat.bsky.convo.listConvos'
      ],
      [
        reportCall,
        plain,
        'did:plc:ar7c4by46qjdydhdevvrndac',
        'com.atproto.moderation.createReport'
      ]
    ] as const) {
      const authorization = (options.headers as Record<string, string>)
        .Authorization
      const jwt = decodeJwt(authorization.replace(/^Bearer /, ''))
      expect(jwt.header).toEqual({ typ: 'JWT', alg: 'ES256K' })
      expect(jwt.payload).toMatchObject({ iss: account.did, aud, lxm })
      expect(jwt.payload.exp - jwt.payload.iat).toBe(60)
      expect(
        await verifySignature(
          account.keypair.did(),
          jwt.signingInput,
          jwt.signature
        )
      ).toBe(true)
    }
  })

  it('keeps a procedure’s query string', async () => {
    const { token } = await signIn('proxy-procedure-query')
    const res = await proxy('com.atproto.moderation.createReport', {
      method: 'POST',
      token,
      query: '?did=did%3Aplc%3Aabc&name=clip.mp4',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    })
    expect(res.status).toBe(200)
    expect(fetchCalls()[0].url).toBe(
      `${MODERATION}/xrpc/com.atproto.moderation.createReport?did=did%3Aplc%3Aabc&name=clip.mp4`
    )
  })

  it('accepts an atproto-proxy header only when it names the target’s configured service', async () => {
    const { token } = await signIn('proxy-header')
    const ok = await proxy('app.bsky.feed.getTimeline', {
      token,
      headers: { 'atproto-proxy': 'did:web:api.bsky.app#bsky_appview' }
    })
    expect(ok.status).toBe(200)

    for (const value of [
      'did:web:evil.example#bsky_appview',
      'did:web:api.bsky.app#bsky_fg',
      'did:web:api.bsky.app',
      'did:web:api.bsky.chat#bsky_chat',
      'did:web:api.bsky.app#bsky_appview, did:web:evil.example#bsky_appview'
    ]) {
      const res = await proxy('app.bsky.feed.getTimeline', {
        token,
        headers: { 'atproto-proxy': value }
      })
      expect(res.status).toBe(400)
      expect((await res.json()).error).toBe('InvalidRequest')
    }
    expect(safeRemoteFetch).toHaveBeenCalledTimes(1)
  })

  it('refuses chat to an app password without direct messages, whatever the header says', async () => {
    const { token } = await signIn('proxy-chat-off')
    for (const headers of [
      {} as Record<string, string>,
      { 'atproto-proxy': 'did:web:api.bsky.chat#bsky_chat' }
    ]) {
      const res = await proxy('chat.bsky.convo.getLog', { token, headers })
      expect(res.status).toBe(400)
      expect((await res.json()).error).toBe('InvalidToken')
    }
    expect(safeRemoteFetch).not.toHaveBeenCalled()
  })

  it('forwards only the listed request headers and passes back only the listed response headers', async () => {
    const { token } = await signIn('proxy-headers')
    vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
      answer(
        { error: 'NotFound', message: 'no such actor' },
        {
          statusCode: 404,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'content-language': 'en',
            'atproto-content-labelers': 'did:plc:labeler',
            'atproto-repo-rev': '3abc',
            'set-cookie': 'session=upstream',
            'access-control-allow-origin': 'https://evil.example'
          }
        }
      )
    )
    const res = await proxy('app.bsky.notification.updateSeen', {
      method: 'POST',
      token,
      body: '{"seenAt":"2026-11-28T00:00:00.000Z"}',
      headers: {
        accept: 'application/json',
        'accept-language': 'th, en;q=0.5',
        'content-type': 'application/json',
        'atproto-accept-labelers': 'did:plc:labeler',
        'atproto-proxy': 'did:web:api.bsky.app#bsky_appview',
        cookie: 'site=secret',
        'x-forwarded-for': '203.0.113.9',
        'x-forwarded-host': 'evil.example',
        'x-activity-next-host': 'internal.example'
      }
    })

    const headers = fetchCalls()[0].headers as Record<string, string>
    expect(Object.keys(headers).sort()).toEqual([
      'Authorization',
      'accept',
      'accept-language',
      'atproto-accept-labelers',
      'content-type'
    ])
    expect(headers).toMatchObject({
      accept: 'application/json',
      'accept-language': 'th, en;q=0.5',
      'content-type': 'application/json',
      'atproto-accept-labelers': 'did:plc:labeler'
    })
    expect(headers.Authorization).not.toContain(token)

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({
      error: 'NotFound',
      message: 'no such actor'
    })
    expect(res.headers.get('content-type')).toBe(
      'application/json; charset=utf-8'
    )
    expect(res.headers.get('content-language')).toBe('en')
    expect(res.headers.get('atproto-content-labelers')).toBe('did:plc:labeler')
    expect(res.headers.get('atproto-repo-rev')).toBe('3abc')
    expect(res.headers.get('set-cookie')).toBeNull()
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(res.headers.get('access-control-expose-headers')).toContain(
      'atproto-content-labelers'
    )
  })

  it('never forwards the gateway’s headers, the app’s credentials or any header outside the allowlist', async () => {
    const { token } = await signIn('proxy-gateway-headers')
    // What the production gateway adds to every request it passes on.
    const gateway = {
      'x-activity-next-gateway': 'gateway-secret-value',
      'x-activity-next-host': 'pds.llun.social',
      'x-activity-next-client-ip': '198.51.100.7',
      cookie: 'site=secret',
      'x-forwarded-proto': 'forwarded-proto-value',
      'x-real-ip': '198.51.100.7',
      'user-agent': 'Bluesky/1.0',
      dpop: 'dpop-proof-value'
    }
    for (const [nsid, method, body] of [
      ['app.bsky.actor.getProfile', 'GET', undefined],
      ['app.bsky.notification.updateSeen', 'POST', '{}'],
      ['com.atproto.moderation.createReport', 'POST', '{}']
    ] as const) {
      vi.mocked(safeRemoteFetch).mockClear()
      const res = await proxy(nsid, {
        method,
        token,
        headers: { ...gateway, accept: 'application/json' },
        ...(body !== undefined ? { body } : {})
      })
      expect(res.status).toBe(200)
      const [options] = vi.mocked(safeRemoteFetch).mock.calls[0]
      const sent = options.headers as Record<string, string>
      expect(
        Object.keys(sent).every((name) =>
          [
            'accept',
            'accept-language',
            'content-type',
            'atproto-accept-labelers',
            'Authorization'
          ].includes(name)
        )
      ).toBe(true)
      expect(sent.accept).toBe('application/json')
      // The only Authorization is this server's service-auth token.
      expect(sent.Authorization).not.toContain(token)
      expect(
        decodeJwt(sent.Authorization.replace(/^Bearer /, '')).payload.lxm
      ).toBe(nsid)
      const serialized = JSON.stringify(options)
      for (const value of Object.values(gateway)) {
        expect(serialized).not.toContain(value)
      }
      expect(serialized).not.toContain(token)
    }
  })

  it.each([
    ['html', 'text/html'],
    ['multiple-types', 'text/html, application/vnd.api+json']
  ])(
    'answers a non-JSON upstream body with %s as an inert download',
    async (name, contentType) => {
      const { token } = await signIn(`proxy-non-json-${name}`)
      vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
        answer('<script>alert(1)</script>', {
          headers: { 'content-type': contentType }
        })
      )
      const res = await proxy('app.bsky.feed.getTimeline', { token })
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toBe('application/octet-stream')
      expect(res.headers.get('x-content-type-options')).toBe('nosniff')
      expect(res.headers.get('content-security-policy')).toContain(
        "default-src 'none'"
      )
    }
  )

  describe('app.bsky.feed.getFeed', () => {
    const generator = plcDid('feedgenerator')
    const feed = `at://${generator}/app.bsky.feed.generator/whats-hot`
    const recordUrl = `${APPVIEW}/xrpc/com.atproto.repo.getRecord?repo=${encodeURIComponent(generator)}&collection=app.bsky.feed.generator&rkey=whats-hot`
    const query = `?feed=${encodeURIComponent(feed)}&limit=30`

    it('reads the feed generator record and signs getFeed for the generator', async () => {
      const { did, keypair, token } = await signIn('proxy-getfeed')
      answerByUrl({
        [recordUrl]: answer({
          uri: feed,
          cid: 'bafy',
          value: { did: generator }
        })
      })

      const res = await proxy('app.bsky.feed.getFeed', {
        token,
        query,
        headers: { 'x-atproto-device-id': 'device-1' }
      })
      expect(res.status).toBe(200)

      const [recordCall, feedCall] = fetchCalls()
      expect(recordCall).toMatchObject({
        url: recordUrl,
        method: 'GET',
        maxRedirects: 0,
        allowCrossHostRedirects: false,
        maxBodyBytes: 5 * 1024 * 1024,
        timeoutInMilliseconds: 15_000
      })
      expect(recordCall.headers).not.toHaveProperty('Authorization')
      expect(feedCall.url).toBe(`${APPVIEW}/xrpc/app.bsky.feed.getFeed${query}`)
      expect(feedCall.headers).toMatchObject({
        'x-atproto-device-id': 'device-1'
      })

      const jwt = decodeJwt(
        (feedCall.headers as Record<string, string>).Authorization.replace(
          /^Bearer /,
          ''
        )
      )
      expect(jwt.payload).toMatchObject({
        iss: did,
        aud: generator,
        lxm: 'app.bsky.feed.getFeedSkeleton'
      })
      expect(jwt.payload.exp - jwt.payload.iat).toBe(60)
      expect(
        await verifySignature(keypair.did(), jwt.signingInput, jwt.signature)
      ).toBe(true)
    })

    it('passes a generator that checks aud and lxm, and answers 502 for its 401 or ExpiredToken', async () => {
      const { token } = await signIn('proxy-getfeed-check')
      const generatorAnswers = (feedAnswer: SafeRemoteFetchResult) =>
        vi
          .mocked(safeRemoteFetch)
          .mockImplementation(async ({ url, headers }) => {
            if (url === recordUrl) return answer({ value: { did: generator } })
            const jwt = decodeJwt(
              (headers as Record<string, string>).Authorization.replace(
                /^Bearer /,
                ''
              )
            )
            return jwt.payload.aud === generator &&
              jwt.payload.lxm === 'app.bsky.feed.getFeedSkeleton'
              ? feedAnswer
              : answer(
                  { error: 'AuthenticationRequired', message: 'bad token' },
                  { statusCode: 401 }
                )
          })

      generatorAnswers(answer({ feed: [] }))
      const ok = await proxy('app.bsky.feed.getFeed', { token, query })
      expect(ok.status).toBe(200)
      expect(await ok.json()).toEqual({ feed: [] })

      generatorAnswers(
        answer(
          { error: 'AuthenticationRequired', message: 'bad token' },
          { statusCode: 401 }
        )
      )
      const refused = await proxy('app.bsky.feed.getFeed', { token, query })
      expect(refused.status).toBe(502)
      expect(await refused.json()).toEqual({
        error: 'UpstreamFailure',
        message: 'The upstream service could not be reached'
      })

      generatorAnswers(
        answer(
          { error: 'ExpiredToken', message: 'expired' },
          { statusCode: 400 }
        )
      )
      const expired = await proxy('app.bsky.feed.getFeed', { token, query })
      expect(expired.status).toBe(502)
    })

    it('answers what the AppView says about an unreadable generator record', async () => {
      const { token } = await signIn('proxy-getfeed-record')
      const cases: Array<[SafeRemoteFetchResult | Error, number, unknown]> = [
        [
          answer(
            { error: 'RecordNotFound', message: 'Could not locate record' },
            { statusCode: 400 }
          ),
          400,
          { error: 'RecordNotFound', message: 'Could not locate record' }
        ],
        [
          answer(
            { error: 'InternalServerError', message: 'boom' },
            { statusCode: 500 }
          ),
          502,
          { error: 'InternalServerError', message: 'boom' }
        ],
        [
          answer(
            { error: 'RecordNotFound', message: 'Problem JSON error' },
            {
              statusCode: 400,
              headers: { 'content-type': 'application/problem+json' }
            }
          ),
          400,
          { error: 'RecordNotFound', message: 'Problem JSON error' }
        ],
        [
          Object.assign(new Error('connect ECONNREFUSED'), {
            code: 'ECONNREFUSED'
          }),
          502,
          {
            error: 'UpstreamFailure',
            message: 'The upstream service could not be reached'
          }
        ],
        [
          answer({ value: { did: 42 } }),
          400,
          { error: 'UnknownFeed', message: 'could not resolve feed did' }
        ],
        [
          answer({ value: {} }),
          400,
          { error: 'UnknownFeed', message: 'could not resolve feed did' }
        ],
        // A string that is not a DID: no token is signed for it.
        [
          answer({ value: { did: 'not-a-did' } }),
          400,
          { error: 'UnknownFeed', message: 'could not resolve feed did' }
        ],
        // Never this server's session expiring: 502.
        [
          answer(
            { error: 'AuthenticationRequired', message: 'no' },
            { statusCode: 401 }
          ),
          502,
          {
            error: 'UpstreamFailure',
            message: 'The upstream service could not be reached'
          }
        ],
        [
          answer(
            { error: 'ExpiredToken', message: 'expired' },
            { statusCode: 400 }
          ),
          502,
          {
            error: 'UpstreamFailure',
            message: 'The upstream service could not be reached'
          }
        ],
        // Not an error and not a record: an upstream failure, not the feed.
        // An error that is not a JSON XRPC error, and a JSON record that is
        // not labelled JSON: as the reference's client, 502.
        [
          answer('<html>busy</html>', {
            statusCode: 503,
            headers: { 'content-type': 'text/html' }
          }),
          502,
          {
            error: 'UpstreamFailure',
            message: 'The upstream service could not be reached'
          }
        ],
        [
          answer(
            { value: { did: generator } },
            { headers: { 'content-type': 'text/plain' } }
          ),
          502,
          {
            error: 'UpstreamFailure',
            message: 'The upstream service could not be reached'
          }
        ],
        [
          answer([]),
          502,
          {
            error: 'UpstreamFailure',
            message: 'The upstream service could not be reached'
          }
        ],
        [
          answer('', { statusCode: 204 }),
          502,
          {
            error: 'UpstreamFailure',
            message: 'The upstream service could not be reached'
          }
        ],
        [
          answer('<html>maintenance</html>', {
            headers: { 'content-type': 'text/html' }
          }),
          502,
          {
            error: 'UpstreamFailure',
            message: 'The upstream service could not be reached'
          }
        ],
        [
          { ...answer({ value: { did: generator } }), bodyTruncated: true },
          502,
          {
            error: 'UpstreamFailure',
            message: 'The upstream service could not be reached'
          }
        ]
      ]
      const warn = vi.spyOn(logger, 'warn')
      for (const [upstream, status, body] of cases) {
        vi.mocked(safeRemoteFetch).mockReset()
        if (upstream instanceof Error) {
          vi.mocked(safeRemoteFetch).mockRejectedValueOnce(upstream)
        } else {
          vi.mocked(safeRemoteFetch).mockResolvedValueOnce(upstream)
        }
        const res = await proxy('app.bsky.feed.getFeed', { token, query })
        expect([res.status, await res.json()]).toEqual([status, body])
      }
      // The operator's signal for an answer that is no record at all.
      expect(warn).toHaveBeenCalledWith({
        message: 'Bluesky app feed generator record answer was not readable',
        origin: APPVIEW,
        statusCode: 204,
        bodyTruncated: false
      })
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ statusCode: 200, bodyTruncated: true })
      )
    })

    it('takes any 2xx JSON record answer, as the reference client does', async () => {
      const { token } = await signIn('proxy-getfeed-created')
      answerByUrl({
        [recordUrl]: answer({ value: { did: generator } }, { statusCode: 201 })
      })
      const res = await proxy('app.bsky.feed.getFeed', { token, query })
      expect(res.status).toBe(200)
      const [, feedCall] = fetchCalls()
      expect(serviceToken(feedCall)).toMatchObject({
        aud: generator,
        lxm: 'app.bsky.feed.getFeedSkeleton'
      })
    })

    it('refuses a missing or malformed feed before any upstream call', async () => {
      const { token } = await signIn('proxy-getfeed-invalid')
      for (const badQuery of [
        '',
        '?feed=nope',
        `?feed=${encodeURIComponent(`at://${generator}`)}`,
        // No scheme, an extra segment, a bad collection, two feeds.
        `?feed=${encodeURIComponent(`${generator}/app.bsky.feed.generator/whats-hot`)}`,
        `?feed=${encodeURIComponent(`${feed}/extra`)}`,
        `?feed=${encodeURIComponent(`at://${generator}/not_a_nsid/whats-hot`)}`,
        `?feed=${encodeURIComponent(feed)}&feed=${encodeURIComponent(feed)}`
      ]) {
        const res = await proxy('app.bsky.feed.getFeed', {
          token,
          query: badQuery
        })
        expect(res.status).toBe(400)
        expect((await res.json()).error).toBe('InvalidRequest')
      }
      expect(safeRemoteFetch).not.toHaveBeenCalled()
    })

    it('signs nothing for a record that is not a feed generator, or for a POST', async () => {
      const { token } = await signIn('proxy-getfeed-not-generator')
      const post = await proxy('app.bsky.feed.getFeed', {
        token,
        query: `?feed=${encodeURIComponent(`at://${generator}/app.bsky.feed.post/3kpost`)}`
      })
      expect(post.status).toBe(400)
      expect(await post.json()).toEqual({
        error: 'UnknownFeed',
        message: 'could not resolve feed did'
      })

      const posted = await proxy('app.bsky.feed.getFeed', {
        token,
        method: 'POST',
        query,
        body: '{}'
      })
      expect(posted.status).toBe(400)
      expect((await posted.json()).error).toBe('InvalidRequest')
      expect(safeRemoteFetch).not.toHaveBeenCalled()
    })

    it('leaves other methods signed for the AppView, and their 401 as is', async () => {
      const { did, token } = await signIn('proxy-getfeed-other')
      vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
        answer(
          { error: 'AuthenticationRequired', message: 'nope' },
          { statusCode: 401 }
        )
      )
      const res = await proxy('app.bsky.feed.getTimeline', { token })
      expect(res.status).toBe(401)
      const [call] = fetchCalls()
      expect(call.url).toBe(`${APPVIEW}/xrpc/app.bsky.feed.getTimeline`)
      expect(serviceToken(call)).toMatchObject({
        iss: did,
        aud: 'did:web:api.bsky.app',
        lxm: 'app.bsky.feed.getTimeline'
      })
    })
  })

  it('refuses a body over 2 MiB with 413 before any upstream call', async () => {
    const { token } = await signIn('proxy-too-large')
    const res = await proxy('app.bsky.feed.sendInteractions', {
      method: 'POST',
      token,
      headers: { 'content-type': 'application/json' },
      body: 'x'.repeat(PDS_PROXY_MAX_REQUEST_BYTES + 1)
    })
    expect(res.status).toBe(413)
    expect((await res.json()).error).toBe('PayloadTooLarge')
    expect(safeRemoteFetch).not.toHaveBeenCalled()

    const atLimit = await proxy('app.bsky.feed.sendInteractions', {
      method: 'POST',
      token,
      body: 'x'.repeat(PDS_PROXY_MAX_REQUEST_BYTES)
    })
    expect(atLimit.status).toBe(200)
  })

  it('answers 502 UpstreamFailure when the service cannot be reached', async () => {
    const { token } = await signIn('proxy-upstream-down')
    const warn = vi.spyOn(logger, 'warn')
    vi.mocked(safeRemoteFetch).mockRejectedValueOnce(
      Object.assign(new Error('connect ECONNREFUSED'), {
        code: 'ECONNREFUSED'
      })
    )
    const res = await proxy('app.bsky.actor.getProfile', {
      token,
      query: '?actor=bob.test'
    })
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({
      error: 'UpstreamFailure',
      message: 'The upstream service could not be reached'
    })
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        nsid: 'app.bsky.actor.getProfile',
        origin: APPVIEW
      })
    )
  })

  it('registers push only with the configured AppView', async () => {
    const { token } = await signIn('proxy-push')
    for (const nsid of [
      'app.bsky.notification.registerPush',
      'app.bsky.notification.unregisterPush'
    ]) {
      for (const body of [
        JSON.stringify({ serviceDid: 'did:web:evil.example', token: 't' }),
        JSON.stringify({ token: 't' }),
        'not json'
      ]) {
        const refused = await proxy(nsid, { method: 'POST', token, body })
        expect(refused.status).toBe(400)
        expect((await refused.json()).error).toBe('InvalidRequest')
      }
      expect(safeRemoteFetch).not.toHaveBeenCalled()
      const ok = await proxy(nsid, {
        method: 'POST',
        token,
        body: JSON.stringify({
          serviceDid: 'did:web:api.bsky.app',
          token: 't',
          platform: 'ios',
          appId: 'xyz.blueskyweb.app'
        })
      })
      expect(ok.status).toBe(200)
      vi.mocked(safeRemoteFetch).mockClear()
    }
  })

  it('accepts the app’s push registration addressed to the AppView’s notification service', async () => {
    const { did, token } = await signIn('proxy-push-notif')
    const body = JSON.stringify({
      serviceDid: 'did:web:api.bsky.app',
      token: 't',
      platform: 'ios',
      appId: 'xyz.blueskyweb.app'
    })
    for (const nsid of [
      'app.bsky.notification.registerPush',
      'app.bsky.notification.unregisterPush'
    ]) {
      vi.mocked(safeRemoteFetch).mockClear()
      const ok = await proxy(nsid, {
        method: 'POST',
        token,
        body,
        headers: {
          'content-type': 'application/json',
          'atproto-proxy': 'did:web:api.bsky.app#bsky_notif'
        }
      })
      expect(ok.status).toBe(200)
      const [options] = fetchCalls()
      expect(options.url).toBe(`${APPVIEW}/xrpc/${nsid}`)
      expect(serviceToken(options)).toMatchObject({
        iss: did,
        aud: 'did:web:api.bsky.app',
        lxm: nsid
      })

      vi.mocked(safeRemoteFetch).mockClear()
      const other = await proxy(nsid, {
        method: 'POST',
        token,
        body,
        headers: {
          'content-type': 'application/json',
          'atproto-proxy': 'did:web:evil.example#bsky_notif'
        }
      })
      expect(other.status).toBe(400)
      expect((await other.json()).error).toBe('InvalidRequest')
      expect(safeRemoteFetch).not.toHaveBeenCalled()
    }

    // The notification service takes the two push methods and nothing else.
    const timeline = await proxy('app.bsky.feed.getTimeline', {
      token,
      headers: { 'atproto-proxy': 'did:web:api.bsky.app#bsky_notif' }
    })
    expect(timeline.status).toBe(400)
    expect(safeRemoteFetch).not.toHaveBeenCalled()
  })

  it('passes the app’s own headers on to Bluesky’s services', async () => {
    const plain = await signIn('proxy-app-headers')
    const privileged = await signIn('proxy-app-headers-dm', {
      privileged: true
    })
    const app = {
      'x-atproto-device-id': 'device-1',
      'x-atproto-session-id': 'session-1',
      'x-atproto-bsky-topics': 'tech,art',
      'x-atproto-bsky-geo-country': 'TH',
      'x-bsky-topics': 'tech'
    }

    await proxy('app.bsky.feed.getTimeline', {
      token: plain.token,
      headers: { ...app, 'x-other': 'dropped', 'x-atprotonot': 'dropped' }
    })
    await proxy('chat.bsky.convo.listConvos', {
      token: privileged.token,
      headers: app
    })
    await proxy('com.atproto.moderation.createReport', {
      method: 'POST',
      token: plain.token,
      body: '{}',
      headers: { ...app, 'content-type': 'application/json' }
    })

    const calls = fetchCalls()
    expect(calls.map(({ url }) => new URL(url).origin)).toEqual([
      APPVIEW,
      CHAT,
      MODERATION
    ])
    for (const { headers } of calls) {
      expect(headers).toMatchObject(app)
      expect(headers).not.toHaveProperty('x-other')
      expect(headers).not.toHaveProperty('x-atprotonot')
    }
  })

  it('forwards the moderation inbox to the configured moderation service', async () => {
    const { did, token } = await signIn('proxy-inbox')
    const listed = await proxy('tools.ozone.inbox.listReports', {
      token,
      query: '?limit=5'
    })
    expect(listed.status).toBe(200)
    const appealed = await proxy('tools.ozone.inbox.appealActionedSubject', {
      method: 'POST',
      token,
      body: '{}',
      headers: {
        'content-type': 'application/json',
        'atproto-proxy': 'did:plc:ar7c4by46qjdydhdevvrndac#atproto_labeler'
      }
    })
    expect(appealed.status).toBe(200)

    const [listCall, appealCall] = fetchCalls()
    expect(listCall.url).toBe(
      `${MODERATION}/xrpc/tools.ozone.inbox.listReports?limit=5`
    )
    expect(appealCall.url).toBe(
      `${MODERATION}/xrpc/tools.ozone.inbox.appealActionedSubject`
    )
    for (const [options, lxm] of [
      [listCall, 'tools.ozone.inbox.listReports'],
      [appealCall, 'tools.ozone.inbox.appealActionedSubject']
    ] as const) {
      expect(serviceToken(options)).toMatchObject({
        iss: did,
        aud: 'did:plc:ar7c4by46qjdydhdevvrndac',
        lxm
      })
    }
  })

  describe('a labeler or feed generator the app names', () => {
    const REPORT = 'com.atproto.moderation.createReport'
    const APPEAL = 'tools.ozone.inbox.appealActionedSubject'
    const FEEDBACK = 'app.bsky.feed.sendInteractions'

    const send = (
      nsid: string,
      token: string,
      proxyTo: string,
      headers: Record<string, string> = {}
    ) =>
      proxy(nsid, {
        method: 'POST',
        token,
        body: '{}',
        headers: {
          'content-type': 'application/json',
          'atproto-proxy': proxyTo,
          ...headers
        }
      })

    it('sends a report and a label appeal to the labeler, at the address its DID document gives', async () => {
      const { did, token } = await signIn('proxy-labeler')
      const labeler = plcDid('labelerreports')
      answerByUrl({
        [plcDataUrl(labeler)]: plcData(labeler, {
          atproto_labeler: {
            type: 'AtprotoLabeler',
            endpoint: 'https://labeler.example'
          }
        })
      })

      for (const nsid of [REPORT, APPEAL]) {
        const res = await send(nsid, token, `${labeler}#atproto_labeler`, {
          'x-atproto-device-id': 'device-1',
          'x-atproto-session-id': 'session-1',
          'x-bsky-topics': 'tech'
        })
        expect(res.status).toBe(200)
      }

      const sent = xrpcCalls()
      expect(sent.map(({ url }) => url)).toEqual([
        `https://labeler.example/xrpc/${REPORT}`,
        `https://labeler.example/xrpc/${APPEAL}`
      ])
      for (const [index, lxm] of [REPORT, APPEAL].entries()) {
        const options = sent[index]
        // The app's own headers stay with Bluesky's services.
        expect(Object.keys(options.headers as object).sort()).toEqual([
          'Authorization',
          'content-type'
        ])
        // The app chose this service: it may answer less, and less slowly,
        // than Bluesky's own.
        expect(options).toMatchObject({
          method: 'POST',
          maxRedirects: 0,
          allowCrossHostRedirects: false,
          maxBodyBytes: OUTSIDE_SERVICE_MAX_BODY_BYTES,
          timeoutInMilliseconds: OUTSIDE_SERVICE_TIMEOUT_MS,
          outsideResolver: true
        })
        const payload = serviceToken(options)
        expect(payload).toMatchObject({ iss: did, aud: labeler, lxm })
        expect(payload.exp - payload.iat).toBe(60)
      }
      // One lookup serves both calls, and the directory is not a host the app
      // chose.
      const lookups = fetchCalls().filter(
        ({ url }) => url === plcDataUrl(labeler)
      )
      expect(lookups).toHaveLength(1)
      expect(lookups[0]).not.toHaveProperty('outsideResolver')
    })

    it('reads a did:web service’s address from its own DID document', async () => {
      const { token } = await signIn('proxy-labeler-web')
      const labeler = 'did:web:labeler-web.example'
      answerByUrl({
        'https://labeler-web.example/.well-known/did.json': answer({
          id: labeler,
          service: [
            {
              id: '#atproto_pds',
              type: 'AtprotoPersonalDataServer',
              serviceEndpoint: 'https://pds.labeler-web.example'
            },
            {
              id: '#atproto_labeler',
              type: 'AtprotoLabeler',
              serviceEndpoint: 'https://mod.labeler-web.example'
            }
          ]
        })
      })

      const res = await send(REPORT, token, `${labeler}#atproto_labeler`)
      expect(res.status).toBe(200)
      const [lookup, forwarded] = fetchCalls()
      expect(lookup).toMatchObject({
        url: 'https://labeler-web.example/.well-known/did.json',
        method: 'GET',
        maxRedirects: 0,
        allowCrossHostRedirects: false,
        maxBodyBytes: PLC_DIRECTORY_MAX_BODY_BYTES,
        timeoutInMilliseconds: OUTSIDE_SERVICE_TIMEOUT_MS,
        outsideResolver: true
      })
      expect(lookup.headers).not.toHaveProperty('Authorization')
      expect(forwarded.url).toBe(
        `https://mod.labeler-web.example/xrpc/${REPORT}`
      )
    })

    it('sends feed feedback to the feed generator', async () => {
      const { did, token } = await signIn('proxy-feedgen')
      const feedgen = 'did:web:feeds.example'
      answerByUrl({
        'https://feeds.example/.well-known/did.json': answer({
          id: feedgen,
          service: [
            {
              id: `${feedgen}#bsky_fg`,
              type: 'BskyFeedGenerator',
              serviceEndpoint: 'https://feeds.example'
            }
          ]
        })
      })

      const res = await send(FEEDBACK, token, `${feedgen}#bsky_fg`, {
        'x-atproto-session-id': 'session-1'
      })
      expect(res.status).toBe(200)
      const [forwarded] = xrpcCalls()
      expect(forwarded.url).toBe(`https://feeds.example/xrpc/${FEEDBACK}`)
      expect(forwarded.headers).not.toHaveProperty('x-atproto-session-id')
      expect(serviceToken(forwarded)).toMatchObject({
        iss: did,
        aud: feedgen,
        lxm: FEEDBACK
      })
    })

    it('reads a report and an actioned subject from the labeler that handled it', async () => {
      const { did, token } = await signIn('proxy-labeler-reads')
      const labeler = plcDid('labelerreads')
      answerByUrl({
        [plcDataUrl(labeler)]: plcData(labeler, {
          atproto_labeler: {
            type: 'AtprotoLabeler',
            endpoint: 'https://reads.example'
          }
        })
      })

      const reads = [
        ['tools.ozone.inbox.getReport', '?id=7'],
        ['tools.ozone.inbox.getActionedSubject', '?subject=did%3Aplc%3Aabc']
      ] as const
      for (const [nsid, query] of reads) {
        const res = await proxy(nsid, {
          token,
          query,
          headers: {
            'atproto-proxy': `${labeler}#atproto_labeler`,
            'x-atproto-session-id': 'session-1'
          }
        })
        expect([nsid, res.status]).toEqual([nsid, 200])
      }

      const sent = xrpcCalls()
      expect(sent.map(({ url }) => url)).toEqual(
        reads.map(
          ([nsid, query]) => `https://reads.example/xrpc/${nsid}${query}`
        )
      )
      for (const [index, [lxm]] of reads.entries()) {
        expect(sent[index].method).toBe('GET')
        expect(sent[index].headers).not.toHaveProperty('x-atproto-session-id')
        expect(serviceToken(sent[index])).toMatchObject({
          iss: did,
          aud: labeler,
          lxm
        })
      }
    })

    it('refuses any other method, service id or kind of DID before any lookup', async () => {
      const { token } = await signIn('proxy-outside-refused')
      const labeler = plcDid('labelerrefused')
      const cases: Array<[string, 'GET' | 'POST', string]> = [
        ['app.bsky.feed.getTimeline', 'GET', `${labeler}#atproto_labeler`],
        ['tools.ozone.inbox.listReports', 'GET', `${labeler}#atproto_labeler`],
        // A procedure is a POST and a query a GET, to an outside service too.
        [REPORT, 'GET', `${labeler}#atproto_labeler`],
        [APPEAL, 'GET', `${labeler}#atproto_labeler`],
        [FEEDBACK, 'GET', 'did:web:feeds-refused.example#bsky_fg'],
        ['tools.ozone.inbox.getReport', 'POST', `${labeler}#atproto_labeler`],
        [
          'tools.ozone.inbox.getActionedSubject',
          'POST',
          `${labeler}#atproto_labeler`
        ],
        [REPORT, 'POST', `${labeler}#bsky_fg`],
        [REPORT, 'POST', `${labeler}#bsky_appview`],
        [REPORT, 'POST', `${labeler}#`],
        [REPORT, 'POST', `${labeler}#atproto_labeler#x`],
        [REPORT, 'POST', labeler],
        // Not a did:plc the directory issues: 24 characters of a-z and 2-7.
        [REPORT, 'POST', 'did:plc:abc#atproto_labeler'],
        [REPORT, 'POST', 'did:plc:A1#atproto_labeler'],
        [FEEDBACK, 'POST', `${labeler}#atproto_labeler`],
        [
          FEEDBACK,
          'POST',
          'did:key:zQ3shokFTS3brHcDQrn82RUDfCZESWL1ZdCEJwekUDPQiYBme#bsky_fg'
        ],
        [REPORT, 'POST', 'did:web:labeler.example:path#atproto_labeler'],
        [REPORT, 'POST', 'did:web:labeler.example%3A8443#atproto_labeler'],
        [REPORT, 'POST', 'did:web:localhost#atproto_labeler'],
        [REPORT, 'POST', 'did:web:10.0.0.1#atproto_labeler'],
        [
          REPORT,
          'POST',
          `${labeler}#atproto_labeler, ${labeler}#atproto_labeler`
        ],
        [REPORT, 'POST', 'not-a-did#atproto_labeler']
      ]
      for (const [nsid, method, proxyTo] of cases) {
        const res = await proxy(nsid, {
          method,
          token,
          headers: { 'atproto-proxy': proxyTo },
          ...(method === 'POST' ? { body: '{}' } : {})
        })
        expect([nsid, proxyTo, res.status]).toEqual([nsid, proxyTo, 400])
        expect((await res.json()).error).toBe('InvalidRequest')
      }
      expect(safeRemoteFetch).not.toHaveBeenCalled()
    })

    it('refuses a service whose address cannot be read or used, and sends it nothing', async () => {
      const { token } = await signIn('proxy-outside-unusable')
      const plcCase = (
        name: string,
        lookup: SafeRemoteFetchResult | Error
      ): [string, Record<string, SafeRemoteFetchResult | Error>] => {
        const did = plcDid(name)
        return [did, { [plcDataUrl(did)]: lookup }]
      }
      const withEndpoint = (name: string, endpoint: string) => {
        const did = plcDid(name)
        return plcCase(
          name,
          plcData(did, {
            atproto_labeler: { type: 'AtprotoLabeler', endpoint }
          })
        )
      }
      const webCase = (
        host: string,
        lookup: SafeRemoteFetchResult | Error
      ): [string, Record<string, SafeRemoteFetchResult | Error>] => [
        `did:web:${host}`,
        { [`https://${host}/.well-known/did.json`]: lookup }
      ]

      const cases = [
        plcCase('unknownlabeler', answer('not found', { statusCode: 404 })),
        plcCase('brokenlabeler', answer('<html>')),
        plcCase('unreachableplc', new Error('connect ETIMEDOUT')),
        plcCase(
          'nolabelerservice',
          plcData(plcDid('nolabelerservice'), {
            atproto_pds: {
              type: 'AtprotoPersonalDataServer',
              endpoint: 'https://pds.example'
            }
          })
        ),
        withEndpoint('plainhttplabeler', 'http://labeler.example'),
        withEndpoint('credentiallabeler', 'https://user:pass@labeler.example'),
        withEndpoint('pathlabeler', 'https://labeler.example/api'),
        withEndpoint('querylabeler', 'https://labeler.example/?a=1'),
        withEndpoint('portlabeler', 'https://labeler.example:8443'),
        withEndpoint('addresslabeler', 'https://203.0.113.7'),
        withEndpoint('onelabellabeler', 'https://labeler'),
        withEndpoint('notaurllabeler', 'labeler.example'),
        webCase(
          'gone.example',
          answer(
            {
              id: 'did:web:gone.example',
              service: [
                {
                  id: '#atproto_labeler',
                  type: 'AtprotoLabeler',
                  serviceEndpoint: 'https://labeler.example'
                }
              ]
            },
            { statusCode: 404 }
          )
        ),
        webCase(
          'mismatch.example',
          answer({
            id: 'did:web:someone-else.example',
            service: [
              {
                id: '#atproto_labeler',
                type: 'AtprotoLabeler',
                serviceEndpoint: 'https://labeler.example'
              }
            ]
          })
        ),
        webCase('notjson.example', answer('<html>')),
        webCase(
          'noservices.example',
          answer({ id: 'did:web:noservices.example' })
        ),
        webCase('private.example', unsafeUrlError())
      ]

      for (const [did, answers] of cases) {
        vi.mocked(safeRemoteFetch).mockReset()
        answerByUrl(answers)
        const res = await send(REPORT, token, `${did}#atproto_labeler`)
        expect([did, res.status]).toEqual([did, 400])
        expect((await res.json()).error).toBe('InvalidRequest')
        expect(xrpcCalls()).toEqual([])
      }
    })

    it('answers 400 when this server will not call the service’s address, and 502 when it cannot be reached', async () => {
      const { token } = await signIn('proxy-outside-unsafe')
      const info = vi.spyOn(logger, 'info')
      const warn = vi.spyOn(logger, 'warn')
      for (const [name, failure, status, error] of [
        ['privateaddresslabeler', unsafeUrlError(), 400, 'InvalidRequest'],
        [
          'downlabeler',
          Object.assign(new Error('connect ECONNREFUSED'), {
            code: 'ECONNREFUSED'
          }),
          502,
          'UpstreamFailure'
        ]
      ] as const) {
        const did = plcDid(name)
        const origin = `https://${name}.example`
        vi.mocked(safeRemoteFetch).mockReset()
        answerByUrl({
          [plcDataUrl(did)]: plcData(did, {
            atproto_labeler: { type: 'AtprotoLabeler', endpoint: origin }
          }),
          [`${origin}/xrpc/${REPORT}`]: failure
        })
        const res = await send(REPORT, token, `${did}#atproto_labeler`)
        expect([name, res.status]).toEqual([name, status])
        expect((await res.json()).error).toBe(error)
        expect(info).toHaveBeenLastCalledWith(
          expect.objectContaining({ nsid: REPORT, origin })
        )
      }
      // A service the app chose failing is no warning: any account can cause it.
      expect(warn).not.toHaveBeenCalled()
    })

    it('takes a smaller body for an outside service', async () => {
      const { token } = await signIn('proxy-outside-body')
      const feedgen = 'did:web:body.example'
      answerByUrl({
        'https://body.example/.well-known/did.json': answer({
          id: feedgen,
          service: [
            {
              id: '#bsky_fg',
              type: 'BskyFeedGenerator',
              serviceEndpoint: 'https://body.example'
            }
          ]
        })
      })
      const sendBody = (bytes: number) =>
        proxy(FEEDBACK, {
          method: 'POST',
          token,
          body: 'x'.repeat(bytes),
          headers: { 'atproto-proxy': `${feedgen}#bsky_fg` }
        })

      expect((await sendBody(OUTSIDE_SERVICE_MAX_BODY_BYTES)).status).toBe(200)
      const over = await sendBody(OUTSIDE_SERVICE_MAX_BODY_BYTES + 1)
      expect(over.status).toBe(413)
      const refusal = (await over.json()) as { error: string; message: string }
      expect(refusal.error).toBe('PayloadTooLarge')
      expect(refusal.message).toContain(String(OUTSIDE_SERVICE_MAX_BODY_BYTES))
      expect(xrpcCalls()).toHaveLength(1)
    })

    it('does not let an outside service ask the app to refresh its session', async () => {
      const { token } = await signIn('proxy-outside-refresh')
      const labeler = plcDid('labelerrefresh')
      const origin = 'https://refresh.example'
      const answered = (result: SafeRemoteFetchResult) => {
        vi.mocked(safeRemoteFetch).mockReset()
        answerByUrl({
          [plcDataUrl(labeler)]: plcData(labeler, {
            atproto_labeler: { type: 'AtprotoLabeler', endpoint: origin }
          }),
          [`${origin}/xrpc/${REPORT}`]: result
        })
        return send(REPORT, token, `${labeler}#atproto_labeler`)
      }

      // The answers the official client refreshes its session on, and a 400
      // this server cannot read: a client drops a leading byte order mark
      // before it reads the body as JSON.
      for (const result of [
        answer({ error: 'AuthenticationRequired' }, { statusCode: 401 }),
        answer('', { statusCode: 401, headers: {} }),
        answer({ error: 'ExpiredToken' }, { statusCode: 400 }),
        answer('\uFEFF{"error":"ExpiredToken"}', { statusCode: 400 }),
        answer('<html>Bad Request</html>', { statusCode: 400 }),
        answer('', { statusCode: 400 })
      ]) {
        const res = await answered(result)
        expect(res.status).toBe(502)
        expect((await res.json()).error).toBe('UpstreamFailure')
      }

      // Any other refusal is the labeler's own answer.
      const refusal = { error: 'InvalidRequest', message: 'reason too long' }
      const refused = await answered(answer(refusal, { statusCode: 400 }))
      expect(refused.status).toBe(400)
      expect(await refused.json()).toEqual(refusal)
      const forbidden = await answered(
        answer({ error: 'Forbidden' }, { statusCode: 403 })
      )
      expect(forbidden.status).toBe(403)
      // So is a 400 whose JSON names no error, and any other status, JSON
      // or not.
      expect((await answered(answer([], { statusCode: 400 }))).status).toBe(400)
      const html = { 'content-type': 'text/html' }
      const missing = await answered(
        answer('<html>Not Found</html>', { statusCode: 404, headers: html })
      )
      expect(missing.status).toBe(404)

      // A body that is not JSON comes back as a download a browser will not
      // render, whatever type the service gave it.
      const page = await answered(
        answer('<script>alert(1)</script>', { headers: html })
      )
      expect(page.status).toBe(200)
      expect(page.headers.get('content-type')).toBe('application/octet-stream')
      expect(page.headers.get('content-security-policy')).toContain(
        "default-src 'none'"
      )
      expect(page.headers.get('x-content-type-options')).toBe('nosniff')

      // JSON is that exact type, in any case: a near miss is a download, and
      // so is a body that comes with no type at all.
      for (const [type, expected] of [
        ['application/jsonp', 'application/octet-stream'],
        ['application/json-seq', 'application/octet-stream'],
        ['Application/JSON; charset=utf-8', 'Application/JSON; charset=utf-8']
      ] as const) {
        const typed = await answered(
          answer('{"ok":true}', { headers: { 'content-type': type } })
        )
        expect([type, typed.headers.get('content-type')]).toEqual([
          type,
          expected
        ])
      }
      const untyped = await answered(answer('{"ok":true}', { headers: {} }))
      expect(untyped.headers.get('content-type')).toBe(
        'application/octet-stream'
      )
      expect(untyped.headers.get('content-security-policy')).toContain(
        "default-src 'none'"
      )

      // Its answer carries no rev or labeler header: those are for Bluesky's
      // own services to set.
      const withHeaders = await answered(
        answer(
          { ok: true },
          {
            headers: {
              'content-type': 'application/json',
              'content-language': 'en',
              'atproto-repo-rev': '3kabc',
              'atproto-content-labelers': 'did:plc:x'
            }
          }
        )
      )
      expect(withHeaders.status).toBe(200)
      expect(withHeaders.headers.get('content-type')).toBe('application/json')
      for (const name of [
        'content-language',
        'atproto-repo-rev',
        'atproto-content-labelers'
      ]) {
        expect([name, withHeaders.headers.get(name)]).toEqual([name, null])
      }

      // One of Bluesky's own services is passed on as it answered.
      vi.mocked(safeRemoteFetch).mockReset()
      vi.mocked(safeRemoteFetch).mockResolvedValue(
        answer({ error: 'ExpiredToken' }, { statusCode: 400 })
      )
      const own = await proxy('app.bsky.actor.getProfile', {
        token,
        query: '?actor=bob.test'
      })
      expect(own.status).toBe(400)
      expect((await own.json()).error).toBe('ExpiredToken')
    })

    it('remembers an address for the account that looked it up, and no other', async () => {
      const first = await signIn('proxy-outside-own-a')
      const second = await signIn('proxy-outside-own-b')
      const labeler = plcDid('labelerperaccount')
      answerByUrl({
        [plcDataUrl(labeler)]: plcData(labeler, {
          atproto_labeler: {
            type: 'AtprotoLabeler',
            endpoint: 'https://per-account.example'
          }
        })
      })
      const lookups = () =>
        fetchCalls().filter(({ url }) => url === plcDataUrl(labeler))

      await send(REPORT, first.token, `${labeler}#atproto_labeler`)
      await send(REPORT, first.token, `${labeler}#atproto_labeler`)
      expect(lookups()).toHaveLength(1)

      // Neither the answer nor its timing tells one account which services
      // another has used.
      const other = await send(
        REPORT,
        second.token,
        `${labeler}#atproto_labeler`
      )
      expect(other.status).toBe(200)
      expect(lookups()).toHaveLength(2)
    })

    it('spends a small budget on address lookups and answers 429 once it is gone', async () => {
      const { did, token } = await signIn('proxy-outside-budget')
      const consume = vi.spyOn(database, 'consumeRateLimit')
      const known = 'did:web:budget-known.example'
      vi.mocked(safeRemoteFetch).mockImplementation(async ({ url }) =>
        url === 'https://budget-known.example/.well-known/did.json'
          ? answer({
              id: known,
              service: [
                {
                  id: '#atproto_labeler',
                  type: 'AtprotoLabeler',
                  serviceEndpoint: 'https://budget-known.example'
                }
              ]
            })
          : url.endsWith('/.well-known/did.json')
            ? answer('not found', { statusCode: 404 })
            : answer({ ok: true })
      )

      expect(
        (await send(REPORT, token, `${known}#atproto_labeler`)).status
      ).toBe(200)
      for (let index = 1; index < PDS_OUTSIDE_LOOKUP_RATE_LIMIT; index += 1) {
        const res = await send(
          REPORT,
          token,
          `did:web:budget-${index}.example#atproto_labeler`
        )
        expect([index, res.status]).toEqual([index, 400])
      }
      const lookups = () =>
        fetchCalls().filter(({ url }) => url.endsWith('/.well-known/did.json'))
      expect(lookups()).toHaveLength(PDS_OUTSIDE_LOOKUP_RATE_LIMIT)

      const over = await send(
        REPORT,
        token,
        'did:web:budget-over.example#atproto_labeler'
      )
      expect(over.status).toBe(429)
      expect((await over.json()).error).toBe('RateLimitExceeded')
      expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0)
      expect(lookups()).toHaveLength(PDS_OUTSIDE_LOOKUP_RATE_LIMIT)

      // An address already remembered costs no lookup.
      expect(
        (await send(REPORT, token, `${known}#atproto_labeler`)).status
      ).toBe(200)

      const spent = consume.mock.calls
        .map(([params]) => params)
        .filter(({ key }) => key.includes('pds-outside-lookup:'))
      expect(spent).toHaveLength(PDS_OUTSIDE_LOOKUP_RATE_LIMIT + 1)
      for (const params of spent) {
        expect(params).toMatchObject({
          limit: PDS_OUTSIDE_LOOKUP_RATE_LIMIT,
          windowMs: PDS_PROXY_RATE_LIMIT_WINDOW_MS
        })
        // The key is a digest, never the DID itself.
        expect(params.key).not.toContain(did)
      }
    })

    it('reports the lookup bucket’s RateLimit headers when it is tighter than the proxy bucket', async () => {
      const { token } = await signIn('proxy-outside-headers')
      const labeler = plcDid('labelerheaders')
      answerByUrl({
        [plcDataUrl(labeler)]: plcData(labeler, {
          atproto_labeler: {
            type: 'AtprotoLabeler',
            endpoint: 'https://labeler-headers.example'
          }
        })
      })
      vi.spyOn(database, 'consumeRateLimit').mockImplementation(
        async ({ key, limit, windowMs }) => ({
          allowed: true,
          retryAfterSeconds: 0,
          limit,
          remaining: key.includes('pds-outside-lookup:') ? 7 : limit - 1,
          resetAt: 123,
          durationSeconds: (windowMs ?? 0) / 1000
        })
      )
      const res = await send(REPORT, token, `${labeler}#atproto_labeler`)
      expect(res.status).toBe(200)
      expect(res.headers.get('RateLimit-Limit')).toBe(
        String(PDS_OUTSIDE_LOOKUP_RATE_LIMIT)
      )
      expect(res.headers.get('RateLimit-Remaining')).toBe('7')
    })

    it('still reports the lookup bucket when the proxy throws after the lookup was spent', async () => {
      const { token } = await signIn('proxy-outside-throw')
      const labeler = plcDid('labelerthrow')
      answerByUrl({
        [plcDataUrl(labeler)]: plcData(labeler, {
          atproto_labeler: {
            type: 'AtprotoLabeler',
            endpoint: 'https://labeler-throw.example'
          }
        })
      })
      vi.spyOn(database, 'consumeRateLimit').mockImplementation(
        async ({ key, limit, windowMs }) => ({
          allowed: true,
          retryAfterSeconds: 0,
          limit,
          remaining: key.includes('pds-outside-lookup:') ? 7 : limit - 1,
          resetAt: 123,
          durationSeconds: (windowMs ?? 0) / 1000
        })
      )
      // The address lookup is spent, then loading the repo key fails.
      vi.spyOn(database, 'getPdsRepoSigningKey').mockRejectedValueOnce(
        new Error('db unavailable')
      )
      const res = await send(REPORT, token, `${labeler}#atproto_labeler`)
      expect(res.status).toBe(500)
      expect((await res.json()).error).toBe('InternalServerError')
      expect(res.headers.get('RateLimit-Limit')).toBe(
        String(PDS_OUTSIDE_LOOKUP_RATE_LIMIT)
      )
      expect(res.headers.get('RateLimit-Remaining')).toBe('7')
    })

    it('reports the proxy bucket again for a second request to the same labeler', async () => {
      const { token } = await signIn('proxy-outside-cached')
      const labeler = plcDid('labelercached')
      answerByUrl({
        [plcDataUrl(labeler)]: plcData(labeler, {
          atproto_labeler: {
            type: 'AtprotoLabeler',
            endpoint: 'https://labeler-cached.example'
          }
        })
      })
      vi.spyOn(database, 'consumeRateLimit').mockImplementation(
        async ({ key, limit, windowMs }) => ({
          allowed: true,
          retryAfterSeconds: 0,
          limit,
          remaining: key.includes('pds-outside-lookup:') ? 7 : limit - 1,
          resetAt: 123,
          durationSeconds: (windowMs ?? 0) / 1000
        })
      )
      const first = await send(REPORT, token, `${labeler}#atproto_labeler`)
      expect(first.status).toBe(200)
      expect(first.headers.get('RateLimit-Limit')).toBe(
        String(PDS_OUTSIDE_LOOKUP_RATE_LIMIT)
      )

      // The address is remembered now, so no lookup is spent and the proxy
      // bucket is the one reported.
      const second = await send(REPORT, token, `${labeler}#atproto_labeler`)
      expect(second.status).toBe(200)
      expect(second.headers.get('RateLimit-Limit')).toBe(
        String(PDS_PROXY_RATE_LIMIT)
      )
      expect(second.headers.get('RateLimit-Remaining')).toBe(
        String(PDS_PROXY_RATE_LIMIT - 1)
      )
      const lookups = fetchCalls().filter(
        ({ url }) => url === plcDataUrl(labeler)
      )
      expect(lookups).toHaveLength(1)
    })

    it('does not look a service that could not be found up again straight away', async () => {
      const { token } = await signIn('proxy-outside-negative')
      const labeler = plcDid('missinglabeler')
      answerByUrl({
        [plcDataUrl(labeler)]: answer('not found', { statusCode: 404 })
      })
      expect(
        (await send(REPORT, token, `${labeler}#atproto_labeler`)).status
      ).toBe(400)
      expect(safeRemoteFetch).toHaveBeenCalledTimes(1)

      expect(
        (await send(REPORT, token, `${labeler}#atproto_labeler`)).status
      ).toBe(400)
      expect(safeRemoteFetch).toHaveBeenCalledTimes(1)
    })
  })

  it('needs a live access token', async () => {
    const missing = await proxy('app.bsky.actor.getProfile', {})
    expect(missing.status).toBe(401)
    expect((await missing.json()).error).toBe('AuthenticationRequired')
    const garbage = await proxy('app.bsky.actor.getProfile', {
      token: 'not-a-token'
    })
    expect(garbage.status).toBe(400)
    expect((await garbage.json()).error).toBe('InvalidToken')
    expect(safeRemoteFetch).not.toHaveBeenCalled()
  })

  it('rate limits per account before any upstream call', async () => {
    const { did, token } = await signIn('proxy-rate-limit')
    const consume = vi
      .spyOn(database, 'consumeRateLimit')
      .mockResolvedValueOnce({
        allowed: false,
        retryAfterSeconds: 42,
        limit: 0,
        remaining: 0,
        resetAt: 0,
        durationSeconds: 0
      })
    const res = await proxy('app.bsky.actor.getProfile', { token })
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe('42')
    expect(safeRemoteFetch).not.toHaveBeenCalled()
    expect(consume).toHaveBeenCalledWith(
      expect.objectContaining({
        key: expect.stringContaining('pds-proxy:'),
        limit: PDS_PROXY_RATE_LIMIT,
        windowMs: PDS_PROXY_RATE_LIMIT_WINDOW_MS
      })
    )
    // The key is a digest, never the DID itself.
    expect(consume.mock.calls[0][0].key).not.toContain(did)
  })

  it('spends the account’s budget before reading the body', async () => {
    const { token } = await signIn('proxy-limit-first')
    vi.spyOn(database, 'consumeRateLimit').mockResolvedValueOnce({
      allowed: false,
      retryAfterSeconds: 9,
      limit: 0,
      remaining: 0,
      resetAt: 0,
      durationSeconds: 0
    })
    const res = await proxy('app.bsky.feed.sendInteractions', {
      method: 'POST',
      token,
      body: 'x'.repeat(PDS_PROXY_MAX_REQUEST_BYTES + 1)
    })
    expect(res.status).toBe(429)
    expect(safeRemoteFetch).not.toHaveBeenCalled()
  })

  it('carries the limiter’s RateLimit headers on success and on the 429', async () => {
    const { token } = await signIn('proxy-rate-headers')
    vi.mocked(safeRemoteFetch).mockResolvedValueOnce(answer({ ok: true }))
    const ok = await proxy('app.bsky.feed.getTimeline', { token })
    expect(ok.status).toBe(200)
    expect(ok.headers.get('RateLimit-Limit')).toBe(String(PDS_PROXY_RATE_LIMIT))
    expect(ok.headers.get('RateLimit-Remaining')).toBe(
      String(PDS_PROXY_RATE_LIMIT - 1)
    )
    expect(ok.headers.get('RateLimit-Policy')).toBe(
      `${PDS_PROXY_RATE_LIMIT};w=300`
    )

    vi.spyOn(database, 'consumeRateLimit').mockResolvedValueOnce({
      allowed: false,
      retryAfterSeconds: 12,
      limit: PDS_PROXY_RATE_LIMIT,
      remaining: -1,
      resetAt: 123,
      durationSeconds: 300
    })
    const limited = await proxy('app.bsky.feed.getTimeline', { token })
    expect(limited.status).toBe(429)
    expect(limited.headers.get('Retry-After')).toBe('12')
    expect(limited.headers.get('RateLimit-Limit')).toBe(
      String(PDS_PROXY_RATE_LIMIT)
    )
    expect(limited.headers.get('RateLimit-Remaining')).toBe('0')
    expect(limited.headers.get('RateLimit-Reset')).toBe('123')
    expect(limited.headers.get('RateLimit-Policy')).toBe(
      `${PDS_PROXY_RATE_LIMIT};w=300`
    )
  })

  it('passes back a 204 or 304 without a body, and answers 502 for a status a response cannot carry', async () => {
    const { token } = await signIn('proxy-null-body')
    for (const statusCode of [204, 205, 304]) {
      vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
        answer('unexpected body', { statusCode })
      )
      const res = await proxy('app.bsky.notification.updateSeen', {
        method: 'POST',
        token,
        body: '{}'
      })
      expect(res.status).toBe(statusCode)
      expect(await res.text()).toBe('')
    }
    vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
      answer('', { statusCode: 199 })
    )
    const odd = await proxy('app.bsky.actor.getProfile', { token })
    expect(odd.status).toBe(502)
    expect((await odd.json()).error).toBe('UpstreamFailure')
  })

  describe('getRecord, listRecords and describeRepo', () => {
    const foreign = 'did:plc:ewvi7nxzyoun6zhxrhs64oiz'
    const read = (nsid: string, query: string, token?: string) =>
      call(getPdsXrpcDispatchEntry('GET', nsid)!.handler!, nsid, {
        query,
        ...(token ? { token } : {})
      })

    it('sends a signed-in getRecord of another server’s repo to the AppView', async () => {
      const { token } = await signIn('proxy-repo-read')
      const res = await read(
        'com.atproto.repo.getRecord',
        `?repo=${foreign}&collection=app.bsky.feed.post&rkey=3k2a`,
        token
      )
      expect(res.status).toBe(200)
      expect(fetchCalls().map((options) => options.url)).toEqual([
        `${APPVIEW}/xrpc/com.atproto.repo.getRecord?repo=${foreign}&collection=app.bsky.feed.post&rkey=3k2a`
      ])
    })

    it('answers listRecords and describeRepo of another server’s repo locally', async () => {
      const { token } = await signIn('proxy-repo-list')
      for (const [nsid, query, error] of [
        [
          'com.atproto.repo.listRecords',
          `?repo=${foreign}&collection=app.bsky.graph.list`,
          'InvalidRequest'
        ],
        ['com.atproto.repo.describeRepo', `?repo=${foreign}`, 'RepoNotFound']
      ]) {
        const res = await read(nsid, query, token)
        expect(res.status).toBe(400)
        expect((await res.json()).error).toBe(error)
      }
      expect(safeRemoteFetch).not.toHaveBeenCalled()
    })

    it('keeps getRecord local for a repo hosted here, on this or another of the server’s domains', async () => {
      const { did, handle, token } = await signIn('proxy-repo-local')
      const other = await hosted('proxy-repo-elsewhere', OTHER_DOMAIN)
      for (const repo of [did, handle]) {
        const res = await read(
          'com.atproto.repo.getRecord',
          `?repo=${repo}&collection=app.bsky.actor.profile&rkey=self`,
          token
        )
        expect(res.status).not.toBe(502)
        expect((await res.json()).error).toBe('RecordNotFound')
      }
      for (const repo of [other.did, other.handle]) {
        const res = await read(
          'com.atproto.repo.getRecord',
          `?repo=${repo}&collection=app.bsky.actor.profile&rkey=self`,
          token
        )
        expect(res.status).toBe(400)
        expect((await res.json()).error).toBe('RepoNotFound')
      }
      expect(safeRemoteFetch).not.toHaveBeenCalled()
    })

    it('keeps the public local read without a token or while app sign-in is off', async () => {
      const { token } = await signIn('proxy-repo-switch')
      const query = `?repo=${foreign}&collection=app.bsky.feed.post&rkey=3k2a`
      const anonymous = await read('com.atproto.repo.getRecord', query)
      expect(anonymous.status).toBe(400)
      expect((await anonymous.json()).error).toBe('RepoNotFound')

      await database.updateServedDomain({
        domain: TEST_DOMAIN,
        blueskyClientSignIn: false
      })
      try {
        const res = await read('com.atproto.repo.getRecord', query, token)
        expect(res.status).toBe(400)
        expect((await res.json()).error).toBe('RepoNotFound')
      } finally {
        await database.updateServedDomain({
          domain: TEST_DOMAIN,
          blueskyClientSignIn: true
        })
      }
      expect(safeRemoteFetch).not.toHaveBeenCalled()
    })

    it('checks the token before looking the repo up, with one answer for any refused token', async () => {
      const local = await hosted('proxy-repo-oracle')
      const lookups = vi.spyOn(database, 'getPdsRepo')
      const byHandle = vi.spyOn(database, 'getPdsRepoByHandle')
      const answers = []
      for (const repo of [local.did, foreign, local.handle, 'bob.example']) {
        for (const token of ['not-a-token', 'eyJhbGciOiJIUzI1NiJ9.e30.x']) {
          const res = await read(
            'com.atproto.repo.getRecord',
            `?repo=${repo}&collection=app.bsky.feed.post&rkey=3k2a`,
            token
          )
          answers.push({ status: res.status, body: await res.json() })
        }
      }
      expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1)
      expect(answers[0]).toEqual({
        status: 401,
        body: {
          error: 'AuthenticationRequired',
          message: 'Invalid or expired access token'
        }
      })
      expect(lookups).not.toHaveBeenCalled()
      expect(byHandle).not.toHaveBeenCalled()
      expect(safeRemoteFetch).not.toHaveBeenCalled()
    })

    it('takes the authenticated path for a DPoP token', async () => {
      const res = await call(
        getPdsXrpcDispatchEntry('GET', 'com.atproto.repo.getRecord')!.handler!,
        'com.atproto.repo.getRecord',
        {
          query: `?repo=${foreign}&collection=app.bsky.feed.post&rkey=3k2a`,
          headers: {
            authorization: 'DPoP not-a-token',
            dpop: 'not-a-proof'
          }
        }
      )
      expect(res.status).toBe(401)
      expect(res.headers.get('WWW-Authenticate')).toContain(
        'error="invalid_token"'
      )
      expect(safeRemoteFetch).not.toHaveBeenCalled()
    })

    it('spends the account’s budget before looking the repo up', async () => {
      const { token } = await signIn('proxy-repo-limit')
      vi.spyOn(database, 'consumeRateLimit').mockResolvedValueOnce({
        allowed: false,
        retryAfterSeconds: 5,
        limit: 0,
        remaining: 0,
        resetAt: 0,
        durationSeconds: 0
      })
      const lookups = vi.spyOn(database, 'getPdsRepo')
      const res = await read(
        'com.atproto.repo.getRecord',
        `?repo=${foreign}&collection=app.bsky.feed.post&rkey=3k2a`,
        token
      )
      expect(res.status).toBe(429)
      expect(lookups).not.toHaveBeenCalledWith({ did: foreign })
      expect(safeRemoteFetch).not.toHaveBeenCalled()
    })
  })

  describe('read-after-write patching', () => {
    it('patches a configured AppView answer with an older atproto-repo-rev and sets Atproto-Upstream-Lag', async () => {
      const { did, handle, token } = await signIn('proxy-raw-timeline')
      const base = await createPdsRecord(database, {
        did,
        collection: 'app.bsky.feed.like',
        record: {
          $type: 'app.bsky.feed.like',
          subject: {
            uri: 'at://did:plc:baselineaaaaaaaaaaaaaaaa/app.bsky.feed.post/0',
            cid: 'bafybaseline'
          },
          createdAt: '2026-11-01T00:00:00.000Z'
        }
      })
      const olderRev = base.commit!.rev

      const newPost = await createPdsRecord(database, {
        did,
        collection: 'app.bsky.feed.post',
        record: {
          $type: 'app.bsky.feed.post',
          text: 'Just posted from PDS',
          createdAt: '2026-12-01T11:30:00.000Z'
        }
      })

      const appViewBody = JSON.stringify({
        feed: [
          {
            post: {
              uri: 'at://did:plc:otheraaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/1',
              cid: 'bafyexisting',
              author: {
                did: 'did:plc:otheraaaaaaaaaaaaaaaaaaa',
                handle: 'other.bsky.social'
              },
              record: { $type: 'app.bsky.feed.post', text: 'Earlier post' },
              indexedAt: '2026-11-30T10:00:00.000Z'
            }
          }
        ]
      })

      vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
        answer(appViewBody, {
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'atproto-repo-rev': olderRev
          }
        })
      )

      const res = await proxy('app.bsky.feed.getTimeline', { token })
      expect(res.status).toBe(200)
      expect(res.headers.get('atproto-upstream-lag')).toMatch(/^\d+$/)
      const body = (await res.json()) as {
        feed: Array<{ post: { uri: string; author: { handle: string } } }>
      }
      expect(body.feed.map((item) => item.post.uri)).toEqual([
        newPost.uri,
        'at://did:plc:otheraaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/1'
      ])
      expect(body.feed[0].post.author.handle).toBe(handle)
    })

    it('passes through AppView answers unchanged without atproto-repo-rev or with no newer writes', async () => {
      const { did, token } = await signIn('proxy-raw-passthrough')
      const newPost = await createPdsRecord(database, {
        did,
        collection: 'app.bsky.feed.post',
        record: {
          $type: 'app.bsky.feed.post',
          text: 'Indexed post',
          createdAt: '2026-12-01T11:30:00.000Z'
        }
      })

      const rawBody = '{"feed":[  ]}'
      vi.mocked(safeRemoteFetch).mockResolvedValueOnce(answer(rawBody))
      const noRev = await proxy('app.bsky.feed.getTimeline', { token })
      expect(await noRev.text()).toBe(rawBody)
      expect(noRev.headers.get('atproto-upstream-lag')).toBeNull()

      vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
        answer(rawBody, {
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'atproto-repo-rev': newPost.commit!.rev
          }
        })
      )
      const currentRev = await proxy('app.bsky.feed.getTimeline', { token })
      expect(await currentRev.text()).toBe(rawBody)
      expect(currentRev.headers.get('atproto-upstream-lag')).toBeNull()
    })

    it('never patches an outside service answer', async () => {
      const { did, token } = await signIn('proxy-raw-outside')
      const repoBefore = (await database.getPdsRepo({ did }))!
      const olderRev = repoBefore.rev!
      await createPdsRecord(database, {
        did,
        collection: 'app.bsky.feed.post',
        record: {
          $type: 'app.bsky.feed.post',
          text: 'New post',
          createdAt: '2026-12-01T11:30:00.000Z'
        }
      })

      const feedGen = plcDid('feedgenraw')
      const rawBody = '{"feed":[  ]}'
      answerByUrl({
        [plcDataUrl(feedGen)]: plcData(feedGen, {
          bsky_fg: {
            type: 'BskyFeedGenerator',
            endpoint: 'https://feed.example'
          }
        }),
        'https://feed.example/xrpc/app.bsky.feed.sendInteractions': answer(
          rawBody,
          {
            headers: {
              'content-type': 'application/json; charset=utf-8',
              'atproto-repo-rev': olderRev
            }
          }
        )
      })

      const res = await proxy('app.bsky.feed.sendInteractions', {
        method: 'POST',
        token,
        body: '{}',
        headers: {
          'content-type': 'application/json',
          'atproto-proxy': `${feedGen}#bsky_fg`
        }
      })
      expect(res.status).toBe(200)
      expect(await res.text()).toBe(rawBody)
      expect(res.headers.get('atproto-upstream-lag')).toBeNull()
    })

    it('does not patch or read records for a HEAD request', async () => {
      const { did, token } = await signIn('proxy-raw-head')
      const base = await createPdsRecord(database, {
        did,
        collection: 'app.bsky.feed.post',
        record: {
          $type: 'app.bsky.feed.post',
          text: 'Baseline post',
          createdAt: '2026-12-01T10:00:00.000Z'
        }
      })
      await createPdsRecord(database, {
        did,
        collection: 'app.bsky.feed.post',
        record: {
          $type: 'app.bsky.feed.post',
          text: 'New post',
          createdAt: '2026-12-01T11:30:00.000Z'
        }
      })

      vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
        answer(JSON.stringify({ feed: [] }), {
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'atproto-repo-rev': base.commit!.rev
          }
        })
      )

      const listSpy = vi.spyOn(database, 'listPdsRecordsSinceRev')
      const res = await proxy('app.bsky.feed.getTimeline', {
        method: 'HEAD',
        token
      })
      expect(res.status).toBe(200)
      expect(res.headers.get('atproto-upstream-lag')).toBeNull()
      expect(listSpy).not.toHaveBeenCalled()
    })

    it('skips patching when the upstream response body was truncated', async () => {
      const { did, token } = await signIn('proxy-raw-truncated')
      const base = await createPdsRecord(database, {
        did,
        collection: 'app.bsky.feed.post',
        record: {
          $type: 'app.bsky.feed.post',
          text: 'Baseline post',
          createdAt: '2026-12-01T10:00:00.000Z'
        }
      })
      await createPdsRecord(database, {
        did,
        collection: 'app.bsky.feed.post',
        record: {
          $type: 'app.bsky.feed.post',
          text: 'New post',
          createdAt: '2026-12-01T11:30:00.000Z'
        }
      })

      vi.mocked(safeRemoteFetch).mockResolvedValueOnce({
        ...answer('{"feed":[{"text":"SECRET_TRUNCATED_BODY', {
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'atproto-repo-rev': base.commit!.rev
          }
        }),
        bodyTruncated: true
      })

      const listSpy = vi.spyOn(database, 'listPdsRecordsSinceRev')
      const res = await proxy('app.bsky.feed.getTimeline', { token })
      expect(res.status).toBe(200)
      expect(res.headers.get('atproto-upstream-lag')).toBeNull()
      expect(listSpy).not.toHaveBeenCalled()
    })

    it('never patches when forwardPdsXrpc is called with outside: true even when patchResponse is provided', async () => {
      const rawBody = '{"feed":[  ]}'
      vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
        answer(rawBody, {
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'atproto-repo-rev': 'rev-1'
          }
        })
      )
      const patchResponse = vi.fn(async () => ({
        body: '{"feed":["patched"]}',
        lag: 5
      }))

      const res = await forwardPdsXrpc({
        req: new NextRequest(
          `https://pds.${TEST_DOMAIN}/xrpc/app.bsky.feed.getTimeline`
        ),
        origin: 'https://feed.example',
        nsid: 'app.bsky.feed.getTimeline',
        method: 'GET',
        search: '',
        outside: true,
        isHead: false,
        patchResponse
      })

      expect(res.status).toBe(200)
      expect(await res.text()).toBe(rawBody)
      expect(res.headers.get('atproto-upstream-lag')).toBeNull()
      expect(patchResponse).not.toHaveBeenCalled()
    })

    it('passes through non-200 answers, POST requests, and non-JSON content types byte for byte', async () => {
      const { did, token } = await signIn('proxy-raw-gates')
      const base = await createPdsRecord(database, {
        did,
        collection: 'app.bsky.feed.like',
        record: {
          $type: 'app.bsky.feed.like',
          subject: {
            uri: 'at://did:plc:baselineaaaaaaaaaaaaaaaa/app.bsky.feed.post/0',
            cid: 'bafybaseline'
          },
          createdAt: '2026-11-01T00:00:00.000Z'
        }
      })
      await createPdsRecord(database, {
        did,
        collection: 'app.bsky.feed.post',
        record: {
          $type: 'app.bsky.feed.post',
          text: 'New post',
          createdAt: '2026-12-01T11:30:00.000Z'
        }
      })

      const errBody = '{"error":"InternalServerError","message":"Unavailable"}'
      vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
        answer(errBody, {
          statusCode: 500,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'atproto-repo-rev': base.commit!.rev
          }
        })
      )
      const non200 = await proxy('app.bsky.feed.getTimeline', { token })
      // The reference's pipethrough answers an upstream 500 as 502.
      expect(non200.status).toBe(502)
      expect(await non200.text()).toBe(errBody)
      expect(non200.headers.get('atproto-upstream-lag')).toBeNull()

      const rawBody = '{"feed":[  ]}'
      vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
        answer(rawBody, {
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'atproto-repo-rev': base.commit!.rev
          }
        })
      )
      const postRes = await proxy('app.bsky.feed.getTimeline', {
        method: 'POST',
        token,
        body: '{}'
      })
      expect(postRes.status).toBe(200)
      expect(await postRes.text()).toBe(rawBody)
      expect(postRes.headers.get('atproto-upstream-lag')).toBeNull()

      vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
        answer(rawBody, {
          headers: {
            'content-type': 'text/plain; charset=utf-8',
            'atproto-repo-rev': base.commit!.rev
          }
        })
      )
      const nonJson = await proxy('app.bsky.feed.getTimeline', { token })
      expect(nonJson.status).toBe(200)
      expect(await nonJson.text()).toBe(rawBody)
      expect(nonJson.headers.get('atproto-upstream-lag')).toBeNull()
    })

    it('forwards Retry-After and +json content types', async () => {
      const { token } = await signIn('proxy-forwarded-headers')
      const body = '{"error":"RateLimitExceeded"}'
      vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
        answer(body, {
          statusCode: 429,
          headers: {
            'content-type': 'application/vnd.api+json',
            'retry-after': '30'
          }
        })
      )
      const res = await proxy('app.bsky.feed.getTimeline', { token })
      expect(res.status).toBe(429)
      expect(res.headers.get('Retry-After')).toBe('30')
      expect(res.headers.get('Content-Type')).toBe('application/vnd.api+json')
      expect(await res.text()).toBe(body)
    })

    it('forwards Retry-After from an outside service', async () => {
      vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
        answer(
          { error: 'RateLimitExceeded' },
          {
            statusCode: 429,
            headers: { 'retry-after': '30', 'atproto-repo-rev': '3abc' }
          }
        )
      )
      const nsid = 'app.bsky.feed.getFeedSkeleton'
      const res = await forwardPdsXrpc({
        req: new NextRequest(`https://pds.${TEST_DOMAIN}/xrpc/${nsid}`),
        origin: 'https://generator.example',
        nsid,
        method: 'GET',
        search: '',
        outside: true,
        isHead: false
      })
      expect(res.status).toBe(429)
      expect(res.headers.get('Retry-After')).toBe('30')
      expect(res.headers.get('Atproto-Repo-Rev')).toBeNull()
    })

    it('returns an XRPC UpstreamFailure for an upstream 500 without an error name', async () => {
      const { token } = await signIn('proxy-unnamed-error')
      vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
        answer({ message: 'Upstream failed' }, { statusCode: 500 })
      )
      const res = await proxy('app.bsky.feed.getTimeline', { token })
      expect(res.status).toBe(502)
      expect(res.headers.get('content-type')).toContain('application/json')
      expect(res.headers.get('content-security-policy')).toBeNull()
      expect(await res.json()).toEqual({
        error: 'UpstreamFailure',
        message: 'Upstream failed'
      })
    })

    it('forwards non-content pass-back headers on a text/plain 500 answered as 502 UpstreamFailure', async () => {
      const { token } = await signIn('proxy-500-pass-back')
      const upstreamHeaders = {
        'content-type': 'text/plain',
        'content-language': 'en',
        'retry-after': '30',
        'atproto-repo-rev': '3abc',
        'atproto-content-labelers': 'did:plc:labeler'
      }
      vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
        answer('upstream down', { statusCode: 500, headers: upstreamHeaders })
      )
      const res = await proxy('app.bsky.feed.getTimeline', { token })
      expect(res.status).toBe(502)
      expect(res.headers.get('content-type')).toContain('application/json')
      expect(res.headers.get('content-type')).not.toContain('text/plain')
      expect(res.headers.get('content-security-policy')).toBeNull()
      expect(res.headers.get('content-language')).toBeNull()
      expect(res.headers.get('Retry-After')).toBe('30')
      expect(res.headers.get('atproto-repo-rev')).toBe('3abc')
      expect(res.headers.get('atproto-content-labelers')).toBe(
        'did:plc:labeler'
      )
      expect(await res.json()).toEqual({
        error: 'UpstreamFailure',
        message: 'Upstream Failure'
      })

      vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
        answer('upstream down', { statusCode: 500, headers: upstreamHeaders })
      )
      const nsid = 'app.bsky.feed.getFeedSkeleton'
      const outside = await forwardPdsXrpc({
        req: new NextRequest(`https://pds.${TEST_DOMAIN}/xrpc/${nsid}`),
        origin: 'https://generator.example',
        nsid,
        method: 'GET',
        search: '',
        outside: true,
        isHead: false
      })
      expect(outside.status).toBe(502)
      expect(outside.headers.get('content-type')).toContain('application/json')
      expect(outside.headers.get('content-security-policy')).toBeNull()
      expect(outside.headers.get('content-language')).toBeNull()
      expect(outside.headers.get('Retry-After')).toBe('30')
      expect(outside.headers.get('atproto-repo-rev')).toBeNull()
      expect(outside.headers.get('atproto-content-labelers')).toBeNull()
      expect(await outside.json()).toEqual({
        error: 'UpstreamFailure',
        message: 'Upstream Failure'
      })
    })

    it('returns 502 UpstreamFailure without sandbox CSP for a text/plain 500 with a JSON-looking body, and preserves a JSON 500 error name', async () => {
      const { token } = await signIn('proxy-500-media-type')
      vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
        answer(
          JSON.stringify({ error: 'FakeError', message: 'not really json' }),
          {
            statusCode: 500,
            headers: { 'content-type': 'text/plain; charset=utf-8' }
          }
        )
      )
      const plain = await proxy('app.bsky.feed.getTimeline', { token })
      expect(plain.status).toBe(502)
      expect(plain.headers.get('content-type')).toContain('application/json')
      expect(plain.headers.get('content-security-policy')).toBeNull()
      expect(await plain.json()).toEqual({
        error: 'UpstreamFailure',
        message: 'Upstream Failure'
      })

      vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
        answer(
          { error: 'InternalServerError', message: 'upstream crashed' },
          { statusCode: 500 }
        )
      )
      const named = await proxy('app.bsky.feed.getTimeline', { token })
      expect(named.status).toBe(502)
      expect(await named.json()).toEqual({
        error: 'InternalServerError',
        message: 'upstream crashed'
      })
    })

    it('attaches RateLimit-* headers when handleServiceProxy throws after spending the bucket', async () => {
      const { token } = await signIn('proxy-throw-after-limit')
      vi.spyOn(database, 'getPdsRepoSigningKey').mockRejectedValueOnce(
        new Error('db unavailable')
      )
      const res = await proxy('app.bsky.feed.getTimeline', { token })
      expect(res.status).toBe(500)
      expect(res.headers.get('RateLimit-Limit')).toBe('3000')
      expect(res.headers.get('RateLimit-Remaining')).toBe('2999')
      expect(res.headers.get('RateLimit-Reset')).toBeTruthy()
      expect(res.headers.get('RateLimit-Policy')).toBe('3000;w=300')
    })

    it('preserves a 503 from an upstream service', async () => {
      const { token } = await signIn('proxy-upstream-overloaded')
      const body = { error: 'ServiceUnavailable', message: 'Try again' }
      vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
        answer(body, { statusCode: 503 })
      )
      const res = await proxy('app.bsky.feed.getTimeline', { token })
      expect(res.status).toBe(503)
      expect(await res.json()).toEqual(body)
    })

    it('does not invoke patchResponse when atproto-repo-rev is absent', async () => {
      const rawBody = '{"feed":[  ]}'
      vi.mocked(safeRemoteFetch).mockResolvedValueOnce(answer(rawBody))
      const patchResponse = vi.fn(async () => ({
        body: '{"feed":["patched"]}',
        lag: 5
      }))

      const res = await forwardPdsXrpc({
        req: new NextRequest(
          `https://pds.${TEST_DOMAIN}/xrpc/app.bsky.feed.getTimeline`
        ),
        origin: 'https://api.bsky.app',
        nsid: 'app.bsky.feed.getTimeline',
        method: 'GET',
        search: '',
        outside: false,
        isHead: false,
        patchResponse
      })

      expect(res.status).toBe(200)
      expect(await res.text()).toBe(rawBody)
      expect(res.headers.get('atproto-upstream-lag')).toBeNull()
      expect(patchResponse).not.toHaveBeenCalled()
    })

    it('answers a 400 getPostThread NotFound from local records as a 200 with Atproto-Upstream-Lag', async () => {
      const { did, handle, token } = await signIn('proxy-raw-notfound')
      const base = await createPdsRecord(database, {
        did,
        collection: 'app.bsky.feed.like',
        record: {
          $type: 'app.bsky.feed.like',
          subject: {
            uri: 'at://did:plc:baselineaaaaaaaaaaaaaaaa/app.bsky.feed.post/0',
            cid: 'bafybaseline'
          },
          createdAt: '2026-11-01T00:00:00.000Z'
        }
      })
      const post = await createPdsRecord(database, {
        did,
        collection: 'app.bsky.feed.post',
        record: {
          $type: 'app.bsky.feed.post',
          text: 'Just posted',
          createdAt: '2026-12-01T11:30:00.000Z'
        }
      })

      vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
        answer(
          JSON.stringify({ error: 'NotFound', message: 'Post not found' }),
          {
            statusCode: 400,
            headers: {
              'content-type': 'application/json; charset=utf-8',
              'atproto-repo-rev': base.commit!.rev
            }
          }
        )
      )

      const res = await proxy('app.bsky.feed.getPostThread', {
        token,
        query: `?uri=${encodeURIComponent(post.uri)}`
      })
      expect(res.status).toBe(200)
      expect(res.headers.get('atproto-upstream-lag')).toMatch(/^\d+$/)
      const body = (await res.json()) as {
        thread: { post: { uri: string; author: { handle: string } } }
      }
      expect(body.thread.post.uri).toBe(post.uri)
      expect(body.thread.post.author.handle).toBe(handle)
    })

    it('passes a 400 answer for another read-after-write NSID through untouched', async () => {
      const { did, token } = await signIn('proxy-raw-400-other')
      const base = await createPdsRecord(database, {
        did,
        collection: 'app.bsky.feed.like',
        record: {
          $type: 'app.bsky.feed.like',
          subject: {
            uri: 'at://did:plc:baselineaaaaaaaaaaaaaaaa/app.bsky.feed.post/0',
            cid: 'bafybaseline'
          },
          createdAt: '2026-11-01T00:00:00.000Z'
        }
      })
      await createPdsRecord(database, {
        did,
        collection: 'app.bsky.feed.post',
        record: {
          $type: 'app.bsky.feed.post',
          text: 'New post',
          createdAt: '2026-12-01T11:30:00.000Z'
        }
      })

      const errBody = JSON.stringify({
        error: 'InvalidRequest',
        message: 'Bad'
      })
      vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
        answer(errBody, {
          statusCode: 400,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'atproto-repo-rev': base.commit!.rev
          }
        })
      )

      const res = await proxy('app.bsky.feed.getTimeline', { token })
      expect(res.status).toBe(400)
      expect(await res.text()).toBe(errBody)
      expect(res.headers.get('atproto-upstream-lag')).toBeNull()
    })
  })
})
