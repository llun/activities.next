/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'

import { MAIN_CONTENT_ID } from './mainContent'
import { SkipLink } from './skip-link'

describe('SkipLink', () => {
  it('points at the main landmark id every page uses', () => {
    render(<SkipLink />)
    expect(
      screen.getByRole('link', { name: 'Skip to content' })
    ).toHaveAttribute('href', `#${MAIN_CONTENT_ID}`)
  })

  it('moves focus to the main without a fragment, and leaves it unfocusable after', () => {
    render(
      <>
        <SkipLink />
        <main id={MAIN_CONTENT_ID}>
          <p>Body</p>
        </main>
        <button type="button">Elsewhere</button>
      </>
    )
    const main = screen.getByRole('main')
    expect(main).not.toHaveAttribute('tabindex')

    const link = screen.getByRole('link', { name: 'Skip to content' })
    // fireEvent returns false when a handler called preventDefault, which is
    // what keeps the browser from adding a #main-content history entry.
    expect(fireEvent.click(link)).toBe(false)
    expect(main).toHaveFocus()
    expect(main).toHaveAttribute('tabindex', '-1')

    screen.getByRole('button', { name: 'Elsewhere' }).focus()
    expect(main).not.toHaveAttribute('tabindex')
  })

  it('makes the main unfocusable again when the pointer goes down inside it', () => {
    render(
      <>
        <SkipLink />
        <main id={MAIN_CONTENT_ID}>
          <p>Body</p>
        </main>
      </>
    )
    const main = screen.getByRole('main')
    fireEvent.click(screen.getByRole('link', { name: 'Skip to content' }))
    expect(main).toHaveAttribute('tabindex', '-1')

    // A click on plain text does not blur a focused main, so without this the
    // main would keep the focus and the keyboard would stop scrolling panes.
    fireEvent.pointerDown(screen.getByText('Body'))
    expect(main).not.toHaveAttribute('tabindex')
  })

  it('falls back to the fragment when the page has no main', () => {
    render(<SkipLink />)
    expect(
      fireEvent.click(screen.getByRole('link', { name: 'Skip to content' }))
    ).toBe(true)
  })
})
