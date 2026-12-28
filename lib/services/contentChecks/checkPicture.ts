import type { Database } from '@/lib/database/types'
import { getAccountTrust } from '@/lib/services/billing/accountTrust'
import { getServedHostConfig } from '@/lib/services/domains/servedDomainSnapshot'
import { getMediaPathFromFileUrl } from '@/lib/services/medias/mediaFileUrl'
import type { StoredImage } from '@/lib/services/medias/readStoredMedia'
import type { Actor } from '@/lib/types/domain/actor'
import { StatusType } from '@/lib/types/domain/status'
import { getStatusVisibility } from '@/lib/utils/getVisibility'

import { isCheckedAudience } from './checkContent'
import { type StoredFile, checkFiles } from './checkMedia'
import { checkUploads } from './checkUploads'
import { classifyImage } from './classifyImage'
import {
  type ContentCheckResult,
  ContentCheckUnavailableError
} from './verdict'

export type PictureRefusal = { error: string; status: 422 | 503 }

/**
 * A picture on its way in, or one that is stored already. `read` is called only
 * when the picture is checked, and `onResult` gets what the check found, for a
 * caller that stores the picture afterwards (`saveMediaCheck`).
 */
type Picture =
  | {
      read: () => Promise<StoredImage>
      onResult?: (result: ContentCheckResult) => unknown
    }
  | StoredFile

const checkPicture = async (
  database: Database,
  actor: Actor,
  picture: Picture
): Promise<ContentCheckResult | PictureRefusal> => {
  try {
    if ('path' in picture) return await checkFiles(database, [picture])
    const { buffer, mimeType } = await picture.read()
    // Before anybody else gets to see the picture.
    await checkUploads(database, actor, [buffer])
    const result = await classifyImage(buffer, mimeType)
    picture.onResult?.(result)
    return result
  } catch (error) {
    if (!(error instanceof ContentCheckUnavailableError)) throw error
    return {
      error:
        'Pictures cannot be checked right now. Try again in a few minutes.',
      status: 503
    }
  }
}

const isChecked = async (database: Database, actor: Actor) =>
  (await getAccountTrust(database, actor))?.plan === 'shared'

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
  if (!(await isChecked(database, actor))) return null
  const result = await checkPicture(database, actor, picture)
  if ('error' in result) return result
  return result.verdict === 'ok' ? null : refuse(result.reasons)
}

/**
 * `checkProfilePicture` for an avatar or a header named by the URL of a file
 * stored here, which was uploaded as something else.
 */
export const checkProfilePictureUrls = async (
  database: Database,
  actor: Actor,
  urls: (string | null | undefined)[]
): Promise<PictureRefusal | null> => {
  for (const url of urls) {
    const path = url && getMediaPathFromFileUrl(url, getServedHostConfig())
    if (!path) continue
    const refusal = await checkProfilePicture(database, actor, {
      path,
      mimeType: 'image/*',
      mediaId: null
    })
    if (refusal) return refusal
  }
  return null
}

/**
 * Checks a picture that takes the place of another in an uploaded file: a new
 * thumbnail, the photo as edited, or the original an edit goes back to. Only
 * when a post that everyone can see has the file, whose gallery or post would
 * show it at once; any other file is checked when it is posted, and one in a
 * post that is still kept back stays as it is. A post is not
 * marked as sensitive behind its author's back. Null when it may be used.
 */
export const checkReplacementPicture = async (
  database: Database,
  actor: Actor,
  mediaId: string,
  picture: Picture
): Promise<PictureRefusal | null> => {
  if (!(await isChecked(database, actor))) return null
  // What a moderator looks at is what goes out.
  if (
    await database.isMediaInOpenHeldPost({
      mediaId,
      accountId: actor.account!.id
    })
  ) {
    return {
      error:
        'A post with this photo is being checked. You can change the photo once that is done.',
      status: 422
    }
  }
  const { statusIds = [] } =
    (await database.getMediaWithAttachedStatusIds({ mediaId })) ?? {}
  const posts = (
    await Promise.all(
      statusIds.map((statusId) =>
        database.getStatus({ statusId, withReplies: false })
      )
    )
  ).filter(
    (status) =>
      status !== null &&
      status.type !== StatusType.enum.Announce &&
      isCheckedAudience(getStatusVisibility(status))
  )
  if (posts.length === 0) return null

  const result = await checkPicture(database, actor, picture)
  if ('error' in result) return result
  if (result.verdict === 'hold') return refuse(result.reasons)
  if (
    result.verdict === 'sensitive' &&
    posts.some(
      (status) =>
        status?.type !== StatusType.enum.Announce && !status?.sensitive
    )
  ) {
    return {
      error: `Mark the posts that show this photo as sensitive first. Reason: ${result.reasons.join(', ')}.`,
      status: 422
    }
  }
  return null
}
