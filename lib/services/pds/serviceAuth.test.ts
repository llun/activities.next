import { P256Keypair, Secp256k1Keypair, verifySignature } from '@atproto/crypto'

import {
  SERVICE_AUTH_TTL_SECONDS,
  createServiceAuthToken,
  isServiceAuthSignedBy
} from '@/lib/services/pds/serviceAuth'

const decode = (part: string) =>
  JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))

describe('createServiceAuthToken', () => {
  it('signs a compact ES256K JWT bound to the method, verifiable with the repo key', async () => {
    const keypair = await Secp256k1Keypair.create()
    const now = Date.UTC(2026, 10, 25, 12, 0, 0)
    const token = await createServiceAuthToken({
      keypair,
      iss: 'did:plc:alice',
      aud: 'did:web:api.bsky.app',
      lxm: 'app.bsky.feed.getTimeline',
      now
    })

    const parts = token.split('.')
    expect(parts).toHaveLength(3)
    const [header, payload, signature] = parts
    expect(decode(header)).toEqual({ typ: 'JWT', alg: 'ES256K' })
    const claims = decode(payload)
    expect(claims).toMatchObject({
      iss: 'did:plc:alice',
      aud: 'did:web:api.bsky.app',
      lxm: 'app.bsky.feed.getTimeline',
      iat: now / 1000,
      exp: now / 1000 + SERVICE_AUTH_TTL_SECONDS
    })
    expect(claims.exp - claims.iat).toBe(60)
    expect(claims.jti).toMatch(/^[0-9a-f]{32}$/)

    const signatureBytes = Buffer.from(signature, 'base64url')
    // Compact r||s, not DER.
    expect(signatureBytes).toHaveLength(64)
    expect(
      await verifySignature(
        keypair.did(),
        Buffer.from(`${header}.${payload}`, 'utf8'),
        signatureBytes
      )
    ).toBe(true)
    const other = await Secp256k1Keypair.create()
    expect(
      await verifySignature(
        other.did(),
        Buffer.from(`${header}.${payload}`, 'utf8'),
        signatureBytes
      )
    ).toBe(false)
  })

  it('gives every token its own jti and expiry from now', async () => {
    const keypair = await Secp256k1Keypair.create()
    const input = { keypair, iss: 'did:plc:a', aud: 'did:web:x', lxm: 'x.y.z' }
    const first = decode(
      (await createServiceAuthToken({ ...input, now: 1_000_000 })).split('.')[1]
    )
    const second = decode(
      (await createServiceAuthToken({ ...input, now: 1_030_500 })).split('.')[1]
    )
    expect(first.jti).not.toBe(second.jti)
    expect(first.exp).toBe(1060)
    expect(second.exp).toBe(1090)
  })
})

describe('isServiceAuthSignedBy', () => {
  // The order of each curve: `n - s` is the other valid signature.
  const ORDERS = {
    ES256: 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n,
    ES256K: 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n
  }
  const flipS = (signature: Uint8Array, alg: keyof typeof ORDERS) => {
    const s = BigInt(`0x${Buffer.from(signature.slice(32)).toString('hex')}`)
    const flipped = (ORDERS[alg] - s).toString(16).padStart(64, '0')
    return Buffer.concat([signature.slice(0, 32), Buffer.from(flipped, 'hex')])
  }

  it('takes the signature of the key and algorithm alone, a high-S one only when asked', async () => {
    const signingInput = 'header.claims'
    for (const [alg, keypair] of [
      ['ES256', await P256Keypair.create()],
      ['ES256K', await Secp256k1Keypair.create()]
    ] as const) {
      const bytes = await keypair.sign(Buffer.from(signingInput))
      const signed = {
        signingInput,
        signature: Buffer.from(bytes).toString('base64url')
      }
      const highS = {
        signingInput,
        signature: flipS(bytes, alg).toString('base64url')
      }
      const other = alg === 'ES256' ? 'ES256K' : 'ES256'
      const check = isServiceAuthSignedBy
      expect(await check(signed, keypair.did(), { alg })).toBe(true)
      expect(await check(highS, keypair.did(), { alg })).toBe(false)
      expect(
        await check(highS, keypair.did(), { alg, allowMalleable: true })
      ).toBe(true)
      expect(await check(signed, keypair.did(), { alg: other })).toBe(false)
      expect(
        await check(
          { ...signed, signingInput: 'header.other' },
          keypair.did(),
          {
            alg,
            allowMalleable: true
          }
        )
      ).toBe(false)
      expect(
        await check({ signingInput, signature: 'n/a' }, keypair.did(), { alg })
      ).toBe(false)
      expect(await check(signed, 'did:key:zJunk', { alg })).toBe(false)
    }
  })
})
