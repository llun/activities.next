'use client'

import {
  AlertTriangle,
  Ban,
  Check,
  ChevronRight,
  Clock,
  Globe,
  Hourglass,
  MapPin,
  Maximize,
  Pencil,
  Trash2
} from 'lucide-react'
import { FC, useId, useMemo, useState } from 'react'

import { GlModule, RegionMap } from '@/lib/components/fitness/RegionMap'
import { RegionMapKit } from '@/lib/components/fitness/RegionMapKit'
import { EmptyState } from '@/lib/components/surface/EmptyState'
import { useIsDarkTheme } from '@/lib/components/theme/useIsDarkTheme'
import { Button } from '@/lib/components/ui/button'
import { ConfirmDialog } from '@/lib/components/ui/confirm-dialog'
import { Input } from '@/lib/components/ui/input'
import {
  HeatmapRegion,
  LatLng,
  RectRegion,
  formatRectRegion,
  isOrientedRect,
  isRectInRange,
  isSerializableRect,
  serializeRegion
} from '@/lib/fitness/regions'
import { cn } from '@/lib/utils'
import {
  type PublicMapProvider,
  buildGlProviderOptions
} from '@/lib/utils/mapProvider'

/** A region plus a stable client id for list keys and edit targeting. */
export type PickerRegion = HeatmapRegion & { id: string }

/**
 * Per-region generation state, derived by the orchestrator from the heatmap that
 * matches the region under the current activity/period source. Each region owns
 * its own heatmap (one kept version), so the row surfaces that region's status.
 */
export type RegionDisplayState =
  | 'idle'
  | 'pending'
  | 'generating'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'cancelled'

export interface RegionDisplayStatus {
  state: RegionDisplayState
  /** 0–100 while generating, or null when the total is not yet known. */
  progressPercent?: number | null
  /** Pre-formatted relative time (e.g. "2h ago") for completed/partial rows. */
  generatedLabel?: string | null
}

const regionTitle = (region: PickerRegion) =>
  region.type === 'world' ? 'Whole world' : region.name || 'Map area'

// The states in which a region has, or is making, a heatmap.
const HEATMAP_STATES: ReadonlySet<RegionDisplayState> = new Set([
  'pending',
  'generating',
  'completed',
  'partial'
])

let regionUid = 0
const createRegionId = (): string =>
  `r${Date.now().toString(36)}${(regionUid++).toString(36)}`

/** Strips the client-only id (and other UI fields) for serialization. */
export const toHeatmapRegion = (region: PickerRegion): HeatmapRegion =>
  region.type === 'world'
    ? { type: 'world' }
    : { type: 'rect', name: region.name, nw: region.nw, se: region.se }

/** Attaches client ids to a deserialized region list (e.g. when loading a job). */
export const withRegionIds = (regions: HeatmapRegion[]): PickerRegion[] =>
  regions.map((region) => ({ ...region, id: createRegionId() }))

