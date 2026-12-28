import { createNoteFromUserInput } from '@/lib/actions/createNote'
import { createPollFromUserInput } from '@/lib/actions/createPoll'
import type { PostDraft } from '@/lib/database/domains/contentCheck/types'
import type { Database } from '@/lib/database/types'
import { resolveQuoteForCreate } from '@/lib/services/quotes/resolveQuoteForCreate'
import { getAttachmentsFromMediaIds } from '@/lib/services/statuses/mediaIds'
import type { Actor } from '@/lib/types/domain/actor'
import type { Status } from '@/lib/types/domain/status'

/**
 * Makes the post a draft describes, some time after it was written: its time
 * came, or it passed the checks that kept it back. Null when it can no longer
 * be made (its media or the post it replies to is gone, say).
 *
 * The idempotency key is required: a job that runs again gets the post its
 * first run made instead of making another one.
 */
export const publishPostDraft = async ({
  database,
  actor,
  draft,
  idempotency,
  requiresPassedMedia
}: {
  database: Database
  actor: Actor
  draft: Omit<PostDraft, 'idempotency'>
  idempotency: NonNullable<PostDraft['idempotency']>
  requiresPassedMedia?: boolean
}): Promise<Status | null> => {
  // Re-resolved so the post keeps its "posted via …" application.
  const client = draft.applicationId
    ? await database.getClientFromId({ clientId: draft.applicationId })
    : null
  const shared = {
    text: draft.text,
    summary: draft.summary ?? undefined,
    currentActor: actor,
    visibility: draft.visibility,
    sensitive: draft.sensitive,
    language: draft.language,
    application: client?.name
      ? { name: client.name, website: client.website ?? null }
      : undefined,
    createdAt: draft.createdAt,
    idempotency,
    blueskyCrosspost: draft.blueskyCrosspost,
    database
  }
  // The author of the quoted post may have changed who sees or quotes it.
  const quote = await resolveQuoteForCreate({
    database,
    currentActor: actor,
    quotedStatusId: draft.quotedStatusId,
    requestedPolicy: draft.quoteApprovalPolicy
  })
  if (!quote.ok) return null
  // The draft's own, else the author's default (a scheduled post keeps none).
  const { quoteApprovalPolicy } = quote
  if (draft.poll) {
    const { options, expiresIn, multiple, hideTotals } = draft.poll
    return createPollFromUserInput({
      ...shared,
      replyStatusId: draft.replyStatusId,
      choices: options,
      endAt: Date.now() + expiresIn * 1000,
      pollType: multiple ? 'anyOf' : 'oneOf',
      hideTotals,
      quoteApprovalPolicy
    })
  }
  const attachments = await getAttachmentsFromMediaIds(
    database,
    actor,
    draft.mediaIds
  )
  if (!attachments) return null
  return createNoteFromUserInput({
    ...shared,
    replyNoteId: draft.replyStatusId,
    quotedStatusId: quote.quotedStatusId,
    quoteApprovalPolicy,
    attachments,
    fitnessFileId: draft.fitnessFileId,
    requiresPassedMedia
  })
}
