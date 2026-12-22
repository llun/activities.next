import { P256Keypair, Secp256k1Keypair } from '@atproto/crypto'
import crypto from 'node:crypto'

import type { Database } from '@/lib/database/types'
import {
  getClientJwks,
  resolvePdsOAuthClient
} from '@/lib/services/pds/oauth/clientMetadata'
import { createRateLimitDatabase } from '@/lib/services/pds/oauth/fixtures/testSupport'
import { consumePdsSpaceLookupRateLimit } from '@/lib/services/pds/rateLimit'

import {
  resetPdsClientKeyCacheForTests,
  verifyPdsClientAttestation
} from './clientAttestation'

vi.mock('@/lib/services/pds/oauth/clientMetadata', () => ({
  resolvePdsOAuthClient: vi.fn(),
  getClientJwks: vi.fn()
}))
vi.mock('@/lib/services/pds/rateLimit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/services/pds/rateLimit')>()),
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
  const publish = (...keys: Record<string, unknown>[]) =>
    vi.mocked(getClientJwks).mockResolvedValue(keys as never)
  const refusal = { code: 'InvalidClientAttestation', statusCode: 400 }

  beforeAll(async () => {
    key = await P256Keypair.create()
    other = await P256Keypair.create()
  })

  beforeEach(() => {
    database = createRateLimitDatabase()
    resetPdsClientKeyCacheForTests()
    vi.resetAllMocks()
    vi.mocked(resolvePdsOAuthClient).mockResolvedValue({} as never)
    vi.mocked(consumePdsSpaceLookupRateLimit).mockResolvedValue({
      allowed: true
    } as never)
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
    expect(resolvePdsOAuthClient).not.toHaveBeenCalled()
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
    vi.mocked(resolvePdsOAuthClient).mockRejectedValue(new Error('down'))
    await expect(verify(await sign(key))).rejects.toMatchObject(refusal)
  })

  it('remembers the keys for ten minutes, and reads them again once for a new one', async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] })
    const reads = () => vi.mocked(getClientJwks).mock.calls.length
    await verify(await sign(key))
    vi.setSystemTime(Date.now() + 10 * MINUTE - 1000)
    await verify(await sign(key))
    expect(reads()).toBe(1)
    publish(jwkOf(key), jwkOf(other, { kid: 'k2' }))
    await expect(
      verify(await sign(other, { header: { kid: 'k2' } }))
    ).resolves.toBe(CLIENT)
    expect(reads()).toBe(2)
    await expect(
      verify(await sign(other, { header: { kid: 'k3' } }))
    ).rejects.toMatchObject(refusal)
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

  it('pays for each read, and makes none once the lookups are spent', async () => {
    await verify(await sign(key))
    await verify(await sign(key))
    expect(vi.mocked(consumePdsSpaceLookupRateLimit).mock.calls).toEqual([
      [database, REQ, ABOUT]
    ])
    resetPdsClientKeyCacheForTests()
    vi.mocked(getClientJwks).mockClear()
    vi.mocked(consumePdsSpaceLookupRateLimit).mockResolvedValue({
      allowed: false,
      retryAfterSeconds: 1
    } as never)
    await expect(verify(await sign(key))).rejects.toMatchObject({
      statusCode: 429
    })
    expect(getClientJwks).not.toHaveBeenCalled()
  })
})
