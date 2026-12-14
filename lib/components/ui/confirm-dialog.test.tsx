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
import { useRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createDeferred } from '@/lib/testing/deferred'

import { ConfirmDialog, type ConfirmDialogProps } from './confirm-dialog'

afterEach(cleanup)

const Harness = ({
  onConfirm,
  withReturnRef = false,
  ...props
}: Partial<Omit<ConfirmDialogProps, 'onConfirm'>> & {
  onConfirm: (close: () => void) => void | Promise<unknown>
  withReturnRef?: boolean
}) => {
  const [open, setOpen] = useState(false)
  const returnRef = useRef<HTMLButtonElement>(null)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Delete
      </button>
      <button type="button" ref={returnRef}>
        Elsewhere
      </button>
      <ConfirmDialog
        open={open}
        title="Delete filter “Spoilers”?"
        description="Posts it hides show again."
        confirmLabel="Delete filter"
        destructive
        {...props}
        returnFocusRef={withReturnRef ? returnRef : undefined}
        onCancel={() => setOpen(false)}
        onConfirm={() => onConfirm(() => setOpen(false))}
      />
    </>
  )
}

const openDialog = () => {
  const trigger = screen.getByRole('button', { name: 'Delete' })
  trigger.focus()
  fireEvent.click(trigger)
  return trigger
}

describe('ConfirmDialog', () => {
  it('names the thing, says the consequence and offers Cancel and a destructive verb', () => {
    render(<Harness onConfirm={vi.fn()} />)
    openDialog()

    const dialog = screen.getByRole('dialog', {
      name: 'Delete filter “Spoilers”?'
    })
    expect(dialog).toHaveAccessibleDescription('Posts it hides show again.')
    expect(dialog).toHaveClass('sm:max-w-[440px]')
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Delete filter' })
    ).toHaveAttribute('data-variant', 'destructive')
  })

  it('runs nothing on Cancel and returns focus to the trigger', async () => {
    const onConfirm = vi.fn()
    render(<Harness onConfirm={onConfirm} />)
    const trigger = openDialog()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    )
    expect(onConfirm).not.toHaveBeenCalled()
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it('stays open and busy while the action runs, then the caller closes it', async () => {
    const deferred = createDeferred<void>()
    render(
      <Harness
        onConfirm={async (close) => {
          await deferred.promise
          close()
        }}
      />
    )
    openDialog()

    fireEvent.click(screen.getByRole('button', { name: 'Delete filter' }))
    const confirm = screen.getByRole('button', { name: 'Delete filter' })
    expect(confirm).toHaveAttribute('aria-busy', 'true')
    expect(confirm).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()

    // Escape does not close a dialog whose action is still running.
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    await act(async () => deferred.resolve())
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    )
  })

  it('runs the action once however often the busy button is pressed', async () => {
    const deferred = createDeferred<void>()
    const onConfirm = vi.fn(() => deferred.promise)
    render(<Harness onConfirm={onConfirm} />)
    openDialog()

    fireEvent.click(screen.getByRole('button', { name: 'Delete filter' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete filter' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    await act(async () => deferred.resolve())
  })

  it('shows a failure as an Alert inside the dialog and stays open', async () => {
    render(
      <Harness
        onConfirm={async () => {
          throw new Error('The server said no.')
        }}
      />
    )
    openDialog()

    fireEvent.click(screen.getByRole('button', { name: 'Delete filter' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Couldn’t delete filter')
    expect(alert).toHaveTextContent('The server said no.')
    expect(screen.getByRole('dialog')).toContainElement(alert)
    expect(
      screen.getByRole('button', { name: 'Delete filter' })
    ).not.toHaveAttribute('aria-busy')
  })

  it('reopens without the last failure', async () => {
    render(
      <Harness
        onConfirm={async () => {
          throw new Error('The server said no.')
        }}
      />
    )
    openDialog()
    fireEvent.click(screen.getByRole('button', { name: 'Delete filter' }))
    await screen.findByRole('alert')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    openDialog()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('uses errorTitle for the Alert when given', async () => {
    render(
      <Harness
        errorTitle="Couldn’t remove the relay"
        onConfirm={() => {
          throw new Error('Nope')
        }}
      />
    )
    openDialog()
    fireEvent.click(screen.getByRole('button', { name: 'Delete filter' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn’t remove the relay'
    )
  })

  it('closes straight away for a synchronous action the caller closes', async () => {
    render(<Harness onConfirm={(close) => close()} />)
    openDialog()
    fireEvent.click(screen.getByRole('button', { name: 'Delete filter' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    )
  })

  it('keeps the confirm button disabled while confirmDisabled is set', () => {
    render(<Harness onConfirm={vi.fn()} confirmDisabled />)
    openDialog()
    expect(screen.getByRole('button', { name: 'Delete filter' })).toBeDisabled()
  })

  it('sends focus to returnFocusRef when the trigger is gone', async () => {
    render(<Harness onConfirm={vi.fn()} withReturnRef />)
    openDialog()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Elsewhere' })).toHaveFocus()
    )
  })

  it('moves focus to the next row when the confirmed delete removes the opener', async () => {
    const Rows = () => {
      const [rows, setRows] = useState(['a', 'b'])
      const [asking, setAsking] = useState<string | null>(null)
      return (
        <>
          <h2>Filters</h2>
          <ul>
            {rows.map((row) => (
              <li key={row}>
                <button type="button" onClick={() => setAsking(row)}>
                  Delete {row}
                </button>
              </li>
            ))}
          </ul>
          <ConfirmDialog
            open={asking !== null}
            title="Delete filter?"
            confirmLabel="Delete filter"
            onCancel={() => setAsking(null)}
            onConfirm={() => {
              setRows((current) => current.filter((row) => row !== asking))
              setAsking(null)
            }}
          />
        </>
      )
    }
    render(<Rows />)
    const first = screen.getByRole('button', { name: 'Delete a' })
    first.focus()
    fireEvent.click(first)
    fireEvent.click(screen.getByRole('button', { name: 'Delete filter' }))

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Delete b' })).toHaveFocus()
    )
  })

  it('runs a synchronous confirm once, even when pressed again while it animates out', () => {
    // Radix keeps closing content mounted while an exit animation runs; jsdom
    // has none, so report one for closed content.
    const realGetComputedStyle = window.getComputedStyle
    const spy = vi
      .spyOn(window, 'getComputedStyle')
      .mockImplementation((element, pseudo) => {
        const style = realGetComputedStyle(element, pseudo)
        // Read lazily: Radix keeps the style object from mount and reads it
        // again once the state turns closed.
        return new Proxy(style, {
          get: (target, key) => {
            if (key === 'animationName') {
              return (element as HTMLElement).dataset?.state === 'closed'
                ? 'exit'
                : 'none'
            }
            const value = Reflect.get(target, key, target)
            return typeof value === 'function' ? value.bind(target) : value
          }
        })
      })
    try {
      const onConfirm = vi.fn((close: () => void) => close())
      render(<Harness onConfirm={onConfirm} />)
      openDialog()
      const confirm = screen.getByRole('button', { name: 'Delete filter' })
      fireEvent.click(confirm)
      expect(confirm).toBeInTheDocument()
      fireEvent.click(confirm)
      expect(onConfirm).toHaveBeenCalledTimes(1)
    } finally {
      spy.mockRestore()
    }
  })

  it('renders extra content between the description and the buttons', () => {
    render(
      <Harness onConfirm={vi.fn()}>
        <p>Type the handle to confirm.</p>
      </Harness>
    )
    openDialog()
    expect(screen.getByText('Type the handle to confirm.')).toBeInTheDocument()
  })
})
