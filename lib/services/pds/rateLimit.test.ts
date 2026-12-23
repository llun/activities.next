import { NextRequest } from 'next/server'

import { resetTrustProxyIpHeadersConfigCacheForTests } from '@/lib/config/trustProxyIpHeaders'
import { APP_RATE_LIMIT_KEY_PREFIX } from '@/lib/database/domains/rateLimit/types'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import {
  PDS_GET_REPO_RATE_LIMIT,
  PDS_PUBLIC_READ_RATE_LIMIT,
  PDS_PUBLIC_READ_RATE_LIMIT_WINDOW_MS,
  PDS_REPO_READ_ANONYMOUS_RATE_LIMIT,
  PDS_SERVICE_AUTH_ANONYMOUS_LIMIT,
  PDS_SPACE_CONFIRMATIONS_FOR_OTHERS_PER_AUTHORITY,
  PDS_SPACE_CONFIRMATIONS_PER_SHARE,
  PDS_SPACE_CONFIRMATIONS_PER_SPACE_AND_HOST,
  PDS_SPACE_LOOKUPS_PER_ACCOUNT,
  PDS_SPACE_LOOKUPS_PER_HOST,
  PDS_SPACE_LOOKUPS_PER_HOST_AND_CLIENT,
  PDS_SPACE_LOOKUP_ANONYMOUS_LIMIT,
  PDS_SPACE_LOOKUP_LIMIT,
  PDS_SPACE_STRANGERS,
  PDS_SPACE_SYNCER_CALLS_PER_AUTHORITY,
  PDS_SPACE_SYNCER_CALLS_PER_AUTHORITY_AND_HOST,
  PDS_SPACE_SYNCER_CALLS_PER_HOST,
  PDS_SPACE_SYNCER_CALLS_PER_SPACE,
  PDS_SPACE_SYNCER_SHARES,
  PDS_SPACE_SYNC_OTHERS_LIMIT,
  PDS_SPACE_SYNC_SHARE_LIMIT,
  PDS_SYNC_ANONYMOUS_RATE_LIMIT,
  PDS_SYNC_BLOB_ANONYMOUS_RATE_LIMIT,
  type PdsRateLimitResult,
  type PdsSpaceLookupHost,
  type PdsSpaceShare,
  checkPdsSyncRateLimit,
  consumePdsBlobUploadRateLimit,
  consumePdsLoginAccountLimit,
  consumePdsLoginBcryptBudget,
  consumePdsLoginClientLimit,
  consumePdsOAuthRateLimit,
  consumePdsOutsideLookupRateLimit,
  consumePdsResolveHandleForwardLimit,
  consumePdsServiceAuthClientLimit,
  consumePdsSpaceConfirmationRateLimit,
  consumePdsSpaceLookupHostRateLimit,
  consumePdsSpaceLookupRateLimit,
  consumePdsSpaceRevocationRateLimit,
  consumePdsSpaceSyncRateLimit,
  consumePdsSpaceSyncerCallRateLimit,
  consumePdsSpaceWriteRateLimit,
  getPdsClientRateLimitKey,
  isPdsSpaceLetIn,
  rememberPdsSpaceLetIn,
  resetPdsGatewayClientIpWarningForTests
} from '@/lib/services/pds/rateLimit'
import {
  type XrpcRateLimitStatus,
  pickTighterXrpcRateLimit,
  withXrpcRateLimitHeaders,
  xrpcJsonResponse,
  xrpcRateLimitExceededResponse
} from '@/lib/services/pds/xrpc'
import { logger } from '@/lib/utils/logger'

