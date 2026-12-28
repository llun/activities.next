import { act, fireEvent, render } from '@testing-library/react'
import { vi } from 'vitest'

import { PageShortcuts } from './PageShortcuts'

const noop = () => {}
let paths = 0

/**
 * Presses `j` times over, then Enter, on what the test has rendered. Returns
 * the row the focus is on and whether Enter was taken from the browser.
 */
export const stopAndPressEnter = async (times = 1) => {
  // The last place is kept per page.
  window.history.replaceState(null, '', `/stop-${++paths}`)
  // jsdom lays nothing out: every element is on screen.
  const layout = vi
    .spyOn(Element.prototype, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(0, 0, 100, 100))
  const { unmount } = render(<PageShortcuts onNewPost={noop} />)
  const press = async (key: string) => {
    let left = true
    await act(async () => {
      left = fireEvent.keyDown(document.activeElement ?? document.body, { key })
      await import('./postNavigation')
    })
    return !left
  }
  for (let count = 0; count < times; count++) await press('j')
  const row = document.activeElement as HTMLElement
  const enterTaken = await press('Enter')
  unmount()
  layout.mockRestore()
  return { row, enterTaken }
}
