import { userAnnounce } from '@/lib/actions/announce'
import { createNoteFromUserInput } from '@/lib/actions/createNote'
import { notifyLocalFollow } from '@/lib/services/notifications/notifyLocalFollow'
import { storeOwnedBlueskyActor } from '@/lib/stub/blueskyPost'
import type { Actor } from '@/lib/types/domain/actor'
import { FollowStatus } from '@/lib/types/domain/follow'

import { useCreateNoteFixtures } from './createNote.testUtils'

vi.mock('@/lib/services/federation/federatedRedirect', () => ({
  isFederatedRedirect: vi.fn(async () => true)
}))

vi.mock('@/lib/services/queue', () => ({
  getQueue: vi.fn().mockReturnValue({
    publish: vi.fn().mockResolvedValue(undefined)
  })
}))

vi.mock('@/lib/services/timelines', () => ({
  addStatusToTimelines: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('@/lib/services/notifications/sendNotificationAlerts', () => ({
  sendNotificationAlerts: vi.fn()
}))

// `createNotificationWithPolicy` already refuses any Bluesky recipient, so the
// e-mail guards behind it are reached only when that gate is bypassed.
const policy = vi.hoisted(() => ({ bypass: false }))
vi.mock(
  '@/lib/services/notifications/createNotificationWithPolicy',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@/lib/services/notifications/createNotificationWithPolicy')
      >()
    return {
      ...actual,
      createNotificationWithPolicy: vi.fn(
        (...args: Parameters<typeof actual.createNotificationWithPolicy>) =>
          policy.bypass
            ? Promise.resolve({
                id: `notification-${args[1].type}`,
                filtered: false
              })
            : actual.createNotificationWithPolicy(...args)
      )
    }
  }
)

// A hosted Bluesky identity's actor row carries its owner's accountId. A reply,
// boost or follow aimed at it must not e-mail that account, as nothing is
// e-mailed for any other Bluesky actor. (Push is keyed by actor id, and no
// subscription is ever stored for a Bluesky actor.)
describe('alerts for an account-owned Bluesky actor', () => {
  const {
    database,
    db,
    actors,
    mockSendNotificationAlerts,
    settleNotificationAlerts
  } = useCreateNoteFixtures()

  const alertsFor = (actorId: string) =>
    mockSendNotificationAlerts.mock.calls
      .map(([params]) => params)
      .filter((params) => params.actorId === actorId)

  // Reply, boost and follow, each aimed at the owned actor or its post.
  const raiseAlerts = async (owned: { actorId: string; statusId: string }) => {
    await createNoteFromUserInput({
      text: 'A reply to a hosted Bluesky post',
      replyNoteId: owned.statusId,
      currentActor: actors.actor1 as Actor,
      database
    })
    await userAnnounce({
      currentActor: actors.actor1 as Actor,
      statusId: owned.statusId,
      database
    })
    const follow = await database.createFollow({
      actorId: actors.actor1.id,
      targetActorId: owned.actorId,
      status: FollowStatus.enum.Accepted,
      inbox: '',
      sharedInbox: ''
    })
    await notifyLocalFollow({
      database,
      targetActor: (await database.getActorFromId({
        id: owned.actorId
      })) as Actor,
      followerActor: actors.actor1 as Actor,
      followId: follow.id,
      type: 'follow'
    })
    await settleNotificationAlerts()
  }

  afterEach(() => {
    policy.bypass = false
  })

  it('raises no alert at all', async () => {
    const owned = await storeOwnedBlueskyActor(database, db, {
      key: 'alertowned',
      accountId: actors.actor2.account!.id
    })
    await raiseAlerts(owned)
    expect(alertsFor(owned.actorId)).toEqual([])
  })

  it('sends no e-mail even past the notification gate', async () => {
    const owned = await storeOwnedBlueskyActor(database, db, {
      key: 'alertgate',
      accountId: actors.actor2.account!.id
    })
    policy.bypass = true
    await raiseAlerts(owned)

    const types = alertsFor(owned.actorId).flatMap((alert) =>
      alert.events.map((event) => event.type)
    )
    // A boost of a Bluesky post is refused before any alert (as an inbound
    // ActivityPub Like is), so only the reply and the follow reach one.
    expect(types.sort()).toEqual(['follow', 'reply'])
    for (const alert of alertsFor(owned.actorId)) {
      for (const event of alert.events) {
        expect(event.emailContent).toBeUndefined()
      }
    }
  })
})
