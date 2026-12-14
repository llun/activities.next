'use client'

import { Search, Upload } from 'lucide-react'
import Link from 'next/link'
import { FC } from 'react'

import { Button } from '@/lib/components/ui/button'

import { FITNESS_ACTIVITY_SEARCH_ID } from './FitnessActivitySearch'

interface Props {
  /**
   * Whether the Recent activities search field is on the page. It is left out
   * while there is nothing to search, and so is the action that jumps to it.
   */
  canSearch: boolean
}

/**
 * The Overview header's own actions: Search, which jumps to the Recent
 * activities field far down the page (below the calendar, out of sight on a
 * phone), and Upload activity, which opens the import on the Files page.
 */
export const FitnessOverviewActions: FC<Props> = ({ canSearch }) => (
  <>
    {canSearch && (
      <Button
        type="button"
        variant="outline"
        className="h-11"
        aria-controls={FITNESS_ACTIVITY_SEARCH_ID}
        onClick={() => {
          const field = document.getElementById(FITNESS_ACTIVITY_SEARCH_ID)
          if (!field) return
          field.scrollIntoView?.({ block: 'center' })
          field.focus({ preventScroll: true })
        }}
      >
        <Search aria-hidden="true" />
        Search
      </Button>
    )}
    <Button asChild variant="outline" className="h-11">
      <Link href="/fitness/files">
        <Upload aria-hidden="true" />
        Upload activity
      </Link>
    </Button>
  </>
)
