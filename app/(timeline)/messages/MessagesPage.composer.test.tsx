/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'

import {
  createDirectMessage,
  getConversationStatuses,
  getConversations,
  searchAccounts
} from '@/lib/client'
import { createDeferred } from '@/lib/testing/deferred'

import {
  account,
  conversation,
  currentActor,
  openNewMessage,
  renderMessagesPage,
  resetMessagesPageMocks
} from './MessagesPage.testUtils'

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

const messageBox = () => screen.getByRole('textbox', { name: 'Message text' })
const type = (value: string) =>
  fireEvent.change(messageBox(), { target: { value } })
const pressEnter = (init: object = {}) =>
  fireEvent.keyDown(messageBox(), { key: 'Enter', keyCode: 13, ...init })
const open = (name: string) =>
  fireEvent.click(
    within(screen.getByLabelText('Conversation list')).getByRole('button', {
      name: new RegExp(name)
    })
  )
const settle = () => act(async () => {})

const mockPointer = (matching: string[]) =>
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: matching.includes(query),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    }))
  )

describe('MessagesPage composer', () => {
  beforeEach(() => {
    resetMessagesPageMocks()
    vi.mocked(getConversationStatuses).mockResolvedValue({
      statuses: [],
      nextMaxStatusId: null
    })
    vi.mocked(getConversations).mockResolvedValue({ conversations: [ada, bea] })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  describe('Enter', () => {
    it.each([
      ['while composing', { isComposing: true }],
      ["in Safari's keydown after the composition", { keyCode: 229 }]
    ])('leaves the word to the input method %s', async (_name, init) => {
      renderMessagesPage([ada])
      await settle()
      type('にほん')

      // Not prevented either: the input method needs the key.
      expect(pressEnter(init)).toBe(true)
      await settle()
      expect(createDirectMessage).not.toHaveBeenCalled()

      pressEnter()
      await settle()
      expect(createDirectMessage).toHaveBeenCalledTimes(1)
    })

    it('does not search for a half-typed recipient', async () => {
      renderMessagesPage([], null)
      openNewMessage()
      const to = screen.getByRole('textbox', { name: 'To' })
      fireEvent.change(to, { target: { value: 'あ' } })
      fireEvent.keyDown(to, { key: 'Enter', isComposing: true })
      expect(searchAccounts).not.toHaveBeenCalled()
    })

    it('sends once when pressed twice, and nothing when there is no text', async () => {
      const send = createDeferred<{ uri: string }>()
      vi.mocked(createDirectMessage).mockReturnValue(send.promise)
      renderMessagesPage([ada])
      await settle()

      type('  ')
      pressEnter()
      type('Hi')
      pressEnter()
      pressEnter()
      await act(async () => send.resolve({ uri: 'sent' }))

      expect(createDirectMessage).toHaveBeenCalledTimes(1)
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('adds a line on a touch phone, where the Send button sends', async () => {
      mockPointer(['(pointer: coarse)'])
      renderMessagesPage([ada])
      await settle()
      type('Hi')

      expect(messageBox()).toHaveAttribute('enterkeyhint', 'enter')
      expect(pressEnter()).toBe(true)
      expect(createDirectMessage).not.toHaveBeenCalled()

      fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
      await settle()
      expect(createDirectMessage).toHaveBeenCalledTimes(1)
    })

    it('sends with Ctrl or Cmd on a tablet with only a keyboard', async () => {
      mockPointer(['(pointer: coarse)'])
      renderMessagesPage([ada])
      await settle()
      type('Hi')
      pressEnter({ metaKey: true })
      await settle()
      expect(createDirectMessage).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['a computer', ['(any-pointer: fine)']],
      ['a tablet with a trackpad', ['(pointer: coarse)', '(any-pointer: fine)']]
    ])('sends on %s', async (_name, matching) => {
      mockPointer(matching)
      renderMessagesPage([ada])
      await settle()
      type('Hi')
      expect(messageBox()).toHaveAttribute('enterkeyhint', 'send')
      pressEnter()
      await settle()
      expect(createDirectMessage).toHaveBeenCalledTimes(1)
    })
  })

  describe('drafts', () => {
    it('keeps the unsent text of each conversation apart', async () => {
      renderMessagesPage([ada, bea])
      await settle()
      type('For Ada')

      open('Bea')
      expect(messageBox()).toHaveValue('')
      type('For Bea')

      open('Ada')
      expect(messageBox()).toHaveValue('For Ada')
      open('Bea')
      expect(messageBox()).toHaveValue('For Bea')
      await settle()
    })

    it('keeps a new message with the people it is for', async () => {
      vi.mocked(searchAccounts).mockResolvedValue([account('cat', 'Cat')])
      renderMessagesPage([ada])
      await settle()
      fireEvent.click(screen.getByRole('button', { name: 'New' }))
      const to = screen.getByRole('textbox', { name: 'To' })
      fireEvent.change(to, { target: { value: 'cat' } })
      fireEvent.keyDown(to, { key: 'Enter' })
      fireEvent.click(await screen.findByRole('button', { name: /Cat/ }))
      type('For Cat')

      open('Ada')
      expect(messageBox()).toHaveValue('')
      fireEvent.click(screen.getByRole('button', { name: 'New' }))

      expect(messageBox()).toHaveValue('For Cat')
      expect(
        screen.getByRole('button', { name: 'Remove Cat' })
      ).toBeInTheDocument()
      await settle()
    })

    it('leaves the open conversation alone when a message to another one is sent', async () => {
      const send = createDeferred<{ uri: string }>()
      vi.mocked(createDirectMessage).mockReturnValueOnce(send.promise)
      renderMessagesPage([ada, bea])
      await settle()
      type('For Ada')
      pressEnter()

      open('Bea')
      type('For Bea')
      expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled()
      await act(async () => send.resolve({ uri: 'last-first' }))

      expect(screen.getByRole('heading', { name: 'Bea' })).toBeInTheDocument()
      expect(messageBox()).toHaveValue('For Bea')
      open('Ada')
      expect(messageBox()).toHaveValue('')

      open('Bea')
      pressEnter()
      await settle()
      expect(createDirectMessage).toHaveBeenLastCalledWith({
        message: 'For Bea',
        recipients: bea.accounts,
        replyStatus: expect.objectContaining({ id: 'last-second' }),
        currentActorId: currentActor.id
      })
    })

    it('keeps the text of a send that failed and names it from another conversation', async () => {
      const send = createDeferred<{ uri: string }>()
      vi.mocked(createDirectMessage).mockReturnValueOnce(send.promise)
      renderMessagesPage([ada, bea])
      await settle()
      type('For Ada')
      pressEnter()
      open('Bea')
      await act(async () => send.reject(new Error('boom')))

      expect(screen.getByRole('alert')).toHaveTextContent(
        'Your message to Ada was not sent.'
      )
      expect(messageBox()).toHaveValue('')
      open('Ada')
      expect(messageBox()).toHaveValue('For Ada')
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not send message'
      )
      await settle()
    })

    const sendNewMessageToCat = async () => {
      vi.mocked(searchAccounts).mockResolvedValue([account('cat', 'Cat')])
      fireEvent.click(screen.getByRole('button', { name: 'New' }))
      const to = screen.getByRole('textbox', { name: 'To' })
      fireEvent.change(to, { target: { value: 'cat' } })
      fireEvent.keyDown(to, { key: 'Enter' })
      fireEvent.click(await screen.findByRole('button', { name: /Cat/ }))
      type('Hi Cat')
      messageBox().focus()
      pressEnter()
    }

    it('opens the conversation a new message went to, not merely the newest', async () => {
      const cat = {
        ...conversation({ id: 'third', participantName: 'Cat' }),
        accounts: [account('cat', 'Cat')]
      }
      vi.mocked(createDirectMessage).mockResolvedValue({ uri: 'sent' })
      vi.mocked(getConversations).mockResolvedValue({
        conversations: [ada, cat]
      })
      renderMessagesPage([ada])
      await settle()
      await sendNewMessageToCat()

      expect(
        await screen.findByRole('heading', { name: 'Cat' })
      ).toBeInTheDocument()
      expect(messageBox()).toHaveValue('')
      expect(messageBox()).toHaveFocus()
    })

    it('does not call a sent message failed when the list cannot be refreshed', async () => {
      vi.mocked(createDirectMessage).mockResolvedValue({ uri: 'sent' })
      vi.mocked(getConversations).mockRejectedValue(new Error('boom'))
      renderMessagesPage([ada])
      await settle()
      await sendNewMessageToCat()

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Message sent, but could not load your conversations'
      )
      await waitFor(() => expect(messageBox()).toHaveValue(''))
      expect(screen.getAllByRole('listitem')).toHaveLength(1)
    })
  })
})
