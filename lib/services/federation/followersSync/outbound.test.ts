import type { Database } from '@/lib/database/types'
import { computeFollowersDigest } from '@/lib/services/federation/followersSync/digest'
import { getFollowersSynchronizationHeaders } from '@/lib/services/federation/followersSync/outbound'

const ACTOR = 'https://local.test/users/alice'
const FOLLOWERS = `${ACTOR}/followers`
const SYNC_URL = `${ACTOR}/followers_synchronization`
const A1 = 'https://a.test/users/one'
const A2 = 'https://a.test/users/two'
const B1 = 'https://b.test/users/one'

const createDatabase = (
  followerIds: string[],
  settings: { followersUrl?: string } | undefined = { followersUrl: FOLLOWERS }
) => {
  const getAcceptedFollowerIds = vi.fn().mockResolvedValue(followerIds)
  const getActorSettings = vi.fn().mockResolvedValue(settings)
  return {
    database: {
      getAcceptedFollowerIds,
      getActorSettings
    } as unknown as Database,
    getAcceptedFollowerIds,
    getActorSettings
  }
}

const header = (ids: string[], collectionId = FOLLOWERS) =>
  `collectionId="${collectionId}", url="${SYNC_URL}", digest="${computeFollowersDigest(ids)}"`

describe('getFollowersSynchronizationHeaders', () => {
  it('gives each inbox the digest of the followers on its host', async () => {
    const { database, getAcceptedFollowerIds } = createDatabase([A1, A2, B1])

    const headers = await getFollowersSynchronizationHeaders({
      database,
      actorId: ACTOR,
      activity: { type: 'Create', to: [FOLLOWERS], cc: [] },
      inboxes: [
        'https://a.test/inbox',
        'https://a.test/users/one/inbox',
        'https://b.test/inbox'
      ]
    })

    expect(getAcceptedFollowerIds).toHaveBeenCalledTimes(1)
    expect(headers.get('https://a.test/inbox')).toBe(header([A1, A2]))
    expect(headers.get('https://a.test/users/one/inbox')).toBe(header([A1, A2]))
    expect(headers.get('https://b.test/inbox')).toBe(header([B1]))
  })

  it('sends no header to an inbox host with none of our followers, such as a relay', async () => {
    const { database } = createDatabase([A1])

    const headers = await getFollowersSynchronizationHeaders({
      database,
      actorId: ACTOR,
      activity: { type: 'Create', to: FOLLOWERS, cc: [] },
      inboxes: ['https://relay.test/inbox', 'https://a.test/inbox']
    })

    expect(headers.has('https://relay.test/inbox')).toBe(false)
    expect(headers.get('https://a.test/inbox')).toBe(header([A1]))
  })

  it('names the stored followers collection, and only an activity addressed to it', async () => {
    const storedFollowers = `${ACTOR}/fans`
    const { database } = createDatabase([A1], {
      followersUrl: storedFollowers
    })

    const toStored = await getFollowersSynchronizationHeaders({
      database,
      actorId: ACTOR,
      activity: { type: 'Create', to: [storedFollowers] },
      inboxes: ['https://a.test/inbox']
    })
    const toConstructed = await getFollowersSynchronizationHeaders({
      database,
      actorId: ACTOR,
      activity: { type: 'Create', to: [FOLLOWERS] },
      inboxes: ['https://a.test/inbox']
    })

    expect(toStored.get('https://a.test/inbox')).toBe(
      header([A1], storedFollowers)
    )
    expect(toConstructed.size).toBe(0)
  })

  it('falls back to the constructed followers URL when none is stored', async () => {
    const { database } = createDatabase([A1], undefined)

    const headers = await getFollowersSynchronizationHeaders({
      database,
      actorId: ACTOR,
      activity: { type: 'Create', to: [FOLLOWERS] },
      inboxes: ['https://a.test/inbox']
    })

    expect(headers.get('https://a.test/inbox')).toBe(header([A1]))
  })

  it.each([
    [
      'public',
      {
        type: 'Create',
        to: 'https://www.w3.org/ns/activitystreams#Public',
        cc: FOLLOWERS
      }
    ],
    [
      'unlisted',
      {
        type: 'Create',
        to: [FOLLOWERS],
        cc: ['https://www.w3.org/ns/activitystreams#Public']
      }
    ],
    [
      'public as as:Public',
      { type: 'Create', to: ['as:Public'], cc: [FOLLOWERS] }
    ],
    [
      'public as the bare Public term',
      { type: 'Create', to: [FOLLOWERS], cc: 'Public' }
    ]
  ])(
    'sends nothing, and reads nothing, for a %s activity',
    async (_name, activity) => {
      // Mastodon sends the header only for followers-only (private) statuses.
      const { database, getAcceptedFollowerIds, getActorSettings } =
        createDatabase([A1])

      const headers = await getFollowersSynchronizationHeaders({
        database,
        actorId: ACTOR,
        activity,
        inboxes: ['https://a.test/inbox']
      })

      expect(headers.size).toBe(0)
      expect(getActorSettings).not.toHaveBeenCalled()
      expect(getAcceptedFollowerIds).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['not addressed to followers', ACTOR, { type: 'Create', to: [B1] }],
    [
      'sent by the federation signer',
      'https://local.test/users/__instance__',
      {
        type: 'Create',
        to: ['https://local.test/users/__instance__/followers']
      }
    ]
  ])('sends nothing for an activity %s', async (_name, actorId, activity) => {
    const { database, getAcceptedFollowerIds } = createDatabase([A1])

    const headers = await getFollowersSynchronizationHeaders({
      database,
      actorId,
      activity,
      inboxes: ['https://a.test/inbox']
    })

    expect(headers.size).toBe(0)
    expect(getAcceptedFollowerIds).not.toHaveBeenCalled()
  })
})
