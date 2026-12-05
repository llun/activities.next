import {
  type BlueskyAgent,
  BlueskyRequestError
} from '@/lib/services/bluesky/agent'
import {
  type BlueskyMutedWord,
  consumeBlueskyViewerModerationRead,
  isBlueskyPostHiddenForViewer,
  matchesBlueskyMutedWord,
  parseBlueskyModerationPrefs,
  readBlueskyLabelPrefs,
  readBlueskyModerationPrefs,
  readBlueskyViewerPosts
} from '@/lib/services/bluesky/viewerModeration'
import { logger } from '@/lib/utils/logger'

const VIEWER_DID = `did:plc:${'v'.repeat(24)}`
const AUTHOR_DID = `did:plc:${'a'.repeat(24)}`

const mutedWord = (
  value: string,
  overrides: Partial<BlueskyMutedWord> = {}
): BlueskyMutedWord => ({ value, targets: ['content'], ...overrides })

const postView = (overrides: Record<string, unknown> = {}) => ({
  uri: `at://${AUTHOR_DID}/app.bsky.feed.post/abc`,
  cid: 'cid-abc',
  author: { did: AUTHOR_DID, handle: 'author.bsky.social' },
  record: {
    $type: 'app.bsky.feed.post',
    text: 'hello world',
    createdAt: '2026-01-01T00:00:00.000Z'
  },
  indexedAt: '2026-01-01T00:00:00.000Z',
  ...overrides
})

describe('parseBlueskyModerationPrefs', () => {
  it('reads muted words and hidden posts, merging several prefs of a type', () => {
    const prefs = parseBlueskyModerationPrefs({
      preferences: [
        {
          $type: 'app.bsky.actor.defs#mutedWordsPref',
          items: [
            { value: 'spam', targets: ['content'] },
            {
              value: 'eggs',
              targets: ['tag'],
              actorTarget: 'exclude-following',
              expiresAt: '2999-01-01T00:00:00.000Z'
            }
          ]
        },
        {
          $type: 'app.bsky.actor.defs#hiddenPostsPref',
          items: ['at://did:plc:x/app.bsky.feed.post/1']
        },
        {
          $type: 'app.bsky.actor.defs#mutedWordsPref',
          items: [{ value: 'beans', targets: ['content'] }]
        },
        {
          $type: 'app.bsky.actor.defs#hiddenPostsPref',
          items: ['at://did:plc:x/app.bsky.feed.post/2']
        }
      ]
    })

    expect(prefs.mutedWords).toEqual([
      { value: 'spam', targets: ['content'] },
      {
        value: 'eggs',
        targets: ['tag'],
        actorTarget: 'exclude-following',
        expiresAt: '2999-01-01T00:00:00.000Z'
      },
      { value: 'beans', targets: ['content'] }
    ])
    expect([...prefs.hiddenPosts]).toEqual([
      'at://did:plc:x/app.bsky.feed.post/1',
      'at://did:plc:x/app.bsky.feed.post/2'
    ])
  })

  it('compares an expiry with a time zone offset in UTC', () => {
    const { mutedWords } = parseBlueskyModerationPrefs({
      preferences: [
        {
          $type: 'app.bsky.actor.defs#mutedWordsPref',
          items: [
            {
              value: 'spam',
              targets: ['content'],
              expiresAt: '2026-12-04T12:00:00-08:00'
            }
          ]
        }
      ]
    })
    expect(mutedWords[0].expiresAt).toBe('2026-12-04T20:00:00.000Z')
  })

  it('keeps at most 1000 muted words and skips oversized ones', () => {
    const { mutedWords } = parseBlueskyModerationPrefs({
      preferences: [
        {
          $type: 'app.bsky.actor.defs#mutedWordsPref',
          items: [
            { value: 'x'.repeat(10_001), targets: ['content'] },
            ...Array.from({ length: 1_200 }, (_, index) => ({
              value: `word${index}`,
              targets: ['content']
            }))
          ]
        }
      ]
    })
    expect(mutedWords).toHaveLength(1_000)
    expect(mutedWords[0].value).toBe('word0')
  })

  it('ignores junk input and malformed items', () => {
    expect(parseBlueskyModerationPrefs(null)).toEqual({
      hiddenPosts: new Set(),
      mutedWords: [],
      labels: { adultContentEnabled: false, global: {}, moderation: {} }
    })
    expect(parseBlueskyModerationPrefs('nope')).toEqual({
      hiddenPosts: new Set(),
      mutedWords: [],
      labels: { adultContentEnabled: false, global: {}, moderation: {} }
    })
    expect(
      parseBlueskyModerationPrefs({
        preferences: [
          null,
          { $type: 'app.bsky.actor.defs#mutedWordsPref', items: 'nope' },
          {
            $type: 'app.bsky.actor.defs#mutedWordsPref',
            items: [{ value: 42 }, { targets: ['content'] }, { value: 'ok' }]
          },
          {
            $type: 'app.bsky.actor.defs#hiddenPostsPref',
            items: [1, '', 'at://did:plc:x/app.bsky.feed.post/1']
          }
        ]
      })
    ).toEqual({
      hiddenPosts: new Set(['at://did:plc:x/app.bsky.feed.post/1']),
      mutedWords: [],
      labels: { adultContentEnabled: false, global: {}, moderation: {} }
    })
  })
})

