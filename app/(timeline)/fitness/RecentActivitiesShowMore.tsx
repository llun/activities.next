'use client'

import { useRouter, useSearchParams } from 'next/navigation'
import { type FC, useTransition } from 'react'

import { LoadMoreButton } from '@/lib/components/load-more-button/load-more-button'

import { getShowMoreHref } from './activityFilter'

interface Props {
  /** How many activities the page was asked for (`?show=`). */
  limit: number
}

/**
 * "Show more" under the recent activities. The server renders the list, so the
 * count lives in the address (`?show=`), as its sport and search do: a reload
 * and a shared link keep it, and replacing adds no history entry.
 */
export const RecentActivitiesShowMore: FC<Props> = ({ limit }) => {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [isLoading, startTransition] = useTransition()

  return (
    <LoadMoreButton
      size="sm"
      isLoading={isLoading}
      onClick={() =>
        startTransition(() =>
          router.replace(getShowMoreHref(searchParams, limit), {
            scroll: false
          })
        )
      }
    >
      Show more
    </LoadMoreButton>
  )
}
