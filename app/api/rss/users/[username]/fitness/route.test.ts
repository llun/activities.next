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

vi.mock('@/lib/services/guards/headerHost', () => ({
  headerHost: (headers: Headers) => headers.get('host') ?? 'feeds.test'
}))

const DOMAIN = 'feeds.test'

const getFeed = (username: string) =>
  GET(
    new NextRequest(`https://${DOMAIN}/api/rss/users/${username}/fitness`, {
      headers: { host: DOMAIN }
    }),
    { params: Promise.resolve({ username }) }
  )

describe('GET /api/rss/users/[username]/fitness (/@user/fitness.rss)', () => {
  let testDb: TestDatabase
  let river: Actor
  const at = (minute: number) => Date.UTC(2026, 11, 1, 10, minute)

  const attachFitness = async (
    database: Database,
    actor: Actor,
    statusId: string,
    { completed = true }: { completed?: boolean } = {}
  ) => {
    const file = await database.createFitnessFile({
      actorId: actor.id,
      statusId,
      path: `fitness/${statusId.split('/').pop()}.fit`,
      fileName: 'ride.fit',
      fileType: 'fit',
      mimeType: 'application/vnd.ant.fit',
      bytes: 1_024
    })
    if (!file) throw new Error('No fitness file')
    if (!completed) return
    await database.updateFitnessFileActivityData(file.id, {
      activityType: 'Run',
      totalDistanceMeters: 42_195,
      totalDurationSeconds: 3 * 3600 + 25 * 60 + 7,
      activityStartTime: new Date(at(0))
    })
    await database.updateFitnessFileProcessingStatus(file.id, 'completed')
  }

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
    const publicRun = await createFeedNote(database, river, {
      slug: 'public-run',
      createdAt: at(1),
      text: 'Marathon & <more>'
    })
    await attachFitness(database, river, publicRun.id)
    const unlistedRun = await createFeedNote(database, river, {
      slug: 'unlisted-run',
      audience: 'unlisted',
      createdAt: at(2)
    })
    await attachFitness(database, river, unlistedRun.id)
    const privateRun = await createFeedNote(database, river, {
      slug: 'private-run',
      audience: 'private',
      createdAt: at(3)
    })
    await attachFitness(database, river, privateRun.id)
    await createFeedNote(database, river, {
      slug: 'plain-post',
      createdAt: at(4)
    })
    const pendingRun = await createFeedNote(database, river, {
      slug: 'pending-run',
      createdAt: at(5)
    })
    await attachFitness(database, river, pendingRun.id, { completed: false })
    await database.createAnnounce({
      id: `${river.id}/statuses/boost`,
      actorId: river.id,
      originalStatusId: publicRun.id,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      createdAt: at(6)
    })

    const hidden = await createFeedAccount(database, {
      username: 'hidden',
      domain: DOMAIN
    })
    const hiddenRun = await createFeedNote(database, hidden, {
      slug: 'run',
      createdAt: at(1)
    })
    await attachFitness(database, hidden, hiddenRun.id)
    await database.updateActor({ actorId: hidden.id, showFitness: false })

    const warned = await createFeedAccount(database, {
      username: 'warned',
      domain: DOMAIN
    })
    const warnedRun = await createFeedNote(database, warned, {
      slug: 'warned-run',
      createdAt: at(1),
      text: 'Where I ran today',
      summary: 'Route near home'
    })
    await attachFitness(database, warned, warnedRun.id)

    const suspended = await createFeedAccount(database, {
      username: 'suspended',
      domain: DOMAIN
    })
    await database.setActorSuspended({
      actorId: suspended.id,
      suspended: true
    })
  })

  afterAll(async () => {
    await testDb.destroy()
  })

  it('serves the public and unlisted fitness activities, newest first', async () => {
    const response = await getFeed('river')

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe(
      'application/rss+xml; charset=utf-8'
    )
    const feed = parseFeed(await response.text())
    expect(feed.guids).toEqual([
      `https://${DOMAIN}/@river/unlisted-run`,
      `https://${DOMAIN}/@river/public-run`
    ])
    expect(feed.channel.title).toBe('river · Fitness')
    expect(feed.channel.link).toBe(`https://${DOMAIN}/@river?tab=fitness`)
  })

  it('titles each item with the activity and links to its page', async () => {
    const feed = parseFeed(await (await getFeed('river')).text())
    const run = feed.items[1]

    expect(run.title).toBe('Running · 42.2 km · 3:25:07')
    expect(run.link).toBe(`https://${DOMAIN}/@river/public-run`)
    expect(run.description).toContain('<p>Running · 42.2 km · 3:25:07</p>')
    expect(run.description).toContain('Marathon &amp;')
    expect(run.description).not.toContain('<more>')
  })

  // A reader has no click-to-reveal: behind a content warning the item is the
  // warning alone, the activity summary as hidden as the post's text.
  it('shows only the content warning for a post that has one', async () => {
    const feed = parseFeed(await (await getFeed('warned')).text())

    expect(feed.guids).toEqual([`https://${DOMAIN}/@warned/warned-run`])
    const [run] = feed.items
    expect(run.title).toBe('Route near home')
    expect(run.description).toBe('<p>Route near home</p>')
  })

  it.each([
    ['a profile that hides its Fitness tab', 'hidden'],
    ['a suspended actor', 'suspended'],
    ['an unknown username', 'nobody']
  ])('answers 404 for %s', async (_label, username) => {
    expect((await getFeed(username)).status).toBe(404)
  })
})
