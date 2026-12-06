import { isAtprotoDidRefAbsolute } from '@atproto/did'
import { isValidDid, isValidHandle, isValidNsid } from '@atproto/syntax'

import { getBlueskyVideoDid } from '@/lib/config/blueskyPds'
import { getDatabase } from '@/lib/database'
import { declaredAgeFromBirthDate } from '@/lib/utils/birthDate'

import {
  type PdsAccessPrincipal,
  type PdsAuthorize,
  assertPdsPermission,
  isPdsDpopAuthError,
  pdsAuthErrorResponse,
  pdsXrpcErrorResponse,
  requirePdsAccessAuth
} from './bearerAuth'
import type { PdsXrpcHandler, PdsXrpcHandlerContext } from './dispatch'
import { PdsError, PdsInvalidTokenError } from './errors'
import { getHostedHandleAnswer } from './host'
import { withPdsRepoLock } from './lock'
import {
  checkPdsSyncRateLimit,
  consumePdsProxyRateLimit,
  consumePdsResolveHandleForwardLimit
} from './rateLimit'
import { createServiceAuthToken } from './serviceAuth'
import {
  forwardPdsXrpc,
  getPdsAppViewService,
  getPdsChatService,
  getPdsModerationService,
  loadPdsRepoKeypair,
  readPdsRequestBody,
  xrpcInternalErrorResponse
} from './serviceProxy'
import {
  type XrpcRateLimitStatus,
  pickTighterXrpcRateLimit,
  withXrpcRateLimitHeaders,
  xrpcEmptyResponse,
  xrpcErrorFromThrown,
  xrpcErrorResponse,
  xrpcJsonResponse,
  xrpcRateLimitExceededResponse
} from './xrpc'

// The account methods a signed-in Bluesky app calls besides the session ones:
// preferences, handle resolution, service auth and account status. Account
// administration stays in the website's Settings.

export const PDS_PREFERENCES_MAX_ITEMS = 200
export const PDS_PREFERENCES_MAX_BYTES = 256 * 1024

const SERVICE_AUTH_MAX_SECONDS = 60
// The app asks for an upload token with `exp` = its own clock + 1,800 s, so a
// device a few seconds ahead needs the hour the reference PDS allows.
const VIDEO_UPLOAD_SERVICE_AUTH_MAX_SECONDS = 60 * 60
const UPLOAD_BLOB_NSID = 'com.atproto.repo.uploadBlob'

// Methods a service-auth token may never be bound to: they act on the account
// itself, so only its own sessions may call them.
const BLOCKED_LXM_PREFIXES = [
  'com.atproto.server.',
  'com.atproto.identity.',
  'com.atproto.admin.',
  'com.atproto.temp.'
]

const invalidRequest = (message: string, isHead = false) =>
  xrpcErrorResponse({ error: 'InvalidRequest', message, status: 400, isHead })

type Session = PdsAccessPrincipal

// Runs `run` for the request's live session, once `authorize` allows an
// OAuth session the call: no database is a 500, an authentication or
// permission failure the app's error, anything else thrown the XRPC error it
// maps to. `rateLimited` spends one call of the account's budget
// (the proxy's) before `run`.
export const withSession = async (
  { req, pdsDomain, isHead }: PdsXrpcHandlerContext,
  run: (
    database: NonNullable<ReturnType<typeof getDatabase>>,
    session: Session
  ) => Promise<Response>,
  {
    authorize,
    rateLimited = false
  }: { authorize: PdsAuthorize; rateLimited?: boolean }
): Promise<Response> => {
  const database = getDatabase()
  if (!database) return xrpcInternalErrorResponse(isHead)
  let session: Session
  try {
    session = await requirePdsAccessAuth(database, req, {
      domain: pdsDomain.domain,
      authorize
    })
  } catch (error) {
    return pdsAuthErrorResponse(error, isHead)
  }
  try {
    if (rateLimited) {
      const limit = await consumePdsProxyRateLimit(database, session.did)
      if (!limit.allowed) {
        return xrpcRateLimitExceededResponse(
          limit.retryAfterSeconds,
          isHead,
          limit
        )
      }
      const response = await run(database, session).catch((error: unknown) =>
        pdsXrpcErrorResponse(error, isHead)
      )
      return withXrpcRateLimitHeaders(response, limit)
    }
    return await run(database, session)
  } catch (error) {
    return pdsXrpcErrorResponse(error, isHead)
  }
}

