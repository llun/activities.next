/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { type CSSProperties, useState } from 'react'
import { onTestFinished } from 'vitest'

import {
  DRAG_SLOP_PX,
  startDragReorder
} from '@/lib/components/drag-reorder/dragReorder'
import {
  ROW_HEIGHT,
  dragRows,
  layOutRows,
  pressAndMove,
  release
} from '@/lib/testing/dragRows'

interface ListProps {
  ids?: string[]
  onReorder?: (dragId: string, overId: string) => void
  onHandleClick?: (id: string) => void
  wrapperStyle?: CSSProperties
}

// A list as the sidebar and the settings manager build one: marked rows, each
// picked up by a button that also does something of its own when clicked.
const List = ({
  ids = ['a', 'b', 'c', 'd'],
  onReorder,
  onHandleClick,
  wrapperStyle
}: ListProps) => {
  const [order, setOrder] = useState(ids)
  const reorder = (dragId: string, overId: string) => {
    onReorder?.(dragId, overId)
    setOrder((current) => {
      const next = current.filter((id) => id !== dragId)
      next.splice(current.indexOf(overId), 0, dragId)
      return next
    })
  }
  return (
    <div data-testid="wrapper" style={wrapperStyle}>
      <ul>
        {order.map((id) => (
          <li key={id} data-drag-id={id} data-testid={`row-${id}`}>
            <button
              type="button"
              onPointerDown={(event) => startDragReorder(event, reorder)}
              onClick={() => onHandleClick?.(id)}
            >
              grip {id}
            </button>
          </li>
        ))}
        <li data-testid="unmarked">not a row</li>
      </ul>
    </div>
  )
}

const grip = (id: string) => screen.getByRole('button', { name: `grip ${id}` })
const row = (id: string) => screen.getByTestId(`row-${id}`)
const offsets = (...ids: string[]) => ids.map((id) => row(id).style.transform)
const states = (...ids: string[]) =>
  ids.map((id) => row(id).getAttribute('data-drag'))
const rowOrder = () =>
  screen
    .getAllByRole('listitem')
    .map((item) => item.getAttribute('data-drag-id'))
    .filter(Boolean)