/** Keeps the first region for each canonical heatmap key, dropping later dupes. */
const dedupeByRegionKey = (regions: PickerRegion[]): PickerRegion[] => {
  const seen = new Set<string>()
  return regions.filter((region) => {
    const key = serializeRegion(toHeatmapRegion(region))
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

const clamp = (value: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, value))

const DEFAULT_BOX: { nw: LatLng; se: LatLng } = {
  nw: { lat: 53, lng: 3 },
  se: { lat: 50, lng: 7 }
}

interface CoordFieldProps {
  label: string
  /** Full accessible name (e.g. "Top-left latitude"); falls back to `label`. */
  srLabel?: string
  value: number
  min: number
  max: number
  suffix: string
  /** Id of a line that explains why the current value set is invalid. */
  describedBy?: string
  onChange: (value: number) => void
}

const formatCoordInput = (value: number): string =>
  Number.isFinite(value) ? value.toFixed(2) : ''

// Allows the empty string, a lone "-", and partial decimals ("5", "5.", "-5.2")
// so the value stays typeable; the final number is parsed/clamped on commit.
const PARTIAL_DECIMAL = /^-?[0-9]*\.?[0-9]*$/

const CoordField: FC<CoordFieldProps> = ({
  label,
  srLabel,
  value,
  min,
  max,
  suffix,
  describedBy,
  onChange
}) => {
  // Edit as a free-form string so partial input ("-", "5.") is typeable, and
  // only commit the parsed/clamped number on blur or Enter — committing on every
  // keystroke would clamp mid-typing and jerk the map view. A text input (not
  // type="number") is used because native number inputs silently drop partial
  // values like "-" or "5." from `event.target.value`.
  const [draft, setDraft] = useState(() => formatCoordInput(value))
  const [lastValue, setLastValue] = useState(value)
  if (value !== lastValue) {
    setLastValue(value)
    setDraft(formatCoordInput(value))
  }

  const commit = () => {
    const parsed = parseFloat(draft)
    if (Number.isNaN(parsed)) {
      setDraft(formatCoordInput(value))
      return
    }
    // Round before propagating so the parent state matches the displayed 2-dp
    // value (and the precision used by serialization/validation) exactly.
    const rounded = Number(clamp(parsed, min, max).toFixed(2))
    setDraft(rounded.toFixed(2))
    // An unchanged value (a blur caused by pressing on the map) is not a
    // commit, so it must not turn the area announcement back on mid-drag.
    if (rounded !== value) onChange(rounded)
  }

  return (
    <label className="flex flex-col gap-1">
      <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </span>
      <span className="relative">
        <Input
          type="text"
          inputMode="decimal"
          aria-label={srLabel ?? label}
          aria-describedby={describedBy}
          value={draft}
          onChange={(event) => {
            const next = event.target.value
            if (PARTIAL_DECIMAL.test(next)) setDraft(next)
          }}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              commit()
            }
          }}
          className="h-8 pr-7"
        />
        <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[11px] text-muted-foreground">
          {suffix}
        </span>
      </span>
    </label>
  )
}

interface RectComposerProps {
  initial?: RectRegion | null
  /** Which map backend renders the draw surface. */
  mapProvider: PublicMapProvider
  onCancel: () => void
  onSave: (rect: RectRegion) => void
}

