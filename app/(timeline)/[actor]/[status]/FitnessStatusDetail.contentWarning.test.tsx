/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, screen, within } from '@testing-library/react'

import { getTranslationCapability, getTranslationLanguages } from '@/lib/client'
import type { StatusNote } from '@/lib/types/domain/status'

import {
  actor,
  buildStatus,
  notMe,
  renderDetail,
  resetFitnessStatusDetailMocks
} from './FitnessStatusDetail.testUtils'

vi.mock('@/lib/client/fitnessRoutes', () => ({
  getFitnessRouteData: vi.fn()
}))

vi.mock('@/lib/client', () => ({
  getTranslationCapability: vi.fn(),
  getTranslationLanguages: vi.fn(),
  getStatusById: vi.fn(() => new Promise(() => {})),
  getFitnessFilesByStatus: vi.fn(),
  getFitnessGearList: vi.fn(),
  getFitnessRouteData: vi.fn(),
  makeFitnessFilePrimary: vi.fn(),
  updateFitnessFileGear: vi.fn()
}))

vi.mock('@/lib/utils/mapbox', () => ({
  loadMapboxModule: vi.fn()
}))

// The keyless GL loader never resolves here, so the interactive map stays in its
// initializing state (no real MapLibre script is injected in jsdom).
vi.mock('@/lib/utils/maplibre', () => ({
  loadMaplibreModule: vi.fn(() => new Promise(() => {})),
  OPENFREEMAP_STYLE_URL: 'https://tiles.openfreemap.org/styles/bright',
  OPENFREEMAP_HEATMAP_STYLE_URL: 'https://tiles.openfreemap.org/styles/positron'
}))

vi.mock('next/navigation', async () => {
  const { mockPush, mockRefresh } = await import('./FitnessStatusDetail.mocks')
  return { useRouter: () => ({ refresh: mockRefresh, push: mockPush }) }
})

vi.mock('@/lib/utils/getStatusDetailPathClient', () => ({
  getStatusDetailPathClient: vi.fn(
    async (status: { id: string }) => `/@actor/${status.id}`
  )
}))

vi.mock('@/lib/components/posts/actor', () => ({
  ActorAvatar: () => <div data-testid="actor-avatar" />
}))

vi.mock('@/lib/components/posts/media', () => ({
  Media: () => <div data-testid="media" />
}))

// The MapKit surface is the one map path that is a component rather than an
// imperative GL handle, so it is where a test can read back the instant the
// page is asking the map to highlight.
vi.mock('@/lib/components/fitness/ActivityRouteMapKit', async () => ({
  ActivityRouteMapKit: (await import('./FitnessStatusDetail.mocks'))
    .MockActivityRouteMapKit
}))

vi.mock('@/lib/components/posts/post', async () => ({
  Post: (await import('./FitnessStatusDetail.mocks')).MockPost
}))

vi.mock('@/lib/components/posts/status-reply-box', () => ({
  StatusReplyBox: () => <div data-testid="comment-composer" />
}))

// Stubbed for the same reason `BrandedDeviceLink` is: this page only has to
// open the shared composer in the right mode against the right status and put
// it in the right place. What each mode renders is
// `lib/components/posts/inline-status-composer.test.tsx`'s job.
vi.mock('@/lib/components/posts/inline-status-composer', async () => ({
  InlineStatusComposer: (await import('./FitnessStatusDetail.mocks'))
    .MockInlineStatusComposer
}))

vi.mock('@/lib/components/posts/actions/reply-button', () => ({
  ReplyButton: ({ onReply }: { onReply?: () => void }) => (
    <button type="button" onClick={() => onReply?.()}>
      Reply
    </button>
  )
}))

vi.mock('@/lib/components/posts/actions/repost-button', () => ({
  RepostButton: () => <button type="button">Boost</button>
}))

vi.mock('@/lib/components/posts/actions/like-button', () => ({
  LikeButton: () => <button type="button">Like</button>
}))

