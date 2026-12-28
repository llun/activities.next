/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, screen, within } from '@testing-library/react'

import {
  createDirectMessage,
  getConversationStatuses,
  getConversations,
  markConversationRead
} from '@/lib/client'
import { resetConnectionForTesting } from '@/lib/client/connection'
import { ApiRequestError } from '@/lib/client/http'
import { EXPECTED_ACTOR_MISMATCH_ERROR } from '@/lib/services/statuses/expectedActor'
import { createDeferred } from '@/lib/testing/deferred'
import type { Status } from '@/lib/types/domain/status'

import {
  account,
  conversation,
  currentActor,
  currentTime,
  renderMessagesPage,
  resetMessagesPageMocks,
  status
} from './MessagesPage.testUtils'
import {
  CONVERSATION_REFRESH_INTERVAL_MS,
  CONVERSATION_REFRESH_TIMEOUT_MS
} from './useOpenConversationRefresh'

vi.mock('@/lib/client', () => ({
  createDirectMessage: vi.fn(),
  getConversationStatuses: vi.fn(),
  getConversations: vi.fn(),
  hideConversation: vi.fn(),
  markConversationRead: vi.fn(),
  searchAccounts: vi.fn()
}))

const ada = conversation({ id: 'first', participantName: 'Ada' })
const bea = conversation({ id: 'second', participantName: 'Bea' })

const fromAda = (id: string, text: string, minutes = 1): Status =>
  ({
    ...status(id, text),
    actorId: 'https://example.com/users/ada',
    actor: { username: 'ada', name: 'Ada' },
    createdAt: currentTime + minutes * 60_000
  }) as Status
const page = (...statuses: Status[]) => ({ statuses, nextMaxStatusId: null })

const load = vi.mocked(getConversationStatuses)
const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
const setVisibility = (state: 'visible' | 'hidden') =>
  act(async () => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: state
    })
    document.dispatchEvent(new Event('visibilitychange'))
  })
const announced = () =>
  screen
    .getAllByRole('status')
    .map((node) => node.textContent)
    .join('')