describe('PDS sync/repo rate limiting', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  const originalTrustProxyEnv = process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS
  const originalTrustProxyHeaderEnv =
    process.env.ACTIVITIES_TRUST_PROXY_IP_HEADER

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
  })

  beforeEach(async () => {
    delete process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS
    delete process.env.ACTIVITIES_TRUST_PROXY_IP_HEADER
    resetTrustProxyIpHeadersConfigCacheForTests()
    await database.deleteRateLimits({ keyPrefix: APP_RATE_LIMIT_KEY_PREFIX })
  })

  afterAll(async () => {
    if (originalTrustProxyEnv === undefined) {
      delete process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS
    } else {
      process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS = originalTrustProxyEnv
    }
    if (originalTrustProxyHeaderEnv === undefined) {
      delete process.env.ACTIVITIES_TRUST_PROXY_IP_HEADER
    } else {
      process.env.ACTIVITIES_TRUST_PROXY_IP_HEADER = originalTrustProxyHeaderEnv
    }
    resetTrustProxyIpHeadersConfigCacheForTests()
    await database.destroy()
  })

  it('applies a coarse shared fallback bucket per endpoint group when no trusted client key is available', async () => {
    const consumeSpy = vi.spyOn(database, 'consumeRateLimit')
    try {
      const req = new NextRequest(
        'https://pds.example.test/xrpc/com.atproto.sync.getRepo',
        { headers: { 'x-forwarded-for': '203.0.113.50' } }
      )

      const syncRes = await checkPdsSyncRateLimit(database, req, 'sync')
      expect(syncRes.allowed).toBe(true)
      expect(consumeSpy).toHaveBeenLastCalledWith({
        key: `${APP_RATE_LIMIT_KEY_PREFIX}pds:sync:anonymous`,
        keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
        limit: PDS_SYNC_ANONYMOUS_RATE_LIMIT,
        windowMs: PDS_PUBLIC_READ_RATE_LIMIT_WINDOW_MS
      })
      // getRepo has no looser breaker of its own: it shares the sync one.
      await checkPdsSyncRateLimit(database, req, 'getRepo')
      expect(consumeSpy).toHaveBeenLastCalledWith({
        key: `${APP_RATE_LIMIT_KEY_PREFIX}pds:sync:anonymous`,
        keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
        limit: PDS_SYNC_ANONYMOUS_RATE_LIMIT,
        windowMs: PDS_PUBLIC_READ_RATE_LIMIT_WINDOW_MS
      })

      const blobRes = await checkPdsSyncRateLimit(database, req, 'blob')
      expect(blobRes.allowed).toBe(true)
      expect(consumeSpy).toHaveBeenLastCalledWith({
        key: `${APP_RATE_LIMIT_KEY_PREFIX}pds:blob:anonymous`,
        keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
        limit: PDS_SYNC_BLOB_ANONYMOUS_RATE_LIMIT,
        windowMs: PDS_PUBLIC_READ_RATE_LIMIT_WINDOW_MS
      })

      const repoRes = await checkPdsSyncRateLimit(database, req, 'repo')
      expect(repoRes.allowed).toBe(true)
      expect(consumeSpy).toHaveBeenLastCalledWith({
        key: `${APP_RATE_LIMIT_KEY_PREFIX}pds:repo:anonymous`,
        keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
        limit: PDS_REPO_READ_ANONYMOUS_RATE_LIMIT,
        windowMs: PDS_PUBLIC_READ_RATE_LIMIT_WINDOW_MS
      })

      // Fill the shared anonymous sync bucket (1 already consumed above).
      await database.consumeRateLimit({
        key: `${APP_RATE_LIMIT_KEY_PREFIX}pds:sync:anonymous`,
        keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
        limit: PDS_SYNC_ANONYMOUS_RATE_LIMIT,
        windowMs: PDS_PUBLIC_READ_RATE_LIMIT_WINDOW_MS,
        cost: PDS_SYNC_ANONYMOUS_RATE_LIMIT - 1
      })

      const blocked = await checkPdsSyncRateLimit(database, req, 'sync')
      expect(blocked.allowed).toBe(false)
      expect(blocked.retryAfterSeconds).toBeGreaterThanOrEqual(1)

      // Other endpoint group fallback buckets remain independent.
      expect((await checkPdsSyncRateLimit(database, req, 'repo')).allowed).toBe(
        true
      )
    } finally {
      consumeSpy.mockRestore()
    }
  })

  it('uses per-client hashed buckets when trusted proxy IP headers are enabled', async () => {
    process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS = 'true'
    resetTrustProxyIpHeadersConfigCacheForTests()

    const consumeSpy = vi.spyOn(database, 'consumeRateLimit')
    try {
      const req = new NextRequest(
        'https://pds.example.test/xrpc/com.atproto.sync.getRepo',
        { headers: { 'x-forwarded-for': '203.0.113.55' } }
      )

      const res = await checkPdsSyncRateLimit(database, req, 'sync')
      expect(res.allowed).toBe(true)
      expect(consumeSpy).toHaveBeenCalledWith({
        key: expect.stringMatching(
          new RegExp(`^${APP_RATE_LIMIT_KEY_PREFIX}pds-read:[0-9a-f]{64}$`)
        ),
        keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
        limit: PDS_PUBLIC_READ_RATE_LIMIT,
        windowMs: PDS_PUBLIC_READ_RATE_LIMIT_WINDOW_MS
      })
    } finally {
      consumeSpy.mockRestore()
    }
  })

  it('shares one 3,000 per 5 minutes bucket across public reads and gives getRepo its own 6,000', async () => {
    // Bluesky's own numbers (rate-limits.ts global-ip, getRepo.ts route limit).
    expect(PDS_PUBLIC_READ_RATE_LIMIT).toBe(3_000)
    expect(PDS_GET_REPO_RATE_LIMIT).toBe(6_000)
    expect(PDS_PUBLIC_READ_RATE_LIMIT_WINDOW_MS).toBe(5 * 60 * 1000)
    process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS = 'true'
    resetTrustProxyIpHeadersConfigCacheForTests()

    const req = new NextRequest(
      'https://pds.example.test/xrpc/com.atproto.sync.getLatestCommit',
      { headers: { 'x-forwarded-for': '203.0.113.70' } }
    )

    for (let i = 0; i < PDS_PUBLIC_READ_RATE_LIMIT; i += 1) {
      expect((await checkPdsSyncRateLimit(database, req, 'sync')).allowed).toBe(
        true
      )
    }
    expect((await checkPdsSyncRateLimit(database, req, 'sync')).allowed).toBe(
      false
    )

    // getRepo does not consume the shared bucket.
    expect(
      (await checkPdsSyncRateLimit(database, req, 'getRepo')).allowed
    ).toBe(true)
    for (let i = 1; i < PDS_GET_REPO_RATE_LIMIT; i += 1) {
      expect(
        (await checkPdsSyncRateLimit(database, req, 'getRepo')).allowed
      ).toBe(true)
    }
    expect(
      (await checkPdsSyncRateLimit(database, req, 'getRepo')).allowed
    ).toBe(false)
  })

  describe('behind the PDS gateway', () => {
    const SECRET = 'test-gateway-secret-0123456789abcdef'
    const originalSecret = process.env.ACTIVITIES_PDS_GATEWAY_SECRET
    const gatewayRequest = (headers: Record<string, string>) =>
      new NextRequest(
        'https://app-abc.a.run.app/xrpc/com.atproto.sync.getRepo',
        { headers }
      )

    beforeEach(() => {
      process.env.ACTIVITIES_PDS_GATEWAY_SECRET = SECRET
    })

    afterAll(() => {
      if (originalSecret === undefined) {
        delete process.env.ACTIVITIES_PDS_GATEWAY_SECRET
      } else {
        process.env.ACTIVITIES_PDS_GATEWAY_SECRET = originalSecret
      }
    })

    it('keys on X-Activity-Next-Client-IP with a valid proof, ahead of the trusted proxy headers', async () => {
      process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS = 'true'
      resetTrustProxyIpHeadersConfigCacheForTests()
      const proven = {
        'x-activity-next-gateway': SECRET,
        'x-forwarded-for': '198.51.100.9'
      }

      expect(
        getPdsClientRateLimitKey(
          gatewayRequest({
            ...proven,
            'x-activity-next-client-ip': '203.0.113.60'
          })
        )
      ).toBe('203.0.113.60')
      // IPv6 collapses to its /64 like getTrustedClientRateLimitKey.
      expect(
        getPdsClientRateLimitKey(
          gatewayRequest({
            ...proven,
            'x-activity-next-client-ip': '2001:db8:1:2:3:4:5:6'
          })
        )
      ).toBe(
        getPdsClientRateLimitKey(
          gatewayRequest({
            ...proven,
            'x-activity-next-client-ip': '2001:db8:1:2:ffff::1'
          })
        )
      )

      const consumeSpy = vi.spyOn(database, 'consumeRateLimit')
      try {
        const keyFor = async (ip: string) => {
          await checkPdsSyncRateLimit(
            database,
            gatewayRequest({ ...proven, 'x-activity-next-client-ip': ip }),
            'sync'
          )
          return consumeSpy.mock.lastCall?.[0]
        }
        const first = await keyFor('203.0.113.61')
        const second = await keyFor('203.0.113.62')
        expect(first).toMatchObject({ limit: PDS_PUBLIC_READ_RATE_LIMIT })
        expect(first?.key).toMatch(
          new RegExp(`^${APP_RATE_LIMIT_KEY_PREFIX}pds-read:[0-9a-f]{64}$`)
        )
        expect(second?.key).not.toBe(first?.key)
      } finally {
        consumeSpy.mockRestore()
      }
    })

    it('keys per client without ACTIVITIES_TRUST_PROXY_IP_HEADERS when the gateway passes the IP', () => {
      expect(
        getPdsClientRateLimitKey(
          gatewayRequest({
            'x-activity-next-gateway': SECRET,
            'x-activity-next-client-ip': '203.0.113.63'
          })
        )
      ).toBe('203.0.113.63')
    })

    it('falls back to the trusted proxy headers with a missing or wrong proof, or a malformed IP', () => {
      process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS = 'true'
      resetTrustProxyIpHeadersConfigCacheForTests()
      const cases: Record<string, string>[] = [
        { 'x-activity-next-client-ip': '203.0.113.64' },
        {
          'x-activity-next-gateway': 'wrong',
          'x-activity-next-client-ip': '203.0.113.64'
        },
        {
          'x-activity-next-gateway': SECRET,
          'x-activity-next-client-ip': '203.0.113.64, 203.0.113.65'
        },
        {
          'x-activity-next-gateway': SECRET,
          'x-activity-next-client-ip': 'not-an-ip'
        }
      ]
      for (const headers of cases) {
        expect(
          getPdsClientRateLimitKey(
            gatewayRequest({ ...headers, 'x-forwarded-for': '198.51.100.10' })
          )
        ).toBe('198.51.100.10')
      }
    })

    it('warns once when a proven gateway request has no usable client IP', () => {
      resetPdsGatewayClientIpWarningForTests()
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
      try {
        for (let i = 0; i < 2; i += 1) {
          getPdsClientRateLimitKey(
            gatewayRequest({ 'x-activity-next-gateway': SECRET })
          )
        }
        expect(
          warn.mock.calls.filter(([entry]) =>
            String((entry as { message?: string }).message).includes(
              'X-Activity-Next-Client-IP'
            )
          )
        ).toHaveLength(1)
      } finally {
        warn.mockRestore()
      }
    })

    it('ignores the gateway headers entirely while the secret is unset', () => {
      delete process.env.ACTIVITIES_PDS_GATEWAY_SECRET
      expect(
        getPdsClientRateLimitKey(
          gatewayRequest({
            'x-activity-next-gateway': SECRET,
            'x-activity-next-client-ip': '203.0.113.66'
          })
        )
      ).toBeUndefined()
    })
  })
})

