'use client'

import { GitCompareArrows, Table2, Waves } from 'lucide-react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import {
  type FC,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'

import { getFitnessCompareStreams } from '@/lib/client'
import { COMPARE_FILE_COLOURS } from '@/lib/components/fitness/palette'
import { PageHeader } from '@/lib/components/page-header'
import { Alert } from '@/lib/components/surface/Alert'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { Section } from '@/lib/components/surface/Section'
import { SegmentedControl } from '@/lib/components/surface/SegmentedControl'
import { SkeletonBar } from '@/lib/components/surface/Skeleton'
import { Button } from '@/lib/components/ui/button'
import { Select } from '@/lib/components/ui/select'
import {
  COMPARE_FILE_LETTERS,
  COMPARE_METRICS,
  COMPARE_METRIC_LABELS,
  type CompareAxis,
  type CompareMetric,
  DEFAULT_COMPARE_METRICS,
  type FitnessCompareStreams,
  MAX_COMPARE_FILES,
  buildCompareTimeline,
  clampOffset,
  estimateSyncOffset,
  getAvailableAxes,
  getDefaultAxis,
  getReferenceStart,
  getSharedLapCount,
  hasMetric,
  isSameSession,
  parseCompareAxis,
  parseCompareFileIds,
  parseCompareOffsets,
  summariseStreams
} from '@/lib/fitness/compareStreams'
import type { ComparePageData } from '@/lib/services/fitness-files/compareFiles'
import { cn } from '@/lib/utils'

import { AddActivityDialog } from './AddActivityDialog'
import { CompareFiles } from './CompareFiles'
import {
  type CompareChartFile,
  CompareStreamsChart
} from './CompareStreamsChart'
import {
  CompareLaps,
  ComparePowerCurve,
  CompareStatsTable,
  CompareZones,
  FileTile
} from './CompareSummary'
import { formatMetricValue, formatOffset } from './compareFormat'

const AXIS_LABELS: Record<CompareAxis, string> = {
  clock: 'Synced clock',
  start: 'From start',
  distance: 'Distance',
  lap: 'From lap'
}

const AXIS_META: Record<CompareAxis, string> = {
  clock: 'same session, lined up by clock',
  start: 'from each start, pauses cut short',
  distance: 'by distance',
  lap: 'from the start of a lap'
}

const LABEL_CLASS =
  'font-mono text-xs uppercase tracking-[0.03em] text-muted-foreground'

type StreamState = {
  data: FitnessCompareStreams | null
  error: boolean
}

/**
 * Loads each file's streams once and keeps them while files come and go, so
 * adding a third file does not reload the first two.
 */
const useCompareStreams = (ids: string[]) => {
  const [byId, setById] = useState<Record<string, StreamState>>({})
  const [attempt, setAttempt] = useState(0)
  const requested = useRef(new Set<string>())
  const key = ids.join(',')

  useEffect(() => {
    for (const id of key ? key.split(',') : []) {
      if (requested.current.has(id)) continue
      requested.current.add(id)
      getFitnessCompareStreams(id).then(
        (data) =>
          setById((latest) => ({ ...latest, [id]: { data, error: false } })),
        () =>
          setById((latest) => ({
            ...latest,
            [id]: { data: null, error: true }
          }))
      )
    }
  }, [key, attempt])

  const retry = useCallback((id: string) => {
    requested.current.delete(id)
    setById((current) => {
      const next = { ...current }
      delete next[id]
      return next
    })
    setAttempt((current) => current + 1)
  }, [])

  return { byId, retry }
}

interface Props extends ComparePageData {
  query: string
}

