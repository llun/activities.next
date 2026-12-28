'use client'

import { FC, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import {
  FitnessRouteHeatmapData,
  FitnessRouteHeatmapRegionNameData,
  FitnessRouteHeatmapSummaryData,
  FitnessRouteHeatmapTileRequest,
  cancelFitnessRouteHeatmap,
  deleteFitnessRouteHeatmap,
  getFitnessRouteHeatmap,
  getFitnessRouteHeatmapRegionNames,
  getFitnessRouteHeatmapTiles,
  getFitnessRouteHeatmaps,
  setFitnessRouteHeatmapRegionName,
  shareFitnessRouteHeatmap,
  triggerFitnessRouteHeatmap,
  unshareFitnessRouteHeatmap
} from '@/lib/client'
import {
  HeatmapRegionPicker,
  PickerRegion,
  RegionDisplayStatus,
  toHeatmapRegion,
  withRegionIds
} from '@/lib/components/fitness/HeatmapRegionPicker'
import { RegionHeatmapDetail } from '@/lib/components/fitness/RegionHeatmapDetail'
import {
  ALL_FILTER_VALUE,
  HEATMAP_ADDRESS_PARAMS,
  isFilteredSelection,
  resolveHeatmapSelection,
  selectionScope,
  sportMenuOptions,
  yearMenuOptions
} from '@/lib/components/fitness/heatmapFilterMenus'
import { Alert } from '@/lib/components/surface/Alert'
import { Section } from '@/lib/components/surface/Section'
import {
  HeatmapRegion,
  deserializeRegions,
  regionAddressKey,
  serializeRegion
} from '@/lib/fitness/regions'
import { formatRelativeTime } from '@/lib/fitness/relativeTime'
import { useAddressParams } from '@/lib/hooks/useAddressParams'
import type { RouteHeatmapFilterOptions } from '@/lib/types/database/fitnessRouteHeatmap'
import type { AddressParams } from '@/lib/utils/addressParams'
import type { PublicMapProvider } from '@/lib/utils/mapProvider'

// Re-exported so existing imports/tests keep resolving the route map from here.
export { RouteHeatmapMap } from '@/lib/components/fitness/RouteHeatmapMap'
export type { RouteHeatmapMapProps } from '@/lib/components/fitness/RouteHeatmapMap'

interface Props {
  actorId: string
  /** Which map backend renders the region maps. */
  mapProvider: PublicMapProvider
  /** Server-computed origin for embed share links (avoids a `window` SSR gap). */
  embedOrigin: string
  /** The sports and years the Sport and Year menus offer. */
  filterOptions: RouteHeatmapFilterOptions
  /** The open region, sport and year the address names. */
  initialParams?: AddressParams<(typeof HEATMAP_ADDRESS_PARAMS)[number]>
}

const ROUTE_HEATMAP_POLLING_INTERVAL_MS = 5000
const STALLED_POLLING_LIMIT = 30
// Keep recent background jobs live while ignoring restored/stuck rows that are days old.
const STALE_IN_FLIGHT_HEATMAP_MS = 15 * 60_000

const WORLD_REGION: PickerRegion = { id: 'world', type: 'world' }

const SHARE_NEEDS_FULL_MAP = 'Generate the All sports · All time map to share.'

// What to tell the reader about a failed request: the server's own reason when
// it gave one, otherwise our wording. A network failure is a `TypeError` whose
// message ("Failed to fetch") means nothing on screen, so it falls back too.
const errorReason = (err: unknown, fallback: string): string =>
  err instanceof Error && !(err instanceof TypeError) && err.message
    ? err.message
    : fallback

/** A row of the full map (All sports · All time), the only one a share uses. */
const isFullMapScope = (heatmap: {
  activityType?: string
  periodType: string
  periodKey: string
}): boolean =>
  (heatmap.activityType ?? '') === '' &&
  heatmap.periodType === 'all_time' &&
  heatmap.periodKey === 'all'

/**
 * What the focused poll compares between ticks: the row and, since a pyramid
 * can build under another region's row, where its tiles stand.
 */
const focusedFingerprint = (heatmap: FitnessRouteHeatmapData | null): string =>
  heatmap
    ? `${heatmap.id}:${heatmap.status}:${heatmap.updatedAt}:${heatmap.tileBuild?.status ?? '-'}:${heatmap.tileBuild?.scannedCount ?? '-'}`
    : 'missing'

/** Progress percent (0–100) from scanned/total, or null when the total is unknown. */
const computeProgressPercent = (
  totalCount: number,
  cursorOffset: number
): number | null => {
  if (totalCount <= 0) return null
  const cappedScanned = Math.min(cursorOffset, totalCount)
  return Math.max(
    0,
    Math.min(100, Math.round((cappedScanned / totalCount) * 100))
  )
}

const isRouteHeatmapInFlight = (status?: string): boolean =>
  status === 'generating' || status === 'pending'

/** Maps a region's matching heatmap summary into a display status atom. */
const summaryToStatus = (
  summary: FitnessRouteHeatmapSummaryData,
  currentTime: number
): RegionDisplayStatus => {
  if (summary.status === 'generating') {
    return {
      state: 'generating',
      progressPercent: computeProgressPercent(
        summary.totalCount,
        summary.cursorOffset
      )
    }
  }
  if (summary.status === 'pending') return { state: 'pending' }
  if (summary.status === 'failed') return { state: 'failed' }
  if (summary.status === 'cancelled') return { state: 'cancelled' }
  if (summary.status === 'completed') {
    return {
      state: summary.isPartial ? 'partial' : 'completed',
      generatedLabel: formatRelativeTime(currentTime - summary.updatedAt)
    }
  }
  return { state: 'idle' }
}

/**
 * Seeds the curated region list with any distinct regions found across the
 * actor's existing heatmaps (so previously generated regions reappear), keeping
 * the whole-world entry first. Legacy multi-region keys split into their
 * individual regions; duplicates (by canonical key) are dropped.
 */
const mergeDiscoveredRegions = (
  current: PickerRegion[],
  heatmaps: FitnessRouteHeatmapSummaryData[]
): PickerRegion[] => {
  const seen = new Set(
    current.map((region) => serializeRegion(toHeatmapRegion(region)))
  )
  const additions: HeatmapRegion[] = []
  for (const heatmap of heatmaps) {
    for (const region of deserializeRegions(heatmap.region ?? '')) {
      const key = serializeRegion(region)
      if (seen.has(key)) continue
      seen.add(key)
      additions.push(region)
    }
  }
  return additions.length ? [...current, ...withRegionIds(additions)] : current
}

/**
 * Seeds saved region labels (keyed by canonical region key) onto a region list,
 * so a region rediscovered from its heatmap regains its user-given name instead
 * of falling back to the generic "Map area". World regions are unnamed.
 *
 * Only fills in a name when the region doesn't already have one: this runs once
 * on the initial load, and the names snapshot is captured when the fetch starts,
 * so a label a user set in-session while that fetch was still in flight must not
 * be reverted to the (now-stale) stored value.
 */
const applyRegionNames = (
  regions: PickerRegion[],
  names: FitnessRouteHeatmapRegionNameData[]
): PickerRegion[] => {
  if (names.length === 0) return regions
  const nameByKey = new Map(names.map((entry) => [entry.region, entry.name]))
  return regions.map((region) => {
    if (region.type !== 'rect' || region.name) return region
    const name = nameByKey.get(serializeRegion(toHeatmapRegion(region)))
    return name ? { ...region, name } : region
  })
}

export const FitnessHeatmapView: FC<Props> = ({
  actorId,
  mapProvider,
  embedOrigin,
  filterOptions,
  initialParams
}) => {
  const [params, setParams] = useAddressParams(
    HEATMAP_ADDRESS_PARAMS,
    initialParams
  )
  // Static id for the default so the initial SSR render and client hydration
  // produce identical state (a dynamically generated id would differ).
  const [regions, setRegions] = useState<PickerRegion[]>(() => [WORLD_REGION])

  const [heatmaps, setHeatmaps] = useState<FitnessRouteHeatmapSummaryData[]>([])
  const [heatmapData, setHeatmapData] =
    useState<FitnessRouteHeatmapData | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The initial list failed to load (the page would otherwise read as "no
  // heatmaps yet"); `loadAttempt` re-runs that load from Retry.
  const [listError, setListError] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [generationPending, setGenerationPending] = useState(false)
  const [isRetrying, setIsRetrying] = useState(false)
  const [isCancelling, setIsCancelling] = useState(false)
  const [isSharing, setIsSharing] = useState(false)
  const [pollingStalled, setPollingStalled] = useState(false)
  const [currentTime, setCurrentTime] = useState<number>(() => Date.now())
  // The Sport and Year menus. It stays as picked while the owner moves between
  // regions in this visit.
  const selection = useMemo(
    () => resolveHeatmapSelection(filterOptions, params),
    [filterOptions, params]
  )
  // The focus key whose row the last successful load returned, so the first
  // open of a filtered map can tell "no row" from "not loaded yet".
  const [loadedFocusKey, setLoadedFocusKey] = useState('')

  const scope = selectionScope(selection)
  const scopeActivityType = scope.activityType
  const scopePeriodType = scope.periodType
  const scopePeriodKey = scope.periodKey
  const isFiltered = isFilteredSelection(selection)

  const focusKeyRef = useRef<string>('')
  // The open region's key, for results that belong to the region whatever the
  // menus show (a share always publishes the region's full map).
  const openRegionKeyRef = useRef<string | null>(null)
  // Focus keys this visit already asked to build on its own, so a filtered map
  // is built once on first open and a failure is never retried in a loop.
  const autoEnqueuedRef = useRef(new Set<string>())
  // Set when a filtered build is queued over a finished row: until the row or
  // its tiles move, the poll keeps waiting instead of reading the old finished
  // row as the new run's end.
  const awaitingChangeRef = useRef<string | null>(null)
  // Every read of the heatmaps is numbered when it starts. A share or unshare
  // this visit made is kept with the number of the last read started before
  // it saved, and applies only to the region's full map in reads up to that
  // number: those may have read the old token, and putting it back would flip
  // the share panel. A read started later is the server's word, whatever it
  // says (an unshare in another tab, a region removed and drawn again).
  const readSeqRef = useRef(0)
  const shareOverridesRef = useRef(
    new Map<string, { shareToken: string | null; readSeq: number }>()
  )
  const startRead = useCallback(() => {
    readSeqRef.current += 1
    return readSeqRef.current
  }, [])
  const withShareOverride = useCallback(
    <T extends FitnessRouteHeatmapSummaryData | FitnessRouteHeatmapData>(
      heatmap: T,
      readSeq: number
    ): T => {
      if (!isFullMapScope(heatmap)) return heatmap
      const override = shareOverridesRef.current.get(heatmap.region ?? '')
      if (!override || readSeq > override.readSeq) return heatmap
      return { ...heatmap, shareToken: override.shareToken }
    },
    []
  )
  const receiveHeatmaps = useCallback(
    (list: FitnessRouteHeatmapSummaryData[], readSeq: number) => {
      setHeatmaps(list.map((heatmap) => withShareOverride(heatmap, readSeq)))
    },
    [withShareOverride]
  )
  const receiveFocused = useCallback(
    (heatmap: FitnessRouteHeatmapData | null, readSeq: number) => {
      setHeatmapData(heatmap && withShareOverride(heatmap, readSeq))
    },
    [withShareOverride]
  )
  const fetchRequestIdRef = useRef(0)
  const pollingProgressRef = useRef<{
    key: string
    fingerprint: string
    stalledCycles: number
  } | null>(null)

  useEffect(() => {
    const id = setInterval(() => setCurrentTime(Date.now()), 60_000)
    return () => clearInterval(id)
  }, [])

  // Initial load: reset to the default region list for this actor, then pull
  // the actor's heatmaps and seed in any previously generated regions. This
  // effect runs once per actorId, so the merge happens once (and is idempotent
  // — it dedupes by canonical region key).
  useEffect(() => {
    setRegions([WORLD_REGION])
    setListError(false)

    let cancelled = false
    const readSeq = startRead()
    Promise.all([
      getFitnessRouteHeatmaps({ actorId }),
      // Labels are non-critical metadata: a failed names fetch must not block the
      // heatmaps from loading, so it degrades to "no saved labels".
      getFitnessRouteHeatmapRegionNames({ actorId }).catch(() => [])
    ])
      .then(([all, names]) => {
        if (cancelled) return
        receiveHeatmaps(all, readSeq)
        setRegions((current) =>
          applyRegionNames(mergeDiscoveredRegions(current, all), names)
        )
      })
      .catch(() => {
        if (!cancelled) setListError(true)
      })
    return () => {
      cancelled = true
    }
  }, [actorId, loadAttempt])

  // A region the address names opens once the list holding it has loaded; one
  // the owner does not have leaves the list on screen.
  const openRegion = useMemo(
    () =>
      params.region === null
        ? null
        : (regions.find(
            (region) =>
              regionAddressKey(toHeatmapRegion(region)) === params.region
          ) ?? null),
    [regions, params.region]
  )
  const openRegionKey = openRegion
    ? serializeRegion(toHeatmapRegion(openRegion))
    : null

  const focusKey = openRegion
    ? `${actorId}:${scopeActivityType ?? ''}:${scopePeriodType}:${scopePeriodKey}:${openRegionKey}`
    : ''

  // Built here rather than in the detail because this is the only level that
  // holds the whole of the owner's tile address — who they are, which sport
  // and period are shown, and which region is open. Clipping to that region is
  // what makes the tiled view show the same extent the stored heatmap for it
  // does, and the sport and period pick which pyramid the tiles come from.
  //
  // The sport and period come from the row on screen, not from the menus: its
  // `tileSource.variant` keys the tile cache, so the tiles asked for and the
  // key they are kept under always name the same map, even in the render
  // between a menu change and the reset below.
  const tileActivityType = heatmapData?.activityType
  const tilePeriodType = heatmapData?.periodType
  const tilePeriodKey = heatmapData?.periodKey
  const fetchOpenRegionTiles = useCallback(
    (request: FitnessRouteHeatmapTileRequest) =>
      getFitnessRouteHeatmapTiles({
        ...request,
        actorId,
        region: openRegionKey,
        activityType: tileActivityType,
        periodType: tilePeriodType ?? 'all_time',
        periodKey: tilePeriodKey ?? 'all'
      }),
    [actorId, openRegionKey, tileActivityType, tilePeriodType, tilePeriodKey]
  )

  useEffect(() => {
    focusKeyRef.current = focusKey
    openRegionKeyRef.current = openRegionKey
  }, [focusKey, openRegionKey])

  // Reset the focused state whenever the focused selection changes (including
  // closing the detail), so a stale map/status never carries across regions.
  // isRetrying/isCancelling are component-wide, so clearing them here keeps an
  // enqueue/cancel that was still in flight when the user switched regions from
  // wedging the next region's Generate/Cancel button disabled.
  useEffect(() => {
    setHeatmapData(null)
    setGenerationPending(false)
    setPollingStalled(false)
    setIsRetrying(false)
    setIsCancelling(false)
    pollingProgressRef.current = null
    awaitingChangeRef.current = null
    // The row is gone until this key loads, so the first-open build must not
    // read "no row" off a load of an earlier visit to the same key.
    setLoadedFocusKey('')
  }, [focusKey])

  const sourceMatch = useCallback(
    (heatmap: FitnessRouteHeatmapSummaryData): boolean =>
      (heatmap.activityType ?? '') === (scopeActivityType ?? '') &&
      heatmap.periodType === scopePeriodType &&
      heatmap.periodKey === scopePeriodKey,
    [scopeActivityType, scopePeriodType, scopePeriodKey]
  )

  // The region list shows each region's full map, whatever the menus pick.
  const heatmapForRegion = useCallback(
    (region: PickerRegion): FitnessRouteHeatmapSummaryData | null => {
      const key = serializeRegion(toHeatmapRegion(region))
      return (
        heatmaps.find(
          (heatmap) => isFullMapScope(heatmap) && (heatmap.region ?? '') === key
        ) ?? null
      )
    },
    [heatmaps]
  )

  // The open region's full map: a share always publishes it, so the share
  // panel reads its token and whether it is ready from here.
  const fullMapSummary = useMemo(
    () =>
      openRegionKey === null
        ? null
        : (heatmaps.find(
            (heatmap) =>
              isFullMapScope(heatmap) &&
              (heatmap.region ?? '') === openRegionKey
          ) ?? null),
    [heatmaps, openRegionKey]
  )

  const getRegionStatus = useCallback(
    (region: PickerRegion): RegionDisplayStatus => {
      const summary = heatmapForRegion(region)
      return summary ? summaryToStatus(summary, currentTime) : { state: 'idle' }
    },
    [heatmapForRegion, currentTime]
  )

  const fetchFocused = useCallback(async () => {
    if (openRegionKey === null) return
    const requestId = fetchRequestIdRef.current + 1
    fetchRequestIdRef.current = requestId
    const key = focusKeyRef.current
    const isCurrent = () =>
      fetchRequestIdRef.current === requestId && focusKeyRef.current === key

    setIsLoading(true)
    setError(null)
    const readSeq = startRead()
    try {
      const [heatmap, allHeatmaps] = await Promise.all([
        getFitnessRouteHeatmap({
          actorId,
          activityType: scopeActivityType,
          periodType: scopePeriodType,
          periodKey: scopePeriodKey,
          region: openRegionKey || undefined
        }),
        getFitnessRouteHeatmaps({ actorId })
      ])
      if (!isCurrent()) return
      receiveFocused(heatmap, readSeq)
      receiveHeatmaps(allHeatmaps, readSeq)
      setLoadedFocusKey(key)
    } catch (err) {
      if (!isCurrent()) return
      setError(errorReason(err, 'Failed to load route heatmap data.'))
    } finally {
      if (isCurrent()) setIsLoading(false)
    }
  }, [
    actorId,
    openRegionKey,
    scopeActivityType,
    scopePeriodType,
    scopePeriodKey
  ])

  useEffect(() => {
    fetchFocused()
  }, [fetchFocused])

  const focusedInFlight =
    generationPending || isRouteHeatmapInFlight(heatmapData?.status)
  // The map is on screen and its tiles are still building, possibly under
  // another region's run: keep reading until they are done.
  const tilesBuilding = heatmapData?.tileBuild?.status === 'generating'
  const shouldPollFocused =
    openRegionKey !== null &&
    (focusedInFlight || tilesBuilding) &&
    !pollingStalled
  // The focused region runs its own stall-aware polling, so exclude it here.
  // Otherwise a stuck focused job keeps the list-poll alive, which would reset
  // the focused region's stalled state every tick (an infinite poll loop).
  // Any map's run counts, not only the menus' pick: the list shows full maps,
  // and the share panel of a filtered map waits on the region's full map.
  const hasAnyListInFlight = useMemo(
    () =>
      heatmaps.some(
        (heatmap) =>
          isRouteHeatmapInFlight(heatmap.status) &&
          currentTime - heatmap.updatedAt <= STALE_IN_FLIGHT_HEATMAP_MS &&
          !(
            openRegionKey !== null &&
            sourceMatch(heatmap) &&
            (heatmap.region ?? '') === openRegionKey
          )
      ),
    [heatmaps, sourceMatch, currentTime, openRegionKey]
  )

  useEffect(() => {
    if (!shouldPollFocused && !hasAnyListInFlight) return

    const id = setInterval(() => {
      if (!shouldPollFocused) {
        // List-only refresh: keep other regions' statuses current. It must NOT
        // touch the focused region's stalled state (that is owned by the
        // focused-poll branch / focusKey reset), or a stalled focused job would
        // be un-stalled every tick.
        const listSeq = startRead()
        getFitnessRouteHeatmaps({ actorId })
          .then((list) => receiveHeatmaps(list, listSeq))
          .catch(() => {})
        return
      }

      const readSeq = startRead()
      Promise.all([
        getFitnessRouteHeatmap({
          actorId,
          activityType: scopeActivityType,
          periodType: scopePeriodType,
          periodKey: scopePeriodKey,
          region: openRegionKey || undefined
        }),
        getFitnessRouteHeatmaps({ actorId })
      ])
        .then(([heatmap, allHeatmaps]) => {
          if (focusKeyRef.current !== focusKey) return

          receiveFocused(heatmap, readSeq)
          receiveHeatmaps(allHeatmaps, readSeq)

          const fingerprint = focusedFingerprint(heatmap)
          // A queued filtered build has not touched the finished row yet.
          const awaitingChange =
            generationPending && awaitingChangeRef.current === fingerprint
          if (!awaitingChange) awaitingChangeRef.current = null

          if (
            heatmap &&
            !isRouteHeatmapInFlight(heatmap.status) &&
            !awaitingChange
          ) {
            setGenerationPending(false)
          }

          const nextFocusedInFlight =
            isRouteHeatmapInFlight(heatmap?.status) ||
            heatmap?.tileBuild?.status === 'generating' ||
            (generationPending && (heatmap === null || awaitingChange))
          if (!nextFocusedInFlight) {
            pollingProgressRef.current = null
            setPollingStalled(false)
            return
          }

          const previous = pollingProgressRef.current
          if (
            !previous ||
            previous.key !== focusKey ||
            previous.fingerprint !== fingerprint
          ) {
            pollingProgressRef.current = {
              key: focusKey,
              fingerprint,
              stalledCycles: 0
            }
            return
          }

          const stalledCycles = previous.stalledCycles + 1
          pollingProgressRef.current = { ...previous, stalledCycles }
          if (stalledCycles >= STALLED_POLLING_LIMIT) {
            setGenerationPending(false)
            setPollingStalled(true)
          }
        })
        .catch(() => {
          // A persistently failing poll must still self-terminate: count each
          // failed request toward the stall limit so the spinner doesn't run
          // forever when the endpoint keeps erroring.
          if (focusKeyRef.current !== focusKey) return
          const previous = pollingProgressRef.current
          const stalledCycles = (previous?.stalledCycles ?? 0) + 1
          pollingProgressRef.current = {
            key: focusKey,
            fingerprint: previous?.fingerprint ?? 'error',
            stalledCycles
          }
          if (stalledCycles >= STALLED_POLLING_LIMIT) {
            setGenerationPending(false)
            setPollingStalled(true)
          }
        })
    }, ROUTE_HEATMAP_POLLING_INTERVAL_MS)

    return () => clearInterval(id)
  }, [
    shouldPollFocused,
    hasAnyListInFlight,
    actorId,
    openRegionKey,
    focusKey,
    generationPending,
    scopeActivityType,
    scopePeriodType,
    scopePeriodKey
  ])

  const enqueueGeneration = useCallback(
    async (retry: boolean) => {
      if (openRegionKey === null) return
      const key = focusKeyRef.current
      const success = await triggerFitnessRouteHeatmap({
        actorId,
        activityType: scopeActivityType,
        periodType: scopePeriodType,
        periodKey: scopePeriodKey,
        region: openRegionKey || undefined,
        retry
      })
      if (!success) {
        throw new Error('Failed to enqueue route heatmap refresh.')
      }
      if (focusKeyRef.current !== key) return
      // A filtered build, or a retry of a failed tile build, always reaches
      // the queue (its job id carries the tile build's state), so until the
      // row or its tiles move the old finished row is not this run's end.
      awaitingChangeRef.current =
        (isFiltered || heatmapData?.tileBuild?.status === 'failed') &&
        heatmapData &&
        !isRouteHeatmapInFlight(heatmapData.status)
          ? focusedFingerprint(heatmapData)
          : null
      setGenerationPending(true)
      setPollingStalled(false)
      pollingProgressRef.current = null
      const listSeq = startRead()
      getFitnessRouteHeatmaps({ actorId })
        .then((list) => receiveHeatmaps(list, listSeq))
        .catch(() => {})
    },
    [
      actorId,
      openRegionKey,
      scopeActivityType,
      scopePeriodType,
      scopePeriodKey,
      isFiltered,
      heatmapData
    ]
  )

  const runGeneration = useCallback(async () => {
    // Capture the focused selection so a slow enqueue that resolves after the
    // user switched/closed regions neither surfaces its error on, nor clears the
    // retry flag of, a different region.
    const key = focusKeyRef.current
    setIsRetrying(true)
    setError(null)
    try {
      // A failed/in-flight/partial/cancelled run reuses the existing row; a fresh
      // or fully-completed region starts a brand-new run. Retrying a cancelled
      // run gets a fresh job id so the queue can't dedupe it away.
      const retry =
        heatmapData?.status === 'failed' ||
        heatmapData?.status === 'generating' ||
        heatmapData?.status === 'cancelled' ||
        Boolean(heatmapData?.status === 'completed' && heatmapData?.isPartial)
      await enqueueGeneration(retry)
    } catch (err) {
      if (focusKeyRef.current === key) {
        setError(errorReason(err, 'Failed to enqueue route heatmap refresh.'))
      }
    } finally {
      if (focusKeyRef.current === key) setIsRetrying(false)
    }
  }, [heatmapData, enqueueGeneration])

  // The first open of a sport or year map builds it without a click: when the
  // region has no row for it, or a finished row whose tiles were never built
  // (or were dropped to keep the eight most recently opened). Once per focus
  // key in this visit, so a failed build shows Retry instead of looping. The
  // full map keeps its Generate button.
  useEffect(() => {
    if (!isFiltered || !focusKey || loadedFocusKey !== focusKey) return
    if (autoEnqueuedRef.current.has(focusKey)) return
    const needsBuild =
      heatmapData === null ||
      (heatmapData.status === 'completed' && heatmapData.tileBuild === null)
    if (!needsBuild) return
    autoEnqueuedRef.current.add(focusKey)
    void runGeneration()
  }, [isFiltered, focusKey, loadedFocusKey, heatmapData, runGeneration])

  const handleCancel = useCallback(async () => {
    if (openRegionKey === null) return
    // Capture the focused selection so a slow request that resolves after the
    // user switched/closed regions does not apply its result elsewhere.
    const key = focusKeyRef.current
    setIsCancelling(true)
    setError(null)
    try {
      await cancelFitnessRouteHeatmap({
        actorId,
        activityType: scopeActivityType,
        periodType: scopePeriodType,
        periodKey: scopePeriodKey,
        region: openRegionKey || undefined
      })
      // Only apply the result to the region still in focus.
      if (focusKeyRef.current === key) {
        setGenerationPending(false)
        setPollingStalled(false)
        pollingProgressRef.current = null
        // Refetch so the focused row + list flip to the cancelled state and the
        // in-flight spinner stops.
        await fetchFocused()
      }
    } catch (err) {
      if (focusKeyRef.current === key) {
        setError(errorReason(err, 'Failed to cancel generation.'))
      }
    } finally {
      // Only clear it for the still-focused region. Switching regions mid-cancel
      // is handled by the focusKey reset effect (which clears it there), so a
      // late-settling cancel for a region the user already left can't flip the
      // flag off underneath a cancel that's now in flight for the new region.
      if (focusKeyRef.current === key) setIsCancelling(false)
    }
  }, [
    actorId,
    openRegionKey,
    scopeActivityType,
    scopePeriodType,
    scopePeriodKey,
    fetchFocused
  ])

  // Sharing always publishes the region's full map (All sports · All time),
  // whatever the menus show: shares resolve only for that map. The token lands
  // on the region's full-map row in the list, and on the open row when that is
  // the full map itself.
  const applyShareToken = useCallback(
    (regionKey: string, shareToken: string | null) => {
      shareOverridesRef.current.set(regionKey, {
        shareToken,
        readSeq: readSeqRef.current
      })
      setHeatmaps((current) =>
        current.map((heatmap) =>
          isFullMapScope(heatmap) && (heatmap.region ?? '') === regionKey
            ? { ...heatmap, shareToken }
            : heatmap
        )
      )
      // Whatever is focused now: a share that lands after a menu change still
      // belongs to the full map on screen, if it is this region's.
      setHeatmapData((current) =>
        current &&
        isFullMapScope(current) &&
        (current.region ?? '') === regionKey
          ? { ...current, shareToken }
          : current
      )
    },
    []
  )

  const handleShare = useCallback(async () => {
    if (openRegionKey === null) return
    // Capture the region so a slow request that resolves after the user
    // switched or closed regions does not apply its result to another region.
    const regionKey = openRegionKey
    setIsSharing(true)
    setError(null)
    try {
      const shareToken = await shareFitnessRouteHeatmap({
        actorId,
        periodType: 'all_time',
        periodKey: 'all',
        region: regionKey || undefined
      })
      applyShareToken(regionKey, shareToken)
    } catch (err) {
      if (openRegionKeyRef.current !== regionKey) return
      setError(errorReason(err, 'Failed to create the embed link.'))
    } finally {
      setIsSharing(false)
    }
  }, [actorId, openRegionKey, applyShareToken])

  const handleUnshare = useCallback(async () => {
    if (openRegionKey === null) return
    const regionKey = openRegionKey
    setIsSharing(true)
    setError(null)
    try {
      await unshareFitnessRouteHeatmap({
        actorId,
        periodType: 'all_time',
        periodKey: 'all',
        region: regionKey || undefined
      })
      applyShareToken(regionKey, null)
    } catch (err) {
      if (openRegionKeyRef.current !== regionKey) return
      setError(errorReason(err, 'Failed to stop sharing.'))
    } finally {
      setIsSharing(false)
    }
  }, [actorId, openRegionKey, applyShareToken])

  const handleRegionRemoved = useCallback(
    async (region: PickerRegion) => {
      // The picker (and so the remove control) only renders in the master view,
      // where no region is open — so there is no open-detail to close here.
      setError(null)
      const key = serializeRegion(toHeatmapRegion(region))
      // Every map cached for the region goes with it — the full map and any
      // sport or year map — since the list is rebuilt from the regions those
      // rows name, and one left behind would bring the region back. The full
      // map is always asked for, as before, even when the list has no row.
      const scopes = [
        { activityType: undefined, periodType: 'all_time', periodKey: 'all' },
        ...heatmaps
          .filter(
            (heatmap) =>
              (heatmap.region ?? '') === key && !isFullMapScope(heatmap)
          )
          .map((heatmap) => ({
            activityType: heatmap.activityType,
            periodType: heatmap.periodType,
            periodKey: heatmap.periodKey
          }))
      ]
      // Optimistically prune the region's rows so a removed region doesn't
      // reappear from a stale cache row.
      shareOverridesRef.current.delete(key)
      // The same rectangle drawn again is a new map: it builds on first open.
      for (const focus of autoEnqueuedRef.current) {
        if (focus.endsWith(`:${key}`)) autoEnqueuedRef.current.delete(focus)
      }
      setHeatmaps((current) =>
        current.filter((heatmap) => (heatmap.region ?? '') !== key)
      )
      try {
        await Promise.all(
          scopes.map((scope) =>
            deleteFitnessRouteHeatmap({
              actorId,
              activityType: scope.activityType,
              periodType: scope.periodType,
              periodKey: scope.periodKey,
              region: key || undefined
            })
          )
        )
      } catch (err) {
        // The region has already left the list (the user's curation), but the
        // server-side cache deletion failed — surface it so the user knows the
        // region may reappear after a refresh, rather than failing silently.
        const reason = errorReason(err, '')
        setError(
          reason
            ? `Couldn't remove the cached heatmap: ${reason}`
            : "Couldn't remove the cached heatmap. It may reappear after a refresh."
        )
      }
    },
    [actorId, heatmaps]
  )

  const handleRegionSaved = useCallback(
    async (region: PickerRegion) => {
      // Only drawn areas carry a label; the world-wide region (empty key) is
      // never named.
      if (region.type !== 'rect') return
      const key = serializeRegion(toHeatmapRegion(region))
      if (!key) return
      let saved: boolean
      try {
        saved = await setFitnessRouteHeatmapRegionName({
          actorId,
          region: key,
          name: region.name ?? null
        })
      } catch {
        saved = false
      }
      if (!saved) {
        // The name is already shown in-session; surface the failure so the user
        // knows it may not survive a refresh rather than failing silently.
        setError(
          "Couldn't save the region name. It may not persist after a refresh."
        )
      } else {
        // Clear any stale error from a prior failed save once one succeeds.
        setError(null)
      }
    },
    [actorId]
  )

  const handleRegionRenamed = useCallback(
    (region: PickerRegion, name: string) => {
      // Only drawn areas are renameable; the whole-world region is never named.
      if (region.type !== 'rect') return
      const trimmed = name.trim() || undefined
      // Reflect the new name immediately — the open detail page reads its title
      // from this list, so the heading updates without a refetch (the region key
      // is coordinate-only, so the heatmap link is unaffected).
      setRegions((current) =>
        current.map((entry) =>
          entry.id === region.id ? { ...entry, name: trimmed } : entry
        )
      )
      // Persist by canonical region key, reusing the picker's save path (which
      // also surfaces a save failure).
      void handleRegionSaved({ ...region, name: trimmed })
    },
    [handleRegionSaved]
  )

  const focusedProgressPercent = heatmapData
    ? computeProgressPercent(heatmapData.totalCount, heatmapData.cursorOffset)
    : null

  if (openRegion) {
    return (
      <RegionHeatmapDetail
        region={openRegion}
        filters={{
          sport: {
            value: selection.activityType ?? ALL_FILTER_VALUE,
            options: sportMenuOptions(filterOptions, selection.year),
            onChange: (value) =>
              setParams({ sport: value === ALL_FILTER_VALUE ? null : value })
          },
          year: {
            value:
              selection.year === null
                ? ALL_FILTER_VALUE
                : String(selection.year),
            options: yearMenuOptions(filterOptions, selection.activityType),
            onChange: (value) =>
              setParams({ year: value === ALL_FILTER_VALUE ? null : value })
          }
        }}
        heatmap={heatmapData}
        mapProvider={mapProvider}
        fetchTiles={fetchOpenRegionTiles}
        embedOrigin={embedOrigin}
        share={
          isFiltered
            ? {
                filtered: true,
                shareToken: fullMapSummary?.shareToken ?? null,
                unavailableReason:
                  fullMapSummary?.status === 'completed'
                    ? null
                    : SHARE_NEEDS_FULL_MAP
              }
            : {
                filtered: false,
                shareToken: heatmapData?.shareToken ?? null,
                unavailableReason: null
              }
        }
        isSharing={isSharing}
        onShare={handleShare}
        onUnshare={handleUnshare}
        currentTime={currentTime}
        isLoading={isLoading}
        busy={focusedInFlight && !pollingStalled}
        pollingStalled={pollingStalled}
        progressPercent={focusedProgressPercent}
        isRetrying={isRetrying}
        isCancelling={isCancelling}
        generationQueued={generationPending}
        error={error}
        onBack={() => setParams({ region: null })}
        onGenerate={runGeneration}
        onRetry={runGeneration}
        onCancel={handleCancel}
        onRename={handleRegionRenamed}
      />
    )
  }

  const generatedCount = regions.filter((region) => {
    const summary = heatmapForRegion(region)
    return summary?.status === 'completed'
  }).length

  return (
    <div className="space-y-6">
      {error && <Alert title={error} />}
      {listError && (
        <Alert
          title="We couldn’t load your heatmaps"
          onRetry={() => setLoadAttempt((count) => count + 1)}
        >
          Check your connection and try again.
        </Alert>
      )}

      {/* Region list — each opens its own heatmap page. */}
      <Section
        title="Regions"
        meta={`${regions.length} region${regions.length === 1 ? '' : 's'} · ${generatedCount} generated`}
        description="Open a region to view its heatmap and generate it."
      >
        <HeatmapRegionPicker
          value={regions}
          onChange={setRegions}
          mapProvider={mapProvider}
          onOpen={(region) =>
            setParams({ region: regionAddressKey(toHeatmapRegion(region)) })
          }
          getRegionStatus={getRegionStatus}
          onRegionRemoved={handleRegionRemoved}
          onRegionSaved={handleRegionSaved}
        />
      </Section>
    </div>
  )
}
