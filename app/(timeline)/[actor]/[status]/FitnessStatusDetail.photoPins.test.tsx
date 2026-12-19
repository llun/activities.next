/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, screen, within } from '@testing-library/react'

import type { ActivityPhotoPinView } from '@/lib/components/fitness/activityPhotoPin'
import type { Attachment } from '@/lib/types/domain/attachment'
import type { StatusNote } from '@/lib/types/domain/status'

import {
  buildStatus,
  notMe,
  renderDetail,
  resetFitnessStatusDetailMocks,
  routeData
} from './FitnessStatusDetail.testUtils'

vi.mock('@/lib/client/fitnessRoutes', () => ({
  getFitnessRouteData: vi.fn()
}))

vi.mock('@/lib/client', () => ({
  getTranslationCapability: vi.fn().mockResolvedValue({ enabled: false }),
  getTranslationLanguages: vi.fn().mockResolvedValue({}),
  getFitnessFilesByStatus: vi.fn(),
  getFitnessGearList: vi.fn(),
  getFitnessRouteData: vi.fn(),
  makeFitnessFilePrimary: vi.fn(),
  updateFitnessFileGear: vi.fn()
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

// The map panel itself is tested in ActivityMapPanel.test.tsx; this page only
// has to hand it the right pins and open the right photo.
vi.mock('./ActivityMapPanel', () => ({
  ActivityMapPanel: ({
    photoPins = [],
    onOpenPhoto
  }: {
    photoPins?: ActivityPhotoPinView[]
    onOpenPhoto?: (attachmentId: string) => void
  }) => (
    <div data-testid="activity-map">
      {photoPins.map((pin) => (
        <button
          key={pin.attachmentId}
          type="button"
          data-thumbnail={pin.thumbnailUrl ?? ''}
          onClick={() => onOpenPhoto?.(pin.attachmentId)}
        >
          {pin.label}
        </button>
      ))}
    </div>
  )
}))

// The panel is tested in RidePhotoPlacesPanel.test.tsx; this page only has to
// offer it to the owner of a post with photos to place.
vi.mock('./RidePhotoPlacesPanel', () => ({
  RidePhotoPlacesPanel: ({
    statusId,
    routeReady,
    activityType
  }: {
    statusId: string
    routeReady: boolean
    activityType?: string
  }) => (
    <div
      data-testid="ride-photo-places"
      data-status-id={statusId}
      data-route-ready={String(routeReady)}
      data-activity-type={activityType}
    />
  )
}))

const photo = (id: string, name: string): Attachment =>
  ({
    id,
    actorId: 'actor',
    statusId: 'status',
    type: 'Document',
    mediaType: 'image/jpeg',
    url: `https://activities.local/${id}.jpg`,
    thumbnailUrl: `https://activities.local/${id}-thumb.jpg`,
    name,
    width: 1200,
    height: 800,
    createdAt: 0,
    updatedAt: 0
  }) as Attachment

const withPhotos = (overrides: Partial<StatusNote> = {}) =>
  buildStatus({
    attachments: [photo('photo-1', 'Heron'), photo('photo-2', '')],
    ...overrides
  })

const pins = [
  { attachmentId: 'photo-1', latitude: 52.1, longitude: 13.1 },
  { attachmentId: 'photo-2', latitude: 52.2, longitude: 13.2 },
  // No longer on the post: dropped.
  { attachmentId: 'photo-gone', latitude: 52.3, longitude: 13.3 }
]

describe('FitnessStatusDetail photo pins', () => {
  beforeEach(() => {
    resetFitnessStatusDetailMocks()
  })

  const status = withPhotos()

  it("draws the post's pinned photos and opens one in the media viewer", () => {
    const onShowAttachment = vi.fn()
    renderDetail({
      status,
      photoPins: pins,
      onShowAttachment,
      initialRouteData: { fitnessFileId: 'fit-1', data: routeData }
    })

    const heron = screen.getByRole('button', { name: 'Heron' })
    expect(heron).toHaveAttribute(
      'data-thumbnail',
      'https://activities.local/photo-1-thumb.jpg'
    )
    // A photo with no alt text still gets a name.
    expect(
      screen.getByRole('button', { name: 'Photo from this activity' })
    ).toBeInTheDocument()
    expect(
      within(screen.getByTestId('activity-map')).getAllByRole('button')
    ).toHaveLength(2)

    fireEvent.click(heron)
    expect(onShowAttachment).toHaveBeenCalledWith(status.attachments, 0)
  })

  it('keeps the photos off the map while they are covered', () => {
    renderDetail({
      status: withPhotos({ sensitive: true } as Partial<StatusNote>),
      photoPins: pins,
      initialRouteData: { fitnessFileId: 'fit-1', data: routeData }
    })
    // Shown past the cover, the map still holds no photo.
    fireEvent.click(screen.getByRole('button', { name: 'Show map' }))
    expect(screen.getByTestId('activity-map')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Heron' })
    ).not.toBeInTheDocument()
  })
})

describe('FitnessStatusDetail photo placing panel', () => {
  beforeEach(() => {
    resetFitnessStatusDetailMocks()
  })

  const withMedia = (
    overrides: Partial<Attachment> = {}
  ): Partial<StatusNote> => ({
    attachments: [
      { ...photo('photo-1', 'Heron'), mediaId: 'media-1', ...overrides }
    ]
  })

  it("offers the owner to place the post's photos once the route is read", () => {
    renderDetail({
      status: buildStatus(withMedia()),
      initialRouteData: { fitnessFileId: 'fit-1', data: routeData }
    })
    const panel = screen.getByTestId('ride-photo-places')
    expect(panel).toHaveAttribute(
      'data-status-id',
      'https://activities.local/users/athlete/statuses/ride-1'
    )
    expect(panel).toHaveAttribute('data-route-ready', 'true')
    // The panel words itself for the activity (a ride, a run).
    expect(panel).toHaveAttribute('data-activity-type', 'ride')
  })

  it('is not offered to anyone else', () => {
    renderDetail({
      status: buildStatus(withMedia()),
      currentActor: notMe,
      initialRouteData: { fitnessFileId: 'fit-1', data: routeData }
    })
    expect(screen.queryByTestId('ride-photo-places')).not.toBeInTheDocument()
  })

  it.each([
    ['no photo of its own', { mediaId: undefined }],
    ['only the route map', { isRouteMap: true }],
    ['only a video', { mediaType: 'video/mp4' }]
  ])('is not offered for a post with %s', (_label, overrides) => {
    renderDetail({
      status: buildStatus(withMedia(overrides as Partial<Attachment>)),
      initialRouteData: { fitnessFileId: 'fit-1', data: routeData }
    })
    expect(screen.queryByTestId('ride-photo-places')).not.toBeInTheDocument()
  })
})
