import { formatDistance } from 'date-fns/formatDistance'
import { History, X } from 'lucide-react'
import { FC, useId, useRef, useState } from 'react'

import type {
  Status,
  StatusEditChange,
  StatusNote,
  StatusPoll
} from '@/lib/types/domain/status'
import { cn } from '@/lib/utils'
import { cleanClassName } from '@/lib/utils/text/cleanClassName'
import { getSafeSanitizedHtml } from '@/lib/utils/text/getSafeSanitizedHtml'

import {
  ACTION_BUTTON_CLASS,
  COMPACT_ACTION_BUTTON_CLASS
} from './actionButtonShared'

const changeLabels: Record<StatusEditChange, string> = {
  'text-added': 'Text added',
  'text-updated': 'Text updated',
  'text-removed': 'Text removed',
  'images-added': 'Images added',
  'images-updated': 'Images updated',
  'images-removed': 'Images removed',
  'attachments-added': 'Attachments added',
  'attachments-updated': 'Attachments updated',
  'attachments-removed': 'Attachments removed',
  'content-warning-changed': 'Content warning changed',
  'sensitive-setting-changed': 'Sensitive content setting changed',
  'poll-options-changed': 'Poll options changed'
}

interface Props {
  host: string
  currentTime: number
  status: StatusNote | StatusPoll
  /** Names the post when several share a row ("part 2 of 4"). */
  targetLabel?: string
  onShowEdits?: (status: Status) => void
  /** `compact` keeps the row 24px tall, as the like button's `compact` does. */
  size?: 'default' | 'compact'
}

export const EditHistoryButton: FC<Props> = ({
  host,
  currentTime,
  status,
  targetLabel,
  onShowEdits,
  size = 'default'
}) => {
  const [showHistory, setShowHistory] = useState<boolean>(false)
  const editHistoryId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)

  if (status.edits.length === 0) return null

  const editCountLabel = `${status.edits.length} ${
    status.edits.length === 1 ? 'edit' : 'edits'
  }`
  const edits = [...status.edits].reverse()
  const closeHistory = () => {
    setShowHistory(false)
    triggerRef.current?.focus()
  }

  return (
    // Deliberately NOT `relative`: the panel below is anchored to the action
    // row (`Actions` owns the only `relative` ancestor) rather than to this
    // trigger, so it lines up with the post's own edges instead of with
    // wherever the trigger happens to land in the row.
    <div className="inline-flex">
      <button
        ref={triggerRef}
        className={cn(
          ACTION_BUTTON_CLASS,
          size === 'compact' && COMPACT_ACTION_BUTTON_CLASS
        )}
        onClick={(e) => {
          e.stopPropagation()
          onShowEdits?.(status)
          setShowHistory((value) => !value)
        }}
        title={editCountLabel}
        // Starts with the visible word, so a voice command naming it works.
        aria-label={
          targetLabel
            ? `Edited, show edit history of ${targetLabel} (${editCountLabel})`
            : `Edited, show edit history (${editCountLabel})`
        }
        aria-expanded={showHistory}
        aria-controls={showHistory ? editHistoryId : undefined}
      >
        <History className="h-4 w-4" aria-hidden="true" />
        {/* Said in words, not only by the clock icon. */}
        <span className="font-mono text-xs">Edited</span>
      </button>
      {showHistory && (
        <div
          id={editHistoryId}
          data-row-overlay
          role="region"
          aria-label="Edit history"
          // Anchored to the action row, not to the trigger: the row spans the
          // post exactly, so `right-0` puts this 25rem panel flush with the
          // post's right edge on every surface. Anchored to the trigger it
          // would start wherever the trigger sits — which moves with the
          // engagement counts beside it, now that the actions are packed at the
          // post's left edge — and a card that clips cuts off whatever hangs
          // outside it. Not all of them do: `Posts`, the status detail cards
          // and the fitness page's two cards dropped `overflow-hidden` so this
          // panel can escape *upward*, which `bottom-full` needs and which
          // staying inside the post's width cannot buy. The search results
          // section still clips — the last one that wraps posts and does — so
          // the horizontal fit here cannot lean on the ancestor either. Below
          // `md` the panel is viewport-fixed instead, so the post's own width
          // stops mattering.
          className="absolute bottom-full right-0 z-20 mb-2 w-[25rem] rounded-none border border-overlay-border bg-background max-md:fixed max-md:inset-x-4 max-md:bottom-[calc(env(safe-area-inset-bottom,0px)+1rem)] max-md:max-h-[calc(100dvh-5rem)] max-md:w-auto"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between border-b px-3 py-2">
            <span className="text-sm font-medium text-foreground">
              Edit history
            </span>
            <button
              type="button"
              className="rounded-full p-1 transition-colors hover:bg-muted"
              aria-label="Close edit history"
              onClick={(e) => {
                e.stopPropagation()
                closeHistory()
              }}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <ul className="max-h-80 divide-y divide-border overflow-auto max-md:max-h-[calc(100vh-10rem)]">
            {edits.map((edit, index) => {
              return (
                <li
                  key={`${edit.createdAt}-${index}`}
                  className="flex flex-col items-start p-3"
                >
                  <div className="self-end bg-primary-fill text-primary-foreground px-3 py-1 rounded-sm font-mono text-xs tabular-nums">
                    {formatDistance(
                      edit.editedAt ?? edit.createdAt,
                      currentTime
                    )}
                  </div>
                  <div
                    className="mr-auto mt-2 flex flex-wrap items-center gap-1.5"
                    aria-label="Changes in this update"
                  >
                    {edit.changes?.length ? (
                      edit.changes.map((change) => (
                        <span
                          key={change}
                          className="rounded-sm bg-muted px-2 py-1 font-mono text-xs tabular-nums text-muted-foreground"
                        >
                          {changeLabels[change]}
                        </span>
                      ))
                    ) : (
                      <span className="rounded-sm bg-muted px-2 py-1 font-mono text-xs tabular-nums text-muted-foreground">
                        Status updated
                      </span>
                    )}
                    {edit.changeDetailsUnavailable && edit.changes?.length ? (
                      <span className="text-xs text-muted-foreground">
                        Some change details are unavailable
                      </span>
                    ) : !edit.changes?.length ? (
                      <span className="text-xs text-muted-foreground">
                        Change details are unavailable
                      </span>
                    ) : null}
                  </div>
                  <div className="mr-auto text-left mt-2 whitespace-normal overflow-auto max-h-40 text-foreground">
                    {/* `text-foreground`: the panel renders inside the action
                        row, which is muted, and the revision text would
                        inherit that. The design draws it in the foreground
                        colour; the placeholders below stay muted. */}
                    {/* The SAME pipeline the post body uses, not a local
                        rearrangement of its parts. A revision is the status
                        text as it was, so for a remote status it is raw HTML
                        from the origin server — `status_history` snapshots
                        `status.text`, which is stored unsanitized and cleaned
                        only at render. Running markdown or the emoji step
                        alone skipped both sanitize passes and put whatever
                        that server sent into the DOM: React drops a string
                        `onerror` and neutralises a `javascript:` href by
                        itself, but it renders `<script>` and `<iframe>`
                        quite happily. */}
                    {edit.textAvailable === false ? (
                      <span className="italic text-muted-foreground">
                        Previous text is unavailable
                      </span>
                    ) : edit.text.trim().length === 0 ? (
                      <span className="italic text-muted-foreground">
                        No text in this version
                      </span>
                    ) : (
                      cleanClassName(
                        getSafeSanitizedHtml(edit.sanitizedHtml, edit.text),
                        {
                          host,
                          tags: status.tags
                        }
                      )
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}
