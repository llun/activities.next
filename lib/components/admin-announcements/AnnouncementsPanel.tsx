'use client'

import { Plus, Trash2 } from 'lucide-react'
import { FC, FormEvent, useCallback, useEffect, useRef, useState } from 'react'

import {
  type ServerAnnouncement,
  type ServerAnnouncementInput,
  createServerAnnouncement,
  deleteServerAnnouncement,
  getServerAnnouncements,
  updateServerAnnouncement
} from '@/lib/client'
import { ADMIN_ICONS } from '@/lib/components/admin/adminIcons'
import { AllDomainsChip } from '@/lib/components/admin/domains/AllDomainsChip'
import { PageHeader } from '@/lib/components/page-header'
import { Alert } from '@/lib/components/surface/Alert'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { FormRow, formRowHintId } from '@/lib/components/surface/FormRow'
import { Frame } from '@/lib/components/surface/Frame'
import { FramedList, FramedListItem } from '@/lib/components/surface/FramedList'
import { SaveBar } from '@/lib/components/surface/SaveBar'
import { Section } from '@/lib/components/surface/Section'
import { SkeletonRows } from '@/lib/components/surface/Skeleton'
import { Badge } from '@/lib/components/ui/badge'
import { Button } from '@/lib/components/ui/button'
import { Input } from '@/lib/components/ui/input'
import { Label } from '@/lib/components/ui/label'
import { Select } from '@/lib/components/ui/select'
import { Switch } from '@/lib/components/ui/switch'
import { Textarea } from '@/lib/components/ui/textarea'
import { formatDateTime } from '@/lib/utils/formatDate'

import {
  type AnnouncementStatusDescriptor,
  computeAnnouncementStatus
} from './announcementStatus'

const STATUS_TONES: Record<
  AnnouncementStatusDescriptor['tone'],
  'success' | 'primary' | 'gray'
> = {
  green: 'success',
  orange: 'primary',
  gray: 'gray'
}

// The server returns announcements newest-first by createdAt. `Array.prototype
// .sort` is stable, so re-sorting after an edit preserves that order for rows
// with the same createdAt.
const sortAnnouncements = (
  announcements: ServerAnnouncement[]
): ServerAnnouncement[] =>
  [...announcements].sort((a, b) => b.created_at - a.created_at)

// Converts a `datetime-local` value back to an ISO-8601 string the API accepts,
// or null when the field is empty.
const fromLocalInputValue = (value: string): string | null => {
  const trimmed = value.trim()
  if (trimmed === '') return null
  const parsed = Date.parse(trimmed)
  if (Number.isNaN(parsed)) return null
  return new Date(parsed).toISOString()
}

interface AnnouncementsPanelProps {
  // Wall clock as a number (never a Date) from the server component, used to
  // compute lifecycle status badges without a hydration mismatch.
  currentTime: number
  // Every domain this server serves (the primary included), for "Show on" and
  // the domain chips. They show only while more than one is served.
  servedDomains?: string[]
  primaryDomain?: string | null
  // A served domain to preselect in "Show on" (the domain page's "New
  // announcement for <domain>" link).
  presetDomain?: string | null
}

