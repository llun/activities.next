/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import {
  createMockAnnounce,
  createMockNote
} from '@/lib/components/posts/__fixtures__/timeline-context'
import type { Status, StatusNote } from '@/lib/types/domain/status'
import {
  type BlueskyLabelPrefs,
  DEFAULT_BLUESKY_LABEL_PREFS
} from '@/lib/utils/blueskyLabels'

import {
  PostModerationProvider,
  usePostModerationContext
} from './PostModerationContext'
import { useIsPostHidden, usePostModeration } from './usePostModeration'

const mockGetBlueskyLabelPreferences = vi.fn()
vi.mock('@/lib/client/blueskyAccount', () => ({
  getBlueskyLabelPreferences: () => mockGetBlueskyLabelPreferences()
}))

const prefsWithRudeIgnored: BlueskyLabelPrefs = {
  adultContentEnabled: false,
  global: {},
  moderation: { rude: 'ignore' }
}

const Consumer = ({ status }: { status: StatusNote }) => {
  const { signedIn, mediaDisplay, setMediaDisplay } = usePostModerationContext()
  const moderation = usePostModeration(status)
  return (
    <div>
      <span data-testid="signed-in">{String(signedIn)}</span>
      <span data-testid="media-display">{mediaDisplay}</span>
      <span data-testid="hidden">{String(moderation.hidden)}</span>
      <span data-testid="warning">{moderation.warning?.label ?? 'none'}</span>
      <span data-testid="cover">{moderation.mediaCover?.label ?? 'none'}</span>
      <button type="button" onClick={() => setMediaDisplay('show_all')}>
        Show all media
      </button>
    </div>
  )
}

const BoostConsumer = ({ status }: { status: Status }) => {
  const isPostHidden = useIsPostHidden()
  return <span data-testid="boost-hidden">{String(isPostHidden(status))}</span>
}

const rudeNote = () =>
  createMockNote({
    id: 'https://activities.local/users/bob/statuses/rude',
    blueskyLabels: [{ val: 'rude', src: 'moderation' }]
  })

