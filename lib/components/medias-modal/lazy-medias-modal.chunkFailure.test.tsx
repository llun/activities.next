/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { PhotoPage } from './lazy-medias-modal.testUtils'

const chunk = vi.hoisted(() => ({ fails: true }))

vi.mock('./medias-modal', () => ({
  get MediasModal() {
    if (chunk.fails) throw new Error('Loading chunk failed')
    return ({ medias }: { medias: unknown[] | null }) =>
      medias ? <div role="dialog" aria-label="Media viewer" /> : null
  }
}))

describe('lazy MediasModal when its code cannot load', () => {
  beforeEach(() => {
    chunk.fails = true
    vi.stubGlobal('requestIdleCallback', () => 1)
    vi.stubGlobal('cancelIdleCallback', vi.fn())
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  const press = (name = 'Open photo 1') => {
    const button = screen.getByRole('button', { name })
    button.focus()
    fireEvent.click(button)
    return button
  }

  it('says so on screen, wherever the photo was, and can be closed', async () => {
    render(<PhotoPage />)
    const button = press()

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent("Couldn't load")
    expect(alert).toHaveClass('fixed')
    expect(document.body.style.overflow).toBe('')

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(button).toHaveFocus()
  })

  it('hands focus back to the photo pressed last', async () => {
    render(<PhotoPage />)
    press()
    const second = press('Open photo 2')
    await screen.findByRole('alert')

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(second).toHaveFocus()
  })

  it('tries again at the next press, with or without closing the message', async () => {
    render(<PhotoPage />)
    press()
    await screen.findByRole('alert')
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    press()
    expect(await screen.findByRole('alert')).toBeInTheDocument()

    chunk.fails = false
    press()
    expect(
      await screen.findByRole('dialog', { name: 'Media viewer' })
    ).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
