/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useRef, useState } from 'react'

import { searchAccounts } from '@/lib/client'
import { Dialog, DialogContent, DialogTitle } from '@/lib/components/ui/dialog'
import { createDeferred } from '@/lib/testing/deferred'
import type { Account } from '@/lib/types/mastodon/account'

import { LazyMentionSuggestions } from './LazyMentionSuggestions'
import { MENTION_SEARCH_DEBOUNCE_MS } from './MentionSuggestions'

vi.mock('@/lib/client', () => ({ searchAccounts: vi.fn() }))

const searchMock = vi.mocked(searchAccounts)

const account = (acct: string, name = '') =>
  ({
    id: acct,
    acct,
    username: acct.split('@')[0],
    display_name: name,
    avatar: ''
  }) as unknown as Account

const owls = [
  account('owl-one', 'Owl One'),
  account('owl-two@far.test', 'Owl Two'),
  account('owl-three@far.test', 'Owl Three')
]

const onKeyDown = vi.fn()

const Composer = ({
  initial = '',
  isVisible
}: {
  initial?: string
  isVisible?: boolean
}) => {
  const ref = useRef<HTMLTextAreaElement>(null)
  const [text, setText] = useState(initial)
  return (
    <>
      <textarea
        ref={ref}
        aria-label="Post text"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <LazyMentionSuggestions
        textareaRef={ref}
        authorDomain={window.location.host}
        isVisible={isVisible}
      />
      <button type="button">Elsewhere</button>
    </>
  )
}

const box = () => screen.getByLabelText<HTMLTextAreaElement>('Post text')

/** Types as a browser does: the value and caret first, then `input`. */
const type = (value: string, init: InputEventInit = {}, caret?: number) => {
  const textarea = box()
  act(() => textarea.focus())
  Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    'value'
  )!.set!.call(textarea, value)
  textarea.setSelectionRange(caret ?? value.length, caret ?? value.length)
  act(() => {
    textarea.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        inputType: 'insertText',
        ...init
      })
    )
  })
}

