import { enableFetchMocks } from 'jest-fetch-mock'

import { likeRequest } from '@/lib/actions/like'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { FederationPolicyUnavailableError } from '@/lib/services/federation/policyUnavailable'
import { mockRequests } from '@/lib/stub/activities'
import { storeBlueskyPost } from '@/lib/stub/blueskyPost'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID } from '@/lib/stub/seed/actor1'
import { ACTOR2_ID } from '@/lib/stub/seed/actor2'
import { EXTERNAL_ACTOR1 } from '@/lib/stub/seed/external1'
import { Status, StatusNote } from '@/lib/types/domain/status'
import { toActivityPubObject } from '@/lib/utils/toActivityPubObject'

enableFetchMocks()

vi.mock('@/lib/services/email', () => ({
  sendMail: vi.fn()
}))

describe('Like action', () => {
  const { database, prepare } = createTestDatabase()

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
  })

  afterAll(async () => {
    if (!database) return
    await database.destroy()
  })

  beforeEach(() => {
    fetchMock.resetMocks()
    mockRequests(fetchMock)
  })

  describe('likeRequest', () => {
    it('create new like with actor id and status in the database', async () => {
      await likeRequest({
        activity: {
          actor: ACTOR2_ID,
          id: `${ACTOR2_ID}/like-post1`,
          type: 'Like',
          object: `${ACTOR1_ID}/statuses/post-1`
        },
        database
      })
      const status = (await database.getStatus({
        statusId: `${ACTOR1_ID}/statuses/post-1`
      })) as StatusNote
      expect(status.totalLikes).toEqual(1)
    })

    it('ignores a Like of a Bluesky post', async () => {
      const { statusId } = await storeBlueskyPost(database, 'inboundlike')

      await likeRequest({
        activity: {
          actor: ACTOR2_ID,
          id: `${ACTOR2_ID}/like-bluesky`,
          type: 'Like',
          object: statusId
        },
        database
      })

      await expect(
        database.isActorLikedStatus({ actorId: ACTOR2_ID, statusId })
      ).resolves.toBeFalse()
    })

    it('create new like base on Note object', async () => {
      const status = (await database.getStatus({
        statusId: `${ACTOR2_ID}/statuses/post-2`
      })) as Status
      await likeRequest({
        activity: {
          actor: ACTOR1_ID,
          id: `${ACTOR1_ID}/like-post-2`,
          type: 'Like',
          object: toActivityPubObject(status)
        },
        database
      })
      const afterLikeStatus = (await database.getStatus({
        statusId: `${ACTOR2_ID}/statuses/post-2`
      })) as StatusNote
      expect(afterLikeStatus.totalLikes).toEqual(1)
    })

    it('does not create a notification when either actor blocks the other', async () => {
      const statusId = `${ACTOR1_ID}/statuses/blocked-like-${Date.now()}`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: ACTOR1_ID,
        to: [],
        cc: [],
        text: 'Like notification should be suppressed'
      })
      await database.createBlock({
        actorId: ACTOR1_ID,
        targetActorId: ACTOR2_ID,
        uri: `${ACTOR1_ID}#blocks/like-${Date.now()}`
      })

      await likeRequest({
        activity: {
          actor: ACTOR2_ID,
          id: `${ACTOR2_ID}/like-blocked-post`,
          type: 'Like',
          object: statusId
        },
        database
      })

      const notifications = await database.getNotifications({
        actorId: ACTOR1_ID,
        limit: 20
      })
      expect(
        notifications.some(
          (notification) =>
            notification.statusId === statusId &&
            notification.sourceActorId === ACTOR2_ID
        )
      ).toBe(false)
    })

    it('does not notify again when the same Like is redelivered', async () => {
      // An earlier test leaves ACTOR1 blocking ACTOR2; clear it so the
      // notification path is reachable.
      await database.deleteBlock({
        actorId: ACTOR1_ID,
        targetActorId: ACTOR2_ID
      })
      const statusId = `${ACTOR1_ID}/statuses/duplicate-like-${Date.now()}`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: ACTOR1_ID,
        to: [],
        cc: [],
        text: 'Duplicate like should notify once'
      })
      const activity = {
        actor: ACTOR2_ID,
        id: `${ACTOR2_ID}/like-duplicate`,
        type: 'Like' as const,
        object: statusId
      }

      await likeRequest({ activity, database })
      await likeRequest({ activity, database })
      await likeRequest({ activity, database })

      const notifications = await database.getNotifications({
        actorId: ACTOR1_ID,
        limit: 50
      })
      const matching = notifications.filter(
        (notification) =>
          notification.statusId === statusId &&
          notification.sourceActorId === ACTOR2_ID
      )
      expect(matching).toHaveLength(1)
    })

    it('records actor if needed when processing like request', async () => {
      const recordActorSpy = vi.spyOn(
        await import('@/lib/actions/utils'),
        'recordActorIfNeeded'
      )
      await likeRequest({
        activity: {
          actor: ACTOR2_ID,
          id: `${ACTOR2_ID}/like-post-record-actor`,
          type: 'Like',
          object: `${ACTOR1_ID}/statuses/post-1`
        },
        database
      })
      expect(recordActorSpy).toHaveBeenCalledWith({
        actorId: ACTOR2_ID,
        database,
        signingActor: { domain: undefined }
      })
      recordActorSpy.mockRestore()
    })

    it('completes and creates the notification when recording the actor hits unavailable federation policy', async () => {
      const statusId = `${ACTOR1_ID}/statuses/like-policy-unavailable-${Date.now()}`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: ACTOR1_ID,
        to: [],
        cc: [],
        text: 'Like should still notify when policy is unavailable'
      })
      const recordActorSpy = vi
        .spyOn(await import('@/lib/actions/utils'), 'recordActorIfNeeded')
        .mockRejectedValueOnce(new FederationPolicyUnavailableError())

      try {
        await expect(
          likeRequest({
            activity: {
              actor: EXTERNAL_ACTOR1,
              id: `${EXTERNAL_ACTOR1}/like-policy-unavailable`,
              type: 'Like',
              object: statusId
            },
            database
          })
        ).resolves.toBeUndefined()

        const notifications = await database.getNotifications({
          actorId: ACTOR1_ID,
          limit: 20
        })
        expect(
          notifications.some(
            (notification) =>
              notification.statusId === statusId &&
              notification.sourceActorId === EXTERNAL_ACTOR1
          )
        ).toBe(true)
      } finally {
        recordActorSpy.mockRestore()
      }
    })
  })
})
