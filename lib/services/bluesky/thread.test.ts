import { APP_RATE_LIMIT_KEY_PREFIX } from '@/lib/database/domains/rateLimit/types'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import {
  getPublicPostThread,
  getPublicPosts
} from '@/lib/services/bluesky/appview'
import {
  blueskyPostId,
  parseBlueskyPostView,
  storeBlueskyPostView
} from '@/lib/services/bluesky/records'
import {
  BLUESKY_THREAD_VIEWER_RATE_LIMIT,
  loadBlueskyThread,
  loadBlueskyThreadForStatus,
  restoreBlueskyPost
} from '@/lib/services/bluesky/thread'
import { getStatusContext } from '@/lib/services/statuses/getStatusContext'
import { storeBlueskyPairThread } from '@/lib/stub/blueskyPairThread'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import type { Actor } from '@/lib/types/domain/actor'

vi.mock('@/lib/services/bluesky/appview', () => ({
  getPublicPostThread: vi.fn(),
  getPublicPosts: vi.fn()
}))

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
    parentUri,
    rootUri
  }: {
    text?: string
    createdAt?: string
    parentUri?: string
    rootUri?: string
  } = {}
) => ({
  uri: `at://${did(name)}/app.bsky.feed.post/${rkey}`,
  cid: `cid-${rkey}`,
  author: author(name),
  record: {
    $type: 'app.bsky.feed.post',
    text,
    createdAt,
    ...(parentUri
      ? {
          reply: {
            root: { uri: rootUri ?? parentUri },
            parent: { uri: parentUri }
          }
        }
      : null)
  },
  indexedAt: createdAt
})

