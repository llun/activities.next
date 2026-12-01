/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render as baseRender, screen } from '@testing-library/react'
import { ReactElement } from 'react'

import EditRouteLoading from '@/app/(timeline)/fitness/routes/[id]/edit/loading'
import NewRouteLoading from '@/app/(timeline)/fitness/routes/new/loading'
import { PageHeaderSectionProvider } from '@/lib/components/page-header'

const render = (ui: ReactElement) =>
  baseRender(<PageHeaderSectionProvider>{ui}</PageHeaderSectionProvider>)

describe.each([
  ['new route', NewRouteLoading, false],
  ['edit route', EditRouteLoading, true]
])('fitness %s loading', (_screen, Loading, saved) => {
  it('draws the Back link and the four totals', () => {
    render(<Loading />)

    expect(
      screen.getByRole('link', { name: 'Back to routes' })
    ).toBeInTheDocument()
    for (const label of [
      'Distance',
      'Elev gain',
      'Elev loss',
      'Est. moving time'
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument()
    }
  })

  // As `RoutePlanner` lays it out: toolbar, map, resize handle, hint line and
  // totals in one frame, the chart too once a route is loaded, then the
  // Waypoints section below it.
  it('draws the planner frame and the Waypoints section', () => {
    const { container } = render(<Loading />)

    const frames = container.querySelectorAll('.rounded-lg.border')
    const planner = frames[0]
    expect(planner).toContainElement(screen.getByText('Distance'))
    expect(planner.children).toHaveLength(saved ? 6 : 5)
    // The Waypoints rows sit in a frame of their own after the planner's.
    expect(frames).toHaveLength(saved ? 2 : 1)
    expect(planner.nextElementSibling).toHaveAttribute('aria-hidden')
  })
})
