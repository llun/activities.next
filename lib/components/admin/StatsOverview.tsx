'use client'

import {
  Activity,
  Database as DatabaseIcon,
  HardDrive,
  Image,
  type LucideIcon,
  MessageSquare,
  Users
} from 'lucide-react'
import { FC, useCallback, useMemo, useState, useTransition } from 'react'

import { getAllStatsBuckets } from '@/app/(timeline)/admin/actions'
import { useDisplayTimeZone } from '@/lib/components/formatted-time'
import { PageHeader } from '@/lib/components/page-header'
import { Alert } from '@/lib/components/surface/Alert'
import { Frame } from '@/lib/components/surface/Frame'
import { Section } from '@/lib/components/surface/Section'
import { SegmentedControl } from '@/lib/components/surface/SegmentedControl'
import { StatCell } from '@/lib/components/surface/StatCell'
import { StatStrip } from '@/lib/components/surface/StatStrip'
import {
  ALL_COUNTER_TYPES,
  type ServiceStatCounterType,
  type ServiceStats,
  type ServiceStatsBucket
} from '@/lib/database/domains/admin/types'
import { formatDateTime } from '@/lib/utils/formatDate'
import { formatFileSize } from '@/lib/utils/formatFileSize'

import { MiniChart } from './MiniChart'

type Range = '24h' | '7d' | '30d' | '90d'

// `spoken` is the range in words, for the chart's name ("7d" reads "7 d").
const RANGES: { label: string; spoken: string; value: Range; ms: number }[] = [
  { label: '24h', spoken: '24 hours', value: '24h', ms: 24 * 60 * 60 * 1000 },
  { label: '7d', spoken: '7 days', value: '7d', ms: 7 * 24 * 60 * 60 * 1000 },
  {
    label: '30d',
    spoken: '30 days',
    value: '30d',
    ms: 30 * 24 * 60 * 60 * 1000
  },
  {
    label: '90d',
    spoken: '90 days',
    value: '90d',
    ms: 90 * 24 * 60 * 60 * 1000
  }
]

const HOUR_MS = 60 * 60 * 1000

type BucketsMap = Record<ServiceStatCounterType, ServiceStatsBucket[]>

interface StatCard {
  label: string
  value: string
  icon: LucideIcon
  counterType: ServiceStatCounterType
}

interface Props {
  stats: ServiceStats
  initialBuckets: BucketsMap
}

/**
 * Fill sparse bucket data with zeros for missing hours.
 * This ensures sparklines show the full time window accurately.
 */
const normalizeBuckets = (
  buckets: ServiceStatsBucket[],
  rangeMs: number
): ServiceStatsBucket[] => {
  const endTime = Date.now()
  const startTime = endTime - rangeMs

  // For very long ranges, downsample to avoid thousands of points
  const totalHours = Math.ceil(rangeMs / HOUR_MS)
  const step = totalHours > 720 ? Math.ceil(totalHours / 360) : 1
  const stepMs = step * HOUR_MS

  // Align to epoch-zero multiples of stepMs so bucketing and rendering
  // use the same grid. Without this, the two grids differ by
  // startTime % stepMs and bucketMap lookups always miss.
  const alignedStart = Math.floor(startTime / stepMs) * stepMs

  const bucketMap = new Map<number, number>()
  for (const b of buckets) {
    const key = Math.floor(b.bucketHour / stepMs) * stepMs
    bucketMap.set(key, (bucketMap.get(key) ?? 0) + b.value)
  }

  const result: ServiceStatsBucket[] = []
  for (let t = alignedStart; t <= endTime; t += stepMs) {
    result.push({ bucketHour: t, value: bucketMap.get(t) ?? 0 })
  }
  return result
}

const calcTrend = (buckets: ServiceStatsBucket[]): number | undefined => {
  if (buckets.length < 2) return undefined
  const midPoint = Math.ceil(buckets.length / 2)
  const firstSlice = buckets.slice(0, midPoint)
  const secondSlice = buckets.slice(midPoint)
  const firstAvg =
    firstSlice.reduce((s, b) => s + b.value, 0) / firstSlice.length
  const secondAvg =
    secondSlice.reduce((s, b) => s + b.value, 0) / secondSlice.length
  if (firstAvg === 0) return secondAvg > 0 ? 100 : 0
  return Math.round(((secondAvg - firstAvg) / firstAvg) * 100)
}

