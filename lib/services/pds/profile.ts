import sharp from 'sharp'

import type { Database } from '@/lib/database/types'
import {
  BlueskyImageTooLargeError,
  cutToRoom,
  fitImageForBluesky,
  pollHtmlToBlueskyPlainText
} from '@/lib/services/bluesky/crosspostText'
import { getServedHostConfig } from '@/lib/services/domains/servedDomainSnapshot'
import { getMediaPathFromFileUrl } from '@/lib/services/medias/mediaFileUrl'
import { readStoredImage } from '@/lib/services/medias/readStoredMedia'
import type { Actor } from '@/lib/types/domain/actor'
import {
  countBlueskyGraphemes,
  countBlueskyUtf8Bytes
} from '@/lib/utils/blueskyText'
import { getActorProfileUrl } from '@/lib/utils/getPersonFromActor'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { uploadPdsBlob } from './blobs'
import { getEffectivePdsRepoStatus } from './effectiveStatus'
import { withPdsRepoLock } from './lock'
import { getMovedToHost } from './moved'
import { enqueueHostedBlueskyProfileSync } from './profileQueue'
import { getPdsRecordValue, isPdsDomainEnabled } from './reads'
import { deletePdsRecordLocked, putPdsRecordLocked } from './repo'

// The `app.bsky.actor.profile` record of a hosted account, kept in step with
// the actor's own profile: the display name, the bio as plain text with a link
// back to the fediverse profile, and the avatar and banner as blobs in the
// hosted repo.

export const HOSTED_PROFILE_COLLECTION = 'app.bsky.actor.profile'
export const HOSTED_PROFILE_RKEY = 'self'

// Bluesky's algorithmic opt-out: written with the flag set while the profile
// is not discoverable here ("Suggest my profile in discovery" off), and
// removed once it is again if this server wrote it; a record the person wrote
// from a Bluesky app is left alone (a missing record reads as false). Kept
// beside the profile record, under the same singleton key.
export const HOSTED_VISIBILITY_COLLECTION =
  'app.bsky.actor.contentVisibilityDeclaration'
export const HOSTED_VISIBILITY_RKEY = 'self'

// The lexicon's limits: `maxGraphemes` and `maxLength` (UTF-8 bytes).
const DISPLAY_NAME_MAX_GRAPHEMES = 64
const DISPLAY_NAME_MAX_BYTES = 640
const DESCRIPTION_MAX_GRAPHEMES = 256
const DESCRIPTION_MAX_BYTES = 2560

// The profile fields the fediverse profile owns; every other field of the
// record belongs to whoever wrote it (the Bluesky app).
const PROFILE_SYNC_OWNED_FIELDS = new Set([
  '$type',
  'displayName',
  'description',
  'avatar',
  'banner'
])

// A settings card load re-enqueues the backfill at most once an hour, so a
// reload does not pile up jobs while a failed one still retries later.
const BACKFILL_DEDUPE_WINDOW_MS = 60 * 60 * 1000

export type HostedProfileImage = {
  $type: 'blob'
  ref: unknown
  mimeType: string
  size: number
}

const fitDescription = (bio: string, profileUrl: string): string => {
  const link = `\n\n${profileUrl}`
  const full = bio ? `${bio}${link}` : profileUrl
  if (
    countBlueskyGraphemes(full) <= DESCRIPTION_MAX_GRAPHEMES &&
    countBlueskyUtf8Bytes(full) <= DESCRIPTION_MAX_BYTES
  ) {
    return full
  }
  const room = DESCRIPTION_MAX_GRAPHEMES - countBlueskyGraphemes(link)
  const byteRoom = DESCRIPTION_MAX_BYTES - countBlueskyUtf8Bytes(link)
  const cut = cutToRoom(bio, Math.max(0, room), Math.max(0, byteRoom))
  return cut ? `${cut}${link}` : profileUrl
}

/**
 * The `app.bsky.actor.profile` record for `actor`: the display name cut to the
 * lexicon's 64 graphemes / 640 bytes, the bio as plain text followed by a blank
 * line and the profile URL (cut to 256 graphemes / 2560 bytes, keeping the
 * link), and the avatar and banner blobs when there are any.
 */
export const buildHostedBlueskyProfileRecord = ({
  actor,
  profileUrl,
  avatar,
  banner
}: {
  actor: Pick<Actor, 'name' | 'summary'>
  profileUrl: string
  avatar?: HostedProfileImage | null
  banner?: HostedProfileImage | null
}): Record<string, unknown> => {
  const name = actor.name?.trim()
  const displayName = name
    ? cutToRoom(name, DISPLAY_NAME_MAX_GRAPHEMES, DISPLAY_NAME_MAX_BYTES)
    : ''
  const bio = actor.summary ? pollHtmlToBlueskyPlainText(actor.summary) : ''
  const description = fitDescription(bio, profileUrl)

  return {
    $type: HOSTED_PROFILE_COLLECTION,
    ...(displayName ? { displayName } : null),
    ...(description ? { description } : null),
    ...(avatar ? { avatar } : null),
    ...(banner ? { banner } : null)
  }
}

