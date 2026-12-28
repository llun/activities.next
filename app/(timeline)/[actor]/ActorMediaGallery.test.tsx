/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'

import { getActorMedia } from '@/lib/client'
import { forgetListPlaces } from '@/lib/client/listPlaceChanges'
import { getListPlaceGeneration } from '@/lib/components/posts/listPlaces'
import {
  PostModerationContext,
  type PostModerationContextValue
} from '@/lib/components/preferences/PostModerationContext'
import {
  installFakeNavigation,
  uninstallFakeNavigation
} from '@/lib/testing/fakeNavigation'
import { Attachment } from '@/lib/types/domain/attachment'
import { DEFAULT_BLUESKY_LABEL_PREFS } from '@/lib/utils/blueskyLabels'

import { ActorMediaGallery } from './ActorMediaGallery'

vi.mock('@/lib/client', () => ({ getActorMedia: vi.fn() }))

const moderationValue = (
  overrides: Partial<PostModerationContextValue> = {}
): PostModerationContextValue => ({
  signedIn: true,
  ownActorIds: [],
  labelPrefs: DEFAULT_BLUESKY_LABEL_PREFS,
  mediaDisplay: 'default',
  setMediaDisplay: () => {},
  ...overrides
})

const currentTime = new Date('2026-04-26T10:00:00.000Z').getTime()

const buildAttachment = (overrides: Partial<Attachment> = {}): Attachment => ({
  id: 'attachment-1',
  actorId: 'https://activities.local/users/llun',
  statusId: 'https://activities.local/users/llun/statuses/post-1',
  type: 'Document',
  mediaType: 'image/jpeg',
  url: 'https://activities.local/media/1.jpg',
  name: '',
  createdAt: currentTime,
  updatedAt: currentTime,
  ...overrides
})