const searchParamsOf = (req: PdsXrpcHandlerContext['req']) =>
  (req.nextUrl ?? new URL(req.url)).searchParams

const preferenceType = (item: unknown): unknown =>
  (item as { $type?: unknown } | null)?.$type

// Direct-message settings: only a privileged app password sees them.
const isChatPreference = (item: unknown): boolean => {
  const type = preferenceType(item)
  return typeof type === 'string' && type.startsWith('chat.bsky.')
}

// Birth date and the like: the reference PDS shows them only to a full
// sign-in, and every session here is an app password.
const PERSONAL_DETAILS_PREF = 'app.bsky.actor.defs#personalDetailsPref'
const isPersonalDetailsPreference = (item: unknown): boolean =>
  preferenceType(item) === PERSONAL_DETAILS_PREF

// The age answer the reference PDS computes from a stored birth date. It is
// read-only here: never stored, never returned from storage, only appended to
// getPreferences from the owning account's birth date.
const DECLARED_AGE_PREF = 'app.bsky.actor.defs#declaredAgePref'
const isDeclaredAgePreference = (item: unknown): boolean =>
  preferenceType(item) === DECLARED_AGE_PREF

// The owning account's birth date, through the repo's owner actor. Any missing
// link (no repo, no actor, no account, no date) answers null, so no
// declaredAgePref is emitted.
const getDeclaredAgePreference = async (
  database: NonNullable<ReturnType<typeof getDatabase>>,
  did: string
): Promise<Record<string, unknown> | null> => {
  const repo = await database.getPdsRepo({ did })
  if (!repo) return null
  const actor = await database.getActorFromId({ id: repo.actorId })
  const accountId = actor?.account?.id
  if (!accountId) return null
  const birthDate = await database.getAccountBirthDate({ accountId })
  if (!birthDate) return null
  const age = declaredAgeFromBirthDate(birthDate, new Date())
  return age ? { $type: DECLARED_AGE_PREF, ...age } : null
}

// The namespace putPreferences writes, as the reference PDS's
// `prefMatchNamespace('app.bsky', $type)`.
const isAppBskyPreference = (item: unknown): boolean => {
  const type = preferenceType(item)
  return (
    typeof type === 'string' &&
    (type === 'app.bsky' || type.startsWith('app.bsky.'))
  )
}

const isPlainPreference = (item: unknown): boolean =>
  typeof item === 'object' &&
  item !== null &&
  !Array.isArray(item) &&
  typeof (item as { $type?: unknown }).$type === 'string'

// A method served here that Bluesky's AppView owns: an OAuth session needs
// the rpc: permission for it on the AppView, whatever atproto-proxy names,
// since the answer always comes from here.
const authorizeAppViewCall =
  ({ nsid }: PdsXrpcHandlerContext): PdsAuthorize =>
  (permissions) =>
    permissions.assertRpc({ aud: getPdsAppViewService().ref, lxm: nsid })

/** `app.bsky.actor.getPreferences`, from `pds_preferences`. */
export const handleGetPreferences: PdsXrpcHandler = (context) =>
  withSession(
    context,
    async (database, { did, privileged }) => {
      const stored = (await database.getPdsPreferences({ did })) ?? []
      const preferences = stored.filter(
        (item) =>
          !isPersonalDetailsPreference(item) &&
          !isDeclaredAgePreference(item) &&
          (privileged || !isChatPreference(item))
      )
      // The reference PDS appends the computed age answer whenever a birth date
      // is stored; the date itself is never returned.
      const declaredAge = await getDeclaredAgePreference(database, did)
      if (declaredAge) preferences.push(declaredAge)
      return xrpcJsonResponse({ preferences }, { isHead: context.isHead })
    },
    { authorize: authorizeAppViewCall(context) }
  )

