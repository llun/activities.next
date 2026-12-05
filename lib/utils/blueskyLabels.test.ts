import {
  BLUESKY_MODERATION_DID,
  type BlueskyLabel,
  type BlueskyLabelPrefs,
  decideBlueskyLabels,
  parseBlueskyLabelPrefs,
  parseBlueskyPostLabels
} from '@/lib/utils/blueskyLabels'

const MOD = BLUESKY_MODERATION_DID
const AUTHOR = 'did:plc:author'
const OTHER = 'did:plc:other'
const NOW = Date.UTC(2026, 0, 1)

const view = (overrides: Record<string, unknown> = {}) => ({
  author: { did: AUTHOR },
  record: {},
  ...overrides
})

describe('parseBlueskyPostLabels', () => {
  it('keeps a label from Bluesky Moderation', () => {
    expect(
      parseBlueskyPostLabels(view({ labels: [{ val: 'porn', src: MOD }] }), NOW)
    ).toEqual([{ val: 'porn', src: 'moderation' }])
  })

  it('drops a label from another labeler', () => {
    expect(
      parseBlueskyPostLabels(
        view({ labels: [{ val: 'porn', src: OTHER }] }),
        NOW
      )
    ).toEqual([])
  })

  it('keeps an author self-label from the record and the view', () => {
    expect(
      parseBlueskyPostLabels(
        view({
          record: { labels: { values: [{ val: 'porn' }] } }
        }),
        NOW
      )
    ).toEqual([{ val: 'porn', src: 'author' }])
    expect(
      parseBlueskyPostLabels(
        view({ labels: [{ val: 'nudity', src: AUTHOR }] }),
        NOW
      )
    ).toEqual([{ val: 'nudity', src: 'author' }])
  })

  it('drops self-labels an author may not set', () => {
    for (const val of ['!warn', '!hide', 'rude']) {
      expect(
        parseBlueskyPostLabels(view({ labels: [{ val, src: AUTHOR }] }), NOW)
      ).toEqual([])
    }
  })

  it("keeps the author's account labels that apply to posts", () => {
    expect(
      parseBlueskyPostLabels(
        view({
          author: {
            did: AUTHOR,
            labels: [{ val: '!warn', src: MOD, uri: AUTHOR }]
          }
        }),
        NOW
      )
    ).toEqual([{ val: '!warn', src: 'moderation' }])
  })

  it('drops account media labels and profile labels, as atproto does', () => {
    const profileUri = `at://${AUTHOR}/app.bsky.actor.profile/self`
    expect(
      parseBlueskyPostLabels(
        view({
          author: {
            did: AUTHOR,
            labels: [
              { val: 'porn', src: MOD, uri: AUTHOR },
              { val: 'porn', src: AUTHOR, uri: profileUri },
              { val: '!warn', src: MOD, uri: profileUri }
            ]
          }
        }),
        NOW
      )
    ).toEqual([])
  })

  it('keeps a profile !no-unauthenticated label', () => {
    expect(
      parseBlueskyPostLabels(
        view({
          author: {
            did: AUTHOR,
            labels: [
              {
                val: '!no-unauthenticated',
                src: AUTHOR,
                uri: `at://${AUTHOR}/app.bsky.actor.profile/self`
              }
            ]
          }
        }),
        NOW
      )
    ).toEqual([{ val: '!no-unauthenticated', src: 'author' }])
  })

  it('drops a negated label', () => {
    expect(
      parseBlueskyPostLabels(
        view({ labels: [{ val: 'porn', src: MOD, neg: true }] }),
        NOW
      )
    ).toEqual([])
  })

  it('drops an expired label', () => {
    expect(
      parseBlueskyPostLabels(
        view({
          labels: [
            { val: 'porn', src: MOD, exp: new Date(NOW - 1000).toISOString() }
          ]
        }),
        NOW
      )
    ).toEqual([])
  })

  it('drops a value this server does not know', () => {
    expect(
      parseBlueskyPostLabels(
        view({ labels: [{ val: 'not-a-label', src: MOD }] }),
        NOW
      )
    ).toEqual([])
  })

  it('drops prototype keys as label values', () => {
    expect(
      parseBlueskyPostLabels(
        view({
          labels: [
            { val: '__proto__', src: MOD },
            { val: 'constructor', src: MOD }
          ]
        }),
        NOW
      )
    ).toEqual([])
  })

  it("stores 'gore' as 'graphic-media'", () => {
    expect(
      parseBlueskyPostLabels(view({ labels: [{ val: 'gore', src: MOD }] }), NOW)
    ).toEqual([{ val: 'graphic-media', src: 'moderation' }])
  })

  it('merges duplicates keeping the later expiry', () => {
    expect(
      parseBlueskyPostLabels(
        view({
          labels: [
            { val: 'porn', src: MOD, exp: new Date(NOW + 1000).toISOString() },
            { val: 'porn', src: MOD, exp: new Date(NOW + 2000).toISOString() }
          ]
        }),
        NOW
      )
    ).toEqual([{ val: 'porn', src: 'moderation', exp: NOW + 2000 }])
  })

  it('keeps one entry per labeler and value', () => {
    const values = [
      'porn',
      'sexual',
      'nudity',
      'graphic-media',
      'spam',
      'impersonation',
      'scam',
      'intolerant',
      'self-harm',
      'security',
      'misleading',
      'threat',
      'unsafe-link',
      'illicit',
      'misinformation',
      'rumor',
      'rude',
      'extremist',
      'sensitive',
      'engagement-farming',
      'inauthentic',
      'sexual-figurative'
    ]
    const labels = Array.from({ length: 100 }, (_, index) => ({
      val: values[index % values.length],
      src: MOD
    }))
    expect(parseBlueskyPostLabels(view({ labels }), NOW)).toEqual(
      parseBlueskyPostLabels(
        view({ labels: labels.slice(0, values.length) }),
        NOW
      )
    )
  })

  it('pins Bluesky Moderation to its published DID', () => {
    expect(BLUESKY_MODERATION_DID).toBe('did:plc:ar7c4by46qjdydhdevvrndac')
  })
})

