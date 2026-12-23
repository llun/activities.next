import type { Database } from '@/lib/database/types'
import { getAccountTrust } from '@/lib/services/billing/accountTrust'
import type { Actor } from '@/lib/types/domain/actor'
import { StatusType } from '@/lib/types/domain/status'

import { checkUploads } from './checkUploads'
import { classifyImage } from './classifyImage'
import {
  type ContentCheckResult,
  ContentCheckUnavailableError
} from './verdict'

export type PictureRefusal = { error: string; status: 422 | 503 }

/** `read` is called only when the picture is checked. */
type Picture = { read: () => Promise<Buffer>; mimeType: string }

const checkPicture = async (
  database: Database,
  actor: Actor,
  picture: Picture
): Promise<ContentCheckResult | PictureRefusal | null> => {
  const trust = await getAccountTrust(database, actor)
  if (trust?.plan !== 'shared') return null
  const buffer = await picture.read()
  // Before anybody else gets to see the picture.
  await checkUploads(database, actor, [buffer])
  try {
    return await classifyImage(buffer, picture.mimeType)
  } catch (error) {
    if (!(error instanceof ContentCheckUnavailableError)) throw error
    return {
      error:
        'Pictures cannot be checked right now. Try again in a few minutes.',
      status: 503
    }
  }
}

const refuse = (reasons: string[]): PictureRefusal => ({
  error: `This picture cannot be used. Reason: ${reasons.join(', ')}.`,
  status: 422
})

/**
 * Checks an avatar or a header, which every visitor of the profile sees and
 * which cannot be marked as sensitive. Null when it may be used.
 */
export const checkProfilePicture = async (
  database: Database,
  actor: Actor,
  picture: Picture
): Promise<PictureRefusal | null> => {
  const result = await checkPicture(database, actor, picture)
  if (!result || 'error' in result) return result
  return result.verdict === 'ok' ? null : refuse(result.reasons)
}

/**
 * Checks a picture that takes the place of another in an uploaded file: a new
 * thumbnail, or the photo as edited. It adds to what is known of the file and
 * never clears it. `statusIds` are the posts that would show it at once: they
 * are not marked as sensitive behind the author's back. Null when it may be
 * used.
 */
export const checkReplacementPicture = async (
  database: Database,
  actor: Actor,
  {
    mediaId,
    statusIds = [],
    ...picture
  }: Picture & { mediaId: string; statusIds?: string[] }
): Promise<PictureRefusal | null> => {
  const result = await checkPicture(database, actor, picture)
  if (!result || 'error' in result) return result
  if (result.verdict === 'hold') return refuse(result.reasons)
  if (result.verdict === 'sensitive') {
    const statuses = await Promise.all(
      statusIds.map((statusId) => database.getStatus({ statusId }))
    )
    if (
      statuses.some(
        (status) =>
          status &&
          status.type !== StatusType.enum.Announce &&
          !status.sensitive
      )
    ) {
      return {
        error: `Mark the posts that show this photo as sensitive first. Reason: ${result.reasons.join(', ')}.`,
        status: 422
      }
    }
  }
  // A file nobody checked yet is checked as a whole when it is posted.
  const checks = await database.getMediaChecks({ mediaIds: [mediaId] })
  if (checks.length > 0) await database.saveMediaCheck({ mediaId, ...result })
  return null
}
