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
  waitFor
} from '@testing-library/react'

vi.mock('@/lib/client', () => ({
  getMediaPublicDetails: vi.fn().mockResolvedValue(null)
}))

describe('lazy MediasModal', () => {
  let whenIdle: (() => void) | undefined

  beforeEach(() => {
    // Each test starts with the viewer's code not loaded.
    vi.resetModules()
    whenIdle = undefined
    vi.stubGlobal('requestIdleCallback', (callback: () => void) => {
      whenIdle = callback
      return 1
    })
    vi.stubGlobal('cancelIdleCallback', vi.fn())
  })

  afterEach(() => {
    // The viewer gives up its idle load as it unmounts, which needs the stub.
    cleanup()
    vi.unstubAllGlobals()
  })

  const renderPage = async () => {
    const { PhotoPage } = await import('./lazy-medias-modal.testUtils')
    return render(<PhotoPage />)
  }
  const press = (name: string) => {
    const button = screen.getByRole('button', { name })
    button.focus()
    fireEvent.click(button)
    return button
  }
  const letItArrive = () =>
    act(async () => {
      await vi.dynamicImportSettled()
    })
  const queryViewer = () =>
    screen.queryByRole('dialog', { name: 'Media viewer' })

  it('opens on a first press that beats the idle load, and hands focus back', async () => {
    await renderPage()
    const button = press('Open photo 1')
    expect(queryViewer()).toBeNull()
    await letItArrive()
    expect(queryViewer()).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Close media dialog' })
    ).toHaveFocus()
    expect(document.body.style.overflow).toBe('hidden')

    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(queryViewer()).toBeNull()
    expect(document.body.style.overflow).toBe('')
    await waitFor(() => expect(button).toHaveFocus())

    // It opens again just as well.
    press('Open photo 2')
    expect(screen.getByText('2 / 2')).toBeInTheDocument()
  })

  it('opens in the same press once the page has been idle', async () => {
    await renderPage()
    expect(whenIdle).toBeTypeOf('function')
    act(() => {
      whenIdle?.()
    })
    await letItArrive()

    press('Open photo 1')
    expect(queryViewer()).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Close media dialog' })
    ).toHaveFocus()
  })

  it('opens the photo pressed last when two presses beat the code', async () => {
    await renderPage()
    press('Open photo 1')
    press('Open photo 2')
    expect(queryViewer()).toBeNull()
    await letItArrive()

    expect(screen.getByText('2 / 2')).toBeInTheDocument()
  })

  it('stays closed when Escape comes before the code', async () => {
    await renderPage()
    const button = press('Open photo 1')
    fireEvent.keyDown(button, { key: 'Escape' })
    await letItArrive()

    expect(queryViewer()).toBeNull()
    expect(document.body.style.overflow).toBe('')
    expect(button).toHaveFocus()

    press('Open photo 1')
    expect(queryViewer()).toBeInTheDocument()
  })

  it('opens nothing when the page is left before the code arrives', async () => {
    const { unmount } = await renderPage()
    press('Open photo 1')
    unmount()
    await letItArrive()

    expect(queryViewer()).toBeNull()
    expect(document.body.style.overflow).toBe('')
  })
})