describe('parseBlueskyLabelPrefs', () => {
  const prefs = (preferences: unknown[]) =>
    parseBlueskyLabelPrefs({ preferences })

  it('reads the adult content preference', () => {
    expect(
      prefs([{ $type: 'app.bsky.actor.defs#adultContentPref', enabled: true }])
        .adultContentEnabled
    ).toBe(true)
  })

  it('reads a global content label preference', () => {
    expect(
      prefs([
        {
          $type: 'app.bsky.actor.defs#contentLabelPref',
          label: 'porn',
          visibility: 'warn'
        }
      ]).global
    ).toEqual({ porn: 'warn' })
  })

  it("reads a preference for Bluesky Moderation's labels", () => {
    expect(
      prefs([
        {
          $type: 'app.bsky.actor.defs#contentLabelPref',
          label: 'rude',
          visibility: 'warn',
          labelerDid: MOD
        }
      ]).moderation
    ).toEqual({ rude: 'warn' })
  })

  it("maps the legacy 'nsfw' label and 'show' visibility", () => {
    expect(
      prefs([
        {
          $type: 'app.bsky.actor.defs#contentLabelPref',
          label: 'nsfw',
          visibility: 'show'
        }
      ]).global
    ).toEqual({ porn: 'ignore' })
  })

  it('ignores another labeler', () => {
    expect(
      prefs([
        {
          $type: 'app.bsky.actor.defs#contentLabelPref',
          label: 'rude',
          visibility: 'warn',
          labelerDid: OTHER
        }
      ]).moderation
    ).toEqual({})
  })

  it('ignores junk', () => {
    expect(
      prefs([
        null,
        {},
        {
          $type: 'app.bsky.actor.defs#contentLabelPref',
          label: 'porn',
          visibility: 'maybe'
        },
        {
          $type: 'app.bsky.actor.defs#contentLabelPref',
          label: 'not-a-label',
          visibility: 'warn'
        },
        {
          $type: 'app.bsky.actor.defs#contentLabelPref',
          label: 'rude',
          visibility: 'warn'
        }
      ])
    ).toEqual({ adultContentEnabled: false, global: {}, moderation: {} })
  })

  it('ignores prototype keys as label names', () => {
    expect(
      prefs([
        {
          $type: 'app.bsky.actor.defs#contentLabelPref',
          label: '__proto__',
          visibility: 'hide'
        },
        {
          $type: 'app.bsky.actor.defs#contentLabelPref',
          label: 'constructor',
          visibility: 'hide'
        }
      ])
    ).toEqual({ adultContentEnabled: false, global: {}, moderation: {} })
  })
})

