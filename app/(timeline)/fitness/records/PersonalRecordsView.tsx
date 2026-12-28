'use client'

import { Trophy } from 'lucide-react'
import { FC, useEffect, useState } from 'react'

import { formatEffortDuration } from '@/app/(timeline)/[actor]/[status]/ActivityBestEfforts'
import { fitnessActivityLinkPreloadProps } from '@/app/(timeline)/[actor]/[status]/fitnessStatusDetailChunk'
import { useViewerTimeZone } from '@/app/(timeline)/fitness/useViewerTimeZone'
import {
  getFitnessGeneralSettings,
  getFitnessRecords,
  updateFitnessGeneralSettings
} from '@/lib/client'
import { Alert } from '@/lib/components/surface/Alert'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { Frame } from '@/lib/components/surface/Frame'
import { FramedList, FramedListItem } from '@/lib/components/surface/FramedList'
import { Section } from '@/lib/components/surface/Section'
import { SegmentedControl } from '@/lib/components/surface/SegmentedControl'
import { SkeletonBar } from '@/lib/components/surface/Skeleton'
import { Button } from '@/lib/components/ui/button'
import {
  type FitnessRecordEntry,
  type FitnessRecords,
  type FitnessRecordsRange,
  type FtpEstimate,
  isFitnessRecordsYear,
  resolveFitnessRecordsRange
} from '@/lib/fitness/bestEfforts'
import { FUNCTIONAL_THRESHOLD_POWER_RANGE } from '@/lib/fitness/trainingZones'
import { useAddressParams } from '@/lib/hooks/useAddressParams'
import { cn } from '@/lib/utils'
import {
  type AddressParams,
  RANGE_ADDRESS_PARAMS
} from '@/lib/utils/addressParams'
import {
  formatFitnessDistance,
  formatFitnessDuration,
  formatFitnessPace
} from '@/lib/utils/fitness'
import { formatDate, toDateTimeAttribute } from '@/lib/utils/formatDate'

import { PowerCurveChart } from './PowerCurveChart'

/** All time, each year with activities (newest first), the last 90 days. */
const rangeItems = (years: number[]) => [
  { value: 'all', label: 'All time' },
  ...years.map((year) => ({ value: `${year}`, label: `${year}` })),
  { value: '90d', label: 'Last 90 days' }
]

const rangeLabel = (range: FitnessRecordsRange) =>
  range === 'all' ? 'All time' : range === '90d' ? 'Last 90 days' : range

/** "your best 20 minutes in 2026", worded for the range. */
const twentyMinutesPhrase = (range: FitnessRecordsRange) =>
  range === 'all'
    ? 'your best 20 minutes'
    : range === '90d'
      ? 'your best 20 minutes in the last 90 days'
      : `your best 20 minutes in ${range}`

/** The FTP range the zones form accepts. */
const { min: FTP_MIN, max: FTP_MAX } = FUNCTIONAL_THRESHOLD_POWER_RANGE

const RIDE_DISTANCE_LABELS: Record<number, string> = {
  40000: 'Fastest 40 km',
  100000: 'Fastest 100 km'
}

const DISTANCE_LABELS: Record<number, string> = {
  1000: '1 km',
  5000: '5 km',
  10000: '10 km',
  21097.5: 'Half marathon',
  42195: 'Marathon'
}

const formatSpeed = (meters: number, seconds: number) =>
  `${((meters / seconds) * 3.6).toFixed(1)} km/h`

/**
 * The FTP estimate under the power curve, with "Use as my FTP": nothing
 * changes until it is pressed, and pressing saves it through the zones form's
 * own save, which dates the change like any zones save. The heart rates it
 * keeps are read again just before the save, so a change made on the zones
 * page in another tab is not undone. It waits while a season loads.
 */