const RectComposer: FC<RectComposerProps> = ({
  initial,
  mapProvider,
  onCancel,
  onSave
}) => {
  const [box, setBox] = useState<{ nw: LatLng; se: LatLng }>(
    initial ? { nw: { ...initial.nw }, se: { ...initial.se } } : DEFAULT_BOX
  )
  const [name, setName] = useState(initial?.name ?? '')
  const [mapUnavailable, setMapUnavailable] = useState(false)
  const areaErrorId = useId()
  // The area rule is read out only after a typed value is committed (blur or
  // Enter). A map drag redraws the box on every pointer move, and an
  // announcement there would interrupt the user with each new box.
  const [announceArea, setAnnounceArea] = useState(false)
  const setCorner = (
    corner: 'nw' | 'se',
    key: 'lat' | 'lng',
    value: number
  ) => {
    setAnnounceArea(true)
    setBox((current) => ({
      ...current,
      [corner]: { ...current[corner], [key]: value }
    }))
  }
  const setBoxFromMap = (next: { nw: LatLng; se: LatLng }) => {
    setAnnounceArea(false)
    setBox(next)
  }
  const drawn: RectRegion = { type: 'rect', nw: box.nw, se: box.se }
  // Corners the right way round, even if they meet — which is what separates
  // "you dragged it backwards" from "you dragged it too small". Every box this
  // composer can hold is already rounded to the serialization step (the map
  // hands back `boxFromPoints`, the fields commit through `toFixed(2)`), so a
  // box too small to survive rounding arrives here COLLAPSED: oriented, with no
  // extent. Branching on `isValidRect` instead would tell that user their
  // corners are the wrong way round, which is not what they did.
  const inRange = isRectInRange(drawn)
  const oriented = isOrientedRect(drawn)
  // Gated on what SERIALIZATION accepts, not merely on a well-formed box. A
  // rectangle thinner than the 0.01 degree step rounds onto a single coordinate
  // and has no canonical key of its own, so saving one takes the WORLD's key:
  // the row would be labelled as a small area while generating, displaying and
  // — through Share — publishing the actor's entire history.
  const valid = isSerializableRect(drawn)
  const areaMessage = !inRange
    ? 'Area must lie within ±90° latitude and ±180° longitude.'
    : oriented
      ? 'Area is too small — each side must span at least 0.01°.'
      : 'Top-left must be north-west of bottom-right.'

  // Apple renders through MapKit JS (a separate draw surface); Mapbox when a
  // token is configured; otherwise the keyless MapLibre + OpenFreeMap provider.
  // Either way a new area starts at the user's location. Keyed on the
  // descriptor's fields (not its object identity) so an inline prop literal
  // doesn't recreate the map on every parent render.
  // A theme change redraws the map on the matching basemap.
  const isDark = useIsDarkTheme()
  const providerType = mapProvider.type
  const providerAccessToken =
    mapProvider.type === 'mapbox' ? mapProvider.accessToken : undefined
  const glProvider = useMemo(() => {
    if (mapProvider.type === 'apple') return null
    const options = buildGlProviderOptions(mapProvider, 'outdoors', {
      dark: isDark
    })
    return {
      loadModule: () => options.loadModule() as Promise<GlModule>,
      mapOptions: options.mapOptions,
      providerLabel: options.label,
      customAttribution: options.customAttribution
    }
  }, [providerType, providerAccessToken, isDark])

  return (
    <div className="rounded-lg border bg-background p-3">
      <label className="mb-3 flex flex-col gap-1">
        <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
          Area name{' '}
          <span className="font-normal normal-case text-muted-foreground/70">
            (optional)
          </span>
        </span>
        <Input
          type="text"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="e.g. Veluwe loop"
          maxLength={80}
        />
      </label>

      {mapUnavailable ? (
        <div
          role="status"
          className="flex h-[120px] items-center justify-center rounded-lg border bg-muted/40 px-3 text-center text-xs text-muted-foreground"
        >
          Map unavailable — enter the corner coordinates below.
        </div>
      ) : glProvider ? (
        <RegionMap
          box={box}
          onChange={setBoxFromMap}
          loadModule={glProvider.loadModule}
          mapOptions={glProvider.mapOptions}
          providerLabel={glProvider.providerLabel}
          customAttribution={glProvider.customAttribution}
          centerOnUser={!initial}
          onUnavailable={() => setMapUnavailable(true)}
        />
      ) : (
        <RegionMapKit
          box={box}
          onChange={setBoxFromMap}
          centerOnUser={!initial}
          onUnavailable={() => setMapUnavailable(true)}
        />
      )}

      <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2.5">
        <div className="col-span-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          <MapPin className="size-3" /> Top-left (NW)
        </div>
        <CoordField
          label="Latitude"
          srLabel="Top-left latitude"
          value={box.nw.lat}
          min={-90}
          max={90}
          suffix="°N"
          describedBy={!valid ? areaErrorId : undefined}
          onChange={(value) => setCorner('nw', 'lat', value)}
        />
        <CoordField
          label="Longitude"
          srLabel="Top-left longitude"
          value={box.nw.lng}
          min={-180}
          max={180}
          suffix="°E"
          describedBy={!valid ? areaErrorId : undefined}
          onChange={(value) => setCorner('nw', 'lng', value)}
        />
        <div className="col-span-2 mt-1 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          <MapPin className="size-3" /> Bottom-right (SE)
        </div>
        <CoordField
          label="Latitude"
          srLabel="Bottom-right latitude"
          value={box.se.lat}
          min={-90}
          max={90}
          suffix="°N"
          describedBy={!valid ? areaErrorId : undefined}
          onChange={(value) => setCorner('se', 'lat', value)}
        />
        <CoordField
          label="Longitude"
          srLabel="Bottom-right longitude"
          value={box.se.lng}
          min={-180}
          max={180}
          suffix="°E"
          describedBy={!valid ? areaErrorId : undefined}
          onChange={(value) => setCorner('se', 'lng', value)}
        />
      </div>

      {!valid && (
        <p id={areaErrorId} className="mt-2 text-xs text-destructive-text">
          {areaMessage}
        </p>
      )}
      <div aria-live="polite" className="sr-only">
        {!valid && announceArea ? areaMessage : ''}
      </div>

      <div className="mt-3 flex justify-end gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!valid}
          onClick={() =>
            onSave({
              type: 'rect',
              name: name.trim() || undefined,
              nw: box.nw,
              se: box.se
            })
          }
        >
          {initial ? 'Save area' : 'Add area'}
        </Button>
      </div>
    </div>
  )
}

