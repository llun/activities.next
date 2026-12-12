import type { Database } from '@/lib/database/types'
import {
  prepareFediverseMentions,
  resolveFediverseMentionTarget,
  resolveFediverseMentions
} from '@/lib/services/bluesky/fediverseMentions'
import { isHostedBlueskyActorPublic } from '@/lib/services/bluesky/hostedPublic'
import type { Actor } from '@/lib/types/domain/actor'
import { logger } from '@/lib/utils/logger'

vi.mock('@/lib/services/bluesky/hostedPublic', () => ({
  isHostedBlueskyActorPublic: vi.fn(async () => true)
}))

const AUTHOR = {
  id: 'https://social.example/users/me',
  domain: 'social.example',
  username: 'me',
  type: 'Person'
} as Actor
const OTHER = 'https://other.example/users/alice'
const OWN_DID = `did:plc:${'a'.repeat(24)}`
const OTHER_DID = `did:plc:${'b'.repeat(24)}`

const stubDatabase = (overrides: Record<string, unknown> = {}): Database =>
  ({
    getActorFromId: vi.fn(async () => null),
    getBlueskyOwnerActorId: vi.fn(
      async ({ actorId }: { actorId: string }) => actorId
    ),
    getBlueskyAccount: vi.fn(async () => null),
    getPdsRepo: vi.fn(async () => null),
    ...overrides
  }) as unknown as Database

const row = (id: string, username: string, domain = 'other.example') => ({
  id,
  username,
  domain,
  type: 'Person'
})

describe('resolveFediverseMentionTarget', () => {
  it('resolves a native Bluesky actor and its stored handle', async () => {
    const actorId = `https://bsky.app/profile/${OTHER_DID}`

    await expect(
      resolveFediverseMentionTarget(
        stubDatabase({
          getActorFromId: vi.fn(async () =>
            row(actorId, 'alice.bsky.social', 'bsky.app')
          )
        }),
        actorId,
        AUTHOR
      )
    ).resolves.toEqual({
      kind: 'bluesky',
      did: OTHER_DID,
      handle: 'alice.bsky.social'
    })
  })

  it('keeps the DID without a handle when the stored handle is a placeholder', async () => {
    const actorId = `https://bsky.app/profile/${OTHER_DID}`

    await expect(
      resolveFediverseMentionTarget(
        stubDatabase({
          getActorFromId: vi.fn(async () =>
            row(actorId, 'handle.invalid', 'bsky.app')
          )
        }),
        actorId,
        AUTHOR
      )
    ).resolves.toEqual({ kind: 'bluesky', did: OTHER_DID, handle: null })
  })

  it('resolves a Bridgy Fed bridged account', async () => {
    const actorId = `https://bsky.brid.gy/ap/${OTHER_DID}`

    await expect(
      resolveFediverseMentionTarget(
        stubDatabase({
          getActorFromId: vi.fn(async () =>
            row(actorId, 'alice.example.com', 'bsky.brid.gy')
          )
        }),
        actorId,
        AUTHOR
      )
    ).resolves.toEqual({
      kind: 'bluesky',
      did: OTHER_DID,
      handle: 'alice.example.com'
    })
  })

  it('resolves a fediverse profile merged with a hosted Bluesky account', async () => {
    const blueskyActorId = `https://bsky.app/profile/${OTHER_DID}`
    const did = `did:plc:${'c'.repeat(24)}`

    await expect(
      resolveFediverseMentionTarget(
        stubDatabase({
          getBlueskyOwnerActorId: vi.fn(async () => blueskyActorId),
          getActorFromId: vi.fn(async () => row(OTHER, 'alice')),
          getPdsRepo: vi.fn(async () => ({ did, handle: 'alice.example.com' }))
        }),
        OTHER,
        AUTHOR
      )
    ).resolves.toEqual({
      kind: 'bluesky',
      did: OTHER_DID,
      handle: 'alice.example.com'
    })
  })

  it('links a merged profile whose hosted account is not public', async () => {
    vi.mocked(isHostedBlueskyActorPublic).mockResolvedValueOnce(false)
    const blueskyActorId = `https://bsky.app/profile/${OTHER_DID}`

    await expect(
      resolveFediverseMentionTarget(
        stubDatabase({
          getBlueskyOwnerActorId: vi.fn(async () => blueskyActorId),
          getActorFromId: vi.fn(async () => row(OTHER, 'alice'))
        }),
        OTHER,
        AUTHOR
      )
    ).resolves.toEqual({ kind: 'link', uri: OTHER })
  })

  it("resolves the author's own linked account", async () => {
    await expect(
      resolveFediverseMentionTarget(
        stubDatabase({
          getBlueskyAccount: vi.fn(async () => ({
            actorId: AUTHOR.id,
            did: OWN_DID,
            handle: 'me.bsky.social'
          }))
        }),
        AUTHOR.id,
        AUTHOR
      )
    ).resolves.toEqual({
      kind: 'bluesky',
      did: OWN_DID,
      handle: 'me.bsky.social'
    })
  })

  it('links a local account to its /@username page', async () => {
    const localId = 'https://social.example/users/carol'
    const database = stubDatabase({
      getActorFromId: vi.fn(async () => ({
        ...row(localId, 'carol', 'social.example'),
        account: { id: 'account-carol' }
      }))
    })

    await expect(
      resolveFediverseMentionTarget(database, localId, AUTHOR)
    ).resolves.toEqual({
      kind: 'link',
      uri: 'https://social.example/@carol'
    })
  })

  it("never uses another actor's linked account", async () => {
    const database = stubDatabase({
      getActorFromId: vi.fn(async () => row(OTHER, 'alice')),
      getBlueskyAccount: vi.fn(async () => ({
        actorId: OTHER,
        did: OTHER_DID,
        handle: 'alice.bsky.social'
      }))
    })

    await expect(
      resolveFediverseMentionTarget(database, OTHER, AUTHOR)
    ).resolves.toEqual({
      kind: 'link',
      uri: 'https://other.example/users/alice'
    })
    expect(database.getBlueskyAccount).not.toHaveBeenCalled()
  })

  it('links to the actor id when no actor row is stored', async () => {
    await expect(
      resolveFediverseMentionTarget(stubDatabase(), OTHER, AUTHOR)
    ).resolves.toEqual({ kind: 'link', uri: OTHER })
  })

  it('answers null when the mention has no https URL at all', async () => {
    await expect(
      resolveFediverseMentionTarget(stubDatabase(), 'not-a-url', AUTHOR)
    ).resolves.toBeNull()
  })
})

