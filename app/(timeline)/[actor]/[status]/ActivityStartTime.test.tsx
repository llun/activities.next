/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'
import type { MockInstance } from 'vitest'

import { hydrateServerHtml } from '@/lib/testing/hydrateServerHtml'
import { withTimeZone } from '@/lib/testing/withTimeZone'

import { ActivityStartTime } from './ActivityStartTime'

// 23:30 on 24 Sep in New York (EDT, UTC-4) is 03:30 on 25 Sep in UTC, so the
// UTC date and the viewer's local date differ for this run.
const NEW_YORK_LATE_RUN = Date.parse('2026-09-25T03:30:00Z')

describe('ActivityStartTime', () => {
  it("shows the start in the viewer's own time zone", async () => {
    await withTimeZone('America/New_York', () => {
      render(<ActivityStartTime timestamp={NEW_YORK_LATE_RUN} />)
    })

    expect(screen.getByText('24 Sep 2026, 23:30')).toBeInTheDocument()
  })

  it('moves the date forward for a viewer east of UTC', async () => {
    // 20:00 UTC on 24 Sep is 05:00 on 25 Sep in Tokyo (UTC+9).
    await withTimeZone('Asia/Tokyo', () => {
      render(
        <ActivityStartTime timestamp={Date.parse('2026-09-24T20:00:00Z')} />
      )
    })

    expect(screen.getByText('25 Sep 2026, 05:00')).toBeInTheDocument()
  })

  it('carries the exact instant on the time element', () => {
    render(<ActivityStartTime timestamp={NEW_YORK_LATE_RUN} />)

    expect(screen.getByText(/2026/).closest('time')).toHaveAttribute(
      'datetime',
      '2026-09-25T03:30:00.000Z'
    )
  })

  it('hydrates the server-rendered UTC text without a mismatch, then shows local time', async () => {
    await withTimeZone('America/New_York', async () => {
      const element = <ActivityStartTime timestamp={NEW_YORK_LATE_RUN} />
      // The server cannot know the viewer's zone, so it renders UTC; the
      // hydrating client must render the same text before it switches.
      // Declared ahead of the try so the finally can clean up whichever of
      // them exists when something throws; the console spy has to be live
      // before the helper runs because React logs a mismatch during hydration.
      let consoleError: MockInstance<typeof console.error> | undefined
      let hydrated: Awaited<ReturnType<typeof hydrateServerHtml>> | undefined

      try {
        consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
        hydrated = await hydrateServerHtml(element)

        expect(hydrated.serverHtml).toContain('25 Sep 2026, 03:30')
        expect(hydrated.onRecoverableError).not.toHaveBeenCalled()
        expect(consoleError).not.toHaveBeenCalled()
        expect(hydrated.container).toHaveTextContent('24 Sep 2026, 23:30')
      } finally {
        consoleError?.mockRestore()
        hydrated?.unmount()
      }
    })
  })
})
