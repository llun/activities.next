import { NextRequest } from 'next/server'

import { resolveDomainIdentity } from '@/lib/services/domains/domainIdentity'
import { Status, StatusType } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

import { GET } from './route'

const TEST_ACTOR = {
  id: 'https://llun.test/users/test1',
  username: 'test1',
  domain: 'llun.test',
  name: 'Test One',
  followersUrl: 'https://llun.test/users/test1/followers'
}

const STATUS_ID = 'https://llun.test/users/test1/statuses/status-1'

const buildNote = (overrides: Record<string, unknown> = {}) =>
  ({
    id: STATUS_ID,
    url: 'https://llun.test/@test1/status-1',
    type: StatusType.enum.Note,
    actorId: TEST_ACTOR.id,
    actor: TEST_ACTOR,
    text: '<p>Hello &amp; welcome</p>',
    to: [ACTIVITY_STREAM_PUBLIC],
    cc: [],
    createdAt: 1700000000000,
    ...overrides
  }) as unknown as Status

const buildLocalAuthor = (overrides: Record<string, unknown> = {}) => ({
  ...TEST_ACTOR,
  privateKey: 'local-private-key',
  account: { id: 'account-1', emailVerified: true },
  ...overrides
})

const mockDatabase = {
  getActorFromUsername: vi.fn(),
  getActorFromId: vi.fn(),
  getStatus: vi.fn(),
  getStatusFromUrlHash: vi.fn()
}

vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

vi.mock('@/lib/config', () => ({
  getConfig: vi.fn().mockReturnValue({
    host: 'llun.test',
    trustedHosts: ['alias.llun.test'],
    secretPhase: 'test-secret',
    allowEmails: []
  }),
  getBaseURL: vi.fn().mockReturnValue('https://llun.test'),
  buildBaseURL: (host: string) => `https://${host}`
}))

vi.mock('@/lib/services/domains/domainIdentity', () => ({
  resolveDomainIdentity: vi.fn()
}))

const params = { params: Promise.resolve({}) }

const request = (query: Record<string, string>) =>
  new NextRequest(
    `https://llun.test/api/oembed?${new URLSearchParams(query).toString()}`
  )