describe('prepareFediverseMentions', () => {
  const bluesky = (did: string, handle: string | null) =>
    ({ kind: 'bluesky', did, handle }) as const

  it('rewrites a known handle and records it for the facet pass', () => {
    const prepared = prepareFediverseMentions('hi @alice@m.test and bye', [
      {
        name: '@alice@m.test',
        actorId: OTHER,
        target: bluesky(OTHER_DID, 'alice.bsky.social')
      }
    ])

    expect(prepared.text).toBe('hi @alice.bsky.social and bye')
    expect(prepared.knownHandles).toEqual(
      new Map([['alice.bsky.social', OTHER_DID]])
    )
    expect(prepared.fediverseFacets.size).toBe(0)
  })

  it('keeps the text and stores a mention facet when no handle is known', () => {
    const prepared = prepareFediverseMentions('hi @alice@m.test', [
      {
        name: '@alice@m.test',
        actorId: OTHER,
        target: bluesky(OTHER_DID, null)
      }
    ])

    expect(prepared.text).toBe('hi @alice@m.test')
    expect(prepared.fediverseFacets).toEqual(
      new Map([
        [
          '@alice@m.test',
          { $type: 'app.bsky.richtext.facet#mention', did: OTHER_DID }
        ]
      ])
    )
  })

  it('keeps the text and stores a link facet for a fediverse-only account', () => {
    const prepared = prepareFediverseMentions('hi @alice@m.test', [
      {
        name: '@alice@m.test',
        actorId: OTHER,
        target: { kind: 'link', uri: 'https://m.test/@alice' }
      }
    ])

    expect(prepared.text).toBe('hi @alice@m.test')
    expect(prepared.fediverseFacets.get('@alice@m.test')).toEqual({
      $type: 'app.bsky.richtext.facet#link',
      uri: 'https://m.test/@alice'
    })
  })

  it('leaves a mention inside a URL and a longer handle alone', () => {
    const mention = {
      name: '@alice@m.test',
      actorId: OTHER,
      target: bluesky(OTHER_DID, 'alice.bsky.social')
    }
    const prepared = prepareFediverseMentions(
      'see https://x.test/?u=@alice@m.test and @alice@m.testing',
      [mention]
    )

    expect(prepared.text).toBe(
      'see https://x.test/?u=@alice@m.test and @alice@m.testing'
    )
    expect(prepared.knownHandles.size).toBe(0)
  })

  it('drops only the leading run of the author own mentions', () => {
    const mentions = [
      {
        name: '@me',
        actorId: AUTHOR.id,
        target: bluesky(OWN_DID, 'me.bsky.social')
      },
      {
        name: '@bob@m.test',
        actorId: 'https://m.test/users/bob',
        target: { kind: 'link', uri: 'https://m.test/@bob' } as const
      }
    ]

    const prepared = prepareFediverseMentions(
      '  @me @bob@m.test  hello @me',
      mentions,
      { dropLeadingSelfIds: new Set([AUTHOR.id]) }
    )

    expect(prepared.text).toBe('@bob@m.test  hello @me.bsky.social')
    expect(prepared.fediverseFacets.get('@bob@m.test')).toEqual({
      $type: 'app.bsky.richtext.facet#link',
      uri: 'https://m.test/@bob'
    })
  })

  it('drops nothing when no mention is the author', () => {
    const prepared = prepareFediverseMentions(
      '@bob@m.test hello',
      [
        {
          name: '@bob@m.test',
          actorId: 'https://m.test/users/bob',
          target: { kind: 'link', uri: 'https://m.test/@bob' }
        }
      ],
      { dropLeadingSelfIds: new Set([AUTHOR.id]) }
    )

    expect(prepared.text).toBe('@bob@m.test hello')
  })

  it('drops the punctuation after a leading self-mention', () => {
    const prepared = prepareFediverseMentions(
      '@me, hello',
      [
        {
          name: '@me',
          actorId: AUTHOR.id,
          target: bluesky(OWN_DID, 'me.bsky.social')
        }
      ],
      { dropLeadingSelfIds: new Set([AUTHOR.id]) }
    )

    expect(prepared.text).toBe('hello')
  })

  it('keeps a text that is nothing but the author own mention', () => {
    const prepared = prepareFediverseMentions(
      '@me ',
      [
        {
          name: '@me',
          actorId: AUTHOR.id,
          target: bluesky(OWN_DID, 'me.bsky.social')
        }
      ],
      { dropLeadingSelfIds: new Set([AUTHOR.id]) }
    )

    expect(prepared.text).toBe('@me.bsky.social ')
  })

  it('keeps a name typed like a handle, with its facet', () => {
    const prepared = prepareFediverseMentions(
      'hi @alice.bsky.social @john.doe',
      [
        {
          name: '@alice.bsky.social',
          actorId: `https://bsky.app/profile/${OTHER_DID}`,
          target: bluesky(OTHER_DID, 'alice.old.social')
        },
        {
          name: '@john.doe',
          actorId: 'https://social.example/users/john.doe',
          target: { kind: 'link', uri: 'https://social.example/@john.doe' }
        }
      ]
    )

    expect(prepared.text).toBe('hi @alice.bsky.social @john.doe')
    expect(prepared.knownHandles.size).toBe(0)
    expect(prepared.fediverseFacets.get('@alice.bsky.social')).toEqual({
      $type: 'app.bsky.richtext.facet#mention',
      did: OTHER_DID
    })
    expect(prepared.fediverseFacets.get('@john.doe')).toEqual({
      $type: 'app.bsky.richtext.facet#link',
      uri: 'https://social.example/@john.doe'
    })
  })

  it('keeps the typed name with a mention facet when rewriting is off', () => {
    const prepared = prepareFediverseMentions(
      'hi @alice@m.test',
      [
        {
          name: '@alice@m.test',
          actorId: OTHER,
          target: bluesky(OTHER_DID, 'alice.bsky.social')
        }
      ],
      { rewrite: false }
    )

    expect(prepared.text).toBe('hi @alice@m.test')
    expect(prepared.knownHandles.size).toBe(0)
    expect(prepared.fediverseFacets.get('@alice@m.test')).toEqual({
      $type: 'app.bsky.richtext.facet#mention',
      did: OTHER_DID
    })
  })
})

describe('resolveFediverseMentions', () => {
  it('drops a mention whose lookup fails and logs it, keeping the rest', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const bob = 'https://m.test/users/bob'
    const database = stubDatabase({
      getActorFromId: vi.fn(async ({ id }: { id: string }) => {
        if (id === OTHER) throw new Error('database down')
        return null
      })
    })

    const mentions = await resolveFediverseMentions(database, AUTHOR, [
      { name: '@alice@other.example', actorId: OTHER },
      { name: '@bob@m.test', actorId: bob }
    ])

    expect(mentions).toEqual([
      {
        name: '@bob@m.test',
        actorId: bob,
        target: { kind: 'link', uri: bob }
      }
    ])
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: OTHER, err: expect.anything() })
    )
    warn.mockRestore()
  })
})
