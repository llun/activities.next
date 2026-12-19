'use client'

import { Minus, Plus } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { FC, useEffect, useId, useRef, useState } from 'react'

import {
  ApiRequestError,
  type RidePhotoPlaceRow,
  type RidePhotoPlacesPanelData,
  getRidePhotoPlaces,
  saveRidePhotoPlaces
} from '@/lib/client'
import { Alert } from '@/lib/components/surface/Alert'
import { Frame } from '@/lib/components/surface/Frame'
import { Button } from '@/lib/components/ui/button'
import { MAX_CLOCK_OFFSET_SECONDS } from '@/lib/fitness/photoPlacement'
import type { Attachment } from '@/lib/types/domain/attachment'
import { cn } from '@/lib/utils'
import { formatClockTime, toDateTimeAttribute } from '@/lib/utils/formatDate'

import { getActivityLabel } from './activityLabels'

// One press of minus or plus.
const CLOCK_STEP_SECONDS = 60
// Pressing again within this long reads the panel once, at the last value.
const CLOCK_DEBOUNCE_MS = 300
// The ride's route data is cached by the map's first read: a panel that asks
// before that asks once more after this long.
const NOT_READY_RETRY_MS = 3_000

/** "On time", "3 min behind", "1 h 5 min ahead". */
export const formatClockOffset = (seconds: number) => {
  const minutes = Math.round(Math.abs(seconds) / 60)
  if (minutes === 0) return 'On time'
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  const amount = [hours > 0 ? `${hours} h` : '', rest > 0 ? `${rest} min` : '']
    .filter(Boolean)
    .join(' ')
  return `${amount} ${seconds > 0 ? 'behind' : 'ahead'}`
}

const clampOffset = (seconds: number) =>
  Math.max(
    -MAX_CLOCK_OFFSET_SECONDS,
    Math.min(MAX_CLOCK_OFFSET_SECONDS, seconds)
  )

const formatKm = (meters: number) => (meters / 1000).toFixed(1)

// What a save's placed photos ended up as: a privacy zone hides a photo; the
// rest take the default precision unless their own is stricter.
const describeSaved = (placed: number, hidden: number) =>
  [
    hidden > 0
      ? `${hidden} ${hidden === 1 ? 'is' : 'are'} hidden in a privacy zone.`
      : '',
    hidden === 0
      ? 'Each has your default place precision, or its own if stricter.'
      : hidden < placed
        ? 'The others have your default place precision, or their own if stricter.'
        : '',
    'Their pins are on the map.'
  ]
    .filter(Boolean)
    .join(' ')

/** What the copy calls the activity: "ride", "run", ..., else "activity". */
export const activityNoun = (activityType?: string) => {
  switch (getActivityLabel(activityType)) {
    case 'Ride':
      return 'ride'
    case 'Run':
      return 'run'
    case 'Walk':
      return 'walk'
    case 'Swim':
      return 'swim'
    default:
      return 'activity'
  }
}

// What a failed save says to do, by what the server answered.
const describeSaveError = (error: unknown, noun: string) => {
  if (error instanceof ApiRequestError && error.status === 409) {
    return `The ${noun}'s route isn't ready yet. Try again in a moment.`
  }
  if (error instanceof ApiRequestError && error.status === 404) {
    return 'This post or its photos are no longer there. Reload the page.'
  }
  return 'Check your connection and try again.'
}

const describePlace = (row: RidePhotoPlaceRow, noun: string) => {
  const { placement } = row
  switch (placement.status) {
    case 'placed':
      return {
        where:
          placement.distanceMeters === null
            ? `On the ${noun}`
            : `km ${formatKm(placement.distanceMeters)}`,
        result: placement.hiddenByPrivacy
          ? 'Placed, hidden in a privacy zone'
          : 'Placed',
        placed: true
      }
    case 'before':
      return {
        where: `Before the ${noun}`,
        result: `Not placed, taken before the ${noun}`,
        placed: false
      }
    case 'after':
      return {
        where: `After the ${noun}`,
        result: `Not placed, taken after the ${noun}`,
        placed: false
      }
    default:
      return { where: '—', result: 'Not placed', placed: false }
  }
}

interface Props {
  statusId: string
  /** The post's attachments, for each photo's alt text. */
  attachments: Attachment[]
  /**
   * The activity's route data has been read once, which caches it for the
   * server: the panel only asks after that.
   */
  routeReady: boolean
  /** The activity's type, for what the copy calls it (a ride, a run). */
  activityType?: string
}

