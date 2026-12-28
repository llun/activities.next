'use client'

import { Activity } from 'lucide-react'
import Link from 'next/link'
import { FC, useEffect, useState } from 'react'

import { useViewerTimeZone } from '@/app/(timeline)/fitness/useViewerTimeZone'
import { getFitnessTraining } from '@/lib/client'
import { Alert } from '@/lib/components/surface/Alert'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { Frame } from '@/lib/components/surface/Frame'
import { Section } from '@/lib/components/surface/Section'
import { SegmentedControl } from '@/lib/components/surface/SegmentedControl'
import { SkeletonBar } from '@/lib/components/surface/Skeleton'
import { StatCell } from '@/lib/components/surface/StatCell'
import { StatStrip } from '@/lib/components/surface/StatStrip'
import { Button } from '@/lib/components/ui/button'
import { formatDuration } from '@/lib/fitness/calendar/format'
import {
  DEFAULT_FITNESS_TRAINING_RANGE,
  type FitnessTrainingRange,
  type FitnessTrainingSummary,
  resolveFitnessTrainingRange,
  trainingFormBand
} from '@/lib/fitness/trainingSummary'
import { useAddressParams } from '@/lib/hooks/useAddressParams'
import { cn } from '@/lib/utils'
import {
  type AddressParams,
  RANGE_ADDRESS_PARAMS
} from '@/lib/utils/addressParams'

import {
  FORM_BAND_LABEL,
  FitnessFatigueChart,
  WeeklyVolumeChart,
  formatSigned
} from './TrainingCharts'

const RANGE_ITEMS: Array<{ value: FitnessTrainingRange; label: string }> = [
  { value: '90d', label: '90 days' },
  { value: '6m', label: '6 months' },
  { value: '1y', label: '1 year' }
]

const RANGE_LABEL: Record<FitnessTrainingRange, string> = {
  '90d': '90 days',
  '6m': '6 months',
  '1y': '1 year'
}

const SUMMARY_LABELS = ['Fitness', 'Fatigue', 'Form', 'This week']

export const TrainingSkeleton: FC = () => (
  <div className="space-y-6">
    <p role="status" className="sr-only">
      Loading your training
    </p>
    <div aria-hidden="true" className="space-y-6">
      <StatStrip columns={4}>
        {SUMMARY_LABELS.map((label) => (
          <StatCell key={label} label={label} value={null} loading />
        ))}
      </StatStrip>
      <div className="space-y-3">
        <SkeletonBar className="h-5 w-40" />
        <SkeletonBar className="h-80 w-full rounded-lg" />
      </div>
      <div className="space-y-3">
        <SkeletonBar className="h-5 w-32" />
        <SkeletonBar className="h-48 w-full rounded-lg" />
      </div>
    </div>
  </div>
)

const TrainingSummaryView: FC<{ summary: FitnessTrainingSummary }> = ({
  summary
}) => {
  const { current, thisWeek } = summary
  const band = current ? trainingFormBand(current.form) : null
  return (
    <>
      <StatStrip columns={4}>
        <StatCell
          label="Fitness"
          value={current ? Math.round(current.fitness).toString() : '—'}
        />
        <StatCell
          label="Fatigue"
          value={current ? Math.round(current.fatigue).toString() : '—'}
        />
        <StatCell
          label="Form"
          value={
            current && band ? (
              <>
                {formatSigned(current.form)}{' '}
                <span className="text-muted-foreground text-sm font-normal">
                  {FORM_BAND_LABEL[band]}
                </span>
              </>
            ) : (
              '—'
            )
          }
        />
        <StatCell
          label="This week"
          value={
            <>
              {Math.round(thisWeek.load)}{' '}
              <span className="text-muted-foreground text-sm font-normal">
                load · {formatDuration(thisWeek.seconds)}
              </span>
            </>
          }
        />
      </StatStrip>
      <Section title="Fitness and fatigue" meta={RANGE_LABEL[summary.range]}>
        <Frame className="p-4">
          <FitnessFatigueChart days={summary.days} />
        </Frame>
      </Section>
      <Section title="Weekly volume">
        <Frame className="p-4">
          <WeeklyVolumeChart weeks={summary.weeks} />
        </Frame>
      </Section>
    </>
  )
}

const LoadNote: FC<{ count: number }> = ({ count }) => (
  <p className="text-muted-foreground text-sm">
    {count > 0
      ? `${count} ${count === 1 ? 'activity' : 'activities'} in this range ${count === 1 ? 'adds' : 'add'} no load: no power or heart rate, or no zones yet for ${count === 1 ? 'its' : 'their'} sport. `
      : null}
    Loads use the FTP and heart rates that applied on each day (
    <Link href="/fitness/zones" className="text-primary-text underline">
      Zones
    </Link>
    ).
  </p>
)

/**
 * The owner's training load: fitness, fatigue and form over the chosen range,
 * this week's load and hours, and the weekly hours by sport. The days are the
 * viewer's own, so it waits for the browser's zone before it loads.
 */
export const TrainingView: FC<{ initialParams?: AddressParams<'range'> }> = ({
  initialParams
}) => {
  const timeZone = useViewerTimeZone()
  const [params, setParams] = useAddressParams(
    RANGE_ADDRESS_PARAMS,
    initialParams
  )
  const range = resolveFitnessTrainingRange(params.range)
  const [summary, setSummary] = useState<FitnessTrainingSummary | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)

  useEffect(() => {
    if (!timeZone) return
    let cancelled = false
    setIsLoading(true)
    getFitnessTraining(range, timeZone)
      .then((loaded) => {
        if (cancelled) return
        setSummary(loaded)
        setError(null)
      })
      .catch((loadError) => {
        if (cancelled) return
        setSummary(null)
        setError(
          loadError instanceof Error
            ? loadError.message
            : 'Failed to load your training.'
        )
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [range, timeZone, reloadToken])

  const noThresholds = summary !== null && !summary.hasThresholds
  const noLoad = summary !== null && summary.hasThresholds && !summary.current

  return (
    <div className="space-y-6">
      <SegmentedControl
        aria-label="Training range"
        items={RANGE_ITEMS}
        value={range}
        onValueChange={(value) =>
          setParams({
            range: value === DEFAULT_FITNESS_TRAINING_RANGE ? null : value
          })
        }
      />
      {error ? (
        <Alert
          title="We couldn’t load your training"
          onRetry={() => setReloadToken((token) => token + 1)}
        >
          {error}
        </Alert>
      ) : null}
      {summary === null ? (
        error ? null : (
          <TrainingSkeleton />
        )
      ) : (
        <div
          className={cn(
            'space-y-6 transition-opacity duration-150',
            isLoading && 'opacity-60'
          )}
          aria-busy={isLoading}
        >
          {noThresholds ? (
            <EmptyState
              icon={Activity}
              title="Set your zones to see your training load"
              action={
                <Button asChild variant="outline">
                  <Link href="/fitness/zones">Open Zones</Link>
                </Button>
              }
            >
              Load comes from power against your FTP on rides, and from heart
              rate against your max heart rate otherwise.
            </EmptyState>
          ) : noLoad ? (
            <EmptyState icon={Activity} title="No training load yet">
              Activities with power or heart rate add load once you record or
              import one.
            </EmptyState>
          ) : (
            <TrainingSummaryView summary={summary} />
          )}
          {noThresholds ? null : (
            <LoadNote count={summary.activitiesWithoutLoad} />
          )}
        </div>
      )}
    </div>
  )
}