describe('GET /api/oembed', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(resolveDomainIdentity).mockResolvedValue({
      domain: 'llun.test',
      isPaid: false
    } as Awaited<ReturnType<typeof resolveDomainIdentity>>)
    mockDatabase.getActorFromUsername.mockResolvedValue({
      id: TEST_ACTOR.id,
      privateKey: 'local-private-key'
    })
    mockDatabase.getStatusFromUrlHash.mockResolvedValue(null)
    mockDatabase.getActorFromId.mockResolvedValue(buildLocalAuthor())
    mockDatabase.getStatus.mockImplementation(async ({ statusId }) =>
      statusId === STATUS_ID ? buildNote() : null
    )
  })

  it.each([
    {
      description: 'the canonical @user@domain page URL',
      url: 'https://llun.test/@test1@llun.test/status-1'
    },
    {
      description: 'the percent-encoded discovery-link form',
      url: 'https://llun.test/%40test1%40llun.test/status-1'
    },
    {
      description: 'the short /@user form qualified by the URL host',
      url: 'https://llun.test/@test1/status-1'
    },
    {
      description: 'a trusted alias host',
      url: 'https://alias.llun.test/@test1@llun.test/status-1'
    }
  ])('returns a rich oEmbed document for $description', async ({ url }) => {
    const response = await GET(request({ url }), params)

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toMatchObject({
      type: 'rich',
      version: '1.0',
      title: 'New status by Test One',
      author_name: 'Test One',
      author_url: 'https://llun.test/@test1',
      provider_name: 'llun.test',
      provider_url: 'https://llun.test',
      cache_age: 86400,
      width: 400,
      height: null
    })
    expect(body.html).toContain('<blockquote class="activities-next-embed">')
    expect(body.html).toContain('Hello &amp; welcome')
    expect(body.html).toContain(url)
  })

  it('names the paid domain it is asked on, not the server', async () => {
    vi.mocked(resolveDomainIdentity).mockResolvedValue({
      domain: 'paid.example',
      isPaid: true
    } as Awaited<ReturnType<typeof resolveDomainIdentity>>)

    const response = await GET(
      request({ url: 'https://llun.test/@test1@llun.test/status-1' }),
      params
    )

    await expect(response.json()).resolves.toMatchObject({
      provider_name: 'paid.example',
      provider_url: 'https://paid.example'
    })
  })

  it('echoes maxwidth and maxheight', async () => {
    const response = await GET(
      request({
        url: 'https://llun.test/@test1@llun.test/status-1',
        maxwidth: '550',
        maxheight: '300'
      }),
      params
    )

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      width: 550,
      height: 300
    })
  })

  it('returns 404 when the status author does not match the path actor', async () => {
    mockDatabase.getStatus.mockResolvedValue(
      buildNote({
        actorId: 'https://llun.test/users/other',
        actor: {
          ...TEST_ACTOR,
          id: 'https://llun.test/users/other',
          username: 'other'
        }
      })
    )

    const response = await GET(
      request({ url: 'https://llun.test/@test1@llun.test/status-1' }),
      params
    )

    expect(response.status).toBe(404)
  })

  it('returns 404 for a status that is not publicly readable', async () => {
    mockDatabase.getStatus.mockResolvedValue(
      buildNote({ to: [TEST_ACTOR.followersUrl], cc: [] })
    )

    const response = await GET(
      request({ url: 'https://llun.test/@test1@llun.test/status-1' }),
      params
    )

    expect(response.status).toBe(404)
  })

  it.each([
    {
      description: 'a foreign host',
      url: 'https://mastodon.social/@test1/status-1'
    },
    {
      description: 'a non-status path',
      url: 'https://llun.test/settings'
    },
    {
      description: 'an unknown status',
      url: 'https://llun.test/@test1@llun.test/missing'
    },
    {
      description: 'an unparseable url',
      url: 'not a url'
    }
  ])('returns 404 for $description', async ({ url }) => {
    const response = await GET(request({ url }), params)

    expect(response.status).toBe(404)
  })

  it('returns the embed card snippet for a post hosted here', async () => {
    mockDatabase.getStatus.mockResolvedValue(buildNote({ isLocalActor: true }))

    const response = await GET(
      request({ url: 'https://llun.test/@test1@llun.test/status-1' }),
      params
    )

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toMatchObject({ type: 'rich', width: 400, height: 320 })
    expect(body.html).toMatch(
      /^<blockquote class="activities-embed" data-embed-url="https:\/\/llun\.test\/embed\/@test1\/[a-f0-9]{64}"><a href="https:\/\/llun\.test\/@test1\/[a-f0-9]{64}">Post by Test One<\/a><\/blockquote><script src="https:\/\/llun\.test\/embed\.js" async><\/script>$/
    )
  })

  it('keeps the card height within maxheight', async () => {
    mockDatabase.getStatus.mockResolvedValue(buildNote({ isLocalActor: true }))

    const response = await GET(
      request({
        url: 'https://llun.test/@test1@llun.test/status-1',
        maxheight: '200'
      }),
      params
    )

    await expect(response.json()).resolves.toMatchObject({ height: 200 })
  })

  it.each([
    { description: 'suspended', overrides: { suspendedAt: 1 } },
    {
      description: 'disabled',
      overrides: { account: { id: 'account-1', disabledAt: 1 } }
    },
    {
      description: 'unconfirmed',
      overrides: {
        account: { id: 'account-1', verificationCode: 'code' }
      }
    },
    { description: 'deleting', overrides: { deletionStatus: 'deleting' } },
    {
      description: 'moved',
      overrides: { movedTo: 'https://other.test/users/test1' }
    }
  ])(
    'returns 404 for a post hosted here whose author is $description',
    async ({ overrides }) => {
      mockDatabase.getStatus.mockResolvedValue(
        buildNote({ isLocalActor: true })
      )
      mockDatabase.getActorFromId.mockResolvedValue(buildLocalAuthor(overrides))

      const response = await GET(
        request({ url: 'https://llun.test/@test1@llun.test/status-1' }),
        params
      )

      expect(response.status).toBe(404)
    }
  )

  it('returns 400 when the url parameter is missing', async () => {
    const response = await GET(request({}), params)

    expect(response.status).toBe(400)
  })
})
