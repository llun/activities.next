/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import {
  BASE_TIME,
  createMockNote,
  mockAlice
} from '@/lib/components/posts/__fixtures__/timeline-context'

import { PostHeader } from './post-header'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() })
}))

// next/link swallows `prefetch` instead of reflecting it in the DOM.
vi.mock('next/link', () => ({
  default: ({
    href,
    prefetch,
    ...rest
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string
    prefetch?: boolean | 'auto' | null
  }) => <a href={href} data-prefetch={String(prefetch)} {...rest} />
}))

const HOUR = 60 * 60 * 1000
const MINUTE = 60 * 1000

const note = (at: number) =>
  createMockNote({
    id: `https://activities.local/users/alice/statuses/n${at}`,
    createdAt: BASE_TIME + at,
    text: 'text'
  })

describe('PostHeader', () => {
  it('shows the span of a combined run', () => {
    render(
      <PostHeader
        status={note(0)}
        lastStatus={note(2 * HOUR)}
        currentTime={BASE_TIME + 6 * HOUR}
        onOpenStatus={vi.fn()}
      />
    )

    expect(
      screen.getByRole('button', { name: /Open status by/ })
    ).toHaveTextContent('6h – 4h')
  })

  it('shows one time when the run starts and ends in the same unit', () => {
    render(
      <PostHeader
        status={note(0)}
        lastStatus={note(5 * MINUTE)}
        currentTime={BASE_TIME + 6 * HOUR + 10 * MINUTE}
        onOpenStatus={vi.fn()}
      />
    )

    const button = screen.getByRole('button', { name: /Open status by/ })
    expect(button).toHaveTextContent(/^6h$/)
    expect(button).toHaveAccessibleName(/last post about 6 hours ago/)
  })

  it('marks a Bluesky post with the butterfly and its short handle', () => {
    const id = 'https://bsky.app/profile/did:plc:abc/post/3kxyz'
    render(
      <PostHeader
        status={createMockNote({
          id,
          url: id,
          isLocalActor: false,
          network: 'bluesky',
          actor: {
            ...mockAlice,
            id: 'https://bsky.app/profile/did:plc:abc',
            username: 'ines.bsky.social',
            domain: 'bsky.app',
            name: 'Ines Okafor'
          }
        })}
        currentTime={BASE_TIME + HOUR}
      />
    )

    expect(screen.getByTitle('Bluesky')).toBeInTheDocument()
    expect(screen.getByText('@ines.bsky.social')).toBeInTheDocument()
    expect(screen.queryByText('@ines.bsky.social@bsky.app')).toBeNull()
    expect(screen.getByRole('link', { name: 'Ines Okafor' })).toHaveAttribute(
      'href',
      '/@ines.bsky.social@bsky.app'
    )
    expect(
      screen.getByRole('link', { name: 'Open original post' })
    ).toHaveAttribute('href', id)
  })

  it('does not mark an ActivityPub post', () => {
    render(<PostHeader status={note(0)} currentTime={BASE_TIME + HOUR} />)

    expect(screen.queryByTitle('Bluesky')).not.toBeInTheDocument()
  })

  it('labels a post that is also on Bluesky, opening the copy here without prefetching', () => {
    render(
      <PostHeader
        status={createMockNote({
          ...note(0),
          blueskyCopy: {
            url: 'https://bsky.app/profile/did:plc:abc/post/3kxyz',
            statusId: 'https://bsky.app/profile/did:plc:abc/post/3kxyz',
            path: '/@maya.pds.example.com@bsky.app/copy1'
          }
        })}
        currentTime={BASE_TIME + HOUR}
      />
    )

    const chip = screen.getByRole('link', { name: 'Also on Bluesky' })
    expect(chip).toHaveAttribute(
      'href',
      '/@maya.pds.example.com@bsky.app/copy1'
    )
    expect(chip).toHaveAttribute('data-prefetch', 'false')
  })

  it('opens a copy that is not stored here on bsky.app', () => {
    const url = 'https://bsky.app/profile/did:plc:abc/post/3kxyz'
    render(
      <PostHeader
        status={createMockNote({
          ...note(0),
          blueskyCopy: { url, statusId: null, path: null }
        })}
        currentTime={BASE_TIME + HOUR}
      />
    )

    const chip = screen.getByRole('link', {
      name: /^Also on Bluesky\s*\(opens in a new tab\)$/
    })
    expect(chip).toHaveAttribute('href', url)
    expect(chip).toHaveAttribute('target', '_blank')
  })

  it('keeps the Bluesky mark on the copy and links back to the fediverse post', () => {
    const id = 'https://bsky.app/profile/did:plc:abc/post/3kxyz'
    render(
      <PostHeader
        status={createMockNote({
          id,
          url: id,
          isLocalActor: false,
          network: 'bluesky',
          fediverseCopy: {
            statusId: 'https://activities.local/users/maya/statuses/1',
            url: 'https://activities.local/users/maya/statuses/1',
            path: '/@maya@activities.local/post1'
          }
        })}
        currentTime={BASE_TIME + HOUR}
      />
    )

    expect(screen.getByTitle('Bluesky')).toBeInTheDocument()
    const chip = screen.getByRole('link', { name: 'Also on the fediverse' })
    expect(chip).toHaveAttribute('href', '/@maya@activities.local/post1')
    // The original-post icon sits before the wide chip, so only the chip
    // wraps on a phone.
    const original = screen.getByRole('link', { name: 'Open original post' })
    expect(
      original.compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      screen.queryByRole('link', { name: 'Also on Bluesky' })
    ).not.toBeInTheDocument()
  })
})
