import type { Database } from '@/lib/database/types'
import type { Status } from '@/lib/types/domain/status'
import { StatusType } from '@/lib/types/domain/statusHelpers'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

import { loadStatusEmbed, parseEmbedActorParam } from './statusEmbed'

vi.mock('@/lib/config', () => ({
  getConfig: vi.fn().mockReturnValue({
    host: 'llun.test',
    trustedHosts: [],
    secretPhase: 'test-secret',
    allowEmails: []
  }),
  getBaseURL: vi.fn().mockReturnValue('https://llun.test')
}))

const PUBLIC_ID = '0191eb7e-8c54-7243-b921-94efd7d5d345'
const ACTOR_ID = 'https://llun.test/users/test1'
const STATUS_ID = `${ACTOR_ID}/statuses/${PUBLIC_ID}`

const TEST_ACTOR = {
  id: ACTOR_ID,
  username: 'test1',
  domain: 'llun.test',
  name: 'Test One',
  followersUrl: `${ACTOR_ID}/followers`
}

const buildNote = (overrides: Record<string, unknown> = {}) =>
  ({
    id: STATUS_ID,
    publicId: PUBLIC_ID,
    url: `https://llun.test/@test1/${PUBLIC_ID}`,
    type: StatusType.enum.Note,
    actorId: ACTOR_ID,
    actor: TEST_ACTOR,
    isLocalActor: true,
    text: '<p>Morning run</p>',
    summary: null,
    to: [ACTIVITY_STREAM_PUBLIC],
    cc: [],
    attachments: [],
    tags: [],
    totalLikes: 7,
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    ...overrides
  }) as unknown as Status

const buildAuthor = (overrides: Record<string, unknown> = {}) => ({
  id: ACTOR_ID,
  username: 'test1',
  domain: 'llun.test',
  name: 'Test One',
  followersUrl: `${ACTOR_ID}/followers`,
  inboxUrl: `${ACTOR_ID}/inbox`,
  sharedInboxUrl: 'https://llun.test/inbox',
  followingCount: 0,
  followersCount: 0,
  statusCount: 1,
  lastStatusAt: null,
  createdAt: 1700000000000,
  privateKey: 'local-private-key',
  account: { id: 'account-1', email: 'test1@llun.test', emailVerified: true },
  ...overrides
})

const mockDatabase = {
  getActorFromId: vi.fn(),
  getStatusFromPublicId: vi.fn(),
  getStatusFromUrlHash: vi.fn(),
  getStatusRepliesCount: vi.fn(),
  getStatusReblogsCount: vi.fn()
}

const load = (
  overrides: Partial<{ actorParam: string; statusParam: string }> = {}
) =>
  loadStatusEmbed({
    database: mockDatabase as unknown as Database,
    actorParam: '@test1',
    statusParam: PUBLIC_ID,
    ...overrides
  })

describe('parseEmbedActorParam', () => {
  it('reads a bare @user without a domain', () => {
    expect(parseEmbedActorParam('@test1')).toEqual({
      username: 'test1',
      domain: null
    })
    expect(parseEmbedActorParam('%40test1')).toEqual({
      username: 'test1',
      domain: null
    })
  })

  it('reads a full @user@domain handle', () => {
    expect(parseEmbedActorParam('@test1@other.test')).toEqual({
      username: 'test1',
      domain: 'other.test'
    })
  })

  it.each(['test1', '@a@b@c', '', '@', '@test1@', 'x@test1'])(
    'refuses %j',
    (param) => {
      expect(parseEmbedActorParam(param)).toBeNull()
    }
  )
})

