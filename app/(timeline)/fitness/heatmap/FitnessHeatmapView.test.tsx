/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'

import {
  cancelFitnessRouteHeatmap,
  deleteFitnessRouteHeatmap,
  getFitnessRouteHeatmap,
  getFitnessRouteHeatmapRegionNames,
  getFitnessRouteHeatmaps,
  setFitnessRouteHeatmapRegionName,
  shareFitnessRouteHeatmap,
  triggerFitnessRouteHeatmap,
  unshareFitnessRouteHeatmap
} from '@/lib/client'
import type {
  FitnessRouteHeatmapData,
  FitnessRouteHeatmapRegionNameData,
  FitnessRouteHeatmapSummaryData
} from '@/lib/client'
import { deserializeRegions, regionAddressKey } from '@/lib/fitness/regions'
import { createDeferred } from '@/lib/testing/deferred'
import { loadMaplibreModule } from '@/lib/utils/maplibre'

import { FitnessHeatmapView, RouteHeatmapMap } from './FitnessHeatmapView'

vi.mock('@/lib/utils/maplibre', () => ({
  OPENFREEMAP_STYLE_URL: 'https://tiles.openfreemap.org/styles/bright',
  OPENFREEMAP_HEATMAP_STYLE_URL:
    'https://tiles.openfreemap.org/styles/positron',
  loadMaplibreModule: vi.fn()
}))

// MapKit is a browser-only CDN script that never loads in jsdom; the Apple
// renderer stays on its loading state with this never-resolving loader.
vi.mock('@/lib/utils/mapkit', () => ({
  loadMapKitModule: vi.fn(() => new Promise(() => {}))
}))

// RegionMap is only mounted inside the draw composer; stub it so the picker can
// render without a real GL map in jsdom.
vi.mock('@/lib/components/fitness/RegionMap', () => ({
  RegionMap: () => null
}))

vi.mock('@/lib/client', () => ({
  cancelFitnessRouteHeatmap: vi.fn(),
  deleteFitnessRouteHeatmap: vi.fn(),
  getFitnessRouteHeatmap: vi.fn(),
  getFitnessRouteHeatmapRegionNames: vi.fn(),
  getFitnessRouteHeatmaps: vi.fn(),
  setFitnessRouteHeatmapRegionName: vi.fn(),
  shareFitnessRouteHeatmap: vi.fn(),
  triggerFitnessRouteHeatmap: vi.fn(),
  unshareFitnessRouteHeatmap: vi.fn()
}))

const mockLoadMaplibreModule = loadMaplibreModule as jest.MockedFunction<
  typeof loadMaplibreModule
>
const mockDeleteFitnessRouteHeatmap =
  deleteFitnessRouteHeatmap as jest.MockedFunction<
    typeof deleteFitnessRouteHeatmap
  >
const mockGetFitnessRouteHeatmap =
  getFitnessRouteHeatmap as jest.MockedFunction<typeof getFitnessRouteHeatmap>
const mockGetFitnessRouteHeatmaps =
  getFitnessRouteHeatmaps as jest.MockedFunction<typeof getFitnessRouteHeatmaps>
const mockGetFitnessRouteHeatmapRegionNames =
  getFitnessRouteHeatmapRegionNames as jest.MockedFunction<
    typeof getFitnessRouteHeatmapRegionNames
  >
const mockSetFitnessRouteHeatmapRegionName =
  setFitnessRouteHeatmapRegionName as jest.MockedFunction<
    typeof setFitnessRouteHeatmapRegionName
  >
const mockTriggerFitnessRouteHeatmap =
  triggerFitnessRouteHeatmap as jest.MockedFunction<
    typeof triggerFitnessRouteHeatmap
  >
const mockShareFitnessRouteHeatmap =
  shareFitnessRouteHeatmap as jest.MockedFunction<
    typeof shareFitnessRouteHeatmap
  >
const mockUnshareFitnessRouteHeatmap =
  unshareFitnessRouteHeatmap as jest.MockedFunction<
    typeof unshareFitnessRouteHeatmap
  >
const mockCancelFitnessRouteHeatmap =
  cancelFitnessRouteHeatmap as jest.MockedFunction<
    typeof cancelFitnessRouteHeatmap
  >

// A minimal GL map double whose `load` handler fires synchronously, so the map
// reaches its ready state within the test. `onAddSource` lets a test capture the
// GeoJSON handed to the route layer (or throw to exercise the render fallback).
const createGlMapConstructor = (
  onAddSource: (id: string, source: unknown) => void = () => {}
) =>
  vi.fn().mockImplementation(function () {
    return {
      on: (_event: string, callback: () => void) => callback(),
      remove: vi.fn(),
      resize: vi.fn(),
      addSource: vi.fn(onAddSource),
      addLayer: vi.fn(),
      getSource: vi.fn(),
      fitBounds: vi.fn()
    }
  })

const ACTOR = 'https://llun.test/users/llun'
const NO_FILTER_OPTIONS = { sports: [], years: [] }
const FILTER_OPTIONS = {
  sports: [
    { activityType: 'cycling', years: [2026, 2025] },
    { activityType: 'running', years: [2025] }
  ],
  years: [2026, 2025]
}
const TEST_NOW = 1_700_000_060_000
const IN_FLIGHT_HISTORY_POLL_WINDOW_MS = 15 * 60_000

const worldSummary = (
  overrides: Partial<FitnessRouteHeatmapSummaryData> = {}
): FitnessRouteHeatmapSummaryData => ({
  id: 'hm-world',
  region: '',
  periodType: 'all_time',
  periodKey: 'all',
  status: 'completed',
  activityCount: 3,
  pointCount: 2,
  totalCount: 1,
  cursorOffset: 0,
  isPartial: false,
  error: null,
  createdAt: 1,
  updatedAt: 2,
  ...overrides
})

const worldHeatmap = (
  overrides: Partial<FitnessRouteHeatmapData> = {}
): FitnessRouteHeatmapData => ({
  id: 'hm-world',
  region: '',
  periodType: 'all_time',
  periodKey: 'all',
  status: 'completed',
  bounds: { minLat: 52.36, maxLat: 52.39, minLng: 4.88, maxLng: 4.91 },
  segments: [
    {
      points: [
        { lat: 52.36, lng: 4.88 },
        { lat: 52.39, lng: 4.91 }
      ]
    }
  ],
  activityCount: 3,
  pointCount: 2,
  totalCount: 1,
  cursorOffset: 0,
  isPartial: false,
  error: null,
  createdAt: 1,
  updatedAt: 2,
  ...overrides
})

const openWorldRegion = async () => {
  const openButton = await screen.findByRole('button', {
    name: /Open Whole world heatmap/i
  })
  fireEvent.click(openButton)
}

const buildLargeHeatmap = (): FitnessRouteHeatmapData => {
  const segmentCount = 80
  const pointsPerSegment = 1000
  const segments: FitnessRouteHeatmapData['segments'] = Array.from(
    { length: segmentCount },
    (_, segmentIndex) => ({
      points: Array.from({ length: pointsPerSegment }, (_point, pointIndex) => {
        const progress =
          (segmentIndex * pointsPerSegment + pointIndex) /
          (segmentCount * pointsPerSegment - 1)
        const branchOffset = (segmentIndex % 8) * 0.0008

        return {
          lat: 52.36 + progress * 0.03 + Math.sin(pointIndex / 30) * 0.0002,
          lng: 4.88 + branchOffset + progress * 0.03
        }
      })
    })
  )

  return worldHeatmap({
    id: 'route-heatmap-large',
    bounds: { minLat: 52.36, maxLat: 52.39, minLng: 4.88, maxLng: 4.916 },
    segments,
    activityCount: segmentCount,
    pointCount: segmentCount * pointsPerSegment,
    updatedAt: 3
  })
}

// A denser route cluster ~100° of longitude away from the Amsterdam fixture, so a
// whole-world cache containing both spans the globe. computeFocusBounds tightens
// the initial view to this (denser) cluster instead of the global extent.
const SINGAPORE_CLUSTER_POINTS = [
  { lat: 1.3, lng: 103.7 },
  { lat: 1.32, lng: 103.75 },
  { lat: 1.35, lng: 103.8 },
  { lat: 1.37, lng: 103.85 },
  { lat: 1.4, lng: 103.9 },
  { lat: 1.33, lng: 103.78 }
]
const SINGAPORE_CLUSTER_BOUNDS = {
  minLat: 1.3,
  maxLat: 1.4,
  minLng: 103.7,
  maxLng: 103.9
}

// Whole-world cache with two disjoint regions: a small Amsterdam cluster (2
// points) and the denser Singapore cluster above.
const disjointWorldHeatmap = (
  overrides: Partial<FitnessRouteHeatmapData> = {}
): FitnessRouteHeatmapData =>
  worldHeatmap({
    bounds: { minLat: 1.3, maxLat: 52.39, minLng: 4.88, maxLng: 103.9 },
    segments: [
      {
        points: [
          { lat: 52.36, lng: 4.88 },
          { lat: 52.39, lng: 4.91 }
        ]
      },
      { points: SINGAPORE_CLUSTER_POINTS }
    ],
    ...overrides
  })