describe('MessagesPage open conversation refresh', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetMessagesPageMocks()
    load.mockReset()
    load.mockResolvedValue(page(status('old', 'Old one')))
  })

  afterEach(() => {
    Reflect.deleteProperty(document, 'visibilityState')
    resetConnectionForTesting()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('shows, announces once and marks read a message that arrives', async () => {
    renderMessagesPage([bea, ada], 'first')
    await wait(0)
    expect(load).toHaveBeenCalledTimes(1)
    expect(markConversationRead).not.toHaveBeenCalled()

    load.mockResolvedValue(page(fromAda('new', 'Hello'), status('old', 'Old')))
    await wait(CONVERSATION_REFRESH_INTERVAL_MS)

    expect(load).toHaveBeenCalledTimes(2)
    expect(
      within(screen.getByLabelText('Message thread')).getByText('Hello')
    ).toBeInTheDocument()
    expect(announced()).toBe('New message. Ada: Hello')
    expect(markConversationRead).toHaveBeenCalledExactlyOnceWith({
      expectedActorId: currentActor.id,
      conversationId: 'first'
    })
    // The row shows it too, and moves up as the server orders it.
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('Hello')
    expect(screen.queryByText('Unread')).toBeNull()

    const line = screen.getByText('New message. Ada: Hello')
    await wait(CONVERSATION_REFRESH_INTERVAL_MS)
    expect(load).toHaveBeenCalledTimes(3)
    expect(screen.getByText('New message. Ada: Hello')).toBe(line)
    expect(markConversationRead).toHaveBeenCalledTimes(1)
  })

  it('marks a conversation read only once its messages are there', async () => {
    load.mockRejectedValueOnce(new Error('boom'))
    renderMessagesPage([{ ...ada, unread: true }])
    await wait(0)
    expect(load).toHaveBeenCalledTimes(1)
    expect(markConversationRead).not.toHaveBeenCalled()
    expect(screen.getByText('Unread')).toBeInTheDocument()

    await wait(CONVERSATION_REFRESH_INTERVAL_MS)
    expect(load).toHaveBeenCalledTimes(2)
    expect(markConversationRead).toHaveBeenCalledTimes(1)
  })

  it('counts several new messages and leaves out your own', async () => {
    renderMessagesPage([ada])
    await wait(0)
    load.mockResolvedValue(
      page(
        fromAda('c', 'Third', 3),
        status('mine', 'Mine'),
        fromAda('a', 'First'),
        status('old', 'Old')
      )
    )
    await wait(CONVERSATION_REFRESH_INTERVAL_MS)
    expect(announced()).toBe('2 new messages. Latest, Ada: Third')
  })

  it('stops while the page is hidden and asks at once when it is back', async () => {
    renderMessagesPage([ada])
    await wait(0)
    await setVisibility('hidden')
    await wait(CONVERSATION_REFRESH_INTERVAL_MS * 4)
    expect(load).toHaveBeenCalledTimes(1)

    await setVisibility('visible')
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('stops while offline and asks at once when the connection is back', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('offline'))
    vi.stubGlobal('fetch', fetchMock)
    renderMessagesPage([ada])
    await wait(0)
    await act(async () => {
      window.dispatchEvent(new Event('offline'))
    })
    // The app's own health checks keep failing for a while.
    await wait(CONVERSATION_REFRESH_INTERVAL_MS + 1_000)
    expect(load).toHaveBeenCalledTimes(1)

    fetchMock.mockResolvedValue({ ok: true })
    await act(async () => {
      window.dispatchEvent(new Event('online'))
    })
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('never has two requests in flight and gives up on one that hangs', async () => {
    renderMessagesPage([ada])
    await wait(0)
    load.mockReturnValue(createDeferred<ReturnType<typeof page>>().promise)
    await wait(CONVERSATION_REFRESH_INTERVAL_MS)
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(load).toHaveBeenCalledTimes(2)
    const signal = load.mock.calls[1][0].signal
    await wait(CONVERSATION_REFRESH_TIMEOUT_MS)
    expect(signal?.aborted).toBe(true)
  })

  it('drops an answer for a conversation that is no longer open', async () => {
    const late = createDeferred<ReturnType<typeof page>>()
    renderMessagesPage([ada, bea])
    await wait(0)
    load.mockReturnValueOnce(late.promise)
    await wait(CONVERSATION_REFRESH_INTERVAL_MS)
    load.mockResolvedValue(page(status('bea', 'From the other thread')))
    fireEvent.click(screen.getByRole('button', { name: /Bea/ }))
    await wait(0)

    await act(async () => late.resolve(page(fromAda('new', 'For Ada only'))))

    expect(screen.queryByText('For Ada only')).toBeNull()
    expect(screen.getByText('From the other thread')).toBeInTheDocument()
    expect(announced()).toBe('')
    expect(markConversationRead).not.toHaveBeenCalled()
  })

  it('keeps the messages on screen, without an alert, when a refresh fails', async () => {
    renderMessagesPage([ada])
    await wait(0)
    load.mockRejectedValue(new Error('boom'))
    await wait(CONVERSATION_REFRESH_INTERVAL_MS)
    expect(load).toHaveBeenCalledTimes(2)
    expect(screen.getByText('Old one')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keeps the messages on screen when the answer is empty', async () => {
    renderMessagesPage([ada])
    await wait(0)
    load.mockResolvedValue(page())
    await wait(CONVERSATION_REFRESH_INTERVAL_MS)
    expect(screen.getByText('Old one')).toBeInTheDocument()
  })

  it('says when another tab switched the profile, until it is back', async () => {
    renderMessagesPage([ada])
    await wait(0)
    load.mockRejectedValueOnce(
      new ApiRequestError(EXPECTED_ACTOR_MISMATCH_ERROR, 409)
    )
    await setVisibility('visible')
    expect(screen.getByRole('alert')).toHaveTextContent(
      'You switched profile in another tab.'
    )
    expect(screen.getByText('Old one')).toBeInTheDocument()
    await setVisibility('visible')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('never shows one thread under another when that one fails to load', async () => {
    renderMessagesPage([ada, bea])
    await wait(0)
    load.mockRejectedValueOnce(new Error('boom'))
    fireEvent.click(screen.getByRole('button', { name: /Bea/ }))
    await wait(0)
    expect(screen.queryByText('Old one')).toBeNull()

    // The next refresh stands in for Retry, and nothing in it is "new".
    load.mockResolvedValue(page(fromAda('x', 'There now')))
    await wait(CONVERSATION_REFRESH_INTERVAL_MS)
    expect(
      within(screen.getByLabelText('Message thread')).getByText('There now')
    ).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(announced()).toBe('')
  })

  it('does not read messages nobody sees while a phone shows the list', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      }))
    )
    const firstRead = createDeferred<boolean>()
    vi.mocked(markConversationRead).mockReturnValueOnce(firstRead.promise)
    renderMessagesPage([{ ...ada, unread: true }])
    await wait(0)
    // Another message arrives before the first is marked read.
    load.mockResolvedValue(page(fromAda('new', 'Hello'), status('old', 'Old')))
    await wait(CONVERSATION_REFRESH_INTERVAL_MS)
    expect(load).toHaveBeenCalledTimes(2)
    fireEvent.click(
      screen.getByRole('button', { name: 'Back to conversations' })
    )
    await act(async () => firstRead.resolve(true))
    await wait(CONVERSATION_REFRESH_INTERVAL_MS * 2)
    expect(load).toHaveBeenCalledTimes(2)
    expect(markConversationRead).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Unread')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Ada/ }))
    await wait(0)
    expect(load).toHaveBeenCalledTimes(3)
    expect(markConversationRead).toHaveBeenCalledTimes(2)
  })

  describe('who a reply reaches', () => {
    const cat = { ...fromAda('cat', 'Hi both', 2), actorId: 'https://cat' }
    const withCat = {
      ...ada,
      participantActorIds: [...ada.participantActorIds, 'https://cat'],
      accounts: [...ada.accounts, account('cat', 'Cat')],
      lastStatus: cat
    }
    const type = (value: string) =>
      fireEvent.change(screen.getByRole('textbox', { name: 'Message text' }), {
        target: { value }
      })
    const send = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
      await wait(0)
    }

    beforeEach(() => {
      vi.mocked(getConversations).mockResolvedValue({
        conversations: [withCat]
      })
    })

    it('stays as it was when someone joins while you type', async () => {
      renderMessagesPage([ada])
      await wait(0)
      type('Hi')
      load.mockResolvedValue(page(cat, status('old', 'Old')))
      await wait(CONVERSATION_REFRESH_INTERVAL_MS)
      type('Hi Ada')

      expect(screen.getByRole('heading', { name: 'Ada' })).toBeInTheDocument()
      await send()
      expect(createDirectMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          recipients: ada.accounts,
          replyStatus: ada.lastStatus
        })
      )
    })

    it('names someone who joined before you typed', async () => {
      renderMessagesPage([ada])
      await wait(0)
      load.mockResolvedValue(page(cat, status('old', 'Old')))
      await wait(CONVERSATION_REFRESH_INTERVAL_MS)

      expect(
        screen.getByRole('heading', { name: 'Ada, Cat' })
      ).toBeInTheDocument()
      type('Hi both')
      await send()
      expect(createDirectMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          recipients: withCat.accounts,
          replyStatus: cat
        })
      )
    })
  })

  describe('scroll position', () => {
    const arriveAt = async (scrollTop: number) => {
      renderMessagesPage([ada])
      const thread = screen.getByLabelText('Message thread')
      Object.defineProperties(thread, {
        scrollHeight: { configurable: true, value: 900 },
        clientHeight: { configurable: true, value: 300 }
      })
      await wait(0)
      thread.scrollTop = scrollTop
      load.mockResolvedValue(page(fromAda('new', 'Hello'), status('old', 'O')))
      await wait(CONVERSATION_REFRESH_INTERVAL_MS)
      expect(within(thread).getByText('Hello')).toBeInTheDocument()
      return thread
    }

    const newMessages = () =>
      screen.queryByRole('button', { name: 'New messages' })

    it('starts at the newest message of a conversation, each time one opens', async () => {
      renderMessagesPage([ada, bea])
      const thread = screen.getByLabelText('Message thread')
      Object.defineProperty(thread, 'scrollHeight', { value: 900 })
      const showForm = vi.fn()
      thread.parentElement!.querySelector('form')!.scrollIntoView = showForm
      await wait(0)
      expect(thread.scrollTop).toBe(900)
      expect(showForm).toHaveBeenCalledTimes(1)

      thread.scrollTop = 0
      fireEvent.click(screen.getByRole('button', { name: /Bea/ }))
      await wait(0)
      expect(thread.scrollTop).toBe(900)
      expect(showForm).toHaveBeenCalledTimes(2)
    })

    it('keeps the end on screen while a photo loads, until the reader scrolls up', async () => {
      let resized = () => {}
      const observed: Element[] = []
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(callback: () => void) {
            resized = callback
          }
          observe(element: Element) {
            observed.push(element)
          }
          disconnect() {}
        }
      )
      renderMessagesPage([ada])
      const thread = screen.getByRole('region', { name: 'Message thread' })
      let scrollHeight = 900
      let scrollTop = 0
      Object.defineProperties(thread, {
        scrollHeight: { get: () => scrollHeight },
        clientHeight: { value: 300 },
        // As a browser does, which never scrolls past the end.
        scrollTop: {
          get: () => scrollTop,
          set: (top: number) => {
            scrollTop = Math.min(top, scrollHeight - 300)
          }
        }
      })
      await wait(0)
      expect(observed).toContain(screen.getByText('Old one').closest('.py-4'))
      expect(thread.scrollTop).toBe(600)

      // The photo takes its height before the scroll event of the landing.
      scrollHeight = 1200
      fireEvent.scroll(thread)
      resized()
      expect(thread.scrollTop).toBe(900)

      thread.scrollTop = 500
      fireEvent.scroll(thread)
      scrollHeight = 1500
      resized()
      expect(thread.scrollTop).toBe(500)

      thread.scrollTop = 1200
      fireEvent.scroll(thread)
      scrollHeight = 1800
      resized()
      expect(thread.scrollTop).toBe(1500)
    })

    it('lets the keyboard reach the thread that scrolls', async () => {
      renderMessagesPage([ada])
      await wait(0)
      expect(
        screen.getByRole('region', { name: 'Message thread' })
      ).toHaveAttribute('tabindex', '0')
    })

    it('stays for someone reading further up, unread until they reach the end', async () => {
      const thread = await arriveAt(200)
      expect(thread.scrollTop).toBe(200)
      expect(newMessages()).toBeInTheDocument()
      expect(markConversationRead).not.toHaveBeenCalled()
      expect(screen.getByText('Unread')).toBeInTheDocument()

      thread.scrollTop = 400
      fireEvent.scroll(thread)
      expect(newMessages()).toBeInTheDocument()
      expect(markConversationRead).not.toHaveBeenCalled()

      thread.scrollTop = 600
      fireEvent.scroll(thread)
      await wait(0)
      expect(newMessages()).toBeNull()
      expect(markConversationRead).toHaveBeenCalledTimes(1)
    })

    it('goes to the end from the New messages button', async () => {
      const thread = await arriveAt(200)
      fireEvent.click(newMessages()!)
      expect(thread.scrollTop).toBe(900)
      expect(
        screen.getByRole('textbox', { name: 'Message text' })
      ).toHaveFocus()
      fireEvent.scroll(thread)
      await wait(0)
      expect(newMessages()).toBeNull()
      expect(markConversationRead).toHaveBeenCalledTimes(1)
    })

    it('follows the new message at the bottom', async () => {
      expect((await arriveAt(600)).scrollTop).toBe(900)
      expect(newMessages()).toBeNull()
      expect(markConversationRead).toHaveBeenCalledTimes(1)
    })

    it('moves a page that scrolls by what the thread grew, only when its end is on screen', async () => {
      const scroller = document.createElement('div')
      Object.defineProperty(document, 'scrollingElement', {
        configurable: true,
        value: scroller
      })
      try {
        renderMessagesPage([ada])
        const thread = screen.getByLabelText('Message thread')
        let bottom = 700
        const rowHeight = 50
        const initialRows = 1
        thread.getBoundingClientRect = () =>
          ({
            bottom:
              bottom +
              (thread.querySelectorAll('.items-end').length - initialRows) *
                rowHeight
          }) as DOMRect
        await wait(0)
        scroller.scrollTop = 100

        load.mockResolvedValue(page(fromAda('n1', 'One'), status('old', 'O')))
        await wait(CONVERSATION_REFRESH_INTERVAL_MS)
        expect(scroller.scrollTop).toBe(100 + rowHeight)

        bottom = 5_000
        load.mockResolvedValue(
          page(
            fromAda('n2', 'Two', 2),
            fromAda('n1', 'One'),
            status('old', 'O')
          )
        )
        await wait(CONVERSATION_REFRESH_INTERVAL_MS)
        expect(scroller.scrollTop).toBe(100 + rowHeight)
      } finally {
        Reflect.deleteProperty(document, 'scrollingElement')
      }
    })
  })
})
