import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { getStatusContext } from '@/lib/services/statuses/getStatusContext'
import { storeBlueskyPairThread } from '@/lib/stub/blueskyPairThread'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import type { Actor } from '@/lib/types/domain/actor'
import { StatusType } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

// The post page and the Mastodon context of a fediverse post that has a
// grouped Bluesky copy: one thread with both networks' replies.
describe('getStatusContext for a grouped Bluesky pair', () => {
  const { database, prepare } = createTestDatabase()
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
