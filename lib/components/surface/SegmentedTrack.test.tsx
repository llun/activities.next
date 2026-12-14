/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import { SegmentedControl } from './SegmentedControl'
import { SegmentedLinks } from './SegmentedLinks'

const items = [
  { value: 'posts', label: 'Posts' },
  { value: 'replies', label: 'Replies' },
  { value: 'media', label: 'Media' },
  { value: 'gallery', label: 'Gallery' },
  { value: 'fitness', label: 'Fitness' }
]

// A 358px track holding 406px of segments: the profile tabs on a 390px phone.
const VIEWPORT = 358
const CONTENT = 406

const mockTrackSize = (content: number) => {
  const spies = [
    vi
      .spyOn(HTMLElement.prototype, 'scrollWidth', 'get')
      .mockImplementation(function (this: HTMLElement) {
        return this.matches('[role=radiogroup],nav') ? content : 0
      }),
    vi
      .spyOn(HTMLElement.prototype, 'clientWidth', 'get')
      .mockImplementation(function (this: HTMLElement) {
        return this.matches('[role=radiogroup],nav') ? VIEWPORT : 0
      })
  ]
  return () => spies.forEach((spy) => spy.mockRestore())
}

describe('SegmentedTrack edge fade', () => {
  let restore: () => void
  afterEach(() => restore?.())

  it('fades the end only when the segments overflow the track', () => {
    restore = mockTrackSize(CONTENT)
    render(
      <SegmentedControl
        aria-label="Profile sections"
        items={items}
        value="posts"
        onValueChange={vi.fn()}
      />
    )
    const track = screen.getByRole('radiogroup')
    expect(track).toHaveAttribute('data-fade-end')
    expect(track).not.toHaveAttribute('data-fade-start')
    expect(track.className).toContain(
      '[&:is([data-fade-start],[data-fade-end])]:[mask-image:'
    )
  })

  it('draws no fade when everything fits', () => {
    restore = mockTrackSize(VIEWPORT)
    render(
      <SegmentedControl
        aria-label="Profile sections"
        items={items}
        value="posts"
        onValueChange={vi.fn()}
      />
    )
    const track = screen.getByRole('radiogroup')
    expect(track).not.toHaveAttribute('data-fade-end')
    expect(track).not.toHaveAttribute('data-fade-start')
  })

  it('fades both sides in the middle and only the start at the end', () => {
    restore = mockTrackSize(CONTENT)
    render(
      <SegmentedLinks
        aria-label="Job status"
        items={items.map((item) => ({ ...item, href: `/${item.value}` }))}
        value="posts"
      />
    )
    const track = screen.getByRole('navigation', { name: 'Job status' })
    track.scrollLeft = 20
    fireEvent.scroll(track)
    expect(track).toHaveAttribute('data-fade-start')
    expect(track).toHaveAttribute('data-fade-end')

    track.scrollLeft = CONTENT - VIEWPORT
    fireEvent.scroll(track)
    expect(track).toHaveAttribute('data-fade-start')
    expect(track).not.toHaveAttribute('data-fade-end')
  })

  it('scrolls the chosen segment clear of the fade, inside the track only', () => {
    restore = mockTrackSize(CONTENT)
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute('role') === 'radiogroup') {
          return DOMRect.fromRect({ x: 16, width: VIEWPORT, height: 44 })
        }
        // "Fitness", cut at the track's right edge.
        return DOMRect.fromRect({ x: 330, width: 80, height: 36 })
      })
    const pageScroll = vi.spyOn(window, 'scrollTo').mockImplementation(vi.fn())
    try {
      render(
        <SegmentedControl
          aria-label="Profile sections"
          items={items}
          value="fitness"
          onValueChange={vi.fn()}
        />
      )
      // 410 (its right edge) - 374 (the track's) + 24 (the fade).
      expect(screen.getByRole('radiogroup').scrollLeft).toBe(60)
      expect(pageScroll).not.toHaveBeenCalled()
    } finally {
      rect.mockRestore()
      pageScroll.mockRestore()
    }
  })

  // Whether focus counts as keyboard focus (`:focus-visible`).
  const mockFocusVisible = (visible: boolean) => {
    const matches = Element.prototype.matches
    return vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
      this: Element,
      selector: string
    ) {
      return selector === ':focus-visible'
        ? visible
        : matches.call(this, selector)
    })
  }

  const renderCutLinks = () => {
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this.tagName === 'NAV') {
          return DOMRect.fromRect({ x: 16, width: VIEWPORT, height: 44 })
        }
        // "Fitness", cut at the track's right edge.
        if (this.textContent === 'Fitness') {
          return DOMRect.fromRect({ x: 363, width: 80, height: 36 })
        }
        return DOMRect.fromRect({ x: 60, width: 60, height: 36 })
      })
    render(
      <SegmentedLinks
        aria-label="Profile sections"
        items={items.map((item) => ({ ...item, href: `/${item.value}` }))}
        value="posts"
      />
    )
    return rect
  }

  it('leaves a segment focused by a press where it is, so the press lands', () => {
    restore = mockTrackSize(CONTENT)
    const visible = mockFocusVisible(false)
    const rect = renderCutLinks()
    try {
      screen.getByRole('link', { name: 'Fitness' }).focus()
      expect(screen.getByRole('navigation').scrollLeft).toBe(0)
    } finally {
      rect.mockRestore()
      visible.mockRestore()
    }
  })

  it('scrolls a focused link clear of the fade without changing the current one', () => {
    restore = mockTrackSize(CONTENT)
    const visible = mockFocusVisible(true)
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this.tagName === 'NAV') {
          return DOMRect.fromRect({ x: 16, width: VIEWPORT, height: 44 })
        }
        // "Fitness", cut at the track's right edge.
        if (this.textContent === 'Fitness') {
          return DOMRect.fromRect({ x: 363, width: 80, height: 36 })
        }
        return DOMRect.fromRect({ x: 60, width: 60, height: 36 })
      })
    try {
      render(
        <SegmentedLinks
          aria-label="Profile sections"
          items={items.map((item) => ({ ...item, href: `/${item.value}` }))}
          value="posts"
        />
      )
      const nav = screen.getByRole('navigation')
      expect(nav.scrollLeft).toBe(0)
      screen.getByRole('link', { name: 'Fitness' }).focus()
      // 443 (its right edge) - 374 (the track's) + 24 (the fade).
      expect(nav.scrollLeft).toBe(93)
      expect(screen.getByRole('link', { name: 'Posts' })).toHaveAttribute(
        'aria-current',
        'page'
      )
    } finally {
      rect.mockRestore()
      visible.mockRestore()
    }
  })

  it('fades again when its segments grow while the track keeps its size', async () => {
    let content = VIEWPORT
    const spies = [
      vi
        .spyOn(HTMLElement.prototype, 'scrollWidth', 'get')
        .mockImplementation(function (this: HTMLElement) {
          return this.matches('[role=radiogroup]') ? content : 0
        }),
      vi
        .spyOn(HTMLElement.prototype, 'clientWidth', 'get')
        .mockImplementation(function (this: HTMLElement) {
          return this.matches('[role=radiogroup]') ? VIEWPORT : 0
        })
    ]
    restore = () => spies.forEach((spy) => spy.mockRestore())
    const { rerender } = render(
      <SegmentedControl
        aria-label="Profile sections"
        items={items.slice(0, 3)}
        value="posts"
        onValueChange={vi.fn()}
      />
    )
    const track = screen.getByRole('radiogroup')
    expect(track).not.toHaveAttribute('data-fade-end')

    content = CONTENT
    rerender(
      <SegmentedControl
        aria-label="Profile sections"
        items={items}
        value="posts"
        onValueChange={vi.fn()}
      />
    )
    await waitFor(() => expect(track).toHaveAttribute('data-fade-end'))
  })

  it('gives segments tighter side padding below sm and a visible hover', () => {
    render(
      <SegmentedControl
        aria-label="Profile sections"
        items={items}
        value="posts"
        onValueChange={vi.fn()}
      />
    )
    expect(screen.getByRole('radio', { name: 'Replies' })).toHaveClass(
      'px-2.5',
      'sm:px-4',
      'hover:bg-foreground/8'
    )
    expect(screen.getByRole('radio', { name: 'Posts' })).not.toHaveClass(
      'hover:bg-foreground/8'
    )
  })
})
