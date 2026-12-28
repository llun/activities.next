import { z } from 'zod'

import {
  checkContent,
  getCheckedAuthor
} from '@/lib/services/contentChecks/checkContent'
import {
  RECHECK_DELAYS,
  getStatusContent,
  queueRecheck
} from '@/lib/services/contentChecks/existingPosts'
import { reportContent } from '@/lib/services/contentChecks/reportContent'
import { StatusType } from '@/lib/types/domain/status'
import { getStatusVisibility } from '@/lib/utils/getVisibility'

import { createJobHandle } from './createJobHandle'
import { RECHECK_POST_JOB_NAME } from './names'

const JobData = z.object({
  statusId: z.string(),
  attempt: z.number().int().nonnegative(),
  // The profile that wrote it, when it is not the post's own actor.
  authorActorId: z.string().optional()
})

/**
 * Checks a post that went out while the checks were down, or with another photo
 * than the one that was checked. It has been read by then, so a finding goes to
 * the moderators and changes nothing by itself.
 */
export const recheckPostJob = createJobHandle(
  RECHECK_POST_JOB_NAME,
  async (database, message) => {
    const { statusId, attempt, authorActorId } = JobData.parse(message.data)
    const status = await database.getStatus({ statusId })
    if (!status || status.type === StatusType.enum.Announce) return
    const actor = await database.getActorFromId({
      id: authorActorId ?? status.actorId
    })
    if (!actor) return
    if (
      !(await getCheckedAuthor(database, actor, getStatusVisibility(status)))
    ) {
      return
    }

    const result = await checkContent(database, actor, getStatusContent(status))
    if (!result.complete && RECHECK_DELAYS[attempt + 1]) {
      await queueRecheck(statusId, attempt + 1, authorActorId)
      return
    }
    const reason = !result.complete
      ? 'it could not be checked before or after it was published'
      : result.verdict === 'hold' ||
          (result.verdict === 'sensitive' && !status.sensitive)
        ? result.reasons.join(', ')
        : null
    if (!reason) return
    await reportContent(database, {
      actorId: actor.id,
      statusIds: [statusId],
      comment: `A check found something in a published post. Reason: ${reason}`
    })
  }
)