/**
 * The owner's "Place N photos on this ride" panel: the post's photos that have
 * a time and no place, each put where the ride was when it was taken. The
 * camera clock control moves them a minute at a time from the camera's last
 * value (or the whole-hour shift the server suggests for a camera kept in
 * local time). Nothing is written until Save places, which then reloads the
 * page so the map shows the new pins. Not now hides it until the next visit.
 */
export const RidePhotoPlacesPanel: FC<Props> = ({
  statusId,
  attachments,
  routeReady,
  activityType
}) => {
  const noun = activityNoun(activityType)
  const router = useRouter()
  const headingId = useId()
  const clockLabelId = useId()
  const wrapperRef = useRef<HTMLDivElement | null>(null)
  // The post whose panel has loaded: the first read runs once per post, so a
  // route reload (another recording picked) never resets the clock. A read
  // that found the route still uncached does not count: the next route load
  // reads again.
  const loadedForRef = useRef<string | null>(null)
  const [data, setData] = useState<RidePhotoPlacesPanelData | null>(null)
  const [offset, setOffset] = useState<number | null>(null)
  const [isAdjusted, setIsAdjusted] = useState(false)
  const [firstReadError, setFirstReadError] = useState(false)
  const [firstReadAttempt, setFirstReadAttempt] = useState(0)
  const [rereadError, setRereadError] = useState(false)
  const [rereadAttempt, setRereadAttempt] = useState(0)
  const [isSaving, setIsSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [placedCount, setPlacedCount] = useState<number | null>(null)
  const [hiddenCount, setHiddenCount] = useState(0)
  const [isDismissed, setIsDismissed] = useState(false)
  // Spoken by the one status region that stays mounted from the panel to what
  // replaces it, so the outcome is announced.
  const [announcement, setAnnouncement] = useState('')

  // The first read, at the server's default offset.
  useEffect(() => {
    if (!routeReady || loadedForRef.current === statusId) return
    let cancelled = false
    let retry: number | undefined
    const load = async (canRetry: boolean) => {
      try {
        const next = await getRidePhotoPlaces(statusId)
        if (cancelled) return
        if (next.track === 'not_ready' && canRetry) {
          retry = window.setTimeout(() => void load(false), NOT_READY_RETRY_MS)
          return
        }
        if (next.track !== 'not_ready') loadedForRef.current = statusId
        // After the owner's Retry, an answer with nothing to place is said,
        // not just dropped.
        const hasPhotosToPlace =
          next.track === 'ready' && next.photos.length > 0
        if (hasPhotosToPlace) setAnnouncement('')
        else if (firstReadAttempt > 0) {
          setAnnouncement(
            next.track === 'not_ready'
              ? `The ${noun}'s route isn't ready yet. Reload the page to place photos.`
              : `There are no photos to place on this ${noun}.`
          )
        }
        setFirstReadError(false)
        setData(next)
        setOffset(next.clockOffsetSeconds)
      } catch {
        if (!cancelled) setFirstReadError(true)
      }
    }
    void load(true)
    return () => {
      cancelled = true
      window.clearTimeout(retry)
    }
  }, [routeReady, statusId, firstReadAttempt])

  // Each change of the clock reads the places again, once it settles.
  const dataOffset = data?.clockOffsetSeconds ?? null
  useEffect(() => {
    if (!isAdjusted || offset === null || offset === dataOffset) return
    let cancelled = false
    const timeout = window.setTimeout(async () => {
      // A new read: the last one's failure no longer stands.
      setRereadError(false)
      try {
        const next = await getRidePhotoPlaces(statusId, {
          clockOffsetSeconds: offset
        })
        if (!cancelled) {
          setRereadError(false)
          setData(next)
        }
      } catch {
        if (!cancelled) setRereadError(true)
      }
    }, CLOCK_DEBOUNCE_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timeout)
    }
  }, [isAdjusted, offset, dataOffset, statusId, rereadAttempt])

  const keepFocus = () => {
    // The control that had focus is going away: keep it in this spot.
    if (wrapperRef.current?.contains(document.activeElement)) {
      wrapperRef.current.focus()
    }
  }

  const statusRegion = (
    <p role="status" className="sr-only">
      {announcement}
    </p>
  )

  if (!data || offset === null) {
    return firstReadError ? (
      <div ref={wrapperRef} tabIndex={-1} className="outline-none">
        {statusRegion}
        <Alert
          title={`Couldn't read the photos to place on this ${noun}`}
          onRetry={() => {
            keepFocus()
            setFirstReadAttempt((attempt) => attempt + 1)
          }}
        >
          Check your connection and try again.
        </Alert>
      </div>
    ) : null
  }
  if (data.track !== 'ready' || data.photos.length === 0) {
    // Kept after a Retry, so focus and the announcement have a place.
    return firstReadAttempt > 0 ? (
      <div ref={wrapperRef} tabIndex={-1} className="sr-only">
        {statusRegion}
      </div>
    ) : null
  }

  const isCurrent = data.clockOffsetSeconds === offset
  const placedRows = data.photos.filter(
    (row) => row.placement.status === 'placed'
  )
  // In the order they were taken, which holds while the clock moves.
  const rows = [...data.photos].sort((a, b) => a.takenAt - b.takenAt)
  const altTextOf = (row: RidePhotoPlaceRow) =>
    attachments.find((attachment) => attachment.id === row.attachmentId)
      ?.name || 'Photo from this activity'
  const hint = isAdjusted
    ? null
    : data.rememberedClockOffsetSeconds !== null
      ? 'Last used with this camera.'
      : data.suggestedClockOffsetSeconds
        ? `Suggested from the ${noun}: the camera seems to keep local time.`
        : null

  const changeOffset = (step: number) => {
    if (isSaving) return
    const next = clampOffset(offset + step)
    setSaveError(null)
    setIsAdjusted(true)
    setOffset(next)
    // Back at the clock the rows were read at: nothing is pending or failed.
    if (next === data.clockOffsetSeconds) setRereadError(false)
  }

  const save = async () => {
    // Only the rows on screen, at the clock they were placed at.
    if (isSaving || !isCurrent || placedRows.length === 0) return
    setIsSaving(true)
    setSaveError(null)
    try {
      const result = await saveRidePhotoPlaces(statusId, {
        clockOffsetSeconds: data.clockOffsetSeconds,
        mediaIds: data.photos.map((row) => row.mediaId)
      })
      const count = result.placed.length
      keepFocus()
      setPlacedCount(count)
      setHiddenCount(
        result.placed.filter(
          (row) =>
            row.placement.status === 'placed' && row.placement.hiddenByPrivacy
        ).length
      )
      setAnnouncement(
        count === 0
          ? `No photo landed on the ${noun}.`
          : `Placed ${count} ${count === 1 ? 'photo' : 'photos'} on this ${noun}.`
      )
      router.refresh()
    } catch (error) {
      setSaveError(describeSaveError(error, noun))
    } finally {
      setIsSaving(false)
    }
  }

  if (isDismissed) {
    return (
      <div ref={wrapperRef} tabIndex={-1} className="sr-only">
        {statusRegion}
      </div>
    )
  }

  if (placedCount !== null) {
    return (
      <div ref={wrapperRef} tabIndex={-1} className="outline-none">
        {statusRegion}
        <Alert
          live={false}
          tone={placedCount === 0 ? 'info' : 'success'}
          title={
            placedCount === 0
              ? `No photo landed on the ${noun}`
              : `Placed ${placedCount} ${placedCount === 1 ? 'photo' : 'photos'} on this ${noun}`
          }
        >
          {placedCount === 0
            ? 'Their places were left as they were.'
            : describeSaved(placedCount, hiddenCount)}
        </Alert>
      </div>
    )
  }

  const isReading = !isCurrent && !rereadError
  const count = data.photos.length
  return (
    <div
      ref={wrapperRef}
      tabIndex={-1}
      className="space-y-3 outline-none"
      data-testid="ride-photo-places"
    >
      {statusRegion}
      {rereadError ? (
        <Alert
          title={`Couldn't move the photos along the ${noun}`}
          onRetry={() => {
            // The alert, and its focused Retry, goes as the read starts.
            keepFocus()
            setRereadError(false)
            setRereadAttempt((attempt) => attempt + 1)
          }}
        >
          The list shows them at the last clock that loaded.
        </Alert>
      ) : null}
      {saveError ? (
        <Alert
          title="Couldn't save the places"
          onRetry={() => {
            keepFocus()
            void save()
          }}
        >
          {saveError}
        </Alert>
      ) : null}
      <section aria-labelledby={headingId}>
        <Frame
          muted
          divided
          footer={
            <div className="space-y-3">
              <p className="text-muted-foreground text-sm">
                Privacy zones and the threatened-species rule apply to every
                place. Photos with their own location are left alone.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  // A save in flight would fail unseen behind a hidden panel.
                  aria-disabled={isSaving || undefined}
                  onClick={() => {
                    if (isSaving) return
                    keepFocus()
                    setAnnouncement(
                      'Placing photos is hidden until your next visit.'
                    )
                    setIsDismissed(true)
                  }}
                >
                  Not now
                </Button>
                <Button
                  onClick={() => void save()}
                  // Busy, not disabled, while it saves: a disabled button
                  // drops focus to the page, which `keepFocus` then can't hold.
                  aria-disabled={isSaving || undefined}
                  disabled={!isCurrent || placedRows.length === 0}
                >
                  {isSaving ? 'Saving places…' : 'Save places'}
                </Button>
              </div>
            </div>
          }
        >
          <div className="space-y-3 px-4 py-4">
            <div className="space-y-1">
              <h2 id={headingId} className="text-base font-semibold">
                Place {count} {count === 1 ? 'photo' : 'photos'} on this {noun}
              </h2>
              <p className="text-muted-foreground text-sm">
                Your camera has no location. Each photo is placed where the{' '}
                {noun}
                was at the time it was taken.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span id={clockLabelId} className="text-muted-foreground text-sm">
                Camera clock
              </span>
              <div
                role="group"
                aria-labelledby={clockLabelId}
                className="flex items-center gap-2"
              >
                <Button
                  variant="outline"
                  size="icon-sm"
                  aria-label="Move the photos 1 minute earlier"
                  aria-disabled={isSaving || undefined}
                  disabled={offset <= -MAX_CLOCK_OFFSET_SECONDS}
                  onClick={() => changeOffset(-CLOCK_STEP_SECONDS)}
                >
                  <Minus aria-hidden="true" />
                </Button>
                {/* Read-only: a muted fill, not a field's border. Wide
                    enough for "47 h 59 min behind", so plus never moves. */}
                <output
                  aria-live="polite"
                  className="bg-muted inline-flex h-8 w-40 items-center justify-center rounded-md px-3 text-sm font-medium whitespace-nowrap pointer-coarse:h-10"
                >
                  {formatClockOffset(offset)}
                </output>
                <Button
                  variant="outline"
                  size="icon-sm"
                  aria-label="Move the photos 1 minute later"
                  aria-disabled={isSaving || undefined}
                  disabled={offset >= MAX_CLOCK_OFFSET_SECONDS}
                  onClick={() => changeOffset(CLOCK_STEP_SECONDS)}
                >
                  <Plus aria-hidden="true" />
                </Button>
              </div>
              {hint ? (
                <span className="text-muted-foreground text-sm">{hint}</span>
              ) : null}
            </div>
          </div>
          <ul
            aria-label="Photos and where they land"
            aria-busy={isReading}
            className={cn(
              'divide-y transition-opacity',
              !isCurrent && 'opacity-60'
            )}
          >
            {rows.map((row) => {
              const place = describePlace(row, noun)
              const correctedTime = row.takenAt + data.clockOffsetSeconds * 1000
              return (
                <li
                  key={row.mediaId}
                  className="grid grid-cols-[2.5rem_3.5rem_1fr] items-center gap-x-3 gap-y-1 px-4 py-3 text-sm sm:grid-cols-[2.5rem_4rem_1fr_auto]"
                >
                  <img
                    src={row.previewUrl}
                    alt={altTextOf(row)}
                    className="size-10 rounded-none object-cover"
                    loading="lazy"
                  />
                  <time
                    dateTime={toDateTimeAttribute(correctedTime)}
                    className="font-mono tabular-nums"
                  >
                    {formatClockTime(correctedTime)}
                  </time>
                  <span>{place.where}</span>
                  <span
                    className={cn(
                      'col-start-3 sm:col-start-auto sm:text-right',
                      place.placed
                        ? 'text-success-text'
                        : 'text-muted-foreground'
                    )}
                  >
                    {place.result}
                  </span>
                </li>
              )
            })}
          </ul>
        </Frame>
      </section>
    </div>
  )
}
