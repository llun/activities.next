/** @vitest-size medium */
import { randomBytes } from 'crypto'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { Database } from '@/lib/database/types'
import { getFilteredTimelinePage } from '@/lib/services/timelines/getFilteredTimelinePage'
import { Timeline } from '@/lib/services/timelines/types'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID } from '@/lib/stub/seed/actor1'
import { ACTOR2_ID } from '@/lib/stub/seed/actor2'
import { ACTOR3_ID } from '@/lib/stub/seed/actor3'
import { Status } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

import { filterHiddenReposts } from './hiddenRepostFilter'

// ACTOR3 follows ACTOR2 in the seed. ACTOR2 writes a post and reposts one of
// ACTOR1's; both are already in ACTOR3's Home when ACTOR3 hides ACTOR2's
// reposts.
describe('hidden reposts on Home', () => {
  const { database, prepare } = createTestDatabase()
  let ownPost: Status
  let repost: Status

  const homeIds = async (timeline = Timeline.MAIN) =>
    (
      await getFilteredTimelinePage({
        database,
        timeline,
        actorId: ACTOR3_ID
      })
    ).statuses.map((status) => status.id)

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)

    const original = await database.createNote({
      id: `${ACTOR1_ID}/statuses/${randomBytes(8).toString('hex')}`,
      url: `${ACTOR1_ID}/statuses/original`,
      actorId: ACTOR1_ID,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      text: 'Original post'
    })
    ownPost = await database.createNote({
      id: `${ACTOR2_ID}/statuses/${randomBytes(8).toString('hex')}`,
      url: `${ACTOR2_ID}/statuses/own`,
      actorId: ACTOR2_ID,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      text: 'Written by the followed account'
    })
    repost = (await database.createAnnounce({
      id: `${ACTOR2_ID}/statuses/${randomBytes(8).toString('hex')}/activity`,
      actorId: ACTOR2_ID,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      originalStatusId: original.id
    })) as Status
    for (const status of [ownPost, repost]) {
      await database.createTimelineStatus({
        timeline: Timeline.MAIN,
        actorId: ACTOR3_ID,
        status
      })
    }
  })

  afterAll(async () => {
    await database.destroy()
  })

  afterEach(async () => {
    await database.updateFollowPreferences({
      actorId: ACTOR3_ID,
      targetActorId: ACTOR2_ID,
      reblogs: true
    })
  })

  it('shows the repost while reposts are on', async () => {
    expect(await homeIds()).toEqual(
      expect.arrayContaining([ownPost.id, repost.id])
    )
  })

  it('drops reposts already in Home once they are hidden, keeping own posts', async () => {
    await database.updateFollowPreferences({
      actorId: ACTOR3_ID,
      targetActorId: ACTOR2_ID,
      reblogs: false
    })
    const ids = await homeIds()
    expect(ids).toContain(ownPost.id)
    expect(ids).not.toContain(repost.id)
  })

  it('looks up only accepted follows with reposts off', async () => {
    expect(
      await database.getReblogHiddenTargetActorIds({
        actorId: ACTOR3_ID,
        targetActorIds: [ACTOR2_ID]
      })
    ).toEqual([])
    await database.updateFollowPreferences({
      actorId: ACTOR3_ID,
      targetActorId: ACTOR2_ID,
      reblogs: false
    })
    expect(
      await database.getReblogHiddenTargetActorIds({
        actorId: ACTOR3_ID,
        targetActorIds: [ACTOR2_ID, ACTOR1_ID]
      })
    ).toEqual([ACTOR2_ID])
    expect(
      await database.getReblogHiddenTargetActorIds({
        actorId: ACTOR3_ID,
        targetActorIds: []
      })
    ).toEqual([])
  })
})

describe('filterHiddenReposts', () => {
  const announce = (id: string, actorId: string) =>
    ({ id, actorId, type: 'Announce' }) as Status
  const note = (id: string, actorId: string) =>
    ({ id, actorId, type: 'Note' }) as Status

  it('asks only about the reposters and keeps the viewer own reposts', async () => {
    const getReblogHiddenTargetActorIds = vi.fn(async () => ['hidden'])
    const database = { getReblogHiddenTargetActorIds } as unknown as Database
    const statuses = [
      announce('a', 'hidden'),
      note('b', 'hidden'),
      announce('c', 'shown'),
      announce('d', 'viewer')
    ]
    const result = await filterHiddenReposts(database, 'viewer', statuses)
    expect(result.map((status) => status.id)).toEqual(['b', 'c', 'd'])
    expect(getReblogHiddenTargetActorIds).toHaveBeenCalledWith({
      actorId: 'viewer',
      targetActorIds: ['hidden', 'shown']
    })
  })

  it('skips the lookup when there are no reposts or no viewer', async () => {
    const getReblogHiddenTargetActorIds = vi.fn(async () => [])
    const database = { getReblogHiddenTargetActorIds } as unknown as Database
    const statuses = [note('b', 'someone')]
    expect(await filterHiddenReposts(database, 'viewer', statuses)).toBe(
      statuses
    )
    expect(
      await filterHiddenReposts(database, undefined, [announce('a', 'x')])
    ).toHaveLength(1)
    expect(getReblogHiddenTargetActorIds).not.toHaveBeenCalled()
  })
})
