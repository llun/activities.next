/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, within } from '@testing-library/react'

import type { FitnessRouteHeatmapData } from '@/lib/client'
import { PickerRegion } from '@/lib/components/fitness/HeatmapRegionPicker'

import { RegionHeatmapDetail } from './RegionHeatmapDetail'

// The real route map mounts a GL map; stub it so the detail test stays focused
// on the page chrome (header, empty state, generation tasks).
vi.mock('@/lib/components/fitness/RouteHeatmapMap', () => ({
  RouteHeatmapMap: () => <div data-testid="route-map" />
}))

const worldRegion: PickerRegion = { id: 'world', type: 'world' }
const rectRegion: PickerRegion = {
  id: 'r1',
  type: 'rect',
  name: 'Veluwe loop',
  nw: { lat: 52.6, lng: 5.6 },
  se: { lat: 52, lng: 6.2 }
}

const TEST_NOW = 1_700_000_000_000

const completedHeatmap: FitnessRouteHeatmapData = {
  id: 'hm-1',
  region: '',
  periodType: 'all_time',
  periodKey: 'all',
  status: 'completed',
  bounds: { minLat: 52, maxLat: 52.6, minLng: 5.6, maxLng: 6.2 },
  segments: [
    {
      points: [
        { lat: 52, lng: 5.6 },
        { lat: 52.6, lng: 6.2 }
      ]
    }
  ],
  activityCount: 12,
  pointCount: 340,
  totalCount: 20,
  cursorOffset: 20,
  isPartial: false,
  error: null,
  createdAt: TEST_NOW - 60_000,
  updatedAt: TEST_NOW - 30_000
}

const allMenus = () => ({
  sport: {
    value: '',
    options: [
      { value: '', label: 'All sports' },
      { value: 'cycling', label: 'Cycling' }
    ],
    onChange: vi.fn()
  },
  year: {
    value: '',
    options: [
      { value: '', label: 'All time' },
      { value: '2026', label: '2026' }
    ],
    onChange: vi.fn()
  }
})

