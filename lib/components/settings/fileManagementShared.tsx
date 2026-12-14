'use client'

import { ChevronDown } from 'lucide-react'
import { FC } from 'react'

import { Button } from '@/lib/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/lib/components/ui/dropdown-menu'
import { getMentionFromActorID } from '@/lib/types/domain/actorHelpers'
import { cn } from '@/lib/utils'

/**
 * Builds the in-app permalink for the status a stored file is attached to, or
 * `null` when the actor mention cannot be resolved. Shared by the media and
 * fitness-file management screens.
 */
export const getFileStatusLink = (actorId: string, statusId: string) => {
  try {
    const actorMention = getMentionFromActorID(actorId, true)
    const encodedStatusId = encodeURIComponent(statusId)
    return `/${actorMention}/${encodedStatusId}`
  } catch {
    return null
  }
}

const PER_PAGE_OPTIONS = [25, 50, 100]

interface ItemsPerPageDropdownProps {
  itemsPerPage: number
  onChange: (value: number) => void
}

/** "N per page" dropdown shared by the file-management screens. */
export const ItemsPerPageDropdown: FC<ItemsPerPageDropdownProps> = ({
  itemsPerPage,
  onChange
}) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      {/* The chevron says it opens a list, as a select's does. */}
      <Button variant="outline" size="sm">
        {itemsPerPage} per page
        <ChevronDown className="text-muted-foreground" aria-hidden="true" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      {PER_PAGE_OPTIONS.map((option) => (
        <DropdownMenuItem key={option} onClick={() => onChange(option)}>
          {option} per page
        </DropdownMenuItem>
      ))}
    </DropdownMenuContent>
  </DropdownMenu>
)

interface FileListPaginationProps {
  currentPage: number
  itemsPerPage: number
  totalItems: number
  onPageChange: (page: number) => void
  /** Spacing overrides, such as none when it sits in a frame's footer. */
  className?: string
}

/**
 * "Page X of Y · Showing a–b of n" footer with Previous/Next controls, shared by
 * the file-management screens. Renders nothing when there are no items.
 */
export const FileListPagination: FC<FileListPaginationProps> = ({
  currentPage,
  itemsPerPage,
  totalItems,
  onPageChange,
  className
}) => {
  if (totalItems <= 0) return null

  const totalPages = Math.ceil(totalItems / itemsPerPage)
  const hasNextPage = currentPage < totalPages
  const hasPreviousPage = currentPage > 1
  const startItem = (currentPage - 1) * itemsPerPage + 1
  const endItem = Math.min(currentPage * itemsPerPage, totalItems)

  return (
    <div
      className={cn(
        'mt-4 flex items-center justify-between border-t pt-4',
        className
      )}
    >
      <div className="text-sm text-muted-foreground tabular-nums">
        {`Page ${currentPage} of ${totalPages} · Showing ${startItem}–${endItem} of ${totalItems}`}
      </div>
      <div className="flex gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => onPageChange(currentPage - 1)}
          disabled={!hasPreviousPage}
        >
          Previous
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => onPageChange(currentPage + 1)}
          disabled={!hasNextPage}
        >
          Next
        </Button>
      </div>
    </div>
  )
}
