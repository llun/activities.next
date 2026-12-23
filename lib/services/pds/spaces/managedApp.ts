import type { SpaceRef } from '@atproto/syntax'
import { z } from 'zod'

import type { Database } from '@/lib/database/types'
import { PdsError } from '@/lib/services/pds/errors'
import {
  forgetOutsideServiceOrigin,
  outsideServiceFetch,
  readErrorCode,
  resolveOutsideServiceOrigin
} from '@/lib/services/pds/outsideService'
import {
  consumePdsSpaceCheckHostRateLimit,
  consumePdsSpaceCheckRateLimit,
  isPdsSpaceLetIn,
  rememberPdsSpaceLetIn
} from '@/lib/services/pds/rateLimit'
import { fetchAtprotoService } from '@/lib/services/pds/serviceAuth'
import { loadPdsRepoKeypair } from '@/lib/services/pds/serviceProxy'
import { logger } from '@/lib/utils/logger'

import type { PdsManagingAppAnswer } from './policy'
import { PdsSpaceLookupLimitError } from './rememberedKeys'

// Asking the app a managed space names who may read and write it
// (`com.atproto.managedspace.checkAccess`). The space's owner chose the app and
// a stranger can cause the call, so it goes to a public https address only, is
// counted first and gets one short deadline. It takes seconds: never make it
// with a repo locked or in a transaction. What the app says is never kept, only
// that it lately let an account in, for the budgets.

const CHECK_METHOD = 'com.atproto.managedspace.checkAccess'
// The address's lookup and the call together.
const CHECK_TIMEOUT_MS = 10_000
// The answer is two booleans.
const CHECK_MAX_BODY_BYTES = 16 * 1024
const WEB_PREFIX = 'did:web:'
// How `outsideServiceFetch` fails on an answer it did not take.
const ANSWERED_CODES = new Set([
  'ERR_RESPONSE_TOO_LARGE',
  'ERR_TOO_MANY_REDIRECTS'
])

const Answer = z.object({ read: z.boolean(), write: z.boolean() })

/**
 * How many answers one call asks for at most, when the space's policy comes to
 * name another app while one is asked.
 */
export const PDS_SPACE_DECISION_ROUNDS = 3

/**
 * Nobody could say whether the space lets the account in: `502
 * UpstreamFailure`, the reference PDS's answer. It refuses nobody, so nothing
 * is withdrawn and the caller may ask again.
 */
export class PdsSpaceUndecidedError extends PdsError {
  constructor() {
    super('Managing app did not answer', 'UpstreamFailure', 502)
  }
}

type Asker = {
  ref: SpaceRef
  /** Absent for a read that names no account. */
  did: string | undefined
}

/**
 * Spends one check of the space for the account, and says whether its app
 * lately let the account in. Spent the same for an account that is refused with
 * nobody asked, and about a space that is not there: `429` tells nothing then.
 */
export const spendPdsSpaceCheck = async (
  database: Database,
  req: Request | null,
  { ref, did }: Asker
): Promise<{ isKnown: boolean }> => {
  const space = ref.toString()
  const isKnown =
    did !== undefined && (await isPdsSpaceLetIn(database, { space, did }))
  const limit = await consumePdsSpaceCheckRateLimit(database, req, {
    authority: ref.spaceDid,
    space,
    knownDid: isKnown ? did : null
  })
  if (!limit.allowed) throw new PdsSpaceLookupLimitError(limit)
  return { isKnown }
}

const isJson = (contentType: string | string[] | undefined) =>
  typeof contentType === 'string' &&
  contentType.split(';')[0].trim().toLowerCase() === 'application/json'

const readAnswer = (body: string) => {
  try {
    return Answer.safeParse(JSON.parse(body)).data ?? null
  } catch {
    return null
  }
}

type NoAnswer = {
  reason: string
  /** Whether the app may be somewhere else than where it was looked for. */
  isUnreached: boolean
}