vi.mock('@/lib/components/posts/actions/bookmark-button', () => ({
  BookmarkButton: () => <button type="button">Bookmark</button>
}))

// Flattened rather than driven as a real Radix menu; see MockPostMenu.
vi.mock('@/lib/components/posts/actions/post-menu', async () => ({
  PostMenu: (await import('./FitnessStatusDetail.mocks')).MockPostMenu
}))

// Stubbed rather than rendered: this page only has to forward the right props
// to it. Where each of the three renderings actually goes is asserted in
// `lib/components/posts/BrandedDeviceLink.test.tsx`.
vi.mock('@/lib/components/posts/BrandedDeviceLink', async () => ({
  BrandedDeviceLink: (await import('./FitnessStatusDetail.mocks'))
    .MockBrandedDeviceLink
}))

// A remote post the viewer did not write, with a route map image.
const withMap = (overrides: Partial<StatusNote> = {}): StatusNote =>
  buildStatus({
    actorId: 'https://remote.example/users/rider',
    actor: { ...actor, id: 'https://remote.example/users/rider' },
    isLocalActor: false,
    attachments: [
      {
        id: 'map-1',
        type: 'image',
        mediaType: 'image/png',
        url: 'https://remote.example/map.png',
        name: 'Activity route map',
        isRouteMap: true,
        width: 1200,
        height: 800
      }
    ],
    ...overrides
  } as Partial<StatusNote>)

// With no route data drawn, the map panel shows the route image to open.
const routeMap = () => screen.queryByLabelText('Open enlarged route map')
const hiddenMapNote = () =>
  screen.queryByText("The route map is hidden with the post's content.")

