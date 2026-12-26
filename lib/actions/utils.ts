import {
  confirmActorHandle,
  getClaimedActorHandle
} from '@/lib/activities/confirmActorHandle'
import { getActorCollectionCounts } from '@/lib/activities/getActorCollectionCounts'
import { getActorPerson } from '@/lib/activities/getActorPerson'
import { Database } from '@/lib/database/types'
import { canFederateWithDomain } from '@/lib/services/federation/domainPolicy'
import {
  type FederationRequester,
  getFederationSigningActor
} from '@/lib/services/federation/getFederationSigningActor'
import { queueProfileLinkVerification } from '@/lib/services/profile-links/queueProfileLinkVerification'
import { Actor as ActivityPubActor } from '@/lib/types/activitypub'
import { Actor } from '@/lib/types/domain/actor'
import { isSameActivityPubOrigin } from '@/lib/utils/activitypub'
import {
  getActorImageUrl,
  getActorProfileFields
} from '@/lib/utils/activitypubActor'
import { isBlueskyHostUrl } from '@/lib/utils/blueskyHost'
import { isBlueskyId } from '@/lib/utils/blueskyId'
import { getTrustedFollowersUrl } from '@/lib/utils/getVisibility'
import { logger } from '@/lib/utils/logger'

interface RecordActorIfNeededParams {
  actorId: string
  database: Database
  // The signer itself, or the local profile the fetch is made for.
  signingActor?: FederationRequester
  // Re-fetch a stored remote actor even when it is not stale, because its
  // origin just announced a change (an inbound Update(Person)).
  forceRefresh?: boolean
}

export const REMOTE_ACTOR_REFRESH_INTERVAL_MS = 3 * 86_400_000

export class BlockedFederationDomainError extends Error {
  constructor(actorId: string) {
    super(`Federation with actor domain is blocked: ${actorId}`)
    this.name = 'BlockedFederationDomainError'
  }
}

export const assertActorCanFederate = async ({
  actorId,
  database
}: RecordActorIfNeededParams): Promise<void> => {
  if (!(await canFederateWithDomain(database, actorId))) {
    throw new BlockedFederationDomainError(actorId)
  }
}

// Sync the collection sizes the remote server advertises (followers/following/
// outbox totalItems) into the actor's local counter rows — the values the
// Mastodon account serializer reads. Without this, remote actors show zero
// followers/following and a local-only status count in Mastodon clients.
// Best-effort: a failed sync leaves the existing counters untouched.
// The counters are keyed on the stored row's id — the key `hasActorCounters`
// reads — not on `person.id`, which differs for a row recorded under an alias.
const syncActorCollectionCounts = async (
  database: Database,
  rowActorId: string,
  person: ActivityPubActor,
  signingActor?: Actor
): Promise<void> => {
  try {
    const counts = await getActorCollectionCounts({ person, signingActor })
    await database.setActorCounters({
      actorId: rowActorId,
      followersCount: counts.followersCount,
      followingCount: counts.followingCount,
      statusCount: counts.statusesCount
    })
  } catch (error) {
    logger.warn({
      message: 'Failed to sync remote actor collection counts',
      actorId: rowActorId,
      error: error instanceof Error ? error.message : String(error)
    })
  }
}

export const getActorEmojiTags = (
  person: ActivityPubActor
): { type: 'emoji'; name: string; value: string }[] => {
  if (!person.tag) return []
  const rawTags = Array.isArray(person.tag) ? person.tag : [person.tag]
  return rawTags.flatMap((tag) => {
    if (
      typeof tag === 'object' &&
      tag !== null &&
      'type' in tag &&
      tag.type === 'Emoji' &&
      'name' in tag &&
      typeof tag.name === 'string' &&
      'icon' in tag &&
      typeof tag.icon === 'object' &&
      tag.icon !== null &&
      'url' in tag.icon &&
      typeof tag.icon.url === 'string'
    ) {
      return [
        {
          type: 'emoji' as const,
          name: tag.name,
          value: tag.icon.url
        }
      ]
    }
    return []
  })
}

const MAX_STORED_ALIASES = 20

// Keep only http(s) URL strings, capped, so a hostile profile cannot bloat the
// stored settings.
const isHttpUrl = (value: string) => {
  try {
    return /^https?:$/.test(new URL(value).protocol)
  } catch {
    return false
  }
}

const isPersistableMoveOrAliasUrl = (value: string) =>
  isHttpUrl(value) && !isBlueskyId(value) && !isBlueskyHostUrl(value)

