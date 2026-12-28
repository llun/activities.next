import { acceptFollowRequest } from '@/lib/actions/acceptFollowRequest'
import { createFollower } from '@/lib/actions/createFollower'
import { followActor } from '@/lib/actions/followActor'
import { signedActivityPubRequest } from '@/lib/activities/signedRequest'
import { getTestSQLDatabase } from '@/lib/database/testUtils'
import { sendNotificationAlerts } from '@/lib/services/notifications/sendNotificationAlerts'
import { TEST_DOMAIN } from '@/lib/stub/const'
import { Actor } from '@/lib/types/domain/actor'
import { getPersonFromActor } from '@/lib/utils/getPersonFromActor'

vi.mock('@/lib/activities/signedRequest', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/activities/signedRequest')>()),
  signedActivityPubRequest: vi.fn()
}))
vi.mock('@/lib/services/notifications/sendNotificationAlerts', () => ({
  sendNotificationAlerts: vi.fn()
}))
vi.mock('@/lib/services/queue', () => ({
  getQueue: () => ({ publish: vi.fn().mockResolvedValue(undefined) })
}))

// A follow between two members goes out and comes back in like any other, so
// the only thing replaced is the wire: what this server posts to its own inbox
// is handled as the inbox handles it.
describe('a follow between two members of this server', () => {
  const database = getTestSQLDatabase()
  let posted: { type: string }[] = []

  const createMember = async (
    username: string,
    verificationCode?: string
  ): Promise<Actor> => {
    await database.createAccount({
      email: `${username}@${TEST_DOMAIN}`,
      username,
      passwordHash: 'hash',
      domain: TEST_DOMAIN,
      privateKey: `privateKey-${username}`,
      publicKey: `publicKey-${username}`,
      verificationCode
    })
    return (await database.getActorFromUsername({
      username,
      domain: TEST_DOMAIN
    }))!
  }

  beforeAll(async () => {
    await database.migrate()
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(() => {
    posted = []
    vi.clearAllMocks()
    vi.mocked(signedActivityPubRequest).mockImplementation(
      async ({ method, url, body }) => {
        if (method === 'GET') {
          const actor = await database.getActorFromId({ id: String(url) })
          return {
            statusCode: actor ? 200 : 404,
            headers: { 'content-type': 'application/activity+json' },
            body: JSON.stringify(actor && getPersonFromActor(actor)),
            url: String(url)
          } as never
        }
        const activity = JSON.parse(String(body))
        posted.push(activity)
        const handled =
          activity.type === 'Follow'
            ? await createFollower({ database, followRequest: activity })
            : await acceptFollowRequest({ database, activity })
        return {
          statusCode: handled ? 202 : 404,
          headers: {},
          body: ''
        } as never
      }
    )
  })

  const follow = async (
    name: string,
    locked: boolean,
    verificationCode?: string,
    silenced = false
  ) => {
    const follower = await createMember(`${name}-follower`)
    const target = await createMember(`${name}-target`, verificationCode)
    await database.updateActor({
      actorId: target.id,
      manuallyApprovesFollowers: locked
    })
    if (silenced) {
      await database.setActorSilenced({ actorId: follower.id, silenced })
    }
    await expect(
      followActor({
        database,
        currentActor: follower,
        requestedActorId: target.id
      })
    ).resolves.toMatchObject({ type: 'ok', delivered: true })
    const stored = await database.getAcceptedOrRequestedFollow({
      actorId: follower.id,
      targetActorId: target.id
    })
    const notifications = await database.getNotifications({
      actorId: target.id,
      limit: 10
    })
    return { follower, target, stored, notifications }
  }

  it('is accepted at once when the target does not approve followers', async () => {
    const { follower, stored, notifications } = await follow('open', false)

    expect(stored?.status).toBe('Accepted')
    expect(posted.map(({ type }) => type)).toEqual(['Follow', 'Accept'])
    expect(notifications).toEqual([
      expect.objectContaining({ type: 'follow', sourceActorId: follower.id })
    ])
    // One follow is one push and one email, not one more for the Accept.
    expect(sendNotificationAlerts).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['who approves followers', 'locked', true, undefined, false],
    ['whose address is not confirmed', 'pending', false, 'code', false],
    ['when the follower is silenced', 'silenced', false, undefined, true]
  ])(
    'waits for a target %s, and tells them once',
    async (_, name, locked, code, silenced) => {
      const { follower, stored, notifications } = await follow(
        name,
        locked,
        code,
        silenced
      )

      expect(stored?.status).toBe('Requested')
      expect(posted.map(({ type }) => type)).toEqual(['Follow'])
      expect(notifications).toEqual([
        expect.objectContaining({
          type: 'follow_request',
          sourceActorId: follower.id
        })
      ])

      // The same Follow delivered again tells them nothing new.
      await createFollower({ database, followRequest: posted[0] as never })
      await expect(
        database.getNotifications({
          actorId: notifications[0].actorId,
          limit: 10
        })
      ).resolves.toHaveLength(1)
    }
  )
})
