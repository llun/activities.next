import crypto from 'crypto'

import {
  databaseBeforeAll,
  getTestDatabaseTable
} from '@/lib/database/testUtils'
import { Database } from '@/lib/database/types'
import { TEST_SHARED_INBOX, seedDatabase } from '@/lib/stub/database'
import { DatabaseSeed } from '@/lib/stub/scenarios/database'
import { Follow, FollowStatus } from '@/lib/types/domain/follow'

describe('FollowDatabase', () => {
  const { actors, follows: seedFollows, externalActors } = DatabaseSeed
  const primaryActorId = actors.primary.id
  const replyAuthorId = actors.replyAuthor.id
  const pollAuthorId = actors.pollAuthor.id
  const followRequesterId = actors.followRequester.id
  const emptyActorId = actors.empty.id
  const extraActorId = actors.extra.id
  const externalFollowersUrl = externalActors.primary.followersUrl
  const table = getTestDatabaseTable()

  beforeAll(async () => {
    await databaseBeforeAll(table)
  })

  afterAll(async () => {
    await Promise.all(table.map((item) => item[1].destroy()))
  })

  describe.each(table)('%s', (_, database) => {
    const createLocalActor = async () => {
      const suffix = crypto.randomUUID().slice(0, 8)
      const username = `follow-${suffix}`
      await database.createAccount({
        email: `${username}@${actors.primary.domain}`,
        username,
        passwordHash: 'password_hash',
        domain: actors.primary.domain,
        privateKey: `privateKey-${suffix}`,
        publicKey: `publicKey-${suffix}`
      })

      return `https://${actors.primary.domain}/users/${username}`
    }

    beforeAll(async () => {
      await seedDatabase(database as Database)
    })

    it('returns empty followers and following for empty actor', async () => {
      const actor = await database.getMastodonActorFromId({ id: emptyActorId })
      expect(actor).toMatchObject({
        followers_count: 0,
        following_count: 0
      })
      expect(
        await database.getActorFollowersCount({ actorId: emptyActorId })
      ).toEqual(0)
      expect(
        await database.getActorFollowingCount({ actorId: emptyActorId })
      ).toEqual(0)
      expect(
        await database.getFollowersInbox({ targetActorId: emptyActorId })
      ).toEqual([])
    })

    it('returns followers and following count in mastodon actor', async () => {
      const actor = await database.getMastodonActorFromId({
        id: primaryActorId
      })
      expect(actor).toMatchObject({
        followers_count: 1,
        following_count: 2
      })
      expect(
        await database.getActorFollowersCount({ actorId: primaryActorId })
      ).toEqual(1)
      expect(
        await database.getActorFollowingCount({ actorId: primaryActorId })
      ).toEqual(2)
      expect(
        await database.getFollowersInbox({ targetActorId: primaryActorId })
      ).toEqual(['https://somewhere.test/inbox'])
    })

    describe('isCurrentActorFollowing', () => {
      it('returns false if current actor is not following target actor', async () => {
        expect(
          await database.isCurrentActorFollowing({
            currentActorId: pollAuthorId,
            followingActorId: primaryActorId
          })
        ).toEqual(false)
      })

      it('returns false if current actor is requested but not accepted yet', async () => {
        expect(
          await database.isCurrentActorFollowing({
            currentActorId: followRequesterId,
            followingActorId: primaryActorId
          })
        ).toEqual(false)
      })

      it('returns true if current actor is following target actor', async () => {
        expect(
          await database.isCurrentActorFollowing({
            currentActorId: 'https://somewhere.test/actors/friend',
            followingActorId: primaryActorId
          })
        ).toEqual(true)
      })
    })

    describe('getAcceptedOrRequestedFollow', () => {
      it('returns accpeted follow', async () => {
        const follow = await database.getAcceptedOrRequestedFollow({
          actorId: 'https://somewhere.test/actors/friend',
          targetActorId: primaryActorId
        })
        expect(follow).toMatchObject({
          actorId: 'https://somewhere.test/actors/friend',
          targetActorId: primaryActorId,
          status: FollowStatus.enum.Accepted
        })
      })

      it('returns requested follow', async () => {
        const follow = await database.getAcceptedOrRequestedFollow({
          actorId: followRequesterId,
          targetActorId: primaryActorId
        })
        expect(follow).toMatchObject({
          actorId: followRequesterId,
          targetActorId: primaryActorId,
          status: FollowStatus.enum.Requested
        })
      })

      it('returns null if follow not found', async () => {
        const follow = await database.getAcceptedOrRequestedFollow({
          actorId: primaryActorId,
          targetActorId: followRequesterId
        })
        expect(follow).toBeNull()
      })
    })

    describe('getAcceptedFollowTargetActorIds', () => {
      it('returns only accepted target actor ids from the requested set', async () => {
        const targetActorIds = await database.getAcceptedFollowTargetActorIds({
          actorId: 'https://somewhere.test/actors/friend',
          targetActorIds: [primaryActorId, replyAuthorId, primaryActorId]
        })

        expect(targetActorIds).toEqual([primaryActorId])
      })

      it('omits requested follows and unrelated targets', async () => {
        const targetActorIds = await database.getAcceptedFollowTargetActorIds({
          actorId: followRequesterId,
          targetActorIds: [primaryActorId, replyAuthorId]
        })

        expect(targetActorIds).toEqual([])
      })
    })

    describe('getAcceptedFollowerIds', () => {
      it('narrows to one follower host in the query when actorHost is given', async () => {
        const targetActorId = await createLocalActor()
        const followers = [
          ['https://a.sync.test/users/one', FollowStatus.enum.Accepted],
          ['https://a.sync.test/users/two', FollowStatus.enum.Accepted],
          ['https://a.sync.test/users/pending', FollowStatus.enum.Requested],
          ['https://b.sync.test/users/one', FollowStatus.enum.Accepted]
        ] as const
        for (const [actorId, status] of followers) {
          await database.createFollow({
            actorId,
            targetActorId,
            status,
            inbox: `${actorId}/inbox`,
            sharedInbox: `${actorId}/inbox`
          })
        }

        expect(
          (
            await database.getAcceptedFollowerIds({
              targetActorId,
              actorHost: 'a.sync.test'
            })
          ).sort()
        ).toEqual([
          'https://a.sync.test/users/one',
          'https://a.sync.test/users/two'
        ])
        expect(
          (await database.getAcceptedFollowerIds({ targetActorId })).sort()
        ).toEqual([
          'https://a.sync.test/users/one',
          'https://a.sync.test/users/two',
          'https://b.sync.test/users/one'
        ])
      })
    })

    describe('getFollowFromId', () => {
      it('returns follow by id', async () => {
        const pendingFollow = await database.getAcceptedOrRequestedFollow({
          actorId: seedFollows.followRequesterPending.actorId,
          targetActorId: seedFollows.followRequesterPending.targetActorId
        })
        expect(pendingFollow).not.toBeNull()

        const follow = await database.getFollowFromId({
          followId: (pendingFollow as Follow).id
        })
        expect(follow).toMatchObject({
          id: (pendingFollow as Follow).id,
          actorId: seedFollows.followRequesterPending.actorId,
          targetActorId: seedFollows.followRequesterPending.targetActorId,
          status: FollowStatus.enum.Requested
        })
      })

      it('returns null if follow id does not exist', async () => {
        const follow = await database.getFollowFromId({
          followId: 'missing-follow-id'
        })
        expect(follow).toBeNull()
      })
    })

    describe('getLocalFollowsFromInboxUrl', () => {
      it('returns local follows from inbox url', async () => {
        const follows = await database.getLocalFollowsFromInboxUrl({
          followerInboxUrl: 'https://somewhere.test/inbox/friend',
          targetActorId: primaryActorId
        })
        expect(follows).toHaveLength(1)
        expect(follows[0]).toMatchObject({
          actorId: 'https://somewhere.test/actors/friend',
          targetActorId: primaryActorId,
          status: FollowStatus.enum.Accepted
        })
      })

      it('returns empty array if inbox url not found', async () => {
        const follows = await database.getLocalFollowsFromInboxUrl({
          followerInboxUrl: 'https://somewhere.test/inbox/unknown',
          targetActorId: primaryActorId
        })
        expect(follows).toHaveLength(0)
      })
    })

    describe('getLocalFollowersForActorId', () => {
      it('returns local followers for internal actor', async () => {
        const targetActorId = await createLocalActor()
        await database.createFollow({
          actorId: extraActorId,
          targetActorId,
          inbox: `${extraActorId}/inbox`,
          sharedInbox: TEST_SHARED_INBOX,
          status: FollowStatus.enum.Accepted
        })

        const follows = await database.getLocalFollowersForActorId({
          targetActorId
        })
        expect(follows).toHaveLength(1)
        expect(follows[0].actorId).toBe(extraActorId)
      })

      it('returns all followers for external actor', async () => {
        const follows = await database.getLocalFollowersForActorId({
          targetActorId: externalActors.primary.id
        })
        expect(follows).toHaveLength(1)
        expect(follows[0]).toMatchObject({
          actorId: primaryActorId,
          targetActorId: externalActors.primary.id
        })
      })
    })

    describe('getFollowersInbox', () => {
      it('returns all accepted followers inbox urls', async () => {
        const inboxes = await database.getFollowersInbox({
          targetActorId: primaryActorId
        })
        expect(inboxes).toEqual(['https://somewhere.test/inbox'])
      })
    })

    describe('getLocalActorsFromFollowerUrl', () => {
      it('returns only actors with accounts from follower ids for external actor', async () => {
        const actors = await database.getLocalActorsFromFollowerUrl({
          followerUrl: externalFollowersUrl
        })
        expect(actors).toHaveLength(1)
        expect(actors[0]).toMatchObject({
          id: primaryActorId
        })
      })

      it('returns only accepted actors with accounts from follower ids for internal actor', async () => {
        const actors = await database.getLocalActorsFromFollowerUrl({
          followerUrl: `${replyAuthorId}/followers`
        })
        expect(actors).toHaveLength(1)
        expect(actors[0]).toMatchObject({
          id: pollAuthorId
        })
      })
    })

    describe('getFollowing', () => {
      it('returns following with cursor pagination', async () => {
        const following = await database.getFollowing({
          actorId: primaryActorId,
          limit: 10
        })
        expect(following).toHaveLength(2)

        const older = await database.getFollowing({
          actorId: primaryActorId,
          limit: 10,
          maxId: following[0].id
        })
        expect(older).toHaveLength(1)
        expect(older[0].id).toBe(following[1].id)

        const newer = await database.getFollowing({
          actorId: primaryActorId,
          limit: 10,
          minId: following[1].id
        })
        expect(newer).toHaveLength(1)
        expect(newer[0].id).toBe(following[0].id)
      })
    })

    describe('getFollowers', () => {
      it('returns followers with cursor pagination', async () => {
        const targetActorId = await createLocalActor()
        const followerA = await createLocalActor()
        const followerB = await createLocalActor()

        await database.createFollow({
          actorId: followerA,
          targetActorId,
          inbox: `${followerA}/inbox`,
          sharedInbox: TEST_SHARED_INBOX,
          status: FollowStatus.enum.Accepted
        })
        await database.createFollow({
          actorId: followerB,
          targetActorId,
          inbox: `${followerB}/inbox`,
          sharedInbox: TEST_SHARED_INBOX,
          status: FollowStatus.enum.Accepted
        })

        const followers = await database.getFollowers({
          targetActorId,
          limit: 10
        })
        expect(followers).toHaveLength(2)

        const older = await database.getFollowers({
          targetActorId,
          limit: 10,
          maxId: followers[0].id
        })
        expect(older).toHaveLength(1)
        expect(older[0].id).toBe(followers[1].id)

        const newer = await database.getFollowers({
          targetActorId,
          limit: 10,
          minId: followers[1].id
        })
        expect(newer).toHaveLength(1)
        expect(newer[0].id).toBe(followers[0].id)
      })
    })

    describe('getFollowRequests', () => {
      it('returns follow requests and count', async () => {
        const requests = await database.getFollowRequests({
          targetActorId: primaryActorId,
          limit: 10
        })
        expect(requests).toHaveLength(1)
        expect(requests[0]).toMatchObject({
          actorId: followRequesterId,
          targetActorId: primaryActorId,
          status: FollowStatus.enum.Requested
        })

        const count = await database.getFollowRequestsCount({
          targetActorId: primaryActorId
        })
        expect(count).toBe(1)
      })

      it('paginates pending requests newest-first with id cursors', async () => {
        // Use a freshly created target so this test owns all of its pending
        // requests and cannot be polluted by other cases in this suite.
        const target = await createLocalActor()
        const [oldest, middle, newest] = await Promise.all([
          createLocalActor(),
          createLocalActor(),
          createLocalActor()
        ])
        const createRequestAt = async (actorId: string, createdAt: string) => {
          vi.setSystemTime(new Date(createdAt))
          return database.createFollow({
            actorId,
            targetActorId: target,
            inbox: `${actorId}/inbox`,
            sharedInbox: TEST_SHARED_INBOX,
            status: FollowStatus.enum.Requested
          })
        }

        const created: Follow[] = []
        vi.useFakeTimers({
          toNotFake: ['nextTick', 'setImmediate', 'queueMicrotask']
        })
        try {
          created.push(await createRequestAt(oldest, '2024-03-01T00:00:00Z'))
          created.push(await createRequestAt(middle, '2024-03-01T00:01:00Z'))
          created.push(await createRequestAt(newest, '2024-03-01T00:02:00Z'))
        } finally {
          vi.useRealTimers()
        }
        const middleRow = created[1]

        const firstPage = await database.getFollowRequests({
          targetActorId: target,
          limit: 2
        })
        expect(firstPage.map((follow) => follow.actorId)).toEqual([
          newest,
          middle
        ])

        const olderPage = await database.getFollowRequests({
          targetActorId: target,
          limit: 2,
          maxId: firstPage[firstPage.length - 1].id
        })
        expect(olderPage.map((follow) => follow.actorId)).toEqual([oldest])

        const newerPage = await database.getFollowRequests({
          targetActorId: target,
          limit: 2,
          sinceId: middleRow.id
        })
        expect(newerPage.map((follow) => follow.actorId)).toEqual([newest])

        // min_id returns the oldest band after the cursor, presented newest-first.
        const minIdPage = await database.getFollowRequests({
          targetActorId: target,
          limit: 2,
          minId: middleRow.id
        })
        expect(minIdPage.map((follow) => follow.actorId)).toEqual([newest])

        const missingCursorPage = await database.getFollowRequests({
          targetActorId: target,
          limit: 2,
          maxId: 'does-not-exist'
        })
        expect(missingCursorPage).toEqual([])
      })

      it('breaks createdAt ties by id without skipping or duplicating rows', async () => {
        // applyFollowCursor exists to break createdAt ties via id (follow ids are
        // random UUIDs). Give three requests the SAME createdAt and paginate
        // across the tie boundary: the id tiebreaker must yield a stable total
        // order with no dropped or repeated rows.
        const target = await createLocalActor()
        const requesters = await Promise.all([
          createLocalActor(),
          createLocalActor(),
          createLocalActor()
        ])
        const sharedTime = new Date('2024-04-01T00:00:00Z')

        vi.useFakeTimers({
          toNotFake: ['nextTick', 'setImmediate', 'queueMicrotask']
        })
        try {
          vi.setSystemTime(sharedTime)
          for (const actorId of requesters) {
            await database.createFollow({
              actorId,
              targetActorId: target,
              inbox: `${actorId}/inbox`,
              sharedInbox: TEST_SHARED_INBOX,
              status: FollowStatus.enum.Requested
            })
          }
        } finally {
          vi.useRealTimers()
        }

        const firstPage = await database.getFollowRequests({
          targetActorId: target,
          limit: 2
        })
        expect(firstPage).toHaveLength(2)

        const secondPage = await database.getFollowRequests({
          targetActorId: target,
          limit: 2,
          maxId: firstPage[firstPage.length - 1].id
        })
        expect(secondPage).toHaveLength(1)

        const seen = [...firstPage, ...secondPage]
        // No duplicates across pages.
        expect(new Set(seen.map((follow) => follow.id)).size).toBe(3)
        // No skipped rows: every requester appears exactly once.
        expect(seen.map((follow) => follow.actorId).sort()).toEqual(
          [...requesters].sort()
        )
      })

      it('distinguishes since_id (newest band) from min_id (oldest band) after a cursor', async () => {
        // With more than one row newer than the cursor and a limit of 1, the two
        // params must diverge: since_id returns the newest of the newer rows,
        // min_id returns the oldest of the newer rows (presented newest-first).
        const target = await createLocalActor()
        const [a, b, c, d] = await Promise.all([
          createLocalActor(),
          createLocalActor(),
          createLocalActor(),
          createLocalActor()
        ])
        const createRequestAt = async (actorId: string, createdAt: string) => {
          vi.setSystemTime(new Date(createdAt))
          return database.createFollow({
            actorId,
            targetActorId: target,
            inbox: `${actorId}/inbox`,
            sharedInbox: TEST_SHARED_INBOX,
            status: FollowStatus.enum.Requested
          })
        }

        let cursor: Follow
        vi.useFakeTimers({
          toNotFake: ['nextTick', 'setImmediate', 'queueMicrotask']
        })
        try {
          await createRequestAt(a, '2024-05-01T00:00:00Z')
          cursor = await createRequestAt(b, '2024-05-01T00:01:00Z')
          await createRequestAt(c, '2024-05-01T00:02:00Z')
          await createRequestAt(d, '2024-05-01T00:03:00Z')
        } finally {
          vi.useRealTimers()
        }

        // Two rows are newer than the cursor: c (00:02) and d (00:03).
        const sinceIdPage = await database.getFollowRequests({
          targetActorId: target,
          limit: 1,
          sinceId: cursor.id
        })
        expect(sinceIdPage.map((follow) => follow.actorId)).toEqual([d])

        const minIdPage = await database.getFollowRequests({
          targetActorId: target,
          limit: 1,
          minId: cursor.id
        })
        expect(minIdPage.map((follow) => follow.actorId)).toEqual([c])
      })

      it('keeps paginating after the cursor request is authorized mid-page', async () => {
        // A client that approves requests while paging uses the just-authorized
        // request's id as the next max_id. The cursor lookup must resolve it by
        // (owner, id) regardless of its now-Accepted status, or the remaining
        // pending requests become unreachable.
        const target = await createLocalActor()
        const [older, boundary] = await Promise.all([
          createLocalActor(),
          createLocalActor()
        ])

        let boundaryRow: Follow
        vi.useFakeTimers({
          toNotFake: ['nextTick', 'setImmediate', 'queueMicrotask']
        })
        try {
          vi.setSystemTime(new Date('2024-06-01T00:00:00Z'))
          await database.createFollow({
            actorId: older,
            targetActorId: target,
            inbox: `${older}/inbox`,
            sharedInbox: TEST_SHARED_INBOX,
            status: FollowStatus.enum.Requested
          })
          vi.setSystemTime(new Date('2024-06-01T00:01:00Z'))
          boundaryRow = await database.createFollow({
            actorId: boundary,
            targetActorId: target,
            inbox: `${boundary}/inbox`,
            sharedInbox: TEST_SHARED_INBOX,
            status: FollowStatus.enum.Requested
          })
        } finally {
          vi.useRealTimers()
        }

        // Authorize the boundary request, changing its status away from Requested.
        await database.updateFollowStatus({
          followId: boundaryRow.id,
          status: FollowStatus.enum.Accepted
        })

        // Paging older than the (now Accepted) boundary still returns the
        // remaining pending request.
        const nextPage = await database.getFollowRequests({
          targetActorId: target,
          limit: 1,
          maxId: boundaryRow.id
        })
        expect(nextPage.map((follow) => follow.actorId)).toEqual([older])
      })
    })

    describe('createFollow', () => {
      it('creates follow with requested status does not increase following and follower count', async () => {
        const actorId = await createLocalActor()
        const targetActorId = await createLocalActor()
        await database.createFollow({
          actorId,
          targetActorId,
          inbox: `${actorId}/inbox`,
          sharedInbox: TEST_SHARED_INBOX,
          status: FollowStatus.enum.Requested
        })
        expect(
          await database.getMastodonActorFromId({ id: targetActorId })
        ).toMatchObject({
          followers_count: 0
        })
        expect(
          await database.getActorFollowersCount({ actorId: targetActorId })
        ).toEqual(0)
        expect(
          await database.getMastodonActorFromId({ id: actorId })
        ).toMatchObject({
          following_count: 0
        })
        expect(await database.getActorFollowingCount({ actorId })).toEqual(0)
      })

      it('creates follow with accepted status and increase following and follower count', async () => {
        const actorId = await createLocalActor()
        const targetActorId = await createLocalActor()
        await database.createFollow({
          actorId,
          targetActorId,
          inbox: `${actorId}/inbox`,
          sharedInbox: TEST_SHARED_INBOX,
          status: FollowStatus.enum.Accepted
        })
        expect(
          await database.getMastodonActorFromId({ id: targetActorId })
        ).toMatchObject({
          followers_count: 1
        })
        expect(
          await database.getActorFollowersCount({ actorId: targetActorId })
        ).toEqual(1)
        expect(
          await database.getMastodonActorFromId({ id: actorId })
        ).toMatchObject({
          following_count: 1
        })
        expect(await database.getActorFollowingCount({ actorId })).toEqual(1)
      })

      it('returns the existing row for an explicit id and counts nothing twice', async () => {
        const actorId = await createLocalActor()
        const targetActorId = await createLocalActor()
        const id = crypto.randomUUID()
        const params = {
          id,
          actorId,
          targetActorId,
          inbox: `${actorId}/inbox`,
          sharedInbox: TEST_SHARED_INBOX,
          status: FollowStatus.enum.Accepted
        }
        const first = await database.createFollow(params)
        const second = await database.createFollow(params)

        expect(first.id).toEqual(id)
        expect(second.id).toEqual(id)
        expect(await database.getActorFollowingCount({ actorId })).toEqual(1)
        expect(
          await database.getActorFollowersCount({ actorId: targetActorId })
        ).toEqual(1)
      })
    })

    describe('createFollowIfAbsent', () => {
      it('reports inserted: true on first call with explicit id and inserted: false on second call', async () => {
        const actorId = await createLocalActor()
        const targetActorId = await createLocalActor()
        const id = crypto.randomUUID()
        const params = {
          id,
          actorId,
          targetActorId,
          inbox: `${actorId}/inbox`,
          sharedInbox: TEST_SHARED_INBOX,
          status: FollowStatus.enum.Accepted
        }
        const first = await database.createFollowIfAbsent(params)
        expect(first.inserted).toBe(true)
        expect(first.follow.id).toBe(id)

        const second = await database.createFollowIfAbsent(params)
        expect(second.inserted).toBe(false)
        expect(second.follow.id).toBe(id)
      })

      it('returns inserted: false when a follow between the actors already exists', async () => {
        const actorId = await createLocalActor()
        const targetActorId = await createLocalActor()
        const first = await database.createFollowIfAbsent({
          actorId,
          targetActorId,
          inbox: `${actorId}/inbox`,
          sharedInbox: TEST_SHARED_INBOX,
          status: FollowStatus.enum.Accepted
        })
        expect(first.inserted).toBe(true)

        const second = await database.createFollowIfAbsent({
          actorId,
          targetActorId,
          inbox: `${actorId}/inbox`,
          sharedInbox: TEST_SHARED_INBOX,
          status: FollowStatus.enum.Accepted
        })
        expect(second.inserted).toBe(false)
        expect(second.follow.id).toBe(first.follow.id)
      })
    })

    describe('updateFollow', () => {
      it('reduce following and follower when actor undo', async () => {
        const actorId = await createLocalActor()
        const targetActorId = await createLocalActor()
        const follow = await database.createFollow({
          actorId,
          targetActorId,
          inbox: `${actorId}/inbox`,
          sharedInbox: TEST_SHARED_INBOX,
          status: FollowStatus.enum.Accepted
        })

        expect(await database.getActorFollowingCount({ actorId })).toEqual(1)
        expect(
          await database.getActorFollowersCount({ actorId: targetActorId })
        ).toEqual(1)

        await database.updateFollowStatus({
          followId: follow.id,
          status: FollowStatus.enum.Undo
        })
        expect(
          await database.getMastodonActorFromId({ id: targetActorId })
        ).toMatchObject({
          followers_count: 0
        })
        expect(
          await database.getActorFollowersCount({ actorId: targetActorId })
        ).toEqual(0)

        expect(
          await database.getMastodonActorFromId({ id: actorId })
        ).toMatchObject({
          following_count: 0
        })
        expect(await database.getActorFollowingCount({ actorId })).toEqual(0)
      })

      it('increase following and follower when actor accepted', async () => {
        const actorId = await createLocalActor()
        const targetActorId = await createLocalActor()
        const follow = await database.createFollow({
          actorId,
          targetActorId,
          inbox: `${actorId}/inbox`,
          sharedInbox: TEST_SHARED_INBOX,
          status: FollowStatus.enum.Requested
        })

        expect(await database.getActorFollowingCount({ actorId })).toEqual(0)
        expect(
          await database.getActorFollowersCount({ actorId: targetActorId })
        ).toEqual(0)

        await database.updateFollowStatus({
          followId: follow.id,
          status: FollowStatus.enum.Accepted
        })
        expect(
          await database.getMastodonActorFromId({ id: targetActorId })
        ).toMatchObject({
          followers_count: 1
        })
        expect(
          await database.getActorFollowersCount({ actorId: targetActorId })
        ).toEqual(1)

        expect(
          await database.getMastodonActorFromId({ id: actorId })
        ).toMatchObject({
          following_count: 1
        })
        expect(await database.getActorFollowingCount({ actorId })).toEqual(1)
      })

      it('returns true once for a real transition and adjusts the counters once', async () => {
        const actorId = await createLocalActor()
        const targetActorId = await createLocalActor()
        const follow = await database.createFollow({
          actorId,
          targetActorId,
          inbox: `${actorId}/inbox`,
          sharedInbox: TEST_SHARED_INBOX,
          status: FollowStatus.enum.Requested
        })

        expect(
          await database.updateFollowStatus({
            followId: follow.id,
            status: FollowStatus.enum.Accepted
          })
        ).toBe(true)
        expect(await database.getActorFollowingCount({ actorId })).toEqual(1)
        expect(
          await database.getActorFollowersCount({ actorId: targetActorId })
        ).toEqual(1)
      })

      it('returns false and leaves the counters when a concurrent call wins', async () => {
        const actorId = await createLocalActor()
        const targetActorId = await createLocalActor()
        const follow = await database.createFollow({
          actorId,
          targetActorId,
          inbox: `${actorId}/inbox`,
          sharedInbox: TEST_SHARED_INBOX,
          status: FollowStatus.enum.Requested
        })

        // SQLite serializes the two calls, so the second one returns false
        // through the same-status check. The conditional-miss branch (the
        // status changed between the read and the write) is only a real race
        // on PostgreSQL.
        const results = await Promise.all([
          database.updateFollowStatus({
            followId: follow.id,
            status: FollowStatus.enum.Accepted
          }),
          database.updateFollowStatus({
            followId: follow.id,
            status: FollowStatus.enum.Accepted
          })
        ])

        expect(results.filter(Boolean)).toHaveLength(1)
        expect(await database.getActorFollowingCount({ actorId })).toEqual(1)
        expect(
          await database.getActorFollowersCount({ actorId: targetActorId })
        ).toEqual(1)
      })

      it('returns false for a missing follow', async () => {
        expect(
          await database.updateFollowStatus({
            followId: crypto.randomUUID(),
            status: FollowStatus.enum.Accepted
          })
        ).toBe(false)
      })

      it('refreshes updatedAt for the same status without moving the counters', async () => {
        const actorId = await createLocalActor()
        const targetActorId = await createLocalActor()
        const follow = await database.createFollow({
          actorId,
          targetActorId,
          inbox: `${actorId}/inbox`,
          sharedInbox: TEST_SHARED_INBOX,
          status: FollowStatus.enum.Accepted
        })
        await new Promise((resolve) => setTimeout(resolve, 10))

        await database.updateFollowStatus({
          followId: follow.id,
          status: FollowStatus.enum.Accepted
        })

        const after = await database.getFollowFromId({ followId: follow.id })
        expect(after?.status).toEqual(FollowStatus.enum.Accepted)
        expect(after?.updatedAt).toBeGreaterThan(follow.updatedAt)
        expect(await database.getActorFollowingCount({ actorId })).toEqual(1)
        expect(
          await database.getActorFollowersCount({ actorId: targetActorId })
        ).toEqual(1)
      })
    })

    describe('getAcceptedOrRequestedFollowsWithDomain', () => {
      it('returns accepted and requested follows touching the domain in both directions', async () => {
        const actorId = await createLocalActor()
        const domain = `sever-${crypto.randomUUID().slice(0, 8)}.test`

        const outbound = await database.createFollow({
          actorId,
          targetActorId: `https://${domain}/users/followed`,
          inbox: `https://${domain}/users/followed/inbox`,
          sharedInbox: `https://${domain}/inbox`,
          status: FollowStatus.enum.Accepted
        })
        const inbound = await database.createFollow({
          actorId: `https://${domain}/users/follower`,
          targetActorId: actorId,
          inbox: `https://${domain}/users/follower/inbox`,
          sharedInbox: `https://${domain}/inbox`,
          status: FollowStatus.enum.Requested
        })
        // Same domain but already undone — must not be returned.
        await database.createFollow({
          actorId,
          targetActorId: `https://${domain}/users/undone`,
          inbox: `https://${domain}/users/undone/inbox`,
          sharedInbox: `https://${domain}/inbox`,
          status: FollowStatus.enum.Undo
        })
        // Different domain — must not be returned.
        await database.createFollow({
          actorId,
          targetActorId: 'https://elsewhere.test/users/kept',
          inbox: 'https://elsewhere.test/users/kept/inbox',
          sharedInbox: 'https://elsewhere.test/inbox',
          status: FollowStatus.enum.Accepted
        })

        const follows = await database.getAcceptedOrRequestedFollowsWithDomain({
          actorId,
          domain,
          limit: 10
        })

        expect(follows.map((follow) => follow.id).sort()).toEqual(
          [outbound.id, inbound.id].sort()
        )
      })

      it('caps the result at the given limit', async () => {
        const actorId = await createLocalActor()
        const domain = `sever-cap-${crypto.randomUUID().slice(0, 8)}.test`

        for (let index = 0; index < 3; index++) {
          await database.createFollow({
            actorId,
            targetActorId: `https://${domain}/users/target-${index}`,
            inbox: `https://${domain}/users/target-${index}/inbox`,
            sharedInbox: `https://${domain}/inbox`,
            status: FollowStatus.enum.Accepted
          })
        }

        await expect(
          database.getAcceptedOrRequestedFollowsWithDomain({
            actorId,
            domain,
            limit: 2
          })
        ).resolves.toHaveLength(2)
      })
    })
    describe('post alerts and hidden reposts', () => {
      it('lists the local accepted followers with post alerts on', async () => {
        const target = await createLocalActor()
        const alerted = await createLocalActor()
        const quiet = await createLocalActor()
        const pending = await createLocalActor()
        const follow = (
          actorId: string,
          status: FollowStatus,
          notify: boolean
        ) =>
          database.createFollow({
            actorId,
            targetActorId: target,
            inbox: `${actorId}/inbox`,
            sharedInbox: TEST_SHARED_INBOX,
            status,
            notify
          })
        await follow(alerted, FollowStatus.enum.Accepted, true)
        await follow(quiet, FollowStatus.enum.Accepted, false)
        await follow(pending, FollowStatus.enum.Requested, true)
        // A remote follower's alerts are its own server's.
        await follow(
          'https://remote.test/users/far',
          FollowStatus.enum.Accepted,
          true
        )

        expect(
          await database.getPostAlertFollowerIds({ targetActorId: target })
        ).toEqual([alerted])
      })

      it('lists the followed accounts whose reposts are hidden', async () => {
        const actorId = await createLocalActor()
        const hidden = await createLocalActor()
        const shown = await createLocalActor()
        for (const [targetActorId, reblogs] of [
          [hidden, false],
          [shown, true]
        ] as const) {
          await database.createFollow({
            actorId,
            targetActorId,
            inbox: `${actorId}/inbox`,
            sharedInbox: TEST_SHARED_INBOX,
            status: FollowStatus.enum.Accepted,
            reblogs
          })
        }
        expect(
          await database.getReblogHiddenTargetActorIds({
            actorId,
            targetActorIds: [hidden, shown, hidden]
          })
        ).toEqual([hidden])
      })
    })
  })
})
