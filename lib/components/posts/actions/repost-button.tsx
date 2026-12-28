import { Repeat2 } from 'lucide-react'
import { FC, useEffect, useState } from 'react'

import { repostStatus, undoRepostStatus } from '@/lib/client'
import { ApiRequestError } from '@/lib/client/http'
import { updateListPlaces } from '@/lib/client/listPlaceChanges'
import {
  ACTION_BUTTON_CLASS,
  ActionButtonError,
  OFFLINE_MESSAGE,
  OfflineTooltip,
  useDismissingError,
  useIsOffline
} from '@/lib/components/posts/actions/actionButtonShared'
import { usePlaybackPreferences } from '@/lib/components/preferences/PlaybackPreferencesContext'
import type { ActorProfile } from '@/lib/types/domain/actor'
import type { Status } from '@/lib/types/domain/status'
import { StatusType, getOriginalStatus } from '@/lib/types/domain/statusHelpers'
import { cn } from '@/lib/utils'

interface RepostButtonProps {
  currentActor?: ActorProfile
  status: Status
  /** Names the post when the row's buttons act on different ones. */
  targetLabel?: string
}
export const RepostButton: FC<RepostButtonProps> = ({
  currentActor,
  status,
  targetLabel
}) => {
  const mainStatus =
    status.type === StatusType.enum.Announce
      ? getOriginalStatus(status)
      : status

  const [repostedStatusId, setRepostedStatusId] = useState<string | null>(
    mainStatus.actorAnnounceStatusId
  )
  const [isLoading, setIsLoading] = useState<boolean>(false)
  const [error, setError] = useDismissingError()
  const offline = useIsOffline()
  const { showCounts } = usePlaybackPreferences()

  useEffect(() => {
    setRepostedStatusId(mainStatus.actorAnnounceStatusId)
    setError(null)
  }, [mainStatus.actorAnnounceStatusId, setError])

  if (!currentActor) return null
  // The stored count, moved by the viewer's own repost or undo since load.
  // The Reading switch hides the number, never the button.
  const repostCount = showCounts
    ? Math.max(
        0,
        (mainStatus.totalShares ?? 0) +
          (repostedStatusId !== null ? 1 : 0) -
          (mainStatus.actorAnnounceStatusId !== null ? 1 : 0)
      )
    : 0
  const baseLabel = targetLabel
    ? `${repostedStatusId ? 'Undo repost of' : 'Repost'} ${targetLabel}`
    : repostedStatusId
      ? 'Undo repost'
      : 'Repost'
  const repostLabel =
    repostCount > 0
      ? `${baseLabel}, ${repostCount} ${repostCount === 1 ? 'repost' : 'reposts'}`
      : baseLabel
  const updateKeptLists = (announceId: string | null) =>
    updateListPlaces(mainStatus.id, (target) => ({
      ...target,
      actorAnnounceStatusId: announceId,
      totalShares: Math.max(
        0,
        (target.totalShares ?? 0) +
          (announceId !== null ? 1 : 0) -
          (target.actorAnnounceStatusId !== null ? 1 : 0)
      )
    }))
  const failureMessage = 'Failed to repost. Please try again.'
  const undoFailureMessage = 'Failed to undo repost. Please try again.'

  return (
    <span className="relative inline-flex items-center justify-center">
      <OfflineTooltip offline={offline}>
        <button
          aria-disabled={offline || undefined}
          disabled={isLoading}
          title={offline ? undefined : repostLabel}
          aria-label={repostLabel}
          className={cn(
            ACTION_BUTTON_CLASS,
            repostedStatusId !== null
              ? 'text-repost-icon'
              : 'hover:text-repost-icon'
          )}
          onClick={async (e) => {
            e.stopPropagation()
            if (isLoading) return
            if (offline) {
              setError(OFFLINE_MESSAGE)
              return
            }
            setError(null)

            if (repostedStatusId) {
              setIsLoading(true)
              setError(null)
              try {
                if (await undoRepostStatus({ statusId: repostedStatusId })) {
                  setRepostedStatusId(null)
                  // The viewer's own repost has a row on their profile.
                  updateListPlaces(repostedStatusId, null)
                  updateKeptLists(null)
                } else {
                  setError(undoFailureMessage)
                }
              } catch (caught) {
                setError(
                  caught instanceof ApiRequestError && caught.message
                    ? caught.message
                    : undoFailureMessage
                )
              } finally {
                setIsLoading(false)
              }
              return
            }
            setIsLoading(true)
            setError(null)
            try {
              const repostedStatus = await repostStatus({ statusId: status.id })
              if (repostedStatus) {
                setRepostedStatusId(repostedStatus.statusId)
                updateKeptLists(repostedStatus.statusId)
              } else {
                setError(failureMessage)
              }
            } catch (caught) {
              setError(
                caught instanceof ApiRequestError && caught.message
                  ? caught.message
                  : failureMessage
              )
            } finally {
              setIsLoading(false)
            }
          }}
        >
          <Repeat2 className="h-4 w-4" />
          {repostCount > 0 && <span>{repostCount}</span>}
        </button>
      </OfflineTooltip>
      {error ? (
        <ActionButtonError message={error} testId="repost-error" />
      ) : null}
    </span>
  )
}
