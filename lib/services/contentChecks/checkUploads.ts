import type { Database } from '@/lib/database/types'
import { MediaValidationError } from '@/lib/services/medias/errors'
import type { Actor } from '@/lib/types/domain/actor'

import { type FileHashes, findKnownFiles, hashFile } from './knownFiles'
import { reportContent } from './reportContent'

// A stream is opened only when it is read: one that nobody reads fails with
// an error nobody handles once its file is gone.
export type UploadedFile = Blob | Uint8Array | (() => AsyncIterable<Uint8Array>)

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
  const accountId = actor.account?.id
  if (!accountId) return
  if (!(await database.getBillingSubscription({ accountId }))) return

  const hashes: FileHashes[] = []
  for (const file of files) {
    if (file)
      hashes.push(await hashFile(typeof file === 'function' ? file() : file))
  }
  const known = await findKnownFiles(hashes)
  if (known.length === 0) return
  await reportContent(database, {
    actorId: actor.id,
    comment: `An upload was refused because it is on the list of known illegal files. SHA-256: ${known.map(({ sha256 }) => sha256).join(', ')}`
  })
  throw new MediaValidationError('This file cannot be uploaded')
}
