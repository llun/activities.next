/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'

import { createDeferred } from '@/lib/testing/deferred'

import { RemovedPostRow } from './removed-post-row'

describe('RemovedPostRow', () => {
  it('says what happened and runs Undo once while it is busy', async () => {
    const deferred = createDeferred<void>()
    const onUndo = vi.fn(() => deferred.promise)
    render(
      <RemovedPostRow
        restoreFocusTo="like"
        rowStatusId="post-1"
        message="Removed from liked posts."
        failureMessage="Couldn’t like it again."
        onUndo={onUndo}
      />
    )

    expect(screen.getByRole('status')).toHaveTextContent(
      'Removed from liked posts.'
    )
    const undo = screen.getByRole('button', { name: 'Undo' })
    expect(undo).toHaveAccessibleDescription('Removed from liked posts.')
    fireEvent.click(undo)
    fireEvent.click(undo)
    expect(onUndo).toHaveBeenCalledTimes(1)
    expect(undo).toHaveAttribute('aria-busy', 'true')
    await act(async () => deferred.resolve())
  })

  it('takes focus that fell back to the page, so the keyboard is not lost', () => {
    render(
      <RemovedPostRow
        restoreFocusTo="bookmark"
        rowStatusId="post-1"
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
        restoreFocusTo="bookmark"
        rowStatusId="post-1"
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
        restoreFocusTo="bookmark"
        rowStatusId="post-1"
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

  it("moves focus to the restored post's button after Undo", async () => {
    const Harness = () => {
      const [removed, setRemoved] = useState(true)
      return (
        <ul>
          <li>first</li>
          {removed ? (
            <RemovedPostRow
              restoreFocusTo="like"
              rowStatusId="post-1"
              message="Removed from liked posts."
              failureMessage="Couldn’t like it again."
              onUndo={async () => setRemoved(false)}
            />
          ) : (
            <li data-status-id="post-1">
              <button type="button">Reply</button>
              <button type="button" data-post-action="like">
                Unlike
              </button>
            </li>
          )}
        </ul>
      )
    }
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Unlike' })).toHaveFocus()
    )
  })

  it('leaves focus alone when the person moved on while Undo ran', async () => {
    const deferred = createDeferred<void>()
    const Harness = () => {
      const [removed, setRemoved] = useState(true)
      return (
        <ul>
          {removed ? (
            <RemovedPostRow
              restoreFocusTo="like"
              rowStatusId="post-1"
              message="Removed from liked posts."
              failureMessage="Couldn’t like it again."
              onUndo={async () => {
                await deferred.promise
                setRemoved(false)
              }}
            />
          ) : (
            <li data-status-id="post-1">
              <button type="button" data-post-action="like">
                Unlike
              </button>
            </li>
          )}
          <li>
            <input aria-label="Search" />
          </li>
        </ul>
      )
    }
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    const search = screen.getByRole('textbox', { name: 'Search' })
    search.focus()
    await act(async () => deferred.resolve())
    await screen.findByRole('button', { name: 'Unlike' })
    await new Promise((resolve) => requestAnimationFrame(resolve))
    expect(search).toHaveFocus()
  })
})