const getStoredAliases = (aliases: string[] = []) =>
  aliases.filter(isPersistableMoveOrAliasUrl).slice(0, MAX_STORED_ALIASES)

// The remote profile data persisted whenever a remote actor is recorded or
// refreshed (recordActorIfNeeded here, plus the web profile page), so
// Mastodon clients see the actor's real display name, bio, images, metadata
// fields and follow-approval (locked) state instead of local defaults.
export const getPersistableProfile = (person: ActivityPubActor) => {
  const iconUrl = getActorImageUrl(person.icon)
  const headerImageUrl = getActorImageUrl(person.image)
  const tags = getActorEmojiTags(person)
  return {
    type: person.type,
    // Deliberately truthy: a remote document without a name or bio leaves the
    // stored one alone, since `updateActor` now treats '' as "clear".
    ...(person.name ? { name: person.name } : {}),
    ...(person.summary ? { summary: person.summary } : {}),
    ...(iconUrl ? { iconUrl } : {}),
    ...(headerImageUrl ? { headerImageUrl } : {}),
    // ActivityStreams treats an absent flag as "does not require approval".
    manuallyApprovesFollowers: person.manuallyApprovesFollowers ?? false,
    // Only an explicit `false` opts out, so an absent flag stays discoverable
    // and a refresh that drops the flag opts the actor back in.
    discoverable: person.discoverable !== false,
    // Mastodon's opt-in to full-text search of the actor's public posts; an
    // absent flag is "no", so a refresh that drops it opts the actor out.
    indexable: person.indexable === true,
    fields: getActorProfileFields(person),
    // An off-origin `followers` (another account's id, say) is replaced by the
    // conventional path, so a refresh also repairs a row stored before this
    // check (updateActor ignores an empty value).
    followersUrl:
      getTrustedFollowersUrl(person.id, person.followers) ??
      `${person.id}/followers`,
    inboxUrl: person.inbox,
    sharedInboxUrl: person.endpoints?.sharedInbox ?? person.inbox,
    publicKey: person.publicKey?.publicKeyPem || '',
    // A refresh that no longer carries them clears a recorded move/aliases.
    movedTo:
      person.movedTo && isPersistableMoveOrAliasUrl(person.movedTo)
        ? person.movedTo
        : null,
    alsoKnownAs: getStoredAliases(person.alsoKnownAs),
    ...(tags.length > 0 ? { tags } : {})
  }
}

// `getActorPerson` guarantees the document belongs to `person.id`'s origin,
// not that `person.id` is the actor that was asked for: requesting
// https://evil.example/x whose document claims https://victim.example/users/alice
// returns alice's real document. Recording that gave the handle
// @alice@victim.example to a row evil.example answers for on every refresh
// (its own inbox and key included), so the two ids must share an origin. A
// same-origin canonical form (Mastodon's /@bob serving /users/bob) still
// records — under the fetched id, see recordActorIfNeeded. Sharing an origin
// proves only that one host vouches for the id, username and domain, not that
// the handle is genuine: any document that host serves can claim any username
// on it, which is why a new row is created only once WebFinger confirms the
// handle (`confirmActorHandle`).
const getRequestedActorPerson = async ({
  actorId,
  signingActor
}: {
  actorId: string
  signingActor?: Actor
}) => {
  const person = await getActorPerson({ actorId, signingActor })
  if (!person) return null
  if (!isSameActivityPubOrigin(person.id, actorId)) {
    logger.warn({
      message: 'Refused remote actor whose document id is on another origin',
      actorId,
      fetchedActorId: person.id
    })
    return null
  }
  return person
}

// The one rule for persisting an actor fetched from a URL other than its own
// id. When `person.id` is not `requestedActorId` the fetched document is only a
// pointer: any URL on the origin (a user upload, say) can serve JSON claiming
// the real id with its own key and inbox, and that key would then verify every
// activity signed as the real id. Returns the document to write under
// `person.id` — the fetched one when the ids agree, otherwise what `person.id`
// itself serves, and only when that document names exactly `person.id`
// (Mastodon re-fetches the same way). `null` means persist nothing. Callers
// that already hold a row under `person.id` leave it untouched instead of
// calling this: the refresh path re-fetches a row's own id.
export const getPersistableActorPerson = async ({
  requestedActorId,
  person,
  signingActor
}: {
  requestedActorId: string
  person: ActivityPubActor
  signingActor?: Actor
}): Promise<ActivityPubActor | null> => {
  if (person.id === requestedActorId) return person
  const canonicalPerson = await getActorPerson({
    actorId: person.id,
    signingActor
  })
  if (!canonicalPerson || canonicalPerson.id !== person.id) {
    logger.warn({
      message:
        'Refused remote actor alias whose canonical id does not serve itself',
      actorId: requestedActorId,
      fetchedActorId: person.id,
      canonicalDocumentId: canonicalPerson?.id
    })
    return null
  }
  return canonicalPerson
}