/**
 * `app.bsky.actor.putPreferences`: replaces the stored `app.bsky.*` items, as
 * the reference PDS does (any other `$type` is refused), keeping every stored
 * item outside that namespace (`chat.bsky.*` among them) and the stored
 * personal details. A submitted personal-details item is refused with 400, as
 * the reference refuses it to an app password; a
 * submitted declared-age item is dropped, and a stored one is never kept (it
 * is computed, not stored).
 */
export const handlePutPreferences: PdsXrpcHandler = (context) =>
  withSession(
    context,
    async (database, { did }) => {
      const tooLarge = invalidRequest(
        `Preferences must be at most ${PDS_PREFERENCES_MAX_BYTES} bytes`
      )
      const bytes = await readPdsRequestBody(context.req)
      if (!bytes) return tooLarge
      let body: unknown
      try {
        body = JSON.parse(Buffer.from(bytes).toString('utf8'))
      } catch {
        return invalidRequest('Send a JSON body with a preferences array')
      }
      const preferences = (body as { preferences?: unknown } | null)
        ?.preferences
      if (!Array.isArray(preferences)) {
        return invalidRequest('Send a JSON body with a preferences array')
      }
      if (preferences.length > PDS_PREFERENCES_MAX_ITEMS) {
        return invalidRequest(
          `At most ${PDS_PREFERENCES_MAX_ITEMS} preferences are allowed`
        )
      }
      if (!preferences.every(isPlainPreference)) {
        return invalidRequest('Each preference must be an object with a $type')
      }
      if (!preferences.every(isAppBskyPreference)) {
        return invalidRequest(
          'Some preferences are not in the app.bsky namespace'
        )
      }
      if (preferences.some(isPersonalDetailsPreference)) {
        return invalidRequest(
          `Do not have authorization to set preferences: ${PERSONAL_DETAILS_PREF}`
        )
      }
      if (
        Buffer.byteLength(JSON.stringify(preferences), 'utf8') >
        PDS_PREFERENCES_MAX_BYTES
      ) {
        return tooLarge
      }
      // Read, merge and write under the account's lock, so two writes never
      // drop each other's kept items.
      await withPdsRepoLock(database, `pds-preferences:${did}`, async () => {
        const kept = ((await database.getPdsPreferences({ did })) ?? []).filter(
          (item) =>
            !isAppBskyPreference(item) || isPersonalDetailsPreference(item)
        )
        await database.putPdsPreferences({
          did,
          preferences: [
            ...preferences.filter((item) => !isDeclaredAgePreference(item)),
            ...kept
          ]
        })
      })
      return xrpcEmptyResponse()
    },
    { authorize: authorizeAppViewCall(context), rateLimited: true }
  )

/**
 * `com.atproto.identity.resolveHandle`, a public read as on the reference PDS
 * under the shared per-address public-read limit. A name this server answers
 * by atproto-did's rule (`getHostedHandleAnswer`) answers here; one it is the
 * authority for but answers nothing (at or below a PDS hostname, see
 * `isPdsAuthorityName`, or a served domain whose holder is not active) is `HandleNotFound`, never asked
 * elsewhere. The rest, other served domains included, go to the AppView (a
 * public method: no service auth and none of the app's headers), spending the
 * account's proxy budget for a caller with a live access token and otherwise
 * a smaller per-address one. It writes nothing but rate-limit rows, so the
 * PDS process may serve it.
 */
