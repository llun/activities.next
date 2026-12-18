'use client'

import { FC, FormEvent, useEffect, useRef, useState } from 'react'

import {
  type PastFitnessThresholdsInput,
  deleteFitnessThresholdHistoryEntry,
  getFitnessThresholdHistory,
  saveFitnessThresholdHistoryEntry
} from '@/lib/client'
import { FormattedTime } from '@/lib/components/formatted-time'
import { Alert } from '@/lib/components/surface/Alert'
import { FormRow } from '@/lib/components/surface/FormRow'
import { Frame } from '@/lib/components/surface/Frame'
import { SaveBar } from '@/lib/components/surface/SaveBar'
import { Section } from '@/lib/components/surface/Section'
import {
  TABLE_CELL_CLASS,
  TABLE_FIGURE_CELL_CLASS,
  TABLE_HEAD_ROW_CLASS,
  TableFrame
} from '@/lib/components/surface/TableFrame'
import { Badge } from '@/lib/components/ui/badge'
import { Button } from '@/lib/components/ui/button'
import { ConfirmDialog } from '@/lib/components/ui/confirm-dialog'
import { Input } from '@/lib/components/ui/input'
import type { TrainingThresholdsEntry } from '@/lib/fitness/trainingLoad'
import {
  FUNCTIONAL_THRESHOLD_POWER_RANGE,
  MAX_HEART_RATE_RANGE,
  RESTING_HEART_RATE_RANGE
} from '@/lib/fitness/trainingZones'

interface Props {
  initialEntries: TrainingThresholdsEntry[]
  /**
   * Bumped when the zones form saves, which adds or changes the entry in use
   * now: the list is read again.
   */
  refreshKey?: number
}

interface DraftValues {
  date: string
  functionalThresholdPower: string
  maxHeartRate: string
  restingHeartRate: string
}

/**
 * `null` while closed; `id` is the entry being edited (none when adding) and
 * `effectiveFrom` its own instant, kept when the date is left as it was.
 */
type Editing = { id?: string; effectiveFrom?: number } | null

const EMPTY_DRAFT: DraftValues = {
  date: '',
  functionalThresholdPower: '',
  maxHeartRate: '',
  restingHeartRate: ''
}

const pad = (value: number) => value.toString().padStart(2, '0')

/** The viewer's own calendar day of an instant, as a date input reads it. */
const toDateInputValue = (epochMs: number) => {
  if (epochMs === 0) return ''
  const date = new Date(epochMs)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/**
 * The start of the picked day in the viewer's own zone; an empty date is 0,
 * the value that applies before every dated one. `undefined` when invalid.
 */
const fromDateInputValue = (value: string): number | undefined => {
  if (!value) return 0
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return undefined
  const time = new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3])
  ).getTime()
  return Number.isFinite(time) && time > 0 ? time : undefined
}

const parseValue = (
  text: string,
  range: { min: number; max: number }
): number | null | undefined => {
  const trimmed = text.trim()
  if (!trimmed) return null
  const value = Number(trimmed)
  return Number.isInteger(value) && value >= range.min && value <= range.max
    ? value
    : undefined
}

const toDraft = (entry: TrainingThresholdsEntry): DraftValues => ({
  date: toDateInputValue(entry.effectiveFrom),
  functionalThresholdPower: entry.functionalThresholdPower?.toString() ?? '',
  maxHeartRate: entry.maxHeartRate?.toString() ?? '',
  restingHeartRate: entry.restingHeartRate?.toString() ?? ''
})

const figure = (value: number | null, unit: string) =>
  value === null ? '—' : `${value} ${unit}`

/**
 * Fitness → Zones → History: the FTP and heart rates that applied from each
 * date, newest first, which the training load scores each activity with. The
 * newest entry is the one in use now and changes only through the zones form;
 * the athlete can add a past value, or edit or remove one.
 */
