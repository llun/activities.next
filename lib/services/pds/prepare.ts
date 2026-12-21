import { TID } from '@atproto/common'
import { encode as cborEncode } from '@atproto/lex-cbor'
import {
  type Cid,
  type LexMap,
  type LexValue,
  type TypedBlobRef,
  cidForCbor,
  enumBlobRefs,
  isCid,
  isLegacyBlobRef,
  isPlainObject,
  isTypedBlobRef
} from '@atproto/lex-data'
import { jsonToLex } from '@atproto/lex-json'
import {
  type RecordCreateOp,
  type RecordDeleteOp,
  type RecordUpdateOp,
  type RecordWriteOp,
  WriteOpAction
} from '@atproto/repo'
import {
  AtUri,
  type NsidString,
  isValidAtUri,
  isValidDid,
  isValidNsid,
  isValidRecordKey
} from '@atproto/syntax'

import type { PdsBacklinkInput } from '@/lib/database/domains/pds/types'

import { MAX_PDS_NSID_LENGTH, MAX_PDS_RECORD_SIZE_BYTES } from './constants'
import { PdsValidationError } from './errors'

export type PdsCreateWriteInput = {
  action: 'create'
  collection: string
  rkey?: string
  record: Record<string, unknown>
}

export type PdsUpdateWriteInput = {
  action: 'update'
  collection: string
  rkey: string
  record: Record<string, unknown>
}

export type PdsDeleteWriteInput = {
  action: 'delete'
  collection: string
  rkey: string
}

export type PdsWriteInput =
  PdsCreateWriteInput | PdsUpdateWriteInput | PdsDeleteWriteInput

export type PreparedPdsCreate = {
  action: WriteOpAction.Create
  collection: NsidString
  rkey: string
  uri: string
  cid: Cid
  record: LexMap
  blobCids: string[]
  blobs: TypedBlobRef[]
  backlinks: PdsBacklinkInput[]
}

export type PreparedPdsUpdate = {
  action: WriteOpAction.Update
  collection: NsidString
  rkey: string
  uri: string
  cid: Cid
  record: LexMap
  blobCids: string[]
  blobs: TypedBlobRef[]
  backlinks: PdsBacklinkInput[]
}

export type PreparedPdsDelete = {
  action: WriteOpAction.Delete
  collection: NsidString
  rkey: string
  uri: string
}

export type PreparedPdsWrite =
  PreparedPdsCreate | PreparedPdsUpdate | PreparedPdsDelete

/**
 * Normalizes a JS/JSON record value into a strict ATProto LexValue, accepting
 * either already-Lex values (`Cid`, `Uint8Array`) or JSON-encoded `$link` /
 * `$bytes` objects while rejecting floats, non-plain objects, and invalid links.
 */
// Deeper records are refused before recursion (here, in DAG-CBOR encoding or
// in blob enumeration) can exhaust the stack.
const MAX_RECORD_DEPTH = 64

export const normalizeRecordToLex = (value: unknown, depth = 0): LexValue => {
  if (value === null) return null
  if (typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new PdsValidationError(
        `Non-integer numbers (${value}) are not supported by the AT Data Model`
      )
    }
    return value
  }
  if (typeof value !== 'object') {
    throw new PdsValidationError(
      `Unsupported value type in record: ${typeof value}`
    )
  }

  if (depth > MAX_RECORD_DEPTH) {
    throw new PdsValidationError(
      `Record nesting is deeper than ${MAX_RECORD_DEPTH} levels`
    )
  }
  if (isCid(value)) {
    return value
  }
  if (value instanceof Uint8Array) {
    return value
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeRecordToLex(item, depth + 1))
  }
  if (!isPlainObject(value)) {
    throw new PdsValidationError('Record values must be plain objects')
  }

  const recordObj = value as Record<string, unknown>
  if ('$link' in recordObj || '$bytes' in recordObj) {
    try {
      return jsonToLex(recordObj as Parameters<typeof jsonToLex>[0], {
        strict: true
      })
    } catch (error) {
      throw new PdsValidationError(
        error instanceof Error
          ? error.message
          : 'Invalid $link or $bytes value',
        'InvalidRequest',
        { cause: error }
      )
    }
  }

  const result: LexMap = {}
  for (const [key, entry] of Object.entries(recordObj)) {
    if (key === '__proto__') {
      throw new PdsValidationError('Invalid record property: __proto__')
    }
    if (entry === undefined) continue
    result[key] = normalizeRecordToLex(entry, depth + 1)
  }
  // A map that says it is a blob must be a well-formed blob ref, or a record
  // could carry one the stored-blob check never sees.
  if (
    result.$type === 'blob' &&
    !(isTypedBlobRef(result, { strict: false }) && (result.size as number) >= 0)
  ) {
    throw new PdsValidationError(
      'Invalid blob ref: expected $type, ref, mimeType and size only'
    )
  }
  return result
}

