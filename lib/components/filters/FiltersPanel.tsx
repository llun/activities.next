'use client'

import { Filter as FilterIcon, Plus } from 'lucide-react'
import { FC, useCallback, useEffect, useState } from 'react'

import {
  type ClientFilter,
  type FilterInput,
  createFilter,
  createServerFilter,
  deleteFilter,
  deleteServerFilter,
  getFilters,
  getServerFilters,
  updateFilter,
  updateServerFilter
} from '@/lib/client'
import { PageHeader } from '@/lib/components/page-header'
import { Alert } from '@/lib/components/surface/Alert'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { Frame } from '@/lib/components/surface/Frame'
import { FramedList } from '@/lib/components/surface/FramedList'
import { SkeletonRows } from '@/lib/components/surface/Skeleton'
import { Button } from '@/lib/components/ui/button'
import { ConfirmDialog } from '@/lib/components/ui/confirm-dialog'

import { FilterEditor, type FilterScope } from './FilterEditor'
import { FilterRow } from './FilterRow'
import { ServerFilterBar } from './ServerFilterBar'
import { isFilterExpired } from './filterConstants'
import {
  DEFAULT_SERVER_FILTER_SELECTION,
  type ServerFilterSelection
} from './serverFilterControls'

interface ScopeClient {
  list: () => Promise<ClientFilter[]>
  create: (input: FilterInput) => Promise<ClientFilter | null>
  update: (id: string, input: FilterInput) => Promise<ClientFilter | null>
  remove: (id: string) => Promise<boolean>
}

const ACCOUNT_CLIENT: ScopeClient = {
  list: getFilters,
  create: createFilter,
  update: updateFilter,
  remove: deleteFilter
}

const SERVER_CLIENT: ScopeClient = {
  list: getServerFilters,
  create: createServerFilter,
  update: updateServerFilter,
  remove: deleteServerFilter
}

const COPY: Record<FilterScope, { title: string; description: string }> = {
  account: {
    title: 'Filters',
    description:
      'Hide posts containing specific words or phrases across your feeds.'
  },
  server: {
    title: 'Server filters',
    description:
      'Keyword rules that apply to everyone on this server. Apps show the warnings too.'
  }
}

interface FiltersPanelProps {
  scope: FilterScope
  currentTime: number
}

// `null` = list view, 'new' = creating, otherwise the id of the filter editing.
type EditingState = null | 'new' | string

