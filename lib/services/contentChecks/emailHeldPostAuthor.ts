import { getConfig } from '@/lib/config'
import type { HeldPost } from '@/lib/database/domains/contentCheck/types'
import type { Database } from '@/lib/database/types'
import { sendMail } from '@/lib/services/email'
import { resolveMemberEmailIdentity } from '@/lib/services/email/sender'
import { buildHeldPostEmail } from '@/lib/services/email/templates/heldPost'
import { getStatusDetailPath } from '@/lib/utils/getStatusDetailPath'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

/**
 * Tells the author what became of a post that was kept back. It never throws:
 * the Drafts page says the same.
 */
export const emailHeldPostAuthor = async (
  database: Database,
  { id, actorId, state, reasons, statusId, draft }: HeldPost
): Promise<void> => {
  if (state === 'waiting' || state === 'released') return
  try {
    if (!getConfig().email) return
    const actor = await database.getActorFromId({ id: actorId })
    const email = actor?.account?.email
    if (!actor || !email) return
    const status = statusId
      ? await database.getStatus({ statusId, withReplies: false })
      : null
    const { brand, from } = await resolveMemberEmailIdentity(
      database,
      actor.domain
    )
    const { subject, text, html } = buildHeldPostEmail({
      recipientEmail: email,
      state,
      reasons,
      text: draft.text,
      statusPath: status && getStatusDetailPath(status),
      brand
    })
    await sendMail({ from, to: [email], subject, content: { text, html } })
  } catch (error) {
    logger.error({
      message: 'Failed to email the author of a held post',
      heldPostId: id,
      state,
      err: toLoggableError(error)
    })
  }
}
