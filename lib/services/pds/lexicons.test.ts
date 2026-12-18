import { validatePdsRecord } from './lexicons'

const POST = 'app.bsky.feed.post'
const CID = 'bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm'
const createdAt = '2026-11-28T00:00:00.000Z'

const check =
  (record: Record<string, unknown>, collection = POST) =>
  () =>
    validatePdsRecord({ collection, rkey: '3kpostabcde2f', record })

describe('validatePdsRecord', () => {
  it('accepts a full post with facets, a quote with media, labels and unknown fields', () => {
    expect(
      check({
        $type: POST,
        text: 'hi @alice.test',
        facets: [
          {
            index: { byteStart: 3, byteEnd: 14 },
            features: [
              {
                $type: 'app.bsky.richtext.facet#mention',
                did: 'did:plc:alice'
              }
            ]
          }
        ],
        embed: {
          $type: 'app.bsky.embed.recordWithMedia',
          record: {
            record: { uri: 'at://did:plc:bob/app.bsky.feed.post/3k', cid: CID }
          },
          media: {
            $type: 'app.bsky.embed.images',
            images: [
              {
                alt: '',
                image: {
                  $type: 'blob',
                  ref: { $link: CID },
                  mimeType: 'image/jpeg',
                  size: 1000
                }
              }
            ]
          }
        },
        labels: {
          $type: 'com.atproto.label.defs#selfLabels',
          values: [{ val: 'nudity' }]
        },
        langs: ['en'],
        futureField: { anything: true },
        createdAt
      })()
    ).toBe('valid')
  })

  it('lets an unknown union member through', () => {
    expect(
      check({
        $type: POST,
        text: 'x',
        embed: { $type: 'com.example.embed', whatever: 1 },
        createdAt
      })()
    ).toBe('valid')
  })

  it.each([
    [{ $type: POST, createdAt }, 'Record/text'],
    [{ $type: POST, text: 'x', createdAt: 'yesterday' }, 'Record/createdAt'],
    [{ $type: POST, text: 'é'.repeat(301), createdAt }, 'Record/text'],
    [
      {
        $type: POST,
        text: 'x',
        createdAt,
        embed: {
          $type: 'app.bsky.embed.images',
          images: [
            {
              alt: '',
              image: {
                $type: 'blob',
                ref: { $link: CID },
                mimeType: 'video/mp4',
                size: 10
              }
            }
          ]
        }
      },
      'Record/embed/images/0/image'
    ],
    [
      {
        $type: POST,
        text: 'x',
        createdAt,
        reply: { root: { uri: 'not-a-uri', cid: CID }, parent: {} }
      },
      'Record/reply'
    ]
  ])('refuses %o at %s', (record, path) => {
    expect(check(record)).toThrow(
      expect.objectContaining({
        code: 'InvalidRequest',
        message: expect.stringContaining(path)
      })
    )
  })

  it('checks the other core collections', () => {
    expect(
      check(
        {
          $type: 'app.bsky.feed.like',
          subject: { uri: 'at://did:plc:bob/app.bsky.feed.post/3k', cid: CID },
          createdAt
        },
        'app.bsky.feed.like'
      )()
    ).toBe('valid')
    expect(
      check(
        { $type: 'app.bsky.graph.follow', subject: 'bob', createdAt },
        'app.bsky.graph.follow'
      )
    ).toThrow(expect.objectContaining({ code: 'InvalidRequest' }))
    expect(
      check(
        { $type: 'app.bsky.graph.list', purpose: 'x', name: '', createdAt },
        'app.bsky.graph.list'
      )
    ).toThrow(expect.objectContaining({ code: 'InvalidRequest' }))
  })

  it('refuses a blob ref with keys beyond the four of a typed blob ref', () => {
    for (const image of [
      {
        $type: 'blob',
        ref: { $link: CID },
        mimeType: 'image/png',
        size: 10,
        extra: 1
      },
      {
        $type: 'blob',
        ref: { $link: CID, extra: 1 },
        mimeType: 'image/png',
        size: 10
      }
    ]) {
      expect(
        check({
          $type: POST,
          text: 'x',
          createdAt,
          embed: {
            $type: 'app.bsky.embed.images',
            images: [{ alt: '', image }]
          }
        })
      ).toThrow(expect.objectContaining({ code: 'InvalidRequest' }))
    }
  })

  it('treats a union $type naming an Object.prototype key as unknown and nsid#main as nsid', () => {
    expect(
      check({
        $type: POST,
        text: 'x',
        createdAt,
        embed: { $type: 'constructor' }
      })()
    ).toBe('valid')
    expect(
      check({
        $type: POST,
        text: 'x',
        createdAt,
        embed: { $type: 'app.bsky.embed.images#main', images: 'not a list' }
      })
    ).toThrow(expect.objectContaining({ code: 'InvalidRequest' }))
  })

  it('keeps a profile avatar and banner at 1,000,000 bytes', () => {
    const profile = (field: 'avatar' | 'banner', size: number) => () =>
      validatePdsRecord({
        collection: 'app.bsky.actor.profile',
        rkey: 'self',
        record: {
          $type: 'app.bsky.actor.profile',
          [field]: {
            $type: 'blob',
            ref: { $link: CID },
            mimeType: 'image/jpeg',
            size
          }
        }
      })
    for (const field of ['avatar', 'banner'] as const) {
      expect(profile(field, 1_000_000)()).toBe('valid')
      expect(profile(field, 1_000_001)).toThrow(
        expect.objectContaining({ code: 'InvalidRequest' })
      )
    }
  })

  it('keeps a feed generator and list avatar at 1,000,000 bytes', () => {
    const avatar = (size: number) => ({
      $type: 'blob',
      ref: { $link: CID },
      mimeType: 'image/jpeg',
      size
    })
    const generator = (size: number) => () =>
      validatePdsRecord({
        collection: 'app.bsky.feed.generator',
        rkey: '3kgenaaaaaaa2',
        record: {
          $type: 'app.bsky.feed.generator',
          did: 'did:plc:alice',
          displayName: 'Feed',
          avatar: avatar(size),
          createdAt
        }
      })
    const list = (size: number) => () =>
      validatePdsRecord({
        collection: 'app.bsky.graph.list',
        rkey: '3klistaaaaaa2',
        record: {
          $type: 'app.bsky.graph.list',
          purpose: 'app.bsky.graph.defs#curatelist',
          name: 'List',
          avatar: avatar(size),
          createdAt
        }
      })
    for (const record of [generator, list]) {
      expect(record(1_000_000)()).toBe('valid')
      expect(record(1_000_001)).toThrow(
        expect.objectContaining({ code: 'InvalidRequest' })
      )
    }
  })

  it('enforces blob size limits on post images, videos and external thumbnails', () => {
    const blob = (mimeType: string, size: number) => ({
      $type: 'blob',
      ref: { $link: CID },
      mimeType,
      size
    })
    const withEmbed = (embed: Record<string, unknown>) =>
      check({ $type: POST, text: 'x', createdAt, embed })

    expect(
      withEmbed({
        $type: 'app.bsky.embed.images',
        images: [{ alt: '', image: blob('image/jpeg', 2_000_000) }]
      })()
    ).toBe('valid')
    expect(
      withEmbed({
        $type: 'app.bsky.embed.images',
        images: [{ alt: '', image: blob('image/jpeg', 2_000_001) }]
      })
    ).toThrow(
      expect.objectContaining({
        code: 'InvalidRequest',
        message: expect.stringContaining('Record/embed/images/0/image')
      })
    )

    expect(
      withEmbed({
        $type: 'app.bsky.embed.video',
        video: blob('video/mp4', 300_000_000)
      })()
    ).toBe('valid')
    expect(
      withEmbed({
        $type: 'app.bsky.embed.video',
        video: blob('video/mp4', 300_000_001)
      })
    ).toThrow(
      expect.objectContaining({
        code: 'InvalidRequest',
        message: expect.stringContaining('Record/embed/video')
      })
    )

    expect(
      withEmbed({
        $type: 'app.bsky.embed.external',
        external: {
          uri: 'https://example.com',
          title: 'Example',
          description: '',
          thumb: blob('image/jpeg', 1_000_001)
        }
      })
    ).toThrow(
      expect.objectContaining({
        code: 'InvalidRequest',
        message: expect.stringContaining('Record/embed/external/thumb')
      })
    )
  })

  it('takes a video alt text of any length, as the app sends', () => {
    const video = {
      $type: 'blob',
      ref: { $link: CID },
      mimeType: 'video/mp4',
      size: 1000
    }
    const withAlt = (alt: unknown) =>
      check({
        $type: POST,
        text: 'x',
        createdAt,
        embed: { $type: 'app.bsky.embed.video', video, alt }
      })

    expect(withAlt('a'.repeat(2000))()).toBe('valid')
    expect(withAlt('a'.repeat(5000))()).toBe('valid')
    expect(withAlt(42)).toThrow(
      expect.objectContaining({ code: 'InvalidRequest' })
    )
  })

  it('checks gallery embeds: 20 images, their blobs and aspect ratios', () => {
    const blob = (mimeType = 'image/jpeg', size = 1000) => ({
      $type: 'blob',
      ref: { $link: CID },
      mimeType,
      size
    })
    const image = (overrides: Record<string, unknown> = {}) => ({
      $type: 'app.bsky.embed.gallery#image',
      image: blob(),
      alt: '',
      aspectRatio: { width: 1, height: 1 },
      ...overrides
    })
    const gallery = (items: unknown[]) =>
      check({
        $type: POST,
        text: 'x',
        createdAt,
        embed: { $type: 'app.bsky.embed.gallery', items }
      })
    const quoted = (media: Record<string, unknown>) =>
      check({
        $type: POST,
        text: 'x',
        createdAt,
        embed: {
          $type: 'app.bsky.embed.recordWithMedia',
          record: {
            record: { uri: 'at://did:plc:bob/app.bsky.feed.post/3k', cid: CID }
          },
          media
        }
      })

    expect(gallery(Array.from({ length: 20 }, () => image()))()).toBe('valid')
    // Counted before any item is checked (zod's own order, pinned here so an
    // upgrade that changes it is noticed): no item of an oversized list is
    // read.
    let reads = 0
    const watched = () =>
      new Proxy(image(), {
        get(target, key, receiver) {
          reads += 1
          return Reflect.get(target, key, receiver)
        }
      })
    expect(gallery(Array.from({ length: 21 }, watched))).toThrow(/20/)
    expect(reads).toBe(0)
    expect(gallery(Array.from({ length: 21 }, () => image()))).toThrow(
      expect.objectContaining({ code: 'InvalidRequest' })
    )
    expect(gallery([image({ image: blob('image/jpeg', 2_000_001) })])).toThrow(
      expect.objectContaining({ code: 'InvalidRequest' })
    )
    expect(gallery([image({ image: blob('video/mp4', 1000) })])).toThrow(
      expect.objectContaining({ code: 'InvalidRequest' })
    )
    expect(gallery([image({ aspectRatio: undefined })])).toThrow(
      expect.objectContaining({ code: 'InvalidRequest' })
    )
    // An unknown item type passes, as lexicon unions are open.
    expect(
      gallery([{ $type: 'com.example.gallery#item', whatever: 1 }])()
    ).toBe('valid')

    expect(
      quoted({ $type: 'app.bsky.embed.gallery', items: [image()] })()
    ).toBe('valid')
    expect(
      quoted({
        $type: 'app.bsky.embed.gallery',
        items: [image({ image: blob('image/jpeg', 2_000_001) })]
      })
    ).toThrow(expect.objectContaining({ code: 'InvalidRequest' }))
  })

  it('checks the record key against the collection’s lexicon key type', () => {
    const post = { $type: POST, text: 'x', createdAt }
    const checkKey = (collection: string, rkey: string | undefined) =>
      validatePdsRecord({ collection, rkey, record: post })

    // tid: a TID only.
    expect(checkKey(POST, '3kpostabcde2f')).toBe('valid')
    expect(() => checkKey(POST, 'not-a-tid')).toThrow(
      expect.objectContaining({ code: 'InvalidRequest' })
    )
    // any: any valid record key.
    expect(
      validatePdsRecord({
        collection: 'app.bsky.feed.generator',
        rkey: 'anything',
        record: {
          $type: 'app.bsky.feed.generator',
          did: 'did:plc:alice',
          displayName: 'Feed',
          createdAt
        }
      })
    ).toBe('valid')
    // literal:self.
    expect(
      validatePdsRecord({
        collection: 'app.bsky.actor.profile',
        rkey: 'self',
        record: { $type: 'app.bsky.actor.profile', displayName: 'App' }
      })
    ).toBe('valid')
    expect(() =>
      validatePdsRecord({
        collection: 'app.bsky.actor.profile',
        rkey: 'other',
        record: { $type: 'app.bsky.actor.profile', displayName: 'App' }
      })
    ).toThrow(expect.objectContaining({ code: 'InvalidRequest' }))
    expect(() =>
      validatePdsRecord({
        collection: 'app.bsky.actor.contentVisibilityDeclaration',
        rkey: '3kpostabcde2f',
        record: {
          $type: 'app.bsky.actor.contentVisibilityDeclaration',
          hideFromAlgorithmicRecommendations: true
        }
      })
    ).toThrow(expect.objectContaining({ code: 'InvalidRequest' }))
    // A collection our lexicons do not know is not key-checked.
    expect(
      validatePdsRecord({
        collection: 'com.example.thing',
        rkey: 'anything',
        record: { $type: 'com.example.thing' }
      })
    ).toBe('unknown')
  })

  it('fills a missing $type from the collection', () => {
    expect(
      validatePdsRecord({
        collection: POST,
        rkey: '3kpostabcde2f',
        record: { text: 'x', createdAt }
      })
    ).toBe('valid')
  })

  it('refuses an unknown collection only when validate is true', () => {
    const record = { $type: 'com.example.thing', anything: true }
    expect(
      validatePdsRecord({ collection: 'com.example.thing', rkey: 'x', record })
    ).toBe('unknown')
    expect(() =>
      validatePdsRecord({
        collection: 'com.example.thing',
        rkey: 'x',
        record,
        validate: true
      })
    ).toThrow(
      expect.objectContaining({
        code: 'InvalidRequest',
        message: expect.stringContaining('Unknown lexicon type')
      })
    )
    expect(
      validatePdsRecord({
        collection: 'com.example.thing',
        rkey: 'x',
        record,
        validate: false
      })
    ).toBeUndefined()
  })
})
