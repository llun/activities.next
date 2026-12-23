import { P256Keypair, Secp256k1Keypair } from '@atproto/crypto'
import crypto from 'node:crypto'

import type { Database } from '@/lib/database/types'
import { resetPdsOAuthClientCacheForTests } from '@/lib/services/pds/oauth/clientMetadata'
import { createRateLimitDatabase } from '@/lib/services/pds/oauth/fixtures/testSupport'
import {
  checkPdsSpaceLookupRateLimit,
  consumePdsSpaceLookupHostRateLimit,
  consumePdsSpaceLookupRateLimit
} from '@/lib/services/pds/rateLimit'
import { logger } from '@/lib/utils/logger'
import {
  type SafeRemoteFetchOptions,
  safeRemoteFetch
} from '@/lib/utils/safeRemoteFetch'

import {
  resetPdsClientKeyCacheForTests,
  verifyPdsClientAttestation
} from './clientAttestation'

vi.mock('@/lib/utils/safeRemoteFetch', () => ({ safeRemoteFetch: vi.fn() }))
vi.mock('@/lib/services/pds/rateLimit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/services/pds/rateLimit')>()),
  checkPdsSpaceLookupRateLimit: vi.fn(),
  consumePdsSpaceLookupHostRateLimit: vi.fn(),
  consumePdsSpaceLookupRateLimit: vi.fn()
}))

const CLIENT = 'https://app.example/client-metadata.json'
const ABOUT = 'did:plc:authority'
const AUDIENCE = `${ABOUT}#atproto_space_host`
const REQ = new Request('https://pds.example/xrpc/x')
const MINUTE = 60_000

type Signer = P256Keypair | Secp256k1Keypair

// The SPKI header of a compressed point of each curve.
const SPKI = {
  ES256: '3039301306072a8648ce3d020106082a8648ce3d030107032200',
  ES256K: '3036301006072a8648ce3d020106052b8104000a032200'
}

const jwkOf = (key: Signer, fields: Record<string, unknown> = {}) => {
  const alg = key.jwtAlg as keyof typeof SPKI
  return {
    ...crypto
      .createPublicKey({
        key: Buffer.concat([
          Buffer.from(SPKI[alg], 'hex'),
          key.publicKeyBytes()
        ]),
        format: 'der',
        type: 'spki'
      })
      .export({ format: 'jwk' }),
    kid: 'k1',
    alg,
    ...fields
  }
}

const sign = async (
  key: Signer,
  {
    header = {},
    claims = {}
  }: {
    header?: Record<string, unknown>
    claims?: Record<string, unknown>
  } = {}
) => {
  const now = Math.floor(Date.now() / 1000)
  const input = [
    {
      typ: 'atproto-client-attestation+jwt',
      alg: key.jwtAlg,
      kid: 'k1',
      ...header
    },
    {
      iss: CLIENT,
      sub: CLIENT,
      aud: AUDIENCE,
      iat: now,
      exp: now + 60,
      jti: crypto.randomUUID(),
      ...claims
    }
  ]
    .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
    .join('.')
  const signature = await key.sign(Buffer.from(input))
  return `${input}.${Buffer.from(signature).toString('base64url')}`
}

