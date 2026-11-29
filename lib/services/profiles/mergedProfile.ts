// A merged profile: a local fediverse profile (A) and the hosted Bluesky
// account it is joined to by a valid `bluesky_profile_merges` row (B, see
// lib/database/domains/blueskyAccount/owner.ts). The web profile and
// `GET /api/v1/accounts/:A/statuses?format=activities_next` read A, B, or both
// merged into one newest-first list, per the profile's network switch
// (./profileNetwork). Mastodon apps keep A and B as two accounts.
import type { GetActorStatusesParams } from '@/lib/database/domains/status/types'
import type { Database } from '@/lib/database/types'
import { isHostedBlueskyActorPublic } from '@/lib/services/bluesky/hostedPublic'
import {
  type ActorStatusesAudience,
  canActorReadStatus
} from '@/lib/services/statusAccess'
import { dropGroupedBlueskyCopies } from '@/lib/services/timelines/blueskyPairGrouping'
import type { Actor } from '@/lib/types/domain/actor'
import type { Attachment } from '@/lib/types/domain/attachment'
import { type Status, StatusType } from '@/lib/types/domain/status'
import {
  BLUESKY_PROFILE_PREFIX,
  isBlueskyId,
  isLocalAccountActor
} from '@/lib/utils/blueskyId'

export interface MergedBluesky {
  actorId: string
  did: string
  handle: string
}

/**
 * The Bluesky actor the profile `profileId` is merged with, or null (only a
 * valid merge row of a local profile counts, see `validMerges`). Null while
 * the profile or the Bluesky actor is suspended or the account is disabled
 * (`getPdsRepoStatusActor`), so nothing shows the merge of an account an
 * admin took down. A signed-out visitor sees the merge only while the hosted
 * account is active (`isHostedBlueskyActorPublic`, decision 3): never while
 * it is turned off, unapproved, unconfirmed, being deleted or moved out.
 */
export const getMergedBlueskyActor = async (
  database: Database,
  profileId: string,
  viewer: Actor | null
): Promise<Actor | null> => {
  if (isBlueskyId(profileId)) return null
  const ownerId = await database.getBlueskyOwnerActorId({
    actorId: profileId
  })
  if (ownerId === profileId || !isBlueskyId(ownerId)) return null
  if (!viewer) {
    if (!(await isHostedBlueskyActorPublic(database, ownerId))) return null
  } else {
    const state = await database.getPdsRepoStatusActor({
      did: ownerId.slice(BLUESKY_PROFILE_PREFIX.length)
    })
    if (
      !state ||
      state.suspendedAt != null ||
      state.account?.disabledAt != null
    ) {
      return null
    }
  }
  return database.getActorFromId({ id: ownerId })
}

/**
 * The local profile a Bluesky actor is the merged half of, under the same
 * rule as getMergedBlueskyActor, or null. Its Bluesky address then redirects
 * to the profile's Bluesky view.
 */
export const getMergedProfileOfBlueskyActor = async (
  database: Database,
  blueskyActorId: string,
  viewer: Actor | null
): Promise<Actor | null> => {
  if (!isBlueskyId(blueskyActorId)) return null
  const profileId = await database.getBlueskyHostingProfileId({
    actorId: blueskyActorId
  })
  if (profileId === blueskyActorId) return null
  const merged = await getMergedBlueskyActor(database, profileId, viewer)
  if (merged?.id !== blueskyActorId) return null
  const profile = await database.getActorFromId({ id: profileId })
  return isLocalAccountActor(profile) ? profile : null
}

export const toMergedBluesky = (actor: Actor): MergedBluesky => ({
  actorId: actor.id,
  did: actor.id.slice(BLUESKY_PROFILE_PREFIX.length),
  handle: actor.username
})

export interface ProfileStatusSource {
  actorId: string
  audience: ActorStatusesAudience
}

type ReadProfileStatusesParams = Omit<
  GetActorStatusesParams,
  | 'actorId'
  | 'limit'
  | 'publicOnly'
  | 'visibleToActorId'
  | 'includeFollowersOnly'
  | 'followersAudience'
  | 'includeHostedBluesky'
> & { limit: number }

const newestFirst = (a: Status, b: Status) =>
  b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)

/**
 * The newest `limit` statuses past the cursor across `sources`, each read
 * with its own audience: every source's newest `limit` merged by
 * (createdAt, id), the order and keyset `getActorStatuses` pages on, so the
 * last one is a cursor for both sources.
 * shortcut: a tie on createdAt across the two sources is broken by comparing
 * ids in JS, which can differ from a PostgreSQL collation on exotic ids; at
 * a page boundary that repeats or skips one of the tied rows.
 */