// A remote actor may rename in place: the same id arrives with a new
// `preferredUsername` and/or an FEP-2c59 `webfinger` naming another domain.
// Mastodon takes the handle the document claims, confirms it with WebFinger
// (`extract_username_and_domain!` + `check_webfinger!`), renames the stored
// row only then — and applies nothing at all when the confirmation fails.
// 'unchanged': the document claims the stored handle; 'confirmed': the
// confirmed handle differs from the stored one and the row was rewritten;
// 'refused': the claim does not confirm (or the confirmed handle cannot be
// taken), so the caller must not write the refresh either.
const confirmRemoteHandleChange = async ({
  database,
  actorId,
  person,
  existingActor
}: {
  database: Database
  actorId: string
  person: ActivityPubActor
  existingActor: Actor
}): Promise<'unchanged' | 'confirmed' | 'refused'> => {
  const claimedHandle = getClaimedActorHandle({
    actorId,
    username: person.preferredUsername,
    webfinger: person.webfinger
  })
  // The stored username keeps the remote server's casing, so only an exact
  // match (and the folded domain) means "no handle change claimed".
  if (
    !claimedHandle ||
    (claimedHandle.username === existingActor.username &&
      claimedHandle.domain === existingActor.domain.toLowerCase())
  ) {
    return 'unchanged'
  }
  const confirmed = await confirmActorHandle({
    database,
    actorId,
    username: person.preferredUsername,
    webfinger: person.webfinger
  })
  if (!confirmed) {
    logger.warn({
      message:
        'Skipped a remote actor refresh whose renamed handle does not confirm',
      actorId,
      account: `${existingActor.username}@${existingActor.domain}`,
      claimedHandle: `${claimedHandle.username}@${claimedHandle.domain}`
    })
    return 'refused'
  }
  if (
    confirmed.username === existingActor.username &&
    confirmed.domain === existingActor.domain.toLowerCase()
  ) {
    return 'unchanged'
  }
  const renamed = await database.updateRemoteActorHandle({
    actorId,
    username: confirmed.username,
    domain: confirmed.domain
  })
  if (!renamed) {
    logger.warn({
      message:
        'Skipped a remote actor rename whose confirmed handle cannot be taken',
      actorId,
      account: `${existingActor.username}@${existingActor.domain}`,
      confirmedHandle: `${confirmed.username}@${confirmed.domain}`
    })
    return 'refused'
  }
  return 'confirmed'
}

