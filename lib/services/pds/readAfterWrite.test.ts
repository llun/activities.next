import { Secp256k1Keypair } from '@atproto/crypto'
import { cidForRawBytes } from '@atproto/lex-data'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { logger } from '@/lib/utils/logger'
import {
  type SafeRemoteFetchResult,
  safeRemoteFetch
} from '@/lib/utils/safeRemoteFetch'

import {
  isReadAfterWriteNsid,
  patchReadAfterWriteResponse
} from './readAfterWrite'
import { createPdsRecord, createPdsRepo, putPdsRecord } from './repo'

vi.mock('@/lib/utils/safeRemoteFetch', () => ({
  safeRemoteFetch: vi.fn()
}))

const PDS_HOSTNAME = `pds.${TEST_DOMAIN}`
const APPVIEW = {
  origin: 'https://api.bsky.app',
  did: 'did:web:api.bsky.app'
}

const blobEndpointUrl = (did: string, cid: string) =>
  `https://${PDS_HOSTNAME}/xrpc/com.atproto.sync.getBlob?did=${encodeURIComponent(did)}&cid=${encodeURIComponent(cid)}`

const appViewAnswer = (
  body: unknown,
  statusCode = 200
): SafeRemoteFetchResult => ({
  body: typeof body === 'string' ? body : JSON.stringify(body),
  bodyTruncated: false,
  headers: { 'content-type': 'application/json; charset=utf-8' },
  statusCode,
  url: ''
})

