'use client'

import { Filter as FilterIcon, Pencil, Trash2 } from 'lucide-react'
import { FC } from 'react'

import type { ClientFilter } from '@/lib/client'
import { FramedListItem } from '@/lib/components/surface/FramedList'
import { Badge } from '@/lib/components/ui/badge'
import { Button } from '@/lib/components/ui/button'
import type { FilterContext } from '@/lib/types/domain/filter'

import {
  CONTEXT_SHORT,
  FILTER_ACTION_LABELS,
  FILTER_CONTEXTS,
  formatExpiry,
  isFilterExpired
} from './filterConstants'

const ContextChips: FC<{ context: FilterContext[] }> = ({ context }) => {
  const showsEverywhere = context.length === FILTER_CONTEXTS.length
  const labels = showsEverywhere
    ? ['Everywhere']
    : context.map((value) => CONTEXT_SHORT[value])
  return (
    <span className="inline-flex flex-wrap gap-1">
      {labels.map((label) => (
        <span
          key={label}
          className="bg-muted text-muted-foreground inline-flex items-center rounded-sm px-2 py-0.5 font-mono text-xs font-medium tabular-nums"
        >
          {label}
        </span>
      ))}
    </span>
  )
}

interface FilterRowProps {
  filter: ClientFilter
  currentTime: number
  onEdit: () => void
  onDelete: () => void
  deleting?: boolean
}

export const FilterRow: FC<FilterRowProps> = ({
  filter,
  currentTime,
  onEdit,
  onDelete,
  deleting = false
}) => {
  const keywordCount = filter.keywords.length
  const expired = isFilterExpired(filter.expires_at, currentTime)

  return (
    // Below `sm` the row stacks beside the actions: the whole title on the
    // first line, the badges under it, then the keywords, chips and expiry
    // wrapping without separators; the icon tile gives its width to the text.
    <FramedListItem className="flex items-start gap-3 sm:items-center">
      <span className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground sm:flex">
        <FilterIcon className="size-[17px]" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-full text-sm font-medium break-words sm:w-auto sm:truncate">
            {filter.title}
          </span>
          {/* The action badges and the neutral "Expired" pill are all the shared
              Badge (token labels, dark fills): a hand-rolled gray pill with no
              dark variant glared on the dark card. */}
          <Badge
            tone={filter.filter_action === 'hide' ? 'destructive' : 'primary'}
          >
            {FILTER_ACTION_LABELS[filter.filter_action]}
          </Badge>
          {expired && <Badge tone="gray">Expired</Badge>}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <span>
            {keywordCount} {keywordCount === 1 ? 'keyword' : 'keywords'}
          </span>
          <span aria-hidden="true" className="hidden sm:inline">
            ·
          </span>
          <ContextChips context={filter.context} />
          <span aria-hidden="true" className="hidden sm:inline">
            ·
          </span>
          <span>{formatExpiry(filter.expires_at, currentTime)}</span>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={onEdit}
          // Freeze edits while any delete is in flight so a failed-delete
          // rollback can't discard a concurrent edit/create.
          disabled={deleting}
        >
          <Pencil className="size-3.5" />
          Edit
        </Button>
        <button
          type="button"
          aria-label={`Delete filter ${filter.title}`}
          onClick={onDelete}
          disabled={deleting}
          className="border-destructive/40 text-destructive-text hover:bg-destructive/10 inline-flex size-8 pointer-coarse:size-10 items-center justify-center rounded-md border transition-colors disabled:pointer-events-none disabled:opacity-50"
        >
          <Trash2 className="size-[15px]" />
        </button>
      </div>
    </FramedListItem>
  )
}