export const StatsOverview: FC<Props> = ({ stats, initialBuckets }) => {
  const [range, setRange] = useState<Range>('7d')
  const [buckets, setBuckets] = useState<BucketsMap>(initialBuckets)
  const [isPending, startTransition] = useTransition()
  const [selectedCounter, setSelectedCounter] =
    useState<ServiceStatCounterType>('statuses')

  const rangeMs = RANGES.find((r) => r.value === range)!.ms

  const [pendingRange, setPendingRange] = useState<Range | null>(null)
  // The range whose read failed; the previous range stays on screen.
  const [failedRange, setFailedRange] = useState<Range | null>(null)

  const handleRangeChange = (newRange: Range) => {
    // Selecting while a range loads is ignored rather than the options being
    // disabled, so a keyboard user keeps focus on the control.
    if (isPending || newRange === range) return
    setPendingRange(newRange)
    setFailedRange(null)
    const ms = RANGES.find((r) => r.value === newRange)!.ms
    const endTime = Date.now()
    const startTime = endTime - ms
    startTransition(async () => {
      try {
        const newBuckets = await getAllStatsBuckets(startTime, endTime)
        setBuckets(newBuckets)
        setRange(newRange)
      } catch {
        // Keep the previous range on screen and say so, with a way to retry.
        setFailedRange(newRange)
      } finally {
        setPendingRange(null)
      }
    })
  }

  const statCards: StatCard[] = [
    {
      label: 'Accounts',
      value: stats.totalAccounts.toLocaleString(),
      icon: Users,
      counterType: 'accounts'
    },
    {
      label: 'Profiles',
      value: stats.totalActors.toLocaleString(),
      icon: DatabaseIcon,
      counterType: 'actors'
    },
    {
      label: 'Posts',
      value: stats.totalStatuses.toLocaleString(),
      icon: MessageSquare,
      counterType: 'statuses'
    },
    {
      label: 'Media files',
      value: stats.totalMediaFiles.toLocaleString(),
      icon: Image,
      counterType: 'media-files'
    },
    {
      label: 'Media storage',
      value: formatFileSize(stats.totalMediaBytes),
      icon: HardDrive,
      counterType: 'media-bytes'
    },
    {
      label: 'Fitness files',
      value: stats.totalFitnessFiles.toLocaleString(),
      icon: Activity,
      counterType: 'fitness-files'
    },
    {
      label: 'Fitness storage',
      value: formatFileSize(stats.totalFitnessBytes),
      icon: HardDrive,
      counterType: 'fitness-bytes'
    }
  ]
  const countCards = statCards.slice(0, 4)
  const storageCards = statCards.slice(4)

  const normalizedBuckets = useMemo(() => {
    const result: Partial<BucketsMap> = {}
    for (const ct of ALL_COUNTER_TYPES) {
      result[ct] = normalizeBuckets(buckets[ct] ?? [], rangeMs)
    }
    return result as BucketsMap
  }, [buckets, rangeMs])

  const formatValue = useCallback(
    (val: number, type: ServiceStatCounterType) =>
      type.endsWith('-bytes') ? formatFileSize(val) : val.toLocaleString(),
    []
  )

  const bucketSums = useMemo(() => {
    const sums: Partial<Record<ServiceStatCounterType, number>> = {}
    for (const ct of ALL_COUNTER_TYPES) {
      sums[ct] = (buckets[ct] ?? []).reduce((s, b) => s + b.value, 0)
    }
    return sums as Record<ServiceStatCounterType, number>
  }, [buckets])

  const selectedCard = statCards.find((c) => c.counterType === selectedCounter)!
  const selectedBuckets = normalizedBuckets[selectedCounter] ?? []
  const selectedChartData = selectedBuckets.map((b) => b.value)
  const selectedTrend = calcTrend(selectedBuckets)
  const hasActivity = selectedChartData.some((v) => v > 0)

  const rangeSumFormatted = formatValue(
    bucketSums[selectedCounter],
    selectedCounter
  )
  const rangeOption = RANGES.find((r) => r.value === range)!
  const rangeLabel = rangeOption.label

  // The chart's caption and per-point titles: when each point is, and the
  // busiest one.
  const timeZone = useDisplayTimeZone()
  const pointTime = (bucket: ServiceStatsBucket) =>
    formatDateTime(bucket.bucketHour, { timeZone })
  const peak = selectedBuckets.reduce<ServiceStatsBucket | null>(
    (best, bucket) => (!best || bucket.value > best.value ? bucket : best),
    null
  )
  const firstBucket = selectedBuckets[0]
  const lastBucket = selectedBuckets[selectedBuckets.length - 1]
  const chartLabel = peak
    ? `${selectedCard.label} added in the last ${rangeOption.spoken}: ${rangeSumFormatted} in total, peaking at ${formatValue(peak.value, selectedCounter)} on ${pointTime(peak)}.`
    : undefined

  const renderCell = (card: StatCard) => (
    <StatCell
      key={card.counterType}
      label={card.label}
      icon={card.icon}
      value={card.value}
      selected={card.counterType === selectedCounter}
      onSelect={() => setSelectedCounter(card.counterType)}
    />
  )

  return (
    <div className="space-y-6">
      <PageHeader
        title="Dashboard"
        description="Service usage statistics."
        stackActionsOnMobile
        actions={
          <SegmentedControl
            aria-label="Time range"
            size="sm"
            items={RANGES.map((r) => ({
              value: r.value,
              label: r.label
            }))}
            value={pendingRange ?? range}
            onValueChange={(next) => handleRangeChange(next as Range)}
          />
        }
      />

      {failedRange ? (
        <Alert
          title={`We couldn’t load the last ${RANGES.find((r) => r.value === failedRange)!.label}`}
          onRetry={() => handleRangeChange(failedRange)}
        >
          Still showing the last {rangeLabel}. Check your connection and try
          again.
        </Alert>
      ) : null}

      <div
        aria-busy={isPending}
        className={`space-y-6 transition-opacity ${isPending ? 'opacity-60' : 'opacity-100'}`}
      >
        <div
          role="group"
          aria-label="Chart statistic"
          aria-describedby="overview-totals-hint"
          className="space-y-3"
        >
          <p
            id="overview-totals-hint"
            className="text-muted-foreground text-sm"
          >
            All-time totals. Pick one to chart how many were added in the
            period.
          </p>
          <StatStrip columns={4}>{countCards.map(renderCell)}</StatStrip>
          <StatStrip columns={3}>{storageCards.map(renderCell)}</StatStrip>
        </div>

        <Section
          title={selectedCard.label}
          meta={`${rangeSumFormatted} new in the last ${rangeLabel}`}
          actions={
            selectedTrend !== undefined ? (
              <span className="text-muted-foreground text-sm">
                <span
                  className={
                    selectedTrend > 0
                      ? 'text-success-text font-medium'
                      : selectedTrend < 0
                        ? 'text-destructive-text font-medium'
                        : 'text-foreground font-medium'
                  }
                >
                  {selectedTrend > 0 ? '+' : ''}
                  {selectedTrend}%
                </span>{' '}
                vs the first half of the period
              </span>
            ) : null
          }
        >
          <Frame className="p-4">
            {hasActivity && peak && firstBucket && lastBucket ? (
              <figure className="space-y-2">
                <div className="text-primary h-[200px] w-full">
                  <MiniChart
                    data={selectedChartData}
                    height={200}
                    label={chartLabel}
                    pointTitles={selectedBuckets.map(
                      (bucket) =>
                        `${pointTime(bucket)}: ${formatValue(bucket.value, selectedCounter)}`
                    )}
                  />
                </div>
                {/* Hidden from assistive tech: the chart's own name says
                    the same. */}
                <figcaption
                  aria-hidden="true"
                  className="text-muted-foreground flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 font-mono text-xs tabular-nums"
                >
                  <span>{pointTime(firstBucket)}</span>
                  <span>Peak {formatValue(peak.value, selectedCounter)}</span>
                  <span>{pointTime(lastBucket)}</span>
                </figcaption>
              </figure>
            ) : (
              <div className="flex h-[200px] items-center justify-center">
                <span className="text-muted-foreground text-sm">
                  No activity in period
                </span>
              </div>
            )}
          </Frame>
        </Section>
      </div>
    </div>
  )
}
