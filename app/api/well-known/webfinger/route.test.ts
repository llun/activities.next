import { NextRequest } from 'next/server'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { Database } from '@/lib/database/types'
import {
  resetServedDomainsForTests,
  setServedDomainsForTests
} from '@/lib/services/domains/servedDomainSnapshot'
import { storeOwnedBlueskyActor } from '@/lib/stub/blueskyPost'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { getPersonFromActor } from '@/lib/utils/getPersonFromActor'

import { GET } from './route'

type MockDatabase = Pick<
  Database,
  'getActorFromId' | 'getActorFromUsername' | 'getPaidDomainNames'
>

let mockDatabase: MockDatabase | null = null

vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

describe('GET /api/well-known/webfinger', () => {
  const database: jest.Mocked<MockDatabase> = {
    getActorFromId: vi.fn(),
    getActorFromUsername: vi.fn(),
    getPaidDomainNames: vi.fn()
  }

  beforeEach(() => {
    vi.clearAllMocks()
    database.getActorFromId.mockResolvedValue(null)
    database.getPaidDomainNames.mockResolvedValue([])
    mockDatabase = database
  })

  it('returns WebFinger JRD for a local actor', async () => {
    database.getActorFromUsername.mockResolvedValue({
      id: 'https://example.com/users/test',
      username: 'test',
      domain: 'example.com',
      privateKey: 'key'
    } as never)

    const response = await GET(
      new NextRequest(
        'https://example.com/.well-known/webfinger?resource=acct:test@example.com'
      ),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toStartWith(
      'application/jrd+json'
    )

    const data = await response.json()
    expect(data).toMatchObject({
      subject: 'acct:test@example.com',
      aliases: ['https://example.com/@test', 'https://example.com/users/test']
    })
    expect(data.links).toContainEqual(
      expect.objectContaining({
        rel: 'http://ostatus.org/schema/1.0/subscribe',
        template: 'https://test.llun.dev/authorize_interaction?uri={uri}'
      })
    )
  })

  it('returns the current handle for a renamed actor queried by its old handle', async () => {
    const actorId = 'https://old.example/users/alice'
    database.getActorFromUsername.mockResolvedValue({
      id: actorId,
      username: 'bob',
      domain: 'new.example',
      privateKey: 'key'
    } as never)

    const response = await GET(
      new NextRequest(
        'https://old.example/.well-known/webfinger?resource=acct%3Aalice%40old.example'
      ),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(200)
    const data = await response.json()
    expect(data).toMatchObject({
      subject: 'acct:bob@new.example',
      aliases: expect.arrayContaining([
        'https://old.example/@alice',
        'https://old.example/users/alice'
      ])
    })
    expect(data.links).toContainEqual(
      expect.objectContaining({
        rel: 'self',
        type: 'application/activity+json',
        href: actorId
      })
    )
    expect(data.links).toContainEqual(
      expect.objectContaining({
        rel: 'self',
        type: 'application/ld+json; profile="https://www.w3.org/ns/activitystreams"',
        href: actorId
      })
    )
    expect(database.getActorFromUsername).toHaveBeenCalledWith({
      username: 'alice',
      domain: 'old.example'
    })
  })

  it('returns WebFinger JRD for the headless instance actor without a profile page link', async () => {
    database.getActorFromUsername.mockResolvedValue({
      id: 'https://example.com/users/__instance__',
      type: 'Service',
      username: '__instance__',
      domain: 'example.com',
      privateKey: 'key'
    } as never)

    const response = await GET(
      new NextRequest(
        'https://example.com/.well-known/webfinger?resource=acct:__instance__@example.com'
      ),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(200)
    const data = await response.json()
    expect(data).toMatchObject({
      subject: 'acct:__instance__@example.com',
      aliases: ['https://example.com/users/__instance__']
    })
    expect(data.links).not.toContainEqual(
      expect.objectContaining({
        rel: 'http://webfinger.net/rel/profile-page'
      })
    )
  })

  it('answers for a paid domain’s own signer without naming the primary', async () => {
    const testDb = createTestDatabase()
    await testDb.prepare()
    await testDb.database.migrate()
    setServedDomainsForTests(['paid.example'])
    try {
      await testDb.database.createServedDomain({
        domain: 'paid.example',
        signupPlan: 'shared'
      })
      const signer = await testDb.database.getFederationSigningActor({
        domain: 'paid.example'
      })
      mockDatabase = testDb.database
      const response = await GET(
        new NextRequest(
          `https://paid.example/.well-known/webfinger?resource=acct:${signer!.username}@paid.example`,
          { headers: { host: 'paid.example' } }
        ),
        { params: Promise.resolve({}) }
      )

      expect(response.status).toBe(200)
      const data = await response.json()
      expect(data.subject).toBe(`acct:${signer!.username}@paid.example`)
      expect(data.links).toContainEqual(
        expect.objectContaining({ rel: 'self', href: signer!.id })
      )
      expect(data.links).toContainEqual({
        rel: 'http://ostatus.org/schema/1.0/subscribe',
        template: 'https://paid.example/authorize_interaction?uri={uri}'
      })
      expect(JSON.stringify(data)).not.toContain('llun.test')
      expect(JSON.stringify(data)).not.toContain('test.llun.dev')

      const person = getPersonFromActor(signer!)
      expect(person).toMatchObject({
        id: signer!.id,
        type: 'Service',
        publicKey: { id: `${signer!.id}#main-key`, owner: signer!.id }
      })
      expect(JSON.stringify(person)).not.toContain('llun.test')
    } finally {
      resetServedDomainsForTests()
      await testDb.database.destroy()
    }
  })

  it('does not answer for a profile across a paid domain', async () => {
    const testDb = createTestDatabase()
    await testDb.prepare()
    await testDb.database.migrate()
    setServedDomainsForTests(['paid.example', 'free.example'])
    try {
      for (const domain of ['paid.example', 'free.example', 'llun.test']) {
        const id = `https://${domain}/users/member`
        await testDb.database.createAccount({
          email: `member@${domain}`,
          username: 'member',
          domain,
          passwordHash: 'hash',
          privateKey: 'private',
          publicKey: 'public'
        })
        expect(await testDb.database.getActorFromId({ id })).not.toBeNull()
      }
      mockDatabase = testDb.database
      const ask = async (host: string, resource: string) => {
        const response = await GET(
          new NextRequest(
            `https://${host}/.well-known/webfinger?resource=${encodeURIComponent(resource)}`,
            { headers: { host } }
          ),
          { params: Promise.resolve({}) }
        )
        return response.status
      }

      // Without a paid domain every served domain answers for the others.
      expect(await ask('llun.test', 'acct:member@paid.example')).toBe(200)
      await testDb.database.createServedDomain({
        domain: 'paid.example',
        signupPlan: 'shared'
      })

      expect(await ask('paid.example', 'acct:member@paid.example')).toBe(200)
      expect(await ask('paid.example', 'acct:member@llun.test')).toBe(404)
      expect(
        await ask('paid.example', 'https://free.example/users/member')
      ).toBe(404)
      expect(await ask('llun.test', 'acct:member@paid.example')).toBe(404)
      expect(await ask('llun.test', 'acct:member@free.example')).toBe(200)
    } finally {
      resetServedDomainsForTests()
      await testDb.database.destroy()
    }
  })

  it('returns 404 when the resource is missing', async () => {
    const response = await GET(
      new NextRequest('https://example.com/.well-known/webfinger'),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(404)
    expect(database.getActorFromUsername).not.toHaveBeenCalled()
  })

  it('returns 404 for cached remote actors', async () => {
    database.getActorFromUsername.mockResolvedValue({
      id: 'https://remote.example/users/test',
      username: 'test',
      domain: 'remote.example',
      privateKey: null
    } as never)

    const response = await GET(
      new NextRequest(
        'https://example.com/.well-known/webfinger?resource=acct:test@remote.example'
      ),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(404)
  })

  it('returns WebFinger JRD when queried with an actor URL resource', async () => {
    database.getActorFromUsername.mockResolvedValue({
      id: 'https://example.com/users/test',
      username: 'test',
      domain: 'example.com',
      privateKey: 'key'
    } as never)

    const response = await GET(
      new NextRequest(
        'https://example.com/.well-known/webfinger?resource=https%3A%2F%2Fexample.com%2Fusers%2Ftest'
      ),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(200)
    expect(database.getActorFromUsername).toHaveBeenCalledWith({
      username: 'test',
      domain: 'example.com'
    })
    expect(database.getActorFromId).toHaveBeenCalledWith({
      id: 'https://example.com/users/test'
    })
    const data = await response.json()
    expect(data).toMatchObject({
      subject: 'acct:test@example.com',
      aliases: ['https://example.com/@test', 'https://example.com/users/test']
    })
  })

  it('resolves an actor URL by its exact immutable id before parsing a handle', async () => {
    const actorId = 'https://old.example/users/alice'
    database.getActorFromId.mockResolvedValue({
      id: actorId,
      username: 'bob',
      domain: 'new.example',
      privateKey: 'key'
    } as never)
    database.getActorFromUsername.mockResolvedValue({
      id: 'https://wrong.example/users/alice',
      username: 'alice',
      domain: 'old.example',
      privateKey: 'wrong-key'
    } as never)

    const response = await GET(
      new NextRequest(
        'https://old.example/.well-known/webfinger?resource=https%3A%2F%2Fold.example%2Fusers%2Falice'
      ),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(200)
    const data = await response.json()
    expect(data.subject).toBe('acct:bob@new.example')
    expect(data.links).toContainEqual(
      expect.objectContaining({
        rel: 'self',
        type: 'application/activity+json',
        href: actorId
      })
    )
    expect(database.getActorFromId).toHaveBeenCalledWith({ id: actorId })
    expect(database.getActorFromUsername).not.toHaveBeenCalled()
  })

  // The blocker case, against a real database: a backfill-skipped case twin
  // sitting in `actors` must never answer the renamed actor's old handle —
  // WebFinger is how a peer re-confirm's a renamed actor's identity, so
  // `acct:<old>@d` must name the renamed actor (its immutable id in `self`),
  // never the twin (which would 404 here: the twin holds no private key).
  it('answers a renamed actor whose old handle has a legacy case twin, never the twin', async () => {
    const testDb = createTestDatabase()
    await testDb.prepare()
    const { database: realDatabase, db } = testDb
    await realDatabase.migrate()
    try {
      const accountId = await realDatabase.createAccount({
        email: `webfinger-twin-${crypto.randomUUID()}@${TEST_DOMAIN}`,
        username: 'twinned',
        domain: TEST_DOMAIN,
        passwordHash: TEST_PASSWORD_HASH,
        privateKey: 'private-key',
        publicKey: 'public-key'
      })
      const [actor] = await realDatabase.getActorsForAccount({ accountId })
      const now = new Date('2026-10-25T00:00:00.000Z')

      // The twin: a live actors row the backfill skipped, differing from
      // the winner only by case, with no account behind it.
      const twinActorId = `https://${TEST_DOMAIN}/users/Twinned`
      await db
        .insertInto('actors')
        .values({
          id: twinActorId,
          username: 'Twinned',
          domain: TEST_DOMAIN,
          accountId: null,
          publicKey: 'public-key',
          settings: JSON.stringify({
            followersUrl: `${twinActorId}/followers`,
            inboxUrl: `${twinActorId}/inbox`,
            sharedInboxUrl: `https://${TEST_DOMAIN}/inbox`
          }),
          createdAt: now,
          updatedAt: now
        })
        .execute()
      // The ledger state a pre-fix rename of the winner would leave: the
      // actor holds a new handle, its old one is retired in the ledger.
      await db
        .updateTable('actors')
        .set({ username: 'movedon' })
        .where('id', '=', actor.id)
        .execute()
      await db
        .updateTable('actor_handles')
        .set({ replacedAt: now })
        .where('actorId', '=', actor.id)
        .where('replacedAt', 'is', null)
        .execute()
      await db
        .insertInto('actor_handles')
        .values({
          id: 'webfinger-twin-current',
          actorId: actor.id,
          username: 'movedon',
          domain: TEST_DOMAIN,
          createdAt: now,
          replacedAt: null
        })
        .execute()

      mockDatabase = realDatabase
      const response = await GET(
        new NextRequest(
          `https://${TEST_DOMAIN}/.well-known/webfinger?resource=acct:twinned@${TEST_DOMAIN}`
        ),
        { params: Promise.resolve({}) }
      )

      expect(response.status).toBe(200)
      const data = await response.json()
      expect(data.subject).toBe(`acct:movedon@${TEST_DOMAIN}`)
      expect(data.aliases).toContain(`acct:twinned@${TEST_DOMAIN}`)
      expect(data.links).toContainEqual(
        expect.objectContaining({
          rel: 'self',
          type: 'application/activity+json',
          href: actor.id
        })
      )
    } finally {
      await realDatabase.destroy()
    }
  })

  // A hosted Bluesky identity's row carries its owner's accountId, but it is a
  // Bluesky actor with no ActivityPub identity here, under any handle or id.
  it('answers 404 for an account-owned Bluesky actor', async () => {
    const testDb = createTestDatabase()
    await testDb.prepare()
    const { database: realDatabase, db } = testDb
    await realDatabase.migrate()
    try {
      const accountId = await realDatabase.createAccount({
        email: `webfinger-owned-${crypto.randomUUID()}@${TEST_DOMAIN}`,
        username: 'webfingerowner',
        domain: TEST_DOMAIN,
        passwordHash: TEST_PASSWORD_HASH,
        privateKey: 'private-key',
        publicKey: 'public-key'
      })
      const owned = await storeOwnedBlueskyActor(realDatabase, db, {
        key: 'webfingerowned',
        accountId
      })
      mockDatabase = realDatabase

      for (const resource of [
        `acct:${owned.username}@bsky.app`,
        `acct:${owned.username}@${TEST_DOMAIN}`,
        owned.actorId
      ]) {
        const response = await GET(
          new NextRequest(
            `https://${TEST_DOMAIN}/.well-known/webfinger?resource=${encodeURIComponent(resource)}`
          ),
          { params: Promise.resolve({}) }
        )
        expect(response.status).toBe(404)
      }
    } finally {
      await realDatabase.destroy()
    }
  })
})