export const FitnessThresholdHistory: FC<Props> = ({
  initialEntries,
  refreshKey = 0
}) => {
  const [entries, setEntries] = useState(initialEntries)
  const [editing, setEditing] = useState<Editing>(null)
  const [draft, setDraft] = useState<DraftValues>(EMPTY_DRAFT)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [confirmingRemove, setConfirmingRemove] = useState(false)
  const firstFieldRef = useRef<HTMLInputElement>(null)
  const addButtonRef = useRef<HTMLButtonElement>(null)
  // Set when the form closes: focus goes back to "Add a past value" once it is
  // enabled again, after the render that closes the form.
  const returnFocusRef = useRef(false)

  const reload = async () => {
    try {
      setEntries(await getFitnessThresholdHistory())
      setLoadError(null)
    } catch (loadFailure) {
      setLoadError(
        loadFailure instanceof Error
          ? loadFailure.message
          : 'Failed to load history.'
      )
    }
  }

  useEffect(() => {
    if (refreshKey === 0) return
    void reload()
    // Only a new key reads the list again; `reload` is stable in what it does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey])

  useEffect(() => {
    if (editing) {
      firstFieldRef.current?.focus()
    } else if (returnFocusRef.current) {
      returnFocusRef.current = false
      addButtonRef.current?.focus()
    }
  }, [editing])

  const newestFirst = [...entries].sort(
    (a, b) => b.effectiveFrom - a.effectiveFrom
  )
  const inUse = newestFirst[0]

  // A zones save is dated at the moment it saved, not at midnight: an edit
  // that leaves the day alone keeps that instant.
  const effectiveFrom =
    editing?.effectiveFrom !== undefined &&
    draft.date === toDateInputValue(editing.effectiveFrom)
      ? editing.effectiveFrom
      : fromDateInputValue(draft.date)
  const functionalThresholdPower = parseValue(
    draft.functionalThresholdPower,
    FUNCTIONAL_THRESHOLD_POWER_RANGE
  )
  const maxHeartRate = parseValue(draft.maxHeartRate, MAX_HEART_RATE_RANGE)
  const restingHeartRate = parseValue(
    draft.restingHeartRate,
    RESTING_HEART_RATE_RANGE
  )
  const invalidReason =
    effectiveFrom === undefined
      ? 'Pick a date'
      : (inUse && effectiveFrom >= inUse.effectiveFrom) ||
          (!inUse && effectiveFrom >= Date.now())
        ? 'A past value must start before the values in use now'
        : functionalThresholdPower === undefined
          ? `FTP must be ${FUNCTIONAL_THRESHOLD_POWER_RANGE.min}–${FUNCTIONAL_THRESHOLD_POWER_RANGE.max} W`
          : maxHeartRate === undefined
            ? `Max heart rate must be ${MAX_HEART_RATE_RANGE.min}–${MAX_HEART_RATE_RANGE.max} bpm`
            : restingHeartRate === undefined
              ? `Resting heart rate must be ${RESTING_HEART_RATE_RANGE.min}–${RESTING_HEART_RATE_RANGE.max} bpm`
              : maxHeartRate !== null &&
                  restingHeartRate !== null &&
                  restingHeartRate >= maxHeartRate
                ? 'Resting heart rate must be below max heart rate'
                : functionalThresholdPower === null &&
                    maxHeartRate === null &&
                    restingHeartRate === null
                  ? 'Set at least one value'
                  : undefined

  const openAdd = () => {
    setDraft(EMPTY_DRAFT)
    setEditing({})
    setError(null)
  }

  const openEdit = (entry: TrainingThresholdsEntry) => {
    setDraft(toDraft(entry))
    setEditing({ id: entry.id, effectiveFrom: entry.effectiveFrom })
    setError(null)
  }

  const close = () => {
    setEditing(null)
    setError(null)
    returnFocusRef.current = true
  }

  const setField = (field: keyof DraftValues) => (value: string) => {
    setDraft((current) => ({ ...current, [field]: value }))
    setError(null)
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (!editing || invalidReason || effectiveFrom === undefined) return
    const input: PastFitnessThresholdsInput = {
      effectiveFrom,
      functionalThresholdPower: functionalThresholdPower ?? null,
      maxHeartRate: maxHeartRate ?? null,
      restingHeartRate: restingHeartRate ?? null
    }
    setSaving(true)
    setError(null)
    try {
      await saveFitnessThresholdHistoryEntry(input, editing.id)
      // Adding the first past value also records the zones in use now, so the
      // whole list is read back rather than patched.
      await reload()
      close()
    } catch (saveFailure) {
      setError(
        saveFailure instanceof Error
          ? saveFailure.message
          : 'Failed to save the value.'
      )
    } finally {
      setSaving(false)
    }
  }

  const handleRemove = async () => {
    if (!editing?.id) return
    await deleteFitnessThresholdHistoryEntry(editing.id)
    await reload()
    setConfirmingRemove(false)
    close()
  }

  const numberInput = (
    id: string,
    field: keyof DraftValues,
    range: { min: number; max: number },
    describedBy: string | undefined
  ) => (
    <Input
      id={id}
      type="number"
      inputMode="numeric"
      min={range.min}
      max={range.max}
      step={1}
      aria-describedby={describedBy}
      value={draft[field]}
      onChange={(event) => setField(field)(event.target.value)}
      disabled={saving}
    />
  )

  // The oldest entry also scores every activity before its own date (the
  // training load takes the earliest entry for those), so it reads as
  // covering everything up to the next one.
  const appliesLabel = (entry: TrainingThresholdsEntry, index: number) => {
    if (index === newestFirst.length - 1) {
      const next = newestFirst[index - 1]
      return next ? (
        <>
          Before <FormattedTime value={next.effectiveFrom} />
        </>
      ) : (
        'From the start'
      )
    }
    return (
      <>
        From <FormattedTime value={entry.effectiveFrom} />
      </>
    )
  }

  const rowAction = (entry: TrainingThresholdsEntry, index: number) =>
    index === 0 ? (
      <Badge tone="primary">In use now</Badge>
    ) : (
      <span className="text-muted-foreground text-sm">
        {entry.source === 'manual' ? 'Added by hand · ' : null}
        <Button
          type="button"
          variant="link"
          className="h-auto p-0"
          onClick={() => openEdit(entry)}
          disabled={Boolean(editing)}
        >
          Edit
          <span className="sr-only"> {appliesLabel(entry, index)}</span>
        </Button>
      </span>
    )

  const editingOldest =
    editing?.id !== undefined &&
    newestFirst[newestFirst.length - 1]?.id === editing.id

  return (
    <Section
      title="History"
      description="Training load uses the values that applied on each day. Saving changed zones adds a row."
      actions={
        <Button
          ref={addButtonRef}
          type="button"
          variant="outline"
          onClick={openAdd}
          disabled={Boolean(editing)}
        >
          Add a past value
        </Button>
      }
    >
      {loadError ? (
        <Alert title="We couldn’t load your history" onRetry={reload}>
          {loadError}
        </Alert>
      ) : null}
      {editing ? (
        <form onSubmit={handleSubmit} aria-label="Past value">
          <Frame
            form
            footer={
              <SaveBar
                variant="create"
                submit
                actionLabel="Save value"
                saving={saving}
                error={error}
                disabledReason={invalidReason}
                actions={
                  <>
                    {editing.id ? (
                      <Button
                        type="button"
                        variant="outline"
                        className="text-destructive-text"
                        onClick={() => setConfirmingRemove(true)}
                        disabled={saving}
                      >
                        Remove
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      variant="outline"
                      onClick={close}
                      disabled={saving}
                    >
                      Cancel
                    </Button>
                  </>
                }
              />
            }
          >
            <FormRow
              label="Applies from"
              htmlFor="history-effective-from"
              hint="Leave it empty for a value that applies before every dated one."
            >
              {({ describedBy }) => (
                <Input
                  ref={firstFieldRef}
                  id="history-effective-from"
                  type="date"
                  aria-describedby={describedBy}
                  value={draft.date}
                  onChange={(event) => setField('date')(event.target.value)}
                  disabled={saving}
                />
              )}
            </FormRow>
            <FormRow
              label="Functional threshold power (W)"
              htmlFor="history-functional-threshold-power"
            >
              {({ describedBy }) =>
                numberInput(
                  'history-functional-threshold-power',
                  'functionalThresholdPower',
                  FUNCTIONAL_THRESHOLD_POWER_RANGE,
                  describedBy
                )
              }
            </FormRow>
            <FormRow
              label="Max heart rate (bpm)"
              htmlFor="history-max-heart-rate"
            >
              {({ describedBy }) =>
                numberInput(
                  'history-max-heart-rate',
                  'maxHeartRate',
                  MAX_HEART_RATE_RANGE,
                  describedBy
                )
              }
            </FormRow>
            <FormRow
              label="Resting heart rate (bpm)"
              htmlFor="history-resting-heart-rate"
            >
              {({ describedBy }) =>
                numberInput(
                  'history-resting-heart-rate',
                  'restingHeartRate',
                  RESTING_HEART_RATE_RANGE,
                  describedBy
                )
              }
            </FormRow>
          </Frame>
        </form>
      ) : null}
      {newestFirst.length === 0 ? (
        <Frame>
          <p className="text-muted-foreground px-4 py-3 text-sm">
            No dated values yet. Saving changed zones starts the history.
          </p>
        </Frame>
      ) : (
        <TableFrame
          aria-label="Zones history"
          tableClassName="sm:min-w-[560px]"
        >
          <thead>
            <tr className={TABLE_HEAD_ROW_CLASS}>
              <th scope="col" className={`${TABLE_CELL_CLASS} font-medium`}>
                Applies
              </th>
              <th scope="col" className={`${TABLE_CELL_CLASS} font-medium`}>
                FTP
              </th>
              <th scope="col" className={`${TABLE_CELL_CLASS} font-medium`}>
                Max HR
              </th>
              <th scope="col" className={`${TABLE_CELL_CLASS} font-medium`}>
                Resting HR
              </th>
              <th
                scope="col"
                className={`${TABLE_CELL_CLASS} hidden font-medium sm:table-cell`}
              >
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {newestFirst.map((entry, index) => (
              <tr key={entry.id}>
                <td className={TABLE_FIGURE_CELL_CLASS}>
                  {appliesLabel(entry, index)}
                  <div data-phone-action className="mt-1 font-sans sm:hidden">
                    {rowAction(entry, index)}
                  </div>
                </td>
                <td className={TABLE_FIGURE_CELL_CLASS}>
                  {figure(entry.functionalThresholdPower, 'W')}
                </td>
                <td className={TABLE_FIGURE_CELL_CLASS}>
                  {figure(entry.maxHeartRate, 'bpm')}
                </td>
                <td className={TABLE_FIGURE_CELL_CLASS}>
                  {figure(entry.restingHeartRate, 'bpm')}
                </td>
                <td
                  className={`${TABLE_CELL_CLASS} hidden text-right whitespace-nowrap sm:table-cell`}
                >
                  {rowAction(entry, index)}
                </td>
              </tr>
            ))}
          </tbody>
        </TableFrame>
      )}
      <ConfirmDialog
        open={confirmingRemove}
        title="Remove this value?"
        description={
          editingOldest
            ? 'Activities up to the next date are scored with the next value instead.'
            : 'Activities from its date are scored with the value before it instead.'
        }
        confirmLabel="Remove"
        destructive
        onCancel={() => setConfirmingRemove(false)}
        onConfirm={handleRemove}
        // Cancel keeps the form open: focus goes back to Remove, as usual.
        // Confirm closes the form with the dialog: focus goes to Add.
        returnFocusRef={editing ? undefined : addButtonRef}
      />
    </Section>
  )
}
