/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'
import type { MockInstance } from 'vitest'
import { describe, expect, it, vi } from 'vitest'

import {
  BASE_TIME,
  createMockNote,
  mockAlice
} from '@/lib/components/posts/__fixtures__/timeline-context'
import { hydrateServerHtml } from '@/lib/testing/hydrateServerHtml'
import { withTimeZone } from '@/lib/testing/withTimeZone'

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
  it('puts the compact time in a mono <time> with the full date as its title', () => {
    render(
      <PostHeader
        status={note(0)}
        currentTime={BASE_TIME + 2 * HOUR}
        onOpenStatus={vi.fn()}
      />
    )

    const time = screen.getByText('2h')
    expect(time.tagName).toBe('TIME')
    expect(time).toHaveAttribute('datetime', '2026-09-15T10:00:00.000Z')
    expect(time).toHaveAttribute('title', '15 Sep 2026, 10:00')
    expect(time.closest('a')).toHaveClass('font-mono', 'tabular-nums')
  })

  it('shows the full date and time on the focused post', () => {
    render(
      <PostHeader status={note(0)} currentTime={BASE_TIME + 2 * HOUR} focused />
    )

    const time = screen.getByText('15 Sep 2026, 10:00').closest('time')
    expect(time).toHaveAttribute('datetime', '2026-09-15T10:00:00.000Z')
    expect(time).toHaveClass('font-mono', 'tabular-nums')
    expect(screen.queryByText('2h')).not.toBeInTheDocument()
    // A screen reader hears the date it shows, then the distance.
    expect(screen.getByText('15 Sep 2026, 10:00')).not.toHaveAttribute(
      'aria-hidden'
    )
    expect(screen.getByText(', about 2 hours ago')).toHaveClass('sr-only')
    expect(time).toHaveTextContent('15 Sep 2026, 10:00, about 2 hours ago')
  })

  it("names the focused post's link with its full date", () => {
    render(
      <PostHeader
        status={note(0)}
        currentTime={BASE_TIME + 2 * HOUR}
        focused
        onOpenStatus={vi.fn()}
      />
    )

    expect(
      screen.getByRole('link', {
        name: /posted 15 Sep 2026, 10:00, about 2 hours ago$/
      })
    ).toBeInTheDocument()
  })

  it("hydrates the focused post's UTC date, then shows the viewer's zone", async () => {
    await withTimeZone('Asia/Bangkok', async () => {
      let consoleError: MockInstance<typeof console.error> | undefined
      let hydrated: Awaited<ReturnType<typeof hydrateServerHtml>> | undefined
      try {
        consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
        hydrated = await hydrateServerHtml(
          <PostHeader
            status={note(0)}
            currentTime={BASE_TIME + 2 * HOUR}
            focused
          />
        )
        expect(hydrated.serverHtml).toContain('15 Sep 2026, 10:00')
        expect(hydrated.onRecoverableError).not.toHaveBeenCalled()
        expect(consoleError).not.toHaveBeenCalled()
        // 10:00 UTC is 17:00 in Bangkok (UTC+7).
        expect(hydrated.container).toHaveTextContent('15 Sep 2026, 17:00')
      } finally {
        consoleError?.mockRestore()
        hydrated?.unmount()
      }
    })
  })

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
      screen.getByRole('link', { name: /Open post by/ })
    ).toHaveTextContent('6h – 4h')
  })

  it('shows the full date when the opened post heads a run', () => {
    render(
      <PostHeader
        status={note(0)}
        lastStatus={note(2 * HOUR)}
        currentTime={BASE_TIME + 6 * HOUR}
        focused
      />
    )

    const time = screen.getByText('15 Sep 2026, 10:00').closest('time')
    expect(time).not.toBeNull()
    expect(time).not.toHaveTextContent('–')
    expect(time).toHaveTextContent(/^15 Sep 2026, 10:00, about 6 hours ago$/)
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

    const button = screen.getByRole('link', { name: /Open post by/ })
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

  // On a 390px phone the header wraps: the dot, the time and the icon go to
  // the next line together, never the icon alone, and the icon is a 32px box
  // (40px under touch) with a focus ring.
  it('keeps the time and the open-original icon in one unbreakable group', () => {
    const id = 'https://remote.example/notes/1'
    render(
      <PostHeader
        status={createMockNote({ id, url: id, isLocalActor: false })}
        currentTime={BASE_TIME + HOUR}
      />
    )

    const original = screen.getByRole('link', { name: 'Open original post' })
    const group = original.parentElement as HTMLElement
    expect(group).toHaveClass('whitespace-nowrap')
    expect(group.querySelector('time')).not.toBeNull()
    expect(group).toHaveTextContent(/^·/)
    expect(original).toHaveClass(
      'size-8',
      'pointer-coarse:size-10',
      'focus-visible:ring-2'
    )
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
