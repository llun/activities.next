/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'

import { PageShortcuts } from './PageShortcuts'

let mockPathname = '/'
vi.mock('next/navigation', () => ({ usePathname: () => mockPathname }))

const HEADER_HEIGHT = 60
const SCREEN_HEIGHT = 800

interface Row {
  id: string
  height?: number
}

let scrollY = 0
const onNewPost = vi.fn()
const onOpen = vi.fn()

const setRect = (element: Element, getTop: () => number, height: number) => {
  element.getBoundingClientRect = () =>
    new DOMRect(0, getTop(), 600, height) as DOMRect
}

const getRow = (id: string) =>
  document.querySelector<HTMLElement>(`[data-post-row="${id}"]`)!

/** Lays the rows out in a column under a 60px sticky header. */
const layout = (rows: Row[]) => {
  let offset = HEADER_HEIGHT
  for (const { id, height = 300 } of rows) {
    const top = offset
    setRect(getRow(id), () => top - scrollY, height)
    offset += height
  }
}

const Page = ({ rows }: { rows: Row[] }) => (
  <main>
    <header style={{ position: 'sticky' }}>Timeline</header>
    <PageShortcuts onNewPost={onNewPost} />
    {rows.map(({ id }) => (
      <article key={id} data-post-row={id}>
        <a
          href={`#${id}`}
          data-open-post=""
          aria-label={`Open post by Alice, ${id}`}
          onClick={() => onOpen(id)}
        >
          2h
        </a>
        <p className="markdown-content">Text of {id}</p>
        <button>Like {id}</button>
      </article>
    ))}
  </main>
)

const renderPage = (rows: Row[]) => {
  const view = render(<Page rows={rows} />)
  layout(rows)
  setRect(screen.getByRole('banner'), () => 0, HEADER_HEIGHT)
  return {
    update: (next: Row[]) => {
      view.rerender(<Page rows={next} />)
      layout(next)
    }
  }
}

// The code behind j, k and Enter loads on first use.
const press = async (key: string, init: KeyboardEventInit = {}) => {
  await act(async () => {
    fireEvent.keyDown(document.activeElement ?? document.body, { key, ...init })
    await import('./postNavigation')
  })
}

const rows = (...ids: string[]): Row[] => ids.map((id) => ({ id }))