export const handleResolveHandle: PdsXrpcHandler = async ({
  req,
  pdsDomain,
  isHead
}) => {
  const database = getDatabase()
  if (!database) return xrpcInternalErrorResponse(isHead)
  let rateLimit: XrpcRateLimitStatus | undefined
  const respond = (response: Response) =>
    withXrpcRateLimitHeaders(response, rateLimit)
  try {
    const limit = await checkPdsSyncRateLimit(database, req, 'repo')
    if (!limit.allowed) {
      return xrpcRateLimitExceededResponse(
        limit.retryAfterSeconds,
        isHead,
        limit
      )
    }
    rateLimit = pickTighterXrpcRateLimit(rateLimit, limit)
    const handle = searchParamsOf(req).get('handle')?.trim().toLowerCase()
    if (!handle || !isValidHandle(handle)) {
      return respond(invalidRequest('Invalid handle', isHead))
    }

    const answer = await getHostedHandleAnswer(database, handle)
    if (answer?.did)
      return respond(xrpcJsonResponse({ did: answer.did }, { isHead }))
    if (answer) {
      return respond(
        xrpcErrorResponse({
          error: 'HandleNotFound',
          message: 'Unable to resolve handle',
          status: 400,
          isHead
        })
      )
    }

    // A signed-in app spends its account's budget, as its other AppView
    // calls do; a token that is not a live session is ignored.
    // A public method: the session only picks the budget, so any app counts.
    const sessionDid = await requirePdsAccessAuth(database, req, {
      domain: pdsDomain.domain,
      authorize: () => undefined
    })
      .then((session) => session.did)
      .catch((error: unknown) => {
        // A DPoP failure is no session either, not a 500.
        if (error instanceof PdsError || isPdsDpopAuthError(error)) return null
        throw error
      })
    const forward = sessionDid
      ? await consumePdsProxyRateLimit(database, sessionDid)
      : await consumePdsResolveHandleForwardLimit(database, req)
    if (!forward.allowed) {
      return xrpcRateLimitExceededResponse(
        forward.retryAfterSeconds,
        isHead,
        forward
      )
    }
    rateLimit = pickTighterXrpcRateLimit(rateLimit, forward)
    return respond(
      await forwardPdsXrpc({
        req,
        origin: getPdsAppViewService().origin,
        nsid: 'com.atproto.identity.resolveHandle',
        method: 'GET',
        search: `?${new URLSearchParams({ handle })}`,
        outside: false,
        appHeaders: false,
        isHead
      })
    )
  } catch (error) {
    return respond(xrpcErrorFromThrown(error, isHead))
  }
}

/**
 * `com.atproto.server.getServiceAuth`: a token from the account to one of the
 * configured services (AppView, chat for a privileged app password,
 * moderation, video) or, for `uploadBlob` only, this PDS itself; always bound
 * to a method, for at most 60 seconds, or an hour for a video upload
 * (`uploadBlob` for the video service or this PDS).
 */
