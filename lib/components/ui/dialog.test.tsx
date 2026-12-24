/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { type ReactNode, useRef, useState } from 'react'
import { describe, expect, it } from 'vitest'

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogPortal,
  DialogSurface,
  DialogTitle
} from './dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from './dropdown-menu'

const renderDialog = (className?: string) =>
  render(
    <Dialog open>
      <DialogContent className={className}>
        <DialogTitle>Title</DialogTitle>
        <DialogDescription>Description</DialogDescription>
      </DialogContent>
    </Dialog>
  )

describe('DialogContent', () => {
  it('sits on the card surface in dark mode, square, flat with border-overlay-border and 440 px default width', () => {
    renderDialog()
    const content = screen.getByRole('dialog')
    expect(content).toHaveClass(
      'bg-background',
      'dark:bg-card',
      'rounded-none',
      'border-overlay-border',
      'sm:max-w-[440px]'
    )
    // One call per class: `.not.toHaveClass(a, b)` passes when EITHER is
    // absent, so a stale default left beside the new one would go unnoticed.
    expect(content).not.toHaveClass('rounded-2xl')
    expect(content).not.toHaveClass('rounded-lg')
    expect(content).not.toHaveClass('shadow-lg')
    expect(content).not.toHaveClass('sm:max-w-lg')
  })

  it('lets a dialog that sets its own width keep it', () => {
    renderDialog('sm:max-w-lg')
    const content = screen.getByRole('dialog')
    expect(content).toHaveClass('sm:max-w-lg')
    expect(content).not.toHaveClass('sm:max-w-[440px]')
  })
})

describe('DialogFooter', () => {
  it('is a plain button row by default, with no rule', () => {
    render(<DialogFooter data-testid="footer">Buttons</DialogFooter>)
    const footer = screen.getByTestId('footer')
    expect(footer).toHaveClass('sm:justify-end')
    expect(footer).not.toHaveClass('border-t')
    expect(footer).not.toHaveClass('-mx-6')
  })

  it('runs its one rule edge to edge of the dialog when separated', () => {
    render(
      <DialogFooter separated data-testid="footer">
        Buttons
      </DialogFooter>
    )
    expect(screen.getByTestId('footer')).toHaveClass(
      '-mx-6',
      '-mb-6',
      'border-t',
      'px-6',
      'py-4'
    )
  })
})

describe('focus after a dialog that opened from state closes', () => {
  const Opener = ({
    name,
    children,
    keepButton = true,
    onCloseAutoFocus
  }: {
    name: string
    children?: ReactNode
    keepButton?: boolean
    onCloseAutoFocus?: (event: Event) => void
  }) => {
    const [open, setOpen] = useState(false)
    return (
      <>
        {keepButton || !open ? (
          <button onClick={() => setOpen(true)}>Open {name}</button>
        ) : null}
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent
            aria-describedby={undefined}
            onCloseAutoFocus={onCloseAutoFocus}
          >
            <DialogTitle>{name}</DialogTitle>
            {children}
          </DialogContent>
        </Dialog>
      </>
    )
  }
  const button = (name: string) => screen.getByRole('button', { name })
  const press = (element: HTMLElement) => {
    // A browser focuses the button it clicks.
    element.focus()
    fireEvent.click(element)
  }
  const escape = () =>
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  const closed = (name: string) =>
    waitFor(() =>
      expect(screen.queryByRole('dialog', { name })).not.toBeInTheDocument()
    )
  // The focus scope gives focus back in a timeout of its own.
  const settled = () => new Promise((resolve) => setTimeout(resolve, 10))

  it('goes back to the control that opened it, one dialog at a time', async () => {
    render(
      <Opener name="outer">
        <Opener name="inner" />
      </Opener>
    )
    press(button('Open outer'))
    press(button('Open inner'))
    escape()
    await closed('inner')
    await waitFor(() => expect(button('Open inner')).toHaveFocus())

    escape()
    await closed('outer')
    await waitFor(() => expect(button('Open outer')).toHaveFocus())
  })

  it('goes back from a dialog whose field takes focus as it opens', async () => {
    render(
      <Opener name="form">
        <input autoFocus aria-label="Name" />
      </Opener>
    )
    press(button('Open form'))
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveFocus()
    escape()
    await waitFor(() => expect(button('Open form')).toHaveFocus())
  })

  it('goes back from a sheet with a look of its own', async () => {
    const Sheet = () => {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button onClick={() => setOpen(true)}>Open sheet</button>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogPortal>
              <DialogSurface aria-describedby={undefined}>
                <DialogTitle>Sheet</DialogTitle>
                <button>Inside</button>
              </DialogSurface>
            </DialogPortal>
          </Dialog>
        </>
      )
    }
    render(<Sheet />)
    press(button('Open sheet'))
    escape()
    await waitFor(() => expect(button('Open sheet')).toHaveFocus())
  })

  it('goes back to the button of the menu whose row opened it', async () => {
    const Page = () => {
      const [open, setOpen] = useState(false)
      return (
        <>
          <DropdownMenu>
            <DropdownMenuTrigger>More</DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>Folders</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <DropdownMenuItem onSelect={() => setOpen(true)}>
                    New folder
                  </DropdownMenuItem>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuItem onSelect={() => setOpen(true)}>
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent aria-describedby={undefined}>
              <DialogTitle>From a menu</DialogTitle>
            </DialogContent>
          </Dialog>
        </>
      )
    }
    render(<Page />)
    const pick = async (row: string) => {
      const item = await screen.findByRole('menuitem', { name: row })
      act(() => item.focus())
      fireEvent.keyDown(item, { key: 'Enter' })
    }
    for (const rows of [['Delete'], ['Folders', 'New folder']]) {
      fireEvent.keyDown(button('More'), { key: 'Enter' })
      for (const row of rows) await pick(row)
      await screen.findByRole('dialog')
      await settled()
      expect(button('Close')).toHaveFocus()
      escape()
      await closed('From a menu')
      await waitFor(() => expect(button('More')).toHaveFocus())
    }
  })

  it('leaves focus to a dialog that places it itself', async () => {
    render(
      <>
        <button>Elsewhere</button>
        <Opener
          name="own"
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            button('Elsewhere').focus()
          }}
        />
      </>
    )
    press(button('Open own'))
    escape()
    await waitFor(() => expect(button('Elsewhere')).toHaveFocus())
    await settled()
    expect(button('Elsewhere')).toHaveFocus()
  })

  it('leaves focus where the page moved it while the dialog closed', async () => {
    const Page = () => {
      const nextRef = useRef<HTMLButtonElement>(null)
      const [open, setOpen] = useState(false)
      return (
        <>
          <button onClick={() => setOpen(true)}>Open page</button>
          <button ref={nextRef}>Next step</button>
          <Dialog
            open={open}
            onOpenChange={(next) => {
              // As a page does that focuses the next field after a pick.
              setTimeout(() => nextRef.current?.focus())
              setOpen(next)
            }}
          >
            <DialogContent aria-describedby={undefined}>
              <DialogTitle>Page</DialogTitle>
            </DialogContent>
          </Dialog>
        </>
      )
    }
    render(<Page />)
    press(button('Open page'))
    escape()
    await closed('Page')
    await settled()
    expect(button('Next step')).toHaveFocus()
  })

  it('does not reach for a control that went away', async () => {
    render(<Opener name="gone" keepButton={false} />)
    press(button('Open gone'))
    escape()
    await closed('gone')
    await settled()
    expect(document.body).toHaveFocus()
  })
})
