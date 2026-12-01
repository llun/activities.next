/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'
import type { ReactElement } from 'react'

import {
  deleteFitnessPlannedRoute,
  shareFitnessPlannedRoute,
  unshareFitnessPlannedRoute
} from '@/lib/client'
import type { PlannedRouteMapProps } from '@/lib/components/fitness/plannedRouteMapTypes'
import { PageHeaderSectionProvider } from '@/lib/components/page-header'
import { encodeLeg } from '@/lib/fitness/plannedRoute/geometry'
import type { PlannedRouteEntity } from '@/lib/services/fitness-planned-routes/entities'

import { RouteDetailView } from './RouteDetailView'
import Loading from './loading'

const mockPush = vi.fn()
const mockRefresh = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, refresh: mockRefresh })
}))

vi.mock('@/lib/components/fitness/PlannedRouteMapView', () => ({
  PlannedRouteMapView: (props: PlannedRouteMapProps) => (
    <div data-testid="route-map" aria-label={props.ariaLabel} />
  )
}))

vi.mock('@/lib/client', () => ({
  deleteFitnessPlannedRoute: vi.fn(),
  shareFitnessPlannedRoute: vi.fn(),
  unshareFitnessPlannedRoute: vi.fn()
}))

const mockShare = vi.mocked(shareFitnessPlannedRoute)
const mockUnshare = vi.mocked(unshareFitnessPlannedRoute)
const mockDelete = vi.mocked(deleteFitnessPlannedRoute)

const DAY = 86_400_000
const NOW = Date.UTC(2026, 10, 30, 12)

const createRoute = (
  overrides: Partial<PlannedRouteEntity> = {}
): PlannedRouteEntity => ({
  id: 'route-1',
  name: 'Sunday Loop',
  description: 'Coffee stop\nthen home',
  sport: 'ride',
  distanceMeters: 36_000,
  elevationGainMeters: 40,
  elevationLossMeters: 38,
  previewPolyline: '',
  route: {
    version: 1,
    waypoints: [
      { lat: 52, lng: 5 },
      { lat: 52.01, lng: 5 }
    ],
    legs: [
      encodeLeg('snapped', [
        { lat: 52, lng: 5, elevation: null },
        { lat: 52.01, lng: 5, elevation: null }
      ])
    ]
  },
  shareToken: null,
  createdAt: NOW - 5 * DAY,
  updatedAt: NOW - 2 * DAY,
  ...overrides
})

const renderView = ({
  route = createRoute(),
  touchesPrivacyLocation = false
}: {
  route?: PlannedRouteEntity
  touchesPrivacyLocation?: boolean
} = {}) =>
  render(
    <RouteDetailView
      route={route}
      mapProvider={{ type: 'osm' }}
      speeds={{ ride: 10 }}
      currentTime={NOW}
      touchesPrivacyLocation={touchesPrivacyLocation}
      shareOrigin="https://llun.test"
    />
  )