// A WebP under the limit can still exceed it once re-encoded as JPEG, so the
// JPEG goes back through the same quality/size steps; null when it cannot fit.
const toJpegWithinLimit = async (
  bytes: Buffer
): Promise<{ bytes: Buffer; mimeType: string } | null> => {
  const jpeg = await sharp(bytes)
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 90 })
    .toBuffer()
  try {
    const refitted = await fitImageForBluesky(jpeg)
    return { bytes: refitted.bytes, mimeType: refitted.mimeType }
  } catch (error) {
    if (error instanceof BlueskyImageTooLargeError) return null
    throw error
  }
}

// The image bytes are read the way the cross-post code reads media: only a URL
// this instance serves its own media from, only a file the account owns, and
// only through the storage driver. A remote URL is never fetched.
const uploadProfileImage = async (
  database: Database,
  actor: Actor,
  did: string,
  url: string
): Promise<HostedProfileImage | null> => {
  const accountId = actor.account?.id
  if (!accountId) return null
  const path = getMediaPathFromFileUrl(url, getServedHostConfig())
  if (!path) return null
  if (!(await database.ownsAccountExportMediaPath({ accountId, path }))) {
    return null
  }
  const stored = await readStoredImage(database, path)
  if (!stored) return null
  const fitted = await fitImageForBluesky(stored.buffer)
  // The lexicon accepts only PNG and JPEG for avatar and banner.
  const image =
    fitted.mimeType === 'image/webp'
      ? await toJpegWithinLimit(fitted.bytes)
      : { bytes: fitted.bytes, mimeType: fitted.mimeType }
  if (!image) return null
  const uploaded = await uploadPdsBlob(database, {
    did,
    bytes: image.bytes,
    mimeType: image.mimeType
  })
  return uploaded.blob
}

const resolveProfileImage = async (
  database: Database,
  actor: Actor,
  did: string,
  url: string | undefined,
  existing: unknown
): Promise<HostedProfileImage | null> => {
  if (!url) return null
  try {
    return (
      (await uploadProfileImage(database, actor, did, url)) ??
      (existing as HostedProfileImage | null) ??
      null
    )
  } catch (error) {
    logger.warn({
      message: 'Could not sync a hosted Bluesky profile image',
      actorId: actor.id,
      err: toLoggableError(error)
    })
    return (existing as HostedProfileImage | null) ?? null
  }
}

/**
 * Writes the actor's `app.bsky.actor.profile/self` record into its hosted repo,
 * or does nothing when the repo is not active (suspended, deactivated, taken
 * down, moved out, deleted or its domain's PDS is off) or the record would be
 * unchanged. `putPdsRecordLocked` compares the record's CID, so an unchanged
 * profile commits nothing.
 *
 * The owned fields (display name, bio, avatar, banner) are rebuilt from a
 * fresh actor read under the repo lock and merged into the current record,
 * keeping every field the Bluesky app wrote; the write swaps against the CID
 * read, so two overlapping syncs cannot leave the older profile as the last
 * write. The
 * images are uploaded before the lock because `uploadPdsBlob` takes it; an
 * image edit mid-sync is applied by the sync its edit queues.
 */
