import crypto from 'node:crypto'

import { createLocalAnnounce } from '@/lib/actions/announce'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import {
  BlueskyRequestError,
  BlueskySessionChangedError,
  BlueskySessionEndedError,
  getBlueskyAgent
} from '@/lib/services/bluesky/agent'
import {
  getPublicPosts,
  getPublicProfile
} from '@/lib/services/bluesky/appview'
import { syncBlueskyNotifications } from '@/lib/services/bluesky/notifications'
import {
  blueskyActorId,
  blueskyPostId,
  parseBlueskyPostView,
  storeBlueskyPostView
} from '@/lib/services/bluesky/records'
import { syncBlueskyHome } from '@/lib/services/bluesky/sync'
import { storeBlueskyPairThread } from '@/lib/stub/blueskyPairThread'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import type { Actor } from '@/lib/types/domain/actor'
import { FollowStatus } from '@/lib/types/domain/follow'

vi.mock('@/lib/services/bluesky/agent', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/services/bluesky/agent')>()),
  getBlueskyAgent: vi.fn()
}))
vi.mock('@/lib/services/bluesky/appview', () => ({
  getPublicPosts: vi.fn(),
  getPublicProfile: vi.fn()
}))
vi.mock('@/lib/services/bluesky/notifications', () => ({
  syncBlueskyNotifications: vi.fn()
}))

// A DID the strict did:plc pattern accepts.
const did = (name: string) => `did:plc:${name.padEnd(24, 'a')}`

const author = (name: string) => ({
  did: did(name),
  handle: `${name}.bsky.social`,
  displayName: name.toUpperCase(),
  avatar: `https://cdn.bsky.app/${name}.jpg`
})

const postView = (
  name: string,
  rkey: string,
  {
    text = `post ${rkey}`,
    createdAt = '2026-01-01T00:00:00.000Z',
    reply,
    ...rest
  }: {
    text?: string
    createdAt?: string
    embed?: unknown
    reply?: unknown
  } = {}
) => ({
  uri: `at://${did(name)}/app.bsky.feed.post/${rkey}`,
  cid: `cid-${rkey}`,
  author: author(name),
  record: { $type: 'app.bsky.feed.post', text, createdAt, reply },
  indexedAt: createdAt,
  ...rest
})

// What the public AppView answers for each post uri.
const appView = new Map<string, unknown>()
const publish = (...views: { uri: string }[]) => {
  for (const view of views) appView.set(view.uri, view)
}