describe('loadStatusEmbed', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockDatabase.getActorFromId.mockResolvedValue(buildAuthor())
    mockDatabase.getStatusFromPublicId.mockResolvedValue(buildNote())
    mockDatabase.getStatusFromUrlHash.mockResolvedValue(null)
    mockDatabase.getStatusRepliesCount.mockResolvedValue(3)
    mockDatabase.getStatusReblogsCount.mockResolvedValue(5)
  })

  it('loads a public local post with its links and live counts', async () => {
    const embed = await load()

    expect(embed).not.toBeNull()
    expect(embed?.links).toEqual({
      statusUrl: `https://llun.test/@test1/${PUBLIC_ID}`,
      embedUrl: `https://llun.test/embed/@test1/${PUBLIC_ID}`,
      scriptUrl: 'https://llun.test/embed.js',
      authorName: 'Test One'
    })
    expect(embed?.counts).toEqual({ replies: 3, reposts: 5, likes: 7 })
    expect(embed?.author).toMatchObject({ username: 'test1', name: 'Test One' })
    expect(mockDatabase.getStatusRepliesCount).toHaveBeenCalledWith({
      statusId: STATUS_ID
    })
  })

  it('loads an unlisted post', async () => {
    mockDatabase.getStatusFromPublicId.mockResolvedValue(
      buildNote({ to: [`${ACTOR_ID}/followers`], cc: [ACTIVITY_STREAM_PUBLIC] })
    )
    expect(await load()).not.toBeNull()
  })

  it('loads the post under a full @user@domain path', async () => {
    expect(await load({ actorParam: '@test1@llun.test' })).not.toBeNull()
  })

  it.each([
    {
      description: 'a followers-only post',
      status: { to: [`${ACTOR_ID}/followers`], cc: [] }
    },
    {
      description: 'a direct post',
      status: { to: ['https://llun.test/users/someone'], cc: [] }
    },
    {
      description: 'a remote post',
      status: { isLocalActor: false }
    },
    {
      description: 'a repost',
      status: {
        type: StatusType.enum.Announce,
        originalStatus: buildNote()
      }
    }
  ])('is null for $description', async ({ status }) => {
    mockDatabase.getStatusFromPublicId.mockResolvedValue(buildNote(status))
    expect(await load()).toBeNull()
  })

  it('is null for a deleted or unknown post', async () => {
    mockDatabase.getStatusFromPublicId.mockResolvedValue(null)
    expect(await load()).toBeNull()
  })

  it.each([
    { description: 'suspended', author: { suspendedAt: 1700000000000 } },
    {
      description: 'disabled',
      author: {
        account: { id: 'account-1', disabledAt: 1700000000000 }
      }
    },
    {
      description: 'unconfirmed',
      author: {
        account: {
          id: 'account-1',
          verificationCode: 'code',
          emailVerified: false
        }
      }
    },
    { description: 'deleting', author: { deletionStatus: 'scheduled' } },
    {
      description: 'moved',
      author: { movedTo: 'https://other.test/users/test1' }
    }
  ])('is null when the author is $description', async ({ author }) => {
    mockDatabase.getActorFromId.mockResolvedValue(buildAuthor(author))
    expect(await load()).toBeNull()
  })

  it('is null when the author is gone', async () => {
    mockDatabase.getActorFromId.mockResolvedValue(null)
    expect(await load()).toBeNull()
  })

  it.each([
    { description: 'another user', actorParam: '@other' },
    { description: 'another domain', actorParam: '@test1@other.test' }
  ])('is null when the path names $description', async ({ actorParam }) => {
    expect(await load({ actorParam })).toBeNull()
  })

  it('matches the path handle case-insensitively', async () => {
    expect(await load({ actorParam: '@TEST1@LLUN.test' })).not.toBeNull()
  })

  it('never reads the request host: a bare @user is checked against the author', async () => {
    // Nothing but the path reaches the loader, so a spoofed X-Forwarded-Host
    // cannot change the answer for a path.
    expect(await load({ actorParam: '@test1' })).not.toBeNull()
    expect(mockDatabase.getStatusFromPublicId).toHaveBeenCalledWith({
      publicId: PUBLIC_ID
    })
  })

  it('finds a post without a publicId by its url hash', async () => {
    const hash = 'A'.repeat(64)
    mockDatabase.getStatusFromUrlHash.mockResolvedValue(
      buildNote({ publicId: null })
    )

    expect(await load({ statusParam: hash })).not.toBeNull()
    expect(mockDatabase.getStatusFromUrlHash).toHaveBeenCalledWith({
      urlHash: 'a'.repeat(64)
    })
  })

  it('is null for a segment that is neither a publicId nor a url hash', async () => {
    expect(await load({ statusParam: 'status-1' })).toBeNull()
    expect(mockDatabase.getStatusFromPublicId).not.toHaveBeenCalled()
    expect(mockDatabase.getStatusFromUrlHash).not.toHaveBeenCalled()
  })

  it('is null for a Bluesky-only post, even by a hosted account', async () => {
    // A public post isStatusPubliclyReadable refuses only for its network.
    mockDatabase.getStatusFromPublicId.mockResolvedValue(
      buildNote({ network: 'bluesky' })
    )
    expect(await load()).toBeNull()
  })

  it('is null for an actor segment without @', async () => {
    expect(await load({ actorParam: 'test1' })).toBeNull()
    expect(mockDatabase.getStatusFromPublicId).not.toHaveBeenCalled()
  })
})
