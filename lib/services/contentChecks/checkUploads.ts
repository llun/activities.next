import type { Database } from '@/lib/database/types'
import { MediaValidationError } from '@/lib/services/medias/errors'
import type { Actor } from '@/lib/types/domain/actor'

import { type KnownHashes, findKnownFiles, hashFile } from './knownFiles'
import { reportContent } from './reportContent'

// A stream is opened only when it is read: one that nobody reads fails with
// an error nobody handles once its file is gone.
export type UploadedFile = Blob | Uint8Array | (() => AsyncIterable<Uint8Array>)

const isOnPlan = async (database: Database, actor: Actor) =>
  Boolean(
    actor.account?.id &&
    (await database.getBillingSubscription({ accountId: actor.account.id }))
  )

const refuseKnown = async (
  database: Database,
  actor: Actor,
  hashes: KnownHashes[]
) => {
  const known = await findKnownFiles(hashes)
  if (known.length === 0) return
  await reportContent(database, {
    actorId: actor.id,
    comment: `An upload was refused because it is on the list of known illegal files. ${known
      .map(({ sha1, sha256 }) =>
        sha256 ? `SHA-256: ${sha256}` : `SHA-1: ${sha1}`
      )
      .join(', ')}`
  })
  throw new MediaValidationError('This file cannot be uploaded')
}

/**
 * Looks the files of an upload up in the list of known illegal files, before
 * any of them is stored. For every account on a plan, whatever the files are
 * for; an account without one uploads as before.
 *
 * @throws MediaValidationError when a file is on the list. The moderators get
 * its hash, and the file is not kept.
 * @throws ContentCheckUnavailableError when that could not be found out.
 */
export const checkUploads = async (
  database: Database,
  actor: Actor,
  files: (UploadedFile | null | undefined)[]
): Promise<void> => {
  if (!(await isOnPlan(database, actor))) return
  const hashes: KnownHashes[] = []
  for (const file of files) {
    if (file)
      hashes.push(await hashFile(typeof file === 'function' ? file() : file))
  }
  await refuseKnown(database, actor, hashes)
}

/**
 * `checkUploads` for a file that goes to the storage directly, before its
 * upload is signed: from then on whoever has its address can read it. The
 * storage takes only a file with this SHA-1. `checkUploads` still follows once
 * the file is there.
 */
export const checkAnnouncedUpload = async (
  database: Database,
  actor: Actor,
  sha1: string
): Promise<void> => {
  if (await isOnPlan(database, actor)) {
    await refuseKnown(database, actor, [{ sha1 }])
  }
}