// A record too large or deep for a library's stack or spread is the
// sender's mistake (400), not a server error.
const withRangeErrorAsInvalid = <T>(run: () => T): T => {
  try {
    return run()
  } catch (error) {
    if (error instanceof RangeError) {
      throw new PdsValidationError(
        'Record is too large or too deeply nested',
        'InvalidRequest',
        {
          cause: error
        }
      )
    }
    throw error
  }
}

const MAX_PDS_BACKLINK_LINK_TO_LENGTH = 2048

/**
 * Extracts subject backlinks for the collections we dedupe (`like`, `repost`,
 * `follow`). `app.bsky.graph.block` is intentionally omitted: blocks are not
 * deduped and nothing reads block backlinks.
 */
export const extractPdsRecordBacklinks = (
  record: LexMap
): PdsBacklinkInput[] => {
  const type = record.$type
  if (type === 'app.bsky.graph.follow') {
    const subject = record.subject
    if (
      typeof subject === 'string' &&
      subject.length <= MAX_PDS_BACKLINK_LINK_TO_LENGTH &&
      isValidDid(subject)
    ) {
      return [{ path: 'subject', linkTo: subject }]
    }
    return []
  }
  if (type === 'app.bsky.feed.like' || type === 'app.bsky.feed.repost') {
    const subject = record.subject
    if (isPlainObject(subject) && typeof subject.uri === 'string') {
      const uri = subject.uri
      if (uri.length <= MAX_PDS_BACKLINK_LINK_TO_LENGTH && isValidAtUri(uri)) {
        return [{ path: 'subject.uri', linkTo: uri }]
      }
    }
    return []
  }
  return []
}

/**
 * A record as a write stores it: `$type` checked or filled in, normalized,
 * DRISL-encoded (at most 1 MiB), its CID and blob refs. `uri` is the record's
 * address, `at://{did}/{collection}/{rkey}` unless given (a space record's
 * `at:space/…` one).
 */
export const preparePdsRecordPayload = async ({
  did,
  collection,
  rkey,
  record,
  uri: recordUri
}: {
  did: string
  collection: string
  rkey: string
  record: Record<string, unknown>
  uri?: string
}): Promise<{
  uri: string
  cid: Cid
  lexRecord: LexMap
  bytes: Uint8Array
  blobs: TypedBlobRef[]
  blobCids: string[]
  backlinks: PdsBacklinkInput[]
}> => {
  if (!isPlainObject(record)) {
    throw new PdsValidationError('Record must be a plain object')
  }

  // A missing `$type` is filled in from the collection, as the reference's
  // prepare does; a different one is refused.
  const withType =
    record.$type === undefined ? { ...record, $type: collection } : record
  const normalized = withRangeErrorAsInvalid(() =>
    normalizeRecordToLex(withType)
  )
  if (!isPlainObject(normalized)) {
    throw new PdsValidationError('Record must be a plain object')
  }
  const lexRecord = normalized as LexMap

  if (lexRecord.$type !== collection) {
    throw new PdsValidationError(
      `Invalid $type: expected ${collection}, got ${String(lexRecord.$type)}`
    )
  }

  // Lexicon validation of record bodies runs where apps write
  // (`validatePdsRecord` in writeXrpc.ts); the website's own records skip it.

  let encoded: Uint8Array
  try {
    encoded = cborEncode(lexRecord)
  } catch (error) {
    throw new PdsValidationError(
      error instanceof Error
        ? error.message
        : 'Record failed DAG-CBOR encoding',
      'InvalidRequest',
      { cause: error }
    )
  }

  if (encoded.byteLength > MAX_PDS_RECORD_SIZE_BYTES) {
    throw new PdsValidationError(
      `Encoded record size ${encoded.byteLength} bytes exceeds maximum of ${MAX_PDS_RECORD_SIZE_BYTES} bytes`
    )
  }

  // A legacy ref may name any CID, so it is matched without the strict CID
  // check; enumerating a huge array can throw RangeError (a spread push).
  const blobs: TypedBlobRef[] = withRangeErrorAsInvalid(() => {
    const found: TypedBlobRef[] = []
    for (const blob of enumBlobRefs(lexRecord, {
      strict: false,
      allowLegacy: true
    })) {
      if (isLegacyBlobRef(blob, { strict: false })) {
        throw new PdsValidationError(
          `Legacy blobs are not allowed (${blob.cid})`
        )
      }
      found.push(blob)
    }
    return found
  })

  const blobCids = Array.from(new Set(blobs.map((blob) => blob.ref.toString())))
  const backlinks = extractPdsRecordBacklinks(lexRecord)
  const cid = await cidForCbor(encoded)
  const uri = recordUri ?? AtUri.make(did, collection, rkey).toString()

  return { uri, cid, lexRecord, bytes: encoded, blobs, blobCids, backlinks }
}

