import { NextRequest } from 'next/server'
import crypto from 'node:crypto'

import { getPdsConfig } from '@/lib/config/blueskyPds'
import { resetTrustProxyIpHeadersConfigCacheForTests } from '@/lib/config/trustProxyIpHeaders'
import { APP_RATE_LIMIT_KEY_PREFIX } from '@/lib/database/domains/rateLimit/types'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { comparePassword } from '@/lib/services/auth/passwordHash'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { mergeHostedBlueskyOwnership } from '@/lib/stub/hostedBlueskyOwnership'
import { logger } from '@/lib/utils/logger'

import { handleGetPreferences } from './accountXrpc'
import { createAppPassword } from './appPasswords'
import type { PdsXrpcHandler } from './dispatch'
import {
  PDS_LOGIN_ACCOUNT_FAILURE_LIMIT,
  PDS_LOGIN_ANONYMOUS_IP_LIMIT,
  PDS_LOGIN_FAILURE_LIMIT,
  PDS_LOGIN_GLOBAL_LIMIT,
  PDS_LOGIN_IDENTIFIER_LIMIT,
  PDS_LOGIN_IP_LIMIT,
  PDS_LOGIN_WINDOW_MS,
  resetPdsLoginWarningForTests
} from './rateLimit'
import { handleRepoReadXrpc, handleServiceProxy } from './serviceProxy'
import {
  handleCreateSession,
  handleDeleteSession,
  handleGetSession,
  handleManageAppPasswords,
  handleRefreshSession
} from './sessionXrpc'
import { PDS_ACCESS_TOKEN_TTL_SECONDS, PDS_REFRESH_GRACE_MS } from './sessions'
import { handleCreateRecord } from './writeXrpc'

const holder = vi.hoisted(() => ({ db: null as Database | null }))
vi.mock('@/lib/database', () => ({ getDatabase: () => holder.db }))

vi.mock('@/lib/services/auth/passwordHash', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/services/auth/passwordHash')>()
  const bcrypt = (await import('bcrypt')).default
  return {
    ...actual,
    hashPassword: (password: string) => bcrypt.hash(password, 4),
    comparePassword: vi.fn(actual.comparePassword)
  }
})

const PDS_HOSTNAME = `pds.${TEST_DOMAIN}`
const OTHER_DOMAIN = 'other.test'

const setEnv = () => {
  process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
    [TEST_DOMAIN]: { enabled: true, hostname: PDS_HOSTNAME },
    [OTHER_DOMAIN]: { enabled: true, hostname: `pds.${OTHER_DOMAIN}` }
  })
  process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS = JSON.stringify([
    { kid: 'k1', secret: crypto.randomBytes(32).toString('base64') }
  ])
}

const pdsDomain = (domain = TEST_DOMAIN) => getPdsConfig()![domain]

