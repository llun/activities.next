import { fireEvent } from '@testing-library/react'
import { vi } from 'vitest'

/** The height `layOutRows` gives every element. */
export const ROW_HEIGHT = 40

/**
 * jsdom lays nothing out: every element measures 0 by 0, so a dragged row has
 * nowhere to go. This gives each element the box of its place among its
 * siblings, `ROW_HEIGHT` tall and stacked from the top. Undo it with
 * `vi.restoreAllMocks()`.
 */
export const layOutRows = () =>
  vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockImplementation(function (this: HTMLElement) {
      const siblings = Array.from(this.parentElement?.children ?? [])
      const top = Math.max(siblings.indexOf(this), 0) * ROW_HEIGHT
      return {
        x: 0,
        y: top,
        top,
        bottom: top + ROW_HEIGHT,
        left: 0,
        right: 200,
        width: 200,
        height: ROW_HEIGHT,
        toJSON: () => ({})
      }
    })

const pointer = (init: PointerEventInit): PointerEventInit => ({
  pointerId: 1,
  pointerType: 'mouse',
  button: 0,
  buttons: 1,
  ...init
})

/** Presses `handle` and moves the pointer `rows` rows down (negative: up). */
export const pressAndMove = (
  handle: Element,
  rows: number,
  init: PointerEventInit = {}
) => {
  fireEvent.pointerDown(handle, pointer({ ...init, clientY: 0 }))
  fireEvent.pointerMove(
    window,
    pointer({ ...init, clientY: rows * ROW_HEIGHT })
  )
}

/** Lets go of the pointer `rows` rows from where `pressAndMove` pressed. */
export const release = (rows: number, init: PointerEventInit = {}) =>
  fireEvent.pointerUp(
    window,
    pointer({ ...init, buttons: 0, clientY: rows * ROW_HEIGHT })
  )

/** A whole drag: press `handle`, move `rows` rows, let go. */
export const dragRows = (
  handle: Element,
  rows: number,
  init: PointerEventInit = {}
) => {
  pressAndMove(handle, rows, init)
  release(rows, init)
}
