/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'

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
