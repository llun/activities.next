'use client'

import { Minus, Plus } from 'lucide-react'
import { FC } from 'react'

import { Button } from '@/lib/components/ui/button'

/** The +/− both planned route maps draw in place of their engine's own. */
export const PlannedRouteZoomControls: FC<{
  onZoomIn: () => void
  onZoomOut: () => void
}> = ({ onZoomIn, onZoomOut }) => (
  <div className="absolute left-3 top-3 flex flex-col gap-1">
    <Button
      type="button"
      variant="outline"
      size="icon"
      aria-label="Zoom in"
      onClick={onZoomIn}
    >
      <Plus className="size-4" />
    </Button>
    <Button
      type="button"
      variant="outline"
      size="icon"
      aria-label="Zoom out"
      onClick={onZoomOut}
    >
      <Minus className="size-4" />
    </Button>
  </div>
)