export const recordActorIfNeeded = async ({
  actorId,
  database,
  signingActor,
  forceRefresh = false
}: RecordActorIfNeededParams): Promise<Actor | undefined> => {
  // Bluesky actors are never fetched as ActivityPub: stored row or nothing.
  if (isBlueskyId(actorId)) {
    return (await database.getActorFromId({ id: actorId })) ?? undefined
  }
  await assertActorCanFederate({ actorId, database })

  const existingActor = await database.getActorFromId({
    id: actorId
  })
  // Don't update local actor
  if (existingActor?.privateKey) {
    return existingActor
  }

  const getResolvedSigningActor = async () => {
    const resolvedSigningActor = await getFederationSigningActor(
      database,
      signingActor
    )
    if (!resolvedSigningActor) {
      logger.warn({
        message: 'Fetching remote actor without a federation signing actor',
        actorId
      })
    }
    return resolvedSigningActor
  }

  if (!existingActor) {
    const resolvedSigningActor = await getResolvedSigningActor()
    const fetchedPerson = await getRequestedActorPerson({
      actorId,
      signingActor: resolvedSigningActor
    })
    if (!fetchedPerson) return
    // The row is keyed on the fetched id, never on the alias that was asked
    // for (`/@bob`, `/users/bob/`, `/users/bob?x`). Keying it on the alias let
    // any URL the origin answers for occupy the actor's UNIQUE (username,
    // domain), after which the real id could never be recorded and every
    // activity from it failed on the constraint.
    if (fetchedPerson.id !== actorId) {
      const canonicalActor = await database.getActorFromId({
        id: fetchedPerson.id
      })
      if (canonicalActor) return canonicalActor
    }
    const person = await getPersistableActorPerson({
      requestedActorId: actorId,
      person: fetchedPerson,
      signingActor: resolvedSigningActor
    })
    if (!person) return
    // The row fixes `username@domain` for good (the refresh path below never
    // rewrites it), so WebFinger must vouch for the handle before it exists.
    // The handle is normally `preferredUsername@<actor host>` — host, not
    // hostname, so instances on non-standard ports keep the port in the stored
    // domain, matching getActorDomain and handle lookups — and is the handle
    // domain's own answer when only that domain confirms it.
    const handle = await confirmActorHandle({
      database,
      actorId: person.id,
      username: person.preferredUsername,
      webfinger: person.webfinger
    })
    if (!handle) return
    // A row recorded under an alias before the rule above still holds the
    // handle. It is not re-keyed here (statuses, follows and counters point at
    // its id); refuse instead of failing on the unique constraint, and leave
    // the row for an operator to remove.
    const handleOwner = await database.getActorFromUsername(handle)
    if (
      handleOwner &&
      handleOwner.username === handle.username &&
      handleOwner.id !== person.id
    ) {
      logger.warn({
        message: 'Remote actor handle is already held by a row with another id',
        actorId,
        fetchedActorId: person.id,
        storedActorId: handleOwner.id
      })
      return
    }
    const persistableProfile = getPersistableProfile(person)
    const actor = await database.createActor({
      actorId: person.id,
      username: handle.username,
      domain: handle.domain,
      ...persistableProfile,
      createdAt: new Date(person.published ?? Date.now()).getTime()
    })
    await queueProfileLinkVerification({
      actorId: person.id,
      before: undefined,
      after: persistableProfile.fields,
      remote: true
    })
    await syncActorCollectionCounts(
      database,
      person.id,
      person,
      resolvedSigningActor
    )
    return actor ?? undefined
  }

  const currentTime = Date.now()
  // Update actor if it's older than 3 day. Also refresh a fresh actor whose
  // collection counters were never synced — remote actors recorded before
  // counter syncing existed would otherwise keep showing zero
  // followers/following until the next stale refresh.
  const isStale =
    currentTime - existingActor.updatedAt > REMOTE_ACTOR_REFRESH_INTERVAL_MS
  if (
    !forceRefresh &&
    !isStale &&
    (await database.hasActorCounters({ actorId }))
  ) {
    return existingActor
  }

  const resolvedSigningActor = await getResolvedSigningActor()
  const person = await getRequestedActorPerson({
    actorId,
    signingActor: resolvedSigningActor
  })
  if (!person) {
    if (isStale) return undefined
    // A failed forced refresh leaves the fresh row as it was; the counter
    // marker below belongs to the counter-only sync.
    if (forceRefresh) return existingActor
    // A counter-only sync must not degrade the previous behavior of returning
    // the stored actor when the remote fetch fails (so the marker write is
    // best-effort too). Stamp the sync marker so an unreachable actor doesn't
    // re-trigger a blocking remote fetch on every subsequent call — the
    // 3-day stale refresh remains the retry path.
    try {
      await database.setActorCounters({ actorId })
    } catch (error) {
      logger.warn({
        message: 'Failed to mark remote actor counter sync as attempted',
        actorId,
        error: error instanceof Error ? error.message : String(error)
      })
    }
    return existingActor
  }
  // The rename check runs before the profile write: a claimed handle that
  // does not confirm aborts the whole refresh, as Mastodon's check_webfinger!
  // error does, so a profile is never recorded under an unconfirmed handle.
  if (
    (await confirmRemoteHandleChange({
      database,
      actorId,
      person,
      existingActor
    })) === 'refused'
  ) {
    return existingActor
  }

  const persistableProfile = getPersistableProfile(person)
  const actor = await database.updateActor({
    actorId,
    ...persistableProfile
  })
  // A refresh that happened re-checks only links that are verifiable and not
  // yet verified; a profile whose links are all verified sends no request.
  await queueProfileLinkVerification({
    actorId,
    before: existingActor.fields,
    after: persistableProfile.fields,
    remote: true
  })
  await syncActorCollectionCounts(
    database,
    actorId,
    person,
    resolvedSigningActor
  )
  return actor ?? undefined
}
