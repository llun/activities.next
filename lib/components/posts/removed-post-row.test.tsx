/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'

import { createDeferred } from '@/lib/testing/deferred'

import { RemovedPostRow } from './removed-post-row'

describe('RemovedPostRow', () => {
  it('says what happened and runs Undo once while it is busy', async () => {
    const deferred = createDeferred<void>()
    const onUndo = vi.fn(() => deferred.promise)
    render(
      <RemovedPostRow
        message="Removed from liked posts."
        failureMessage="Couldn’t like it again."
        onUndo={onUndo}
      />
    )

    expect(screen.getByRole('status')).toHaveTextContent(
      'Removed from liked posts.'
    )
    const undo = screen.getByRole('button', { name: 'Undo' })
    fireEvent.click(undo)
    fireEvent.click(undo)
    expect(onUndo).toHaveBeenCalledTimes(1)
    expect(undo).toHaveAttribute('aria-busy', 'true')
    await act(async () => deferred.resolve())
  })

  it('takes focus that fell back to the page, so the keyboard is not lost', () => {
    render(
      <RemovedPostRow
        message="Removed from saved posts."
        failureMessage="Couldn’t save it again."
        onUndo={vi.fn()}
      />
    )
    expect(screen.getByRole('button', { name: 'Undo' })).toHaveFocus()
  })

  it('leaves focus where it is when something still holds it', () => {
    const other = document.createElement('button')
    document.body.append(other)
    other.focus()
    render(
      <RemovedPostRow
        message="Removed from saved posts."
        failureMessage="Couldn’t save it again."
        onUndo={vi.fn()}
      />
    )
    expect(other).toHaveFocus()
    other.remove()
  })

  it('says when Undo failed and lets it be pressed again', async () => {
    const onUndo = vi.fn().mockRejectedValueOnce(new Error('offline'))
    render(
      <RemovedPostRow
        message="Removed from saved posts."
        failureMessage="Couldn’t save it again."
        onUndo={onUndo}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn’t save it again. Try again.'
    )
    expect(screen.getByRole('button', { name: 'Undo' })).not.toHaveAttribute(
      'aria-busy'
    )
  })
})
