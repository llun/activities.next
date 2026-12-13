'use client'

import { Clock, MapPin, TrendingDown, TrendingUp } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { FC, useMemo, useReducer, useRef, useState } from 'react'

import { PlannerToolbar } from '@/app/(timeline)/fitness/routes/planner/PlannerToolbar'
import { SaveRouteDialog } from '@/app/(timeline)/fitness/routes/planner/SaveRouteDialog'
import {
  WaypointList,
  getWaypointLabel
} from '@/app/(timeline)/fitness/routes/planner/WaypointList'
import {
  buildRouteDocument,
  getDisplayPoints,
  getSnapKey,
  loadRouteDocument,
  splitLegPoints
} from '@/app/(timeline)/fitness/routes/planner/plannerLegs'
import {
  PlannerLeg,
  canRedo,
  canUndo,
  createPlannerState,
  plannerReducer
} from '@/app/(timeline)/fitness/routes/planner/plannerState'
import {
  buildRouteFromFile,
  getRouteFileErrorMessage,
  readRouteFile
} from '@/app/(timeline)/fitness/routes/planner/readRouteFile'
import { findTapTarget } from '@/app/(timeline)/fitness/routes/planner/routeHitTest'
import { usePlannerLegs } from '@/app/(timeline)/fitness/routes/planner/usePlannerLegs'
import {
  createFitnessPlannedRoute,
  updateFitnessPlannedRoute
} from '@/lib/client'
import { BackLink } from '@/lib/components/back-link'
import { PlannedRouteElevationChart } from '@/lib/components/fitness/PlannedRouteElevationChart'
import { PlannedRouteMapView } from '@/lib/components/fitness/PlannedRouteMapView'
import type {
  PlannedRouteMapFocus,
  PlannedRouteMapLine,
  PlannedRouteMapMarker,
  PlannedRouteMapTap
} from '@/lib/components/fitness/plannedRouteMapTypes'
import { ResizableMapContainer } from '@/lib/components/map/ResizableMapContainer'
import { PageHeader } from '@/lib/components/page-header'
import { useUnsavedChangesGuard } from '@/lib/components/settings/profile/useUnsavedChangesGuard'
import { Alert } from '@/lib/components/surface/Alert'
import { Frame } from '@/lib/components/surface/Frame'
import { Section } from '@/lib/components/surface/Section'
import { StatCell } from '@/lib/components/surface/StatCell'
import { StatStrip } from '@/lib/components/surface/StatStrip'
import { Button } from '@/lib/components/ui/button'
import { ConfirmDialog } from '@/lib/components/ui/confirm-dialog'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/lib/components/ui/dropdown-menu'
import {
  buildElevationProfile,
  getElevationGainLoss,
  getSmoothedElevationProfile
} from '@/lib/fitness/plannedRoute/elevation'
import { estimateMovingSeconds } from '@/lib/fitness/plannedRoute/estimate'
import {
  encodeLeg,
  getPointsDistanceMeters
} from '@/lib/fitness/plannedRoute/geometry'
import {
  getPlannedRouteLimit,
  getPlannedRouteLimitMessage
} from '@/lib/fitness/plannedRoute/limits'
import { formatPlannedRouteSeconds } from '@/lib/fitness/plannedRoute/summary'
import {
  PlannedRouteDocument,
  PlannedRouteSport,
  isPlannedRouteSport
} from '@/lib/fitness/plannedRoute/types'
import {
  formatFitnessDistance,
  formatFitnessElevation
} from '@/lib/utils/fitness'
import type { PublicMapProvider } from '@/lib/utils/mapProvider'

export interface RoutePlannerProps {
  mapProvider: PublicMapProvider
  routingEnabled: boolean
  /** The owner's average speed per sport, metres per second. */
  speeds: Partial<Record<PlannedRouteSport, number>>
  /** The saved route being edited; a new route when left out. */
  initial?: {
    id: string
    name: string
    description: string | null
    sport: string
    route: PlannedRouteDocument
  }
}

// Same options as the heatmap region picker's locate.
const LOCATE_OPTIONS: PositionOptions = {
  enableHighAccuracy: false,
  timeout: 8000,
  maximumAge: 600000
}

