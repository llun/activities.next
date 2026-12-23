import { isActivityPubDocumentResponse } from '@/lib/activities/activityPubResponse'
import { compactActivityPub } from '@/lib/activities/jsonld'
import { BaseNote, getQuoteTargetId } from '@/lib/activities/note'
import { QuoteAuthorization } from '@/lib/activities/quoteRequest'
import { signedActivityPubRequest } from '@/lib/activities/signedRequest'
import { Database } from '@/lib/database/types'
import { canFederateWithDomain } from '@/lib/services/federation/domainPolicy'
import { getFederationSigningActor } from '@/lib/services/federation/getFederationSigningActor'
import {
  QuoteState,
  Status,
  getOriginalStatus
} from '@/lib/types/domain/status'
import { isSameActivityPubOrigin } from '@/lib/utils/activitypub'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

type VerifyRemoteQuoteParams = {
  database: Database
  // The quoting note (already compacted at the inbox boundary).
  note: BaseNote
  // The quoting actor id (the note's attributedTo, normalized).
  actorId: string
  // The quoted status, if we already have it locally; null otherwise.
  quotedStatus: Status | null
  // `JobMessage.signingDomain` of the delivery being processed.
  signingDomain?: string
}

/**
 * The outcome of checking a stamp uri, kept THREE-valued on purpose.
 * `unavailable` (the document could not be read at all) is not the same claim
 * as `mismatch` (it was read and does not authorize this edge), and a caller
 * that collapses them punishes a transient 503 exactly as it punishes a forgery.
 */
export type QuoteAuthorizationStampCheck =
  'verified' | 'mismatch' | 'unavailable'

/**
 * Confirm a stamp uri really is a QuoteAuthorization the quoted author issued
 * for this exact (quoting note → quoted status) pair. Shared with the quoter
 * side of the handshake, which must not store a `result` it never checked: the
 * uri is remote-supplied, and `authorizationUri` is matched by `deleteObjectJob`
 * when deciding whether a Delete is a quote revocation.
 *
 * A uri outside the quoted author's authority is a `mismatch` — that is decided
 * locally and needs no fetch. Everything the fetch itself can fail on (non-200,
 * timeout, unparseable body, a document that does not validate as a
 * QuoteAuthorization) is `unavailable`, because none of it disproves the stamp.
 */
export const verifyQuoteAuthorizationStamp = async ({
  database,
  stampUri,
  quotedAuthorId,
  quotingStatusId,
  quotedStatusId,
  signingDomain
}: {
  database: Database
  stampUri: string
  quotedAuthorId: string
  quotingStatusId: string
  quotedStatusId: string
  signingDomain?: string
}): Promise<QuoteAuthorizationStampCheck> => {
  if (!isSameActivityPubOrigin(stampUri, quotedAuthorId)) return 'mismatch'
  const stamp = await fetchQuoteAuthorization(database, stampUri, signingDomain)
  if (!stamp) return 'unavailable'
  const matches =
    isSameActivityPubOrigin(stamp.id, quotedAuthorId) &&
    stamp.attributedTo === quotedAuthorId &&
    stamp.interactingObject === quotingStatusId &&
    stamp.interactionTarget === quotedStatusId
  return matches ? 'verified' : 'mismatch'
}

/**
 * Fetch and validate the FEP-044f QuoteAuthorization stamp. Signed with the
 * headless instance actor (every s2s fetch uses the instance signer), compacted,
 * and safe-parsed. Any failure yields null so the caller degrades to `pending`.
 */
const fetchQuoteAuthorization = async (
  database: Database,
  stampUri: string,
  signingDomain?: string
): Promise<QuoteAuthorization | null> => {
  try {
    // The stamp uri is remote-supplied and the same-origin check only ties it
    // to the quoted author, not to this server's federation policy: a host we
    // refuse must not be contacted at all. An undecidable policy is a refusal
    // here — the note row is already written (or this runs inline in an inbox),
    // so a retry cannot redo it and the caller degrades to `pending`.
    if (!(await canFederateWithDomain(database, stampUri))) return null
    const signingActor = await getFederationSigningActor(database, {
      domain: signingDomain
    })
    const response = await signedActivityPubRequest({
      actor: signingActor,
      database,
      method: 'GET',
      url: stampUri,
      accept: 'application/activity+json',
      // The stamp is trusted because the quoted author's origin served it; a
      // hop onto another host would let that host issue the approval.
      requestOptions: { allowCrossHostRedirects: false }
    })
    if (!isActivityPubDocumentResponse(response, stampUri)) return null
    const compacted = await compactActivityPub(JSON.parse(response.body))
    const parsed = QuoteAuthorization.safeParse(compacted)
    return parsed.success ? parsed.data : null
  } catch (error) {
    logger.warn({
      message: 'Failed to fetch quote authorization stamp',
      err: toLoggableError(error),
      error: error instanceof Error ? error.message : String(error)
    })
    return null
  }
}

/**
 * Decide the stored state of an inbound remote quote, applying the FEP-044f
 * receiver rules:
 * - quoter == quoted author (self-quote) → `accepted` (same-authority shortcut);
 * - a `quoteAuthorization` stamp that is hosted under the quoted author's own
 *   authority (both the fetched URL and the stamp's declared id) AND dereferences
 *   to a valid QuoteAuthorization whose three fields (attributedTo,
 *   interactingObject, interactionTarget) all match → `accepted`;
 * - anything else (no stamp, unknown quoted author, foreign-authority stamp,
 *   fetch/parse failure, field mismatch) → `pending` (rendered as an unapproved
 *   placeholder, never dropped).
 */
export const verifyRemoteQuote = async ({
  database,
  note,
  actorId,
  quotedStatus,
  signingDomain
}: VerifyRemoteQuoteParams): Promise<QuoteState> => {
  const quotedStatusId = getQuoteTargetId(note)
  if (!quotedStatusId) return 'pending'

  const quotedAuthorId = quotedStatus
    ? getOriginalStatus(quotedStatus).actorId
    : null

  // Same-authority shortcut: the quoted author is the quoter.
  if (quotedAuthorId && quotedAuthorId === actorId) return 'accepted'

  const stampUri = note.quoteAuthorization
  if (!stampUri) return 'pending'

  // We can only verify the stamp's `attributedTo` against a known quoted author.
  // Without the quoted status locally we cannot confirm the author, so treat the
  // quote as unapproved rather than trusting a stamp the quoter chose.
  if (!quotedAuthorId) return 'pending'

  // The stamp must actually be hosted under the quoted author's authority —
  // both the URL we fetch and the id the document claims — otherwise a quoter
  // could serve a forged stamp naming the author in `attributedTo`. Checked
  // before the fetch so a foreign-authority uri is never dereferenced.
  if (!isSameActivityPubOrigin(stampUri, quotedAuthorId)) return 'pending'

  const stamp = await fetchQuoteAuthorization(database, stampUri, signingDomain)
  if (!stamp) return 'pending'

  const valid =
    isSameActivityPubOrigin(stamp.id, quotedAuthorId) &&
    // FEP-044f three-field match: issued by the quoted author, for this exact
    // quoting note, targeting this exact quoted status.
    stamp.attributedTo === quotedAuthorId &&
    stamp.interactingObject === note.id &&
    stamp.interactionTarget === quotedStatusId
  return valid ? 'accepted' : 'pending'
}