const FtpEstimateFooter: FC<{
  estimate: FtpEstimate
  range: FitnessRecordsRange
  zones: FitnessRecords['zones']
  /** A season is loading: the estimate shown may be about to change. */
  busy?: boolean
  onSaved: (zones: FitnessRecords['zones']) => void
}> = ({ estimate, range, zones, busy = false, onSaved }) => {
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const current = zones.functionalThresholdPower
  const inRange = estimate.watts >= FTP_MIN && estimate.watts <= FTP_MAX
  const disabledReason =
    current === estimate.watts
      ? 'Your zones already use this FTP.'
      : !inRange
        ? `An FTP must be between ${FTP_MIN} and ${FTP_MAX} W.`
        : null

  const save = async () => {
    setSaving(true)
    setStatus(null)
    setError(null)
    try {
      const latest = await getFitnessGeneralSettings()
      const { ok, data } = await updateFitnessGeneralSettings({
        functionalThresholdPower: estimate.watts,
        maxHeartRate: latest.maxHeartRate ?? null,
        restingHeartRate: latest.restingHeartRate ?? null
      })
      if (!ok) {
        setError(data?.error || 'Failed to save your FTP.')
        return
      }
      onSaved({
        functionalThresholdPower: data.functionalThresholdPower ?? null,
        maxHeartRate: data.maxHeartRate ?? null,
        restingHeartRate: data.restingHeartRate ?? null
      })
      setStatus(`Saved. Your zones use ${estimate.watts} W from today.`)
    } catch {
      setError('Failed to save your FTP.')
    } finally {
      setSaving(false)
    }
  }

  const twenty = estimate.twentyMinutes
  return (
    <div className="flex flex-col gap-3 text-sm sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 space-y-0.5">
        <p>
          <span className="font-mono font-semibold tabular-nums">
            {estimate.watts} W
          </span>{' '}
          estimated FTP: 95% of {twentyMinutesPhrase(range)} (
          <span className="font-mono tabular-nums">
            {twenty.value === null ? '' : `${Math.round(twenty.value)} W`}
          </span>
          {twenty.activity ? (
            <>
              ,{' '}
              <time
                dateTime={toDateTimeAttribute(twenty.activity.activityDate)}
              >
                {formatDate(twenty.activity.activityDate)}
              </time>
            </>
          ) : null}
          )
        </p>
        <p className="text-muted-foreground text-xs">
          {current === null
            ? 'Your zones have no FTP yet.'
            : `Zones use ${current} W today.`}
        </p>
        <p
          role={error ? 'alert' : 'status'}
          className={cn(
            'text-xs',
            error ? 'text-destructive-text' : 'text-muted-foreground'
          )}
        >
          {error ?? status ?? (disabledReason && !saving ? disabledReason : '')}
        </p>
      </div>
      <Button
        type="button"
        variant="outline"
        className="shrink-0 self-start sm:self-center"
        disabled={saving || busy || disabledReason !== null}
        onClick={save}
      >
        {saving ? 'Saving…' : 'Use as my FTP'}
      </Button>
    </div>
  )
}

