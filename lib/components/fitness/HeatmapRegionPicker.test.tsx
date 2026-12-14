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

import { loadMapboxModule } from '@/lib/utils/mapbox'
import { loadMapKitModule } from '@/lib/utils/mapkit'
import { loadMaplibreModule } from '@/lib/utils/maplibre'

import {
  HeatmapRegionPicker,
  PickerRegion,
  toHeatmapRegion,
  withRegionIds
} from './HeatmapRegionPicker'

// The interactive map loaders never resolve here, so the composer stays on the
// "Loading map…" state and the coordinate fields drive the box deterministically
// (no real CDN/Mapbox/MapLibre script is injected in jsdom).
vi.mock('@/lib/utils/mapbox', () => ({
  loadMapboxModule: vi.fn(() => new Promise(() => {}))
}))
vi.mock('@/lib/utils/maplibre', () => ({
  loadMaplibreModule: vi.fn(() => new Promise(() => {})),
  OPENFREEMAP_STYLE_URL: 'https://tiles.openfreemap.org/styles/bright',
  OPENFREEMAP_DARK_STYLE_URL: 'https://tiles.openfreemap.org/styles/dark',
  OPENFREEMAP_HEATMAP_STYLE_URL: 'https://tiles.openfreemap.org/styles/positron'
}))
vi.mock('@/lib/utils/mapkit', () => ({
  loadMapKitModule: vi.fn(() => new Promise(() => {}))
}))

const mockLoadMapboxModule = loadMapboxModule as jest.MockedFunction<
  typeof loadMapboxModule
>
const mockLoadMaplibreModule = loadMaplibreModule as jest.MockedFunction<
  typeof loadMaplibreModule
>
const mockLoadMapKitModule = loadMapKitModule as jest.MockedFunction<
  typeof loadMapKitModule
>

const worldValue: PickerRegion[] = [{ id: 'w1', type: 'world' }]
const rectValue: PickerRegion[] = [
  {
    id: 'rect-1',
    type: 'rect',
    name: 'Veluwe loop',
    nw: { lat: 52, lng: 5 },
    se: { lat: 51, lng: 6 }
  }
]

beforeEach(() => {
  vi.clearAllMocks()
})

