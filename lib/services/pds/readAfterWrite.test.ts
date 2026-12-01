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
    return { did, handle, keypair, initRev: created.commit.rev }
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

  it('formats image, external, record and recordWithMedia embeds and omits video and gallery embeds', async () => {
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
          items: []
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

    // Video and gallery embeds are left out of patched posts.
    expect(byUri.get(videoPost.uri)).toBeUndefined()
    expect(byUri.get(galleryPost.uri)).toBeUndefined()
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
        rev: postWrite.commit.rev,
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
        rev: likeWrite.commit.rev,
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
})
