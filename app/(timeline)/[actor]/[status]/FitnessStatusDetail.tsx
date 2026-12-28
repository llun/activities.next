'use client'

import {
  Activity,
  Clock,
  Flame,
  Gauge,
  GitCompareArrows,
  HeartPulse,
  Mountain,
  Route,
  Trophy,
  Zap
} from 'lucide-react'
import Link from 'next/link'
import {
  FC,
  RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'

import type { StatusFitnessFileItem } from '@/lib/client'
import type { InitialRouteData } from '@/lib/client/fitnessRoutes'
import type { ActivityPhotoPinView } from '@/lib/components/fitness/activityPhotoPin'
import {
  FITNESS_RETRY_COPY,
  RetryFitnessButton
} from '@/lib/components/posts/retry-fitness-button'
import { useThreadContextPager } from '@/lib/components/posts/useThreadContextPager'
import { Alert } from '@/lib/components/surface/Alert'
import { Frame } from '@/lib/components/surface/Frame'
import { Section } from '@/lib/components/surface/Section'
import { SkeletonBar } from '@/lib/components/surface/Skeleton'
import { Button } from '@/lib/components/ui/button'
import { getCompareRecordingsHref } from '@/lib/fitness/compareStreams'
import type { RidePhotoPin } from '@/lib/fitness/photoPins'
import { isPlaceablePhoto } from '@/lib/fitness/photoPlacement'
import {
  type TrainingZoneSettings,
  getHeartRateZones,
  getPowerZones
} from '@/lib/fitness/trainingZones'
import type { ActorProfile } from '@/lib/types/domain/actor'
import type { Attachment } from '@/lib/types/domain/attachment'
import type { Status, StatusNote } from '@/lib/types/domain/status'
import { cn } from '@/lib/utils'
import { getFitnessPaceOrSpeed, getFitnessPaceUnit } from '@/lib/utils/fitness'
import { type PublicMapProvider } from '@/lib/utils/mapProvider'
import { scrollBehavior } from '@/lib/utils/scrollBehavior'

import {
  ANALYSIS_LAP_BOX_WIDTH_CLASS,
  ANALYSIS_PLOT_HEIGHT_CLASS,
  ActivityAnalysisChart,
  type ActivityAnalysisChartProps
} from './ActivityAnalysisChart'
import { ActivityBestEfforts } from './ActivityBestEfforts'
import {
  HiddenRouteMap,
  useActivityContentWarnings
} from './ActivityContentWarning'
import {
  ActivityDistributionRow,
  distributionGridClass
} from './ActivityDistributionRow'
import {
  ActivityMapPanel,
  type ActivityMapPanelProps
} from './ActivityMapPanel'
import {
  ActivityOverviewSection,
  type OverviewGroup
} from './ActivityOverviewSection'
import {
  ActivityPostFrame,
  type ActivityTile,
  getRouteMapAttachmentIndex
} from './ActivityPostFrame'
import {
  ActivityProcessingState,
  isActivityReady
} from './ActivityProcessingState'
import { ActivitySplitsTables } from './ActivitySplitsTables'
import {
  type AnalysisGraphKey,
  GraphDisplayCard,
  type GraphDisplayMode
} from './FitnessAnalysisCharts'
import { RidePhotoPlacesPanel } from './RidePhotoPlacesPanel'
import {
  type AnalysisSeries,
  deriveActivityAnalysis,
  findPointAtElapsed
} from './activityAnalysis'
import { getActivityLabel } from './activityLabels'
import { average, formatLapPattern } from './fitnessActivityMetrics'
import { formatDuration, getSeriesMinMax } from './fitnessChartData'
import {
  type ScrubStore,
  createScrubStore,
  useScrubPosition
} from './scrubStore'
import {
  ROUTE_DATA_UNAVAILABLE_MESSAGE,
  ROUTE_FAILURE_TITLE,
  useActivityRouteData
} from './useActivityRouteData'
import { useAddRecording } from './useAddRecording'
import { useFitnessGearAssignment } from './useFitnessGearAssignment'
import { useMakePrimaryRecording } from './useMakePrimaryRecording'
import { useStatusFitnessFiles } from './useStatusFitnessFiles'

interface Props {
  host: string
  /** Which map backend renders the activity route map. */
  mapProvider: PublicMapProvider
  currentTime: number
  currentActor?: ActorProfile | null
  status: StatusNote
  replies?: Status[]
  ancestors?: Status[]
  hasMoreAncestors?: boolean
  hasMoreDescendants?: boolean
  isMediaUploadEnabled?: boolean
  initialFitnessFiles?: StatusFitnessFileItem[]
  /** The status's own page, for the owner's Compare links. */
  statusPath?: string | null
  /** Owner only: per fitness file, the power durations that are all-time bests. */
  personalRecordDurations?: Record<string, number[]>
  /** The first recording's route data, read from the cache with the page. */
  initialRouteData?: InitialRouteData | null
  /** The post's photos the viewer may see on the map, by attachment. */
  photoPins?: RidePhotoPin[]
  /**
   * The status author's own zone inputs (their general fitness settings), or
   * null when they set none or are not on this server.
   */
  trainingZones?: TrainingZoneSettings | null
  onShowAttachment: (allMedias: Attachment[], selectedIndex: number) => void
}

/**
 * The series a chart starts with. Speed and grade start off when the file has
 * power (power tells the effort, elevation the terrain); without power only
 * grade starts off, since elevation already draws the terrain.
 */
export const isGraphShownByDefault = (
  key: AnalysisGraphKey,
  hasPower: boolean
): boolean => (hasPower ? key !== 'speed' && key !== 'grade' : key !== 'grade')

const EMPTY_REPLIES: Status[] = []
const NO_PHOTO_PINS: RidePhotoPin[] = []

// The two views that follow the scrubbed instant. Each subscribes to the
// store itself, so a hover re-renders the chart and the map and nothing else.
const ScrubbedMapPanel: FC<
  Omit<ActivityMapPanelProps, 'highlightedElapsedSeconds'> & {
    scrubStore: ScrubStore
  }
> = ({ scrubStore, ...props }) => (
  <ActivityMapPanel
    {...props}
    highlightedElapsedSeconds={useScrubPosition(scrubStore)}
  />
)

const ScrubbedAnalysisChart: FC<
  Omit<
    ActivityAnalysisChartProps,
    'highlightedElapsedSeconds' | 'onHighlightElapsedSeconds'
  > & { scrubStore: ScrubStore }
> = ({ scrubStore, ...props }) => (
  <ActivityAnalysisChart
    {...props}
    highlightedElapsedSeconds={useScrubPosition(scrubStore)}
    onHighlightElapsedSeconds={scrubStore.set}
  />
)
const MAP_ASPECT_CLASS = 'aspect-video @min-[820px]:aspect-[4/3]'
const EMPTY_TILES: ActivityTile[] = []

/** Whether focus was dropped (it fell to <body>) rather than moved on. */
const isFocusDropped = () =>
  !document.activeElement || document.activeElement === document.body

const ActivityAnalysisLoadingState: FC<{
  series: Array<{ key: string; label: string; widthClass: string }>
  hasLikelyLaps: boolean
  hasMap: boolean
  /**
   * After the route-failure alert's Retry: that button is gone, so focus
   * waits here, on the region that says the analysis is loading.
   */
  takeFocus?: boolean
  /**
   * Set, as the region goes, to whether it still held focus, so what replaces
   * it takes focus only from the region and never from a reader who clicked
   * somewhere else while it loaded.
   */
  heldFocusRef?: RefObject<boolean>
}> = ({ series, hasLikelyLaps, hasMap, takeFocus, heldFocusRef }) => {
  const rootRef = useRef<HTMLDivElement>(null)
  // Read once: only the mount follows the Retry that unmounted the alert.
  const [focusOnMount] = useState(takeFocus)
  useEffect(() => {
    if (focusOnMount && isFocusDropped()) rootRef.current?.focus()
  }, [focusOnMount])
  // A layout cleanup runs before React removes the node, while focus is
  // still where it was.
  useLayoutEffect(() => {
    const root = rootRef.current
    return () => {
      if (heldFocusRef) {
        heldFocusRef.current = Boolean(root?.contains(document.activeElement))
      }
    }
  }, [heldFocusRef])
  const skeletonTree = (
    <>
      <div data-testid="analysis-controls-skeleton">
        <Frame className="space-y-2.5 bg-card px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SkeletonBar className="h-3 w-24" />
            <div className="flex gap-1">
              <SkeletonBar className="h-[30px] w-20 rounded-md" />
              <SkeletonBar className="h-[30px] w-20 rounded-md" />
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {series.map(({ key, label, widthClass }) => (
              <div
                key={key}
                aria-hidden="true"
                data-testid="analysis-series-chip-placeholder"
                data-series={key}
                data-series-label={label}
                className="flex items-center gap-2 rounded-sm border bg-background px-3 py-1"
              >
                <span className="size-2 shrink-0 rounded-full bg-muted" />
                <SkeletonBar className={`h-5 ${widthClass}`} />
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
            <SkeletonBar
              className={
                hasMap
                  ? 'h-8 w-full @min-[520px]:h-4 @min-[520px]:w-96'
                  : 'h-4 w-48'
              }
            />
          </div>
        </Frame>
      </div>
      <div>
        <Frame className="overflow-hidden">
          {hasLikelyLaps ? (
            <div
              data-testid="analysis-laps-skeleton"
              className="relative border-b bg-muted/40"
            >
              <div className="no-scrollbar flex gap-1 overflow-hidden px-4 py-2">
                {Array.from({ length: 3 }, (_, index) => (
                  <SkeletonBar
                    key={index}
                    className={cn(
                      'h-10 rounded-md',
                      ANALYSIS_LAP_BOX_WIDTH_CLASS
                    )}
                  />
                ))}
              </div>
            </div>
          ) : null}
          <div className="space-y-2 px-4 pb-2.5 pt-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <SkeletonBar className="h-5 w-20" />
            </div>
            <div
              data-testid="analysis-plot-skeleton"
              className={cn('relative w-full', ANALYSIS_PLOT_HEIGHT_CLASS)}
            >
              <SkeletonBar className="h-full w-full rounded-md" />
            </div>
            <SkeletonBar className="h-4 w-full rounded-md" />
          </div>
        </Frame>
      </div>
    </>
  )

  return (
    <div
      ref={rootRef}
      role="status"
      tabIndex={-1}
      className="relative outline-none"
    >
      <span className="sr-only">Loading activity analysis</span>
      <div className="space-y-3">{skeletonTree}</div>
    </div>
  )
}

/**
 * The one place a route-data failure shows, at the top of the sections: the
 * map keeps its image and the sections that need the route are left out, so
 * nothing else says it again. It appears after the page has loaded (the load
 * runs in the browser, and has already been retried once on its own), so it
 * announces itself. After a Retry that fails again, focus goes to the new
 * Retry.
 */
const RouteFailureAlert: FC<{
  message: string
  /** Left out when another try would get the same answer. */
  onRetry?: () => void
  takeFocus: boolean
  heldFocusRef: RefObject<boolean>
}> = ({ message, onRetry, takeFocus, heldFocusRef }) => {
  const rootRef = useRef<HTMLDivElement>(null)
  // Read once: a failed Retry mounts a new alert.
  const [focusOnMount] = useState(takeFocus)
  useEffect(() => {
    if (!focusOnMount || !heldFocusRef.current || !isFocusDropped()) return
    heldFocusRef.current = false
    // Its Retry, or the alert itself when it has none.
    const retry = rootRef.current?.querySelector<HTMLElement>('button')
    const alert = rootRef.current?.querySelector<HTMLElement>(
      '[data-slot="alert"]'
    )
    if (retry) {
      retry.focus()
    } else if (alert) {
      alert.tabIndex = -1
      alert.focus()
    }
  }, [focusOnMount, heldFocusRef])
  return (
    <div ref={rootRef}>
      <Alert tone="warning" title={ROUTE_FAILURE_TITLE} onRetry={onRetry}>
        {message}
      </Alert>
    </div>
  )
}

const formatKm = (meters: number) => {
  const km = meters / 1000
  return km >= 10 ? km.toFixed(1) : km.toFixed(2)
}

/**
 * A fitness post's own page: the post (with its photos and headline figures),
 * then directly under it the route and figures, the analysis charts, best
 * efforts, the zone and power charts, and the laps and climbs, and the thread
 * (follow-ups and replies) after them. Every section below the
 * post reads the recording's route data and is left out when the file has
 * nothing for it.
 */
export const FitnessStatusDetail: FC<Props> = ({
  host,
  mapProvider,
  currentTime,
  currentActor,
  status,
  replies = EMPTY_REPLIES,
  ancestors = EMPTY_REPLIES,
  hasMoreAncestors = false,
  hasMoreDescendants = false,
  isMediaUploadEnabled,
  initialFitnessFiles,
  personalRecordDurations,
  initialRouteData,
  photoPins = NO_PHOTO_PINS,
  statusPath,
  trainingZones = null,
  onShowAttachment
}) => {
  // The activity's conversation, with "Load earlier posts" above it and "Load
  // more replies" past the replies the page loaded.
  const initialThread = useMemo(
    () => ({
      ancestors,
      descendants: replies,
      hasMoreAncestors,
      hasMoreDescendants
    }),
    [ancestors, replies, hasMoreAncestors, hasMoreDescendants]
  )
  const getThreadScrollAnchor = useCallback(
    () => document.querySelector<HTMLElement>('[data-activity-post]'),
    []
  )
  const thread = useThreadContextPager({
    statusId: status.id,
    initial: initialThread,
    getScrollAnchor: getThreadScrollAnchor,
    signedIn: Boolean(currentActor)
  })
  const isOwner =
    Boolean(status.isLocalActor) && currentActor?.id === status.actorId
  const files = useStatusFitnessFiles(status, initialFitnessFiles)
  // The post's warnings: the frame shows them, the route map waits on them.
  const contentWarnings = useActivityContentWarnings(status)
  // After Show map: the button that held focus is gone, so focus goes to the
  // map it showed rather than falling to the page.
  const mapRegionRef = useRef<HTMLDivElement>(null)
  const focusMapOnShowRef = useRef(false)
  const isMapCovered = contentWarnings.mapCover !== null
  useEffect(() => {
    if (isMapCovered || !focusMapOnShowRef.current) return
    focusMapOnShowRef.current = false
    if (!isFocusDropped()) return
    // The map's own control (Open enlarged route map) when it has one.
    const region = mapRegionRef.current
    ;(region?.querySelector<HTMLElement>('button, a[href]') ?? region)?.focus()
  }, [isMapCovered])
  const { fitness, fitnessFiles, setFitnessFiles, setSelectedFitnessFileId } =
    files
  const gear = useFitnessGearAssignment({ isOwner, fitness, setFitnessFiles })
  const primary = useMakePrimaryRecording({
    fitnessFiles,
    setFitnessFiles,
    setSelectedFitnessFileId
  })
  const addRecording = useAddRecording({
    statusId: status.id,
    setFitnessFiles
  })
  // Until the primary file has finished processing there is no route, figures
  // or charts to show: the page shows `ActivityProcessingState` in their place
  // and fetches nothing. It fills in place once a refresh brings the finished
  // status.
  const isReady = isActivityReady(status)
  // A page that opened before the file was ready says how the wait ended: the
  // panel that held focus and its stage line are gone by then. The region is
  // mounted from the start, so the change is announced. A page that opened on
  // a failure already shows it, and its Retry speaks for itself.
  // Read from the primary file (`status.fitness`), as `isActivityReady` does.
  const primaryFailed =
    status.fitness?.processingStatus === 'failed' ||
    Boolean(status.fitness?.processingStuck)
  const [openedWhile] = useState<'ready' | 'waiting' | 'failed'>(() =>
    isReady ? 'ready' : primaryFailed ? 'failed' : 'waiting'
  )
  const waitEndedInFailure = openedWhile === 'waiting' && primaryFailed
  const route = useActivityRouteData(
    isReady ? fitness?.id : undefined,
    initialRouteData
  )
  // The status's route image shows the recording the page arrived with, so
  // only that recording's map may be covered by it while it draws.
  const [arrivalFitnessFileId] = useState(fitness?.id)
  // The owner can line up this activity's recordings once it has two.
  const compareHref =
    isOwner && statusPath
      ? getCompareRecordingsHref(statusPath, fitnessFiles, fitness?.id)
      : null
  // While route data loads, the sections that need it hold placeholders. If
  // it fails they are left out, and one alert at the top says so.
  const isRouteLoading = route.isLoading
  // After the route-failure alert's Retry, focus follows it: to the loading
  // region, then to the next Retry if it fails again. Only for that Retry's
  // own load, never one the reader did not start.
  const routeRetried = route.afterRetry
  // A Retry that lands takes away the loading region that held focus. When
  // focus fell to the page body with it, it goes to the first section the
  // route filled in (Analysis, else Overview), so a keyboard or screen reader
  // user is told the charts arrived and carries on from there.
  const retriedData = route.afterRetry ? route.data : null
  const loadingHeldFocusRef = useRef(false)
  useEffect(() => {
    if (!retriedData || !loadingHeldFocusRef.current || !isFocusDropped()) {
      return
    }
    loadingHeldFocusRef.current = false
    const section =
      document.getElementById('analysis') ?? document.getElementById('overview')
    const heading = section?.querySelector<HTMLElement>('h2, h3')
    if (!heading) return
    heading.tabIndex = -1
    heading.focus()
  }, [retriedData])

  const [graphDisplayMode, setGraphDisplayMode] =
    useState<GraphDisplayMode>('combined')
  // Paused time is cut out of the chart by default, as on Strava.
  const [showPauses, setShowPauses] = useState(false)
  // The reader's own choices; a series they have not touched follows
  // `isGraphShownByDefault`, so the default stays right as the recording on
  // screen (and the series it has) changes.
  const [graphChoices, setGraphChoices] = useState<
    Partial<Record<AnalysisGraphKey, boolean>>
  >({})
  const [selectedSplitKey, setSelectedSplitKey] = useState<string | null>(null)
  // The scrubbed instant lives outside React state (see `scrubStore`).
  const [scrubStore] = useState(createScrubStore)
  const chartRef = useRef<HTMLDivElement | null>(null)

  // A lap, a climb or a scrubbed instant belongs to the recording it was
  // picked on.
  useEffect(() => {
    setSelectedSplitKey(null)
    scrubStore.set(null)
  }, [fitness?.id, scrubStore])

  const activityType = fitness?.activityType ?? null
  // The page passes personal zones only to their author; this is the second
  // guard, so another viewer never sees them even if a caller passes them.
  const ownZones = isOwner ? trainingZones : null
  // The owner's photos without a place can be placed on the ride: the panel
  // asks the server which have a time and land on it.
  const hasPlaceablePhotos = status.attachments.some(isPlaceablePhoto)
  const maxHeartRate = ownZones?.maxHeartRate
  const restingHeartRate = ownZones?.restingHeartRate
  const functionalThresholdPower = ownZones?.functionalThresholdPower
  const personalHeartRateZones = useMemo(
    () => getHeartRateZones({ maxHeartRate, restingHeartRate }),
    [maxHeartRate, restingHeartRate]
  )
  const personalPowerZones = useMemo(
    () => getPowerZones({ functionalThresholdPower }),
    [functionalThresholdPower]
  )
  const analysis = useMemo(
    () =>
      route.data
        ? deriveActivityAnalysis({
            data: route.data,
            activityType,
            fallbackDurationSeconds: fitness?.totalDurationSeconds ?? 0,
            movingTimeSeconds: fitness?.movingTimeSeconds ?? null,
            skipPauses: !showPauses,
            heartRateZones: personalHeartRateZones ?? undefined,
            powerZones: personalPowerZones
          })
        : null,
    [
      route.data,
      activityType,
      fitness?.totalDurationSeconds,
      fitness?.movingTimeSeconds,
      showPauses,
      personalHeartRateZones,
      personalPowerZones
    ]
  )

  // A single lap is the whole activity again, so it is no split at all.
  const laps = useMemo(
    () => (analysis && analysis.laps.length >= 2 ? analysis.laps : []),
    [analysis]
  )
  const climbs = useMemo(() => analysis?.climbs ?? [], [analysis])
  const selectedSplit = useMemo(
    () =>
      [...laps, ...climbs].find((split) => split.key === selectedSplitKey) ??
      null,
    [laps, climbs, selectedSplitKey]
  )
  const highlightedRange = useMemo(
    () =>
      selectedSplit
        ? {
            startSeconds: selectedSplit.startSeconds,
            endSeconds: selectedSplit.endSeconds
          }
        : null,
    [selectedSplit]
  )

  const toggleSplit = (key: string) => {
    setSelectedSplitKey((current) => (current === key ? null : key))
  }
  // From a table far below the chart: pick it and bring the chart into view.
  const selectSplitFromTable = (key: string) => {
    const isSelecting = selectedSplitKey !== key
    toggleSplit(key)
    if (isSelecting) {
      chartRef.current?.scrollIntoView?.({
        behavior: scrollBehavior(),
        block: 'center'
      })
    }
  }

  // ---- figures ------------------------------------------------------------

  const distanceMeters = fitness?.totalDistanceMeters ?? 0
  const durationSeconds =
    analysis?.durationSeconds ?? fitness?.totalDurationSeconds ?? 0
  const movingTimeSeconds =
    typeof fitness?.movingTimeSeconds === 'number' &&
    fitness.movingTimeSeconds > 0
      ? fitness.movingTimeSeconds
      : (fitness?.totalDurationSeconds ?? 0)
  const paceOrSpeed = getFitnessPaceOrSpeed({
    distanceMeters: fitness?.totalDistanceMeters ?? undefined,
    durationSeconds: fitness?.totalDurationSeconds ?? undefined,
    movingTimeSeconds: fitness?.movingTimeSeconds ?? undefined,
    activityType: fitness?.activityType ?? undefined
  })
  const paceUnit =
    paceOrSpeed?.label === 'Pace'
      ? getFitnessPaceUnit(fitness?.activityType ?? undefined)
      : null

  const powerSeries = analysis?.powerSeries ?? []
  const avgPower =
    typeof fitness?.avgPower === 'number'
      ? Math.round(fitness.avgPower)
      : powerSeries.length > 0
        ? Math.round(average(powerSeries) as number)
        : null
  const maxPower =
    typeof fitness?.maxPower === 'number'
      ? Math.round(fitness.maxPower)
      : powerSeries.length > 0
        ? Math.round(getSeriesMinMax(powerSeries).maxValue)
        : null
  const normalizedPower = analysis?.normalizedPower ?? null
  // Average power is over the recorded samples, so work is too: running time,
  // not elapsed time, which would count an auto-paused stop as pedalling.
  const workSeconds = analysis?.recordingSeconds ?? movingTimeSeconds
  const totalWorkKj =
    typeof fitness?.totalWorkKj === 'number'
      ? Math.round(fitness.totalWorkKj)
      : avgPower !== null && workSeconds > 0
        ? Math.round((avgPower * workSeconds) / 1000)
        : null
  const heartRateStats =
    analysis?.heartRateStats ??
    (typeof fitness?.avgHeartRate === 'number'
      ? {
          avg: Math.round(fitness.avgHeartRate),
          max: Math.round(fitness.maxHeartRate ?? fitness.avgHeartRate)
        }
      : null)
  const heartRateZones = analysis?.heartRateZones ?? []
  const effortPower = normalizedPower ?? avgPower

  const calories = analysis?.calories ?? null
  const hasSummaryPower =
    typeof fitness?.avgPower === 'number' ||
    typeof fitness?.maxPower === 'number'
  const hasSummaryHeartRate =
    typeof fitness?.avgHeartRate === 'number' ||
    typeof fitness?.maxHeartRate === 'number'
  const hasSummaryElevation =
    (fitness?.elevationSeries?.length ?? 0) > 1 ||
    (fitness?.elevationGainMeters ?? 0) > 0
  const hasStructuredFitnessFormat =
    fitness?.fileType === 'fit' || fitness?.fileType === 'tcx'
  const activityTypeKey = activityType?.toLowerCase() ?? ''
  const isCadenceSport = /ride|cycl|run|bike/.test(activityTypeKey)
  // Summary sensors are the best pre-route signal for optional route-only rows.
  const hasSummarySensors = hasSummaryPower || hasSummaryHeartRate
  const likelyHasCadence =
    hasStructuredFitnessFormat && isCadenceSport && hasSummarySensors
  const likelyHasLaps =
    hasStructuredFitnessFormat && hasSummarySensors && durationSeconds > 0
  // Heart-rate zones; power zones (with an FTP), distribution and curve.
  const expectedDistributionCount =
    (hasSummaryHeartRate ? 1 : 0) +
    (hasSummaryPower ? (personalPowerZones ? 3 : 2) : 0)
  const expectedAnalysisSeries = [
    {
      key: 'elevation',
      label: 'Elevation',
      widthClass: 'w-20',
      available: hasSummaryElevation
    },
    {
      key: 'speed',
      label: 'Speed',
      widthClass: 'w-11',
      available: distanceMeters > 0 && durationSeconds > 0
    },
    {
      key: 'power',
      label: 'Power',
      widthClass: 'w-11',
      available: hasSummaryPower
    },
    {
      key: 'heart-rate',
      label: 'Heart rate',
      widthClass: 'w-22',
      available: hasSummaryHeartRate
    },
    {
      key: 'cadence',
      label: 'Cadence',
      widthClass: 'w-15',
      available: likelyHasCadence
    },
    {
      key: 'grade',
      label: 'Grade',
      widthClass: 'w-11',
      available: hasSummaryElevation && distanceMeters > 0
    }
  ].filter(({ available }) => available)
  const tiles = useMemo<ActivityTile[]>(() => {
    const candidates: Array<ActivityTile | null> = [
      distanceMeters > 0
        ? {
            key: 'distance',
            label: 'Distance',
            icon: Route,
            value: formatKm(distanceMeters),
            unit: 'km'
          }
        : null,
      movingTimeSeconds > 0
        ? {
            key: 'moving-time',
            label: 'Moving time',
            icon: Clock,
            value: formatDuration(movingTimeSeconds),
            unit: 'moving'
          }
        : null,
      // A flat or indoor activity has no climbing to show; its slot goes to
      // the next figure rather than a "0 m gain".
      typeof fitness?.elevationGainMeters === 'number' &&
      Math.round(fitness.elevationGainMeters) > 0
        ? {
            key: 'elevation',
            label: 'Elevation',
            icon: Mountain,
            value: `${Math.max(0, Math.round(fitness.elevationGainMeters))}`,
            unit: 'm gain'
          }
        : null,
      normalizedPower !== null
        ? {
            key: 'power',
            label: 'Weighted power',
            icon: Gauge,
            value: `${normalizedPower}`,
            unit: 'watts'
          }
        : avgPower !== null
          ? {
              key: 'power',
              label: 'Avg power',
              icon: Gauge,
              value: `${avgPower}`,
              unit: 'watts'
            }
          : null,
      paceOrSpeed
        ? {
            key: 'pace',
            label: paceUnit ? 'Avg pace' : 'Avg speed',
            icon: Gauge,
            value: paceUnit
              ? paceOrSpeed.value.slice(0, -paceUnit.length).trimEnd()
              : (paceOrSpeed.speedKmh as number).toFixed(1),
            unit: paceUnit ?? 'km/h',
            accent: true
          }
        : null,
      // Fill-ins for an activity that lacks one of the four above (an indoor
      // ride has no distance, pace or climbing), so the strip still fills.
      heartRateStats
        ? {
            key: 'heart-rate',
            label: 'Avg heart rate',
            icon: HeartPulse,
            value: `${heartRateStats.avg}`,
            unit: 'bpm'
          }
        : null,
      totalWorkKj !== null && totalWorkKj > 0
        ? {
            key: 'work',
            label: 'Work',
            icon: Zap,
            value: `${totalWorkKj}`,
            unit: 'kJ'
          }
        : null,
      typeof calories === 'number' && calories > 0
        ? {
            key: 'calories',
            label: 'Calories',
            icon: Flame,
            value: `${Math.round(calories)}`,
            unit: 'kcal'
          }
        : null
    ]
    const available = candidates.filter(
      (tile): tile is ActivityTile => tile !== null
    )
    // Show four, or two when there are not four to show, never three: the
    // band also copes with an odd count (its last cell spans the row, so no
    // border-coloured cell shows), but 2×2 and 4-up are the designed shapes.
    return available.slice(
      0,
      available.length >= 4 ? 4 : available.length >= 2 ? 2 : 1
    )
  }, [
    distanceMeters,
    movingTimeSeconds,
    fitness?.elevationGainMeters,
    normalizedPower,
    avgPower,
    paceOrSpeed,
    paceUnit,
    heartRateStats,
    totalWorkKj,
    calories
  ])

  // Stored values reserve rows exactly when the summary supports them. It has
  // no availability flags for calories, laps, cadence, balance or decoupling,
  // so reserve the likely rows from the file type and stored power/HR totals.
  const overviewGroups: OverviewGroup[] = [
    {
      key: 'ride',
      title: getActivityLabel(activityType ?? undefined),
      colour: 'speed',
      rows: [
        {
          label: 'Elapsed time',
          value: durationSeconds > 0 ? formatDuration(durationSeconds) : null
        },
        {
          label: paceUnit ? 'Avg pace' : 'Avg speed',
          value: paceOrSpeed?.value ?? null
        },
        {
          label: 'Max speed',
          value:
            analysis?.maxSpeedKmh && analysis.maxSpeedKmh > 0
              ? `${analysis.maxSpeedKmh.toFixed(1)} km/h`
              : null,
          reserveWhenLoading: distanceMeters > 0
        },
        {
          label: 'Calories',
          value:
            typeof analysis?.calories === 'number' && analysis.calories > 0
              ? `${Math.round(analysis.calories)} kcal`
              : null,
          reserveWhenLoading: likelyHasLaps
        },
        {
          label: 'Laps',
          value: formatLapPattern(laps),
          reserveWhenLoading: likelyHasLaps
        }
      ]
    },
    {
      key: 'power',
      title: 'Power',
      colour: 'power',
      rows: [
        {
          label: 'Avg / max',
          value:
            avgPower !== null
              ? maxPower !== null
                ? `${avgPower} / ${maxPower} W`
                : `${avgPower} W`
              : null,
          reserveWhenLoading: hasSummaryPower
        },
        {
          label: 'Weighted',
          value: normalizedPower !== null ? `${normalizedPower} W` : null,
          reserveWhenLoading: hasSummaryPower
        },
        {
          label: 'Variability',
          value:
            normalizedPower !== null && avgPower
              ? (normalizedPower / avgPower).toFixed(2)
              : null,
          reserveWhenLoading: hasSummaryPower
        },
        {
          label: 'Work',
          value: totalWorkKj !== null ? `${totalWorkKj} kJ` : null,
          reserveWhenLoading: hasSummaryPower && durationSeconds > 0
        },
        {
          // Time at 0 W: a power figure, so it sits with power. On a ride
          // that is coasting; a run with a power meter can't coast, so it
          // keeps the literal name.
          label:
            getActivityLabel(activityType ?? undefined) === 'Ride'
              ? 'Coasting time'
              : 'Time at 0 W',
          value:
            typeof analysis?.timeAtZeroPowerSeconds === 'number'
              ? formatDuration(Math.round(analysis.timeAtZeroPowerSeconds))
              : null,
          reserveWhenLoading: hasSummaryPower
        },
        {
          label: 'L / R balance',
          value: analysis?.leftRightBalance
            ? `${analysis.leftRightBalance.left} / ${analysis.leftRightBalance.right}`
            : null,
          reserveWhenLoading: hasSummaryPower && hasStructuredFitnessFormat
        }
      ]
    },
    {
      key: 'heart-rate',
      title: 'Heart rate',
      colour: 'heart-rate',
      rows: [
        {
          label: 'Avg / max',
          value: heartRateStats
            ? `${heartRateStats.avg} / ${heartRateStats.max} bpm`
            : null,
          reserveWhenLoading: hasSummaryHeartRate
        },
        {
          label: 'Power / HR',
          value:
            effortPower !== null && heartRateStats && heartRateStats.avg > 0
              ? (effortPower / heartRateStats.avg).toFixed(2)
              : null,
          reserveWhenLoading: hasSummaryPower && hasSummaryHeartRate
        },
        {
          label: 'Time in Z3–Z4',
          value:
            heartRateZones.length >= 4
              ? formatDuration(
                  Math.round(
                    heartRateZones[2].seconds + heartRateZones[3].seconds
                  )
                )
              : null,
          reserveWhenLoading: hasSummaryHeartRate
        },
        {
          label: 'Decoupling',
          value:
            typeof analysis?.decouplingPercent === 'number'
              ? `${analysis.decouplingPercent.toFixed(1)} %`
              : null,
          reserveWhenLoading:
            hasSummaryPower && hasSummaryHeartRate && durationSeconds >= 600
        }
      ]
    },
    {
      key: 'cadence',
      title: 'Cadence and weather',
      colour: 'cadence',
      rows: [
        {
          label: 'Avg cadence',
          value:
            typeof analysis?.avgCadence === 'number'
              ? `${Math.round(analysis.avgCadence)} ${analysis.cadenceUnit}`
              : null,
          reserveWhenLoading: likelyHasCadence
        },
        {
          label: 'Temperature',
          value: analysis?.temperature
            ? `${Math.round(analysis.temperature.min)} – ${Math.round(analysis.temperature.max)} °C`
            : null
        },
        {
          label: 'Avg temperature',
          value: analysis?.temperature
            ? `${analysis.temperature.avg.toFixed(1)} °C`
            : null
        }
      ]
    }
  ]

  // ---- map ----------------------------------------------------------------

  // Until the file is ready the map panel is not drawn, so the route map image
  // stays in the media strip instead of being taken out of it for the panel.
  const mapAttachmentIndex = isReady
    ? getRouteMapAttachmentIndex(
        status.attachments,
        Boolean(fitness?.hasMapData)
      )
    : -1
  const mapAttachment =
    mapAttachmentIndex >= 0 ? status.attachments[mapAttachmentIndex] : undefined
  const routeSamples = route.data?.samples
  const routeSegments = route.data?.segments
  const hasRouteGeometry =
    (routeSegments?.length ?? 0) > 0 || (routeSamples?.length ?? 0) >= 2
  const shouldRenderMap =
    Boolean(mapAttachment) || Boolean(fitness?.hasMapData) || hasRouteGeometry
  const isMapHidden =
    contentWarnings.contentHidden || contentWarnings.mapCover !== null
  // While the post's photos are covered, their thumbnails stay off the map.
  const photoPinViews = useMemo<ActivityPhotoPinView[]>(
    () =>
      contentWarnings.photosCovered
        ? []
        : photoPins.flatMap((pin) => {
            const attachment = status.attachments.find(
              (item) => item.id === pin.attachmentId
            )
            if (!attachment) return []
            return [
              {
                ...pin,
                thumbnailUrl: attachment.thumbnailUrl ?? attachment.url,
                label: attachment.name || 'Photo from this activity'
              }
            ]
          }),
    [contentWarnings.photosCovered, photoPins, status.attachments]
  )
  const map = !shouldRenderMap ? null : isMapHidden ? (
    <HiddenRouteMap
      aspectClassName={MAP_ASPECT_CLASS}
      cover={contentWarnings.contentHidden ? null : contentWarnings.mapCover}
      onShow={() => {
        focusMapOnShowRef.current = true
        contentWarnings.showMap()
      }}
    />
  ) : (
    // Show map is gone once the map draws, so focus it dropped lands here.
    <div ref={mapRegionRef} tabIndex={-1} className="focus:outline-none">
      <ScrubbedMapPanel
        scrubStore={scrubStore}
        mapAttachment={mapAttachment}
        routeSamples={routeSamples}
        routeSegments={routeSegments}
        highlightedRange={highlightedRange}
        aspectClassName={MAP_ASPECT_CLASS}
        mapProvider={mapProvider}
        routeDataError={route.error}
        isRouteDataLoading={route.isLoading}
        // The Analysis area announces the route-data wait; one load is one
        // announcement.
        announceLoading={false}
        coverWhileDrawing={fitness?.id === arrivalFitnessFileId}
        interactive
        photoPins={photoPinViews}
        onOpenPhoto={(attachmentId) => {
          const index = status.attachments.findIndex(
            (item) => item.id === attachmentId
          )
          if (index >= 0) onShowAttachment(status.attachments, index)
        }}
        onOpenMap={() => {
          if (mapAttachmentIndex < 0) return
          // While the post's photos are covered, the enlarged view holds the
          // map alone: showing the map is not showing the photos.
          if (contentWarnings.photosCovered && mapAttachment) {
            onShowAttachment([mapAttachment], 0)
          } else {
            onShowAttachment(status.attachments, mapAttachmentIndex)
          }
        }}
      />
    </div>
  )

  // ---- analysis -----------------------------------------------------------

  const hasPower = powerSeries.length > 0
  const availableSeries = analysis?.series ?? []
  const shownSeries: AnalysisSeries[] = availableSeries.filter(
    (entry) =>
      graphChoices[entry.key] ?? isGraphShownByDefault(entry.key, hasPower)
  )
  const toggleGraph = (key: AnalysisGraphKey) => {
    setGraphChoices((current) => ({
      ...current,
      [key]: !(current[key] ?? isGraphShownByDefault(key, hasPower))
    }))
  }
  const describePosition = (elapsedSeconds: number): string | null => {
    if (!analysis) return null
    const point = findPointAtElapsed(analysis.timeline, elapsedSeconds)
    const parts: string[] = []
    if (point && typeof point.distanceMeters === 'number') {
      parts.push(`${(point.distanceMeters / 1000).toFixed(1)} km`)
    }
    const lapIndex = laps.findIndex(
      (lap) =>
        elapsedSeconds >= lap.startSeconds && elapsedSeconds <= lap.endSeconds
    )
    if (lapIndex >= 0) parts.push(`lap ${lapIndex + 1}`)
    return parts.length > 0 ? parts.join(' · ') : null
  }
  const fileLabel = fitness?.fileType ? fitness.fileType.toUpperCase() : null
  const graphCount = availableSeries.length
  const analysisMeta = `${graphCount} ${graphCount === 1 ? 'graph' : 'graphs'} from the ${fileLabel ? `${fileLabel} ` : ''}file`
  const graphHint =
    graphDisplayMode === 'combined'
      ? `Pick the graphs to overlay in one chart.${map && !isMapHidden ? ' Point at or tap it to follow that time point on the map.' : ''}`
      : `Pick the graphs to show.${map && !isMapHidden ? ' Point at or tap any graph to follow that time point on the map.' : ''}`

  const overviewMeta =
    distanceMeters > 0 && durationSeconds > 0
      ? `${formatKm(distanceMeters)} km · ${formatDuration(durationSeconds)} elapsed`
      : durationSeconds > 0
        ? `${formatDuration(durationSeconds)} elapsed`
        : undefined
  const lapsMeta = (() => {
    const pattern = formatLapPattern(laps)
    if (!pattern || !pattern.includes('×')) return `${laps.length}`
    return `${laps.length} · every ${pattern.split('× ')[1]}`
  })()

  const sections = isReady ? (
    <div className="@container space-y-6 border-t p-4 empty:hidden">
      {/* This page replaces `Post` for an activity, so the retry `Post`
          offers for a missing route map has to exist here too, as a standing
          Alert at the top of the section stack. Read from `status.fitness`
          (the primary file), not the recording on screen: the retry endpoint
          only acts on the primary. */}
      {status.fitness?.mapFailure && isOwner ? (
        <RetryFitnessButton
          statusId={status.id}
          variant={`map-${status.fitness.mapFailure}`}
          layout="alert"
        />
      ) : null}

      {route.error ? (
        <RouteFailureAlert
          message={route.error}
          onRetry={
            route.error === ROUTE_DATA_UNAVAILABLE_MESSAGE
              ? undefined
              : route.retry
          }
          takeFocus={routeRetried}
          heldFocusRef={loadingHeldFocusRef}
        />
      ) : null}

      <ActivityOverviewSection
        meta={overviewMeta}
        map={map}
        groups={overviewGroups}
        reserve={isRouteLoading ? 'loading' : undefined}
      />

      {isOwner && hasPlaceablePhotos ? (
        <RidePhotoPlacesPanel
          statusId={status.id}
          attachments={status.attachments}
          routeReady={!isRouteLoading}
          activityType={activityType ?? undefined}
        />
      ) : null}

      {isRouteLoading || (analysis && availableSeries.length > 0) ? (
        <Section
          id="analysis"
          title="Analysis"
          icon={Activity}
          meta={!isRouteLoading && analysis ? analysisMeta : undefined}
          actions={
            compareHref ? (
              <Button variant="ghost" size="sm" asChild>
                <Link href={compareHref} prefetch={false}>
                  <GitCompareArrows aria-hidden="true" />
                  Compare
                </Link>
              </Button>
            ) : undefined
          }
        >
          {isRouteLoading ? (
            <ActivityAnalysisLoadingState
              series={expectedAnalysisSeries}
              hasLikelyLaps={likelyHasLaps}
              hasMap={shouldRenderMap && !isMapHidden}
              takeFocus={routeRetried}
              heldFocusRef={loadingHeldFocusRef}
            />
          ) : analysis ? (
            <>
              <GraphDisplayCard
                mode={graphDisplayMode}
                onModeChange={setGraphDisplayMode}
                options={availableSeries.map((entry) => ({
                  key: entry.key,
                  label: entry.label
                }))}
                selectedKeys={shownSeries.map((entry) => entry.key)}
                onToggle={toggleGraph}
                hint={graphHint}
                showPauses={analysis.pauses.length > 0 ? showPauses : undefined}
                onShowPausesChange={setShowPauses}
              />
              <div ref={chartRef}>
                <ScrubbedAnalysisChart
                  scrubStore={scrubStore}
                  series={shownSeries}
                  mode={graphDisplayMode}
                  durationSeconds={analysis.durationSeconds}
                  chartAxis={analysis.chartAxis}
                  pauses={analysis.pauses}
                  laps={laps}
                  climbs={climbs}
                  selectedKey={selectedSplitKey}
                  onToggleSplit={toggleSplit}
                  describePosition={describePosition}
                />
              </div>
            </>
          ) : null}
        </Section>
      ) : null}

      {isRouteLoading ? (
        <>
          {hasSummaryPower && durationSeconds >= 5 ? (
            <Section
              id="best-efforts"
              title="Best efforts"
              icon={Trophy}
              meta="power"
            >
              <Frame className="p-3">
                <SkeletonBar className="h-12 w-full rounded-md" />
              </Frame>
            </Section>
          ) : null}
          {expectedDistributionCount > 0 ? (
            <div
              data-testid="analysis-distribution-skeleton"
              className={distributionGridClass(expectedDistributionCount)}
            >
              {Array.from({ length: expectedDistributionCount }, (_, index) => (
                <Frame key={index} className="h-44 space-y-2 p-4">
                  <SkeletonBar className="h-4 w-28" />
                  <SkeletonBar className="h-28 w-full" />
                </Frame>
              ))}
            </div>
          ) : null}
        </>
      ) : analysis ? (
        <>
          <ActivityBestEfforts
            efforts={analysis.bestEfforts}
            recordDurations={
              isOwner && fitness
                ? personalRecordDurations?.[fitness.id]
                : undefined
            }
          />
          <ActivityDistributionRow
            heartRateZones={heartRateZones}
            isDefaultHeartRateZones={!personalHeartRateZones}
            powerZones={analysis.powerZones}
            heartRateStats={heartRateStats}
            powerDistribution={analysis.powerDistribution}
            avgPower={avgPower}
            maxPower={maxPower}
            powerCurve={analysis.powerCurve}
          />
          <ActivitySplitsTables
            laps={laps}
            climbs={climbs}
            lapsMeta={lapsMeta}
            paceUnit={paceUnit}
            selectedKey={selectedSplitKey}
            onSelect={selectSplitFromTable}
          />
        </>
      ) : null}
    </div>
  ) : null

  return (
    <div>
      {openedWhile !== 'ready' ? (
        <p role="status" className="sr-only">
          {isReady
            ? isOwner
              ? 'Your activity is ready.'
              : 'This activity is ready.'
            : waitEndedInFailure
              ? isOwner
                ? `${FITNESS_RETRY_COPY[status.fitness?.processingStuck ? 'stuck' : 'failed'].title}.`
                : "This activity couldn't be processed."
              : ''}
        </p>
      ) : null}
      {/* The post is flush in the page card, directly under its header, like
          the focused post on the post page; the sections sit in the padded
          column directly under its figures, and the thread follows them. */}
      <ActivityPostFrame
        host={host}
        currentTime={currentTime}
        currentActor={currentActor}
        status={status}
        replies={thread.descendants}
        ancestors={thread.ancestors}
        hasMoreAncestors={thread.hasMoreAncestors}
        hasMoreDescendants={thread.hasMoreDescendants}
        onLoadMoreAncestors={thread.loadMoreAncestors}
        onLoadMoreDescendants={thread.loadMoreDescendants}
        loadingMore={thread.loading}
        loadMoreError={thread.error}
        isMediaUploadEnabled={isMediaUploadEnabled}
        isOwner={isOwner}
        files={files}
        gear={gear}
        primary={primary}
        // A recording is matched by the primary's start time and duration,
        // which a file that is not ready does not have yet.
        addRecording={isOwner && isReady ? addRecording : undefined}
        compareHref={compareHref}
        mapAttachmentIndex={mapAttachmentIndex}
        tiles={isReady ? tiles : EMPTY_TILES}
        statePanel={
          isReady ? null : (
            <ActivityProcessingState status={status} isOwner={isOwner} />
          )
        }
        contentWarnings={contentWarnings}
        onShowAttachment={onShowAttachment}
        sections={sections}
      />
    </div>
  )
}
