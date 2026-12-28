/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen, within } from '@testing-library/react'

import type { PlannedRouteMapProps } from '@/lib/components/fitness/plannedRouteMapTypes'
import { encodeLeg } from '@/lib/fitness/plannedRoute/geometry'

import { SharedRoutePage, SharedRoutePageProps } from './SharedRoutePage'
import { SharedRouteView } from './sharedRouteView'

const mapProps: PlannedRouteMapProps[] = []
vi.mock('@/lib/components/fitness/PlannedRouteMapView', () => ({
  PlannedRouteMapView: (props: PlannedRouteMapProps) => {
    mapProps.push(props)
    return <div data-testid="route-map" aria-label={props.ariaLabel} />
  }
}))

const view: SharedRouteView = {
  name: 'Sunday Loop',
  description: 'Coffee stop\nthen home',
  sport: 'ride',
  distanceMeters: 22_000,
  elevationGainMeters: 40,
  elevationLossMeters: 38,
  movingSeconds: 3600,
  doc: {
    version: 1,
    waypoints: [
      { lat: 52, lng: 5 },
      { lat: 52.01, lng: 5 },
      { lat: 52.02, lng: 5 }
    ],
    legs: [
      encodeLeg('snapped', [
        { lat: 52, lng: 5, elevation: null },
        { lat: 52.01, lng: 5, elevation: null }
      ]),
      encodeLeg('straight', [
        { lat: 52.01, lng: 5, elevation: null },
        { lat: 52.02, lng: 5, elevation: null }
      ])
    ]
  },
  owner: { name: 'Alice Rider', handle: '@alice@llun.test', initials: 'AR' },
  publicUrl: 'https://llun.test/u/routes/tok123'
}

const defaultProps: SharedRoutePageProps = {
  view,
  mapProvider: { type: 'osm' },
  signupOpen: true,
  signinUrl: '/auth/signin',
  signupUrl: '/auth/signup',
  domainName: null,
  logoSrc: 'https://llun.test/logo-nav.png'
}

describe('SharedRoutePage', () => {
  beforeEach(() => {
    mapProps.length = 0
  })

  it('renders the route name, owner, sport, totals and description', () => {
    render(<SharedRoutePage {...defaultProps} />)

    expect(
      screen.getByRole('heading', { level: 1, name: 'Sunday Loop' })
    ).toBeInTheDocument()
    expect(screen.getByText('@alice@llun.test')).toBeInTheDocument()
    expect(screen.getByText('Ride')).toBeInTheDocument()
    expect(screen.getByText('22.0 km')).toBeInTheDocument()
    expect(screen.getByText('40 m')).toBeInTheDocument()
    expect(screen.getByText('1h')).toBeInTheDocument()
    expect(screen.getByText(/Coffee stop/)).toHaveClass('whitespace-pre-line')
    expect(
      screen.getByText(/Public route · anyone with the link can/)
    ).toBeInTheDocument()
  })

  it('draws the whole line, read only', () => {
    render(<SharedRoutePage {...defaultProps} />)

    const props = mapProps[mapProps.length - 1]
    expect(props.editable).toBeFalsy()
    expect(props.onTap).toBeUndefined()
    expect(props.lines).toHaveLength(2)
    expect(props.markers).toEqual([
      { lat: 52, lng: 5, role: 'start' },
      { lat: 52.02, lng: 5, role: 'end' }
    ])
  })

  it('offers Copy link and Download GPX', () => {
    render(<SharedRoutePage {...defaultProps} />)

    expect(
      screen.getByRole('button', { name: /Copy link/i })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Download GPX' })
    ).toBeInTheDocument()
  })

  it('shows Create account links only when sign-up is open', () => {
    const { rerender } = render(<SharedRoutePage {...defaultProps} />)
    expect(
      within(screen.getByRole('banner')).getByRole('link', {
        name: 'Create account'
      })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Plan your own routes' })
    ).toBeInTheDocument()

    rerender(<SharedRoutePage {...defaultProps} signupOpen={false} />)
    expect(
      screen.queryByRole('link', { name: /Create account/i })
    ).not.toBeInTheDocument()
  })

  it('names the visited domain in the top bar and the footer', () => {
    const { rerender } = render(<SharedRoutePage {...defaultProps} />)
    expect(screen.getByRole('contentinfo')).toHaveTextContent(/self-hosted/)

    rerender(<SharedRoutePage {...defaultProps} domainName="Field Notes" />)
    expect(
      screen.getByRole('link', { name: 'Field Notes home' })
    ).toHaveTextContent('Field Notes')
    expect(screen.getByRole('contentinfo')).toHaveTextContent(
      'Field Notes runs on Activities'
    )
  })

  it('renders the top bar logo from the canonical-origin src', () => {
    render(<SharedRoutePage {...defaultProps} />)

    const logo = within(screen.getByRole('banner')).getByRole('link', {
      name: 'Activities home'
    })
    expect(logo.querySelector('img')?.getAttribute('src')).toContain(
      encodeURIComponent('https://llun.test/logo-nav.png')
    )
  })
})