export const handleGetServiceAuth: PdsXrpcHandler = (context) =>
  withSession(
    context,
    async (database, session) => {
      const { did, kind, privileged } = session
      const { isHead, pdsDomain } = context
      const params = searchParamsOf(context.req)
      const requestedAud = params.get('aud') ?? ''
      const aud = requestedAud.split('#')[0]
      const rawLxm = params.get('lxm')
      const exp = params.get('exp')

      // Only an OAuth app's token keeps the fragment, so only there must it
      // be a well-formed service reference.
      if (
        !isValidDid(aud) ||
        (kind !== 'app-password' &&
          requestedAud !== aud &&
          !isAtprotoDidRefAbsolute(requestedAud))
      ) {
        return invalidRequest('Invalid aud', isHead)
      }
      if (!rawLxm) return invalidRequest('lxm is required', isHead)
      if (!isValidNsid(rawLxm)) return invalidRequest('Invalid lxm', isHead)
      // An NSID's authority is case-insensitive: compare it lower-cased, so
      // `COM.atproto.server.x` is the blocked method it names.
      const nameAt = rawLxm.lastIndexOf('.')
      const lxm = rawLxm.slice(0, nameAt).toLowerCase() + rawLxm.slice(nameAt)

      const chatDid = getPdsChatService().did
      const videoDid = getBlueskyVideoDid().split('#')[0]
      // The app asks for a token to this PDS itself for a video upload: the
      // video service calls our uploadBlob with it, which verifies the
      // signature with the repo's key, aud, lxm, exp and a single-use jti.
      const isOwnUpload = aud === pdsDomain.did && lxm === UPLOAD_BLOB_NSID
      const allowed = [
        getPdsAppViewService().did,
        chatDid,
        getPdsModerationService().did,
        videoDid
      ]
      if (!allowed.includes(aud) && !isOwnUpload) {
        return invalidRequest(
          `This server issues service tokens only for ${allowed.join(', ')}, and for ${UPLOAD_BLOB_NSID} on ${pdsDomain.did}`,
          isHead
        )
      }
      if (BLOCKED_LXM_PREFIXES.some((prefix) => lxm.startsWith(prefix))) {
        return invalidRequest(
          `A service token cannot be issued for ${lxm}`,
          isHead
        )
      }
      // An OAuth session needs the rpc: permission for the method as it is
      // signed (authority lower-cased, so `CHAT.bsky.…` is still chat) and the
      // audience as asked. Its token keeps that audience, fragment and all, so
      // a permission for one service of a DID never reaches another.
      assertPdsPermission(session, (permissions) =>
        permissions.assertRpc({ aud: requestedAud, lxm })
      )
      // This PDS checks its own upload tokens against its bare DID, and is the
      // only service there.
      const tokenAud =
        kind === 'app-password' || isOwnUpload ? aud : requestedAud
      // The rpc: check above decided direct messages for an OAuth session.
      if (
        kind === 'app-password' &&
        !privileged &&
        (aud === chatDid || lxm.startsWith('chat.bsky.'))
      ) {
        return invalidRequest(
          `This app password can't use direct messages, so it cannot get a token for ${lxm}`,
          isHead
        )
      }

      const now = Math.floor(Date.now() / 1000)
      const maxExp =
        now +
        ((lxm === UPLOAD_BLOB_NSID && aud === videoDid) || isOwnUpload
          ? VIDEO_UPLOAD_SERVICE_AUTH_MAX_SECONDS
          : SERVICE_AUTH_MAX_SECONDS)
      let expiresAt: number | undefined
      if (exp !== null) {
        // Some clients send fractional seconds; the token carries whole ones.
        expiresAt = /^\d{1,12}(\.\d{1,9})?$/.test(exp)
          ? Math.floor(Number(exp))
          : Number.NaN
        if (!Number.isSafeInteger(expiresAt)) {
          return invalidRequest('Invalid exp', isHead)
        }
        if (expiresAt <= now) {
          return xrpcErrorResponse({
            error: 'BadExpiration',
            message: 'exp is in the past',
            status: 400,
            isHead
          })
        }
        if (expiresAt > maxExp) {
          return xrpcErrorResponse({
            error: 'BadExpiration',
            message: `exp is more than ${maxExp - now} seconds away`,
            status: 400,
            isHead
          })
        }
      }

      const token = await createServiceAuthToken({
        keypair: await loadPdsRepoKeypair(database, did),
        iss: did,
        aud: tokenAud,
        lxm,
        ...(expiresAt !== undefined ? { exp: expiresAt } : {}),
        now: now * 1000
      })
      return xrpcJsonResponse({ token }, { isHead })
    },
    { authorize: 'in-handler', rateLimited: true }
  )

/** `com.atproto.server.checkAccountStatus`: the local repo's counts. */
export const handleCheckAccountStatus: PdsXrpcHandler = (context) =>
  withSession(
    context,
    async (database, { did }) => {
      const repo = await database.getPdsRepo({ did })
      if (!repo) throw new PdsInvalidTokenError()
      const counts = await database.countPdsRepoContents({ did })
      return xrpcJsonResponse(
        {
          activated: true,
          validDid: true,
          repoCommit: repo.rootCid,
          repoRev: repo.rev,
          repoBlocks: counts.blocks,
          indexedRecords: counts.records,
          privateStateValues: 0,
          expectedBlobs: counts.expectedBlobs,
          importedBlobs: counts.importedBlobs
        },
        { isHead: context.isHead }
      )
    },
    // Any signed-in app may read its account's status, as on the reference.
    { authorize: () => undefined, rateLimited: true }
  )

/**
 * Creating, deleting, turning off or moving an account, and changing its
 * email, password or handle: the website's Settings do these, never an app.
 * It reads no account, so it needs no session (`createAccount` and the
 * password reset methods are called signed out).
 */
export const handleAccountManagement: PdsXrpcHandler = async ({
  pdsDomain,
  isHead
}) =>
  xrpcErrorResponse({
    error: 'Forbidden',
    message: `Manage your account in Settings › Other networks on ${pdsDomain.domain}.`,
    status: 403,
    isHead
  })
