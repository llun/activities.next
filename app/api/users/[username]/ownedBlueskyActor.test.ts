import { NextRequest } from 'next/server'

import { GET as getFollowers } from '@/app/api/users/[username]/followers/route'
import { POST as postInbox } from '@/app/api/users/[username]/inbox/route'
import { GET as getOutbox } from '@/app/api/users/[username]/outbox/route'
import { GET as getActor } from '@/app/api/users/[username]/route'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { storeOwnedBlueskyActor } from '@/lib/stub/blueskyPost'
import { TEST_DOMAIN } from '@/lib/stub/const'
import { seedDatabase } from '@/lib/stub/database'
import { seedActor1 } from '@/lib/stub/seed/actor1'

let mockDatabase: Database | null = null
vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

vi.mock('@/lib/config', async () => {
  const { TEST_DOMAIN } =
    await vi.importActual<typeof import('@/lib/stub/const')>('@/lib/stub/const')
  return {
    getConfig: () => ({
      host: TEST_DOMAIN,
      // bsky.app is trusted only so the request can ask on the one host where
      // the Bluesky row's domain would match.
      trustedHosts: ['llun.test', 'bsky.app'],
      secretPhase: 'secret phases'
    }),
    getBaseURL: () => `https://${TEST_DOMAIN}`
  }
})

// The inbox's sender check is not under test: let every delivery through so
// the local-user guard behind it decides.
vi.mock('@/lib/services/guards/ActivityPubVerifyGuard', () => ({
  ActivityPubVerifySenderGuard:
    (handle: (req: NextRequest, context: unknown) => Promise<Response>) =>
    (req: NextRequest, context: object) =>
      handle(req, {
        ...context,
        forwarded: false,
        activityBody: {},
        senderActorId: 'https://remote.test/users/sender'
      })
}))

// A hosted Bluesky identity's actor row carries its owner's accountId. It has
// no ActivityPub surface here: the actor document, inbox, outbox and
// followers collection answer 404 on every served host.
describe('/api/users/:username for an account-owned Bluesky actor', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb
  let username: string

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    await seedDatabase(database)
    mockDatabase = database
    const owner = await database.getActorFromEmail({ email: seedActor1.email })
    username = (
      await storeOwnedBlueskyActor(database, db, {
        key: 'usersowned',
        accountId: owner!.account!.id
      })
    ).username
  })

  afterAll(async () => {
    mockDatabase = null
    await database.destroy()
  })

  const params = () => ({ params: Promise.resolve({ username }) })
  const request = (host: string, path: string, method = 'GET') =>
    new NextRequest(`https://${host}/api/users/${username}${path}`, {
      method,
      headers: {
        host,
        accept: 'application/activity+json',
        'content-type': 'application/activity+json'
      },
      ...(method === 'POST' ? { body: '{}' } : {})
    })

  it.each([TEST_DOMAIN, 'llun.test', 'bsky.app'])(
    'answers 404 on %s',
    async (host) => {
      const responses = await Promise.all([
        getActor(request(host, ''), params()),
        getOutbox(request(host, '/outbox'), params()),
        getFollowers(request(host, '/followers'), params()),
        postInbox(request(host, '/inbox', 'POST'), params())
      ])
      expect(responses.map((response) => response.status)).toEqual([
        404, 404, 404, 404
      ])
    }
  )
})
