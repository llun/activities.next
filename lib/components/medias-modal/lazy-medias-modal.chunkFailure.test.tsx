/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { cleanup, render, screen } from '@testing-library/react'

import { MediasModal } from './lazy-medias-modal'

// The App Router's `next/dynamic` (React.lazy based), which rethrows a failed
// import as a render error; vitest otherwise resolves the Pages Router one.
vi.mock('next/dynamic', async () => ({
  default: (await import('next/dist/shared/lib/app-dynamic')).default
}))

vi.mock('./medias-modal', () => ({
  get MediasModal(): never {
    throw new Error('Loading chunk failed')
  }
}))

describe('lazy MediasModal when its chunk fails to load', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.stubGlobal('requestIdleCallback', () => 1)
    vi.stubGlobal('cancelIdleCallback', vi.fn())
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('says so on screen, wherever the photo was, and keeps the page', async () => {
    render(
      <>
        <p>The feed</p>
        <MediasModal medias={[]} initialSelection={0} onClosed={vi.fn()} />
      </>
    )

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent("Couldn't load")
    expect(alert).toHaveClass('fixed')
    expect(screen.getByText('The feed')).toBeInTheDocument()
    expect(document.body.style.overflow).toBe('')
  })
})
