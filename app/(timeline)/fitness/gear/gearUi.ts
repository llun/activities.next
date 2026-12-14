import type { GearEntity } from '@/lib/services/fitness-gears/gearEntities'
import { formatDate } from '@/lib/utils/formatDate'

/**
 * Presentation helpers shared by the gear list, the gear detail page and the
 * add/edit dialog. Everything here is pure so the boundaries (wear thresholds,
 * unit conversions) can be unit-tested without rendering a component.
 *
 * Distances arrive from the API in METERS and weights in KILOGRAMS; nothing in
 * the UI stores a converted value, it only formats one.
 */

// `formatFitnessDistance` in lib/utils/fitness.ts deliberately has no thousands
// separator (it renders inside compact stat grids). A lifetime gear total is
// five digits often enough that it needs one — "35,253.7 km", not "35253.7 km".
const oneDecimalFormatter = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1
})

const integerFormatter = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 0
})

export const formatGearDistanceKm = (meters: number): string =>
  `${oneDecimalFormatter.format(meters / 1000)} km`

export const formatKmInt = (meters: number): string =>
  `${integerFormatter.format(meters / 1000)} km`

export const formatWeightKg = (kilograms: number): string =>
  `${oneDecimalFormatter.format(kilograms)} kg`

/**
 * "1 Mar 2024", read in UTC. A gear or component date is a calendar day, not a
 * moment (unlike `ActivityStartTime`, which shows a moment in the viewer's
 * zone after hydration): `<input type="date">` hands over "2024-03-01", which
 * the spec parses as UTC midnight, so formatting it in the reader's local zone
 * renders "29 Feb 2024" for everyone west of UTC.
 */
export const formatGearDate = (milliseconds: number): string =>
  formatDate(milliseconds, { timeZone: 'UTC' })

/**
 * The gear's stored `name` is always the label to show — the dialog derives it
 * from the nickname, then "brand model", before submitting. The fallbacks here
 * only cover a row written outside that flow (an import, an older API client).
 */
export const getGearDisplayName = (
  gear: Pick<GearEntity, 'name' | 'brand' | 'model' | 'kind'>
): string => {
  const name = gear.name.trim()
  if (name) return name

  const brandModel = [gear.brand, gear.model]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(' ')
  if (brandModel) return brandModel

  if (gear.kind === 'bike') return 'Bike'
  return gear.kind === 'device' ? 'Device' : 'Shoes'
}

/**
 * The hostname a product link is shown as ("garmin.com", not the full URL),
 * with `www.` dropped because it is noise in a table cell.
 *
 * Returns null for anything that is not an http(s) URL, and both render sites
 * gate the anchor on this — so it is the check that decides whether the stored
 * value is ever used as an `href`. The protocol allowlist is the load-bearing
 * half: `new URL` parses an authority for non-special schemes too, so
 * `javascript://evil.example/%0aalert(1)` yields a perfectly good hostname and
 * would otherwise render as a link that executes on click.
 *
 * The API validates the column on write, so this is defence in depth — but rows
 * predating that validation, and anything a future importer writes, reach these
 * tables without passing through it.
 */
export const getProductUrlHostname = (
  url: string | null | undefined
): string | null => {
  if (!url) return null
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
    return parsed.hostname.replace(/^www\./, '') || null
  } catch {
    return null
  }
}

export type GearWearLevel = 'ok' | 'due-soon' | 'overdue'

export interface GearWearState {
  level: GearWearLevel
  /** Uncapped percentage — a 150%-worn chain still reports 150. */
  percent: number
  /**
   * `percent` capped to 0–100. `aria-valuenow` has to sit inside
   * `aria-valuemin`/`aria-valuemax`, so the progressbar reports this and puts
   * the real number in `aria-valuetext`.
   */
  barPercent: number
  /** Capped at 100% so the fill never overflows its track. */
  barWidth: string
  barClassName: string
  caption: string
  captionClassName: string
}

/**
 * Wear against a component's service interval. Returns null when no interval is
 * set — most components never get one, and an absent reminder must not render
 * as "0% worn".
 */
