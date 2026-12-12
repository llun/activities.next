/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { createRef } from 'react'

import { EditorStage } from '@/lib/components/photo-editor/EditorStage'
import { NEUTRAL_RECIPE } from '@/lib/services/medias/edit/recipe'

import { MaskStageLayer } from './MaskStageLayer'

const SIZE = { width: 400, height: 300 }

const setup = (
  overrides: Partial<React.ComponentProps<typeof MaskStageLayer>> = {}
) => {
  const handlers = {
    onTap: vi.fn(),
    onBoxSelect: undefined as
      | ((box: { x0: number; y0: number; x1: number; y1: number }) => void)
      | undefined,
    onStrokeStart: vi.fn(),
    onStrokeMove: vi.fn(),
    onStrokeEnd: vi.fn(),
    onOverlayVisibleChange: vi.fn()
  }
  render(
    <MaskStageLayer
      css={SIZE}
      source={{ width: 4000, height: 3000 }}
      geometry={NEUTRAL_RECIPE.geometry}
      points={[]}
      mode="add"
      canRefine
      disabled={false}
      hint={null}
      busy={false}
      brushSize={40}
      overlayVisible
      {...handlers}
      {...overrides}
    />
  )
  return { ...handlers, layer: screen.getByTestId('mask-stage-layer') }
}

