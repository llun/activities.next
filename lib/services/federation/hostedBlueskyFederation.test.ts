import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { getMastodonStatus } from '@/lib/services/mastodon/getMastodonStatus'
import {
  canActorReadStatus,
  isStatusPubliclyReadable
} from '@/lib/services/statusAccess'
import { TEST_DOMAIN } from '@/lib/stub/const'
import {
  seedMergedBlueskyProfile,
  setHostedBlueskyPds,
  storeMergedBlueskyPost,
  storeMergedPair
} from '@/lib/stub/mergedBlueskyProfile'
import { StatusType } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

// Decision 3 lets a signed-out visitor read a hosted, active account's own
// Bluesky posts on the web and Mastodon read routes. Every federation surface
// keeps answering as before for those posts: they decide on
// isStatusPubliclyReadable and the default SQL (the ActivityPub outbox and its
// count, `replies` and its totalItems, boost addressing, oEmbed), and neither
// admits a Bluesky row, hosted or not.
describe('federation surfaces for a hosted account Bluesky post', () => {
  // The hosted accounts here are on a domain whose embedded PDS is on.
  let restorePds: () => void = () => undefined
  beforeAll(() => {
    restorePds = setHostedBlueskyPds({ [TEST_DOMAIN]: true })
  })
  afterAll(() => restorePds())

  const { database, db, prepare } = createTestDatabase()
  let maya: Awaited<ReturnType<typeof seedMergedBlueskyProfile>>
  const ids = {} as Record<string, string>
  const START = Date.UTC(2026, 10, 3, 9)

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    maya = await seedMergedBlueskyProfile(database, db, { username: 'maya' })
    const pair = await storeMergedPair(database, {
      ...maya,
      rkey: 'pair',
      createdAt: START
    })
    ids.P = pair.postId
    ids.Q = pair.copyId
    ids.reply = await storeMergedBlueskyPost(database, {
      ...maya,
      rkey: 'replytop',
      createdAt: START + 60_000,
      replyToStatusId: ids.P
    })
    ids.boost = `${maya.actorId}/statuses/boost-copy`
    await database.createAnnounce({
      id: ids.boost,
      actorId: maya.actorId,
      originalStatusId: ids.Q,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      createdAt: START + 120_000
    })
  })

  afterAll(async () => {
    await database.destroy()
  })

  it('marks the copy hosted, and still never publicly readable', async () => {
    const copy = await database.getStatus({ statusId: ids.Q })
    expect(copy?.blueskyHosted).toBe(true)
    expect(isStatusPubliclyReadable(copy!)).toBe(false)
    const boost = await database.getStatus({ statusId: ids.boost })
    expect(boost?.type).toBe(StatusType.enum.Announce)
    expect(isStatusPubliclyReadable(boost!)).toBe(false)
    // Signed out, the copy is readable (the account is active); its boost is not.
    await expect(
      canActorReadStatus({ database, status: copy!, currentActor: null })
    ).resolves.toBe(true)
    await expect(
      canActorReadStatus({ database, status: boost!, currentActor: null })
    ).resolves.toBe(false)
  })

  it('never serializes a boost of the copy for a missing viewer', async () => {
    const boost = await database.getStatus({ statusId: ids.boost })
    await expect(getMastodonStatus(database, boost!)).resolves.toBeNull()
    // The copy itself serializes, and the boost does for a signed-in viewer.
    const copy = await database.getStatus({ statusId: ids.Q })
    await expect(getMastodonStatus(database, copy!)).resolves.not.toBeNull()
    await expect(
      getMastodonStatus(database, boost!, maya.actorId)
    ).resolves.not.toBeNull()
  })

  it('resolves no viewer for a public fediverse boost', async () => {
    const boostId = `${maya.actorId}/statuses/boost-post`
    await database.createAnnounce({
      id: boostId,
      actorId: maya.actorId,
      originalStatusId: ids.P,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      createdAt: START + 180_000
    })
    try {
      const boost = await database.getStatus({ statusId: boostId })
      const actorReads = vi.spyOn(database, 'getActorFromId')
      try {
        await expect(
          getMastodonStatus(database, boost!, maya.blueskyActorId)
        ).resolves.not.toBeNull()
        // Only a Bluesky original needs the viewer before serializing.
        expect(
          actorReads.mock.calls.filter(
            ([params]) => params.id === maya.blueskyActorId
          )
        ).toEqual([])
      } finally {
        actorReads.mockRestore()
      }
    } finally {
      await database.deleteStatus({ statusId: boostId })
    }
  })

  it('keeps the boost of the copy out of the outbox page and its count', async () => {
    const page = await database.getActorStatuses({
      actorId: maya.actorId,
      publicOnly: true,
      limit: 30
    })
    expect(page.map((status) => status.id)).toEqual([ids.P])
    await expect(
      database.getActorStatusesCount({
        actorId: maya.actorId,
        publicOnly: true
      })
    ).resolves.toBe(1)
  })

  it('serves none of the Bluesky account posts or media through the default public read', async () => {
    await expect(
      database.getActorStatuses({
        actorId: maya.blueskyActorId,
        publicOnly: true,
        limit: 30
      })
    ).resolves.toEqual([])
    await expect(
      database.getAttachmentsForActor({
        actorId: maya.blueskyActorId,
        publicOnly: true
      })
    ).resolves.toEqual([])
  })

  it("keeps a hosted Bluesky reply out of the post's public replies and their count", async () => {
    await expect(
      database.getStatusReplies({ statusId: ids.P, publicOnly: true })
    ).resolves.toEqual([])
    await expect(
      database.getStatusRepliesCount({ statusId: ids.P, publicOnly: true })
    ).resolves.toBe(0)
  })
})
