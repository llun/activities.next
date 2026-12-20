'use client'

import {
  AlertTriangle,
  ArrowLeft,
  Ban,
  Check,
  Clock,
  Flame,
  Globe,
  Hourglass,
  Loader2,
  Maximize,
  Pencil,
  RefreshCw
} from 'lucide-react'
import { FC, ReactNode, useEffect, useRef, useState } from 'react'

import { FitnessRouteHeatmapData } from '@/lib/client'
import { PickerRegion } from '@/lib/components/fitness/HeatmapRegionPicker'
import { HeatmapShareEmbed } from '@/lib/components/fitness/HeatmapShareEmbed'
import { RouteHeatmapMap } from '@/lib/components/fitness/RouteHeatmapMap'
import type { HeatmapFilterMenuOption } from '@/lib/components/fitness/heatmapFilterMenus'
import type { HeatmapTileFetcher } from '@/lib/components/fitness/useHeatmapTiles'
import { ResizableMapContainer } from '@/lib/components/map/ResizableMapContainer'
import { Alert } from '@/lib/components/surface/Alert'
import { Frame } from '@/lib/components/surface/Frame'
import { SkeletonBar } from '@/lib/components/surface/Skeleton'
import { Button } from '@/lib/components/ui/button'
import { Select } from '@/lib/components/ui/select'
import { formatRectRegion } from '@/lib/fitness/regions'
import { formatRelativeTime } from '@/lib/fitness/relativeTime'
import { cn } from '@/lib/utils'
import type { PublicMapProvider } from '@/lib/utils/mapProvider'

const numberFormatter = new Intl.NumberFormat()
const formatCount = (value: number): string => numberFormatter.format(value)

