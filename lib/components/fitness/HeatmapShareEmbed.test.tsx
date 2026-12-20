/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'

import type { FitnessRouteHeatmapData } from '@/lib/client'
import type { PublicMapProvider } from '@/lib/utils/mapProvider'

import { HeatmapShareEmbed } from './HeatmapShareEmbed'

// The live preview mounts a GL map; stub it so these tests stay focused on the
// panel chrome (tabs, sizes, snippets).
vi.mock('@/lib/components/fitness/RouteHeatmapMap', () => ({
  RouteHeatmapMap: () => <div data-testid="route-map" />
}))

const heatmap: FitnessRouteHeatmapData = {
  id: 'hm-1',
  region: '',
  periodType: 'all_time',
  periodKey: 'all',
  status: 'completed',
  bounds: { minLat: 52, maxLat: 52.6, minLng: 5.6, maxLng: 6.2 },
  segments: [{ points: [{ lat: 52, lng: 5.6 }] }],
  activityCount: 12,
  pointCount: 340,
  totalCount: 20,
  cursorOffset: 20,
  isPartial: false,
  error: null,
  createdAt: 1,
  updatedAt: 2
}

const defaultProps = {
  shareToken: undefined as string | null | undefined,
  embedOrigin: 'https://llun.test',
  regionLabel: undefined as string | undefined,
  isWorld: true,
  heatmap,
  mapProvider: { type: 'osm' } as PublicMapProvider,
  isSharing: false,
  onShare: vi.fn(),
  onUnshare: vi.fn()
}

const textboxValues = (): string[] =>
  screen
    .getAllByRole('textbox')
    .map((node) => (node as HTMLInputElement | HTMLTextAreaElement).value)

beforeEach(() => {
  vi.clearAllMocks()
})