describe('PageShortcuts', () => {
  let paths = 0

  beforeEach(() => {
    scrollY = 0
    onNewPost.mockReset()
    onOpen.mockReset()
    // The last place is kept per page.
    window.history.replaceState(null, '', `/page-${++paths}`)
    window.innerHeight = SCREEN_HEIGHT
    window.scrollBy = ((options: ScrollToOptions) => {
      scrollY = Math.max(0, scrollY + (options.top ?? 0))
    }) as typeof window.scrollBy
    document.elementsFromPoint = (_x, y) =>
      y < HEADER_HEIGHT ? [screen.getByRole('banner')] : []
  })

  it('moves the focus through the posts with j and k, and stops at the ends', async () => {
    renderPage(rows('a', 'b', 'c'))
    await press('j')
    expect(getRow('a')).toHaveFocus()
    await press('j')
    expect(getRow('b')).toHaveFocus()
    await press('j')
    await press('j')
    expect(getRow('c')).toHaveFocus()
    await press('k')
    expect(getRow('b')).toHaveFocus()
    await press('k')
    await press('k')
    expect(getRow('a')).toHaveFocus()
  })

  it('starts at the first post on screen, not one scrolled away but for its end', async () => {
    renderPage(rows('a', 'b', 'c', 'd'))
    // The last 50px of b show under the header.
    scrollY = 550
    await press('j')
    expect(getRow('c')).toHaveFocus()
  })

  it('starts at a long post that fills the screen', async () => {
    renderPage([{ id: 'a' }, { id: 'b', height: 2000 }, { id: 'c' }])
    scrollY = 900
    await press('j')
    expect(getRow('b')).toHaveFocus()
  })

  it('scrolls a post that does not fit under the sticky header', async () => {
    renderPage(rows('a', 'b', 'c', 'd'))
    await press('j')
    await press('j')
    // Both were in full view already.
    expect(scrollY).toBe(0)
    await press('j')
    expect(getRow('c')).toHaveFocus()
    expect(getRow('c').getBoundingClientRect().top).toBe(HEADER_HEIGHT + 8)
    await press('k')
    expect(getRow('b').getBoundingClientRect().top).toBe(HEADER_HEIGHT + 8)
  })

  it('brings the end of the list into view at the last post, so more can load', async () => {
    const page = renderPage([{ id: 'a' }, { id: 'b', height: 2000 }])
    await press('j')
    await press('j')
    expect(getRow('b').getBoundingClientRect().bottom).toBeGreaterThan(
      SCREEN_HEIGHT
    )
    await press('j')
    expect(getRow('b')).toHaveFocus()
    expect(getRow('b').getBoundingClientRect().bottom).toBeLessThan(
      SCREEN_HEIGHT
    )
    page.update([{ id: 'a' }, { id: 'b', height: 2000 }, { id: 'c' }])
    await press('j')
    expect(getRow('c')).toHaveFocus()
  })

  it('carries on from a control inside a post', async () => {
    renderPage(rows('a', 'b', 'c'))
    screen.getByRole('button', { name: 'Like b' }).focus()
    await press('j')
    expect(getRow('c')).toHaveFocus()
  })

  it.each([
    ['j', 'c'],
    ['k', 'b']
  ])(
    'carries on from a control between posts, like an Undo row (%s)',
    async (key, expected) => {
      renderPage(rows('a', 'b', 'c'))
      const undo = document.createElement('button')
      getRow('b').after(undo)
      setRect(undo, () => 660, 40)
      undo.focus()
      await press(key)
      expect(getRow(expected)).toHaveFocus()
      undo.remove()
    }
  )

  it('names the post it moves to by its author, time and text', async () => {
    renderPage(rows('a'))
    await press('j')
    expect(getRow('a')).toHaveAccessibleName('Open post by Alice, a')
    expect(getRow('a')).toHaveAccessibleDescription('Text of a')
  })

  it.each([
    ['j', 'c'],
    ['k', 'a']
  ])(
    'keeps the place when the focused post goes away (%s)',
    async (key, expected) => {
      const page = renderPage(rows('a', 'b', 'c'))
      await press('j')
      await press('j')
      page.update(rows('a', 'c'))
      expect(document.body).toHaveFocus()
      await press(key)
      expect(getRow(expected)).toHaveFocus()
    }
  )

  it('keeps the place when new posts come in above', async () => {
    const page = renderPage(rows('a', 'b', 'c'))
    await press('j')
    page.update(rows('new', 'a', 'b', 'c'))
    expect(getRow('a')).toHaveFocus()
    await press('j')
    expect(getRow('b')).toHaveFocus()
  })

  it('starts over from the screen once the reader scrolled away', async () => {
    renderPage(rows('a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'))
    await press('j')
    scrollY = 1200
    await press('j')
    expect(getRow('e')).toHaveFocus()
  })

  it('opens the focused post with Enter, and leaves Enter on its controls alone', async () => {
    renderPage(rows('a', 'b'))
    await press('j')
    await press('Enter')
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('a')
    const like = screen.getByRole('button', { name: 'Like a' })
    expect(fireEvent.keyDown(like, { key: 'Enter' })).toBe(true)
    expect(onOpen).toHaveBeenCalledOnce()
  })

  it('does not open a post the reader clicked in after j went to it', async () => {
    renderPage(rows('a', 'b'))
    await press('j')
    await press('j')
    // The browser focuses the nearest element with a tabindex.
    for (const id of ['b', 'a']) {
      fireEvent.pointerDown(getRow(id))
      getRow(id).focus()
      expect(fireEvent.keyDown(getRow(id), { key: 'Enter' })).toBe(true)
    }
    expect(onOpen).not.toHaveBeenCalled()
    await press('j')
    await press('Enter')
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('b')
  })

  it('opens only the post it moved to last', async () => {
    renderPage(rows('a', 'b'))
    await press('j')
    await press('j')
    getRow('a').focus()
    expect(fireEvent.keyDown(getRow('a'), { key: 'Enter' })).toBe(true)
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('scrolls the carousel to a repost past its side', async () => {
    render(
      <main>
        <PageShortcuts onNewPost={onNewPost} />
        <div role="region" aria-label="Reposts carousel">
          <div data-post-row="a">A</div>
          <div data-post-row="b">B</div>
        </div>
      </main>
    )
    const carousel = screen.getByRole('region')
    carousel.scrollBy = vi.fn() as typeof carousel.scrollBy
    carousel.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300)
    getRow('a').getBoundingClientRect = () => new DOMRect(0, 0, 320, 300)
    getRow('b').getBoundingClientRect = () => new DOMRect(332, 0, 320, 300)
    document.elementsFromPoint = () => []
    await press('j')
    expect(carousel.scrollBy).not.toHaveBeenCalled()
    await press('j')
    expect(getRow('b')).toHaveFocus()
    expect(carousel.scrollBy).toHaveBeenCalledExactlyOnceWith({
      left: 332,
      behavior: 'instant'
    })
  })

  it('leaves j and k to the browser on a page without posts', () => {
    render(<PageShortcuts onNewPost={onNewPost} />)
    expect(fireEvent.keyDown(document.body, { key: 'j' })).toBe(true)
  })

  it('does not move the focus out of a field that took it while the code loaded', async () => {
    renderPage(rows('a'))
    const field = document.createElement('input')
    document.body.append(field)
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'j' })
      field.focus()
      await import('./postNavigation')
    })
    expect(field).toHaveFocus()
    field.remove()
  })

  it('does not open the list over a field that took the focus while it loaded', async () => {
    renderPage(rows('a'))
    const field = document.createElement('input')
    document.body.append(field)
    await act(async () => {
      fireEvent.keyDown(document.body, { key: '?', shiftKey: true })
      field.focus()
      await import('./ShortcutsDialog')
    })
    // Long enough for the dialog to have drawn.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(field).toHaveFocus()
    field.remove()
  })

  it('closes the list when the page changes under it', async () => {
    const page = renderPage(rows('a'))
    await press('?', { shiftKey: true })
    await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })
    mockPathname = '/another-page'
    page.update(rows('a'))
    await vi.waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    )
    mockPathname = '/'
  })

  it('lists the shortcuts with ? and gives the focus back to the post', async () => {
    renderPage(rows('a', 'b'))
    await press('j')
    await press('?', { shiftKey: true })
    const dialog = await screen.findByRole('dialog', {
      name: 'Keyboard shortcuts'
    })
    expect(
      Array.from(dialog.querySelectorAll('kbd'), (key) => key.textContent)
    ).toEqual(['n', 'j', 'k', 'Enter', '?'])
    // The dialog has the keyboard, and a click in it is not one in a post.
    fireEvent.pointerDown(dialog)
    await press('j')
    await press('n')
    expect(onNewPost).not.toHaveBeenCalled()
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await vi.waitFor(() => expect(getRow('a')).toHaveFocus())
    await press('Enter')
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('a')
    await press('n')
    expect(onNewPost).toHaveBeenCalledOnce()
  })
})
