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
import {
  handleCreateSession,
  handleDeleteSession,
  handleGetSession,
  handleManageAppPasswords,
  handleRefreshSession
} from './sessionXrpc'
import { PDS_REFRESH_GRACE_MS } from './sessions'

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
    domain
  }: {
    method?: 'GET' | 'POST'
    body?: unknown
    token?: string
    ip?: string
    domain?: string
  } = {}
) => {
  const headers: Record<string, string> = {}
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (token) headers.authorization = `Bearer ${token}`
  if (ip) headers['x-forwarded-for'] = ip
  const res = await handler({
    req: new NextRequest(`https://${PDS_HOSTNAME}/xrpc/${nsid}`, {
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

    it('says an account is blocked or turned off only after a correct password', async () => {
      const suspended = await hosted('xrpc-suspended')
      await database.setActorSuspended({
        actorId: suspended.actor.id,
        suspended: true
      })
      expect(
        await createSession({
          identifier: suspended.handle,
          password: 'aaaa-bbbb-cccc-dddd'
        })
      ).toEqual(INVALID)
      const takedown = await createSession({
        identifier: suspended.handle,
        password: suspended.password
      })
      expect(takedown.status).toBe(401)
      expect(takedown.body.error).toBe('AccountTakedown')

      const off = await hosted('xrpc-off')
      await database.updatePdsRepoStatus({
        did: off.did,
        status: 'deactivated'
      })
      expect(
        await createSession({
          identifier: off.handle,
          password: 'aaaa-bbbb-cccc-dddd'
        })
      ).toEqual(INVALID)
      const deactivated = await createSession({
        identifier: off.handle,
        password: off.password
      })
      expect(deactivated.status).toBe(401)
      expect(deactivated.body.error).toBe('AccountDeactivated')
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
      vi.setSystemTime(Date.now() + 16 * 60 * 1000)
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

    it('answers the replaced token within the grace and ends the session on a replay after it', async () => {
      const { refreshJwt } = await signIn('xrpc-replay')
      vi.useFakeTimers({ toFake: ['Date'] })
      const rotatedAt = Date.now()
      const first = await refresh(refreshJwt)
      expect(first.status).toBe(200)

      const raced = await refresh(refreshJwt)
      expect(raced.status).toBe(200)
      expect(raced.body.refreshJwt).toBe(first.body.refreshJwt)

      // Mint a fresh access token just before grace ends so it is still
      // unexpired when the post-grace replay revokes the session.
      vi.setSystemTime(rotatedAt + PDS_REFRESH_GRACE_MS - 1000)
      const lateGrace = await refresh(refreshJwt)
      expect(lateGrace.status).toBe(200)

      vi.setSystemTime(rotatedAt + PDS_REFRESH_GRACE_MS + 1000)
      const replay = await refresh(refreshJwt)
      expect(replay.status).toBe(400)
      expect(replay.body.error).toBe('InvalidToken')
      // The whole session is gone, the winner's tokens included.
      expect((await refresh(first.body.refreshJwt)).body.error).toBe(
        'InvalidToken'
      )
      const get = await call(
        handleGetSession,
        'com.atproto.server.getSession',
        { method: 'GET', token: lateGrace.body.accessJwt }
      )
      expect(get.body.error).toBe('InvalidToken')
    })

    it('refuses an access token in place of a refresh token', async () => {
      const { accessJwt } = await signIn('xrpc-refresh-access')
      expect((await refresh(accessJwt)).body.error).toBe('InvalidToken')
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
