import type { Cid } from '@atproto/lex-data'
import {
  type CreateMacParams,
  MAC_COVERED_HEADER,
  type MacProfile,
  type SpaceCommit,
  SpaceKemError,
  SpaceMacError,
  createCommitMacHeaders,
  createRecordMacHeaders,
  decapsulate,
  parseMacRequest
} from '@atproto/space'
import type { AtUriString } from '@atproto/syntax'

import type { Database } from '@/lib/database/types'
import { PdsError } from '@/lib/services/pds/errors'
import { loadPdsKemKey } from '@/lib/services/pds/keys'

// Space repos authenticate a commit or a record to a syncer with a MAC (an
// RFC 9421 `hmac-sha256` signature keyed by a secret the syncer encapsulates
// to the account's KEM key), asked for in `Accept-Signature`. The account
// reading its own data may leave it out, and then gets none.

const invalidMac = (message: string, cause?: unknown) =>
  new PdsError(message, 'InvalidSpaceMac', 400, { cause })

/**
 * The MAC the request asks for under `profile`, with the shared secret to
 * answer it, or undefined when it asks for none. A malformed request, a bad
 * key share, an account with no KEM key or, when `required` (a space
 * credential's read), no request at all is `400 InvalidSpaceMac`. It never
 * creates a key.
 */
export const getPdsSpaceMacRequest = async (
  database: Database,
  req: Request,
  did: string,
  profile: MacProfile,
  { required = false }: { required?: boolean } = {}
): Promise<CreateMacParams | undefined> => {
  try {
    const request = parseMacRequest(
      req.headers.get('accept-signature') ?? undefined,
      profile
    )
    if (!request) {
      if (!required) return undefined
      throw invalidMac(`A MAC must be requested with tag "${profile}"`)
    }
    const stored = await database.getPdsRepoKemKey({ did })
    if (!stored) throw invalidMac('Account has no KEM key')
    const keypair = await loadPdsKemKey({ did, kemKey: stored.kemKey })
    return { ...request, sharedSecret: decapsulate(keypair, request.keyShare) }
  } catch (error) {
    if (error instanceof SpaceMacError || error instanceof SpaceKemError) {
      throw invalidMac(error.message, error)
    }
    throw error
  }
}

const appendHeaderList = (headers: Headers, name: string, values: string[]) => {
  const current = headers.get(name)
  headers.set(name, [...(current ? [current] : []), ...values].join(', '))
}

/** Marks an answer of a MAC-capable method as varying on the MAC request. */
export const varyOnPdsSpaceMac = (response: Response): Response => {
  appendHeaderList(response.headers, 'Vary', ['Accept-Signature'])
  return response
}

/**
 * An answer that can carry a MAC: with a MAC its headers, exposed to a
 * browser app (`Vary` is the method's, on every answer: `varyOnPdsSpaceMac`).
 */
export const withPdsSpaceMac = (
  response: Response,
  profile: MacProfile,
  mac: CreateMacParams | undefined,
  covered: { commit: SpaceCommit } | { uri: string; cid: Cid }
): Response => {
  if (!mac) return response
  const { headers } =
    'commit' in covered
      ? createCommitMacHeaders(covered.commit, mac)
      : createRecordMacHeaders(covered.uri as AtUriString, covered.cid, mac)
  for (const [name, value] of Object.entries(headers)) {
    response.headers.set(name, value)
  }
  appendHeaderList(response.headers, 'Access-Control-Expose-Headers', [
    MAC_COVERED_HEADER[profile],
    'signature-input',
    'signature'
  ])
  return response
}
