import { getDialectName } from '@/lib/database/kysely/dialect'
import {
  type TestDatabase,
  createTestDatabase
} from '@/lib/database/testing/createTestDatabase'
import { Database } from '@/lib/database/types'
import { FollowStatus } from '@/lib/types/domain/follow'

const ACTOR1_ID = 'https://suggestions.test/users/actor1'
const ACTOR_A_ID = 'https://suggestions.test/users/actorA'
const ACTOR_B_ID = 'https://suggestions.test/users/actorB'
const ACTOR_C_ID = 'https://suggestions.test/users/actorC'
const ACTOR_D_ID = 'https://suggestions.test/users/actorD'
const ACTOR_E_ID = 'https://suggestions.test/users/actorE'
const ACTOR_F_ID = 'https://suggestions.test/users/actorF'

const withFreshDatabase = async (
  test: (database: Database, db: TestDatabase['db']) => Promise<void>
) => {
  // Each test starts from an empty, migrated database.
  const testDb = createTestDatabase()
  await testDb.prepare()
  await testDb.database.migrate()
  try {
    await test(testDb.database, testDb.db)
  } finally {
    await testDb.destroy()
  }
}

const createFollow = (
  database: Database,
  actorId: string,
  targetActorId: string,
  status: FollowStatus = FollowStatus.enum.Accepted
) =>
  database.createFollow({
    actorId,
    targetActorId,
    status,
    inbox: `${actorId}/inbox`,
    sharedInbox: 'https://suggestions.test/inbox'
  })

// actor1 follows A and B; A and B both follow C; A also follows D and
// follows actor1 back (a mutual), making actor1 its own second-hop
// candidate unless the query excludes the querying actor. All edges are
// Accepted, so for actor1 the friends-of-friends candidates are
// C (2 mutuals) and D (1 mutual).
const seedFriendGraph = async (database: Database) => {
  await createFollow(database, ACTOR1_ID, ACTOR_A_ID)
  await createFollow(database, ACTOR1_ID, ACTOR_B_ID)
  await createFollow(database, ACTOR_A_ID, ACTOR_C_ID)
  await createFollow(database, ACTOR_B_ID, ACTOR_C_ID)
  await createFollow(database, ACTOR_A_ID, ACTOR_D_ID)
  await createFollow(database, ACTOR_A_ID, ACTOR1_ID)
}