export const getWearState = (
  distanceMeters: number,
  serviceDistanceMeters: number | null | undefined
): GearWearState | null => {
  if (!serviceDistanceMeters || serviceDistanceMeters <= 0) return null

  const percent = (distanceMeters / serviceDistanceMeters) * 100
  const barPercent = Math.min(100, Math.max(0, percent))
  const barWidth = `${barPercent}%`

  if (percent >= 100) {
    return {
      level: 'overdue',
      percent,
      barPercent,
      barWidth,
      barClassName: 'bg-destructive',
      caption: 'replace due',
      captionClassName: 'text-destructive-text'
    }
  }

  if (percent >= 85) {
    return {
      level: 'due-soon',
      percent,
      barPercent,
      barWidth,
      barClassName: 'bg-warning',
      caption: 'due soon',
      captionClassName: 'text-warning-text'
    }
  }

  return {
    level: 'ok',
    percent,
    barPercent,
    barWidth,
    barClassName: 'bg-primary',
    caption: `of ${formatKmInt(serviceDistanceMeters)}`,
    captionClassName: 'text-muted-foreground'
  }
}

/**
 * Stored verbatim in `fitness_gears.bikeType` (a free-form varchar), so the
 * option value is the label the detail page's meta line renders back.
 */
export const BIKE_TYPE_OPTIONS = [
  'Road bike',
  'Gravel bike',
  'Mountain bike',
  'Folding bike',
  'Commuter',
  'E-bike',
  'Time trial'
] as const

/**
 * The bike type as the meta line shows it. The form stores one of the labels
 * above, but the column is free-form, so an imported or older value may be a
 * lowercase word ("road") or a placeholder ("other"): the first is capitalised,
 * the second says nothing and is left out.
 */
export const formatBikeTypeLabel = (
  bikeType: string | null | undefined
): string | null => {
  const trimmed = bikeType?.trim()
  if (!trimmed || trimmed.toLowerCase() === 'other') return null
  return `${trimmed[0].toUpperCase()}${trimmed.slice(1)}`
}

export const COMPONENT_TYPE_OPTIONS = [
  'Chain',
  'Cassette',
  'Chainrings',
  'Front tire',
  'Rear tire',
  'Front brake pads',
  'Rear brake pads',
  'Saddle',
  'Handlebar',
  'Stem',
  'Seatpost',
  'Pedals',
  'Front wheel',
  'Rear wheel',
  'Fork',
  'Headset',
  'Bottom bracket',
  'Front shock',
  'Rear shock'
] as const

// Table chrome, shared by the gear list's three tables and the components table
// on a gear's page so they cannot drift apart.
//
// The design system's gear tables (`ui_kits/web/GearKit.jsx`) pin the first
// column: the data columns scroll under it while the row's subject stays put,
// with a hairline down its right edge. That hairline is the table's structure —
// its only vertical rule, and what separates each row's subject from its
// numbers. Rendered as plain columns with no rule, as these were, the rows read
// as loose text.
//
// The column's surface is the colour of whatever the table sits on, and the
// hairline is the only thing separating the two. That is what the design does:
// `useGKSnapCols` pins the cell with the surface's own colour — the literal is
// there to make the sticky cell opaque, not to step it off anything; there is
// no recessed lane anywhere in the kit.
//
// The tables used to sit in `Card`s (`bg-card`), so the lane was `bg-card`.
// Since the fitness pages took the overview's layout (a plain heading over a
// bordered table on the page itself, like Activity types), the table sits on
// `bg-background`, so the lane is `bg-background` in both themes. Taking a
// colour that is not the table's own shows as a stripe a third of the table's
// width on a phone (light) or a sunk well (dark).
//
// The header row is the overview's faint `bg-muted/40` band. A translucent
// fill on a sticky cell lets the columns scroll through it, so the pinned
// header cell paints the same band pre-mixed onto the background, opaque:
// `STICKY_HEAD_CELL`.
//
// Whatever the colour, it has to be OPAQUE: a sticky cell with a transparent
// background lets the data columns scroll straight through it. That rules out
// `bg-card/50` and friends, and it is why the hover below is the opaque
// `bg-muted`.
//
// The divider is an inset shadow rather than a `border-r` because
// `border-collapse: collapse` (Tailwind's preflight default for tables) hands
// border painting to the table, which drops a sticky cell's own right border.
//
// The pinned width is deliberately NOT baked in: the design pins the gear and
// device tables at 150px but the denser seven-column components table at 104px,
// so each caller adds its own `min-w-[…]`. The components table then departs
// from the design's number — see `TYPE_COLUMN_WIDTH` — because our pinned cell
// keeps more of that width as padding, which is a per-caller decision precisely
// because it lives with the caller's padding.
export const STICKY_COLUMN =
  'sticky left-0 z-1 bg-background shadow-[inset_-1px_0_0_var(--border)]'

