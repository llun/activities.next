'use client'

import { Crosshair } from 'lucide-react'
import {
  ChangeEvent,
  FC,
  KeyboardEvent,
  MouseEvent,
  useEffect,
  useId,
  useState
} from 'react'

import { Button } from '@/lib/components/ui/button'
import { Input } from '@/lib/components/ui/input'
import { type FocalPoint, clampFocalPoint } from '@/lib/utils/focalPoint'

interface Props {
  /** The photo as it is now (an edited render included). */
  src: string
  /** The focal point (Mastodon's -1..1, y up); null is the centre. */
  value: FocalPoint | null
  onChange: (focus: FocalPoint) => void
  disabled?: boolean
}

/** One arrow press; Shift moves four times as far. */
export const FOCAL_POINT_STEP = 0.05
const FOCAL_POINT_BIG_STEP = 0.2

const CENTER: FocalPoint = { x: 0, y: 0 }

/** Percent from the left and from the top, as CSS and people read it. */
export const focalPointToPercent = (focus: FocalPoint | null) => {
  const { x, y } = focus ?? CENTER
  return {
    left: Math.round(((x + 1) / 2) * 100),
    top: Math.round(((1 - y) / 2) * 100)
  }
}

/** Steps land on hundredths, so repeated moves never drift. */
const hundredths = (n: number) => Math.round(n * 100) / 100

const KEY_MOVES: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, 1],
  ArrowDown: [0, -1]
}

interface PercentFieldProps {
  label: string
  value: number
  disabled: boolean
  onCommit: (percent: number) => void
}

/**
 * One coordinate as a typed percent. Screen readers in browse mode keep the
 * arrow keys for themselves, so the photo target alone cannot be moved with
 * them: these fields move the same point with any assistive technology. The
 * text is held while it is typed (an empty field is not the edge), and a
 * whole number from 0 to 100 moves the point.
 */
const PercentField: FC<PercentFieldProps> = ({
  label,
  value,
  disabled,
  onCommit
}) => {
  const id = useId()
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    setText(event.target.value)
    const percent = Number(event.target.value)
    if (event.target.value.trim() === '' || !Number.isFinite(percent)) return
    onCommit(Math.min(100, Math.max(0, Math.round(percent))))
  }
  return (
    <span className="inline-flex items-center gap-1.5">
      <label htmlFor={id} className="text-muted-foreground text-xs">
        {label}
      </label>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={0}
        max={100}
        step={1}
        value={text}
        disabled={disabled}
        onChange={handleChange}
        onBlur={() => setText(String(value))}
        className="w-16 font-mono tabular-nums pointer-coarse:h-10"
      />
      <span aria-hidden="true" className="text-muted-foreground text-xs">
        %
      </span>
    </span>
  )
}

/**
 * Where the photo's crops centre (the album hero, gallery tiles, a post's
 * grid): click or tap the photo to put the marker there, move it with the
 * arrow keys, or type it as percents from the left and the top. "Reset to
 * center" puts it back.
 */
export const FocalPointPicker: FC<Props> = ({
  src,
  value,
  onChange,
  disabled = false
}) => {
  const hintId = useId()
  const focus = value ?? CENTER
  const { left, top } = focalPointToPercent(value)
  const isCenter = focus.x === 0 && focus.y === 0

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    // Enter and Space also click a button, with no pointer position: the
    // arrow keys are how the keyboard moves the marker.
    if (event.detail === 0) return
    const rect = event.currentTarget.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const fromLeft = (event.clientX - rect.left) / rect.width
    const fromTop = (event.clientY - rect.top) / rect.height
    onChange(clampFocalPoint(fromLeft * 2 - 1, 1 - fromTop * 2))
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const move = KEY_MOVES[event.key]
    if (!move) return
    event.preventDefault()
    const step = event.shiftKey ? FOCAL_POINT_BIG_STEP : FOCAL_POINT_STEP
    onChange(
      clampFocalPoint(
        hundredths(focus.x + move[0] * step),
        hundredths(focus.y + move[1] * step)
      )
    )
  }

  return (
    <div className="space-y-2">
      <div className="relative inline-block max-w-full align-top">
        {/* The main preview names the photo; this copy is only a target. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={src}
          alt=""
          draggable={false}
          className="block max-h-48 max-w-full select-none"
        />
        <button
          type="button"
          data-testid="focal-point-target"
          aria-label={`Focal point, ${left}% from the left and ${top}% from the top`}
          aria-describedby={hintId}
          disabled={disabled}
          onClick={handleClick}
          onKeyDown={handleKeyDown}
          className="focus-visible:outline-primary absolute inset-0 cursor-crosshair outline-none focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed"
        >
          <span
            aria-hidden="true"
            data-testid="focal-point-marker"
            className="bg-primary/35 pointer-events-none absolute size-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgb(0_0_0/0.5)]"
            style={{ left: `${left}%`, top: `${top}%` }}
          />
        </button>
      </div>
      <p id={hintId} className="text-muted-foreground text-xs">
        Click or tap the photo where its subject is, use the arrow keys, or type
        the position. Crops of this photo (the album cover, gallery tiles, a
        post’s grid) keep that point in view.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <PercentField
          label="From left"
          value={left}
          disabled={disabled}
          onCommit={(percent) =>
            onChange(clampFocalPoint(hundredths(percent / 50 - 1), focus.y))
          }
        />
        <PercentField
          label="From top"
          value={top}
          disabled={disabled}
          onCommit={(percent) =>
            onChange(clampFocalPoint(focus.x, hundredths(1 - percent / 50)))
          }
        />
        {/* Moves made on the photo are announced; typed ones are read back
            by the field itself. */}
        <span aria-live="polite" className="sr-only">
          {left}% from the left, {top}% from the top
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="pointer-coarse:h-10"
          disabled={disabled || isCenter}
          onClick={() => onChange(CENTER)}
        >
          <Crosshair aria-hidden="true" />
          Reset to center
        </Button>
      </div>
    </div>
  )
}