/** Inline status atom for a region row — mirrors the per-region heatmap state. */
const RegionStatus: FC<{ status: RegionDisplayStatus }> = ({ status }) => {
  switch (status.state) {
    case 'generating':
      return (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-info-text">
          <Hourglass className="size-3" />
          {status.progressPercent == null
            ? 'Generating…'
            : `Generating… ${status.progressPercent}%`}
        </span>
      )
    case 'pending':
      return (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
          <Clock className="size-3" />
          Queued
        </span>
      )
    case 'failed':
      return (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-destructive-text">
          <AlertTriangle className="size-3" />
          Failed
        </span>
      )
    case 'partial':
      return (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-warning-text">
          <AlertTriangle className="size-3" />
          {status.generatedLabel
            ? `Partial · ${status.generatedLabel}`
            : 'Partial'}
        </span>
      )
    case 'completed':
      return (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-success-text">
          <Check className="size-3" />
          {status.generatedLabel
            ? `Generated ${status.generatedLabel}`
            : 'Generated'}
        </span>
      )
    case 'cancelled':
      return (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
          <Ban className="size-3" />
          Canceled
        </span>
      )
    default:
      return (
        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
          <Clock className="size-3" />
          Not generated
        </span>
      )
  }
}

interface RegionRowProps {
  region: PickerRegion
  status?: RegionDisplayStatus | null
  onOpen?: (region: PickerRegion) => void
  onEdit: () => void
  onRemove: () => void
}

