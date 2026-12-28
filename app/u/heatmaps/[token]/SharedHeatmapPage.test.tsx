/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen, within } from '@testing-library/react'

import { SharedHeatmapPage, SharedHeatmapPageProps } from './SharedHeatmapPage'
import { SharedHeatmapView } from './sharedHeatmapView'

// The route map mounts a GL map; stub it so the test stays focused on chrome.
vi.mock('@/lib/components/fitness/RouteHeatmapMap', () => ({
  RouteHeatmapMap: () => <div data-testid="route-map" />
}))

const baseView: SharedHeatmapView = {
  title: 'Veluwe',
  isWorld: false,
  bboxLabel: 'TL 52.60°N 5.60°E → BR 52.00°N 6.20°E',
  owner: { name: 'Alice Rider', handle: '@alice@llun.test', initials: 'AR' },
  generatedLabel: '24 Jun 2026',
  publicUrl: 'https://llun.test/u/heatmaps/tok123',
  heatmap: {
    id: 'hm-1',
    periodType: 'all_time',
    periodKey: 'all',
    region: 'rect:52.60,5.60,52.00,6.20',
    status: 'completed',
    bounds: null,
    segments: [],
    activityCount: 0,
    pointCount: 0,
    totalCount: 0,
    cursorOffset: 0,
    isPartial: false,
    createdAt: 1,
    updatedAt: 2
  }
}

const defaultProps: SharedHeatmapPageProps = {
  view: baseView,
  mapProvider: { type: 'osm' },
  signupOpen: true,
  signinUrl: '/auth/signin',
  signupUrl: '/auth/signup',
  domainName: null,
  logoSrc: 'https://llun.test/logo-nav.png',
  token: 'tok123'
}

describe('SharedHeatmapPage', () => {
  it('renders the heatmap title, owner, date and the map', () => {
    render(<SharedHeatmapPage {...defaultProps} />)

    expect(
      screen.getByRole('heading', { level: 1, name: 'Veluwe' })
    ).toBeInTheDocument()
    expect(screen.getByText('@alice@llun.test')).toBeInTheDocument()
    expect(screen.getByText('Generated 24 Jun 2026')).toBeInTheDocument()
    expect(
      screen.getByText('TL 52.60°N 5.60°E → BR 52.00°N 6.20°E')
    ).toBeInTheDocument()

    expect(screen.getByTestId('route-map')).toBeInTheDocument()
  })

  it('shows only the map — no read-only stats strip', () => {
    render(<SharedHeatmapPage {...defaultProps} />)

    expect(screen.queryByText('Routes')).not.toBeInTheDocument()
    expect(screen.queryByText('Activity')).not.toBeInTheDocument()
    expect(screen.queryByText('Period')).not.toBeInTheDocument()
  })

  it('names the visited domain in the top bar and the footer', () => {
    const { rerender } = render(<SharedHeatmapPage {...defaultProps} />)
    expect(screen.getByRole('contentinfo')).toHaveTextContent(/self-hosted/)

    rerender(<SharedHeatmapPage {...defaultProps} domainName="Field Notes" />)
    expect(
      screen.getByRole('link', { name: 'Field Notes home' })
    ).toHaveTextContent('Field Notes')
    expect(screen.getByRole('contentinfo')).toHaveTextContent(
      'Field Notes runs on Activities'
    )
  })

  // On a CDN alias domain the root-relative default logo is redirected away,
  // so the top bar takes the canonical-origin src.
  it('renders the top bar logo from the canonical-origin src', () => {
    render(<SharedHeatmapPage {...defaultProps} />)

    const logo = within(screen.getByRole('banner')).getByRole('link', {
      name: 'Activities home'
    })
    expect(logo.querySelector('img')?.getAttribute('src')).toContain(
      encodeURIComponent('https://llun.test/logo-nav.png')
    )
  })

  // Logged-out chrome is the branded top bar at every width: no compact bar,
  // menu button or drawer (the mobile redesign is for signed-in viewers).
  it('keeps the branded top bar at every width with no mobile menu', () => {
    const { container, rerender } = render(
      <SharedHeatmapPage {...defaultProps} />
    )

    const banner = screen.getByRole('banner')
    expect(banner).not.toHaveClass('max-md:hidden')
    expect(
      within(banner).getByRole('link', { name: 'Sign in' })
    ).toBeInTheDocument()
    expect(
      within(banner).getByRole('link', { name: 'Create account' })
    ).toBeInTheDocument()
    expect(
      container.querySelector('[data-mobile-compact-header]')
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Open navigation' })
    ).not.toBeInTheDocument()

    rerender(<SharedHeatmapPage {...defaultProps} signupOpen={false} />)
    expect(
      within(screen.getByRole('banner')).queryByRole('link', {
        name: 'Create account'
      })
    ).not.toBeInTheDocument()
  })

  it('offers a copy-link control pointing at the public URL', () => {
    render(<SharedHeatmapPage {...defaultProps} />)
    expect(
      screen.getByRole('button', { name: /Copy link/i })
    ).toBeInTheDocument()
  })

  it('shows Create account links only when sign-up is open', () => {
    const { rerender } = render(<SharedHeatmapPage {...defaultProps} />)
    expect(
      screen.getAllByRole('link', { name: /Create account/i }).length
    ).toBeGreaterThan(0)

    rerender(<SharedHeatmapPage {...defaultProps} signupOpen={false} />)
    expect(
      screen.queryByRole('link', { name: /Create account/i })
    ).not.toBeInTheDocument()
  })

  it('shows a globe heading for the whole-world heatmap', () => {
    render(
      <SharedHeatmapPage
        {...defaultProps}
        view={{
          ...baseView,
          isWorld: true,
          title: 'Whole world',
          bboxLabel: undefined
        }}
      />
    )
    expect(
      screen.getByRole('heading', { level: 1, name: 'Whole world' })
    ).toBeInTheDocument()
    expect(screen.queryByText(/TL 52\.60°N/)).not.toBeInTheDocument()
  })
})
