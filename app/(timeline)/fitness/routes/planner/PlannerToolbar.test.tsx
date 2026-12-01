/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'

import { PlannerToolbar } from '@/app/(timeline)/fitness/routes/planner/PlannerToolbar'
import { RoutePlannerSkeleton } from '@/app/(timeline)/fitness/routes/planner/RoutePlannerSkeleton'

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const renderToolbar = (
  props: Partial<Parameters<typeof PlannerToolbar>[0]> = {}
) => {
  const handlers = {
    onSportChange: vi.fn(),
    onManualChange: vi.fn(),
    onUpload: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onReverse: vi.fn(),
    onClear: vi.fn(),
    onLocate: vi.fn()
  }
  render(
    <PlannerToolbar
      sport="ride"
      manual={false}
      routingEnabled
      canUndo
      canRedo={false}
      canReverse
      canClear
      {...handlers}
      {...props}
    />
  )
  return handlers
}

describe('PlannerToolbar', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('opens the file picker from the upload button', () => {
    renderToolbar()
    const input = screen.getByLabelText<HTMLInputElement>('Upload GPX or TCX')
    const click = vi.spyOn(input, 'click').mockImplementation(() => {})

    fireEvent.click(screen.getByRole('button', { name: 'Upload GPX or TCX' }))

    expect(click).toHaveBeenCalled()
    expect(input).toHaveAttribute('accept', '.gpx,.tcx')
  })

  it('hands over the chosen file and clears the input for the next pick', () => {
    const { onUpload } = renderToolbar()
    const input = screen.getByLabelText<HTMLInputElement>('Upload GPX or TCX')
    const file = new File(['<gpx />'], 'ride.gpx')

    fireEvent.change(input, { target: { files: [file] } })

    expect(onUpload).toHaveBeenCalledWith(file)
    expect(input.value).toBe('')
  })

  it('offers only the planned route sports', () => {
    const { onSportChange } = renderToolbar()
    const sport = screen.getByRole('combobox', { name: 'Sport' })

    expect(
      Array.from(sport.querySelectorAll('option')).map((option) => option.value)
    ).not.toContain('virtual_ride')
    fireEvent.change(sport, { target: { value: 'hike' } })
    expect(onSportChange).toHaveBeenCalledWith('hike')
  })

  it('disables what cannot be done', () => {
    renderToolbar({ canReverse: false, canClear: false })

    expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Redo' })).toBeDisabled()
    expect(
      screen.getByRole('button', { name: 'Reverse direction' })
    ).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Clear route' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'My location' })).toBeEnabled()
  })

  it('is drawn by the planner skeleton as the same wrapping row', () => {
    // The toolbar's row: its classes, and those of the icon group at its end
    // with how many buttons it holds.
    const row = (container: HTMLElement) => {
      const element = container.querySelector('.flex-wrap')
      const group = element?.lastElementChild
      return [element?.className, group?.className, group?.children.length]
    }

    const { container: toolbar, unmount } = render(
      <PlannerToolbar
        sport="ride"
        manual={false}
        routingEnabled
        canUndo
        canRedo
        canReverse
        canClear
        onSportChange={vi.fn()}
        onManualChange={vi.fn()}
        onUpload={vi.fn()}
        onUndo={vi.fn()}
        onRedo={vi.fn()}
        onReverse={vi.fn()}
        onClear={vi.fn()}
        onLocate={vi.fn()}
      />
    )
    const loaded = row(toolbar)
    unmount()
    const { container: skeleton } = render(
      <RoutePlannerSkeleton label="Loading planner" />
    )

    expect(loaded[2]).toBe(5)
    expect(row(skeleton)).toEqual(loaded)
  })
})