// A GL map double that captures the bounds/options handed to fitBounds, so a
// test can assert the initial framing (full extent vs. focused dense cluster).
const createFitBoundsCapturingModule = () => {
  const fitBounds = vi.fn()
  const Map = vi.fn().mockImplementation(function () {
    return {
      on: (_event: string, callback: () => void) => callback(),
      remove: vi.fn(),
      resize: vi.fn(),
      addSource: vi.fn(),
      addLayer: vi.fn(),
      getSource: vi.fn(),
      fitBounds
    }
  })
  return { Map, fitBounds }
}

describe('FitnessHeatmapView', () => {
  beforeEach(() => {
    // The view keeps its filters here, and jsdom keeps it between tests.
    window.history.replaceState(null, '', '/fitness')
    vi.clearAllMocks()
    mockGetFitnessRouteHeatmap.mockResolvedValue(null)
    mockGetFitnessRouteHeatmaps.mockResolvedValue([])
    mockGetFitnessRouteHeatmapRegionNames.mockResolvedValue([])
    mockSetFitnessRouteHeatmapRegionName.mockResolvedValue(true)
    mockDeleteFitnessRouteHeatmap.mockResolvedValue(true)
    mockTriggerFitnessRouteHeatmap.mockResolvedValue(true)
    mockCancelFitnessRouteHeatmap.mockResolvedValue(true)
    // The view uses the keyless MapLibre map.
    mockLoadMaplibreModule.mockResolvedValue({ Map: createGlMapConstructor() })
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('renders the region list with a default whole-world region', async () => {
    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    // The Activity + Period source selectors were removed from this page.
    expect(
      await screen.findByText(/1 region · 0 generated/i)
    ).toBeInTheDocument()
    expect(screen.queryByText('Heatmap source')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('combobox', { name: 'Period' })
    ).not.toBeInTheDocument()
    // The default whole-world region row (its description is unique to the row,
    // unlike the "Whole world" add button).
    expect(
      screen.getByText('Entire globe — every recorded activity')
    ).toBeInTheDocument()
    // The default region has no heatmap under the all-time source.
    expect(screen.getByText('Not generated')).toBeInTheDocument()
  })

  it('seeds a drawn region from an existing heatmap and shows its status', async () => {
    mockGetFitnessRouteHeatmaps.mockResolvedValue([
      worldSummary({
        id: 'hm-rect',
        region: 'rect:52.60,5.60,52.00,6.20',
        status: 'completed',
        updatedAt: TEST_NOW
      })
    ])

    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    // The whole world (default) plus the seeded drawn area.
    expect(await screen.findByText('Map area')).toBeInTheDocument()
    expect(screen.getByText(/2 regions · 1 generated/i)).toBeInTheDocument()
    expect(screen.getByText(/^Generated/)).toBeInTheDocument()
  })

  it('rehydrates a saved region name instead of showing "Map area"', async () => {
    mockGetFitnessRouteHeatmaps.mockResolvedValue([
      worldSummary({
        id: 'hm-rect',
        region: 'rect:52.60,5.60,52.00,6.20',
        status: 'completed',
        updatedAt: TEST_NOW
      })
    ])
    mockGetFitnessRouteHeatmapRegionNames.mockResolvedValue([
      { region: 'rect:52.60,5.60,52.00,6.20', name: 'Veluwe loop' }
    ])

    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    // The persisted label is used; the generic fallback never appears.
    expect(await screen.findByText('Veluwe loop')).toBeInTheDocument()
    expect(screen.queryByText('Map area')).not.toBeInTheDocument()
  })

  it('persists a region name when an area is saved', async () => {
    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    // Open the draw composer, give the area a name, and save it.
    fireEvent.click(
      await screen.findByRole('button', { name: /Draw area on map/i })
    )
    fireEvent.change(screen.getByPlaceholderText(/Veluwe loop/i), {
      target: { value: 'Coastal ride' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add area' }))

    await waitFor(() =>
      expect(mockSetFitnessRouteHeatmapRegionName).toHaveBeenCalledWith(
        expect.objectContaining({ actorId: ACTOR, name: 'Coastal ride' })
      )
    )
    // The saved region key is a canonical, non-empty rect token.
    const call = mockSetFitnessRouteHeatmapRegionName.mock.calls[0][0]
    expect(call.region).toMatch(/^rect:/)
  })

  const drawAndSaveArea = async (name: string) => {
    fireEvent.click(
      await screen.findByRole('button', { name: /Draw area on map/i })
    )
    fireEvent.change(screen.getByPlaceholderText(/Veluwe loop/i), {
      target: { value: name }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add area' }))
  }

  it('surfaces an error when saving a region name is rejected by the server', async () => {
    mockSetFitnessRouteHeatmapRegionName.mockResolvedValue(false)
    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    await drawAndSaveArea('Coastal ride')

    expect(
      await screen.findByText(/Couldn't save the region name/i)
    ).toBeInTheDocument()
  })

  it('surfaces an error when saving a region name throws', async () => {
    mockSetFitnessRouteHeatmapRegionName.mockRejectedValue(
      new Error('network down')
    )
    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    await drawAndSaveArea('Coastal ride')

    expect(
      await screen.findByText(/Couldn't save the region name/i)
    ).toBeInTheDocument()
  })

  it('clears a prior save error once a later save succeeds', async () => {
    mockSetFitnessRouteHeatmapRegionName.mockResolvedValueOnce(false)
    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    await drawAndSaveArea('Coastal ride')
    expect(
      await screen.findByText(/Couldn't save the region name/i)
    ).toBeInTheDocument()

    // Re-saving the same area now succeeds; the stale error must clear.
    mockSetFitnessRouteHeatmapRegionName.mockResolvedValue(true)
    fireEvent.click(screen.getByRole('button', { name: /Edit area/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Save area' }))

    await waitFor(() =>
      expect(
        screen.queryByText(/Couldn't save the region name/i)
      ).not.toBeInTheDocument()
    )
  })

  it('keeps an in-session rename made while the initial names fetch is in flight', async () => {
    // Heatmaps resolve immediately; the names fetch stays pending so the mount
    // load is still in flight while the user renames.
    mockGetFitnessRouteHeatmaps.mockResolvedValue([])
    const namesDeferred = createDeferred<FitnessRouteHeatmapRegionNameData[]>()
    mockGetFitnessRouteHeatmapRegionNames.mockReturnValue(namesDeferred.promise)

    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    // Draw + name an area whose canonical key already has a (now-stale) stored
    // name on the server — the default box serializes to this key.
    await drawAndSaveArea('New name')
    expect(await screen.findByText('New name')).toBeInTheDocument()

    // The in-flight names fetch resolves with the OLD label for that same key.
    await act(async () => {
      namesDeferred.resolve([
        { region: 'rect:53.00,3.00,50.00,7.00', name: 'Old name' }
      ])
    })

    // The user's in-session rename must win; the stale snapshot must not revert
    // it (it self-corrects to the server value on the next reload anyway).
    expect(await screen.findByText('New name')).toBeInTheDocument()
    expect(screen.queryByText('Old name')).not.toBeInTheDocument()
  })

  it('ignores a saved name whose region key matches no current region', async () => {
    mockGetFitnessRouteHeatmaps.mockResolvedValue([
      worldSummary({
        id: 'hm-rect',
        region: 'rect:52.60,5.60,52.00,6.20',
        status: 'completed',
        updatedAt: TEST_NOW
      })
    ])
    // A stale label for a different region key (e.g. a removed region).
    mockGetFitnessRouteHeatmapRegionNames.mockResolvedValue([
      { region: 'rect:10.00,10.00,9.00,11.00', name: 'Stale label' }
    ])

    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    // The discovered region keeps the generic fallback; the unrelated label is
    // not applied to it (and does not crash the render).
    expect(await screen.findByText('Map area')).toBeInTheDocument()
    expect(screen.queryByText('Stale label')).not.toBeInTheDocument()
  })

  it('still loads heatmaps when the region-names fetch fails', async () => {
    mockGetFitnessRouteHeatmaps.mockResolvedValue([
      worldSummary({
        id: 'hm-rect',
        region: 'rect:52.60,5.60,52.00,6.20',
        status: 'completed',
        updatedAt: TEST_NOW
      })
    ])
    mockGetFitnessRouteHeatmapRegionNames.mockRejectedValue(
      new Error('names fetch failed')
    )

    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    // The discovered region still appears (labels just fall back to "Map area").
    expect(await screen.findByText('Map area')).toBeInTheDocument()
    expect(screen.getByText(/2 regions · 1 generated/i)).toBeInTheDocument()
  })

  it('says the heatmaps could not be loaded and loads them again on Retry', async () => {
    mockGetFitnessRouteHeatmaps
      .mockRejectedValueOnce(new Error('heatmaps fetch failed'))
      .mockResolvedValueOnce([
        worldSummary({
          id: 'hm-rect',
          region: 'rect:52.60,5.60,52.00,6.20',
          status: 'completed',
          updatedAt: TEST_NOW
        })
      ])

    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('We couldn’t load your heatmaps')
    // The reason stays out of the copy.
    expect(alert).not.toHaveTextContent('heatmaps fetch failed')

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    expect(await screen.findByText(/2 regions · 1 generated/i)).toBeVisible()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(mockGetFitnessRouteHeatmaps).toHaveBeenCalledTimes(2)
  })

  it('opens a region detail page and returns to the list', async () => {
    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    await openWorldRegion()

    expect(
      await screen.findByRole('button', { name: /All regions/i })
    ).toBeInTheDocument()
    // The detail region title is an h2 (the page-level PageHeader owns the h1).
    expect(
      screen.getByRole('heading', { level: 2, name: 'Whole world' })
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /All regions/i }))
    expect(
      await screen.findByText(/1 region · 0 generated/i)
    ).toBeInTheDocument()
  })

  it('renames an opened drawn region inline and persists the label', async () => {
    mockGetFitnessRouteHeatmaps.mockResolvedValue([
      worldSummary({
        id: 'hm-rect',
        region: 'rect:52.60,5.60,52.00,6.20',
        status: 'completed',
        updatedAt: TEST_NOW
      })
    ])
    mockGetFitnessRouteHeatmapRegionNames.mockResolvedValue([
      { region: 'rect:52.60,5.60,52.00,6.20', name: 'Veluwe loop' }
    ])

    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    // Open the seeded drawn region's own page, then edit its title inline.
    fireEvent.click(
      await screen.findByRole('button', { name: /Open Veluwe loop heatmap/i })
    )
    fireEvent.click(await screen.findByRole('button', { name: /Veluwe loop/i }))
    const input = screen.getByRole('textbox', { name: 'Region name' })
    fireEvent.change(input, { target: { value: 'Renamed loop' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    // The rename persists against the coordinate-only region key.
    await waitFor(() =>
      expect(mockSetFitnessRouteHeatmapRegionName).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: ACTOR,
          region: 'rect:52.60,5.60,52.00,6.20',
          name: 'Renamed loop'
        })
      )
    )
    // The detail heading reflects the new name immediately (no refetch needed).
    expect(
      await screen.findByRole('button', { name: /Renamed loop/i })
    ).toBeInTheDocument()
  })

  it('keeps an inline rename after returning to the list and reopening', async () => {
    mockGetFitnessRouteHeatmaps.mockResolvedValue([
      worldSummary({
        id: 'hm-rect',
        region: 'rect:52.60,5.60,52.00,6.20',
        status: 'completed',
        updatedAt: TEST_NOW
      })
    ])
    mockGetFitnessRouteHeatmapRegionNames.mockResolvedValue([
      { region: 'rect:52.60,5.60,52.00,6.20', name: 'Veluwe loop' }
    ])

    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    fireEvent.click(
      await screen.findByRole('button', { name: /Open Veluwe loop heatmap/i })
    )
    fireEvent.click(await screen.findByRole('button', { name: /Veluwe loop/i }))
    const input = screen.getByRole('textbox', { name: 'Region name' })
    fireEvent.change(input, { target: { value: 'Renamed loop' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    // Back to the list, then reopen: the row label and detail title keep the
    // in-session name (it lives in the region list, not just the open detail).
    fireEvent.click(await screen.findByRole('button', { name: /All regions/i }))
    fireEvent.click(
      await screen.findByRole('button', { name: /Open Renamed loop heatmap/i })
    )
    expect(
      await screen.findByRole('button', { name: /Renamed loop/i })
    ).toBeInTheDocument()
  })

  it('generates a heatmap for the opened region', async () => {
    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    await openWorldRegion()

    fireEvent.click(
      await screen.findByRole('button', { name: 'Generate heatmap' })
    )

    await waitFor(() => {
      expect(mockTriggerFitnessRouteHeatmap).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: ACTOR,
          periodType: 'all_time',
          periodKey: 'all',
          retry: false
        })
      )
    })
    // A world region sends no region filter.
    expect(
      mockTriggerFitnessRouteHeatmap.mock.calls[0][0].region
    ).toBeUndefined()
  })

  it('renders the route map and current-version line for a completed region', async () => {
    mockGetFitnessRouteHeatmaps.mockResolvedValue([
      worldSummary({ updatedAt: TEST_NOW })
    ])
    mockGetFitnessRouteHeatmap.mockResolvedValue(worldHeatmap())

    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    await openWorldRegion()

    expect(await screen.findByText('OpenFreeMap')).toBeInTheDocument()
    expect(screen.getByText(/Current version/)).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: /Regenerate/i })
    ).toBeInTheDocument()
  })

  it('retries a failed region heatmap with the resume flag', async () => {
    mockGetFitnessRouteHeatmaps.mockResolvedValue([
      worldSummary({
        status: 'failed',
        error: 'parse failed',
        updatedAt: TEST_NOW
      })
    ])
    mockGetFitnessRouteHeatmap.mockResolvedValue(
      worldHeatmap({
        status: 'failed',
        error: 'parse failed',
        segments: [],
        bounds: null,
        pointCount: 0
      })
    )

    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    await openWorldRegion()

    const retryButton = await screen.findByRole('button', { name: /Retry/i })
    fireEvent.click(retryButton)

    await waitFor(() => {
      expect(mockTriggerFitnessRouteHeatmap).toHaveBeenCalledWith(
        expect.objectContaining({ actorId: ACTOR, retry: true })
      )
    })
  })

  it('cancels a generating region from the detail view', async () => {
    mockGetFitnessRouteHeatmaps.mockResolvedValue([
      worldSummary({
        status: 'generating',
        totalCount: 20,
        cursorOffset: 10,
        updatedAt: TEST_NOW
      })
    ])
    mockGetFitnessRouteHeatmap.mockResolvedValue(
      worldHeatmap({
        status: 'generating',
        totalCount: 20,
        cursorOffset: 10,
        segments: [],
        bounds: null,
        pointCount: 0
      })
    )

    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    await openWorldRegion()

    // Both the header and the generation-task row expose Cancel while running.
    const cancelButtons = await screen.findAllByRole('button', {
      name: /Cancel/i
    })
    expect(cancelButtons.length).toBeGreaterThanOrEqual(1)
    fireEvent.click(cancelButtons[0])

    await waitFor(() => {
      expect(mockCancelFitnessRouteHeatmap).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: ACTOR,
          periodType: 'all_time',
          periodKey: 'all'
        })
      )
    })
  })

  it('re-enables Cancel after leaving the region mid-cancel', async () => {
    mockGetFitnessRouteHeatmaps.mockResolvedValue([
      worldSummary({
        status: 'generating',
        totalCount: 20,
        cursorOffset: 10,
        updatedAt: TEST_NOW
      })
    ])
    mockGetFitnessRouteHeatmap.mockResolvedValue(
      worldHeatmap({
        status: 'generating',
        totalCount: 20,
        cursorOffset: 10,
        segments: [],
        bounds: null,
        pointCount: 0
      })
    )
    // Hold the cancel request open so we can switch away before it settles.
    const deferred = createDeferred<boolean>()
    mockCancelFitnessRouteHeatmap.mockReturnValue(deferred.promise)

    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    await openWorldRegion()

    // Start a cancel (isCancelling → true)…
    const cancelButtons = await screen.findAllByRole('button', {
      name: /Cancel/i
    })
    fireEvent.click(cancelButtons[0])

    // …then leave the region before it resolves, and let the stale request land.
    fireEvent.click(screen.getByRole('button', { name: /All regions/i }))
    await act(async () => {
      deferred.resolve(true)
      await deferred.promise
    })

    // Re-open: the Cancel control must be usable again, not wedged disabled by a
    // leftover isCancelling=true.
    fireEvent.click(
      await screen.findByRole('button', { name: /Open Whole world heatmap/i })
    )
    const reopenedCancel = await screen.findAllByRole('button', {
      name: /Cancel/i
    })
    expect(reopenedCancel.length).toBeGreaterThanOrEqual(1)
    expect(
      reopenedCancel.every((button) => !button.hasAttribute('disabled'))
    ).toBe(true)
  })

  it('re-enables Generate after leaving the region mid-enqueue', async () => {
    mockGetFitnessRouteHeatmaps.mockResolvedValue([
      worldSummary({ status: 'cancelled', updatedAt: TEST_NOW })
    ])
    mockGetFitnessRouteHeatmap.mockResolvedValue(
      worldHeatmap({
        status: 'cancelled',
        segments: [],
        bounds: null,
        pointCount: 0,
        cursorOffset: 0
      })
    )
    // Hold the trigger open so we can switch away before it settles.
    const deferred = createDeferred<boolean>()
    mockTriggerFitnessRouteHeatmap.mockReturnValue(deferred.promise)

    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    await openWorldRegion()

    // Start an enqueue (isRetrying → true) via the cancelled-state Retry…
    const retryButton = await screen.findByRole('button', { name: /Retry/i })
    fireEvent.click(retryButton)

    // …then leave the region before it resolves, and let the stale request land.
    fireEvent.click(screen.getByRole('button', { name: /All regions/i }))
    await act(async () => {
      deferred.resolve(true)
      await deferred.promise
    })

    // Re-open: the Generate control must be usable again, not stuck "Enqueuing…".
    fireEvent.click(
      await screen.findByRole('button', { name: /Open Whole world heatmap/i })
    )
    const generate = await screen.findByRole('button', {
      name: /Generate heatmap/i
    })
    expect(generate).not.toBeDisabled()
  })

  it('retries a cancelled region with a fresh (non-resume) run', async () => {
    mockGetFitnessRouteHeatmaps.mockResolvedValue([
      worldSummary({ status: 'cancelled', updatedAt: TEST_NOW })
    ])
    mockGetFitnessRouteHeatmap.mockResolvedValue(
      worldHeatmap({
        status: 'cancelled',
        segments: [],
        bounds: null,
        pointCount: 0,
        cursorOffset: 0
      })
    )

    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    await openWorldRegion()

    const retryButton = await screen.findByRole('button', { name: /Retry/i })
    fireEvent.click(retryButton)

    await waitFor(() => {
      expect(mockTriggerFitnessRouteHeatmap).toHaveBeenCalledWith(
        expect.objectContaining({ actorId: ACTOR, retry: true })
      )
    })
  })

  it('removes a region and prunes its cached heatmap', async () => {
    mockGetFitnessRouteHeatmaps.mockResolvedValue([
      worldSummary({ updatedAt: TEST_NOW })
    ])

    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    const removeButton = await screen.findByRole('button', {
      name: 'Remove region'
    })
    fireEvent.click(removeButton)
    // The region has a heatmap, so it asks first.
    expect(mockDeleteFitnessRouteHeatmap).not.toHaveBeenCalled()
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Remove region'
      })
    )

    await waitFor(() => {
      expect(mockDeleteFitnessRouteHeatmap).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: ACTOR,
          periodType: 'all_time',
          periodKey: 'all'
        })
      )
    })
    // The region row is gone (the remaining "Whole world" text is the add button).
    expect(
      screen.queryByRole('button', { name: /Open Whole world heatmap/i })
    ).not.toBeInTheDocument()
    expect(screen.getByText(/No regions yet/i)).toBeInTheDocument()
  })

  it('shows generating progress on the region row', async () => {
    mockGetFitnessRouteHeatmaps.mockResolvedValue([
      worldSummary({
        status: 'generating',
        totalCount: 20,
        cursorOffset: 10,
        updatedAt: TEST_NOW
      })
    ])

    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    expect(await screen.findByText(/Generating… 50%/)).toBeInTheDocument()
  })

  it('surfaces a generation error in the detail view', async () => {
    mockTriggerFitnessRouteHeatmap.mockRejectedValueOnce(
      new Error('queue unavailable')
    )

    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    await openWorldRegion()
    fireEvent.click(
      await screen.findByRole('button', { name: 'Generate heatmap' })
    )

    expect(await screen.findByText('queue unavailable')).toBeInTheDocument()
  })

  it('sends the rect token when generating a seeded drawn region', async () => {
    const rectKey = 'rect:52.60,5.60,52.00,6.20'
    mockGetFitnessRouteHeatmaps.mockResolvedValue([
      worldSummary({
        id: 'hm-rect',
        region: rectKey,
        status: 'failed',
        error: 'parse failed',
        updatedAt: TEST_NOW
      })
    ])
    mockGetFitnessRouteHeatmap.mockResolvedValue(
      worldHeatmap({
        id: 'hm-rect',
        region: rectKey,
        status: 'failed',
        error: 'parse failed',
        segments: [],
        bounds: null,
        pointCount: 0
      })
    )

    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    fireEvent.click(
      await screen.findByRole('button', { name: /Open Map area heatmap/i })
    )

    const retryButton = await screen.findByRole('button', { name: /Retry/i })
    fireEvent.click(retryButton)

    await waitFor(() => {
      expect(mockTriggerFitnessRouteHeatmap).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: ACTOR,
          region: rectKey,
          retry: true
        })
      )
    })
  })

  it('seeds and dedupes regions from legacy multi-region heatmap keys', async () => {
    // A legacy multi-rect key splits into two distinct regions; the world '' key
    // is already represented by the default world region (so it is not re-added).
    mockGetFitnessRouteHeatmaps.mockResolvedValue([
      worldSummary({
        id: 'hm-multi',
        region: 'rect:52.60,5.60,52.00,6.20;rect:48.00,2.00,47.00,3.00',
        status: 'completed',
        updatedAt: TEST_NOW
      }),
      worldSummary({ id: 'hm-world', region: '', updatedAt: TEST_NOW })
    ])

    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    // 1 world (default) + 2 split rects = 3 regions. Only the world matches a
    // single-region heatmap ('' key); the legacy multi-rect key doesn't map to
    // either split rect, so those read "Not generated".
    expect(
      await screen.findByText(/3 regions · 1 generated/i)
    ).toBeInTheDocument()
    // Exactly one whole-world row (the '' key did not duplicate it).
    expect(
      screen.getAllByRole('button', { name: /Open Whole world heatmap/i })
    ).toHaveLength(1)
  })

  it('clears the generating row when polling reports completion', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(TEST_NOW)
    mockGetFitnessRouteHeatmaps
      .mockResolvedValueOnce([
        worldSummary({
          status: 'generating',
          totalCount: 20,
          cursorOffset: 5,
          updatedAt: TEST_NOW
        })
      ])
      .mockResolvedValue([
        worldSummary({ status: 'completed', updatedAt: TEST_NOW })
      ])

    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    // Flush the initial heatmaps fetch.
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(screen.getByText(/Generating… 25%/)).toBeInTheDocument()

    // The next list poll returns a completed summary.
    await act(async () => {
      vi.advanceTimersByTime(5000)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(screen.getByText(/^Generated/)).toBeInTheDocument()
    expect(screen.queryByText(/Generating…/)).not.toBeInTheDocument()
  })

  it('surfaces the stalled state after repeated no-progress focused polls', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(TEST_NOW)
    // A focused region whose generating fingerprint never advances, so each poll
    // counts toward STALLED_POLLING_LIMIT.
    const stuck = worldHeatmap({
      id: 'stuck',
      status: 'generating',
      segments: [],
      bounds: null,
      pointCount: 0,
      totalCount: 20,
      cursorOffset: 5,
      updatedAt: TEST_NOW
    })
    mockGetFitnessRouteHeatmap.mockResolvedValue(stuck)
    mockGetFitnessRouteHeatmaps.mockResolvedValue([
      worldSummary({
        id: 'stuck',
        status: 'generating',
        totalCount: 20,
        cursorOffset: 5,
        updatedAt: TEST_NOW
      })
    ])

    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    // The default world row renders synchronously; open it.
    fireEvent.click(
      screen.getByRole('button', { name: /Open Whole world heatmap/i })
    )
    // Flush the focused fetch so the detail enters the generating state.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.getByText('Building your heatmap…')).toBeInTheDocument()

    // Drive past STALLED_POLLING_LIMIT (30) poll cycles of 5s each.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000 * 32)
    })

    const stalled = screen.getByRole('alert')
    expect(stalled).toHaveTextContent(/taking longer than expected/i)
    expect(within(stalled).getByRole('button', { name: 'Retry' })).toBeEnabled()
  })

  it('keeps polling fresh in-flight regions without stalling', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(TEST_NOW)
    mockGetFitnessRouteHeatmaps.mockResolvedValue([
      worldSummary({
        status: 'generating',
        totalCount: 20,
        cursorOffset: 5,
        updatedAt: TEST_NOW - IN_FLIGHT_HISTORY_POLL_WINDOW_MS
      })
    ])

    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    // A gate, not a count assertion — the exact number is captured below. Call
    // counts only ever grow, so an exact count inside waitFor can never recover
    // if an extra call lands before waitFor's first successful check.
    await waitFor(() => {
      expect(mockGetFitnessRouteHeatmaps).toHaveBeenCalled()
    })

    const callsAfterInitialLoad = mockGetFitnessRouteHeatmaps.mock.calls.length

    for (let i = 0; i < 2; i++) {
      await act(async () => {
        vi.advanceTimersByTime(5000)
        await Promise.resolve()
      })
    }

    expect(mockGetFitnessRouteHeatmaps.mock.calls.length).toBeGreaterThan(
      callsAfterInitialLoad
    )
  })

  it('does not poll stale in-flight regions', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(TEST_NOW)
    mockGetFitnessRouteHeatmaps.mockResolvedValue([
      worldSummary({
        status: 'generating',
        totalCount: 20,
        cursorOffset: 5,
        updatedAt: TEST_NOW - IN_FLIGHT_HISTORY_POLL_WINDOW_MS - 1
      })
    ])

    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={NO_FILTER_OPTIONS}
      />
    )

    // A gate, not a count assertion — see the sibling test above.
    await waitFor(() => {
      expect(mockGetFitnessRouteHeatmaps).toHaveBeenCalled()
    })

    const callsAfterInitialLoad = mockGetFitnessRouteHeatmaps.mock.calls.length

    await act(async () => {
      vi.advanceTimersByTime(15_000)
      await Promise.resolve()
    })

    expect(mockGetFitnessRouteHeatmaps).toHaveBeenCalledTimes(
      callsAfterInitialLoad
    )
  })

  describe('Sport and Year menus', () => {
    const renderWithFilters = () =>
      render(
        <FitnessHeatmapView
          actorId={ACTOR}
          mapProvider={{ type: 'osm' }}
          embedOrigin="https://test.example"
          filterOptions={FILTER_OPTIONS}
        />
      )

    const optionLabels = (name: string) =>
      within(screen.getByRole('combobox', { name }))
        .getAllByRole('option')
        .map((option) => option.textContent)

    // Settles pending fetches and the effects they trigger (the first-open
    // build is called from an effect, synchronously after the row commits),
    // so a "nothing was enqueued" check reads a settled page.
    const flushEffects = () =>
      act(async () => {
        for (let i = 0; i < 5; i += 1) await Promise.resolve()
      })

    const pick = (name: string, value: string) =>
      fireEvent.change(screen.getByRole('combobox', { name }), {
        target: { value }
      })

    // The row the focused fetch answers for a scope, keyed like the server.
    const rowsByScope = (
      rows: Record<string, FitnessRouteHeatmapData | null>
    ) =>
      mockGetFitnessRouteHeatmap.mockImplementation(
        async ({ activityType, periodType, periodKey }) =>
          rows[`${activityType ?? ''}:${periodType}:${periodKey}`] ?? null
      )

    it('keeps the open region, sport and year in the address', async () => {
      renderWithFilters()
      await openWorldRegion()
      expect(window.location.search).toBe('?region=world')

      pick('Year', '2026')
      pick('Sport', 'cycling')
      expect(window.location.search).toBe(
        '?region=world&year=2026&sport=cycling'
      )

      pick('Year', '')
      expect(window.location.search).toBe('?region=world&sport=cycling')
      await flushEffects()
    })

    it('opens the region, sport and year the address names', async () => {
      const rect = 'rect:52.60,5.60,52.00,6.20'
      mockGetFitnessRouteHeatmaps.mockResolvedValue([
        worldSummary({ id: 'hm-rect', region: rect, status: 'completed' })
      ])
      const region = regionAddressKey(deserializeRegions(rect)[0])
      // The area can hold someone's home: its place stays out of the link.
      expect(region).toMatch(/^area-[0-9a-f]{8}$/)
      window.history.replaceState(
        null,
        '',
        `/fitness/heatmap?region=${region}&sport=running&year=2025`
      )
      renderWithFilters()

      expect(await screen.findByRole('combobox', { name: 'Year' })).toHaveValue(
        '2025'
      )
      expect(screen.getByRole('combobox', { name: 'Sport' })).toHaveValue(
        'running'
      )
      expect(mockGetFitnessRouteHeatmap).toHaveBeenCalledWith(
        expect.objectContaining({
          region: rect,
          activityType: 'running',
          periodType: 'yearly',
          periodKey: '2025'
        })
      )
      await flushEffects()
    })

    it('shows the list for a region the owner does not have', async () => {
      window.history.replaceState(
        null,
        '',
        '/fitness/heatmap?region=area-00000000&sport=polo&year=1990'
      )
      renderWithFilters()
      await openWorldRegion()

      expect(screen.getByRole('combobox', { name: 'Sport' })).toHaveValue('')
      expect(screen.getByRole('combobox', { name: 'Year' })).toHaveValue('')
      await flushEffects()
    })

    it('offers only sports and years with routes, each narrowing the other', async () => {
      renderWithFilters()
      await openWorldRegion()

      expect(optionLabels('Sport')).toEqual([
        'All sports',
        'Cycling',
        'Running'
      ])
      expect(optionLabels('Year')).toEqual(['All time', '2026', '2025'])

      pick('Year', '2026')
      expect(optionLabels('Sport')).toEqual(['All sports', 'Cycling'])

      pick('Year', '')
      pick('Sport', 'running')
      expect(optionLabels('Year')).toEqual(['All time', '2025'])
    })

    it('builds a filtered map on its first open, once, and never the full map', async () => {
      renderWithFilters()
      await openWorldRegion()
      expect(await screen.findByText('No heatmap yet')).toBeInTheDocument()
      // The full map keeps its Generate button.
      expect(mockTriggerFitnessRouteHeatmap).not.toHaveBeenCalled()

      pick('Sport', 'cycling')
      await waitFor(() => {
        expect(mockTriggerFitnessRouteHeatmap).toHaveBeenCalledTimes(1)
      })
      expect(mockTriggerFitnessRouteHeatmap).toHaveBeenCalledWith({
        actorId: ACTOR,
        activityType: 'cycling',
        periodType: 'all_time',
        periodKey: 'all',
        region: undefined,
        retry: false
      })

      // Back to the full map and to cycling again: no second build.
      pick('Sport', '')
      await screen.findByText('No heatmap yet')
      pick('Sport', 'cycling')
      await waitFor(() => {
        expect(mockGetFitnessRouteHeatmap).toHaveBeenLastCalledWith(
          expect.objectContaining({ activityType: 'cycling' })
        )
      })
      await flushEffects()
      expect(mockTriggerFitnessRouteHeatmap).toHaveBeenCalledTimes(1)
    })

    it('builds the tiles of a finished filtered map that has none, and not of one that has them', async () => {
      rowsByScope({
        'cycling:all_time:all': worldHeatmap({
          id: 'hm-cycling',
          activityType: 'cycling',
          tileBuild: null
        }),
        ':yearly:2026': worldHeatmap({
          id: 'hm-2026',
          periodType: 'yearly',
          periodKey: '2026',
          tileBuild: { status: 'completed', scannedCount: 4, totalCount: 4 }
        })
      })
      renderWithFilters()
      await openWorldRegion()

      pick('Year', '2026')
      expect(
        await screen.findByRole('button', { name: /Regenerate/ })
      ).toBeInTheDocument()
      await flushEffects()
      expect(mockTriggerFitnessRouteHeatmap).not.toHaveBeenCalled()

      pick('Year', '')
      pick('Sport', 'cycling')
      await waitFor(() => {
        expect(mockTriggerFitnessRouteHeatmap).toHaveBeenCalledWith(
          expect.objectContaining({ activityType: 'cycling', retry: false })
        )
      })
      expect(mockTriggerFitnessRouteHeatmap).toHaveBeenCalledTimes(1)
    })

    it('shows a failed first build once instead of retrying it in a loop', async () => {
      mockTriggerFitnessRouteHeatmap.mockRejectedValue(
        new Error('queue unavailable')
      )
      renderWithFilters()
      await openWorldRegion()

      pick('Sport', 'cycling')
      expect(await screen.findByText('queue unavailable')).toBeInTheDocument()
      await flushEffects()
      expect(mockTriggerFitnessRouteHeatmap).toHaveBeenCalledTimes(1)
      expect(
        screen.getByRole('button', { name: /Generate heatmap/ })
      ).toBeEnabled()
    })

    it('keeps waiting for a filtered build queued over a finished row, then shows it sharpening', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(TEST_NOW)
      const finished = worldHeatmap({
        id: 'hm-cycling',
        activityType: 'cycling',
        updatedAt: TEST_NOW - 60_000,
        tileBuild: null
      })
      let current: FitnessRouteHeatmapData | null = finished
      mockGetFitnessRouteHeatmap.mockImplementation(async ({ activityType }) =>
        activityType === 'cycling' ? current : null
      )
      renderWithFilters()
      fireEvent.click(
        screen.getByRole('button', { name: /Open Whole world heatmap/i })
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })

      pick('Sport', 'cycling')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(mockTriggerFitnessRouteHeatmap).toHaveBeenCalledTimes(1)

      // The job has not touched the row yet: the old finished row is not the
      // new run's end, so polling goes on.
      const callsBefore = mockGetFitnessRouteHeatmap.mock.calls.length
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
      expect(mockGetFitnessRouteHeatmap.mock.calls.length).toBe(callsBefore + 2)

      // The run reaches the tiles; the map stays up while they build.
      current = {
        ...finished,
        updatedAt: TEST_NOW,
        tileBuild: { status: 'generating', scannedCount: 1, totalCount: 4 }
      }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
      expect(screen.getByText('Sharpening map… 25%')).toBeInTheDocument()

      current = {
        ...finished,
        updatedAt: TEST_NOW,
        tileBuild: { status: 'completed', scannedCount: 4, totalCount: 4 }
      }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
      expect(screen.queryByText(/Sharpening map/)).not.toBeInTheDocument()

      // Done: no more focused polls.
      const settled = mockGetFitnessRouteHeatmap.mock.calls.length
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000)
      })
      expect(mockGetFitnessRouteHeatmap.mock.calls.length).toBe(settled)
    })

    it('keeps polling after a retry of the full map tiles until the run reaches them', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(TEST_NOW)
      const failed = worldHeatmap({
        updatedAt: TEST_NOW - 60_000,
        tileBuild: { status: 'failed', scannedCount: 1, totalCount: 4 }
      })
      let current: FitnessRouteHeatmapData | null = failed
      mockGetFitnessRouteHeatmap.mockImplementation(async ({ activityType }) =>
        activityType ? null : current
      )
      renderWithFilters()
      fireEvent.click(
        screen.getByRole('button', { name: /Open Whole world heatmap/i })
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      const alert = screen
        .getByText("Couldn't sharpen this map")
        .closest('[data-slot="alert"]') as HTMLElement
      fireEvent.click(within(alert).getByRole('button', { name: /Retry/i }))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(mockTriggerFitnessRouteHeatmap).toHaveBeenCalledTimes(1)

      // The old failure is not shown while the retry waits; it sharpens.
      expect(
        screen.queryByText("Couldn't sharpen this map")
      ).not.toBeInTheDocument()
      expect(screen.getByText('Sharpening map…')).toBeInTheDocument()
      // The queued run has not touched the failed row yet, so polling goes on.
      const callsBefore = mockGetFitnessRouteHeatmap.mock.calls.length
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
      expect(mockGetFitnessRouteHeatmap.mock.calls.length).toBe(callsBefore + 2)

      current = {
        ...failed,
        updatedAt: TEST_NOW,
        tileBuild: { status: 'generating', scannedCount: 2, totalCount: 4 }
      }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
      expect(screen.getByText('Sharpening map… 50%')).toBeInTheDocument()
    })

    it('does not build again when a filtered map that has its tiles is reopened', async () => {
      rowsByScope({
        'cycling:all_time:all': worldHeatmap({
          id: 'hm-cycling',
          activityType: 'cycling',
          tileBuild: { status: 'completed', scannedCount: 1, totalCount: 1 }
        })
      })
      renderWithFilters()
      await openWorldRegion()
      pick('Sport', 'cycling')
      await screen.findByRole('button', { name: /Regenerate/ })

      fireEvent.click(screen.getByRole('button', { name: /All regions/ }))
      await openWorldRegion()
      expect(
        await screen.findByRole('button', { name: /Regenerate/ })
      ).toBeInTheDocument()
      await flushEffects()
      expect(mockTriggerFitnessRouteHeatmap).not.toHaveBeenCalled()
    })

    it('never builds the full map on its own, even a finished one without tiles', async () => {
      rowsByScope({ ':all_time:all': worldHeatmap({ tileBuild: null }) })
      renderWithFilters()
      await openWorldRegion()
      expect(
        await screen.findByRole('button', { name: /Regenerate/ })
      ).toBeInTheDocument()
      await flushEffects()
      expect(mockTriggerFitnessRouteHeatmap).not.toHaveBeenCalled()
    })

    it('polls a finished map while its tiles build, and stalls on a build that never moves', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(TEST_NOW)
      let scanned = 1
      mockGetFitnessRouteHeatmap.mockImplementation(async () =>
        worldHeatmap({
          tileBuild: {
            status: 'generating',
            scannedCount: scanned,
            totalCount: 100
          }
        })
      )
      renderWithFilters()
      fireEvent.click(
        screen.getByRole('button', { name: /Open Whole world heatmap/i })
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(screen.getByText('Sharpening map… 1%')).toBeInTheDocument()

      // Moving tiles keep the poll going past the stall limit.
      for (let tick = 0; tick < 32; tick += 1) {
        scanned += 1
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5000)
        })
      }
      expect(screen.getByText('Sharpening map… 33%')).toBeInTheDocument()
      expect(
        screen.queryByText(/taking longer than expected/i)
      ).not.toBeInTheDocument()

      // Tiles that stop moving end in the stalled state, as a run does.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000 * 32)
      })
      expect(screen.getByRole('alert')).toHaveTextContent(
        /taking longer than expected/i
      )
    })

    it('shares the region full map while a filter is on', async () => {
      mockGetFitnessRouteHeatmaps.mockResolvedValue([
        worldSummary({ shareToken: 'tok-full' })
      ])
      rowsByScope({
        ':all_time:all': worldHeatmap({ shareToken: 'tok-full' }),
        'cycling:all_time:all': worldHeatmap({
          id: 'hm-cycling',
          activityType: 'cycling',
          tileBuild: { status: 'completed', scannedCount: 1, totalCount: 1 }
        })
      })
      mockUnshareFitnessRouteHeatmap.mockResolvedValue(undefined)
      mockShareFitnessRouteHeatmap.mockResolvedValue('tok-new')
      renderWithFilters()
      await openWorldRegion()
      pick('Sport', 'cycling')
      await screen.findByRole('button', { name: /Regenerate/ })

      fireEvent.click(screen.getByRole('button', { name: /Share & embed/i }))
      expect(
        screen.getByText(/Sharing uses All sports · All time/)
      ).toBeInTheDocument()
      expect(
        screen
          .getAllByRole('textbox')
          .some((node) =>
            (node as HTMLTextAreaElement).value.includes(
              '/embed/heatmap/tok-full"'
            )
          )
      ).toBe(true)

      fireEvent.click(screen.getByRole('button', { name: /Stop sharing/i }))
      await waitFor(() => {
        expect(mockUnshareFitnessRouteHeatmap).toHaveBeenCalledWith({
          actorId: ACTOR,
          periodType: 'all_time',
          periodKey: 'all',
          region: undefined
        })
      })
      fireEvent.click(
        await screen.findByRole('button', { name: /Create public link/i })
      )
      await waitFor(() => {
        expect(mockShareFitnessRouteHeatmap).toHaveBeenCalledWith({
          actorId: ACTOR,
          periodType: 'all_time',
          periodKey: 'all',
          region: undefined
        })
      })
      expect(
        await screen.findByRole('button', { name: /Stop sharing/i })
      ).toBeInTheDocument()
    })

    it('keeps a new share over a list read from before it, but not over a later one', async () => {
      // The server never reports the token: a read that started before the
      // share was saved could not, and a later one means it was undone (say,
      // from another tab).
      mockGetFitnessRouteHeatmaps.mockResolvedValue([worldSummary()])
      const finished = {
        tileBuild: {
          status: 'completed' as const,
          scannedCount: 1,
          totalCount: 1
        }
      }
      rowsByScope({
        ':all_time:all': worldHeatmap(),
        'cycling:all_time:all': worldHeatmap({
          id: 'hm-cycling',
          activityType: 'cycling',
          ...finished
        }),
        'cycling:yearly:2026': worldHeatmap({
          id: 'hm-cycling-2026',
          activityType: 'cycling',
          periodType: 'yearly',
          periodKey: '2026',
          ...finished
        })
      })
      const share = createDeferred<string>()
      mockShareFitnessRouteHeatmap.mockReturnValue(share.promise)
      renderWithFilters()
      await openWorldRegion()
      pick('Sport', 'cycling')
      await screen.findByRole('button', { name: /Regenerate/ })
      fireEvent.click(screen.getByRole('button', { name: /Share & embed/i }))
      fireEvent.click(
        screen.getByRole('button', { name: /Create public link/i })
      )

      // A read starts while the share is saving and lands after it.
      const staleList = createDeferred<FitnessRouteHeatmapSummaryData[]>()
      mockGetFitnessRouteHeatmaps.mockReturnValueOnce(staleList.promise)
      pick('Year', '2026')
      await act(async () => {
        share.resolve('tok-new')
        await share.promise
      })
      await act(async () => {
        staleList.resolve([worldSummary()])
        await staleList.promise
      })
      await screen.findByRole('button', { name: /Regenerate/ })
      const openShare = async () => {
        if (!screen.queryByRole('button', { name: /Share & embed/i })) return
        if (
          screen.queryByRole('button', { name: /Stop sharing/i }) ||
          screen.queryByRole('button', { name: /Create public link/i })
        )
          return
        fireEvent.click(screen.getByRole('button', { name: /Share & embed/i }))
      }
      await openShare()
      expect(
        await screen.findByRole('button', { name: /Stop sharing/i })
      ).toBeInTheDocument()

      // A read started after the share is the server's word.
      pick('Year', '')
      await waitFor(() => {
        expect(
          screen.queryByRole('button', { name: /Stop sharing/i })
        ).not.toBeInTheDocument()
      })
      await openShare()
      expect(
        await screen.findByRole('button', { name: /Create public link/i })
      ).toBeInTheDocument()
    })

    it('still says a share failed after the menus changed', async () => {
      mockGetFitnessRouteHeatmaps.mockResolvedValue([worldSummary()])
      rowsByScope({
        ':all_time:all': worldHeatmap(),
        'cycling:all_time:all': worldHeatmap({
          id: 'hm-cycling',
          activityType: 'cycling',
          tileBuild: { status: 'completed', scannedCount: 1, totalCount: 1 }
        })
      })
      const share = createDeferred<string>()
      mockShareFitnessRouteHeatmap.mockReturnValue(share.promise)
      renderWithFilters()
      await openWorldRegion()
      await screen.findByRole('button', { name: /Regenerate/ })
      fireEvent.click(screen.getByRole('button', { name: /Share & embed/i }))
      fireEvent.click(
        screen.getByRole('button', { name: /Create public link/i })
      )

      pick('Sport', 'cycling')
      await act(async () => {
        share.reject(new Error('share refused'))
        await share.promise.catch(() => {})
      })
      expect(await screen.findByText('share refused')).toBeInTheDocument()
    })

    it('waits for the full map before a filtered map can be shared', async () => {
      rowsByScope({
        'cycling:all_time:all': worldHeatmap({
          id: 'hm-cycling',
          activityType: 'cycling',
          tileBuild: { status: 'completed', scannedCount: 1, totalCount: 1 }
        })
      })
      renderWithFilters()
      await openWorldRegion()
      pick('Sport', 'cycling')
      await screen.findByRole('button', { name: /Regenerate/ })

      fireEvent.click(screen.getByRole('button', { name: /Share & embed/i }))
      expect(
        screen.getByText('Generate the All sports · All time map to share.')
      ).toBeInTheDocument()
      expect(
        screen.getByRole('button', { name: /Create public link/i })
      ).toBeDisabled()
    })

    it('keeps the pick across regions while the list shows full maps', async () => {
      mockGetFitnessRouteHeatmaps.mockResolvedValue([
        worldSummary({ status: 'completed' }),
        worldSummary({
          id: 'hm-cycling',
          activityType: 'cycling',
          status: 'failed'
        })
      ])
      renderWithFilters()
      await openWorldRegion()
      pick('Sport', 'cycling')
      fireEvent.click(screen.getByRole('button', { name: /All regions/ }))

      expect(await screen.findByText(/^Generated/)).toBeInTheDocument()
      expect(screen.queryByText('Failed')).not.toBeInTheDocument()

      await openWorldRegion()
      expect(screen.getByRole('combobox', { name: 'Sport' })).toHaveValue(
        'cycling'
      )
    })

    it('removes every map cached for a removed region', async () => {
      mockGetFitnessRouteHeatmaps.mockResolvedValue([
        worldSummary(),
        worldSummary({
          id: 'hm-cycling-2026',
          activityType: 'cycling',
          periodType: 'yearly',
          periodKey: '2026'
        })
      ])
      renderWithFilters()

      fireEvent.click(
        await screen.findByRole('button', { name: 'Remove region' })
      )
      fireEvent.click(
        within(screen.getByRole('dialog')).getByRole('button', {
          name: 'Remove region'
        })
      )

      await waitFor(() => {
        expect(mockDeleteFitnessRouteHeatmap).toHaveBeenCalledTimes(2)
      })
      expect(mockDeleteFitnessRouteHeatmap).toHaveBeenCalledWith({
        actorId: ACTOR,
        activityType: undefined,
        periodType: 'all_time',
        periodKey: 'all',
        region: undefined
      })
      expect(mockDeleteFitnessRouteHeatmap).toHaveBeenCalledWith({
        actorId: ACTOR,
        activityType: 'cycling',
        periodType: 'yearly',
        periodKey: '2026',
        region: undefined
      })
    })
  })
})

