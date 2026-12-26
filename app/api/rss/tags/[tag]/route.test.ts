import { NextRequest } from 'next/server'

import {
  type TestDatabase,
  createTestDatabase
} from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import {
  type Audience,
  createFeedAccount,
  createFeedNote,
  getAddressing,
  parseFeed
} from '@/lib/services/rss/rssFeed.testUtils'
import type { Actor } from '@/lib/types/domain/actor'

import { GET } from './route'

let mockDatabase: Database | null = null
vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

vi.mock('@/lib/services/guards/headerHost', () => ({
  headerHost: (headers: Headers) => headers.get('host') ?? 'feeds.test'
}))

const DOMAIN = 'feeds.test'

const getFeed = (tag: string) =>
  GET(
    new NextRequest(`https://${DOMAIN}/api/rss/tags/${tag}`, {
      headers: { host: DOMAIN }
    }),
    { params: Promise.resolve({ tag }) }
  )

describe('GET /api/rss/tags/[tag] (/tags/tag.rss)', () => {
  let testDb: TestDatabase
  const at = (minute: number) => Date.UTC(2026, 11, 1, 10, minute)

  const tagged = async (
    database: Database,
    actor: Actor,
    options: {
      slug: string
      createdAt: number
      audience?: Audience
      text?: string
      reply?: string
    }
  ) => {
    const status = await createFeedNote(database, actor, {
      ...options,
      text: options.text ?? `${options.slug} #birds`
    })
    await database.createTag({
      statusId: status.id,
      name: '#birds',
      type: 'hashtag',
      value: `https://${DOMAIN}/tags/birds`
    })
    return status
  }

  beforeAll(async () => {
    testDb = createTestDatabase()
    await testDb.prepare()
    await testDb.database.migrate()
    mockDatabase = testDb.database
    const { database } = testDb

    const river = await createFeedAccount(database, {
      username: 'river',
      domain: DOMAIN
    })
    const listed = await tagged(database, river, {
      slug: 'public',
      createdAt: at(1)
    })
    const kingfisherId = `https://${DOMAIN}/users/river/statuses/kingfisher`
    await database.createNote({
      id: kingfisherId,
      url: `https://${DOMAIN}/@river/kingfisher`,
      actorId: river.id,
      text: 'Blau #Eisvögel',
      createdAt: at(1),
      ...getAddressing(river, 'public')
    })
    await database.createTag({
      statusId: kingfisherId,
      name: '#Eisvögel',
      type: 'hashtag',
      value: `https://${DOMAIN}/tags/eisv%C3%B6gel`
    })
    await tagged(database, river, {
      slug: 'unlisted',
      audience: 'unlisted',
      createdAt: at(2)
    })
    await tagged(database, river, {
      slug: 'followers-only',
      audience: 'private',
      createdAt: at(3)
    })
    await tagged(database, river, {
      slug: 'direct',
      audience: 'direct',
      createdAt: at(4)
    })

    const remote = await database.createActor({
      actorId: 'https://remote.test/users/visitor',
      username: 'visitor',
      domain: 'remote.test',
      followersUrl: 'https://remote.test/users/visitor/followers',
      inboxUrl: 'https://remote.test/users/visitor/inbox',
      sharedInboxUrl: 'https://remote.test/inbox',
      publicKey: 'public-key',
      createdAt: at(0)
    })
    const remoteStatusId = 'https://remote.test/users/visitor/statuses/1'
    await database.createNote({
      id: remoteStatusId,
      url: remoteStatusId,
      actorId: remote!.id,
      text: 'remote #birds',
      createdAt: at(5),
      ...getAddressing(remote!, 'public')
    })
    await database.createTag({
      statusId: remoteStatusId,
      name: '#birds',
      type: 'hashtag',
      value: 'https://remote.test/tags/birds'
    })

    const silenced = await createFeedAccount(database, {
      username: 'silenced',
      domain: DOMAIN
    })
    await tagged(database, silenced, { slug: 'silenced', createdAt: at(6) })
    await database.setActorSilenced({ actorId: silenced.id, silenced: true })

    await tagged(database, river, {
      slug: 'reply',
      createdAt: at(7),
      reply: listed.id
    })
    await tagged(database, river, {
      slug: 'hostile',
      createdAt: at(8),
      text: 'Fish & <chips> ]]> #birds'
    })

    // Authors whose own profile feed is a 404 (hasPublicFeeds): their newer
    // posts stay out of the tag feed too.
    const gated = ['suspended', 'moved', 'deleting', 'disabled', 'unconfirmed']
    for (const [index, username] of gated.entries()) {
      const author = await createFeedAccount(database, {
        username,
        domain: DOMAIN,
        ...(username === 'unconfirmed'
          ? { verificationCode: 'pending-code' }
          : null)
      })
      await tagged(database, author, {
        slug: 'gated',
        createdAt: at(10 + index)
      })
      if (username === 'suspended') {
        await database.setActorSuspended({
          actorId: author.id,
          suspended: true
        })
      }
      if (username === 'moved') {
        await database.updateActor({
          actorId: author.id,
          movedTo: 'https://elsewhere.example/users/moved'
        })
      }
      if (username === 'deleting') {
        await testDb.db
          .updateTable('actors')
          .set({ deletionStatus: 'deleting' })
          .where('id', '=', author.id)
          .execute()
      }
      if (username === 'disabled') {
        await database.setAccountDisabled({
          accountId: author.account!.id,
          disabled: true
        })
      }
    }
  })

  afterAll(async () => {
    await testDb.destroy()
  })

  it('serves local public posts carrying the tag, newest first', async () => {
    const response = await getFeed('birds')

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe(
      'application/rss+xml; charset=utf-8'
    )
    const feed = parseFeed(await response.text())
    const base = `https://${DOMAIN}/@river`
    expect(feed.guids).toEqual([
      `${base}/hostile`,
      `${base}/reply`,
      `${base}/public`
    ])
    expect(feed.channel.title).toBe('#birds')
    expect(feed.channel.link).toBe(`https://${DOMAIN}/tags/birds`)
    expect(feed.items[0].categories).toEqual(['birds'])
    expect(feed.items[0].description).toContain('Fish &amp;')
    expect(feed.items[0].description).not.toContain('<chips>')
    // The hashtag link convertMarkdownText makes root-relative is absolute
    // in a feed, which a reader resolves against nothing.
    expect(feed.items[0].description).toContain(
      `href="https://${DOMAIN}/tags/birds"`
    )
    expect(feed.items[0].description).not.toContain('href="/')
  })

  it.each(['Eisvögel', 'eisvo\u0308gel'])(
    'serves a tag in any script, however it is typed: %s',
    async (tag) => {
      const response = await getFeed(encodeURIComponent(tag))
      expect(response.status).toBe(200)
      const feed = parseFeed(await response.text())
      expect(feed.guids).toEqual([`https://${DOMAIN}/@river/kingfisher`])
      expect(feed.channel.link?.toLowerCase()).toBe(
        `https://${DOMAIN}/tags/eisv%c3%b6gel`
      )
    }
  )

  it('matches the tag case-insensitively', async () => {
    const feed = parseFeed(await (await getFeed('BIRDS')).text())
    expect(feed.guids).toHaveLength(3)
  })

  it('serves an empty feed for a tag nobody used', async () => {
    const response = await getFeed('nothing_here')
    expect(response.status).toBe(200)
    expect(parseFeed(await response.text()).guids).toEqual([])
  })

  it.each(['🎉', 'a-b', '123', 'x'.repeat(300)])(
    'answers 404 for a name the tag page cannot render: %s',
    async (tag) => {
      expect((await getFeed(encodeURIComponent(tag))).status).toBe(404)
    }
  )
})
