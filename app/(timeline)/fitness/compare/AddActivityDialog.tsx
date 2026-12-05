'use client'

import { Plus } from 'lucide-react'
import type { FC } from 'react'

import { DebouncedSearchInput } from '@/lib/components/debounced-search-input'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { FramedList, FramedListItem } from '@/lib/components/surface/FramedList'
import { Badge } from '@/lib/components/ui/badge'
import { Button } from '@/lib/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/lib/components/ui/dialog'
import { MAX_COMPARE_FILES } from '@/lib/fitness/compareStreams'
import type { CompareFileInfo } from '@/lib/services/fitness-files/compareFiles'

import { useFileMeta } from './CompareFiles'

interface Props {
  candidates: CompareFileInfo[]
  selectedIds: string[]
  query: string
  onSearch: (query: string) => void
  onAdd: (id: string) => void
  /** Rendered as the trigger's look: the header button or the empty state's. */
  variant?: 'outline' | 'default'
  /**
   * Held by the page, so the dialog stays open when the first file moves the
   * button from the empty state to the header.
   */
  open: boolean
  onOpenChange: (open: boolean) => void
}

/**
 * Picks an activity to add: the viewer's latest completed files, narrowed by
 * the same search words as the Overview's activity search. Stays open so
 * several can be added in a row, until the comparison is full.
 */
export const AddActivityDialog: FC<Props> = ({
  candidates,
  selectedIds,
  query,
  onSearch,
  onAdd,
  variant = 'outline',
  open,
  onOpenChange: setOpen
}) => {
  const describe = useFileMeta()
  const isFull = selectedIds.length >= MAX_COMPARE_FILES

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button
        type="button"
        variant={variant}
        onClick={() => setOpen(true)}
        disabled={isFull}
        title={isFull ? `Up to ${MAX_COMPARE_FILES} activities` : undefined}
      >
        <Plus />
        Add activity
      </Button>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add an activity</DialogTitle>
          <DialogDescription>
            Pick up to {MAX_COMPARE_FILES}: another recording of the same ride,
            or a ride from another day. Activities without a map work too.
          </DialogDescription>
        </DialogHeader>
        <DebouncedSearchInput
          value={query}
          onSearchChange={onSearch}
          ariaLabel="Search activities"
          placeholder="Search activities"
        />
        {candidates.length === 0 ? (
          <EmptyState icon={Plus} title="No activities found">
            {query
              ? 'Try other words, such as the activity type or the gear.'
              : 'Upload or import an activity first.'}
          </EmptyState>
        ) : (
          <FramedList aria-label="Activities you can add">
            {candidates.map((file) => {
              const isAdded = selectedIds.includes(file.id)
              return (
                <FramedListItem
                  key={file.id}
                  className="flex items-center gap-3"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{file.title}</p>
                    <p className="truncate font-mono text-xs text-muted-foreground tabular-nums">
                      {describe(file)}
                    </p>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {!file.hasMapData ? <Badge>No map</Badge> : null}
                      {!file.isPrimary ? <Badge>Extra recording</Badge> : null}
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isAdded || isFull}
                    aria-label={
                      isAdded ? `${file.title} added` : `Add ${file.title}`
                    }
                    onClick={() => {
                      onAdd(file.id)
                      if (selectedIds.length + 1 >= MAX_COMPARE_FILES) {
                        setOpen(false)
                      }
                    }}
                  >
                    {isAdded ? 'Added' : 'Add'}
                  </Button>
                </FramedListItem>
              )
            })}
          </FramedList>
        )}
      </DialogContent>
    </Dialog>
  )
}
