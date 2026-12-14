import { FC, ReactNode } from 'react'

import {
  type TrainingZoneDefinition,
  formatZoneRange
} from '@/lib/fitness/trainingZones'
import { cn } from '@/lib/utils'

interface Props {
  zone: TrainingZoneDefinition
  /** The bounds' unit: bpm or W. */
  unit: string
  /** The figure at the row's end, such as the time in the zone. */
  trailing?: ReactNode
  /**
   * A bar under the label, as a share (0–100) of the zone with the most time.
   * Left out, the row has no bar.
   */
  barPercent?: number
  className?: string
}

/**
 * One training zone as a list row: swatch, name, label and range, then an
 * optional figure and bar. The activity page's zone panels and the Fitness →
 * Zones preview both draw their rows with it, so the two read the same.
 */
export const ZoneRow: FC<Props> = ({
  zone,
  unit,
  trailing,
  barPercent,
  className
}) => (
  <li
    data-testid="zone-row"
    className={cn(
      'grid items-center gap-x-2 gap-y-1 text-xs tabular-nums',
      trailing === undefined
        ? 'grid-cols-[12px_22px_minmax(0,1fr)]'
        : 'grid-cols-[12px_22px_minmax(0,1fr)_auto]',
      className
    )}
  >
    <span
      className="size-3 rounded-sm"
      style={{ background: zone.color }}
      aria-hidden="true"
    />
    <span className="font-semibold">{zone.name}</span>
    <span className="flex min-w-0 justify-between gap-1.5 text-muted-foreground">
      <span className="truncate">{zone.label}</span>
      <span className="whitespace-nowrap">{formatZoneRange(zone, unit)}</span>
    </span>
    {trailing === undefined ? null : (
      <span className="min-w-10 text-right font-medium">{trailing}</span>
    )}
    {barPercent === undefined ? null : (
      <span
        aria-hidden="true"
        className={cn(
          'col-start-3 h-1.5 overflow-hidden rounded-full bg-muted',
          trailing !== undefined && 'col-span-2'
        )}
      >
        <span
          className="block h-full rounded-full"
          style={{ width: `${barPercent}%`, background: zone.color }}
        />
      </span>
    )}
  </li>
)