const RegionRow: FC<RegionRowProps> = ({
  region,
  status,
  onOpen,
  onEdit,
  onRemove
}) => {
  const isWorld = region.type === 'world'
  const clickable = Boolean(onOpen)
  const title = regionTitle(region)
  const subtitle = isWorld
    ? 'Entire globe — every recorded activity'
    : formatRectRegion(region)

  const content = (
    <>
      <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
        {isWorld ? (
          <Globe className="size-4" />
        ) : (
          <Maximize className="size-4" />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="truncate text-sm font-medium">{title}</span>
          {status && <RegionStatus status={status} />}
        </span>
        <span className="block truncate text-[11px] text-muted-foreground">
          {subtitle}
        </span>
      </span>
    </>
  )

  return (
    <div
      className={cn(
        'group flex items-center gap-2.5 rounded-lg border bg-background p-2.5 transition-colors',
        clickable && 'hover:border-primary/50 hover:bg-primary/[0.04]'
      )}
    >
      {clickable ? (
        <button
          type="button"
          onClick={() => onOpen?.(region)}
          aria-label={`Open ${title} heatmap`}
          className="flex min-w-0 flex-1 items-center gap-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {content}
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          {content}
        </div>
      )}
      {!isWorld && (
        <button
          type="button"
          onClick={onEdit}
          aria-label="Edit area"
          className="flex size-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Pencil className="size-3.5" />
        </button>
      )}
      <button
        type="button"
        onClick={onRemove}
        aria-label={isWorld ? 'Remove region' : 'Remove area'}
        className="flex size-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Trash2 className="size-3.5" />
      </button>
      {clickable && (
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
      )}
    </div>
  )
}

interface HeatmapRegionPickerProps {
  value: PickerRegion[]
  onChange: (regions: PickerRegion[]) => void
  /** Which map backend renders the draw surface. */
  mapProvider: PublicMapProvider
  /** Opens a region's own heatmap page. When omitted, rows are not clickable. */
  onOpen?: (region: PickerRegion) => void
  /** Per-region heatmap status under the current activity/period source. */
  getRegionStatus?: (region: PickerRegion) => RegionDisplayStatus | null
  /** Fired after a region leaves the list, so its cached heatmap can be pruned. */
  onRegionRemoved?: (region: PickerRegion) => void
  /**
   * Fired after a drawn area is added or edited, with the saved region (carrying
   * its current `name`). Lets the orchestrator persist the label so it survives
   * a reload instead of reverting to the generic "Map area".
   */
  onRegionSaved?: (region: PickerRegion) => void
}

interface ComposerState {
  editId: string | null
}

export const HeatmapRegionPicker: FC<HeatmapRegionPickerProps> = ({
  value,
  onChange,
  mapProvider,
  onOpen,
  getRegionStatus,
  onRegionRemoved,
  onRegionSaved
}) => {
  const [composer, setComposer] = useState<ComposerState | null>(null)
  const hasWorld = value.some((region) => region.type === 'world')

  // Each region owns its own heatmap now, so the whole world and drawn areas
  // coexist in the list — adding one no longer collapses the others.
  const addWorld = () => {
    if (hasWorld) return
    onChange([...value, { id: createRegionId(), type: 'world' }])
  }
  const removeRegion = (id: string) => {
    const removed = value.find((region) => region.id === id)
    onChange(value.filter((region) => region.id !== id))
    if (removed) onRegionRemoved?.(removed)
  }
  // A region with a heatmap (made, partly made or on its way) asks first:
  // removing it deletes the heatmap, which takes a full regeneration to get
  // back. One with nothing generated goes at once.
  const [confirmingRemove, setConfirmingRemove] = useState<PickerRegion | null>(
    null
  )
  const [removeOpen, setRemoveOpen] = useState(false)
  const requestRemove = (region: PickerRegion) => {
    const state = getRegionStatus?.(region)?.state
    if (state && HEATMAP_STATES.has(state)) {
      setConfirmingRemove(region)
      setRemoveOpen(true)
      return
    }
    removeRegion(region.id)
  }
  const removeTitle = confirmingRemove ? regionTitle(confirmingRemove) : ''
  const removeNoun =
    confirmingRemove?.type === 'world' ? 'Remove region' : 'Remove area'

  const saveRect = (rect: RectRegion) => {
    const savedRegion: PickerRegion = composer?.editId
      ? { ...rect, id: composer.editId }
      : { ...rect, id: createRegionId() }
    const next = composer?.editId
      ? value.map((region) =>
          region.id === composer.editId ? savedRegion : region
        )
      : [...value, savedRegion]
    // Drop regions that collapse to the same canonical key — each region owns one
    // heatmap, so a duplicate would share (and fight over) a single cache row
    // (removing one would soft-delete the cache the survivor still points at).
    const deduped = dedupeByRegionKey(next)
    onChange(deduped)
    setComposer(null)
    // Persist the label by region key (idempotent; a blank name clears it) — but
    // only when the saved region actually survived the dedupe. Otherwise a draw
    // that collapsed onto an existing region would overwrite that region's stored
    // name with the dropped draw's name (a session-vs-reload mismatch).
    if (deduped.some((region) => region.id === savedRegion.id)) {
      onRegionSaved?.(savedRegion)
    }
  }

  const editingRegion =
    composer?.editId != null
      ? value.find((region) => region.id === composer.editId)
      : null
  const editingRect =
    editingRegion && editingRegion.type === 'rect' ? editingRegion : null

  return (
    <div className="space-y-2.5">
      <ConfirmDialog
        open={removeOpen}
        title={`Remove “${removeTitle}”?`}
        description="Its heatmap is deleted, and getting it back means generating it again from all your activities."
        confirmLabel={removeNoun}
        destructive
        onCancel={() => setRemoveOpen(false)}
        onConfirm={() => {
          setRemoveOpen(false)
          if (confirmingRemove) removeRegion(confirmingRemove.id)
        }}
      />
      {value.length > 0 && (
        <div className="space-y-1.5">
          {value.map((region) => (
            <RegionRow
              key={region.id}
              region={region}
              status={getRegionStatus?.(region)}
              onOpen={onOpen}
              onEdit={() => setComposer({ editId: region.id })}
              onRemove={() => requestRemove(region)}
            />
          ))}
        </div>
      )}

      {value.length === 0 && !composer && (
        <EmptyState icon={Globe} title="No regions yet">
          Add the whole world, or draw an area on the map.
        </EmptyState>
      )}

      {composer ? (
        <RectComposer
          initial={editingRect}
          mapProvider={mapProvider}
          onCancel={() => setComposer(null)}
          onSave={saveRect}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={addWorld}
            disabled={hasWorld}
          >
            <Globe className="size-3.5" /> Whole world
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setComposer({ editId: null })}
          >
            <Maximize className="size-3.5" /> Draw area on map
          </Button>
        </div>
      )}
    </div>
  )
}