const RecordRow: FC<{
  label: string
  entry: FitnessRecordEntry
  formatValue: (value: number) => string
  /** A second, muted figure after the value (a run's pace). */
  formatDetail?: (value: number) => string | null
  missingText: string
}> = ({ label, entry, formatValue, formatDetail, missingText }) => {
  if (entry.value === null || !entry.activity) {
    return (
      <FramedListItem className="grid grid-cols-[7rem_minmax(0,1fr)] items-baseline gap-x-4 text-sm">
        <span className="text-muted-foreground">{label}</span>
        <span className="text-muted-foreground">
          <span aria-hidden="true">—</span>
          <span className="ml-3">{missingText}</span>
        </span>
      </FramedListItem>
    )
  }
  const detail = formatDetail?.(entry.value) ?? null
  return (
    // The whole row opens the activity, ending in a chevron. One line from
    // `sm` (label, value, date, activity); on a phone the label and value
    // share the first line and the date and activity take the second, so a
    // long title is not squeezed down to its first letter. The date leads:
    // it is what tells one record from the next; the activity name is muted.
    <FramedListItem
      href={entry.activity.statusPath}
      prefetch={false}
      chevron
      linkProps={fitnessActivityLinkPreloadProps}
      className="grid grid-cols-[7rem_minmax(0,1fr)] items-baseline gap-x-4 gap-y-0.5 text-sm sm:grid-cols-[7rem_9rem_minmax(0,1fr)]"
    >
      <span className="text-muted-foreground">{label}</span>
      <span className="font-mono tabular-nums">
        <span className="font-semibold">{formatValue(entry.value)}</span>
        {detail ? (
          <span className="text-muted-foreground ml-2 text-xs">{detail}</span>
        ) : null}
      </span>
      <span className="col-span-2 flex min-w-0 items-baseline gap-3 sm:col-span-1">
        {/* Rendered only after the client fetch, so the viewer's own zone
            is safe here. */}
        <time
          dateTime={toDateTimeAttribute(entry.activity.activityDate)}
          className="shrink-0 font-mono text-xs tabular-nums"
        >
          {formatDate(entry.activity.activityDate)}
        </time>
        <span className="text-muted-foreground min-w-0 flex-1 truncate">
          {entry.activity.title}
        </span>
      </span>
    </FramedListItem>
  )
}

export const RecordsSkeleton: FC = () => (
  <div className="space-y-6">
    <p role="status" className="sr-only">
      Loading records
    </p>
    {[5, 5].map((rows, section) => (
      <div key={section} aria-hidden="true" className="space-y-3">
        <SkeletonBar className="h-5 w-40" />
        <div className="divide-y rounded-lg border">
          {Array.from({ length: rows }, (_, row) => (
            <div key={row} className="flex items-center gap-4 px-4 py-3">
              <SkeletonBar className="h-4 w-20" />
              <SkeletonBar className="h-4 w-16" />
              <SkeletonBar className="h-4 flex-1" />
            </div>
          ))}
        </div>
      </div>
    ))}
  </div>
)

/**
 * The owner's records over a picked season (all time, a calendar year, the
 * last 90 days): the power curve with an FTP estimate, best power per
 * duration, ride bests and fastest runs.
 */