const formatDuration = (startMs: number, endMs: number): string | null => {
  if (
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    endMs <= startMs
  ) {
    return null
  }
  const seconds = Math.max(1, Math.round((endMs - startMs) / 1000))
  return seconds < 60
    ? `${seconds}s`
    : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

/** Display-only generation state for the detail page (mirrors the picker atom). */
type TaskState =
  'pending' | 'generating' | 'completed' | 'partial' | 'failed' | 'cancelled'

const KNOWN_TASK_STATES: readonly TaskState[] = [
  'pending',
  'generating',
  'completed',
  'partial',
  'failed',
  'cancelled'
]

const resolveTaskState = (heatmap: FitnessRouteHeatmapData): TaskState => {
  if (heatmap.status === 'completed') {
    return heatmap.isPartial ? 'partial' : 'completed'
  }
  // `status` is typed as a bare string at the client boundary, so guard against
  // an unexpected value rather than indexing TASK_META with an unknown key.
  return KNOWN_TASK_STATES.includes(heatmap.status as TaskState)
    ? (heatmap.status as TaskState)
    : 'pending'
}

interface TaskMeta {
  icon: ReactNode
  label: string
  className: string
}

const TASK_META: Record<TaskState, TaskMeta> = {
  generating: {
    icon: <Hourglass className="size-3.5" />,
    label: 'Generating…',
    className: 'text-info-text'
  },
  pending: {
    icon: <Clock className="size-3.5" />,
    label: 'Queued',
    className: 'text-muted-foreground'
  },
  completed: {
    icon: <Check className="size-3.5" />,
    label: 'Completed',
    className: 'text-success-text'
  },
  partial: {
    icon: <AlertTriangle className="size-3.5" />,
    label: 'Partial',
    className: 'text-warning-text'
  },
  failed: {
    icon: <AlertTriangle className="size-3.5" />,
    label: 'Failed',
    className: 'text-destructive-text'
  },
  cancelled: {
    icon: <Ban className="size-3.5" />,
    label: 'Canceled',
    className: 'text-muted-foreground'
  }
}

interface GenerationTaskRowProps {
  heatmap: FitnessRouteHeatmapData
  progressPercent: number | null
  currentTime: number
  isRetrying: boolean
  isCancelling: boolean
  onRetry: () => void
  onCancel: () => void
}

// The backend keeps a single heatmap row per region key (one kept version), so
// this renders that row as the region's current/most-recent generation run —
// the attempt log, not a full multi-run history.
const GenerationTaskRow: FC<GenerationTaskRowProps> = ({
  heatmap,
  progressPercent,
  currentTime,
  isRetrying,
  isCancelling,
  onRetry,
  onCancel
}) => {
  const state = resolveTaskState(heatmap)
  const meta = TASK_META[state]
  const canRetry =
    state === 'failed' || state === 'partial' || state === 'cancelled'
  const canCancel = state === 'generating' || state === 'pending'
  const isTerminal =
    state === 'completed' || state === 'partial' || state === 'failed'
  const startedLabel = formatRelativeTime(currentTime - heatmap.createdAt)
  const duration = isTerminal
    ? formatDuration(heatmap.createdAt, heatmap.updatedAt)
    : null

  return (
    <div className="flex items-start gap-3 border-b py-3 last:border-b-0">
      <span
        className={cn(
          'mt-0.5 inline-flex items-center gap-1.5 text-xs font-medium',
          meta.className
        )}
      >
        {meta.icon}
        <span className="whitespace-nowrap">
          {state === 'generating' && progressPercent != null
            ? `Generating… ${progressPercent}%`
            : meta.label}
        </span>
      </span>
      <div className="min-w-0 flex-1">
        {state === 'generating' && (
          <span
            className="mt-1 block h-1.5 w-full max-w-[220px] overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-label="Heatmap generation progress"
            aria-valuemin={0}
            aria-valuemax={100}
            {...(progressPercent == null
              ? {}
              : { 'aria-valuenow': progressPercent })}
          >
            <span
              className={cn(
                'block h-full rounded-full bg-info-text transition-[width] duration-500',
                progressPercent == null && 'w-1/3 animate-pulse'
              )}
              style={
                progressPercent == null
                  ? undefined
                  : { width: `${progressPercent}%` }
              }
            />
          </span>
        )}
        {state === 'failed' && heatmap.error && (
          <div className="text-[11px] text-destructive-text">
            {heatmap.error}
          </div>
        )}
        <div className="mt-0.5 text-[11px] text-muted-foreground">
          Started {startedLabel}
          {duration ? ` · took ${duration}` : ''}
        </div>
      </div>
      {canCancel && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 shrink-0 px-2.5 text-xs"
          disabled={isCancelling}
          onClick={onCancel}
        >
          <Ban className={cn('size-3', isCancelling && 'animate-pulse')} />
          Cancel
        </Button>
      )}
      {canRetry && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 shrink-0 px-2.5 text-xs"
          disabled={isRetrying}
          onClick={onRetry}
        >
          <RefreshCw className={cn('size-3', isRetrying && 'animate-spin')} />
          {state === 'partial' ? 'Resume' : 'Retry'}
        </Button>
      )}
    </div>
  )
}

interface EditableRegionNameProps {
  /** Current area name; falls back to the generic "Map area" placeholder. */
  value?: string
  /**
   * Fired with the trimmed, changed name when an edit commits. An empty string
   * clears the name (reverting to the "Map area" placeholder), matching the
   * picker's edit-area composer and the backend, which both support clearing.
   */
  onRename: (name: string) => void
}

/**
 * Renames a drawn area in place on its own page (no popup): click the title or
 * the pencil to edit; Enter or blur saves, Esc cancels. The rendered title stays
 * an `<h2>` so the page-level `PageHeader` keeps the only `<h1>`.
 */