describe('FitnessStatusDetail content warnings', () => {
  beforeEach(() => {
    resetFitnessStatusDetailMocks()
    vi.mocked(getTranslationCapability).mockResolvedValue({
      enabled: false
    } as never)
    vi.mocked(getTranslationLanguages).mockResolvedValue({} as never)
  })

  it('hides the caption, photos and map behind the warning, and keeps the figures', () => {
    renderDetail({
      currentActor: notMe,
      status: withMap({ summary: 'Crash, minor injury' })
    })

    expect(
      screen.getByText(/Sensitive content — Crash, minor injury/)
    ).toBeInTheDocument()
    expect(screen.queryByText('Sunset loop')).not.toBeInTheDocument()
    expect(routeMap()).not.toBeInTheDocument()
    expect(hiddenMapNote()).toBeInTheDocument()
    expect(screen.getByTestId('activity-figure-band')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Show content' }))

    expect(screen.getByText('Sunset loop')).toBeInTheDocument()
    expect(routeMap()).toBeInTheDocument()
    expect(hiddenMapNote()).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Hide content' }))
    expect(routeMap()).not.toBeInTheDocument()
    expect(hiddenMapNote()).toBeInTheDocument()
  })

  it('closes the warning again for another post on the same page', () => {
    const { rerenderDetail } = renderDetail({
      currentActor: notMe,
      status: withMap({ summary: 'Crash, minor injury' })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Show content' }))
    expect(screen.getByText('Sunset loop')).toBeInTheDocument()

    rerenderDetail({
      currentActor: notMe,
      status: withMap({
        id: 'https://remote.example/users/rider/statuses/ride-2',
        summary: 'Another fall',
        text: 'Second loop'
      } as Partial<StatusNote>)
    })
    expect(
      screen.getByText(/Sensitive content — Another fall/)
    ).toBeInTheDocument()
    expect(screen.queryByText('Second loop')).not.toBeInTheDocument()
    expect(hiddenMapNote()).toBeInTheDocument()
  })

  it('shows everything at once for a post with no warning', () => {
    renderDetail({ currentActor: notMe, status: withMap() })

    expect(screen.queryByText(/Sensitive content/)).not.toBeInTheDocument()
    expect(screen.getByText('Sunset loop')).toBeInTheDocument()
    expect(routeMap()).toBeInTheDocument()
  })

  it('wraps the author warning in a moderation label warning, as in the feed', () => {
    renderDetail({
      currentActor: notMe,
      status: withMap({
        summary: 'Crash, minor injury',
        blueskyLabels: [{ val: 'misleading', src: 'moderation' }]
      } as Partial<StatusNote>)
    })

    expect(
      screen.getByText(/labeled by Bluesky Moderation/)
    ).toBeInTheDocument()
    expect(screen.queryByText(/Crash, minor injury/)).not.toBeInTheDocument()
    expect(hiddenMapNote()).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Show content' }))
    // The author's own warning is next, and the map still waits.
    expect(
      screen.getByText(/Sensitive content — Crash, minor injury/)
    ).toBeInTheDocument()
    expect(screen.queryByText('Sunset loop')).not.toBeInTheDocument()
    expect(hiddenMapNote()).toBeInTheDocument()

    // The label's card now reads Hide; the author's is the one to open.
    fireEvent.click(screen.getByRole('button', { name: 'Show content' }))
    expect(screen.getByText('Sunset loop')).toBeInTheDocument()
    expect(routeMap()).toBeInTheDocument()
  })

  it("closes the author's warning again with the label's card around it", () => {
    renderDetail({
      currentActor: notMe,
      status: withMap({
        summary: 'Crash, minor injury',
        blueskyLabels: [{ val: 'misleading', src: 'moderation' }]
      } as Partial<StatusNote>)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Show content' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show content' }))
    expect(hiddenMapNote()).not.toBeInTheDocument()

    // Hide the label's card (the first Hide), then open it again.
    fireEvent.click(screen.getAllByRole('button', { name: 'Hide content' })[0])
    fireEvent.click(screen.getByRole('button', { name: 'Show content' }))
    expect(
      screen.getByText(/Sensitive content — Crash, minor injury/)
    ).toBeInTheDocument()
    expect(screen.queryByText('Sunset loop')).not.toBeInTheDocument()
    expect(hiddenMapNote()).toBeInTheDocument()
  })

  it('hides the map behind a label warning on a post with no warning of its own', () => {
    renderDetail({
      currentActor: notMe,
      status: withMap({
        blueskyLabels: [{ val: 'misleading', src: 'moderation' }]
      } as Partial<StatusNote>)
    })

    expect(hiddenMapNote()).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show content' }))
    expect(routeMap()).toBeInTheDocument()
  })

  it('shows the quoted post under the caption, behind the same warning', () => {
    renderDetail({
      currentActor: notMe,
      status: withMap({
        summary: 'Crash, minor injury',
        quote: {
          state: 'deleted',
          quotedStatusId: 'https://remote.example/statuses/gone'
        }
      } as Partial<StatusNote>)
    })

    expect(
      screen.queryByText('The quoted post is no longer available')
    ).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show content' }))
    expect(
      screen.getByText('The quoted post is no longer available')
    ).toBeInTheDocument()
  })
})

describe('FitnessStatusDetail covered photos', () => {
  beforeEach(() => {
    resetFitnessStatusDetailMocks()
    vi.mocked(getTranslationCapability).mockResolvedValue({
      enabled: false
    } as never)
    vi.mocked(getTranslationLanguages).mockResolvedValue({} as never)
  })

  it('covers the map of a sensitive post until the reader shows it', () => {
    renderDetail({
      currentActor: notMe,
      status: withMap({ sensitive: true } as Partial<StatusNote>)
    })

    // No warning: the caption shows, and the map waits behind its own cover.
    expect(screen.getByText('Sunset loop')).toBeInTheDocument()
    expect(routeMap()).not.toBeInTheDocument()
    expect(screen.getByText('Sensitive media')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Show map' }))
    expect(routeMap()).toBeInTheDocument()
  })

  it('names the warning, not the cover, while a warning is closed', () => {
    renderDetail({
      currentActor: notMe,
      status: withMap({
        sensitive: true,
        summary: 'Crash, minor injury'
      } as Partial<StatusNote>)
    })

    expect(hiddenMapNote()).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Show map' })
    ).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show content' }))
    expect(screen.getByRole('button', { name: 'Show map' })).toBeInTheDocument()
  })

  it('moves focus to the map that Show map revealed', () => {
    renderDetail({
      currentActor: notMe,
      status: withMap({ sensitive: true } as Partial<StatusNote>)
    })

    const showMap = screen.getByRole('button', { name: 'Show map' })
    showMap.focus()
    fireEvent.click(showMap)
    expect(routeMap()).toHaveFocus()
  })

  it('opens the shown map enlarged on its own while the photos stay covered', () => {
    const onShowAttachment = vi.fn()
    const status = withMap({ sensitive: true } as Partial<StatusNote>)
    status.attachments = [
      {
        id: 'photo-1',
        type: 'image',
        mediaType: 'image/jpeg',
        url: 'https://remote.example/photo.jpg',
        name: 'Summit',
        width: 1200,
        height: 800
      },
      ...status.attachments
    ] as StatusNote['attachments']
    renderDetail({ currentActor: notMe, status, onShowAttachment })

    fireEvent.click(screen.getByRole('button', { name: 'Show map' }))
    fireEvent.click(routeMap()!)

    expect(onShowAttachment).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 'map-1' })],
      0
    )
  })

  it('covers the map again once the warning is closed and reopened', () => {
    renderDetail({
      currentActor: notMe,
      status: withMap({
        sensitive: true,
        summary: 'Crash, minor injury'
      } as Partial<StatusNote>)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Show content' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show map' }))
    expect(routeMap()).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Hide content' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show content' }))
    expect(routeMap()).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Show map' })).toBeInTheDocument()
  })
})