/**
 * The header row's band (`TABLE_HEAD_ROW_CLASS`'s `bg-muted/40`),
 * opaque, for a pinned header cell. Add it after `STICKY_COLUMN` /
 * `STICKY_RIGHT_COLUMN`; `cn` lets it replace their background.
 */
export const STICKY_HEAD_CELL =
  'bg-[color-mix(in_oklab,var(--muted)_40%,var(--background))]'

/**
 * The horizontal scroller around every gear table. `relative` is load-bearing:
 * `overflow` only clips an absolutely positioned descendant whose containing
 * block is the scroller or inside it, and the tables carry `sr-only` spans
 * (`position: absolute`) in cells that are not themselves positioned: the
 * "Actions" headers (always on the gear and device tables; on the components
 * table once its actions column unpins on a phone), the gear list's
 * narrow-table "Edit" text, and the "Install N:" labels in a refitted
 * component's Added/Retired cells. Without a positioned
 * scroller those spans resolve against the page instead, escape the clip at
 * their unscrolled x, and widen the document: a 390px phone grew to ~1,770px
 * wide on a gear's page and ~560px on the gear list.
 */
// `bg-background`: the page behind it carries fixed radial tints, so without
// its own fill the cells would show them while the pinned lane stays solid.
export const GEAR_TABLE_SCROLLER =
  'relative overflow-x-auto rounded-lg border bg-background'

/**
 * Pinned last cell of a row (such as the Actions column on the components
 * table). Pinned to the right edge with a left-edge hairline separator.
 */
export const STICKY_RIGHT_COLUMN =
  'sticky right-0 z-1 bg-background shadow-[inset_1px_0_0_var(--border)]'

/**
 * Elevation shadows indicating scrollable content slipping under pinned columns.
 * Applied when the middle content is scrollable to the left (on the left pinned column)
 * or to the right (on the right pinned column).
 */
export const STICKY_LEFT_SHADOW =
  'shadow-[inset_-1px_0_0_var(--border),4px_0_8px_-2px_rgba(0,0,0,0.12)] dark:shadow-[inset_-1px_0_0_var(--border),4px_0_8px_-2px_rgba(0,0,0,0.4)]'

export const STICKY_RIGHT_SHADOW =
  'shadow-[inset_1px_0_0_var(--border),-4px_0_8px_-2px_rgba(0,0,0,0.12)] dark:shadow-[inset_1px_0_0_var(--border),-4px_0_8px_-2px_rgba(0,0,0,0.4)]'

/**
 * Pinned first cell of a row that is itself clickable. The row's hover colour
 * has to be repeated here because this cell paints its own background over the
 * row's — without it the pinned column stays unlit while the rest of the row
 * highlights.
 *
 * Both surfaces use the OPAQUE `bg-muted`, never `bg-muted/50`. A translucent
 * hover does not layer over the cell's own background, it replaces it, so the
 * cell would be 50% transparent precisely while the pointer is on the row — the
 * scrolled-under columns ghosting through in the one state a pinned column most
 * needs to be solid — and it would composite two tint layers against the row's
 * one, reading as a seam down the first column.
 *
 * A table whose rows are inert uses `STICKY_COLUMN` instead. The failure it
 * avoids is specifically a row carrying `group` but no `hover:` of its own,
 * which lights the first column alone; on a row with neither — what the
 * components table's rows are — the variant simply never matches and nothing
 * lights, so the wrong constant there is dead weight rather than a visible bug.
 */
export const STICKY_CLICKABLE_COLUMN = `${STICKY_COLUMN} group-hover:bg-muted`
