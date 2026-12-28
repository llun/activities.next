import { z } from 'zod'

import { getNote } from '@/lib/activities'
import { isActivityPubDocumentResponse } from '@/lib/activities/activityPubResponse'
import { compactActivityPub } from '@/lib/activities/jsonld'
import { signedActivityPubRequest } from '@/lib/activities/signedRequest'
import { isLocalDomain } from '@/lib/services/domains/localDomains'
import { canFederateWithDomain } from '@/lib/services/federation/domainPolicy'
import { getFederationSigningActor } from '@/lib/services/federation/getFederationSigningActor'
import { isPublicOrUnlisted } from '@/lib/services/statusAccess'
import { ENTITY_TYPE_QUESTION, Tombstone } from '@/lib/types/activitypub'
import {
  isSameActivityPubOrigin,
  normalizeActorId
} from '@/lib/utils/activitypub'
import { withSpan } from '@/lib/utils/trace'

import { createJobHandle } from './createJobHandle'
import { dispatchCreateNoteOrPollJob } from './dispatchCreateNoteOrPollJob'
import {
  PROCESS_FORWARDED_ACTIVITY_JOB_NAME,
  UPDATE_NOTE_JOB_NAME,
  UPDATE_POLL_JOB_NAME
} from './names'
import { updateNoteJob } from './updateNoteJob'
import { updatePollJob } from './updatePollJob'

// A FORWARDED activity (AP §7.1.2 inbox forwarding): delivered by a server
// whose HTTP signature verified as some OTHER actor than the activity's
// `actor` — e.g. Mastodon fanning a reply's Create/Delete out to the thread
// owner's followers, signed with the thread owner's key. The payload's
// authorship is unverified, so this job trusts NOTHING from it except the
// object-id pointer: authenticity comes from re-fetching the object from its
// origin, the same doctrine as createRelayAnnounceJob. The message carries no
// verifiedSenderActorId by contract — the signer is the forwarder, not the
// author, and downstream jobs must not be told otherwise.
const ForwardedActivity = z
  .object({
    id: z.string(),
    type: z.enum(['Create', 'Update', 'Delete']),
    actor: z.string(),
    object: z.union([z.string(), z.object({ id: z.string() }).passthrough()])
  })
  .passthrough()