describe('loadBlueskyThread', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  let linkedViewer: Actor
  let unlinkedViewer: Actor

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    await database.createAccount({
      email: `linked@${TEST_DOMAIN}`,
      username: 'linked',
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: 'priv-linked',
      publicKey: 'pub-linked'
    })
    await database.createAccount({
      email: `unlinked@${TEST_DOMAIN}`,
      username: 'unlinked',
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: 'priv-unlinked',
      publicKey: 'pub-unlinked'
    })
    linkedViewer = (await database.getActorFromId({
      id: `https://${TEST_DOMAIN}/users/linked`
    })) as Actor
    unlinkedViewer = (await database.getActorFromId({
      id: `https://${TEST_DOMAIN}/users/unlinked`
    })) as Actor
    await database.saveBlueskyAccount({
      actorId: linkedViewer.id,
      did: did('viewer'),
      handle: 'viewer.bsky.social',
      pdsUrl: 'https://pds.example.net/',
      authType: 'app_password',
      domainHandle: false
    })
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(async () => {
    vi.mocked(getPublicPostThread).mockReset()
    vi.mocked(getPublicPosts).mockReset()
    await database.deleteRateLimits({
      keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
      before: Date.now() + 24 * 60 * 60 * 1000
    })
  })

  const storeView = async (view: ReturnType<typeof postView>) => {
    const parsed = parseBlueskyPostView(view)
    if (!parsed) throw new Error('invalid fixture')
    return (await storeBlueskyPostView(database, parsed)) as string
  }

  it('stores parents and replies from getPostThread so getStatusContext returns the conversation', async () => {
    const rootView = postView('alice', 'r0', {
      text: 'root',
      createdAt: '2026-01-01T00:00:00.000Z'
    })
    const parentView = postView('bob', 'p1', {
      text: 'parent',
      createdAt: '2026-01-01T00:01:00.000Z',
      parentUri: rootView.uri,
      rootUri: rootView.uri
    })
    const focusedView = postView('carol', 'f2', {
      text: 'focused',
      createdAt: '2026-01-01T00:02:00.000Z',
      parentUri: parentView.uri,
      rootUri: rootView.uri
    })
    const reply1View = postView('dave', 'd3', {
      text: 'reply 1',
      createdAt: '2026-01-01T00:03:00.000Z',
      parentUri: focusedView.uri,
      rootUri: rootView.uri
    })
    const nestedReplyView = postView('erin', 'e4', {
      text: 'nested reply',
      createdAt: '2026-01-01T00:04:00.000Z',
      parentUri: reply1View.uri,
      rootUri: rootView.uri
    })

    const focusedId = await storeView(focusedView)

    vi.mocked(getPublicPostThread).mockResolvedValueOnce({
      thread: {
        $type: 'app.bsky.feed.defs#threadViewPost',
        post: focusedView,
        parent: {
          $type: 'app.bsky.feed.defs#threadViewPost',
          post: parentView,
          parent: {
            $type: 'app.bsky.feed.defs#threadViewPost',
            post: rootView
          }
        },
        replies: [
          {
            $type: 'app.bsky.feed.defs#blockedPost',
            uri: `at://${did('blocked')}/app.bsky.feed.post/x1`,
            blocked: true
          },
          {
            $type: 'app.bsky.feed.defs#notFoundPost',
            uri: `at://${did('gone')}/app.bsky.feed.post/x2`,
            notFound: true
          },
          {
            $type: 'app.bsky.feed.defs#threadViewPost',
            post: reply1View,
            replies: [
              {
                $type: 'app.bsky.feed.defs#threadViewPost',
                post: nestedReplyView,
                replies: []
              }
            ]
          }
        ]
      }
    })

    await loadBlueskyThread(database, linkedViewer, focusedId)

    expect(getPublicPostThread).toHaveBeenCalledWith(focusedView.uri, {
      depth: 6,
      parentHeight: 20
    })

    const context = await getStatusContext({
      database,
      statusId: focusedId,
      currentActor: linkedViewer
    })
    expect(context.ancestors.map((s) => s.id)).toEqual([
      blueskyPostId(did('alice'), 'r0'),
      blueskyPostId(did('bob'), 'p1')
    ])
    expect(context.descendants.map((s) => s.id)).toEqual([
      blueskyPostId(did('dave'), 'd3'),
      blueskyPostId(did('erin'), 'e4')
    ])

    // Rate-limited: a second call for the same post does not fetch again.
    await loadBlueskyThread(database, linkedViewer, focusedId)
    expect(getPublicPostThread).toHaveBeenCalledTimes(1)
  })

  it('does nothing for a non-Bluesky status, an unstored post, or a viewer without a linked account', async () => {
    const view = postView('alice', 'unlinked1')
    const statusId = await storeView(view)

    await loadBlueskyThread(
      database,
      linkedViewer,
      `https://${TEST_DOMAIN}/users/linked/statuses/local-1`
    )
    await loadBlueskyThread(
      database,
      linkedViewer,
      blueskyPostId(did('alice'), 'not-stored')
    )
    await loadBlueskyThread(database, unlinkedViewer, statusId)

    expect(getPublicPostThread).not.toHaveBeenCalled()
  })

  it('does nothing when federation policy disallows Bluesky', async () => {
    const view = postView('alice', 'policy1')
    const statusId = await storeView(view)
    const block = await database.createDomainBlock({
      domain: 'bsky.app',
      severity: 'suspend'
    })
    try {
      await loadBlueskyThread(database, linkedViewer, statusId)
    } finally {
      await database.deleteDomainBlock(block.id)
    }
    expect(getPublicPostThread).not.toHaveBeenCalled()
  })

  it('ignores a mismatched root post and never throws on AppView errors', async () => {
    const view = postView('alice', 'err1')
    const statusId = await storeView(view)
    vi.mocked(getPublicPostThread).mockRejectedValueOnce(
      new Error('AppView down')
    )

    await expect(
      loadBlueskyThread(database, linkedViewer, statusId)
    ).resolves.toBeUndefined()

    const view2 = postView('alice', 'mismatch1')
    const statusId2 = await storeView(view2)
    const otherReply = postView('bob', 'mr1', { parentUri: view2.uri })
    vi.mocked(getPublicPostThread).mockResolvedValueOnce({
      thread: {
        $type: 'app.bsky.feed.defs#threadViewPost',
        post: postView('alice', 'wrong'),
        replies: [
          {
            $type: 'app.bsky.feed.defs#threadViewPost',
            post: otherReply
          }
        ]
      }
    })
    await loadBlueskyThread(database, linkedViewer, statusId2)
    expect(
      await database.getStatus({ statusId: blueskyPostId(did('bob'), 'mr1') })
    ).toBeNull()
  })

  it('enforces a per-viewer rate limit and silently skips AppView reads once over budget', async () => {
    vi.mocked(getPublicPostThread).mockResolvedValue({ thread: null })

    for (let i = 0; i < BLUESKY_THREAD_VIEWER_RATE_LIMIT.limit; i += 1) {
      const view = postView('alice', `budget${i}`)
      const id = await storeView(view)
      await loadBlueskyThread(database, linkedViewer, id)
    }
    expect(getPublicPostThread).toHaveBeenCalledTimes(
      BLUESKY_THREAD_VIEWER_RATE_LIMIT.limit
    )

    // The 31st distinct post is silently skipped without calling AppView or throwing.
    const extraView = postView('alice', 'budgetover')
    const extraId = await storeView(extraView)
    await expect(
      loadBlueskyThread(database, linkedViewer, extraId)
    ).resolves.toBeUndefined()
    expect(getPublicPostThread).toHaveBeenCalledTimes(
      BLUESKY_THREAD_VIEWER_RATE_LIMIT.limit
    )
  })

  it('does not spend the per-viewer budget when re-opening an already-claimed post', async () => {
    vi.mocked(getPublicPostThread).mockResolvedValue({ thread: null })

    const firstView = postView('alice', 'reopenfirst')
    const firstId = await storeView(firstView)
    const secondView = postView('alice', 'reopensecond')
    const secondId = await storeView(secondView)

    await loadBlueskyThread(database, linkedViewer, firstId)
    expect(getPublicPostThread).toHaveBeenCalledTimes(1)

    // Re-opening the same post more times than the viewer limit must not
    // consume viewer budget because claimAppViewRead short-circuits first.
    for (let i = 0; i < BLUESKY_THREAD_VIEWER_RATE_LIMIT.limit; i += 1) {
      await loadBlueskyThread(database, linkedViewer, firstId)
    }
    expect(getPublicPostThread).toHaveBeenCalledTimes(1)

    // Opening a fresh distinct post still has viewer budget remaining.
    await loadBlueskyThread(database, linkedViewer, secondId)
    expect(getPublicPostThread).toHaveBeenCalledTimes(2)
    expect(getPublicPostThread).toHaveBeenLastCalledWith(secondView.uri, {
      depth: 6,
      parentHeight: 20
    })
  })

  // Deny every hit on the rate-limit keys that contain `fragment`.
  const denyBudget = (fragment: string) => {
    const consume = database.consumeRateLimit.bind(database)
    return vi
      .spyOn(database, 'consumeRateLimit')
      .mockImplementation(async (params) =>
        params.key.includes(fragment)
          ? {
              allowed: false,
              retryAfterSeconds: 60,
              limit: 0,
              remaining: 0,
              resetAt: 0,
              durationSeconds: 0
            }
          : consume(params)
      )
  }

  describe('loadBlueskyThreadForStatus', () => {
    let pair: Awaited<ReturnType<typeof storeBlueskyPairThread>>
    let key = 0
    let tag = ''
    const copyUri = (id: string) =>
      id.replace(
        /^https:\/\/bsky\.app\/profile\/(.+)\/post\/(.+)$/,
        'at://$1/app.bsky.feed.post/$2'
      )

    beforeEach(async () => {
      vi.mocked(getPublicPostThread).mockResolvedValue({ thread: null })
      key += 1
      tag = 'abcdefghij'[key]
      pair = await storeBlueskyPairThread(database, {
        ownerId: linkedViewer.id,
        ownerDid: did('viewer'),
        replierId: unlinkedViewer.id,
        key: `forstatus${tag}`,
        start: Date.parse('2026-11-01T08:00:00.000Z')
      })
    })

    it('loads a readable grouped post’s copy thread and returns the copy', async () => {
      await expect(
        loadBlueskyThreadForStatus(database, linkedViewer, pair.postId)
      ).resolves.toEqual({ statusId: pair.postId, copyId: pair.copyId })
      expect(getPublicPostThread).toHaveBeenCalledWith(copyUri(pair.copyId), {
        depth: 6,
        parentHeight: 20
      })
    })

    it('looks no pair up for a viewer without a linked account', async () => {
      const pairs = vi.spyOn(database, 'getBlueskyPostPairs')
      try {
        await expect(
          loadBlueskyThreadForStatus(database, unlinkedViewer, pair.postId)
        ).resolves.toBeUndefined()
        expect(pairs).not.toHaveBeenCalled()
        expect(getPublicPostThread).not.toHaveBeenCalled()
      } finally {
        pairs.mockRestore()
      }
    })

    it('reads nothing for a post the viewer may not read', async () => {
      // A grouped pair whose fediverse post is a direct message to someone
      // else.
      const ownerId = `https://${TEST_DOMAIN}/users/carol`
      await database.createAccount({
        email: `carol${tag}@${TEST_DOMAIN}`,
        username: `carol${tag}`,
        passwordHash: TEST_PASSWORD_HASH,
        domain: TEST_DOMAIN,
        privateKey: 'priv-carol',
        publicKey: 'pub-carol'
      })
      const carolId = ownerId.replace(/carol$/, `carol${tag}`)
      await database.saveBlueskyAccount({
        actorId: carolId,
        did: did(`carol${tag}`),
        handle: 'carol.bsky.social',
        pdsUrl: 'https://pds.example.net/',
        authType: 'app_password',
        domainHandle: false
      })
      const hidden = await storeBlueskyPairThread(database, {
        ownerId: carolId,
        ownerDid: did(`carol${tag}`),
        replierId: carolId,
        key: `hidden${tag}`,
        start: Date.parse('2026-11-01T08:00:00.000Z')
      })
      const directId = `${carolId}/statuses/direct${tag}`
      await database.createNote({
        id: directId,
        url: directId,
        actorId: carolId,
        to: [`https://${TEST_DOMAIN}/users/someone`],
        cc: [],
        text: 'Direct'
      })
      // Point the grouped cross-post at the direct message.
      await testDb.db
        .updateTable('bluesky_crossposts')
        .set({ statusId: directId })
        .where('statusId', '=', hidden.postId)
        .execute()

      await expect(
        loadBlueskyThreadForStatus(database, linkedViewer, directId)
      ).resolves.toBeUndefined()
      expect(getPublicPostThread).not.toHaveBeenCalled()
      // The owner may read it, and the same call reads the copy's thread.
      await loadBlueskyThreadForStatus(
        database,
        (await database.getActorFromId({ id: carolId })) as Actor,
        directId
      )
      expect(getPublicPostThread).toHaveBeenCalledTimes(1)
    })

    it('pays for copy threads from their own per-viewer budget', async () => {
      const blueskyId = await storeView(postView('alice', `ownbudget${tag}`))
      const copyDenied = denyBudget('bluesky-copy-thread-viewer:')
      try {
        await loadBlueskyThreadForStatus(database, linkedViewer, pair.postId)
        expect(getPublicPostThread).not.toHaveBeenCalled()
        // Opening a Bluesky post still has its budget.
        await loadBlueskyThreadForStatus(database, linkedViewer, blueskyId)
        expect(getPublicPostThread).toHaveBeenCalledTimes(1)
      } finally {
        copyDenied.mockRestore()
      }
      const threadDenied = denyBudget('bluesky-thread-viewer:')
      try {
        await loadBlueskyThreadForStatus(database, linkedViewer, pair.postId)
        expect(getPublicPostThread).toHaveBeenCalledTimes(2)
      } finally {
        threadDenied.mockRestore()
      }
    })

    it('never lets a viewer over budget hold the thread’s refresh for everyone', async () => {
      await database.createAccount({
        email: `second${tag}@${TEST_DOMAIN}`,
        username: `second${tag}`,
        passwordHash: TEST_PASSWORD_HASH,
        domain: TEST_DOMAIN,
        privateKey: 'priv-second',
        publicKey: 'pub-second'
      })
      const second = (await database.getActorFromId({
        id: `https://${TEST_DOMAIN}/users/second${tag}`
      })) as Actor
      await database.saveBlueskyAccount({
        actorId: second.id,
        did: did(`second${tag}`),
        handle: 'second.bsky.social',
        pdsUrl: 'https://pds.example.net/',
        authType: 'app_password',
        domainHandle: false
      })
      const blueskyId = await storeView(postView('alice', `shared${tag}`))
      const digest = (await import('node:crypto'))
        .createHash('sha256')
        .update(linkedViewer.id)
        .digest('hex')
      const denied = denyBudget(digest)
      try {
        await loadBlueskyThread(database, linkedViewer, blueskyId)
        expect(getPublicPostThread).not.toHaveBeenCalled()
      } finally {
        denied.mockRestore()
      }
      await loadBlueskyThread(database, second, blueskyId)
      expect(getPublicPostThread).toHaveBeenCalledTimes(1)
    })
  })

  describe('restoreBlueskyPost', () => {
    it('stores a pruned post again for a viewer with a linked account', async () => {
      const view = postView('dora', 'pruned1')
      const statusId = blueskyPostId(did('dora'), 'pruned1')
      vi.mocked(getPublicPosts).mockResolvedValue([view])

      expect(await restoreBlueskyPost(database, linkedViewer, statusId)).toBe(
        true
      )

      expect(getPublicPosts).toHaveBeenCalledWith([view.uri])
      expect(await database.getStatus({ statusId })).toBeTruthy()
      // Stored now: no second read.
      expect(await restoreBlueskyPost(database, linkedViewer, statusId)).toBe(
        true
      )
      expect(getPublicPosts).toHaveBeenCalledTimes(1)
    })

    it('reads nothing for a viewer without a linked account, or a post Bluesky does not return', async () => {
      const statusId = blueskyPostId(did('dora'), 'pruned2')

      expect(await restoreBlueskyPost(database, unlinkedViewer, statusId)).toBe(
        false
      )
      expect(getPublicPosts).not.toHaveBeenCalled()

      vi.mocked(getPublicPosts).mockResolvedValue([])
      expect(await restoreBlueskyPost(database, linkedViewer, statusId)).toBe(
        false
      )
      expect(await database.getStatus({ statusId })).toBeFalsy()
    })

    it('reads nothing once the viewer has spent their thread budget', async () => {
      const statusId = blueskyPostId(did('dora'), 'pruned3')
      vi.mocked(getPublicPosts).mockResolvedValue([postView('dora', 'pruned3')])
      const digest = (await import('node:crypto'))
        .createHash('sha256')
        .update(linkedViewer.id)
        .digest('hex')
      for (
        let read = 0;
        read < BLUESKY_THREAD_VIEWER_RATE_LIMIT.limit;
        read++
      ) {
        await database.consumeRateLimit({
          key: `${APP_RATE_LIMIT_KEY_PREFIX}bluesky-thread-viewer:${digest}`,
          keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
          ...BLUESKY_THREAD_VIEWER_RATE_LIMIT
        })
      }

      expect(await restoreBlueskyPost(database, linkedViewer, statusId)).toBe(
        false
      )
      expect(getPublicPosts).not.toHaveBeenCalled()
    })

    it('does not read a post Bluesky did not return again within the claim window', async () => {
      const statusId = blueskyPostId(did('dora'), 'pruned4')
      vi.mocked(getPublicPosts).mockResolvedValue([])

      expect(await restoreBlueskyPost(database, linkedViewer, statusId)).toBe(
        false
      )
      expect(await restoreBlueskyPost(database, linkedViewer, statusId)).toBe(
        false
      )

      expect(getPublicPosts).toHaveBeenCalledTimes(1)
    })

    it('does nothing for an id that is not a Bluesky post', async () => {
      expect(
        await restoreBlueskyPost(
          database,
          linkedViewer,
          `https://${TEST_DOMAIN}/users/linked/statuses/1`
        )
      ).toBe(false)
      expect(getPublicPosts).not.toHaveBeenCalled()
    })
  })
})