export const syncHostedBlueskyProfile = async (
  database: Database,
  actorId: string
): Promise<void> => {
  const actor = await database.getActorFromId({ id: actorId })
  if (!actor) return
  const repo = await database.getPdsRepo({ actorId })
  if (!repo || repo.status === 'deleted') return
  if (getMovedToHost(repo)) return
  if (!isPdsDomainEnabled(repo.domain)) return
  if ((await getEffectivePdsRepoStatus(database, repo)) !== 'active') return

  // First, so a profile write that keeps failing never holds back the opt-out.
  await syncHostedBlueskyVisibility(database, actorId, repo.did)

  const existing = await getPdsRecordValue(database, {
    did: repo.did,
    collection: HOSTED_PROFILE_COLLECTION,
    rkey: HOSTED_PROFILE_RKEY
  })
  const current = existing?.value ?? {}
  const [avatar, banner] = await Promise.all([
    resolveProfileImage(
      database,
      actor,
      repo.did,
      actor.iconUrl,
      current.avatar
    ),
    resolveProfileImage(
      database,
      actor,
      repo.did,
      actor.headerImageUrl,
      current.banner
    )
  ])

  await withPdsRepoLock(database, repo.did, async () => {
    const latest = await database.getActorFromId({ id: actorId })
    if (!latest) return
    // The images were prepared before the lock; if they changed since, the
    // edit that changed them queued its own sync, so this one must not write
    // the stale blobs.
    if (
      latest.iconUrl !== actor.iconUrl ||
      latest.headerImageUrl !== actor.headerImageUrl
    ) {
      return
    }
    const currentRepo = await database.getPdsRepo({ actorId })
    if (!currentRepo || currentRepo.status === 'deleted') return
    if (getMovedToHost(currentRepo)) return
    if (!isPdsDomainEnabled(currentRepo.domain)) return
    if ((await getEffectivePdsRepoStatus(database, currentRepo)) !== 'active')
      return

    // Start from the record as it is now, so fields the Bluesky app wrote
    // (pinnedPost, labels, joinedViaStarterPack, ...) stay; only the fields
    // this sync owns are replaced, or removed when the actor has none.
    const stored = await getPdsRecordValue(database, {
      did: currentRepo.did,
      collection: HOSTED_PROFILE_COLLECTION,
      rkey: HOSTED_PROFILE_RKEY
    })
    const kept = Object.fromEntries(
      Object.entries(stored?.value ?? {}).filter(
        ([key]) => !PROFILE_SYNC_OWNED_FIELDS.has(key)
      )
    )
    await putPdsRecordLocked(database, {
      did: currentRepo.did,
      collection: HOSTED_PROFILE_COLLECTION,
      rkey: HOSTED_PROFILE_RKEY,
      record: {
        ...kept,
        ...buildHostedBlueskyProfileRecord({
          actor: latest,
          profileUrl: getActorProfileUrl(latest),
          avatar,
          banner
        })
      },
      swapRecord: stored?.cid ?? null
    })
  })
}

// The opt-out record, decided on the actor as read under the repo lock: put
// while `discoverable` is false, and deleted once it is not, but only when
// this server wrote it in this repo (the actor's `blueskyOptOutDid` marker,
// set before the put and cleared after the delete). An opt-out the person
// already wrote from a Bluesky app is left as theirs and never removed, and a
// delete that could not run (the account turned off, a lost job) happens on
// whichever sync comes next. An unchanged record commits nothing.
const syncHostedBlueskyVisibility = async (
  database: Database,
  actorId: string,
  did: string
) => {
  const target = {
    did,
    collection: HOSTED_VISIBILITY_COLLECTION,
    rkey: HOSTED_VISIBILITY_RKEY
  }
  await withPdsRepoLock(database, did, async () => {
    // Checked under the lock, as the profile write does: a move-out or a
    // turn-off may have committed since the caller looked.
    const repo = await database.getPdsRepo({ actorId })
    if (!repo || repo.status === 'deleted' || repo.did !== did) return
    if (getMovedToHost(repo)) return
    if (!isPdsDomainEnabled(repo.domain)) return
    if ((await getEffectivePdsRepoStatus(database, repo)) !== 'active') return
    const latest = await database.getActorFromId({ id: actorId })
    if (!latest) return
    const settings = await database.getActorSettings({ actorId })
    const writtenHere = settings?.blueskyOptOutDid === did
    if (latest.discoverable === false) {
      if (!writtenHere) {
        const existing = await getPdsRecordValue(database, target)
        if (existing?.value.hideFromAlgorithmicRecommendations === true) return
        await database.updateActor({ actorId, blueskyOptOutDid: did })
      }
      await putPdsRecordLocked(database, {
        ...target,
        record: {
          $type: HOSTED_VISIBILITY_COLLECTION,
          hideFromAlgorithmicRecommendations: true
        }
      })
    } else if (writtenHere) {
      await deletePdsRecordLocked(database, target)
      await database.updateActor({ actorId, blueskyOptOutDid: '' })
    }
  })
}

/**
 * The self-healing backfill: when a hosted account has no profile record yet,
 * queue the sync. Called when the hosted account card loads in Settings, so an
 * account created before this record existed (or whose creation write failed)
 * repairs itself the next time its owner looks at it.
 */
export const backfillHostedBlueskyProfile = async (
  database: Database,
  actor: Actor
): Promise<void> => {
  try {
    const repo = await database.getPdsRepo({ actorId: actor.id })
    if (!repo || repo.status === 'deleted') return
    if (getMovedToHost(repo)) return
    if (!isPdsDomainEnabled(repo.domain)) return
    if ((await getEffectivePdsRepoStatus(database, repo)) !== 'active') return
    const existing = await database.getPdsRecord({
      did: repo.did,
      collection: HOSTED_PROFILE_COLLECTION,
      rkey: HOSTED_PROFILE_RKEY
    })
    if (existing) return
    await enqueueHostedBlueskyProfileSync({
      actorId: actor.id,
      dedupeWindowMs: BACKFILL_DEDUPE_WINDOW_MS
    })
  } catch (error) {
    logger.warn({
      message: 'Could not check the hosted Bluesky profile backfill',
      actorId: actor.id,
      err: toLoggableError(error)
    })
  }
}