describe('HeatmapShareEmbed', () => {
  it('renders collapsed to a single Share & embed button by default', () => {
    render(<HeatmapShareEmbed {...defaultProps} />)
    const trigger = screen.getByRole('button', { name: /Share & embed/i })
    expect(trigger).toBeInTheDocument()
    // No tabs or snippets until the panel is opened.
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
  })

  it('offers Create public link when opened on an unshared heatmap', () => {
    const onShare = vi.fn()
    render(<HeatmapShareEmbed {...defaultProps} onShare={onShare} />)

    fireEvent.click(screen.getByRole('button', { name: /Share & embed/i }))
    // Still no copyable snippets while unshared.
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Create public link/i }))
    expect(onShare).toHaveBeenCalledTimes(1)
  })

  it('shows the three share tabs and a stop-sharing action once shared', () => {
    const onUnshare = vi.fn()
    render(
      <HeatmapShareEmbed
        {...defaultProps}
        shareToken="tok123"
        defaultOpen
        onUnshare={onUnshare}
      />
    )

    expect(screen.getByRole('tab', { name: /Embed/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /Image/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /Link/i })).toBeInTheDocument()

    // The active tab is wired to its panel for screen readers.
    const panel = screen.getByRole('tabpanel')
    expect(panel).toHaveAttribute('aria-labelledby', 'share-tab-embed')
    expect(screen.getByRole('tab', { name: /Embed/i })).toHaveAttribute(
      'aria-controls',
      'share-panel-embed'
    )

    // Default (Embed) tab shows the iframe snippet pointing at the embed route.
    expect(
      textboxValues().some((value) =>
        value.includes('https://llun.test/embed/heatmap/tok123"')
      )
    ).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: /Stop sharing/i }))
    expect(onUnshare).toHaveBeenCalledTimes(1)
  })

  it('previews the shared map live beside the embed snippet', () => {
    render(
      <HeatmapShareEmbed {...defaultProps} shareToken="tok123" defaultOpen />
    )
    expect(screen.getByTestId('route-map')).toBeInTheDocument()
    expect(screen.queryByText(/Filters aren/)).not.toBeInTheDocument()
    expect(
      screen.getByText(
        'A live, pannable map — it stays in sync with the latest generated version.'
      )
    ).toBeInTheDocument()
  })

  it('says filters are not shared and leaves out the preview while filtered', () => {
    render(
      <HeatmapShareEmbed
        {...defaultProps}
        shareToken="tok123"
        filtered
        defaultOpen
      />
    )
    expect(
      screen.getByText(
        'Sharing uses All sports · All time. Filters aren’t shared.'
      )
    ).toBeInTheDocument()
    // The map on screen is the filtered one, not the map the link shows.
    expect(screen.queryByTestId('route-map')).not.toBeInTheDocument()
    expect(
      screen.getByText(/A live, pannable map of All sports · All time/)
    ).toBeInTheDocument()
    expect(
      textboxValues().some((value) =>
        value.includes('https://llun.test/embed/heatmap/tok123"')
      )
    ).toBe(true)
  })

  it('disables Create public link with the reason when the full map is not ready', () => {
    const onShare = vi.fn()
    render(
      <HeatmapShareEmbed
        {...defaultProps}
        filtered
        unavailableReason="Generate the All sports · All time map to share."
        onShare={onShare}
        defaultOpen
      />
    )
    const create = screen.getByRole('button', { name: /Create public link/i })
    expect(create).toBeDisabled()
    expect(create).toHaveAccessibleDescription(
      'Generate the All sports · All time map to share.'
    )
    fireEvent.click(create)
    expect(onShare).not.toHaveBeenCalled()
  })

  it('switches to the image snippet on the Image tab', () => {
    render(
      <HeatmapShareEmbed {...defaultProps} shareToken="tok123" defaultOpen />
    )

    fireEvent.click(screen.getByRole('tab', { name: /Image/i }))
    // The `&` between query params is entity-escaped inside the HTML attribute.
    expect(
      textboxValues().some((value) =>
        value.includes('/embed/heatmap/tok123/image?w=600&amp;h=420')
      )
    ).toBe(true)
  })

  it('points the Link tab at the public /u/heatmaps page', () => {
    render(
      <HeatmapShareEmbed {...defaultProps} shareToken="tok123" defaultOpen />
    )

    fireEvent.click(screen.getByRole('tab', { name: /Link/i }))
    expect(
      textboxValues().some(
        (value) => value === 'https://llun.test/u/heatmaps/tok123'
      )
    ).toBe(true)
    expect(
      screen.getByRole('link', { name: /Open the public page/i })
    ).toHaveAttribute('href', 'https://llun.test/u/heatmaps/tok123')
  })

  it('updates snippet dimensions when a different size is chosen', () => {
    render(
      <HeatmapShareEmbed {...defaultProps} shareToken="tok123" defaultOpen />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Large' }))
    expect(
      textboxValues().some(
        (value) =>
          value.includes('width="800"') && value.includes('height="560"')
      )
    ).toBe(true)
  })

  it('escapes a quote in the origin so the copyable snippet stays well-formed', () => {
    render(
      <HeatmapShareEmbed
        {...defaultProps}
        embedOrigin={'https://llun.test"x'}
        shareToken="tok123"
        defaultOpen
      />
    )
    expect(
      textboxValues().some((value) =>
        value.includes('src="https://llun.test&quot;x/embed/heatmap/tok123"')
      )
    ).toBe(true)
  })

  it('labels and HTML-escapes the region name in snippets', () => {
    render(
      <HeatmapShareEmbed
        {...defaultProps}
        isWorld={false}
        regionLabel={'Tom & "Jerry" <loop>'}
        shareToken="tok123"
        defaultOpen
      />
    )

    const values = textboxValues()
    expect(
      values.some((value) =>
        value.includes(
          'title="Route heatmap — Tom &amp; &quot;Jerry&quot; &lt;loop&gt;"'
        )
      )
    ).toBe(true)
  })

  describe('copy fields', () => {
    it('grow the snippet box to its whole text, and re-fit when the text changes', () => {
      // A browser without `field-sizing: content` (Safari, Firefox): the shared
      // hook measures. jsdom reports the property as supported, so say it is not.
      vi.stubGlobal('CSS', { supports: () => false })
      // jsdom lays nothing out, so give the textarea a measured height: 4 wrapped
      // lines of 17.875px plus 12px padding.
      const scrollHeight = vi
        .spyOn(HTMLTextAreaElement.prototype, 'scrollHeight', 'get')
        .mockReturnValue(83.5)
      try {
        const { rerender } = render(
          <HeatmapShareEmbed
            {...defaultProps}
            shareToken="tok123"
            defaultOpen
          />
        )

        const snippet = screen.getByRole('textbox', {
          name: 'Copy embed code'
        }) as HTMLTextAreaElement
        // Not capped at `rows`: it follows the content.
        expect(snippet.style.height).toBe('83.5px')

        // The embed hands the hook the snippet text, so a new token re-fits.
        scrollHeight.mockReturnValue(100)
        rerender(
          <HeatmapShareEmbed
            {...defaultProps}
            shareToken="tok-with-a-much-longer-value"
            defaultOpen
          />
        )
        expect(snippet.style.height).toBe('100px')
      } finally {
        scrollHeight.mockRestore()
        vi.unstubAllGlobals()
      }
    })

    it('keep the iframe title attribute while showing the whole snippet', () => {
      render(
        <HeatmapShareEmbed {...defaultProps} shareToken="tok123" defaultOpen />
      )

      // An iframe needs a title for assistive tech; the fix for the clipped last
      // line is a taller box, not dropping the line.
      expect(
        textboxValues().some((value) =>
          value.includes('title="Route heatmap — Whole world"></iframe>')
        )
      ).toBe(true)
    })
  })
})
