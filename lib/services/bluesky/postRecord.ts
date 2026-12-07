// Writing an app.bsky.feed.post record under an rkey picked here, shared by
// cross-posts (crosspost.ts) and queued replies (replyWrite.ts). A retry after
// a lost answer finds the record already there and adopts it, so the same
// post is never written twice.
import {
  type BlueskyAgent,
  BlueskyRequestError,
  BlueskyUnexpectedAnswerError
} from './agent'
import { BlueskyLockTimeoutError } from './client'
import { isOwnBlueskyPostRecord, parseAtUri } from './records'

export const POST_COLLECTION = 'app.bsky.feed.post'
// A CIDv1 in base32, bounded so a hostile PDS cannot hand back a megabyte.
export const CID_V1_BASE32_PATTERN = /^b[a-z2-7]{50,100}$/
const MAX_URI_LENGTH = 512
const MAX_CID_LENGTH = 255

// Only a transient failure is worth another attempt: a 5xx/429 from the PDS, a
// transport failure or timeout, or the lock timeout. Everything else (a
// refused request, a decode or format error, an unexpected answer, an ended
// session) is permanent.
export const isRetryableBlueskyWriteError = (error: unknown): boolean => {
  if (error instanceof BlueskyLockTimeoutError) return true
  if (error instanceof BlueskyRequestError) {
    return error.status >= 500 || error.status === 429
  }
  if (error instanceof Error) {
    // safeRemoteFetch's transport failure (a reset, a timeout) may pass; its
    // own refusal (an unsafe address, a redirect, an oversized body) is final.
    if (error.name === 'RemoteTransportError') return true
    if (error.name === 'AbortError' || error.name === 'TimeoutError')
      return true
  }
  return false
}

const DUPLICATE_RECORD_ERRORS = new Set([
  'RecordAlreadyExists',
  'InvalidSwap',
  'DuplicateRecord'
])

// Different ATProto PDS implementations report a duplicate rkey on
// createRecord as RecordAlreadyExists, InvalidSwap (reference PDS), HTTP 409,
// or 400 InvalidRequest with an already-exists/duplicate-key message.
const isDuplicateRecordError = (error: unknown): boolean => {
  if (!(error instanceof BlueskyRequestError)) return false
  if (error.error && DUPLICATE_RECORD_ERRORS.has(error.error)) return true
  if (error.status === 409) return true
  return (
    error.status === 400 &&
    error.error === 'InvalidRequest' &&
    /\b(?:already\s+(?:exists?|a\s+value\s+at\s+key)|duplicate\s+(?:key|record))\b/i.test(
      error.message
    )
  )
}

const matchesRecoveredRecord = (
  value: unknown,
  expected: Record<string, unknown>
): boolean =>
  typeof expected.createdAt === 'string' &&
  isOwnBlueskyPostRecord(value, expected.createdAt)

/**
 * Creates the record under `rkey`, or adopts it when a previous attempt
 * already wrote it. A different record under that rkey (one this server did
 * not write) is never adopted: `collisionError()` is thrown instead.
 */
export const createOrRecoverPostRecord = async (
  agent: BlueskyAgent,
  rkey: string,
  record: Record<string, unknown>,
  collisionError: () => Error
): Promise<{ uri: string; cid: string }> => {
  let nsid = 'com.atproto.repo.createRecord'
  let answer: { uri?: unknown; cid?: unknown; value?: unknown } | undefined
  let recovered = false
  try {
    answer = await agent.post<{ uri?: unknown; cid?: unknown }>(nsid, {
      repo: agent.did,
      collection: POST_COLLECTION,
      rkey,
      record
    })
  } catch (error) {
    if (!isDuplicateRecordError(error)) {
      throw error
    }
    nsid = 'com.atproto.repo.getRecord'
    try {
      answer = await agent.get<{
        uri?: unknown
        cid?: unknown
        value?: unknown
      }>(nsid, {
        repo: agent.did,
        collection: POST_COLLECTION,
        rkey
      })
      recovered = true
    } catch (getError) {
      if (
        getError instanceof BlueskyRequestError &&
        (getError.error === 'RecordNotFound' || getError.status === 404)
      ) {
        throw error
      }
      throw getError
    }
  }

  const uri = typeof answer?.uri === 'string' ? answer.uri : ''
  const cid = typeof answer?.cid === 'string' ? answer.cid : ''
  const parsed = parseAtUri(uri)
  if (
    uri.length > MAX_URI_LENGTH ||
    cid.length > MAX_CID_LENGTH ||
    !CID_V1_BASE32_PATTERN.test(cid) ||
    parsed?.did !== agent.did ||
    parsed.collection !== POST_COLLECTION ||
    parsed.rkey !== rkey
  ) {
    throw new BlueskyUnexpectedAnswerError(nsid)
  }

  if (recovered && !matchesRecoveredRecord(answer?.value, record)) {
    throw collisionError()
  }

  return { uri, cid }
}
