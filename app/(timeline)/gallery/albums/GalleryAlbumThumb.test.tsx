/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import { buildGalleryItem } from '@/lib/components/gallery/__fixtures__/galleryItems'
import {
  PostModerationContext,
  type PostModerationContextValue
} from '@/lib/components/preferences/PostModerationContext'
import type { Attachment } from '@/lib/types/domain/attachment'
import { DEFAULT_BLUESKY_LABEL_PREFS } from '@/lib/utils/blueskyLabels'

import { GalleryAlbumThumb } from './GalleryAlbumThumb'

vi.mock('@/lib/components/posts/media', () => ({
  Media: ({ attachment }: { attachment?: Attachment }) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={attachment?.url} alt="" data-testid="plain-media" />
  )
}))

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

describe('GalleryAlbumThumb', () => {
  it('renders a blurred cover with no label text for a covered item', () => {
    const base = buildGalleryItem('1')
    const item = {
      ...base,
      attachment: {
        ...base.attachment,
        statusSensitive: true
      }
    }

    render(
      <PostModerationContext.Provider value={moderationValue()}>
        <GalleryAlbumThumb item={item} />
      </PostModerationContext.Provider>
    )

    expect(screen.queryByTestId('plain-media')).not.toBeInTheDocument()
    const img = document.querySelector('img')
    expect(img).toHaveClass('blur-[36px]')
    expect(screen.queryByText('Sensitive media')).not.toBeInTheDocument()
  })

  it('names a covered item on request, for a cover large enough to read it', () => {
    const base = buildGalleryItem('1')
    const item = {
      ...base,
      attachment: { ...base.attachment, statusSensitive: true }
    }

    render(
      <PostModerationContext.Provider value={moderationValue()}>
        <GalleryAlbumThumb item={item} showCoverLabel />
      </PostModerationContext.Provider>
    )

    expect(screen.queryByTestId('plain-media')).not.toBeInTheDocument()
    expect(screen.getByText(/sensitive/i)).toBeInTheDocument()
  })

  it('renders the plain Media for the viewer’s own sensitive item', () => {
    const base = buildGalleryItem('1')
    const item = {
      ...base,
      attachment: {
        ...base.attachment,
        statusSensitive: true
      }
    }

    render(
      <PostModerationContext.Provider
        value={moderationValue({ ownActorIds: [item.attachment.actorId] })}
      >
        <GalleryAlbumThumb item={item} />
      </PostModerationContext.Provider>
    )

    expect(screen.getByTestId('plain-media')).toBeInTheDocument()
  })

  it('blurs an item hidden by a Bluesky hide label decision with no label text', () => {
    const base = buildGalleryItem('1')
    const item = {
      ...base,
      attachment: {
        ...base.attachment,
        statusBlueskyLabels: [{ src: 'moderation' as const, val: 'porn' }]
      }
    }

    render(
      <PostModerationContext.Provider
        value={moderationValue({
          labelPrefs: {
            ...DEFAULT_BLUESKY_LABEL_PREFS,
            adultContentEnabled: false
          }
        })}
      >
        <GalleryAlbumThumb item={item} />
      </PostModerationContext.Provider>
    )

    expect(screen.queryByTestId('plain-media')).not.toBeInTheDocument()
    expect(document.querySelector('img')).toHaveClass('blur-[36px]')
  })
})