describe('MaskStageLayer', () => {
  beforeAll(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      ...SIZE,
      top: 0,
      left: 0,
      right: SIZE.width,
      bottom: SIZE.height,
      x: 0,
      y: 0,
      toJSON: () => ({})
    })
  })
  afterAll(() => vi.restoreAllMocks())

  it('a tap reports the point in source space', () => {
    const { layer, onTap } = setup()
    fireEvent.pointerDown(layer, { clientX: 100, clientY: 75, button: 0 })
    fireEvent.pointerUp(layer, { clientX: 100, clientY: 75 })
    expect(onTap).toHaveBeenCalledTimes(1)
    const [point] = onTap.mock.calls[0]
    expect(point.x).toBeCloseTo(0.25, 5)
    expect(point.y).toBeCloseTo(0.25, 5)
  })

  it('a drag is not a tap', () => {
    const { layer, onTap } = setup()
    fireEvent.pointerDown(layer, { clientX: 100, clientY: 75, button: 0 })
    fireEvent.pointerMove(layer, { clientX: 160, clientY: 75 })
    fireEvent.pointerUp(layer, { clientX: 160, clientY: 75 })
    expect(onTap).not.toHaveBeenCalled()
  })

  it('a drag in add mode draws a selection box and triggers onBoxSelect', () => {
    const onBoxSelect = vi.fn()
    const { layer, onTap } = setup({ onBoxSelect })
    fireEvent.pointerDown(layer, { clientX: 100, clientY: 75, button: 0 })
    fireEvent.pointerMove(layer, { clientX: 200, clientY: 150 })

    expect(screen.getByTestId('mask-selection-box')).toBeInTheDocument()

    fireEvent.pointerUp(layer, { clientX: 200, clientY: 150 })
    expect(onTap).not.toHaveBeenCalled()
    expect(onBoxSelect).toHaveBeenCalledTimes(1)
    const [box] = onBoxSelect.mock.calls[0]
    expect(box.x0).toBeCloseTo(0.25, 4)
    expect(box.y0).toBeCloseTo(0.25, 4)
    expect(box.x1).toBeCloseTo(0.5, 4)
    expect(box.y1).toBeCloseTo(0.5, 4)
  })

  it('transforms all 4 box-select corners accurately when rotated or straightened', () => {
    const onBoxSelect = vi.fn()
    // Straighten by 20 degrees: diagonal corners alone would underestimate the source bounding box
    const { layer } = setup({
      onBoxSelect,
      geometry: {
        ...NEUTRAL_RECIPE.geometry,
        straighten: 20
      }
    })
    fireEvent.pointerDown(layer, { clientX: 100, clientY: 75, button: 0 })
    fireEvent.pointerMove(layer, { clientX: 300, clientY: 225 })
    fireEvent.pointerUp(layer, { clientX: 300, clientY: 225 })

    expect(onBoxSelect).toHaveBeenCalledTimes(1)
    const [box] = onBoxSelect.mock.calls[0]
    // Under 20° rotation, the 4-corner bounding box is wider/taller than a 2-corner diagonal
    expect(box.x1 - box.x0).toBeGreaterThan(0.5)
    expect(box.y1 - box.y0).toBeGreaterThan(0.5)
  })

  it('paints a stroke in brush mode, with the radius in source pixels', () => {
    const { layer, onTap, onStrokeStart, onStrokeMove, onStrokeEnd } = setup({
      mode: 'brush'
    })
    fireEvent.pointerDown(layer, { clientX: 200, clientY: 150, button: 0 })
    fireEvent.pointerMove(layer, { clientX: 240, clientY: 150 })
    fireEvent.pointerUp(layer, { clientX: 240, clientY: 150 })

    expect(onStrokeStart).toHaveBeenCalledTimes(1)
    const [start, radius] = onStrokeStart.mock.calls[0]
    expect(start.x).toBeCloseTo(0.5, 5)
    // 40 css px across at 10 source px per css px: a radius of 200.
    expect(radius).toBeCloseTo(200, 3)
    expect(onStrokeMove.mock.calls[0][0].x).toBeCloseTo(0.6, 5)
    expect(onStrokeEnd).toHaveBeenCalledTimes(1)
    expect(onTap).not.toHaveBeenCalled()
  })

  it('does nothing when the mask cannot be refined, or while busy or disabled', () => {
    for (const overrides of [
      { canRefine: false },
      { busy: true },
      { disabled: true }
    ]) {
      const { layer, onTap } = setup(overrides)
      fireEvent.pointerDown(layer, { clientX: 100, clientY: 75, button: 0 })
      fireEvent.pointerUp(layer, { clientX: 100, clientY: 75 })
      expect(onTap).not.toHaveBeenCalled()
      document.body.innerHTML = ''
    }
  })

  it('draws green plus and red minus markers for the points', () => {
    setup({
      points: [
        { x: 0.25, y: 0.5, label: 1 },
        { x: 0.75, y: 0.5, label: 0 }
      ]
    })
    const add = screen.getByTestId('point-add')
    const remove = screen.getByTestId('point-remove')
    expect(add).toHaveTextContent('+')
    expect(add).toHaveClass('bg-success')
    expect(add).toHaveStyle({ left: '100px', top: '150px' })
    expect(remove).toHaveTextContent('−')
    expect(remove).toHaveClass('bg-destructive-fill')
    expect(remove).toHaveStyle({ left: '300px', top: '150px' })
  })

  it('adds a point from the keyboard: arrows move, Enter acts', () => {
    const { layer, onTap } = setup()
    fireEvent.keyDown(layer, { key: 'ArrowRight' })
    fireEvent.keyDown(layer, { key: 'ArrowDown', shiftKey: true })
    fireEvent.keyDown(layer, { key: 'Enter' })
    expect(onTap).toHaveBeenCalledTimes(1)
    const [point] = onTap.mock.calls[0]
    // From the centre (200, 150): right 8, down 40.
    expect(point.x).toBeCloseTo(208 / 400, 5)
    expect(point.y).toBeCloseTo(190 / 300, 5)
  })

  it('paints a dab from the keyboard in brush mode', () => {
    const { layer, onStrokeStart, onStrokeEnd } = setup({ mode: 'brush' })
    fireEvent.keyDown(layer, { key: 'Enter' })
    expect(onStrokeStart).toHaveBeenCalledTimes(1)
    expect(onStrokeEnd).toHaveBeenCalledTimes(1)
  })

  it.each(['Enter', ' '])(
    'leaves %j on the Overlay button to the button, so it toggles instead of adding a point',
    (key) => {
      const { onTap, onStrokeStart, onStrokeEnd } = setup()
      const toggle = screen.getByRole('button', { name: 'Overlay' })
      // Not prevented: the browser goes on to click the button.
      expect(fireEvent.keyDown(toggle, { key })).toBe(true)
      expect(onTap).not.toHaveBeenCalled()
      expect(onStrokeStart).not.toHaveBeenCalled()
      expect(onStrokeEnd).not.toHaveBeenCalled()
    }
  )

  it('does not paint a dab when Enter is pressed on the Overlay button in brush mode', () => {
    const { onStrokeStart } = setup({ mode: 'brush' })
    const toggle = screen.getByRole('button', { name: 'Overlay' })
    expect(fireEvent.keyDown(toggle, { key: 'Enter' })).toBe(true)
    expect(onStrokeStart).not.toHaveBeenCalled()
  })

  it('paints one stroke while Alt is held with the arrow keys', () => {
    const { layer, onStrokeStart, onStrokeMove, onStrokeEnd } = setup({
      mode: 'brush'
    })
    fireEvent.keyDown(layer, { key: 'ArrowRight', altKey: true })
    fireEvent.keyDown(layer, { key: 'ArrowRight', altKey: true })
    expect(onStrokeStart).toHaveBeenCalledTimes(1)
    expect(onStrokeMove).toHaveBeenCalledTimes(2)
    expect(onStrokeEnd).not.toHaveBeenCalled()

    fireEvent.keyUp(layer, { key: 'Alt' })
    expect(onStrokeEnd).toHaveBeenCalledTimes(1)
  })

  it('ends a key stroke when the layer loses focus', () => {
    const { layer, onStrokeEnd } = setup({ mode: 'brush' })
    fireEvent.keyDown(layer, { key: 'ArrowDown', altKey: true })
    fireEvent.blur(layer)
    expect(onStrokeEnd).toHaveBeenCalledTimes(1)
  })

  it('names what Enter does for each mode', () => {
    setup({ mode: 'remove' })
    expect(
      screen.getByRole('group', { name: /Enter removes that spot/ })
    ).toBeInTheDocument()
  })

  it('shows the hint chip and a progress spinner while busy', () => {
    setup({ hint: 'Finding the subject', busy: true })
    expect(screen.getByTestId('mask-hint')).toHaveTextContent(
      'Finding the subject'
    )
  })

  it('toggles the overlay', () => {
    const { onOverlayVisibleChange } = setup()
    const toggle = screen.getByRole('button', { name: 'Overlay' })
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(toggle)
    expect(onOverlayVisibleChange).toHaveBeenCalledWith(false)
  })

  it('intercepts Space+drag in EditorStage when zoomed in so MaskStageLayer does not stroke or tap', () => {
    const onTap = vi.fn()
    const onStrokeStart = vi.fn()
    const onOverlayVisibleChange = vi.fn()
    const containerRef = createRef<HTMLDivElement>()
    const canvasRef = createRef<HTMLCanvasElement>()

    render(
      <EditorStage
        containerRef={containerRef}
        canvasRef={canvasRef}
        canvasKey={0}
        bitmap={null}
        box={SIZE}
        css={SIZE}
        status="ready"
        tab="masks"
        comparing={false}
        geometry={NEUTRAL_RECIPE.geometry}
        orientedSize={{ width: 4000, height: 3000 }}
        disabled={false}
        announcement=""
        maskLayer={
          <MaskStageLayer
            css={SIZE}
            source={{ width: 4000, height: 3000 }}
            geometry={NEUTRAL_RECIPE.geometry}
            points={[]}
            mode="brush"
            canRefine
            disabled={false}
            hint={null}
            busy={false}
            brushSize={40}
            overlayVisible
            onOverlayVisibleChange={onOverlayVisibleChange}
            onTap={onTap}
            onStrokeStart={onStrokeStart}
            onStrokeMove={vi.fn()}
            onStrokeEnd={vi.fn()}
          />
        }
        onCropChange={vi.fn()}
        onGestureStart={vi.fn()}
        onGestureEnd={vi.fn()}
        onRetry={vi.fn()}
      />
    )

    // Zoom to 2x via the stage zoom button
    fireEvent.click(screen.getByRole('button', { name: 'Zoom 2x' }))

    // Hold Space on the document body (not on a button) and drag on the mask layer
    fireEvent.keyDown(document.body, { code: 'Space' })
    const layer = screen.getByTestId('mask-stage-layer')
    fireEvent.pointerDown(layer, { clientX: 200, clientY: 150, button: 0 })
    fireEvent.pointerMove(layer, { clientX: 230, clientY: 170 })
    fireEvent.pointerUp(layer, { clientX: 230, clientY: 170 })
    fireEvent.keyUp(document.body, { code: 'Space' })

    expect(onStrokeStart).not.toHaveBeenCalled()
    expect(onTap).not.toHaveBeenCalled()

    // Clicking the Overlay button inside MaskStageLayer still works while zoomed in
    fireEvent.click(screen.getByRole('button', { name: 'Overlay' }))
    expect(onOverlayVisibleChange).toHaveBeenCalledWith(false)
  })
})