describe('startDragReorder', () => {
  beforeEach(() => {
    layOutRows()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('reports the row whose place a row dragged down took', () => {
    const onReorder = vi.fn()
    render(<List onReorder={onReorder} />)

    dragRows(grip('a'), 2)

    expect(onReorder).toHaveBeenCalledTimes(1)
    expect(onReorder).toHaveBeenCalledWith('a', 'c')
    expect(rowOrder()).toEqual(['b', 'c', 'a', 'd'])
  })

  it('reports the row whose place a row dragged up took', () => {
    const onReorder = vi.fn()
    render(<List onReorder={onReorder} />)

    dragRows(grip('d'), -2)

    expect(onReorder).toHaveBeenCalledTimes(1)
    expect(onReorder).toHaveBeenCalledWith('d', 'b')
    expect(rowOrder()).toEqual(['a', 'd', 'b', 'c'])
  })

  it('offsets the rows to show the new order, and only reorders them on the drop', () => {
    const onReorder = vi.fn()
    render(<List onReorder={onReorder} />)

    pressAndMove(grip('a'), 2)

    // The dragged row is under the pointer and the two it passed moved up by
    // its height; the document order has not changed yet.
    expect(offsets('a', 'b', 'c', 'd')).toEqual([
      `translateY(${2 * ROW_HEIGHT}px)`,
      `translateY(-${ROW_HEIGHT}px)`,
      `translateY(-${ROW_HEIGHT}px)`,
      ''
    ])
    expect(rowOrder()).toEqual(['a', 'b', 'c', 'd'])
    expect(onReorder).not.toHaveBeenCalled()

    release(2)

    expect(offsets('a', 'b', 'c', 'd')).toEqual(['', '', '', ''])
    expect(rowOrder()).toEqual(['b', 'c', 'a', 'd'])
  })

  it('moves the rows a row dragged up has passed down by its height', () => {
    render(<List />)

    pressAndMove(grip('d'), -2)

    expect(offsets('a', 'b', 'c', 'd')).toEqual([
      '',
      `translateY(${ROW_HEIGHT}px)`,
      `translateY(${ROW_HEIGHT}px)`,
      `translateY(-${2 * ROW_HEIGHT}px)`
    ])
  })

  it('takes a row back when the pointer returns before the drop', () => {
    const onReorder = vi.fn()
    render(<List onReorder={onReorder} />)

    pressAndMove(grip('a'), 2)
    fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, clientY: 4 })
    release(0)

    expect(onReorder).not.toHaveBeenCalled()
    expect(rowOrder()).toEqual(['a', 'b', 'c', 'd'])
    expect(offsets('a', 'b', 'c', 'd')).toEqual(['', '', '', ''])
  })

  it('keeps the dragged row inside its list, short of an unmarked row', () => {
    const onReorder = vi.fn()
    render(<List onReorder={onReorder} />)

    pressAndMove(grip('a'), 20)

    // Three rows down is the last marked row; the unmarked one stays put.
    expect(row('a').style.transform).toBe(`translateY(${3 * ROW_HEIGHT}px)`)
    expect(screen.getByTestId('unmarked').style.transform).toBe('')
    expect(screen.getByTestId('unmarked')).not.toHaveAttribute('data-drag')

    release(20)

    expect(onReorder).toHaveBeenCalledWith('a', 'd')
  })

  // The row never leaves its list, so letting go outside it is still a drop.
  it('lands the row where it shows when the pointer is let go outside the list', () => {
    const onReorder = vi.fn()
    render(<List onReorder={onReorder} />)

    // Far above the first row and off to the side.
    pressAndMove(grip('c'), -20, { clientX: 2000 })
    expect(row('c').style.transform).toBe(`translateY(${-2 * ROW_HEIGHT}px)`)
    release(-20, { clientX: 2000 })

    expect(onReorder).toHaveBeenCalledWith('c', 'a')
    expect(rowOrder()).toEqual(['c', 'a', 'b', 'd'])
  })

  // A quick flick ends further on than the last move the page was told of.
  it('lands the row where the pointer was let go, not where it last moved', () => {
    const onReorder = vi.fn()
    render(<List onReorder={onReorder} />)

    pressAndMove(grip('a'), 1)
    release(2)

    expect(onReorder).toHaveBeenCalledWith('a', 'c')
  })

  it.each([
    ['just short of the slop is a click', DRAG_SLOP_PX - 1, false],
    ['at the slop is a drag', DRAG_SLOP_PX, true]
  ])('decides press or drag by distance: %s', (_, distance, isDrag) => {
    const onHandleClick = vi.fn()
    render(<List onHandleClick={onHandleClick} />)

    fireEvent.pointerDown(grip('a'), { pointerId: 1, clientY: 0 })
    fireEvent.pointerMove(window, {
      pointerId: 1,
      buttons: 1,
      clientY: distance
    })

    expect(row('a').getAttribute('data-drag')).toBe(isDrag ? 'lifted' : null)

    fireEvent.pointerUp(window, { pointerId: 1, clientY: distance })
    fireEvent.click(grip('a'))

    expect(onHandleClick).toHaveBeenCalledTimes(isDrag ? 0 : 1)
  })

  it('swallows only the click that follows the drop', () => {
    const onHandleClick = vi.fn()
    render(<List onHandleClick={onHandleClick} />)

    dragRows(grip('a'), 1)
    fireEvent.click(grip('a'))
    expect(onHandleClick).not.toHaveBeenCalled()

    fireEvent.click(grip('a'))
    expect(onHandleClick).toHaveBeenCalledTimes(1)
  })

  it('leaves a click elsewhere alone, straight after the drop', () => {
    const onHandleClick = vi.fn()
    render(<List onHandleClick={onHandleClick} />)

    dragRows(grip('a'), 1)
    fireEvent.click(grip('c'))

    expect(onHandleClick).toHaveBeenCalledWith('c')
  })

  it('does not wait for a click that never comes, as after a finger drag', () => {
    const onHandleClick = vi.fn()
    render(<List onHandleClick={onHandleClick} />)

    vi.useFakeTimers()
    dragRows(grip('a'), 1, { pointerType: 'touch' })
    vi.advanceTimersByTime(0)
    fireEvent.click(grip('a'))

    expect(onHandleClick).toHaveBeenCalledTimes(1)
  })

  it('marks the dragged row and its handle lifted and the others sliding, until the drop', () => {
    render(<List />)
    expect(states('a', 'b', 'c', 'd')).toEqual([null, null, null, null])

    pressAndMove(grip('a'), 1)

    expect(states('a', 'b', 'c', 'd')).toEqual([
      'lifted',
      'sliding',
      'sliding',
      'sliding'
    ])
    expect(grip('a')).toHaveAttribute('data-drag', 'lifted')
    expect(grip('b')).not.toHaveAttribute('data-drag')

    release(1)

    expect(states('a', 'b', 'c', 'd')).toEqual([null, null, null, null])
    expect(grip('a')).not.toHaveAttribute('data-drag')
  })

  it('puts the row back on Escape, without the key reaching what the list sits in', () => {
    const onReorder = vi.fn()
    const onHandleClick = vi.fn()
    // Stands in for the drawer, which closes on an Escape it hears here.
    const onDocumentKeyDown = vi.fn()
    document.addEventListener('keydown', onDocumentKeyDown, true)
    render(<List onReorder={onReorder} onHandleClick={onHandleClick} />)

    pressAndMove(grip('a'), 2)
    const notCancelled = fireEvent.keyDown(document.body, { key: 'Escape' })

    expect(notCancelled).toBe(false)
    expect(onDocumentKeyDown).not.toHaveBeenCalled()
    expect(offsets('a', 'b', 'c', 'd')).toEqual(['', '', '', ''])
    expect(states('a', 'b', 'c', 'd')).toEqual([null, null, null, null])

    // The drag is over, so a second Escape is the drawer's to hear.
    expect(fireEvent.keyDown(document.body, { key: 'Escape' })).toBe(true)
    expect(onDocumentKeyDown).toHaveBeenCalledTimes(1)
    document.removeEventListener('keydown', onDocumentKeyDown, true)

    // The button is still down. Moving on, and letting go, must neither pick
    // the row up again nor count as a click on the handle.
    fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, clientY: 120 })
    expect(row('a').style.transform).toBe('')
    release(3)
    fireEvent.click(grip('a'))

    expect(onReorder).not.toHaveBeenCalled()
    expect(onHandleClick).not.toHaveBeenCalled()
    expect(rowOrder()).toEqual(['a', 'b', 'c', 'd'])
  })

  it('leaves Escape alone while nothing is being dragged', () => {
    render(<List />)

    fireEvent.pointerDown(grip('a'), { pointerId: 1, clientY: 0 })
    onTestFinished(() => {
      fireEvent.pointerUp(window, { pointerId: 1 })
    })

    expect(fireEvent.keyDown(document.body, { key: 'Escape' })).toBe(true)
  })

  it('drops nothing when the browser cancels the pointer', () => {
    const onReorder = vi.fn()
    render(<List onReorder={onReorder} />)

    pressAndMove(grip('a'), 2, { pointerType: 'touch' })
    fireEvent.pointerCancel(window, { pointerId: 1 })

    expect(onReorder).not.toHaveBeenCalled()
    expect(offsets('a', 'b', 'c', 'd')).toEqual(['', '', '', ''])
    expect(states('a', 'b', 'c', 'd')).toEqual([null, null, null, null])
  })

  it('ends a drag whose mouse button was let go where the page could not see', () => {
    const onReorder = vi.fn()
    render(<List onReorder={onReorder} />)

    pressAndMove(grip('a'), 2)
    // Back over the page with no button held: the release happened elsewhere.
    fireEvent.pointerMove(window, {
      pointerId: 1,
      pointerType: 'mouse',
      buttons: 0,
      clientY: 100
    })

    expect(onReorder).not.toHaveBeenCalled()
    expect(offsets('a', 'b', 'c', 'd')).toEqual(['', '', '', ''])

    // And the next press starts a drag of its own.
    dragRows(grip('b'), 1)
    expect(onReorder).toHaveBeenCalledWith('b', 'c')
  })

  // Only a mouse says a release was missed by reporting no button.
  it('keeps hold of a finger whose moves report no button', () => {
    const onReorder = vi.fn()
    render(<List onReorder={onReorder} />)

    dragRows(grip('a'), 2, { pointerType: 'touch', buttons: 0 })

    expect(onReorder).toHaveBeenCalledWith('a', 'c')
  })

  it('takes the pointer for the handle once the press is a drag, not before', () => {
    const capture = vi.fn()
    // jsdom has no pointer capture.
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', {
      configurable: true,
      value: capture
    })
    onTestFinished(() => {
      Reflect.deleteProperty(HTMLElement.prototype, 'setPointerCapture')
    })
    render(<List />)

    fireEvent.pointerDown(grip('a'), { pointerId: 7, clientY: 0 })
    // A press that stays a click keeps the pointer where the browser put it.
    expect(capture).not.toHaveBeenCalled()

    fireEvent.pointerMove(window, { pointerId: 7, buttons: 1, clientY: 40 })

    expect(capture).toHaveBeenCalledTimes(1)
    expect(capture).toHaveBeenCalledWith(7)
    expect(capture.mock.contexts[0]).toBe(grip('a'))
    fireEvent.pointerUp(window, { pointerId: 7, clientY: 40 })
  })

  it('follows only the pointer that pressed the handle', () => {
    const onReorder = vi.fn()
    render(<List onReorder={onReorder} />)

    fireEvent.pointerDown(grip('a'), { pointerId: 1, clientY: 0 })
    // A second finger, on another handle and then on the move.
    fireEvent.pointerDown(grip('c'), { pointerId: 2, clientY: 0 })
    fireEvent.pointerMove(window, { pointerId: 2, buttons: 1, clientY: 80 })
    expect(offsets('a', 'c')).toEqual(['', ''])
    fireEvent.pointerUp(window, { pointerId: 2, clientY: 80 })
    expect(onReorder).not.toHaveBeenCalled()

    fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, clientY: 40 })
    fireEvent.pointerUp(window, { pointerId: 1, clientY: 40 })

    expect(onReorder).toHaveBeenCalledTimes(1)
    expect(onReorder).toHaveBeenCalledWith('a', 'b')
  })

  it('starts no drag from a secondary mouse button', () => {
    render(<List />)

    fireEvent.pointerDown(grip('a'), { pointerId: 1, button: 2, clientY: 0 })
    fireEvent.pointerMove(window, { pointerId: 1, buttons: 2, clientY: 80 })

    expect(row('a').style.transform).toBe('')
  })

  describe('when the list goes away mid-drag', () => {
    it('reports nothing for a release that comes after', () => {
      const onReorder = vi.fn()
      const { unmount } = render(<List onReorder={onReorder} />)
      pressAndMove(grip('a'), 2)

      unmount()
      release(2)

      expect(onReorder).not.toHaveBeenCalled()
    })

    it('lets the next press through, though the first was never released', () => {
      const first = render(<List />)
      pressAndMove(grip('a'), 2)
      first.unmount()

      const onReorder = vi.fn()
      render(<List onReorder={onReorder} />)
      dragRows(grip('a'), 1)

      expect(onReorder).toHaveBeenCalledTimes(1)
      expect(onReorder).toHaveBeenCalledWith('a', 'b')
    })

    it('stops following the pointer on the next frame', () => {
      const cancelFrame = vi.spyOn(window, 'cancelAnimationFrame')
      const { unmount } = render(<List />)
      vi.useFakeTimers()
      pressAndMove(grip('a'), 2)
      const detached = row('a')

      unmount()
      cancelFrame.mockClear()
      vi.advanceTimersToNextFrame()

      // Let go of: no frame is asked for again, and the row is as it was.
      expect(cancelFrame).toHaveBeenCalledTimes(1)
      expect(detached.style.transform).toBe('')
      expect(detached).not.toHaveAttribute('data-drag')
    })
  })

  describe('scrolling while dragging', () => {
    const ids = Array.from({ length: 12 }, (_, index) => `r${index}`)

    // A box 200px tall showing 480px of rows, as the phone drawer's list is.
    const makeScroller = (element: HTMLElement) => {
      element.getBoundingClientRect = () => ({ top: 0, bottom: 200 }) as DOMRect
      Object.defineProperty(element, 'scrollHeight', { value: 480 })
      Object.defineProperty(element, 'clientHeight', { value: 200 })
    }

    const runFrame = () => vi.advanceTimersToNextFrame()

    it('scrolls the box the list scrolls in while the pointer rests near its edge', () => {
      render(<List ids={ids} wrapperStyle={{ overflowY: 'auto' }} />)
      const scroller = screen.getByTestId('wrapper')
      makeScroller(scroller)

      vi.useFakeTimers()
      // 170px down: inside the bottom 48px of the 200px box.
      pressAndMove(grip('r0'), 170 / ROW_HEIGHT)
      expect(scroller.scrollTop).toBe(0)
      expect(row('r0').style.transform).toBe('translateY(170px)')

      runFrame()
      runFrame()

      // The box scrolled, and the row moved with it to stay under a pointer
      // that has not moved.
      expect(scroller.scrollTop).toBeGreaterThan(0)
      expect(row('r0').style.transform).toBe(
        `translateY(${170 + scroller.scrollTop}px)`
      )
    })

    it('scrolls the box back up while the pointer rests near its top edge', () => {
      render(<List ids={ids} wrapperStyle={{ overflowY: 'auto' }} />)
      const scroller = screen.getByTestId('wrapper')
      makeScroller(scroller)
      scroller.scrollTop = 200

      vi.useFakeTimers()
      // 10px below the top of the box: inside its top 48px.
      pressAndMove(grip('r8'), 10 / ROW_HEIGHT)
      runFrame()
      runFrame()

      expect(scroller.scrollTop).toBeLessThan(200)
      // The row moved with it, to stay under the pointer.
      expect(
        parseFloat(row('r8').style.transform.slice('translateY('.length))
      ).toBeCloseTo(10 + scroller.scrollTop - 200)
    })

    it('scrolls by the time each frame took, never by more than 50ms of it', () => {
      // Frames run by hand, at the times given.
      const frames: FrameRequestCallback[] = []
      vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) =>
        frames.push(frame)
      )
      vi.stubGlobal('cancelAnimationFrame', () => undefined)
      onTestFinished(() => {
        vi.unstubAllGlobals()
      })
      const frameAt = (now: number) => frames.shift()?.(now)
      render(<List ids={ids} wrapperStyle={{ overflowY: 'auto' }} />)
      const scroller = screen.getByTestId('wrapper')
      makeScroller(scroller)
      pressAndMove(grip('r0'), 170 / ROW_HEIGHT)

      // The first frame only starts the clock, however long the page has
      // been open: the list must not lurch as a drag begins.
      frameAt(60_000)
      expect(scroller.scrollTop).toBe(0)

      frameAt(60_010)
      const tenMilliseconds = scroller.scrollTop
      expect(tenMilliseconds).toBeGreaterThan(0)

      // Two seconds late, as after a stalled tab: counted as 50ms.
      frameAt(62_010)
      expect(scroller.scrollTop - tenMilliseconds).toBeCloseTo(
        5 * tenMilliseconds
      )
    })

    it('leaves the box alone while the pointer is clear of its edges', () => {
      render(<List ids={ids} wrapperStyle={{ overflowY: 'auto' }} />)
      const scroller = screen.getByTestId('wrapper')
      makeScroller(scroller)

      vi.useFakeTimers()
      pressAndMove(grip('r0'), 100 / ROW_HEIGHT)
      runFrame()
      runFrame()

      expect(scroller.scrollTop).toBe(0)
    })

    it('scrolls the page for a list in the page flow, and not for one pinned to the window', () => {
      const page = document.documentElement
      // jsdom has no scrolling element of its own.
      Object.defineProperty(document, 'scrollingElement', {
        configurable: true,
        get: () => page
      })
      // A scrolled page's own box runs far past the window both ways: the
      // edges that count are the window's.
      page.getBoundingClientRect = () =>
        ({ top: -500, bottom: 5000 }) as DOMRect
      onTestFinished(() => {
        Reflect.deleteProperty(document, 'scrollingElement')
        Reflect.deleteProperty(page, 'getBoundingClientRect')
        page.scrollTop = 0
      })
      const nearWindowBottom = (window.innerHeight - 10) / ROW_HEIGHT

      const inFlow = render(<List ids={ids} />)
      vi.useFakeTimers()
      pressAndMove(grip('r0'), nearWindowBottom)
      runFrame()
      runFrame()
      expect(page.scrollTop).toBeGreaterThan(0)
      release(nearWindowBottom)
      vi.useRealTimers()
      inFlow.unmount()
      page.scrollTop = 0

      // The desktop sidebar: fixed to the window, with every row in view.
      render(<List ids={ids} wrapperStyle={{ position: 'fixed' }} />)
      vi.useFakeTimers()
      pressAndMove(grip('r0'), nearWindowBottom)
      runFrame()
      runFrame()

      expect(page.scrollTop).toBe(0)
    })
  })
})
