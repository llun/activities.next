'use client'

import { Minus, Plus } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { FC, useEffect, useId, useRef, useState } from 'react'

import {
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
import { formatClockTime } from '@/lib/utils/formatDate'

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

const describePlace = (row: RidePhotoPlaceRow) => {
  const { placement } = row
  switch (placement.status) {
    case 'placed':
      return {
        where:
          placement.distanceMeters === null
            ? 'On the ride'
            : `km ${formatKm(placement.distanceMeters)}`,
        result: placement.hiddenByPrivacy
          ? 'Placed, hidden in a privacy zone'
          : 'Placed',
        placed: true
      }
    case 'before':
      return {
        where: 'Before the ride',
        result: 'Not placed, taken before the ride',
        placed: false
      }
    case 'after':
      return {
        where: 'After the ride',
        result: 'Not placed, taken after the ride',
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
  routeReady
}) => {
  const router = useRouter()
  const headingId = useId()
  const clockLabelId = useId()
  const wrapperRef = useRef<HTMLDivElement | null>(null)
  const [data, setData] = useState<RidePhotoPlacesPanelData | null>(null)
  const [offset, setOffset] = useState<number | null>(null)
  const [isAdjusted, setIsAdjusted] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [isSaving, setIsSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [placedCount, setPlacedCount] = useState<number | null>(null)
  const [isDismissed, setIsDismissed] = useState(false)

  // The first read, at the server's default offset.
  useEffect(() => {
    if (!routeReady) return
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
        setLoadError(false)
        setData(next)
        setOffset(next.clockOffsetSeconds)
      } catch {
        if (!cancelled) setLoadError(true)
      }
    }
    void load(true)
    return () => {
      cancelled = true
      window.clearTimeout(retry)
    }
  }, [routeReady, statusId, loadAttempt])

  // Each change of the clock reads the places again, once it settles.
  const dataOffset = data?.clockOffsetSeconds ?? null
  useEffect(() => {
    if (!isAdjusted || offset === null || offset === dataOffset) return
    let cancelled = false
    const timeout = window.setTimeout(async () => {
      try {
        const next = await getRidePhotoPlaces(statusId, {
          clockOffsetSeconds: offset
        })
        if (!cancelled) {
          setLoadError(false)
          setData(next)
        }
      } catch {
        if (!cancelled) setLoadError(true)
      }
    }, CLOCK_DEBOUNCE_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timeout)
    }
  }, [isAdjusted, offset, dataOffset, statusId, loadAttempt])

  const keepFocus = () => {
    // The control that had focus is going away: keep it in this spot.
    if (wrapperRef.current?.contains(document.activeElement)) {
      wrapperRef.current.focus()
    }
  }

  if (isDismissed) {
    return <div ref={wrapperRef} tabIndex={-1} className="outline-none" />
  }

  if (placedCount !== null) {
    return (
      <div ref={wrapperRef} tabIndex={-1} className="outline-none">
        <Alert
          tone="success"
          title={
            placedCount === 0
              ? 'No photo landed on the ride'
              : `Placed ${placedCount} ${placedCount === 1 ? 'photo' : 'photos'} on this ride`
          }
        >
          {placedCount === 0
            ? 'Their places were left as they were.'
            : 'Each has your default place precision, and their pins are on the map.'}
        </Alert>
      </div>
    )
  }

  if (!data || offset === null) {
    return loadError ? (
      <Alert
        title="Couldn't read the photos to place on this ride"
        onRetry={() => setLoadAttempt((attempt) => attempt + 1)}
      >
        Check your connection and try again.
      </Alert>
    ) : null
  }
  if (data.track !== 'ready' || data.photos.length === 0) return null

  const isCurrent = data.clockOffsetSeconds === offset
  const placedRows = data.photos.filter(
    (row) => row.placement.status === 'placed'
  )
  const altTextOf = (row: RidePhotoPlaceRow) =>
    attachments.find((attachment) => attachment.id === row.attachmentId)
      ?.name || 'Photo from this activity'
  const hint = isAdjusted
    ? null
    : data.rememberedClockOffsetSeconds !== null
      ? 'Last used with this camera.'
      : data.suggestedClockOffsetSeconds
        ? 'Suggested from the ride: the camera seems to keep local time.'
        : null

  const changeOffset = (step: number) => {
    setSaveError(null)
    setIsAdjusted(true)
    setOffset((current) => clampOffset((current ?? 0) + step))
  }

  const save = async () => {
    if (isSaving) return
    setIsSaving(true)
    setSaveError(null)
    try {
      const result = await saveRidePhotoPlaces(statusId, {
        clockOffsetSeconds: data.clockOffsetSeconds,
        mediaIds: data.photos.map((row) => row.mediaId)
      })
      keepFocus()
      setPlacedCount(result.placed.length)
      router.refresh()
    } catch (error) {
      setSaveError(
        error instanceof Error && error.message
          ? error.message
          : "Couldn't save the places"
      )
    } finally {
      setIsSaving(false)
    }
  }

  const count = data.photos.length
  return (
    <div
      ref={wrapperRef}
      tabIndex={-1}
      className="space-y-3 outline-none"
      data-testid="ride-photo-places"
    >
      {loadError ? (
        <Alert
          title="Couldn't move the photos along the ride"
          onRetry={() => setLoadAttempt((attempt) => attempt + 1)}
        >
          The list shows them at the last clock that loaded.
        </Alert>
      ) : null}
      {saveError ? (
        <Alert title="Couldn't save the places" onRetry={() => void save()}>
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
                  onClick={() => {
                    keepFocus()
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
                Place {count} {count === 1 ? 'photo' : 'photos'} on this ride
              </h2>
              <p className="text-muted-foreground text-sm">
                Your camera has no location. Each photo is placed where the ride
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
                  disabled={offset <= -MAX_CLOCK_OFFSET_SECONDS}
                  onClick={() => changeOffset(-CLOCK_STEP_SECONDS)}
                >
                  <Minus aria-hidden="true" />
                </Button>
                <output
                  aria-live="polite"
                  className="bg-background inline-flex h-8 min-w-32 items-center justify-center rounded-sm border px-3 text-sm tabular-nums pointer-coarse:h-10"
                >
                  {formatClockOffset(offset)}
                </output>
                <Button
                  variant="outline"
                  size="icon-sm"
                  aria-label="Move the photos 1 minute later"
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
            aria-busy={!isCurrent}
            className="divide-y"
          >
            {data.photos.map((row) => {
              const place = describePlace(row)
              return (
                <li
                  key={row.mediaId}
                  className="grid grid-cols-[2.5rem_3.5rem_1fr] items-center gap-x-3 gap-y-1 px-4 py-2 text-sm sm:grid-cols-[2.5rem_4rem_1fr_auto]"
                >
                  <img
                    src={row.previewUrl}
                    alt={altTextOf(row)}
                    className="size-10 rounded-sm object-cover"
                    loading="lazy"
                  />
                  <span className="font-mono tabular-nums">
                    {formatClockTime(
                      row.takenAt + data.clockOffsetSeconds * 1000
                    )}
                  </span>
                  <span>{place.where}</span>
                  <span
                    className={
                      place.placed
                        ? 'text-success-text col-start-3 sm:col-start-auto sm:text-right'
                        : 'text-muted-foreground col-start-3 sm:col-start-auto sm:text-right'
                    }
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
