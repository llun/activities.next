import { exportJWK } from 'jose'

import { type PdsSessionKeys, getPdsSessionKeys } from '@/lib/config/blueskyPds'
import type { Database } from '@/lib/database/types'

import { verifyDpopProof } from './dpop'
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
})