describe('matchesBlueskyMutedWord', () => {
  it('matches a single character anywhere in the text', () => {
    expect(
      matchesBlueskyMutedWord({
        mutedWords: [mutedWord('a')],
        text: 'cat'
      })
    ).toBe(true)
  })

  it('uses includes for languages without word spacing', () => {
    expect(
      matchesBlueskyMutedWord({
        mutedWords: [mutedWord('あい')],
        text: 'あいうえお',
        languages: ['ja']
      })
    ).toBe(true)
    expect(
      matchesBlueskyMutedWord({
        mutedWords: [mutedWord('あい')],
        text: 'あいうえお',
        languages: ['en']
      })
    ).toBe(false)
  })

  it('matches a phrase with a space', () => {
    expect(
      matchesBlueskyMutedWord({
        mutedWords: [mutedWord('foo bar')],
        text: 'a foo bar b'
      })
    ).toBe(true)
  })

  it('trims leading and trailing punctuation from a word', () => {
    expect(
      matchesBlueskyMutedWord({
        mutedWords: [mutedWord('spam')],
        text: 'spam!'
      })
    ).toBe(true)
  })

  it('trims long punctuation runs in linear time', () => {
    const word = `a${'!'.repeat(4_900)}a`
    const started = performance.now()
    expect(
      matchesBlueskyMutedWord({
        mutedWords: Array.from({ length: 200 }, (_, index) =>
          mutedWord(`zz${index}`)
        ),
        text: `${word} ${word}`
      })
    ).toBe(false)
    expect(performance.now() - started).toBeLessThan(1_000)
    expect(
      matchesBlueskyMutedWord({
        mutedWords: [mutedWord('spam')],
        text: `${'!'.repeat(4_000)}spam${'?'.repeat(4_000)}`
      })
    ).toBe(true)
  })

  it('counts oversized text as matching an active word', () => {
    const text = `${'calm '.repeat(2_500)}spam`
    expect(
      matchesBlueskyMutedWord({ mutedWords: [mutedWord('spam')], text })
    ).toBe(true)
    expect(
      matchesBlueskyMutedWord({
        mutedWords: [
          mutedWord('spam', { expiresAt: '2000-01-01T00:00:00.000Z' })
        ],
        text
      })
    ).toBe(false)
  })

  it('does not match and/or against andor', () => {
    expect(
      matchesBlueskyMutedWord({
        mutedWords: [mutedWord('and/or')],
        text: 'andor'
      })
    ).toBe(false)
    expect(
      matchesBlueskyMutedWord({
        mutedWords: [mutedWord('andor')],
        text: 'and/or'
      })
    ).toBe(false)
    expect(
      matchesBlueskyMutedWord({
        mutedWords: [mutedWord('and/or')],
        text: 'and/or'
      })
    ).toBe(true)
  })

  it('matches a tag target only through tags, and a content target through text', () => {
    const facets = [
      {
        features: [{ $type: 'app.bsky.richtext.facet#tag', tag: 'tagged' }]
      }
    ]
    expect(
      matchesBlueskyMutedWord({
        mutedWords: [mutedWord('tagged', { targets: ['tag'] })],
        text: 'hello',
        facets
      })
    ).toBe(true)
    expect(
      matchesBlueskyMutedWord({
        mutedWords: [mutedWord('hello', { targets: ['tag'] })],
        text: 'hello'
      })
    ).toBe(false)
    expect(
      matchesBlueskyMutedWord({
        mutedWords: [mutedWord('hello', { targets: ['content'] })],
        text: 'hello'
      })
    ).toBe(true)
  })

  it('skips an expired word', () => {
    expect(
      matchesBlueskyMutedWord({
        mutedWords: [
          mutedWord('spam', { expiresAt: '2000-01-01T00:00:00.000Z' })
        ],
        text: 'spam'
      })
    ).toBe(false)
    expect(
      matchesBlueskyMutedWord({
        mutedWords: [
          mutedWord('spam', { expiresAt: '2999-01-01T00:00:00.000Z' })
        ],
        text: 'spam'
      })
    ).toBe(true)
  })

  it('skips an exclude-following word for a followed author', () => {
    const word = mutedWord('spam', { actorTarget: 'exclude-following' })
    expect(
      matchesBlueskyMutedWord({
        mutedWords: [word],
        text: 'spam',
        actor: {
          viewer: { following: 'at://did:plc:x/app.bsky.graph.follow/1' }
        }
      })
    ).toBe(false)
    expect(
      matchesBlueskyMutedWord({
        mutedWords: [word],
        text: 'spam',
        actor: { viewer: {} }
      })
    ).toBe(true)
  })
})

