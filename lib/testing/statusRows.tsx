import type { FC, ReactNode } from 'react'

import {
  type Status,
  type StatusNote,
  type StatusPoll,
  StatusType
} from '@/lib/types/domain/status'
import { getOriginalStatus } from '@/lib/types/domain/statusHelpers'

/** A stand-in for the post list (`Posts`, `TimelineFeed`): one row per post. */
export const StatusRows: FC<{
  statuses: Status[]
  onPostDeleted?: (status: Status) => void
  onLikeChanged?: (status: StatusNote | StatusPoll, isLiked: boolean) => void
  onBookmarkChanged?: (
    status: StatusNote | StatusPoll,
    isBookmarked: boolean
  ) => void
  renderReplacement?: (status: Status) => ReactNode
}> = ({
  statuses,
  onPostDeleted,
  onLikeChanged,
  onBookmarkChanged,
  renderReplacement
}) => (
  <ul aria-label="posts">
    {statuses.map((status) => {
      const target = getOriginalStatus(status)
      const replacement = renderReplacement?.(status)
      if (replacement) return <li key={status.id}>removed</li>
      return (
        <li key={status.id} data-status-id={status.id}>
          {target.text}
          <button type="button" onClick={() => onPostDeleted?.(status)}>
            Delete {target.text}
          </button>
          <button type="button" onClick={() => onLikeChanged?.(target, false)}>
            Unlike {target.text}
          </button>
          <button
            type="button"
            onClick={() => onBookmarkChanged?.(target, false)}
          >
            Unsave {target.text}
          </button>
        </li>
      )
    })}
  </ul>
)

/** The texts of the rows `StatusRows` drew. */
export const getRowTexts = () =>
  [...document.querySelectorAll('[data-status-id]')].map(
    (row) => row.firstChild?.textContent
  )

export const createListedStatus = (
  text: string,
  overrides: Partial<StatusNote> = {}
): StatusNote => ({
  id: `https://local.example/statuses/${text}`,
  actorId: 'https://local.example/users/author',
  actor: null,
  to: [],
  cc: [],
  edits: [],
  isLocalActor: true,
  createdAt: 1_779_664_800_000,
  updatedAt: 1_779_664_800_000,
  type: StatusType.enum.Note,
  url: `https://local.example/@author/${text}`,
  text,
  summary: null,
  reply: '',
  replies: [],
  actorAnnounceStatusId: null,
  isActorLiked: false,
  isActorBookmarked: false,
  totalLikes: 0,
  totalShares: 0,
  attachments: [],
  tags: [],
  ...overrides
})
