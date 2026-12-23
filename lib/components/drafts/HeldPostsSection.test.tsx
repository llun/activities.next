/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'

import { appealHeldPost, deleteHeldPost } from '@/lib/client/heldPosts'
import type { HeldPost } from '@/lib/types/mastodon/heldPost'

import { HeldPostsSection } from './HeldPostsSection'
import { NOW, heldPost } from './draftFixtures.testUtils'

const mockRefresh = vi.hoisted(() => vi.fn())
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mockRefresh })
}))
vi.mock('@/lib/client/heldPosts', () => ({
  appealHeldPost: vi.fn(),
  deleteHeldPost: vi.fn()
}))

const show = (patch: Partial<HeldPost> = {}) =>
  render(<HeldPostsSection posts={[heldPost(patch)]} currentTime={NOW} />)
const button = (name: string) => screen.queryByRole('button', { name })

describe('HeldPostsSection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('says why a post is not out, when it was written and for whom', () => {
    show()
    expect(
      screen.getByText('A moderator has to look at this post')
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Reason: violence. Written 20 minutes ago, for everyone.'
      )
    ).toBeInTheDocument()
    expect(screen.getByText('A post a check objects to')).toBeInTheDocument()
  })

  it('shows the warning, the choices and the pictures of a post', () => {
    show({
      text: '',
      spoiler_text: 'Careful',
      poll_options: ['Yes', 'No'],
      visibility: null,
      media_attachments: [
        {
          id: 'media-1',
          type: 'image',
          url: 'https://llun.test/a.webp',
          preview_url: 'https://llun.test/small.webp',
          description: 'A knife'
        }
      ] as unknown as HeldPost['media_attachments']
    })
    expect(screen.getByText('CW: Careful')).toBeInTheDocument()
    expect(
      within(screen.getByRole('list', { name: 'Poll choices' })).getAllByRole(
        'listitem'
      )
    ).toHaveLength(2)
    expect(screen.getByRole('img', { name: 'A knife' })).toHaveAttribute(
      'src',
      'https://llun.test/small.webp'
    )
    expect(
      screen.getByText('Reason: violence. Written 20 minutes ago.')
    ).toBeInTheDocument()
  })

  it.each<[Partial<HeldPost>, string[]]>([
    [
      { state: 'waiting', reasons: [], can_appeal: false },
      ['This post is still being checked', 'Delete']
    ],
    [
      { state: 'upheld', can_delete: false },
      [
        'A moderator decided not to publish this post',
        'Ask for another look',
        'Copy'
      ]
    ],
    [
      { state: 'failed', can_appeal: false },
      ['This post could not be published', 'Copy', 'Delete']
    ],
    [
      { state: 'released', can_appeal: false, can_delete: false },
      ['This post is about to go out']
    ]
  ])('offers what can still be done: %o', (patch, [title, ...buttons]) => {
    show(patch)
    expect(screen.getByText(title)).toBeInTheDocument()
    expect(
      screen.queryAllByRole('button').map((element) => element.textContent)
    ).toEqual(buttons)
  })

  it('sends one note to the moderator', async () => {
    vi.mocked(appealHeldPost).mockResolvedValue(heldPost())
    show()
    fireEvent.click(button('Add a note for the moderator')!)
    expect(button('Send note')).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Note for the moderator'), {
      target: { value: ' It is a film ' }
    })
    fireEvent.click(button('Send note')!)

    await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1))
    expect(appealHeldPost).toHaveBeenCalledExactlyOnceWith(
      'held-1',
      'It is a film'
    )
    expect(screen.queryByLabelText('Note for the moderator')).toBeNull()
  })

  it('keeps the note when it could not be sent, and says so outside the list', async () => {
    vi.mocked(appealHeldPost).mockRejectedValue(new Error('No connection'))
    show()
    fireEvent.click(button('Add a note for the moderator')!)
    const note = screen.getByLabelText('Note for the moderator')
    fireEvent.change(note, { target: { value: 'It is a film' } })
    fireEvent.click(button('Send note')!)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('No connection')
    expect(screen.getByRole('list')).not.toContainElement(alert)
    expect(note).toHaveValue('It is a film')
    expect(mockRefresh).not.toHaveBeenCalled()
  })

  it('shows the note that was sent', () => {
    show({
      can_appeal: false,
      appeal: { text: 'It is a film', created_at: '2026-10-21T12:00:00.000Z' }
    })
    expect(screen.getByText('Your note: It is a film')).toBeInTheDocument()
    expect(button('Add a note for the moderator')).toBeNull()
  })

  it('deletes a post after asking', async () => {
    vi.mocked(deleteHeldPost).mockResolvedValue()
    show()
    fireEvent.click(button('Delete')!)
    expect(deleteHeldPost).not.toHaveBeenCalled()
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Delete'
      })
    )
    await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1))
    expect(deleteHeldPost).toHaveBeenCalledExactlyOnceWith('held-1')
  })
})