const callApp = async (
  database: Database,
  {
    ref,
    did,
    clientId,
    managingApp,
    isKnown
  }: Asker & {
    clientId?: string
    managingApp: string
    isKnown: boolean
  }
): Promise<z.infer<typeof Answer> | NoAnswer> => {
  const signal = AbortSignal.timeout(CHECK_TIMEOUT_MS)
  const [appDid, serviceId] = managingApp.split('#')
  const spend = (host: string) =>
    consumePdsSpaceCheckHostRateLimit(database, { host, isKnown })

  const origin = await resolveOutsideServiceOrigin(
    appDid,
    serviceId,
    ref.spaceDid,
    () =>
      spend(
        appDid.startsWith(WEB_PREFIX)
          ? appDid.slice(WEB_PREFIX.length)
          : 'plcDirectory'
      ),
    { isPrivate: true, signal }
  )
  if (origin === null) return { reason: 'no address', isUnreached: true }
  if (typeof origin !== 'string') {
    return { reason: 'host budget spent', isUnreached: false }
  }
  const keypair = await loadPdsRepoKeypair(database, ref.spaceDid)
  if (!(await spend(new URL(origin).hostname)).allowed) {
    return { reason: 'host budget spent', isUnreached: false }
  }

  const params = new URLSearchParams({ space: ref.toString() })
  if (did !== undefined) params.set('repo', did)
  if (clientId !== undefined) params.set('clientId', clientId)
  try {
    const { statusCode, headers, body } = await fetchAtprotoService({
      origin,
      path: `/xrpc/${CHECK_METHOD}?${params}`,
      method: 'GET',
      headers: { accept: 'application/json' },
      auth: {
        keypair,
        iss: ref.spaceDid,
        // The reference itself, as the policy spells it.
        aud: managingApp,
        lxm: CHECK_METHOD
      },
      maxBodyBytes: CHECK_MAX_BODY_BYTES,
      timeoutInMilliseconds: CHECK_TIMEOUT_MS,
      signal,
      fetch: outsideServiceFetch
    })
    if (statusCode < 200 || statusCode >= 300) {
      return { reason: `status ${statusCode}`, isUnreached: false }
    }
    return (
      (isJson(headers['content-type']) && readAnswer(body)) || {
        reason: 'not an answer',
        isUnreached: false
      }
    )
  } catch (error) {
    const reason = readErrorCode(error) ?? 'request failed'
    return { reason, isUnreached: !ANSWERED_CODES.has(reason) }
  }
}

/**
 * Asks the space's app whether the account may read and write it, from the app
 * `clientId` when that is proven. Spends a check first
 * (`PdsSpaceLookupLimitError` when there is none). Anything but two booleans
 * from the address the app's DID document names, within 10 seconds, is
 * `PdsSpaceUndecidedError`. The address is remembered as for any service, but
 * looked up again next time when nothing answered there.
 */
export const askPdsManagingApp = async (
  database: Database,
  req: Request | null,
  {
    ref,
    did,
    clientId,
    managingApp
  }: Asker & { clientId?: string; managingApp: string }
): Promise<PdsManagingAppAnswer> => {
  const { isKnown } = await spendPdsSpaceCheck(database, req, { ref, did })
  const answer = await callApp(database, {
    ref,
    did,
    clientId,
    managingApp,
    isKnown
  })
  if ('reason' in answer) {
    if (answer.isUnreached) {
      const [appDid, serviceId] = managingApp.split('#')
      forgetOutsideServiceOrigin(appDid, serviceId, ref.spaceDid)
    }
    // Only a code: an error's message can name the app's host.
    logger.info({
      message: 'The app that manages a space did not say who may use it',
      did: ref.spaceDid,
      reason: answer.reason
    })
    throw new PdsSpaceUndecidedError()
  }
  const { read, write } = answer
  const isLetIn = read || write
  if (did !== undefined && (isLetIn || isKnown)) {
    await rememberPdsSpaceLetIn(
      database,
      { space: ref.toString(), did },
      isLetIn
    )
  }
  return { managingApp, read, write }
}
