import crypto from 'node:crypto'

import {
  type PdsSessionKeys,
  getPdsConfig,
  getPdsSessionKeys
} from '@/lib/config/blueskyPds'
import type {
  PdsAppPassword,
  PdsReplacedRefreshToken,
  PdsSession
} from '@/lib/database/domains/pds/types'
import type { Database } from '@/lib/database/types'
import { normalizeServedDomainChoice } from '@/lib/utils/host'
import { logger } from '@/lib/utils/logger'

import {
  PdsAccountNotFoundError,
  PdsAccountTakedownError,
  PdsExpiredTokenError,
  PdsInvalidTokenError,
  PdsSessionKeysMissingError
} from './errors'
import { withPdsRepoLock } from './lock'
import {
  type PdsSessionStatus,
  getHostedSessionPrincipal,
  pdsAccountStatusError
} from './principal'

/** An access token's lifetime (120 minutes, as Bluesky's PDS). */
export const PDS_ACCESS_TOKEN_TTL_SECONDS = 120 * 60
/** A refresh token's lifetime (90 days), renewed on each refresh as the reference PDS does. */
export const PDS_REFRESH_TOKEN_TTL_SECONDS = 90 * 24 * 60 * 60
/**
 * How long a replaced refresh token still gets an answer (a new access token
 * and the refresh token that replaced it, without rotating) instead of
 * `ExpiredToken` (2 hours, matching Bluesky's PDS).
 */
export const PDS_REFRESH_GRACE_MS = 2 * 60 * 60 * 1000

const ACCESS_TYP = 'at+jwt'
const REFRESH_TYP = 'refresh+jwt'
const SCOPE_APP_PASS = 'com.atproto.appPass'
const SCOPE_APP_PASS_PRIVILEGED = 'com.atproto.appPassPrivileged'
const SCOPE_REFRESH = 'com.atproto.refresh'
// A taken-down account's session, as on Bluesky's PDS: its access token only
// reads its own status (getSession), and its refresh token signs out or, while
// the account stays taken down, refreshes to another such pair.
const SCOPE_TAKENDOWN = 'com.atproto.takendown'
const SCOPE_REFRESH_TAKENDOWN = 'com.atproto.refreshTakendown'
const BASE64URL = /^[A-Za-z0-9_-]+$/

type TokenClaims = {
  scope: string
  sub: string
  aud: string
  sid: string
  iat: number
  exp: number
  jti: string
}

export type PdsSessionTokens = {
  accessJwt: string
  refreshJwt: string
  sid: string
  did: string
  /** The account's status, which the session methods answer with. */
  status: PdsSessionStatus
}

const newJti = () => crypto.randomBytes(24).toString('base64url')

const encodeJson = (value: object) =>
  Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')

const hmac = (key: Buffer, input: string) =>
  crypto.createHmac('sha256', key).update(input).digest()

/** Signs a JWT with the current session key; `typ` and `claims` are the caller's. */
export const signPdsSessionJwt = (
  keys: PdsSessionKeys,
  typ: string,
  claims: Record<string, unknown>
): string => {
  const input = `${encodeJson({ alg: 'HS256', typ, kid: keys.current.kid })}.${encodeJson(claims)}`
  return `${input}.${hmac(keys.current.key, input).toString('base64url')}`
}