describe('decideBlueskyLabels', () => {
  const prefs = (
    overrides: Partial<BlueskyLabelPrefs> = {}
  ): BlueskyLabelPrefs => ({
    adultContentEnabled: false,
    global: {},
    moderation: {},
    ...overrides
  })
  const label = (
    val: string,
    src: BlueskyLabel['src'] = 'moderation',
    exp?: number
  ): BlueskyLabel => ({ val, src, ...(exp !== undefined ? { exp } : {}) })
  const decide = (
    labels: BlueskyLabel[] | undefined,
    options: {
      prefs?: BlueskyLabelPrefs
      signedIn?: boolean
      now?: number
    } = {}
  ) =>
    decideBlueskyLabels(labels, options.prefs ?? prefs(), {
      signedIn: options.signedIn ?? true,
      now: options.now ?? NOW
    })

  it.each([
    ['porn'],
    ['sexual'],
    ['graphic-media'],
    ['sensitive'],
    ['self-harm'],
    ['threat'],
    ['extremist']
  ])('hides %s by default', (val) => {
    expect(decide([label(val)])).toEqual({ action: 'hide' })
  })

  it('ignores nudity by default and covers its media when set to warn', () => {
    expect(decide([label('nudity')])).toBeNull()
    expect(
      decide([label('nudity')], {
        prefs: prefs({ adultContentEnabled: true, global: { nudity: 'warn' } })
      })
    ).toEqual({
      action: 'media',
      label: 'Nudity',
      labeledBy: 'Bluesky Moderation'
    })
  })

  it('hides rude by default and warns when set to warn', () => {
    expect(decide([label('rude')])).toEqual({ action: 'hide' })
    expect(
      decide([label('rude')], {
        prefs: prefs({ moderation: { rude: 'warn' } })
      })
    ).toEqual({
      action: 'warn',
      label: 'Rude',
      labeledBy: 'Bluesky Moderation'
    })
  })

  it('always hides !hide and warns on !warn', () => {
    expect(decide([label('!hide')])).toEqual({ action: 'hide' })
    expect(decide([label('!warn')])).toEqual({
      action: 'warn',
      label: 'Content warning',
      labeledBy: 'Bluesky Moderation'
    })
  })

  it('hides !no-unauthenticated only when signed out', () => {
    expect(
      decide([label('!no-unauthenticated', 'author')], { signedIn: false })
    ).toEqual({ action: 'hide' })
    expect(
      decide([label('!no-unauthenticated', 'author')], { signedIn: true })
    ).toBeNull()
  })

  it('gives null for a label that blurs nothing', () => {
    expect(
      decide([label('impersonation')], {
        prefs: prefs({ moderation: { impersonation: 'warn' } })
      })
    ).toBeNull()
  })

  it('lets hide beat warn beat media', () => {
    expect(decide([label('nudity'), label('rude')])).toEqual({
      action: 'hide'
    })
    expect(decide([label('nudity'), label('!warn')])).toEqual({
      action: 'warn',
      label: 'Content warning',
      labeledBy: 'Bluesky Moderation'
    })
    expect(
      decide([label('nudity'), label('!warn')], {
        prefs: prefs({ adultContentEnabled: true, global: { nudity: 'warn' } })
      })
    ).toEqual({
      action: 'warn',
      label: 'Content warning',
      labeledBy: 'Bluesky Moderation',
      media: { label: 'Nudity', labeledBy: 'Bluesky Moderation' }
    })
  })

  it('covers an author self-label with adult content on', () => {
    expect(
      decide([label('sexual', 'author')], {
        prefs: prefs({ adultContentEnabled: true })
      })
    ).toEqual({
      action: 'media',
      label: 'Sexually suggestive',
      labeledBy: 'the author'
    })
  })

  it('skips an expired label', () => {
    expect(decide([label('porn', 'moderation', NOW - 1000)])).toBeNull()
  })

  it('gives null for no labels or an unknown value', () => {
    expect(decide(undefined)).toBeNull()
    expect(decide([label('not-a-label')])).toBeNull()
  })
})