describe('FitnessStatusDetail translation', () => {
  beforeEach(() => {
    resetFitnessStatusDetailMocks()
    vi.mocked(getTranslationCapability).mockResolvedValue({
      enabled: true,
      defaultLanguage: 'en'
    } as never)
    vi.mocked(getTranslationLanguages).mockResolvedValue({
      es: ['en']
    } as never)
  })

  it('offers another reader Translate under the caption', async () => {
    renderDetail({
      currentActor: notMe,
      status: withMap({ language: 'es', text: 'Vuelta al atardecer' })
    })

    const post = screen.getByRole('article')
    expect(
      await within(post).findByRole('button', {
        name: /Translate from Spanish/
      })
    ).toBeInTheDocument()
  })

  it('gives the author no inline Translate under their own caption', async () => {
    renderDetail({
      currentActor: actor,
      status: buildStatus({ language: 'es', text: 'Vuelta al atardecer' })
    })

    await screen.findByText('Vuelta al atardecer')
    expect(
      screen.queryByRole('button', { name: /Translate from Spanish/ })
    ).not.toBeInTheDocument()
  })

  it('gives the author "Translate…" in the post menu instead', async () => {
    vi.mocked(getTranslationLanguages).mockResolvedValue({
      en: ['es']
    } as never)
    renderDetail({
      currentActor: actor,
      status: buildStatus({ language: 'en', text: 'Sunset loop' })
    })

    const menu = screen.getByTestId('post-menu')
    expect(
      await within(menu).findByRole('menuitem', { name: 'Translate…' })
    ).toBeInTheDocument()
  })

  it('offers no Translate to a signed-out reader', async () => {
    renderDetail({
      currentActor: null,
      status: withMap({ language: 'es', text: 'Vuelta al atardecer' })
    })

    await screen.findByText('Vuelta al atardecer')
    expect(getTranslationCapability).not.toHaveBeenCalled()
  })
})
