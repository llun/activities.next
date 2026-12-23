import {
  assertActorCanFederate,
  recordActorIfNeeded
} from '@/lib/actions/utils'
import { getNote } from '@/lib/activities'
import { createJobHandle } from '@/lib/jobs/createJobHandle'
import { dispatchCreateNoteOrPollJob } from '@/lib/jobs/dispatchCreateNoteOrPollJob'
import { CREATE_ANNOUNCE_JOB_NAME } from '@/lib/jobs/names'
import { actorMatchesVerifiedSender } from '@/lib/jobs/verifiedSender'
import { isLocalDomain } from '@/lib/services/domains/localDomains'
import { canFederateWithDomain } from '@/lib/services/federation/domainPolicy'
import { getFederationSigningActor } from '@/lib/services/federation/getFederationSigningActor'
import { JobHandle } from '@/lib/services/queue/type'
import {
  isPublicOrUnlisted,
  isStatusPubliclyReadable
} from '@/lib/services/statusAccess'
import { addStatusToTimelines } from '@/lib/services/timelines'
import { Announce } from '@/lib/types/activitypub'
import { isBlueskyStatus } from '@/lib/types/domain/status'
import {
  isSameActivityPubOrigin,
  normalizeActivityPubAnnounce,
  toRecipientArray
} from '@/lib/utils/activitypub'
import { isBlueskyHostUrl } from '@/lib/utils/blueskyHost'
import { isBlueskyId } from '@/lib/utils/blueskyId'
import { toLoggableUrl } from '@/lib/utils/loggableUrl'
import { logger } from '@/lib/utils/logger'

export const createAnnounceJob: JobHandle = createJobHandle(
  CREATE_ANNOUNCE_JOB_NAME,
  async (database, message) => {
    const parseResult = Announce.safeParse(
      normalizeActivityPubAnnounce(message.data)
    )
    if (!parseResult.success) {
      logger.warn({
        message: 'Dropping malformed announce payload',
        job: CREATE_ANNOUNCE_JOB_NAME,
        announceId: (message.data as { id?: unknown } | null)?.id
      })
      return
    }
    const status = parseResult.data
    if (!actorMatchesVerifiedSender(status.actor, message)) {
      return
    }
    if (!isSameActivityPubOrigin(status.id, status.actor)) {
      logger.warn({
        message: 'Dropping announce whose id is not on the announcer origin',
        job: CREATE_ANNOUNCE_JOB_NAME,
        announceId: toLoggableUrl(status.id),
        actorId: toLoggableUrl(status.actor)
      })
      return
    }
    if (await isLocalDomain(database, status.id)) {
      logger.warn({
        message: 'Dropping announce with local-domain id',
        job: CREATE_ANNOUNCE_JOB_NAME,
        announceId: toLoggableUrl(status.id)
      })
      return
    }

    let object: string
    if (typeof status.object === 'string') {
      object = status.object
    } else if (
      status.object &&
      typeof (status.object as { id?: unknown }).id === 'string'
    ) {
      object = (status.object as { id: string }).id
    } else {
      return
    }

    if (isBlueskyId(object) || isBlueskyHostUrl(object)) {
      return
    }

    await assertActorCanFederate({ actorId: status.actor, database })
    const signingActor = await getFederationSigningActor(database, {
      domain: message.signingDomain
    })

    let targetStatus = await database.getStatus({
      statusId: object,
      withReplies: false
    })
    if (!targetStatus) {
      // The announced object is named by the remote Announce, so it can point
      // at another host. Check that host against federation policy before the
      // signed fetch; a policy that cannot be read throws, so the queue
      // retries rather than dropping the boost.
      if (!(await canFederateWithDomain(database, object))) {
        logger.warn({
          message:
            'Ignoring an announce whose boosted object is on a non-federated domain',
          announceId: toLoggableUrl(status.id),
          announcedObject: toLoggableUrl(object)
        })
        return
      }
      const boostedStatus = await getNote({ statusId: object, signingActor })
      if (!boostedStatus) {
        return
      }
      // `object` is the id the Announce itself named; `boostedStatus.id` is
      // SELF-REPORTED by whatever server answered that URL. What this guard
      // closes is the CROSS-ORIGIN case: createNoteJob/createPollJob persist
      // under the FETCHED id, so without it a document claiming an id on
      // someone else's host either plants attacker content in that host's id
      // space, or — when a status is already stored there — no-ops and hands
      // that status to `createAnnounce` below as `originalStatusId`.
      //
      // It does NOT make an Announce's target safe in general: a boost of an
      // ALREADY-STORED status never reaches here at all, because `getStatus`
      // above resolves it and skips this whole branch. The audience check
      // below, which runs on both arms, is what refuses a public or unlisted
      // boost of a target that is not publicly readable. See
      // docs/mastodon-api-compatibility.md, "A Fetched Document's Own `id` Is
      // Not Evidence".
      //
      // The boundary is the ORIGIN, not the exact id — the same rule the quote
      // and forwarded-activity paths apply, and the tightest one that is still
      // correct. An exact match would break real federation: a server may
      // canonicalise a URL within its own origin, and this instance's own
      // `proxy.ts` does exactly that (an Announce naming `/@user/<id>` is
      // answered with a document whose id is `/users/<user>/statuses/<n>`).
      // `createRelayAnnounceJob` records the same fact for the same fetch.
      // Cross-origin is the whole attack, because a server can already serve
      // whatever it likes at any id it owns.
      if (!isSameActivityPubOrigin(boostedStatus.id, object)) {
        logger.warn({
          message:
            'Ignoring an announce whose boosted status id is on a different origin than the announced object',
          announceId: status.id,
          announcedObjectId: object,
          fetchedStatusId: boostedStatus.id
        })
        return
      }
      await dispatchCreateNoteOrPollJob(
        database,
        boostedStatus,
        message.signingDomain
      )
      targetStatus =
        (await database.getStatus({
          statusId: object,
          withReplies: false
        })) ??
        // Reachable whenever the Announce named a same-origin alias of the
        // status rather than its canonical id — a permalink, an explicit
        // default port, a redirect the fetch followed. `getStatus` does not
        // normalize and the child job stored the row under the FETCHED
        // spelling, so the `object` lookup misses a row that was just written.
        // This is the arm #1694 added; the origin guard above is what keeps it
        // from resolving a status on someone else's host.
        (await database.getStatus({
          statusId: boostedStatus.id,
          withReplies: false
        }))
    }
    if (!targetStatus || isBlueskyStatus(targetStatus)) {
      return
    }

    const announceTo = toRecipientArray(status.to)
    const announceCc = toRecipientArray(status.cc)

    if (
      isPublicOrUnlisted({ to: announceTo, cc: announceCc }) &&
      !isStatusPubliclyReadable(targetStatus)
    ) {
      logger.warn({
        message:
          'Ignoring public or unlisted announce whose original status is not publicly readable',
        announceId: status.id,
        originalStatusId: targetStatus.id
      })
      return
    }

    const existingAnnounce = await database.getStatus({
      statusId: status.id,
      withReplies: false
    })
    if (existingAnnounce) {
      return
    }
    // Recorded before the insert, not alongside it: a policy error from
    // recording must fail the job before the row exists, since a retry stops
    // at the existing-row check above.
    await recordActorIfNeeded({ actorId: status.actor, database, signingActor })
    const announce = await database.createAnnounce({
      id: status.id,
      actorId: status.actor,
      to: announceTo,
      cc: announceCc,
      originalStatusId: targetStatus.id
    })
    if (!announce) {
      return
    }
    await addStatusToTimelines(database, announce)
  }
)
