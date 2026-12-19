import { Database } from '@/lib/database/types'
import { evaluateNotificationPolicy } from '@/lib/services/notifications/evaluateNotificationPolicy'
import {
  DEFAULT_NOTIFICATION_POLICY,
  NotificationPolicy
} from '@/lib/types/database/operations'

const RECIPIENT = 'https://llun.test/users/me'
const SOURCE = 'https://other.test/users/stranger'
const BLUESKY_SOURCE =
  'https://bsky.app/profile/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
const NOW = 1_700_000_000_000

type MockDb = {
  getNotificationPolicy: jest.Mock
  getActorSettings: jest.Mock
  isCurrentActorFollowing: jest.Mock
  getBlueskyFollow: jest.Mock
  getActorFromId: jest.Mock
  getStatus: jest.Mock
}

const createDatabase = (
  policy: Partial<NotificationPolicy>,
  overrides: Partial<MockDb> = {}
): { database: Database; mock: MockDb } => {
  const mock: MockDb = {
    getNotificationPolicy: vi
      .fn()
      .mockResolvedValue({ ...DEFAULT_NOTIFICATION_POLICY, ...policy }),
    // Default: no accepted senders list.
    getActorSettings: vi.fn().mockResolvedValue(undefined),
    // Default: neither side follows the other.
    isCurrentActorFollowing: vi.fn().mockResolvedValue(false),
    getBlueskyFollow: vi.fn().mockResolvedValue(null),
    getActorFromId: vi.fn().mockResolvedValue({ createdAt: 0 }),
    getStatus: vi.fn().mockResolvedValue(null),
    ...overrides
  }
  return { database: mock as unknown as Database, mock }
}

