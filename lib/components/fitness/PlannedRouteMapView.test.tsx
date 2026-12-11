/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { useEffect } from 'react'

import { PlannedRouteMap } from '@/lib/components/fitness/PlannedRouteMap'
import { PlannedRouteMapKit } from '@/lib/components/fitness/PlannedRouteMapKit'
import type { PlannedRouteMapProps } from '@/lib/components/fitness/plannedRouteMapTypes'
import type { GlProviderOptions } from '@/lib/utils/mapProvider'

import { PlannedRouteMapView } from './PlannedRouteMapView'

const mounts = { gl: 0, apple: 0 }

const FakeMap = ({
  name,
  onUnavailable
}: PlannedRouteMapProps & { name: 'gl' | 'apple' }) => {
  useEffect(() => {
    mounts[name] += 1
  }, [name])
  return (
    <button type="button" onClick={onUnavailable}>
      {`${name} map`}
    </button>
  )
}

vi.mock('@/lib/components/fitness/PlannedRouteMap', () => ({
  PlannedRouteMap: vi.fn((props) => <FakeMap {...props} name="gl" />)
}))
vi.mock('@/lib/components/fitness/PlannedRouteMapKit', () => ({
  PlannedRouteMapKit: vi.fn((props) => <FakeMap {...props} name="apple" />)
}))

const BASE_PROPS = {
  lines: [],
  markers: [],
  ariaLabel: 'Route map',
  editable: true
}

const lastGlProvider = (): GlProviderOptions =>
  vi.mocked(PlannedRouteMap).mock.calls.at(-1)?.[0].glProvider as never

describe('PlannedRouteMapView', () => {
  beforeEach(() => {
    mounts.gl = 0
    mounts.apple = 0
    vi.mocked(PlannedRouteMap).mockClear()
    vi.mocked(PlannedRouteMapKit).mockClear()
  })

  it('renders the MapKit map for Apple Maps', () => {
    render(
      <PlannedRouteMapView {...BASE_PROPS} mapProvider={{ type: 'apple' }} />
    )

    expect(screen.getByRole('button', { name: 'apple map' })).toBeVisible()
    expect(PlannedRouteMap).not.toHaveBeenCalled()
    expect(vi.mocked(PlannedRouteMapKit).mock.calls[0][0]).toMatchObject(
      BASE_PROPS
    )
  })

  it('renders the GL map on the outdoors style for OpenFreeMap', () => {
    render(
      <PlannedRouteMapView {...BASE_PROPS} mapProvider={{ type: 'osm' }} />
    )

    expect(screen.getByRole('button', { name: 'gl map' })).toBeVisible()
    expect(PlannedRouteMapKit).not.toHaveBeenCalled()
    expect(vi.mocked(PlannedRouteMap).mock.calls[0][0]).toMatchObject(
      BASE_PROPS
    )
    expect(lastGlProvider()).toMatchObject({ label: 'OpenFreeMap' })
  })

  it('builds the GL map again on the dark style when the page turns dark', async () => {
    render(
      <PlannedRouteMapView {...BASE_PROPS} mapProvider={{ type: 'osm' }} />
    )
    expect(mounts.gl).toBe(1)
    expect(lastGlProvider().mapOptions.style).not.toMatch(/dark/)

    try {
      // A theme toggle, or the switch hydration brings on a dark page: the
      // map reads its provider once, so it is built again.
      await act(async () => {
        document.documentElement.classList.add('dark')
      })
      expect(lastGlProvider().mapOptions.style).toMatch(/\/styles\/dark$/)
      expect(mounts.gl).toBe(2)
    } finally {
      document.documentElement.classList.remove('dark')
    }
  })

  it('keeps the same GL provider for an equal Mapbox provider object', () => {
    const { rerender } = render(
      <PlannedRouteMapView
        {...BASE_PROPS}
        mapProvider={{ type: 'mapbox', accessToken: 'pk.one' }}
      />
    )
    const first = lastGlProvider()
    expect(first.mapOptions).toMatchObject({
      accessToken: 'pk.one',
      style: 'mapbox://styles/mapbox/outdoors-v12'
    })

    rerender(
      <PlannedRouteMapView
        {...BASE_PROPS}
        mapProvider={{ type: 'mapbox', accessToken: 'pk.one' }}
      />
    )
    expect(lastGlProvider()).toBe(first)

    rerender(
      <PlannedRouteMapView
        {...BASE_PROPS}
        mapProvider={{ type: 'mapbox', accessToken: 'pk.two' }}
      />
    )
    expect(lastGlProvider().mapOptions).toMatchObject({
      accessToken: 'pk.two'
    })
  })

  it.each([
    { description: 'GL', mapProvider: { type: 'osm' as const }, name: 'gl' },
    {
      description: 'MapKit',
      mapProvider: { type: 'apple' as const },
      name: 'apple'
    }
  ])(
    'replaces an unavailable $description map with a warning whose Retry remounts it',
    ({ mapProvider, name }) => {
      const onUnavailable = vi.fn()
      render(
        <PlannedRouteMapView
          {...BASE_PROPS}
          mapProvider={mapProvider}
          onUnavailable={onUnavailable}
        />
      )

      fireEvent.click(screen.getByRole('button', { name: `${name} map` }))

      expect(onUnavailable).toHaveBeenCalledTimes(1)
      expect(screen.getByText('The map could not be loaded')).toBeVisible()
      expect(screen.queryByRole('button', { name: `${name} map` })).toBeNull()

      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

      expect(screen.getByRole('button', { name: `${name} map` })).toBeVisible()
      expect(mounts[name as 'gl' | 'apple']).toBe(2)
    }
  )
})
