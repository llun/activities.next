import { generateMetadata } from './page'

vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  })
}))

vi.mock('@/lib/config', () => ({
  getConfig: vi.fn(),
  getBaseURL: vi.fn().mockReturnValue('https://llun.test'),
  buildBaseURL: (host: string) => `https://${host}`
}))

vi.mock('@/lib/services/domains/domainIdentity', () => ({
  getVisitedDomainIdentity: vi
    .fn()
    .mockResolvedValue({ name: 'Acme Social', domain: 'acme.example' })
}))

vi.mock('@/lib/database', () => ({
  getDatabase: vi.fn()
}))

vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: vi.fn()
}))

vi.mock('@/lib/services/queue', () => ({
  getQueue: vi.fn()
}))

vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: vi.fn()
}))

vi.mock('./Header', () => ({
  Header: () => null
}))

vi.mock('./RemoteStatusLoading', () => ({
  RemoteStatusLoading: () => null
}))

vi.mock('./StatusBox', () => ({
  StatusBox: () => null
}))

vi.mock('./resolveStatusFromPath', () => ({
  decodePathParam: (segment: string) => {
    try {
      return decodeURIComponent(segment)
    } catch {
      return segment
    }
  },
  // The path actor is not stored in these tests, so the path-actor check falls
  // back to the handle the status carries.
  getActorFromUsernameCached: vi.fn(async () => null),
  resolveStatusFromPath: vi.fn()
}))