const EditableRegionName: FC<EditableRegionNameProps> = ({
  value,
  onRename
}) => {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value ?? '')
  const inputRef = useRef<HTMLInputElement>(null)
  // Browsers fire a `blur` when the focused input unmounts as the editor closes.
  // This guard makes closing idempotent so that stray blur can neither
  // double-commit (Enter) nor resurrect a cancelled edit (Escape). It is reset
  // every time the editor opens, so it can't poison a later edit if no such
  // blur fires (e.g. under jsdom).
  const closingRef = useRef(false)

  // Keep the draft in sync with an external rename (e.g. a save elsewhere) while
  // the field is not being edited.
  useEffect(() => {
    if (!editing) setDraft(value ?? '')
  }, [value, editing])

  // Focus + select the field when entering edit mode so a rename is type-ready.
  useEffect(() => {
    if (editing) {
      closingRef.current = false
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }, [editing])

  // Single close path for Enter / blur / Escape; the reentrancy guard absorbs the
  // unmount-triggered blur so each close runs its commit logic exactly once.
  const close = (save: boolean) => {
    if (closingRef.current) return
    closingRef.current = true
    if (save) {
      const next = draft.trim()
      // Persist any real change — including clearing the name (next === '') to
      // revert to the default "Map area". An unchanged value is a no-op. This
      // matches the picker's edit-area composer, which can also clear a name.
      if (next !== (value ?? '')) onRename(next)
    }
    setEditing(false)
  }

  if (editing) {
    return (
      <input
        ref={inputRef}
        type="text"
        aria-label="Region name"
        value={draft}
        maxLength={80}
        placeholder="Map area"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => close(true)}
        onKeyDown={(event) => {
          // While an IME composition is active (e.g. Japanese / Chinese /
          // Korean), Enter confirms the composition and Escape cancels it — let
          // the IME handle them instead of closing the editor mid-compose.
          // `isComposing` lives on the native event (React's synthetic
          // KeyboardEvent type doesn't surface it).
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter') {
            event.preventDefault()
            close(true)
          } else if (event.key === 'Escape') {
            event.preventDefault()
            close(false)
          }
        }}
        className="w-full max-w-[420px] rounded-md border border-input bg-background px-2 py-1 text-xl font-semibold tracking-tight outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40"
      />
    )
  }

  // The <h2> wraps the <button> (not the reverse): a button may only contain
  // phrasing content, so nesting a heading inside it is invalid HTML. This keeps
  // the heading in the document outline while the button stays the affordance.
  return (
    <h2 className="truncate text-xl font-semibold tracking-tight">
      <button
        type="button"
        onClick={() => setEditing(true)}
        title="Rename"
        className="group/name -mx-1.5 inline-flex max-w-full items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left align-middle transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="min-w-0 truncate">{value || 'Map area'}</span>
        <Pencil className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/name:opacity-100 group-focus-visible/name:opacity-100" />
      </button>
    </h2>
  )
}

/** One of the Sport and Year menus: its pick, what it offers, and the change. */
export interface HeatmapFilterMenu {
  value: string
  options: readonly HeatmapFilterMenuOption[]
  onChange: (value: string) => void
}

interface FilterSelectProps {
  label: string
  menu: HeatmapFilterMenu
}

const FilterSelect: FC<FilterSelectProps> = ({ label, menu }) => (
  <Select
    aria-label={label}
    className="w-auto max-w-full min-w-0"
    value={menu.value}
    onChange={(event) => menu.onChange(event.target.value)}
  >
    {menu.options.map((option) => (
      <option key={option.value} value={option.value}>
        {option.label}
      </option>
    ))}
  </Select>
)

/** Which map the share panel publishes, and whether it can yet. */
export interface RegionHeatmapShare {
  /**
   * The menus show a sport or a year. Sharing still publishes the region's
   * full map, so the panel says so and leaves out its live preview.
   */
  filtered: boolean
  /** The full map's share token, null while it is private. */
  shareToken: string | null
  /** Why a public link can't be made yet, or null when it can. */
  unavailableReason: string | null
}

const formatTileBuildPercent = (
  tileBuild: NonNullable<FitnessRouteHeatmapData['tileBuild']>
): number | null =>
  tileBuild.totalCount > 0
    ? Math.max(
        0,
        Math.min(
          100,
          Math.round(
            (Math.min(tileBuild.scannedCount, tileBuild.totalCount) /
              tileBuild.totalCount) *
              100
          )
        )
      )
    : null