const press = (key: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(box(), { key, code: key, ...init })

const options = () =>
  screen.queryAllByRole('option').map((option) => option.textContent)

const openList = async (text = '@owl') => {
  type(text)
  await screen.findByRole('listbox', { name: 'People' })
}

const active = () =>
  document.getElementById(box().getAttribute('aria-activedescendant') ?? '')

describe('MentionSuggestions', () => {
  beforeAll(async () => {
    await import('./MentionSuggestions')
  })

  beforeEach(() => {
    vi.clearAllMocks()
    searchMock.mockResolvedValue(owls)
    global.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  })

  it('suggests people the server knows for the typed handle', async () => {
    render(<Composer />)
    await openList('Hi @owl')

    expect(searchMock).toHaveBeenCalledTimes(1)
    expect(searchMock).toHaveBeenCalledWith(
      expect.objectContaining({ q: 'owl', resolve: false })
    )
    expect(options()).toEqual([
      expect.stringContaining('Owl One'),
      expect.stringContaining('Owl Two'),
      expect.stringContaining('Owl Three')
    ])
    expect(screen.getByRole('status')).toHaveTextContent('3 people found')
  })

  it('waits for a pause in typing before it asks', async () => {
    render(<Composer />)
    await openList('@o')
    searchMock.mockClear()

    vi.useFakeTimers()
    try {
      type('@ow')
      act(() => void vi.advanceTimersByTime(MENTION_SEARCH_DEBOUNCE_MS - 1))
      type('@owl')
      act(() => void vi.advanceTimersByTime(MENTION_SEARCH_DEBOUNCE_MS - 1))
      expect(searchMock).not.toHaveBeenCalled()
      await act(() => vi.advanceTimersByTimeAsync(1))
      expect(searchMock).toHaveBeenCalledTimes(1)
      expect(searchMock).toHaveBeenCalledWith(
        expect.objectContaining({ q: 'owl' })
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('drops an answer that comes after the text moved on', async () => {
    const late = createDeferred<Account[]>()
    searchMock.mockReturnValueOnce(late.promise)
    render(<Composer />)
    type('@owl')
    await waitFor(() => expect(searchMock).toHaveBeenCalledTimes(1))

    searchMock.mockResolvedValue([account('heron', 'Heron')])
    type('@her')
    await waitFor(() => expect(options()).toHaveLength(1))
    await act(async () => late.resolve(owls))

    expect(options()).toEqual([expect.stringContaining('Heron')])
    expect(searchMock.mock.calls[0][0].signal?.aborted).toBe(true)
  })

  it('shows five at most, and nobody found by their bio alone', async () => {
    searchMock.mockResolvedValue([
      account('heron', 'Heron'),
      ...Array.from({ length: 8 }, (_, index) => account(`owl-${index}`))
    ])
    render(<Composer />)
    await openList()
    expect(options()).toHaveLength(5)
    expect(options().join()).not.toContain('Heron')
  })

  it('names the list and the chosen person while open, and stays a text box', async () => {
    render(<Composer />)
    expect(box()).not.toHaveAttribute('role')
    await openList()

    const list = screen.getByRole('listbox', { name: 'People' })
    // A combobox is one line, and a textarea may not take the role.
    expect(box()).not.toHaveAttribute('role')
    expect(box()).toHaveAttribute('aria-autocomplete', 'list')
    expect(box()).toHaveAttribute('aria-controls', list.id)
    expect(active()).toHaveTextContent('Owl One')
    expect(active()).toHaveAttribute('aria-selected', 'true')
    expect(box()).toHaveFocus()

    press('Escape')
    await waitFor(() =>
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    )
    expect(box()).not.toHaveAttribute('aria-controls')
    expect(box()).not.toHaveAttribute('aria-activedescendant')
  })

  it('moves with Up and Down, around the ends', async () => {
    render(<Composer />)
    await openList()
    press('ArrowDown')
    expect(active()).toHaveTextContent('Owl Two')
    press('ArrowUp')
    press('ArrowUp')
    expect(active()).toHaveTextContent('Owl Three')
    press('ArrowDown')
    expect(active()).toHaveTextContent('Owl One')
    expect(onKeyDown).not.toHaveBeenCalled()
  })

  it.each(['Enter', 'Tab'])(
    'puts the chosen handle in with %s',
    async (key) => {
      render(<Composer />)
      const text = 'Hi @owl, look'
      type(text, {}, 'Hi @owl'.length)
      await screen.findByRole('listbox')
      press('ArrowDown')
      expect(press(key)).toBe(false)

      const written = 'Hi @owl-two@far.test '
      expect(box()).toHaveValue(`${written}, look`)
      expect(box().selectionStart).toBe(written.length)
      expect(box()).toHaveFocus()
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()

      // Answered: the list stays away until another handle is begun.
      searchMock.mockClear()
      await act(() => new Promise((done) => setTimeout(done, 250)))
      expect(searchMock).not.toHaveBeenCalled()
    }
  )

  it('picks with the pointer, and adds no second space', async () => {
    render(<Composer />)
    type('@owl there', {}, 4)
    await screen.findByRole('listbox')
    const option = screen.getByRole('option', { name: /Owl One/ })
    // The press must not take focus from the text.
    expect(fireEvent.mouseDown(option)).toBe(false)
    fireEvent.click(option)
    expect(box()).toHaveValue('@owl-one there')
  })

  it('types through the browser, which keeps its undo', async () => {
    const execCommand = vi.fn(() => true)
    document.execCommand = execCommand
    try {
      render(<Composer />)
      await openList('Hi @owl')
      press('Enter')
      expect(execCommand).toHaveBeenCalledWith('insertText', false, '@owl-one ')
      expect([box().selectionStart, box().selectionEnd]).toEqual([3, 7])
    } finally {
      delete (document as Partial<Document>).execCommand
    }
  })

  it('leaves Enter alone while closed, and Cmd/Ctrl+Enter always', async () => {
    render(<Composer />)
    type('Hello')
    expect(press('Enter')).toBe(true)
    expect(onKeyDown).toHaveBeenCalledTimes(1)

    await openList()
    onKeyDown.mockClear()
    expect(press('Enter', { ctrlKey: true })).toBe(true)
    expect(press('Enter', { metaKey: true })).toBe(true)
    expect(onKeyDown).toHaveBeenCalledTimes(2)
    expect(box()).toHaveValue('@owl')
  })

  it('stays closed after Escape until another handle is begun', async () => {
    render(<Composer />)
    await openList()
    press('Escape')
    expect(onKeyDown).not.toHaveBeenCalled()
    searchMock.mockClear()
    type('@owl-')
    await act(() => new Promise((done) => setTimeout(done, 250)))
    expect(searchMock).not.toHaveBeenCalled()

    await openList('@owl- and @ow')
  })

  it('closes when the text loses focus', async () => {
    render(<Composer />)
    await openList()
    act(() => screen.getByRole('button', { name: 'Elsewhere' }).focus())
    await waitFor(() =>
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    )
  })

  it('gives each person an id of their own, wherever they stand', async () => {
    render(<Composer />)
    await openList('@ow')
    const id = active()?.id
    expect(active()).toHaveTextContent('Owl One')
    // As many people as before, another one first.
    searchMock.mockResolvedValue([
      account('owl-new', 'Owl New'),
      owls[1],
      owls[2]
    ])
    type('@owl')
    await waitFor(() => expect(active()).toHaveTextContent('Owl New'))
    expect(options()).toHaveLength(3)
    expect(active()?.id).not.toBe(id)
  })

  it('closes when the composer goes out of sight without a blur', async () => {
    const { rerender } = render(<Composer isVisible />)
    await openList()
    rerender(<Composer isVisible={false} />)
    await waitFor(() =>
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    )
    expect(box()).not.toHaveAttribute('aria-controls')
    // Escape is the page's again.
    expect(fireEvent.keyDown(document.body, { key: 'Escape' })).toBe(true)
  })

  it('leaves an input method alone until it is done', async () => {
    render(<Composer />)
    await openList()
    // Its own Enter, while the list is open.
    press('Enter', { isComposing: true })
    press('Enter', { keyCode: 229 })
    expect(box()).toHaveValue('@owl')

    searchMock.mockClear()
    type('@ฟ', { isComposing: true })
    await act(() => new Promise((done) => setTimeout(done, 250)))
    expect(searchMock).not.toHaveBeenCalled()
    fireEvent.compositionEnd(box())
    await waitFor(() =>
      expect(searchMock).toHaveBeenCalledWith(
        expect.objectContaining({ q: 'ฟ' })
      )
    )
  })

  it('shows nothing when the search fails, and tries the next letter', async () => {
    searchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    render(<Composer />)
    type('@ow')
    await waitFor(() => expect(searchMock).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    await openList('@owl')
  })

  it('does not open for a pasted handle or an email address', async () => {
    render(<Composer />)
    await openList()
    press('Escape')
    searchMock.mockClear()
    type('')
    type('@owl@far.test', { inputType: 'insertFromPaste' })
    type('owl@far')
    await act(() => new Promise((done) => setTimeout(done, 250)))
    expect(searchMock).not.toHaveBeenCalled()
  })

  it('closes only itself on Escape inside a dialog', async () => {
    const onOpenChange = vi.fn()
    render(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>New post</DialogTitle>
          <Composer />
        </DialogContent>
      </Dialog>
    )
    await openList()
    // Inside the dialog, or the page behind it would hide it.
    expect(screen.getByRole('dialog', { name: 'New post' })).toContainElement(
      screen.getByRole('listbox')
    )
    press('Escape')
    await waitFor(() =>
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    )
    expect(onOpenChange).not.toHaveBeenCalled()
    press('Escape')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('picking inside a dialog leaves the dialog open', async () => {
    const onOpenChange = vi.fn()
    render(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>New post</DialogTitle>
          <Composer />
        </DialogContent>
      </Dialog>
    )
    await openList()
    const option = screen.getByRole('option', { name: /Owl One/ })
    fireEvent.pointerDown(option)
    fireEvent.mouseDown(option)
    fireEvent.click(option)
    expect(box()).toHaveValue('@owl-one ')
    expect(onOpenChange).not.toHaveBeenCalled()
  })
})
