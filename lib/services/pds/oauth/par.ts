import crypto from 'node:crypto'

import { getPdsConfig, getPdsSessionKeys } from '@/lib/config/blueskyPds'
import type { Database } from '@/lib/database/types'
import { normalizeServedDomainChoice } from '@/lib/utils/host'

import { authenticatePdsOAuthClient } from './clientAuth'
import { resolvePdsOAuthClient } from './clientMetadata'
import { verifyDpopProof } from './dpop'
import { PdsOAuthError, invalidDpopProofError } from './errors'
import { PdsLexiconError } from './permissionSets'
import {
  PDS_OAUTH_MAX_GRANTED_SCOPE_LENGTH,
  type PdsOAuthGrant,
  PdsUnsupportedScopeError,
  buildPdsOAuthGrant,
  findUnsupportedPdsOAuthScope
} from './scopes'

/**
 * The fixed scopes this server advertises. Granular permissions (`repo:`,
 * `rpc:`, `blob:`, `account:`, `identity:`, `include:`) are served too.
 */
export const PDS_OAUTH_SUPPORTED_SCOPES: readonly string[] = [
  'atproto',
  'transition:generic',
  'transition:chat.bsky',
  'transition:email'
]

/** A pushed authorization request's lifetime (5 minutes). */
export const PDS_OAUTH_PAR_TTL_SECONDS = 300

const REQUEST_URI_PREFIX = 'urn:ietf:params:oauth:request_uri:'
const RESPONSE_MODES = ['query', 'fragment']

const invalidRequest = (message: string) =>
  new PdsOAuthError('invalid_request', message)

const invalidScope = (message: string) =>
  new PdsOAuthError('invalid_scope', message)

const parseScopes = (value: string | null): string[] =>
  (value ?? '').split(' ').filter(Boolean)

// Whether `domain` serves atproto Spaces: its `spaces.enabled` flag, read now.
// Which accounts may use them is decided at the code exchange and per call.
const servesSpaces = (domain: string): boolean => {
  const normalized = normalizeServedDomainChoice(domain)
  const entry = normalized ? getPdsConfig()?.[normalized] : undefined
  return entry?.spaces.enabled ?? false
}

/**
 * Validates a pushed authorization request and stores it: the client is
 * authenticated, the request is bound to the DPoP proof's key, and the
 * parameters are checked (code response, S256 PKCE, a registered redirect URI,
 * supported scopes the client may ask for, a state). Answers the `request_uri`
 * the authorize endpoint and the consent page use.
 */
