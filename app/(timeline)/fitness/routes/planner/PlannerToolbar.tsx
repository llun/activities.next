'use client'

import {
  ArrowLeftRight,
  LocateFixed,
  Redo2,
  Trash2,
  Undo2,
  Upload
} from 'lucide-react'
import { ChangeEvent, FC, useId, useRef } from 'react'

import { Button } from '@/lib/components/ui/button'
import { Label } from '@/lib/components/ui/label'
import { Select } from '@/lib/components/ui/select'
import { Switch } from '@/lib/components/ui/switch'
import {
  PLANNED_ROUTE_SPORT_KEYS,
  PlannedRouteSport,
  isPlannedRouteSport
} from '@/lib/fitness/plannedRoute/types'
import { getSportLabel } from '@/lib/services/fitness-files/sportTypes'

interface Props {
  sport: PlannedRouteSport
  manual: boolean
  routingEnabled: boolean
  canUndo: boolean
  canRedo: boolean
  canReverse: boolean
  canClear: boolean
  onSportChange: (sport: PlannedRouteSport) => void
  onManualChange: (manual: boolean) => void
  onUpload: (file: File) => void
  onUndo: () => void
  onRedo: () => void
  onReverse: () => void
  onClear: () => void
  onLocate: () => void
}

const UPLOAD_LABEL = 'Upload GPX or TCX'

export const PlannerToolbar: FC<Props> = ({
  sport,
  manual,
  routingEnabled,
  canUndo,
  canRedo,
  canReverse,
  canClear,
  onSportChange,
  onManualChange,
  onUpload,
  onUndo,
  onRedo,
  onReverse,
  onClear,
  onLocate
}) => {
  const id = useId()
  const fileInput = useRef<HTMLInputElement>(null)

  const handleFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    // Cleared so choosing the same file again still fires a change.
    event.target.value = ''
    if (file) onUpload(file)
  }

  return (
    <div className="border-b px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          aria-label="Sport"
          className="w-auto"
          value={sport}
          onChange={(event) => {
            if (isPlannedRouteSport(event.target.value)) {
              onSportChange(event.target.value)
            }
          }}
        >
          {PLANNED_ROUTE_SPORT_KEYS.map((key) => (
            <option key={key} value={key}>
              {getSportLabel(key)}
            </option>
          ))}
        </Select>
        <div className="flex items-center gap-2 px-1">
          <Switch
            id={`${id}-manual`}
            checked={manual}
            disabled={!routingEnabled}
            onCheckedChange={onManualChange}
          />
          <Label htmlFor={`${id}-manual`} className="font-normal">
            Manual mode
          </Label>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => fileInput.current?.click()}
        >
          <Upload aria-hidden />
          {UPLOAD_LABEL}
        </Button>
        <input
          ref={fileInput}
          type="file"
          accept=".gpx,.tcx"
          aria-label={UPLOAD_LABEL}
          tabIndex={-1}
          className="sr-only"
          onChange={handleFile}
        />
        <div className="ml-auto flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Undo"
            disabled={!canUndo}
            onClick={onUndo}
          >
            <Undo2 aria-hidden />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Redo"
            disabled={!canRedo}
            onClick={onRedo}
          >
            <Redo2 aria-hidden />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Reverse direction"
            disabled={!canReverse}
            onClick={onReverse}
          >
            <ArrowLeftRight aria-hidden />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Clear route"
            disabled={!canClear}
            onClick={onClear}
          >
            <Trash2 aria-hidden />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="My location"
            onClick={onLocate}
          >
            <LocateFixed aria-hidden />
          </Button>
        </div>
      </div>
      {!routingEnabled ? (
        <p className="mt-2 text-xs text-muted-foreground">
          Snapping to roads is not set up on this server, so every stretch is a
          straight line.
        </p>
      ) : null}
    </div>
  )
}
