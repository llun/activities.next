import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { Database } from '@/lib/database/types'
import { isEmailAllowedForAccount } from '@/lib/services/domains/signUpDomain'
import { storeOwnedBlueskyActor } from '@/lib/stub/blueskyPost'
import { Actor } from '@/lib/types/domain/actor'

import { resolveConsentReferenceId } from './consentReferenceId'

vi.mock('@/lib/services/domains/signUpDomain', () => ({
  isEmailAllowedForAccount: vi.fn().mockResolvedValue(true)
}))

const ACCOUNT_ID = 'account-1'
const FIRST_ACTOR = 'https://llun.test/users/first'
const SECOND_ACTOR = 'https://llun.test/users/second'

const actor = (
  id: string,
  deletionStatus?: Actor['deletionStatus'],
  suspendedAt?: number | null
): Actor =>
  ({
    id,
    deletionStatus: deletionStatus ?? null,
    suspendedAt: suspendedAt ?? null
  }) as Actor

const databaseWith = ({
  defaultActorId = null,
  actors = [actor(FIRST_ACTOR), actor(SECOND_ACTOR)]
}: {
  defaultActorId?: string | null
  actors?: Actor[]
} = {}) =>
  ({
    getAccountFromId: vi
      .fn()
      .mockResolvedValue({ id: ACCOUNT_ID, defaultActorId }),
    getActorsForAccount: vi.fn().mockResolvedValue(actors)
  }) as unknown as Database

describe('resolveConsentReferenceId', () => {
  it('returns the session actor when the session already selected a usable one', async () => {
    const database = databaseWith()
    const referenceId = await resolveConsentReferenceId({
      database,
      session: { userId: ACCOUNT_ID, actorId: SECOND_ACTOR }
    })

    expect(referenceId).toEqual(SECOND_ACTOR)
  })

  it('gives an account that has not paid for its plan no grant', async () => {
    const database = databaseWith()
    vi.mocked(database.getAccountFromId).mockResolvedValue({
      id: ACCOUNT_ID,
      approvedAt: null
    } as never)
    await expect(
      resolveConsentReferenceId({
        database,
        session: { userId: ACCOUNT_ID, actorId: SECOND_ACTOR }
      })
    ).rejects.toMatchObject({ status: 'FORBIDDEN' })
  })

  it('gives an account whose address is no longer allowed no grant', async () => {
    const database = databaseWith()
    vi.mocked(isEmailAllowedForAccount).mockResolvedValueOnce(false)
    await expect(
      resolveConsentReferenceId({
        database,
        session: { userId: ACCOUNT_ID, actorId: SECOND_ACTOR }
      })
    ).rejects.toMatchObject({ status: 'FORBIDDEN' })
  })

  it('falls back to a usable actor when the session actor is suspended', async () => {
    // A session minted before the moderation action still names the suspended
    // actor. Binding the grant to it would hand out a token every guarded route
    // refuses, while another actor on the account could still act.
    const referenceId = await resolveConsentReferenceId({
      database: databaseWith({
        defaultActorId: FIRST_ACTOR,
        actors: [actor(FIRST_ACTOR, null, 1), actor(SECOND_ACTOR)]
      }),
      session: { userId: ACCOUNT_ID, actorId: FIRST_ACTOR }
    })

    expect(referenceId).toEqual(SECOND_ACTOR)
  })

  it('falls back to the account default actor when the session has none', async () => {
    const referenceId = await resolveConsentReferenceId({
      database: databaseWith({ defaultActorId: SECOND_ACTOR }),
      session: { userId: ACCOUNT_ID, actorId: null }
    })

    expect(referenceId).toEqual(SECOND_ACTOR)
  })

  it('falls back to the first live actor when the account never set a default', async () => {
    const referenceId = await resolveConsentReferenceId({
      database: databaseWith({ defaultActorId: null }),
      session: { userId: ACCOUNT_ID, actorId: null }
    })

    expect(referenceId).toEqual(FIRST_ACTOR)
  })

  it('returns undefined when the account owns no usable actor', async () => {
    const referenceId = await resolveConsentReferenceId({
      database: databaseWith({ actors: [actor(FIRST_ACTOR, 'scheduled')] }),
      session: { userId: ACCOUNT_ID }
    })

    expect(referenceId).toBeUndefined()
  })

  it('returns the session actor without a database or a session user', async () => {
    expect(
      await resolveConsentReferenceId({
        database: null,
        session: { userId: ACCOUNT_ID, actorId: SECOND_ACTOR }
      })
    ).toEqual(SECOND_ACTOR)
    expect(
      await resolveConsentReferenceId({
        database: databaseWith(),
        session: null
      })
    ).toBeUndefined()
  })

  it('returns undefined instead of throwing when the lookup fails', async () => {
    const database = {
      getAccountFromId: vi
        .fn()
        .mockRejectedValue(new Error('database is down')),
      getActorsForAccount: vi.fn().mockResolvedValue([])
    } as unknown as Database

    expect(
      await resolveConsentReferenceId({
        database,
        session: { userId: ACCOUNT_ID }
      })
    ).toBeUndefined()
  })

  it('keeps the session actor when the lookup fails', async () => {
    // The lookup failed, not the session. Returning undefined would mint the
    // grant for no actor, and OAuthGuard would then act as the account's
    // default actor — a different identity than the one consented for.
    const database = {
      getAccountFromId: vi
        .fn()
        .mockRejectedValue(new Error('database is down')),
      getActorsForAccount: vi.fn().mockResolvedValue([])
    } as unknown as Database

    expect(
      await resolveConsentReferenceId({
        database,
        session: { userId: ACCOUNT_ID, actorId: SECOND_ACTOR }
      })
    ).toEqual(SECOND_ACTOR)
  })
})

