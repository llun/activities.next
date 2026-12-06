'use client'

import { Plus } from 'lucide-react'
import type { FC } from 'react'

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
  /** This activity's recordings that are not on the page. */
  candidates: CompareFileInfo[]
  selectedIds: string[]
  onAdd: (id: string) => void
  /** Rendered as the trigger's look: the header button or the empty state's. */
  variant?: 'outline' | 'default'
  /**
   * Held by the page, so the dialog stays open when the first recording moves
   * the button from the empty state to the header.
   */
  open: boolean
  onOpenChange: (open: boolean) => void
}

/**
 * Puts back one of this activity's recordings that was taken off the page (or
 * one past the first four). Never lists another activity's files. Stays open
 * so several can be added in a row, until the comparison is full or nothing is
 * left to add.
 */
export const AddRecordingDialog: FC<Props> = ({
  candidates,
  selectedIds,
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
        title={isFull ? `Up to ${MAX_COMPARE_FILES} recordings` : undefined}
      >
        <Plus />
        Add recording
      </Button>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add a recording</DialogTitle>
          <DialogDescription>
            This activity&rsquo;s other recordings. Up to {MAX_COMPARE_FILES} at
            a time.
          </DialogDescription>
        </DialogHeader>
        <FramedList aria-label="Recordings you can add">
          {candidates.map((file) => {
            const isAdded = selectedIds.includes(file.id)
            return (
              <FramedListItem key={file.id} className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{file.label}</p>
                  <p className="truncate font-mono text-xs text-muted-foreground tabular-nums">
                    {describe(file)}
                  </p>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {file.isPrimary ? <Badge>Primary</Badge> : null}
                    {!file.hasMapData ? <Badge>No map</Badge> : null}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isAdded || isFull}
                  aria-label={
                    isAdded ? `${file.label} added` : `Add ${file.label}`
                  }
                  onClick={() => {
                    onAdd(file.id)
                    // Adding the last one unmounts this dialog (the page offers
                    // Add recording only while there are candidates), and an
                    // unmount reports no close: close it now, or the next
                    // Remove would bring it back open.
                    const nothingLeft = candidates.every(
                      (other) =>
                        other.id === file.id || selectedIds.includes(other.id)
                    )
                    if (
                      nothingLeft ||
                      selectedIds.length + 1 >= MAX_COMPARE_FILES
                    ) {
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
      </DialogContent>
    </Dialog>
  )
}
