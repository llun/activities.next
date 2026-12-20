/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { AnchorHTMLAttributes, ReactNode } from 'react'

import { StatusQuote } from '@/lib/types/domain/status'
import type { Status as MastodonStatus } from '@/lib/types/mastodon/status'

import { QuoteCard } from './quote-card'

vi.mock('next/link', () => ({
  default: ({
    children,
    href,
    prefetch,
    onClick,
    ...rest
  }: AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string
    prefetch?: boolean | 'auto' | null
    children: ReactNode
  }) => (
    <a
      href={href}
      data-prefetch={String(prefetch)}
      onClick={(e) => {
        e.preventDefault()
        onClick?.(e)
      }}
      {...rest}
    >
      {children}
    </a>
  )
}))

const { mockGetStatusById } = vi.hoisted(() => ({
  mockGetStatusById: vi.fn()
}))
vi.mock('@/lib/client', () => ({
  getStatusById: mockGetStatusById
}))

const CURRENT_TIME = Date.parse('2026-07-18T00:00:00.000Z')

const quote = (overrides: Partial<StatusQuote> = {}): StatusQuote => ({
  quotedStatusId: 'https://remote.example/users/bob/statuses/1',
  state: 'accepted',
  authorizationUri: null,
  ...overrides
})

const mastodonStatus = (): MastodonStatus =>
  ({
    id: 'https://remote.example/users/bob/statuses/1',
    url: 'https://remote.example/@bob/1',
    uri: 'https://remote.example/users/bob/statuses/1',
    content: '<p>the quoted content</p>',
    created_at: '2026-07-17T23:30:00.000Z',
    account: {
      acct: 'bob@remote.example',
      username: 'bob',
      display_name: 'Bob',
      avatar: 'https://remote.example/avatars/bob.png',
      url: 'https://remote.example/@bob'
    }
  }) as unknown as MastodonStatus

describe('QuoteCard', () => {
  beforeEach(() => vi.clearAllMocks())

  it("hides a quoted Bluesky post the viewer's label settings hide, without fetching it", () => {
    render(
      <QuoteCard
        quote={quote({
          quotedActorId: 'https://bsky.app/profile/did:plc:bob',
          quotedBlueskyLabels: [{ val: '!hide', src: 'moderation' }]
        })}
        currentTime={CURRENT_TIME}
      />
    )
    expect(
      screen.getByText('This quoted post is unavailable')
    ).toBeInTheDocument()
    expect(mockGetStatusById).not.toHaveBeenCalled()
  })

  it('shows the warning instead of the text of a quoted post with a warning label', async () => {
    mockGetStatusById.mockResolvedValue(mastodonStatus())
    render(
      <QuoteCard
        quote={quote({
          quotedActorId: 'https://bsky.app/profile/did:plc:bob',
          quotedBlueskyLabels: [{ val: '!warn', src: 'moderation' }]
        })}
        currentTime={CURRENT_TIME}
      />
    )
    // Named once, not "Content warning: Content warning".
    expect(await screen.findByText('Content warning')).toBeInTheDocument()
    expect(screen.queryByText('the quoted content')).not.toBeInTheDocument()
  })

  it('renders the quoted post preview for an accepted quote linking to service url', async () => {
    mockGetStatusById.mockResolvedValue(mastodonStatus())
    render(<QuoteCard quote={quote()} currentTime={CURRENT_TIME} />)

    expect(await screen.findByText('the quoted content')).toBeInTheDocument()
    const name = screen.getByText('Bob')
    expect(name).toBeInTheDocument()

    const handle = screen.getByText('@bob@remote.example')
    expect(handle).toBeInTheDocument()

    const link = screen.getByRole('link')
    expect(link).toHaveAttribute(
      'href',
      `/@bob@remote.example/${encodeURIComponent('https://remote.example/users/bob/statuses/1')}`
    )
    expect(link).toHaveAttribute('data-prefetch', 'false')
  })

  it('shows a compact time with a spoken form, custom emoji in the name and a Bluesky handle without bsky.app', async () => {
    const base = mastodonStatus()
    mockGetStatusById.mockResolvedValue({
      ...base,
      account: {
        ...base.account,
        acct: 'carol.example.com@bsky.app',
        display_name: 'Carol :wave:',
        emojis: [{ shortcode: 'wave', url: 'https://remote.example/wave.png' }]
      }
    })
    const { container } = render(
      <QuoteCard quote={quote()} currentTime={CURRENT_TIME} />
    )

    expect(await screen.findByText('the quoted content')).toBeInTheDocument()
    expect(screen.queryByText(/:wave:/)).not.toBeInTheDocument()
    expect(
      container.querySelector('img[src="https://remote.example/wave.png"]')
    ).not.toBeNull()
    expect(screen.getByText('@carol.example.com')).toBeInTheDocument()
    expect(screen.queryByText(/bsky\.app/)).not.toBeInTheDocument()
    const time = container.querySelector('time')
    expect(time).toHaveAttribute('datetime', '2026-07-17T23:30:00.000Z')
    expect(time).toHaveTextContent('30m')
    expect(screen.getByText('30 minutes ago')).toHaveClass('sr-only')
    expect(screen.getByRole('link').className).toContain('focus-visible:ring-2')
  })

  it('links to service url with publicId when status id is a publicId', async () => {
    const publicId = '0195655a-4632-72dc-bb1e-a4b59367ca22'
    mockGetStatusById.mockResolvedValue({
      ...mastodonStatus(),
      id: publicId
    })
    render(<QuoteCard quote={quote()} currentTime={CURRENT_TIME} />)

    const link = await screen.findByRole('link')
    expect(link).toHaveAttribute('href', `/@bob@remote.example/${publicId}`)
    expect(link).toHaveAttribute('data-prefetch', 'false')
  })

  it('shows an unavailable tombstone when the quoted post is not readable', async () => {
    mockGetStatusById.mockResolvedValue(null)
    render(<QuoteCard quote={quote()} currentTime={CURRENT_TIME} />)

    expect(
      await screen.findByText('This quoted post is unavailable')
    ).toBeInTheDocument()
  })

  it('falls back to the unavailable tombstone when the fetch rejects', async () => {
    mockGetStatusById.mockRejectedValue(new Error('network down'))
    render(<QuoteCard quote={quote()} currentTime={CURRENT_TIME} />)

    expect(
      await screen.findByText('This quoted post is unavailable')
    ).toBeInTheDocument()
  })

  it.each([
    { state: 'pending', text: 'Quote pending approval' },
    { state: 'rejected', text: 'This quote was declined' },
    { state: 'revoked', text: 'This quote was withdrawn' },
    { state: 'deleted', text: 'The quoted post is no longer available' }
  ] as const)(
    'renders the $state tombstone without fetching',
    async ({ state, text }) => {
      render(<QuoteCard quote={quote({ state })} currentTime={CURRENT_TIME} />)
      expect(screen.getByText(text)).toBeInTheDocument()
      await waitFor(() => expect(mockGetStatusById).not.toHaveBeenCalled())
    }
  )

  it('stops click event propagation so parent handlers are not triggered', async () => {
    mockGetStatusById.mockResolvedValue(mastodonStatus())
    const parentClick = vi.fn()

    render(
      <div onClick={parentClick}>
        <QuoteCard quote={quote()} currentTime={CURRENT_TIME} />
      </div>
    )

    const link = await screen.findByRole('link')
    fireEvent.click(link)

    expect(parentClick).not.toHaveBeenCalled()
  })
})
