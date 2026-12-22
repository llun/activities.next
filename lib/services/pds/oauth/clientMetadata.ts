import {
  type OAuthClientMetadata,
  oauthClientIdDiscoverableSchema,
  oauthClientMetadataSchema,
  parseAtprotoLoopbackClientId
} from '@atproto/oauth-types'
import type { JWK } from 'jose'

import { isTransientStatus } from '@/lib/services/pds/outsideService'
import { logger } from '@/lib/utils/logger'
import { safeRemoteFetch } from '@/lib/utils/safeRemoteFetch'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { PdsOAuthClientUnavailableError, invalidClientError } from './errors'
import { isPublicJwk } from './jose'

const CLIENT_METADATA_MAX_BYTES = 64 * 1024
const CLIENT_METADATA_TIMEOUT_MS = 5_000
const CLIENT_CACHE_TTL_MS = 10 * 60_000
const CLIENT_CACHE_MAX = 100
const LOOPBACK_CLIENT_ID = 'http://localhost'

export type PdsOAuthClient = {
  clientId: string
  metadata: OAuthClientMetadata
}

const cache = new Map<string, { client: PdsOAuthClient; expiresAt: number }>()

const getCached = (clientId: string): PdsOAuthClient | null => {
  const entry = cache.get(clientId)
  if (!entry) return null
  if (entry.expiresAt <= Date.now()) {
    cache.delete(clientId)
    return null
  }
  return entry.client
}

const setCached = (clientId: string, client: PdsOAuthClient): void => {
  if (cache.size >= CLIENT_CACHE_MAX) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(clientId, {
    client,
    expiresAt: Date.now() + CLIENT_CACHE_TTL_MS
  })
}

/** Test helper: forget every cached client document. */
export const resetPdsOAuthClientCacheForTests = (): void => {
  cache.clear()
}

const isLoopbackUrl = (url: URL): boolean =>
  url.protocol === 'http:' &&
  (url.hostname === '127.0.0.1' ||
    url.hostname === '[::1]' ||
    url.hostname === '::1')

const isAllowedRedirectUri = (
  uri: string,
  applicationType: 'web' | 'native',
  clientUrl: URL
): boolean => {
  let url: URL
  try {
    url = new URL(uri)
  } catch {
    return false
  }
  // A redirect URI carries no fragment and no credentials.
  if (url.hash || url.username || url.password) return false
  if (applicationType === 'web') {
    return url.protocol === 'https:' && url.origin === clientUrl.origin
  }
  if (isLoopbackUrl(url)) return true
  const reversedHost = clientUrl.hostname.split('.').reverse().join('.')
  return url.protocol === `${reversedHost}:`
}

const validateClientMetadata = (
  clientId: string,
  metadata: OAuthClientMetadata
): void => {
  if (metadata.client_id !== clientId) throw invalidClientError()
  if (metadata.dpop_bound_access_tokens !== true) throw invalidClientError()
  const scopes = (metadata.scope ?? '').split(' ').filter(Boolean)
  if (!scopes.includes('atproto')) throw invalidClientError()
  if (!metadata.grant_types.includes('authorization_code')) {
    throw invalidClientError()
  }
  if (
    metadata.response_types.length !== 1 ||
    metadata.response_types[0] !== 'code'
  ) {
    throw invalidClientError()
  }
  if (metadata.redirect_uris.length === 0) throw invalidClientError()
  const clientUrl = new URL(clientId)
  for (const uri of metadata.redirect_uris) {
    if (!isAllowedRedirectUri(uri, metadata.application_type, clientUrl)) {
      throw invalidClientError()
    }
  }
  const method = metadata.token_endpoint_auth_method
  if (method !== 'none' && method !== 'private_key_jwt') {
    throw invalidClientError()
  }
  if (method === 'private_key_jwt') {
    const alg = metadata.token_endpoint_auth_signing_alg
    if (alg !== 'ES256' && alg !== 'ES256K') throw invalidClientError()
    if (!metadata.jwks && !metadata.jwks_uri) throw invalidClientError()
  }
}

const resolveLoopbackClient = (clientId: string): PdsOAuthClient => {
  let parsed: ReturnType<typeof parseAtprotoLoopbackClientId>
  try {
    parsed = parseAtprotoLoopbackClientId(clientId)
  } catch {
    throw invalidClientError()
  }
  const metadata = {
    client_id: clientId,
    application_type: 'native',
    redirect_uris: parsed.redirect_uris,
    response_types: ['code'],
    grant_types: ['authorization_code', 'refresh_token'],
    scope: parsed.scope,
    token_endpoint_auth_method: 'none',
    dpop_bound_access_tokens: true
  } as unknown as OAuthClientMetadata
  return { clientId, metadata }
}