export const preparePdsWrite = async ({
  did,
  write
}: {
  did: string
  write: PdsWriteInput
}): Promise<PreparedPdsWrite> => {
  if (
    write.collection.length > MAX_PDS_NSID_LENGTH ||
    !isValidNsid(write.collection)
  ) {
    throw new PdsValidationError(`Invalid collection NSID: ${write.collection}`)
  }
  const collection = write.collection as NsidString

  if (write.action === 'create') {
    if (write.rkey !== undefined && !isValidRecordKey(write.rkey)) {
      throw new PdsValidationError(`Invalid record key: ${write.rkey}`)
    }
    const rkey = write.rkey ?? TID.nextStr()
    const prepared = await preparePdsRecordPayload({
      did,
      collection,
      rkey,
      record: write.record
    })
    return {
      action: WriteOpAction.Create,
      collection,
      rkey,
      uri: prepared.uri,
      cid: prepared.cid,
      record: prepared.lexRecord,
      blobs: prepared.blobs,
      blobCids: prepared.blobCids,
      backlinks: prepared.backlinks
    }
  }

  if (write.action === 'update') {
    if (!write.rkey || !isValidRecordKey(write.rkey)) {
      throw new PdsValidationError(`Invalid record key: ${write.rkey}`)
    }
    const prepared = await preparePdsRecordPayload({
      did,
      collection,
      rkey: write.rkey,
      record: write.record
    })
    return {
      action: WriteOpAction.Update,
      collection,
      rkey: write.rkey,
      uri: prepared.uri,
      cid: prepared.cid,
      record: prepared.lexRecord,
      blobs: prepared.blobs,
      blobCids: prepared.blobCids,
      backlinks: prepared.backlinks
    }
  }

  if (write.action === 'delete') {
    if (!write.rkey || !isValidRecordKey(write.rkey)) {
      throw new PdsValidationError(`Invalid record key: ${write.rkey}`)
    }
    return {
      action: WriteOpAction.Delete,
      collection,
      rkey: write.rkey,
      uri: AtUri.make(did, collection, write.rkey).toString()
    }
  }

  throw new PdsValidationError(
    `Unsupported write action: ${String((write as { action?: unknown }).action)}`
  )
}

export const preparedWriteToRepoOp = (
  write: PreparedPdsWrite
): RecordWriteOp => {
  switch (write.action) {
    case WriteOpAction.Create:
      return {
        action: WriteOpAction.Create,
        collection: write.collection,
        rkey: write.rkey,
        record: write.record
      } satisfies RecordCreateOp
    case WriteOpAction.Update:
      return {
        action: WriteOpAction.Update,
        collection: write.collection,
        rkey: write.rkey,
        record: write.record
      } satisfies RecordUpdateOp
    case WriteOpAction.Delete:
      return {
        action: WriteOpAction.Delete,
        collection: write.collection,
        rkey: write.rkey
      } satisfies RecordDeleteOp
  }
}