describe('consumePdsServiceAuthClientLimit', () => {
  it('without a trusted client IP uses one 30,000 per 5 minutes bucket per domain and warns once', async () => {
    delete process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS
    delete process.env.ACTIVITIES_TRUST_PROXY_IP_HEADER
    resetTrustProxyIpHeadersConfigCacheForTests()
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const consumeRateLimit = vi.fn().mockResolvedValue({
      allowed: true,
      retryAfterSeconds: 0,
      limit: 0,
      remaining: 0,
      resetAt: 0,
      durationSeconds: 0
    })
    const database = { consumeRateLimit } as unknown as Database
    const req = new NextRequest(
      'https://pds.example/xrpc/com.atproto.repo.uploadBlob'
    )
    try {
      await consumePdsServiceAuthClientLimit(database, req, 'example.test')
      await consumePdsServiceAuthClientLimit(database, req, 'example.test')
      expect(consumeRateLimit).toHaveBeenCalledWith(
        expect.objectContaining({
          key: `${APP_RATE_LIMIT_KEY_PREFIX}pds-service-auth:anonymous:example.test`,
          limit: PDS_SERVICE_AUTH_ANONYMOUS_LIMIT,
          windowMs: 5 * 60_000
        })
      )
      expect(PDS_SERVICE_AUTH_ANONYMOUS_LIMIT).toBe(30_000)
      expect(
        warn.mock.calls.filter(([entry]) =>
          String((entry as { message?: string }).message).includes(
            'Spaces notices) have no trusted client IP'
          )
        )
      ).toHaveLength(1)
    } finally {
      warn.mockRestore()
    }
  })
})

