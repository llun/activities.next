import { NextRequest } from 'next/server'

import {
  type TestDatabase,
  createTestDatabase
} from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import {
  createFeedAccount,
  createFeedNote,
  parseFeed
} from '@/lib/services/rss/rssFeed.testUtils'
import type { Actor } from '@/lib/types/domain/actor'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

import { GET } from './route'

let mockDatabase: Database | null = null
vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

// The served domain is whatever the request's Host names; the real resolver
// only adds which hosts are trusted, which the proxy tests cover.
vi.mock('@/lib/services/guards/headerHost', () => ({
  headerHost: (headers: Headers) => headers.get('host') ?? 'feeds.test'
}))

const DOMAIN = 'feeds.test'
const HOSTILE = 'Fish & <chips> ]]> done'

const getFeed = (username: string, host = DOMAIN) =>
  GET(
    new NextRequest(`https://${host}/api/rss/users/${username}`, {
      headers: { host }
    }),
    { params: Promise.resolve({ username }) }
  )

describe('GET /api/rss/users/[username] (/@user.rss)', () => {
  let testDb: TestDatabase
  let river: Actor
  const at = (minute: number) => Date.UTC(2026, 11, 1, 10, minute)

  beforeAll(async () => {
    testDb = createTestDatabase()
    await testDb.prepare()
    await testDb.database.migrate()
    mockDatabase = testDb.database
    const { database } = testDb

    river = await createFeedAccount(database, {
      username: 'river',
      domain: DOMAIN
    })
    await database.updateActor({
      actorId: river.id,
      name: HOSTILE,
      iconUrl: 'https://feeds.test/api/v1/files/avatar.png'
    })

    const publicPost = await createFeedNote(database, river, {
      slug: 'public',
      createdAt: at(1)
    })
    await createFeedNote(database, river, {
      slug: 'unlisted',
      audience: 'unlisted',
      createdAt: at(2)
    })
    await createFeedNote(database, river, {
      slug: 'followers-only',
      audience: 'private',
      createdAt: at(3)
    })
    await createFeedNote(database, river, {
      slug: 'direct',
      audience: 'direct',
      createdAt: at(4)
    })
    await createFeedNote(database, river, {
      slug: 'reply-to-other',
      createdAt: at(5),
      reply: 'https://elsewhere.example/users/friend/statuses/1'
    })
    await createFeedNote(database, river, {
      slug: 'self-reply',
      createdAt: at(6),
      reply: publicPost.id
    })
    await database.createAnnounce({
      id: `${river.id}/statuses/boost`,
      actorId: river.id,
      originalStatusId: publicPost.id,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      createdAt: at(7)
    })
    await createFeedNote(database, river, {
      slug: 'content-warning',
      createdAt: at(8),
      text: 'the hidden part',
      summary: 'spoilers <b>ahead</b>'
    })
    const media = await createFeedNote(database, river, {
      slug: 'hostile',
      createdAt: at(9),
      text: `${HOSTILE} #birds`
    })
    await database.createTag({
      statusId: media.id,
      name: '#birds',
      type: 'hashtag',
      value: 'https://feeds.test/tags/birds'
    })
    await database.createAttachment({
      actorId: river.id,
      statusId: media.id,
      mediaType: 'image/jpeg',
      url: 'https://feeds.test/api/v1/files/heron.jpg',
      width: 640,
      height: 480,
      name: 'A heron & <a fish>'
    })

    // Profiles a signed-out visitor cannot see, or that have no feed.
    for (const username of ['suspended', 'moved', 'deleting', 'disabled']) {
      const actor = await createFeedAccount(database, {
        username,
        domain: DOMAIN
      })
      await createFeedNote(database, actor, {
        slug: 'post',
        createdAt: at(1)
      })
    }
    const suspended = await database.getActorFromUsername({
      username: 'suspended',
      domain: DOMAIN
    })
    await database.setActorSuspended({
      actorId: suspended!.id,
      suspended: true
    })
    const moved = await database.getActorFromUsername({
      username: 'moved',
      domain: DOMAIN
    })
    await database.updateActor({
      actorId: moved!.id,
      movedTo: 'https://elsewhere.example/users/moved'
    })
    await testDb.db
      .updateTable('actors')
      .set({ deletionStatus: 'deleting' })
      .where('username', '=', 'deleting')
      .execute()
    const disabled = await database.getActorFromUsername({
      username: 'disabled',
      domain: DOMAIN
    })
    await database.setAccountDisabled({
      accountId: disabled!.account!.id,
      disabled: true
    })
    await createFeedAccount(database, {
      username: 'unconfirmed',
      domain: DOMAIN,
      verificationCode: 'pending-code'
    })
    // A remote actor recorded here, asked for on its own domain.
    await database.createActor({
      actorId: 'https://remote.test/users/visitor',
      username: 'visitor',
      domain: 'remote.test',
      followersUrl: 'https://remote.test/users/visitor/followers',
      inboxUrl: 'https://remote.test/users/visitor/inbox',
      sharedInboxUrl: 'https://remote.test/inbox',
      publicKey: 'public-key',
      createdAt: at(0)
    })
  })

  afterAll(async () => {
    await testDb.destroy()
  })

  it('serves the public and unlisted posts, newest first, without boosts or replies to others', async () => {
    const response = await getFeed('river')

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe(
      'application/rss+xml; charset=utf-8'
    )
    expect(response.headers.get('cache-control')).toBe(
      'public, max-age=60, s-maxage=60'
    )
    const feed = parseFeed(await response.text())
    const base = `https://${DOMAIN}/@river`
    expect(feed.guids).toEqual([
      `${base}/hostile`,
      `${base}/content-warning`,
      `${base}/self-reply`,
      `${base}/unlisted`,
      `${base}/public`
    ])
    expect(feed.items.map((item) => item.link)).toEqual(feed.guids)
    expect(feed.items[4].pubDate).toBe(new Date(at(1)).toUTCString())
  })

  it('describes the channel from the profile, escaped', async () => {
    const feed = parseFeed(await (await getFeed('river')).text())

    expect(feed.channel.title).toBe(HOSTILE)
    expect(feed.channel.description).toBe('Public posts from @river@feeds.test')
    expect(feed.channel.link).toBe(`https://${DOMAIN}/@river`)
    expect(feed.channel.image).toEqual({
      url: 'https://feeds.test/api/v1/files/avatar.png',
      title: HOSTILE,
      link: `https://${DOMAIN}/@river`
    })
  })

  it('sanitizes and escapes post content, media and hashtags', async () => {
    const feed = parseFeed(await (await getFeed('river')).text())
    const [hostile] = feed.items

    expect(hostile.description).toContain('Fish &amp;')
    expect(hostile.description).toContain(']]&gt; done')
    expect(hostile.description).not.toContain('<chips>')
    expect(hostile.categories).toEqual(['birds'])
    expect(hostile.media).toEqual([
      {
        url: 'https://feeds.test/api/v1/files/heron.jpg',
        medium: 'image',
        rating: 'nonadult',
        description: 'A heron & <a fish>'
      }
    ])
  })

  it('shows only the content warning of a post that has one', async () => {
    const feed = parseFeed(await (await getFeed('river')).text())
    const warned = feed.items[1]

    expect(warned.description).toBe('<p>spoilers &lt;b&gt;ahead&lt;/b&gt;</p>')
    expect(warned.description).not.toContain('hidden part')
  })

  it('resolves the username case-insensitively', async () => {
    const response = await getFeed('RIVER')
    expect(response.status).toBe(200)
  })

  it.each([
    ['an unknown username', 'nobody', DOMAIN],
    ['the username on another served domain', 'river', 'other.test'],
    ['a remote actor', 'visitor', 'remote.test'],
    ['a suspended actor', 'suspended', DOMAIN],
    ['an actor that moved away', 'moved', DOMAIN],
    ['an actor being deleted', 'deleting', DOMAIN],
    ['a disabled account', 'disabled', DOMAIN],
    ['an unconfirmed account', 'unconfirmed', DOMAIN],
    ['the reserved signing-actor name', '__instance__', DOMAIN]
  ])('answers 404 for %s', async (_label, username, host) => {
    const response = await getFeed(username, host)
    expect(response.status).toBe(404)
  })
})