describe('verifyPdsClientAttestation', () => {
  let database: Database
  let key: P256Keypair
  let other: P256Keypair

  const verify = (token: string) =>
    verifyPdsClientAttestation(database, REQ, token, {
      audience: AUDIENCE,
      about: ABOUT
    })
  // The app's document, with `keys` in it; or what its site does instead.
  const document = (fields: Record<string, unknown>) => ({
    statusCode: 200,
    body: JSON.stringify({
      client_id: CLIENT,
      redirect_uris: ['https://app.example/callback'],
      response_types: ['code'],
      grant_types: ['authorization_code'],
      scope: 'atproto',
      token_endpoint_auth_method: 'none',
      dpop_bound_access_tokens: true,
      ...fields
    })
  })
  const respond = (
    site: (url: string) => { statusCode: number; body: string }
  ) =>
    vi
      .mocked(safeRemoteFetch)
      .mockImplementation((async ({ url }: SafeRemoteFetchOptions) =>
        site(url)) as never)
  const publish = (...keys: Record<string, unknown>[]) =>
    respond(() => document({ jwks: { keys } }))
  const reads = () => vi.mocked(safeRemoteFetch).mock.calls.length
  const spent = { allowed: false, retryAfterSeconds: 300, reportable: false }
  const spendLookups = () => {
    vi.mocked(consumePdsSpaceLookupRateLimit).mockResolvedValue(spent as never)
    vi.mocked(checkPdsSpaceLookupRateLimit).mockResolvedValue(spent as never)
  }
  const tooMany = { code: 'RateLimitExceeded', statusCode: 429, limit: spent }
  const refusal = { code: 'InvalidClientAttestation', statusCode: 400 }

  beforeAll(async () => {
    key = await P256Keypair.create()
    other = await P256Keypair.create()
  })

  beforeEach(() => {
    database = createRateLimitDatabase()
    resetPdsClientKeyCacheForTests()
    vi.resetAllMocks()
    resetPdsOAuthClientCacheForTests()
    vi.spyOn(logger, 'warn').mockReturnValue(undefined)
    vi.mocked(checkPdsSpaceLookupRateLimit).mockResolvedValue(null)
    for (const consume of [
      consumePdsSpaceLookupRateLimit,
      consumePdsSpaceLookupHostRateLimit
    ]) {
      vi.mocked(consume).mockResolvedValue({ allowed: true } as never)
    }
    publish(jwkOf(key))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('answers the client whose published key signed it, once', async () => {
    const token = await sign(key)
    await expect(verify(token)).resolves.toBe(CLIENT)
    await expect(verify(token)).rejects.toMatchObject(refusal)
    const k256 = await Secp256k1Keypair.create()
    resetPdsClientKeyCacheForTests()
    publish(jwkOf(k256))
    await expect(verify(await sign(k256))).resolves.toBe(CLIENT)
  })

  it('refuses a token of another type, client, space host or time, with no lookup', async () => {
    const now = Math.floor(Date.now() / 1000)
    const cases: Record<string, Parameters<typeof sign>[1]> = {
      type: { header: { typ: 'JWT' } },
      'a credential': { header: { typ: 'atproto-space-credential+jwt' } },
      'no alg': { header: { alg: 'none' } },
      'a symmetric alg': { header: { alg: 'HS256' } },
      'another subject': { claims: { sub: 'https://other.example/c.json' } },
      'a loopback client': {
        claims: { iss: 'http://localhost', sub: 'http://localhost' }
      },
      'a DID': { claims: { iss: ABOUT, sub: ABOUT } },
      'no URL': { claims: { iss: 'https://', sub: 'https://' } },
      'an address': {
        claims: {
          iss: 'https://192.0.2.1/c.json',
          sub: 'https://192.0.2.1/c.json'
        }
      },
      'a long one': {
        claims: {
          iss: `${CLIENT}${'n'.repeat(2049 - CLIENT.length)}`,
          sub: `${CLIENT}${'n'.repeat(2049 - CLIENT.length)}`
        }
      },
      audience: { claims: { aud: 'did:plc:other#atproto_space_host' } },
      'the bare DID': { claims: { aud: ABOUT } },
      expired: { claims: { iat: now - 120, exp: now - 60 } },
      'too long': { claims: { exp: now + 3600 } },
      'no jti': { claims: { jti: undefined } },
      'no expiry': { claims: { exp: undefined } }
    }
    for (const [what, input] of Object.entries(cases)) {
      await expect(verify(await sign(key, input)), what).rejects.toMatchObject(
        refusal
      )
    }
    await expect(verify('junk')).rejects.toMatchObject(refusal)
    expect(reads()).toBe(0)
    expect(consumePdsSpaceLookupRateLimit).not.toHaveBeenCalled()
  })

  it('refuses a key the client does not publish for signing', async () => {
    await expect(verify(await sign(other))).rejects.toMatchObject(refusal)
    for (const keys of [
      [],
      [jwkOf(key, { kid: 'k2' })],
      [jwkOf(key, { use: 'enc' })],
      [jwkOf(key, { alg: 'ES384' })],
      // Which of the two is meant is not guessed.
      [jwkOf(key), jwkOf(other)]
    ]) {
      resetPdsClientKeyCacheForTests()
      publish(...keys)
      await expect(verify(await sign(key))).rejects.toMatchObject(refusal)
    }
    resetPdsClientKeyCacheForTests()
    vi.mocked(safeRemoteFetch).mockRejectedValue(new Error('down'))
    await expect(verify(await sign(key))).rejects.toMatchObject(refusal)
  })

  it('remembers the keys for ten minutes, and reads the document again for a new one', async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] })
    const signedBy = (signer: Signer, kid: string) =>
      sign(signer, { header: { kid } }).then(verify)
    await verify(await sign(key))
    vi.setSystemTime(Date.now() + 10 * MINUTE - 1000)
    await verify(await sign(key))
    expect(reads()).toBe(1)
    publish(jwkOf(key), jwkOf(other, { kid: 'k2' }))
    // In the document itself, which the sign-in keeps for ten minutes too.
    await expect(signedBy(other, 'k2')).resolves.toBe(CLIENT)
    expect(reads()).toBe(2)
    // Anyone can sign with a key nobody published: once a minute is enough.
    for (let i = 0; i < 3; i++) {
      await expect(signedBy(other, `new${i}`)).rejects.toMatchObject(refusal)
    }
    expect(reads()).toBe(2)
    expect(consumePdsSpaceLookupRateLimit).toHaveBeenCalledTimes(2)
    vi.setSystemTime(Date.now() + MINUTE)
    await expect(signedBy(other, 'k3')).rejects.toMatchObject(refusal)
    expect(reads()).toBe(3)
    vi.setSystemTime(Date.now() + 10 * MINUTE)
    await verify(await sign(key))
    expect(reads()).toBe(4)
    // A client with no keys is asked again after a minute, not at once.
    resetPdsClientKeyCacheForTests()
    publish()
    for (let i = 0; i < 3; i++) {
      await expect(verify(await sign(key))).rejects.toMatchObject(refusal)
    }
    expect(reads()).toBe(5)
  })

  it('keeps good keys for an hour while the app’s site fails, and drops them at its word', async () => {
    const uri = 'https://keys.example/jwks.json'
    const withUri = (answer: () => { statusCode: number; body: string }) =>
      respond((url) => (url === uri ? answer() : document({ jwks_uri: uri })))
    const jwks = (...keys: unknown[]) => ({
      statusCode: 200,
      body: JSON.stringify({ keys })
    })
    const down = () => {
      throw new Error('down')
    }
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] })
    const failures = [
      () => respond(down),
      () => respond(() => ({ statusCode: 503, body: '' })),
      () => respond(() => ({ statusCode: 200, body: '<html>' })),
      () => withUri(down),
      () => withUri(() => ({ statusCode: 429, body: '' })),
      () => withUri(() => ({ statusCode: 200, body: 'oops' })),
      // The host of its keys has had enough.
      () => {
        withUri(() => jwks())
        vi.mocked(consumePdsSpaceLookupHostRateLimit).mockResolvedValueOnce(
          spent as never
        )
      }
    ]
    for (const fail of failures) {
      resetPdsClientKeyCacheForTests()
      withUri(() => jwks(jwkOf(key)))
      await expect(verify(await sign(key))).resolves.toBe(CLIENT)
      vi.setSystemTime(Date.now() + 11 * MINUTE)
      fail()
      // A key it does not publish cannot push the good one out either.
      await expect(
        verify(await sign(other, { header: { kid: 'k9' } }))
      ).rejects.toMatchObject(refusal)
      respond(down)
      await expect(verify(await sign(key))).resolves.toBe(CLIENT)
      vi.setSystemTime(Date.now() + 50 * MINUTE)
      await expect(verify(await sign(key))).rejects.toMatchObject(refusal)
    }
    for (const revoke of [
      () => publish(),
      () => withUri(() => jwks()),
      () => withUri(() => ({ statusCode: 404, body: '' })),
      () => respond(() => ({ statusCode: 404, body: '' }))
    ]) {
      resetPdsClientKeyCacheForTests()
      publish(jwkOf(key))
      await expect(verify(await sign(key))).resolves.toBe(CLIENT)
      vi.setSystemTime(Date.now() + 11 * MINUTE)
      revoke()
      await expect(verify(await sign(key))).rejects.toMatchObject(refusal)
      respond(down)
      vi.setSystemTime(Date.now() + 2 * MINUTE)
      await expect(verify(await sign(key))).rejects.toMatchObject(refusal)
    }
  })

  it('pays for each read, at each host asked', async () => {
    await verify(await sign(key))
    await verify(await sign(key))
    expect(vi.mocked(consumePdsSpaceLookupRateLimit).mock.calls).toEqual([
      [database, REQ, ABOUT, { host: 'app.example' }]
    ])
    expect(consumePdsSpaceLookupHostRateLimit).not.toHaveBeenCalled()
    resetPdsClientKeyCacheForTests()
    respond(() => document({ jwks_uri: 'https://keys.example/jwks.json' }))
    await expect(verify(await sign(key))).rejects.toMatchObject(refusal)
    expect(vi.mocked(consumePdsSpaceLookupHostRateLimit).mock.calls).toEqual([
      [database, REQ, { host: 'keys.example' }]
    ])
  })

  it('answers 429, and not that an app has no keys, when the host of its keys has no lookup left', async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] })
    const hostSpent = () => {
      vi.mocked(consumePdsSpaceLookupHostRateLimit).mockResolvedValue(
        spent as never
      )
      vi.mocked(checkPdsSpaceLookupRateLimit).mockImplementation(
        async (_database, _req, _did, hosts) =>
          hosts.some((at) => at !== 'plcDirectory' && at.host.includes('keys'))
            ? (spent as never)
            : null
      )
    }
    respond((url) =>
      url.includes('keys.example')
        ? { statusCode: 200, body: JSON.stringify({ keys: [jwkOf(key)] }) }
        : document({ jwks_uri: 'https://keys.example/jwks.json' })
    )
    hostSpent()
    await expect(verify(await sign(key))).rejects.toMatchObject(tooMany)
    vi.mocked(consumePdsSpaceLookupHostRateLimit).mockResolvedValue({
      allowed: true
    } as never)
    await expect(verify(await sign(key))).resolves.toBe(CLIENT)

    hostSpent()
    const forgeries = async () => {
      for (const token of [
        await sign(other),
        await sign(other, { header: { kid: 'k9' } }),
        await sign(other, { header: { kid: 'k9' } })
      ]) {
        await expect(verify(token)).rejects.toMatchObject(tooMany)
      }
    }
    await forgeries()
    vi.setSystemTime(Date.now() + 11 * MINUTE)
    await expect(verify(await sign(key))).resolves.toBe(CLIENT)
    await forgeries()
  })

  it('goes on with the last keys once the lookups are spent, and says the same 429 to the rest', async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] })
    await verify(await sign(key))
    spendLookups()
    const again = async () => {
      await expect(verify(await sign(key))).resolves.toBe(CLIENT)
      // Whether or not an app is remembered is not told.
      for (const token of [
        await sign(other),
        await sign(other, { header: { kid: 'k9' } }),
        await sign(key, {
          claims: {
            iss: 'https://unknown.example/c.json',
            sub: 'https://unknown.example/c.json'
          }
        })
      ]) {
        await expect(verify(token)).rejects.toMatchObject(tooMany)
      }
    }
    await again()
    vi.setSystemTime(Date.now() + 11 * MINUTE)
    await again()
    expect(reads()).toBe(1)
    vi.setSystemTime(Date.now() + 49 * MINUTE)
    await expect(verify(await sign(key))).rejects.toMatchObject(tooMany)
  })
})
