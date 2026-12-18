import type { Actor } from '@/lib/types/domain/actor'
import type { StatusLinkPreview } from '@/lib/types/domain/status'

import {
  type LinkPreviewAuthorLookup,
  canAttributeFrom,
  isCreditableActor,
  resolveLinkPreviewAuthors
} from './authors'

const actor = (overrides: Partial<Actor> = {}): Actor =>
  ({
    id: 'https://blog.example/users/ada',
    username: 'ada',
    domain: 'blog.example',
    name: 'Ada',
    iconUrl: 'https://blog.example/ada.png',
    attributionDomains: ['blog.example'],
    ...overrides
  }) as Actor

const localActor = (overrides: Partial<Actor> = {}): Actor =>
  actor({
    id: 'https://llun.test/users/ada',
    domain: 'llun.test',
    privateKey: 'key',
    account: { id: 'account-1', emailVerified: true },
    ...overrides
  } as Partial<Actor>)

const card = (url: string, handle = 'ada@blog.example'): StatusLinkPreview => ({
  url,
  title: 'A post',
  authors: [
    { name: 'Ada', url: 'https://blog.example/ada', handle, account: null }
  ]
})

const lookupOf = (
  found: Actor | null,
  suspended: string[] = []
): LinkPreviewAuthorLookup & {
  lookupActors: ReturnType<typeof vi.fn>
  getSuspendedDomains: ReturnType<typeof vi.fn>
} => ({
  lookupActors: vi.fn(
    async (handles: { username: string; domain: string }[]) =>
      new Map(
        handles.map((handle) => [`${handle.username}@${handle.domain}`, found])
      )
  ),
  getSuspendedDomains: vi.fn(async () => new Set(suspended))
})

const resolveOne = async (
  found: Actor | null,
  url = 'https://blog.example/post',
  suspended: string[] = []
) => {
  const [resolved] = await resolveLinkPreviewAuthors(
    [card(url)],
    lookupOf(found, suspended)
  )
  return resolved.authors?.[0].account
}

describe('canAttributeFrom', () => {
  it.each([
    { url: 'https://blog.example/post', expected: true },
    { url: 'https://www.blog.example/post', expected: true },
    { url: 'https://evilblog.example/post', expected: false },
    { url: 'https://blog.example.evil.test/post', expected: false },
    { url: 'not a url', expected: false }
  ])('$url → $expected', ({ url, expected }) => {
    expect(canAttributeFrom(actor(), url)).toBe(expected)
  })

  it('refuses every page when the actor lists no attribution domains', () => {
    expect(
      canAttributeFrom(
        actor({ attributionDomains: undefined }),
        'https://blog.example/'
      )
    ).toBe(false)
  })
})

describe('isCreditableActor', () => {
  it('credits an ordinary remote actor and a public local profile', () => {
    expect(isCreditableActor(actor(), new Set())).toBe(true)
    expect(isCreditableActor(localActor(), new Set())).toBe(true)
  })

  it.each([
    { description: 'suspended', overrides: { suspendedAt: 1 } },
    {
      description: 'disabled',
      overrides: { account: { id: 'account-1', disabledAt: 1 } }
    },
    {
      description: 'unconfirmed',
      overrides: { account: { id: 'account-1', verificationCode: 'code' } }
    },
    { description: 'deleting', overrides: { deletionStatus: 'deleting' } },
    {
      description: 'moved',
      overrides: { movedTo: 'https://other.example/users/ada' }
    }
  ])('refuses a $description local profile', ({ overrides }) => {
    expect(
      isCreditableActor(localActor(overrides as Partial<Actor>), new Set())
    ).toBe(false)
  })

  it.each([
    { description: 'suspended', overrides: { suspendedAt: 1 } },
    {
      description: 'being deleted',
      overrides: { deletionStatus: 'deleting' as const }
    },
    {
      description: 'moved',
      overrides: { movedTo: 'https://other.example/users/ada' }
    }
  ])('refuses a $description remote actor', ({ overrides }) => {
    expect(isCreditableActor(actor(overrides), new Set())).toBe(false)
  })

  it('refuses a remote actor whose handle or id domain is suspended', () => {
    expect(isCreditableActor(actor(), new Set(['blog.example']))).toBe(false)
    expect(
      isCreditableActor(
        actor({ id: 'https://ap.blog.example/users/ada' }),
        new Set(['ap.blog.example'])
      )
    ).toBe(false)
  })

  it('ignores the domain policy for a local profile', () => {
    expect(isCreditableActor(localActor(), new Set(['llun.test']))).toBe(true)
  })
})

