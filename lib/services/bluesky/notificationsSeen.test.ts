import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import {
  type BlueskyAgent,
  getBlueskyAgent
} from '@/lib/services/bluesky/agent'
import { markBlueskyNotificationsSeen } from '@/lib/services/bluesky/notificationsSeen'
import { blueskyActorId, blueskyPostId } from '@/lib/services/bluesky/records'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { NotificationType } from '@/lib/types/database/operations'
import type { Actor } from '@/lib/types/domain/actor'
import { logger } from '@/lib/utils/logger'

vi.mock('@/lib/services/bluesky/agent', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/services/bluesky/agent')>()),
  getBlueskyAgent: vi.fn()
}))

const did = (name: string) => `did:plc:${name.padEnd(24, 'a')}`
const USER_DID = did('reader')
const LINKED_AT = Date.parse('2026-01-01T00:00:00.000Z')

const profileView = (name: string) => ({
  did: did(name),
  handle: `${name}.bsky.social`,
  displayName: name.toUpperCase()
})

describe('markBlueskyNotificationsSeen', () => {
  const testDb = createTestDatabase()
  // A post whose stored status is not the id its uri would give (a copy).
  const recordStatusIds = new Map<string, string>()
  const { database } = testDb
  let actor: Actor
  const get = vi.fn()
  const post = vi.fn()
  const agent: BlueskyAgent = {
    did: USER_DID,
    pdsUrl: 'https://pds.example.net/',
    get,
    post,
    uploadBlob: vi.fn()
  }

  const link = () =>
    database.saveBlueskyAccount({
      actorId: actor.id,
      did: USER_DID,
      handle: 'reader.bsky.social',
      pdsUrl: 'https://pds.example.net/',
      authType: 'app_password',
      domainHandle: false
    })

  const createNotification = (params: {
    type: NotificationType
    sourceActorId: string
    statusId?: string
  }) => database.createNotification({ actorId: actor.id, ...params })

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    await database.createAccount({
      email: `reader@${TEST_DOMAIN}`,
      username: 'reader',
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: 'privateKey-reader',
      publicKey: 'publicKey-reader'
    })
    actor = (await database.getActorFromId({
      id: `https://${TEST_DOMAIN}/users/reader`
    })) as Actor
    await link()
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(async () => {
    get.mockReset()
    post.mockReset()
    vi.mocked(getBlueskyAgent).mockReset()
    vi.mocked(getBlueskyAgent).mockResolvedValue(agent)
    // Linked before every item here, and synced past all of them.
    await testDb.db
      .updateTable('bluesky_accounts')
      .set({ createdAt: new Date(LINKED_AT) })
      .where('actorId', '=', actor.id)
      .execute()
    await database.updateBlueskyNotificationsSeenAt({
      actorId: actor.id,
      seenAt: Date.now() + 24 * 60 * 60 * 1000
    })
    // Every post the items name is stored, as the sync would have done.
    recordStatusIds.clear()
    vi.spyOn(database, 'getBlueskyRecordByUri').mockImplementation(
      async ({ uri }) => {
        const match = uri.match(/^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/(.+)$/)
        if (!match) return null
        return {
          statusId:
            recordStatusIds.get(uri) ?? blueskyPostId(match[1], match[2]),
          uri,
          cid: 'bafy',
          createdAt: 0
        }
      }
    )
    await testDb.db
      .deleteFrom('notifications')
      .where('actorId', '=', actor.id)
      .execute()
  })

  it('moves seenAt to the newest indexedAt among items whose local notification is read', async () => {
    const t1 = Date.parse('2026-05-01T00:01:00.000Z')
    const t2 = Date.parse('2026-05-01T00:02:00.000Z')
    const t3 = Date.parse('2026-05-01T00:03:00.000Z')
    const t4 = Date.parse('2026-05-01T00:04:00.000Z')

    const like = await createNotification({
      type: NotificationType.enum.like,
      sourceActorId: blueskyActorId(did('alice')),
      statusId: blueskyPostId(USER_DID, 'p1')
    })
    const follow = await createNotification({
      type: NotificationType.enum.follow,
      sourceActorId: blueskyActorId(did('bob'))
    })
    await createNotification({
      type: NotificationType.enum.reply,
      sourceActorId: blueskyActorId(did('carol')),
      statusId: blueskyPostId(did('carol'), 'r1')
    })
    await database.markNotificationsRead({
      notificationIds: [like.id, follow.id]
    })

    get.mockResolvedValue({
      seenAt: new Date(t1 - 60_000).toISOString(),
      notifications: [
        // No local notification from dave.
        {
          uri: `at://${did('dave')}/app.bsky.feed.like/m1`,
          author: profileView('dave'),
          reason: 'like',
          reasonSubject: `at://${USER_DID}/app.bsky.feed.post/p1`,
          indexedAt: new Date(t4).toISOString()
        },
        // The local reply is unread.
        {
          uri: `at://${did('carol')}/app.bsky.feed.post/r1`,
          author: profileView('carol'),
          reason: 'reply',
          indexedAt: new Date(t3).toISOString()
        },
        // The local follow is read.
        {
          uri: `at://${did('bob')}/app.bsky.graph.follow/f1`,
          author: profileView('bob'),
          reason: 'follow',
          indexedAt: new Date(t2).toISOString()
        },
        // The local like is read.
        {
          uri: `at://${did('alice')}/app.bsky.feed.like/l1`,
          author: profileView('alice'),
          reason: 'like',
          reasonSubject: `at://${USER_DID}/app.bsky.feed.post/p1`,
          indexedAt: new Date(t1).toISOString()
        }
      ]
    })

    await markBlueskyNotificationsSeen(database, actor, (n) => n.isRead)

    expect(get).toHaveBeenCalledWith(
      'app.bsky.notification.listNotifications',
      {
        limit: 50
      }
    )
    expect(post).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith('app.bsky.notification.updateSeen', {
      seenAt: new Date(t2).toISOString()
    })
  })

  it('does not move seenAt when only a notification from elsewhere is read', async () => {
    await createNotification({
      type: NotificationType.enum.like,
      sourceActorId: blueskyActorId(did('alice')),
      statusId: blueskyPostId(USER_DID, 'p1')
    })
    const local = await createNotification({
      type: NotificationType.enum.follow,
      sourceActorId: `https://${TEST_DOMAIN}/users/someone`
    })
    await database.markNotificationsRead({ notificationIds: [local.id] })

    get.mockResolvedValue({
      seenAt: new Date(0).toISOString(),
      notifications: [
        {
          uri: `at://${did('alice')}/app.bsky.feed.like/l1`,
          author: profileView('alice'),
          reason: 'like',
          reasonSubject: `at://${USER_DID}/app.bsky.feed.post/p1`,
          indexedAt: '2026-05-06T00:01:00.000Z'
        }
      ]
    })

    await markBlueskyNotificationsSeen(database, actor, (n) => n.isRead)

    expect(post).not.toHaveBeenCalled()
  })

  it('counts an item indexed a little after its notification was stored (clock skew)', async () => {
    const like = await createNotification({
      type: NotificationType.enum.like,
      sourceActorId: blueskyActorId(did('alice')),
      statusId: blueskyPostId(USER_DID, 'p1')
    })
    await database.markNotificationsRead({ notificationIds: [like.id] })
    const indexedAt = new Date(like.createdAt + 30 * 1000).toISOString()

    get.mockResolvedValue({
      seenAt: new Date(0).toISOString(),
      notifications: [
        {
          uri: `at://${did('alice')}/app.bsky.feed.like/l1`,
          author: profileView('alice'),
          reason: 'like',
          reasonSubject: `at://${USER_DID}/app.bsky.feed.post/p1`,
          indexedAt
        }
      ]
    })

    await markBlueskyNotificationsSeen(database, actor, (n) => n.isRead)

    expect(post).toHaveBeenCalledWith('app.bsky.notification.updateSeen', {
      seenAt: indexedAt
    })
  })

  it('orders times within one millisecond and skips an indexedAt that is not a datetime', async () => {
    const like = await createNotification({
      type: NotificationType.enum.like,
      sourceActorId: blueskyActorId(did('alice')),
      statusId: blueskyPostId(USER_DID, 'p1')
    })
    const follow = await createNotification({
      type: NotificationType.enum.follow,
      sourceActorId: blueskyActorId(did('bob'))
    })
    await database.markNotificationsRead({
      notificationIds: [like.id, follow.id]
    })

    get.mockResolvedValue({
      // Bluesky has seen up to earlier in the same millisecond.
      seenAt: '2026-05-07T00:01:00.123100Z',
      notifications: [
        {
          uri: `at://${did('bob')}/app.bsky.graph.follow/f1`,
          author: profileView('bob'),
          reason: 'follow',
          indexedAt: 'May 7, 2026 00:02:00 GMT'
        },
        {
          uri: `at://${did('alice')}/app.bsky.feed.like/l1`,
          author: profileView('alice'),
          reason: 'like',
          reasonSubject: `at://${USER_DID}/app.bsky.feed.post/p1`,
          indexedAt: '2026-05-07T00:01:00.123900Z'
        }
      ]
    })

    await markBlueskyNotificationsSeen(database, actor, (n) => n.isRead)

    expect(post).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith('app.bsky.notification.updateSeen', {
      seenAt: '2026-05-07T00:01:00.123900Z'
    })
  })

  it('never lets a slower call move seenAt back', async () => {
    const t1 = '2026-05-08T00:01:00.000Z'
    const t2 = '2026-05-08T00:02:00.000Z'
    const first = await createNotification({
      type: NotificationType.enum.like,
      sourceActorId: blueskyActorId(did('alice')),
      statusId: blueskyPostId(USER_DID, 'p1')
    })
    const second = await createNotification({
      type: NotificationType.enum.like,
      sourceActorId: blueskyActorId(did('bob')),
      statusId: blueskyPostId(USER_DID, 'p2')
    })
    // Bluesky's own state: listNotifications reports what updateSeen set.
    let blueskySeenAt = new Date(0).toISOString()
    const page = () => ({
      seenAt: blueskySeenAt,
      notifications: [
        {
          uri: `at://${did('bob')}/app.bsky.feed.like/l2`,
          author: profileView('bob'),
          reason: 'like',
          reasonSubject: `at://${USER_DID}/app.bsky.feed.post/p2`,
          indexedAt: t2
        },
        {
          uri: `at://${did('alice')}/app.bsky.feed.like/l1`,
          author: profileView('alice'),
          reason: 'like',
          reasonSubject: `at://${USER_DID}/app.bsky.feed.post/p1`,
          indexedAt: t1
        }
      ]
    })
    post.mockImplementation(async (_nsid: string, body: { seenAt: string }) => {
      blueskySeenAt = body.seenAt
      return {}
    })
    // The first call (only the older notification read) reads slowly.
    get
      .mockImplementationOnce(async () => {
        const answer = page()
        await new Promise((resolve) => setTimeout(resolve, 300))
        return answer
      })
      .mockImplementation(async () => page())

    const slow = markBlueskyNotificationsSeen(
      database,
      actor,
      (n) => n.id === first.id
    )
    await new Promise((resolve) => setTimeout(resolve, 50))
    const fast = markBlueskyNotificationsSeen(
      database,
      actor,
      (n) => n.id === first.id || n.id === second.id
    )
    await Promise.all([slow, fast])

    expect(blueskySeenAt).toBe(t2)
  })

  it('does not count a refollow indexed after the read notification was stored', async () => {
    const follow = await createNotification({
      type: NotificationType.enum.follow,
      sourceActorId: blueskyActorId(did('bob'))
    })
    await database.markNotificationsRead({ notificationIds: [follow.id] })
    // Bob unfollowed and followed again later: the sync deduplicated it into
    // the read row, which the user read before this follow happened.
    const refollowAt = follow.createdAt + 10 * 60 * 1000

    get.mockResolvedValue({
      seenAt: new Date(follow.createdAt - 60 * 60 * 1000).toISOString(),
      notifications: [
        {
          uri: `at://${did('bob')}/app.bsky.graph.follow/f2`,
          author: profileView('bob'),
          reason: 'follow',
          indexedAt: new Date(refollowAt).toISOString()
        }
      ]
    })

    await markBlueskyNotificationsSeen(database, actor, (n) => n.isRead)

    expect(post).not.toHaveBeenCalled()
  })

  it("sends the item's own indexedAt, with its full precision, also when Bluesky gives no seenAt", async () => {
    const like = await createNotification({
      type: NotificationType.enum.like,
      sourceActorId: blueskyActorId(did('alice')),
      statusId: blueskyPostId(USER_DID, 'p1')
    })
    await database.markNotificationsRead({ notificationIds: [like.id] })

    get.mockResolvedValue({
      notifications: [
        {
          uri: `at://${did('alice')}/app.bsky.feed.like/l1`,
          author: profileView('alice'),
          reason: 'like',
          reasonSubject: `at://${USER_DID}/app.bsky.feed.post/p1`,
          indexedAt: '2026-05-05T00:01:00.123456Z'
        }
      ]
    })

    await markBlueskyNotificationsSeen(database, actor, (n) => n.isRead)

    expect(post).toHaveBeenCalledWith('app.bsky.notification.updateSeen', {
      seenAt: '2026-05-05T00:01:00.123456Z'
    })
  })

  it("matches a post by its stored record's status, and skips a post that is not stored", async () => {
    const t1 = Date.parse('2026-05-03T00:01:00.000Z')
    const t2 = Date.parse('2026-05-03T00:02:00.000Z')
    const copyUri = `at://${USER_DID}/app.bsky.feed.post/copy`
    recordStatusIds.set(
      copyUri,
      `https://${TEST_DOMAIN}/users/reader/statuses/copy`
    )

    const like = await createNotification({
      type: NotificationType.enum.like,
      sourceActorId: blueskyActorId(did('alice')),
      statusId: `https://${TEST_DOMAIN}/users/reader/statuses/copy`
    })
    await database.markNotificationsRead({ notificationIds: [like.id] })
    vi.mocked(database.getBlueskyRecordByUri).mockImplementation(
      async ({ uri }) =>
        uri === copyUri
          ? {
              statusId: recordStatusIds.get(copyUri) as string,
              uri,
              cid: 'bafy',
              createdAt: 0
            }
          : null
    )

    get.mockResolvedValue({
      seenAt: new Date(t1 - 60_000).toISOString(),
      notifications: [
        // Not stored here: no notification can be about it.
        {
          uri: `at://${did('alice')}/app.bsky.feed.like/l9`,
          author: profileView('alice'),
          reason: 'like',
          reasonSubject: `at://${USER_DID}/app.bsky.feed.post/gone`,
          indexedAt: new Date(t2).toISOString()
        },
        {
          uri: `at://${did('alice')}/app.bsky.feed.like/l1`,
          author: profileView('alice'),
          reason: 'like',
          reasonSubject: copyUri,
          indexedAt: new Date(t1).toISOString()
        }
      ]
    })

    await markBlueskyNotificationsSeen(database, actor, (n) => n.isRead)

    expect(post).toHaveBeenCalledWith('app.bsky.notification.updateSeen', {
      seenAt: new Date(t1).toISOString()
    })
  })

  it('ignores read local notifications with no matching item and unread ones', async () => {
    const t1 = Date.parse('2026-05-02T00:01:00.000Z')
    const t2 = Date.parse('2026-05-02T00:02:00.000Z')

    await createNotification({
      type: NotificationType.enum.like,
      sourceActorId: blueskyActorId(did('alice')),
      statusId: blueskyPostId(USER_DID, 'p1')
    })
    const other = await createNotification({
      type: NotificationType.enum.like,
      sourceActorId: blueskyActorId(did('bob')),
      statusId: blueskyPostId(USER_DID, 'p2')
    })
    await database.markNotificationsRead({ notificationIds: [other.id] })

    get.mockResolvedValue({
      seenAt: new Date(t1 - 60_000).toISOString(),
      notifications: [
        // The local like is unread.
        {
          uri: `at://${did('alice')}/app.bsky.feed.like/l1`,
          author: profileView('alice'),
          reason: 'like',
          reasonSubject: `at://${USER_DID}/app.bsky.feed.post/p1`,
          indexedAt: new Date(t2).toISOString()
        },
        // The read local like is for p2, not this item's p3.
        {
          uri: `at://${did('bob')}/app.bsky.feed.like/l2`,
          author: profileView('bob'),
          reason: 'like',
          reasonSubject: `at://${USER_DID}/app.bsky.feed.post/p3`,
          indexedAt: new Date(t1).toISOString()
        }
      ]
    })

    await markBlueskyNotificationsSeen(database, actor, (n) => n.isRead)

    expect(post).not.toHaveBeenCalled()
  })

  it('does not call updateSeen when nothing matched or the result is not newer', async () => {
    const t1 = Date.parse('2026-05-03T00:01:00.000Z')
    const t2 = Date.parse('2026-05-03T00:02:00.000Z')

    get.mockResolvedValue({
      seenAt: new Date(t1).toISOString(),
      notifications: []
    })
    await markBlueskyNotificationsSeen(database, actor, (n) => n.isRead)
    expect(post).not.toHaveBeenCalled()

    const like = await createNotification({
      type: NotificationType.enum.like,
      sourceActorId: blueskyActorId(did('alice')),
      statusId: blueskyPostId(USER_DID, 'p1')
    })
    await database.markNotificationsRead({ notificationIds: [like.id] })

    // Bluesky's own seenAt is already newer than the item.
    get.mockResolvedValue({
      seenAt: new Date(t2).toISOString(),
      notifications: [
        {
          uri: `at://${did('alice')}/app.bsky.feed.like/l1`,
          author: profileView('alice'),
          reason: 'like',
          reasonSubject: `at://${USER_DID}/app.bsky.feed.post/p1`,
          indexedAt: new Date(t1).toISOString()
        }
      ]
    })
    await markBlueskyNotificationsSeen(database, actor, (n) => n.isRead)
    expect(post).not.toHaveBeenCalled()
  })

  it('skips items from before the link or past the sync watermark, and an unreadable seenAt', async () => {
    const like = await createNotification({
      type: NotificationType.enum.like,
      sourceActorId: blueskyActorId(did('alice')),
      statusId: blueskyPostId(USER_DID, 'p1')
    })
    await database.markNotificationsRead({ notificationIds: [like.id] })
    await database.updateBlueskyNotificationsSeenAt({
      actorId: actor.id,
      seenAt: Date.parse('2026-05-09T00:00:00.000Z')
    })
    const item = (indexedAt: string) => ({
      uri: `at://${did('alice')}/app.bsky.feed.like/l1`,
      author: profileView('alice'),
      reason: 'like',
      reasonSubject: `at://${USER_DID}/app.bsky.feed.post/p1`,
      indexedAt
    })
    const records = vi.mocked(database.getBlueskyRecordByUri)

    // Not synced yet, and from before the link: no lookup, no update.
    get.mockResolvedValue({
      seenAt: new Date(0).toISOString(),
      notifications: [
        item('2026-05-09T00:00:01.000Z'),
        item('2025-12-31T00:00:00.000Z')
      ]
    })
    records.mockClear()
    await markBlueskyNotificationsSeen(database, actor, (n) => n.isRead)
    expect(records).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()

    // Synced, but Bluesky's seenAt cannot be read: never risk moving it back.
    get.mockResolvedValue({
      seenAt: 'yesterday',
      notifications: [item('2026-05-08T00:01:00.000Z')]
    })
    await markBlueskyNotificationsSeen(database, actor, (n) => n.isRead)
    expect(post).not.toHaveBeenCalled()

    // The same item with a readable seenAt does move it.
    get.mockResolvedValue({
      seenAt: new Date(0).toISOString(),
      notifications: [item('2026-05-08T00:01:00.000Z')]
    })
    await markBlueskyNotificationsSeen(database, actor, (n) => n.isRead)
    expect(post).toHaveBeenCalledWith('app.bsky.notification.updateSeen', {
      seenAt: '2026-05-08T00:01:00.000Z'
    })
  })

  it('finds a read Bluesky notification below more than 100 others', async () => {
    const like = await createNotification({
      type: NotificationType.enum.like,
      sourceActorId: blueskyActorId(did('alice')),
      statusId: blueskyPostId(USER_DID, 'p1')
    })
    await database.markNotificationsRead({ notificationIds: [like.id] })
    for (let index = 0; index < 101; index++) {
      await createNotification({
        type: NotificationType.enum.follow,
        sourceActorId: `https://${TEST_DOMAIN}/users/someone-${index}`
      })
    }
    get.mockResolvedValue({
      seenAt: new Date(0).toISOString(),
      notifications: [
        {
          uri: `at://${did('alice')}/app.bsky.feed.like/l1`,
          author: profileView('alice'),
          reason: 'like',
          reasonSubject: `at://${USER_DID}/app.bsky.feed.post/p1`,
          indexedAt: '2026-05-10T00:01:00.000Z'
        }
      ]
    })

    await markBlueskyNotificationsSeen(database, actor, (n) => n.isRead)

    expect(post).toHaveBeenCalledWith('app.bsky.notification.updateSeen', {
      seenAt: '2026-05-10T00:01:00.000Z'
    })
  })

  it('swallows a PDS error', async () => {
    const warn = vi.spyOn(logger, 'warn')
    try {
      const like = await createNotification({
        type: NotificationType.enum.like,
        sourceActorId: blueskyActorId(did('alice')),
        statusId: blueskyPostId(USER_DID, 'p1')
      })
      await database.markNotificationsRead({ notificationIds: [like.id] })

      get.mockRejectedValue(new Error('pds down'))
      await expect(
        markBlueskyNotificationsSeen(database, actor, (n) => n.isRead)
      ).resolves.toBeUndefined()
      expect(warn).toHaveBeenCalledTimes(1)

      get.mockResolvedValue({
        seenAt: new Date(0).toISOString(),
        notifications: [
          {
            uri: `at://${did('alice')}/app.bsky.feed.like/l1`,
            author: profileView('alice'),
            reason: 'like',
            reasonSubject: `at://${USER_DID}/app.bsky.feed.post/p1`,
            indexedAt: '2026-05-04T00:01:00.000Z'
          }
        ]
      })
      post.mockRejectedValue(new Error('updateSeen failed'))
      await expect(
        markBlueskyNotificationsSeen(database, actor, (n) => n.isRead)
      ).resolves.toBeUndefined()
      expect(post).toHaveBeenCalledTimes(1)
      expect(warn).toHaveBeenCalledTimes(2)
    } finally {
      warn.mockRestore()
    }
  })

  it('does nothing for an actor without a link', async () => {
    await database.deleteBlueskyAccount({ actorId: actor.id })
    try {
      await markBlueskyNotificationsSeen(database, actor, (n) => n.isRead)
      expect(get).not.toHaveBeenCalled()
      expect(post).not.toHaveBeenCalled()
    } finally {
      await link()
    }
  })
})
