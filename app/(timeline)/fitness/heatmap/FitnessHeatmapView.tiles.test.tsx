/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import {
  getFitnessRouteHeatmap,
  getFitnessRouteHeatmapRegionNames,
  getFitnessRouteHeatmapTiles,
  getFitnessRouteHeatmaps,
  triggerFitnessRouteHeatmap
} from '@/lib/client'
import type {
  FitnessRouteHeatmapData,
  FitnessRouteHeatmapTileRequest
} from '@/lib/client'

import { FitnessHeatmapView } from './FitnessHeatmapView'

// The map is replaced by a probe that keeps the tile loader it was handed, so
// the test can ask it for tiles the way the map would.
const captured: {
  fetchTiles?: (request: FitnessRouteHeatmapTileRequest) => Promise<unknown>
} = {}
vi.mock('@/lib/components/fitness/RouteHeatmapMap', () => ({
  RouteHeatmapMap: (props: {
    fetchTiles?: (request: FitnessRouteHeatmapTileRequest) => Promise<unknown>
  }) => {
    captured.fetchTiles = props.fetchTiles
    return <div data-testid="route-map" />
  }
}))

vi.mock('@/lib/components/fitness/RegionMap', () => ({
  RegionMap: () => null
}))

vi.mock('@/lib/client', () => ({
  cancelFitnessRouteHeatmap: vi.fn(),
  deleteFitnessRouteHeatmap: vi.fn(),
  getFitnessRouteHeatmap: vi.fn(),
  getFitnessRouteHeatmapRegionNames: vi.fn(),
  getFitnessRouteHeatmapTiles: vi.fn(),
  getFitnessRouteHeatmaps: vi.fn(),
  setFitnessRouteHeatmapRegionName: vi.fn(),
  shareFitnessRouteHeatmap: vi.fn(),
  triggerFitnessRouteHeatmap: vi.fn(),
  unshareFitnessRouteHeatmap: vi.fn()
}))

const mockGetFitnessRouteHeatmap = vi.mocked(getFitnessRouteHeatmap)
const mockGetFitnessRouteHeatmaps = vi.mocked(getFitnessRouteHeatmaps)
const mockGetFitnessRouteHeatmapRegionNames = vi.mocked(
  getFitnessRouteHeatmapRegionNames
)
const mockGetFitnessRouteHeatmapTiles = vi.mocked(getFitnessRouteHeatmapTiles)
const mockTriggerFitnessRouteHeatmap = vi.mocked(triggerFitnessRouteHeatmap)

const ACTOR = 'https://llun.test/users/llun'

const row = (
  overrides: Partial<FitnessRouteHeatmapData>
): FitnessRouteHeatmapData => ({
  id: 'hm',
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
  activityCount: 1,
  pointCount: 2,
  totalCount: 1,
  cursorOffset: 0,
  isPartial: false,
  error: null,
  tileBuild: { status: 'completed', scannedCount: 1, totalCount: 1 },
  createdAt: 1,
  updatedAt: 2,
  ...overrides
})

describe('FitnessHeatmapView tile loader', () => {
  beforeEach(() => {
    // The view keeps its filters here, and jsdom keeps it between tests.
    window.history.replaceState(null, '', '/fitness')
    vi.clearAllMocks()
    captured.fetchTiles = undefined
    mockGetFitnessRouteHeatmaps.mockResolvedValue([])
    mockGetFitnessRouteHeatmapRegionNames.mockResolvedValue([])
    mockGetFitnessRouteHeatmapTiles.mockResolvedValue({ version: 0, tiles: {} })
    mockTriggerFitnessRouteHeatmap.mockResolvedValue(true)
    mockGetFitnessRouteHeatmap.mockImplementation(
      async ({ activityType, periodType, periodKey }) =>
        row({
          id: `hm-${activityType ?? 'all'}-${periodKey}`,
          activityType,
          periodType,
          periodKey
        })
    )
  })

  afterEach(() => {
    cleanup()
  })

  it('asks for the tiles of the map on screen, sport and year included', async () => {
    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={{
          sports: [{ activityType: 'cycling', years: [2026] }],
          years: [2026]
        }}
      />
    )
    fireEvent.click(
      await screen.findByRole('button', { name: /Open Whole world heatmap/i })
    )
    await screen.findByTestId('route-map')

    fireEvent.change(screen.getByRole('combobox', { name: 'Sport' }), {
      target: { value: 'cycling' }
    })
    fireEvent.change(screen.getByRole('combobox', { name: 'Year' }), {
      target: { value: '2026' }
    })
    await screen.findByTestId('route-map')
    await vi.waitFor(() => {
      expect(mockGetFitnessRouteHeatmap).toHaveBeenLastCalledWith(
        expect.objectContaining({ activityType: 'cycling', periodKey: '2026' })
      )
    })
    await screen.findByTestId('route-map')

    await captured.fetchTiles?.({ z: 4, tiles: [{ x: 1, y: 2 }], version: 3 })
    expect(mockGetFitnessRouteHeatmapTiles).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: ACTOR,
        region: '',
        activityType: 'cycling',
        periodType: 'yearly',
        periodKey: '2026',
        z: 4,
        version: 3
      })
    )
  })

  it("never asks for the picked sport's tiles before its row arrives", async () => {
    // The picked sport's row never arrives. The loader the map last held
    // must still ask for the scope of the row it drew, not the menus'.
    mockGetFitnessRouteHeatmap.mockImplementation(
      async ({ activityType, periodType, periodKey }) =>
        activityType
          ? new Promise<never>(() => {})
          : row({ id: 'hm-all', activityType, periodType, periodKey })
    )
    render(
      <FitnessHeatmapView
        actorId={ACTOR}
        mapProvider={{ type: 'osm' }}
        embedOrigin="https://test.example"
        filterOptions={{
          sports: [{ activityType: 'cycling', years: [2026] }],
          years: [2026]
        }}
      />
    )
    fireEvent.click(
      await screen.findByRole('button', { name: /Open Whole world heatmap/i })
    )
    await screen.findByTestId('route-map')

    fireEvent.change(screen.getByRole('combobox', { name: 'Sport' }), {
      target: { value: 'cycling' }
    })

    await captured.fetchTiles?.({ z: 4, tiles: [{ x: 1, y: 2 }], version: 3 })
    expect(mockGetFitnessRouteHeatmapTiles).toHaveBeenCalledWith(
      expect.objectContaining({
        activityType: undefined,
        periodType: 'all_time',
        periodKey: 'all'
      })
    )
    expect(mockGetFitnessRouteHeatmapTiles).not.toHaveBeenCalledWith(
      expect.objectContaining({ activityType: 'cycling' })
    )
  })
})
