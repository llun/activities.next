/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, within } from '@testing-library/react'

import { RoutePlanner } from '@/app/(timeline)/fitness/routes/planner/RoutePlanner'
import {
  createFitnessPlannedRoute,
  getFitnessRouteDirections,
  isNoRouteError,
  updateFitnessPlannedRoute
} from '@/lib/client'
import type { PlannedRouteMapProps } from '@/lib/components/fitness/plannedRouteMapTypes'
import { encodeLeg } from '@/lib/fitness/plannedRoute/geometry'
import type {
  PlannedRouteDocument,
  PlannedRouteLeg
} from '@/lib/fitness/plannedRoute/types'
import type { PlannedRouteEntity } from '@/lib/services/fitness-planned-routes/entities'
import { createDeferred } from '@/lib/testing/deferred'

const map = vi.hoisted(() => ({
  props: null as PlannedRouteMapProps | null
}))
const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }))

vi.mock('@/lib/components/fitness/PlannedRouteMapView', () => ({
  PlannedRouteMapView: (props: PlannedRouteMapProps) => {
    map.props = props
    return <div aria-label={props.ariaLabel} />
  }
}))

vi.mock('next/navigation', () => ({
  useRouter: () => router
}))

vi.mock('@/lib/client', () => ({
  createFitnessPlannedRoute: vi.fn(),
  updateFitnessPlannedRoute: vi.fn(),
  getFitnessRouteDirections: vi.fn(),
  isNoRouteError: vi.fn()
}))

const mockDirections = vi.mocked(getFitnessRouteDirections)
const mockCreate = vi.mocked(createFitnessPlannedRoute)
const mockUpdate = vi.mocked(updateFitnessPlannedRoute)

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const A = { lat: 52, lng: 5 }
const B = { lat: 52.01, lng: 5.01 }
const C = { lat: 52.02, lng: 5.03 }

// A snapped stretch through a bend, with elevation.
const snapped = (from: typeof A, to: typeof A): PlannedRouteLeg =>
  encodeLeg('snapped', [
    { ...from, elevation: 10 },
    {
      lat: (from.lat + to.lat) / 2,
      lng: (from.lng + to.lng) / 2 - 0.002,
      elevation: 30
    },
    { ...to, elevation: 20 }
  ])

const answerDirections = () =>
  mockDirections.mockImplementation(async ({ points }) =>
    points.slice(1).map((to, index) => snapped(points[index], to))
  )

const entity = (id: string): PlannedRouteEntity =>
  ({ id }) as unknown as PlannedRouteEntity

const renderPlanner = (
  props: Partial<Parameters<typeof RoutePlanner>[0]> = {}
) =>
  render(
    <RoutePlanner
      mapProvider={{ type: 'openfreemap' } as never}
      routingEnabled
      speeds={{}}
      {...props}
    />
  )

const tap = (point: { lat: number; lng: number }) =>
  act(async () => {
    map.props?.onTap?.({
      point,
      toleranceMeters: 30,
      client: { x: 40, y: 60 }
    })
  })

const gpxFile = (name: string, trackName: string) =>
  new File(
    [
      `<?xml version="1.0"?><gpx version="1.1"><trk><name>${trackName}</name><trkseg><trkpt lat="52" lon="5"><ele>1</ele></trkpt><trkpt lat="52.001" lon="5.001"><ele>2</ele></trkpt><trkpt lat="52.002" lon="5.002"><ele>3</ele></trkpt></trkseg></trk></gpx>`
    ],
    name,
    { type: 'application/gpx+xml' }
  )

const straight = (from: typeof A, to: typeof A): PlannedRouteLeg =>
  encodeLeg('straight', [
    { ...from, elevation: null },
    { ...to, elevation: null }
  ])

const waypoints = () =>
  within(screen.getByRole('list', { name: 'Waypoints' }))
    .getAllByRole('listitem')
    // The row's label is the element the row's controls are described by.
    .map((item) => item.querySelector('[id]')?.textContent)