export interface RegionHeatmapDetailProps {
  region: PickerRegion
  /** The Sport and Year menus. */
  filters: { sport: HeatmapFilterMenu; year: HeatmapFilterMenu }
  heatmap: FitnessRouteHeatmapData | null
  /** Which map backend renders the map. */
  mapProvider: PublicMapProvider
  /** Loads this heatmap's tiles; see RouteHeatmapMapProps.fetchTiles. */
  fetchTiles?: HeatmapTileFetcher
  /** Origin used to build embed URLs (the actor's own domain). */
  embedOrigin: string
  /** What the share panel publishes; see RegionHeatmapShare. */
  share: RegionHeatmapShare
  /** A share/unshare request is in flight for this region. */
  isSharing: boolean
  onShare: () => void
  onUnshare: () => void
  currentTime: number
  /** The focused heatmap is being (re)loaded from the server. */
  isLoading: boolean
  /** A generation run is in flight (queued/generating) for this region. */
  busy: boolean
  /** Polling gave up on a stuck run; offer a retry instead of a forever spinner. */
  pollingStalled: boolean
  /** Generation/retry progress, 0–100, or null when the total is unknown. */
  progressPercent: number | null
  isRetrying: boolean
  /** A cancel request is in flight for this region. */
  isCancelling: boolean
  /** Generation has been queued but no heatmap row has appeared yet. */
  generationQueued: boolean
  error: string | null
  onBack: () => void
  onGenerate: () => void
  onRetry: () => void
  onCancel: () => void
  /**
   * Renames the (drawn) region from its own page. When omitted — or for the
   * whole-world region — the title is rendered read-only.
   */
  onRename?: (region: PickerRegion, name: string) => void
}