export const PersonalRecordsView: FC<{
  initialParams?: AddressParams<'range'>
}> = ({ initialParams }) => {
  const timeZone = useViewerTimeZone()
  const [params, setParams] = useAddressParams(
    RANGE_ADDRESS_PARAMS,
    initialParams
  )
  const range = resolveFitnessRecordsRange(params.range)
  const [records, setRecords] = useState<FitnessRecords | null>(null)
  // Until the first load answers, the only year known is the address's own.
  const [years, setYears] = useState<number[]>(
    isFitnessRecordsYear(range) ? [Number(range)] : []
  )
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)

  useEffect(() => {
    // The seasons are the viewer's own calendar years, so wait for the zone.
    if (!timeZone) return
    let cancelled = false
    setIsLoading(true)
    getFitnessRecords(range, timeZone)
      .then((loaded) => {
        if (cancelled) return
        setYears(loaded.years ?? [])
        // A year without activities, which only an address can ask for, is not
        // on the page's list: show every year instead.
        if (
          isFitnessRecordsYear(range) &&
          !loaded.years?.includes(Number(range))
        ) {
          setParams({ range: null })
          return
        }
        setRecords(loaded)
        setError(null)
      })
      .catch((loadError) => {
        if (cancelled) return
        // Never leave the previous range's records under this range's error.
        setRecords(null)
        setError(
          loadError instanceof Error
            ? loadError.message
            : 'Failed to load records.'
        )
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [range, timeZone, reloadToken, setParams])

  const isEmpty =
    records !== null &&
    [
      ...records.power,
      ...records.distance,
      ...records.rideDistance,
      records.rideLongest,
      records.rideClimbing
    ].every((entry) => entry.value === null) &&
    records.powerCurve.length === 0

  return (
    <div className="space-y-6">
      <SegmentedControl
        aria-label="Records season"
        items={rangeItems(years)}
        value={range}
        onValueChange={(value) =>
          setParams({ range: value === 'all' ? null : value })
        }
      />
      {error ? (
        <Alert
          title="We couldn’t load your records"
          onRetry={() => setReloadToken((token) => token + 1)}
        >
          {error}
        </Alert>
      ) : null}
      {records === null ? (
        error ? null : (
          <RecordsSkeleton />
        )
      ) : (
        <div
          className={cn(
            'space-y-6 transition-opacity duration-150',
            isLoading && 'opacity-60'
          )}
          aria-busy={isLoading}
        >
          {isEmpty ? (
            <EmptyState
              icon={Trophy}
              title={
                range === 'all' ? 'No records yet' : 'No records in this season'
              }
            >
              Records come from activities with power, from rides and from runs.
              Upload or import one and its best efforts show up here.
            </EmptyState>
          ) : (
            <>
              {records.powerCurve.length > 0 ? (
                <Section
                  title="Power curve"
                  meta="best average power for every duration"
                >
                  <Frame
                    footer={
                      records.ftpEstimate ? (
                        <FtpEstimateFooter
                          key={`${records.range}-${records.ftpEstimate.watts}`}
                          estimate={records.ftpEstimate}
                          range={records.range}
                          zones={records.zones}
                          busy={isLoading}
                          onSaved={(zones) =>
                            setRecords((previous) =>
                              previous ? { ...previous, zones } : previous
                            )
                          }
                        />
                      ) : null
                    }
                  >
                    <div className="p-4">
                      <PowerCurveChart
                        curve={records.powerCurve}
                        allTime={
                          records.range === 'all'
                            ? null
                            : records.allTimePowerCurve
                        }
                        rangeLabel={rangeLabel(records.range)}
                      />
                    </div>
                  </Frame>
                </Section>
              ) : null}
              <Section title="Best power">
                <FramedList aria-label="Best power">
                  {records.power.map((entry) => (
                    <RecordRow
                      key={entry.key}
                      label={formatEffortDuration(entry.key)}
                      entry={entry}
                      formatValue={(watts) => `${Math.round(watts)} W`}
                      missingText="No power data yet"
                    />
                  ))}
                </FramedList>
              </Section>
              <Section title="Ride bests">
                <FramedList aria-label="Ride bests">
                  <RecordRow
                    label="Longest ride"
                    entry={records.rideLongest}
                    formatValue={(meters) =>
                      formatFitnessDistance(meters) ?? '—'
                    }
                    missingText="No ride yet"
                  />
                  <RecordRow
                    label="Most climbing"
                    entry={records.rideClimbing}
                    formatValue={(meters) =>
                      `${Math.round(meters).toLocaleString('en-GB')} m`
                    }
                    missingText="No climbing yet"
                  />
                  {records.rideDistance.map((entry) => (
                    <RecordRow
                      key={entry.key}
                      label={
                        RIDE_DISTANCE_LABELS[entry.key] ??
                        `Fastest ${entry.key / 1000} km`
                      }
                      entry={entry}
                      formatValue={(seconds) =>
                        formatFitnessDuration(seconds) ?? '—'
                      }
                      formatDetail={(seconds) =>
                        formatSpeed(entry.key, seconds)
                      }
                      missingText="No ride long enough yet"
                    />
                  ))}
                </FramedList>
              </Section>
              <Section title="Fastest runs">
                <FramedList aria-label="Fastest runs">
                  {records.distance.map((entry) => (
                    <RecordRow
                      key={entry.key}
                      label={DISTANCE_LABELS[entry.key] ?? `${entry.key} m`}
                      entry={entry}
                      formatValue={(seconds) =>
                        formatFitnessDuration(seconds) ?? '—'
                      }
                      formatDetail={(seconds) =>
                        formatFitnessPace(seconds / (entry.key / 1000))
                      }
                      missingText="No run long enough yet"
                    />
                  ))}
                </FramedList>
              </Section>
            </>
          )}
        </div>
      )}
    </div>
  )
}