const LINE_STYLES = {
  ready: 'solid',
  straight: 'solid',
  file: 'solid',
  failed: 'dashed',
  pending: 'pending'
} as const

const ROUTES_PATH = '/fitness/routes'

export const RoutePlanner: FC<RoutePlannerProps> = ({
  mapProvider,
  routingEnabled,
  speeds,
  initial
}) => {
  const router = useRouter()
  const [loaded] = useState(() =>
    initial
      ? loadRouteDocument(
          initial.route,
          isPlannedRouteSport(initial.sport) ? initial.sport : 'ride'
        )
      : null
  )
  const [state, dispatch] = useReducer(
    plannerReducer,
    {
      route: loaded?.route,
      manual: !routingEnabled,
      sport: isPlannedRouteSport(initial?.sport) ? initial.sport : undefined
    },
    createPlannerState
  )
  const route = state.present
  const { resolved, isPending, failedCount, setSnap, addFile, retryFailed } =
    usePlannerLegs({
      route,
      routingEnabled,
      initial: loaded ? { snaps: loaded.snaps, files: loaded.files } : undefined
    })

  // The route as it was last loaded or saved: undoing back to it is clean.
  const [savedRoute, setSavedRoute] = useState(route)
  const dirty = route !== savedRoute
  const guard = useUnsavedChangesGuard(dirty)

  const nonce = useRef(1)
  const nextNonce = () => (nonce.current += 1)
  const idCounter = useRef(0)
  const nextId = (prefix: string) => `${prefix}-${(idCounter.current += 1)}`

  const [focus, setFocus] = useState<PlannedRouteMapFocus | null>(
    loaded ? { type: 'fit', nonce: 1 } : null
  )
  const [menu, setMenu] = useState<{
    index: number
    x: number
    y: number
  } | null>(null)
  const [confirmingClear, setConfirmingClear] = useState(false)
  const [pendingSport, setPendingSport] = useState<PlannedRouteSport | null>(
    null
  )
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [locationError, setLocationError] = useState(false)
  const [suggestedName, setSuggestedName] = useState<string | null>(null)
  const [isSaveOpen, setIsSaveOpen] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  const displayPoints = useMemo(
    () => getDisplayPoints(route, resolved),
    [route, resolved]
  )
  const count = route.points.length

  // Memoised so the map redraws only when the route or its geometry changes.
  const markers = useMemo(
    () =>
      displayPoints.map((point, index): PlannedRouteMapMarker => ({
        lat: point.lat,
        lng: point.lng,
        role:
          index === 0
            ? 'start'
            : index === displayPoints.length - 1
              ? 'end'
              : 'via'
      })),
    [displayPoints]
  )
  const lines = useMemo(
    () =>
      resolved.map((leg, index): PlannedRouteMapLine => ({
        key: String(index),
        points: leg.points,
        style: LINE_STYLES[leg.state]
      })),
    [resolved]
  )

  const totals = useMemo(() => {
    const legDistances = resolved.map((leg) =>
      getPointsDistanceMeters(leg.points)
    )
    const distance = legDistances.reduce((sum, value) => sum + value, 0)
    // Pending stretches count as the straight lines they are drawn as.
    const profile = buildElevationProfile({
      version: 1,
      waypoints: [],
      legs: resolved.map((leg) => encodeLeg('straight', leg.points))
    })
    return {
      legDistances,
      distance,
      elevation: getElevationGainLoss(profile),
      profile: getSmoothedElevationProfile(profile),
      seconds: estimateMovingSeconds(distance, route.sport, speeds)
    }
  }, [resolved, route.sport, speeds])
  // The API refuses a route over a limit; say which one before Save is tried.
  const limit = useMemo(
    () =>
      getPlannedRouteLimit({
        waypoints: route.points,
        legs: resolved.map((leg) => leg.points)
      }),
    [route.points, resolved]
  )

  const applySport = (sport: PlannedRouteSport) => {
    if (!routingEnabled) {
      // Nothing can be routed again: keep the drawn stretches for the new sport.
      resolved.forEach((leg, index) => {
        if (leg.state !== 'ready') return
        setSnap(
          getSnapKey(sport, route.points[index], route.points[index + 1]),
          leg.points
        )
      })
    }
    dispatch({ type: 'setSport', sport })
  }
  const handleSportChange = (sport: PlannedRouteSport) => {
    if (routingEnabled && route.legs.some((leg) => leg.kind === 'snapped')) {
      setPendingSport(sport)
    } else {
      applySport(sport)
    }
  }

  const reverse = () => {
    if (!routingEnabled) {
      // The snap key has a direction. Nothing can be routed the way back, so
      // keep each drawn stretch for it; with routing on it is asked for again,
      // as a one-way street may not run backwards.
      resolved.forEach((leg, index) => {
        if (leg.state !== 'ready') return
        setSnap(
          getSnapKey(route.sport, route.points[index + 1], route.points[index]),
          [...leg.points].reverse()
        )
      })
    }
    dispatch({ type: 'reverse' })
  }

  const deletePoint = (index: number) =>
    dispatch({ type: 'deletePoint', index })
  const endAt = (index: number) => dispatch({ type: 'endAt', index })
  const setStraight = (index: number, straight: boolean) =>
    dispatch({ type: 'setLegStraight', legIndex: index - 1, straight })

  const insertOnLeg = (legIndex: number, at: { lat: number; lng: number }) => {
    const leg = resolved[legIndex]
    const from = route.points[legIndex]
    const to = route.points[legIndex + 1]
    if (leg.state === 'ready' || leg.state === 'file') {
      const { before, after } = splitLegPoints(leg.points, at)
      const vertex = before[before.length - 1]
      const point = { lat: vertex.lat, lng: vertex.lng }
      let legs: [PlannerLeg, PlannerLeg]
      if (leg.state === 'ready') {
        setSnap(getSnapKey(route.sport, from, point), before)
        setSnap(getSnapKey(route.sport, point, to), after)
        legs = [{ kind: 'snapped' }, { kind: 'snapped' }]
      } else {
        // The resolved points are already in display order.
        const ids = [nextId('split'), nextId('split')]
        addFile(ids[0], before)
        addFile(ids[1], after)
        legs = [
          { kind: 'file', id: ids[0], reversed: false },
          { kind: 'file', id: ids[1], reversed: false }
        ]
      }
      dispatch({ type: 'insertPoint', legIndex, point, legs })
      return
    }
    const kind = leg.state === 'straight' ? 'straight' : 'snapped'
    dispatch({
      type: 'insertPoint',
      legIndex,
      point: at,
      legs: [{ kind }, { kind }]
    })
  }

  const handleTap = (tap: PlannedRouteMapTap) => {
    const target = findTapTarget({
      tap: tap.point,
      toleranceMeters: tap.toleranceMeters,
      markers: displayPoints,
      legs: resolved
    })
    if (target.type === 'marker') {
      setMenu({ index: target.index, x: tap.client.x, y: tap.client.y })
    } else if (target.type === 'leg') {
      insertOnLeg(target.legIndex, target.point)
    } else {
      dispatch({ type: 'addPoint', point: tap.point })
    }
  }

  const handleUpload = async (file: File) => {
    const result = await readRouteFile(file)
    if (!result.ok) {
      setUploadError(getRouteFileErrorMessage(result.error))
      return
    }
    setUploadError(null)
    const built = buildRouteFromFile(result.points, route.sport, nextId('file'))
    for (const [id, points] of built.files) addFile(id, points)
    dispatch({ type: 'replace', route: built.route })
    // The name goes with the route the upload replaces, so a later file's name
    // (or none) replaces an earlier one. A saved route keeps its own name.
    setSuggestedName(result.name)
    setFocus({ type: 'fit', nonce: nextNonce() })
  }

  const handleLocate = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setLocationError(true)
      return
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLocationError(false)
        setFocus({
          type: 'center',
          point: {
            lat: position.coords.latitude,
            lng: position.coords.longitude
          },
          nonce: nextNonce()
        })
      },
      () => setLocationError(true),
      LOCATE_OPTIONS
    )
  }

  const handleSave = async (values: {
    name: string
    description: string | null
  }) => {
    setSaveError(null)
    const document = buildRouteDocument(route, resolved)
    if (!document) {
      setSaveError('A stretch is still being snapped. Try again in a moment.')
      return
    }
    try {
      const input = { ...values, sport: route.sport, route: document }
      const saved = initial
        ? await updateFitnessPlannedRoute(initial.id, input)
        : await createFitnessPlannedRoute(input)
      setSavedRoute(route)
      guard.allowNavigation()
      setIsSaveOpen(false)
      router.push(`${ROUTES_PATH}/${encodeURIComponent(saved.id)}`)
      router.refresh()
    } catch (error) {
      setSaveError(
        error instanceof Error ? error.message : 'Failed to save the route.'
      )
    }
  }

  const cancelHref = initial
    ? `${ROUTES_PATH}/${encodeURIComponent(initial.id)}`
    : ROUTES_PATH
  const menuIndex = menu && menu.index < count ? menu.index : null

  return (
    <div className="space-y-6">
      <BackLink href={ROUTES_PATH} accessibleName="Back to routes" />
      <PageHeader
        title={initial ? 'Edit route' : 'New route'}
        actions={
          <>
            <Button variant="outline" asChild>
              <Link href={cancelHref}>Cancel</Link>
            </Button>
            <Button
              type="button"
              disabled={count < 2 || isPending || limit !== null}
              onClick={() => {
                setSaveError(null)
                setIsSaveOpen(true)
              }}
            >
              Save route
            </Button>
          </>
        }
      />

      {initial && !loaded ? (
        <Alert title="This saved route could not be read.">
          The planner starts empty. Saving replaces the stored route.
        </Alert>
      ) : null}
      {uploadError ? <Alert title={uploadError} /> : null}
      {limit ? <Alert title={getPlannedRouteLimitMessage(limit)} /> : null}
      {saveError && !isSaveOpen ? <Alert title={saveError} /> : null}
      {locationError ? (
        <Alert tone="warning" title="Your location is not available." />
      ) : null}
      {failedCount > 0 ? (
        <Alert
          tone="warning"
          title={`${failedCount} ${failedCount === 1 ? 'stretch' : 'stretches'} could not be snapped to roads and ${failedCount === 1 ? 'is' : 'are'} drawn as straight dashed lines.`}
          onRetry={retryFailed}
        />
      ) : null}

      <Frame className="overflow-hidden">
        <PlannerToolbar
          sport={route.sport}
          manual={state.manual}
          routingEnabled={routingEnabled}
          canUndo={canUndo(state)}
          canRedo={canRedo(state)}
          canReverse={count >= 2}
          canClear={count > 0}
          onSportChange={handleSportChange}
          onManualChange={(manual) => dispatch({ type: 'setManual', manual })}
          onUpload={(file) => void handleUpload(file)}
          onUndo={() => dispatch({ type: 'undo' })}
          onRedo={() => dispatch({ type: 'redo' })}
          onReverse={reverse}
          onClear={() => {
            // A lone point is one tap to put back; a drawn route asks first.
            if (count >= 2) setConfirmingClear(true)
            else dispatch({ type: 'clear' })
          }}
          onLocate={handleLocate}
        />
        <ResizableMapContainer
          defaultHeight={500}
          minHeight={320}
          maxHeight={800}
        >
          <PlannedRouteMapView
            mapProvider={mapProvider}
            editable
            ariaLabel="Route map"
            lines={lines}
            markers={markers}
            focus={focus}
            onTap={handleTap}
            onMarkerDragEnd={(index, point) =>
              dispatch({ type: 'movePoint', index, point })
            }
            className="h-full w-full"
          />
        </ResizableMapContainer>
        <p className="border-t px-4 py-2 text-xs text-muted-foreground">
          Click the map to add a point. Drag a point to move it, or click the
          line to add one in between.
        </p>
        <StatStrip
          variant="summary"
          columns={4}
          className="rounded-none border-0 border-t"
        >
          <StatCell
            label="Distance"
            icon={MapPin}
            value={formatFitnessDistance(totals.distance)}
          />
          <StatCell
            label="Elev gain"
            icon={TrendingUp}
            value={
              totals.elevation
                ? formatFitnessElevation(totals.elevation.gainMeters, {
                    fallback: '0 m'
                  })
                : null
            }
          />
          <StatCell
            label="Elev loss"
            icon={TrendingDown}
            value={
              totals.elevation
                ? formatFitnessElevation(totals.elevation.lossMeters, {
                    fallback: '0 m'
                  })
                : null
            }
          />
          <StatCell
            label="Est. moving time"
            icon={Clock}
            value={formatPlannedRouteSeconds(totals.seconds)}
          />
        </StatStrip>
        <PlannedRouteElevationChart
          profile={totals.profile}
          className="border-t px-4 py-3"
        />
      </Frame>

      <Section title="Waypoints" meta={count}>
        <WaypointList
          count={count}
          legs={route.legs}
          legDistances={totals.legDistances}
          routingEnabled={routingEnabled}
          onDelete={deletePoint}
          onEndAt={endAt}
          onStraightChange={setStraight}
        />
      </Section>

      <DropdownMenu
        open={menuIndex !== null}
        onOpenChange={(open) => {
          if (!open) setMenu(null)
        }}
      >
        <DropdownMenuTrigger asChild>
          {/* An invisible anchor at the tap; the menu is named by its text. */}
          <span
            aria-hidden
            className="pointer-events-none fixed size-0 overflow-hidden"
            style={{ left: menu?.x ?? 0, top: menu?.y ?? 0 }}
          >
            {menuIndex !== null ? getWaypointLabel(menuIndex, count) : null}
          </span>
        </DropdownMenuTrigger>
        {menuIndex !== null ? (
          <DropdownMenuContent
            align="start"
            onCloseAutoFocus={(event) => event.preventDefault()}
          >
            <DropdownMenuItem
              variant="destructive"
              onSelect={() => deletePoint(menuIndex)}
            >
              Delete point
            </DropdownMenuItem>
            {menuIndex < count - 1 ? (
              <DropdownMenuItem onSelect={() => endAt(menuIndex)}>
                End route here
              </DropdownMenuItem>
            ) : null}
            {menuIndex > 0 && routingEnabled ? (
              <DropdownMenuCheckboxItem
                checked={route.legs[menuIndex - 1]?.kind === 'straight'}
                onCheckedChange={(checked) => setStraight(menuIndex, checked)}
              >
                Straight line to here
              </DropdownMenuCheckboxItem>
            ) : null}
          </DropdownMenuContent>
        ) : null}
      </DropdownMenu>

      <SaveRouteDialog
        open={isSaveOpen}
        initialName={initial?.name ?? suggestedName ?? ''}
        initialDescription={initial?.description ?? ''}
        error={saveError}
        onOpenChange={setIsSaveOpen}
        onSave={handleSave}
      />

      <ConfirmDialog
        open={confirmingClear}
        title={`Clear all ${count} points?`}
        description="The whole route is removed from the map. Undo brings it back."
        confirmLabel="Clear route"
        destructive
        onCancel={() => setConfirmingClear(false)}
        onConfirm={() => {
          dispatch({ type: 'clear' })
          setConfirmingClear(false)
        }}
      />

      <ConfirmDialog
        open={pendingSport !== null}
        title="Switch sport?"
        description="Snapped stretches are routed again for the new sport."
        cancelLabel="Keep sport"
        confirmLabel="Switch"
        onCancel={() => setPendingSport(null)}
        onConfirm={() => {
          if (pendingSport) applySport(pendingSport)
          setPendingSport(null)
        }}
      />

      <ConfirmDialog
        open={guard.pending}
        title="Discard changes?"
        description="Your route has unsaved changes, and they will be lost."
        cancelLabel="Keep editing"
        confirmLabel="Discard"
        destructive
        onCancel={guard.keepEditing}
        onConfirm={guard.discard}
      />
    </div>
  )
}