describe('PDS read-after-write', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  const savedPds = process.env.ACTIVITIES_BLUESKY_PDS

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
      [TEST_DOMAIN]: { enabled: true, hostname: PDS_HOSTNAME }
    })
    await database.createServedDomain({
      domain: TEST_DOMAIN,
      status: 'on',
      blueskyHostingPolicy: 'everyone',
      blueskyClientSignIn: true
    })
  })

  beforeEach(() => {
    vi.mocked(safeRemoteFetch).mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  afterAll(async () => {
    if (savedPds === undefined) delete process.env.ACTIVITIES_BLUESKY_PDS
    else process.env.ACTIVITIES_BLUESKY_PDS = savedPds
    await testDb.destroy()
  })

  const createHostedRepo = async (username: string) => {
    await database.createAccount({
      email: `${username}@${TEST_DOMAIN}`,
      username,
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: `priv-${username}`,
      publicKey: `pub-${username}`
    })
    const actor = (await database.getActorFromUsername({
      username,
      domain: TEST_DOMAIN
    }))!
    const did = `did:plc:${username
      .replace(/[^a-z]/g, '')
      .padEnd(24, 'a')
      .slice(0, 24)}`
    const handle = `${username}.${PDS_HOSTNAME}`
    const keypair = await Secp256k1Keypair.create({ exportable: true })
    const created = await createPdsRepo(database, {
      did,
      actorId: actor.id,
      domain: TEST_DOMAIN,
      handle,
      signingKey: keypair
    })
    // Seed a baseline record so `initRev` represents a rev the AppView has
    // already indexed.
    const baseline = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.like',
      record: {
        $type: 'app.bsky.feed.like',
        subject: {
          uri: 'at://did:plc:baselineaaaaaaaaaaaaaaaa/app.bsky.feed.post/0',
          cid: 'bafybaseline'
        },
        createdAt: '2026-11-01T00:00:00.000Z'
      }
    })
    return {
      did,
      handle,
      keypair,
      initRev: baseline.commit!.rev || created.commit.rev
    }
  }

  const stageBlob = async (
    did: string,
    label: string,
    mimeType = 'image/png'
  ) => {
    const bytes = new Uint8Array(Buffer.from(label, 'utf8'))
    const cid = (await cidForRawBytes(bytes)).toString()
    await database.createPdsBlob({
      did,
      cid,
      mimeType,
      size: bytes.byteLength,
      storageKey: `pds-blobs/test/${did}/${cid}`
    })
    return {
      cid,
      ref: {
        $type: 'blob',
        ref: { $link: cid },
        mimeType,
        size: bytes.byteLength
      }
    }
  }

  it('recognizes only the six read-after-write NSIDs', () => {
    for (const nsid of [
      'app.bsky.actor.getProfile',
      'app.bsky.actor.getProfiles',
      'app.bsky.feed.getTimeline',
      'app.bsky.feed.getAuthorFeed',
      'app.bsky.feed.getActorLikes',
      'app.bsky.feed.getPostThread'
    ]) {
      expect(isReadAfterWriteNsid(nsid)).toBe(true)
    }
    for (const nsid of [
      'app.bsky.feed.getPosts',
      'app.bsky.notification.listNotifications',
      'chat.bsky.convo.listConvos',
      'com.atproto.repo.getRecord'
    ]) {
      expect(isReadAfterWriteNsid(nsid)).toBe(false)
    }
  })

  it('patches app.bsky.actor.getProfile for the signed-in account and passes other accounts through', async () => {
    const { did, handle, keypair, initRev } =
      await createHostedRepo('raw-profile')
    const avatar = await stageBlob(did, 'avatar-bytes')
    const banner = await stageBlob(did, 'banner-bytes')

    await putPdsRecord(database, {
      did,
      collection: 'app.bsky.actor.profile',
      rkey: 'self',
      record: {
        $type: 'app.bsky.actor.profile',
        displayName: 'New Name',
        description: 'Fresh bio',
        avatar: avatar.ref,
        banner: banner.ref
      }
    })

    const upstream = {
      did,
      handle,
      displayName: 'Old Name',
      description: 'Old bio',
      avatar: 'https://cdn.bsky.app/old-avatar',
      banner: 'https://cdn.bsky.app/old-banner',
      followersCount: 12
    }

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.actor.getProfile',
      search: `?actor=${did}`,
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify(upstream),
      appView: APPVIEW,
      keypair
    })

    expect(patched).not.toBeNull()
    expect(patched!.lag).toBeGreaterThanOrEqual(0)
    expect(JSON.parse(patched!.body)).toEqual({
      did,
      handle,
      displayName: 'New Name',
      description: 'Fresh bio',
      avatar: blobEndpointUrl(did, avatar.cid),
      banner: blobEndpointUrl(did, banner.cid),
      followersCount: 12
    })

    // Another account's profile is passed through unchanged.
    const other = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.actor.getProfile',
      search: '?actor=did:plc:otheraccountaaaaaaaaaaaa',
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({
        did: 'did:plc:otheraccountaaaaaaaaaaaa',
        handle: 'other.bsky.social',
        displayName: 'Other'
      }),
      appView: APPVIEW,
      keypair
    })
    expect(other).toBeNull()
  })

  it('patches only the signed-in account in app.bsky.actor.getProfiles', async () => {
    const { did, handle, keypair, initRev } =
      await createHostedRepo('raw-profiles')
    await putPdsRecord(database, {
      did,
      collection: 'app.bsky.actor.profile',
      rkey: 'self',
      record: {
        $type: 'app.bsky.actor.profile',
        displayName: 'Updated Self',
        description: 'Bio without images'
      }
    })

    const upstream = {
      profiles: [
        {
          did: 'did:plc:otherprofileaaaaaaaaaaaa',
          handle: 'bob.bsky.social',
          displayName: 'Bob'
        },
        {
          did,
          handle,
          displayName: 'Stale Self',
          description: 'Old bio',
          avatar: 'https://cdn.bsky.app/stale-avatar',
          banner: 'https://cdn.bsky.app/stale-banner'
        }
      ]
    }

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.actor.getProfiles',
      search: `?actors=${did}`,
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify(upstream),
      appView: APPVIEW,
      keypair
    })

    expect(patched).not.toBeNull()
    expect(JSON.parse(patched!.body)).toEqual({
      profiles: [
        {
          did: 'did:plc:otherprofileaaaaaaaaaaaa',
          handle: 'bob.bsky.social',
          displayName: 'Bob'
        },
        {
          did,
          handle,
          displayName: 'Updated Self',
          description: 'Bio without images'
        }
      ]
    })
  })

  it('prepends new posts newest-first in app.bsky.feed.getTimeline with 0 counts', async () => {
    const { did, handle, keypair } = await createHostedRepo('raw-timeline')
    const avatar = await stageBlob(did, 'timeline-avatar')
    const profileWrite = await putPdsRecord(database, {
      did,
      collection: 'app.bsky.actor.profile',
      rkey: 'self',
      record: {
        $type: 'app.bsky.actor.profile',
        displayName: 'Alice',
        avatar: avatar.ref
      }
    })
    // AppView already saw the profile write, so only the posts below are newer.
    const appViewRev = profileWrite.commit!.rev

    const firstPost = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'First new post',
        createdAt: '2026-12-01T10:00:01.000Z'
      }
    })
    const secondPost = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Second new post',
        createdAt: '2026-12-01T10:00:02.000Z'
      }
    })

    const upstream = {
      cursor: 'cursor-1',
      feed: [
        {
          post: {
            uri: 'at://did:plc:someoneelseaaaaaaaaaaaaa/app.bsky.feed.post/1',
            cid: 'bafyold',
            author: {
              did: 'did:plc:someoneelseaaaaaaaaaaaaa',
              handle: 'other.bsky.social'
            },
            record: { $type: 'app.bsky.feed.post', text: 'Older AppView post' },
            indexedAt: '2026-11-30T10:00:00.000Z'
          }
        }
      ]
    }

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getTimeline',
      search: '',
      pdsHostname: PDS_HOSTNAME,
      rev: appViewRev,
      body: JSON.stringify(upstream),
      appView: APPVIEW,
      keypair
    })

    expect(patched).not.toBeNull()
    const body = JSON.parse(patched!.body) as {
      cursor: string
      feed: Array<{ post: Record<string, unknown> }>
    }
    expect(body.cursor).toBe('cursor-1')
    expect(body.feed.map((item) => item.post.uri)).toEqual([
      secondPost.uri,
      firstPost.uri,
      'at://did:plc:someoneelseaaaaaaaaaaaaa/app.bsky.feed.post/1'
    ])
    expect(body.feed[0].post).toMatchObject({
      uri: secondPost.uri,
      cid: secondPost.cid,
      likeCount: 0,
      replyCount: 0,
      repostCount: 0,
      quoteCount: 0,
      author: {
        did,
        handle,
        displayName: 'Alice',
        avatar: blobEndpointUrl(did, avatar.cid)
      },
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Second new post',
        createdAt: '2026-12-01T10:00:02.000Z'
      }
    })
  })

  it('patches app.bsky.feed.getAuthorFeed for the signed-in account and leaves other feeds unchanged', async () => {
    const { did, handle, keypair, initRev } =
      await createHostedRepo('raw-author')
    await putPdsRecord(database, {
      did,
      collection: 'app.bsky.actor.profile',
      rkey: 'self',
      record: {
        $type: 'app.bsky.actor.profile',
        displayName: 'New Author Name'
      }
    })
    const newPost = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Brand new author post',
        createdAt: '2026-12-01T11:00:00.000Z'
      }
    })

    const ownFeed = {
      feed: [
        {
          post: {
            uri: `at://${did}/app.bsky.feed.post/older`,
            cid: 'bafyolder',
            author: { did, handle, displayName: 'Stale Name' },
            record: { $type: 'app.bsky.feed.post', text: 'Older post' },
            indexedAt: '2026-11-29T10:00:00.000Z'
          }
        }
      ]
    }

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getAuthorFeed',
      search: `?actor=${did}`,
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify(ownFeed),
      appView: APPVIEW,
      keypair
    })

    expect(patched).not.toBeNull()
    const body = JSON.parse(patched!.body) as {
      feed: Array<{ post: { uri: string; author: { displayName?: string } } }>
    }
    expect(body.feed.map((item) => item.post.uri)).toEqual([
      newPost.uri,
      `at://${did}/app.bsky.feed.post/older`
    ])
    expect(body.feed[1].post.author.displayName).toBe('New Author Name')

    // Empty own feed still gets the user's new post when actor matches.
    const emptyOwn = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getAuthorFeed',
      search: `?actor=${handle}`,
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({ feed: [] }),
      appView: APPVIEW,
      keypair
    })
    expect(emptyOwn).not.toBeNull()
    expect(
      (JSON.parse(emptyOwn!.body) as { feed: Array<{ post: { uri: string } }> })
        .feed
    ).toHaveLength(1)

    // Another user's feed is never patched.
    const otherFeed = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getAuthorFeed',
      search: '?actor=bob.bsky.social',
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({
        feed: [
          {
            post: {
              uri: 'at://did:plc:bobaaaaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/1',
              cid: 'bafybob',
              author: {
                did: 'did:plc:bobaaaaaaaaaaaaaaaaaaaaa',
                handle: 'bob.bsky.social'
              },
              record: { $type: 'app.bsky.feed.post', text: 'Bob post' },
              indexedAt: '2026-11-29T10:00:00.000Z'
            }
          }
        ]
      }),
      appView: APPVIEW,
      keypair
    })
    expect(otherFeed).toBeNull()
  })

  it('updates own profile on own posts in app.bsky.feed.getActorLikes', async () => {
    const { did, handle, keypair, initRev } =
      await createHostedRepo('raw-likes')
    const avatar = await stageBlob(did, 'likes-avatar')
    await putPdsRecord(database, {
      did,
      collection: 'app.bsky.actor.profile',
      rkey: 'self',
      record: {
        $type: 'app.bsky.actor.profile',
        displayName: 'Updated Liked Author',
        avatar: avatar.ref
      }
    })

    const upstream = {
      feed: [
        {
          post: {
            uri: `at://${did}/app.bsky.feed.post/self1`,
            cid: 'bafyself1',
            author: { did, handle, displayName: 'Old Name' },
            record: { $type: 'app.bsky.feed.post', text: 'My post' },
            indexedAt: '2026-11-29T10:00:00.000Z'
          }
        },
        {
          post: {
            uri: 'at://did:plc:otheraaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/1',
            cid: 'bafyother1',
            author: {
              did: 'did:plc:otheraaaaaaaaaaaaaaaaaaa',
              handle: 'other.bsky.social',
              displayName: 'Other'
            },
            record: { $type: 'app.bsky.feed.post', text: 'Other post' },
            indexedAt: '2026-11-29T09:00:00.000Z'
          }
        }
      ]
    }

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getActorLikes',
      search: `?actor=${did}`,
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify(upstream),
      appView: APPVIEW,
      keypair
    })

    expect(patched).not.toBeNull()
    const body = JSON.parse(patched!.body) as {
      feed: Array<{ post: { author: Record<string, unknown> } }>
    }
    expect(body.feed[0].post.author).toEqual({
      did,
      handle,
      displayName: 'Updated Liked Author',
      avatar: blobEndpointUrl(did, avatar.cid)
    })
    expect(body.feed[1].post.author).toEqual({
      did: 'did:plc:otheraaaaaaaaaaaaaaaaaaa',
      handle: 'other.bsky.social',
      displayName: 'Other'
    })
  })

  it('updates own profile and inserts own replies in app.bsky.feed.getPostThread', async () => {
    const { did, handle, keypair, initRev } =
      await createHostedRepo('raw-thread')
    const rootUri = `at://${did}/app.bsky.feed.post/root1`
    const rootCid = 'bafyroot1'

    await putPdsRecord(database, {
      did,
      collection: 'app.bsky.actor.profile',
      rkey: 'self',
      record: {
        $type: 'app.bsky.actor.profile',
        displayName: 'Thread Author New'
      }
    })

    const reply1 = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'First reply',
        reply: {
          root: { uri: rootUri, cid: rootCid },
          parent: { uri: rootUri, cid: rootCid }
        },
        createdAt: '2026-12-01T11:01:00.000Z'
      }
    })
    const reply2 = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Nested reply',
        reply: {
          root: { uri: rootUri, cid: rootCid },
          parent: { uri: reply1.uri, cid: reply1.cid }
        },
        createdAt: '2026-12-01T11:02:00.000Z'
      }
    })
    // Unrelated post should not appear in this thread.
    await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Unrelated post',
        createdAt: '2026-12-01T11:03:00.000Z'
      }
    })

    const upstream = {
      thread: {
        $type: 'app.bsky.feed.defs#threadViewPost',
        post: {
          uri: rootUri,
          cid: rootCid,
          author: { did, handle, displayName: 'Thread Author Old' },
          record: { $type: 'app.bsky.feed.post', text: 'Root post' },
          indexedAt: '2026-11-30T10:00:00.000Z'
        },
        replies: []
      }
    }

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getPostThread',
      search: `?uri=${encodeURIComponent(rootUri)}`,
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify(upstream),
      appView: APPVIEW,
      keypair
    })

    expect(patched).not.toBeNull()
    const body = JSON.parse(patched!.body) as {
      thread: {
        post: { author: { displayName: string } }
        replies: Array<{
          $type: string
          post: { uri: string }
          replies?: Array<{ post: { uri: string } }>
        }>
      }
    }
    expect(body.thread.post.author.displayName).toBe('Thread Author New')
    expect(body.thread.replies).toHaveLength(1)
    expect(body.thread.replies[0].$type).toBe(
      'app.bsky.feed.defs#threadViewPost'
    )
    expect(body.thread.replies[0].post.uri).toBe(reply1.uri)
    expect(body.thread.replies[0].replies?.[0].post.uri).toBe(reply2.uri)
  })

  it('formats image, external, record, recordWithMedia and gallery embeds and omits video embeds', async () => {
    const { did, keypair, initRev } = await createHostedRepo('raw-embeds')
    const imgBlob = await stageBlob(did, 'post-image-bytes', 'image/jpeg')
    const thumbBlob = await stageBlob(did, 'ext-thumb-bytes', 'image/png')
    const videoBlob = await stageBlob(did, 'video-bytes', 'video/mp4')

    const quotedPostUri =
      'at://did:plc:quotedauthoraaaaaaaaaaaa/app.bsky.feed.post/q1'
    vi.mocked(safeRemoteFetch).mockResolvedValue(
      appViewAnswer({
        posts: [
          {
            uri: quotedPostUri,
            cid: 'bafyquoted',
            author: {
              did: 'did:plc:quotedauthoraaaaaaaaaaaa',
              handle: 'quoted.bsky.social'
            },
            record: { $type: 'app.bsky.feed.post', text: 'Quoted text' },
            indexedAt: '2026-11-28T00:00:00.000Z'
          }
        ]
      })
    )

    const imagePost = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Image post',
        embed: {
          $type: 'app.bsky.embed.images',
          images: [
            {
              image: imgBlob.ref,
              alt: 'A photo',
              aspectRatio: { width: 800, height: 600 }
            }
          ]
        },
        createdAt: '2026-12-01T11:00:01.000Z'
      }
    })

    const externalPost = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'External link',
        embed: {
          $type: 'app.bsky.embed.external',
          external: {
            uri: 'https://example.com/article',
            title: 'Example',
            description: 'An article',
            thumb: thumbBlob.ref
          }
        },
        createdAt: '2026-12-01T11:00:02.000Z'
      }
    })

    const quotePost = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Quote post',
        embed: {
          $type: 'app.bsky.embed.record',
          record: { uri: quotedPostUri, cid: 'bafyquoted' }
        },
        createdAt: '2026-12-01T11:00:03.000Z'
      }
    })

    const recordWithMediaPost = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Quote with image',
        embed: {
          $type: 'app.bsky.embed.recordWithMedia',
          record: {
            $type: 'app.bsky.embed.record',
            record: { uri: quotedPostUri, cid: 'bafyquoted' }
          },
          media: {
            $type: 'app.bsky.embed.images',
            images: [{ image: imgBlob.ref, alt: 'Media alt' }]
          }
        },
        createdAt: '2026-12-01T11:00:04.000Z'
      }
    })

    const videoPost = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Video post',
        embed: {
          $type: 'app.bsky.embed.video',
          video: videoBlob.ref
        },
        createdAt: '2026-12-01T11:00:05.000Z'
      }
    })

    const galleryPost = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Gallery post',
        embed: {
          $type: 'app.bsky.embed.gallery',
          items: [
            {
              $type: 'app.bsky.embed.gallery#image',
              image: imgBlob.ref,
              alt: 'Gallery alt'
            }
          ]
        },
        createdAt: '2026-12-01T11:00:06.000Z'
      }
    })

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getTimeline',
      search: '',
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({ feed: [] }),
      appView: APPVIEW,
      keypair
    })

    expect(patched).not.toBeNull()
    const byUri = new Map(
      (
        JSON.parse(patched!.body) as {
          feed: Array<{ post: { uri: string; embed?: unknown } }>
        }
      ).feed.map((item) => [item.post.uri, item.post.embed])
    )

    expect(byUri.get(imagePost.uri)).toEqual({
      $type: 'app.bsky.embed.images#view',
      images: [
        {
          thumb: blobEndpointUrl(did, imgBlob.cid),
          fullsize: blobEndpointUrl(did, imgBlob.cid),
          alt: 'A photo',
          aspectRatio: { width: 800, height: 600 }
        }
      ]
    })

    expect(byUri.get(externalPost.uri)).toEqual({
      $type: 'app.bsky.embed.external#view',
      external: {
        uri: 'https://example.com/article',
        title: 'Example',
        description: 'An article',
        thumb: blobEndpointUrl(did, thumbBlob.cid)
      }
    })

    expect(byUri.get(quotePost.uri)).toEqual({
      $type: 'app.bsky.embed.record#view',
      record: {
        $type: 'app.bsky.embed.record#viewRecord',
        uri: quotedPostUri,
        cid: 'bafyquoted',
        author: {
          did: 'did:plc:quotedauthoraaaaaaaaaaaa',
          handle: 'quoted.bsky.social'
        },
        value: { $type: 'app.bsky.feed.post', text: 'Quoted text' },
        indexedAt: '2026-11-28T00:00:00.000Z'
      }
    })

    expect(byUri.get(recordWithMediaPost.uri)).toEqual({
      $type: 'app.bsky.embed.recordWithMedia#view',
      record: {
        $type: 'app.bsky.embed.record#view',
        record: {
          $type: 'app.bsky.embed.record#viewRecord',
          uri: quotedPostUri,
          cid: 'bafyquoted',
          author: {
            did: 'did:plc:quotedauthoraaaaaaaaaaaa',
            handle: 'quoted.bsky.social'
          },
          value: { $type: 'app.bsky.feed.post', text: 'Quoted text' },
          indexedAt: '2026-11-28T00:00:00.000Z'
        }
      },
      media: {
        $type: 'app.bsky.embed.images#view',
        images: [
          {
            thumb: blobEndpointUrl(did, imgBlob.cid),
            fullsize: blobEndpointUrl(did, imgBlob.cid),
            alt: 'Media alt'
          }
        ]
      }
    })

    expect(byUri.get(galleryPost.uri)).toEqual({
      $type: 'app.bsky.embed.gallery#view',
      items: [
        {
          $type: 'app.bsky.embed.gallery#viewImage',
          thumbnail: blobEndpointUrl(did, imgBlob.cid),
          fullsize: blobEndpointUrl(did, imgBlob.cid),
          alt: 'Gallery alt'
        }
      ]
    })

    // Video embeds are left out of patched posts.
    expect(byUri.get(videoPost.uri)).toBeUndefined()
  })

  it('falls back to viewNotFound when a quoted record cannot be fetched', async () => {
    const { did, keypair, initRev } =
      await createHostedRepo('raw-quote-missing')
    const missingUri =
      'at://did:plc:missingaaaaaaaaaaaaaaaaa/app.bsky.feed.post/1'
    vi.mocked(safeRemoteFetch).mockResolvedValue(appViewAnswer({ posts: [] }))

    await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Quote missing post',
        embed: {
          $type: 'app.bsky.embed.record',
          record: { uri: missingUri, cid: 'bafymissing' }
        },
        createdAt: '2026-12-01T11:00:00.000Z'
      }
    })

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getTimeline',
      search: '',
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({ feed: [] }),
      appView: APPVIEW,
      keypair
    })

    const body = JSON.parse(patched!.body) as {
      feed: Array<{ post: { embed: unknown } }>
    }
    expect(body.feed[0].post.embed).toEqual({
      $type: 'app.bsky.embed.record#view',
      record: {
        $type: 'app.bsky.embed.record#viewNotFound',
        uri: missingUri,
        notFound: true
      }
    })
  })

  it('passes through when nothing was written after rev, only non-patched records were written, or body is invalid JSON', async () => {
    const { did, keypair, initRev } = await createHostedRepo('raw-passthrough')

    // Nothing written after rev.
    expect(
      await patchReadAfterWriteResponse({
        database,
        did,
        nsid: 'app.bsky.feed.getTimeline',
        search: '',
        pdsHostname: PDS_HOSTNAME,
        rev: initRev,
        body: JSON.stringify({ feed: [] }),
        appView: APPVIEW,
        keypair
      })
    ).toBeNull()

    // Likes, follows, reposts are not patched.
    const likeWrite = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.like',
      record: {
        $type: 'app.bsky.feed.like',
        subject: {
          uri: 'at://did:plc:otheraaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/1',
          cid: 'bafyliked'
        },
        createdAt: '2026-12-01T11:00:00.000Z'
      }
    })
    expect(
      await patchReadAfterWriteResponse({
        database,
        did,
        nsid: 'app.bsky.feed.getTimeline',
        search: '',
        pdsHostname: PDS_HOSTNAME,
        rev: initRev,
        body: JSON.stringify({ feed: [] }),
        appView: APPVIEW,
        keypair
      })
    ).toBeNull()

    // A post written after rev, but rev is already at or past that commit.
    const postWrite = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Already indexed',
        createdAt: '2026-12-01T11:01:00.000Z'
      }
    })
    expect(
      await patchReadAfterWriteResponse({
        database,
        did,
        nsid: 'app.bsky.feed.getTimeline',
        search: '',
        pdsHostname: PDS_HOSTNAME,
        rev: postWrite.commit!.rev,
        body: JSON.stringify({ feed: [] }),
        appView: APPVIEW,
        keypair
      })
    ).toBeNull()

    // Invalid JSON from upstream logs a warning and passes through unchanged.
    const warn = vi.spyOn(logger, 'warn')
    expect(
      await patchReadAfterWriteResponse({
        database,
        did,
        nsid: 'app.bsky.feed.getTimeline',
        search: '',
        pdsHostname: PDS_HOSTNAME,
        rev: likeWrite.commit!.rev,
        body: 'not-json{',
        appView: APPVIEW,
        keypair
      })
    ).toBeNull()
    expect(warn).toHaveBeenCalled()

    // Unsupported NSID passes through.
    expect(
      await patchReadAfterWriteResponse({
        database,
        did,
        nsid: 'app.bsky.feed.getPosts',
        search: '',
        pdsHostname: PDS_HOSTNAME,
        rev: initRev,
        body: JSON.stringify({ posts: [] }),
        appView: APPVIEW,
        keypair
      })
    ).toBeNull()
  })

  it('includes the newest post when more than 10 posts were written after rev', async () => {
    const { did, keypair } = await createHostedRepo('raw-many-posts')
    const base = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Baseline post',
        createdAt: '2026-12-01T10:00:00.000Z'
      }
    })
    let newestUri = ''
    for (let i = 1; i <= 12; i++) {
      const created = await createPdsRecord(database, {
        did,
        collection: 'app.bsky.feed.post',
        record: {
          $type: 'app.bsky.feed.post',
          text: `Post ${i}`,
          createdAt: `2026-12-01T11:${String(i).padStart(2, '0')}:00.000Z`
        }
      })
      newestUri = created.uri
    }

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getTimeline',
      search: '',
      pdsHostname: PDS_HOSTNAME,
      rev: base.commit!.rev,
      body: JSON.stringify({ feed: [] }),
      appView: APPVIEW,
      keypair
    })

    expect(patched).not.toBeNull()
    const body = JSON.parse(patched!.body) as {
      feed: Array<{ post: { uri: string } }>
    }
    expect(body.feed).toHaveLength(10)
    expect(body.feed[0].post.uri).toBe(newestUri)
  })

  it('patches getProfile when a profile edit is followed by 11 posts after rev', async () => {
    const { did, handle, keypair, initRev } = await createHostedRepo(
      'raw-profile-many-posts'
    )

    await putPdsRecord(database, {
      did,
      collection: 'app.bsky.actor.profile',
      rkey: 'self',
      record: {
        $type: 'app.bsky.actor.profile',
        displayName: 'Edited Name',
        description: 'Edited bio'
      }
    })

    for (let i = 1; i <= 11; i++) {
      await createPdsRecord(database, {
        did,
        collection: 'app.bsky.feed.post',
        record: {
          $type: 'app.bsky.feed.post',
          text: `Post ${i}`,
          createdAt: `2026-12-01T11:${String(i).padStart(2, '0')}:00.000Z`
        }
      })
    }

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.actor.getProfile',
      search: `?actor=${encodeURIComponent(did)}`,
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({
        did,
        handle,
        displayName: 'Old Name',
        description: 'Old bio'
      }),
      appView: APPVIEW,
      keypair
    })

    expect(patched).not.toBeNull()
    const body = JSON.parse(patched!.body) as {
      displayName?: string
      description?: string
    }
    expect(body.displayName).toBe('Edited Name')
    expect(body.description).toBe('Edited bio')
  })

  it('patches a new account first post when the AppView is at the empty initial commit rev', async () => {
    const username = 'raw-first-post'
    await database.createAccount({
      email: `${username}@${TEST_DOMAIN}`,
      username,
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: `priv-${username}`,
      publicKey: `pub-${username}`
    })
    const actor = (await database.getActorFromUsername({
      username,
      domain: TEST_DOMAIN
    }))!
    const did = `did:plc:${username
      .replace(/[^a-z]/g, '')
      .padEnd(24, 'a')
      .slice(0, 24)}`
    const handle = `${username}.${PDS_HOSTNAME}`
    const keypair = await Secp256k1Keypair.create({ exportable: true })
    const created = await createPdsRepo(database, {
      did,
      actorId: actor.id,
      domain: TEST_DOMAIN,
      handle,
      signingKey: keypair
    })

    const firstPost = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Hello from a brand new account',
        createdAt: '2026-12-01T11:00:00.000Z'
      }
    })

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getTimeline',
      search: '',
      pdsHostname: PDS_HOSTNAME,
      rev: created.commit.rev,
      body: JSON.stringify({ feed: [] }),
      appView: APPVIEW,
      keypair
    })

    expect(patched).not.toBeNull()
    const body = JSON.parse(patched!.body) as {
      feed: Array<{ post: { uri: string; record: { text: string } } }>
    }
    expect(body.feed.map((item) => item.post.uri)).toEqual([firstPost.uri])
    expect(body.feed[0].post.record.text).toBe('Hello from a brand new account')
  })

  it('patches a profile edit when the profile is the only record in the repo', async () => {
    const username = 'raw-only-profile'
    await database.createAccount({
      email: `${username}@${TEST_DOMAIN}`,
      username,
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: `priv-${username}`,
      publicKey: `pub-${username}`
    })
    const actor = (await database.getActorFromUsername({
      username,
      domain: TEST_DOMAIN
    }))!
    const did = `did:plc:${username
      .replace(/[^a-z]/g, '')
      .padEnd(24, 'a')
      .slice(0, 24)}`
    const handle = `${username}.${PDS_HOSTNAME}`
    const keypair = await Secp256k1Keypair.create({ exportable: true })
    await createPdsRepo(database, {
      did,
      actorId: actor.id,
      domain: TEST_DOMAIN,
      handle,
      signingKey: keypair
    })

    const initialProfile = await putPdsRecord(database, {
      did,
      collection: 'app.bsky.actor.profile',
      rkey: 'self',
      record: {
        $type: 'app.bsky.actor.profile',
        displayName: 'Initial Name'
      }
    })
    await putPdsRecord(database, {
      did,
      collection: 'app.bsky.actor.profile',
      rkey: 'self',
      record: {
        $type: 'app.bsky.actor.profile',
        displayName: 'Edited Name'
      }
    })

    expect(initialProfile.commit).not.toBeNull()
    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.actor.getProfile',
      search: `?actor=${encodeURIComponent(did)}`,
      pdsHostname: PDS_HOSTNAME,
      rev: initialProfile.commit!.rev,
      body: JSON.stringify({
        did,
        handle,
        displayName: 'Initial Name'
      }),
      appView: APPVIEW,
      keypair
    })

    expect(patched).not.toBeNull()
    const body = JSON.parse(patched!.body) as { displayName: string }
    expect(body.displayName).toBe('Edited Name')
  })

  it('does not insert new posts on paged getTimeline or getAuthorFeed requests with a cursor, but still updates own author profile', async () => {
    const { did, handle, keypair } = await createHostedRepo('raw-cursor')
    const base = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Baseline post',
        createdAt: '2026-12-01T10:00:00.000Z'
      }
    })
    await putPdsRecord(database, {
      did,
      collection: 'app.bsky.actor.profile',
      rkey: 'self',
      record: {
        $type: 'app.bsky.actor.profile',
        displayName: 'Updated Name'
      }
    })
    const newPost = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'New post not on page 2',
        createdAt: '2026-12-01T11:00:00.000Z'
      }
    })

    const existingFeed = {
      feed: [
        {
          post: {
            uri: base.uri,
            cid: base.cid,
            author: { did, handle, displayName: 'Old Name' },
            record: { $type: 'app.bsky.feed.post', text: 'Baseline post' },
            indexedAt: '2026-11-29T10:00:00.000Z'
          }
        }
      ]
    }

    const timelinePage = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getTimeline',
      search: '?cursor=page-2',
      pdsHostname: PDS_HOSTNAME,
      rev: base.commit!.rev,
      body: JSON.stringify(existingFeed),
      appView: APPVIEW,
      keypair
    })
    expect(timelinePage).not.toBeNull()
    const timelineBody = JSON.parse(timelinePage!.body) as {
      feed: Array<{ post: { uri: string; author: { displayName?: string } } }>
    }
    expect(timelineBody.feed.map((item) => item.post.uri)).toEqual([base.uri])
    expect(timelineBody.feed[0].post.author.displayName).toBe('Updated Name')
    expect(
      timelineBody.feed.some((item) => item.post.uri === newPost.uri)
    ).toBe(false)

    const authorPage = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getAuthorFeed',
      search: `?actor=${did}&cursor=page-2`,
      pdsHostname: PDS_HOSTNAME,
      rev: base.commit!.rev,
      body: JSON.stringify(existingFeed),
      appView: APPVIEW,
      keypair
    })
    expect(authorPage).not.toBeNull()
    const authorBody = JSON.parse(authorPage!.body) as {
      feed: Array<{ post: { uri: string; author: { displayName?: string } } }>
    }
    expect(authorBody.feed.map((item) => item.post.uri)).toEqual([base.uri])
    expect(authorBody.feed[0].post.author.displayName).toBe('Updated Name')
  })

  it('patches getAuthorFeed when the first item is a pinned post', async () => {
    const { did, handle, keypair } = await createHostedRepo('raw-pinned')
    const base = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Pinned baseline',
        createdAt: '2026-11-01T10:00:00.000Z'
      }
    })
    const newPost = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'New post after pin',
        createdAt: '2026-12-01T11:00:00.000Z'
      }
    })

    const pinnedFeed = {
      feed: [
        {
          post: {
            uri: base.uri,
            cid: base.cid,
            author: { did, handle },
            record: { $type: 'app.bsky.feed.post', text: 'Pinned baseline' },
            indexedAt: '2026-11-01T10:00:00.000Z'
          },
          reason: {
            $type: 'app.bsky.feed.defs#reasonPin'
          }
        }
      ]
    }

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getAuthorFeed',
      search: `?actor=${handle}`,
      pdsHostname: PDS_HOSTNAME,
      rev: base.commit!.rev,
      body: JSON.stringify(pinnedFeed),
      appView: APPVIEW,
      keypair
    })

    expect(patched).not.toBeNull()
    const body = JSON.parse(patched!.body) as {
      feed: Array<{ post: { uri: string } }>
    }
    expect(body.feed.map((item) => item.post.uri)).toEqual([
      newPost.uri,
      base.uri
    ])
  })

  it('skips a broken record block with an info log and patches with the remaining valid records', async () => {
    const { did, keypair } = await createHostedRepo('raw-broken-block')
    const base = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Baseline',
        createdAt: '2026-12-01T10:00:00.000Z'
      }
    })
    const validPost = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Valid post',
        createdAt: '2026-12-01T11:00:00.000Z'
      }
    })

    const badCid = 'bafybrokenblockcid'
    const badRev = `${validPost.commit!.rev}z`
    await database.putPdsBlocks({
      did,
      blocks: [
        { cid: badCid, bytes: Buffer.from([0xff, 0xff, 0xff]), repoRev: badRev }
      ]
    })
    await database.upsertPdsRecord({
      did,
      collection: 'app.bsky.feed.post',
      rkey: '3brokenblock00',
      cid: badCid,
      repoRev: badRev,
      indexedAt: Date.now()
    })

    const info = vi.spyOn(logger, 'info')
    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getTimeline',
      search: '',
      pdsHostname: PDS_HOSTNAME,
      rev: base.commit!.rev,
      body: JSON.stringify({ feed: [] }),
      appView: APPVIEW,
      keypair
    })

    expect(patched).not.toBeNull()
    const body = JSON.parse(patched!.body) as {
      feed: Array<{ post: { uri: string } }>
    }
    expect(body.feed.map((item) => item.post.uri)).toEqual([validPost.uri])
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({
        did,
        cid: badCid
      })
    )
    const logged = info.mock.calls.find(
      ([arg]) =>
        typeof arg === 'object' &&
        arg !== null &&
        (arg as Record<string, unknown>).cid === badCid
    )?.[0] as Record<string, unknown>
    expect(Object.keys(logged).sort()).toEqual(['cid', 'did', 'message'])
  })

  it('skips records beyond the 2 MiB block size budget before fetching blocks', async () => {
    const { did, keypair } = await createHostedRepo('raw-size-budget')
    const base = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Baseline',
        createdAt: '2026-12-01T10:00:00.000Z'
      }
    })
    const largeText = 'a'.repeat(800 * 1024)
    const post1 = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: largeText,
        createdAt: '2026-12-01T11:01:00.000Z'
      }
    })
    const post2 = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: largeText,
        createdAt: '2026-12-01T11:02:00.000Z'
      }
    })
    const post3 = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: largeText,
        createdAt: '2026-12-01T11:03:00.000Z'
      }
    })

    const getBlocksSpy = vi.spyOn(database, 'getPdsBlocks')
    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getTimeline',
      search: '',
      pdsHostname: PDS_HOSTNAME,
      rev: base.commit!.rev,
      body: JSON.stringify({ feed: [] }),
      appView: APPVIEW,
      keypair
    })

    expect(patched).not.toBeNull()
    const body = JSON.parse(patched!.body) as {
      feed: Array<{ post: { uri: string } }>
    }
    expect(body.feed.map((item) => item.post.uri)).toEqual([
      post3.uri,
      post2.uri
    ])
    expect(getBlocksSpy).toHaveBeenCalledWith({
      did,
      cids: expect.not.arrayContaining([post1.cid])
    })
  })

  it('batches quoted posts from three quote posts into one AppView getPosts call', async () => {
    const { did, keypair } = await createHostedRepo('raw-batch-quotes')
    const base = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Baseline',
        createdAt: '2026-12-01T10:00:00.000Z'
      }
    })

    const uris = [
      'at://did:plc:quotedauthoraaaaaaaaaaaa/app.bsky.feed.post/q1',
      'at://did:plc:quotedauthoraaaaaaaaaaaa/app.bsky.feed.post/q2',
      'at://did:plc:quotedauthoraaaaaaaaaaaa/app.bsky.feed.post/q3'
    ]
    vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
      appViewAnswer({
        posts: uris.map((uri, i) => ({
          uri,
          cid: `bafyq${i + 1}`,
          author: {
            did: 'did:plc:quotedauthoraaaaaaaaaaaa',
            handle: 'quoted.bsky.social'
          },
          record: { $type: 'app.bsky.feed.post', text: `Quoted ${i + 1}` },
          indexedAt: `2026-11-28T00:00:0${i}.000Z`
        }))
      })
    )

    for (let i = 0; i < uris.length; i++) {
      await createPdsRecord(database, {
        did,
        collection: 'app.bsky.feed.post',
        record: {
          $type: 'app.bsky.feed.post',
          text: `Quote ${i + 1}`,
          embed: {
            $type: 'app.bsky.embed.record',
            record: { uri: uris[i], cid: `bafyq${i + 1}` }
          },
          createdAt: `2026-12-01T11:0${i + 1}:00.000Z`
        }
      })
    }

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getTimeline',
      search: '',
      pdsHostname: PDS_HOSTNAME,
      rev: base.commit!.rev,
      body: JSON.stringify({ feed: [] }),
      appView: APPVIEW,
      keypair
    })

    expect(patched).not.toBeNull()
    expect(safeRemoteFetch).toHaveBeenCalledTimes(1)
    const fetchUrl = new URL(vi.mocked(safeRemoteFetch).mock.calls[0][0].url)
    expect(fetchUrl.pathname).toBe('/xrpc/app.bsky.feed.getPosts')
    expect(fetchUrl.searchParams.getAll('uris').sort()).toEqual(
      [...uris].sort()
    )

    const body = JSON.parse(patched!.body) as {
      feed: Array<{
        post: { embed?: { record?: { $type?: string; uri?: string } } }
      }>
    }
    expect(body.feed.map((item) => item.post.embed?.record?.$type)).toEqual([
      'app.bsky.embed.record#viewRecord',
      'app.bsky.embed.record#viewRecord',
      'app.bsky.embed.record#viewRecord'
    ])
  })

  it('logs only the error name and no part of the body on AppView JSON parse failure', async () => {
    const { did, keypair } = await createHostedRepo('raw-parse-log')
    const base = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Baseline',
        createdAt: '2026-12-01T10:00:00.000Z'
      }
    })
    await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'New post',
        createdAt: '2026-12-01T11:00:00.000Z'
      }
    })

    const sentinel = 'SECRET_OTHER_USER_POST_CONTENT_12345'
    const warn = vi.spyOn(logger, 'warn')
    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getTimeline',
      search: '',
      pdsHostname: PDS_HOSTNAME,
      rev: base.commit!.rev,
      body: `{"feed":[{"text":"${sentinel}`,
      appView: APPVIEW,
      keypair
    })

    expect(patched).toBeNull()
    expect(warn).toHaveBeenCalledTimes(1)
    const logged = warn.mock.calls[0][0] as Record<string, unknown>
    const serialized = JSON.stringify(logged, (_key, value) =>
      value instanceof Error
        ? { name: value.name, message: value.message }
        : value
    )
    expect(serialized).not.toContain(sentinel)
    expect(logged.errorName).toBe('SyntaxError')
    expect(logged.err).toBeUndefined()
  })

  it('never leaks another hosted account’s posts or profile edits into timeline, author feed, or getProfile', async () => {
    const accountA = await createHostedRepo('raw-acct-a')
    const accountB = await createHostedRepo('raw-acct-b')

    const postA = await createPdsRecord(database, {
      did: accountA.did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Account A post',
        createdAt: '2026-12-01T10:00:00.000Z'
      }
    })

    await putPdsRecord(database, {
      did: accountB.did,
      collection: 'app.bsky.actor.profile',
      rkey: 'self',
      record: {
        $type: 'app.bsky.actor.profile',
        displayName: 'Account B Secret'
      }
    })
    await createPdsRecord(database, {
      did: accountB.did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Account B post',
        createdAt: '2026-12-01T11:00:00.000Z'
      }
    })

    const timeline = await patchReadAfterWriteResponse({
      database,
      did: accountA.did,
      nsid: 'app.bsky.feed.getTimeline',
      search: '',
      pdsHostname: PDS_HOSTNAME,
      rev: accountA.initRev,
      body: JSON.stringify({ feed: [] }),
      appView: APPVIEW,
      keypair: accountA.keypair
    })
    expect(timeline).not.toBeNull()
    const timelineBody = JSON.parse(timeline!.body) as {
      feed: Array<{ post: { uri: string } }>
    }
    expect(timelineBody.feed.map((item) => item.post.uri)).toEqual([postA.uri])

    const authorFeed = await patchReadAfterWriteResponse({
      database,
      did: accountA.did,
      nsid: 'app.bsky.feed.getAuthorFeed',
      search: `?actor=${encodeURIComponent(accountA.did)}`,
      pdsHostname: PDS_HOSTNAME,
      rev: accountA.initRev,
      body: JSON.stringify({ feed: [] }),
      appView: APPVIEW,
      keypair: accountA.keypair
    })
    expect(authorFeed).not.toBeNull()
    const authorBody = JSON.parse(authorFeed!.body) as {
      feed: Array<{ post: { uri: string } }>
    }
    expect(authorBody.feed.map((item) => item.post.uri)).toEqual([postA.uri])

    const profile = await patchReadAfterWriteResponse({
      database,
      did: accountA.did,
      nsid: 'app.bsky.actor.getProfile',
      search: `?actor=${encodeURIComponent(accountA.did)}`,
      pdsHostname: PDS_HOSTNAME,
      rev: accountA.initRev,
      body: JSON.stringify({
        did: accountA.did,
        handle: accountA.handle,
        displayName: 'Original A'
      }),
      appView: APPVIEW,
      keypair: accountA.keypair
    })
    expect(profile).toBeNull()
  })

  it('returns null without querying records when rev is empty', async () => {
    const { did, keypair } = await createHostedRepo('raw-empty-rev')
    await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Post',
        createdAt: '2026-12-01T10:00:00.000Z'
      }
    })

    const listSpy = vi.spyOn(database, 'listPdsRecordsSinceRev')
    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getTimeline',
      search: '',
      pdsHostname: PDS_HOSTNAME,
      rev: '',
      body: JSON.stringify({ feed: [] }),
      appView: APPVIEW,
      keypair
    })

    expect(patched).toBeNull()
    expect(listSpy).not.toHaveBeenCalled()
  })

  it('computes lag in milliseconds since the oldest patched record was indexed', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(1_700_000_000_000)
      const { did, keypair, initRev } = await createHostedRepo('raw-lag-clock')

      vi.setSystemTime(1_700_000_005_000)
      await createPdsRecord(database, {
        did,
        collection: 'app.bsky.feed.post',
        record: {
          $type: 'app.bsky.feed.post',
          text: 'Oldest patched post',
          createdAt: '2023-11-14T22:13:25.000Z'
        }
      })

      vi.setSystemTime(1_700_000_012_000)
      await createPdsRecord(database, {
        did,
        collection: 'app.bsky.feed.post',
        record: {
          $type: 'app.bsky.feed.post',
          text: 'Newest patched post',
          createdAt: '2023-11-14T22:13:32.000Z'
        }
      })

      const patched = await patchReadAfterWriteResponse({
        database,
        did,
        nsid: 'app.bsky.feed.getTimeline',
        search: '',
        pdsHostname: PDS_HOSTNAME,
        rev: initRev,
        body: JSON.stringify({ feed: [] }),
        appView: APPVIEW,
        keypair,
        now: 1_700_000_020_000
      })

      expect(patched).not.toBeNull()
      expect(patched!.lag).toBe(15_000)
    } finally {
      vi.useRealTimers()
    }
  })

  it('only patches profile from the record with rkey self', async () => {
    const { did, handle, keypair, initRev } =
      await createHostedRepo('raw-profile-rkey')

    await putPdsRecord(database, {
      did,
      collection: 'app.bsky.actor.profile',
      rkey: 'other',
      record: {
        $type: 'app.bsky.actor.profile',
        displayName: 'Wrong Rkey'
      }
    })

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.actor.getProfile',
      search: `?actor=${encodeURIComponent(did)}`,
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({
        did,
        handle,
        displayName: 'Original'
      }),
      appView: APPVIEW,
      keypair
    })

    expect(patched).toBeNull()
  })

  it('getTimeline skips local posts older than the last page item and deduplicates posts already in the page', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(1_700_000_000_000)
      const { did, handle, keypair, initRev } = await createHostedRepo(
        'raw-timeline-bounds'
      )

      vi.setSystemTime(1_700_000_010_000)
      await createPdsRecord(database, {
        did,
        collection: 'app.bsky.feed.post',
        record: {
          $type: 'app.bsky.feed.post',
          text: 'Older than page end',
          createdAt: '2023-11-14T22:13:30.000Z'
        }
      })

      vi.setSystemTime(1_700_000_030_000)
      const dupPost = await createPdsRecord(database, {
        did,
        collection: 'app.bsky.feed.post',
        record: {
          $type: 'app.bsky.feed.post',
          text: 'Already in page',
          createdAt: '2023-11-14T22:13:50.000Z'
        }
      })

      vi.setSystemTime(1_700_000_040_000)
      const newPost = await createPdsRecord(database, {
        did,
        collection: 'app.bsky.feed.post',
        record: {
          $type: 'app.bsky.feed.post',
          text: 'Brand new post',
          createdAt: '2023-11-14T22:14:00.000Z'
        }
      })

      const pageLastUri =
        'at://did:plc:otheraaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/last'
      const patched = await patchReadAfterWriteResponse({
        database,
        did,
        nsid: 'app.bsky.feed.getTimeline',
        search: '',
        pdsHostname: PDS_HOSTNAME,
        rev: initRev,
        body: JSON.stringify({
          feed: [
            {
              post: {
                uri: dupPost.uri,
                cid: dupPost.cid,
                author: { did, handle },
                record: {
                  $type: 'app.bsky.feed.post',
                  text: 'Already in page'
                },
                indexedAt: new Date(1_700_000_030_000).toISOString()
              }
            },
            {
              post: {
                uri: pageLastUri,
                cid: 'bafylast',
                author: {
                  did: 'did:plc:otheraaaaaaaaaaaaaaaaaaa',
                  handle: 'other.bsky.social'
                },
                record: { $type: 'app.bsky.feed.post', text: 'Page end' },
                indexedAt: new Date(1_700_000_020_000).toISOString()
              }
            }
          ]
        }),
        appView: APPVIEW,
        keypair
      })

      expect(patched).not.toBeNull()
      const body = JSON.parse(patched!.body) as {
        feed: Array<{ post: { uri: string } }>
      }
      expect(body.feed.map((item) => item.post.uri)).toEqual([
        newPost.uri,
        dupPost.uri,
        pageLastUri
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('patches an empty getAuthorFeed for both the account DID and handle', async () => {
    const { did, handle, keypair, initRev } =
      await createHostedRepo('raw-empty-author')
    const created = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'First post',
        createdAt: '2026-12-01T10:00:00.000Z'
      }
    })

    const byDid = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getAuthorFeed',
      search: `?actor=${encodeURIComponent(did)}`,
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({ feed: [] }),
      appView: APPVIEW,
      keypair
    })
    expect(byDid).not.toBeNull()
    expect(
      (JSON.parse(byDid!.body) as { feed: Array<{ post: { uri: string } }> })
        .feed
    ).toHaveLength(1)
    expect(
      (JSON.parse(byDid!.body) as { feed: Array<{ post: { uri: string } }> })
        .feed[0].post.uri
    ).toBe(created.uri)

    const byHandle = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getAuthorFeed',
      search: `?actor=${encodeURIComponent(handle)}`,
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({ feed: [] }),
      appView: APPVIEW,
      keypair
    })
    expect(byHandle).not.toBeNull()
    expect(
      (
        JSON.parse(byHandle!.body) as {
          feed: Array<{ post: { uri: string } }>
        }
      ).feed[0].post.uri
    ).toBe(created.uri)
  })

  it('getPostThread ignores replies to another thread root and deduplicates replies already in the thread', async () => {
    const { did, handle, keypair, initRev } =
      await createHostedRepo('raw-thread-guards')
    const rootUri =
      'at://did:plc:otheraaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/root'
    const otherRootUri =
      'at://did:plc:otheraaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/other-root'

    const existingReply = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Existing reply',
        reply: {
          root: { uri: rootUri, cid: 'bafyroot' },
          parent: { uri: rootUri, cid: 'bafyroot' }
        },
        createdAt: '2026-12-01T10:00:00.000Z'
      }
    })
    await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Other thread reply',
        reply: {
          root: { uri: otherRootUri, cid: 'bafyotherroot' },
          parent: { uri: rootUri, cid: 'bafyroot' }
        },
        createdAt: '2026-12-01T10:01:00.000Z'
      }
    })
    const newReply = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'New reply',
        reply: {
          root: { uri: rootUri, cid: 'bafyroot' },
          parent: { uri: rootUri, cid: 'bafyroot' }
        },
        createdAt: '2026-12-01T10:02:00.000Z'
      }
    })

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getPostThread',
      search: `?uri=${encodeURIComponent(rootUri)}`,
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({
        thread: {
          $type: 'app.bsky.feed.defs#threadViewPost',
          post: {
            uri: rootUri,
            cid: 'bafyroot',
            author: {
              did: 'did:plc:otheraaaaaaaaaaaaaaaaaaa',
              handle: 'other.bsky.social'
            },
            record: { $type: 'app.bsky.feed.post', text: 'Root' },
            indexedAt: '2026-12-01T09:00:00.000Z'
          },
          replies: [
            {
              $type: 'app.bsky.feed.defs#threadViewPost',
              post: {
                uri: existingReply.uri,
                cid: existingReply.cid,
                author: { did, handle },
                record: {
                  $type: 'app.bsky.feed.post',
                  text: 'Existing reply'
                },
                indexedAt: '2026-12-01T10:00:00.000Z'
              }
            }
          ]
        }
      }),
      appView: APPVIEW,
      keypair
    })

    expect(patched).not.toBeNull()
    const body = JSON.parse(patched!.body) as {
      thread: { replies: Array<{ post: { uri: string } }> }
    }
    expect(body.thread.replies.map((reply) => reply.post.uri)).toEqual([
      newReply.uri,
      existingReply.uri
    ])
  })

  it('omits video media inside a recordWithMedia embed', async () => {
    const { did, keypair, initRev } =
      await createHostedRepo('raw-rwm-video-omit')
    const videoBlob = await stageBlob(did, 'rwm-video', 'video/mp4')
    const quotedUri =
      'at://did:plc:otheraaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/quoted'

    vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
      appViewAnswer({
        posts: [
          {
            uri: quotedUri,
            cid: 'bafyquoted',
            author: {
              did: 'did:plc:otheraaaaaaaaaaaaaaaaaaa',
              handle: 'other.bsky.social'
            },
            record: { $type: 'app.bsky.feed.post', text: 'Quoted' },
            indexedAt: '2026-12-01T09:00:00.000Z'
          }
        ]
      })
    )

    await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Quote with video',
        embed: {
          $type: 'app.bsky.embed.recordWithMedia',
          record: {
            record: { uri: quotedUri, cid: 'bafyquoted' }
          },
          media: {
            $type: 'app.bsky.embed.video',
            video: videoBlob.ref
          }
        },
        createdAt: '2026-12-01T10:00:00.000Z'
      }
    })

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getTimeline',
      search: '',
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({ feed: [] }),
      appView: APPVIEW,
      keypair
    })

    expect(patched).not.toBeNull()
    const body = JSON.parse(patched!.body) as {
      feed: Array<{ post: { embed?: unknown } }>
    }
    expect(body.feed[0].post.embed).toBeUndefined()
  })

  it('applies the getAuthorFeed filter to local posts', async () => {
    const { did, keypair, initRev } =
      await createHostedRepo('raw-author-filter')
    const imgBlob = await stageBlob(did, 'filter-image', 'image/jpeg')
    const videoBlob = await stageBlob(did, 'filter-video', 'video/mp4')
    const otherRootUri =
      'at://did:plc:otheraaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/otherroot'
    vi.mocked(safeRemoteFetch).mockResolvedValue(appViewAnswer({ posts: [] }))

    const selfRoot = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Self root',
        createdAt: '2026-12-01T11:00:01.000Z'
      }
    })
    const textReply = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Text reply',
        reply: {
          root: { uri: selfRoot.uri, cid: selfRoot.cid },
          parent: { uri: selfRoot.uri, cid: selfRoot.cid }
        },
        createdAt: '2026-12-01T11:00:02.000Z'
      }
    })
    const imageReply = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Image reply',
        reply: {
          root: { uri: selfRoot.uri, cid: selfRoot.cid },
          parent: { uri: selfRoot.uri, cid: selfRoot.cid }
        },
        embed: {
          $type: 'app.bsky.embed.images',
          images: [{ image: imgBlob.ref, alt: 'img' }]
        },
        createdAt: '2026-12-01T11:00:03.000Z'
      }
    })
    const orphanReply = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Orphan reply',
        reply: {
          root: { uri: selfRoot.uri, cid: selfRoot.cid },
          parent: {
            uri: `at://${did}/app.bsky.feed.post/missing`,
            cid: 'bafymissing'
          }
        },
        createdAt: '2026-12-01T11:00:04.000Z'
      }
    })
    const otherRootReply = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Other root reply',
        reply: {
          root: { uri: otherRootUri, cid: 'bafyotherroot' },
          parent: { uri: otherRootUri, cid: 'bafyotherroot' }
        },
        createdAt: '2026-12-01T11:00:05.000Z'
      }
    })
    const plainPost = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Plain',
        createdAt: '2026-12-01T11:00:06.000Z'
      }
    })
    const videoPost = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Video',
        embed: { $type: 'app.bsky.embed.video', video: videoBlob.ref },
        createdAt: '2026-12-01T11:00:07.000Z'
      }
    })
    const galleryPost = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Gallery',
        embed: {
          $type: 'app.bsky.embed.gallery',
          items: [
            {
              $type: 'app.bsky.embed.gallery#image',
              image: imgBlob.ref,
              alt: 'g'
            }
          ]
        },
        createdAt: '2026-12-01T11:00:08.000Z'
      }
    })
    const rwmImagePost = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'RWM image',
        embed: {
          $type: 'app.bsky.embed.recordWithMedia',
          record: {
            $type: 'app.bsky.embed.record',
            record: { uri: otherRootUri, cid: 'bafyotherroot' }
          },
          media: {
            $type: 'app.bsky.embed.images',
            images: [{ image: imgBlob.ref, alt: 'm' }]
          }
        },
        createdAt: '2026-12-01T11:00:09.000Z'
      }
    })
    const rwmVideoPost = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'RWM video',
        embed: {
          $type: 'app.bsky.embed.recordWithMedia',
          record: {
            $type: 'app.bsky.embed.record',
            record: { uri: otherRootUri, cid: 'bafyotherroot' }
          },
          media: { $type: 'app.bsky.embed.video', video: videoBlob.ref }
        },
        createdAt: '2026-12-01T11:00:10.000Z'
      }
    })

    const feedUris = async (filter?: string) => {
      const patched = await patchReadAfterWriteResponse({
        database,
        did,
        nsid: 'app.bsky.feed.getAuthorFeed',
        search: `?actor=${encodeURIComponent(did)}${filter ? `&filter=${filter}` : ''}`,
        pdsHostname: PDS_HOSTNAME,
        rev: initRev,
        body: JSON.stringify({ feed: [] }),
        appView: APPVIEW,
        keypair
      })
      expect(patched).not.toBeNull()
      return (
        JSON.parse(patched!.body) as {
          feed: Array<{ post: { uri: string } }>
        }
      ).feed
        .map((item) => item.post.uri)
        .sort()
    }

    const all = [
      selfRoot.uri,
      textReply.uri,
      imageReply.uri,
      orphanReply.uri,
      otherRootReply.uri,
      plainPost.uri,
      videoPost.uri,
      galleryPost.uri,
      rwmImagePost.uri,
      rwmVideoPost.uri
    ].sort()

    expect(await feedUris()).toEqual(all)
    expect(await feedUris('posts_with_replies')).toEqual(all)
    expect(await feedUris('posts_and_replies_only')).toEqual(all)
    expect(await feedUris('unknown_filter')).toEqual(all)

    expect(await feedUris('posts_no_replies')).toEqual(
      [
        selfRoot.uri,
        plainPost.uri,
        videoPost.uri,
        galleryPost.uri,
        rwmImagePost.uri,
        rwmVideoPost.uri
      ].sort()
    )

    expect(await feedUris('posts_with_media')).toEqual(
      [imageReply.uri, galleryPost.uri, rwmImagePost.uri].sort()
    )

    expect(await feedUris('posts_with_video')).toEqual(
      [videoPost.uri, rwmVideoPost.uri].sort()
    )

    expect(await feedUris('posts_and_author_threads')).toEqual(
      [
        selfRoot.uri,
        textReply.uri,
        imageReply.uri,
        plainPost.uri,
        videoPost.uri,
        galleryPost.uri,
        rwmImagePost.uri,
        rwmVideoPost.uri
      ].sort()
    )
  })

  it('answers a getPostThread NotFound from local records with a local parent chain and the AppView ancestor', async () => {
    const { did, keypair, initRev } = await createHostedRepo('raw-notfound')
    const appViewParentUri =
      'at://did:plc:otheraaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/parent'

    const localGrandparent = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Local grandparent',
        reply: {
          root: { uri: appViewParentUri, cid: 'bafyappviewparent' },
          parent: { uri: appViewParentUri, cid: 'bafyappviewparent' }
        },
        createdAt: '2026-12-01T10:59:00.000Z'
      }
    })
    const localParent = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Local parent',
        reply: {
          root: { uri: appViewParentUri, cid: 'bafyappviewparent' },
          parent: { uri: localGrandparent.uri, cid: localGrandparent.cid }
        },
        createdAt: '2026-12-01T11:00:00.000Z'
      }
    })
    const requested = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Requested',
        reply: {
          root: { uri: appViewParentUri, cid: 'bafyappviewparent' },
          parent: { uri: localParent.uri, cid: localParent.cid }
        },
        createdAt: '2026-12-01T11:01:00.000Z'
      }
    })

    vi.mocked(safeRemoteFetch).mockResolvedValueOnce(
      appViewAnswer({
        thread: {
          $type: 'app.bsky.feed.defs#threadViewPost',
          post: {
            uri: appViewParentUri,
            cid: 'bafyappviewparent',
            author: {
              did: 'did:plc:otheraaaaaaaaaaaaaaaaaaa',
              handle: 'other.bsky.social'
            },
            record: { $type: 'app.bsky.feed.post', text: 'AppView parent' },
            indexedAt: '2026-11-30T10:00:00.000Z'
          }
        }
      })
    )

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getPostThread',
      search: `?uri=${encodeURIComponent(requested.uri)}&parentHeight=10`,
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({ error: 'NotFound', message: 'Post not found' }),
      appView: APPVIEW,
      keypair,
      status: 400
    })

    expect(patched).not.toBeNull()
    expect(patched!.status).toBe(200)
    expect(patched!.lag).toBeGreaterThanOrEqual(0)
    const body = JSON.parse(patched!.body) as {
      thread: {
        $type: string
        post: { uri: string }
        parent?: {
          post: { uri: string }
          parent?: {
            post: { uri: string }
            parent?: { post: { uri: string }; parent?: unknown }
          }
        }
      }
    }
    expect(body.thread.$type).toBe('app.bsky.feed.defs#threadViewPost')
    expect(body.thread.post.uri).toBe(requested.uri)
    expect(body.thread.parent?.post.uri).toBe(localParent.uri)
    expect(body.thread.parent?.parent?.post.uri).toBe(localGrandparent.uri)
    expect(body.thread.parent?.parent?.parent?.post.uri).toBe(appViewParentUri)
    expect(body.thread.parent?.parent?.parent?.parent).toBeUndefined()

    const fetchUrl = new URL(vi.mocked(safeRemoteFetch).mock.calls[0][0].url)
    expect(fetchUrl.pathname).toBe('/xrpc/app.bsky.feed.getPostThread')
    expect(fetchUrl.searchParams.get('uri')).toBe(appViewParentUri)
    expect(fetchUrl.searchParams.get('depth')).toBe('0')
    // Two local parents and the AppView post itself use three of the ten.
    expect(fetchUrl.searchParams.get('parentHeight')).toBe('7')
  })

  it('passes through getPostThread NotFound for another account or a non-local post, other 400 errors, and resolves a handle-form uri', async () => {
    const { did, handle, keypair, initRev } = await createHostedRepo(
      'raw-notfound-guards'
    )
    const requested = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Requested',
        createdAt: '2026-12-01T11:00:00.000Z'
      }
    })
    vi.mocked(safeRemoteFetch).mockResolvedValue(appViewAnswer({ posts: [] }))

    const notFound = (uri: string, error = 'NotFound') =>
      patchReadAfterWriteResponse({
        database,
        did,
        nsid: 'app.bsky.feed.getPostThread',
        search: `?uri=${encodeURIComponent(uri)}`,
        pdsHostname: PDS_HOSTNAME,
        rev: initRev,
        body: JSON.stringify({ error }),
        appView: APPVIEW,
        keypair,
        status: 400
      })

    // Another account's uri.
    expect(
      await notFound(
        'at://did:plc:otheraaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/1'
      )
    ).toBeNull()
    // The account's own uri, but not a local post written after rev.
    expect(
      await notFound(`at://${did}/app.bsky.feed.post/notwritten`)
    ).toBeNull()
    // Another 400 error name.
    expect(await notFound(requested.uri, 'InvalidRequest')).toBeNull()

    // A handle-form uri resolves to the account's own post.
    const byHandle = await notFound(
      `at://${handle}/app.bsky.feed.post/${requested.uri.split('/').at(-1)}`
    )
    expect(byHandle).not.toBeNull()
    expect(byHandle!.status).toBe(200)
    const body = JSON.parse(byHandle!.body) as {
      thread: { post: { uri: string } }
    }
    expect(body.thread.post.uri).toBe(requested.uri)
  })

  it('formats gallery embeds at the top level and inside recordWithMedia, trimming to 10 and skipping unknown items', async () => {
    const { did, keypair, initRev } = await createHostedRepo('raw-gallery')
    const imgBlob = await stageBlob(did, 'gallery-image', 'image/jpeg')
    vi.mocked(safeRemoteFetch).mockResolvedValue(appViewAnswer({ posts: [] }))

    const items = [
      { $type: 'app.bsky.embed.unknown#item' },
      ...Array.from({ length: 11 }, (_, i) => ({
        $type: 'app.bsky.embed.gallery#image',
        image: imgBlob.ref,
        alt: `Image ${i + 1}`
      }))
    ]

    const galleryPost = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Gallery',
        embed: { $type: 'app.bsky.embed.gallery', items },
        createdAt: '2026-12-01T11:00:01.000Z'
      }
    })
    const rwmGalleryPost = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'RWM gallery',
        embed: {
          $type: 'app.bsky.embed.recordWithMedia',
          record: {
            $type: 'app.bsky.embed.record',
            record: {
              uri: 'at://did:plc:otheraaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/q',
              cid: 'bafyq'
            }
          },
          media: {
            $type: 'app.bsky.embed.gallery',
            items: [
              {
                $type: 'app.bsky.embed.gallery#image',
                image: imgBlob.ref,
                alt: 'Media'
              }
            ]
          }
        },
        createdAt: '2026-12-01T11:00:02.000Z'
      }
    })

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getTimeline',
      search: '',
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({ feed: [] }),
      appView: APPVIEW,
      keypair
    })

    expect(patched).not.toBeNull()
    const byUri = new Map(
      (
        JSON.parse(patched!.body) as {
          feed: Array<{ post: { uri: string; embed?: unknown } }>
        }
      ).feed.map((item) => [item.post.uri, item.post.embed])
    )

    const gallery = byUri.get(galleryPost.uri) as {
      $type: string
      items: Array<{
        $type: string
        thumbnail: string
        fullsize: string
        alt: string
      }>
    }
    expect(gallery.$type).toBe('app.bsky.embed.gallery#view')
    expect(gallery.items).toHaveLength(9)
    expect(gallery.items[0]).toEqual({
      $type: 'app.bsky.embed.gallery#viewImage',
      thumbnail: blobEndpointUrl(did, imgBlob.cid),
      fullsize: blobEndpointUrl(did, imgBlob.cid),
      alt: 'Image 1'
    })

    const rwm = byUri.get(rwmGalleryPost.uri) as {
      media: { $type: string; items: unknown[] }
    }
    expect(rwm.media.$type).toBe('app.bsky.embed.gallery#view')
    expect(rwm.media.items).toHaveLength(1)
  })

  it('resolves a quoted starter pack through the AppView and falls back to viewNotFound', async () => {
    const { did, keypair, initRev } = await createHostedRepo('raw-starterpack')
    const spUri =
      'at://did:plc:creatoraaaaaaaaaaaaaaaaa/app.bsky.graph.starterpack/3abc'
    const missingSpUri =
      'at://did:plc:creatoraaaaaaaaaaaaaaaaa/app.bsky.graph.starterpack/missing'

    vi.mocked(safeRemoteFetch).mockImplementation(async ({ url }) => {
      const parsed = new URL(url)
      if (parsed.pathname === '/xrpc/app.bsky.graph.getStarterPack') {
        if (parsed.searchParams.get('starterPack') === spUri) {
          return appViewAnswer({
            starterPack: {
              uri: spUri,
              cid: 'bafysp',
              record: { $type: 'app.bsky.graph.starterpack', name: 'Pack' },
              creator: {
                did: 'did:plc:creatoraaaaaaaaaaaaaaaaa',
                handle: 'creator.bsky.social'
              },
              indexedAt: '2026-11-28T00:00:00.000Z',
              listItemCount: 3,
              joinedWeekCount: 1,
              joinedAllTimeCount: 5,
              labels: []
            }
          })
        }
        return appViewAnswer({ error: 'NotFound' }, 400)
      }
      return appViewAnswer({ posts: [] })
    })

    const quotePost = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Quote pack',
        embed: {
          $type: 'app.bsky.embed.record',
          record: { uri: spUri, cid: 'bafysp' }
        },
        createdAt: '2026-12-01T11:00:01.000Z'
      }
    })
    const missingQuotePost = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Quote missing pack',
        embed: {
          $type: 'app.bsky.embed.record',
          record: { uri: missingSpUri, cid: 'bafymissing' }
        },
        createdAt: '2026-12-01T11:00:02.000Z'
      }
    })

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getTimeline',
      search: '',
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({ feed: [] }),
      appView: APPVIEW,
      keypair
    })

    expect(patched).not.toBeNull()
    const byUri = new Map(
      (
        JSON.parse(patched!.body) as {
          feed: Array<{ post: { uri: string; embed?: unknown } }>
        }
      ).feed.map((item) => [item.post.uri, item.post.embed])
    )

    expect(byUri.get(quotePost.uri)).toEqual({
      $type: 'app.bsky.embed.record#view',
      record: {
        $type: 'app.bsky.graph.defs#starterPackViewBasic',
        uri: spUri,
        cid: 'bafysp',
        record: { $type: 'app.bsky.graph.starterpack', name: 'Pack' },
        creator: {
          did: 'did:plc:creatoraaaaaaaaaaaaaaaaa',
          handle: 'creator.bsky.social'
        },
        indexedAt: '2026-11-28T00:00:00.000Z',
        listItemCount: 3,
        joinedWeekCount: 1,
        joinedAllTimeCount: 5,
        labels: []
      }
    })
    expect(byUri.get(missingQuotePost.uri)).toEqual({
      $type: 'app.bsky.embed.record#view',
      record: {
        $type: 'app.bsky.embed.record#viewNotFound',
        uri: missingSpUri,
        notFound: true
      }
    })
  })

  it('builds a quote of the account’s own unindexed post locally, single and batched, and leaves another repo’s missing quote as viewNotFound', async () => {
    const { did, handle, keypair, initRev } =
      await createHostedRepo('raw-own-quote')
    const ownQuoted = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Own quoted',
        createdAt: '2026-12-01T10:00:00.000Z'
      }
    })
    const otherMissingUri =
      'at://did:plc:otheraaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/missing'
    vi.mocked(safeRemoteFetch).mockResolvedValue(appViewAnswer({ posts: [] }))

    const quotePost = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Quote own',
        embed: {
          $type: 'app.bsky.embed.record',
          record: { uri: ownQuoted.uri, cid: ownQuoted.cid }
        },
        createdAt: '2026-12-01T11:00:01.000Z'
      }
    })
    const missingQuotePost = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Quote other missing',
        embed: {
          $type: 'app.bsky.embed.record',
          record: { uri: otherMissingUri, cid: 'bafymissing' }
        },
        createdAt: '2026-12-01T11:00:02.000Z'
      }
    })

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getTimeline',
      search: '',
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({ feed: [] }),
      appView: APPVIEW,
      keypair
    })

    expect(patched).not.toBeNull()
    const byUri = new Map(
      (
        JSON.parse(patched!.body) as {
          feed: Array<{ post: { uri: string; embed?: unknown } }>
        }
      ).feed.map((item) => [item.post.uri, item.post.embed])
    )

    expect(byUri.get(quotePost.uri)).toEqual({
      $type: 'app.bsky.embed.record#view',
      record: {
        $type: 'app.bsky.embed.record#viewRecord',
        uri: ownQuoted.uri,
        cid: ownQuoted.cid,
        author: { did, handle },
        value: {
          $type: 'app.bsky.feed.post',
          text: 'Own quoted',
          createdAt: '2026-12-01T10:00:00.000Z'
        },
        indexedAt: expect.any(String)
      }
    })
    expect(byUri.get(missingQuotePost.uri)).toEqual({
      $type: 'app.bsky.embed.record#view',
      record: {
        $type: 'app.bsky.embed.record#viewNotFound',
        uri: otherMissingUri,
        notFound: true
      }
    })

    // Single path: a NotFound thread whose requested post quotes an own post.
    const requested = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Requested quote',
        embed: {
          $type: 'app.bsky.embed.record',
          record: { uri: ownQuoted.uri, cid: ownQuoted.cid }
        },
        createdAt: '2026-12-01T11:00:03.000Z'
      }
    })
    const single = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getPostThread',
      search: `?uri=${encodeURIComponent(requested.uri)}`,
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({ error: 'NotFound' }),
      appView: APPVIEW,
      keypair,
      status: 400
    })
    expect(single).not.toBeNull()
    const singleBody = JSON.parse(single!.body) as {
      thread: {
        post: { embed?: { record?: { $type?: string; uri?: string } } }
      }
    }
    expect(singleBody.thread.post.embed?.record?.$type).toBe(
      'app.bsky.embed.record#viewRecord'
    )
    expect(singleBody.thread.post.embed?.record?.uri).toBe(ownQuoted.uri)
  })

  it('builds an own quote locally only for a post written after rev, at the version the quote names', async () => {
    const { did, keypair } = await createHostedRepo('raw-own-quote-guards')
    const indexed = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Already indexed',
        createdAt: '2026-12-01T09:00:00.000Z'
      }
    })
    // The AppView has seen everything up to here.
    const rev = indexed.commit!.rev
    const fresh = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Fresh',
        createdAt: '2026-12-01T10:00:00.000Z'
      }
    })
    vi.mocked(safeRemoteFetch).mockResolvedValue(appViewAnswer({ posts: [] }))

    const quote = (text: string, uri: string, cid: string) =>
      createPdsRecord(database, {
        did,
        collection: 'app.bsky.feed.post',
        record: {
          $type: 'app.bsky.feed.post',
          text,
          embed: { $type: 'app.bsky.embed.record', record: { uri, cid } },
          createdAt: '2026-12-01T11:00:00.000Z'
        }
      })
    // The AppView left out a post it has indexed: held back, not unindexed.
    const quotesIndexed = await quote('q1', indexed.uri, indexed.cid)
    // Another version than the one stored.
    const quotesOtherCid = await quote('q2', fresh.uri, 'bafyreiother')
    const quotesFresh = await quote('q3', fresh.uri, fresh.cid)

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getTimeline',
      search: '',
      pdsHostname: PDS_HOSTNAME,
      rev,
      body: JSON.stringify({ feed: [] }),
      appView: APPVIEW,
      keypair
    })
    const embedType = new Map(
      (
        JSON.parse(patched!.body) as {
          feed: Array<{
            post: { uri: string; embed?: { record: { $type: string } } }
          }>
        }
      ).feed.map((item) => [item.post.uri, item.post.embed?.record.$type])
    )
    expect(embedType.get(quotesIndexed.uri)).toBe(
      'app.bsky.embed.record#viewNotFound'
    )
    expect(embedType.get(quotesOtherCid.uri)).toBe(
      'app.bsky.embed.record#viewNotFound'
    )
    expect(embedType.get(quotesFresh.uri)).toBe(
      'app.bsky.embed.record#viewRecord'
    )
  })

  it('asks the AppView once per record, and never about an over-long uri', async () => {
    const { did, keypair, initRev } = await createHostedRepo('raw-call-budget')
    const packUri =
      'at://did:plc:packaaaaaaaaaaaaaaaaaaaa/app.bsky.graph.starterpack/p'
    const longUri = `at://did:plc:packaaaaaaaaaaaaaaaaaaaa/app.bsky.graph.starterpack/${'x'.repeat(9000)}`
    // An over-long quoted post never reaches the batched getPosts either.
    const longPostUri = `at://did:plc:packaaaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/${'x'.repeat(9000)}`
    for (const [i, uri] of [
      packUri,
      packUri,
      packUri,
      longUri,
      longPostUri
    ].entries()) {
      await createPdsRecord(database, {
        did,
        collection: 'app.bsky.feed.post',
        record: {
          $type: 'app.bsky.feed.post',
          text: `pack ${i}`,
          embed: {
            $type: 'app.bsky.embed.record',
            record: { uri, cid: 'bafypack' }
          },
          createdAt: `2026-12-01T11:00:0${i}.000Z`
        }
      })
    }
    vi.mocked(safeRemoteFetch).mockResolvedValue(appViewAnswer({}))

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getTimeline',
      search: '',
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({ feed: [] }),
      appView: APPVIEW,
      keypair
    })
    expect(patched).not.toBeNull()
    const urls = vi
      .mocked(safeRemoteFetch)
      .mock.calls.map((call) => new URL(call[0].url))
    expect(urls).toHaveLength(1)
    expect(urls[0].pathname).toBe('/xrpc/app.bsky.graph.getStarterPack')
    expect(urls[0].searchParams.get('starterPack')).toBe(packUri)
  })

  it('never asks the AppView about an over-long parent uri of a NotFound thread', async () => {
    const { did, keypair, initRev } = await createHostedRepo('raw-long-parent')
    const longParentUri = `at://did:plc:otheraaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/${'x'.repeat(9000)}`
    const requested = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Reply to a long uri',
        reply: {
          root: { uri: longParentUri, cid: 'bafylong' },
          parent: { uri: longParentUri, cid: 'bafylong' }
        },
        createdAt: '2026-12-01T11:00:00.000Z'
      }
    })
    vi.mocked(safeRemoteFetch).mockResolvedValue(appViewAnswer({}))

    const answered = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getPostThread',
      search: `?uri=${encodeURIComponent(requested.uri)}`,
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({ error: 'NotFound' }),
      appView: APPVIEW,
      keypair,
      status: 400
    })
    expect(answered).not.toBeNull()
    const thread = (
      JSON.parse(answered!.body) as {
        thread: { post: { uri: string }; parent?: unknown }
      }
    ).thread
    expect(thread.post.uri).toBe(requested.uri)
    expect(thread.parent).toBeUndefined()
    expect(vi.mocked(safeRemoteFetch)).not.toHaveBeenCalled()
  })

  it('answers a NotFound thread only for exactly a post uri, and stops a reply cycle at the requested post', async () => {
    const { did, keypair, initRev } = await createHostedRepo('raw-thread-cycle')
    const cycleParentUri = `at://${did}/app.bsky.feed.post/cycleparent`
    const requested = await putPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      rkey: 'cyclechild',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Child',
        reply: {
          root: { uri: cycleParentUri, cid: 'bafyroot' },
          parent: { uri: cycleParentUri, cid: 'bafyparent' }
        },
        createdAt: '2026-12-01T11:00:01.000Z'
      }
    })
    await putPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      rkey: 'cycleparent',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Parent',
        reply: {
          root: { uri: requested.uri, cid: requested.cid },
          parent: { uri: requested.uri, cid: requested.cid }
        },
        createdAt: '2026-12-01T11:00:00.000Z'
      }
    })
    vi.mocked(safeRemoteFetch).mockResolvedValue(appViewAnswer({}))

    const notFound = (uri: string) =>
      patchReadAfterWriteResponse({
        database,
        did,
        nsid: 'app.bsky.feed.getPostThread',
        search: `?uri=${encodeURIComponent(uri)}`,
        pdsHostname: PDS_HOSTNAME,
        rev: initRev,
        body: JSON.stringify({ error: 'NotFound' }),
        appView: APPVIEW,
        keypair,
        status: 400
      })

    expect(await notFound(`${requested.uri}/more`)).toBeNull()
    expect(await notFound(`${requested.uri}#frag`)).toBeNull()

    const answered = await notFound(requested.uri)
    expect(answered).not.toBeNull()
    const thread = (
      JSON.parse(answered!.body) as {
        thread: {
          post: { uri: string }
          parent?: { post: { uri: string }; parent?: unknown }
        }
      }
    ).thread
    expect(thread.post.uri).toBe(requested.uri)
    expect(thread.parent?.post.uri).toBe(cycleParentUri)
    expect(thread.parent?.parent).toBeUndefined()
    // The cycle never reaches the AppView for an ancestor.
    expect(
      vi
        .mocked(safeRemoteFetch)
        .mock.calls.some(
          (call) =>
            new URL(call[0].url).pathname ===
            '/xrpc/app.bsky.feed.getPostThread'
        )
    ).toBe(false)
  })

  it('sets pronouns and pinnedPost on profile views and pronouns on feed authors', async () => {
    const { did, handle, keypair, initRev } =
      await createHostedRepo('raw-profile-fields')
    const pinnedUri = `at://${did}/app.bsky.feed.post/pinned`
    await putPdsRecord(database, {
      did,
      collection: 'app.bsky.actor.profile',
      rkey: 'self',
      record: {
        $type: 'app.bsky.actor.profile',
        displayName: 'Fields',
        pronouns: 'they/them',
        pinnedPost: { uri: pinnedUri, cid: 'bafypinned' }
      }
    })

    const profile = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.actor.getProfile',
      search: `?actor=${encodeURIComponent(did)}`,
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({ did, handle, displayName: 'Old' }),
      appView: APPVIEW,
      keypair
    })
    expect(profile).not.toBeNull()
    const profileBody = JSON.parse(profile!.body) as Record<string, unknown>
    expect(profileBody.pronouns).toBe('they/them')
    expect(profileBody.pinnedPost).toEqual({
      uri: pinnedUri,
      cid: 'bafypinned'
    })

    const profiles = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.actor.getProfiles',
      search: `?actors=${encodeURIComponent(did)}`,
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({ profiles: [{ did, handle, displayName: 'Old' }] }),
      appView: APPVIEW,
      keypair
    })
    expect(profiles).not.toBeNull()
    const profilesBody = JSON.parse(profiles!.body) as {
      profiles: Array<Record<string, unknown>>
    }
    expect(profilesBody.profiles[0].pronouns).toBe('they/them')
    expect(profilesBody.profiles[0].pinnedPost).toEqual({
      uri: pinnedUri,
      cid: 'bafypinned'
    })

    await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Author post',
        createdAt: '2026-12-01T11:00:00.000Z'
      }
    })
    const timeline = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getTimeline',
      search: '',
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({ feed: [] }),
      appView: APPVIEW,
      keypair
    })
    expect(timeline).not.toBeNull()
    const timelineBody = JSON.parse(timeline!.body) as {
      feed: Array<{ post: { author: Record<string, unknown> } }>
    }
    expect(timelineBody.feed[0].post.author.pronouns).toBe('they/them')
  })

  it('counts a pinned post as part of a self-thread but not a reposted one', async () => {
    const { did, handle, keypair, initRev } =
      await createHostedRepo('raw-pin-thread')
    const pinnedUri = `at://${did}/app.bsky.feed.post/pinned`
    const pinnedCid = 'bafypinned'
    const reply = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Reply to pinned',
        reply: {
          root: { uri: pinnedUri, cid: pinnedCid },
          parent: { uri: pinnedUri, cid: pinnedCid }
        },
        createdAt: '2026-12-01T11:00:00.000Z'
      }
    })

    const feedWith = (reason: string) => ({
      feed: [
        {
          post: {
            uri: pinnedUri,
            cid: pinnedCid,
            author: { did, handle },
            record: { $type: 'app.bsky.feed.post', text: 'Pinned' },
            indexedAt: '2026-11-01T10:00:00.000Z'
          },
          reason: { $type: reason }
        }
      ]
    })

    const pinned = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getAuthorFeed',
      search: `?actor=${encodeURIComponent(did)}&filter=posts_and_author_threads`,
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify(feedWith('app.bsky.feed.defs#reasonPin')),
      appView: APPVIEW,
      keypair
    })
    expect(pinned).not.toBeNull()
    expect(
      (
        JSON.parse(pinned!.body) as {
          feed: Array<{ post: { uri: string } }>
        }
      ).feed.map((item) => item.post.uri)
    ).toEqual([reply.uri, pinnedUri])

    const reposted = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getAuthorFeed',
      search: `?actor=${encodeURIComponent(did)}&filter=posts_and_author_threads`,
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify(feedWith('app.bsky.feed.defs#reasonRepost')),
      appView: APPVIEW,
      keypair
    })
    expect(reposted).toBeNull()
  })

  it('terminates and inserts neither of two local posts that reply to each other', async () => {
    const { did, keypair, initRev } = await createHostedRepo('raw-mutual-reply')
    const rootUri = `at://${did}/app.bsky.feed.post/root`
    const aUri = `at://${did}/app.bsky.feed.post/mutuala`
    const bUri = `at://${did}/app.bsky.feed.post/mutualb`
    await putPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      rkey: 'mutuala',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'A',
        reply: {
          root: { uri: rootUri, cid: 'bafyroot' },
          parent: { uri: bUri, cid: 'bafyb' }
        },
        createdAt: '2026-12-01T11:00:00.000Z'
      }
    })
    await putPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      rkey: 'mutualb',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'B',
        reply: {
          root: { uri: rootUri, cid: 'bafyroot' },
          parent: { uri: aUri, cid: 'bafya' }
        },
        createdAt: '2026-12-01T11:00:01.000Z'
      }
    })

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getAuthorFeed',
      search: `?actor=${encodeURIComponent(did)}&filter=posts_and_author_threads`,
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({ feed: [] }),
      appView: APPVIEW,
      keypair
    })
    expect(patched).toBeNull()
  })

  it('leaves out a posts_with_media gallery with only unknown items and keeps one with an image', async () => {
    const { did, keypair, initRev } = await createHostedRepo(
      'raw-gallery-unknown'
    )
    const imgBlob = await stageBlob(did, 'gallery-unknown-image')
    vi.mocked(safeRemoteFetch).mockResolvedValue(appViewAnswer({ posts: [] }))

    await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Unknown gallery',
        embed: {
          $type: 'app.bsky.embed.gallery',
          items: [{ $type: 'app.bsky.embed.gallery#other' }]
        },
        createdAt: '2026-12-01T11:00:01.000Z'
      }
    })
    const imageGallery = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Image gallery',
        embed: {
          $type: 'app.bsky.embed.gallery',
          items: [
            {
              $type: 'app.bsky.embed.gallery#image',
              image: imgBlob.ref,
              alt: 'x'
            }
          ]
        },
        createdAt: '2026-12-01T11:00:02.000Z'
      }
    })

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getAuthorFeed',
      search: `?actor=${encodeURIComponent(did)}&filter=posts_with_media`,
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({ feed: [] }),
      appView: APPVIEW,
      keypair
    })
    expect(patched).not.toBeNull()
    expect(
      (
        JSON.parse(patched!.body) as {
          feed: Array<{ post: { uri: string } }>
        }
      ).feed.map((item) => item.post.uri)
    ).toEqual([imageGallery.uri])
  })

  it('builds a nested own quote one level deep and leaves the inner quote as viewNotFound', async () => {
    const { did, keypair, initRev } = await createHostedRepo('raw-nested-quote')
    vi.mocked(safeRemoteFetch).mockResolvedValue(appViewAnswer({ posts: [] }))

    const c = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'C',
        createdAt: '2026-12-01T10:00:00.000Z'
      }
    })
    const b = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'B',
        embed: {
          $type: 'app.bsky.embed.record',
          record: { uri: c.uri, cid: c.cid }
        },
        createdAt: '2026-12-01T10:01:00.000Z'
      }
    })
    const a = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'A',
        embed: {
          $type: 'app.bsky.embed.record',
          record: { uri: b.uri, cid: b.cid }
        },
        createdAt: '2026-12-01T10:02:00.000Z'
      }
    })

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getTimeline',
      search: '',
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({ feed: [] }),
      appView: APPVIEW,
      keypair
    })
    expect(patched).not.toBeNull()
    const feed = (
      JSON.parse(patched!.body) as {
        feed: Array<{ post: { uri: string; embed?: unknown } }>
      }
    ).feed
    const aPost = feed.find((item) => item.post.uri === a.uri)!
    const embed = aPost.post.embed as {
      record: {
        $type: string
        uri: string
        embeds: Array<{ record: { $type: string; uri: string } }>
      }
    }
    expect(embed.record.$type).toBe('app.bsky.embed.record#viewRecord')
    expect(embed.record.uri).toBe(b.uri)
    expect(embed.record.embeds[0].record.$type).toBe(
      'app.bsky.embed.record#viewNotFound'
    )
    expect(embed.record.embeds[0].record.uri).toBe(c.uri)
  })

  it('resolves a locally built quote’s own quote of an indexed post through the prefetch', async () => {
    const { did, keypair, initRev } =
      await createHostedRepo('raw-quote-prefetch')
    const imgBlob = await stageBlob(did, 'prefetch-image')
    const indexedUri =
      'at://did:plc:indexedaaaaaaaaaaaaaaaaa/app.bsky.feed.post/c'
    vi.mocked(safeRemoteFetch).mockImplementation(async ({ url }) => {
      const parsed = new URL(url)
      if (parsed.pathname === '/xrpc/app.bsky.feed.getPosts') {
        return appViewAnswer({
          posts: [
            {
              uri: indexedUri,
              cid: 'bafyindexedc',
              author: {
                did: 'did:plc:indexedaaaaaaaaaaaaaaaaa',
                handle: 'indexed.bsky.social'
              },
              record: { $type: 'app.bsky.feed.post', text: 'Indexed C' },
              indexedAt: '2026-11-28T00:00:00.000Z'
            }
          ]
        })
      }
      return appViewAnswer({ posts: [] })
    })

    const b = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'B',
        embed: {
          $type: 'app.bsky.embed.record',
          record: { uri: indexedUri, cid: 'bafyindexedc' }
        },
        createdAt: '2026-12-01T10:00:00.000Z'
      }
    })
    const a = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'A',
        embed: {
          $type: 'app.bsky.embed.recordWithMedia',
          record: {
            $type: 'app.bsky.embed.record',
            record: { uri: b.uri, cid: b.cid }
          },
          media: {
            $type: 'app.bsky.embed.images',
            images: [{ image: imgBlob.ref, alt: 'm' }]
          }
        },
        createdAt: '2026-12-01T10:01:00.000Z'
      }
    })

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getAuthorFeed',
      search: `?actor=${encodeURIComponent(did)}&filter=posts_with_media`,
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({ feed: [] }),
      appView: APPVIEW,
      keypair
    })
    expect(patched).not.toBeNull()
    const feed = (
      JSON.parse(patched!.body) as {
        feed: Array<{ post: { uri: string; embed?: unknown } }>
      }
    ).feed
    expect(feed.map((item) => item.post.uri)).toEqual([a.uri])
    const embed = feed[0].post.embed as {
      $type: string
      record: {
        record: {
          $type: string
          uri: string
          embeds: Array<{ record: { $type: string; uri: string } }>
        }
      }
    }
    expect(embed.$type).toBe('app.bsky.embed.recordWithMedia#view')
    expect(embed.record.record.$type).toBe('app.bsky.embed.record#viewRecord')
    expect(embed.record.record.uri).toBe(b.uri)
    expect(embed.record.record.embeds[0].record.$type).toBe(
      'app.bsky.embed.record#viewRecord'
    )
    expect(embed.record.record.embeds[0].record.uri).toBe(indexedUri)

    const getPostsCalls = vi
      .mocked(safeRemoteFetch)
      .mock.calls.map((call) => new URL(call[0].url))
      .filter((url) => url.pathname === '/xrpc/app.bsky.feed.getPosts')
    expect(getPostsCalls).toHaveLength(1)
    expect(getPostsCalls[0].searchParams.getAll('uris')).toEqual(
      expect.arrayContaining([b.uri, indexedUri])
    )
  })

  it('answers a NotFound thread with a local reply, one getPosts for its quotes, and only the nearest parent at parentHeight=1', async () => {
    const { did, keypair, initRev } = await createHostedRepo(
      'raw-notfound-replies'
    )
    const quotedUri =
      'at://did:plc:quotedaaaaaaaaaaaaaaaaa/app.bsky.feed.post/q'
    vi.mocked(safeRemoteFetch).mockImplementation(async ({ url }) => {
      const parsed = new URL(url)
      if (parsed.pathname === '/xrpc/app.bsky.feed.getPosts') {
        return appViewAnswer({ posts: [] })
      }
      return appViewAnswer({})
    })

    const grandparent = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Grandparent',
        createdAt: '2026-12-01T10:58:00.000Z'
      }
    })
    const parent = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Parent',
        reply: {
          root: { uri: grandparent.uri, cid: grandparent.cid },
          parent: { uri: grandparent.uri, cid: grandparent.cid }
        },
        createdAt: '2026-12-01T10:59:00.000Z'
      }
    })
    const requested = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Requested',
        reply: {
          root: { uri: grandparent.uri, cid: grandparent.cid },
          parent: { uri: parent.uri, cid: parent.cid }
        },
        createdAt: '2026-12-01T11:00:00.000Z'
      }
    })
    const reply = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Reply',
        reply: {
          root: { uri: requested.uri, cid: requested.cid },
          parent: { uri: requested.uri, cid: requested.cid }
        },
        embed: {
          $type: 'app.bsky.embed.record',
          record: { uri: quotedUri, cid: 'bafyquoted' }
        },
        createdAt: '2026-12-01T11:01:00.000Z'
      }
    })

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getPostThread',
      search: `?uri=${encodeURIComponent(requested.uri)}&parentHeight=1`,
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({ error: 'NotFound' }),
      appView: APPVIEW,
      keypair,
      status: 400
    })
    expect(patched).not.toBeNull()
    const thread = (
      JSON.parse(patched!.body) as {
        thread: {
          post: { uri: string }
          replies?: Array<{ post: { uri: string } }>
          parent?: { post: { uri: string }; parent?: unknown }
        }
      }
    ).thread
    expect(thread.replies?.map((item) => item.post.uri)).toEqual([reply.uri])
    expect(thread.parent?.post.uri).toBe(parent.uri)
    expect(thread.parent?.parent).toBeUndefined()

    const urls = vi
      .mocked(safeRemoteFetch)
      .mock.calls.map((call) => new URL(call[0].url))
    expect(
      urls.filter((url) => url.pathname === '/xrpc/app.bsky.feed.getPostThread')
    ).toHaveLength(0)
    const getPostsCalls = urls.filter(
      (url) => url.pathname === '/xrpc/app.bsky.feed.getPosts'
    )
    expect(getPostsCalls).toHaveLength(1)
    expect(getPostsCalls[0].searchParams.getAll('uris')).toContain(quotedUri)
  })

  it('passes through a NotFound for another account’s uri that reuses the account’s own record key', async () => {
    const { did, keypair, initRev } = await createHostedRepo(
      'raw-notfound-other-rkey'
    )
    await putPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      rkey: 'sharedrkey',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Own post',
        createdAt: '2026-12-01T11:00:00.000Z'
      }
    })
    vi.mocked(safeRemoteFetch).mockResolvedValue(appViewAnswer({ posts: [] }))

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getPostThread',
      search: `?uri=${encodeURIComponent(
        'at://did:plc:otheraaaaaaaaaaaaaaaaaaa/app.bsky.feed.post/sharedrkey'
      )}`,
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({ error: 'NotFound' }),
      appView: APPVIEW,
      keypair,
      status: 400
    })
    expect(patched).toBeNull()
  })

  it('shows a local profile edit on the AppView ancestor of a NotFound thread', async () => {
    const { did, handle, keypair, initRev } = await createHostedRepo(
      'raw-notfound-profile'
    )
    const ancestorUri = `at://${did}/app.bsky.feed.post/older`
    await putPdsRecord(database, {
      did,
      collection: 'app.bsky.actor.profile',
      rkey: 'self',
      record: {
        $type: 'app.bsky.actor.profile',
        displayName: 'New Name'
      }
    })
    const requested = await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Requested',
        reply: {
          root: { uri: ancestorUri, cid: 'bafyancestor' },
          parent: { uri: ancestorUri, cid: 'bafyancestor' }
        },
        createdAt: '2026-12-01T11:00:00.000Z'
      }
    })
    vi.mocked(safeRemoteFetch).mockImplementation(async ({ url }) => {
      const parsed = new URL(url)
      if (parsed.pathname === '/xrpc/app.bsky.feed.getPostThread') {
        return appViewAnswer({
          thread: {
            $type: 'app.bsky.feed.defs#threadViewPost',
            post: {
              uri: ancestorUri,
              cid: 'bafyancestor',
              author: { did, handle, displayName: 'Old Name' },
              record: { $type: 'app.bsky.feed.post', text: 'Older' },
              indexedAt: '2026-11-30T10:00:00.000Z'
            }
          }
        })
      }
      return appViewAnswer({ posts: [] })
    })

    const patched = await patchReadAfterWriteResponse({
      database,
      did,
      nsid: 'app.bsky.feed.getPostThread',
      search: `?uri=${encodeURIComponent(requested.uri)}`,
      pdsHostname: PDS_HOSTNAME,
      rev: initRev,
      body: JSON.stringify({ error: 'NotFound' }),
      appView: APPVIEW,
      keypair,
      status: 400
    })
    expect(patched).not.toBeNull()
    const thread = (
      JSON.parse(patched!.body) as {
        thread: {
          parent?: { post: { uri: string; author: { displayName?: string } } }
        }
      }
    ).thread
    expect(thread.parent?.post.uri).toBe(ancestorUri)
    expect(thread.parent?.post.author.displayName).toBe('New Name')
  })
})
