'use client'

import { useEffect, useState } from 'react'

import { getStatusFavouritedBy } from '@/lib/client'
import type { Account as MastodonAccount } from '@/lib/types/mastodon/account'

interface UseFavouritedByParams {
  statusId: string
  limit?: number
  /** The `max_id` cursor of the page to load (the first page when unset). */
  maxId?: string
  enabled: boolean
  /** A change asks for the list again (the viewer liked or unliked). */
  refreshKey?: number
}

interface UseFavouritedByResult {
  accounts: MastodonAccount[]
  isLoading: boolean
  totalCount: number
  /** A request has answered with the list (false before, and in the HTML). */
  isLoaded: boolean
  /** The latest request failed; `accounts` keeps the last good list. */
  isError: boolean
  /** The next page's `max_id` cursor, null on the last page (or none yet). */
  nextMaxId: string | null
}

export function useFavouritedBy({
  statusId,
  limit,
  maxId,
  enabled,
  refreshKey = 0
}: UseFavouritedByParams): UseFavouritedByResult {
  const [accounts, setAccounts] = useState<MastodonAccount[]>([])
  // Loading from the first render when enabled, so the server HTML shows the
  // placeholder rather than an empty list.
  const [isLoading, setIsLoading] = useState(enabled)
  const [totalCount, setTotalCount] = useState(0)
  const [isLoaded, setIsLoaded] = useState(false)
  const [isError, setIsError] = useState(false)
  const [nextMaxId, setNextMaxId] = useState<string | null>(null)

  useEffect(() => {
    if (!enabled) {
      return
    }

    let isStale = false
    const run = async () => {
      setIsLoading(true)
      try {
        const result = await getStatusFavouritedBy({
          statusId,
          limit,
          maxId
        })
        if (isStale) return
        if (!result.ok) {
          setIsError(true)
          return
        }

        setAccounts(result.accounts)
        setNextMaxId(result.nextMaxId)
        setTotalCount((previous) =>
          result.total > 0 || previous === 0 ? result.total : previous
        )
        setIsLoaded(true)
        setIsError(false)
      } catch {
        if (!isStale) setIsError(true)
      } finally {
        if (!isStale) {
          setIsLoading(false)
        }
      }
    }

    run()

    return () => {
      isStale = true
    }
  }, [statusId, limit, maxId, enabled, refreshKey])

  return { accounts, isLoading, totalCount, isLoaded, isError, nextMaxId }
}