describe('RouteHeatmapMap', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders the keyless OpenFreeMap map when Apple Maps is not configured', async () => {
    const mapConstructor = createGlMapConstructor()
    mockLoadMaplibreModule.mockResolvedValue({ Map: mapConstructor })

    const { container } = render(
      <RouteHeatmapMap heatmap={worldHeatmap()} mapProvider={{ type: 'osm' }} />
    )

    await waitFor(() => expect(mapConstructor).toHaveBeenCalled())
    expect(await screen.findByText('OpenFreeMap')).toBeInTheDocument()
    // No static SVG image is generated — the routes render on a real GL map.
    expect(container.querySelector('svg')).not.toBeInTheDocument()
    // The GL container keeps an accessible name (the removed SVG used to carry it).
    expect(
      screen.getByRole('img', { name: 'Fitness route heatmap' })
    ).toBeInTheDocument()
    // The keyless path uses the light "positron" basemap so the routes stay legible.
    expect(mapConstructor.mock.calls[0][0]).toMatchObject({
      style: 'https://tiles.openfreemap.org/styles/positron',
      attributionControl: true
    })
  })

  it('shows a loading indicator until the map finishes initializing', async () => {
    const deferred = createDeferred<{ Map: ReturnType<typeof vi.fn> }>()
    mockLoadMaplibreModule.mockReturnValue(deferred.promise)

    render(
      <RouteHeatmapMap heatmap={worldHeatmap()} mapProvider={{ type: 'osm' }} />
    )

    // The module hasn't resolved yet, so the map is still initializing.
    expect(await screen.findByText('Loading map')).toBeInTheDocument()
    expect(screen.queryByText('OpenFreeMap')).not.toBeInTheDocument()

    await act(async () => {
      deferred.resolve({ Map: createGlMapConstructor() })
      await Promise.resolve()
    })

    expect(await screen.findByText('OpenFreeMap')).toBeInTheDocument()
    expect(screen.queryByText('Loading map…')).not.toBeInTheDocument()
  })

  it('pushes updated geometry to the existing source when the cache changes', async () => {
    const setData = vi.fn()
    const mapConstructor = createGlMapConstructor()
    mapConstructor.mockImplementation(function () {
      return {
        on: (_event: string, callback: () => void) => callback(),
        remove: vi.fn(),
        resize: vi.fn(),
        addSource: vi.fn(),
        addLayer: vi.fn(),
        getSource: vi.fn((id: string) =>
          id === 'route-heatmap' ? { setData } : { setData: vi.fn() }
        ),
        fitBounds: vi.fn()
      }
    })
    mockLoadMaplibreModule.mockResolvedValue({ Map: mapConstructor })

    const { rerender } = render(
      <RouteHeatmapMap heatmap={worldHeatmap()} mapProvider={{ type: 'osm' }} />
    )
    // Wait for the *initial* push before clearing, not just for the provider
    // label. The label appears in the commit that flips isMapLoaded, while the
    // first setData runs in that commit's passive effect — a later macrotask.
    // Clearing on the label alone can therefore land between the two, in which
    // case the clear silently does nothing and the initial push stays in the
    // record — which is what made the old exact-count assertion here
    // unsatisfiable.
    await waitFor(() => expect(setData).toHaveBeenCalled())
    setData.mockClear()

    rerender(
      <RouteHeatmapMap
        heatmap={worldHeatmap({
          updatedAt: 3,
          // The interior point must sit off the straight line between the
          // endpoints: simplifySegmentsToBudget runs Douglas-Peucker at a 1m
          // tolerance, so a collinear point is dropped and the "updated"
          // geometry would be byte-identical to the original.
          segments: [
            {
              points: [
                { lat: 52.36, lng: 4.88 },
                { lat: 52.37, lng: 4.91 },
                { lat: 52.39, lng: 4.91 }
              ]
            }
          ]
        })}
        mapProvider={{ type: 'osm' }}
      />
    )

    await waitFor(() => expect(setData).toHaveBeenCalled())
    // Assert the payload rather than the call count: the point of the test is
    // that the new geometry reaches the source, and a redundant extra push
    // would be harmless.
    expect(setData.mock.lastCall?.[0]).toMatchObject({
      type: 'FeatureCollection',
      features: [
        expect.objectContaining({
          geometry: {
            type: 'LineString',
            coordinates: [
              [4.88, 52.36],
              [4.91, 52.37],
              [4.91, 52.39]
            ]
          }
        })
      ]
    })
    // …and that it went to the *existing* source: the map is never rebuilt for
    // an in-place cache update.
    expect(mapConstructor).toHaveBeenCalledTimes(1)
  })

  it('renders an empty route state without loading any map provider', () => {
    render(
      <RouteHeatmapMap
        heatmap={worldHeatmap({ segments: [], pointCount: 0, bounds: null })}
        mapProvider={{ type: 'osm' }}
      />
    )

    expect(
      screen.getByText('No route data for this selection')
    ).toBeInTheDocument()
    expect(mockLoadMaplibreModule).not.toHaveBeenCalled()
  })

  it('renders the MapKit surface for the Apple provider instead of a GL map', async () => {
    render(
      <RouteHeatmapMap
        heatmap={worldHeatmap()}
        mapProvider={{ type: 'apple' }}
      />
    )

    // MapKit never resolves in jsdom, so the sibling stays on its loading state —
    // and the GL engine is not loaded.
    expect(await screen.findByLabelText('Fitness route heatmap')).toBeVisible()
    expect(screen.getByText(/Loading map/i)).toBeInTheDocument()
    expect(mockLoadMaplibreModule).not.toHaveBeenCalled()
  })

  it('shows a non-SVG fallback message when the map fails to render', async () => {
    const mapConstructor = createGlMapConstructor(() => {
      throw new Error('source unavailable')
    })
    mockLoadMaplibreModule.mockResolvedValue({ Map: mapConstructor })

    const { container } = render(
      <RouteHeatmapMap heatmap={worldHeatmap()} mapProvider={{ type: 'osm' }} />
    )

    expect(
      await screen.findByText('Map unavailable. Try regenerating this heatmap.')
    ).toBeInTheDocument()
    expect(screen.queryByText('OpenFreeMap')).not.toBeInTheDocument()
    expect(container.querySelector('svg')).not.toBeInTheDocument()
    expect(
      container.querySelector('[data-map-fallback-reason="render-failed"]')
    ).toBeInTheDocument()
    expect(
      container.querySelector('[data-map-fallback-error="source unavailable"]')
    ).toBeInTheDocument()
  })

  it('shows a non-SVG fallback message when the map module fails to load', async () => {
    mockLoadMaplibreModule.mockRejectedValue(new Error('module unavailable'))

    const { container } = render(
      <RouteHeatmapMap heatmap={worldHeatmap()} mapProvider={{ type: 'osm' }} />
    )

    expect(
      await screen.findByText('Map unavailable. Try regenerating this heatmap.')
    ).toBeInTheDocument()
    expect(container.querySelector('svg')).not.toBeInTheDocument()
    expect(
      container.querySelector('[data-map-fallback-reason="module-load-failed"]')
    ).toBeInTheDocument()
    expect(
      container.querySelector('[data-map-fallback-error="module unavailable"]')
    ).toBeInTheDocument()
  })

  it('falls back when the map never reaches its load event', async () => {
    vi.useFakeTimers()
    try {
      // A map double whose 'load' event never fires (e.g. the style never
      // fetches), so only the load watchdog can resolve the loading state.
      const mapConstructor = vi.fn().mockImplementation(function () {
        return {
          on: vi.fn(),
          remove: vi.fn(),
          resize: vi.fn(),
          addSource: vi.fn(),
          addLayer: vi.fn(),
          getSource: vi.fn(),
          fitBounds: vi.fn()
        }
      })
      mockLoadMaplibreModule.mockResolvedValue({ Map: mapConstructor })

      const { container } = render(
        <RouteHeatmapMap
          heatmap={worldHeatmap()}
          mapProvider={{ type: 'osm' }}
        />
      )

      // Flush the module-load promise so the map is created and the watchdog armed.
      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(mapConstructor).toHaveBeenCalled()
      expect(screen.getByText('Loading map')).toBeInTheDocument()

      await act(async () => {
        vi.advanceTimersByTime(20_000)
      })

      expect(
        screen.getByText('Map unavailable. Try regenerating this heatmap.')
      ).toBeInTheDocument()
      expect(
        container.querySelector('[data-map-fallback-reason="load-timeout"]')
      ).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a successfully loaded map past the watchdog window', async () => {
    vi.useFakeTimers()
    try {
      // This GL double fires 'load' synchronously, so the watchdog is cleared.
      const mapConstructor = createGlMapConstructor()
      mockLoadMaplibreModule.mockResolvedValue({ Map: mapConstructor })

      const { container } = render(
        <RouteHeatmapMap
          heatmap={worldHeatmap()}
          mapProvider={{ type: 'osm' }}
        />
      )

      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(screen.getByText('OpenFreeMap')).toBeInTheDocument()

      // Advancing past the 20s watchdog must NOT flip a loaded map to the
      // fallback — the success path clears the timer.
      await act(async () => {
        vi.advanceTimersByTime(20_000)
      })

      expect(screen.getByText('OpenFreeMap')).toBeInTheDocument()
      expect(
        screen.queryByText('Map unavailable. Try regenerating this heatmap.')
      ).not.toBeInTheDocument()
      expect(
        container.querySelector('[data-map-fallback-reason]')
      ).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('retries the map when the same route cache is regenerated', async () => {
    const failingMapConstructor = createGlMapConstructor(() => {
      throw new Error('source unavailable')
    })
    mockLoadMaplibreModule.mockResolvedValue({ Map: failingMapConstructor })

    const { container, rerender } = render(
      <RouteHeatmapMap heatmap={worldHeatmap()} mapProvider={{ type: 'osm' }} />
    )

    await waitFor(() =>
      expect(
        container.querySelector('[data-map-fallback-reason="render-failed"]')
      ).toBeInTheDocument()
    )

    const workingMapConstructor = createGlMapConstructor()
    mockLoadMaplibreModule.mockResolvedValue({ Map: workingMapConstructor })

    rerender(
      <RouteHeatmapMap
        heatmap={worldHeatmap({ updatedAt: 3 })}
        mapProvider={{ type: 'osm' }}
      />
    )

    await waitFor(() => expect(workingMapConstructor).toHaveBeenCalled())
    expect(await screen.findByText('OpenFreeMap')).toBeInTheDocument()
    expect(
      container.querySelector('[data-map-fallback-reason]')
    ).not.toBeInTheDocument()
  })

  it('downsamples large route caches yet still renders an interactive map', async () => {
    const largeHeatmap = buildLargeHeatmap()
    let renderedFeatureCount = 0
    let renderedVertexCount = 0
    const mapConstructor = createGlMapConstructor((id, source) => {
      // Two sources exist now; this is about the untiled geometry's budget.
      if (id !== 'route-heatmap') return
      const features =
        (
          source as {
            data?: { features?: { geometry: { coordinates: unknown[] } }[] }
          }
        ).data?.features ?? []
      renderedFeatureCount = features.length
      renderedVertexCount = features.reduce(
        (sum, feature) => sum + feature.geometry.coordinates.length,
        0
      )
    })
    mockLoadMaplibreModule.mockResolvedValue({ Map: mapConstructor })

    const { container } = render(
      <RouteHeatmapMap heatmap={largeHeatmap} mapProvider={{ type: 'osm' }} />
    )

    await waitFor(() => expect(mapConstructor).toHaveBeenCalled())
    expect(await screen.findByText('OpenFreeMap')).toBeInTheDocument()
    // Large caches still render on a real GL map (no static SVG, no fallback).
    expect(container.querySelector('svg')).not.toBeInTheDocument()
    expect(
      container.querySelector('[data-map-fallback-reason]')
    ).not.toBeInTheDocument()
    // Every route still renders, but the geometry handed to the GL layer is
    // actually thinned — far below the raw point count and near the budget.
    expect(renderedFeatureCount).toBe(largeHeatmap.segments.length)
    expect(renderedVertexCount).toBeGreaterThan(0)
    expect(renderedVertexCount).toBeLessThan(largeHeatmap.pointCount)
    expect(renderedVertexCount).toBeLessThanOrEqual(50_000)
  })

  it('keeps a route’s corner while trimming its collinear run when rendering', async () => {
    // A long straight run into a sharp turn north. Uniform every-Nth thinning
    // would risk dropping the turn; shape-preserving simplification collapses
    // the collinear run toward its endpoints yet keeps the corner, so the
    // rendered line still follows the road at zoom.
    const straightRun = Array.from({ length: 200 }, (_, index) => ({
      lat: 52.36,
      lng: 4.88 + index * 0.00005
    }))
    const corner = { lat: 52.38, lng: straightRun[straightRun.length - 1].lng }
    const cornerHeatmap = worldHeatmap({
      id: 'route-heatmap-corner',
      updatedAt: 7,
      segments: [{ points: [...straightRun, corner] }],
      pointCount: straightRun.length + 1
    })

    let renderedCoordinates: Array<[number, number]> = []
    const mapConstructor = createGlMapConstructor((id, source) => {
      // Two sources exist now; this is about the untiled geometry's shape.
      if (id !== 'route-heatmap') return
      const features =
        (
          source as {
            data?: {
              features?: { geometry: { coordinates: [number, number][] } }[]
            }
          }
        ).data?.features ?? []
      renderedCoordinates = features[0]?.geometry.coordinates ?? []
    })
    mockLoadMaplibreModule.mockResolvedValue({ Map: mapConstructor })

    render(
      <RouteHeatmapMap heatmap={cornerHeatmap} mapProvider={{ type: 'osm' }} />
    )
    await waitFor(() => expect(mapConstructor).toHaveBeenCalled())

    // The 200-point collinear run collapses toward its endpoints, so the line is
    // a handful of vertices rather than all 201.
    expect(renderedCoordinates.length).toBeGreaterThanOrEqual(2)
    expect(renderedCoordinates.length).toBeLessThan(10)
    // The corner vertex survives — the line keeps its turn.
    expect(
      renderedCoordinates.some(([, lat]) => Math.abs(lat - corner.lat) < 1e-6)
    ).toBe(true)
  })

  it('fits the full bounds (no zoom cap) for a single contiguous region', async () => {
    const { Map, fitBounds } = createFitBoundsCapturingModule()
    mockLoadMaplibreModule.mockResolvedValue({ Map })

    render(
      <RouteHeatmapMap heatmap={worldHeatmap()} mapProvider={{ type: 'osm' }} />
    )

    await waitFor(() => expect(fitBounds).toHaveBeenCalled())
    expect(fitBounds.mock.calls[0][0]).toEqual([
      [4.88, 52.36],
      [4.91, 52.39]
    ])
    // A single region keeps the natural fit — no focus zoom cap is applied.
    expect(fitBounds.mock.calls[0][1]).not.toHaveProperty('maxZoom')
    expect(fitBounds.mock.calls[0][1]).toMatchObject({
      padding: 56,
      duration: 0
    })
  })

  it('opens focused on the densest cluster for a disjoint multi-region cache', async () => {
    const { Map, fitBounds } = createFitBoundsCapturingModule()
    mockLoadMaplibreModule.mockResolvedValue({ Map })

    render(
      <RouteHeatmapMap
        heatmap={disjointWorldHeatmap()}
        mapProvider={{ type: 'osm' }}
      />
    )

    await waitFor(() => expect(fitBounds).toHaveBeenCalled())
    // The initial view tightens to the dense Singapore cluster (not the global
    // Europe→Singapore extent) and caps the zoom so it opens with pannable context.
    expect(fitBounds.mock.calls[0][0]).toEqual([
      [SINGAPORE_CLUSTER_BOUNDS.minLng, SINGAPORE_CLUSTER_BOUNDS.minLat],
      [SINGAPORE_CLUSTER_BOUNDS.maxLng, SINGAPORE_CLUSTER_BOUNDS.maxLat]
    ])
    expect(fitBounds.mock.calls[0][1]).toMatchObject({
      padding: 56,
      duration: 0,
      maxZoom: 12
    })
  })
})
