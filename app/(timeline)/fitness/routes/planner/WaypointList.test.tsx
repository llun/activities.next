/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, within } from '@testing-library/react'

import { WaypointList } from '@/app/(timeline)/fitness/routes/planner/WaypointList'

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const renderList = (
  props: Partial<Parameters<typeof WaypointList>[0]> = {}
) => {
  const handlers = {
    onDelete: vi.fn(),
    onEndAt: vi.fn(),
    onStraightChange: vi.fn()
  }
  render(
    <WaypointList
      count={3}
      legs={[{ kind: 'snapped' }, { kind: 'straight' }]}
      legDistances={[1200, 5200]}
      routingEnabled
      {...handlers}
      {...props}
    />
  )
  return handlers
}

const row = (index: number) => screen.getAllByRole('listitem')[index]

describe('WaypointList', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('names each point and its distance from the previous one', () => {
    renderList()

    expect(row(0)).toHaveTextContent(/^Start$/)
    expect(row(1)).toHaveTextContent('Waypoint 1')
    expect(row(1)).toHaveTextContent('1.20 km from the previous point')
    expect(row(2)).toHaveTextContent('End')
  })

  it('offers each row only the controls that apply to it', () => {
    renderList()

    expect(
      within(row(0)).queryByRole('switch', { name: 'Straight line to here' })
    ).not.toBeInTheDocument()
    expect(
      within(row(2)).queryByRole('button', { name: 'End route here' })
    ).not.toBeInTheDocument()
    expect(
      within(row(1)).getByRole('switch', { name: 'Straight line to here' })
    ).not.toBeChecked()
    expect(
      within(row(2)).getByRole('switch', { name: 'Straight line to here' })
    ).toBeChecked()
  })

  it('hands each action its point', () => {
    const { onDelete, onEndAt, onStraightChange } = renderList()

    fireEvent.click(
      within(row(1)).getByRole('switch', { name: 'Straight line to here' })
    )
    fireEvent.click(
      within(row(1)).getByRole('button', { name: 'End route here' })
    )
    fireEvent.click(
      within(row(2)).getByRole('button', { name: 'Delete point' })
    )

    expect(onStraightChange).toHaveBeenCalledWith(1, true)
    expect(onEndAt).toHaveBeenCalledWith(1)
    expect(onDelete).toHaveBeenCalledWith(2)
  })

  it('hides the straight line switch when snapping is not set up', () => {
    renderList({ routingEnabled: false })

    expect(
      screen.queryByRole('switch', { name: 'Straight line to here' })
    ).not.toBeInTheDocument()
  })

  it('says how to start when there are no points', () => {
    renderList({ count: 0, legs: [], legDistances: [] })

    expect(screen.queryByRole('list')).not.toBeInTheDocument()
    expect(screen.getByText(/Click the map/)).toBeInTheDocument()
  })
})