describe('isBlueskyPostHiddenForViewer', () => {
  const prefs = (
    overrides: {
      hiddenPosts?: string[]
      mutedWords?: BlueskyMutedWord[]
    } = {}
  ) => ({
    hiddenPosts: new Set(overrides.hiddenPosts ?? []),
    mutedWords: overrides.mutedWords ?? [],
    labels: { adultContentEnabled: false, global: {}, moderation: {} }
  })

  it('hides a post whose author is muted, blocking or blocking the viewer', () => {
    for (const viewer of [
      { muted: true },
      { blocking: 'at://did:plc:v/app.bsky.graph.block/1' },
      { blockedBy: true }
    ]) {
      expect(
        isBlueskyPostHiddenForViewer(
          postView({ author: { did: AUTHOR_DID, viewer } }),
          prefs(),
          VIEWER_DID
        )
      ).toBe(true)
    }
    expect(isBlueskyPostHiddenForViewer(postView(), prefs(), VIEWER_DID)).toBe(
      false
    )
  })

  it('hides a hidden post and a post quoting a hidden one', () => {
    const uri = `at://${AUTHOR_DID}/app.bsky.feed.post/abc`
    expect(
      isBlueskyPostHiddenForViewer(
        postView(),
        prefs({ hiddenPosts: [uri] }),
        VIEWER_DID
      )
    ).toBe(true)

    const quoted = `at://${AUTHOR_DID}/app.bsky.feed.post/quoted`
    expect(
      isBlueskyPostHiddenForViewer(
        postView({
          embed: {
            $type: 'app.bsky.embed.record#view',
            record: { $type: 'app.bsky.embed.record#viewRecord', uri: quoted }
          }
        }),
        prefs({ hiddenPosts: [quoted] }),
        VIEWER_DID
      )
    ).toBe(true)
    expect(
      isBlueskyPostHiddenForViewer(
        postView({
          embed: {
            $type: 'app.bsky.embed.recordWithMedia#view',
            record: {
              record: {
                $type: 'app.bsky.embed.record#viewRecord',
                uri: quoted
              }
            }
          }
        }),
        prefs({ hiddenPosts: [quoted] }),
        VIEWER_DID
      )
    ).toBe(true)
  })

  it('hides a post matching a muted word, but not the viewer’s own post', () => {
    const words = [mutedWord('spam')]
    expect(
      isBlueskyPostHiddenForViewer(
        postView({
          record: {
            $type: 'app.bsky.feed.post',
            text: 'buy spam now',
            createdAt: '2026-01-01T00:00:00.000Z'
          }
        }),
        prefs({ mutedWords: words }),
        VIEWER_DID
      )
    ).toBe(true)
    expect(
      isBlueskyPostHiddenForViewer(
        postView({
          author: { did: VIEWER_DID },
          record: {
            $type: 'app.bsky.feed.post',
            text: 'buy spam now',
            createdAt: '2026-01-01T00:00:00.000Z'
          }
        }),
        prefs({ mutedWords: words }),
        VIEWER_DID
      )
    ).toBe(false)
  })

  it('hides a post whose quoted text matches a muted word', () => {
    expect(
      isBlueskyPostHiddenForViewer(
        postView({
          embed: {
            $type: 'app.bsky.embed.record#view',
            record: {
              $type: 'app.bsky.embed.record#viewRecord',
              uri: `at://${AUTHOR_DID}/app.bsky.feed.post/quoted`,
              author: { did: AUTHOR_DID },
              value: {
                $type: 'app.bsky.feed.post',
                text: 'spam',
                createdAt: '2026-01-01T00:00:00.000Z'
              }
            }
          }
        }),
        prefs({ mutedWords: [mutedWord('spam')] }),
        VIEWER_DID
      )
    ).toBe(true)
  })

  it.each([
    { $type: 'app.bsky.embed.images', images: [{ alt: 'SPAM!' }] },
    {
      $type: 'app.bsky.embed.gallery',
      items: [{ $type: 'app.bsky.embed.gallery#image', alt: 'SPAM!' }]
    }
  ])('matches image descriptions on posts and quoted records (%o)', (embed) => {
    const record = { $type: 'app.bsky.feed.post', text: 'hello', embed }
    const settings = prefs({ mutedWords: [mutedWord('spam')] })
    expect(
      isBlueskyPostHiddenForViewer(postView({ record }), settings, VIEWER_DID)
    ).toBe(true)
    const quote = {
      $type: 'app.bsky.embed.record#view',
      record: {
        $type: 'app.bsky.embed.record#viewRecord',
        author: { did: AUTHOR_DID },
        value: record
      }
    }
    expect(
      isBlueskyPostHiddenForViewer(
        postView({ embed: quote }),
        settings,
        VIEWER_DID
      )
    ).toBe(true)
  })

  it('hides a post whose link card matches a muted word', () => {
    expect(
      isBlueskyPostHiddenForViewer(
        postView({
          embed: {
            $type: 'app.bsky.embed.external#view',
            external: { title: 'Buy spam', description: 'spam spam' }
          }
        }),
        prefs({ mutedWords: [mutedWord('spam')] }),
        VIEWER_DID
      )
    ).toBe(true)
  })

  it('hides a quote-with-media post whose media matches a muted word', () => {
    expect(
      isBlueskyPostHiddenForViewer(
        postView({
          embed: {
            $type: 'app.bsky.embed.recordWithMedia#view',
            record: {
              record: {
                $type: 'app.bsky.embed.record#viewRecord',
                uri: `at://${AUTHOR_DID}/app.bsky.feed.post/quoted`,
                author: { did: AUTHOR_DID },
                value: {
                  $type: 'app.bsky.feed.post',
                  text: 'hello',
                  createdAt: '2026-01-01T00:00:00.000Z'
                }
              }
            },
            media: {
              $type: 'app.bsky.embed.images#view',
              images: [{ alt: 'spam' }]
            }
          }
        }),
        prefs({ mutedWords: [mutedWord('spam')] }),
        VIEWER_DID
      )
    ).toBe(true)
  })

  it('ignores a value that is not a post view', () => {
    expect(isBlueskyPostHiddenForViewer(null, prefs(), VIEWER_DID)).toBe(false)
    expect(isBlueskyPostHiddenForViewer('nope', prefs(), VIEWER_DID)).toBe(
      false
    )
  })
})