export const handlePdsOAuthPar = async ({
  database,
  domain,
  issuer,
  params,
  dpopProof,
  method,
  url,
  now = Date.now()
}: {
  database: Database
  domain: string
  issuer: string
  params: URLSearchParams
  dpopProof: string | null
  method: string
  url: string
  now?: number
}): Promise<{ requestUri: string; expiresIn: number }> => {
  const clientId = params.get('client_id')
  if (!clientId) throw invalidRequest('client_id is required')
  const client = await resolvePdsOAuthClient(clientId)

  // The DPoP proof first: a `use_dpop_nonce` answer must not spend a
  // private_key_jwt assertion's jti, because the client retries the same body.
  if (!dpopProof) throw invalidDpopProofError('DPoP proof is required')
  const keys = getPdsSessionKeys()
  if (!keys) throw invalidRequest('OAuth is not configured')
  const { jkt } = await verifyDpopProof({
    database,
    proof: dpopProof,
    method,
    url,
    keys,
    now
  })

  const clientAuth = await authenticatePdsOAuthClient({
    database,
    client,
    issuer,
    params,
    now
  })

  if (params.get('response_type') !== 'code') {
    throw invalidRequest('response_type must be code')
  }
  const codeChallenge = params.get('code_challenge')
  if (
    !codeChallenge ||
    !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge) ||
    params.get('code_challenge_method') !== 'S256'
  ) {
    throw invalidRequest(
      'code_challenge with code_challenge_method S256 is required'
    )
  }

  const redirectUris = client.metadata.redirect_uris as readonly string[]
  const requestedRedirect = params.get('redirect_uri')
  if (!requestedRedirect && redirectUris.length > 1) {
    throw invalidRequest('redirect_uri is required for this client')
  }
  const redirectUri = requestedRedirect ?? redirectUris[0]
  if (!redirectUri || !redirectUris.includes(redirectUri)) {
    throw invalidRequest('redirect_uri is not registered for this client')
  }

  const dpopJkt = params.get('dpop_jkt')
  if (dpopJkt !== null && dpopJkt !== jkt) {
    throw invalidRequest('dpop_jkt does not match the DPoP proof')
  }

  const scopes = parseScopes(params.get('scope'))
  if (!scopes.includes('atproto')) {
    throw invalidScope('scope must include atproto')
  }
  const spaces = servesSpaces(domain)
  const unsupported = findUnsupportedPdsOAuthScope(scopes, { spaces })
  if (unsupported) throw invalidScope(unsupported)
  const clientScopes = parseScopes(client.metadata.scope ?? null)
  if (scopes.some((scope) => !clientScopes.includes(scope))) {
    throw invalidScope('scope is not allowed by the client')
  }
  const state = params.get('state')
  if (!state) throw invalidRequest('state is required')
  if (state.length > 2048) throw invalidRequest('state is too long')

  const responseMode = params.get('response_mode')
  if (responseMode !== null && !RESPONSE_MODES.includes(responseMode)) {
    throw invalidRequest('response_mode must be query or fragment')
  }

  const loginHint = params.get('login_hint')
  if (loginHint !== null && loginHint.length > 2048) {
    throw invalidRequest('login_hint is too long')
  }
  // Each permission set and space type is read once, here: the screen, the
  // approval and the session all use this, so a lexicon changed later never
  // widens what was shown.
  let grant: PdsOAuthGrant
  try {
    grant = await buildPdsOAuthGrant(scopes.join(' '), { spaces })
  } catch (error) {
    if (
      error instanceof PdsLexiconError ||
      error instanceof PdsUnsupportedScopeError
    ) {
      throw invalidScope(error.message)
    }
    throw error
  }
  const grantedScope = grant.scope
  // Every access token carries it: a grant past this would not fit a header.
  if (grantedScope.length > PDS_OAUTH_MAX_GRANTED_SCOPE_LENGTH) {
    throw invalidScope('This app asks for more permissions than can be granted')
  }

  const prompt = params.get('prompt')
  const id = `req-${crypto.randomBytes(16).toString('base64url')}`
  await database.createPdsOAuthRequest({
    id,
    domain,
    clientId,
    clientAuth,
    parameters: {
      response_type: 'code',
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      redirect_uri: redirectUri,
      scope: scopes.join(' '),
      granted_scope: grantedScope,
      // The space types' titles the screen shows beside their NSIDs.
      ...(Object.keys(grant.spaceTitles).length > 0
        ? { space_titles: grant.spaceTitles }
        : {}),
      state,
      ...(loginHint ? { login_hint: loginHint } : {}),
      ...(responseMode ? { response_mode: responseMode } : {}),
      ...(prompt ? { prompt } : {})
    },
    dpopJkt: jkt,
    expiresAt: now + PDS_OAUTH_PAR_TTL_SECONDS * 1000
  })
  return {
    requestUri: `${REQUEST_URI_PREFIX}${id}`,
    expiresIn: PDS_OAUTH_PAR_TTL_SECONDS
  }
}

/** The request id of a `urn:ietf:params:oauth:request_uri:` value, or null. */
export const parsePdsOAuthRequestUri = (value: string): string | null =>
  value.startsWith(REQUEST_URI_PREFIX)
    ? value.slice(REQUEST_URI_PREFIX.length) || null
    : null
