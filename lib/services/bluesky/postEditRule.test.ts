import {
  BLUESKY_EDIT_FACETS_MESSAGE,
  getBlueskyEditRefusal
} from '@/lib/services/bluesky/postEditRule'
import { BLUESKY_EDIT_REASONS } from '@/lib/utils/blueskyEditEligibility'

const REFUSED = 'refused'

const link = (byteStart: number, uri = 'https://example.com') => ({
  index: { byteStart, byteEnd: byteStart + uri.length },
  features: [{ $type: 'app.bsky.richtext.facet#link', uri }]
})

const post = (fields: Record<string, unknown> = {}) => ({
  $type: 'app.bsky.feed.post',
  text: 'Hello https://example.com',
  facets: [link(6)],
  langs: ['en'],
  embed: {
    $type: 'app.bsky.embed.images',
    images: [{ alt: 'old', image: { ref: { $link: 'bafy' } } }]
  },
  createdAt: '2026-12-16T00:00:00.000Z',
  ...fields
})

describe('getBlueskyEditRefusal', () => {
  it('takes a change of text, languages, alt text and facet ranges', () => {
    expect(
      getBlueskyEditRefusal(
        post(),
        post({
          text: 'Hello again https://example.com',
          facets: [link(12)],
          langs: ['th'],
          embed: {
            $type: 'app.bsky.embed.images',
            images: [{ alt: 'new', image: { ref: { $link: 'bafy' } } }]
          }
        }),
        REFUSED
      )
    ).toBeNull()
  })

  it('takes an added self-label and a video’s new alt text', () => {
    const video = { $type: 'app.bsky.embed.video', video: { ref: 'v' } }
    expect(
      getBlueskyEditRefusal(
        post({ embed: video }),
        post({
          embed: { ...video, alt: 'A clip' },
          labels: {
            $type: 'com.atproto.label.defs#selfLabels',
            values: [{ val: 'graphic-media' }]
          }
        }),
        REFUSED
      )
    ).toBeNull()
  })

  it('compares facets in order and with the keys another app wrote', () => {
    const tag = {
      index: { byteStart: 0, byteEnd: 4 },
      features: [{ $type: 'app.bsky.richtext.facet#tag', tag: 'tag' }]
    }
    expect(
      getBlueskyEditRefusal(
        post({ facets: [tag, link(6)] }),
        post({ facets: [link(6), tag] }),
        REFUSED
      )
    ).toBe(BLUESKY_EDIT_FACETS_MESSAGE)
    // Bluesky's app writes `$type` on each facet: dropping it is a change.
    const typed = { $type: 'app.bsky.richtext.facet', ...link(6) }
    expect(
      getBlueskyEditRefusal(
        post({ facets: [typed] }),
        post({ facets: [link(6)] }),
        REFUSED
      )
    ).toBe(BLUESKY_EDIT_FACETS_MESSAGE)
    expect(
      getBlueskyEditRefusal(
        post({ facets: [typed] }),
        post({ facets: [{ ...typed, index: { byteStart: 7, byteEnd: 26 } }] }),
        REFUSED
      )
    ).toBeNull()
  })

  it('keeps a field another app wrote as unchangeable', () => {
    expect(
      getBlueskyEditRefusal(
        post({ via: 'other-app' }),
        post({ via: 'other-app', text: 'Hello there https://example.com' }),
        REFUSED
      )
    ).toBeNull()
    expect(
      getBlueskyEditRefusal(
        post({ via: 'other-app' }),
        post({ via: 'changed' }),
        REFUSED
      )
    ).toBe(REFUSED)
  })

  it('refuses a changed, added or removed link, mention or tag', () => {
    expect(
      getBlueskyEditRefusal(
        post(),
        post({ facets: [link(6, 'https://example.org')] }),
        REFUSED
      )
    ).toBe(BLUESKY_EDIT_FACETS_MESSAGE)
    expect(getBlueskyEditRefusal(post(), post({ facets: [] }), REFUSED)).toBe(
      BLUESKY_EDIT_FACETS_MESSAGE
    )
    expect(
      getBlueskyEditRefusal(
        post({ facets: undefined }),
        post({ facets: [link(6)] }),
        REFUSED
      )
    ).toBe(BLUESKY_EDIT_FACETS_MESSAGE)
  })

  it('refuses a change of the media, and of anything else but the editable fields', () => {
    expect(
      getBlueskyEditRefusal(
        post(),
        post({
          embed: {
            $type: 'app.bsky.embed.images',
            images: [{ alt: 'old', image: { ref: { $link: 'other' } } }]
          }
        }),
        REFUSED
      )
    ).toBe(BLUESKY_EDIT_REASONS.media)
    expect(
      getBlueskyEditRefusal(
        post(),
        post({ createdAt: '2026-12-17T00:00:00.000Z' }),
        REFUSED
      )
    ).toBe(REFUSED)
  })

  it('refuses a removed self-label', () => {
    const labelled = post({
      labels: {
        $type: 'com.atproto.label.defs#selfLabels',
        values: [{ val: 'graphic-media' }]
      }
    })
    expect(getBlueskyEditRefusal(labelled, post(), REFUSED)).toBe(
      BLUESKY_EDIT_REASONS.sensitiveOff
    )
  })
})