export const CompareView: FC<Props> = ({
  files,
  unavailableCount,
  candidates,
  trainingZones,
  query
}) => {
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const ids = useMemo(() => files.map((file) => file.id), [files])
  const { byId, retry } = useCompareStreams(ids)

  const patchedUrl = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(searchParams.toString())
    for (const [name, value] of Object.entries(patch)) {
      if (value === null || value === '') next.delete(name)
      else next.set(name, value)
    }
    const search = next.toString()
    return search ? `${pathname}?${search}` : pathname
  }
  // `files` and `q` are read on the server, so they go through the router;
  // the rest only shapes the chart, so it changes the URL in place.
  const navigate = (patch: Record<string, string | null>) =>
    router.replace(patchedUrl(patch), { scroll: false })
  const setViewParams = (patch: Record<string, string | null>) =>
    window.history.replaceState(null, '', patchedUrl(patch))

  const chartFiles: CompareChartFile[] = files.map((_, index) => ({
    letter: COMPARE_FILE_LETTERS[index],
    colour: COMPARE_FILE_COLOURS[index]
  }))
  const baselineParam = searchParams.get('base')
  const baselineIndex = Math.max(
    0,
    baselineParam ? ids.indexOf(baselineParam) : 0
  )
  // `offset` lines up with the ids in `?files=`, which may still list files
  // the server left out (deleted, processing, someone else's): each kept file
  // takes the offset at its own place there. The next change writes both back
  // for the kept files only.
  const offsetParam = searchParams.get('offset')
  const filesParam = searchParams.get('files')
  const offsets = useMemo(() => {
    const requestedIds = parseCompareFileIds(filesParam)
    const requestedOffsets = parseCompareOffsets(
      offsetParam,
      requestedIds.length
    )
    return ids.map((id) => {
      const at = requestedIds.indexOf(id)
      return at >= 0 ? (requestedOffsets[at] ?? 0) : 0
    })
  }, [offsetParam, filesParam, ids])
  const lapNumber = Math.max(
    1,
    Number.parseInt(searchParams.get('lap') ?? '1', 10) || 1
  )

  const loaded = useMemo(() => {
    const list = ids.map((id) => byId[id]?.data ?? null)
    return list.every(Boolean) ? (list as FitnessCompareStreams[]) : null
  }, [ids, byId])
  const loadingIds = new Set(
    files
      .filter((file) => !byId[file.id]?.data && !byId[file.id]?.error)
      .map((file) => file.id)
  )
  const failed = files
    .map((file, index) => ({ file, index }))
    .filter(({ file }) => byId[file.id]?.error)

  const availableAxes = loaded ? getAvailableAxes(loaded) : []
  const axisParam = parseCompareAxis(searchParams.get('axis'))
  const axis: CompareAxis =
    axisParam && availableAxes.includes(axisParam)
      ? axisParam
      : loaded
        ? getDefaultAxis(loaded)
        : 'start'
  const sameSession = loaded ? isSameSession(loaded) : false

  const availableMetrics = loaded
    ? COMPARE_METRICS.filter((metric) =>
        loaded.some((item) => hasMetric(item, metric))
      )
    : []
  const [chosenMetrics, setChosenMetrics] = useState<CompareMetric[] | null>(
    null
  )
  const defaultMetrics = DEFAULT_COMPARE_METRICS.filter((metric) =>
    availableMetrics.includes(metric)
  )
  const metrics = (
    chosenMetrics ??
    (defaultMetrics.length > 0 ? defaultMetrics : availableMetrics.slice(0, 2))
  ).filter((metric) => availableMetrics.includes(metric))
  const canShowDifference = Boolean(
    loaded &&
    loaded.length > 1 &&
    hasMetric(loaded[baselineIndex], 'power') &&
    loaded.some(
      (item, index) => index !== baselineIndex && hasMetric(item, 'power')
    )
  )
  const [differenceChoice, setDifferenceChoice] = useState<boolean | null>(null)
  const showDifference = canShowDifference && (differenceChoice ?? sameSession)

  const maxLaps = loaded ? getSharedLapCount(loaded) : 0
  const lapIndex = Math.min(lapNumber, Math.max(1, maxLaps)) - 1
  const isTimeAxis = axis !== 'distance'

  const timeline = useMemo(
    () =>
      loaded
        ? buildCompareTimeline(loaded, {
            axis,
            offsets,
            lapIndex
          })
        : null,
    [loaded, axis, offsets, lapIndex]
  )
  const summaries = useMemo(
    () => (loaded ? loaded.map(summariseStreams) : null),
    [loaded]
  )
  const rowSummaries = useMemo(() => {
    if (!summaries) return undefined
    const describe = (
      metric: CompareMetric,
      pick: (index: number) => number | null
    ) => {
      const parts = summaries
        .map((_, index) => {
          const value = pick(index)
          return value === null
            ? null
            : `${COMPARE_FILE_LETTERS[index]} ${formatMetricValue(metric, value)}`
        })
        .filter(Boolean)
      return parts.length > 0 ? `avg ${parts.join(' · ')}` : undefined
    }
    return {
      power: describe('power', (index) => summaries[index].avgPower),
      heartRate: describe('heartRate', (index) =>
        summaries[index].avgHeartRate),
      cadence: describe('cadence', (index) => summaries[index].avgCadence),
      speed: describe('speed', (index) => summaries[index].avgSpeed)
    }
  }, [summaries])

  // The ids just sent to the router, until the server's new list arrives, so
  // a second Add or a Remove before then builds on the first instead of
  // replacing it. Any new list from the server settles it.
  const [pendingIds, setPendingIds] = useState<string[] | null>(null)
  const [settledIds, setSettledIds] = useState(ids)
  if (settledIds !== ids) {
    setSettledIds(ids)
    setPendingIds(null)
  }
  const selectedIds = pendingIds ?? ids
  const [addOpen, setAddOpen] = useState(false)

  const setFiles = (
    nextIds: string[],
    extra: Record<string, string | null> = {}
  ) => {
    setPendingIds(nextIds)
    navigate({
      files: nextIds.length > 0 ? nextIds.join(',') : null,
      ...extra
    })
  }

  const addFile = (id: string) => {
    if (selectedIds.includes(id) || selectedIds.length >= MAX_COMPARE_FILES) {
      return
    }
    const nextOffsets = selectedIds.map((_, index) => offsets[index] ?? 0)
    nextOffsets.push(0)
    setFiles([...selectedIds, id], {
      offset: nextOffsets.some(Boolean) ? nextOffsets.join(',') : null
    })
  }
  const removeFile = (id: string) => {
    const index = selectedIds.indexOf(id)
    const nextOffsets = selectedIds
      .map((_, i) => offsets[i] ?? 0)
      .filter((_, i) => i !== index)
    setFiles(
      selectedIds.filter((item) => item !== id),
      {
        offset: nextOffsets.some(Boolean) ? nextOffsets.join(',') : null,
        base: baselineParam === id ? null : baselineParam
      }
    )
  }
  // `files` is written back with the offsets so both list the kept files only
  // (see `offsets` above); the ids are unchanged, so nothing is refetched.
  const setOffsets = (next: number[]) =>
    setViewParams({
      files: ids.length > 0 ? ids.join(',') : null,
      offset: next.some(Boolean) ? next.map(clampOffset).join(',') : null
    })
  const nudge = (index: number, by: number) => {
    const next = [...offsets]
    next[index] = clampOffset((next[index] ?? 0) + by)
    setOffsets(next)
  }
  const autoSync = () => {
    if (!loaded) return
    const base = loaded[baselineIndex]
    const next = loaded.map((item, index) => {
      if (index === baselineIndex) return 0
      const found = estimateSyncOffset(base, item, {
        axis,
        referenceStart: getReferenceStart(loaded),
        lapIndex
      })
      return found ?? offsets[index] ?? 0
    })
    // Offsets are relative to the baseline, which itself stays put.
    setOffsets(next)
  }

  const toggleMetric = (metric: CompareMetric) => {
    const next = metrics.includes(metric)
      ? metrics.filter((item) => item !== metric)
      : COMPARE_METRICS.filter(
          (item) => item === metric || metrics.includes(item)
        )
    setChosenMetrics(next)
  }

  const addButton = (
    <AddActivityDialog
      candidates={candidates}
      selectedIds={selectedIds}
      open={addOpen}
      onOpenChange={setAddOpen}
      query={query}
      onSearch={(next) => navigate({ q: next || null })}
      onAdd={addFile}
      variant={files.length === 0 ? 'default' : 'outline'}
    />
  )

  return (
    <div className="space-y-6">
      <PageHeader
        title="Compare"
        description="Line up power, heart rate and other streams from up to four recordings, with or without a map."
        actions={files.length > 0 ? addButton : undefined}
      />

      {unavailableCount > 0 ? (
        <Alert
          tone="info"
          live={false}
          title={
            unavailableCount === 1
              ? '1 activity is not available'
              : `${unavailableCount} activities are not available`
          }
        >
          It was deleted, it is still processing, or it is not one of yours.
        </Alert>
      ) : null}

      {files.length === 0 ? (
        <EmptyState
          icon={GitCompareArrows}
          title="Pick activities to compare"
          titleAs="h2"
          action={addButton}
        >
          Add two to four: the same ride from two devices, such as a trainer and
          a virtual-ride app, or rides from different days.
        </EmptyState>
      ) : (
        <>
          {failed.map(({ file, index }) => (
            <Alert
              key={file.id}
              title={`Couldn't load ${chartFiles[index].letter}'s streams`}
              onRetry={() => retry(file.id)}
            >
              {file.title}
            </Alert>
          ))}

          <CompareFiles
            files={files}
            chartFiles={chartFiles}
            baselineIndex={baselineIndex}
            loadingIds={loadingIds}
            onMakeBaseline={(id) =>
              setViewParams({ base: id === ids[0] ? null : id })
            }
            onRemove={removeFile}
          />

          {!loaded || !timeline || !summaries ? (
            failed.length === 0 ? (
              <div role="status" className="space-y-3">
                <span className="sr-only">Loading streams</span>
                <SkeletonBar className="h-20 w-full rounded-lg" />
                <SkeletonBar className="h-72 w-full rounded-lg" />
              </div>
            ) : null
          ) : (
            <>
              <Section title="Streams" icon={Waves} meta={AXIS_META[axis]}>
                <div className="space-y-3">
                  <div className="space-y-3 rounded-lg border bg-muted/40 p-4">
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                      <span className={LABEL_CLASS} id="compare-axis-label">
                        X axis
                      </span>
                      <SegmentedControl
                        size="sm"
                        aria-labelledby="compare-axis-label"
                        items={availableAxes.map((value) => ({
                          value,
                          label: AXIS_LABELS[value]
                        }))}
                        value={axis}
                        onValueChange={(value) =>
                          setViewParams({
                            axis:
                              value === getDefaultAxis(loaded) ? null : value
                          })
                        }
                      />
                      {axis === 'lap' ? (
                        <Select
                          aria-label="Lap to line up"
                          className="w-auto"
                          value={String(lapIndex + 1)}
                          onChange={(event) =>
                            setViewParams({
                              lap:
                                event.target.value === '1'
                                  ? null
                                  : event.target.value
                            })
                          }
                        >
                          {Array.from({ length: maxLaps }, (_, index) => (
                            <option key={index} value={index + 1}>
                              Lap {index + 1}
                            </option>
                          ))}
                        </Select>
                      ) : null}
                    </div>
                    {isTimeAxis && files.length > 1 ? (
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                        <span className={LABEL_CLASS}>Offset</span>
                        {files.map((file, index) =>
                          index === baselineIndex ? null : (
                            <span
                              key={file.id}
                              className="inline-flex items-center gap-1.5"
                              role="group"
                              aria-label={`${chartFiles[index].letter} offset`}
                            >
                              <FileTile file={chartFiles[index]} />
                              <Button
                                type="button"
                                variant="outline"
                                size="icon-sm"
                                aria-label={`Move ${chartFiles[index].letter} 1 second earlier`}
                                onClick={() => nudge(index, -1)}
                              >
                                <span aria-hidden="true">−</span>
                              </Button>
                              <output className="w-14 text-center font-mono text-sm tabular-nums">
                                {formatOffset(offsets[index] ?? 0)}
                              </output>
                              <Button
                                type="button"
                                variant="outline"
                                size="icon-sm"
                                aria-label={`Move ${chartFiles[index].letter} 1 second later`}
                                onClick={() => nudge(index, 1)}
                              >
                                <span aria-hidden="true">+</span>
                              </Button>
                            </span>
                          )
                        )}
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={autoSync}
                        >
                          Auto-sync
                        </Button>
                        {offsets.some(Boolean) ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => setOffsets([])}
                          >
                            Reset
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                    <div
                      className="flex flex-wrap items-center gap-2"
                      role="group"
                      aria-label="Streams to show"
                    >
                      {availableMetrics.map((metric) => {
                        const count = loaded.filter((item) =>
                          hasMetric(item, metric)
                        ).length
                        const pressed = metrics.includes(metric)
                        return (
                          <Button
                            key={metric}
                            type="button"
                            variant="outline"
                            size="sm"
                            aria-pressed={pressed}
                            className={cn(
                              'font-mono',
                              !pressed && 'text-muted-foreground opacity-70'
                            )}
                            onClick={() => toggleMetric(metric)}
                          >
                            {COMPARE_METRIC_LABELS[metric]}
                            {loaded.length > 1 ? (
                              <span className="text-muted-foreground">
                                {count}/{loaded.length}
                              </span>
                            ) : null}
                          </Button>
                        )
                      })}
                      {canShowDifference ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          aria-pressed={showDifference}
                          className={cn(
                            'font-mono',
                            !showDifference &&
                              'text-muted-foreground opacity-70'
                          )}
                          onClick={() => setDifferenceChoice(!showDifference)}
                        >
                          Power difference
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  <CompareStreamsChart
                    timeline={timeline}
                    files={chartFiles}
                    baselineIndex={baselineIndex}
                    metrics={metrics}
                    showPowerDifference={showDifference}
                    rowSummaries={rowSummaries}
                  />
                </div>
              </Section>

              <Section
                title="Summary"
                icon={Table2}
                meta={
                  files.length > 1
                    ? `against baseline ${chartFiles[baselineIndex].letter}`
                    : undefined
                }
              >
                <CompareStatsTable
                  files={chartFiles}
                  summaries={summaries}
                  baselineIndex={baselineIndex}
                />
              </Section>

              <ComparePowerCurve files={chartFiles} streams={loaded} />
              <CompareZones
                files={chartFiles}
                streams={loaded}
                trainingZones={trainingZones}
              />
              <CompareLaps files={chartFiles} streams={loaded} />
            </>
          )}
        </>
      )}
    </div>
  )
}
