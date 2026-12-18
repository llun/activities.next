import { persistEmojiTagsForStatus } from '@/lib/actions/createNote'
import { getConfig } from '@/lib/config'
import { Database } from '@/lib/database/types'
import { SEND_UPDATE_NOTE_JOB_NAME } from '@/lib/jobs/names'
import { persistDetectedLanguage } from '@/lib/services/language-detection'
import { notifyStatusUpdate } from '@/lib/services/notifications/notifyStatusUpdate'
import { queuePollCloseUpdate } from '@/lib/services/polls/queuePollCloseUpdate'
import { getQueue } from '@/lib/services/queue'
import { addStatusToTimelines } from '@/lib/services/timelines'
import { Actor } from '@/lib/types/domain/actor'
import { StatusPoll, StatusType } from '@/lib/types/domain/status'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { convertMarkdownText } from '@/lib/utils/text/convertMarkdownText'
import { withSpan } from '@/lib/utils/trace'

interface UpdatePollFromUserInput {
  statusId: string
  currentActor: Actor
  text?: string
  summary?: string | null
  sensitive?: boolean
  language?: string | null
  poll?: {
    options: string[]
    expiresIn?: number
    multiple?: boolean
    hideTotals?: boolean
  }
  status?: StatusPoll
  database: Database
}

export const updatePollFromUserInput = async ({
  statusId,
  currentActor,
  text,
  summary,
  sensitive,
  language,
  poll,
  status: preloadedStatus,
  database
}: UpdatePollFromUserInput) =>
  withSpan('actions', 'updatePollFromUser', { statusId }, async () => {
    const status = preloadedStatus ?? (await database.getStatus({ statusId }))
    if (
      !status ||
      status.id !== statusId ||
      status.type !== StatusType.enum.Poll ||
      status.actorId !== currentActor.id
    ) {
      return null
    }

    const existingTitles = status.choices.map((choice) => choice.title)
    const nextPollType =
      poll?.multiple === undefined
        ? status.pollType
        : poll.multiple
          ? 'anyOf'
          : 'oneOf'
    // Mastodon resets votes only when the option set or the multiple-choice mode
    // actually changes (UpdateStatusService#update_poll!); expiry and
    // hide_totals adjust in place without invalidating existing votes.
    const resetVotes =
      poll !== undefined &&
      (poll.options.length !== existingTitles.length ||
        poll.options.some(
          (option, index) => option !== existingTitles[index]
        ) ||
        nextPollType !== status.pollType)

    let updatedStatus = await database.updatePoll({
      statusId,
      // A poll stores its text rendered, as createPoll does: the Bluesky copy
      // and the edit path read it as HTML.
      text:
        text === undefined
          ? status.text
          : convertMarkdownText(getConfig().host)(text),
      summary: summary === undefined ? undefined : summary?.trim() || '',
      choices: resetVotes
        ? poll!.options.map((title) => ({ title, totalVotes: 0 }))
        : status.choices.map((choice) => ({
            title: choice.title,
            totalVotes: choice.totalVotes
          })),
      ...(sensitive !== undefined ? { sensitive } : {}),
      ...(language !== undefined ? { language } : {}),
      ...(poll?.expiresIn !== undefined
        ? { endAt: Date.now() + poll.expiresIn * 1000 }
        : {}),
      ...(poll?.multiple !== undefined ? { pollType: nextPollType } : {}),
      ...(poll?.hideTotals !== undefined
        ? { hideTotals: poll.hideTotals }
        : {}),
      resetVotes
    })
    if (!updatedStatus) {
      return null
    }

    // Mirror updateNoteFromUserInput: re-sync emoji tags when text, summary, or
    // poll options change, and re-detect the content language when text changes.
    if (
      text !== undefined ||
      summary !== undefined ||
      poll?.options !== undefined
    ) {
      await database.deleteStatusTagsByType({ statusId, type: 'emoji' })
      const pollChoices =
        updatedStatus.type === StatusType.enum.Poll ? updatedStatus.choices : []
      const pollSummary =
        updatedStatus.type === StatusType.enum.Poll
          ? (updatedStatus.summary ?? '')
          : ''
      const pollText =
        updatedStatus.type === StatusType.enum.Poll ? updatedStatus.text : ''
      await persistEmojiTagsForStatus({
        database,
        statusId,
        text: [pollText, pollSummary, ...pollChoices.map((c) => c.title)]
      })
      if (text !== undefined) {
        await persistDetectedLanguage({
          database,
          statusId,
          text,
          declaredLanguage: language ?? null
        })
      }
      updatedStatus = (await database.getStatus({ statusId })) ?? updatedStatus
    }

    await addStatusToTimelines(database, updatedStatus)

    await getQueue().publish({
      id: getHashFromString(`${statusId}#update/${updatedStatus.updatedAt}`),
      name: SEND_UPDATE_NOTE_JOB_NAME,
      data: { actorId: currentActor.id, statusId }
    })
    if (
      updatedStatus.type === StatusType.enum.Poll &&
      updatedStatus.endAt !== status.endAt
    ) {
      await queuePollCloseUpdate(updatedStatus)
    }
    // The local accounts that reposted the poll hear of the edit (Mastodon's
    // `update`).
    await notifyStatusUpdate({
      database,
      statusId,
      sourceActor: currentActor
    })

    return updatedStatus
  })