describe('evaluateNotificationPolicy', () => {
  it('accepts notifications from yourself without consulting the policy', async () => {
    const { database, mock } = createDatabase({ for_not_following: 'drop' })
    const verdict = await evaluateNotificationPolicy(database, {
      actorId: RECIPIENT,
      type: 'like',
      sourceActorId: RECIPIENT,
      currentTime: NOW
    })
    expect(verdict).toBe('accept')
    expect(mock.getNotificationPolicy).not.toHaveBeenCalled()
  })

  it.each(['status', 'poll', 'admin_report'] as const)(
    'accepts %s whatever the policy, as Mastodon does',
    async (type) => {
      const { database, mock } = createDatabase({
        for_not_following: 'drop',
        for_not_followers: 'drop',
        for_new_accounts: 'drop'
      })
      const verdict = await evaluateNotificationPolicy(database, {
        actorId: RECIPIENT,
        type,
        sourceActorId: SOURCE,
        currentTime: NOW
      })
      expect(verdict).toBe('accept')
      expect(mock.getNotificationPolicy).not.toHaveBeenCalled()
    }
  )

  it('still filters an update from a stranger', async () => {
    const { database } = createDatabase({ for_not_following: 'filter' })
    const verdict = await evaluateNotificationPolicy(database, {
      actorId: RECIPIENT,
      type: 'update',
      sourceActorId: SOURCE,
      currentTime: NOW
    })
    expect(verdict).toBe('filter')
  })

  it('short-circuits to accept when every dimension is accept', async () => {
    const { database, mock } = createDatabase({})
    const verdict = await evaluateNotificationPolicy(database, {
      actorId: RECIPIENT,
      type: 'like',
      sourceActorId: SOURCE,
      currentTime: NOW
    })
    expect(verdict).toBe('accept')
    expect(mock.isCurrentActorFollowing).not.toHaveBeenCalled()
  })

  it('filters when recipient does not follow a for_not_following=filter source', async () => {
    const { database } = createDatabase({ for_not_following: 'filter' })
    const verdict = await evaluateNotificationPolicy(database, {
      actorId: RECIPIENT,
      type: 'like',
      sourceActorId: SOURCE,
      currentTime: NOW
    })
    expect(verdict).toBe('filter')
  })

  it('accepts when recipient already follows the source', async () => {
    const { database } = createDatabase(
      { for_not_following: 'drop' },
      {
        isCurrentActorFollowing: vi
          .fn()
          .mockImplementation(({ currentActorId }) =>
            Promise.resolve(currentActorId === RECIPIENT)
          )
      }
    )
    const verdict = await evaluateNotificationPolicy(database, {
      actorId: RECIPIENT,
      type: 'like',
      sourceActorId: SOURCE,
      currentTime: NOW
    })
    expect(verdict).toBe('accept')
  })

  it('returns the most restrictive verdict across matching dimensions', async () => {
    const { database } = createDatabase({
      for_not_following: 'filter',
      for_not_followers: 'drop'
    })
    const verdict = await evaluateNotificationPolicy(database, {
      actorId: RECIPIENT,
      type: 'like',
      sourceActorId: SOURCE,
      currentTime: NOW
    })
    expect(verdict).toBe('drop')
  })

  it('filters new accounts younger than 30 days', async () => {
    const tenDaysAgo = NOW - 10 * 24 * 60 * 60 * 1000
    const { database } = createDatabase(
      { for_new_accounts: 'filter' },
      { getActorFromId: vi.fn().mockResolvedValue({ createdAt: tenDaysAgo }) }
    )
    const verdict = await evaluateNotificationPolicy(database, {
      actorId: RECIPIENT,
      type: 'follow',
      sourceActorId: SOURCE,
      currentTime: NOW
    })
    expect(verdict).toBe('filter')
  })

  it('accepts accounts older than 30 days under for_new_accounts', async () => {
    const longAgo = NOW - 90 * 24 * 60 * 60 * 1000
    const { database } = createDatabase(
      { for_new_accounts: 'filter' },
      { getActorFromId: vi.fn().mockResolvedValue({ createdAt: longAgo }) }
    )
    const verdict = await evaluateNotificationPolicy(database, {
      actorId: RECIPIENT,
      type: 'follow',
      sourceActorId: SOURCE,
      currentTime: NOW
    })
    expect(verdict).toBe('accept')
  })

  it('filters direct mentions under for_private_mentions', async () => {
    const { database } = createDatabase(
      { for_private_mentions: 'filter' },
      {
        getStatus: vi.fn().mockResolvedValue({ to: [RECIPIENT], cc: [] })
      }
    )
    const verdict = await evaluateNotificationPolicy(database, {
      actorId: RECIPIENT,
      type: 'mention',
      sourceActorId: SOURCE,
      statusId: 'https://other.test/statuses/1',
      currentTime: NOW
    })
    expect(verdict).toBe('filter')
  })

  it('does not apply for_private_mentions to public mentions', async () => {
    const { database } = createDatabase(
      { for_private_mentions: 'drop' },
      {
        getStatus: vi.fn().mockResolvedValue({
          to: ['https://www.w3.org/ns/activitystreams#Public'],
          cc: []
        })
      }
    )
    const verdict = await evaluateNotificationPolicy(database, {
      actorId: RECIPIENT,
      type: 'mention',
      sourceActorId: SOURCE,
      statusId: 'https://other.test/statuses/1',
      currentTime: NOW
    })
    expect(verdict).toBe('accept')
  })

  it('never enforces for_limited_accounts (no-op)', async () => {
    const { database } = createDatabase({ for_limited_accounts: 'drop' })
    const verdict = await evaluateNotificationPolicy(database, {
      actorId: RECIPIENT,
      type: 'like',
      sourceActorId: SOURCE,
      currentTime: NOW
    })
    expect(verdict).toBe('accept')
  })

  describe('Bluesky source actors', () => {
    it('checks bluesky_follows for for_not_following and accepts when followed on Bluesky', async () => {
      const { database, mock } = createDatabase(
        { for_not_following: 'drop' },
        {
          getBlueskyFollow: vi.fn().mockResolvedValue({
            actorId: RECIPIENT,
            targetActorId: BLUESKY_SOURCE,
            uri: 'at://did:plc:me/app.bsky.graph.follow/1',
            createdAt: NOW
          })
        }
      )

      const verdict = await evaluateNotificationPolicy(database, {
        actorId: RECIPIENT,
        type: 'like',
        sourceActorId: BLUESKY_SOURCE,
        currentTime: NOW
      })

      expect(verdict).toBe('accept')
      expect(mock.getBlueskyFollow).toHaveBeenCalledWith({
        actorId: RECIPIENT,
        targetActorId: BLUESKY_SOURCE
      })
      expect(mock.isCurrentActorFollowing).not.toHaveBeenCalled()
    })

    it('applies for_not_following when not followed on Bluesky', async () => {
      const { database, mock } = createDatabase({ for_not_following: 'filter' })

      const verdict = await evaluateNotificationPolicy(database, {
        actorId: RECIPIENT,
        type: 'like',
        sourceActorId: BLUESKY_SOURCE,
        currentTime: NOW
      })

      expect(verdict).toBe('filter')
      expect(mock.getBlueskyFollow).toHaveBeenCalledWith({
        actorId: RECIPIENT,
        targetActorId: BLUESKY_SOURCE
      })
      expect(mock.isCurrentActorFollowing).not.toHaveBeenCalled()
    })

    it('treats Bluesky sources as passing for_not_followers', async () => {
      const { database, mock } = createDatabase({ for_not_followers: 'drop' })

      const verdict = await evaluateNotificationPolicy(database, {
        actorId: RECIPIENT,
        type: 'like',
        sourceActorId: BLUESKY_SOURCE,
        currentTime: NOW
      })

      expect(verdict).toBe('accept')
      expect(mock.isCurrentActorFollowing).not.toHaveBeenCalled()
      expect(mock.getBlueskyFollow).not.toHaveBeenCalled()
    })

    it('does not let for_not_followers override for_not_following for a Bluesky source', async () => {
      const { database } = createDatabase({
        for_not_following: 'filter',
        for_not_followers: 'drop'
      })

      const verdict = await evaluateNotificationPolicy(database, {
        actorId: RECIPIENT,
        type: 'like',
        sourceActorId: BLUESKY_SOURCE,
        currentTime: NOW
      })

      expect(verdict).toBe('filter')
    })

    it('skips the for_new_accounts age check for Bluesky sources', async () => {
      const { database, mock } = createDatabase(
        { for_new_accounts: 'drop' },
        {
          getActorFromId: vi.fn().mockResolvedValue({ createdAt: NOW - 1_000 })
        }
      )

      const verdict = await evaluateNotificationPolicy(database, {
        actorId: RECIPIENT,
        type: 'follow',
        sourceActorId: BLUESKY_SOURCE,
        currentTime: NOW
      })

      expect(verdict).toBe('accept')
      expect(mock.getActorFromId).not.toHaveBeenCalled()
    })
  })
})
