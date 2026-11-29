import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { BlueskyAgent } from '@/lib/services/bluesky/agent'
import {
  getPublicPosts,
  getPublicProfiles
} from '@/lib/services/bluesky/appview'
import { syncBlueskyNotifications } from '@/lib/services/bluesky/notifications'
import { blueskyPostId } from '@/lib/services/bluesky/records'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { NotificationType } from '@/lib/types/database/operations'
import type { Actor } from '@/lib/types/domain/actor'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

import { reconcileBlueskyNativeCopies } from './reconcileBlueskyNativeCopies'

vi.mock('@/lib/services/bluesky/appview', () => ({
  getPublicPosts: vi.fn(),
  getPublicProfiles: vi.fn()
}))

vi.mock('@/lib/services/notifications/sendNotificationAlerts', () => ({
  sendNotificationAlerts: vi.fn()
}))

vi.mock('@/lib/config', () => ({
  getBaseURL: () => `https://${TEST_DOMAIN}`,
  getConfig: () => ({
    host: TEST_DOMAIN,
    serviceName: 'Activities',
    email: { serviceFromAddress: `noreply@${TEST_DOMAIN}` }
  })
}))

const POST = 'app.bsky.feed.post'
const didOf = (name: string) => `did:plc:${name.padEnd(24, 'r')}`
const MAYA_DID = didOf('maya')
const SAM_DID = didOf('sam')

