import {
  assertActorCanFederate,
  recordActorIfNeeded
} from '@/lib/actions/utils'
import {
  getContent,
  getLanguage,
  getReply,
  getSummary,
  getUrl
} from '@/lib/activities/note'
import { isPubliclyAddressed } from '@/lib/database/domains/status/status'
import { isLocalDomain } from '@/lib/services/domains/localDomains'
import { persistDetectedLanguage } from '@/lib/services/language-detection'
import { notifyPostAlert } from '@/lib/services/notifications/notifyPostAlert'
import { getPollFieldsFromQuestion } from '@/lib/services/polls/pollChoices'
import { queueMissingParentFetch } from '@/lib/services/statuses/parentBackfill'
import { addStatusToTimelines } from '@/lib/services/timelines'
import { ENTITY_TYPE_QUESTION, Question } from '@/lib/types/activitypub'
import {
  isSameActivityPubOrigin,
  normalizeActivityPubContent,
  toRecipientArray
} from '@/lib/utils/activitypub'
import { toLoggableUrl } from '@/lib/utils/loggableUrl'
import { logger } from '@/lib/utils/logger'

import { createJobHandle } from './createJobHandle'
import { CREATE_POLL_JOB_NAME } from './names'
import { persistNoteTags } from './noteTags'
import { actorMatchesVerifiedSender } from './verifiedSender'

export const createPollJob = createJobHandle(
  CREATE_POLL_JOB_NAME,
  async (database, message) => {
    const parseResult = Question.safeParse(
      normalizeActivityPubContent(message.data)
    )
    if (!parseResult.success) {
      logger.warn({
        message: 'Dropping malformed poll payload',
        job: CREATE_POLL_JOB_NAME,
        statusId: (message.data as { id?: unknown } | null)?.id
      })
      return
    }
    const question = parseResult.data
    if (!actorMatchesVerifiedSender(question.attributedTo, message)) {
      return
    }
    if (!isSameActivityPubOrigin(question.id, question.attributedTo)) {
      logger.warn({
        message: 'Dropping poll whose id is not on the author origin',
        job: CREATE_POLL_JOB_NAME,
        statusId: toLoggableUrl(question.id),
        actorId: toLoggableUrl(question.attributedTo)
      })
      return
    }
    if (await isLocalDomain(database, question.id)) {
      logger.warn({
        message: 'Dropping poll with local-domain id',
        job: CREATE_POLL_JOB_NAME,
        statusId: toLoggableUrl(question.id)
      })
      return
    }

    const existingStatus = await database.getStatus({
      statusId: question.id,
      withReplies: false
    })
    if (existingStatus) {
      return
    }

    if (question.type !== ENTITY_TYPE_QUESTION) {
      return
    }

    const text = getContent(question)
    const summary = getSummary(question)
    // Mirror createNoteJob: resolve the poll's declared language from its
    // content/summary locale maps so polls carry it like notes do, which lets
    // the Translate control appear on polls too.
    const language = getLanguage(question)
    // A poll's `url` is its identity on the surfaces that resolve a status by
    // url (reply threading, parent backfill, search permalinks), so a peer may
    // only name a url on its own origin. A cross-origin url would let a signed
    // poll pre-empt another status; fall back to the poll's own id.
    const statusUrl = getUrl(question.url)
    const { choices, pollType, endAt, remoteUpdatedAt } =
      getPollFieldsFromQuestion(
        question,
        new Date(question.published).getTime()
      )

    await assertActorCanFederate({
      actorId: question.attributedTo,
      database
    })

    // Recorded before the insert, not alongside it: a policy error from
    // recording must fail the job before the row exists, since a retry stops
    // at the existing-row check above.
    await recordActorIfNeeded({
      actorId: question.attributedTo,
      database,
      signingActor: { domain: message.signingDomain }
    })
    const createResult = await database.createPollWithResult({
      id: question.id,
      // A peer's `url` is served back to clients as a link, so only an
      // http(s) value on the poll's own origin is kept — the same rule
      // createNoteJob applies.
      url:
        statusUrl && isSameActivityPubOrigin(statusUrl, question.id)
          ? statusUrl
          : question.id,

      actorId: question.attributedTo,

      text,
      summary,

      to: toRecipientArray(question.to),
      cc: toRecipientArray(question.cc),

      reply: getReply(question.inReplyTo) || '',
      choices,
      pollType,
      language,
      endAt,
      remoteUpdatedAt,
      createdAt: new Date(question.published).getTime()
    })
    const { status, isNew } = createResult

    // A concurrent delivery of the same poll won the unique-key insert, so this
    // call recovered the winner's row rather than creating one. The winner's own
    // run owns every side effect below — timelines, tags, hashtag counters — so
    // re-running them here would double-count. This is the concurrent-race twin
    // of the `if (existingStatus) return` guard above, which drops a sequential
    // duplicate the same way.
    if (!isNew) {
      return
    }

    // Content-detected language, stored separately from the declared
    // `language` above so the Translate gate can fall back to it when a
    // remote poll's declared/default language doesn't match its actual
    // content.
    await persistDetectedLanguage({
      database,
      statusId: status.id,
      text,
      html: true,
      declaredLanguage: language
    })

    const [, affectedHashtags] = await Promise.all([
      addStatusToTimelines(database, status),
      persistNoteTags({
        database,
        statusId: question.id,
        note: question
      })
    ])
    // Post alerts, as createNoteJob. Never throws.
    await notifyPostAlert({ database, status })
    // The count is served to anonymous /tags/<tag> visitors; a followers-only
    // or direct poll must not move it.
    if (
      isPubliclyAddressed({
        to: toRecipientArray(question.to),
        cc: toRecipientArray(question.cc)
      })
    ) {
      for (const hashtag of affectedHashtags) {
        await database.increaseHashtagCounter({ hashtag: hashtag.slice(1) })
      }
    }
    if (affectedHashtags.length > 0) {
      await database.indexHashtagSearchDocuments({
        hashtags: affectedHashtags
      })
    }

    // A poll replying to a parent that is not stored here queues the
    // parent's fetch, last and detached, as createNoteJob does.
    await queueMissingParentFetch({
      database,
      inReplyTo: getReply(question.inReplyTo),
      signingDomain: message.signingDomain,
      detachInline: true
    })
  }
)
