import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { groupNotifications } from '@/lib/services/notifications/groupNotifications'
import { NotificationType } from '@/lib/types/database/operations'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

import {
  getMastodonNotification,
  getMastodonNotifications
} from './getMastodonNotification'

describe('getMastodonNotification', () => {
  const { database, prepare } = createTestDatabase()

  const actor1Id = 'https://example.com/users/actor1'
  const actor2Id = 'https://example.com/users/actor2'
  const statusId = 'https://example.com/statuses/status1'

  beforeAll(async () => {
    await prepare()
    await database.migrate()

    // Create test actors
    await database.createAccount({
      email: 'actor1@example.com',
      username: 'actor1',
      domain: 'example.com',
      passwordHash: '',
      privateKey: '',
      publicKey: ''
    })

    await database.createAccount({
      email: 'actor2@example.com',
      username: 'actor2',
      domain: 'example.com',
      passwordHash: '',
      privateKey: '',
      publicKey: ''
    })
  })

  afterAll(async () => {
    await database.destroy()
  })

  describe('type mapping', () => {
    it.each([
      {
        description: 'maps like notification to favourite',
        type: NotificationType.enum.like,
        statusId,
        expected: 'favourite'
      },
      {
        description: 'maps reply notification to mention',
        type: NotificationType.enum.reply,
        statusId,
        expected: 'mention'
      },
      {
        description: 'maps reblog notification to reblog',
        type: NotificationType.enum.reblog,
        statusId,
        expected: 'reblog'
      },
      {
        description: 'keeps follow type as follow',
        type: NotificationType.enum.follow,
        statusId: undefined,
        expected: 'follow'
      },
      {
        description: 'keeps follow_request type as follow_request',
        type: NotificationType.enum.follow_request,
        statusId: undefined,
        expected: 'follow_request'
      },
      {
        description: 'keeps mention type as mention',
        type: NotificationType.enum.mention,
        statusId,
        expected: 'mention'
      },
      {
        description:
          'maps emoji_reaction to the Pleroma pleroma:emoji_reaction type',
        type: NotificationType.enum.emoji_reaction,
        statusId,
        expected: 'pleroma:emoji_reaction'
      }
    ])(
      '$description',
      async ({ type, statusId: notificationStatusId, expected }) => {
        const notification = await database.createNotification({
          actorId: actor1Id,
          type,
          sourceActorId: actor2Id,
          ...(notificationStatusId ? { statusId: notificationStatusId } : null)
        })

        const mastodonNotification = await getMastodonNotification(
          database,
          notification
        )

        expect(mastodonNotification).not.toBeNull()
        expect(mastodonNotification?.type).toBe(expected)
      }
    )
  })

  describe('emoji reactions', () => {
    it('surfaces the reaction emoji on the notification', async () => {
      const notification = await database.createNotification({
        actorId: actor1Id,
        type: NotificationType.enum.emoji_reaction,
        sourceActorId: actor2Id,
        statusId,
        reactionName: '\u{1F525}'
      })

      const mastodonNotification = await getMastodonNotification(
        database,
        notification
      )

      expect(mastodonNotification?.type).toBe('pleroma:emoji_reaction')
      expect(mastodonNotification?.emoji).toBe('\u{1F525}')
    })

    it('omits emoji for every other notification type', async () => {
      const notification = await database.createNotification({
        actorId: actor1Id,
        type: NotificationType.enum.like,
        sourceActorId: actor2Id,
        statusId
      })

      const mastodonNotification = await getMastodonNotification(
        database,
        notification
      )

      expect(mastodonNotification).not.toHaveProperty('emoji')
    })
  })

  describe('group key', () => {
    it('emits the stored groupKey as group_key', async () => {
      const mastodonNotification = await getMastodonNotification(database, {
        id: 'gk-1',
        actorId: actor1Id,
        type: NotificationType.enum.like,
        sourceActorId: actor2Id,
        isRead: false,
        filtered: false,
        groupKey: `like:${statusId}`,
        createdAt: Date.now(),
        updatedAt: Date.now()
      })
      expect(mastodonNotification?.group_key).toBe(`like:${statusId}`)
    })

    it('falls back to ungrouped-<id> when no groupKey is stored', async () => {
      const mastodonNotification = await getMastodonNotification(database, {
        id: 'gk-2',
        actorId: actor1Id,
        type: NotificationType.enum.follow,
        sourceActorId: actor2Id,
        isRead: false,
        filtered: false,
        createdAt: Date.now(),
        updatedAt: Date.now()
      })
      expect(mastodonNotification?.group_key).toBe('ungrouped-gk-2')
    })

    it('reports ungrouped-<id> for a non-groupable type with a stored internal groupKey', async () => {
      // Mentions/replies carry an internal stored groupKey (e.g.
      // `mention:<statusId>`) that is not a Mastodon group_key. A raw row of a
      // non-groupable type must report `ungrouped-<id>` — the same value the v2
      // grouped API emits — rather than leaking the internal key.
      const mastodonNotification = await getMastodonNotification(database, {
        id: 'gk-3',
        actorId: actor1Id,
        type: NotificationType.enum.mention,
        sourceActorId: actor2Id,
        statusId,
        isRead: false,
        filtered: false,
        groupKey: `mention:${statusId}`,
        createdAt: Date.now(),
        updatedAt: Date.now()
      })
      expect(mastodonNotification?.group_key).toBe('ungrouped-gk-3')
    })

    it('keeps the computed group_key for already-grouped input', async () => {
      // includeGrouping means the grouping step already computed the key
      // (honoring the requested grouped_types), so it is trusted as-is rather
      // than re-gated on the default-groupable set.
      const mastodonNotification = await getMastodonNotification(
        database,
        {
          id: 'gk-4',
          actorId: actor1Id,
          type: NotificationType.enum.mention,
          sourceActorId: actor2Id,
          statusId,
          isRead: false,
          filtered: false,
          groupKey: `mention:${statusId}`,
          createdAt: Date.now(),
          updatedAt: Date.now()
        },
        { includeGrouping: true }
      )
      expect(mastodonNotification?.group_key).toBe(`mention:${statusId}`)
    })
  })

  describe('account serialization', () => {
    it('should include account in notification', async () => {
      const notification = await database.createNotification({
        actorId: actor1Id,
        type: NotificationType.enum.follow,
        sourceActorId: actor2Id
      })

      const mastodonNotification = await getMastodonNotification(
        database,
        notification
      )

      const publicIds = await database.getActorPublicIds({
        actorIds: [actor2Id]
      })

      expect(mastodonNotification).not.toBeNull()
      expect(mastodonNotification?.account).toBeDefined()
      expect(mastodonNotification?.account.id).toBe(publicIds.get(actor2Id))
      expect(mastodonNotification?.account.username).toBe('actor2')
    })

    it('should return null when account is not found', async () => {
      const notification = await database.createNotification({
        actorId: actor1Id,
        type: NotificationType.enum.follow,
        sourceActorId: 'https://nonexistent.com/users/fake'
      })

      const mastodonNotification = await getMastodonNotification(
        database,
        notification
      )

      expect(mastodonNotification).toBeNull()
    })
  })

  describe('status handling', () => {
    it('should exclude status when statusId is not present', async () => {
      const notification = await database.createNotification({
        actorId: actor1Id,
        type: NotificationType.enum.follow,
        sourceActorId: actor2Id
      })

      const mastodonNotification = await getMastodonNotification(
        database,
        notification
      )

      expect(mastodonNotification).not.toBeNull()
      expect(mastodonNotification?.status).toBeUndefined()
    })

    it('should handle statusId that does not exist', async () => {
      const notification = await database.createNotification({
        actorId: actor1Id,
        type: NotificationType.enum.like,
        sourceActorId: actor2Id,
        statusId: 'https://example.com/statuses/nonexistent'
      })

      const mastodonNotification = await getMastodonNotification(
        database,
        notification
      )

      expect(mastodonNotification).not.toBeNull()
      expect(mastodonNotification?.status).toBeUndefined()
    })

    // A real status row, so the page-wide hydration actually runs: it serializes
    // the whole page in one batch and joins the results back to the
    // notifications by ActivityPub URI, because a serialized status carries the
    // stored URI in `uri` while its `id` is the publicId. Joining on `id`
    // instead matches nothing post-flip and every notification ships without its
    // post — a Mastodon client renders a bare account row. Every other status
    // case in this suite points at an id that was never inserted, so the join is
    // only exercised here.
    const createStatus = async (slug: string, text: string) => {
      const id = `${actor2Id}/statuses/${slug}`
      await database.createNote({
        id,
        url: `https://example.com/@actor2/${slug}`,
        actorId: actor2Id,
        text,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: []
      })
      const publicId = (
        await database.getStatusPublicIds({ statusIds: [id] })
      ).get(id)
      if (!publicId) throw new Error('created status has no publicId')
      return { id, publicId }
    }

    it('attaches the status a notification references', async () => {
      const status = await createStatus('hydrated', 'hydrated status body')
      const notification = await database.createNotification({
        actorId: actor1Id,
        type: NotificationType.enum.like,
        sourceActorId: actor2Id,
        statusId: status.id
      })

      const mastodonNotification = await getMastodonNotification(
        database,
        notification
      )

      expect(mastodonNotification?.status).toBeDefined()
      // The entity keeps the ActivityPub URI in `uri` and emits the publicId as
      // the client-facing `id`.
      expect(mastodonNotification?.status?.uri).toBe(status.id)
      expect(mastodonNotification?.status?.id).toBe(status.publicId)
      expect(mastodonNotification?.status?.content).toContain(
        'hydrated status body'
      )
    })

    it('leaves out a post the viewer may not read', async () => {
      const id = `${actor2Id}/statuses/followers-only`
      await database.createNote({
        id,
        url: id,
        actorId: actor2Id,
        text: 'for followers',
        to: [`${actor2Id}/followers`],
        cc: []
      })
      const notification = await database.createNotification({
        actorId: actor1Id,
        type: NotificationType.enum.mention,
        sourceActorId: actor2Id,
        statusId: id
      })

      const [asStranger, asAuthor] = await Promise.all(
        [actor1Id, actor2Id].map((currentActorId) =>
          getMastodonNotification(database, notification, { currentActorId })
        )
      )
      expect(asStranger).not.toBeNull()
      expect(asStranger?.status).toBeUndefined()
      expect(asAuthor?.status?.uri).toBe(id)
    })

    it('gives each notification in a page its own status', async () => {
      const first = await createStatus('page-first', 'first page body')
      const second = await createStatus('page-second', 'second page body')
      const notifications = await Promise.all(
        [first, second].map((status) =>
          database.createNotification({
            actorId: actor1Id,
            type: NotificationType.enum.like,
            sourceActorId: actor2Id,
            statusId: status.id
          })
        )
      )

      const serialized = await getMastodonNotifications(database, notifications)

      expect(serialized.map((entry) => entry.status?.uri)).toEqual([
        first.id,
        second.id
      ])
      expect(serialized.map((entry) => entry.status?.id)).toEqual([
        first.publicId,
        second.publicId
      ])
    })
  })

  describe('grouping support', () => {
    it('should not include grouping fields when includeGrouping is false', async () => {
      const notification1 = await database.createNotification({
        actorId: actor1Id,
        type: NotificationType.enum.like,
        sourceActorId: actor2Id,
        statusId,
        groupKey: 'like:test'
      })

      const notification2 = await database.createNotification({
        actorId: actor1Id,
        type: NotificationType.enum.like,
        sourceActorId: actor1Id,
        statusId,
        groupKey: 'like:test'
      })

      const grouped = groupNotifications([notification1, notification2])

      const mastodonNotification = await getMastodonNotification(
        database,
        grouped[0],
        { includeGrouping: false }
      )

      expect(mastodonNotification).not.toBeNull()
      expect(mastodonNotification?.grouped_count).toBeUndefined()
      expect(mastodonNotification?.grouped_accounts).toBeUndefined()
    })

    it('should include grouped_count when includeGrouping is true', async () => {
      const notification1 = await database.createNotification({
        actorId: actor1Id,
        type: NotificationType.enum.like,
        sourceActorId: actor2Id,
        statusId,
        groupKey: 'like:test2'
      })

      const notification2 = await database.createNotification({
        actorId: actor1Id,
        type: NotificationType.enum.like,
        sourceActorId: actor1Id,
        statusId,
        groupKey: 'like:test2'
      })

      const grouped = groupNotifications([notification1, notification2])

      const mastodonNotification = await getMastodonNotification(
        database,
        grouped[0],
        { includeGrouping: true }
      )

      expect(mastodonNotification).not.toBeNull()
      expect(mastodonNotification?.grouped_count).toBe(2)
    })

    it('should include grouped_accounts when includeGrouping is true', async () => {
      const notification1 = await database.createNotification({
        actorId: actor1Id,
        type: NotificationType.enum.like,
        sourceActorId: actor2Id,
        statusId,
        groupKey: 'like:test3'
      })

      const notification2 = await database.createNotification({
        actorId: actor1Id,
        type: NotificationType.enum.like,
        sourceActorId: actor1Id,
        statusId,
        groupKey: 'like:test3'
      })

      const grouped = groupNotifications([notification1, notification2])

      const mastodonNotification = await getMastodonNotification(
        database,
        grouped[0],
        { includeGrouping: true }
      )

      expect(mastodonNotification).not.toBeNull()
      expect(mastodonNotification?.grouped_accounts).toBeDefined()
      expect(mastodonNotification?.grouped_accounts?.length).toBeGreaterThan(0)
    })
  })

  describe('date formatting', () => {
    it('should format created_at as ISO 8601', async () => {
      const notification = await database.createNotification({
        actorId: actor1Id,
        type: NotificationType.enum.follow,
        sourceActorId: actor2Id
      })

      const mastodonNotification = await getMastodonNotification(
        database,
        notification
      )

      expect(mastodonNotification).not.toBeNull()
      expect(mastodonNotification?.created_at).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
      )
    })
  })

  describe('Bluesky notifications', () => {
    it('serializes a Bluesky source actor with handle@bsky.app acct and Bluesky status', async () => {
      const did = `did:plc:${'b'.repeat(24)}`
      const bskyActorId = (await database.upsertBlueskyActor({
        did,
        handle: 'alice.bsky.social',
        name: 'Alice on Bluesky',
        iconUrl: 'https://cdn.bsky.app/alice.jpg'
      })) as string
      const { statusId: bskyStatusId } = (await database.upsertBlueskyPost({
        uri: `at://${did}/app.bsky.feed.post/3k1`,
        cid: 'cid-3k1',
        did,
        rkey: '3k1',
        actorId: bskyActorId,
        text: '<p>Hello from Bluesky</p>',
        createdAt: Date.now(),
        attachments: []
      }))!

      const notification = await database.createNotification({
        actorId: actor1Id,
        type: NotificationType.enum.reply,
        sourceActorId: bskyActorId,
        statusId: bskyStatusId,
        groupKey: `reply:${bskyStatusId}`
      })

      const mastodonNotification = await getMastodonNotification(
        database,
        notification,
        { currentActorId: actor1Id }
      )

      expect(mastodonNotification).not.toBeNull()
      expect(mastodonNotification?.type).toBe('mention')
      expect(mastodonNotification?.account).toMatchObject({
        username: 'alice.bsky.social',
        acct: 'alice.bsky.social@bsky.app',
        display_name: 'Alice on Bluesky',
        avatar: 'https://cdn.bsky.app/alice.jpg'
      })
      expect(mastodonNotification?.status).toMatchObject({
        uri: bskyStatusId,
        content: '<p>Hello from Bluesky</p>'
      })
    })
  })
})
