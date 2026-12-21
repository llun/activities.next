import {
  type JWK,
  SignJWT,
  calculateJwkThumbprint,
  exportJWK,
  generateKeyPair
} from 'jose'
import crypto from 'node:crypto'

import { getPdsSessionKeys } from '@/lib/config/blueskyPds'
import type { Database } from '@/lib/database/types'
import { getDpopNonce } from '@/lib/services/pds/oauth/dpop'

export const TEST_DOMAIN = 'social.example'
export const TEST_PDS_HOSTNAME = `pds.${TEST_DOMAIN}`
export const TEST_ISSUER = `https://${TEST_PDS_HOSTNAME}`

/** Sets the PDS config and session keys the OAuth services read. */
export const setPdsOAuthEnv = ({
  enabled = true,
  oauth = true,
  clientSignIn = true,
  keys = true,
  spaces
}: {
  enabled?: boolean
  oauth?: boolean
  clientSignIn?: boolean
  keys?: boolean
  /** The domain's `spaces` value; left out, Spaces are off. */
  spaces?: unknown
} = {}): void => {
  process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
    [TEST_DOMAIN]: {
      enabled,
      hostname: TEST_PDS_HOSTNAME,
      clientSignIn,
      oauth,
      ...(spaces === undefined ? {} : { spaces })
    }
  })
  if (keys) {
    process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS = JSON.stringify([
      { kid: 'k1', secret: crypto.randomBytes(32).toString('base64') }
    ])
  } else {
    delete process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS
  }
}

/** A database whose `consumeRateLimit` spends each key once. */
export const createRateLimitDatabase = (): Database => {
  const spent = new Set<string>()
  return {
    consumeRateLimit: async ({ key }: { key: string }) => {
      const allowed = !spent.has(key)
      spent.add(key)
      return {
        allowed,
        retryAfterSeconds: 0,
        limit: 1,
        remaining: 0,
        resetAt: 0,
        durationSeconds: 60
      }
    }
  } as unknown as Database
}

export type DpopKey = { privateKey: CryptoKey; jwk: JWK; jkt: string }

export const generateDpopKey = async (): Promise<DpopKey> => {
  const { publicKey, privateKey } = await generateKeyPair('ES256', {
    extractable: true
  })
  const jwk = await exportJWK(publicKey)
  const jkt = await calculateJwkThumbprint(jwk, 'sha256')
  return { privateKey, jwk, jkt }
}

/** The nonce the server currently accepts. */
export const currentDpopNonce = (): string => {
  const keys = getPdsSessionKeys()
  if (!keys) throw new Error('Session keys are not set')
  return getDpopNonce(keys)
}

export const makeDpopProof = async ({
  key,
  method,
  url,
  nonce,
  accessToken,
  iat = Math.floor(Date.now() / 1000),
  jti = crypto.randomUUID(),
  typ = 'dpop+jwt',
  alg = 'ES256',
  jwk = key.jwk,
  claims = {}
}: {
  key: DpopKey
  method: string
  url: string
  nonce: string
  accessToken?: string
  iat?: number
  jti?: string
  typ?: string
  alg?: string
  jwk?: JWK
  claims?: Record<string, unknown>
}): Promise<string> => {
  const payload: Record<string, unknown> = {
    htm: method,
    htu: url,
    iat,
    jti,
    nonce,
    ...claims
  }
  if (accessToken) {
    payload.ath = crypto
      .createHash('sha256')
      .update(accessToken)
      .digest('base64url')
  }
  return new SignJWT(payload)
    .setProtectedHeader({ typ, alg, jwk })
    .sign(key.privateKey)
}