const call = async (
  handler: PdsXrpcHandler,
  nsid: string,
  {
    method = 'POST',
    body,
    token,
    ip,
    domain,
    query = ''
  }: {
    method?: 'GET' | 'POST'
    body?: unknown
    token?: string
    ip?: string
    domain?: string
    query?: string
  } = {}
) => {
  const headers: Record<string, string> = {}
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (token) headers.authorization = `Bearer ${token}`
  if (ip) headers['x-forwarded-for'] = ip
  const res = await handler({
    req: new NextRequest(`https://${PDS_HOSTNAME}/xrpc/${nsid}${query}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    }),
    pdsDomain: pdsDomain(domain),
    nsid,
    isHead: false
  })
  return { status: res.status, body: await res.json() }
}

const createSession = (body: unknown, options: { ip?: string } = {}) =>
  call(handleCreateSession, 'com.atproto.server.createSession', {
    body,
    ...options
  })

// A refresh token's id: a replay re-signs the same token with a new `iat`.
const refreshJti = (token: unknown) =>
  JSON.parse(
    Buffer.from((token as string).split('.')[1], 'base64url').toString()
  ).jti

const INVALID = {
  status: 401,
  body: {
    error: 'AuthenticationRequired',
    message: 'Invalid identifier or password'
  }
}

describe('PDS session XRPC handlers', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  const saved = {
    pds: process.env.ACTIVITIES_BLUESKY_PDS,
    keys: process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS,
    trust: process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS
  }

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    holder.db = database
    setEnv()
    // Served domains whose hosting policy lets every member host.
    for (const domain of [TEST_DOMAIN, OTHER_DOMAIN]) {
      await database.createServedDomain({
        domain,
        status: 'on',
        blueskyHostingPolicy: 'everyone'
      })
    }
  })

  beforeEach(() => {
    vi.mocked(comparePassword).mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  afterAll(async () => {
    for (const [name, value] of [
      ['ACTIVITIES_BLUESKY_PDS', saved.pds],
      ['ACTIVITIES_BLUESKY_PDS_SESSION_KEYS', saved.keys],
      ['ACTIVITIES_TRUST_PROXY_IP_HEADERS', saved.trust]
    ] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    resetTrustProxyIpHeadersConfigCacheForTests()
    await testDb.destroy()
  })

  // A hosted account on `domain` with one app password.
  const hosted = async (
    username: string,
    {
      domain = TEST_DOMAIN,
      privileged = false,
      actorDomain
    }: { domain?: string; privileged?: boolean; actorDomain?: string } = {}
  ) => {
    actorDomain ??= domain
    await database.createAccount({
      email: `${username}@${actorDomain}`,
      username,
      passwordHash: TEST_PASSWORD_HASH,
      domain: actorDomain,
      privateKey: `priv-${username}`,
      publicKey: `pub-${username}`
    })
    const actor = (await database.getActorFromUsername({
      username,
      domain: actorDomain
    }))!
    const did = `did:plc:${username}`
    const handle = `${username}.pds.${domain}`
    await database.createPdsRepo({
      did,
      actorId: actor.id,
      domain,
      handle,
      signingKey: `v1:key-${username}`,
      signingKeyDid: `did:key:zQ3sh${username}`,
      status: 'active'
    })
    const { password } = await createAppPassword({
      database,
      did,
      name: 'Phone',
      privileged
    })
    vi.mocked(comparePassword).mockClear()
    return { actor, did, handle, password }
  }

  const signIn = async (username: string) => {
    const account = await hosted(username)
    const res = await createSession({
      identifier: account.handle,
      password: account.password
    })
    return { ...account, ...res.body } as typeof account & {
      accessJwt: string
      refreshJwt: string
    }
  }

  type Hosted = Awaited<ReturnType<typeof hosted>>
  const setAccount = ({ actor }: Hosted, values: Record<string, unknown>) =>
    testDb.db
      .updateTable('accounts')
      .set(values)
      .where('id', '=', actor.account!.id)
      .execute()

  // Each way a hosted account stops being active, and the status apps get.
  const INACTIVE: Array<{
    slug: string
    status: 'deactivated' | 'takendown'
    apply: (account: Hosted) => Promise<unknown>
  }> = [
    {
      slug: 'off',
      status: 'deactivated',
      apply: ({ did }) =>
        database.updatePdsRepoStatus({ did, status: 'deactivated' })
    },
    {
      slug: 'deleting',
      status: 'deactivated',
      apply: ({ actor }) =>
        testDb.db
          .updateTable('actors')
          .set({ deletionStatus: 'scheduled' })
          .where('id', '=', actor.id)
          .execute()
    },
    {
      slug: 'unconfirmed',
      status: 'deactivated',
      apply: (account) =>
        setAccount(account, { verificationCode: 'code', emailVerified: false })
    },
    {
      slug: 'unapproved',
      status: 'deactivated',
      apply: (account) => setAccount(account, { approvedAt: null })
    },
    {
      slug: 'suspended',
      status: 'takendown',
      apply: ({ actor }) =>
        database.setActorSuspended({ actorId: actor.id, suspended: true })
    },
    {
      slug: 'disabled',
      status: 'takendown',
      apply: ({ actor }) =>
        database.setAccountDisabled({
          accountId: actor.account!.id,
          disabled: true
        })
    }
  ]

  // An account signed in while active, then made inactive.
  const signInThenApply = async (
    kind: (typeof INACTIVE)[number],
    prefix: string
  ) => {
    const account = await signIn(`${prefix}-${kind.slug}`)
    await kind.apply(account)
    return account
  }

  describe('createSession', () => {
    it('signs in with a handle or the DID and answers what the app reads', async () => {
      const { actor, did, handle, password } = await hosted('xrpc-ok')

      const byHandle = await createSession({ identifier: handle, password })
      expect(byHandle.status).toBe(200)
      expect(byHandle.body).toMatchObject({
        did,
        handle,
        active: true,
        accessJwt: expect.any(String),
        refreshJwt: expect.any(String),
        didDoc: {
          id: did,
          alsoKnownAs: [`at://${handle}`],
          service: [
            expect.objectContaining({
              serviceEndpoint: `https://${PDS_HOSTNAME}`
            })
          ]
        }
      })
      expect(byHandle.body.email).toBe(actor.account!.email)
      expect(byHandle.body.emailConfirmed).toBe(true)

      // A DID, an @-handle in another case, and the password's display form
      // in capitals all name the same account.
      for (const identifier of [did, `@${handle.toUpperCase()}`]) {
        const res = await createSession({
          identifier,
          password: password.toUpperCase()
        })
        expect(res.status).toBe(200)
        expect(res.body.did).toBe(did)
      }
    })

    it('answers the same for a wrong password, an unknown handle and another domain’s DID, with one bcrypt each', async () => {
      const { handle, password } = await hosted('xrpc-same')
      const other = await hosted('xrpc-elsewhere', { domain: OTHER_DOMAIN })
      const wrong = 'aaaa-bbbb-cccc-dddd'

      for (const body of [
        { identifier: handle, password: wrong },
        { identifier: `nobody.pds.${TEST_DOMAIN}`, password },
        { identifier: other.did, password: other.password },
        { identifier: other.handle, password: other.password }
      ]) {
        vi.mocked(comparePassword).mockClear()
        expect(await createSession(body)).toEqual(INVALID)
        expect(comparePassword).toHaveBeenCalledTimes(1)
      }
    })

    it('refuses a body without an identifier or password', async () => {
      const res = await createSession({ identifier: 'x' })
      expect(res.status).toBe(400)
      expect(res.body.error).toBe('InvalidRequest')
    })

    it('refuses a body over the cap before parsing it', async () => {
      const res = await createSession({
        identifier: 'x',
        password: 'x'.repeat(64 * 1024)
      })
      expect(res.status).toBe(413)
      expect(res.body.error).toBe('PayloadTooLarge')
    })

    it('stops an identifier after repeated failures, before any bcrypt', async () => {
      const { handle, password } = await hosted('xrpc-failures')
      for (let i = 0; i < PDS_LOGIN_FAILURE_LIMIT; i += 1) {
        expect(
          await createSession({
            identifier: handle,
            password: 'aaaa-bbbb-cccc-dddd'
          })
        ).toEqual(INVALID)
      }
      vi.mocked(comparePassword).mockClear()
      const res = await createSession({ identifier: handle, password })
      expect(res.status).toBe(429)
      expect(res.body.error).toBe('RateLimitExceeded')
      expect(comparePassword).not.toHaveBeenCalled()
    })

    it('caps attempts per identifier and per client IP, before any bcrypt', async () => {
      const { handle, password } = await hosted('xrpc-attempts')
      // Malformed passwords never reach bcrypt, so they only count attempts.
      for (let i = 0; i < PDS_LOGIN_IDENTIFIER_LIMIT; i += 1) {
        await createSession({ identifier: handle, password: 'short' })
      }
      vi.mocked(comparePassword).mockClear()
      const capped = await createSession({ identifier: handle, password })
      expect(capped.status).toBe(429)
      expect(comparePassword).not.toHaveBeenCalled()

      process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS = 'true'
      resetTrustProxyIpHeadersConfigCacheForTests()
      try {
        for (let i = 0; i < PDS_LOGIN_IP_LIMIT; i += 1) {
          await createSession(
            { identifier: `guess${i}.pds.${TEST_DOMAIN}`, password: 'short' },
            { ip: '203.0.113.7' }
          )
        }
        const fresh = await hosted('xrpc-ip')
        vi.mocked(comparePassword).mockClear()
        const res = await createSession(
          { identifier: fresh.handle, password: fresh.password },
          { ip: '203.0.113.7' }
        )
        expect(res.status).toBe(429)
        expect(comparePassword).not.toHaveBeenCalled()
        // Another address is not affected.
        const elsewhere = await createSession(
          { identifier: fresh.handle, password: fresh.password },
          { ip: '198.51.100.9' }
        )
        expect(elsewhere.status).toBe(200)
      } finally {
        delete process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS
        resetTrustProxyIpHeadersConfigCacheForTests()
      }
    })

    it('emits RateLimit-* headers only for caller-keyed buckets and keeps Retry-After on 429', async () => {
      const { handle, password } = await hosted('xrpc-rl-headers')
      const rawCreateSession = (body: unknown, ip?: string) =>
        handleCreateSession({
          req: new NextRequest(
            `https://${PDS_HOSTNAME}/xrpc/com.atproto.server.createSession`,
            {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                ...(ip ? { 'x-forwarded-for': ip } : {})
              },
              body: JSON.stringify(body)
            }
          ),
          pdsDomain: pdsDomain(),
          nsid: 'com.atproto.server.createSession',
          isHead: false
        })

      // Without a trusted client IP, a 401 must not leak the account-wide
      // pds-login-id bucket or shared anonymous bucket in RateLimit-* headers.
      const anon401 = await rawCreateSession({
        identifier: handle,
        password: 'aaaa-bbbb-cccc-dddd'
      })
      expect(anon401.status).toBe(401)
      for (const name of [
        'RateLimit-Limit',
        'RateLimit-Remaining',
        'RateLimit-Reset',
        'RateLimit-Policy'
      ]) {
        expect(anon401.headers.get(name)).toBeNull()
      }

      // A 429 from an unscoped/shared bucket still carries Retry-After and no RateLimit-*.
      for (let i = 1; i < PDS_LOGIN_FAILURE_LIMIT; i += 1) {
        await rawCreateSession({
          identifier: handle,
          password: 'aaaa-bbbb-cccc-dddd'
        })
      }
      const anon429 = await rawCreateSession({ identifier: handle, password })
      expect(anon429.status).toBe(429)
      expect(Number(anon429.headers.get('Retry-After'))).toBeGreaterThanOrEqual(
        1
      )
      expect(anon429.headers.get('RateLimit-Limit')).toBeNull()
      expect(anon429.headers.get('RateLimit-Remaining')).toBeNull()

      // With a trusted client IP, createSession reports the caller's own bucket.
      process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS = 'true'
      resetTrustProxyIpHeadersConfigCacheForTests()
      try {
        const trusted = await rawCreateSession(
          { identifier: handle, password: 'aaaa-bbbb-cccc-dddd' },
          '203.0.113.55'
        )
        expect(trusted.status).toBe(401)
        expect(trusted.headers.get('RateLimit-Limit')).toBe(
          String(PDS_LOGIN_IP_LIMIT)
        )
        expect(trusted.headers.get('RateLimit-Remaining')).toBe(
          String(PDS_LOGIN_IP_LIMIT - 1)
        )
        expect(Number(trusted.headers.get('RateLimit-Reset'))).toBeGreaterThan(
          0
        )
        expect(trusted.headers.get('RateLimit-Policy')).toBe(
          `${PDS_LOGIN_IP_LIMIT};w=300`
        )
      } finally {
        delete process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS
        resetTrustProxyIpHeadersConfigCacheForTests()
      }
    })

    it('counts a foreign-domain DID’s failures against the identifier, never its account', async () => {
      const other = await hosted('xrpc-foreign-did', { domain: OTHER_DOMAIN })
      for (let i = 0; i < PDS_LOGIN_FAILURE_LIMIT; i += 1) {
        expect(
          await createSession({
            identifier: other.did,
            password: other.password
          })
        ).toEqual(INVALID)
      }
      // Each answer above was a failure, so the identifier is now locked.
      const res = await createSession({
        identifier: other.did,
        password: other.password
      })
      expect(res.status).toBe(429)
    })

    it('shares one failure budget between an account’s handle and DID', async () => {
      const { did, handle, password } = await hosted('xrpc-shared-budget')
      for (let i = 0; i < PDS_LOGIN_FAILURE_LIMIT; i += 1) {
        await createSession({
          identifier: i % 2 ? did : `@${handle.toUpperCase()}`,
          password: 'short'
        })
      }
      expect((await createSession({ identifier: did, password })).status).toBe(
        429
      )
      expect(
        (await createSession({ identifier: handle, password })).status
      ).toBe(429)
    })

    describe('with a trusted client IP', () => {
      beforeEach(() => {
        process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS = 'true'
        resetTrustProxyIpHeadersConfigCacheForTests()
      })
      afterEach(() => {
        delete process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS
        resetTrustProxyIpHeadersConfigCacheForTests()
      })

      it('lets one address lock only itself out, until failures from every address reach the ceiling', async () => {
        const { handle, password } = await hosted('xrpc-lockout')
        const fail = (ip: string) =>
          createSession({ identifier: handle, password: 'short' }, { ip })

        for (let i = 0; i < PDS_LOGIN_FAILURE_LIMIT; i += 1) {
          await fail('203.0.113.10')
        }
        expect(
          (
            await createSession(
              { identifier: handle, password },
              { ip: '203.0.113.10' }
            )
          ).status
        ).toBe(429)
        // The member, elsewhere, still signs in.
        expect(
          (
            await createSession(
              { identifier: handle, password },
              { ip: '198.51.100.1' }
            )
          ).status
        ).toBe(200)

        // Spread guessing: ten failures from each of many addresses.
        const addresses =
          PDS_LOGIN_ACCOUNT_FAILURE_LIMIT / PDS_LOGIN_FAILURE_LIMIT
        for (let a = 1; a < addresses; a += 1) {
          for (let i = 0; i < PDS_LOGIN_FAILURE_LIMIT; i += 1) {
            await fail(`192.0.2.${a}`)
          }
        }
        expect(
          (
            await createSession(
              { identifier: handle, password },
              { ip: '198.51.100.2' }
            )
          ).status
        ).toBe(429)
      })

      it('spends the domain’s bcrypt budget only on attempts that will hash', async () => {
        const globalKey = `${APP_RATE_LIMIT_KEY_PREFIX}pds-login-global:${TEST_DOMAIN}`
        const spent = async () =>
          !(await database.checkRateLimit({ key: globalKey, limit: 1 })).allowed
        await database.deleteRateLimits({ keyPrefix: globalKey })
        const { handle, password } = await hosted('xrpc-budget')

        // Malformed passwords and bodies never hash.
        await createSession({ identifier: handle, password: 'short' })
        await createSession({ identifier: handle })
        expect(await spent()).toBe(false)

        // Nor does an attempt the per-IP limit refuses.
        for (let i = 0; i < PDS_LOGIN_IP_LIMIT; i += 1) {
          await createSession({}, { ip: '203.0.113.150' })
        }
        expect(
          (
            await createSession(
              { identifier: handle, password },
              { ip: '203.0.113.150' }
            )
          ).status
        ).toBe(429)
        // Nor one the per-account limit refuses.
        for (let i = 0; i < PDS_LOGIN_FAILURE_LIMIT; i += 1) {
          await createSession(
            { identifier: handle, password: 'short' },
            { ip: '203.0.113.151' }
          )
        }
        expect(
          (
            await createSession(
              { identifier: handle, password },
              { ip: '203.0.113.151' }
            )
          ).status
        ).toBe(429)
        expect(await spent()).toBe(false)

        // A well-formed password that passed both does.
        expect(
          (
            await createSession(
              { identifier: handle, password },
              { ip: '203.0.113.152' }
            )
          ).status
        ).toBe(200)
        expect(await spent()).toBe(true)
        await database.deleteRateLimits({ keyPrefix: globalKey })
      })

      it('caps bcrypts per domain in one global bucket, per-IP key or not', async () => {
        const { handle, password } = await hosted('xrpc-global')
        for (let i = 0; i < PDS_LOGIN_GLOBAL_LIMIT; i += 1) {
          await database.consumeRateLimit({
            key: `${APP_RATE_LIMIT_KEY_PREFIX}pds-login-global:${TEST_DOMAIN}`,
            keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
            limit: PDS_LOGIN_GLOBAL_LIMIT,
            windowMs: PDS_LOGIN_WINDOW_MS
          })
        }
        try {
          const res = await createSession(
            { identifier: handle, password },
            { ip: '198.51.100.77' }
          )
          expect(res.status).toBe(429)
          // Another domain has its own bucket.
          const other = await hosted('xrpc-global-other', {
            domain: OTHER_DOMAIN
          })
          const elsewhere = await call(
            handleCreateSession,
            'com.atproto.server.createSession',
            {
              body: { identifier: other.handle, password: other.password },
              ip: '198.51.100.77',
              domain: OTHER_DOMAIN
            }
          )
          expect(elsewhere.status).toBe(200)
        } finally {
          await database.deleteRateLimits({
            keyPrefix: `${APP_RATE_LIMIT_KEY_PREFIX}pds-login-global:`
          })
        }
      })

      it('counts the client IP before reading the body', async () => {
        for (let i = 0; i < PDS_LOGIN_IP_LIMIT; i += 1) {
          await createSession({}, { ip: '203.0.113.99' })
        }
        const res = await createSession({}, { ip: '203.0.113.99' })
        expect(res.status).toBe(429)
      })
    })

    it('shares one bucket per domain between clients without a trusted IP', async () => {
      const { handle, password } = await hosted('xrpc-anonymous')
      const other = await hosted('xrpc-anonymous-other', {
        domain: OTHER_DOMAIN
      })
      for (let i = 0; i < PDS_LOGIN_ANONYMOUS_IP_LIMIT; i += 1) {
        await database.consumeRateLimit({
          key: `${APP_RATE_LIMIT_KEY_PREFIX}pds-login-ip:anonymous:${TEST_DOMAIN}`,
          keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
          limit: PDS_LOGIN_ANONYMOUS_IP_LIMIT,
          windowMs: PDS_LOGIN_WINDOW_MS
        })
      }
      try {
        expect(
          (await createSession({ identifier: handle, password })).status
        ).toBe(429)
        const elsewhere = await call(
          handleCreateSession,
          'com.atproto.server.createSession',
          {
            body: { identifier: other.handle, password: other.password },
            domain: OTHER_DOMAIN
          }
        )
        expect(elsewhere.status).toBe(200)
      } finally {
        await database.deleteRateLimits({
          keyPrefix: `${APP_RATE_LIMIT_KEY_PREFIX}pds-login-ip:anonymous:`
        })
      }
    })

    it('warns once when sign-in has no trusted client IP', async () => {
      resetPdsLoginWarningForTests()
      const warn = vi.spyOn(logger, 'warn')
      try {
        await createSession({ identifier: 'a.pds.test', password: 'short' })
        await createSession({ identifier: 'b.pds.test', password: 'short' })
        expect(
          warn.mock.calls.filter(([entry]) =>
            String((entry as { message?: string }).message).includes(
              'no trusted client IP'
            )
          )
        ).toHaveLength(1)
      } finally {
        warn.mockRestore()
      }
    })

    it('signs an inactive account in only after a correct password, with active false and its status', async () => {
      for (const kind of INACTIVE) {
        const account = await hosted(`xrpc-inactive-${kind.slug}`)
        await kind.apply(account)
        expect(
          await createSession({
            identifier: account.handle,
            password: 'aaaa-bbbb-cccc-dddd'
          })
        ).toEqual(INVALID)
        const res = await createSession({
          identifier: account.handle,
          password: account.password,
          allowTakendown: true
        })
        expect({ kind: kind.slug, status: res.status }).toEqual({
          kind: kind.slug,
          status: 200
        })
        expect(res.body).toMatchObject({
          did: account.did,
          accessJwt: expect.any(String),
          refreshJwt: expect.any(String),
          active: false,
          status: kind.status
        })
      }
    })

    it('refuses a taken-down account without allowTakendown', async () => {
      for (const kind of INACTIVE.filter((k) => k.status === 'takendown')) {
        const account = await hosted(`xrpc-no-allow-${kind.slug}`)
        await kind.apply(account)
        for (const allowTakendown of [undefined, false]) {
          expect(
            await createSession({
              identifier: account.handle,
              password: account.password,
              allowTakendown
            })
          ).toEqual({
            status: 401,
            body: {
              error: 'AccountTakedown',
              message: 'Account has been taken down'
            }
          })
        }
      }
    })

    it('answers an unconfirmed account’s email as unconfirmed, at sign-in and in getSession', async () => {
      const account = await hosted('xrpc-unconfirmed-email')
      await setAccount(account, {
        verificationCode: 'code',
        emailVerified: false
      })
      const res = await createSession({
        identifier: account.handle,
        password: account.password
      })
      expect(res.body).toMatchObject({
        email: account.actor.account!.email,
        emailConfirmed: false,
        active: false,
        status: 'deactivated'
      })
      const get = await call(
        handleGetSession,
        'com.atproto.server.getSession',
        { method: 'GET', token: res.body.accessJwt as string }
      )
      expect(get.body).toMatchObject({
        email: account.actor.account!.email,
        emailConfirmed: false
      })
    })

    it('answers an active account with active true and no status', async () => {
      const { handle, password } = await hosted('xrpc-active-status')
      const res = await createSession({ identifier: handle, password })
      expect(res.body.active).toBe(true)
      expect(res.body).not.toHaveProperty('status')
    })

    it('refuses a correct password for a profile renamed off the repo’s domain', async () => {
      const { handle, password } = await hosted('xrpc-renamed', {
        actorDomain: 'elsewhere.test'
      })
      const res = await createSession({ identifier: handle, password })
      expect(res.status).toBe(401)
      expect(res.body.error).toBe('AccountDeactivated')
    })

    it('refuses a correct password once the hosting policy no longer allows the profile', async () => {
      const { handle, password } = await hosted('xrpc-policy')
      await database.updateServedDomain({
        domain: TEST_DOMAIN,
        blueskyHostingPolicy: 'nobody'
      })
      try {
        expect(
          await createSession({
            identifier: handle,
            password: 'aaaa-bbbb-cccc-dddd'
          })
        ).toEqual(INVALID)
        const res = await createSession({ identifier: handle, password })
        expect(res.status).toBe(401)
        expect(res.body.error).toBe('AccountDeactivated')
      } finally {
        await database.updateServedDomain({
          domain: TEST_DOMAIN,
          blueskyHostingPolicy: 'everyone'
        })
      }
    })
  })

  // The new ownership shape: the Bluesky actor of the DID owns the repo (its
  // domain is bsky.app), so the merged profile is the one the hosting checks
  // read.
  describe('createSession for a merged account', () => {
    const merged = async (username: string) => {
      const account = await hosted(username)
      await mergeHostedBlueskyOwnership(database, testDb.db, {
        apActorId: account.actor.id,
        did: account.did
      })
      return account
    }

    it('signs in while the profile may host on the repo’s domain', async () => {
      const { actor, did, handle, password } = await merged('xrpc-merged-ok')
      const res = await createSession({ identifier: handle, password })
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({
        did,
        email: actor.account!.email,
        emailConfirmed: true
      })
    })

    it('refuses once the profile is renamed off the repo’s domain', async () => {
      const { actor, handle, password } = await merged('xrpc-merged-renamed')
      await testDb.db
        .updateTable('actors')
        .set({ domain: 'elsewhere.test' })
        .where('id', '=', actor.id)
        .execute()
      const res = await createSession({ identifier: handle, password })
      expect(res.status).toBe(401)
      expect(res.body.error).toBe('AccountDeactivated')
    })

    it('refuses once the hosting policy no longer allows the profile', async () => {
      const { handle, password } = await merged('xrpc-merged-policy')
      await database.updateServedDomain({
        domain: TEST_DOMAIN,
        blueskyHostingPolicy: 'nobody'
      })
      try {
        const res = await createSession({ identifier: handle, password })
        expect(res.status).toBe(401)
        expect(res.body.error).toBe('AccountDeactivated')
      } finally {
        await database.updateServedDomain({
          domain: TEST_DOMAIN,
          blueskyHostingPolicy: 'everyone'
        })
      }
    })

    it('refuses once the profile is suspended', async () => {
      const { actor, handle, password } = await merged('xrpc-merged-suspended')
      await database.setActorSuspended({ actorId: actor.id, suspended: true })
      const res = await createSession({ identifier: handle, password })
      expect(res.status).toBe(401)
      expect(res.body.error).toBe('AccountTakedown')
    })
  })

  describe('getSession', () => {
    it('answers who the access token signs in as', async () => {
      const { actor, did, handle, accessJwt } = await signIn('xrpc-get')
      const res = await call(
        handleGetSession,
        'com.atproto.server.getSession',
        {
          method: 'GET',
          token: accessJwt
        }
      )
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({
        did,
        handle,
        email: actor.account!.email,
        emailConfirmed: true,
        active: true
      })
      expect(res.body).not.toHaveProperty('accessJwt')
    })

    it('answers an active account with active true and no status', async () => {
      const { accessJwt } = await signIn('xrpc-get-active')
      const res = await call(
        handleGetSession,
        'com.atproto.server.getSession',
        { method: 'GET', token: accessJwt }
      )
      expect(res.body.active).toBe(true)
      expect(res.body).not.toHaveProperty('status')
    })

    it.each(INACTIVE)(
      'answers a $slug account with active false and $status',
      async (kind) => {
        const { did, accessJwt } = await signInThenApply(kind, 'xrpc-get')
        const res = await call(
          handleGetSession,
          'com.atproto.server.getSession',
          { method: 'GET', token: accessJwt }
        )
        expect(res.status).toBe(200)
        expect(res.body).toMatchObject({
          did,
          active: false,
          status: kind.status
        })
      }
    )

    it('needs a bearer token and refuses a bad, expired or refresh token', async () => {
      const { accessJwt, refreshJwt } = await signIn('xrpc-get-bad')
      const get = (token?: string) =>
        call(handleGetSession, 'com.atproto.server.getSession', {
          method: 'GET',
          token
        })

      expect((await get()).status).toBe(401)
      expect((await get()).body.error).toBe('AuthenticationRequired')
      expect((await get(`${accessJwt}x`)).body.error).toBe('InvalidToken')
      expect((await get(refreshJwt)).body.error).toBe('InvalidToken')

      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.now() + (PDS_ACCESS_TOKEN_TTL_SECONDS + 60) * 1000)
      const expired = await get(accessJwt)
      expect(expired).toEqual({
        status: 400,
        body: { error: 'ExpiredToken', message: 'Token has expired' }
      })
    })

    it('refuses a token from another PDS domain', async () => {
      const { accessJwt } = await signIn('xrpc-get-domain')
      const res = await call(
        handleGetSession,
        'com.atproto.server.getSession',
        {
          method: 'GET',
          token: accessJwt,
          domain: OTHER_DOMAIN
        }
      )
      expect(res.status).toBe(400)
      expect(res.body.error).toBe('InvalidToken')
    })
  })

  describe('refreshSession', () => {
    const refresh = (token: string) =>
      call(handleRefreshSession, 'com.atproto.server.refreshSession', {
        token
      })

    it('rotates the refresh token and answers the session shape', async () => {
      const { actor, did, handle, refreshJwt } = await signIn('xrpc-refresh')
      const res = await refresh(refreshJwt)
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({
        did,
        handle,
        email: actor.account!.email,
        emailConfirmed: true,
        active: true
      })
      expect(res.body.refreshJwt).not.toBe(refreshJwt)
    })

    it('answers an active account with active true and no status', async () => {
      const { refreshJwt } = await signIn('xrpc-refresh-active')
      const res = await refresh(refreshJwt)
      expect(res.body.active).toBe(true)
      expect(res.body).not.toHaveProperty('status')
    })

    it.each(INACTIVE.filter((kind) => kind.status === 'deactivated'))(
      'issues a new pair for a $slug account with active false and $status',
      async (kind) => {
        const { did, refreshJwt } = await signInThenApply(kind, 'xrpc-refresh')
        const res = await refresh(refreshJwt)
        expect(res.status).toBe(200)
        expect(res.body).toMatchObject({
          did,
          accessJwt: expect.any(String),
          active: false,
          status: kind.status
        })
        expect(res.body.refreshJwt).not.toBe(refreshJwt)
      }
    )

    // The official app drops a session whose refresh is refused, so a
    // taken-down account's session refreshes to a status-only pair instead.
    it.each(INACTIVE.filter((kind) => kind.status === 'takendown'))(
      'downgrades a $slug account to a status-only pair with active false and $status',
      async (kind) => {
        const { did, refreshJwt } = await signInThenApply(kind, 'xrpc-refresh')
        const res = await refresh(refreshJwt)
        expect(res.status).toBe(200)
        expect(res.body).toMatchObject({
          did,
          active: false,
          status: kind.status
        })
        const accessJwt = res.body.accessJwt as string
        const getPreferences = await call(
          handleGetPreferences,
          'app.bsky.actor.getPreferences',
          { method: 'GET', token: accessJwt }
        )
        expect(getPreferences).toMatchObject({
          status: 401,
          body: { error: 'AccountTakedown' }
        })
        const get = await call(
          handleGetSession,
          'com.atproto.server.getSession',
          { method: 'GET', token: accessJwt }
        )
        expect(get.body).toMatchObject({ active: false, status: kind.status })
      }
    )

    it('answers a deactivated account’s replaced token within the grace with its status', async () => {
      const kind = INACTIVE.find((each) => each.slug === 'off')!
      const { refreshJwt } = await signInThenApply(kind, 'xrpc-replay-grace')
      const first = await refresh(refreshJwt)
      const replay = await refresh(refreshJwt)
      expect(replay.status).toBe(200)
      expect(replay.body).toMatchObject({
        active: false,
        status: 'deactivated'
      })
      expect(refreshJti(replay.body.refreshJwt)).toBe(
        refreshJti(first.body.refreshJwt)
      )
    })

    it('answers the replaced token within the grace and ExpiredToken after it, keeping the session', async () => {
      const { refreshJwt } = await signIn('xrpc-replay')
      vi.useFakeTimers({ toFake: ['Date'] })
      const rotatedAt = Date.now()
      const first = await refresh(refreshJwt)
      expect(first.status).toBe(200)

      const raced = await refresh(refreshJwt)
      expect(raced.status).toBe(200)
      expect(refreshJti(raced.body.refreshJwt)).toBe(
        refreshJti(first.body.refreshJwt)
      )

      vi.setSystemTime(rotatedAt + PDS_REFRESH_GRACE_MS - 1000)
      const lateGrace = await refresh(refreshJwt)
      expect(lateGrace.status).toBe(200)

      vi.setSystemTime(rotatedAt + PDS_REFRESH_GRACE_MS + 1000)
      const replay = await refresh(refreshJwt)
      expect(replay.status).toBe(400)
      expect(replay.body.error).toBe('ExpiredToken')
      // The session goes on: its tokens still work.
      const get = await call(
        handleGetSession,
        'com.atproto.server.getSession',
        { method: 'GET', token: lateGrace.body.accessJwt }
      )
      expect(get.status).toBe(200)
      expect((await refresh(first.body.refreshJwt)).status).toBe(200)
    })

    it('refuses an access token in place of a refresh token', async () => {
      const { accessJwt } = await signIn('xrpc-refresh-access')
      expect((await refresh(accessJwt)).body.error).toBe('InvalidToken')
    })
  })

  // Only the session methods read an inactive account's status: every other
  // method refuses its token as before.
  describe('other methods from an inactive account’s session', () => {
    const otherMethods = (did: string) =>
      [
        [handleGetPreferences, 'app.bsky.actor.getPreferences', 'GET'],
        [handleServiceProxy, 'app.bsky.feed.getTimeline', 'GET'],
        [
          handleCreateRecord,
          'com.atproto.repo.createRecord',
          'POST',
          {
            repo: did,
            collection: 'app.bsky.feed.post',
            record: { text: 'hi', createdAt: new Date().toISOString() }
          }
        ]
      ] as const
    // getRecord checks a bearer token only while the domain lets apps sign
    // in; without it, it is the public read.
    const getRecord = async (did: string, token: string) => {
      await database.updateServedDomain({
        domain: TEST_DOMAIN,
        blueskyClientSignIn: true
      })
      try {
        return await call(handleRepoReadXrpc, 'com.atproto.repo.getRecord', {
          method: 'GET',
          token,
          query: `?repo=${did}&collection=app.bsky.actor.profile&rkey=self`
        })
      } finally {
        await database.updateServedDomain({
          domain: TEST_DOMAIN,
          blueskyClientSignIn: null
        })
      }
    }
    const expectRefused = async (
      did: string,
      token: string,
      expected: { status: number; error: string }
    ) => {
      for (const [handler, nsid, method, payload] of otherMethods(did)) {
        const res = await call(handler, nsid, { method, token, body: payload })
        expect({ nsid, status: res.status, error: res.body.error }).toEqual({
          nsid,
          ...expected
        })
      }
    }

    it.each(INACTIVE)(
      'refuses a $slug account’s token with the account error',
      async (kind) => {
        const { did, accessJwt } = await signInThenApply(kind, 'xrpc-other')
        await expectRefused(did, accessJwt, {
          status: 401,
          error:
            kind.status === 'takendown'
              ? 'AccountTakedown'
              : 'AccountDeactivated'
        })
      }
    )

    it.each(INACTIVE.filter((kind) => kind.status === 'deactivated'))(
      'refuses a token signed in while $slug with AccountDeactivated',
      async (kind) => {
        const account = await hosted(`xrpc-other-in-${kind.slug}`)
        await kind.apply(account)
        const { body } = await createSession({
          identifier: account.handle,
          password: account.password
        })
        await expectRefused(account.did, body.accessJwt as string, {
          status: 401,
          error: 'AccountDeactivated'
        })
      }
    )

    // As on Bluesky's PDS: a taken-down sign-in reads its own status and signs
    // out, and its tokens reach nothing else: AccountTakedown while taken down
    // (getRecord's one AuthenticationRequired), ExpiredToken once it is not.
    it.each(INACTIVE.filter((kind) => kind.status === 'takendown'))(
      'gives a $slug sign-in a session that only reads its status and signs out',
      async (kind) => {
        const account = await hosted(`xrpc-other-in-${kind.slug}`)
        await kind.apply(account)
        const { body } = await createSession({
          identifier: account.handle,
          password: account.password,
          allowTakendown: true
        })
        const accessJwt = body.accessJwt as string
        const refreshJwt = body.refreshJwt as string
        await expectRefused(account.did, accessJwt, {
          status: 401,
          error: 'AccountTakedown'
        })
        expect(await getRecord(account.did, accessJwt)).toMatchObject({
          status: 401,
          body: { error: 'AuthenticationRequired' }
        })
        const refreshed = await call(
          handleRefreshSession,
          'com.atproto.server.refreshSession',
          { token: refreshJwt }
        )
        expect(refreshed.status).toBe(200)
        expect(refreshed.body).toMatchObject({
          active: false,
          status: 'takendown'
        })
        await expectRefused(account.did, refreshed.body.accessJwt as string, {
          status: 401,
          error: 'AccountTakedown'
        })
        // Its replaced token within the grace: the same status-only pair.
        const replay = await call(
          handleRefreshSession,
          'com.atproto.server.refreshSession',
          { token: refreshJwt }
        )
        expect(replay.body).toMatchObject({
          active: false,
          status: 'takendown'
        })
        expect(refreshJti(replay.body.refreshJwt)).toBe(
          refreshJti(refreshed.body.refreshJwt)
        )
        const get = await call(
          handleGetSession,
          'com.atproto.server.getSession',
          { method: 'GET', token: accessJwt }
        )
        expect(get.status).toBe(200)
        expect(get.body).toMatchObject({ active: false, status: 'takendown' })
        const signOut = await call(
          handleDeleteSession,
          'com.atproto.server.deleteSession',
          { token: refreshJwt }
        )
        expect(signOut.status).toBe(200)
        const after = await call(
          handleGetSession,
          'com.atproto.server.getSession',
          { method: 'GET', token: accessJwt }
        )
        expect(after.body.error).toBe('InvalidToken')
      }
    )

    it('expires a status-only token everywhere once the block is lifted, so the app signs in again', async () => {
      const account = await hosted('xrpc-other-lifted')
      await database.setActorSuspended({
        actorId: account.actor.id,
        suspended: true
      })
      const { body } = await createSession({
        identifier: account.handle,
        password: account.password,
        allowTakendown: true
      })
      await database.setActorSuspended({
        actorId: account.actor.id,
        suspended: false
      })
      const accessJwt = body.accessJwt as string
      const expired = { status: 400, error: 'ExpiredToken' }
      await expectRefused(account.did, accessJwt, expired)
      for (const res of [
        await call(handleGetSession, 'com.atproto.server.getSession', {
          method: 'GET',
          token: accessJwt
        }),
        await getRecord(account.did, accessJwt)
      ]) {
        expect({ status: res.status, error: res.body.error }).toEqual(expired)
      }
      // The app refreshes on ExpiredToken, is refused, and signs in again.
      const refreshed = await call(
        handleRefreshSession,
        'com.atproto.server.refreshSession',
        { token: body.refreshJwt as string }
      )
      expect(refreshed).toMatchObject({
        status: 400,
        body: { error: 'InvalidToken' }
      })
    })
  })

  describe('deleteSession', () => {
    it('signs the session out so neither token works again', async () => {
      const { accessJwt, refreshJwt } = await signIn('xrpc-delete')
      const res = await call(
        handleDeleteSession,
        'com.atproto.server.deleteSession',
        { token: refreshJwt }
      )
      expect(res.status).toBe(200)
      const get = await call(
        handleGetSession,
        'com.atproto.server.getSession',
        { method: 'GET', token: accessJwt }
      )
      expect(get.body.error).toBe('InvalidToken')
      const again = await call(
        handleDeleteSession,
        'com.atproto.server.deleteSession',
        { token: refreshJwt }
      )
      expect(again.body.error).toBe('InvalidToken')
    })

    it('needs the refresh token, not the access token', async () => {
      const { accessJwt } = await signIn('xrpc-delete-access')
      const res = await call(
        handleDeleteSession,
        'com.atproto.server.deleteSession',
        { token: accessJwt }
      )
      expect(res.body.error).toBe('InvalidToken')
    })
  })

  it.each([
    'com.atproto.server.listAppPasswords',
    'com.atproto.server.revokeAppPassword',
    'com.atproto.server.createAppPassword'
  ])('refuses %s: app passwords are managed on the website', async (nsid) => {
    const { accessJwt } = await signIn(`xrpc-manage-${nsid.split('.').pop()}`)
    const res = await call(handleManageAppPasswords, nsid, {
      token: accessJwt
    })
    expect(res).toEqual({
      status: 403,
      body: {
        error: 'Forbidden',
        message: `Manage app passwords in Settings › Other networks on ${TEST_DOMAIN}.`
      }
    })
  })
})
