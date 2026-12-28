// One source for "what a draft sends and under which fingerprint". The
// composers (PostBox, StatusReplyBox) and the send queue all build their
// Idempotency-Key fingerprints here, so a composer retry and a queued send of
// the same content reuse the same key and cannot duplicate a post.
//
// Type-only imports: this module is safe to load from the composer bundle.
import type { CreateNoteParams, CreatePollParams } from '@/lib/client/statuses'
import type { Duration } from '@/lib/services/statuses/pollDurations'
import type { PostBoxAttachment } from '@/lib/types/domain/attachment'
import type { QuoteApprovalPolicy } from '@/lib/types/domain/status'
import type { MastodonVisibility } from '@/lib/utils/getVisibility'

import type { DraftAttachment, DraftRecord } from './types'

// PR 2 drafts already hold fingerprints in these exact shapes: keep every key
// and its order (insertion order is the serialization order). The golden
// strings in submitRequest.test.ts pin them. `blueskyCrosspost`, and on the
// post box `language` and `sensitive`, are appended only when set, so a
// fingerprint without them keeps its old shape. An unset `visibility` or
// `quoteApprovalPolicy` is left out by JSON.stringify.

const withBlueskyCrosspost = (blueskyCrosspost?: boolean) =>
  blueskyCrosspost === undefined ? {} : { blueskyCrosspost }

const withPostOptions = (f: { language?: string; sensitive?: boolean }) => ({
  ...(f.language === undefined ? {} : { language: f.language }),
  ...(f.sensitive === undefined ? {} : { sensitive: f.sensitive })
})

export const postBoxNoteFingerprint = (f: {
  message: string
  contentWarning: string
  replyStatusId?: string | null
  quotedStatusId?: string | null
  attachmentIds: string[]
  fitnessFileId?: string | null
  visibility?: MastodonVisibility
  quoteApprovalPolicy?: QuoteApprovalPolicy
  blueskyCrosspost?: boolean
  language?: string
  sensitive?: boolean
}): string =>
  JSON.stringify({
    type: 'note',
    message: f.message,
    contentWarning: f.contentWarning,
    replyStatusId: f.replyStatusId ?? null,
    quotedStatusId: f.quotedStatusId ?? null,
    attachmentIds: f.attachmentIds,
    fitnessFileId: f.fitnessFileId ?? null,
    visibility: f.visibility,
    quoteApprovalPolicy: f.quoteApprovalPolicy,
    ...withBlueskyCrosspost(f.blueskyCrosspost),
    ...withPostOptions(f)
  })

export const postBoxPollFingerprint = (f: {
  message: string
  contentWarning: string
  choices: string[]
  durationInSeconds: Duration
  pollType: 'oneOf' | 'anyOf'
  replyStatusId?: string | null
  visibility?: MastodonVisibility
  quoteApprovalPolicy?: QuoteApprovalPolicy
  blueskyCrosspost?: boolean
  language?: string
  sensitive?: boolean
}): string =>
  JSON.stringify({
    type: 'poll',
    message: f.message,
    contentWarning: f.contentWarning,
    choices: f.choices,
    durationInSeconds: f.durationInSeconds,
    pollType: f.pollType,
    replyStatusId: f.replyStatusId ?? null,
    visibility: f.visibility,
    // Never left out: that marks a poll of `withTriedPollPolicy`.
    quoteApprovalPolicy: f.quoteApprovalPolicy ?? null,
    ...withBlueskyCrosspost(f.blueskyCrosspost),
    ...withPostOptions(f)
  })

export const replyBoxFingerprint = (f: {
  message: string
  contentWarning?: string | null
  inReplyToId: string
  visibility?: MastodonVisibility
  language?: string | null
  attachmentIds: string[]
  blueskyCrosspost?: boolean
}): string =>
  JSON.stringify({
    message: f.message,
    contentWarning: f.contentWarning ?? null,
    inReplyToId: f.inReplyToId,
    visibility: f.visibility,
    language: f.language ?? null,
    attachmentIds: f.attachmentIds,
    ...withBlueskyCrosspost(f.blueskyCrosspost)
  })

/** The uploaded (`mediaId`) branch of a draft attachment as a PostBox attachment. */
export const uploadedDraftAttachment = (
  item: DraftAttachment & { mediaId: string }
): PostBoxAttachment => ({
  type: 'upload',
  id: item.mediaId,
  mediaType: item.mediaType,
  url: item.url ?? '',
  posterUrl: item.posterUrl,
  width: item.width ?? 0,
  height: item.height ?? 0,
  ...(item.pages ? { pages: item.pages } : {}),
  name: item.description
})