describe('RoutePlanner', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', ResizeObserverStub)
    map.props = null
    router.push.mockReset()
    router.refresh.mockReset()
    mockDirections.mockReset()
    mockCreate.mockReset()
    mockUpdate.mockReset()
    vi.mocked(isNoRouteError).mockReturnValue(false)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    // @ts-expect-error remove a geolocation stub a test may have defined
    delete navigator.geolocation
  })

  it('adds two points from two map taps and asks for one stretch', async () => {
    answerDirections()
    renderPlanner()

    await tap(A)
    await tap(B)

    expect(waypoints()).toEqual(['Start', 'End'])
    expect(mockDirections).toHaveBeenCalledTimes(1)
    expect(mockDirections).toHaveBeenCalledWith({
      sport: 'ride',
      points: [A, B]
    })
    expect(map.props?.lines.map((line) => line.style)).toEqual(['solid'])
    expect(map.props?.markers.map((marker) => marker.role)).toEqual([
      'start',
      'end'
    ])
  })

  it('shows the estimate in hours and minutes, as the route pages do', async () => {
    answerDirections()
    renderPlanner()
    await tap(A)
    await tap(B)

    expect(screen.getByText(/^\d+h(\s\d+m)?$|^\d+m$/)).toBeInTheDocument()
    expect(screen.queryByText(/^\d+:\d{2}(:\d{2})?$/)).toBeNull()
  })

  it('inserts a point where the line is tapped without asking again', async () => {
    answerDirections()
    renderPlanner()
    await tap(A)
    await tap(B)

    // The bend of the snapped stretch.
    await tap({ lat: 52.005, lng: 5.003 })

    expect(waypoints()).toEqual(['Start', 'Waypoint 1', 'End'])
    expect(mockDirections).toHaveBeenCalledTimes(1)
    expect(map.props?.lines.map((line) => line.points.length)).toEqual([2, 2])
  })

  it('opens the point menu on a marker and deletes the point', async () => {
    answerDirections()
    renderPlanner()
    await tap(A)
    await tap(B)

    await tap(A)
    const menu = screen.getByRole('menu', { name: 'Start' })
    fireEvent.click(
      within(menu).getByRole('menuitem', { name: 'Delete point' })
    )

    expect(waypoints()).toEqual(['Start'])
  })

  it('undoes and redoes a point', async () => {
    answerDirections()
    renderPlanner()
    await tap(A)
    await tap(B)

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(waypoints()).toEqual(['Start'])

    fireEvent.click(screen.getByRole('button', { name: 'Redo' }))
    expect(waypoints()).toEqual(['Start', 'End'])
    expect(screen.getByRole('button', { name: 'Redo' })).toBeDisabled()
  })

  it('draws straight stretches in Manual mode and asks nothing', async () => {
    renderPlanner()
    fireEvent.click(screen.getByRole('switch', { name: 'Manual mode' }))

    await tap(A)
    await tap(B)

    expect(mockDirections).not.toHaveBeenCalled()
    expect(map.props?.lines[0].points).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Save route' })).toBeEnabled()
  })

  it('keeps Manual mode on when snapping is not set up', async () => {
    renderPlanner({ routingEnabled: false })

    const manual = screen.getByRole('switch', { name: 'Manual mode' })
    expect(manual).toBeChecked()
    expect(manual).toBeDisabled()
    expect(
      screen.getByText(
        'Snapping to roads is not set up on this server, so every stretch is a straight line.'
      )
    ).toBeInTheDocument()

    await tap(A)
    await tap(B)
    expect(mockDirections).not.toHaveBeenCalled()
    expect(
      screen.queryByRole('switch', { name: 'Straight line to here' })
    ).not.toBeInTheDocument()
  })

  it('warns about a stretch that could not be snapped and asks again on Retry', async () => {
    mockDirections.mockRejectedValueOnce(new Error('Service down'))
    renderPlanner()
    await tap(A)
    await tap(B)

    expect(
      screen.getByText(
        '1 stretch could not be snapped to roads and is drawn as straight dashed lines.'
      )
    ).toBeInTheDocument()
    expect(map.props?.lines.map((line) => line.style)).toEqual(['dashed'])

    answerDirections()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    })

    expect(mockDirections).toHaveBeenCalledTimes(2)
    expect(map.props?.lines.map((line) => line.style)).toEqual(['solid'])
  })

  it('replaces the route with an uploaded GPX file and fits the map', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    renderPlanner()

    const input = screen.getByLabelText('Upload GPX or TCX')
    fireEvent.change(input, {
      target: { files: [gpxFile('loop.gpx', 'River loop')] }
    })
    await screen.findByText('End')

    expect(waypoints()).toEqual(['Start', 'End'])
    // The file is read in the browser: nothing is sent anywhere.
    expect(fetch).not.toHaveBeenCalled()
    expect(mockDirections).not.toHaveBeenCalled()
    expect(mockCreate).not.toHaveBeenCalled()
    expect(map.props?.lines[0].points).toHaveLength(3)
    expect(map.props?.focus).toEqual({ type: 'fit', nonce: 2 })

    fireEvent.click(screen.getByRole('button', { name: 'Save route' }))
    expect(screen.getByLabelText('Route name')).toHaveValue('River loop')
  })

  it('names the route after the latest uploaded file', async () => {
    renderPlanner()
    const input = screen.getByLabelText('Upload GPX or TCX')

    fireEvent.change(input, {
      target: { files: [gpxFile('loop.gpx', 'River loop')] }
    })
    await screen.findByText('End')
    fireEvent.change(input, {
      target: { files: [gpxFile('hill.gpx', 'Hill climb')] }
    })
    await act(async () => {})

    fireEvent.click(screen.getByRole('button', { name: 'Save route' }))
    expect(screen.getByLabelText('Route name')).toHaveValue('Hill climb')
  })

  it('keeps a saved route’s name when a file is uploaded', async () => {
    renderPlanner({
      routingEnabled: false,
      initial: {
        id: 'route-9',
        name: 'Commute',
        description: null,
        sport: 'ride',
        route: { version: 1, waypoints: [A, B], legs: [straight(A, B)] }
      }
    })

    fireEvent.change(screen.getByLabelText('Upload GPX or TCX'), {
      target: { files: [gpxFile('loop.gpx', 'River loop')] }
    })
    await act(async () => {})

    fireEvent.click(screen.getByRole('button', { name: 'Save route' }))
    expect(screen.getByLabelText('Route name')).toHaveValue('Commute')
  })

  it('says which limit a route breaks and keeps Save off', () => {
    // 201 points, one over the limit.
    const points = Array.from({ length: 201 }, (_, i) => ({
      lat: 52 + i * 0.001,
      lng: 5
    }))
    renderPlanner({
      routingEnabled: false,
      initial: {
        id: 'route-9',
        name: 'Long',
        description: null,
        sport: 'ride',
        route: {
          version: 1,
          waypoints: points,
          legs: points.slice(1).map((to, i) => straight(points[i], to))
        }
      }
    })

    expect(
      screen.getByText(
        'A route can have at most 200 points. Remove some to save it.'
      )
    ).toBeVisible()
    expect(screen.getByRole('button', { name: 'Save route' })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'Clear route' }))
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Clear route'
      })
    )
    expect(screen.queryByText(/Remove some to save it/)).toBeNull()
  })

  it('shows why an uploaded file was refused', async () => {
    renderPlanner()
    const file = new File(['<gpx></gpx>'], 'empty.gpx')

    fireEvent.change(screen.getByLabelText('Upload GPX or TCX'), {
      target: { files: [file] }
    })

    expect(
      await screen.findByText('This file has no route in it.')
    ).toBeInTheDocument()
  })

  it('saves once two points are in and no stretch is pending, then opens the route', async () => {
    const directions = createDeferred<PlannedRouteLeg[]>()
    mockDirections.mockReturnValueOnce(directions.promise)
    mockCreate.mockResolvedValue(entity('route-1'))
    renderPlanner({ speeds: { ride: 10 } })
    const save = () => screen.getByRole('button', { name: 'Save route' })

    expect(save()).toBeDisabled()
    await tap(A)
    await tap(B)
    expect(save()).toBeDisabled()

    await act(async () => directions.resolve([snapped(A, B)]))
    expect(save()).toBeEnabled()

    fireEvent.click(save())
    const dialog = screen.getByRole('dialog', { name: 'Save route' })
    fireEvent.change(within(dialog).getByLabelText('Route name'), {
      target: { value: ' Morning ride ' }
    })
    await act(async () => {
      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Save route' })
      )
    })

    expect(mockCreate).toHaveBeenCalledWith({
      name: 'Morning ride',
      description: null,
      sport: 'ride',
      route: {
        version: 1,
        waypoints: [A, B],
        legs: [snapped(A, B)]
      }
    })
    expect(router.push).toHaveBeenCalledWith('/fitness/routes/route-1')
    expect(router.refresh).toHaveBeenCalled()
  })

  it('keeps the save dialog open with the error when saving fails', async () => {
    mockCreate.mockRejectedValue(new Error('Failed to save the route.'))
    renderPlanner({ routingEnabled: false })
    await tap(A)
    await tap(B)

    fireEvent.click(screen.getByRole('button', { name: 'Save route' }))
    const dialog = screen.getByRole('dialog', { name: 'Save route' })
    fireEvent.change(within(dialog).getByLabelText('Route name'), {
      target: { value: 'Ride' }
    })
    await act(async () => {
      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Save route' })
      )
    })

    expect(within(dialog).getByText('Failed to save the route.')).toBeVisible()
    expect(router.push).not.toHaveBeenCalled()
  })

  it('loads a saved route, fits it and updates it', async () => {
    mockUpdate.mockResolvedValue(entity('route-9'))
    const route: PlannedRouteDocument = {
      version: 1,
      waypoints: [A, B, C],
      legs: [
        snapped(A, B),
        encodeLeg('straight', [
          { ...B, elevation: null },
          { ...C, elevation: null }
        ])
      ]
    }
    renderPlanner({
      initial: {
        id: 'route-9',
        name: 'Commute',
        description: 'To work',
        sport: 'run',
        route
      }
    })

    expect(screen.getByRole('heading', { name: 'Edit route' })).toBeVisible()
    expect(waypoints()).toEqual(['Start', 'Waypoint 1', 'End'])
    expect(screen.getByRole('combobox', { name: 'Sport' })).toHaveValue('run')
    expect(map.props?.focus).toEqual({ type: 'fit', nonce: 1 })
    expect(mockDirections).not.toHaveBeenCalled()
    expect(screen.getByRole('link', { name: 'Cancel' })).toHaveAttribute(
      'href',
      '/fitness/routes/route-9'
    )

    fireEvent.click(screen.getByRole('button', { name: 'Save route' }))
    const dialog = screen.getByRole('dialog', { name: 'Save route' })
    expect(within(dialog).getByLabelText('Route name')).toHaveValue('Commute')
    expect(within(dialog).getByLabelText('Description')).toHaveValue('To work')
    await act(async () => {
      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Save route' })
      )
    })

    expect(mockUpdate).toHaveBeenCalledWith('route-9', {
      name: 'Commute',
      description: 'To work',
      sport: 'run',
      route
    })
    expect(router.push).toHaveBeenCalledWith('/fitness/routes/route-9')
  })

  it('reverses a saved snapped route without routing, keeping the stretches drawn', async () => {
    renderPlanner({
      routingEnabled: false,
      initial: {
        id: 'route-9',
        name: 'Commute',
        description: null,
        sport: 'ride',
        route: {
          version: 1,
          waypoints: [A, B, C],
          legs: [snapped(A, B), snapped(B, C)]
        }
      }
    })

    fireEvent.click(screen.getByRole('button', { name: 'Reverse direction' }))

    expect(map.props?.lines.map((line) => line.style)).toEqual([
      'solid',
      'solid'
    ])
    expect(map.props?.lines.map((line) => line.points.length)).toEqual([3, 3])
    expect(map.props?.lines[0].points[0]).toMatchObject(C)
    expect(map.props?.lines[1].points[2]).toMatchObject(A)
    expect(screen.getByRole('button', { name: 'Save route' })).toBeEnabled()
  })

  it('routes a reversed snapped route again when routing is on', async () => {
    answerDirections()
    renderPlanner({
      initial: {
        id: 'route-9',
        name: 'Commute',
        description: null,
        sport: 'ride',
        route: {
          version: 1,
          waypoints: [A, B, C],
          legs: [snapped(A, B), snapped(B, C)]
        }
      }
    })
    expect(mockDirections).not.toHaveBeenCalled()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reverse direction' }))
    })

    expect(mockDirections).toHaveBeenCalledWith({
      sport: 'ride',
      points: [C, B, A]
    })
  })

  it('asks before routing snapped stretches again for another sport', async () => {
    answerDirections()
    renderPlanner()
    await tap(A)
    await tap(B)

    fireEvent.change(screen.getByRole('combobox', { name: 'Sport' }), {
      target: { value: 'run' }
    })
    expect(screen.getByRole('dialog', { name: 'Switch sport?' })).toBeVisible()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Switch' }))
    })

    expect(mockDirections).toHaveBeenLastCalledWith({
      sport: 'run',
      points: [A, B]
    })
  })

  it('clears the route from the toolbar', async () => {
    renderPlanner({ routingEnabled: false })
    await tap(A)
    await tap(B)

    fireEvent.click(screen.getByRole('button', { name: 'Clear route' }))
    const dialog = screen.getByRole('dialog', { name: 'Clear all 2 points?' })
    expect(map.props?.markers).toHaveLength(2)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear route' }))

    expect(screen.queryByRole('list', { name: 'Waypoints' })).toBeNull()
    expect(map.props?.markers).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(waypoints()).toEqual(['Start', 'End'])
  })

  it('clears a single point without asking', async () => {
    renderPlanner({ routingEnabled: false })
    await tap(A)

    fireEvent.click(screen.getByRole('button', { name: 'Clear route' }))

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('list', { name: 'Waypoints' })).toBeNull()
  })

  it('keeps the route when the clear question is cancelled', async () => {
    renderPlanner({ routingEnabled: false })
    await tap(A)
    await tap(B)

    fireEvent.click(screen.getByRole('button', { name: 'Clear route' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(waypoints()).toEqual(['Start', 'End'])
  })

  it('moves the dragged point and only that one', async () => {
    renderPlanner({ routingEnabled: false })
    await tap(A)
    await tap(B)
    await tap(C)
    const D = { lat: 52.015, lng: 5.02 }

    await act(async () => map.props?.onMarkerDragEnd?.(1, D))

    expect(map.props?.markers.map(({ lat, lng }) => ({ lat, lng }))).toEqual([
      A,
      D,
      C
    ])
  })

  it('ends the route at a point from its menu', async () => {
    renderPlanner({ routingEnabled: false })
    await tap(A)
    await tap(B)
    await tap(C)

    await tap(B)
    fireEvent.click(
      within(screen.getByRole('menu', { name: 'Waypoint 1' })).getByRole(
        'menuitem',
        { name: 'End route here' }
      )
    )

    expect(waypoints()).toEqual(['Start', 'End'])
    expect(map.props?.markers.map(({ lat, lng }) => ({ lat, lng }))).toEqual([
      A,
      B
    ])
  })

  it('draws a straight line to a point from its menu', async () => {
    answerDirections()
    renderPlanner()
    await tap(A)
    await tap(B)
    await tap(C)
    expect(map.props?.lines.map((line) => line.points.length)).toEqual([3, 3])

    await tap(C)
    fireEvent.click(
      within(screen.getByRole('menu', { name: 'End' })).getByRole(
        'menuitemcheckbox',
        { name: 'Straight line to here' }
      )
    )

    // Only the stretch into the End is straight now.
    expect(map.props?.lines.map((line) => line.points.length)).toEqual([3, 2])
    const switches = screen.getAllByRole('switch', {
      name: 'Straight line to here'
    })
    expect(
      switches.map((control) => control.getAttribute('aria-checked'))
    ).toEqual(['false', 'true'])
  })

  it('times the estimate with the owner’s speed for the route’s sport', () => {
    // About 1,000 m along a meridian.
    const from = { lat: 0, lng: 0 }
    const to = { lat: 0.009, lng: 0 }
    renderPlanner({
      routingEnabled: false,
      // A ride speed that would give a few seconds, and the default walk
      // speed (5 km/h) would give 12m.
      speeds: { walk: 0.5, ride: 100 },
      initial: {
        id: 'route-9',
        name: 'Stroll',
        description: null,
        sport: 'walk',
        route: { version: 1, waypoints: [from, to], legs: [straight(from, to)] }
      }
    })

    expect(screen.getByText('33m')).toBeVisible()
  })

  it('centres the map on the location from the toolbar', () => {
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition: (
          success: (position: GeolocationPosition) => void
        ) =>
          success({
            coords: { latitude: 51.5, longitude: -0.1 }
          } as GeolocationPosition)
      }
    })
    renderPlanner()

    fireEvent.click(screen.getByRole('button', { name: 'My location' }))

    expect(map.props?.focus).toEqual({
      type: 'center',
      point: { lat: 51.5, lng: -0.1 },
      nonce: 2
    })
  })

  it('says when the location is not available', () => {
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition: (_success: unknown, failure: () => void) =>
          failure()
      }
    })
    renderPlanner()

    fireEvent.click(screen.getByRole('button', { name: 'My location' }))

    expect(screen.getByText('Your location is not available.')).toBeVisible()
  })

  it('asks before leaving with unsaved changes', async () => {
    renderPlanner({ routingEnabled: false })
    await tap(A)

    fireEvent.click(screen.getByRole('link', { name: 'Back to routes' }))

    expect(
      screen.getByRole('dialog', { name: 'Discard changes?' })
    ).toBeVisible()
    expect(router.push).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    expect(router.push).toHaveBeenCalledWith('/fitness/routes')
  })
})
