import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'

import { resolvePdsOAuthClient } from './clientMetadata'
import {
  listHostedOAuthApps,
  resetHostedOAuthAppsForTests,
  signOutHostedOAuthApp
} from './hostedApps'

vi.mock('./clientMetadata', () => ({ resolvePdsOAuthClient: vi.fn() }))

const CLIENT_A = 'https://a.example/client-metadata.json'
const CLIENT_B = 'https://b.example/client-metadata.json'

describe('hosted OAuth apps', () => {
  const testDb = createTestDatabase()
  const { database } = testDb

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(() => {
    resetHostedOAuthAppsForTests()
    vi.mocked(resolvePdsOAuthClient).mockReset()
    vi.mocked(resolvePdsOAuthClient).mockImplementation((async (
      clientId: string
    ) => {
      if (clientId === CLIENT_B) throw new Error('unreachable')
      return { clientId, metadata: { client_name: ' App A ' } }
    }) as never)
  })

  const seed = async (
    username: string,
    withRepo = true,
    status: 'active' | 'deleted' = 'active'
  ) => {
    await database.createAccount({
      email: `${username}@${TEST_DOMAIN}`,
      username,
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: `priv-${username}`,
      publicKey: `pub-${username}`
    })
    const actor = await database.getActorFromUsername({
      username,
      domain: TEST_DOMAIN
    })
    if (!actor) throw new Error('missing actor')
    const did = `did:web:${username}.pds.${TEST_DOMAIN}`
    if (withRepo) {
      await database.createPdsRepo({
        did,
        actorId: actor.id,
        domain: TEST_DOMAIN,
        signingKey: `v1:key-${username}`,
        signingKeyDid: `did:key:zQ3sh${username}`,
        status
      })
    }
    return { actor, did }
  }

  const authorize = (did: string, clientId: string) =>
    database.upsertPdsOAuthAuthorizedClient({
      did,
      clientId,
      scope: 'atproto'
    })
  const pause = () => new Promise((resolve) => setTimeout(resolve, 20))

  it('names apps from metadata, falls back to the host, newest first', async () => {
    const { actor, did } = await seed('apps-list')
    await authorize(did, CLIENT_A)
    await pause()
    await authorize(did, CLIENT_B)

    const { apps } = await listHostedOAuthApps({ database, actor })
    expect(apps.map((app) => app.clientId)).toEqual([CLIENT_B, CLIENT_A])
    expect(apps[0]).toMatchObject({ name: 'b.example', host: 'b.example' })
    expect(apps[1]).toMatchObject({ name: 'App A', host: 'a.example' })
    expect(apps[1].allowedAt).toEqual(expect.any(Number))
  })

  it('signs out only that client for the actor’s own DID', async () => {
    const mine = await seed('apps-mine')
    const other = await seed('apps-other')
    await authorize(mine.did, CLIENT_A)
    await authorize(mine.did, CLIENT_B)
    await authorize(other.did, CLIENT_A)

    await signOutHostedOAuthApp({
      database,
      actor: mine.actor,
      clientId: CLIENT_A
    })
    const { apps } = await listHostedOAuthApps({ database, actor: mine.actor })
    expect(apps.map((app) => app.clientId)).toEqual([CLIENT_B])
    const theirs = await listHostedOAuthApps({ database, actor: other.actor })
    expect(theirs.apps.map((app) => app.clientId)).toEqual([CLIENT_A])
  })

  it('answers an empty list for an actor without a repo', async () => {
    const { actor } = await seed('apps-norepo', false)
    await expect(listHostedOAuthApps({ database, actor })).resolves.toEqual({
      apps: []
    })
    await expect(
      signOutHostedOAuthApp({ database, actor, clientId: CLIENT_A })
    ).resolves.toEqual({})
  })

  it('does not fetch a client again soon after its metadata failed', async () => {
    const { actor, did } = await seed('apps-retry')
    await authorize(did, CLIENT_B)
    await listHostedOAuthApps({ database, actor })
    await listHostedOAuthApps({ database, actor })
    expect(resolvePdsOAuthClient).toHaveBeenCalledTimes(1)
  })

  it('names only the newest 50 apps and shows the address for the rest', async () => {
    const { actor, did } = await seed('apps-many')
    for (let index = 0; index < 52; index++) {
      await authorize(did, `https://a${index}.example/client-metadata.json`)
    }
    const { apps } = await listHostedOAuthApps({ database, actor })
    expect(apps).toHaveLength(52)
    expect(resolvePdsOAuthClient).toHaveBeenCalledTimes(50)
    expect(apps.filter((app) => app.name === 'App A')).toHaveLength(50)
  })

  it('fetches a failed client again once five minutes have passed', async () => {
    const { actor, did } = await seed('apps-retry-later')
    await authorize(did, CLIENT_B)
    const start = Date.now()
    const now = vi.spyOn(Date, 'now').mockReturnValue(start)
    try {
      await listHostedOAuthApps({ database, actor })
      now.mockReturnValue(start + 5 * 60_000 + 1)
      await listHostedOAuthApps({ database, actor })
    } finally {
      now.mockRestore()
    }
    expect(resolvePdsOAuthClient).toHaveBeenCalledTimes(2)
  })

  it('lists nothing and signs nothing out for a deleted hosted account', async () => {
    const { actor, did } = await seed('apps-deleted', true, 'deleted')
    await authorize(did, CLIENT_A)
    await expect(listHostedOAuthApps({ database, actor })).resolves.toEqual({
      apps: []
    })
    await signOutHostedOAuthApp({ database, actor, clientId: CLIENT_A })
    await expect(
      database.getPdsOAuthAuthorizedClient({ did, clientId: CLIENT_A })
    ).resolves.not.toBeNull()
  })

  it('shows a client name with direction-changing characters safely', async () => {
    vi.mocked(resolvePdsOAuthClient).mockResolvedValue({
      clientId: CLIENT_A,
      metadata: { client_name: 'App\u202e A' }
    } as never)
    const { actor, did } = await seed('apps-bidi')
    await authorize(did, CLIENT_A)
    const { apps } = await listHostedOAuthApps({ database, actor })
    expect(apps[0].name).toBe('App A')
  })
})
