/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen, within } from '@testing-library/react'

import Page from './page'

const mockRedirect = vi.fn((_url: string) => {
  throw new Error('NEXT_REDIRECT')
})
vi.mock('next/navigation', () => ({
  redirect: (url: string) => mockRedirect(url)
}))

const mockDb = {
  getFitnessPlannedRoutesByActor: vi.fn(),
  getFitnessActivitySummary: vi.fn()
}
vi.mock('@/lib/database', () => ({ getDatabase: () => mockDb }))
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: vi.fn(async () => ({ user: { id: 'user-1' } }))
}))
vi.mock('@/lib/components/fitness/RouteOutline', () => ({
  RouteOutline: ({ polyline }: { polyline: string }) => (
    <span data-testid="outline" data-polyline={polyline} />
  )
}))
const mockGetActorFromSession = vi.fn()
vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: () => mockGetActorFromSession()
}))

const NOW = Date.UTC(2026, 10, 30, 12)
const DAY = 86_400_000

const summary = (overrides: Record<string, unknown> = {}) => ({
  id: 'route-1',
  actorId: 'https://llun.test/users/alice',
  name: 'Sunday Loop',
  sport: 'ride',
  distanceMeters: 36_000,
  elevationGainMeters: 40,
  elevationLossMeters: 40,
  previewPolyline: '_p~iF~ps|U_ulLnnqC',
  createdAt: NOW - 5 * DAY,
  updatedAt: NOW - 2 * DAY,
  ...overrides
})

describe('Routes page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(Date, 'now').mockReturnValue(NOW)
    mockGetActorFromSession.mockResolvedValue({
      id: 'https://llun.test/users/alice'
    })
    mockDb.getFitnessActivitySummary.mockResolvedValue([])
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('sends a signed-out visitor to sign in', async () => {
    mockGetActorFromSession.mockResolvedValue(null)

    await expect(Page()).rejects.toThrow('NEXT_REDIRECT')
    expect(mockRedirect).toHaveBeenCalledWith('/auth/signin')
  })

  it('shows the empty state with a Create route action', async () => {
    mockDb.getFitnessPlannedRoutesByActor.mockResolvedValue([])

    render(await Page())

    expect(screen.getByText('No routes yet')).toBeInTheDocument()
    const links = screen.getAllByRole('link', { name: 'Create route' })
    expect(links).toHaveLength(2)
    for (const link of links) {
      expect(link).toHaveAttribute('href', '/fitness/routes/new')
    }
  })

  it('lists each route as a row linking to its page', async () => {
    mockDb.getFitnessPlannedRoutesByActor.mockResolvedValue([
      summary({ shareToken: 'tok-1' }),
      summary({
        id: 'route-2',
        name: 'Commute',
        sport: 'kayak',
        distanceMeters: 22_000,
        elevationGainMeters: undefined,
        previewPolyline: 'commute-line',
        updatedAt: NOW - 3 * DAY
      })
    ])
    // Four weeks at 10 m/s on the bike.
    mockDb.getFitnessActivitySummary.mockResolvedValue([
      {
        activityType: 'Ride',
        totalDistanceMeters: 36_000,
        totalDurationSeconds: 3600
      }
    ])

    render(await Page())

    expect(mockDb.getFitnessPlannedRoutesByActor).toHaveBeenCalledWith({
      actorId: 'https://llun.test/users/alice'
    })
    const list = screen.getByRole('list', { name: 'Routes' })
    const [first, second] = within(list).getAllByRole('link')
    expect(first).toHaveAttribute('href', '/fitness/routes/route-1')
    expect(first).toHaveTextContent('Sunday Loop')
    // The whole line, so "1h 38m" at the default speed would not match.
    expect(
      within(first).getByText('Ride · 36.0 km · 40 m gain · 1h')
    ).toBeInTheDocument()
    expect(first).toHaveTextContent('Edited 2d ago')
    expect(within(first).getByText('Shared')).toBeInTheDocument()
    // Not a planner sport: the raw label, no gain, and the default ride speed.
    expect(within(second).getByText('kayak · 22.0 km · 1h')).toBeInTheDocument()
    expect(second).toHaveTextContent('Edited 3d ago')
    expect(within(second).queryByText('Shared')).not.toBeInTheDocument()
    // Each row draws its own route's outline.
    expect(within(first).getByTestId('outline')).toHaveAttribute(
      'data-polyline',
      '_p~iF~ps|U_ulLnnqC'
    )
    expect(within(second).getByTestId('outline')).toHaveAttribute(
      'data-polyline',
      'commute-line'
    )
  })
})
