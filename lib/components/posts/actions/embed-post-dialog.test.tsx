/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'

import { ActorProfile } from '@/lib/types/domain/actor'
import { StatusNote, StatusType } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

import { EmbedPostDialog } from './embed-post-dialog'

const PUBLIC_ID = '0191eb7e-8c54-7243-b921-94efd7d5d345'

const actor: ActorProfile = {
  id: 'https://activities.local/users/llun',
  username: 'llun',
  domain: 'activities.local',
  name: 'Llun <Runner>',
  followersUrl: 'https://activities.local/users/llun/followers',
  inboxUrl: 'https://activities.local/users/llun/inbox',
  sharedInboxUrl: 'https://activities.local/inbox',
  followingCount: 0,
  followersCount: 0,
  statusCount: 0,
  lastStatusAt: null,
  createdAt: 0
}

const status = {
  id: `https://activities.local/users/llun/statuses/${PUBLIC_ID}`,
  publicId: PUBLIC_ID,
  actorId: actor.id,
  actor,
  to: [ACTIVITY_STREAM_PUBLIC],
  cc: [],
  edits: [],
  isLocalActor: true,
  createdAt: 0,
  updatedAt: 0,
  type: StatusType.enum.Note,
  url: `https://activities.local/@llun/${PUBLIC_ID}`,
  text: 'A post',
  summary: null,
  reply: '',
  replies: [],
  actorAnnounceStatusId: null,
  isActorLiked: false,
  isActorBookmarked: false,
  totalLikes: 0,
  totalShares: 0,
  attachments: [],
  tags: []
} as StatusNote

const EXPECTED_CODE =
  `<blockquote class="activities-embed" data-embed-url="https://activities.local/embed/@llun/${PUBLIC_ID}">` +
  `<a href="https://activities.local/@llun/${PUBLIC_ID}">Post by Llun &lt;Runner&gt;</a></blockquote>` +
  '<script src="https://activities.local/embed.js" async></script>'

const setClipboard = (value: Partial<Clipboard> | undefined) => {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value
  })
}

describe('EmbedPostDialog', () => {
  afterEach(() => {
    vi.useRealTimers()
    setClipboard(undefined)
  })

  it('shows the embed code in a read-only box', () => {
    render(<EmbedPostDialog open onOpenChange={vi.fn()} status={status} />)

    expect(
      screen.getByRole('dialog', { name: 'Embed this post' })
    ).toHaveTextContent(
      'Copy the code into a blog or website. The card links back to the post and keeps its like and repost counts up to date.'
    )
    const code = screen.getByRole('textbox', { name: 'Embed code' })
    expect(code).toHaveValue(EXPECTED_CODE)
    expect(code).toHaveAttribute('readonly')
  })

  it('copies the code and shows a copied state', async () => {
    vi.useFakeTimers()
    const writeText = vi.fn().mockResolvedValue(undefined)
    setClipboard({ writeText })
    render(<EmbedPostDialog open onOpenChange={vi.fn()} status={status} />)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy code' }))
    })

    expect(writeText).toHaveBeenCalledWith(EXPECTED_CODE)
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument()

    await act(async () => {
      vi.advanceTimersByTime(1500)
    })
    expect(
      screen.getByRole('button', { name: 'Copy code' })
    ).toBeInTheDocument()
  })

  it('explains when the clipboard is unavailable', async () => {
    setClipboard(undefined)
    render(<EmbedPostDialog open onOpenChange={vi.fn()} status={status} />)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy code' }))
    })

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Copying requires a secure (HTTPS) connection.'
    )
  })

  it('closes from the Close button', () => {
    const onOpenChange = vi.fn()
    render(<EmbedPostDialog open onOpenChange={onOpenChange} status={status} />)

    // The footer's Close, not the dialog's corner close button.
    const footerClose = screen
      .getAllByRole('button', { name: 'Close' })
      .find((button) => button.getAttribute('data-slot') !== 'dialog-close')
    expect(footerClose).toHaveAttribute('type', 'button')
    fireEvent.click(footerClose!)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