describe('generateMetadata', () => {
  // The local link-preview branch reads the author row and the instance's
  // server filters; these fixtures stub only what it needs.
  const previewDatabase = (actor: { username: string; domain: string }) =>
    ({
      getActiveServerFilters: async () => [],
      getActorFromId: async () => ({
        id: `https://${actor.domain}/users/${actor.username}`,
        username: actor.username,
        domain: actor.domain,
        account: { id: 'account-1' }
      })
    }) as never

  it('emits the canonical URL, description and oEmbed discovery link for the status page', async () => {
    const metadata = await generateMetadata({
      params: Promise.resolve({
        actor: '@test1@llun.test',
        status: 'status-1'
      })
    })

    expect(metadata.title).toBe('@test1@llun.test post')
    expect(metadata.description).toBe(
      "View @test1@llun.test's post on Acme Social"
    )
    const pageUrl = 'https://llun.test/%40test1%40llun.test/status-1'
    expect(metadata.alternates?.canonical).toBe(pageUrl)
    expect(metadata.alternates?.types).toEqual({
      'application/json+oembed': `https://llun.test/api/oembed?url=${encodeURIComponent(pageUrl)}`
    })
  })

  it('derives description from status text with decoded HTML entities and canonical local path', async () => {
    const { getDatabase } = await import('@/lib/database')
    const { resolveStatusFromPath } = await import('./resolveStatusFromPath')
    vi.mocked(getDatabase).mockReturnValueOnce(
      previewDatabase({ username: 'test1', domain: 'llun.test' })
    )
    vi.mocked(resolveStatusFromPath).mockResolvedValueOnce({
      pathActor: { username: 'test1', domain: 'llun.test' },
      status: {
        id: 'https://llun.test/users/test1/statuses/status-1',
        publicId: '01955555-5555-7555-8555-555555555555',
        url: 'https://llun.test/@test1/status-1',
        actor: {
          username: 'test1',
          domain: 'llun.test'
        },
        isLocalActor: true,
        type: 'Note',
        text: '<p>Hello &amp; welcome</p><p>It&#39;s &quot;Activities.next&quot;!</p>',
        summary: '',
        to: ['https://www.w3.org/ns/activitystreams#Public'],
        cc: []
      }
    } as never)

    const metadata = await generateMetadata({
      params: Promise.resolve({
        actor: '@test1@llun.test',
        status: 'status-1'
      })
    })

    expect(metadata.description).toBe(
      'Hello & welcome It\'s "Activities.next"!'
    )
    expect(metadata.robots).toBeUndefined()
    expect(metadata.alternates?.canonical).toBe(
      'https://llun.test/@test1@llun.test/01955555-5555-7555-8555-555555555555'
    )
    const pageUrl = 'https://llun.test/%40test1%40llun.test/status-1'
    expect(metadata.alternates?.types).toEqual({
      'application/json+oembed': `https://llun.test/api/oembed?url=${encodeURIComponent(pageUrl)}`
    })
  })

  it.each([
    ['its own author', 'paid.example', 'https://paid.example'],
    ['an author of the server', 'llun.test', 'https://llun.test']
  ])(
    'on a paid domain, offers its own oEmbed link and the address of %s',
    async (_label, domain, origin) => {
      const { getDatabase } = await import('@/lib/database')
      const { getVisitedDomainIdentity } =
        await import('@/lib/services/domains/domainIdentity')
      const { resolveStatusFromPath } = await import('./resolveStatusFromPath')
      vi.mocked(getVisitedDomainIdentity).mockResolvedValueOnce({
        name: 'Paid',
        domain: 'paid.example',
        isPaid: true
      } as never)
      vi.mocked(getDatabase).mockReturnValueOnce(
        previewDatabase({ username: 'ivy', domain })
      )
      vi.mocked(resolveStatusFromPath).mockResolvedValueOnce({
        pathActor: { username: 'ivy', domain },
        status: {
          id: 'https://paid.example/users/ivy/statuses/status-1',
          publicId: '01955555-5555-7555-8555-555555555557',
          url: 'https://paid.example/@ivy/status-1',
          actor: { username: 'ivy', domain },
          isLocalActor: true,
          type: 'Note',
          text: 'Hello',
          summary: '',
          to: ['https://www.w3.org/ns/activitystreams#Public'],
          cc: []
        }
      } as never)

      const metadata = await generateMetadata({
        params: Promise.resolve({ actor: `@ivy@${domain}`, status: 'status-1' })
      })

      expect(metadata.alternates?.canonical).toBe(
        `${origin}/@ivy@${domain}/01955555-5555-7555-8555-555555555557`
      )
      const pageUrl = `https://paid.example/%40ivy%40${domain}/status-1`
      expect(metadata.alternates?.types).toEqual({
        'application/json+oembed': `https://paid.example/api/oembed?url=${encodeURIComponent(pageUrl)}`
      })
    }
  )

  it('does not set noindex for a local public post on a secondary allowed actor domain or port', async () => {
    const { getBaseURL, getConfig } = await import('@/lib/config')
    const { getDatabase } = await import('@/lib/database')
    const { resolveStatusFromPath } = await import('./resolveStatusFromPath')
    vi.mocked(getBaseURL).mockReturnValueOnce('http://localhost:3000')
    vi.mocked(getConfig).mockReturnValueOnce({
      host: 'localhost:3000',
      allowActorDomains: ['second.example']
    } as never)
    vi.mocked(getDatabase).mockReturnValueOnce(
      previewDatabase({ username: 'test1', domain: 'second.example' })
    )
    vi.mocked(resolveStatusFromPath).mockResolvedValueOnce({
      pathActor: { username: 'test1', domain: 'second.example' },
      status: {
        id: 'http://localhost:3000/users/test1/statuses/status-2',
        publicId: '01955555-5555-7555-8555-555555555556',
        url: 'http://localhost:3000/@test1@second.example/status-2',
        actor: {
          username: 'test1',
          domain: 'second.example'
        },
        isLocalActor: true,
        type: 'Note',
        text: '<p>Secondary domain post</p>',
        summary: '',
        to: ['as:Public'],
        cc: []
      }
    } as never)

    const metadata = await generateMetadata({
      params: Promise.resolve({
        actor: '@test1@second.example',
        status: 'status-2'
      })
    })

    expect(metadata.robots).toBeUndefined()
    expect(metadata.description).toBe('Secondary domain post')
    expect(metadata.alternates?.canonical).toBe(
      'https://llun.test/@test1@second.example/01955555-5555-7555-8555-555555555556'
    )

    vi.mocked(getBaseURL).mockReturnValueOnce('http://localhost:3000')
    vi.mocked(getConfig).mockReturnValueOnce({
      host: 'localhost:3000',
      allowActorDomains: ['second.example']
    } as never)
    vi.mocked(getDatabase).mockReturnValueOnce(null)

    const fallbackMetadata = await generateMetadata({
      params: Promise.resolve({
        actor: '@test1@second.example',
        status: 'status-2'
      })
    })

    expect(fallbackMetadata.robots).toBeUndefined()
    expect(fallbackMetadata.alternates?.canonical).toBe(
      'http://localhost:3000/%40test1%40second.example/status-2'
    )
  })

  it('points canonical URL to the remote origin and sets noindex for remote statuses', async () => {
    const { getDatabase } = await import('@/lib/database')
    const { resolveStatusFromPath } = await import('./resolveStatusFromPath')
    vi.mocked(getDatabase).mockReturnValueOnce({} as never)
    vi.mocked(resolveStatusFromPath).mockResolvedValueOnce({
      pathActor: { username: 'alice', domain: 'remote.example' },
      status: {
        id: 'https://remote.example/users/alice/statuses/99',
        url: 'https://remote.example/@alice/99',
        actor: {
          username: 'alice',
          domain: 'remote.example'
        },
        isLocalActor: false,
        type: 'Note',
        text: '<p>Remote note</p>',
        summary: '',
        to: ['https://www.w3.org/ns/activitystreams#Public'],
        cc: []
      }
    } as never)

    const metadata = await generateMetadata({
      params: Promise.resolve({
        actor: '@alice@remote.example',
        status: '99'
      })
    })

    expect(metadata.alternates?.canonical).toBe(
      'https://remote.example/@alice/99'
    )
    expect(metadata.robots).toEqual({ index: false, follow: false })
  })

  // Under a bare handle the page URL starts out as the canonical one, so only
  // the Bluesky branch can drop it.
  it.each(['@river.bsky.social@bsky.app', 'river'])(
    'never indexes a Bluesky post or puts its text in the description (path %s)',
    async (actorParam) => {
      const { getDatabase } = await import('@/lib/database')
      const { resolveStatusFromPath } = await import('./resolveStatusFromPath')
      const postId = `https://bsky.app/profile/did:plc:${'b'.repeat(24)}/post/3k`
      vi.mocked(getDatabase).mockReturnValueOnce({} as never)
      vi.mocked(resolveStatusFromPath).mockResolvedValueOnce({
        pathActor: { username: 'river.bsky.social', domain: 'bsky.app' },
        status: {
          id: postId,
          url: postId,
          actor: { username: 'river.bsky.social', domain: 'bsky.app' },
          isLocalActor: false,
          network: 'bluesky',
          type: 'Note',
          text: '<p>Bluesky words</p>',
          summary: '',
          to: ['https://www.w3.org/ns/activitystreams#Public'],
          cc: []
        }
      } as never)

      const metadata = await generateMetadata({
        params: Promise.resolve({ actor: actorParam, status: '3k' })
      })

      expect(metadata.robots).toEqual({ index: false, follow: false })
      expect(metadata.description).not.toContain('Bluesky words')
      expect(metadata.alternates?.canonical).toBeUndefined()
    }
  )

  it('omits self canonical and sets noindex when a remote status is not stored locally', async () => {
    const { getDatabase } = await import('@/lib/database')
    const { resolveStatusFromPath } = await import('./resolveStatusFromPath')
    vi.mocked(getDatabase).mockReturnValueOnce({} as never)
    vi.mocked(resolveStatusFromPath).mockResolvedValueOnce({
      pathActor: {
        username: 'alice',
        domain: 'remote.example'
      },
      status: null,
      statusId: '',
      fullStatusId: 'https://remote.example/users/alice/statuses/99',
      isStatusHash: false
    } as never)

    const metadata = await generateMetadata({
      params: Promise.resolve({
        actor: '@alice@remote.example',
        status: '99'
      })
    })

    expect(metadata.robots).toEqual({ index: false, follow: false })
    expect(metadata.alternates?.canonical).toBeUndefined()
  })

  it('does not leak unlisted status text and sets noindex in metadata', async () => {
    const { getDatabase } = await import('@/lib/database')
    const { resolveStatusFromPath } = await import('./resolveStatusFromPath')
    vi.mocked(getDatabase).mockReturnValueOnce({} as never)
    vi.mocked(resolveStatusFromPath).mockResolvedValueOnce({
      pathActor: { username: 'test1', domain: 'llun.test' },
      status: {
        id: 'status-unlisted',
        type: 'Note',
        text: '<p>Unlisted quiet post content</p>',
        summary: '',
        actor: {
          username: 'test1',
          domain: 'llun.test',
          followersUrl: 'https://llun.test/users/test1/followers'
        },
        to: ['https://llun.test/users/test1/followers'],
        cc: ['https://www.w3.org/ns/activitystreams#Public']
      }
    } as never)

    const metadata = await generateMetadata({
      params: Promise.resolve({
        actor: '@test1@llun.test',
        status: 'status-unlisted'
      })
    })

    expect(metadata.description).toBe(
      "View @test1@llun.test's post on Acme Social"
    )
    expect(metadata.description).not.toContain('Unlisted quiet post content')
    expect(metadata.robots).toEqual({ index: false, follow: false })
    expect(metadata.alternates?.canonical).toBeUndefined()
  })

  it('does not leak followers-only status text in metadata description', async () => {
    const { getDatabase } = await import('@/lib/database')
    const { resolveStatusFromPath } = await import('./resolveStatusFromPath')
    vi.mocked(getDatabase).mockReturnValueOnce({} as never)
    vi.mocked(resolveStatusFromPath).mockResolvedValueOnce({
      pathActor: { username: 'test1', domain: 'llun.test' },
      status: {
        id: 'status-followers',
        type: 'Note',
        text: '<p>Followers-only content</p>',
        summary: '',
        actor: {
          username: 'test1',
          domain: 'llun.test',
          followersUrl: 'https://llun.test/users/test1/followers'
        },
        to: ['https://llun.test/users/test1/followers'],
        cc: []
      }
    } as never)

    const metadata = await generateMetadata({
      params: Promise.resolve({
        actor: '@test1@llun.test',
        status: 'status-followers'
      })
    })

    expect(metadata.description).toBe(
      "View @test1@llun.test's post on Acme Social"
    )
    expect(metadata.description).not.toContain('Followers-only content')
    expect(metadata.robots).toEqual({ index: false, follow: false })
    expect(metadata.alternates?.canonical).toBeUndefined()
  })

  it('does not leak direct status text in metadata description', async () => {
    const { getDatabase } = await import('@/lib/database')
    const { resolveStatusFromPath } = await import('./resolveStatusFromPath')
    vi.mocked(getDatabase).mockReturnValueOnce({} as never)
    vi.mocked(resolveStatusFromPath).mockResolvedValueOnce({
      pathActor: { username: 'test1', domain: 'llun.test' },
      status: {
        id: 'status-2',
        actor: { username: 'test1', domain: 'llun.test' },
        type: 'Note',
        text: '<p>Secret direct message content</p>',
        summary: '',
        to: ['https://llun.test/users/test2'],
        cc: []
      }
    } as never)

    const metadata = await generateMetadata({
      params: Promise.resolve({
        actor: '@test1@llun.test',
        status: 'status-2'
      })
    })

    expect(metadata.description).toBe(
      "View @test1@llun.test's post on Acme Social"
    )
    expect(metadata.description).not.toContain('Secret direct message content')
    expect(metadata.robots).toEqual({ index: false, follow: false })
    expect(metadata.alternates?.canonical).toBeUndefined()
  })

  it('refuses metadata for a status whose author does not match the path actor', async () => {
    const { getDatabase } = await import('@/lib/database')
    const { resolveStatusFromPath } = await import('./resolveStatusFromPath')
    vi.mocked(getDatabase).mockReturnValueOnce({} as never)
    vi.mocked(resolveStatusFromPath).mockResolvedValueOnce({
      pathActor: { username: 'test1', domain: 'llun.test' },
      status: {
        id: 'https://remote.example/users/alice/statuses/99',
        actorId: 'https://remote.example/users/alice',
        actor: { username: 'alice', domain: 'remote.example' },
        isLocalActor: false,
        type: 'Note',
        text: '<p>Foreign note</p>',
        summary: '',
        to: ['https://www.w3.org/ns/activitystreams#Public'],
        cc: []
      }
    } as never)

    await expect(
      generateMetadata({
        params: Promise.resolve({
          actor: '@test1@llun.test',
          status: '99'
        })
      })
    ).rejects.toThrow('NEXT_NOT_FOUND')
  })

  it('answers a stored non-public status under another actor path like an unstored one', async () => {
    // A 404 here would tell a stranger that a private status URI is stored and
    // who wrote it, so the mismatch must only 404 a publicly readable status.
    const { getDatabase } = await import('@/lib/database')
    const { resolveStatusFromPath } = await import('./resolveStatusFromPath')
    vi.mocked(getDatabase).mockReturnValueOnce({} as never)
    vi.mocked(resolveStatusFromPath).mockResolvedValueOnce({
      pathActor: { username: 'test1', domain: 'llun.test' },
      status: {
        id: 'https://llun.test/users/test2/statuses/secret',
        actorId: 'https://llun.test/users/test2',
        actor: { username: 'test2', domain: 'llun.test' },
        isLocalActor: true,
        type: 'Note',
        text: '<p>Secret followers-only post</p>',
        summary: '',
        to: ['https://llun.test/users/test2/followers'],
        cc: []
      }
    } as never)

    const metadata = await generateMetadata({
      params: Promise.resolve({
        actor: '@test1@llun.test',
        status: 'secret'
      })
    })

    expect(metadata.description).toBe(
      "View @test1@llun.test's post on Acme Social"
    )
    expect(metadata.description).not.toContain('Secret followers-only post')
    expect(metadata.robots).toEqual({ index: false, follow: false })
    expect(metadata.alternates?.canonical).toBeUndefined()
  })

  describe('fediverse:creator', () => {
    const author = (overrides: Record<string, unknown> = {}) => ({
      id: 'https://llun.test/users/test1',
      username: 'test1',
      domain: 'llun.test',
      account: { id: 'account-1', emailVerified: true },
      ...overrides
    })

    const resolveNote = async (
      overrides: Record<string, unknown>,
      authorRow: unknown
    ) => {
      const { getDatabase } = await import('@/lib/database')
      const { resolveStatusFromPath } = await import('./resolveStatusFromPath')
      const getActorFromId = vi.fn().mockResolvedValue(authorRow)
      vi.mocked(getDatabase).mockReturnValueOnce({
        getActorFromId,
        getActiveServerFilters: async () => []
      } as never)
      vi.mocked(resolveStatusFromPath).mockResolvedValueOnce({
        pathActor: { username: 'test1', domain: 'llun.test' },
        status: {
          id: 'https://llun.test/users/test1/statuses/status-1',
          actorId: 'https://llun.test/users/test1',
          url: 'https://llun.test/@test1/status-1',
          actor: {
            username: 'test1',
            domain: 'llun.test',
            followersUrl: 'https://llun.test/users/test1/followers'
          },
          isLocalActor: true,
          type: 'Note',
          text: '<p>Hello</p>',
          summary: '',
          to: ['https://www.w3.org/ns/activitystreams#Public'],
          cc: [],
          ...overrides
        }
      } as never)
      return generateMetadata({
        params: Promise.resolve({
          actor: '@test1@llun.test',
          status: 'status-1'
        })
      })
    }

    it('credits the local author of a public post', async () => {
      const metadata = await resolveNote({}, author())
      expect(metadata.other).toEqual({
        'fediverse:creator': '@test1@llun.test'
      })
    })

    it('credits the local author of an unlisted post', async () => {
      const metadata = await resolveNote(
        {
          to: ['https://llun.test/users/test1/followers'],
          cc: ['https://www.w3.org/ns/activitystreams#Public']
        },
        author()
      )
      expect(metadata.other).toEqual({
        'fediverse:creator': '@test1@llun.test'
      })
      expect(metadata.robots).toEqual({ index: false, follow: false })
    })

    it.each([
      {
        audience: 'public',
        to: ['https://www.w3.org/ns/activitystreams#Public'],
        cc: []
      },
      {
        audience: 'unlisted',
        to: ['https://llun.test/users/test1/followers'],
        cc: ['https://www.w3.org/ns/activitystreams#Public']
      }
    ])(
      "credits the local author on another server's $audience boost",
      async ({ to, cc }) => {
        const metadata = await resolveNote(
          {
            type: 'Announce',
            isLocalActor: false,
            to,
            cc,
            originalStatus: {
              id: 'https://llun.test/users/test1/statuses/original',
              actorId: 'https://llun.test/users/test1',
              url: 'https://llun.test/@test1/original',
              actor: { username: 'test1', domain: 'llun.test' },
              isLocalActor: true,
              type: 'Note',
              text: '<p>Original</p>',
              summary: '',
              to: ['https://www.w3.org/ns/activitystreams#Public'],
              cc: []
            }
          },
          author()
        )
        expect(metadata.other).toEqual({
          'fediverse:creator': '@test1@llun.test'
        })
      }
    )

    it.each([
      {
        description: 'a followers-only post',
        overrides: { to: ['https://llun.test/users/test1/followers'] },
        authorRow: author()
      },
      {
        description: 'a remote post',
        overrides: { isLocalActor: false },
        authorRow: author()
      },
      {
        description: 'a suspended author',
        overrides: {},
        authorRow: author({ suspendedAt: 1 })
      }
    ])('has no credit for $description', async ({ overrides, authorRow }) => {
      const metadata = await resolveNote(overrides, authorRow)
      expect(metadata.other).toBeUndefined()
    })
  })

  it('does not throw when the actor route has malformed URI escapes', async () => {
    const metadata = await generateMetadata({
      params: Promise.resolve({
        actor: '%E0%A4%A',
        status: 'status-id'
      })
    })

    expect(metadata.title).toBe('%E0%A4%A post')
    expect(metadata.description).toBe("View %E0%A4%A's post on Acme Social")
    // Malformed escapes fall back to the raw segment, re-encoded.
    const pageUrl = 'https://llun.test/%25E0%25A4%25A/status-id'
    expect(metadata.alternates?.canonical).toBe(pageUrl)
    expect(metadata.alternates?.types).toEqual({
      'application/json+oembed': `https://llun.test/api/oembed?url=${encodeURIComponent(pageUrl)}`
    })
  })
})