export const AnnouncementsPanel: FC<AnnouncementsPanelProps> = ({
  currentTime,
  servedDomains = [],
  primaryDomain = null,
  presetDomain = null
}) => {
  const multiDomain = servedDomains.length > 1
  const [newDomain, setNewDomain] = useState(
    multiDomain && presetDomain && servedDomains.includes(presetDomain)
      ? presetDomain
      : ''
  )
  const [announcements, setAnnouncements] = useState<ServerAnnouncement[]>([])
  const [loading, setLoading] = useState(true)
  const [listError, setListError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const formErrorRef = useRef<HTMLDivElement>(null)
  // The error sits above the form, away from the Save button that raised it.
  useEffect(() => {
    if (formError) formErrorRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [formError])
  const [newText, setNewText] = useState('')
  const [newStartsAt, setNewStartsAt] = useState('')
  const [newEndsAt, setNewEndsAt] = useState('')
  const [newAllDay, setNewAllDay] = useState(false)
  const [newPublished, setNewPublished] = useState(false)
  const [saving, setSaving] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  // Unsaved text edits by announcement id. A row's text is saved with its own
  // Save button, never on blur, so leaving the field for Publish or Unpublish
  // does not start a save that swallows that click.
  const [textDrafts, setTextDrafts] = useState<Record<string, string>>({})

  const loadAnnouncements = useCallback(() => {
    let active = true
    setLoading(true)
    setListError(null)
    getServerAnnouncements()
      .then((result) => {
        if (active) setAnnouncements(sortAnnouncements(result))
      })
      .catch(() => {
        // A network/parse failure must surface an error rather than silently
        // showing the empty state.
        if (active)
          setListError('Failed to load announcements. Please try again.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => loadAnnouncements(), [loadAnnouncements])

  // The list loads after navigation, so a `#announcement-<id>` link (the
  // domain page's Edit) has nothing to land on until now: scroll to the row
  // and focus its text field, once.
  const hashHandled = useRef(false)
  useEffect(() => {
    if (loading || hashHandled.current) return
    let hash = window.location.hash.slice(1)
    try {
      hash = decodeURIComponent(hash)
    } catch {
      // A malformed hash is not one of our links.
      return
    }
    if (!hash.startsWith('announcement-')) return
    const id = hash.slice('announcement-'.length)
    const row = announcements.find((item) => item.id === id)
    if (!row) return
    hashHandled.current = true
    document
      .getElementById(`announcement-${row.id}`)
      ?.scrollIntoView?.({ block: 'center' })
    document.getElementById(`announcement-text-${row.id}`)?.focus()
  }, [loading, announcements])

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const text = newText.trim()
    // Bail while another mutation is in flight to keep writes serialized.
    if (!text || saving || busyId !== null) return
    setSaving(true)
    setFormError(null)
    try {
      const input: ServerAnnouncementInput = {
        ...(newDomain ? { domain: newDomain } : null),
        text,
        // For an all-day event the time-of-day is not meaningful and the picked
        // date must be treated as a zone-less calendar date. The Home banner
        // renders all-day bounds in UTC, so store UTC midnight of the picked day
        // rather than converting the naive local input to UTC (which would shift
        // the calendar date for creators not in UTC). Timed events keep the
        // local->UTC conversion.
        starts_at:
          newAllDay && newStartsAt.trim() !== ''
            ? `${newStartsAt.trim().slice(0, 10)}T00:00:00.000Z`
            : fromLocalInputValue(newStartsAt),
        // When the event is all-day, the end bound is not meaningful, so drop
        // whatever was previously typed.
        ends_at: newAllDay ? null : fromLocalInputValue(newEndsAt),
        all_day: newAllDay,
        published: newPublished
      }
      // The client helper returns null on a non-ok response; throw so both that
      // and any network-layer rejection land in the same catch.
      const created = await createServerAnnouncement(input)
      if (!created) {
        throw new Error('Failed to create announcement. Please try again.')
      }
      setAnnouncements((current) => sortAnnouncements([created, ...current]))
      setNewText('')
      setNewStartsAt('')
      setNewEndsAt('')
      setNewAllDay(false)
      setNewPublished(false)
    } catch (error) {
      setFormError(
        error instanceof Error
          ? error.message
          : 'Failed to create announcement. Please try again.'
      )
    } finally {
      setSaving(false)
    }
  }

  const applyUpdate = async (
    announcement: ServerAnnouncement,
    input: Partial<ServerAnnouncementInput>,
    failureMessage: string
  ): Promise<boolean> => {
    if (saving || busyId !== null) return false
    setListError(null)
    setBusyId(announcement.id)
    try {
      const updated = await updateServerAnnouncement(announcement.id, input)
      if (!updated) {
        throw new Error(failureMessage)
      }
      setAnnouncements((current) =>
        sortAnnouncements(
          current.map((item) => (item.id === updated.id ? updated : item))
        )
      )
      return true
    } catch {
      setListError(failureMessage)
      return false
    } finally {
      setBusyId(null)
    }
  }

  const handleTogglePublished = (announcement: ServerAnnouncement) =>
    applyUpdate(
      announcement,
      { published: !announcement.published },
      'Failed to update announcement. Please try again.'
    )

  // The text a row would save, or null when there is nothing to save.
  const textToSave = (announcement: ServerAnnouncement) => {
    const draft = textDrafts[announcement.id]
    if (draft === undefined) return null
    const next = draft.trim()
    return next === '' || next === announcement.text ? null : next
  }

  const handleSaveText = async (announcement: ServerAnnouncement) => {
    const next = textToSave(announcement)
    if (next === null) return
    const saved = await applyUpdate(
      announcement,
      { text: next },
      'Failed to update announcement. Please try again.'
    )
    if (saved) {
      setTextDrafts(({ [announcement.id]: _saved, ...rest }) => rest)
    }
  }

  const handleDelete = async (announcement: ServerAnnouncement) => {
    // A mutation is already in flight — buttons are disabled while busyId is
    // set, so this guards against any racing invocation.
    if (saving || busyId !== null) return
    setListError(null)
    setBusyId(announcement.id)
    const previous = announcements
    // Optimistic removal — restore the row if the request fails.
    setAnnouncements((current) =>
      current.filter((item) => item.id !== announcement.id)
    )
    const restoreOnFailure = () => {
      setAnnouncements(previous)
      setListError('Failed to delete announcement. Please try again.')
    }
    try {
      const ok = await deleteServerAnnouncement(announcement.id)
      if (!ok) restoreOnFailure()
    } catch {
      // A network-layer throw (connection drop, etc.) must still roll back.
      restoreOnFailure()
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Announcements"
        description={
          multiDomain
            ? 'Announcements, also shown in apps. A published announcement within its active window is shown on the domain it is for, or on every domain.'
            : 'Server-wide announcements, also shown in apps. Published announcements within their active window are shown to everyone.'
        }
      />

      {listError && (
        <Alert
          title={listError}
          // A failed load offers another go; a failed write does not need one.
          onRetry={announcements.length === 0 ? loadAnnouncements : undefined}
        />
      )}

      <Section
        title="Add an announcement"
        description={`Markdown is supported. Leave the event window empty to show it immediately and indefinitely.${multiDomain ? ' Choose which domain shows it.' : ''}`}
      >
        <form onSubmit={handleCreate} className="space-y-3">
          {formError && (
            <div ref={formErrorRef}>
              <Alert title={formError} />
            </div>
          )}
          <Frame
            form
            footer={
              <SaveBar
                variant="create"
                submit
                actionIcon={Plus}
                actionLabel={newPublished ? 'Publish' : 'Save draft'}
                saving={saving}
                disabled={busyId !== null || newText.trim().length === 0}
              />
            }
          >
            <FormRow
              label="Text"
              htmlFor="announcement-text"
              hint="Markdown with hashtags and mentions; keep it under a few sentences. No attachments."
            >
              {({ describedBy }) => (
                <Textarea
                  id="announcement-text"
                  value={newText}
                  onChange={(event) => setNewText(event.target.value)}
                  maxLength={5000}
                  rows={4}
                  required
                  aria-describedby={describedBy}
                />
              )}
            </FormRow>
            {multiDomain ? (
              <FormRow
                label="Show on"
                htmlFor="announcement-domain"
                hint={
                  newDomain ? (
                    <>
                      Only people visiting{' '}
                      <span className="wrap-anywhere">{newDomain}</span> see it.
                    </>
                  ) : (
                    'People on every domain see it.'
                  )
                }
              >
                {({ describedBy }) => (
                  <Select
                    id="announcement-domain"
                    aria-describedby={describedBy}
                    value={newDomain}
                    onChange={(event) => setNewDomain(event.target.value)}
                  >
                    <option value="">All domains</option>
                    {servedDomains.map((domain) => (
                      <option key={domain} value={domain}>
                        {domain === primaryDomain
                          ? `${domain} (primary)`
                          : domain}
                      </option>
                    ))}
                  </Select>
                )}
              </FormRow>
            ) : null}
            <FormRow
              label="Event starts"
              htmlFor="announcement-starts-at"
              hint="Times are stored in UTC and display in each reader's local timezone."
            >
              {({ describedBy }) => (
                <Input
                  id="announcement-starts-at"
                  type="datetime-local"
                  aria-describedby={describedBy}
                  value={newStartsAt}
                  onChange={(event) => setNewStartsAt(event.target.value)}
                />
              )}
            </FormRow>
            <FormRow
              label="Event ends"
              htmlFor="announcement-ends-at"
              hint="The announcement disappears for everyone after the end date."
            >
              {({ describedBy }) => (
                <Input
                  id="announcement-ends-at"
                  type="datetime-local"
                  aria-describedby={describedBy}
                  value={newEndsAt}
                  onChange={(event) => setNewEndsAt(event.target.value)}
                  disabled={newAllDay}
                />
              )}
            </FormRow>
            <FormRow
              inline
              label="All-day event"
              htmlFor="announcement-all-day"
              hint="Hide the times and show only the dates."
            >
              <Switch
                id="announcement-all-day"
                aria-describedby={formRowHintId('announcement-all-day')}
                checked={newAllDay}
                onCheckedChange={setNewAllDay}
              />
            </FormRow>
            <FormRow
              inline
              label="Publish now"
              htmlFor="announcement-published"
              hint="Publish immediately. Leave off to save as a draft."
            >
              <Switch
                id="announcement-published"
                aria-describedby={formRowHintId('announcement-published')}
                checked={newPublished}
                onCheckedChange={setNewPublished}
              />
            </FormRow>
          </Frame>
        </form>
      </Section>

      <Section
        title="Existing announcements"
        meta={announcements.length > 0 ? announcements.length : undefined}
      >
        {loading ? (
          <Frame className="p-4">
            <SkeletonRows
              rows={3}
              rowClassName="h-16"
              label="Loading announcements"
            />
          </Frame>
        ) : announcements.length === 0 && !listError ? (
          // Suppress the empty-state copy when a load error is already shown, so
          // a failed fetch doesn't read as "you have no announcements".
          <EmptyState
            icon={ADMIN_ICONS.announcements}
            title="No announcements yet"
          >
            Add one above to show it to everyone.
          </EmptyState>
        ) : announcements.length > 0 ? (
          <FramedList aria-label="Announcements">
            {announcements.map((announcement) => {
              const status = computeAnnouncementStatus(
                announcement,
                currentTime
              )
              return (
                <FramedListItem key={announcement.id} className="space-y-3">
                  <div
                    id={`announcement-${announcement.id}`}
                    className="flex scroll-mt-20 flex-wrap md:scroll-mt-[calc(5rem+var(--status-strip-h,0px))] items-center gap-x-4 gap-y-1"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={STATUS_TONES[status.tone]}>
                        {status.label}
                      </Badge>
                      {multiDomain ? (
                        announcement.domain ? (
                          <Badge
                            tone="primary"
                            className="max-w-full wrap-anywhere whitespace-normal"
                          >
                            {announcement.domain}
                          </Badge>
                        ) : (
                          <AllDomainsChip />
                        )
                      ) : null}
                    </div>
                    <div className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                      {announcement.starts_at !== null && (
                        <span>
                          {/* The list renders only after a client-side fetch, so the viewer's
                              own zone is safe here. */}
                          Starts {formatDateTime(announcement.starts_at)}
                        </span>
                      )}
                      {announcement.ends_at !== null && (
                        <span>Ends {formatDateTime(announcement.ends_at)}</span>
                      )}
                      {announcement.all_day && <span>All day</span>}
                    </div>
                  </div>
                  <div>
                    <Label
                      htmlFor={`announcement-text-${announcement.id}`}
                      className="sr-only"
                    >
                      Text
                    </Label>
                    <Textarea
                      id={`announcement-text-${announcement.id}`}
                      value={textDrafts[announcement.id] ?? announcement.text}
                      maxLength={5000}
                      rows={2}
                      disabled={busyId !== null || saving}
                      onChange={(event) => {
                        const value = event.target.value
                        setTextDrafts((current) => ({
                          ...current,
                          [announcement.id]: value
                        }))
                      }}
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    {/* Spaces around the text are not a change: it saves
                        trimmed. */}
                    {textDrafts[announcement.id] !== undefined &&
                    textDrafts[announcement.id].trim() !== announcement.text ? (
                      <span className="text-muted-foreground mr-auto text-xs">
                        {textDrafts[announcement.id].trim() === ''
                          ? 'Enter the announcement’s text to save it.'
                          : 'Unsaved changes'}
                      </span>
                    ) : null}
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => void handleSaveText(announcement)}
                      disabled={
                        busyId !== null ||
                        saving ||
                        textToSave(announcement) === null
                      }
                    >
                      Save
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => handleTogglePublished(announcement)}
                      disabled={busyId !== null || saving}
                    >
                      {announcement.published ? 'Unpublish' : 'Publish'}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon-sm"
                      aria-label={`Delete announcement ${announcement.text}`}
                      onClick={() => handleDelete(announcement)}
                      disabled={busyId !== null || saving}
                      className="border-destructive/40 text-destructive-text hover:bg-destructive/10 hover:text-destructive-text"
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </FramedListItem>
              )
            })}
          </FramedList>
        ) : null}
      </Section>
    </div>
  )
}