const fetchClientMetadata = async (
  clientId: string
): Promise<PdsOAuthClient> => {
  // The client id is a discoverable metadata URL: https, a path, no
  // credentials, fragment, IP host or non-canonical form. Checked before any
  // fetch, so a bad id never reaches the network.
  if (!oauthClientIdDiscoverableSchema.safeParse(clientId).success) {
    throw invalidClientError()
  }
  let url: URL
  try {
    url = new URL(clientId)
  } catch {
    throw invalidClientError()
  }
  if (url.protocol !== 'https:') throw invalidClientError()

  let response: Awaited<ReturnType<typeof safeRemoteFetch>>
  try {
    response = await safeRemoteFetch({
      url: clientId,
      method: 'GET',
      headers: { Accept: 'application/json' },
      maxBodyBytes: CLIENT_METADATA_MAX_BYTES,
      maxRedirects: 0,
      timeoutInMilliseconds: CLIENT_METADATA_TIMEOUT_MS
    })
  } catch (error) {
    logger.warn({
      message: 'atproto OAuth client metadata fetch failed',
      clientId,
      err: toLoggableError(error)
    })
    throw new PdsOAuthClientUnavailableError()
  }
  if (isTransientStatus(response.statusCode)) {
    throw new PdsOAuthClientUnavailableError()
  }
  if (response.statusCode !== 200) throw invalidClientError()
  const body = response.body

  let json: unknown
  try {
    json = JSON.parse(body)
  } catch {
    throw new PdsOAuthClientUnavailableError()
  }
  const parsed = oauthClientMetadataSchema.safeParse(json)
  if (!parsed.success) throw invalidClientError()
  validateClientMetadata(clientId, parsed.data)
  return { clientId, metadata: parsed.data }
}

/**
 * Resolves a client ID to its metadata document: an https URL fetched through
 * `safeRemoteFetch`, or the atproto loopback form (`http://localhost` with
 * optional `redirect_uri` and `scope` query parameters). Good documents are
 * cached in memory for ten minutes.
 */
export const resolvePdsOAuthClient = async (
  clientId: string
): Promise<PdsOAuthClient> => {
  const cached = getCached(clientId)
  if (cached) return cached
  return readPdsOAuthClient(clientId)
}

/**
 * As `resolvePdsOAuthClient`, but the document as it is now, for a caller that
 * remembers what it reads. `PdsOAuthClientUnavailableError` when the client's
 * site could not say.
 */
export const readPdsOAuthClient = async (
  clientId: string
): Promise<PdsOAuthClient> => {
  const client = clientId.startsWith(LOOPBACK_CLIENT_ID)
    ? resolveLoopbackClient(clientId)
    : await fetchClientMetadata(clientId)
  setCached(clientId, client)
  return client
}

/** The client's signing keys, from its inline `jwks` or its `jwks_uri`. */
export const getClientJwks = async (client: PdsOAuthClient): Promise<JWK[]> =>
  (await readClientJwks(client)) ?? []

/** Those keys, or undefined when its `jwks_uri` could not say. */
export const readClientJwks = async (
  client: PdsOAuthClient
): Promise<JWK[] | undefined> => {
  if (client.metadata.jwks) {
    return (client.metadata.jwks.keys as JWK[]).filter(isPublicJwk)
  }
  if (!client.metadata.jwks_uri) return []
  try {
    const response = await safeRemoteFetch({
      url: client.metadata.jwks_uri,
      method: 'GET',
      headers: { Accept: 'application/json' },
      maxBodyBytes: CLIENT_METADATA_MAX_BYTES,
      maxRedirects: 0,
      timeoutInMilliseconds: CLIENT_METADATA_TIMEOUT_MS
    })
    if (isTransientStatus(response.statusCode)) return undefined
    if (response.statusCode !== 200) return []
    const parsed: unknown = JSON.parse(response.body)
    const keys =
      typeof parsed === 'object' && parsed !== null
        ? (parsed as { keys?: unknown }).keys
        : undefined
    // Public keys only: a JWKS with a private or symmetric key is not one a
    // client signs assertions with.
    return Array.isArray(keys) ? keys.filter(isPublicJwk) : []
  } catch (error) {
    logger.warn({
      message: 'atproto OAuth client jwks_uri fetch failed',
      clientId: client.clientId,
      err: toLoggableError(error)
    })
    return undefined
  }
}
