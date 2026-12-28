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
import { ApiRequestError } from '@/lib/client/http'
import { EXPECTED_ACTOR_MISMATCH_ERROR } from '@/lib/services/statuses/expectedActor'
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

    it('takes a key held down as one press', async () => {
      renderMessagesPage([ada])
      await settle()
      type('Hi')
      pressEnter()
      await settle()
      type('Next')
      // Prevented, so the held key adds no line either.
      expect(pressEnter({ repeat: true })).toBe(false)
      await settle()
      expect(createDirectMessage).toHaveBeenCalledTimes(1)
      expect(messageBox()).toHaveValue('Next')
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
        // Conversation handles leave out the configured host, not the visited.
        bareAcctHost: 'example.com',
        replyStatus: expect.objectContaining({ id: 'last-second' }),
        currentActorId: currentActor.id,
        idempotencyKey: expect.any(String)
      })
    })

    it('sends New while another conversation is open without moving the reader', async () => {
      const send = createDeferred<{ uri: string }>()
      vi.mocked(createDirectMessage).mockReturnValueOnce(send.promise)
      vi.mocked(getConversations).mockResolvedValue({
        conversations: [
          { ...conversation({ id: 'third', participantName: 'Cat' }) },
          ada
        ]
      })
      renderMessagesPage([ada])
      await settle()
      await sendNewMessageToCat()
      expect(createDirectMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({ bareAcctHost: 'second.example' })
      )
      open('Ada')
      type('For Ada')
      await act(async () => send.resolve({ uri: 'last-third' }))

      expect(screen.getByRole('heading', { name: 'Ada' })).toBeInTheDocument()
      expect(messageBox()).toHaveValue('For Ada')
      fireEvent.click(screen.getByRole('button', { name: 'New' }))
      expect(messageBox()).toHaveValue('')
      expect(screen.queryByRole('button', { name: 'Remove Cat' })).toBeNull()
    })

    it('says plainly that the profile changed in another tab, and keeps the text', async () => {
      vi.mocked(createDirectMessage).mockRejectedValue(
        new ApiRequestError(EXPECTED_ACTOR_MISMATCH_ERROR, 409)
      )
      renderMessagesPage([ada])
      await settle()
      type('For Ada')
      pressEnter()
      await settle()

      expect(screen.getByRole('alert')).toHaveTextContent(
        'You switched profile in another tab, so your message was not sent. Switch back to @me there'
      )
      expect(messageBox()).toHaveValue('For Ada')
    })

    const sentKeys = () =>
      vi
        .mocked(createDirectMessage)
        .mock.calls.map(([{ idempotencyKey }]) => idempotencyKey)

    it.each([
      ['a 503', new ApiRequestError('Saved, not sent', 503)],
      ['a lost answer', new TypeError('Failed to fetch')]
    ])(
      'does not claim "not sent" after %s and tries again with the same key',
      async (_name, failure) => {
        vi.mocked(createDirectMessage).mockRejectedValueOnce(failure)
        renderMessagesPage([ada])
        await settle()
        type('For Ada')
        pressEnter()
        await settle()
        expect(screen.getByRole('alert')).toHaveTextContent(
          'We could not confirm that your message was sent. Trying again will not send it twice.'
        )

        // A refusal of the second try says nothing about the first.
        vi.mocked(createDirectMessage).mockRejectedValueOnce(
          new ApiRequestError('Unauthorized', 401)
        )
        pressEnter()
        await settle()
        expect(screen.getByRole('alert')).toHaveTextContent(
          'We could not confirm'
        )

        // A space at the end is not sent, so it is still the same message.
        type('For Ada ')
        pressEnter()
        await settle()
        expect(messageBox()).toHaveValue('')
        const [first, second, third] = sentKeys()
        expect([second, third]).toEqual([first, first])

        type('For Ada')
        pressEnter()
        await settle()
        expect(sentKeys()[3]).not.toBe(first)
      }
    )

    it('takes a new key, and drops the notice, once the text changes', async () => {
      vi.mocked(createDirectMessage).mockRejectedValueOnce(
        new ApiRequestError('Saved, not sent', 503)
      )
      renderMessagesPage([ada])
      await settle()
      type('For Ada')
      pressEnter()
      await settle()
      type('For Ada!')
      expect(screen.queryByRole('alert')).toBeNull()
      pressEnter()
      await settle()
      const [first, second] = sentKeys()
      expect(second).not.toBe(first)
    })

    it('lets go of a message a check kept back, which the server now has', async () => {
      vi.mocked(createDirectMessage).mockRejectedValue(
        new ApiRequestError('Your post is saved, but…', 422, undefined, {
          held_post: { id: '1', state: 'held' }
        })
      )
      renderMessagesPage([ada])
      await settle()
      type('For Ada')
      pressEnter()
      await settle()
      expect(messageBox()).toHaveValue('')
      expect(screen.getByRole('alert')).toHaveTextContent('Your post is saved')
    })

    it('keeps the text of a send that failed and names it from another conversation', async () => {
      const send = createDeferred<{ uri: string }>()
      vi.mocked(createDirectMessage).mockReturnValueOnce(send.promise)
      renderMessagesPage([ada, bea])
      await settle()
      type('For Ada')
      pressEnter()
      open('Bea')
      await act(async () => send.reject(new ApiRequestError('Forbidden', 403)))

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