export type SubmitRequest =
  | {
      kind: 'note'
      params: Omit<CreateNoteParams, 'idempotencyKey'>
      fingerprint: string
    }
  | {
      kind: 'poll'
      params: Omit<CreatePollParams, 'idempotencyKey'>
      fingerprint: string
    }

/** Throws if an attachment has no mediaId or the fitness file no fitnessFileId (upload first). */
export const buildSubmitRequest = (draft: DraftRecord): SubmitRequest => {
  const contentWarningShown = draft.contentWarningVisible
  const replyStatusId = draft.replyTo?.id

  if (draft.composer === 'post-box' && draft.poll) {
    const contentWarning = contentWarningShown ? draft.contentWarning : ''
    const { choices, durationInSeconds, pollType } = draft.poll
    return {
      kind: 'poll',
      params: {
        message: draft.text,
        contentWarning,
        choices,
        durationInSeconds,
        pollType,
        replyStatus: draft.replyTo,
        visibility: draft.visibility,
        quoteApprovalPolicy: draft.quoteApprovalPolicy,
        ...withPostOptions(draft),
        blueskyCrosspost: draft.blueskyCrosspost
      },
      fingerprint: postBoxPollFingerprint({
        message: draft.text,
        contentWarning,
        choices,
        durationInSeconds,
        pollType,
        replyStatusId,
        visibility: draft.visibility,
        quoteApprovalPolicy: draft.quoteApprovalPolicy,
        blueskyCrosspost: draft.blueskyCrosspost,
        language: draft.language,
        sensitive: draft.sensitive
      })
    }
  }

  const attachments = draft.attachments.map((item) => {
    if (!item.mediaId) {
      throw new Error(`Attachment ${item.fileName} has not been uploaded`)
    }
    return uploadedDraftAttachment({ ...item, mediaId: item.mediaId })
  })
  const attachmentIds = attachments.map((attachment) => attachment.id)

  if (draft.composer === 'reply-box') {
    if (!draft.replyTo) throw new Error('A reply draft has no post to reply to')
    const contentWarning = contentWarningShown
      ? draft.contentWarning
      : undefined
    return {
      kind: 'note',
      params: {
        message: draft.text,
        contentWarning,
        replyStatus: draft.replyTo,
        inReplyToId: draft.replyTo.id,
        visibility: draft.visibility,
        language: draft.language,
        attachments,
        blueskyCrosspost: draft.blueskyCrosspost
      },
      fingerprint: replyBoxFingerprint({
        message: draft.text,
        contentWarning,
        inReplyToId: draft.replyTo.id,
        visibility: draft.visibility,
        language: draft.language,
        attachmentIds,
        blueskyCrosspost: draft.blueskyCrosspost
      })
    }
  }

  const fitness = draft.fitnessFile
  if (fitness && !fitness.fitnessFileId) {
    throw new Error(`Fitness file ${fitness.fileName} has not been uploaded`)
  }
  const fitnessFileId = fitness?.fitnessFileId
  const contentWarning = contentWarningShown ? draft.contentWarning : ''
  return {
    kind: 'note',
    params: {
      message: draft.text,
      contentWarning,
      replyStatus: draft.replyTo,
      quotedStatus: draft.quoteOf,
      attachments,
      fitnessFileId,
      visibility: draft.visibility,
      quoteApprovalPolicy: draft.quoteApprovalPolicy,
      ...withPostOptions(draft),
      blueskyCrosspost: draft.blueskyCrosspost
    },
    fingerprint: postBoxNoteFingerprint({
      message: draft.text,
      contentWarning,
      replyStatusId,
      quotedStatusId: draft.quoteOf?.id,
      attachmentIds,
      fitnessFileId,
      visibility: draft.visibility,
      quoteApprovalPolicy: draft.quoteApprovalPolicy,
      blueskyCrosspost: draft.blueskyCrosspost,
      language: draft.language,
      sensitive: draft.sensitive
    })
  }
}

/**
 * Polls used to be sent without who can quote them, though the draft held it.
 * One tried like that has to go out the same again, under its key, or it could
 * be posted twice: this drops the policy and brings its fingerprint up to date.
 */
export const withTriedPollPolicy = (draft: DraftRecord): DraftRecord => {
  if (draft.composer !== 'post-box' || !draft.poll || !draft.submit) {
    return draft
  }
  const tried = { ...draft, quoteApprovalPolicy: undefined }
  const { fingerprint } = buildSubmitRequest(tried)
  return draft.submit.fingerprint ===
    fingerprint.replace(',"quoteApprovalPolicy":null', '')
    ? { ...tried, submit: { ...draft.submit, fingerprint } }
    : draft
}