describe('ActorMediaGallery', () => {
  it('renders an ALT badge on thumbnails with descriptions and none on undescribed ones', () => {
    const described = buildAttachment({
      id: 'attachment-1',
      name: 'Cat in the garden'
    })
    const undescribed = buildAttachment({
      id: 'attachment-2',
      name: ''
    })

    render(
      <ActorMediaGallery
        actorId="https://activities.local/users/llun"
        initialAttachments={[described, undescribed]}
      />
    )

    // Only one ALT badge should be rendered
    const altBadges = screen.getAllByText('ALT')
    expect(altBadges).toHaveLength(1)
  })

  it('opens MediasModal when a thumbnail is clicked and shows the alt text in the Details overlay', () => {
    const attachment = buildAttachment({
      id: 'attachment-1',
      name: 'Cat in the garden'
    })

    render(
      <ActorMediaGallery
        actorId="https://activities.local/users/llun"
        initialAttachments={[attachment]}
      />
    )

    const button = screen.getByRole('button', {
      name: 'Open media: Cat in the garden'
    })
    fireEvent.click(button)

    expect(
      screen.getByRole('dialog', { name: 'Media viewer' })
    ).toBeInTheDocument()
    // The alt text is in the viewer's Details overlay, hidden until asked for.
    fireEvent.click(screen.getByRole('button', { name: 'Details' }))
    expect(
      screen.getByRole('region', { name: 'Photo details' })
    ).toHaveTextContent('Cat in the garden')
  })

  it('applies keyboard focus-visible outline classes on thumbnail buttons', () => {
    render(
      <ActorMediaGallery
        actorId="https://activities.local/users/llun"
        initialAttachments={[
          buildAttachment({ id: 'attachment-1', name: 'Cat' })
        ]}
      />
    )

    expect(screen.getByRole('button', { name: 'Open media: Cat' })).toHaveClass(
      'focus-visible:outline-2',
      'focus-visible:outline-primary'
    )
  })

  it('renders engagement counts overlay with favorite, comment, and repost counts', () => {
    const attachment = buildAttachment({
      id: 'attachment-1',
      statusId: 'https://activities.local/users/llun/statuses/post-1'
    })

    const status = {
      id: 'https://activities.local/users/llun/statuses/post-1',
      url: 'https://activities.local/users/llun/statuses/post-1',
      actorId: 'https://activities.local/users/llun',
      actor: null,
      type: 'Note' as const,
      text: 'Photo post',
      to: [],
      cc: [],
      edits: [],
      reply: '',
      replies: [],
      totalReplies: 14,
      actorAnnounceStatusId: null,
      isActorLiked: false,
      isActorBookmarked: false,
      totalLikes: 42,
      totalShares: 7,
      attachments: [attachment],
      tags: [],
      createdAt: currentTime,
      updatedAt: currentTime,
      isLocalActor: true
    }

    render(
      <ActorMediaGallery
        actorId="https://activities.local/users/llun"
        initialAttachments={[attachment]}
        statuses={[status]}
      />
    )

    const overlay = screen.getByTestId('media-overlay-attachment-1')
    expect(overlay).toBeInTheDocument()
    // Its z-20 stays inside the tile, under the pinned connection status strip.
    expect(screen.getByRole('button', { name: /^Open media/ })).toHaveClass(
      'isolate'
    )
    expect(screen.getByTitle('42 likes')).toBeInTheDocument()
    expect(screen.getByTitle('14 comments')).toBeInTheDocument()
    expect(screen.getByTitle('7 reposts')).toBeInTheDocument()
    expect(screen.getByText('42')).toBeInTheDocument()
    expect(screen.getByText('14')).toBeInTheDocument()
    expect(screen.getByText('7')).toBeInTheDocument()
  })

  it('renders album indicator for multi-photo statuses and video indicator for video attachments', () => {
    const photo1 = buildAttachment({
      id: 'photo-1',
      statusId: 'https://activities.local/users/llun/statuses/post-multi'
    })
    const photo2 = buildAttachment({
      id: 'photo-2',
      statusId: 'https://activities.local/users/llun/statuses/post-multi'
    })
    const video = buildAttachment({
      id: 'video-1',
      mediaType: 'video/mp4',
      statusId: 'https://activities.local/users/llun/statuses/post-video'
    })

    const multiStatus = {
      id: 'https://activities.local/users/llun/statuses/post-multi',
      url: 'https://activities.local/users/llun/statuses/post-multi',
      actorId: 'https://activities.local/users/llun',
      actor: null,
      type: 'Note' as const,
      text: 'Multi photo',
      to: [],
      cc: [],
      edits: [],
      reply: '',
      replies: [],
      totalReplies: 0,
      actorAnnounceStatusId: null,
      isActorLiked: false,
      isActorBookmarked: false,
      totalLikes: 0,
      totalShares: 0,
      attachments: [photo1, photo2],
      tags: [],
      createdAt: currentTime,
      updatedAt: currentTime,
      isLocalActor: true
    }

    const videoStatus = {
      id: 'https://activities.local/users/llun/statuses/post-video',
      url: 'https://activities.local/users/llun/statuses/post-video',
      actorId: 'https://activities.local/users/llun',
      actor: null,
      type: 'Note' as const,
      text: 'Video post',
      to: [],
      cc: [],
      edits: [],
      reply: '',
      replies: [],
      totalReplies: 0,
      actorAnnounceStatusId: null,
      isActorLiked: false,
      isActorBookmarked: false,
      totalLikes: 0,
      totalShares: 0,
      attachments: [video],
      tags: [],
      createdAt: currentTime,
      updatedAt: currentTime,
      isLocalActor: true
    }

    render(
      <ActorMediaGallery
        actorId="https://activities.local/users/llun"
        initialAttachments={[photo1, video]}
        statuses={[multiStatus, videoStatus]}
      />
    )

    expect(screen.getByTestId('album-indicator')).toBeInTheDocument()
    expect(screen.getByTestId('video-indicator')).toBeInTheDocument()
  })

  it('derives attachments from statuses and hides standalone load more button when isPixelfed is true', () => {
    const attachment = buildAttachment({
      id: 'pixelfed-att-1',
      name: 'Pixelfed photo'
    })

    const pixelfedStatus = {
      id: 'https://pixelfed.example/p/user/1',
      url: 'https://pixelfed.example/p/user/1',
      actorId: 'https://pixelfed.example/users/user',
      actor: null,
      type: 'Note' as const,
      text: 'Pixelfed photo',
      to: [],
      cc: [],
      edits: [],
      reply: '',
      replies: [],
      totalReplies: 2,
      actorAnnounceStatusId: null,
      isActorLiked: false,
      isActorBookmarked: false,
      totalLikes: 10,
      totalShares: 3,
      attachments: [attachment],
      tags: [],
      createdAt: currentTime,
      updatedAt: currentTime,
      isLocalActor: false
    }

    render(
      <ActorMediaGallery
        actorId="https://pixelfed.example/users/user"
        initialAttachments={[]}
        statuses={[pixelfedStatus]}
        isPixelfed={true}
      />
    )

    expect(
      screen.getByRole('button', { name: 'Open media: Pixelfed photo' })
    ).toBeInTheDocument()
    expect(screen.queryByText('Load more')).not.toBeInTheDocument()
  })

  describe('per-viewer media moderation', () => {
    const ownerId = 'https://activities.local/users/llun'

    it('covers a sensitive tile with label and no counts, reveals on first click, opens modal on second, and filters modal to visible items', () => {
      const sensitive = buildAttachment({
        id: 'att-sensitive',
        name: 'Sensitive photo',
        statusId: `${ownerId}/statuses/post-sensitive`,
        statusSensitive: true
      })
      const normal = buildAttachment({
        id: 'att-normal',
        name: 'Normal photo',
        statusId: `${ownerId}/statuses/post-normal`,
        statusSensitive: false
      })
      const sensitiveStatus = {
        id: `${ownerId}/statuses/post-sensitive`,
        url: `${ownerId}/statuses/post-sensitive`,
        actorId: ownerId,
        actor: null,
        type: 'Note' as const,
        text: 'Sensitive',
        sensitive: true,
        to: [],
        cc: [],
        edits: [],
        reply: '',
        replies: [],
        totalReplies: 5,
        actorAnnounceStatusId: null,
        isActorLiked: false,
        isActorBookmarked: false,
        totalLikes: 99,
        totalShares: 3,
        attachments: [sensitive],
        tags: [],
        createdAt: currentTime,
        updatedAt: currentTime,
        isLocalActor: true
      }

      render(
        <PostModerationContext.Provider value={moderationValue()}>
          <ActorMediaGallery
            actorId={ownerId}
            initialAttachments={[sensitive, normal]}
            statuses={[sensitiveStatus]}
          />
        </PostModerationContext.Provider>
      )

      const coverButton = screen.getByRole('button', {
        name: 'Show media: Sensitive media'
      })
      expect(coverButton).toHaveAttribute(
        'title',
        'Sensitive media · Marked sensitive by the author'
      )
      expect(screen.getByText('Sensitive media')).toBeInTheDocument()
      expect(
        screen.queryByTestId('media-overlay-att-sensitive')
      ).not.toBeInTheDocument()
      expect(screen.queryByTitle('99 favorites')).not.toBeInTheDocument()
      expect(screen.getAllByText('ALT')).toHaveLength(1)

      // Clicking the uncovered tile opens the modal with ONLY the visible item.
      fireEvent.click(
        screen.getByRole('button', { name: 'Open media: Normal photo' })
      )
      expect(
        screen.getByRole('dialog', { name: 'Media viewer' })
      ).toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: 'Next media' })
      ).not.toBeInTheDocument()
      fireEvent.click(
        screen.getByRole('button', { name: 'Close media dialog' })
      )

      // First click on covered tile reveals it without opening the modal.
      fireEvent.click(coverButton)
      expect(
        screen.queryByRole('dialog', { name: 'Media viewer' })
      ).not.toBeInTheDocument()
      expect(
        screen.getByTestId('media-overlay-att-sensitive')
      ).toBeInTheDocument()

      // Second click opens the modal, now with both visible items.
      fireEvent.click(
        screen.getByRole('button', { name: 'Open media: Sensitive photo' })
      )
      expect(
        screen.getByRole('dialog', { name: 'Media viewer' })
      ).toBeInTheDocument()
      expect(
        screen.getByRole('button', { name: 'Next media' })
      ).toBeInTheDocument()
    })

    it('leaves out attachments of posts hidden by Bluesky label preferences', () => {
      const hidden = buildAttachment({
        id: 'att-hidden',
        name: 'Hidden photo',
        statusBlueskyLabels: [{ src: 'moderation', val: 'porn' }]
      })
      const visible = buildAttachment({
        id: 'att-visible',
        name: 'Visible photo'
      })

      render(
        <PostModerationContext.Provider
          value={moderationValue({
            labelPrefs: {
              ...DEFAULT_BLUESKY_LABEL_PREFS,
              adultContentEnabled: false
            }
          })}
        >
          <ActorMediaGallery
            actorId={ownerId}
            initialAttachments={[hidden, visible]}
          />
        </PostModerationContext.Provider>
      )

      expect(screen.queryByText('Hidden photo')).not.toBeInTheDocument()
      expect(
        screen.getByRole('button', { name: 'Open media: Visible photo' })
      ).toBeInTheDocument()
      expect(screen.getAllByRole('button')).toHaveLength(1)
    })

    it('never covers the viewer’s own media', () => {
      const ownSensitive = buildAttachment({
        id: 'att-own',
        name: 'Own sensitive',
        statusSensitive: true
      })

      render(
        <PostModerationContext.Provider
          value={moderationValue({
            ownActorIds: [ownerId],
            mediaDisplay: 'hide_all'
          })}
        >
          <ActorMediaGallery
            actorId={ownerId}
            initialAttachments={[ownSensitive]}
          />
        </PostModerationContext.Provider>
      )

      expect(
        screen.getByRole('button', { name: 'Open media: Own sensitive' })
      ).toBeInTheDocument()
      expect(screen.queryByText('Sensitive media')).not.toBeInTheDocument()
    })

    it('respects mediaDisplay show_all and hide_all', () => {
      const sensitive = buildAttachment({
        id: 'att-sens',
        name: 'Sensitive photo',
        statusSensitive: true
      })
      const plain = buildAttachment({
        id: 'att-plain',
        name: 'Plain photo',
        statusSensitive: false
      })

      const { rerender } = render(
        <PostModerationContext.Provider
          value={moderationValue({ mediaDisplay: 'show_all' })}
        >
          <ActorMediaGallery
            actorId={ownerId}
            initialAttachments={[sensitive, plain]}
          />
        </PostModerationContext.Provider>
      )

      expect(
        screen.getByRole('button', { name: 'Open media: Sensitive photo' })
      ).toBeInTheDocument()
      expect(
        screen.getByRole('button', { name: 'Open media: Plain photo' })
      ).toBeInTheDocument()

      rerender(
        <PostModerationContext.Provider
          value={moderationValue({ mediaDisplay: 'hide_all' })}
        >
          <ActorMediaGallery
            actorId={ownerId}
            initialAttachments={[sensitive, plain]}
          />
        </PostModerationContext.Provider>
      )

      expect(
        screen.getAllByRole('button', { name: 'Show media: Media hidden' })
      ).toHaveLength(2)
    })

    it('closes the viewer cleanly when moderation covers the open item', () => {
      const first = buildAttachment({
        id: 'att-1',
        name: 'First photo'
      })
      const second = buildAttachment({
        id: 'att-2',
        name: 'Second photo'
      })

      const { rerender } = render(
        <PostModerationContext.Provider
          value={moderationValue({ mediaDisplay: 'default' })}
        >
          <ActorMediaGallery
            actorId={ownerId}
            initialAttachments={[first, second]}
          />
        </PostModerationContext.Provider>
      )

      fireEvent.click(
        screen.getByRole('button', { name: 'Open media: Second photo' })
      )
      expect(
        screen.getByRole('dialog', { name: 'Media viewer' })
      ).toBeInTheDocument()

      rerender(
        <PostModerationContext.Provider
          value={moderationValue({ mediaDisplay: 'hide_all' })}
        >
          <ActorMediaGallery
            actorId={ownerId}
            initialAttachments={[first, second]}
          />
        </PostModerationContext.Provider>
      )

      expect(
        screen.queryByRole('dialog', { name: 'Media viewer' })
      ).not.toBeInTheDocument()

      // The first tap on the newly covered tile only uncovers it.
      fireEvent.click(
        screen.getAllByRole('button', { name: 'Show media: Media hidden' })[1]
      )
      expect(
        screen.queryByRole('dialog', { name: 'Media viewer' })
      ).not.toBeInTheDocument()
      expect(
        screen.getByRole('button', { name: 'Open media: Second photo' })
      ).toBeInTheDocument()
    })

    it('covers the media of a post behind a content warning label', () => {
      const warned = buildAttachment({
        id: 'att-warned',
        name: 'Warned photo',
        statusBlueskyLabels: [{ val: '!warn', src: 'moderation' }]
      })

      render(
        <PostModerationContext.Provider value={moderationValue()}>
          <ActorMediaGallery actorId={ownerId} initialAttachments={[warned]} />
        </PostModerationContext.Provider>
      )

      expect(
        screen.getByRole('button', { name: 'Show media: Content warning' })
      ).toHaveAttribute(
        'title',
        'Content warning · Labeled by Bluesky Moderation'
      )
      expect(
        screen.queryByRole('button', { name: 'Open media: Warned photo' })
      ).not.toBeInTheDocument()
    })
  })

  it('shows the media it had loaded on Back', async () => {
    const media = (start: number, count: number) =>
      Array.from({ length: count }, (_, index) =>
        buildAttachment({ id: `a-${start + index}`, createdAt: start + index })
      )
    forgetListPlaces()
    window.scrollTo = vi.fn()
    const navigation = installFakeNavigation('/@llun?tab=media')
    vi.mocked(getActorMedia).mockResolvedValueOnce(media(25, 5))
    const first = media(0, 25)
    const gallery = () =>
      render(
        <ActorMediaGallery
          actorId="https://activities.local/users/llun"
          initialAttachments={first}
        />
      )
    const { unmount } = gallery()
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    expect(
      await screen.findByRole('button', { name: 'Open media 30' })
    ).toBeInTheDocument()

    act(() => {
      navigation.push('/post')
      unmount()
    })
    act(() => navigation.go(-1))
    gallery()
    expect(
      screen.getByRole('button', { name: 'Open media 30' })
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Load more' })
    ).not.toBeInTheDocument()
    uninstallFakeNavigation()
  })

  it('does not keep media its page read before the lists were forgotten', () => {
    window.scrollTo = vi.fn()
    const navigation = installFakeNavigation('/@llun')
    const placeGeneration = getListPlaceGeneration()
    // Unfollowed from the profile, before the Media tab was opened.
    forgetListPlaces()
    const gallery = (id: string) =>
      render(
        <ActorMediaGallery
          actorId="https://activities.local/users/llun"
          initialAttachments={[buildAttachment({ id, name: id })]}
          placeGeneration={placeGeneration}
        />
      )
    const { unmount } = gallery('before')
    act(() => {
      navigation.push('/post')
      unmount()
    })
    act(() => navigation.go(-1))
    gallery('after')
    expect(screen.getByAltText('after')).toBeInTheDocument()
    expect(screen.queryByAltText('before')).not.toBeInTheDocument()
    uninstallFakeNavigation()
  })
})
