import { getMastodonPreviewCard } from '@/lib/services/mastodon/getMastodonPreviewCard'
import { StatusLinkPreview } from '@/lib/types/domain/status'
import { Account } from '@/lib/types/mastodon/account'
import { PreviewCard } from '@/lib/types/mastodon/previewCard'

const full: StatusLinkPreview = {
  url: 'https://example.com/article',
  title: 'An article',
  description: 'About things',
  type: 'link',
  siteName: 'Example',
  authorName: 'Ada',
  authorUrl: 'https://example.com/ada',
  imageUrl: 'https://cdn.example.com/hero.jpg',
  imageWidth: 1200,
  imageHeight: 630,
  publishedAt: 1700000000000
}

const authorAccount = Account.parse({
  id: 'account-ada',
  username: 'ada',
  acct: 'ada@blog.example',
  url: 'https://blog.example/@ada',
  uri: 'https://blog.example/users/ada',
  display_name: 'Ada',
  note: '',
  avatar: '',
  avatar_static: '',
  header: '',
  header_static: '',
  locked: false,
  source: {
    note: '',
    fields: [],
    privacy: 'public',
    sensitive: false,
    language: 'en',
    attribution_domains: [],
    follow_requests_count: 0
  },
  roles: [],
  fields: [],
  emojis: [],
  bot: false,
  group: false,
  discoverable: true,
  indexable: false,
  hide_collections: null,
  created_at: '2026-01-01T00:00:00.000Z',
  last_status_at: null,
  statuses_count: 0,
  followers_count: 0,
  following_count: 0
})

describe('getMastodonPreviewCard', () => {
  it('returns null when the status has no card', () => {
    expect(getMastodonPreviewCard(null)).toBeNull()
    expect(getMastodonPreviewCard(undefined)).toBeNull()
  })

  it('maps every field of a complete card', () => {
    const card = getMastodonPreviewCard(full)

    expect(card).toMatchObject({
      url: 'https://example.com/article',
      title: 'An article',
      description: 'About things',
      type: 'link',
      provider_name: 'Example',
      provider_url: '',
      author_name: 'Ada',
      author_url: 'https://example.com/ada',
      image: 'https://cdn.example.com/hero.jpg',
      width: 1200,
      height: 630
    })
  })

  // The Mastodon PreviewCard schema declares every string field non-nullable
  // and Status.parse runs per status, so a card missing one throws inside the
  // per-status handler — which drops the whole status from the timeline rather
  // than just losing the card. Empty-string defaults are what prevent that.
  it('produces a card that satisfies the Mastodon schema when everything optional is absent', () => {
    const card = getMastodonPreviewCard({
      url: 'https://example.com/bare',
      title: 'Bare'
    })

    expect(() => PreviewCard.parse(card)).not.toThrow()
    expect(card).toMatchObject({
      description: '',
      author_name: '',
      author_url: '',
      provider_name: '',
      provider_url: '',
      html: '',
      embed_url: '',
      width: 0,
      height: 0,
      image: null,
      blurhash: null
    })
  })

  it('produces a card that satisfies the Mastodon schema when everything is null', () => {
    const card = getMastodonPreviewCard({
      url: 'https://example.com/nulls',
      title: 'Nulls',
      description: null,
      siteName: null,
      authorName: null,
      authorUrl: null,
      imageUrl: null,
      imageWidth: null,
      imageHeight: null,
      publishedAt: null
    })

    expect(() => PreviewCard.parse(card)).not.toThrow()
  })

  it('validates a complete card against the Mastodon schema', () => {
    expect(() => PreviewCard.parse(getMastodonPreviewCard(full))).not.toThrow()
  })

  it('never emits embeddable html, so no remote markup reaches a client', () => {
    expect(getMastodonPreviewCard(full)?.html).toBe('')
    expect(getMastodonPreviewCard(full)?.embed_url).toBe('')
  })

  it('defaults an unknown card type to link', () => {
    expect(
      getMastodonPreviewCard({ ...full, type: 'something-else' })?.type
    ).toBe('link')
  })

  it.each([
    { description: 'keeps link', type: 'link' },
    { description: 'keeps photo', type: 'photo' },
    { description: 'keeps video', type: 'video' },
    { description: 'keeps rich', type: 'rich' }
  ])('$description', ({ type }) => {
    expect(getMastodonPreviewCard({ ...full, type })?.type).toBe(type)
  })
  describe('authors', () => {
    it('is an empty list when the page credits nobody', () => {
      expect(getMastodonPreviewCard(full)?.authors).toEqual([])
    })

    it('carries the credited account when it is known', () => {
      const card = getMastodonPreviewCard(
        {
          ...full,
          authors: [
            {
              name: 'Ada',
              url: 'https://example.com/ada',
              handle: 'ada@blog.example',
              account: {
                id: 'https://blog.example/users/ada',
                username: 'ada',
                domain: 'blog.example',
                name: 'Ada'
              }
            }
          ]
        },
        [authorAccount]
      )

      expect(card?.authors).toEqual([
        { name: 'Ada', url: 'https://example.com/ada', account: authorAccount }
      ])
      expect(() => PreviewCard.parse(card)).not.toThrow()
    })

    it('gives a null account for a credit with no known account', () => {
      const card = getMastodonPreviewCard(
        {
          ...full,
          authors: [
            { name: '', url: '', handle: 'ada@blog.example', account: null }
          ]
        },
        [authorAccount]
      )

      expect(card?.authors).toEqual([{ name: '', url: '', account: null }])
      expect(() => PreviewCard.parse(card)).not.toThrow()
    })
  })
})