const defaultProps = {
  region: worldRegion,
  filters: allMenus(),
  heatmap: null as FitnessRouteHeatmapData | null,
  mapProvider: { type: 'osm' as const },
  embedOrigin: 'https://llun.test',
  share: {
    filtered: false,
    shareToken: null as string | null,
    unavailableReason: null as string | null
  },
  isSharing: false,
  onShare: vi.fn(),
  onUnshare: vi.fn(),
  currentTime: TEST_NOW,
  isLoading: false,
  busy: false,
  pollingStalled: false,
  progressPercent: null as number | null,
  isRetrying: false,
  isCancelling: false,
  generationQueued: false,
  error: null as string | null,
  onBack: vi.fn(),
  onGenerate: vi.fn(),
  onRetry: vi.fn(),
  onCancel: vi.fn()
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('RegionHeatmapDetail', () => {
  it('renders the world header and the empty state with a generate action', () => {
    const onGenerate = vi.fn()
    render(<RegionHeatmapDetail {...defaultProps} onGenerate={onGenerate} />)

    // h2 — the page-level PageHeader owns the h1.
    expect(
      screen.getByRole('heading', { level: 2, name: 'Whole world' })
    ).toBeInTheDocument()
    expect(screen.getByText('No heatmap yet')).toBeInTheDocument()
    expect(
      screen.getByText('No generation runs yet for this region.')
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Generate heatmap' }))
    expect(onGenerate).toHaveBeenCalledTimes(1)
  })

  it('renders a drawn area header with its coordinates', () => {
    render(<RegionHeatmapDetail {...defaultProps} region={rectRegion} />)

    expect(
      screen.getByRole('heading', { level: 2, name: 'Veluwe loop' })
    ).toBeInTheDocument()
    expect(screen.getByText(/TL .*N .*E/)).toBeInTheDocument()
  })

  it('renders the map, current-version line, and regenerate for a completed run', () => {
    render(<RegionHeatmapDetail {...defaultProps} heatmap={completedHeatmap} />)

    expect(screen.getByTestId('route-map')).toBeInTheDocument()
    expect(screen.getByText(/Current version/)).toBeInTheDocument()
    expect(screen.getByText(/12 activities · 340 points/)).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: /Regenerate/i })
    ).toBeInTheDocument()
    expect(screen.getByText('Completed')).toBeInTheDocument()
    expect(screen.getByText('1 run')).toBeInTheDocument()
  })

  it('renders currentTime-derived relative times (generated / started / took)', () => {
    render(
      <RegionHeatmapDetail
        {...defaultProps}
        currentTime={TEST_NOW}
        heatmap={{
          ...completedHeatmap,
          createdAt: TEST_NOW - 2 * 3_600_000,
          updatedAt: TEST_NOW - 3_600_000
        }}
      />
    )

    // generated = currentTime − updatedAt = 1h; started = currentTime − createdAt
    // = 2h; took = updatedAt − createdAt = 60m. All derive from currentTime, so a
    // component that called Date.now() internally would not produce these.
    expect(screen.getByText(/generated 1h ago/i)).toBeInTheDocument()
    expect(screen.getByText(/Started 2h ago · took 60m 0s/)).toBeInTheDocument()
  })

  it('surfaces the stalled state with a retry instead of a forever spinner', () => {
    const onRetry = vi.fn()
    render(
      <RegionHeatmapDetail
        {...defaultProps}
        heatmap={{
          ...completedHeatmap,
          status: 'generating',
          segments: [],
          bounds: null,
          pointCount: 0
        }}
        busy={false}
        pollingStalled
        onRetry={onRetry}
      />
    )

    // The stalled banner (a warning alert) carries its own Retry; the empty
    // "No heatmap yet" block is suppressed in favour of the banner.
    const banner = screen.getByRole('alert')
    expect(banner).toHaveTextContent(/taking longer than expected/i)
    expect(screen.queryByText('No heatmap yet')).not.toBeInTheDocument()

    fireEvent.click(within(banner).getByRole('button', { name: /Retry/i }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('treats a completed-but-empty run as a kept version, not "No heatmap yet"', () => {
    render(
      <RegionHeatmapDetail
        {...defaultProps}
        heatmap={{
          ...completedHeatmap,
          segments: [],
          bounds: null,
          pointCount: 0,
          activityCount: 0
        }}
      />
    )

    // The map area still renders (it shows its own "no route data" state), the
    // header offers Regenerate, and the task reads Completed — no contradiction.
    expect(screen.getByTestId('route-map')).toBeInTheDocument()
    expect(screen.queryByText('No heatmap yet')).not.toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: /Regenerate/i })
    ).toBeInTheDocument()
    expect(screen.getByText('Completed')).toBeInTheDocument()
  })

  it('shows a retry control for a failed run', () => {
    const onRetry = vi.fn()
    render(
      <RegionHeatmapDetail
        {...defaultProps}
        heatmap={{
          ...completedHeatmap,
          status: 'failed',
          error: 'Tile render timed out',
          segments: [],
          bounds: null,
          pointCount: 0
        }}
        onRetry={onRetry}
      />
    )

    expect(screen.getByText('Failed')).toBeInTheDocument()
    expect(screen.getByText('Tile render timed out')).toBeInTheDocument()
    // No completed map for a failed run.
    expect(screen.queryByTestId('route-map')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Retry/i }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('offers Cancel in the header and the task row while generating', () => {
    const onCancel = vi.fn()
    render(
      <RegionHeatmapDetail
        {...defaultProps}
        heatmap={{
          ...completedHeatmap,
          status: 'generating',
          segments: [],
          bounds: null,
          pointCount: 0
        }}
        busy
        onCancel={onCancel}
      />
    )

    const cancelButtons = screen.getAllByRole('button', { name: /Cancel/i })
    expect(cancelButtons).toHaveLength(2)
    fireEvent.click(cancelButtons[0])
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('disables the regenerate control while a trigger is enqueuing', () => {
    render(
      <RegionHeatmapDetail
        {...defaultProps}
        heatmap={completedHeatmap}
        isRetrying
      />
    )
    // Guards against double-clicks firing duplicate generation jobs.
    const button = screen.getByRole('button', { name: /Enqueuing/i })
    expect(button).toBeDisabled()
  })

  it('renders a neutral Canceled state with a retry', () => {
    const onRetry = vi.fn()
    render(
      <RegionHeatmapDetail
        {...defaultProps}
        heatmap={{
          ...completedHeatmap,
          status: 'cancelled',
          segments: [],
          bounds: null,
          pointCount: 0
        }}
        onRetry={onRetry}
      />
    )

    expect(screen.getByText('Canceled')).toBeInTheDocument()
    // No completed map for a cancelled run.
    expect(screen.queryByTestId('route-map')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Retry/i }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('shows generation progress while building', () => {
    render(
      <RegionHeatmapDetail
        {...defaultProps}
        heatmap={{
          ...completedHeatmap,
          status: 'generating',
          segments: [],
          bounds: null,
          pointCount: 0
        }}
        busy
        progressPercent={45}
      />
    )

    // The building empty state announces to screen readers (role="status").
    expect(screen.getByRole('status')).toHaveTextContent(
      'Building your heatmap…'
    )
    expect(screen.getByText('Generating… 45%')).toBeInTheDocument()
    expect(screen.getByRole('progressbar')).toHaveAttribute(
      'aria-valuenow',
      '45'
    )
  })

  it('opens the share panel and offers Create public link when unshared', () => {
    const onShare = vi.fn()
    render(
      <RegionHeatmapDetail
        {...defaultProps}
        heatmap={completedHeatmap}
        onShare={onShare}
      />
    )

    // Collapsed by default to a single button.
    const trigger = screen.getByRole('button', { name: /Share & embed/i })
    expect(trigger).toBeInTheDocument()
    // No share tabs until the panel is opened.
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument()

    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('button', { name: /Create public link/i }))
    expect(onShare).toHaveBeenCalledTimes(1)
  })

  it('shows the embed snippet and a stop-sharing action once shared', () => {
    const onUnshare = vi.fn()
    render(
      <RegionHeatmapDetail
        {...defaultProps}
        heatmap={completedHeatmap}
        share={{
          filtered: false,
          shareToken: 'tok123',
          unavailableReason: null
        }}
        onUnshare={onUnshare}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: /Share & embed/i }))

    const snippets = screen
      .getAllByRole('textbox')
      .map((node) => (node as HTMLTextAreaElement).value)
    expect(
      snippets.some((value) =>
        value.includes('https://llun.test/embed/heatmap/tok123"')
      )
    ).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: /Stop sharing/i }))
    expect(onUnshare).toHaveBeenCalledTimes(1)
  })

  it('invokes onBack from the breadcrumb', () => {
    const onBack = vi.fn()
    render(<RegionHeatmapDetail {...defaultProps} onBack={onBack} />)
    fireEvent.click(screen.getByRole('button', { name: /All regions/i }))
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it('surfaces a generation error', () => {
    render(<RegionHeatmapDetail {...defaultProps} error="queue unavailable" />)
    expect(screen.getByRole('alert')).toHaveTextContent('queue unavailable')
  })

  it('announces one "Loading heatmap" status while the first read is in flight', () => {
    render(<RegionHeatmapDetail {...defaultProps} isLoading />)

    expect(screen.getAllByRole('status')).toHaveLength(1)
    expect(screen.getByRole('status')).toHaveTextContent('Loading heatmap')
    expect(screen.queryByText(/Loading heatmap…/)).not.toBeInTheDocument()
    expect(screen.queryByText('No heatmap yet')).not.toBeInTheDocument()
  })

  it('shows a partial route cache as a warning, not an error', () => {
    render(
      <RegionHeatmapDetail
        {...defaultProps}
        heatmap={{ ...completedHeatmap, isPartial: true }}
      />
    )

    const warning = screen.getByText(/Partial route cache capped at 1M files/)
    expect(warning.closest('[data-slot="alert"]')).toHaveAttribute(
      'data-tone',
      'warning'
    )
    // A standing note at load: it is not announced assertively.
    expect(warning.closest('[data-slot="alert"]')).not.toHaveAttribute(
      'role',
      'alert'
    )
  })

  it('keeps the whole-world title read-only even when onRename is provided', () => {
    render(
      <RegionHeatmapDetail
        {...defaultProps}
        region={worldRegion}
        onRename={vi.fn()}
      />
    )
    expect(
      screen.getByRole('heading', { level: 2, name: 'Whole world' })
    ).toBeInTheDocument()
    // The world region is never named, so there is no inline edit affordance.
    expect(
      screen.queryByRole('button', { name: 'Whole world' })
    ).not.toBeInTheDocument()
  })

  it('renders a static drawn-area title when onRename is omitted', () => {
    render(<RegionHeatmapDetail {...defaultProps} region={rectRegion} />)
    expect(
      screen.getByRole('heading', { level: 2, name: 'Veluwe loop' })
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /Veluwe loop/i })
    ).not.toBeInTheDocument()
  })

  it('exposes the editable drawn-area title as a level-2 heading', () => {
    render(
      <RegionHeatmapDetail
        {...defaultProps}
        region={rectRegion}
        onRename={vi.fn()}
      />
    )
    // Valid heading markup: the editable title (an <h2> wrapping the edit
    // button) stays in the document outline.
    expect(
      screen.getByRole('heading', { level: 2, name: 'Veluwe loop' })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: /Veluwe loop/i })
    ).toBeInTheDocument()
  })

  it('commits an inline rename on Enter', () => {
    const onRename = vi.fn()
    render(
      <RegionHeatmapDetail
        {...defaultProps}
        region={rectRegion}
        onRename={onRename}
      />
    )

    // The drawn-area title is an edit button; clicking it opens the field.
    fireEvent.click(screen.getByRole('button', { name: /Veluwe loop/i }))
    const input = screen.getByRole('textbox', { name: 'Region name' })
    fireEvent.change(input, { target: { value: 'Renamed loop' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onRename).toHaveBeenCalledTimes(1)
    expect(onRename).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'r1' }),
      'Renamed loop'
    )
  })

  it('commits an inline rename on blur', () => {
    const onRename = vi.fn()
    render(
      <RegionHeatmapDetail
        {...defaultProps}
        region={rectRegion}
        onRename={onRename}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Veluwe loop/i }))
    const input = screen.getByRole('textbox', { name: 'Region name' })
    fireEvent.change(input, { target: { value: 'Coastal ride' } })
    fireEvent.blur(input)

    expect(onRename).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'r1' }),
      'Coastal ride'
    )
  })

  it('cancels an inline rename on Escape without saving', () => {
    const onRename = vi.fn()
    render(
      <RegionHeatmapDetail
        {...defaultProps}
        region={rectRegion}
        onRename={onRename}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Veluwe loop/i }))
    const input = screen.getByRole('textbox', { name: 'Region name' })
    fireEvent.change(input, { target: { value: 'Discarded' } })
    fireEvent.keyDown(input, { key: 'Escape' })

    expect(onRename).not.toHaveBeenCalled()
    // The original title returns (as the edit button) once editing is cancelled.
    expect(
      screen.getByRole('button', { name: /Veluwe loop/i })
    ).toBeInTheDocument()
  })

  it('does not save an unchanged inline rename', () => {
    const onRename = vi.fn()
    render(
      <RegionHeatmapDetail
        {...defaultProps}
        region={rectRegion}
        onRename={onRename}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Veluwe loop/i }))
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Region name' }), {
      key: 'Enter'
    })
    expect(onRename).not.toHaveBeenCalled()
  })

  it('ignores Enter while an IME composition is active', () => {
    const onRename = vi.fn()
    render(
      <RegionHeatmapDetail
        {...defaultProps}
        region={rectRegion}
        onRename={onRename}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Veluwe loop/i }))
    const input = screen.getByRole('textbox', { name: 'Region name' })
    fireEvent.change(input, { target: { value: 'あ' } })
    // Enter during composition confirms the IME candidate; it must not commit or
    // close the editor.
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })

    expect(onRename).not.toHaveBeenCalled()
    expect(
      screen.getByRole('textbox', { name: 'Region name' })
    ).toBeInTheDocument()
  })

  it('clears the name when an empty (whitespace-only) value is committed', () => {
    const onRename = vi.fn()
    render(
      <RegionHeatmapDetail
        {...defaultProps}
        region={rectRegion}
        onRename={onRename}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Veluwe loop/i }))
    const input = screen.getByRole('textbox', { name: 'Region name' })
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    // An emptied field reverts to the default placeholder by saving an empty
    // name (which the view persists as a cleared label).
    expect(onRename).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'r1' }),
      ''
    )
  })

  it('renders an editable "Map area" placeholder for a nameless drawn area', () => {
    const onRename = vi.fn()
    render(
      <RegionHeatmapDetail
        {...defaultProps}
        region={{
          id: 'r2',
          type: 'rect',
          nw: { lat: 52, lng: 5 },
          se: { lat: 51, lng: 6 }
        }}
        onRename={onRename}
      />
    )
    // The placeholder title is itself the edit affordance (a button, not a
    // static heading), so a nameless area can be named from its page.
    fireEvent.click(screen.getByRole('button', { name: /Map area/i }))
    const input = screen.getByRole('textbox', { name: 'Region name' })
    fireEvent.change(input, { target: { value: 'Named now' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onRename).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'r2' }),
      'Named now'
    )
  })

  it('shows the "Map area" placeholder once the name is cleared', () => {
    const { rerender } = render(
      <RegionHeatmapDetail
        {...defaultProps}
        region={rectRegion}
        onRename={vi.fn()}
      />
    )
    expect(
      screen.getByRole('button', { name: /Veluwe loop/i })
    ).toBeInTheDocument()
    // The parent cleared the name (e.g. after an empty commit); the heading
    // reverts to the editable placeholder within the session.
    rerender(
      <RegionHeatmapDetail
        {...defaultProps}
        region={{ ...rectRegion, name: undefined }}
        onRename={vi.fn()}
      />
    )
    expect(
      screen.getByRole('button', { name: /Map area/i })
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /Veluwe loop/i })
    ).not.toBeInTheDocument()
  })

  it('reflects an externally-updated name when the editor reopens', () => {
    const { rerender } = render(
      <RegionHeatmapDetail
        {...defaultProps}
        region={rectRegion}
        onRename={vi.fn()}
      />
    )
    // The parent persisted a new name (the region list updated) while the field
    // was idle; reopening the editor must start from the latest value.
    rerender(
      <RegionHeatmapDetail
        {...defaultProps}
        region={{ ...rectRegion, name: 'Renamed loop' }}
        onRename={vi.fn()}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Renamed loop/i }))
    expect(
      (
        screen.getByRole('textbox', {
          name: 'Region name'
        }) as HTMLInputElement
      ).value
    ).toBe('Renamed loop')
  })

  describe('Sport and Year menus', () => {
    it('lists only the options it is given and reports a pick', () => {
      const filters = allMenus()
      render(<RegionHeatmapDetail {...defaultProps} filters={filters} />)

      const sport = screen.getByRole('combobox', { name: 'Sport' })
      expect(
        within(sport)
          .getAllByRole('option')
          .map((option) => option.textContent)
      ).toEqual(['All sports', 'Cycling'])
      const year = screen.getByRole('combobox', { name: 'Year' })
      expect(
        within(year)
          .getAllByRole('option')
          .map((option) => option.textContent)
      ).toEqual(['All time', '2026'])

      fireEvent.change(sport, { target: { value: 'cycling' } })
      expect(filters.sport.onChange).toHaveBeenCalledWith('cycling')
      fireEvent.change(year, { target: { value: '2026' } })
      expect(filters.year.onChange).toHaveBeenCalledWith('2026')
    })
  })

  describe('tile build state', () => {
    it('shows how far the sharper map has come under the map', () => {
      render(
        <RegionHeatmapDetail
          {...defaultProps}
          heatmap={{
            ...completedHeatmap,
            tileBuild: { status: 'generating', scannedCount: 3, totalCount: 4 }
          }}
        />
      )
      expect(screen.getByText('Sharpening map… 75%')).toBeInTheDocument()
      // Only the start is announced, so each poll's percent is not read out.
      expect(screen.getByRole('status')).toHaveTextContent(/^Sharpening map$/)
      expect(
        screen.queryByText("Couldn't sharpen this map")
      ).not.toBeInTheDocument()
    })

    it('says nothing about tiles once they are built', () => {
      render(
        <RegionHeatmapDetail
          {...defaultProps}
          heatmap={{
            ...completedHeatmap,
            tileBuild: { status: 'completed', scannedCount: 4, totalCount: 4 }
          }}
        />
      )
      expect(screen.queryByText(/Sharpening map/)).not.toBeInTheDocument()
      expect(
        screen.queryByText("Couldn't sharpen this map")
      ).not.toBeInTheDocument()
    })

    it('offers a retry when the tiles failed to build', () => {
      const onGenerate = vi.fn()
      render(
        <RegionHeatmapDetail
          {...defaultProps}
          onGenerate={onGenerate}
          heatmap={{
            ...completedHeatmap,
            tileBuild: { status: 'failed', scannedCount: 1, totalCount: 4 }
          }}
        />
      )
      const alert = screen
        .getByText("Couldn't sharpen this map")
        .closest('[data-slot="alert"]') as HTMLElement
      // Opened already failed: a standing state, not read out as news.
      expect(alert).not.toHaveAttribute('role')
      fireEvent.click(within(alert).getByRole('button', { name: /Retry/i }))
      expect(onGenerate).toHaveBeenCalledTimes(1)
    })
  })

  it('reads out a sharpen failure that happens during the visit', () => {
    const { rerender } = render(
      <RegionHeatmapDetail
        {...defaultProps}
        heatmap={{
          ...completedHeatmap,
          tileBuild: { status: 'generating', scannedCount: 1, totalCount: 4 }
        }}
      />
    )
    rerender(
      <RegionHeatmapDetail
        {...defaultProps}
        heatmap={{
          ...completedHeatmap,
          tileBuild: { status: 'failed', scannedCount: 1, totalCount: 4 }
        }}
      />
    )
    expect(
      screen
        .getByText("Couldn't sharpen this map")
        .closest('[data-slot="alert"]')
    ).toHaveAttribute('role', 'alert')
  })

  it('starts over for the next map, so a failed one opened after a build is not read out', () => {
    const failed = {
      ...completedHeatmap,
      tileBuild: {
        status: 'failed' as const,
        scannedCount: 1,
        totalCount: 4
      }
    }
    const { rerender } = render(
      <RegionHeatmapDetail {...defaultProps} heatmap={completedHeatmap} busy />
    )
    rerender(<RegionHeatmapDetail {...defaultProps} heatmap={null} />)
    rerender(<RegionHeatmapDetail {...defaultProps} heatmap={failed} />)
    expect(
      screen
        .getByText("Couldn't sharpen this map")
        .closest('[data-slot="alert"]')
    ).not.toHaveAttribute('role')
  })

  it('hides an old failure while its retry runs, and reads out only a new one', () => {
    const failed = {
      ...completedHeatmap,
      tileBuild: {
        status: 'failed' as const,
        scannedCount: 1,
        totalCount: 4
      }
    }
    const { rerender } = render(
      <RegionHeatmapDetail {...defaultProps} heatmap={failed} />
    )
    rerender(<RegionHeatmapDetail {...defaultProps} heatmap={failed} busy />)
    expect(
      screen.queryByText("Couldn't sharpen this map")
    ).not.toBeInTheDocument()
    // The queued retry shows as sharpening, without a percent yet.
    expect(screen.getByText('Sharpening map…')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(/^Sharpening map$/)
    // Cancelled while queued: the same old failure is not news.
    rerender(<RegionHeatmapDetail {...defaultProps} heatmap={failed} />)
    expect(
      screen
        .getByText("Couldn't sharpen this map")
        .closest('[data-slot="alert"]')
    ).not.toHaveAttribute('role')

    // Retried again, and the run fails anew.
    rerender(<RegionHeatmapDetail {...defaultProps} heatmap={failed} busy />)
    rerender(
      <RegionHeatmapDetail
        {...defaultProps}
        heatmap={{ ...failed, updatedAt: failed.updatedAt + 1000 }}
      />
    )
    expect(
      screen
        .getByText("Couldn't sharpen this map")
        .closest('[data-slot="alert"]')
    ).toHaveAttribute('role', 'alert')
  })

  it('does not read out an old failure again when its retry stalls', () => {
    const failed = {
      ...completedHeatmap,
      tileBuild: {
        status: 'failed' as const,
        scannedCount: 1,
        totalCount: 4
      }
    }
    const { rerender } = render(
      <RegionHeatmapDetail {...defaultProps} heatmap={failed} busy />
    )
    rerender(
      <RegionHeatmapDetail {...defaultProps} heatmap={failed} pollingStalled />
    )
    expect(
      screen
        .getByText("Couldn't sharpen this map")
        .closest('[data-slot="alert"]')
    ).not.toHaveAttribute('role')
  })

  it('drops the sharpening line once polling stalls', () => {
    render(
      <RegionHeatmapDetail
        {...defaultProps}
        pollingStalled
        heatmap={{
          ...completedHeatmap,
          tileBuild: { status: 'generating', scannedCount: 1, totalCount: 4 }
        }}
      />
    )
    expect(screen.queryByText(/Sharpening map…/)).not.toBeInTheDocument()
    expect(screen.queryByText(/^Sharpening map$/)).not.toBeInTheDocument()
    expect(
      screen.getByText('This route cache is taking longer than expected.')
    ).toBeInTheDocument()
  })

  describe('sharing while filtered', () => {
    it('says the full map is shared and leaves out the preview', () => {
      render(
        <RegionHeatmapDetail
          {...defaultProps}
          heatmap={completedHeatmap}
          share={{
            filtered: true,
            shareToken: 'tok123',
            unavailableReason: null
          }}
        />
      )
      fireEvent.click(screen.getByRole('button', { name: /Share & embed/i }))
      expect(
        screen.getByText(/Sharing uses All sports · All time/)
      ).toBeInTheDocument()
      // The embed tab keeps its snippet, of the full map's token.
      expect(
        screen
          .getAllByRole('textbox')
          .some((node) =>
            (node as HTMLTextAreaElement).value.includes(
              'https://llun.test/embed/heatmap/tok123"'
            )
          )
      ).toBe(true)
    })

    it('disables the public link until the full map is generated', () => {
      const onShare = vi.fn()
      render(
        <RegionHeatmapDetail
          {...defaultProps}
          onShare={onShare}
          heatmap={completedHeatmap}
          share={{
            filtered: true,
            shareToken: null,
            unavailableReason:
              'Generate the All sports · All time map to share.'
          }}
        />
      )
      fireEvent.click(screen.getByRole('button', { name: /Share & embed/i }))
      expect(
        screen.getByText('Generate the All sports · All time map to share.')
      ).toBeInTheDocument()
      const create = screen.getByRole('button', {
        name: /Create public link/i
      })
      expect(create).toBeDisabled()
      fireEvent.click(create)
      expect(onShare).not.toHaveBeenCalled()
    })
  })
})