describe('readBlueskyModerationPrefs', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('returns null when the read does not answer in time', async () => {
    const get = vi.fn().mockReturnValue(new Promise(() => {}))
    const pending = readBlueskyModerationPrefs({
      did: VIEWER_DID,
      pdsUrl: 'https://pds.example.net/',
      get,
      post: vi.fn(),
      uploadBlob: vi.fn()
    } as never)
    await vi.advanceTimersByTimeAsync(3_000)
    await expect(pending).resolves.toBeNull()
  })

  it('returns null when the read throws', async () => {
    const get = vi.fn().mockRejectedValue(new Error('down'))
    await expect(
      readBlueskyModerationPrefs({
        did: VIEWER_DID,
        pdsUrl: 'https://pds.example.net/',
        get,
        post: vi.fn(),
        uploadBlob: vi.fn()
      } as never)
    ).resolves.toBeNull()
  })

  it('logs a failed read without the PDS’s text', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    try {
      const requestError = new BlueskyRequestError(
        'app.bsky.actor.getPreferences',
        502,
        'UpstreamFailure',
        'quoting secret-word'
      )
      const get = vi
        .fn()
        .mockRejectedValueOnce(requestError)
        .mockRejectedValueOnce(
          new SyntaxError('Unexpected token "{"value":"secret-word"" in JSON')
        )
      const agent = {
        did: VIEWER_DID,
        pdsUrl: 'https://pds.example.net/',
        get,
        post: vi.fn(),
        uploadBlob: vi.fn()
      } as never
      await readBlueskyModerationPrefs(agent)
      await readBlueskyModerationPrefs(agent)
      expect(warn.mock.calls[0][0]).toMatchObject({
        err: { message: 'BlueskyRequestError' },
        status: 502,
        xrpcError: 'UpstreamFailure'
      })
      expect(warn.mock.calls[1][0]).toMatchObject({
        err: { message: 'SyntaxError' }
      })
      for (const [entry] of warn.mock.calls) {
        expect(String((entry as { err: Error }).err.stack)).not.toContain(
          'secret'
        )
      }
    } finally {
      warn.mockRestore()
    }
  })
})