describe('Spaces limits for other servers', () => {
  const testDb = createTestDatabase()

  beforeAll(async () => {
    await testDb.prepare()
    await testDb.database.migrate()
  })

  afterAll(async () => {
    delete process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS
    resetTrustProxyIpHeadersConfigCacheForTests()
    await testDb.destroy()
  })

  it('gives each client address 300 DID lookups in 5 minutes', async () => {
    process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS = 'true'
    resetTrustProxyIpHeadersConfigCacheForTests()
    const from = (ip: string) =>
      consumePdsSpaceLookupRateLimit(
        testDb.database,
        new NextRequest('https://pds.example/xrpc/x', {
          headers: { 'x-forwarded-for': ip }
        }),
        'did:plc:about',
        'plcDirectory'
      )
    expect(PDS_SPACE_LOOKUP_LIMIT).toBe(300)
    expect(PDS_SPACE_LOOKUP_ANONYMOUS_LIMIT).toBe(1_500)
    for (let i = 0; i < PDS_SPACE_LOOKUP_LIMIT; i++) {
      expect((await from('198.51.100.20')).allowed).toBe(true)
    }
    expect(await from('198.51.100.20')).toMatchObject({
      allowed: false,
      reportable: true
    })
    expect((await from('198.51.100.21')).allowed).toBe(true)
  })

  it('charges a Spaces write that does not fit the hour or the day nothing', async () => {
    const { database } = testDb
    const spend = (points: number) =>
      consumePdsSpaceWriteRateLimit(database, 'did:plc:writer', points)
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    try {
      expect(await spend(4_000)).toMatchObject({ allowed: true })
      for (let i = 0; i < 3; i++) {
        expect(await spend(1_001)).toMatchObject({
          allowed: false,
          remaining: 1_000
        })
      }
      expect((await spend(1_000)).allowed).toBe(true)
      for (let hour = 1; hour < 7; hour++) {
        vi.setSystemTime(Date.now() + 61 * 60_000)
        expect((await spend(4_900)).allowed).toBe(true)
      }
      vi.setSystemTime(Date.now() + 61 * 60_000)
      // The day has 600 left.
      expect((await spend(601)).allowed).toBe(false)
      expect((await spend(600)).allowed).toBe(true)
      expect((await spend(1)).allowed).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('caps the lookups at one host over every account, but not at the directory', async () => {
    const lookUp = async (did: string, at: PdsSpaceLookupHost) =>
      consumePdsSpaceLookupRateLimit(
        testDb.database,
        new NextRequest('https://pds.example/xrpc/x'),
        did,
        at
      )
    const host = 'keys.example'
    for (let i = 0; i < PDS_SPACE_LOOKUPS_PER_HOST; i++) {
      expect((await lookUp(`did:plc:h${i % 3}`, { host })).allowed).toBe(true)
    }
    const refusal = {
      allowed: false,
      reportable: false,
      retryAfterSeconds: 300
    }
    expect(await lookUp('did:plc:h9', { host: 'Keys.Example' })).toMatchObject(
      refusal
    )
    expect((await lookUp('did:plc:h9', { host: 'b.example' })).allowed).toBe(
      true
    )
    // The second call of a lookup is held to the same.
    expect(
      await consumePdsSpaceLookupHostRateLimit(
        testDb.database,
        new NextRequest('https://pds.example/xrpc/x'),
        { host }
      )
    ).toMatchObject(refusal)
    const consume = vi.spyOn(testDb.database, 'consumeRateLimit')
    await lookUp('did:plc:h9', 'plcDirectory')
    expect(
      consume.mock.calls.filter(([{ key }]) => key.includes('lookup-host'))
    ).toEqual([])
    consume.mockRestore()
  })

  it('lets no client address use up a host for the others', async () => {
    process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS = 'true'
    resetTrustProxyIpHeadersConfigCacheForTests()
    const at = { host: 'shared.example' }
    const from = (ip: string) =>
      new NextRequest('https://pds.example/xrpc/x', {
        headers: { 'x-forwarded-for': ip }
      })
    // The first call of a lookup, or the one for the keys an app keeps apart.
    const lookUp = (ip: string, did: string) =>
      consumePdsSpaceLookupRateLimit(testDb.database, from(ip), did, at)
    const readKeys = (ip: string) =>
      consumePdsSpaceLookupHostRateLimit(testDb.database, from(ip), at)
    const spend = async (ip: string) => {
      let told = 0
      for (let i = 0; i < PDS_SPACE_LOOKUPS_PER_HOST; i++) {
        const { allowed } = await (i % 2
          ? readKeys(ip)
          : lookUp(ip, `did:plc:s${i % 3}`))
        if (allowed) told += 1
      }
      return told
    }
    expect(await spend('198.51.103.1')).toBe(60)
    const own = { allowed: false, reportable: true }
    expect(await lookUp('198.51.103.1', 'did:plc:s9')).toMatchObject(own)
    expect(await readKeys('198.51.103.1')).toMatchObject(own)
    // The same address elsewhere, and another at the same host.
    expect(
      await consumePdsSpaceLookupRateLimit(
        testDb.database,
        from('198.51.103.1'),
        'did:plc:s9',
        { host: 'elsewhere.example' }
      )
    ).toMatchObject({ allowed: true })
    expect(await lookUp('198.51.103.2', 'did:plc:s0')).toMatchObject({
      allowed: true
    })
    expect(await readKeys('198.51.103.2')).toMatchObject({ allowed: true })
    // All of them together still have an end.
    expect(PDS_SPACE_LOOKUPS_PER_HOST_AND_CLIENT).toBe(60)
    for (const address of [2, 3, 4, 5]) await spend(`198.51.103.${address}`)
    expect(await lookUp('198.51.103.6', 'did:plc:s9')).toMatchObject({
      allowed: false,
      reportable: false
    })
    // One that spent its own is told of that, whatever else is spent.
    expect(await lookUp('198.51.103.1', 'did:plc:s9')).toMatchObject(own)
  })

  it('gives each space authority 1,500 revocation notices an hour and 10,000 a day', async () => {
    const consumeRateLimit = vi.spyOn(testDb.database, 'consumeRateLimit')
    await consumePdsSpaceRevocationRateLimit(testDb.database, 'did:plc:one')
    expect(
      consumeRateLimit.mock.calls.map(([{ limit, windowMs }]) => [
        limit,
        windowMs / 3_600_000
      ])
    ).toEqual(
      expect.arrayContaining([
        [1_500, 1],
        [10_000, 24]
      ])
    )
    const keys = () => consumeRateLimit.mock.calls.map(([{ key }]) => key)
    const first = keys()
    consumeRateLimit.mockClear()
    await consumePdsSpaceRevocationRateLimit(testDb.database, 'did:plc:two')
    for (const key of keys()) expect(first).not.toContain(key)
  })

  it('counts every lookup about one account, whoever asks', async () => {
    process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS = 'true'
    resetTrustProxyIpHeadersConfigCacheForTests()
    let hosts = 0
    const lookUp = async (ip: string, did: string) =>
      (
        await consumePdsSpaceLookupRateLimit(
          testDb.database,
          new NextRequest('https://pds.example/xrpc/x', {
            headers: { 'x-forwarded-for': ip }
          }),
          did,
          { host: `h${hosts++}.example` }
        )
      ).allowed
    for (let i = 0; i < PDS_SPACE_LOOKUPS_PER_ACCOUNT; i++) {
      const ip = `198.51.102.${Math.floor(i / PDS_SPACE_LOOKUP_LIMIT)}`
      expect(await lookUp(ip, 'did:plc:busy')).toBe(true)
    }
    expect(await lookUp('198.51.102.99', 'did:plc:busy')).toBe(false)
    expect(await lookUp('198.51.102.99', 'did:plc:quiet')).toBe(true)
  })

  it('leaves the authority of a space, and each member, credentials of their own', async () => {
    const spend = async (share: string | null, times: number) => {
      let allowed = 0
      for (let i = 0; i < times; i++) {
        const answer = await consumePdsSpaceSyncRateLimit(testDb.database, {
          space: 'at:space/shares',
          share
        })
        if (answer.allowed) allowed += 1
      }
      return allowed
    }
    const share = PDS_SPACE_SYNC_SHARE_LIMIT
    expect(await spend(PDS_SPACE_STRANGERS, share + 10)).toBe(share)
    expect(await spend('did:plc:a', share + 10)).toBe(share)
    expect(await spend('did:plc:b', share)).toBe(share)
    expect(await spend('did:plc:c', share)).toBe(share)
    // All but the authority together leave it a part.
    expect(PDS_SPACE_SYNC_OTHERS_LIMIT).toBe(4 * share)
    expect(await spend('did:plc:d', 1)).toBe(0)
    expect(await spend(null, share + 10)).toBe(share)
  })

  it('leaves an authority confirmations that no member or app of its spaces can spend', async () => {
    const authority = 'did:plc:confirming'
    const confirm = async (
      space: string,
      share: string | null,
      origin = `https://${crypto.randomUUID()}.example`
    ) =>
      (
        await consumePdsSpaceConfirmationRateLimit(testDb.database, {
          authority,
          space,
          origin,
          share
        })
      ).allowed
    let spent = 0
    for (let space = 0; space < 5; space++) {
      for (let member = 0; member < 5; member++) {
        for (let i = 0; i < PDS_SPACE_CONFIRMATIONS_PER_SHARE; i++) {
          if (await confirm(`s${space}`, `did:plc:m${member}`)) spent += 1
        }
      }
    }
    expect(spent).toBe(PDS_SPACE_CONFIRMATIONS_FOR_OTHERS_PER_AUTHORITY)
    expect(await confirm('s0', null)).toBe(true)
    expect(await confirm('new', null)).toBe(true)

    // One address in one space, whoever names it.
    const origin = 'https://one.example'
    const other = async (space: string, member: number) =>
      (
        await consumePdsSpaceConfirmationRateLimit(testDb.database, {
          authority: 'did:plc:other',
          space,
          origin,
          share: `did:plc:m${member}`
        })
      ).allowed
    for (let i = 0; i < PDS_SPACE_CONFIRMATIONS_PER_SPACE_AND_HOST; i++) {
      expect(await other('a', i % 3)).toBe(true)
    }
    expect(await other('a', 4)).toBe(false)
    expect(await other('b', 4)).toBe(true)
  })

  it('knows an account a space’s app let in today or the day before, until it is refused', async () => {
    const { database } = testDb
    const noon = Date.UTC(2026, 5, 10, 12)
    const day = 24 * 60 * 60 * 1000
    const account = { space: 'ats://did:plc:a/space/t/s', did: 'did:plc:m' }
    const isKnown = () => isPdsSpaceLetIn(database, account)
    const hear = (isLetIn: boolean) =>
      rememberPdsSpaceLetIn(database, account, isLetIn)
    vi.useFakeTimers({ toFake: ['Date'], now: noon })
    try {
      expect(await isKnown()).toBe(false)
      await hear(true)
      expect(await isKnown()).toBe(true)
      for (const other of [
        { ...account, did: 'did:plc:n' },
        { ...account, space: 'ats://did:plc:a/space/t/r' }
      ]) {
        expect(await isPdsSpaceLetIn(database, other)).toBe(false)
      }
      vi.setSystemTime(noon + day)
      expect(await isKnown()).toBe(true)
      // By the day, not two days to the hour.
      vi.setSystemTime(noon + 2 * day - day / 4)
      expect(await isKnown()).toBe(false)

      // Let in on two days, refused on the second: known on neither's account.
      vi.setSystemTime(noon + 10 * day)
      await hear(true)
      vi.setSystemTime(noon + 11 * day)
      await hear(true)
      await hear(false)
      expect(await isKnown()).toBe(false)
      await hear(true)
      vi.setSystemTime(noon + 12 * day)
      expect(await isKnown()).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  describe('of calls to sync services', () => {
    const { database } = testDb
    let round = 0
    // Each call is about its own space unless one is named.
    let spaces = 0
    const call = (
      authority: string,
      origin: string,
      calls = 1,
      space = `own-${++spaces}`,
      share: PdsSpaceShare = null
    ) =>
      consumePdsSpaceSyncerCallRateLimit(database, {
        authority: `did:plc:${authority}${round}`,
        space: `ats://did:plc:${authority}${round}/space/com.example.t/${space}`,
        origin: `https://${origin}${round}.example`,
        share,
        calls,
        isCounted: false
      })

    beforeEach(() => {
      round += 1
    })

    it('hold one authority to its share of a host, and all of them to the host’s', async () => {
      const share = PDS_SPACE_SYNCER_CALLS_PER_AUTHORITY_AND_HOST
      const shares = PDS_SPACE_SYNCER_CALLS_PER_HOST / share
      expect((await call('a', 'one', share)).allowed).toBe(true)
      expect(await call('a', 'one')).toMatchObject({
        allowed: false,
        retryAfterSeconds: expect.any(Number)
      })
      expect((await call('a', 'two')).allowed).toBe(true)
      for (let i = 1; i < shares; i++) {
        expect((await call(`b${i}-`, 'one', share)).allowed).toBe(true)
      }
      expect((await call('c', 'one')).allowed).toBe(false)
      expect((await call('c', 'two')).allowed).toBe(true)
    })

    it('hold one authority to so many over every host', async () => {
      const share = PDS_SPACE_SYNCER_CALLS_PER_AUTHORITY_AND_HOST
      const hosts = PDS_SPACE_SYNCER_CALLS_PER_AUTHORITY / share
      for (let i = 0; i < hosts; i++) {
        expect((await call('a', `h${i}-`, share)).allowed).toBe(true)
      }
      expect((await call('a', 'next')).allowed).toBe(false)
      expect((await call('b', 'next')).allowed).toBe(true)
    })

    it('leave room for the authority’s other spaces when one spends its share', async () => {
      const share = PDS_SPACE_SYNCER_CALLS_PER_AUTHORITY_AND_HOST
      const hosts = PDS_SPACE_SYNCER_CALLS_PER_SPACE / share
      for (let i = 0; i < hosts; i++) {
        expect((await call('a', `h${i}-`, share, 'busy')).allowed).toBe(true)
      }
      expect((await call('a', 'next', 1, 'busy')).allowed).toBe(false)
      expect((await call('a', 'next', share, 'quiet')).allowed).toBe(true)
    })

    it('spend nothing when one budget cannot pay for all of the calls', async () => {
      const share = PDS_SPACE_SYNCER_CALLS_PER_AUTHORITY_AND_HOST
      const consume = vi.spyOn(database, 'consumeRateLimit')
      expect(await call('a', 'one', share + 1)).toMatchObject({
        allowed: false
      })
      expect(consume).not.toHaveBeenCalled()
      consume.mockRestore()
      expect((await call('a', 'one', share)).allowed).toBe(true)
    })

    // How many calls `share` gets, `calls` for each update, until refused at
    // each of `hosts` hosts.
    const spend = async (
      share: PdsSpaceShare,
      space: string | undefined,
      hosts: string[],
      calls = 1
    ) => {
      let told = 0
      for (const host of hosts) {
        while ((await call('a', host, calls, space, share)).allowed) {
          told += calls
        }
      }
      return told
    }
    const named = (name: string, count: number) =>
      Array.from({ length: count }, (_, i) => `${name}${i}-`)

    it('hold each writer to its updates at each host, however many registered there', async () => {
      const { space, authorityAndHost } = PDS_SPACE_SYNCER_SHARES
      expect(authorityAndHost.each).toBe(500)
      expect(space.each).toBe(600)
      // One host first: no writer has more of it than its share.
      expect(await spend('did:plc:m0', 'busy', named('h', 1))).toBe(500)
      expect(await spend('did:plc:m0', 'busy', named('h', 3))).toBe(100)
      // An update for two registrations is still one of the writer's.
      expect(await spend('did:plc:m0', 'two', named('t', 1), 2)).toBe(
        authorityAndHost.calls
      )
      expect((await call('a', 't0-', 2, 'two', 'did:plc:m1')).allowed).toBe(
        true
      )
    })

    it('hold each writer to half of a space’s calls, and leave the authority the rest', async () => {
      const { space, authorityAndHost } = PDS_SPACE_SYNCER_SHARES
      const hosts = named('h', 10)
      // Fifty registrations a host: few updates, but all the calls there are.
      const busy = (share: PdsSpaceShare) => spend(share, 'busy', hosts, 50)
      expect(await busy('did:plc:m0')).toBe(space.calls)
      expect(space.calls).toBe(space.others / 2)
      expect(authorityAndHost.calls).toBe(authorityAndHost.others / 2)
      expect((await call('a', 'next', 50, 'busy', 'm1')).allowed).toBe(true)
      let others = space.calls + 50
      for (const share of [PDS_SPACE_STRANGERS, 'm1', 'm2']) {
        others += await busy(share)
      }
      expect(others).toBe(space.others)
      const kept = PDS_SPACE_SYNCER_CALLS_PER_SPACE - space.others
      expect(kept).toBe(1_000)
      expect(await busy(null)).toBe(kept)
    })

    it('hold each writer to its share over all spaces of one authority', async () => {
      const { authority, authorityAndHost } = PDS_SPACE_SYNCER_SHARES
      // Each in a space and at a host of its own.
      const updates = async (share: PdsSpaceShare, calls: number) => {
        let told = 0
        for (;;) {
          const at = `o${++spaces}-`
          if (!(await call('a', at, calls, undefined, share)).allowed) break
          told += calls
        }
        return told
      }
      expect(await updates('did:plc:m0', 1)).toBe(authority.each)
      expect(authority.calls).toBe(authority.others / 2)
      expect(authorityAndHost.calls).toBeGreaterThanOrEqual(750)
      expect(await updates('did:plc:m1', 750)).toBe(authority.calls)
      let others = authority.each + authority.calls
      for (const share of [PDS_SPACE_STRANGERS, 'm2']) {
        others += await updates(share, 750)
      }
      expect(others).toBe(authority.others)
      expect(await updates('m3', 1)).toBe(0)
      expect(await updates(null, 500)).toBe(
        PDS_SPACE_SYNCER_CALLS_PER_AUTHORITY - authority.others
      )
    })

    it('spend a share only when the shared budgets can pay', async () => {
      const share = PDS_SPACE_SYNCER_CALLS_PER_AUTHORITY_AND_HOST
      expect((await call('a', 'one', share)).allowed).toBe(true)
      const consume = vi.spyOn(database, 'consumeRateLimit')
      expect((await call('a', 'one', 1, 's', 'did:plc:m')).allowed).toBe(false)
      expect(consume).not.toHaveBeenCalled()
      consume.mockRestore()
    })
  })
})

describe('sign-in and service-token limits behind the PDS gateway', () => {
  const SECRET = 'test-gateway-secret-0123456789abcdef'
  const originalSecret = process.env.ACTIVITIES_PDS_GATEWAY_SECRET

  beforeEach(() => {
    process.env.ACTIVITIES_PDS_GATEWAY_SECRET = SECRET
    delete process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS
    delete process.env.ACTIVITIES_TRUST_PROXY_IP_HEADER
    resetTrustProxyIpHeadersConfigCacheForTests()
  })

  afterAll(() => {
    if (originalSecret === undefined) {
      delete process.env.ACTIVITIES_PDS_GATEWAY_SECRET
    } else {
      process.env.ACTIVITIES_PDS_GATEWAY_SECRET = originalSecret
    }
  })

  it('keys them on the client IP the gateway passes, without trusted proxy headers', async () => {
    const consumeRateLimit = vi.fn().mockResolvedValue({
      allowed: true,
      retryAfterSeconds: 0,
      limit: 0,
      remaining: 1,
      resetAt: 0,
      durationSeconds: 0
    })
    const checkRateLimit = vi.fn().mockResolvedValue({ remaining: 1 })
    const database = {
      consumeRateLimit,
      checkRateLimit
    } as unknown as Database
    const keysFor = async (ip: string) => {
      consumeRateLimit.mockClear()
      const req = new NextRequest(
        'https://app-abc.a.run.app/xrpc/com.atproto.server.createSession',
        {
          headers: {
            'x-activity-next-gateway': SECRET,
            'x-activity-next-client-ip': ip
          }
        }
      )
      const { clientKey } = await consumePdsLoginClientLimit(
        database,
        req,
        'example.test'
      )
      // The account limits are scoped to this key.
      expect(clientKey).toBe(ip)
      await consumePdsServiceAuthClientLimit(database, req, 'example.test')
      await consumePdsSpaceLookupRateLimit(database, req, 'did:plc:about', {
        host: 'keys.example'
      })
      return consumeRateLimit.mock.calls.map(([{ key }]) => key as string)
    }

    const first = await keysFor('203.0.113.70')
    const second = await keysFor('203.0.113.71')
    // The DID lookup is counted for the account it is about and the host too.
    expect(first).toHaveLength(6)
    for (const key of first) expect(key).not.toContain('anonymous')
    expect(second[0]).not.toBe(first[0])
    expect(second[1]).not.toBe(first[1])
    expect(second[2]).not.toBe(first[2])
    expect(second[3]).not.toBe(first[3])
    expect(second.slice(4)).toEqual(first.slice(4))
  })

  it('reports the login client limit as reportable only with a trusted client key', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const consumeRateLimit = vi.fn().mockResolvedValue({
      allowed: true,
      retryAfterSeconds: 0,
      limit: 0,
      remaining: 0,
      resetAt: 0,
      durationSeconds: 0
    })
    const database = { consumeRateLimit } as unknown as Database
    const gatewayReq = new NextRequest(
      'https://app-abc.a.run.app/xrpc/com.atproto.server.createSession',
      {
        headers: {
          'x-activity-next-gateway': SECRET,
          'x-activity-next-client-ip': '203.0.113.80'
        }
      }
    )
    const anonymousReq = new NextRequest(
      'https://app-abc.a.run.app/xrpc/com.atproto.server.createSession'
    )
    try {
      const trusted = await consumePdsLoginClientLimit(
        database,
        gatewayReq,
        'example.test'
      )
      expect(trusted.clientKey).toBe('203.0.113.80')
      expect(trusted.reportable).toBe(true)

      const anonymous = await consumePdsLoginClientLimit(
        database,
        anonymousReq,
        'example.test'
      )
      expect(anonymous.clientKey).toBeNull()
      expect(anonymous.reportable).toBe(false)
    } finally {
      warn.mockRestore()
    }
  })

  it('reports the login account limit as reportable only with a client key', async () => {
    const allowed = {
      allowed: true,
      retryAfterSeconds: 0,
      limit: 0,
      remaining: 0,
      resetAt: 0,
      durationSeconds: 0
    }
    const consumeRateLimit = vi.fn().mockResolvedValue(allowed)
    const checkRateLimit = vi.fn().mockResolvedValue(allowed)
    const database = { consumeRateLimit, checkRateLimit } as unknown as Database

    const trusted = await consumePdsLoginAccountLimit(database, {
      accountKey: 'did:plc:alice',
      clientKey: '203.0.113.80'
    })
    expect(trusted.allowed).toBe(true)
    expect(trusted.reportable).toBe(true)

    const anonymous = await consumePdsLoginAccountLimit(database, {
      accountKey: 'did:plc:alice',
      clientKey: null
    })
    expect(anonymous.allowed).toBe(true)
    expect(anonymous.reportable).toBe(false)
  })

  const allowedResult = {
    allowed: true,
    retryAfterSeconds: 0,
    limit: 0,
    remaining: 0,
    resetAt: 0,
    durationSeconds: 0
  }

  it.each<{
    name: string
    expected: boolean
    anonymous?: boolean
    allowed?: boolean
    setup?: () => Database
    run: (database: Database, req: NextRequest) => Promise<PdsRateLimitResult>
  }>([
    {
      name: 'checkPdsSyncRateLimit with a trusted client IP',
      expected: true,
      run: (database, req) => checkPdsSyncRateLimit(database, req, 'sync')
    },
    {
      name: 'checkPdsSyncRateLimit with the anonymous fallback',
      expected: false,
      anonymous: true,
      run: (database, req) => checkPdsSyncRateLimit(database, req, 'sync')
    },
    {
      name: 'consumePdsResolveHandleForwardLimit with a trusted client IP',
      expected: true,
      run: (database, req) => consumePdsResolveHandleForwardLimit(database, req)
    },
    {
      name: 'consumePdsResolveHandleForwardLimit with the anonymous fallback',
      expected: false,
      anonymous: true,
      run: (database, req) => consumePdsResolveHandleForwardLimit(database, req)
    },
    {
      name: 'consumePdsServiceAuthClientLimit with a trusted client IP',
      expected: true,
      run: (database, req) =>
        consumePdsServiceAuthClientLimit(database, req, 'example.test')
    },
    {
      name: 'consumePdsServiceAuthClientLimit with the domain-wide anonymous fallback',
      expected: false,
      anonymous: true,
      run: (database, req) =>
        consumePdsServiceAuthClientLimit(database, req, 'example.test')
    },
    {
      name: 'consumePdsOutsideLookupRateLimit keyed to the caller DID',
      expected: true,
      run: (database) =>
        consumePdsOutsideLookupRateLimit(database, 'did:plc:alice')
    },
    {
      name: 'consumePdsBlobUploadRateLimit keyed to the caller DID',
      expected: true,
      run: (database) =>
        consumePdsBlobUploadRateLimit(database, 'did:plc:alice')
    },
    {
      name: 'consumePdsLoginAccountLimit refused by the account-wide failure bucket',
      expected: false,
      allowed: false,
      setup: () => {
        const consumeRateLimit = vi.fn().mockResolvedValue(allowedResult)
        const checkRateLimit = vi
          .fn()
          // Per-client failures pass; the account-wide fail-all bucket refuses.
          .mockResolvedValueOnce(allowedResult)
          .mockResolvedValueOnce({
            ...allowedResult,
            allowed: false,
            remaining: 0
          })
        return { consumeRateLimit, checkRateLimit } as unknown as Database
      },
      run: (database) =>
        consumePdsLoginAccountLimit(database, {
          accountKey: 'did:plc:alice',
          clientKey: '203.0.113.80'
        })
    },
    {
      name: 'consumePdsLoginBcryptBudget (domain-wide)',
      expected: false,
      run: (database) => consumePdsLoginBcryptBudget(database, 'example.test')
    }
  ])(
    'reports reportable=$expected for $name',
    async ({ expected, anonymous, allowed, setup, run }) => {
      const database =
        setup?.() ??
        ({
          consumeRateLimit: vi.fn().mockResolvedValue(allowedResult)
        } as unknown as Database)
      const req = anonymous
        ? new NextRequest(
            'https://app-abc.a.run.app/xrpc/com.atproto.server.createSession'
          )
        : new NextRequest(
            'https://app-abc.a.run.app/xrpc/com.atproto.server.createSession',
            {
              headers: {
                'x-activity-next-gateway': SECRET,
                'x-activity-next-client-ip': '203.0.113.90'
              }
            }
          )
      const result = await run(database, req)
      if (allowed !== undefined) expect(result.allowed).toBe(allowed)
      expect(result.reportable).toBe(expected)
    }
  )

  it('leaves a 429 response headers unchanged for a reportable status with remaining > 0', () => {
    const status: XrpcRateLimitStatus = {
      limit: 3000,
      remaining: 2990,
      resetAt: 1_700_000_000,
      durationSeconds: 300,
      reportable: true
    }
    const throttled = xrpcRateLimitExceededResponse(10)
    expect(throttled.status).toBe(429)
    expect(throttled.headers.get('Retry-After')).toBe('10')
    expect(throttled.headers.get('RateLimit-Remaining')).toBeNull()

    const result = withXrpcRateLimitHeaders(throttled, status)
    expect(result.headers.get('Retry-After')).toBe('10')
    expect(result.headers.get('RateLimit-Limit')).toBeNull()
    expect(result.headers.get('RateLimit-Remaining')).toBeNull()
    expect(result.headers.get('RateLimit-Reset')).toBeNull()
    expect(result.headers.get('RateLimit-Policy')).toBeNull()
  })

  it('omits RateLimit-* headers when a status is not explicitly reportable', () => {
    const unreported = {
      limit: 100,
      remaining: 50,
      resetAt: 1_700_000_000,
      durationSeconds: 300
    } as XrpcRateLimitStatus
    const nonReportable: XrpcRateLimitStatus = {
      ...unreported,
      reportable: false
    }

    for (const status of [unreported, nonReportable]) {
      const ok = withXrpcRateLimitHeaders(
        xrpcJsonResponse({ ok: true }),
        status
      )
      expect(ok.headers.get('RateLimit-Limit')).toBeNull()
      expect(ok.headers.get('RateLimit-Remaining')).toBeNull()
      expect(ok.headers.get('RateLimit-Reset')).toBeNull()
      expect(ok.headers.get('RateLimit-Policy')).toBeNull()

      const throttled = xrpcRateLimitExceededResponse(10, false, status)
      expect(throttled.status).toBe(429)
      expect(throttled.headers.get('Retry-After')).toBe('10')
      expect(throttled.headers.get('RateLimit-Limit')).toBeNull()

      expect(pickTighterXrpcRateLimit(undefined, status)).toBeUndefined()
    }
  })

  it('picks the reportable status with fewer remaining points', () => {
    const loose: XrpcRateLimitStatus = {
      limit: 3000,
      remaining: 2990,
      resetAt: 1_700_000_000,
      durationSeconds: 300,
      reportable: true
    }
    const tight: XrpcRateLimitStatus = {
      limit: 300,
      remaining: 120,
      resetAt: 1_700_000_000,
      durationSeconds: 300,
      reportable: true
    }

    expect(pickTighterXrpcRateLimit(loose, tight)).toBe(tight)
    expect(pickTighterXrpcRateLimit(tight, loose)).toBe(tight)
    expect(pickTighterXrpcRateLimit(undefined, tight)).toBe(tight)
    expect(pickTighterXrpcRateLimit(tight, undefined)).toBe(tight)
  })
})

describe('consumePdsOAuthRateLimit', () => {
  const testDb = createTestDatabase()
  const { database } = testDb

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
  })

  afterAll(async () => {
    await database.destroy()
  })

  it('spends the domain-wide bucket only when asked', async () => {
    const req = new NextRequest(
      'https://pds.example.test/api/atproto-oauth/token',
      { method: 'POST' }
    )
    const consumeSpy = vi.spyOn(database, 'consumeRateLimit')
    try {
      await consumePdsOAuthRateLimit(database, req, 'example.test', {
        domainWide: false
      })
      expect(consumeSpy).toHaveBeenCalledTimes(1)

      consumeSpy.mockClear()
      await consumePdsOAuthRateLimit(database, req, 'example.test', {
        domainWide: true
      })
      expect(consumeSpy).toHaveBeenCalledTimes(2)
    } finally {
      consumeSpy.mockRestore()
    }
  })
})