describe('resolveConsentReferenceId fallbacks with a Bluesky session actor', () => {
  const BLUESKY_ACTOR =
    'https://bsky.app/profile/did:plc:fallbackfallbackfallback'

  it.each([
    { name: 'without a database', database: null, userId: ACCOUNT_ID },
    { name: 'without an account', database: databaseWith(), userId: null },
    {
      name: 'when the actor lookup fails',
      database: {
        getAccountFromId: vi.fn().mockRejectedValue(new Error('down')),
        getActorsForAccount: vi.fn().mockRejectedValue(new Error('down'))
      } as unknown as Database,
      userId: ACCOUNT_ID
    }
  ])('never returns it $name', async ({ database, userId }) => {
    expect(
      await resolveConsentReferenceId({
        database,
        session: { userId, actorId: BLUESKY_ACTOR }
      })
    ).toBeUndefined()
    // A fediverse session actor is still kept on the same path.
    expect(
      await resolveConsentReferenceId({
        database,
        session: { userId, actorId: FIRST_ACTOR }
      })
    ).toBe(FIRST_ACTOR)
  })
})

// A hosted Bluesky identity's actor row carries its owner's accountId but is
// not an actor the account can act as, so a grant never resolves to it. A
// second login is the case that matters: consent is stored, the screen is
// skipped, and the session names no actor yet.
describe('resolveConsentReferenceId with an account-owned Bluesky actor', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb
  let accountId: string
  let ownedActorId: string

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    accountId = await database.createAccount({
      domain: 'llun.test',
      email: 'consent-owned@llun.test',
      username: 'consentowned',
      passwordHash: 'consent-password-hash',
      privateKey: 'consent-private-key',
      publicKey: 'consent-public-key'
    })
    ownedActorId = (
      await storeOwnedBlueskyActor(database, db, {
        key: 'consentowned',
        accountId
      })
    ).actorId
    // Created first, so "the first actor" would be the Bluesky row.
    await db
      .updateTable('actors')
      .set({ createdAt: new Date(Date.UTC(2020, 0, 1)) })
      .where('id', '=', ownedActorId)
      .execute()
  })

  afterAll(async () => {
    await database.destroy()
  })

  it.each([
    { name: 'a second login with no session actor', actorId: null },
    { name: 'a session that names the Bluesky row', actorId: 'owned' }
  ])('binds $name to the fediverse profile', async ({ actorId }) => {
    const referenceId = await resolveConsentReferenceId({
      database,
      session: {
        userId: accountId,
        actorId: actorId === 'owned' ? ownedActorId : null
      }
    })
    expect(referenceId).toBe('https://llun.test/users/consentowned')
  })
})