describe('readBlueskyViewerPosts', () => {
  it('deduplicates requests, bounds batches and ignores unrequested views', async () => {
    vi.useFakeTimers()
    try {
      const uris = Array.from(
        { length: 26 },
        (_, index) => `at://${AUTHOR_DID}/app.bsky.feed.post/${index}`
      )
      const get = vi.fn().mockImplementation(async (_nsid, { uris }) => ({
        posts: [...uris.map((uri: string) => ({ uri })), { uri: 'unexpected' }]
      }))
      const agent = {
        did: VIEWER_DID,
        pdsUrl: 'https://pds.example.net/',
        get,
        post: vi.fn(),
        uploadBlob: vi.fn()
      }
      const views = await readBlueskyViewerPosts(agent, [...uris, uris[0]])
      expect(get.mock.calls.map(([, params]) => params.uris.length)).toEqual([
        25, 1
      ])
      expect([...(views?.keys() ?? [])]).toEqual(uris)
      get.mockReturnValue(new Promise(() => {}))
      const read = readBlueskyViewerPosts(agent, uris)
      await vi.advanceTimersByTimeAsync(3000)
      await expect(read).resolves.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('readBlueskyViewerPosts batches', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  const agentWith = (get: BlueskyAgent['get']) => ({
    did: VIEWER_DID,
    pdsUrl: 'https://pds.example.net/',
    get,
    post: vi.fn(),
    uploadBlob: vi.fn()
  })
  const urisOf = (count: number) =>
    Array.from(
      { length: count },
      (_, index) => `at://${AUTHOR_DID}/app.bsky.feed.post/${index}`
    )

  it('reads at most four batches at a time', async () => {
    let inFlight = 0
    let most = 0
    const get = vi.fn().mockImplementation(async (_nsid, { uris }) => {
      inFlight++
      most = Math.max(most, inFlight)
      for (let tick = 0; tick < 5; tick++) await Promise.resolve()
      inFlight--
      return { posts: uris.map((uri: string) => ({ uri })) }
    })
    const views = await readBlueskyViewerPosts(agentWith(get), urisOf(250))
    expect(get).toHaveBeenCalledTimes(10)
    expect(most).toBe(4)
    expect(views?.size).toBe(250)
  })

  it('returns null, not an empty answer, for a malformed batch', async () => {
    const get = vi.fn().mockResolvedValue({ nope: true })
    await expect(
      readBlueskyViewerPosts(agentWith(get), urisOf(2))
    ).resolves.toBeNull()
  })

  it('gives up after the given wait', async () => {
    const get = vi.fn().mockReturnValue(new Promise(() => {}))
    const read = readBlueskyViewerPosts(agentWith(get), urisOf(1), 500)
    await vi.advanceTimersByTimeAsync(500)
    await expect(read).resolves.toBeNull()
  })
})

describe('readBlueskyLabelPrefs', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('reads the label preferences from getPreferences', async () => {
    const get = vi.fn().mockResolvedValue({
      preferences: [
        { $type: 'app.bsky.actor.defs#adultContentPref', enabled: true }
      ]
    })
    await expect(
      readBlueskyLabelPrefs({ did: VIEWER_DID, get } as never)
    ).resolves.toEqual({
      adultContentEnabled: true,
      global: {},
      moderation: {}
    })
    expect(get).toHaveBeenCalledWith('app.bsky.actor.getPreferences')
  })

  it('returns null when the read throws', async () => {
    const get = vi.fn().mockRejectedValue(new Error('down'))
    await expect(
      readBlueskyLabelPrefs({ did: VIEWER_DID, get } as never)
    ).resolves.toBeNull()
  })

  it('returns null when the read does not answer in 3 s', async () => {
    const get = vi.fn().mockReturnValue(new Promise(() => {}))
    const pending = readBlueskyLabelPrefs({ did: VIEWER_DID, get } as never)
    let settled = false
    void pending.then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(2_999)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await expect(pending).resolves.toBeNull()
  })
})

describe('consumeBlueskyViewerModerationRead', () => {
  it('keeps thread reads and label preference reads in separate budgets', async () => {
    const consumeRateLimit = vi.fn().mockResolvedValue({ allowed: true })
    const database = { consumeRateLimit } as never
    await consumeBlueskyViewerModerationRead(database, 'actor-1')
    await consumeBlueskyViewerModerationRead(
      database,
      'actor-1',
      'label-preferences'
    )
    const [thread, labels] = consumeRateLimit.mock.calls.map(
      ([params]) => params.key
    )
    expect(thread).toContain('bluesky-viewer-moderation:')
    expect(labels).toContain('bluesky-label-preferences:')
    expect(labels).not.toContain('actor-1')
  })
})