export const readProfileStatuses = async (
  database: Database,
  sources: ProfileStatusSource[],
  params: ReadProfileStatusesParams
): Promise<Status[]> => {
  const pages = await Promise.all(
    sources.map(({ actorId, audience }) =>
      database.getActorStatuses({
        ...params,
        actorId,
        publicOnly: audience.publicOnly,
        visibleToActorId: audience.visibleToActorId,
        includeFollowersOnly: audience.includeFollowersOnly,
        followersAudience: audience.followersAudience,
        includeHostedBluesky: audience.includeHostedBluesky
      })
    )
  )
  if (pages.length === 1) return pages[0]
  return pages.flat().sort(newestFirst).slice(0, params.limit)
}

/**
 * Drops the Bluesky copy of a post A also serves from a merged, already
 * filtered page, so the pair shows once, as A's post. A copy stays when its
 * post is not readable to this viewer (`dropGroupedBlueskyCopies`).
 */
export const dropMergedProfileCopies = ({
  database,
  profile,
  audience,
  currentActor,
  statuses,
  scanned
}: {
  database: Database
  profile: Actor
  // The viewer's audience on A.
  audience: ActorStatusesAudience
  currentActor: Actor | null
  statuses: Status[]
  scanned: Status[]
}) =>
  dropGroupedBlueskyCopies({
    database,
    actorId: currentActor?.id,
    statuses,
    scannedStatusIds: new Set(scanned.map((status) => status.id)),
    // A pair's fediverse post is A's own, so it is in A's feed whenever this
    // viewer may read it, which the filter below decides.
    feedMemberIds: async (statusIds) => new Set(statusIds),
    filterStatuses: async (originals) =>
      (
        await Promise.all(
          originals.map(async (status) =>
            status.actorId === profile.id &&
            (await canActorReadStatus({
              database,
              status,
              currentActor,
              isFollower: audience.isFollower
            }))
              ? status
              : null
          )
        )
      ).filter((status): status is Status => status !== null)
  })

/**
 * B's statuses on the profile's Replies tab: its replies to a post that is
 * not its own (the parent id is not under B's own `…/post/` prefix).
 * shortcut: one hop only, so a self-reply under a reply to someone else stays
 * on Posts; walk the chain like `getProfileRepliesTabStatusIds` if needed.
 */
export const getBlueskyRepliesTabStatusIds = (
  blueskyActorId: string,
  statuses: Status[]
): string[] =>
  statuses
    .filter(
      (status) =>
        status.type !== StatusType.enum.Announce &&
        status.actorId === blueskyActorId &&
        Boolean(status.reply) &&
        !status.reply.startsWith(`${blueskyActorId}/post/`)
    )
    .map((status) => status.id)

const MAX_ATTACHMENT_SCAN_BATCHES = 10

/**
 * A merged profile's media, newest first: each source's attachments past
 * `maxCreatedAt` (the media tab's cursor, which pages both sources) read with
 * its own audience and merged by (createdAt, id). The media of a Bluesky copy
 * is left out, since its post's own media is listed; the scan goes on until a
 * page is full or both sources end, so a short page means the end. A page
 * may run past `limit` to finish a run of media dated alike.
 */
export const readProfileAttachments = async (
  database: Database,
  sources: ProfileStatusSource[],
  { limit, maxCreatedAt }: { limit: number; maxCreatedAt?: number }
): Promise<Attachment[]> => {
  const read = (cursor?: number) =>
    Promise.all(
      sources.map(({ actorId, audience }) =>
        database.getAttachmentsForActor({
          actorId,
          limit,
          maxCreatedAt: cursor,
          publicOnly: audience.publicOnly,
          visibleToActorId: audience.visibleToActorId,
          includeFollowersOnly: audience.includeFollowersOnly,
          followersAudience: audience.followersAudience,
          includeHostedBluesky: audience.includeHostedBluesky
        })
      )
    )
  if (sources.length === 1) return (await read(maxCreatedAt))[0]
  const kept: Attachment[] = []
  let cursor = maxCreatedAt
  for (let batch = 0; batch < MAX_ATTACHMENT_SCAN_BATCHES; batch += 1) {
    const merged = (await read(cursor))
      .flat()
      .sort(
        (a, b) =>
          b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
      )
    if (merged.length === 0) break
    // The cursor is a time, so a page never ends inside a tie: a post's
    // media and its copy's are dated alike.
    const boundary =
      merged[Math.min(limit - kept.length, merged.length) - 1].createdAt
    const scanned = merged.filter((item) => item.createdAt >= boundary)
    const copies = new Set(
      (
        await database.getBlueskyPostPairs({
          statusIds: [...new Set(scanned.map((item) => item.statusId))]
        })
      ).flatMap((pair) => (pair.blueskyStatusId ? [pair.blueskyStatusId] : []))
    )
    kept.push(...scanned.filter((item) => !copies.has(item.statusId)))
    if (kept.length >= limit || merged.length < limit) break
    cursor = boundary
  }
  return kept
}
