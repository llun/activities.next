/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'

import { encodeLeg } from '@/lib/fitness/plannedRoute/geometry'
import { buildPlannedRouteGpx } from '@/lib/fitness/plannedRoute/gpx'
import { PlannedRouteDocument } from '@/lib/fitness/plannedRoute/types'

import { DownloadRouteGpxButton } from './DownloadRouteGpxButton'

const doc: PlannedRouteDocument = {
  version: 1,
  waypoints: [
    { lat: 52, lng: 5 },
    { lat: 52.01, lng: 5 }
  ],
  legs: [
    encodeLeg('snapped', [
      { lat: 52, lng: 5, elevation: 10 },
      { lat: 52.01, lng: 5, elevation: 12 }
    ])
  ]
}

describe('DownloadRouteGpxButton', () => {
  const originalCreate = URL.createObjectURL
  const originalRevoke = URL.revokeObjectURL

  afterEach(() => {
    URL.createObjectURL = originalCreate
    URL.revokeObjectURL = originalRevoke
    vi.restoreAllMocks()
  })

  it('saves the GPX text as a file named after the route and frees the URL', async () => {
    const createObjectURL = vi.fn((_blob: Blob) => 'blob:route')
    const revokeObjectURL = vi.fn()
    URL.createObjectURL = createObjectURL
    URL.revokeObjectURL = revokeObjectURL
    const clicked: { href: string; download: string }[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      clicked.push({ href: this.href, download: this.download })
    })

    render(
      <DownloadRouteGpxButton
        name="Sunday Loop"
        description="Coffee stop"
        sport="ride"
        doc={doc}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Download GPX' }))

    expect(clicked).toEqual([
      { href: 'blob:route', download: 'sunday-loop.gpx' }
    ])
    const blob = createObjectURL.mock.calls[0][0]
    expect(blob.type).toBe('application/gpx+xml')
    expect(await blob.text()).toBe(
      buildPlannedRouteGpx({
        name: 'Sunday Loop',
        description: 'Coffee stop',
        sport: 'ride',
        doc
      })
    )
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:route')
    // The temporary link does not stay in the page.
    expect(document.querySelector('a[download]')).not.toBeInTheDocument()
  })
})