describe('getFriendsOfFriendsSuggestions', () => {
  it('ranks accounts followed by followed accounts by mutual count descending', async () => {
    await withFreshDatabase(async (database) => {
      await seedFriendGraph(database)

      const suggestions = await database.getFriendsOfFriendsSuggestions({
        actorId: ACTOR1_ID,
        limit: 10
      })
      expect(suggestions).toEqual([
        { targetActorId: ACTOR_C_ID, mutuals: 2 },
        { targetActorId: ACTOR_D_ID, mutuals: 1 }
      ])
    })
  })

  it.each([
    {
      description: 'ignores a pending second-hop edge when counting mutuals',
      extraFollows: [
        [ACTOR_B_ID, ACTOR_D_ID, FollowStatus.enum.Requested] as const
      ],
      expected: [
        { targetActorId: ACTOR_C_ID, mutuals: 2 },
        { targetActorId: ACTOR_D_ID, mutuals: 1 }
      ]
    },
    {
      description:
        'ignores a pending first-hop edge and its accepted continuation',
      extraFollows: [
        [ACTOR1_ID, ACTOR_E_ID, FollowStatus.enum.Requested] as const,
        [ACTOR_E_ID, ACTOR_F_ID, FollowStatus.enum.Accepted] as const
      ],
      expected: [
        { targetActorId: ACTOR_C_ID, mutuals: 2 },
        { targetActorId: ACTOR_D_ID, mutuals: 1 }
      ]
    },
    {
      description:
        'excludes a candidate the actor already has a pending follow request to',
      extraFollows: [
        [ACTOR1_ID, ACTOR_D_ID, FollowStatus.enum.Requested] as const
      ],
      expected: [{ targetActorId: ACTOR_C_ID, mutuals: 2 }]
    }
  ])('$description', async ({ extraFollows, expected }) => {
    await withFreshDatabase(async (database) => {
      await seedFriendGraph(database)
      for (const [actorId, targetActorId, status] of extraFollows) {
        await createFollow(database, actorId, targetActorId, status)
      }

      const suggestions = await database.getFriendsOfFriendsSuggestions({
        actorId: ACTOR1_ID,
        limit: 10
      })
      expect(suggestions).toEqual(expected)
    })
  })

  it('excludes dismissed accounts and accounts the actor now follows', async () => {
    await withFreshDatabase(async (database) => {
      await seedFriendGraph(database)

      await database.dismissSuggestion({
        actorId: ACTOR1_ID,
        targetActorId: ACTOR_C_ID
      })
      expect(
        await database.getFriendsOfFriendsSuggestions({
          actorId: ACTOR1_ID,
          limit: 10
        })
      ).toEqual([{ targetActorId: ACTOR_D_ID, mutuals: 1 }])

      await createFollow(database, ACTOR1_ID, ACTOR_D_ID)
      expect(
        await database.getFriendsOfFriendsSuggestions({
          actorId: ACTOR1_ID,
          limit: 10
        })
      ).toEqual([])
    })
  })

  it.each([
    {
      description: 'excludes a candidate the actor blocks',
      block: [ACTOR1_ID, ACTOR_C_ID] as const
    },
    {
      description: 'excludes a candidate that blocks the actor',
      block: [ACTOR_C_ID, ACTOR1_ID] as const
    }
  ])('$description', async ({ block }) => {
    await withFreshDatabase(async (database) => {
      await seedFriendGraph(database)

      const [blockActorId, blockTargetActorId] = block
      await database.createBlock({
        actorId: blockActorId,
        targetActorId: blockTargetActorId,
        uri: `${blockActorId}#blocks/1`
      })

      expect(
        await database.getFriendsOfFriendsSuggestions({
          actorId: ACTOR1_ID,
          limit: 10
        })
      ).toEqual([{ targetActorId: ACTOR_D_ID, mutuals: 1 }])
    })
  })

  it('excludes an actively muted candidate but keeps an expired mute suggestable', async () => {
    await withFreshDatabase(async (database) => {
      await seedFriendGraph(database)

      // Active mute on C hides it; an expired mute on D leaves it suggestable.
      await database.createMute({
        actorId: ACTOR1_ID,
        targetActorId: ACTOR_C_ID,
        notifications: false,
        endsAt: null
      })
      await database.createMute({
        actorId: ACTOR1_ID,
        targetActorId: ACTOR_D_ID,
        notifications: false,
        endsAt: Date.now() - 1000
      })

      expect(
        await database.getFriendsOfFriendsSuggestions({
          actorId: ACTOR1_ID,
          limit: 10
        })
      ).toEqual([{ targetActorId: ACTOR_D_ID, mutuals: 1 }])
    })
  })

  describe('with a frozen clock', () => {
    // A mute ending exactly now is still active, which needs Date.now() to be
    // the same in the test and in the query.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.UTC(2026, 0, 1))
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it("ignores other actors' graph, dismissals, blocks and mutes; ties by id; a mute ending now still hides", async () => {
      await withFreshDatabase(async (database) => {
        const user = (name: string) => `https://suggestions.test/users/${name}`
        const me = user('me')
        await createFollow(database, me, user('friend'))
        for (const candidate of ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7']) {
          await createFollow(database, user('friend'), user(candidate))
        }
        // An unrelated chain x -> y -> z must not surface z.
        await createFollow(database, user('x'), user('y'))
        await createFollow(database, user('y'), user('z'))
        // A rejected follow from me does not count as "already following".
        await createFollow(database, me, user('c1'), FollowStatus.enum.Rejected)
        // Other actors' dismissals, blocks (either direction) and mutes.
        await database.dismissSuggestion({
          actorId: user('x'),
          targetActorId: user('c2')
        })
        await database.createBlock({
          actorId: user('x'),
          targetActorId: user('c3'),
          uri: `${user('x')}#blocks/1`
        })
        await database.createBlock({
          actorId: user('c4'),
          targetActorId: user('x'),
          uri: `${user('c4')}#blocks/1`
        })
        await database.createMute({
          actorId: user('x'),
          targetActorId: user('c5'),
          notifications: false,
          endsAt: null
        })
        // My mute on c7 ends exactly now: still active.
        await database.createMute({
          actorId: me,
          targetActorId: user('c7'),
          notifications: false,
          endsAt: Date.now()
        })

        expect(
          await database.getFriendsOfFriendsSuggestions({
            actorId: me,
            limit: 10
          })
        ).toEqual(
          ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'].map((candidate) => ({
            targetActorId: user(candidate),
            mutuals: 1
          }))
        )
      })
    })
  })

  it('returns only the highest ranked accounts when limit is smaller than the candidate count', async () => {
    await withFreshDatabase(async (database) => {
      await seedFriendGraph(database)

      const suggestions = await database.getFriendsOfFriendsSuggestions({
        actorId: ACTOR1_ID,
        limit: 1
      })
      expect(suggestions).toEqual([{ targetActorId: ACTOR_C_ID, mutuals: 2 }])
    })
  })

  it('draws on no account that hides its follows', async () => {
    await withFreshDatabase(async (database, db) => {
      await seedFriendGraph(database)
      const hide = (id: string, hideCollections: boolean) =>
        db
          .insertInto('actors')
          .values({
            id,
            username: id.split('/').pop()!,
            domain: 'suggestions.test',
            publicKey: 'pub',
            settings: JSON.stringify({ hideCollections })
          })
          .execute()
      await hide(ACTOR_A_ID, true)
      await hide(ACTOR_B_ID, false)

      expect(
        await database.getFriendsOfFriendsSuggestions({
          actorId: ACTOR1_ID,
          limit: 10
        })
      ).toEqual([{ targetActorId: ACTOR_C_ID, mutuals: 1 }])
    })
  })

  it('excludes local and remote candidates with discoverable=false while keeping true, unset, null, and non-false settings', async () => {
    await withFreshDatabase(async (database, db) => {
      const insertCandidate = async (
        id: string,
        {
          domain,
          privateKey,
          settings
        }: {
          domain: string
          privateKey: string | null
          settings: string | null
        }
      ) => {
        const username = id.split('/').pop()!
        await db
          .insertInto('actors')
          .values({
            id,
            username,
            domain,
            publicKey: `pub-${username}`,
            privateKey,
            settings
          })
          .execute()
        await createFollow(database, ACTOR_A_ID, id)
      }

      await createFollow(database, ACTOR1_ID, ACTOR_A_ID)

      const localHidden = 'https://suggestions.test/users/local-hidden'
      const localShown = 'https://suggestions.test/users/local-shown'
      const localUnset = 'https://suggestions.test/users/local-unset'
      const localNull = 'https://suggestions.test/users/local-null'
      const remoteHidden = 'https://remote.test/users/remote-hidden'
      const remoteShown = 'https://remote.test/users/remote-shown'
      const remoteUnset = 'https://remote.test/users/remote-unset'
      const remoteNull = 'https://remote.test/users/remote-null'
      const remoteStringFalse = 'https://remote.test/users/remote-str-false'
      const remoteZero = 'https://remote.test/users/remote-zero'
      const remoteScalar = 'https://remote.test/users/remote-scalar'
      const remoteMalformed = 'https://remote.test/users/remote-malformed'

      await insertCandidate(localHidden, {
        domain: 'suggestions.test',
        privateKey: 'priv-local-hidden',
        settings: JSON.stringify({ discoverable: false })
      })
      await insertCandidate(localShown, {
        domain: 'suggestions.test',
        privateKey: 'priv-local-shown',
        settings: JSON.stringify({ discoverable: true })
      })
      await insertCandidate(localUnset, {
        domain: 'suggestions.test',
        privateKey: 'priv-local-unset',
        settings: JSON.stringify({})
      })
      await insertCandidate(localNull, {
        domain: 'suggestions.test',
        privateKey: 'priv-local-null',
        settings: null
      })
      await insertCandidate(remoteHidden, {
        domain: 'remote.test',
        privateKey: null,
        settings: JSON.stringify({ discoverable: false })
      })
      await insertCandidate(remoteShown, {
        domain: 'remote.test',
        privateKey: null,
        settings: JSON.stringify({ discoverable: true })
      })
      await insertCandidate(remoteUnset, {
        domain: 'remote.test',
        privateKey: null,
        settings: JSON.stringify({})
      })
      await insertCandidate(remoteNull, {
        domain: 'remote.test',
        privateKey: null,
        settings: null
      })
      await insertCandidate(remoteStringFalse, {
        domain: 'remote.test',
        privateKey: null,
        settings: JSON.stringify({ discoverable: 'false' })
      })
      await insertCandidate(remoteZero, {
        domain: 'remote.test',
        privateKey: null,
        settings: JSON.stringify({ discoverable: 0 })
      })
      await insertCandidate(remoteScalar, {
        domain: 'remote.test',
        privateKey: null,
        settings: '123'
      })
      if (getDialectName(db) === 'sqlite') {
        await insertCandidate(remoteMalformed, {
          domain: 'remote.test',
          privateKey: null,
          settings: 'not-json'
        })
      }

      const suggestions = await database.getFriendsOfFriendsSuggestions({
        actorId: ACTOR1_ID,
        limit: 20
      })
      const ids = suggestions.map((row) => row.targetActorId)
      expect(ids).not.toContain(localHidden)
      expect(ids).not.toContain(remoteHidden)
      expect(ids).toEqual(
        expect.arrayContaining([
          localShown,
          localUnset,
          localNull,
          remoteShown,
          remoteUnset,
          remoteNull,
          remoteStringFalse,
          remoteZero,
          remoteScalar,
          ...(getDialectName(db) === 'sqlite' ? [remoteMalformed] : [])
        ])
      )
    })
  })

  it('returns a full page when non-discoverable accounts have more mutuals than visible ones', async () => {
    await withFreshDatabase(async (database, db) => {
      const friend1 = 'https://suggestions.test/users/f1'
      const friend2 = 'https://suggestions.test/users/f2'
      const friend3 = 'https://suggestions.test/users/f3'
      const hiddenTop1 = 'https://suggestions.test/users/hidden-top-1'
      const hiddenTop2 = 'https://suggestions.test/users/hidden-top-2'
      const visible1 = 'https://suggestions.test/users/visible-1'
      const visible2 = 'https://suggestions.test/users/visible-2'

      for (const id of [hiddenTop1, hiddenTop2, visible1, visible2]) {
        const username = id.split('/').pop()!
        await db
          .insertInto('actors')
          .values({
            id,
            username,
            domain: 'suggestions.test',
            publicKey: `pub-${username}`,
            settings: JSON.stringify({
              discoverable: !username.startsWith('hidden')
            })
          })
          .execute()
      }

      for (const friend of [friend1, friend2, friend3]) {
        await createFollow(database, ACTOR1_ID, friend)
        await createFollow(database, friend, hiddenTop1)
        await createFollow(database, friend, hiddenTop2)
      }
      await createFollow(database, friend1, visible1)
      await createFollow(database, friend2, visible1)
      await createFollow(database, friend1, visible2)

      const suggestions = await database.getFriendsOfFriendsSuggestions({
        actorId: ACTOR1_ID,
        limit: 2
      })
      expect(suggestions).toEqual([
        { targetActorId: visible1, mutuals: 2 },
        { targetActorId: visible2, mutuals: 1 }
      ])
    })
  })
})

describe('dismissSuggestion', () => {
  it('does not throw when the same pair is dismissed twice', async () => {
    await withFreshDatabase(async (database) => {
      await database.dismissSuggestion({
        actorId: ACTOR1_ID,
        targetActorId: ACTOR_C_ID
      })
      await expect(
        database.dismissSuggestion({
          actorId: ACTOR1_ID,
          targetActorId: ACTOR_C_ID
        })
      ).resolves.toBeUndefined()
    })
  })
})