describe('HeatmapRegionPicker', () => {
  it('renders the empty state when there are no regions', () => {
    render(
      <HeatmapRegionPicker
        value={[]}
        onChange={vi.fn()}
        mapProvider={{ type: 'osm' }}
      />
    )
    expect(
      screen.getByText(/No regions yet/i).closest('[data-slot="empty-state"]')
    ).not.toBeNull()
  })

  it('renders a whole-world region row and disables the world button', () => {
    render(
      <HeatmapRegionPicker
        value={worldValue}
        onChange={vi.fn()}
        mapProvider={{ type: 'osm' }}
      />
    )
    // The row's unique description distinguishes it from the "Whole world" button.
    expect(
      screen.getByText(/Entire globe — every recorded activity/i)
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Whole world/i })).toBeDisabled()
  })

  it('adds the whole world when the world button is clicked', () => {
    const onChange = vi.fn()
    render(
      <HeatmapRegionPicker
        value={[]}
        onChange={onChange}
        mapProvider={{ type: 'osm' }}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Whole world/i }))
    expect(onChange).toHaveBeenCalledTimes(1)
    const next = onChange.mock.calls[0][0] as PickerRegion[]
    expect(next).toHaveLength(1)
    expect(next[0].type).toBe('world')
  })

  it('adds a rectangle through the composer with the default box', () => {
    const onChange = vi.fn()
    render(
      <HeatmapRegionPicker
        value={[]}
        onChange={onChange}
        mapProvider={{ type: 'osm' }}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: /Draw area on map/i }))
    // Composer is open: the interactive map (here still loading) and the Add
    // area button are present.
    expect(screen.getByText(/Loading map/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Add area/i }))

    expect(onChange).toHaveBeenCalledTimes(1)
    const next = onChange.mock.calls[0][0] as PickerRegion[]
    expect(next).toHaveLength(1)
    expect(toHeatmapRegion(next[0])).toMatchObject({
      type: 'rect',
      nw: { lat: 53, lng: 3 },
      se: { lat: 50, lng: 7 }
    })
  })

  it('uses the keyless MapLibre map for the OpenStreetMap provider', () => {
    render(
      <HeatmapRegionPicker
        value={[]}
        onChange={vi.fn()}
        mapProvider={{ type: 'osm' }}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Draw area on map/i }))

    expect(mockLoadMaplibreModule).toHaveBeenCalled()
    expect(mockLoadMapboxModule).not.toHaveBeenCalled()
  })

  // The picker builds the map's attribution control by hand, which drops
  // MapLibre's own credit unless it is handed over: the MapLibre map gets it and
  // Mapbox, which has none, does not.
  describe('attribution credit', () => {
    const createGl = () => {
      const AttributionControl = vi.fn(
        function AttributionControlCtor(_options: {
          compact: boolean
          customAttribution?: string
        }) {}
      )
      const Map = vi.fn(function MapCtor() {
        return { on: vi.fn(), remove: vi.fn(), addControl: vi.fn() }
      })
      return { gl: { Map, AttributionControl }, AttributionControl }
    }

    it('gives the MapLibre map its MapLibre credit', async () => {
      const { gl, AttributionControl } = createGl()
      mockLoadMaplibreModule.mockImplementationOnce(() => Promise.resolve(gl))
      render(
        <HeatmapRegionPicker
          value={[]}
          onChange={vi.fn()}
          mapProvider={{ type: 'osm' }}
        />
      )
      fireEvent.click(screen.getByRole('button', { name: /Draw area on map/i }))

      await waitFor(() =>
        expect(AttributionControl).toHaveBeenCalledWith({
          compact: true,
          customAttribution:
            '<a href="https://maplibre.org/" target="_blank">MapLibre</a>'
        })
      )
    })

    it('draws the dark style on a dark page', async () => {
      const { gl } = createGl()
      mockLoadMaplibreModule.mockImplementationOnce(() => Promise.resolve(gl))
      document.documentElement.classList.add('dark')
      try {
        render(
          <HeatmapRegionPicker
            value={[]}
            onChange={vi.fn()}
            mapProvider={{ type: 'osm' }}
          />
        )
        fireEvent.click(
          screen.getByRole('button', { name: /Draw area on map/i })
        )
        await waitFor(() =>
          expect(gl.Map).toHaveBeenCalledWith(
            expect.objectContaining({
              style: 'https://tiles.openfreemap.org/styles/dark'
            })
          )
        )
      } finally {
        document.documentElement.classList.remove('dark')
      }
    })

    it('adds no library credit to the Mapbox map', async () => {
      const { gl, AttributionControl } = createGl()
      mockLoadMapboxModule.mockImplementationOnce(() => Promise.resolve(gl))
      render(
        <HeatmapRegionPicker
          value={[]}
          onChange={vi.fn()}
          mapProvider={{ type: 'mapbox', accessToken: 'pk.test-token' }}
        />
      )
      fireEvent.click(screen.getByRole('button', { name: /Draw area on map/i }))

      await waitFor(() => expect(AttributionControl).toHaveBeenCalledTimes(1))
      expect(
        AttributionControl.mock.calls[0][0].customAttribution
      ).toBeUndefined()
    })
  })

  it('renders the MapKit draw surface for the Apple provider', () => {
    render(
      <HeatmapRegionPicker
        value={[]}
        onChange={vi.fn()}
        mapProvider={{ type: 'apple' }}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Draw area on map/i }))

    // MapKit never resolves in jsdom, so the sibling stays on its loading state —
    // and neither GL engine is loaded.
    expect(mockLoadMapKitModule).toHaveBeenCalled()
    expect(screen.getByText(/Loading map/i)).toBeInTheDocument()
    expect(mockLoadMaplibreModule).not.toHaveBeenCalled()
    expect(mockLoadMapboxModule).not.toHaveBeenCalled()
  })

  it('uses Mapbox when a public token is provided', () => {
    render(
      <HeatmapRegionPicker
        value={[]}
        onChange={vi.fn()}
        mapProvider={{ type: 'mapbox', accessToken: 'pk.test-token' }}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Draw area on map/i }))

    expect(mockLoadMapboxModule).toHaveBeenCalled()
    expect(mockLoadMaplibreModule).not.toHaveBeenCalled()
  })

  it('falls back to the coordinate fields when the map fails to load', async () => {
    mockLoadMaplibreModule.mockImplementationOnce(() =>
      Promise.reject(new Error('no map'))
    )
    render(
      <HeatmapRegionPicker
        value={[]}
        onChange={vi.fn()}
        mapProvider={{ type: 'osm' }}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Draw area on map/i }))

    expect(await screen.findByText(/Map unavailable/i)).toBeInTheDocument()
    // The coordinate fields (and Add area) remain usable as the manual fallback.
    expect(
      screen.getByRole('button', { name: /Add area/i })
    ).toBeInTheDocument()
  })

  it('clamps an out-of-range coordinate when the field commits', () => {
    const onChange = vi.fn()
    render(
      <HeatmapRegionPicker
        value={[]}
        onChange={onChange}
        mapProvider={{ type: 'osm' }}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: /Draw area on map/i }))
    // Textbox order: Area name, NW latitude, NW longitude, SE latitude, SE longitude.
    const nwLatitude = screen.getAllByRole('textbox')[1]
    fireEvent.change(nwLatitude, { target: { value: '99' } })
    fireEvent.blur(nwLatitude)
    fireEvent.click(screen.getByRole('button', { name: /Add area/i }))

    expect(onChange).toHaveBeenCalledTimes(1)
    const next = onChange.mock.calls[0][0] as PickerRegion[]
    // 99°N is clamped to the 90°N maximum.
    expect(toHeatmapRegion(next[0])).toMatchObject({
      type: 'rect',
      nw: { lat: 90 }
    })
  })

  it('keeps drawn rectangles when the whole world is added', () => {
    const onChange = vi.fn()
    render(
      <HeatmapRegionPicker
        value={rectValue}
        onChange={onChange}
        mapProvider={{ type: 'osm' }}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Whole world/i }))
    const next = onChange.mock.calls[0][0] as PickerRegion[]
    // Each region owns its own heatmap now, so the two kinds coexist.
    expect(next).toHaveLength(2)
    expect(next.map((region) => region.type).sort()).toEqual(['rect', 'world'])
  })

  it('does not add a duplicate area with the same coordinates', () => {
    const onChange = vi.fn()
    // Same coords as the composer's DEFAULT_BOX (nw 53,3 / se 50,7).
    const existing: PickerRegion[] = [
      {
        id: 'rect-1',
        type: 'rect',
        nw: { lat: 53, lng: 3 },
        se: { lat: 50, lng: 7 }
      }
    ]
    render(
      <HeatmapRegionPicker
        value={existing}
        onChange={onChange}
        mapProvider={{ type: 'osm' }}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Draw area on map/i }))
    fireEvent.click(screen.getByRole('button', { name: /Add area/i }))

    expect(onChange).toHaveBeenCalledTimes(1)
    const next = onChange.mock.calls[0][0] as PickerRegion[]
    // The duplicate is dropped — each region owns exactly one cached heatmap.
    expect(next).toHaveLength(1)
  })

  it('keeps the whole world when a rectangle is drawn', () => {
    const onChange = vi.fn()
    render(
      <HeatmapRegionPicker
        value={worldValue}
        onChange={onChange}
        mapProvider={{ type: 'osm' }}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Draw area on map/i }))
    fireEvent.click(screen.getByRole('button', { name: /Add area/i }))
    const next = onChange.mock.calls[0][0] as PickerRegion[]
    expect(next).toHaveLength(2)
    expect(next.map((region) => region.type).sort()).toEqual(['rect', 'world'])
  })

  it('removes a region when its remove button is clicked', () => {
    const onChange = vi.fn()
    render(
      <HeatmapRegionPicker
        value={worldValue}
        onChange={onChange}
        mapProvider={{ type: 'osm' }}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Remove region/i }))
    expect(onChange).toHaveBeenCalledWith([])
  })

  it('asks before removing a region that has a heatmap', () => {
    const onChange = vi.fn()
    const onRegionRemoved = vi.fn()
    render(
      <HeatmapRegionPicker
        value={worldValue}
        onChange={onChange}
        mapProvider={{ type: 'osm' }}
        getRegionStatus={() => ({ state: 'completed', generatedLabel: '2h' })}
        onRegionRemoved={onRegionRemoved}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Remove region/i }))

    const dialog = screen.getByRole('dialog', {
      name: 'Remove “Whole world”?'
    })
    expect(onChange).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(onChange).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: /Remove region/i }))
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Remove region'
      })
    )
    expect(onChange).toHaveBeenCalledWith([])
    expect(onRegionRemoved).toHaveBeenCalledTimes(1)
  })

  it('removes a region with nothing generated without asking', () => {
    const onChange = vi.fn()
    render(
      <HeatmapRegionPicker
        value={worldValue}
        onChange={onChange}
        mapProvider={{ type: 'osm' }}
        getRegionStatus={() => ({ state: 'failed' })}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Remove region/i }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onChange).toHaveBeenCalledWith([])
  })

  it('fires onRegionRemoved with the removed region', () => {
    const onRegionRemoved = vi.fn()
    render(
      <HeatmapRegionPicker
        value={rectValue}
        onChange={vi.fn()}
        mapProvider={{ type: 'osm' }}
        onRegionRemoved={onRegionRemoved}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Remove area/i }))
    expect(onRegionRemoved).toHaveBeenCalledTimes(1)
    expect(onRegionRemoved.mock.calls[0][0]).toMatchObject({ id: 'rect-1' })
  })

  it('fires onRegionSaved with the named area when a new area is added', () => {
    const onRegionSaved = vi.fn()
    render(
      <HeatmapRegionPicker
        value={[]}
        onChange={vi.fn()}
        mapProvider={{ type: 'osm' }}
        onRegionSaved={onRegionSaved}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Draw area on map/i }))
    // Textbox order: Area name, NW latitude, NW longitude, SE latitude, SE longitude.
    const nameField = screen.getAllByRole('textbox')[0]
    fireEvent.change(nameField, { target: { value: 'Coastal ride' } })
    fireEvent.click(screen.getByRole('button', { name: /Add area/i }))

    expect(onRegionSaved).toHaveBeenCalledTimes(1)
    expect(onRegionSaved.mock.calls[0][0]).toMatchObject({
      type: 'rect',
      name: 'Coastal ride'
    })
  })

  it('does not fire onRegionSaved when a drawn area collapses onto an existing region', () => {
    const onRegionSaved = vi.fn()
    // Same coords as the composer's DEFAULT_BOX (nw 53,3 / se 50,7).
    const existing: PickerRegion[] = [
      {
        id: 'rect-1',
        type: 'rect',
        nw: { lat: 53, lng: 3 },
        se: { lat: 50, lng: 7 }
      }
    ]
    render(
      <HeatmapRegionPicker
        value={existing}
        onChange={vi.fn()}
        mapProvider={{ type: 'osm' }}
        onRegionSaved={onRegionSaved}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Draw area on map/i }))
    const nameField = screen.getAllByRole('textbox')[0]
    fireEvent.change(nameField, { target: { value: 'Duplicate' } })
    fireEvent.click(screen.getByRole('button', { name: /Add area/i }))

    // The duplicate draw is dropped by dedupe, so its name must not overwrite the
    // surviving region's stored label.
    expect(onRegionSaved).not.toHaveBeenCalled()
  })

  it('fires onRegionSaved with the new label when an area is renamed', () => {
    const onRegionSaved = vi.fn()
    render(
      <HeatmapRegionPicker
        value={rectValue}
        onChange={vi.fn()}
        mapProvider={{ type: 'osm' }}
        onRegionSaved={onRegionSaved}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Edit area/i }))
    const nameField = screen.getAllByRole('textbox')[0]
    fireEvent.change(nameField, { target: { value: 'Renamed loop' } })
    fireEvent.click(screen.getByRole('button', { name: /Save area/i }))

    expect(onRegionSaved).toHaveBeenCalledTimes(1)
    expect(onRegionSaved.mock.calls[0][0]).toMatchObject({
      id: 'rect-1',
      name: 'Renamed loop'
    })
  })

  it('tells a user who dragged a box too small the actual reason', () => {
    // What a sub-0.01 degree drag ROUNDS TO: `boxFromPoints` snaps both corners
    // to the serialization step, so the box arrives collapsed — oriented, with
    // no extent. This is the only shape the app can actually produce, and
    // before this it was told its corners were the wrong way round.
    render(
      <HeatmapRegionPicker
        value={[
          {
            id: 'rect-1',
            type: 'rect',
            name: 'Neighbourhood',
            nw: { lat: 52.37, lng: 4.89 },
            se: { lat: 52.37, lng: 4.89 }
          }
        ]}
        onChange={vi.fn()}
        mapProvider={{ type: 'osm' }}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Edit area/i }))

    expect(screen.getByRole('button', { name: /Save area/i })).toBeDisabled()
    expect(
      screen.getByText(/each side must span at least 0.01/i)
    ).toBeInTheDocument()
    expect(
      screen.queryByText(/north-west of bottom-right/i)
    ).not.toBeInTheDocument()

    // Standing state, not an interruption: no alert, the line is linked to the
    // coordinate fields, and nothing is announced until a value is committed.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    const line = screen.getByText(/each side must span at least 0.01/i)
    expect(
      screen.getByLabelText('Top-left latitude')
    ).toHaveAccessibleDescription(line.textContent ?? '')
    expect(
      screen.getByLabelText('Bottom-right longitude')
    ).toHaveAccessibleDescription(line.textContent ?? '')
  })

  it('announces the area rule politely only after a typed value is committed', () => {
    render(
      <HeatmapRegionPicker
        value={[
          {
            id: 'rect-1',
            type: 'rect',
            name: 'Neighbourhood',
            nw: { lat: 52.5, lng: 4.8 },
            se: { lat: 52.3, lng: 5 }
          }
        ]}
        onChange={vi.fn()}
        mapProvider={{ type: 'osm' }}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Edit area/i }))
    expect(screen.queryByText(/north-west of bottom-right/i)).toBeNull()

    const field = screen.getByLabelText('Top-left latitude')
    fireEvent.change(field, { target: { value: '10' } })
    // Typing alone commits nothing.
    expect(screen.queryByText(/north-west of bottom-right/i)).toBeNull()
    fireEvent.blur(field)

    const matches = screen.getAllByText(/north-west of bottom-right/i)
    expect(matches).toHaveLength(2)
    expect(
      matches.some((node) => node.getAttribute('aria-live') === 'polite')
    ).toBe(true)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('refuses to save an area too small to have a canonical key of its own', () => {
    // A rectangle thinner than the 0.01 degree serialization step rounds onto a
    // single coordinate, so `serializeRegion` resolves it to the WORLD
    // sentinel. Saved, it would take the world's key — generating, displaying
    // and (through Share) publishing the actor's entire history under a label
    // saying it is a small area. The composer must refuse it, and say why.
    const onChange = vi.fn()
    const onRegionSaved = vi.fn()
    render(
      <HeatmapRegionPicker
        value={[
          {
            id: 'rect-1',
            type: 'rect',
            name: 'Neighbourhood',
            // Higher precision than the composer itself can produce — the
            // shape the API's `region` parameter accepts by design, and the one
            // this gate exists for.
            nw: { lat: 52.3749, lng: 4.9 },
            se: { lat: 52.3651, lng: 4.92 }
          }
        ]}
        onChange={onChange}
        mapProvider={{ type: 'osm' }}
        onRegionSaved={onRegionSaved}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Edit area/i }))

    expect(screen.getByRole('button', { name: /Save area/i })).toBeDisabled()
    expect(
      screen.getByText(/each side must span at least 0.01/i)
    ).toBeInTheDocument()
    expect(onChange).not.toHaveBeenCalled()
    expect(onRegionSaved).not.toHaveBeenCalled()
  })

  it('tells a user who drew past the antimeridian that the box is off the globe', () => {
    // A map panned onto the next copy of the world reports unwrapped
    // longitudes — a drag at 2°E arrives as 362 — so the box is well drawn at
    // an impossible coordinate. Reporting that as a direction mistake tells the
    // user to reverse corners they did not reverse.
    render(
      <HeatmapRegionPicker
        value={[
          {
            id: 'rect-1',
            type: 'rect',
            nw: { lat: 52.5, lng: 362 },
            se: { lat: 52, lng: 363 }
          }
        ]}
        onChange={vi.fn()}
        mapProvider={{ type: 'osm' }}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Edit area/i }))

    expect(screen.getByRole('button', { name: /Save area/i })).toBeDisabled()
    expect(screen.getByText(/within ±90° latitude/i)).toBeInTheDocument()
    expect(
      screen.queryByText(/north-west of bottom-right/i)
    ).not.toBeInTheDocument()
  })

  it('keeps the north-west message for a box that is merely inverted', () => {
    render(
      <HeatmapRegionPicker
        value={[
          {
            id: 'rect-1',
            type: 'rect',
            nw: { lat: 51, lng: 6 },
            se: { lat: 52, lng: 5 }
          }
        ]}
        onChange={vi.fn()}
        mapProvider={{ type: 'osm' }}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Edit area/i }))

    expect(screen.getByRole('button', { name: /Save area/i })).toBeDisabled()
    expect(screen.getByText(/north-west of bottom-right/i)).toBeInTheDocument()
  })

  it('labels the remove control per region kind (area vs region)', () => {
    render(
      <HeatmapRegionPicker
        value={rectValue}
        onChange={vi.fn()}
        mapProvider={{ type: 'osm' }}
      />
    )
    expect(
      screen.getByRole('button', { name: /Remove area/i })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: /Edit area/i })
    ).toBeInTheDocument()
  })

  it('opens a region when its row is clicked', () => {
    const onOpen = vi.fn()
    render(
      <HeatmapRegionPicker
        value={worldValue}
        onChange={vi.fn()}
        mapProvider={{ type: 'osm' }}
        onOpen={onOpen}
      />
    )
    fireEvent.click(
      screen.getByRole('button', { name: /Open Whole world heatmap/i })
    )
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(onOpen.mock.calls[0][0]).toMatchObject({ id: 'w1', type: 'world' })
  })

  it('renders the per-region status atom from getRegionStatus', () => {
    render(
      <HeatmapRegionPicker
        value={worldValue}
        onChange={vi.fn()}
        mapProvider={{ type: 'osm' }}
        onOpen={vi.fn()}
        getRegionStatus={() => ({
          state: 'completed',
          generatedLabel: '2h ago'
        })}
      />
    )
    expect(screen.getByText('Generated 2h ago')).toBeInTheDocument()
  })

  it('shows the generating status with a progress percent', () => {
    render(
      <HeatmapRegionPicker
        value={worldValue}
        onChange={vi.fn()}
        mapProvider={{ type: 'osm' }}
        onOpen={vi.fn()}
        getRegionStatus={() => ({ state: 'generating', progressPercent: 42 })}
      />
    )
    expect(screen.getByText(/Generating… 42%/)).toBeInTheDocument()
  })

  it('renders a neutral Canceled chip for a cancelled region', () => {
    render(
      <HeatmapRegionPicker
        value={worldValue}
        onChange={vi.fn()}
        mapProvider={{ type: 'osm' }}
        onOpen={vi.fn()}
        getRegionStatus={() => ({ state: 'cancelled' })}
      />
    )
    expect(screen.getByText('Canceled')).toBeInTheDocument()
  })
})

describe('withRegionIds', () => {
  it('attaches a stable id to each deserialized region', () => {
    const [region] = withRegionIds([{ type: 'world' }])
    expect(region.type).toBe('world')
    expect(typeof region.id).toBe('string')
    expect(region.id.length).toBeGreaterThan(0)
  })
})