describe('resolveLinkPreviewAuthors', () => {
  it('fills the account of a credit from an attributed domain', async () => {
    const lookup = lookupOf(actor())

    const [resolved] = await resolveLinkPreviewAuthors(
      [card('https://blog.example/post')],
      lookup
    )

    expect(lookup.lookupActors).toHaveBeenCalledWith([
      { username: 'ada', domain: 'blog.example' }
    ])
    expect(lookup.getSuspendedDomains).toHaveBeenCalledWith(['blog.example'])
    expect(resolved.authors?.[0].account).toEqual({
      id: 'https://blog.example/users/ada',
      username: 'ada',
      domain: 'blog.example',
      name: 'Ada',
      iconUrl: 'https://blog.example/ada.png'
    })
  })

  it('leaves the account null for a page the actor does not attribute', async () => {
    expect(await resolveOne(actor(), 'https://elsewhere.example/post')).toBe(
      null
    )
  })

  it('leaves the account null for an unknown handle', async () => {
    expect(await resolveOne(null)).toBeNull()
  })

  it('leaves the account null for an actor on a suspended domain', async () => {
    expect(
      await resolveOne(actor(), 'https://blog.example/post', ['blog.example'])
    ).toBeNull()
  })

  it('leaves the account null when the lookup fails', async () => {
    const [resolved] = await resolveLinkPreviewAuthors(
      [card('https://blog.example/post')],
      {
        lookupActors: vi.fn().mockRejectedValue(new Error('db down')),
        getSuspendedDomains: vi.fn(async () => new Set<string>())
      }
    )

    expect(resolved.authors?.[0].account).toBeNull()
  })

  it('credits no remote account when the domain policy cannot be read', async () => {
    const [resolved] = await resolveLinkPreviewAuthors(
      [card('https://blog.example/post')],
      {
        lookupActors: lookupOf(actor()).lookupActors,
        getSuspendedDomains: vi.fn().mockRejectedValue(new Error('db down'))
      }
    )

    expect(resolved.authors?.[0].account).toBeNull()
  })

  it('never credits a moved account', async () => {
    expect(
      await resolveOne(actor({ movedTo: 'https://other.example/users/ada' }))
    ).toBeNull()
  })

  it('looks every handle up in one call and skips cards without credits', async () => {
    const lookup = lookupOf(actor())
    const plain: StatusLinkPreview = {
      url: 'https://blog.example/x',
      title: 'X'
    }

    const resolved = await resolveLinkPreviewAuthors(
      [
        card('https://blog.example/a'),
        card('https://blog.example/b', 'other@blog.example'),
        card('https://blog.example/c'),
        plain
      ],
      lookup
    )

    expect(lookup.lookupActors).toHaveBeenCalledTimes(1)
    expect(lookup.lookupActors).toHaveBeenCalledWith([
      { username: 'ada', domain: 'blog.example' },
      { username: 'other', domain: 'blog.example' }
    ])
    expect(lookup.getSuspendedDomains).toHaveBeenCalledTimes(1)
    expect(resolved[3]).toBe(plain)
  })

  it('does not look up a malformed handle', async () => {
    const lookup = lookupOf(actor())

    await resolveLinkPreviewAuthors(
      [card('https://blog.example/post', 'not-a-handle')],
      lookup
    )

    expect(lookup.lookupActors).not.toHaveBeenCalled()
  })
})
