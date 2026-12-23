import { getNote } from '@/lib/activities'
import { getContent, getSummary } from '@/lib/activities/note'
import { Database } from '@/lib/database/types'
import type { FederationRequester } from '@/lib/services/federation/getFederationSigningActor'
import { getFederationSigningActor } from '@/lib/services/federation/getFederationSigningActor'
import { ENTITY_TYPE_QUESTION, Question } from '@/lib/types/activitypub'
import { Status, StatusPoll, StatusType } from '@/lib/types/domain/status'
import {
  normalizeActivityPubContent,
  normalizeActivityPubUri
} from '@/lib/utils/activitypub'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { withSpan } from '@/lib/utils/trace'

import {
  getPollChoicesFromQuestion,
  getPollEndAtFromQuestion,
  parseQuestionTime
} from './pollChoices'

const FAILURE_COOLDOWN_MS = 60 * 1000
const REFRESH_WAIT_BUDGET_MS = 5_000

const inflightPollSyncs = new Map<string, Promise<StatusPoll | null>>()
const failedPollSyncsAt = new Map<string, number>()

export const resetSyncRemotePollStateForTesting = () => {
  inflightPollSyncs.clear()
  failedPollSyncsAt.clear()
}

const raceWithBudget = <T>(promise: Promise<T>, budgetMs: number) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const budget = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), budgetMs)
  })
  return Promise.race([promise, budget]).finally(() => clearTimeout(timer))
}

