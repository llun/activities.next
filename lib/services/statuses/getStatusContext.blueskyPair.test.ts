import { APP_RATE_LIMIT_KEY_PREFIX } from '@/lib/database/domains/rateLimit/types'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { getBlueskyAgent } from '@/lib/services/bluesky/agent'
import {
  BLUESKY_VIEWER_MODERATION_RATE_LIMIT,
  consumeBlueskyViewerModerationRead
} from '@/lib/services/bluesky/viewerModeration'
import { getStatusContext } from '@/lib/services/statuses/getStatusContext'
import { storeBlueskyPairThread } from '@/lib/stub/blueskyPairThread'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import {
  seedMergedBlueskyProfile,
  setHostedBlueskyPds,
  storeMergedBlueskyPost
} from '@/lib/stub/mergedBlueskyProfile'
import type { Actor } from '@/lib/types/domain/actor'
import { StatusType } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { logger } from '@/lib/utils/logger'

vi.mock('@/lib/services/bluesky/agent', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/services/bluesky/agent')>()),
  getBlueskyAgent: vi.fn()
}))

// The post page and the Mastodon context of a fediverse post that has a
// grouped Bluesky copy: one thread with both networks' replies.
describe('getStatusContext for a grouped Bluesky pair', () => {
  const { database, db, prepare } = createTestDatabase()
  const MAYA_DID = `did:plc:${'maya'.padEnd(24, 'm')}`
  let maya: Actor
  let noor: Actor
  let thread: Awaited<ReturnType<typeof storeBlueskyPairThread>>

  const createProfile = async (username: string) => {
    await database.createAccount({
      email: `${username}@${TEST_DOMAIN}`,
      username,
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: `priv-${username}`,
      publicKey: `pub-${username}`
    })
    return (await database.getActorFromId({
      id: `https://${TEST_DOMAIN}/users/${username}`
    })) as Actor
  }

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    maya = await createProfile('maya')
    noor = await createProfile('noor')
    await database.saveBlueskyAccount({
      actorId: maya.id,
      did: MAYA_DID,
      handle: 'maya.bsky.social',
      pdsUrl: 'https://pds.example.net/',
      authType: 'app_password',
      domainHandle: false
    })
    thread = await storeBlueskyPairThread(database, {
      ownerId: maya.id,
      ownerDid: MAYA_DID,
      replierId: noor.id,
      key: 'ctx',
      start: Date.parse('2026-11-01T08:00:00.000Z')
    })
  })

  afterAll(async () => {
    await database.destroy()
  })

  const shape = (
    descendants: Awaited<ReturnType<typeof getStatusContext>>['descendants']
  ) =>
    descendants.map((item) => [
      item.id,
      item.type === StatusType.enum.Announce ? '' : item.reply
    ])

  it.each([
    ['its author', () => maya],
    ['another signed-in user', () => noor]
  ])(
    'shows both networks’ replies under the post, in time order, to %s',
    async (_name, viewer) => {
      const context = await getStatusContext({
        database,
        statusId: thread.postId,
        currentActor: viewer()
      })
      // Each reply once; the Bluesky copy of the self-reply is left out and
      // its reply moves under the self-reply. `reply` is rewritten here only.
      expect(shape(context.descendants)).toEqual([
        [thread.unrepairedReplyId, thread.postId],
        [thread.firstBlueskyReplyId, thread.postId],
        [thread.fediverseReplyId, thread.postId],
        [thread.secondBlueskyReplyId, thread.postId],
        [thread.selfReplyId, thread.postId],
        [thread.replyToSelfCopyId, thread.selfReplyId]
      ])
      expect(context.hasMoreDescendants).toBe(false)
      const stored = await database.getStatus({
        statusId: thread.firstBlueskyReplyId,
        withReplies: false
      })
      expect(stored).toMatchObject({ reply: thread.copyId })
    }
  )

  describe('viewer moderation', () => {
    const get = vi.fn()
    beforeEach(() => {
      vi.mocked(getBlueskyAgent).mockResolvedValue({
        did: MAYA_DID,
        pdsUrl: 'https://pds.example.net/',
        get,
        post: vi.fn(),
        uploadBlob: vi.fn()
      })
    })
    afterEach(() => {
      get.mockReset()
      vi.mocked(getBlueskyAgent).mockReset()
    })

    it('filters only the linked viewer’s Bluesky replies while preserving fediverse and signed-out visibility', async () => {
      get.mockImplementation(async (nsid, params) =>
        nsid === 'app.bsky.actor.getPreferences'
          ? { preferences: [] }
          : {
              posts: params.uris.map((uri: string) => ({
                uri,
                author: { viewer: { muted: true } }
              }))
            }
      )
      const context = (currentActor: Actor | null) =>
        getStatusContext({ database, statusId: thread.postId, currentActor })
      expect(shape((await context(maya)).descendants)).toEqual([
        [thread.fediverseReplyId, thread.postId],
        [thread.selfReplyId, thread.postId]
      ])
      expect(
        get.mock.calls.filter(
          ([nsid]) => nsid === 'app.bsky.actor.getPreferences'
        )
      ).toHaveLength(1)
      vi.mocked(getBlueskyAgent).mockClear()
      expect((await context(noor)).descendants.map((row) => row.id)).toContain(
        thread.firstBlueskyReplyId
      )
      expect(shape((await context(null)).descendants)).toEqual([
        [thread.fediverseReplyId, thread.postId],
        [thread.selfReplyId, thread.postId]
      ])
      expect(getBlueskyAgent).not.toHaveBeenCalled()
    })

    it('keeps an opened muted reply and reads nothing for signed-out readers', async () => {
      const restore = setHostedBlueskyPds({ [TEST_DOMAIN]: true })
      try {
        const hosted = await seedMergedBlueskyProfile(database, db, {
          username: 'moderationhost'
        })
        const parent = await storeMergedBlueskyPost(database, {
          ...hosted,
          rkey: 'hostedparent',
          createdAt: Date.now() - 1000
        })
        const id = await storeMergedBlueskyPost(database, {
          ...hosted,
          rkey: 'hostedreply',
          createdAt: Date.now(),
          replyToStatusId: parent
        })
        get.mockImplementation(async (nsid, params) =>
          nsid === 'app.bsky.actor.getPreferences'
            ? { preferences: [] }
            : {
                posts: params.uris.map((uri: string) => ({
                  uri,
                  author: { did: hosted.did, viewer: { muted: true } }
                }))
              }
        )
        expect(
          (
            await getStatusContext({
              database,
              statusId: id,
              currentActor: maya
            })
          ).status?.id
        ).toBe(id)
        get.mockClear()
        expect(
          (await getStatusContext({ database, statusId: id })).status?.id
        ).toBe(id)
        expect(get).not.toHaveBeenCalled()
      } finally {
        restore()
      }
    })

    it('marks opened, ancestor and descendant posts once per URI, only in the linked viewer’s response', async () => {
      const requested: string[] = []
      get.mockImplementation(async (nsid, params) => {
        if (nsid === 'app.bsky.actor.getPreferences') return { preferences: [] }
        requested.push(...params.uris)
        return {
          posts: params.uris.map((uri: string) => ({
            uri,
            viewer: { replyDisabled: true }
          }))
        }
      })
      const context = await getStatusContext({
        database,
        statusId: thread.selfReplyCopyId,
        currentActor: maya
      })
      expect(context.status).toMatchObject({
        id: thread.selfReplyCopyId,
        blueskyReplyDisabled: true
      })
      expect(context.ancestors).toMatchObject([
        { id: thread.copyId, blueskyReplyDisabled: true }
      ])
      expect(context.descendants).toMatchObject([
        { id: thread.replyToSelfCopyId, blueskyReplyDisabled: true }
      ])
      expect(requested).toHaveLength(3)
      expect(
        await database.getStatus({
          statusId: thread.selfReplyCopyId,
          withReplies: false
        })
      ).not.toHaveProperty('blueskyReplyDisabled')
    })

    it('keeps the replies and skips further viewer reads after getPosts fails', async () => {
      get.mockRejectedValue(new Error('PDS unavailable'))
      const context = await getStatusContext({
        database,
        statusId: thread.copyId,
        currentActor: maya
      })
      expect(context.descendants.map((row) => row.id)).toContain(
        thread.firstBlueskyReplyId
      )
      expect(context.status).not.toHaveProperty('blueskyReplyDisabled')
      expect(
        get.mock.calls.filter(([nsid]) => nsid === 'app.bsky.feed.getPosts')
      ).toHaveLength(1)
    })

    it('keeps the replies and logs when the viewer’s agent cannot be prepared', async () => {
      const failure = new Error('session table unavailable')
      vi.mocked(getBlueskyAgent).mockRejectedValue(failure)
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
      try {
        const context = await getStatusContext({
          database,
          statusId: thread.copyId,
          currentActor: maya
        })
        expect(context.descendants.map((row) => row.id)).toContain(
          thread.firstBlueskyReplyId
        )
        expect(warn).toHaveBeenCalledWith(
          expect.objectContaining({ actorId: maya.id, err: failure })
        )
        expect(get).not.toHaveBeenCalled()
      } finally {
        warn.mockRestore()
      }
    })

    it('hides replies Bluesky leaves out for the viewer and marks the opened post', async () => {
      // getPosts leaves out posts behind a block either way.
      get.mockImplementation(async (nsid) =>
        nsid === 'app.bsky.actor.getPreferences'
          ? { preferences: [] }
          : { posts: [] }
      )
      const mine = await getStatusContext({
        database,
        statusId: thread.copyId,
        currentActor: maya
      })
      expect(mine.status).toMatchObject({
        id: thread.copyId,
        blueskyReplyDisabled: true
      })
      expect(mine.descendants.map((row) => row.id)).not.toContain(
        thread.firstBlueskyReplyId
      )
      vi.mocked(getBlueskyAgent).mockResolvedValue(null)
      expect(
        (
          await getStatusContext({
            database,
            statusId: thread.copyId,
            currentActor: noor
          })
        ).descendants.map((row) => row.id)
      ).toContain(thread.firstBlueskyReplyId)
    })

    it('waits for the viewer reads once per thread, not once per batch', async () => {
      let calls = 0
      get.mockImplementation(async (nsid) => {
        if (nsid === 'app.bsky.actor.getPreferences') return { preferences: [] }
        calls++
        return new Promise(() => {})
      })
      vi.useFakeTimers({ shouldAdvanceTime: true })
      try {
        const pending = getStatusContext({
          database,
          statusId: thread.copyId,
          currentActor: maya
        })
        await vi.advanceTimersByTimeAsync(3_000)
        const context = await pending
        expect(calls).toBe(1)
        expect(context.descendants.map((row) => row.id)).toContain(
          thread.firstBlueskyReplyId
        )
      } finally {
        vi.useRealTimers()
      }
    })

    it('keeps an opened post the viewer hid, as local mutes do', async () => {
      const uri = `at://${MAYA_DID}/app.bsky.feed.post/ctxq`
      get.mockImplementation(async (nsid) =>
        nsid === 'app.bsky.actor.getPreferences'
          ? {
              preferences: [
                { $type: 'app.bsky.actor.defs#hiddenPostsPref', items: [uri] }
              ]
            }
          : { posts: [{ uri }] }
      )
      expect(
        (
          await getStatusContext({
            database,
            statusId: thread.copyId,
            currentActor: maya
          })
        ).status?.id
      ).toBe(thread.copyId)
      expect(
        (
          await getStatusContext({
            database,
            statusId: thread.copyId,
            currentActor: noor
          })
        ).status?.id
      ).toBe(thread.copyId)
    })

    it('stops reading with the viewer’s session once their budget is spent', async () => {
      try {
        get.mockImplementation(async (nsid, params) =>
          nsid === 'app.bsky.actor.getPreferences'
            ? { preferences: [] }
            : {
                posts: params.uris.map((uri: string) => ({
                  uri,
                  author: { viewer: { muted: true } }
                }))
              }
        )
        for (
          let index = 0;
          index < BLUESKY_VIEWER_MODERATION_RATE_LIMIT.limit;
          index++
        ) {
          await consumeBlueskyViewerModerationRead(database, maya.id)
        }
        const context = await getStatusContext({
          database,
          statusId: thread.postId,
          currentActor: maya
        })
        expect(get).not.toHaveBeenCalled()
        expect(context.descendants.map((row) => row.id)).toContain(
          thread.firstBlueskyReplyId
        )
      } finally {
        await db
          .deleteFrom('rateLimit')
          .where(
            'key',
            'like',
            `${APP_RATE_LIMIT_KEY_PREFIX}bluesky-viewer-moderation:%`
          )
          .execute()
      }
    })
  })

  it('keeps the walk’s limit across both lists', async () => {
    const context = await getStatusContext({
      database,
      statusId: thread.postId,
      currentActor: maya,
      descendantsLimit: 3
    })
    // The self-thread is reserved first, then the post's own replies; the
    // copy's replies are left for "Load more replies".
    expect(shape(context.descendants)).toEqual([
      [thread.unrepairedReplyId, thread.postId],
      [thread.fediverseReplyId, thread.postId],
      [thread.selfReplyId, thread.postId]
    ])
    expect(context.hasMoreDescendants).toBe(true)
  })

  it('leaves out a non-Bluesky status that names the copy as its parent', async () => {
    const crafted = await storeBlueskyPairThread(database, {
      ownerId: maya.id,
      ownerDid: MAYA_DID,
      replierId: noor.id,
      key: 'crafted',
      start: Date.parse('2026-11-02T08:00:00.000Z')
    })
    // An ActivityPub note claiming the copy's bsky.app id as its inReplyTo.
    const claimId = `${noor.id}/statuses/crafted-claim`
    await database.createNote({
      id: claimId,
      url: claimId,
      actorId: noor.id,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      text: '<p>Not a Bluesky reply</p>',
      reply: crafted.copyId,
      createdAt: Date.parse('2026-11-02T08:01:30.000Z')
    })
    const context = await getStatusContext({
      database,
      statusId: crafted.postId,
      currentActor: maya
    })
    const ids = context.descendants.map((item) => item.id)
    expect(ids).not.toContain(claimId)
    expect(ids).toContain(crafted.firstBlueskyReplyId)
  })

  it.each([
    [
      'muted',
      () =>
        database.createMute({
          actorId: noor.id,
          targetActorId: thread.samId,
          notifications: true,
          endsAt: null
        }),
      () =>
        database.deleteMute({ actorId: noor.id, targetActorId: thread.samId })
    ],
    [
      'blocked',
      () =>
        database.createBlock({
          actorId: noor.id,
          targetActorId: thread.samId,
          uri: `${noor.id}#blocks/sam`
        }),
      () =>
        database.deleteBlock({ actorId: noor.id, targetActorId: thread.samId })
    ]
  ])(
    'leaves out the replies of a %s Bluesky account',
    async (_name, hide, unhide) => {
      await hide()
      try {
        const context = await getStatusContext({
          database,
          statusId: thread.postId,
          currentActor: noor
        })
        expect(shape(context.descendants)).toEqual([
          [thread.fediverseReplyId, thread.postId],
          [thread.selfReplyId, thread.postId]
        ])
      } finally {
        await unhide()
      }
    }
  )

  it('shows only the Bluesky thread when the copy is opened', async () => {
    const context = await getStatusContext({
      database,
      statusId: thread.copyId,
      currentActor: noor
    })
    expect(shape(context.descendants)).toEqual([
      [thread.firstBlueskyReplyId, thread.copyId],
      [thread.secondBlueskyReplyId, thread.copyId],
      [thread.selfReplyCopyId, thread.copyId],
      [thread.replyToSelfCopyId, thread.selfReplyCopyId]
    ])
  })

  it('shows no Bluesky reply signed out', async () => {
    const context = await getStatusContext({
      database,
      statusId: thread.postId,
      currentActor: null
    })
    expect(shape(context.descendants)).toEqual([
      [thread.fediverseReplyId, thread.postId],
      [thread.selfReplyId, thread.postId]
    ])
  })

  it('keeps the copy’s replies apart once the pair is no longer grouped', async () => {
    const { database: splitDatabase, prepare: prepareSplit } =
      createTestDatabase()
    await prepareSplit()
    await splitDatabase.migrate()
    try {
      await splitDatabase.createAccount({
        email: `maya@${TEST_DOMAIN}`,
        username: 'maya',
        passwordHash: TEST_PASSWORD_HASH,
        domain: TEST_DOMAIN,
        privateKey: 'priv-maya',
        publicKey: 'pub-maya'
      })
      // No linked account holds the DID (unlinked): not a grouped pair.
      const split = await storeBlueskyPairThread(splitDatabase, {
        ownerId: maya.id,
        ownerDid: MAYA_DID,
        replierId: maya.id,
        key: 'split',
        start: Date.parse('2026-11-01T08:00:00.000Z')
      })
      const context = await getStatusContext({
        database: splitDatabase,
        statusId: split.postId,
        currentActor: maya
      })
      expect(shape(context.descendants)).toEqual([
        [split.unrepairedReplyId, split.postId],
        [split.fediverseReplyId, split.postId],
        [split.selfReplyId, split.postId]
      ])
    } finally {
      await splitDatabase.destroy()
    }
  })
})