const decodeJson = (part: string): Record<string, unknown> | null => {
  if (!BASE64URL.test(part)) return null
  try {
    const value: unknown = JSON.parse(
      Buffer.from(part, 'base64url').toString('utf8')
    )
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

/**
 * The claims of a token signed by one of the session keys, with the expected
 * `typ`, `aud` and one of `scopes`. A bad token of any kind is InvalidToken; a
 * good one past its `exp` is ExpiredToken whatever its scope, so apps know to
 * refresh.
 */
/**
 * The claims of a token signed by one of the session keys with the expected
 * `typ`, without checking `aud`, `exp` or `scope`: the caller does, because an
 * OAuth access token's claims differ from an app session's. A bad token of any
 * kind is InvalidToken.
 */
export const verifyPdsSessionJwt = (
  token: string,
  { typ }: { typ: string }
): Record<string, unknown> => {
  const keys = getPdsSessionKeys()
  const parts = token.split('.')
  if (!keys || parts.length !== 3) throw new PdsInvalidTokenError()
  const [headerPart, payloadPart, signaturePart] = parts

  const header = decodeJson(headerPart)
  const key =
    typeof header?.kid === 'string' ? keys.all.get(header.kid) : undefined
  if (!header || !key || header.alg !== 'HS256' || header.typ !== typ) {
    throw new PdsInvalidTokenError()
  }
  if (!BASE64URL.test(signaturePart)) throw new PdsInvalidTokenError()
  const expected = hmac(key, `${headerPart}.${payloadPart}`)
  const actual = Buffer.from(signaturePart, 'base64url')
  if (
    // Canonical encoding only, so one signature has one spelling.
    actual.toString('base64url') !== signaturePart ||
    actual.length !== expected.length ||
    !crypto.timingSafeEqual(actual, expected)
  ) {
    throw new PdsInvalidTokenError()
  }

  const claims = decodeJson(payloadPart)
  if (!claims) throw new PdsInvalidTokenError()
  return claims
}

const verifyToken = (
  token: string,
  { typ, aud, scopes }: { typ: string; aud: string; scopes: string[] }
): TokenClaims => {
  const claims = verifyPdsSessionJwt(token, { typ })
  if (
    claims.aud !== aud ||
    typeof claims.scope !== 'string' ||
    typeof claims.sub !== 'string' ||
    typeof claims.sid !== 'string' ||
    typeof claims.jti !== 'string' ||
    typeof claims.iat !== 'number' ||
    typeof claims.exp !== 'number'
  ) {
    throw new PdsInvalidTokenError()
  }
  if (Date.now() / 1000 >= claims.exp) throw new PdsExpiredTokenError()
  if (!scopes.includes(claims.scope)) throw new PdsInvalidTokenError()
  return claims as TokenClaims
}

const issueTokens = ({
  keys,
  did,
  sid,
  aud,
  privileged,
  refreshJti,
  refreshExpSeconds,
  nowSeconds,
  status
}: {
  keys: PdsSessionKeys
  did: string
  sid: string
  aud: string
  privileged: boolean
  refreshJti: string
  refreshExpSeconds: number
  nowSeconds: number
  status: PdsSessionStatus
}): PdsSessionTokens => ({
  sid,
  did,
  status,
  accessJwt: signPdsSessionJwt(keys, ACCESS_TYP, {
    scope:
      status === 'takendown'
        ? SCOPE_TAKENDOWN
        : privileged
          ? SCOPE_APP_PASS_PRIVILEGED
          : SCOPE_APP_PASS,
    sub: did,
    aud,
    sid,
    iat: nowSeconds,
    exp: nowSeconds + PDS_ACCESS_TOKEN_TTL_SECONDS,
    jti: newJti()
  }),
  refreshJwt: signPdsSessionJwt(keys, REFRESH_TYP, {
    scope: status === 'takendown' ? SCOPE_REFRESH_TAKENDOWN : SCOPE_REFRESH,
    sub: did,
    aud,
    sid,
    iat: nowSeconds,
    exp: refreshExpSeconds,
    jti: refreshJti
  })
})

let didWarnAboutMissingKeys = false

const requireSessionKeys = (): PdsSessionKeys => {
  const keys = getPdsSessionKeys()
  if (keys) return keys
  if (!didWarnAboutMissingKeys) {
    didWarnAboutMissingKeys = true
    logger.warn({
      message:
        'ACTIVITIES_BLUESKY_PDS_SESSION_KEYS is missing or invalid; Bluesky app sign-in is refused'
    })
  }
  throw new PdsSessionKeysMissingError()
}

/** The PDS `did:web` of a served domain: every session token's `aud`. */
export const getPdsAudience = (domain: string): string | null => {
  const normalized = normalizeServedDomainChoice(domain)
  return (normalized && getPdsConfig()?.[normalized]?.did) || null
}

const requireAudience = (domain: string): string => {
  const aud = getPdsAudience(domain)
  if (!aud) throw new PdsInvalidTokenError()
  return aud
}

// The session a verified token names, while it exists, belongs to the token's
// subject and has not expired.
const requireLiveSession = async (
  database: Database,
  claims: TokenClaims
): Promise<PdsSession> => {
  const session = await database.getPdsSession({ id: claims.sid })
  if (
    !session ||
    session.did !== claims.sub ||
    session.expiresAt <= Date.now()
  ) {
    throw new PdsInvalidTokenError()
  }
  return session
}

// The replaced refresh token `jti` of `session` while it is inside its grace.
const getReplacedWithinGrace = async (
  database: Database,
  session: PdsSession,
  jti: string,
  now: number
) => {
  const replaced = await database.getPdsReplacedRefreshToken({
    sessionId: session.id,
    jti
  })
  return replaced && now <= replaced.graceExpiresAt ? replaced : null
}

/**
 * Signs an app session in with an app password row from `verifyAppPassword`.
 * The DID and privilege come from that row and the `aud` from `domain`'s PDS.
 * A deactivated account (turned off, deleting, unconfirmed, unapproved) gets
 * tokens, so the app can show its own screen; every other method still
 * refuses them. A taken-down one (suspended, disabled) signs in only with
 * `allowTakendown`, to a session that can only read its own status
 * (getSession), refresh while it stays taken down, and sign out: its tokens
 * carry the takendown scopes, which no other method accepts. A moved or
 * deleted account, or the PDS off, gets none.
 */
export const createPdsSession = async ({
  database,
  domain,
  appPassword,
  allowTakendown = false
}: {
  database: Database
  domain: string
  appPassword: PdsAppPassword
  allowTakendown?: boolean
}): Promise<PdsSessionTokens> => {
  const keys = requireSessionKeys()
  const { did, privileged } = appPassword
  const { repo, status } = await getHostedSessionPrincipal(database, {
    did,
    domain
  })
  // The reference PDS lets only the account password sign a taken-down
  // account in (with allowTakendown); with app passwords only here, an app
  // password does, when the app asks, so it can show its Takendown screen.
  if (status === 'takendown' && !allowTakendown) {
    throw new PdsAccountTakedownError(did)
  }
  const aud = getPdsAudience(domain)
  if (repo.did !== did || !aud) throw new PdsAccountNotFoundError(did)

  const nowSeconds = Math.floor(Date.now() / 1000)
  const refreshExpSeconds = nowSeconds + PDS_REFRESH_TOKEN_TTL_SECONDS
  const sid = crypto.randomUUID()
  const refreshJti = newJti()
  // One insert-and-trim per account at a time, so two sign-ins near an app
  // password's cap cannot both keep their overflow.
  await withPdsRepoLock(database, `pds-sessions:${repo.did}`, () =>
    database.createPdsSession({
      id: sid,
      did,
      appPasswordId: appPassword.id,
      currentRefreshJti: refreshJti,
      expiresAt: refreshExpSeconds * 1000
    })
  )
  await database.updatePdsAppPasswordLastUsed({ id: appPassword.id })
  return issueTokens({
    keys,
    did,
    sid,
    aud,
    privileged,
    refreshJti,
    refreshExpSeconds,
    nowSeconds,
    status
  })
}

/**
 * The session an access token belongs to, checked live on every call: the
 * session and the app password that signed it in still exist, and the account
 * may still act on `domain`'s PDS (not suspended, disabled, unapproved,
 * unconfirmed, deleting, turned off, moved, or the PDS off). `allowInactive`
 * is for getSession alone: it answers a deactivated or taken-down account's
 * status instead of refusing it.
 * A taken-down sign-in's (status-only) token reaches no other method: while
 * the account is taken down it is `AccountTakedown` (getSession answers the
 * status), so the app refreshes to another status-only pair; once it is not,
 * it is `ExpiredToken` everywhere, so the app refreshes, is refused, and signs
 * in again.
 */
export const verifyPdsAccessToken = async (
  database: Database,
  token: string,
  { domain, allowInactive = false }: { domain: string; allowInactive?: boolean }
): Promise<{
  did: string
  sid: string
  privileged: boolean
  status: PdsSessionStatus
  kind: 'app-password'
}> => {
  const claims = verifyToken(token, {
    typ: ACCESS_TYP,
    aud: requireAudience(domain),
    scopes: [SCOPE_APP_PASS, SCOPE_APP_PASS_PRIVILEGED, SCOPE_TAKENDOWN]
  })
  // An OAuth access token carries `client_id`/`cnf` and an atproto scope; the
  // scope check above already refuses it, and this keeps the two paths apart.
  if ('client_id' in claims || 'cnf' in claims) throw new PdsInvalidTokenError()
  const session = await requireLiveSession(database, claims)
  const { status } = await getHostedSessionPrincipal(database, {
    did: session.did,
    domain
  })
  if (claims.scope === SCOPE_TAKENDOWN) {
    if (status !== 'takendown') throw new PdsExpiredTokenError()
    if (!allowInactive) throw new PdsAccountTakedownError(session.did)
  } else if (status !== 'active' && !allowInactive) {
    throw pdsAccountStatusError(session.did, status)
  }
  const appPassword = await database.getPdsAppPassword({
    did: session.did,
    id: session.appPasswordId
  })
  if (!appPassword) throw new PdsInvalidTokenError()
  return {
    did: session.did,
    sid: session.id,
    privileged: appPassword.privileged,
    status,
    kind: 'app-password'
  }
}

/**
 * The session a refresh token belongs to, without rotating it: the session's
 * current refresh token, or one it replaced that is still within its grace.
 * For signing out, so it needs no live account check, and a taken-down
 * sign-in's refresh token is accepted too; deleting the session ends every
 * one of its tokens.
 */
export const verifyPdsRefreshToken = async (
  database: Database,
  refreshJwt: string,
  { domain }: { domain: string }
): Promise<{ did: string; sid: string }> => {
  const claims = verifyToken(refreshJwt, {
    typ: REFRESH_TYP,
    aud: requireAudience(domain),
    scopes: [SCOPE_REFRESH, SCOPE_REFRESH_TAKENDOWN]
  })
  const session = await requireLiveSession(database, claims)
  if (
    claims.jti !== session.currentRefreshJti &&
    !(await getReplacedWithinGrace(database, session, claims.jti, Date.now()))
  ) {
    throw new PdsInvalidTokenError()
  }
  return { did: session.did, sid: session.id }
}

/**
 * Exchanges a refresh token for a new pair, as Bluesky's reference PDS does,
 * for an inactive account too (the answer carries its status). The pair's
 * scopes follow the account's status now: a taken-down account gets another
 * status-only pair, whichever scope the presented token had. That departs
 * from Bluesky's PDS, whose refreshSession throws AccountTakedown, because
 * the official app drops a session whose refresh is refused. A taken-down
 * sign-in's refresh token is `InvalidToken` once the account is no longer
 * taken down (the app signs in again), so a takedown never turns into a
 * working session.
 * The session's current refresh token rotates (single use; the refresh expiry
 * is renewed). A token it replaced still gets an answer for
 * `PDS_REFRESH_GRACE_MS` from its rotation (two tabs, a retry racing, an app
 * that was offline): a new access token and the refresh token that replaced
 * it, every time, without rotating again or extending the grace. Past that, a
 * replaced token is `ExpiredToken` and the session goes on: reusing a token
 * never ends the session.
 */
export const refreshPdsSession = async (
  database: Database,
  refreshJwt: string,
  { domain }: { domain: string }
): Promise<PdsSessionTokens> => {
  const keys = requireSessionKeys()
  const aud = requireAudience(domain)
  const claims = verifyToken(refreshJwt, {
    typ: REFRESH_TYP,
    aud,
    scopes: [SCOPE_REFRESH, SCOPE_REFRESH_TAKENDOWN]
  })
  const session = await requireLiveSession(database, claims)
  const now = Date.now()

  let replaced: PdsReplacedRefreshToken | null = null
  if (claims.jti !== session.currentRefreshJti) {
    replaced = await getReplacedWithinGrace(database, session, claims.jti, now)
    if (!replaced) {
      logger.info({
        message: 'PDS refresh token replaced and past its grace; refused',
        did: session.did,
        sid: session.id
      })
      throw new PdsExpiredTokenError()
    }
  }

  const { status } = await getHostedSessionPrincipal(database, {
    did: session.did,
    domain
  })
  if (claims.scope === SCOPE_REFRESH_TAKENDOWN && status !== 'takendown') {
    throw new PdsInvalidTokenError()
  }
  const appPassword = await database.getPdsAppPassword({
    did: session.did,
    id: session.appPasswordId
  })
  if (!appPassword) throw new PdsInvalidTokenError()

  const nowSeconds = Math.floor(now / 1000)
  const reissue = (nextJti: string, current: PdsSession) => {
    logger.info({
      message:
        'PDS refresh token reused within grace; its replacement reissued',
      did: current.did,
      sid: current.id
    })
    return issueTokens({
      keys,
      did: current.did,
      sid: current.id,
      aud,
      privileged: appPassword.privileged,
      refreshJti: nextJti,
      refreshExpSeconds: Math.floor(current.expiresAt / 1000),
      nowSeconds,
      status
    })
  }
  if (replaced) return reissue(replaced.nextJti, session)

  const refreshJti = newJti()
  const refreshExpSeconds = nowSeconds + PDS_REFRESH_TOKEN_TTL_SECONDS
  const rotated = await database.rotatePdsSessionRefresh({
    id: session.id,
    expectedJti: session.currentRefreshJti,
    nextJti: refreshJti,
    graceExpiresAt: now + PDS_REFRESH_GRACE_MS,
    expiresAt: refreshExpSeconds * 1000
  })
  if (!rotated) {
    // A concurrent refresh with the same token rotated first: answer as a
    // reuse within grace, from the row it wrote.
    const latest = await database.getPdsSession({ id: session.id })
    const raced =
      latest &&
      latest.did === session.did &&
      (await getReplacedWithinGrace(database, latest, claims.jti, now))
    if (!latest || !raced) throw new PdsInvalidTokenError()
    return reissue(raced.nextJti, latest)
  }
  return issueTokens({
    keys,
    did: session.did,
    sid: session.id,
    aud,
    privileged: appPassword.privileged,
    refreshJti,
    refreshExpSeconds,
    nowSeconds,
    status
  })
}

/** Signs a session out; only a session that belongs to `did` is deleted. */
export const deletePdsSession = (
  database: Database,
  { did, sid }: { did: string; sid: string }
): Promise<boolean> => database.deletePdsSession({ id: sid, did })