export const FiltersPanel: FC<FiltersPanelProps> = ({ scope, currentTime }) => {
  const client = scope === 'server' ? SERVER_CLIENT : ACCOUNT_CLIENT
  const copy = COPY[scope]

  const [filters, setFilters] = useState<ClientFilter[]>([])
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState<EditingState>(null)
  const [saving, setSaving] = useState(false)
  const [editorError, setEditorError] = useState<string | null>(null)
  const [listError, setListError] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [serverFilterSelection, setServerFilterSelection] =
    useState<ServerFilterSelection>({ ...DEFAULT_SERVER_FILTER_SELECTION })

  const loadFilters = useCallback(() => {
    let active = true
    setLoading(true)
    setListError(null)
    client
      .list()
      .then((result) => {
        if (!active) return
        // The account endpoint merges instance-wide server filters flagged
        // read-only; Settings manages only the user's own filters.
        setFilters(
          scope === 'account'
            ? result.filter((filter) => !filter.server)
            : result
        )
      })
      .catch(() => {
        // A network/parse failure must surface an error rather than silently
        // showing the "No filters yet" empty state.
        if (active) setListError('Failed to load filters. Please try again.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [client, scope])

  useEffect(() => loadFilters(), [loadFilters])

  const clearServerFilters = () =>
    setServerFilterSelection({ ...DEFAULT_SERVER_FILTER_SELECTION })

  const handleSave = async (input: FilterInput) => {
    setSaving(true)
    setEditorError(null)
    try {
      if (editing === 'new') {
        // The client helpers return a falsy value on a non-ok response; throw so
        // both that and any network-layer rejection land in the same catch.
        const created = await client.create(input)
        if (!created) {
          throw new Error('Failed to create filter. Please try again.')
        }
        // Creation order — newly created filters append at the bottom.
        setFilters((current) => [...current, created])
        // A narrowed list could hide the filter just created.
        clearServerFilters()
      } else if (editing) {
        const updated = await client.update(editing, input)
        if (!updated) {
          throw new Error('Failed to save changes. Please try again.')
        }
        setFilters((current) =>
          current.map((filter) => (filter.id === updated.id ? updated : filter))
        )
      }
      setEditing(null)
    } catch (error) {
      setEditorError(
        error instanceof Error
          ? error.message
          : 'Failed to save filter. Please try again.'
      )
    } finally {
      setSaving(false)
    }
  }

  // The filter the open "Delete filter" question is about; it stays set while
  // the dialog animates closed.
  const [confirmingDelete, setConfirmingDelete] = useState<ClientFilter | null>(
    null
  )
  const [deleteOpen, setDeleteOpen] = useState(false)

  const handleDelete = async (filter: ClientFilter) => {
    // A delete is already in flight — all delete buttons are disabled while
    // `deletingId` is set, so this guards against any racing invocation.
    if (deletingId) return
    setListError(null)
    setDeletingId(filter.id)
    const previous = filters
    // Optimistic removal — restore the row if the request fails. Deletes are
    // serialized (see the guard above), so `previous` is always the current
    // list and rolling back to it cannot resurrect a separately-deleted row.
    setFilters((current) => current.filter((item) => item.id !== filter.id))
    const restoreOnFailure = () => {
      setFilters(previous)
      setListError('Failed to delete filter. Please try again.')
    }
    try {
      const ok = await client.remove(filter.id)
      if (!ok) {
        restoreOnFailure()
      } else if (scope === 'server' && previous.length === 1) {
        clearServerFilters()
      }
    } catch {
      // A network-layer throw (connection drop, etc.) must still roll back.
      restoreOnFailure()
    } finally {
      setDeletingId(null)
    }
  }

  if (editing !== null) {
    const initial =
      editing === 'new'
        ? null
        : (filters.find((filter) => filter.id === editing) ?? null)
    return (
      <FilterEditor
        initial={initial}
        scope={scope}
        currentTime={currentTime}
        saving={saving}
        error={editorError}
        onCancel={() => {
          setEditorError(null)
          setEditing(null)
        }}
        onSave={handleSave}
      />
    )
  }

  const addFilter = () => {
    setEditorError(null)
    setEditing('new')
  }

  const visibleFilters =
    scope === 'server'
      ? filters.filter((filter) => {
          const actionMatches =
            serverFilterSelection.action === 'any' ||
            filter.filter_action === serverFilterSelection.action
          const contextMatches =
            serverFilterSelection.contexts.length === 0 ||
            serverFilterSelection.contexts.some((context) =>
              filter.context.includes(context)
            )
          const expired = isFilterExpired(filter.expires_at, currentTime)
          const statusMatches =
            serverFilterSelection.status === 'any' ||
            (serverFilterSelection.status === 'expired' ? expired : !expired)

          return actionMatches && contextMatches && statusMatches
        })
      : filters

  return (
    <div className="space-y-6">
      <PageHeader
        title={copy.title}
        description={copy.description}
        actions={
          <Button
            onClick={addFilter}
            // Block creating while a delete is in flight so a failed-delete
            // rollback can't drop the just-created filter from the list.
            disabled={deletingId !== null}
          >
            <Plus className="size-4" />
            Add filter
          </Button>
        }
      />

      <ConfirmDialog
        open={deleteOpen}
        title={`Delete filter “${confirmingDelete?.title ?? ''}”?`}
        description={
          scope === 'server'
            ? 'Posts it hides show again for everyone on this server.'
            : 'Posts it hides show again.'
        }
        confirmLabel="Delete filter"
        destructive
        onCancel={() => setDeleteOpen(false)}
        onConfirm={() => {
          // The delete is optimistic: the row goes at once, and a failure
          // puts it back with the list's Alert.
          setDeleteOpen(false)
          if (confirmingDelete) void handleDelete(confirmingDelete)
        }}
      />

      {listError && (
        <Alert
          title={listError}
          // A failed load offers another go; a failed delete does not need one.
          onRetry={filters.length === 0 ? loadFilters : undefined}
        />
      )}

      {scope === 'server' && !loading && filters.length > 0 ? (
        <ServerFilterBar
          selection={serverFilterSelection}
          onChange={setServerFilterSelection}
          onClear={clearServerFilters}
          showClear={visibleFilters.length > 0}
        />
      ) : null}

      {loading ? (
        <Frame className="p-4">
          <SkeletonRows rows={3} rowClassName="h-14" label="Loading filters" />
        </Frame>
      ) : filters.length === 0 && !listError ? (
        // Suppress the empty-state copy when a load error is already shown, so
        // a failed fetch doesn't read as "you have no filters".
        <EmptyState
          icon={FilterIcon}
          title="No filters yet"
          action={
            <Button size="sm" onClick={addFilter}>
              <Plus className="size-4" />
              Add filter
            </Button>
          }
        >
          Add one to start hiding unwanted posts.
        </EmptyState>
      ) : scope === 'server' &&
        filters.length > 0 &&
        visibleFilters.length === 0 ? (
        <EmptyState
          icon={FilterIcon}
          title="No filters match"
          action={
            <Button size="sm" onClick={clearServerFilters}>
              Clear filters
            </Button>
          }
        >
          Try changing or clearing your filters.
        </EmptyState>
      ) : visibleFilters.length > 0 ? (
        <FramedList aria-label={copy.title}>
          {visibleFilters.map((filter) => (
            <FilterRow
              key={filter.id}
              filter={filter}
              currentTime={currentTime}
              onEdit={() => {
                setEditorError(null)
                setEditing(filter.id)
              }}
              onDelete={() => {
                setConfirmingDelete(filter)
                setDeleteOpen(true)
              }}
              // Disable every delete button while any delete is in flight so
              // deletes stay serialized and optimistic rollback is safe.
              deleting={deletingId !== null}
            />
          ))}
        </FramedList>
      ) : null}

      {scope === 'server' && (
        <Alert tone="info" title="How server filters behave">
          People cannot remove a server filter, but “hide with a warning” still
          lets them tap through to the post. Use “hide completely” only for
          spam.
        </Alert>
      )}
    </div>
  )
}