// The repair half of the script, on rows stored the way they were before
// replies and notifications named the Bluesky copy.
describe('reconcileBlueskyNativeCopies repair', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb
  let maya: Actor
  let samId: string
  let leeId: string
  const fediverseActorId = 'https://remote.test/users/kai'
  const uriOf = (rkey: string) => `at://${MAYA_DID}/${POST}/${rkey}`

  // P, posted to Bluesky as `rkey` (to `did`), with its copy stored unless
  // `stored` is false.
  const crosspost = async (
    rkey: string,
    { did = MAYA_DID, stored = true }: { did?: string | null; stored?: boolean }
  ) => {
    const statusId = `${maya.id}/statuses/${rkey}`
    await database.createNote({
      id: statusId,
      url: statusId,
      actorId: maya.id,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      text: 'A post'
    })
    await database.claimBlueskyCrosspost({
      statusId,
      actorId: maya.id,
      did
    })
    const attemptId = await database.beginBlueskyCrosspostAttempt({ statusId })
    await database.markBlueskyCrosspostPosted({
      statusId,
      attemptId: attemptId!,
      uri: uriOf(rkey),
      cid: `cid-${rkey}`
    })
    if (stored) {
      const owner = (await database.upsertBlueskyActor({
        did: MAYA_DID,
        handle: 'maya.bsky.social'
      })) as string
      await database.upsertBlueskyPost({
        uri: uriOf(rkey),
        cid: `cid-${rkey}`,
        did: MAYA_DID,
        rkey,
        actorId: owner,
        text: '<p>A post</p>',
        createdAt: Date.now(),
        attachments: []
      })
    }
    return { statusId, copyId: blueskyPostId(MAYA_DID, rkey) }
  }

  // A Bluesky reply by Sam stored under the fediverse post (the old shape).
  const oldReply = async (rkey: string, parentId: string) =>
    (await database.upsertBlueskyPost({
      uri: `at://${SAM_DID}/${POST}/${rkey}`,
      cid: `cid-${rkey}`,
      did: SAM_DID,
      rkey,
      actorId: samId,
      text: '<p>A reply</p>',
      createdAt: Date.now(),
      replyToStatusId: parentId,
      attachments: []
    }))!.statusId

  const notify = (
    type: NotificationType,
    statusId: string,
    groupKey: string,
    sourceActorId = samId
  ) =>
    database.createNotification({
      actorId: maya.id,
      type,
      sourceActorId,
      statusId,
      groupKey
    })

  let proven: { statusId: string; copyId: string }
  let ids: Record<string, string>

  const snapshot = async () => ({
    statuses: await db
      .selectFrom('statuses')
      .select(['id', 'reply', 'replyHash', 'updatedAt'])
      .orderBy('id')
      .execute(),
    notifications: await db
      .selectFrom('notifications')
      .select(['id', 'statusId', 'groupKey', 'updatedAt'])
      .orderBy('id')
      .execute(),
    counters: await db
      .selectFrom('counters')
      .select(['id', 'value'])
      .orderBy('id')
      .execute()
  })

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    await database.createAccount({
      email: `maya@${TEST_DOMAIN}`,
      username: 'maya',
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: 'priv-maya',
      publicKey: 'pub-maya'
    })
    maya = (await database.getActorFromId({
      id: `https://${TEST_DOMAIN}/users/maya`
    })) as Actor
    await database.saveBlueskyAccount({
      actorId: maya.id,
      did: MAYA_DID,
      handle: 'maya.bsky.social',
      pdsUrl: 'https://pds.example.net/',
      authType: 'app_password',
      domainHandle: false
    })
    samId = (await database.upsertBlueskyActor({
      did: SAM_DID,
      handle: 'sam.bsky.social'
    })) as string

    leeId = (await database.upsertBlueskyActor({
      did: didOf('lee'),
      handle: 'lee.bsky.social'
    })) as string
    proven = await crosspost('3kproven', {})
    const legacy = await crosspost('3klegacy', { did: null })
    const missing = await crosspost('3kmissing', { stored: false })

    const provenReply = await oldReply('3kr1', proven.statusId)
    ids = {
      provenReply,
      legacyReply: await oldReply('3kr2', legacy.statusId),
      missingReply: await oldReply('3kr3', missing.statusId),
      like: (
        await notify(
          NotificationType.enum.like,
          proven.statusId,
          `like:${proven.statusId}`
        )
      ).id,
      reblog: (
        await notify(
          NotificationType.enum.reblog,
          proven.statusId,
          `reblog:${proven.statusId}`
        )
      ).id,
      reply: (
        await notify(
          NotificationType.enum.reply,
          provenReply,
          `reply:${proven.statusId}`
        )
      ).id,
      legacyLike: (
        await notify(
          NotificationType.enum.like,
          legacy.statusId,
          `like:${legacy.statusId}`
        )
      ).id,
      missingLike: (
        await notify(
          NotificationType.enum.like,
          missing.statusId,
          `like:${missing.statusId}`
        )
      ).id,
      // Recorded on the copy already (a sync after the change, before the
      // repair): the old row is a duplicate and is removed.
      twinLike: (
        await notify(
          NotificationType.enum.like,
          proven.statusId,
          `like:${proven.statusId}`,
          leeId
        )
      ).id,
      twinOnCopy: (
        await notify(
          NotificationType.enum.like,
          proven.copyId,
          `like:${proven.copyId}`,
          leeId
        )
      ).id,
      otherRecipientLike: (
        await database.createNotification({
          actorId: `https://${TEST_DOMAIN}/users/noor`,
          type: NotificationType.enum.like,
          sourceActorId: samId,
          statusId: proven.statusId,
          groupKey: `like:${proven.statusId}`
        })
      ).id,
      fediverseLike: (
        await notify(
          NotificationType.enum.like,
          proven.statusId,
          `like:${proven.statusId}`,
          fediverseActorId
        )
      ).id
    }
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(() => {
    // No account posts left to store: the AppView returns nothing.
    vi.mocked(getPublicPosts).mockReset().mockResolvedValue([])
  })

  const run = async (apply: boolean) => {
    const lines: string[] = []
    const summary = await reconcileBlueskyNativeCopies({
      database,
      db,
      apply,
      pauseMs: 0,
      log: (line) => lines.push(line)
    })
    return { lines, summary }
  }

  it('reports without writing, repairs only the proven rows with --apply, and changes nothing on a second run', async () => {
    const before = await snapshot()

    const dry = await run(false)
    expect(await snapshot()).toEqual(before)
    expect(dry.lines).toContain(
      `would repair reply parent: ${ids.provenReply} -> ${proven.copyId}`
    )
    expect(dry.lines).toContain(
      `left reply parent (the cross-post has no DID): ${ids.legacyReply}`
    )
    expect(dry.lines).toContain(
      `left reply parent (the copy is not stored): ${ids.missingReply}`
    )
    expect(dry.lines).toContain(
      `would remove duplicate like notification (already on the copy): ${ids.twinLike}`
    )

    const applied = await run(true)
    expect(applied.summary).toMatchObject({
      'repaired reply parent': 1,
      'left reply parent (the cross-post has no DID)': 1,
      'left reply parent (the copy is not stored)': 1,
      'repaired like notification': 1,
      'repaired reblog notification': 1,
      'repaired reply notification': 1,
      'left like notification (the cross-post has no DID)': 1,
      'left like notification (the copy is not stored)': 1,
      'removed duplicate like notification (already on the copy)': 1,
      'left like notification (not for the cross-post’s author)': 1
    })
    expect(applied.lines).toContain(
      `removed duplicate like notification (already on the copy): ${ids.twinLike}`
    )
    expect(applied.lines).toContain(
      `left like notification (not for the cross-post’s author): ${ids.otherRecipientLike}`
    )
    // A fediverse like is not the script's to touch, nor to report.
    expect(applied.lines.join('\n')).not.toContain(ids.fediverseLike)

    const after = await snapshot()
    const changed = (key: 'statuses' | 'notifications', id: string): unknown =>
      after[key].find((row) => row.id === id)
    expect(changed('statuses', ids.provenReply)).toMatchObject({
      reply: proven.copyId
    })
    expect(changed('notifications', ids.like)).toMatchObject({
      statusId: proven.copyId,
      groupKey: `like:${proven.copyId}`
    })
    expect(changed('notifications', ids.reblog)).toMatchObject({
      statusId: proven.copyId,
      groupKey: `reblog:${proven.copyId}`
    })
    expect(changed('notifications', ids.reply)).toMatchObject({
      statusId: ids.provenReply,
      groupKey: `reply:${proven.copyId}`
    })
    // One like from Lee is left, the one on the copy.
    expect(changed('notifications', ids.twinLike)).toBeUndefined()
    expect(changed('notifications', ids.twinOnCopy)).toMatchObject({
      statusId: proven.copyId
    })
    // Every other row, every counter and every timestamp is as it was.
    const repairedIds = new Set([
      ids.provenReply,
      ids.like,
      ids.reblog,
      ids.reply,
      ids.twinLike
    ])
    expect(after.statuses.filter((row) => !repairedIds.has(row.id))).toEqual(
      before.statuses.filter((row) => !repairedIds.has(row.id))
    )
    expect(
      after.notifications.filter((row) => !repairedIds.has(row.id))
    ).toEqual(before.notifications.filter((row) => !repairedIds.has(row.id)))
    expect(after.counters).toEqual(before.counters)
    expect(after.statuses.map((row) => [row.id, row.updatedAt])).toEqual(
      before.statuses.map((row) => [row.id, row.updatedAt])
    )
    expect(after.notifications.map((row) => [row.id, row.updatedAt])).toEqual(
      before.notifications
        .filter((row) => row.id !== ids.twinLike)
        .map((row) => [row.id, row.updatedAt])
    )

    const again = await run(true)
    expect(await snapshot()).toEqual(after)
    expect(
      Object.keys(again.summary).filter((key) =>
        /^(repaired|removed)/.test(key)
      )
    ).toEqual([])
  })

  it('leaves exactly one like when the repaired like is read from Bluesky again', async () => {
    const likes = async () =>
      (
        await database.getNotifications({
          actorId: maya.id,
          sourceActorId: samId,
          types: [NotificationType.enum.like],
          includeFiltered: true,
          limit: 100
        })
      ).filter((notification) => notification.statusId === proven.copyId)
    expect(await likes()).toHaveLength(1)

    const view = {
      uri: uriOf('3kproven'),
      cid: 'cid-3kproven',
      author: { did: MAYA_DID, handle: 'maya.bsky.social' },
      record: {
        $type: POST,
        text: 'A post',
        createdAt: '2026-11-01T00:00:00Z'
      },
      indexedAt: '2026-11-01T00:00:00Z'
    }
    vi.mocked(getPublicPosts).mockResolvedValue([view])
    vi.mocked(getPublicProfiles).mockResolvedValue([
      { did: SAM_DID, handle: 'sam.bsky.social' }
    ])
    await database.updateBlueskyNotificationsSeenAt({
      actorId: maya.id,
      seenAt: Date.parse('2026-11-01T00:00:00.000Z')
    })
    const agent: BlueskyAgent = {
      did: MAYA_DID,
      pdsUrl: 'https://pds.example.net/',
      get: vi.fn().mockResolvedValueOnce({
        notifications: [
          {
            uri: `at://${SAM_DID}/app.bsky.feed.like/3klike`,
            author: { did: SAM_DID, handle: 'sam.bsky.social' },
            reason: 'like',
            reasonSubject: view.uri,
            indexedAt: '2026-11-01T00:01:00.000Z'
          }
        ]
      }),
      post: vi.fn(),
      uploadBlob: vi.fn()
    }

    await syncBlueskyNotifications(database, maya, agent)

    expect(await likes()).toHaveLength(1)
  })
})
