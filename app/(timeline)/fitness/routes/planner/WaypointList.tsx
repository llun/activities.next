'use client'

import { Flag, Trash2 } from 'lucide-react'
import { FC, useId } from 'react'

import type { PlannerLeg } from '@/app/(timeline)/fitness/routes/planner/plannerState'
import { FramedList, FramedListItem } from '@/lib/components/surface/FramedList'
import { Button } from '@/lib/components/ui/button'
import { Switch } from '@/lib/components/ui/switch'
import { formatFitnessDistance } from '@/lib/utils/fitness'

/** "Start", "Waypoint 1" …, "End". */
export const getWaypointLabel = (index: number, count: number) => {
  if (index === 0) return 'Start'
  if (index === count - 1) return 'End'
  return `Waypoint ${index}`
}

interface Props {
  count: number
  legs: PlannerLeg[]
  /** Metres of the stretch ending at each point after the first. */
  legDistances: number[]
  routingEnabled: boolean
  onDelete: (index: number) => void
  onEndAt: (index: number) => void
  onStraightChange: (index: number, straight: boolean) => void
}

export const WaypointList: FC<Props> = ({
  count,
  legs,
  legDistances,
  routingEnabled,
  onDelete,
  onEndAt,
  onStraightChange
}) => {
  const id = useId()
  if (count === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No points yet. Click the map or upload a GPX or TCX file to start.
      </p>
    )
  }
  return (
    <FramedList aria-label="Waypoints">
      {Array.from({ length: count }, (_, index) => {
        const label = getWaypointLabel(index, count)
        const labelId = `${id}-${index}`
        const distance =
          index > 0 ? formatFitnessDistance(legDistances[index - 1]) : null
        return (
          <FramedListItem key={index} className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <div id={labelId} className="text-sm font-medium">
                {label}
              </div>
              {index > 0 ? (
                <div className="text-xs text-muted-foreground tabular-nums">
                  {distance ? `${distance} from the previous point` : '—'}
                </div>
              ) : null}
            </div>
            {index > 0 && routingEnabled ? (
              <Switch
                aria-label="Straight line to here"
                aria-describedby={labelId}
                checked={legs[index - 1]?.kind === 'straight'}
                onCheckedChange={(checked) => onStraightChange(index, checked)}
              />
            ) : null}
            {index < count - 1 ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="End route here"
                aria-describedby={labelId}
                onClick={() => onEndAt(index)}
              >
                <Flag aria-hidden />
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Delete point"
              aria-describedby={labelId}
              onClick={() => onDelete(index)}
            >
              <Trash2 aria-hidden />
            </Button>
          </FramedListItem>
        )
      })}
    </FramedList>
  )
}