describe('syncBlueskyHome', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  let actor: Actor
  const get = vi.fn()
  const prefsGet = vi.fn()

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
    // A second local user, whose own cross-post is just a Bluesky post to the
    // reader.
    await database.createAccount({
      email: `other@${TEST_DOMAIN}`,
      username: 'other',
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: 'privateKey-other',
      publicKey: 'publicKey-other'
    })
    await database.saveBlueskyAccount({
      actorId: actor.id,
      did: 'did:plc:reader',
      handle: 'reader.bsky.social',
      pdsUrl: 'https://pds.example.net/',
      authType: 'app_password',
      domainHandle: false
    })
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(() => {
    get.mockReset()
    prefsGet.mockReset()
    prefsGet.mockResolvedValue({ preferences: [] })
    vi.mocked(syncBlueskyNotifications).mockReset()
    vi.mocked(syncBlueskyNotifications).mockResolvedValue(undefined)
    vi.mocked(getPublicPosts).mockImplementation(async (uris) =>
      uris.flatMap((uri) => (appView.has(uri) ? [appView.get(uri)] : []))
    )
    vi.mocked(getBlueskyAgent).mockResolvedValue({
      did: 'did:plc:reader',
      pdsUrl: 'https://pds.example.net/',
      get: (nsid: string, params?: unknown) =>
        nsid === 'app.bsky.actor.getPreferences'
          ? prefsGet(nsid, params)
          : get(nsid, params),
      post: vi.fn(),
      uploadBlob: vi.fn()
    })
  })

  const homeStatusIds = async (targetActorId = actor.id) =>
    (
      await testDb.db
        .selectFrom('timelines')
        .select('statusId')
        .where('actorId', '=', targetActorId)
        .where('timeline', '=', 'main')
        .execute()
    ).map((row) => row.statusId)

  const account = () => database.getBlueskyAccount({ actorId: actor.id })

  it('stores the authors and posts, oldest first, and adds them to Home', async () => {
    const newer = postView('alice', 'a2', {
      text: 'newer',
      createdAt: '2026-01-02T00:00:00.000Z',
      embed: {
        $type: 'app.bsky.embed.images#view',
        images: [
          {
            fullsize: 'https://cdn.bsky.app/full.jpg',
            thumb: 'https://cdn.bsky.app/thumb.jpg',
            alt: 'A cat'
          }
        ]
      }
    })
    const older = postView('bob', 'b1', { text: 'older' })
    // A post dated ahead of this server's clock.
    const future = postView('bob', 'b2', {
      createdAt: '2999-01-01T00:00:00.000Z'
    })
    publish(newer, older, future)
    get.mockResolvedValue({
      feed: [{ post: future }, { post: newer }, { post: older }]
    })

    const before = Date.now()
    await syncBlueskyHome(database, actor)

    expect(get).toHaveBeenCalledWith('app.bsky.feed.getTimeline', {
      limit: 50,
      cursor: undefined
    })
    const aliceId = blueskyActorId(did('alice'))
    expect(
      await database.getMastodonActorFromId({ id: aliceId })
    ).toMatchObject({
      acct: 'alice.bsky.social@bsky.app',
      display_name: 'ALICE',
      avatar: 'https://cdn.bsky.app/alice.jpg'
    })
    const newerId = blueskyPostId(did('alice'), 'a2')
    expect(
      await database.getBlueskyRecordByUri({ uri: newer.uri })
    ).toMatchObject({ statusId: newerId, cid: 'cid-a2' })
    const status = await database.getStatus({ statusId: newerId })
    expect(status).toMatchObject({
      actorId: aliceId,
      text: '<p>newer</p>',
      createdAt: Date.parse('2026-01-02T00:00:00.000Z')
    })
    expect(status?.type === 'Note' && status.attachments).toMatchObject([
      { url: 'https://cdn.bsky.app/full.jpg', name: 'A cat' }
    ])
    const futureStatus = await database.getStatus({
      statusId: blueskyPostId(did('bob'), 'b2')
    })
    expect(futureStatus?.createdAt).toBeLessThanOrEqual(Date.now())

    expect((await homeStatusIds()).sort()).toEqual(
      [
        blueskyPostId(did('bob'), 'b1'),
        newerId,
        blueskyPostId(did('bob'), 'b2')
      ].sort()
    )
    const synced = await account()
    expect(synced?.lastSyncedAt).toBeGreaterThanOrEqual(before)
    expect(synced?.syncError).toBeNull()
  })

  it('stores what the AppView says, not what the PDS says', async () => {
    const real = postView('mallory', 'm1', { text: 'the real post' })
    publish(real)
    const forged = {
      ...real,
      author: { ...author('mallory'), displayName: 'Forged name' },
      record: { ...real.record, text: 'forged text' },
      embed: {
        $type: 'app.bsky.embed.images#view',
        images: [{ fullsize: 'https://evil.example/x.jpg' }]
      }
    }
    // Named by the PDS but not returned by the AppView (deleted, blocked).
    const missing = postView('mallory', 'm2', { text: 'never published' })
    get.mockResolvedValue({ feed: [{ post: missing }, { post: forged }] })

    await syncBlueskyHome(database, actor)

    const statusId = blueskyPostId(did('mallory'), 'm1')
    const status = await database.getStatus({ statusId })
    expect(status).toMatchObject({ text: '<p>the real post</p>' })
    expect(status?.type === 'Note' && status.attachments).toEqual([])
    expect(
      await database.getMastodonActorFromId({
        id: blueskyActorId(did('mallory'))
      })
    ).toMatchObject({ display_name: 'MALLORY' })
    expect(
      await database.getBlueskyRecordByUri({ uri: missing.uri })
    ).toBeNull()
    expect(await homeStatusIds()).toContain(statusId)
    expect(await homeStatusIds()).not.toContain(
      blueskyPostId(did('mallory'), 'm2')
    )
  })

  it("stops at a post already in this actor's Home", async () => {
    publish(postView('alice', 'a3'), postView('alice', 'a0'))
    get.mockResolvedValueOnce({
      feed: [
        { post: postView('alice', 'a3') },
        { post: postView('alice', 'a2') },
        { post: postView('alice', 'a0') }
      ],
      cursor: 'next'
    })

    await syncBlueskyHome(database, actor)

    expect(get).toHaveBeenCalledTimes(1)
    expect(await homeStatusIds()).toContain(blueskyPostId(did('alice'), 'a3'))
    expect(
      await database.getBlueskyRecordByUri({
        uri: postView('alice', 'a0').uri
      })
    ).toBeNull()
  })

  it('stores again an edited post already in Home on the page where it stops', async () => {
    publish(postView('edith', 'e1'))
    get.mockResolvedValueOnce({ feed: [{ post: postView('edith', 'e1') }] })
    await syncBlueskyHome(database, actor)
    const statusId = blueskyPostId(did('edith'), 'e1')
    expect(await homeStatusIds()).toContain(statusId)

    // Edited on Bluesky: the same uri, a new cid and editedAt.
    const edited = {
      ...postView('edith', 'e1', { text: 'post e1, edited' }),
      cid: 'cid-e1-v2',
      editedAt: '2026-01-02T00:00:00.000Z'
    }
    publish(postView('edith', 'e2'), edited)
    get.mockResolvedValueOnce({
      feed: [
        { post: postView('edith', 'e2') },
        { post: edited },
        // Not a post uri: never sent to the AppView.
        { post: { uri: 'not-an-at-uri', editedAt: edited.editedAt } }
      ],
      cursor: 'next'
    })
    await syncBlueskyHome(database, actor)

    expect(vi.mocked(getPublicPosts).mock.calls.flat(2)).not.toContain(
      'not-an-at-uri'
    )

    expect(get).toHaveBeenCalledTimes(2)
    const status = await database.getStatus({ statusId })
    expect(status && 'text' in status ? status.text : null).toContain(
      'post e1, edited'
    )
    expect(status?.edits).toHaveLength(1)
  })

  it("does not stop at a post another actor's sync stored", async () => {
    await database.createAccount({
      email: `second@${TEST_DOMAIN}`,
      username: 'second',
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: 'privateKey-second',
      publicKey: 'publicKey-second'
    })
    const second = (await database.getActorFromId({
      id: `https://${TEST_DOMAIN}/users/second`
    })) as Actor
    await database.saveBlueskyAccount({
      actorId: second.id,
      did: 'did:plc:second',
      handle: 'second.bsky.social',
      pdsUrl: 'https://pds.example.net/',
      authType: 'app_password',
      domainHandle: false
    })
    // a2 and a3 are stored rows and in the first reader's Home already.
    get.mockResolvedValueOnce({
      feed: [
        { post: postView('alice', 'a3') },
        { post: postView('alice', 'a2') },
        { post: postView('alice', 'a0') }
      ]
    })

    await syncBlueskyHome(database, second)

    const home = (
      await testDb.db
        .selectFrom('timelines')
        .select('statusId')
        .where('actorId', '=', second.id)
        .where('timeline', '=', 'main')
        .execute()
    ).map((row) => row.statusId)
    expect(home.sort()).toEqual(
      ['a0', 'a2', 'a3'].map((rkey) => blueskyPostId(did('alice'), rkey)).sort()
    )
  })

  it('skips a post that cannot be stored and stores the rest', async () => {
    const broken = postView('ivan', 'i1')
    const fine = postView('ivan', 'i2')
    publish(broken, fine)
    get.mockResolvedValue({ feed: [{ post: fine }, { post: broken }] })
    const upsert = database.upsertBlueskyPost
    const spy = vi
      .spyOn(database, 'upsertBlueskyPost')
      .mockImplementation(async (params) => {
        if (params.uri === broken.uri) throw new Error('value too long')
        return upsert(params)
      })
    try {
      await syncBlueskyHome(database, actor)
    } finally {
      spy.mockRestore()
    }

    const home = await homeStatusIds()
    expect(home).toContain(blueskyPostId(did('ivan'), 'i2'))
    expect(home).not.toContain(blueskyPostId(did('ivan'), 'i1'))
    expect((await account())?.syncError).toBeNull()

    // Never in Home, so the next sync does not stop before it.
    get.mockResolvedValue({ feed: [{ post: broken }] })
    await syncBlueskyHome(database, actor)
    expect(await homeStatusIds()).toContain(blueskyPostId(did('ivan'), 'i1'))
  })

  it('reads at most 50 items a page and 150 in all, whatever the PDS returns', async () => {
    let page = 0
    get.mockImplementation(async () => {
      page++
      return {
        feed: Array.from({ length: 60 }, (_, index) => ({
          post: postView('judy', `p${page}x${index}`)
        })),
        cursor: `p${page}`
      }
    })
    vi.mocked(getPublicPosts).mockClear()

    await syncBlueskyHome(database, actor)

    expect(get).toHaveBeenCalledTimes(3)
    const uris = vi.mocked(getPublicPosts).mock.calls[0][0]
    expect(uris).toHaveLength(150)
    expect(uris).not.toContain(postView('judy', 'p1x50').uri)
  })

  it('skips the run while another sync of the same actor holds its lock', async () => {
    const lockKey = `bluesky-sync:${crypto.createHash('sha256').update(actor.id).digest('hex')}`
    const lock = await database.acquireImportLock({ lockKey, ttlMs: 60_000 })
    expect(lock).not.toBeNull()
    get.mockResolvedValue({ feed: [] })
    try {
      await syncBlueskyHome(database, actor)
      expect(get).not.toHaveBeenCalled()
    } finally {
      await database.releaseImportLock({
        lockKey,
        token: lock?.token as string
      })
    }

    await syncBlueskyHome(database, actor)
    expect(get).toHaveBeenCalledTimes(1)
    // Released after the run.
    const again = await database.acquireImportLock({ lockKey, ttlMs: 60_000 })
    expect(again).not.toBeNull()
    await database.releaseImportLock({
      lockKey,
      token: again?.token as string
    })
  })

  it('reads at most three pages', async () => {
    let page = 0
    get.mockImplementation(async () => {
      page++
      return {
        feed: [{ post: postView('carol', `c${page}`) }],
        cursor: `p${page}`
      }
    })

    await syncBlueskyHome(database, actor)

    expect(get).toHaveBeenCalledTimes(3)
    expect(get).toHaveBeenLastCalledWith('app.bsky.feed.getTimeline', {
      limit: 50,
      cursor: 'p2'
    })
  })

  it('stores the parent of a reply first and links the reply to it', async () => {
    const parent = postView('dave', 'd1')
    const reply = postView('erin', 'e1', {
      reply: { root: { uri: parent.uri }, parent: { uri: parent.uri } }
    })
    publish(parent, reply)
    // The PDS's reply context is not used: the parent comes from the
    // AppView's record of the reply.
    get.mockResolvedValue({
      feed: [{ post: reply, reply: { parent: postView('zed', 'z1') } }]
    })

    await syncBlueskyHome(database, actor)

    const parentId = blueskyPostId(did('dave'), 'd1')
    expect(
      await database.getStatus({
        statusId: blueskyPostId(did('erin'), 'e1')
      })
    ).toMatchObject({ reply: parentId })
    expect(await database.getStatus({ statusId: parentId })).not.toBeNull()
    // Only the feed item itself goes to Home.
    expect(await homeStatusIds()).not.toContain(parentId)
    expect(
      await database.getBlueskyRecordByUri({ uri: postView('zed', 'z1').uri })
    ).toBeNull()
  })

  it("stores the user's own cross-post in Home like any post, and keeps a reply to it under the copy", async () => {
    const localId = `${actor.id}/statuses/crossposted-home`
    await database.createNote({
      id: localId,
      url: localId,
      actorId: actor.id,
      to: ['https://www.w3.org/ns/activitystreams#Public'],
      cc: [],
      text: 'Local post'
    })
    const copy = postView('copy', 'c1', { text: 'Local post' })
    await database.claimBlueskyCrosspost({
      statusId: localId,
      actorId: actor.id
    })
    const attemptId = await database.beginBlueskyCrosspostAttempt({
      statusId: localId
    })
    await database.markBlueskyCrosspostPosted({
      statusId: localId,
      attemptId: attemptId!,
      uri: copy.uri,
      cid: copy.cid
    })
    const reply = postView('gina', 'g1', {
      reply: { root: { uri: copy.uri }, parent: { uri: copy.uri } }
    })
    publish(copy, reply)
    get.mockResolvedValue({ feed: [{ post: reply }, { post: copy }] })

    await syncBlueskyHome(database, actor)

    // The copy is the account's own Bluesky post: stored and in Home (the
    // Bluesky view shows it; the mixed Home groups it with the local post).
    expect(
      await database.getBlueskyRecordByUri({ uri: copy.uri })
    ).toMatchObject({ statusId: blueskyPostId(did('copy'), 'c1') })
    const replyId = blueskyPostId(did('gina'), 'g1')
    expect(await homeStatusIds()).toContain(replyId)
    expect(await homeStatusIds()).toContain(blueskyPostId(did('copy'), 'c1'))
    expect(await database.getStatus({ statusId: replyId })).toMatchObject({
      reply: blueskyPostId(did('copy'), 'c1')
    })
    // A Bluesky reply is for signed-in viewers: the local post's public
    // reply count does not include it.
    expect(await database.getStatusRepliesCount({ statusId: localId })).toBe(0)
    // Nor does deleting it take a local reply off the count.
    await database.createNote({
      id: `${localId}/local-reply`,
      url: `${localId}/local-reply`,
      actorId: actor.id,
      to: ['https://www.w3.org/ns/activitystreams#Public'],
      cc: [],
      text: 'Local reply',
      reply: localId
    })
    expect(await database.getStatusRepliesCount({ statusId: localId })).toBe(1)
    await database.deleteStatus({ statusId: replyId })
    expect(await database.getStatusRepliesCount({ statusId: localId })).toBe(1)
  })

  it("stores the user's own copy as the parent of a reply, whoever syncs it", async () => {
    const localId = `${actor.id}/statuses/crossposted-parent`
    await database.createNote({
      id: localId,
      url: localId,
      actorId: actor.id,
      to: ['https://www.w3.org/ns/activitystreams#Public'],
      cc: [],
      text: 'Local post'
    })
    const copy = postView('copy', 'cp1', { text: 'Local post' })
    await database.claimBlueskyCrosspost({
      statusId: localId,
      actorId: actor.id
    })
    const attemptId = await database.beginBlueskyCrosspostAttempt({
      statusId: localId
    })
    await database.markBlueskyCrosspostPosted({
      statusId: localId,
      attemptId: attemptId!,
      uri: copy.uri,
      cid: copy.cid
    })
    const reply = postView('gina', 'gp1', {
      reply: { root: { uri: copy.uri }, parent: { uri: copy.uri } }
    })
    // Only the reply is in Home; its parent comes from the AppView.
    publish(copy, reply)
    get.mockResolvedValue({ feed: [{ post: reply }] })

    await syncBlueskyHome(database, actor)

    const copyId = blueskyPostId(did('copy'), 'cp1')
    expect(
      await database.getBlueskyRecordByUri({ uri: copy.uri })
    ).toMatchObject({ statusId: copyId })
    expect(
      await database.getStatus({ statusId: blueskyPostId(did('gina'), 'gp1') })
    ).toMatchObject({ reply: copyId })
    expect(await homeStatusIds()).not.toContain(copyId)
  })

  it('neither counts nor uncounts a Bluesky reply stored under the local post', async () => {
    // The shape before replies named the copy: `reply` is the local post.
    const thread = await storeBlueskyPairThread(database, {
      ownerId: actor.id,
      ownerDid: did('reader'),
      replierId: actor.id,
      key: 'count',
      start: Date.parse('2026-11-01T08:00:00.000Z')
    })
    // The fediverse reply and the self-reply only.
    expect(
      await database.getStatusRepliesCount({ statusId: thread.postId })
    ).toBe(2)
    await database.deleteStatus({ statusId: thread.unrepairedReplyId })
    expect(
      await database.getStatusRepliesCount({ statusId: thread.postId })
    ).toBe(2)
  })

  it("keeps another local user's cross-post in Home", async () => {
    const otherActorId = `https://${TEST_DOMAIN}/users/other`
    const otherLocalId = `${otherActorId}/statuses/crossposted-other`
    await database.createNote({
      id: otherLocalId,
      url: otherLocalId,
      actorId: otherActorId,
      to: ['https://www.w3.org/ns/activitystreams#Public'],
      cc: [],
      text: 'Other local post'
    })
    const copy = postView('othercopy', 'o1', { text: 'Other local post' })
    await database.claimBlueskyCrosspost({
      statusId: otherLocalId,
      actorId: otherActorId
    })
    const attemptId = await database.beginBlueskyCrosspostAttempt({
      statusId: otherLocalId
    })
    await database.markBlueskyCrosspostPosted({
      statusId: otherLocalId,
      attemptId: attemptId!,
      uri: copy.uri,
      cid: copy.cid
    })
    publish(copy)
    get.mockResolvedValue({ feed: [{ post: copy }] })

    await syncBlueskyHome(database, actor)

    // The reader follows the Bluesky author, so the copy is a post to them.
    expect(await homeStatusIds()).toContain(
      blueskyPostId(did('othercopy'), 'o1')
    )
  })

  it("stores the parent of a reply to another local user's cross-post", async () => {
    const otherActorId = `https://${TEST_DOMAIN}/users/other`
    const otherLocalId = `${otherActorId}/statuses/crossposted-parent`
    await database.createNote({
      id: otherLocalId,
      url: otherLocalId,
      actorId: otherActorId,
      to: ['https://www.w3.org/ns/activitystreams#Public'],
      cc: [],
      text: 'Other parent'
    })
    const copy = postView('otherparent', 'p1', { text: 'Other parent' })
    await database.claimBlueskyCrosspost({
      statusId: otherLocalId,
      actorId: otherActorId
    })
    const attemptId = await database.beginBlueskyCrosspostAttempt({
      statusId: otherLocalId
    })
    await database.markBlueskyCrosspostPosted({
      statusId: otherLocalId,
      attemptId: attemptId!,
      uri: copy.uri,
      cid: copy.cid
    })
    const reply = postView('gina', 'g2', {
      reply: { root: { uri: copy.uri }, parent: { uri: copy.uri } }
    })
    publish(copy, reply)
    get.mockResolvedValue({ feed: [{ post: reply }] })

    await syncBlueskyHome(database, actor)

    // Another user's cross-post is stored like any other parent, not skipped.
    expect(
      await database.getBlueskyRecordByUri({ uri: copy.uri })
    ).not.toBeNull()
  })

  it('shows the original post of a repost, dated at the repost, and does not stop at one already stored', async () => {
    const reposted = postView('frank', 'f1')
    const notAPost = {
      ...postView('frank', 'f9'),
      record: { $type: 'app.bsky.feed.like' }
    }
    publish(reposted, postView('frank', 'f0'), notAPost)
    const repostedAt = '2026-03-01T00:00:00.000Z'
    get.mockResolvedValue({
      feed: [
        {
          post: reposted,
          reason: {
            $type: 'app.bsky.feed.defs#reasonRepost',
            by: author('gina'),
            indexedAt: repostedAt
          }
        },
        // Stored by the first test: a repost of it must not end the walk.
        {
          post: postView('alice', 'a2'),
          reason: {
            $type: 'app.bsky.feed.defs#reasonRepost',
            by: author('gina')
          }
        },
        { post: postView('frank', 'f0') },
        // Not a post: skipped.
        { post: notAPost }
      ]
    })

    await syncBlueskyHome(database, actor)

    const home = await homeStatusIds()
    expect(home).toContain(blueskyPostId(did('frank'), 'f1'))
    expect(home).toContain(blueskyPostId(did('frank'), 'f0'))
    expect(home).not.toContain(blueskyPostId(did('frank'), 'f9'))
    expect(
      await database.getStatus({
        statusId: blueskyPostId(did('frank'), 'f1')
      })
    ).toMatchObject({ actorId: blueskyActorId(did('frank')) })
    const row = await testDb.db
      .selectFrom('timelines')
      .select('createdAt')
      .where('actorId', '=', actor.id)
      .where('statusId', '=', blueskyPostId(did('frank'), 'f1'))
      .executeTakeFirst()
    expect(Number(row?.createdAt)).toBe(Date.parse(repostedAt))
  })

  it('stores a reply whose parent cannot be stored', async () => {
    const parent = postView('kate', 'k1')
    const reply = postView('liam', 'l1', {
      reply: { root: { uri: parent.uri }, parent: { uri: parent.uri } }
    })
    publish(parent, reply)
    get.mockResolvedValue({ feed: [{ post: reply }] })
    const upsert = database.upsertBlueskyPost
    const spy = vi
      .spyOn(database, 'upsertBlueskyPost')
      .mockImplementation(async (params) => {
        if (params.uri === parent.uri) throw new Error('value too long')
        return upsert(params)
      })
    try {
      await syncBlueskyHome(database, actor)
    } finally {
      spy.mockRestore()
    }

    expect(await homeStatusIds()).toContain(blueskyPostId(did('liam'), 'l1'))
    expect(
      await database.getStatus({ statusId: blueskyPostId(did('kate'), 'k1') })
    ).toBeNull()
    expect((await account())?.syncError).toBeNull()
  })

  it('dates a repost from the future at now in Home', async () => {
    const reposted = postView('mona', 'm1')
    publish(reposted)
    get.mockResolvedValue({
      feed: [
        {
          post: reposted,
          reason: {
            $type: 'app.bsky.feed.defs#reasonRepost',
            by: author('gina'),
            indexedAt: '2999-01-01T00:00:00.000Z'
          }
        }
      ]
    })

    await syncBlueskyHome(database, actor)

    const row = await testDb.db
      .selectFrom('timelines')
      .select('createdAt')
      .where('actorId', '=', actor.id)
      .where('statusId', '=', blueskyPostId(did('mona'), 'm1'))
      .executeTakeFirst()
    expect(row).toBeDefined()
    expect(Number(row?.createdAt)).toBeLessThanOrEqual(Date.now())
  })

  it('records an ended session without throwing', async () => {
    const lastSyncedAt = (await account())?.lastSyncedAt
    get.mockRejectedValue(new BlueskySessionEndedError())

    await expect(syncBlueskyHome(database, actor)).resolves.toBeUndefined()

    expect(await account()).toMatchObject({
      lastSyncedAt,
      syncError: 'Bluesky ended this session.'
    })
  })

  it('records any other failure as a short message without throwing', async () => {
    get.mockRejectedValue(
      new BlueskyRequestError('app.bsky.feed.getTimeline', 502, 'Upstream')
    )
    await syncBlueskyHome(database, actor)
    expect((await account())?.syncError).toBe(
      'Bluesky refused the request (502). Trying again in a few minutes.'
    )

    get.mockRejectedValue(new Error('socket hang up'))
    await syncBlueskyHome(database, actor)
    expect((await account())?.syncError).toBe(
      'Home sync failed. Trying again in a few minutes.'
    )

    // The next good sync clears it.
    get.mockResolvedValue({ feed: [] })
    await syncBlueskyHome(database, actor)
    expect((await account())?.syncError).toBeNull()
  })

  it('records no error when the account was relinked during the run', async () => {
    await database.updateBlueskyAccountSync({
      actorId: actor.id,
      syncError: null
    })
    const update = vi.spyOn(database, 'updateBlueskyAccountSync')
    get.mockRejectedValue(new BlueskySessionChangedError())

    try {
      await expect(syncBlueskyHome(database, actor)).resolves.toBeUndefined()
    } finally {
      update.mockRestore()
    }

    expect(update).not.toHaveBeenCalled()
    expect((await account())?.syncError).toBeNull()
  })

  it('does nothing without a linked session', async () => {
    vi.mocked(getBlueskyAgent).mockResolvedValue(null)
    await syncBlueskyHome(database, actor)
    expect(get).not.toHaveBeenCalled()
  })

  it('records an error and skips the agent when federation policy disallows Bluesky', async () => {
    const block = await database.createDomainBlock({
      domain: 'bsky.app',
      severity: 'suspend'
    })
    vi.mocked(getBlueskyAgent).mockClear()
    try {
      await syncBlueskyHome(database, actor)
    } finally {
      await database.deleteDomainBlock(block.id)
    }

    expect(getBlueskyAgent).not.toHaveBeenCalled()
    expect(get).not.toHaveBeenCalled()
    expect(syncBlueskyNotifications).not.toHaveBeenCalled()
    expect((await account())?.syncError).toBe(
      'This server does not allow Bluesky.'
    )
  })

  it('leaves the Home timeline alone with home: false, and still syncs the rest', async () => {
    await database.updateBlueskyAccountSync({
      actorId: actor.id,
      lastSyncedAt: 1_000
    })

    await syncBlueskyHome(database, actor, { home: false })

    expect(get).not.toHaveBeenCalledWith(
      'app.bsky.feed.getTimeline',
      expect.anything()
    )
    expect(syncBlueskyNotifications).toHaveBeenCalledTimes(1)
    // The Home timeline was not synced, so its time stays.
    expect(await account()).toMatchObject({
      lastSyncedAt: 1_000,
      syncError: null
    })
  })

  it('syncs Bluesky notifications after a successful Home sync inside the same lock', async () => {
    const lockKey = `bluesky-sync:${crypto.createHash('sha256').update(actor.id).digest('hex')}`
    get.mockResolvedValueOnce({ feed: [] })
    let lockHeldDuringNotifications = false
    vi.mocked(syncBlueskyNotifications).mockImplementationOnce(async () => {
      const competing = await database.acquireImportLock({
        lockKey,
        ttlMs: 60_000
      })
      lockHeldDuringNotifications = competing === null
      if (competing) {
        await database.releaseImportLock({ lockKey, token: competing.token })
      }
    })

    await syncBlueskyHome(database, actor)

    expect(syncBlueskyNotifications).toHaveBeenCalledTimes(1)
    expect(syncBlueskyNotifications).toHaveBeenCalledWith(
      database,
      actor,
      expect.objectContaining({ did: 'did:plc:reader' }),
      expect.objectContaining({ mutedWords: [] })
    )
    expect(lockHeldDuringNotifications).toBe(true)
  })

  it('records syncError when notification sync fails, keeps lastSyncedAt, and clears only on a later full success', async () => {
    get.mockResolvedValue({ feed: [] })
    vi.mocked(syncBlueskyNotifications).mockRejectedValueOnce(
      new Error('notifications endpoint down')
    )

    const before = Date.now()
    await expect(syncBlueskyHome(database, actor)).resolves.toBeUndefined()

    const failed = await account()
    expect(failed?.lastSyncedAt).toBeGreaterThanOrEqual(before)
    expect(failed?.syncError).toBe(
      'Bluesky notifications could not be read. Trying again in a few minutes.'
    )

    // During a retry, the notification error must stay visible until notifications succeed.
    let errorDuringNotifications: string | null | undefined
    vi.mocked(syncBlueskyNotifications).mockImplementationOnce(async () => {
      errorDuringNotifications = (await account())?.syncError
    })
    await syncBlueskyHome(database, actor)

    expect(errorDuringNotifications).toBe(
      'Bluesky notifications could not be read. Trying again in a few minutes.'
    )
    expect((await account())?.syncError).toBeNull()
  })

  it('stores the account own posts after the notification sync, and a failure there is not the sync error', async () => {
    const localId = `${actor.id}/statuses/reconciled-own`
    await database.createNote({
      id: localId,
      url: localId,
      actorId: actor.id,
      to: ['https://www.w3.org/ns/activitystreams#Public'],
      cc: [],
      text: 'Own post'
    })
    // The account's own DID (a valid one, unlike the fixture's).
    const ownDid = did('readerown')
    await testDb.db
      .updateTable('bluesky_accounts')
      .set({ did: ownDid })
      .where('actorId', '=', actor.id)
      .execute()
    const own = postView('readerown', 'own1', { text: 'Own post' })
    await database.claimBlueskyCrosspost({
      statusId: localId,
      actorId: actor.id,
      did: ownDid
    })
    const attemptId = await database.beginBlueskyCrosspostAttempt({
      statusId: localId
    })
    await database.markBlueskyCrosspostPosted({
      statusId: localId,
      attemptId: attemptId!,
      uri: own.uri,
      cid: own.cid
    })
    publish(own)
    get.mockResolvedValue({ feed: [] })
    const order: string[] = []
    vi.mocked(syncBlueskyNotifications).mockImplementation(async () => {
      order.push('notifications')
    })
    vi.mocked(getPublicPosts).mockImplementation(async (uris) => {
      if (uris.includes(own.uri)) order.push('reconcile')
      return uris.flatMap((uri) => (appView.has(uri) ? [appView.get(uri)] : []))
    })

    await syncBlueskyHome(database, actor)

    expect(order).toEqual(['notifications', 'reconcile'])
    const ownId = blueskyPostId(ownDid, 'own1')
    expect(await database.getStatus({ statusId: ownId })).not.toBeNull()
    expect(await homeStatusIds()).not.toContain(ownId)
    expect((await account())?.syncError).toBeNull()

    // A failing reconcile leaves the sync result as it was.
    await database.deleteBlueskyNativeCopy({ uri: own.uri })
    await testDb.db
      .deleteFrom('bluesky_record_tombstones')
      .where('uri', '=', own.uri)
      .execute()
    vi.mocked(getPublicPosts).mockRejectedValue(new Error('AppView down'))
    const before = Date.now()
    await syncBlueskyHome(database, actor)
    const synced = await account()
    expect(synced?.syncError).toBeNull()
    expect(synced?.lastSyncedAt).toBeGreaterThanOrEqual(before)
    await database.deleteBlueskyCrosspost({ statusId: localId })
    await testDb.db
      .updateTable('bluesky_accounts')
      .set({ did: 'did:plc:reader' })
      .where('actorId', '=', actor.id)
      .execute()
  })

  it("refreshes the account's own stored Bluesky profile, so its counts stay current", async () => {
    const ownDid = did('readerprofile')
    const ownId = blueskyActorId(ownDid)
    await testDb.db
      .updateTable('bluesky_accounts')
      .set({ did: ownDid })
      .where('actorId', '=', actor.id)
      .execute()
    await database.upsertBlueskyActor({
      did: ownDid,
      handle: 'readerprofile.bsky.social',
      followersCount: 1
    })
    await testDb.db
      .updateTable('actors')
      .set({ updatedAt: new Date(Date.now() - 60 * 60_000) })
      .where('id', '=', ownId)
      .execute()
    vi.mocked(getPublicProfile).mockResolvedValue({
      did: ownDid,
      handle: 'readerprofile.bsky.social',
      followersCount: 54,
      followsCount: 12,
      postsCount: 30
    })
    get.mockResolvedValue({ feed: [] })
    try {
      await syncBlueskyHome(database, actor)
      expect(getPublicProfile).toHaveBeenCalledWith(ownDid)
      expect(await database.getActorFromId({ id: ownId })).toMatchObject({
        followersCount: 54,
        followingCount: 12
      })
    } finally {
      await testDb.db
        .updateTable('bluesky_accounts')
        .set({ did: 'did:plc:reader' })
        .where('actorId', '=', actor.id)
        .execute()
    }
  })

  it('leaves no syncError when notification sync stops on a relink', async () => {
    await database.updateBlueskyAccountSync({
      actorId: actor.id,
      syncError: null
    })
    get.mockResolvedValueOnce({ feed: [] })
    vi.mocked(syncBlueskyNotifications).mockRejectedValueOnce(
      new BlueskySessionChangedError()
    )
    const updateSpy = vi.spyOn(database, 'updateBlueskyAccountSync')
    try {
      await expect(syncBlueskyHome(database, actor)).resolves.toBeUndefined()
    } finally {
      updateSpy.mockRestore()
    }

    expect(updateSpy).not.toHaveBeenCalled()
    expect((await account())?.syncError).toBeNull()
  })

  it('records the session-ended message when notification sync throws BlueskySessionEndedError', async () => {
    const previousLastSyncedAt = (await account())?.lastSyncedAt
    get.mockResolvedValueOnce({ feed: [] })
    vi.mocked(syncBlueskyNotifications).mockRejectedValueOnce(
      new BlueskySessionEndedError()
    )

    await expect(syncBlueskyHome(database, actor)).resolves.toBeUndefined()

    expect(await account()).toMatchObject({
      lastSyncedAt: previousLastSyncedAt,
      syncError: 'Bluesky ended this session.'
    })
  })

  it('adds the original post and removes the booster own boost row from Home, leaving the Announce on their profile and P in Home after undo', async () => {
    const locallyBoosted = postView('nina', 'n1')
    const externalReposted = postView('nina', 'n2')
    const boostedForOther = postView('nina', 'n3')
    publish(locallyBoosted, externalReposted, boostedForOther)

    const locallyBoostedId = (await storeBlueskyPostView(
      database,
      parseBlueskyPostView(locallyBoosted)!
    )) as string
    const externalRepostedId = blueskyPostId(did('nina'), 'n2')
    const boostedForOtherId = (await storeBlueskyPostView(
      database,
      parseBlueskyPostView(boostedForOther)!
    )) as string

    // n1 is boosted by this actor while not in Home, so its Announce enters Home.
    const ownAnnounce = await createLocalAnnounce({
      database,
      currentActor: actor,
      originalStatusId: locallyBoostedId
    })
    expect(ownAnnounce).not.toBeNull()
    expect(await homeStatusIds()).toContain(ownAnnounce?.id)
    expect(await homeStatusIds()).not.toContain(locallyBoostedId)

    // n2 has no Announce in actor's Home (e.g. reposted from another Bluesky
    // app, with only a local like interaction).
    await database.createBlueskyInteraction({
      actorId: actor.id,
      statusId: externalRepostedId,
      kind: 'like',
      uri: 'at://did:plc:reader/app.bsky.feed.like/n2'
    })

    // n3 has an Announce only in another actor's Home (not followed by reader).
    await database.createAccount({
      email: `unrelated@${TEST_DOMAIN}`,
      username: 'unrelated',
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: 'privateKey-unrelated',
      publicKey: 'publicKey-unrelated'
    })
    const unrelated = (await database.getActorFromId({
      id: `https://${TEST_DOMAIN}/users/unrelated`
    })) as Actor
    const unrelatedAnnounce = await createLocalAnnounce({
      database,
      currentActor: unrelated,
      originalStatusId: boostedForOtherId
    })
    expect(unrelatedAnnounce).not.toBeNull()

    get.mockResolvedValueOnce({
      feed: [
        {
          post: locallyBoosted,
          reason: {
            $type: 'app.bsky.feed.defs#reasonRepost',
            by: { did: 'did:plc:reader', handle: 'reader.bsky.social' },
            indexedAt: '2026-04-01T00:00:00.000Z'
          }
        },
        {
          post: externalReposted,
          reason: {
            $type: 'app.bsky.feed.defs#reasonRepost',
            by: { did: 'did:plc:reader', handle: 'reader.bsky.social' },
            indexedAt: '2026-04-01T00:01:00.000Z'
          }
        },
        {
          post: boostedForOther,
          reason: {
            $type: 'app.bsky.feed.defs#reasonRepost',
            by: author('gina'),
            indexedAt: '2026-04-01T00:02:00.000Z'
          }
        }
      ]
    })

    await syncBlueskyHome(database, actor)

    const home = await homeStatusIds()
    expect(home).toContain(locallyBoostedId)
    expect(home).not.toContain(ownAnnounce?.id)
    expect(home).toContain(externalRepostedId)
    expect(home).toContain(boostedForOtherId)
    // The Announce status itself remains on the booster's profile, and other
    // Homes are untouched.
    expect(
      await database.getStatus({ statusId: ownAnnounce!.id })
    ).not.toBeNull()
    expect(await homeStatusIds(unrelated.id)).toContain(unrelatedAnnounce?.id)

    // Undoing the boost later leaves the original post in Home.
    await database.deleteStatus({ statusId: ownAnnounce!.id })
    expect(await homeStatusIds()).toContain(locallyBoostedId)
    expect(await database.getStatus({ statusId: ownAnnounce!.id })).toBeNull()
  })

  it('replaces a booster own boost with the original on plain/repost sync without stopping before older posts, and undo leaves P in Home', async () => {
    const boostedPost = postView('olivia', 'o1', {
      createdAt: '2026-04-02T00:01:00.000Z'
    })
    const olderPost = postView('olivia', 'o0', {
      createdAt: '2026-04-02T00:00:00.000Z'
    })
    publish(boostedPost, olderPost)

    const boostedPostId = (await storeBlueskyPostView(
      database,
      parseBlueskyPostView(boostedPost)!
    )) as string
    const olderPostId = blueskyPostId(did('olivia'), 'o0')

    await database.createBlueskyFollow({
      actorId: actor.id,
      targetActorId: blueskyActorId(did('olivia')),
      uri: `at://did:plc:reader/app.bsky.graph.follow/${did('olivia')}`
    })

    const announce = await createLocalAnnounce({
      database,
      currentActor: actor,
      originalStatusId: boostedPostId
    })
    expect(announce).not.toBeNull()
    expect(await homeStatusIds()).toContain(announce?.id)
    expect(await homeStatusIds()).not.toContain(boostedPostId)

    get.mockResolvedValueOnce({
      feed: [
        {
          post: boostedPost,
          reason: {
            $type: 'app.bsky.feed.defs#reasonRepost',
            by: { did: 'did:plc:reader', handle: 'reader.bsky.social' },
            indexedAt: '2026-04-02T00:02:00.000Z'
          }
        },
        { post: boostedPost },
        { post: olderPost }
      ]
    })

    await syncBlueskyHome(database, actor)

    const home = await homeStatusIds()
    expect(home).toContain(boostedPostId)
    expect(home).not.toContain(announce?.id)
    expect(home).toContain(olderPostId)
    // The Announce status still exists on the booster's profile.
    expect(await database.getStatus({ statusId: announce!.id })).not.toBeNull()
    expect(
      (await database.getActorStatuses({ actorId: actor.id })).map((s) => s.id)
    ).toContain(announce!.id)

    // Undoing the boost leaves the original post in Home.
    await database.deleteStatus({ statusId: announce!.id })
    expect(await homeStatusIds()).toContain(boostedPostId)
    expect(await homeStatusIds()).toContain(olderPostId)
  })

  it('replaces a fanned-out boost in a follower Home with the original post, keeping the booster Home and profile intact and leaving P after undo', async () => {
    await database.createAccount({
      email: `localbooster@${TEST_DOMAIN}`,
      username: 'localbooster',
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: 'privateKey-localbooster',
      publicKey: 'publicKey-localbooster'
    })
    const localBooster = (await database.getActorFromId({
      id: `https://${TEST_DOMAIN}/users/localbooster`
    })) as Actor
    await database.createFollow({
      actorId: actor.id,
      targetActorId: localBooster.id,
      status: FollowStatus.enum.Accepted,
      inbox: `${actor.id}/inbox`,
      sharedInbox: `${actor.id}/inbox`
    })

    const boostedPost = postView('paula', 'p1', {
      createdAt: '2026-04-03T00:01:00.000Z'
    })
    const olderPost = postView('paula', 'p0', {
      createdAt: '2026-04-03T00:00:00.000Z'
    })
    publish(boostedPost, olderPost)

    const boostedPostId = (await storeBlueskyPostView(
      database,
      parseBlueskyPostView(boostedPost)!
    )) as string
    const olderPostId = blueskyPostId(did('paula'), 'p0')

    const fannedBoost = await createLocalAnnounce({
      database,
      currentActor: localBooster,
      originalStatusId: boostedPostId
    })
    expect(fannedBoost).not.toBeNull()
    expect(await homeStatusIds()).toContain(fannedBoost?.id)
    expect(await homeStatusIds()).not.toContain(boostedPostId)
    expect(await homeStatusIds(localBooster.id)).toContain(fannedBoost?.id)

    get.mockResolvedValueOnce({
      feed: [
        {
          post: boostedPost,
          reason: {
            $type: 'app.bsky.feed.defs#reasonRepost',
            by: author('gina'),
            indexedAt: '2026-04-03T00:02:00.000Z'
          }
        },
        { post: boostedPost },
        { post: olderPost }
      ]
    })

    await syncBlueskyHome(database, actor)

    const home = await homeStatusIds()
    expect(home).toContain(boostedPostId)
    expect(home).not.toContain(fannedBoost?.id)
    expect(home).toContain(olderPostId)
    // The Announce status and the booster's own Home row are untouched.
    expect(
      await database.getStatus({ statusId: fannedBoost!.id })
    ).not.toBeNull()
    expect(await homeStatusIds(localBooster.id)).toContain(fannedBoost?.id)

    // When the booster later undoes the boost, P remains in the follower's Home.
    await database.deleteStatus({ statusId: fannedBoost!.id })
    expect(await homeStatusIds()).toContain(boostedPostId)
    expect(await homeStatusIds()).toContain(olderPostId)
    expect(await homeStatusIds(localBooster.id)).not.toContain(fannedBoost?.id)
  })

  it('keeps an existing boost in Home if inserting the original post into Home fails, then replaces it once the insert succeeds', async () => {
    const post = postView('quinn', 'q1', {
      createdAt: '2026-04-04T00:00:00.000Z'
    })
    publish(post)
    const statusId = (await storeBlueskyPostView(
      database,
      parseBlueskyPostView(post)!
    )) as string
    const announce = await createLocalAnnounce({
      database,
      currentActor: actor,
      originalStatusId: statusId
    })
    expect(announce).not.toBeNull()
    expect(await homeStatusIds()).toContain(announce?.id)

    get.mockResolvedValueOnce({ feed: [{ post }] })
    const spy = vi
      .spyOn(database, 'createTimelineStatus')
      .mockRejectedValueOnce(new Error('timeline write failed'))
    try {
      await syncBlueskyHome(database, actor)
    } finally {
      spy.mockRestore()
    }

    expect(await homeStatusIds()).toContain(announce?.id)
    expect(await homeStatusIds()).not.toContain(statusId)

    // Once the insert succeeds on a retry, P enters Home and the boost leaves.
    get.mockResolvedValueOnce({ feed: [{ post }] })
    await syncBlueskyHome(database, actor)

    const home = await homeStatusIds()
    expect(home).toContain(statusId)
    expect(home).not.toContain(announce?.id)
  })

  it('filters new Home entries without changing shared posts', async () => {
    const muted = {
      ...postView('mutee', 'mu1'),
      author: { ...author('mutee'), viewer: { muted: true } }
    }
    const blocked = {
      ...postView('blocker', 'bl1'),
      author: {
        ...author('blocker'),
        viewer: { blocking: 'at://did:plc:reader/app.bsky.graph.block/1' }
      }
    }
    const hidden = postView('hider', 'hi1')
    const worded = postView('worder', 'wo1', { text: 'buy spam now' })
    const reposted = postView('reposter', 're1')
    const repost = {
      post: reposted,
      reason: {
        $type: 'app.bsky.feed.defs#reasonRepost',
        by: { ...author('booster'), viewer: { muted: true } },
        indexedAt: '2026-01-01T00:00:00.000Z'
      }
    }
    const original = postView('hider', 'hi1', {
      text: 'Already stored for another viewer'
    })
    const sharedId = await storeBlueskyPostView(
      database,
      parseBlueskyPostView(original)!
    )
    publish(muted, blocked, hidden, worded, reposted)
    prefsGet.mockResolvedValue({
      preferences: [
        {
          $type: 'app.bsky.actor.defs#hiddenPostsPref',
          items: [hidden.uri]
        },
        {
          $type: 'app.bsky.actor.defs#mutedWordsPref',
          items: [{ value: 'spam', targets: ['content'] }]
        }
      ]
    })
    get.mockResolvedValue({
      feed: [
        { post: muted },
        { post: blocked },
        { post: hidden },
        { post: worded },
        repost
      ]
    })

    await syncBlueskyHome(database, actor)

    const home = await homeStatusIds()
    for (const view of [muted, blocked, hidden, worded, reposted]) {
      const [, , viewDid, , rkey] = view.uri.split('/')
      expect(home).not.toContain(blueskyPostId(viewDid, rkey))
      if (view !== hidden)
        expect(
          await database.getBlueskyRecordByUri({ uri: view.uri })
        ).toBeNull()
    }
    expect(
      await database.getStatus({ statusId: sharedId!, withReplies: false })
    ).toMatchObject({ text: '<p>Already stored for another viewer</p>' })
  })

  it('stops the walk at a hidden item already in Home', async () => {
    const hidden = postView('hider', 'hi2')
    const older = postView('hider', 'hi0')
    publish(hidden, older)
    get.mockResolvedValueOnce({ feed: [{ post: hidden }] })
    await syncBlueskyHome(database, actor)
    const hiddenId = blueskyPostId(did('hider'), 'hi2')
    expect(await homeStatusIds()).toContain(hiddenId)

    prefsGet.mockResolvedValue({
      preferences: [
        {
          $type: 'app.bsky.actor.defs#hiddenPostsPref',
          items: [hidden.uri]
        }
      ]
    })
    get.mockResolvedValueOnce({
      feed: [{ post: hidden }, { post: older }],
      cursor: 'next'
    })
    await syncBlueskyHome(database, actor)

    expect(prefsGet).toHaveBeenCalledTimes(2)
    expect(get).toHaveBeenCalledTimes(2)
    expect(await homeStatusIds()).toContain(hiddenId)
    expect(await database.getBlueskyRecordByUri({ uri: older.uri })).toBeNull()
  })

  it('keeps today’s behaviour when the preferences read fails', async () => {
    const post = postView('grace', 'g1')
    publish(post)
    prefsGet.mockRejectedValue(new Error('preferences down'))
    const muted = postView('muted', 'prefsdown')
    publish(muted)
    get.mockResolvedValue({
      feed: [
        { post },
        {
          post: {
            ...muted,
            author: { ...muted.author, viewer: { muted: true } }
          }
        }
      ]
    })

    await syncBlueskyHome(database, actor)

    expect(prefsGet).toHaveBeenCalledTimes(1)
    expect(await homeStatusIds()).toContain(blueskyPostId(did('grace'), 'g1'))
    expect(await database.getBlueskyRecordByUri({ uri: muted.uri })).toBeNull()
  })
})
