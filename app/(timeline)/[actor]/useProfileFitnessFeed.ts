import { useCallback, useEffect, useRef, useState } from 'react'

import { getAccountStatusesPage } from '@/lib/client'
import type { Status } from '@/lib/types/domain/status'

import { appendUniqueStatuses } from './profileFeedTabs'

export interface ProfileFitnessFeed {
  statuses: Status[]
  /** The post the next page is older than; null when there is no next page. */
  cursor: string | null
  /** False until the first page has arrived. */
  isLoaded: boolean
}

const NOT_LOADED: ProfileFitnessFeed = {
  statuses: [],
  cursor: null,
  isLoaded: false
}

// Pages one request may walk when the viewer may read nothing on them.
const EMPTY_PAGE_LIMIT = 5

/**
 * The Fitness tab's own list: the profile's posts with an activity, read page
 * by page from the account statuses route, so the tab does not depend on how
 * many of them happen to be among the posts already loaded for Posts. The first
 * page is read when the tab opens.
 */
export const useProfileFitnessFeed = ({
  actorId,
  isOpen
}: {
  actorId: string
  isOpen: boolean
}) => {
  const [feed, setFeed] = useState<ProfileFitnessFeed>(NOT_LOADED)
  const [isLoading, setIsLoading] = useState(false)
  const [hasError, setHasError] = useState(false)
  const isLoadingRef = useRef(false)

  const load = useCallback(async () => {
    if (isLoadingRef.current) return
    isLoadingRef.current = true
    setIsLoading(true)
    setHasError(false)
    try {
      let cursor = feed.cursor
      let statuses: Status[] = []
      for (let page = 0; page < EMPTY_PAGE_LIMIT; page += 1) {
        const result = await getAccountStatusesPage({
          actorId,
          maxStatusId: cursor ?? undefined,
          onlyFitness: true
        })
        statuses = result.statuses
        // A cursor that did not move would fetch the same page forever.
        cursor =
          result.nextMaxStatusId === cursor ? null : result.nextMaxStatusId
        if (statuses.length > 0 || !cursor) break
      }
      setFeed((previous) => ({
        statuses: appendUniqueStatuses(previous.statuses, statuses),
        cursor,
        isLoaded: true
      }))
    } catch {
      setHasError(true)
    } finally {
      isLoadingRef.current = false
      setIsLoading(false)
    }
  }, [actorId, feed.cursor])

  const needsFirstPage = isOpen && !feed.isLoaded && !hasError
  useEffect(() => {
    if (needsFirstPage) void load()
  }, [needsFirstPage, load])

  const updateStatuses = useCallback(
    (update: (previousStatuses: Status[]) => Status[]) => {
      setFeed((previous) => {
        const statuses = update(previous.statuses)
        if (statuses === previous.statuses) return previous
        // The database ignores a `max_id` that matches no row, so a cursor on a
        // deleted post steps back to the last post still listed; with none left
        // the list starts over.
        const isCursorGone =
          previous.cursor !== null &&
          previous.statuses.some(({ id }) => id === previous.cursor) &&
          !statuses.some(({ id }) => id === previous.cursor)
        if (!isCursorGone) return { ...previous, statuses }
        const lastStatus = statuses.at(-1)
        return lastStatus
          ? { ...previous, statuses, cursor: lastStatus.id }
          : NOT_LOADED
      })
    },
    []
  )

  return { feed, isLoading, hasError, load, updateStatuses }
}
