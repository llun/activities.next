import type { Status } from '@/lib/types/domain/status'
import { StatusType } from '@/lib/types/domain/statusHelpers'
import { getStatusVisibility } from '@/lib/utils/getVisibility'
import { getActualStatus } from '@/lib/utils/text/getActualStatus'

import {
  getStatusAliases,
  getStatusAuthorId,
  getStatusReplyTargetId
} from './timelineModel'

/** Other people's replies a run may carry inside it before it is split. */
export const COMBINE_MAX_INSETS = 2

/** One post by the run's author, with the other people's replies tucked under it. */
export interface CombinedPart {
  status: Status
  insets: Status[]
}

export type CombinedBlock =
  | { kind: 'post'; status: Status }
  | { kind: 'run'; key: string; parts: CombinedPart[] }

interface StatusInfo {
  status: Status
  authorId: string
  parentId: string | null
  visibility: string
  /** A reply a run may carry as an inset: a bare note, nothing to show but text. */
  canTuck: boolean
}

interface PendingInset {
  info: StatusInfo
  partIndex: number
  /** Position of the reply in the statuses, to rescan from if the run splits. */
  index: number
}

interface RunDraft {
  authorId: string
  visibility: string
  parts: { info: StatusInfo; insets: StatusInfo[] }[]
  /** Replies seen since the last author post, kept only if the author continues. */
  pending: PendingInset[]
}

/**
 * The visibility a run is compared by: public and unlisted are both readable by
 * anyone, so they share one class and join a run together; followers-only and
 * direct posts each keep their own and never join a public run.
 */
const runVisibilityOf = (actual: Status): string => {
  const visibility = getStatusVisibility(actual)
  return visibility === 'unlisted' ? 'public' : visibility
}

/**
 * A post can sit inside a run as an inset when the inset can show all of it:
 * text and a link card, but no media, poll, quote or fitness activity.
 */
export const canTuck = (status: Status): boolean => {
  const actual = getActualStatus(status)
  return (
    actual.type === StatusType.enum.Note &&
    actual.attachments.length === 0 &&
    !actual.fitness &&
    !actual.quote
  )
}

/**
 * Splits the chain-ordered statuses of a thread or conversation row into
 * blocks: a `run` is a stretch of self-replies that the timeline shows as
 * one combined post, and every other status stays a plain `post`.
 *
 * A run is two or more posts by one author where each post after the first
 * replies to the previous one and all are readable by the same audience
 * (public and unlisted count as the same audience). Time never matters: a reply hours or days later still joins.
 * Someone else's reply to a run post stays inside the run as an inset when the
 * run carries at most `COMBINE_MAX_INSETS` of them, the reply has nothing but
 * text and the author's next post follows it; otherwise the run splits there and
 * those replies are looked at again, each one free to start a run of its own.
 *
 * `neverTuckIds` lists status ids the run must never swallow as insets — on
 * the post page, the ancestors and the opened post must stay full rows.
 */
export const buildCombinedBlocks = (
  statuses: readonly Status[],
  { neverTuckIds }: { neverTuckIds?: ReadonlySet<string> } = {}
): CombinedBlock[] => {
  const aliasToId = new Map<string, string>()
  for (const status of statuses) {
    for (const alias of getStatusAliases(getActualStatus(status))) {
      aliasToId.set(alias, status.id)
    }
  }

  const infoOf = (status: Status): StatusInfo => {
    const actual = getActualStatus(status)
    const replyTarget = getStatusReplyTargetId(actual)
    const parentId = replyTarget ? (aliasToId.get(replyTarget) ?? null) : null
    return {
      status,
      authorId: getStatusAuthorId(actual),
      parentId: parentId === status.id ? null : parentId,
      visibility: runVisibilityOf(actual),
      canTuck: !neverTuckIds?.has(status.id) && canTuck(status)
    }
  }

  const blocks: CombinedBlock[] = []
  let run: RunDraft | null = null

  const startRun = (info: StatusInfo): RunDraft => ({
    authorId: info.authorId,
    visibility: info.visibility,
    parts: [{ info, insets: [] }],
    pending: []
  })

  /**
   * Emits the open run. Replies still pending were never followed up on by the
   * author, so they are not part of it: the index of the first one is returned
   * and the caller scans again from there, so each can start a run of its own.
   */
  const closeRun = (): number | null => {
    if (!run) return null
    if (run.parts.length >= 2) {
      blocks.push({
        kind: 'run',
        key: `combined:${run.parts[0].info.status.id}`,
        parts: run.parts.map((part) => ({
          status: part.info.status,
          insets: part.insets.map((inset) => inset.status)
        }))
      })
    } else {
      blocks.push({ kind: 'post', status: run.parts[0].info.status })
    }
    const rewindTo = run.pending.length ? run.pending[0].index : null
    run = null
    return rewindTo
  }

  const infos = statuses.map(infoOf)
  let index = 0
  for (;;) {
    if (index >= infos.length) {
      const rewindTo = closeRun()
      if (rewindTo === null) break
      index = rewindTo
      continue
    }

    const info = infos[index]
    if (!run) {
      run = startRun(info)
      index += 1
      continue
    }

    const last = run.parts[run.parts.length - 1].info

    if (info.authorId === run.authorId) {
      // A later part replies to the author's own previous part. A reply to
      // someone else's post (a tucked-in reply included) is not a part: it
      // ends the run and renders as its own row, with its reply context.
      const repliesToRun =
        info.parentId !== null && info.parentId === last.status.id
      if (repliesToRun && info.visibility === run.visibility) {
        for (const { info: pending, partIndex } of run.pending) {
          run.parts[partIndex].insets.push(pending)
        }
        run.pending = []
        run.parts.push({ info, insets: [] })
        index += 1
        continue
      }
    } else if (info.parentId !== null && info.canTuck) {
      const partIndex = run.parts.findIndex(
        (part) => part.info.status.id === info.parentId
      )
      const insetCount =
        run.pending.length +
        run.parts.reduce((total, part) => total + part.insets.length, 0)
      if (partIndex >= 0 && insetCount < COMBINE_MAX_INSETS) {
        run.pending.push({ info, partIndex, index })
        index += 1
        continue
      }
    }

    const rewindTo = closeRun()
    if (rewindTo !== null) {
      index = rewindTo
      continue
    }
    run = startRun(info)
    index += 1
  }

  return blocks
}

/** Whether any block is a combined run (otherwise the row renders as before). */
export const hasCombinedRun = (blocks: readonly CombinedBlock[]): boolean =>
  blocks.some((block) => block.kind === 'run')
