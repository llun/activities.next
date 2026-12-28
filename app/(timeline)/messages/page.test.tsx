import { ensureServedDomainsFresh } from '@/lib/services/domains/servedDomainSnapshot'
import type { DirectConversation } from '@/lib/types/database/operations'
import { type Status, StatusType } from '@/lib/types/domain/status'
import type { Account as MastodonAccount } from '@/lib/types/mastodon/account'

import Page from './page'

const mockGetConfig = vi.fn()
const mockGetDatabase = vi.fn()
const mockGetServerAuthSession = vi.fn()
const mockGetActorFromSession = vi.fn()

vi.mock('@/lib/config', () => ({
  getConfig: () => mockGetConfig()
}))

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: 'second.example' })
}))

vi.mock('@/lib/services/domains/servedDomainSnapshot', async (original) => ({
  ...(await original<
    typeof import('@/lib/services/domains/servedDomainSnapshot')
  >()),
  ensureServedDomainsFresh: vi.fn()
}))

vi.mock('@/lib/database', () => ({
  getDatabase: () => mockGetDatabase()
}))

vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockGetServerAuthSession()
}))

vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: (...args: unknown[]) => mockGetActorFromSession(...args)
}))

vi.mock('./MessagesPage', () => ({
  MessagesPage: () => null
}))

const currentTime = new Date('2026-05-17T12:00:00.000Z').getTime()
const currentActor = {
  id: 'https://example.com/users/me',
  username: 'me',
  domain: 'example.com',
  name: 'Me',
  followersUrl: 'https://example.com/users/me/followers',
  inboxUrl: 'https://example.com/users/me/inbox',
  sharedInboxUrl: 'https://example.com/inbox',
  followingCount: 0,
  followersCount: 0,
  statusCount: 0,
  lastStatusAt: null,
  createdAt: currentTime,
  updatedAt: currentTime,
  publicKey: 'public-key'
}

const account = (name: string): MastodonAccount =>
  ({
    id: `https://example.com/users/${name}`,
    username: name,
    acct: `${name}@example.com`,
    url: `https://example.com/users/${name}`,
    display_name: name,
    avatar: '',
    avatar_static: '',
    header: '',
    header_static: ''
  }) as MastodonAccount

const status = (id: string): Status => ({
  id,
  actorId: currentActor.id,
  actor: currentActor,
  to: [],
  cc: [],
  edits: [],
  isLocalActor: true,
  createdAt: currentTime,
  updatedAt: currentTime,
  type: StatusType.enum.Note,
  url: `https://example.com/statuses/${id}`,
  text: id,
  summary: null,
  reply: '',
  replies: [],
  actorAnnounceStatusId: null,
  isActorLiked: false,
  isActorBookmarked: false,
  totalLikes: 0,
  totalShares: 0,
  attachments: [],
  tags: []
})

const conversation = (
  id: string,
  participantActorIds: string[]
): DirectConversation => ({
  id,
  actorId: currentActor.id,
  conversationId: `conversation-${id}`,
  rootStatusId: `root-${id}`,
  participantActorIds,
  lastStatusId: `last-${id}`,
  lastStatus: status(`last-${id}`),
  lastStatusCreatedAt: currentTime,
  unread: false,
  readAt: currentTime,
  hiddenAt: null,
  createdAt: currentTime,
  updatedAt: currentTime
})

describe('messages page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Known only once the list of served domains is read again.
    mockGetConfig.mockReturnValue({ host: 'example.com', trustedHosts: [] })
    vi.mocked(ensureServedDomainsFresh).mockImplementation(async () => {
      mockGetConfig.mockReturnValue({
        host: 'example.com',
        trustedHosts: ['second.example']
      })
    })
    mockGetServerAuthSession.mockResolvedValue({ user: { id: 'account-1' } })
    mockGetActorFromSession.mockResolvedValue(currentActor)
  })

  it('hydrates participant accounts in bulk', async () => {
    const conversations = [
      conversation('first', [
        currentActor.id,
        'https://example.com/users/ada',
        'https://example.com/users/bea'
      ]),
      conversation('second', [currentActor.id, 'https://example.com/users/ada'])
    ]
    const accounts = [account('ada'), account('bea')]
    const database = {
      getActorSettings: vi.fn().mockResolvedValue({ postLineLimit: 10 }),
      getDirectConversations: vi.fn().mockResolvedValue(conversations),
      getDirectConversationStatuses: vi.fn().mockResolvedValue([]),
      getMastodonActorsFromIds: vi.fn().mockResolvedValue(accounts),
      getMastodonActorFromId: vi.fn().mockResolvedValue(null)
    }
    mockGetDatabase.mockReturnValue(database)

    const element = await Page()

    expect(database.getDirectConversations).toHaveBeenCalledWith({
      actorId: currentActor.id,
      limit: 21
    })
    expect(database.getMastodonActorsFromIds).toHaveBeenCalledTimes(1)
    expect(database.getMastodonActorsFromIds).toHaveBeenCalledWith({
      ids: ['https://example.com/users/ada', 'https://example.com/users/bea'],
      signedIn: true
    })
    expect(database.getMastodonActorFromId).not.toHaveBeenCalled()
    expect(element).toMatchObject({
      props: {
        host: 'example.com',
        visitedHost: 'second.example',
        conversations: [{ accounts }, { accounts: [accounts[0]] }]
      }
    })
  })

  it('sets the initial older-status cursor only when an extra status row exists', async () => {
    const conversations = [
      conversation('first', [currentActor.id, 'https://example.com/users/ada'])
    ]
    const initialStatusPage = Array.from({ length: 41 }, (_, index) =>
      status(`status-${index}`)
    )
    const database = {
      getActorSettings: vi.fn().mockResolvedValue({ postLineLimit: 10 }),
      getDirectConversations: vi.fn().mockResolvedValue(conversations),
      getDirectConversationStatuses: vi
        .fn()
        .mockResolvedValue(initialStatusPage),
      getMastodonActorsFromIds: vi.fn().mockResolvedValue([account('ada')]),
      getMastodonActorFromId: vi.fn().mockResolvedValue(null)
    }
    mockGetDatabase.mockReturnValue(database)

    const element = await Page()

    expect(database.getDirectConversationStatuses).toHaveBeenCalledWith({
      actorId: currentActor.id,
      conversationId: 'first',
      limit: 41
    })
    expect(element).toMatchObject({
      props: {
        initialStatuses: initialStatusPage.slice(0, 40),
        initialNextMaxStatusId: 'status-39'
      }
    })

    database.getDirectConversationStatuses.mockResolvedValueOnce(
      initialStatusPage.slice(0, 40)
    )

    const exactLimitElement = await Page()

    expect(exactLimitElement).toMatchObject({
      props: {
        initialStatuses: initialStatusPage.slice(0, 40),
        initialNextMaxStatusId: null
      }
    })
  })
})