const performPollSync = async ({
  database,
  status,
  signingActor
}: {
  database: Database
  status: StatusPoll
  // The signer itself, or the local profile the sync is made for.
  signingActor?: FederationRequester
}): Promise<StatusPoll | null> => {
  try {
    const signer = await getFederationSigningActor(
      database,
      signingActor
    ).catch(() => undefined)

    const remoteData = await getNote({
      statusId: status.id,
      signingActor: signer
    })
    if (!remoteData) {
      failedPollSyncsAt.set(status.id, Date.now())
      return null
    }

    const parseResult = Question.safeParse(
      normalizeActivityPubContent(remoteData)
    )
    if (
      !parseResult.success ||
      parseResult.data.type !== ENTITY_TYPE_QUESTION
    ) {
      failedPollSyncsAt.set(status.id, Date.now())
      return null
    }

    const question = parseResult.data

    // A fetched document's `id` is SELF-REPORTED by the remote server, and
    // `updatePoll` resolves its target with a bare `where('id', ?)` — no
    // ownership filter, no type filter. So a hostile server answering this
    // poll's own URL with a document claiming an unrelated status's id would
    // rewrite that status's text, spoiler and choice tallies and record a
    // `status_history` revision that reads as a genuine edit by its author,
    // local users included. Trust only the id we asked for: a mismatch is a
    // failed sync, not a document to apply to this row. Normalized on both
    // sides so a benign serialization difference is not mistaken for a
    // substitution — the parser's own folds, which include scheme/host case, a
    // default port, dot segments, IDNA host mapping and characters it must
    // percent-ENCODE. Check the parser rather than that list before relying on
    // a specific fold. Two it does not do: it never percent-DECODEs (`%7E` and
    // `~` still differ) and it does not fold a trailing slash on a non-empty
    // path. Both are fine here, where the id we fetch is the origin's own
    // canonical id and should come back spelled the way we stored it.
    if (
      normalizeActivityPubUri(question.id) !==
      normalizeActivityPubUri(status.id)
    ) {
      logger.warn({
        message: 'Ignoring a remote poll whose id does not match the request',
        statusId: status.id,
        remoteStatusId: question.id
      })
      failedPollSyncsAt.set(status.id, Date.now())
      return null
    }

    // A fetch never resets votes or changes options (that is updatePollJob's
    // job, on an Update): updatePoll writes a tally only where the title at that
    // position still matches, and an option without `replies` keeps its stored
    // tally. When the fetched option set or mode differs, the fetch's `updated`
    // is not recorded, so the Update carrying that change stays explicit.
    // Compare against the row as it is now, not the caller's snapshot: an
    // Update that committed while this fetch was in flight must not be
    // reverted by an older document.
    const fresh = await database.getStatus({
      statusId: status.id,
      withReplies: false
    })
    const stored =
      fresh?.type === StatusType.enum.Poll ? (fresh as StatusPoll) : status
    const fetchedOptions = (question.oneOf ?? question.anyOf ?? []).map(
      (answer) => answer.name
    )
    const fetchedPollType = question.oneOf
      ? 'oneOf'
      : question.anyOf
        ? 'anyOf'
        : stored.pollType
    const optionsMatch =
      fetchedPollType === stored.pollType &&
      fetchedOptions.length === stored.choices.length &&
      fetchedOptions.every(
        (title, index) => title === stored.choices[index]?.title
      )
    const choices = getPollChoicesFromQuestion(question, stored.choices)

    // The text, summary and deadline apply only from a document at least as new
    // as the last applied edit, and a newer document's `updated` is recorded so a late, older Update
    // cannot revert what this fetch applied.
    const fetchedUpdatedAt = parseQuestionTime(question.updated)
    const storedUpdatedAt = stored.remoteUpdatedAt
    // A document older than the last applied edit is skipped whole, as
    // Mastodon's already_updated_more_recently? does: its tallies may predate
    // an option change that reset them.
    if (
      fetchedUpdatedAt !== undefined &&
      storedUpdatedAt !== undefined &&
      fetchedUpdatedAt < storedUpdatedAt
    ) {
      failedPollSyncsAt.delete(status.id)
      return stored
    }
    // Text, summary and deadline follow the options: a fetch whose option set
    // differs leaves them to the Update that carries the whole edit, so one
    // edit never records a mixed revision.
    const current =
      optionsMatch &&
      (storedUpdatedAt === undefined ||
        (fetchedUpdatedAt !== undefined && fetchedUpdatedAt >= storedUpdatedAt))
    const remoteUpdatedAt =
      current &&
      fetchedUpdatedAt !== undefined &&
      (storedUpdatedAt === undefined || fetchedUpdatedAt > storedUpdatedAt)
        ? fetchedUpdatedAt
        : undefined
    const text = current ? getContent(question) : undefined
    const summary = current ? getSummary(question) : undefined
    const endAt = current
      ? getPollEndAtFromQuestion(question, stored.endAt)
      : undefined

    const updated = await database.updatePoll({
      // The id-match guard above already proves these are the same poll; using
      // `status.id` keeps the write target correct by construction rather than
      // by that guard alone, and matches the row this sync was asked about.
      statusId: status.id,
      ...(text !== undefined ? { text } : {}),
      ...(summary !== undefined ? { summary } : {}),
      choices,
      ...(endAt !== undefined ? { endAt } : {}),
      ...(remoteUpdatedAt !== undefined ? { remoteUpdatedAt } : {}),
      // Every decision above, the tallies' positions included, used this read;
      // an explicit Update that commits before the write lands always moves
      // the stored `updated`, which makes this write a no-op.
      expectedRemoteUpdatedAt: storedUpdatedAt ?? null
    })

    failedPollSyncsAt.delete(status.id)
    return (updated as StatusPoll) ?? stored
  } catch (error) {
    logger.warn({
      message: 'Failed to sync remote poll',
      statusId: status.id,
      err: toLoggableError(error)
    })
    failedPollSyncsAt.set(status.id, Date.now())
    return null
  }
}

export const syncRemotePoll = async ({
  database,
  status,
  signingActor
}: {
  database: Database
  status: Status
  // The signer itself, or the local profile the sync is made for.
  signingActor?: FederationRequester
}): Promise<Status> =>
  withSpan('service', 'syncRemotePoll', { statusId: status.id }, async () => {
    if (status.type !== StatusType.enum.Poll || status.isLocalActor) {
      return status
    }

    const failedAt = failedPollSyncsAt.get(status.id)
    if (failedAt && Date.now() - failedAt < FAILURE_COOLDOWN_MS) {
      return status
    }

    let inflight = inflightPollSyncs.get(status.id)
    if (!inflight) {
      inflight = performPollSync({ database, status, signingActor }).finally(
        () => {
          inflightPollSyncs.delete(status.id)
        }
      )
      inflightPollSyncs.set(status.id, inflight)
    }

    const synced = await raceWithBudget(inflight, REFRESH_WAIT_BUDGET_MS)
    return synced ?? status
  })