const isHttpUrl = (value: string): boolean => {
  try {
    const { protocol } = new URL(value)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

const getObjectId = (object: string | { id: string }): string =>
  typeof object === 'string' ? object : object.id

interface ValidatedTombstone {
  id: string
}

const getValidatedTombstone = async (
  body: string,
  objectId: string
): Promise<ValidatedTombstone | null> => {
  try {
    const compacted = await compactActivityPub(JSON.parse(body))
    const parsed = Tombstone.safeParse(compacted)
    if (
      parsed.success &&
      isHttpUrl(parsed.data.id) &&
      isSameActivityPubOrigin(parsed.data.id, objectId)
    ) {
      return { id: parsed.data.id }
    }
    return null
  } catch {
    return null
  }
}

export const processForwardedActivityJob = createJobHandle(
  PROCESS_FORWARDED_ACTIVITY_JOB_NAME,
  async (database, message) => {
    await withSpan('job', 'processForwardedActivity', {}, async (span) => {
      const parsed = ForwardedActivity.safeParse(message.data)
      if (!parsed.success) {
        span.setAttribute('outcome', 'malformed')
        return
      }
      const activity = parsed.data
      span.setAttribute('activityId', activity.id)
      span.setAttribute('activityType', activity.type)

      const objectId = getObjectId(activity.object)
      if (!isHttpUrl(objectId) || !isHttpUrl(activity.actor)) {
        span.setAttribute('outcome', 'malformed')
        return
      }
      // The pointer must live on the claimed author's own origin: that is what
      // makes the re-fetch authoritative for THIS activity, and it stops a
      // forwarder from steering this instance into fetching arbitrary hosts.
      if (!isSameActivityPubOrigin(objectId, activity.actor)) {
        span.setAttribute('outcome', 'cross_origin_object')
        return
      }
      // Never re-fetch our own object, on any domain this server serves (the
      // primary host or a concrete trusted host), not just the primary one.
      if (await isLocalDomain(database, objectId)) {
        span.setAttribute('outcome', 'local_object')
        return
      }
      if (!(await canFederateWithDomain(database, activity.actor))) {
        span.setAttribute('outcome', 'domain_not_federatable')
        return
      }
      const signingActor = await getFederationSigningActor(database, {
        domain: message.signingDomain
      })
      // Without the instance signing actor we cannot make the signed origin
      // fetch most servers require, so skip rather than fetch unsigned.
      if (!signingActor) {
        span.setAttribute('outcome', 'no_signing_actor')
        return
      }

      if (activity.type === 'Delete') {
        // An actor self-delete is delivered directly by its origin (signer ===
        // actor) and never arrives forwarded; the guard's unknown-actor fast
        // path handles the unknown case. Never treat an actor URL as a status.
        if (normalizeActorId(objectId) === normalizeActorId(activity.actor)) {
          span.setAttribute('outcome', 'actor_delete_skipped')
          return
        }
        let response: Awaited<ReturnType<typeof signedActivityPubRequest>>
        try {
          response = await signedActivityPubRequest({
            actor: signingActor,
            database,
            method: 'GET',
            url: objectId,
            // The answer is authoritative only because objectId's origin gave
            // it: a 404 or a Tombstone served after a hop onto another host
            // would be that host deleting the claimed author's status.
            requestOptions: { allowCrossHostRedirects: false }
          })
        } catch {
          // A network failure (or a refused cross-host redirect) is AMBIGUOUS
          // and must never confirm a delete.
          span.setAttribute('outcome', 'origin_unreachable')
          return
        }
        const { statusCode } = response
        // A 200 confirms the delete only when it is the origin's own
        // Tombstone, never a same-origin upload that merely looks like one.
        const tombstone = isActivityPubDocumentResponse(response, objectId)
          ? await getValidatedTombstone(response.body, objectId)
          : null
        // A 404 proves nothing about a post the instance actor may not read:
        // the origin gives the same answer for a followers-only or direct post
        // that still exists, so anyone could have it deleted here. The origin
        // delivers the Delete of such a post directly.
        const stored =
          statusCode === 404
            ? await database.getStatus({
                statusId: objectId,
                withReplies: false
              })
            : null
        const confirmed =
          (statusCode === 404 && (!stored || isPublicOrUnlisted(stored))) ||
          statusCode === 410 ||
          Boolean(tombstone)
        if (!confirmed) {
          span.setAttribute('outcome', 'delete_unconfirmed')
          span.setAttribute('originStatusCode', statusCode)
          return
        }
        // Origin no longer serves the object, so removing our copy is safe.
        // Still scope to the claimed author: a forged pointer at someone
        // else's (coincidentally 404ing) id must not delete a status the
        // claimed author does not own.
        const actorId = normalizeActorId(activity.actor) ?? undefined
        await database.deleteStatus({
          statusId: objectId,
          actorId
        })
        if (tombstone && tombstone.id !== objectId) {
          await database.deleteStatus({
            statusId: tombstone.id,
            actorId
          })
        }
        span.setAttribute('outcome', 'delete_confirmed')
        return
      }

      // Create / Update: the authentic content is the note as ORIGIN serves
      // it. The forwarded payload's embedded object is discarded entirely.
      if (activity.type === 'Create') {
        const existing = await database.getStatus({
          statusId: objectId,
          withReplies: false
        })
        if (existing) {
          span.setAttribute('outcome', 'already_stored')
          return
        }
      }
      const note = await getNote({ statusId: objectId, signingActor })
      if (!note) {
        span.setAttribute('outcome', 'origin_fetch_failed')
        return
      }
      if (!isHttpUrl(note.id) || !isSameActivityPubOrigin(note.id, objectId)) {
        span.setAttribute('outcome', 'returned_id_unauthorized')
        return
      }
      // The fetched note must be attributed to the actor the forwarded
      // activity named — otherwise the envelope lied about authorship.
      if (
        normalizeActorId(note.attributedTo) !== normalizeActorId(activity.actor)
      ) {
        span.setAttribute('outcome', 'attribution_mismatch')
        return
      }
      // Hand the FETCHED note to the normal pipeline, deliberately without a
      // verifiedSenderActorId: authenticity came from the origin fetch, so the
      // forwarder's signature does not have to match the note's author —
      // exactly how createRelayAnnounceJob calls createNoteJob. createNoteJob
      // and createPollJob still enforce the author's own federation policy itself.
      const stored = await database.getStatus({
        statusId: note.id,
        withReplies: false
      })
      if (activity.type === 'Update' && stored) {
        if (note.type === ENTITY_TYPE_QUESTION) {
          await updatePollJob(database, {
            id: note.id,
            name: UPDATE_POLL_JOB_NAME,
            data: note,
            signingDomain: message.signingDomain
          })
        } else {
          await updateNoteJob(database, {
            id: note.id,
            name: UPDATE_NOTE_JOB_NAME,
            data: note,
            signingDomain: message.signingDomain
          })
        }
        span.setAttribute('outcome', 'update_applied')
        return
      }
      await dispatchCreateNoteOrPollJob(database, note, message.signingDomain)
      span.setAttribute('outcome', 'create_stored')
    })
  }
)