describe('RouteDetailView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('shows the route name, sport, age, totals and description', () => {
    renderView()

    expect(
      screen.getByRole('heading', { name: 'Sunday Loop' })
    ).toBeInTheDocument()
    expect(screen.getByText('Ride · Edited 2d ago')).toBeInTheDocument()
    expect(screen.getByLabelText('Map of Sunday Loop')).toBeInTheDocument()
    expect(screen.getByText('36.0 km')).toBeInTheDocument()
    expect(screen.getByText('40 m')).toBeInTheDocument()
    expect(screen.getByText('38 m')).toBeInTheDocument()
    // 36 km at the owner's 10 m/s.
    expect(screen.getByText('1h')).toBeInTheDocument()
    expect(screen.getByText(/Coffee stop/)).toHaveClass('whitespace-pre-line')
    expect(screen.getByRole('link', { name: 'Edit' })).toHaveAttribute(
      'href',
      '/fitness/routes/route-1/edit'
    )
    expect(
      screen.getByRole('link', { name: 'Back to routes' })
    ).toHaveAttribute('href', '/fitness/routes')
    expect(
      screen.getByRole('button', { name: 'Download GPX' })
    ).toBeInTheDocument()
  })

  it('puts the three actions under the title on a phone', () => {
    renderView()

    const actions = screen.getByRole('link', { name: 'Edit' }).parentElement
    expect(actions).toHaveClass('self-start')
    expect(actions).toHaveClass('sm:self-center')
  })

  it('creates a share link straight away when no end is in a privacy location', async () => {
    mockShare.mockResolvedValue('tok-1')
    renderView()

    expect(screen.getByText('Only you can see this route.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Create share link' }))

    expect(await screen.findByLabelText('Share link')).toHaveValue(
      'https://llun.test/u/routes/tok-1'
    )
    expect(mockShare).toHaveBeenCalledWith('route-1')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(
      screen.queryByText('The link shows the whole line')
    ).not.toBeInTheDocument()
  })

  it('asks before sharing a route that starts or ends in a privacy location', async () => {
    mockShare.mockResolvedValue('tok-1')
    renderView({ touchesPrivacyLocation: true })

    fireEvent.click(screen.getByRole('button', { name: 'Create share link' }))
    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText('Share the whole route?')
    ).toBeInTheDocument()
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Keep private' })
    )
    expect(mockShare).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Create share link' }))
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Share anyway'
      })
    )

    expect(await screen.findByLabelText('Share link')).toHaveValue(
      'https://llun.test/u/routes/tok-1'
    )
    expect(mockShare).toHaveBeenCalledWith('route-1')
    expect(
      screen.getByText('The link shows the whole line')
    ).toBeInTheDocument()
  })

  it('shows the failure when the link cannot be created', async () => {
    mockShare.mockRejectedValue(new Error('Failed to share the route.'))
    renderView()

    fireEvent.click(screen.getByRole('button', { name: 'Create share link' }))

    expect(
      await screen.findByText('Failed to share the route.')
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Create share link' })
    ).toBeEnabled()
  })

  it('stops sharing', async () => {
    mockUnshare.mockResolvedValue(undefined)
    renderView({ route: createRoute({ shareToken: 'tok-1' }) })

    expect(screen.getByLabelText('Share link')).toHaveValue(
      'https://llun.test/u/routes/tok-1'
    )
    fireEvent.click(screen.getByRole('button', { name: 'Stop sharing' }))

    expect(
      await screen.findByText('Only you can see this route.')
    ).toBeInTheDocument()
    expect(mockUnshare).toHaveBeenCalledWith('route-1')
    expect(screen.queryByLabelText('Share link')).not.toBeInTheDocument()
  })

  it.each([
    { description: 'warns', touchesPrivacyLocation: true, warns: true },
    {
      description: 'does not warn',
      touchesPrivacyLocation: false,
      warns: false
    }
  ])(
    '$description on a shared route by its privacy locations',
    ({ touchesPrivacyLocation, warns }) => {
      renderView({
        route: createRoute({ shareToken: 'tok-1' }),
        touchesPrivacyLocation
      })

      expect(screen.queryByText('The link shows the whole line') !== null).toBe(
        warns
      )
    }
  )

  it('deletes after confirming and returns to the list', async () => {
    mockDelete.mockResolvedValue(undefined)
    renderView()

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Delete this route?')).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'This cannot be undone. A share link to it stops working.'
      )
    ).toBeInTheDocument()
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Delete route' })
    )

    await waitFor(() => expect(mockRefresh).toHaveBeenCalled())
    expect(mockDelete).toHaveBeenCalledWith('route-1')
    expect(mockPush).toHaveBeenCalledWith('/fitness/routes')
  })

  it('keeps the dialog open with the error when the delete fails', async () => {
    mockDelete.mockRejectedValue(new Error('Failed to delete the route.'))
    renderView()

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Delete route'
      })
    )

    expect(
      await screen.findByText('Failed to delete the route.')
    ).toBeInTheDocument()
    expect(mockPush).not.toHaveBeenCalled()
  })

  it('has the loading screen stack its header actions as the loaded page does', () => {
    // The title row and the actions box around it, as the section layout
    // draws them.
    const header = (ui: ReactElement) => {
      const { container, unmount } = render(
        <PageHeaderSectionProvider>{ui}</PageHeaderSectionProvider>
      )
      const row = container.querySelector('h2')?.parentElement?.parentElement
      const classes = [row?.className, row?.lastElementChild?.className]
      unmount()
      return classes
    }

    const loaded = header(
      <RouteDetailView
        route={createRoute()}
        mapProvider={{ type: 'osm' }}
        speeds={{ ride: 10 }}
        currentTime={NOW}
        touchesPrivacyLocation={false}
        shareOrigin="https://llun.test"
      />
    )
    expect(loaded[0]).toContain('flex-col')
    expect(header(<Loading />)).toEqual(loaded)
  })
})