describe('PostModerationProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.sessionStorage.clear()
    mockGetBlueskyLabelPreferences.mockResolvedValue({
      prefs: prefsWithRudeIgnored,
      fallback: false,
      actorId: 'actor-1'
    })
  })

  it('does not fetch preferences for a signed-out viewer', () => {
    render(
      <PostModerationProvider actorId={null}>
        <Consumer status={rudeNote()} />
      </PostModerationProvider>
    )

    expect(mockGetBlueskyLabelPreferences).not.toHaveBeenCalled()
    expect(screen.getByTestId('signed-in').textContent).toBe('false')
  })

  it('does not fetch preferences for a viewer with no linked Bluesky account', () => {
    render(
      <PostModerationProvider actorId="actor-1">
        <Consumer status={rudeNote()} />
      </PostModerationProvider>
    )

    expect(mockGetBlueskyLabelPreferences).not.toHaveBeenCalled()
    expect(screen.getByTestId('signed-in').textContent).toBe('true')
  })

  it('fetches preferences for a linked viewer and applies them', async () => {
    render(
      <PostModerationProvider actorId="actor-1" blueskyActorId="bsky-1">
        <Consumer status={rudeNote()} />
      </PostModerationProvider>
    )

    expect(mockGetBlueskyLabelPreferences).toHaveBeenCalledTimes(1)
    // Bluesky's default hides `rude` until the viewer's own answer arrives.
    expect(screen.getByTestId('hidden').textContent).toBe('true')

    await waitFor(() =>
      expect(screen.getByTestId('hidden').textContent).toBe('false')
    )
  })

  it('caches the answer and applies it on the next mount before the fetch resolves', async () => {
    const first = render(
      <PostModerationProvider actorId="actor-1" blueskyActorId="bsky-1">
        <Consumer status={rudeNote()} />
      </PostModerationProvider>
    )

    await waitFor(() =>
      expect(screen.getByTestId('hidden').textContent).toBe('false')
    )
    expect(
      window.sessionStorage.getItem('bluesky-label-prefs:actor-1:bsky-1')
    ).toBe(JSON.stringify(prefsWithRudeIgnored))

    first.unmount()
    mockGetBlueskyLabelPreferences.mockReturnValue(new Promise(() => {}))

    render(
      <PostModerationProvider actorId="actor-1" blueskyActorId="bsky-1">
        <Consumer status={rudeNote()} />
      </PostModerationProvider>
    )

    expect(screen.getByTestId('hidden').textContent).toBe('false')
  })

  it('keeps the cached prefs when the answer fell back to the defaults', async () => {
    window.sessionStorage.setItem(
      'bluesky-label-prefs:actor-1:bsky-1',
      JSON.stringify(prefsWithRudeIgnored)
    )
    mockGetBlueskyLabelPreferences.mockResolvedValue({
      prefs: DEFAULT_BLUESKY_LABEL_PREFS,
      fallback: true,
      actorId: 'actor-1'
    })

    render(
      <PostModerationProvider actorId="actor-1" blueskyActorId="bsky-1">
        <Consumer status={rudeNote()} />
      </PostModerationProvider>
    )

    await waitFor(() =>
      expect(mockGetBlueskyLabelPreferences).toHaveBeenCalled()
    )
    // Let the provider handle the answer before checking it was ignored.
    await act(async () => {})
    expect(mockGetBlueskyLabelPreferences).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('hidden').textContent).toBe('false')
    expect(
      window.sessionStorage.getItem('bluesky-label-prefs:actor-1:bsky-1')
    ).toBe(JSON.stringify(prefsWithRudeIgnored))
  })

  it('keeps the cached prefs when the answer is for another actor', async () => {
    window.sessionStorage.setItem(
      'bluesky-label-prefs:actor-1:bsky-1',
      JSON.stringify(prefsWithRudeIgnored)
    )
    mockGetBlueskyLabelPreferences.mockResolvedValue({
      prefs: DEFAULT_BLUESKY_LABEL_PREFS,
      fallback: false,
      actorId: 'actor-2'
    })

    render(
      <PostModerationProvider actorId="actor-1" blueskyActorId="bsky-1">
        <Consumer status={rudeNote()} />
      </PostModerationProvider>
    )

    await waitFor(() =>
      expect(mockGetBlueskyLabelPreferences).toHaveBeenCalled()
    )
    // Let the provider handle the answer before checking it was ignored.
    await act(async () => {})
    expect(mockGetBlueskyLabelPreferences).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('hidden').textContent).toBe('false')
    expect(
      window.sessionStorage.getItem('bluesky-label-prefs:actor-1:bsky-1')
    ).toBe(JSON.stringify(prefsWithRudeIgnored))
  })

  it('ignores an invalid cached value', () => {
    window.sessionStorage.setItem(
      'bluesky-label-prefs:actor-1:bsky-1',
      JSON.stringify({ adultContentEnabled: 'yes', global: {}, moderation: {} })
    )
    mockGetBlueskyLabelPreferences.mockReturnValue(new Promise(() => {}))

    render(
      <PostModerationProvider actorId="actor-1" blueskyActorId="bsky-1">
        <Consumer status={rudeNote()} />
      </PostModerationProvider>
    )

    expect(screen.getByTestId('hidden').textContent).toBe('true')
  })

  it('never hides or covers the viewer’s own posts', () => {
    const own = createMockNote({
      id: 'https://activities.local/users/actor-1/statuses/own',
      actorId: 'actor-1',
      sensitive: true,
      blueskyLabels: [{ val: '!hide', src: 'moderation' }]
    })
    const ownBluesky = createMockNote({
      id: 'https://bsky.app/profile/bsky-1/post/own',
      actorId: 'bsky-1',
      sensitive: true,
      blueskyLabels: [{ val: '!hide', src: 'moderation' }]
    })

    render(
      <PostModerationProvider actorId="actor-1" blueskyActorId="bsky-1">
        <Consumer status={own} />
        <Consumer status={ownBluesky} />
      </PostModerationProvider>
    )

    expect(screen.getAllByTestId('hidden').map((el) => el.textContent)).toEqual(
      ['false', 'false']
    )
    expect(screen.getAllByTestId('cover').map((el) => el.textContent)).toEqual([
      'none',
      'none'
    ])
  })

  it('judges a boost by the boosted status', () => {
    const hiddenOriginal = createMockNote({
      id: 'https://origin.example/users/original/statuses/hidden',
      blueskyLabels: [{ val: '!hide', src: 'moderation' }]
    })
    const visibleOriginal = createMockNote({
      id: 'https://origin.example/users/original/statuses/visible'
    })

    render(
      <PostModerationProvider actorId="actor-1">
        <BoostConsumer
          status={createMockAnnounce({
            id: 'https://remote.example/users/booster/statuses/hidden',
            originalStatus: hiddenOriginal
          })}
        />
        <BoostConsumer
          status={createMockAnnounce({
            id: 'https://remote.example/users/booster/statuses/visible',
            originalStatus: visibleOriginal
          })}
        />
      </PostModerationProvider>
    )

    expect(
      screen.getAllByTestId('boost-hidden').map((el) => el.textContent)
    ).toEqual(['true', 'false'])
  })

  it('changes the media cover when the media display setting changes', () => {
    const sensitive = createMockNote({
      id: 'https://activities.local/users/bob/statuses/sensitive',
      sensitive: true
    })

    render(
      <PostModerationProvider actorId="actor-1">
        <Consumer status={sensitive} />
      </PostModerationProvider>
    )

    expect(screen.getByTestId('cover').textContent).toBe('Sensitive media')

    fireEvent.click(screen.getByRole('button', { name: 'Show all media' }))

    expect(screen.getByTestId('cover').textContent).toBe('none')
    expect(screen.getByTestId('media-display').textContent).toBe('show_all')
  })
})