export const RegionHeatmapDetail: FC<RegionHeatmapDetailProps> = ({
  region,
  filters,
  heatmap,
  mapProvider,
  fetchTiles,
  embedOrigin,
  share,
  isSharing,
  onShare,
  onUnshare,
  currentTime,
  isLoading,
  busy,
  pollingStalled,
  progressPercent,
  isRetrying,
  isCancelling,
  generationQueued,
  error,
  onBack,
  onGenerate,
  onRetry,
  onCancel,
  onRename
}) => {
  const isWorld = region.type === 'world'
  const title = isWorld ? 'Whole world' : region.name || 'Map area'
  // A completed run is a kept version even when it found no routes — the map
  // itself renders a "No route data for this selection" state — so gate on the
  // completed status, not the point count. This keeps the header ("Regenerate"),
  // the current-version line, and the Generation-tasks row ("Completed") all
  // consistent instead of contradicting each other with "No heatmap yet".
  const hasMap = heatmap?.status === 'completed'
  // While the focused heatmap is still loading and nothing is in flight yet,
  // show a neutral loader instead of flashing the "No heatmap yet" empty state.
  const showLoading = isLoading && !heatmap && !busy && !pollingStalled
  const hasVersion = hasMap
  const isPartial = Boolean(heatmap?.isPartial)
  // When stalled, the banner + Generation-tasks panel convey state; suppress the
  // redundant "No heatmap yet" empty block.
  const showEmptyState = !showLoading && !hasMap && !pollingStalled
  // The map is shown and its finer tiles are still building, or failed to.
  const tileBuild = hasMap ? heatmap.tileBuild : null
  const sharpening = tileBuild?.status === 'generating'
  const sharpenFailed = tileBuild?.status === 'failed'
  const building = busy || sharpening
  // A retry of failed tiles waits in the queue with the old failed row on
  // screen: say it is sharpening, without a percent, until the run moves.
  // A stalled poll leaves the last percent frozen, so the line goes and the
  // stall warning speaks instead.
  const showSharpening =
    !pollingStalled && (sharpening || (sharpenFailed && busy))
  // A failure is read out only when it ends a build seen during the visit
  // and differs from the row that build started on: a map opened already
  // failed, a Cancel of a queued retry or a stalled one shows the same old
  // failure, which is a standing state, not news. While a build runs the old
  // failure is hidden, so a new one mounts afresh as a live alert even when
  // its words are the same. Opening another map starts over: the page drops
  // the row (heatmap null) whenever the region or the menus change.
  const rowState = heatmap
    ? `${heatmap.updatedAt}:${tileBuild?.status ?? ''}:${tileBuild?.scannedCount ?? ''}`
    : null
  const [buildWatch, setBuildWatch] = useState<{
    active: boolean
    from: string | null
  }>({ active: false, from: null })
  if (rowState === null) {
    if (buildWatch.active || buildWatch.from !== null) {
      setBuildWatch({ active: false, from: null })
    }
  } else if (building !== buildWatch.active) {
    setBuildWatch({
      active: building,
      from: building ? rowState : buildWatch.from
    })
  }
  const failureIsNews =
    !buildWatch.active &&
    buildWatch.from !== null &&
    buildWatch.from !== rowState &&
    !pollingStalled
  const sharpenPercent =
    tileBuild && sharpening ? formatTileBuildPercent(tileBuild) : null

  return (
    <div className="space-y-4">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ArrowLeft className="size-4" /> All regions
      </button>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="flex size-11 items-center justify-center rounded-lg bg-primary-fill text-primary-foreground">
            {isWorld ? (
              <Globe className="size-5" />
            ) : (
              <Maximize className="size-5" />
            )}
          </span>
          <div className="min-w-0">
            {/* h2: the page-level PageHeader ("Heatmaps") already owns the h1.
                Drawn areas get an inline-editable name (click the title or the
                pencil); the whole-world region and read-only callers keep a
                static title. */}
            {isWorld || !onRename ? (
              <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
            ) : (
              <EditableRegionName
                value={region.type === 'rect' ? region.name : undefined}
                onRename={(name) => onRename(region, name)}
              />
            )}
            <div className="mt-0.5 text-xs text-muted-foreground">
              {isWorld
                ? 'Entire globe — every recorded activity'
                : formatRectRegion(region)}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <FilterSelect label="Sport" menu={filters.sport} />
              <FilterSelect label="Year" menu={filters.year} />
            </div>
          </div>
        </div>
        {busy ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isCancelling}
            onClick={onCancel}
          >
            <Ban className={cn('size-4', isCancelling && 'animate-pulse')} />
            {isCancelling ? 'Canceling…' : 'Cancel'}
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            disabled={isRetrying}
            onClick={onGenerate}
          >
            {isRetrying ? (
              <Loader2 className="size-4 animate-spin" />
            ) : pollingStalled ? (
              <RefreshCw className="size-4" />
            ) : (
              <Flame className="size-4" />
            )}
            {isRetrying
              ? 'Enqueuing…'
              : pollingStalled
                ? 'Retry'
                : hasVersion
                  ? 'Regenerate'
                  : 'Generate'}
          </Button>
        )}
      </div>

      {error && <Alert title={error} />}

      {pollingStalled && (
        <Alert
          tone="warning"
          title="This route cache is taking longer than expected."
          action={
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isRetrying}
              onClick={onRetry}
            >
              <RefreshCw
                className={cn('size-3', isRetrying && 'animate-spin')}
              />
              Retry
            </Button>
          }
        />
      )}

      {showLoading ? (
        <div role="status">
          <span className="sr-only">Loading heatmap</span>
          <SkeletonBar className="h-[420px] rounded-lg" />
        </div>
      ) : hasMap ? (
        <div>
          {isPartial && (
            <Alert
              tone="warning"
              live={false}
              className="mb-3"
              title="Partial route cache capped at 1M files."
            />
          )}
          <ResizableMapContainer
            defaultHeight={420}
            expandedHeight={700}
            minHeight={240}
            maxHeight={900}
            showQuickToggle
            className="overflow-hidden rounded-lg border"
          >
            <RouteHeatmapMap
              heatmap={heatmap}
              mapProvider={mapProvider}
              fetchTiles={fetchTiles}
              heightClassName="h-full w-full"
            />
          </ResizableMapContainer>
          {/* The percent changes on every poll, so only the words are a
              live status; the visible line beside it is hidden from screen
              readers. */}
          <span role="status" className="sr-only">
            {showSharpening ? 'Sharpening map' : ''}
          </span>
          {showSharpening && (
            <div
              aria-hidden="true"
              className="mt-2 inline-flex items-center gap-1.5 text-xs text-info-text"
            >
              <Loader2 className="size-3.5 animate-spin" />
              {sharpenPercent === null
                ? 'Sharpening map…'
                : `Sharpening map… ${sharpenPercent}%`}
            </div>
          )}
          {sharpenFailed && !building && (
            <Alert
              tone="warning"
              className="mt-3"
              title="Couldn't sharpen this map"
              live={failureIsNews}
              onRetry={isRetrying ? undefined : onGenerate}
            >
              The map shows a coarser version until its detail is built.
            </Alert>
          )}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <Check className="size-3.5 text-success-text" />
              Current version · generated{' '}
              {formatRelativeTime(currentTime - heatmap.updatedAt)}
              <span className="text-muted-foreground/60">·</span> only the
              latest version is kept
            </span>
            {heatmap.pointCount > 0 && (
              <span>
                {formatCount(heatmap.activityCount)} activities ·{' '}
                {formatCount(heatmap.pointCount)} points
              </span>
            )}
          </div>
          <HeatmapShareEmbed
            shareToken={share.shareToken}
            filtered={share.filtered}
            unavailableReason={share.unavailableReason}
            embedOrigin={embedOrigin}
            regionLabel={region.type === 'rect' ? region.name : undefined}
            isWorld={isWorld}
            heatmap={heatmap}
            mapProvider={mapProvider}
            isSharing={isSharing}
            onShare={onShare}
            onUnshare={onUnshare}
          />
        </div>
      ) : showEmptyState ? (
        <div
          {...(busy ? { role: 'status' } : {})}
          className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed px-6 py-14 text-center"
        >
          <span className="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary">
            {busy ? (
              <Hourglass className="size-5" />
            ) : (
              <Flame className="size-5" />
            )}
          </span>
          <div>
            <div className="text-sm font-medium">
              {busy ? 'Building your heatmap…' : 'No heatmap yet'}
            </div>
            <div className="mt-0.5 text-xs text-muted-foreground">
              {busy
                ? 'This runs in the background — the map appears when it completes.'
                : 'Generate to aggregate your routes into a density map for this region.'}
            </div>
          </div>
          {!busy && (
            <Button
              type="button"
              size="sm"
              disabled={isRetrying}
              onClick={onGenerate}
            >
              {isRetrying ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Flame className="size-4" />
              )}
              {isRetrying ? 'Enqueuing…' : 'Generate heatmap'}
            </Button>
          )}
        </div>
      ) : null}

      <Frame className="p-4">
        <div className="mb-1 flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Generation tasks
          </h2>
          {heatmap && (
            <span className="text-[11px] text-muted-foreground">1 run</span>
          )}
        </div>
        {heatmap ? (
          <GenerationTaskRow
            heatmap={heatmap}
            progressPercent={progressPercent}
            currentTime={currentTime}
            isRetrying={isRetrying}
            isCancelling={isCancelling}
            onRetry={onRetry}
            onCancel={onCancel}
          />
        ) : generationQueued ? (
          <div className="flex items-center gap-1.5 py-3 text-xs text-muted-foreground">
            <Hourglass className="size-3.5" />
            Route cache queued
          </div>
        ) : (
          <p className="py-3 text-xs text-muted-foreground">
            No generation runs yet for this region.
          </p>
        )}
      </Frame>
    </div>
  )
}
