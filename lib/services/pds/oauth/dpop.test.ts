import { exportJWK } from 'jose'

import { type PdsSessionKeys, getPdsSessionKeys } from '@/lib/config/blueskyPds'
import { createInMemoryRateLimitDatabase } from '@/lib/database/testing/inMemoryRateLimit'
import type { Database } from '@/lib/database/types'

import { PROOF_MAX_SKEW_SECONDS, getDpopNonce, verifyDpopProof } from './dpop'
import { PdsOAuthDpopNonceError } from './errors'
import {
  type DpopKey,
  createRateLimitDatabase,
  currentDpopNonce,
  generateDpopKey,
  makeDpopProof,
  setPdsOAuthEnv
} from './fixtures/testSupport'

const URL = 'https://pds.social.example/api/atproto-oauth/par'

describe('verifyDpopProof', () => {
  let database: Database
  let keys: PdsSessionKeys
  let key: DpopKey

  beforeEach(async () => {
    setPdsOAuthEnv()
    database = createRateLimitDatabase()
    keys = getPdsSessionKeys()!
    key = await generateDpopKey()
  })

  const verify = (
    proof: string,
    overrides: { accessToken?: string; method?: string; url?: string } = {}
  ) =>
    verifyDpopProof({
      database,
      proof,
      method: 'POST',
      url: URL,
      keys,
      ...overrides
    })

  it('accepts a valid proof and returns its key thumbprint', async () => {
    const proof = await makeDpopProof({
      key,
      method: 'POST',
      url: URL,
      nonce: currentDpopNonce()
    })
    await expect(verify(proof)).resolves.toMatchObject({ jkt: key.jkt })
  })

  it('refuses a replayed jti', async () => {
    const jti = 'replayed'
    const proof = await makeDpopProof({
      key,
      method: 'POST',
      url: URL,
      nonce: currentDpopNonce(),
      jti
    })
    await expect(verify(proof)).resolves.toBeDefined()
    await expect(verify(proof)).rejects.toMatchObject({
      error: 'invalid_dpop_proof'
    })
  })

  it('refuses a proof for another method', async () => {
    const proof = await makeDpopProof({
      key,
      method: 'GET',
      url: URL,
      nonce: currentDpopNonce()
    })
    await expect(verify(proof)).rejects.toMatchObject({
      error: 'invalid_dpop_proof'
    })
  })

  it('refuses a proof for another URL', async () => {
    const proof = await makeDpopProof({
      key,
      method: 'POST',
      url: 'https://pds.social.example/api/atproto-oauth/token',
      nonce: currentDpopNonce()
    })
    await expect(verify(proof)).rejects.toMatchObject({
      error: 'invalid_dpop_proof'
    })
  })

  it('refuses a resource proof whose ath does not match the token', async () => {
    const proof = await makeDpopProof({
      key,
      method: 'POST',
      url: URL,
      nonce: currentDpopNonce(),
      accessToken: 'another-token'
    })
    await expect(
      verify(proof, { accessToken: 'the-token' })
    ).rejects.toMatchObject({ error: 'invalid_dpop_proof' })
  })

  it('refuses a stale nonce with use_dpop_nonce', async () => {
    const proof = await makeDpopProof({
      key,
      method: 'POST',
      url: URL,
      nonce: 'stale'
    })
    await expect(verify(proof)).rejects.toBeInstanceOf(PdsOAuthDpopNonceError)
  })

  it('refuses a proof carrying a private key in its header', async () => {
    const privateJwk = await exportJWK(key.privateKey)
    const proof = await makeDpopProof({
      key,
      method: 'POST',
      url: URL,
      nonce: currentDpopNonce(),
      jwk: privateJwk
    })
    await expect(verify(proof)).rejects.toMatchObject({
      error: 'invalid_dpop_proof'
    })
  })

  it('refuses a proof with the wrong typ', async () => {
    const proof = await makeDpopProof({
      key,
      method: 'POST',
      url: URL,
      nonce: currentDpopNonce(),
      typ: 'jwt'
    })
    await expect(verify(proof)).rejects.toMatchObject({
      error: 'invalid_dpop_proof'
    })
  })

  describe('client clock skew', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    const nowSeconds = () => Math.floor(Date.now() / 1000)

    it.each([-60, 60])(
      'accepts a proof whose iat is %i s off with a fresh nonce',
      async (offset) => {
        const proof = await makeDpopProof({
          key,
          method: 'POST',
          url: URL,
          nonce: currentDpopNonce(),
          iat: nowSeconds() + offset
        })
        await expect(verify(proof)).resolves.toMatchObject({ jkt: key.jkt })
      }
    )

    it.each([-1, 1])(
      'refuses a proof whose iat is past the skew window (sign %i)',
      async (sign) => {
        const proof = await makeDpopProof({
          key,
          method: 'POST',
          url: URL,
          nonce: currentDpopNonce(),
          iat: nowSeconds() + sign * (PROOF_MAX_SKEW_SECONDS + 1)
        })
        await expect(verify(proof)).rejects.toMatchObject({
          error: 'invalid_dpop_proof'
        })
      }
    )

    it('refuses a replay for as long as the skewed proof stays acceptable', async () => {
      database = createInMemoryRateLimitDatabase() as unknown as Database
      // The start of a nonce window, so the nonce is still valid 100 s later.
      const start = Math.ceil(Date.now() / 60_000) * 60_000
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(start)
      const proof = await makeDpopProof({
        key,
        method: 'POST',
        url: URL,
        nonce: getDpopNonce(keys, start),
        iat: start / 1000 - 60,
        jti: 'skewed-replay'
      })
      await expect(verify(proof)).resolves.toBeDefined()

      vi.setSystemTime(start + 100_000)
      await expect(verify(proof)).rejects.toMatchObject({
        error: 'invalid_dpop_proof'
      })
    })
  })
})
