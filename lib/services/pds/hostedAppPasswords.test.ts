import crypto from 'node:crypto'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'

import { verifyAppPassword } from './appPasswords'
import {
  createHostedAppPassword,
  listHostedAppPasswords,
  revokeHostedAppPassword
} from './hostedAppPasswords'
import { createPdsSession } from './sessions'

vi.mock('@/lib/services/auth/passwordHash', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/services/auth/passwordHash')>()
  const bcrypt = (await import('bcrypt')).default
  return {
    ...actual,
    hashPassword: (password: string) => bcrypt.hash(password, 4)
  }
})

const PDS_HOSTNAME = `pds.${TEST_DOMAIN}`

const setPds = (clientSignIn: boolean) => {
  process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
    [TEST_DOMAIN]: { enabled: true, hostname: PDS_HOSTNAME, clientSignIn }
  })
}

describe('hosted app passwords', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  const saved = {
    pds: process.env.ACTIVITIES_BLUESKY_PDS,
    keys: process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS
  }

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS = JSON.stringify([
      { kid: 'k1', secret: crypto.randomBytes(32).toString('base64') }
    ])
    // A served domain whose hosting policy lets every member host.
    await database.createServedDomain({
      domain: TEST_DOMAIN,
      status: 'on',
      blueskyHostingPolicy: 'everyone'
    })
  })

  beforeEach(() => setPds(true))

  afterAll(async () => {
    for (const [name, value] of [
      ['ACTIVITIES_BLUESKY_PDS', saved.pds],
      ['ACTIVITIES_BLUESKY_PDS_SESSION_KEYS', saved.keys]
    ] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await testDb.destroy()
  })

  const hostedActor = async (username: string, withRepo = true) => {
    await database.createAccount({
      email: `${username}@${TEST_DOMAIN}`,
      username,
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: `priv-${username}`,
      publicKey: `pub-${username}`
    })
    const actor = (await database.getActorFromUsername({
      username,
      domain: TEST_DOMAIN
    }))!
    const did = `did:plc:${username}`
    if (withRepo) {
      await database.createPdsRepo({
        did,
        actorId: actor.id,
        domain: TEST_DOMAIN,
        handle: `${username}.${PDS_HOSTNAME}`,
        signingKey: `v1:key-${username}`,
        signingKeyDid: `did:key:zQ3sh${username}`,
        status: 'active'
      })
    }
    return { actor, did }
  }

  it('creates one for the profile’s own account, with what the app asks for', async () => {
    const { actor, did } = await hostedActor('hap-create')
    const created = await createHostedAppPassword({
      database,
      actor,
      name: 'Phone',
      privileged: true
    })
    expect(created).toMatchObject({
      name: 'Phone',
      privileged: true,
      pdsUrl: `https://${PDS_HOSTNAME}`,
      handle: `hap-create.${PDS_HOSTNAME}`,
      password: expect.stringMatching(/^[a-z2-7]{4}(-[a-z2-7]{4}){3}$/)
    })
    expect(
      await verifyAppPassword({ database, did, password: created.password })
    ).not.toBeNull()
    await expect(listHostedAppPasswords({ database, actor })).resolves.toEqual({
      appPasswords: [
        {
          name: 'Phone',
          privileged: true,
          createdAt: created.createdAt,
          lastUsedAt: null
        }
      ]
    })
  })

  it('refuses while the domain’s switch is off, the row winning over the environment', async () => {
    const { actor } = await hostedActor('hap-switch')
    const create = () =>
      createHostedAppPassword({
        database,
        actor,
        name: 'Phone',
        privileged: false
      })

    setPds(false)
    await expect(create()).rejects.toMatchObject({
      code: 'ClientSignInOff',
      statusCode: 403
    })

    await database.updateServedDomain({
      domain: TEST_DOMAIN,
      blueskyClientSignIn: true
    })
    try {
      await expect(create()).resolves.toMatchObject({ name: 'Phone' })
      setPds(true)
      await database.updateServedDomain({
        domain: TEST_DOMAIN,
        blueskyClientSignIn: false
      })
      await expect(create()).rejects.toMatchObject({ code: 'ClientSignInOff' })
    } finally {
      await database.updateServedDomain({
        domain: TEST_DOMAIN,
        blueskyClientSignIn: null
      })
    }
  })

  it('refuses a profile the hosting policy no longer allows', async () => {
    const { actor } = await hostedActor('hap-policy')
    await database.updateServedDomain({
      domain: TEST_DOMAIN,
      blueskyHostingPolicy: 'nobody'
    })
    try {
      await expect(
        createHostedAppPassword({
          database,
          actor,
          name: 'Phone',
          privileged: false
        })
      ).rejects.toMatchObject({ code: 'PdsNotAllowed', statusCode: 403 })
    } finally {
      await database.updateServedDomain({
        domain: TEST_DOMAIN,
        blueskyHostingPolicy: 'everyone'
      })
    }
  })

  it('refuses a profile renamed off the repo’s domain', async () => {
    const { actor } = await hostedActor('hap-renamed')
    const moved = { ...actor, domain: 'elsewhere.test' }
    await expect(
      createHostedAppPassword({
        database,
        actor: moved,
        name: 'Phone',
        privileged: false
      })
    ).rejects.toMatchObject({ code: 'PdsNotAllowed', statusCode: 403 })
  })

  it('refuses a profile without an account, or with one turned off', async () => {
    const { actor: none } = await hostedActor('hap-none', false)
    await expect(
      createHostedAppPassword({
        database,
        actor: none,
        name: 'Phone',
        privileged: false
      })
    ).rejects.toMatchObject({ code: 'HostedAccountNotFound' })
    await expect(
      listHostedAppPasswords({ database, actor: none })
    ).resolves.toEqual({ appPasswords: [] })

    const { actor, did } = await hostedActor('hap-off')
    await database.updatePdsRepoStatus({ did, status: 'deactivated' })
    await expect(
      createHostedAppPassword({
        database,
        actor,
        name: 'Phone',
        privileged: false
      })
    ).rejects.toMatchObject({ code: 'HostedAccountInactive', statusCode: 409 })
  })

  it('revokes by name and signs out the apps it signed in', async () => {
    const { actor, did } = await hostedActor('hap-revoke')
    const { password } = await createHostedAppPassword({
      database,
      actor,
      name: 'Phone',
      privileged: false
    })
    const appPassword = (await verifyAppPassword({ database, did, password }))!
    const { sid } = await createPdsSession({
      database,
      domain: TEST_DOMAIN,
      appPassword
    })

    await expect(
      revokeHostedAppPassword({ database, actor, name: 'Phone' })
    ).resolves.toEqual({ appPasswords: [] })
    expect(await database.getPdsSession({ id: sid })).toBeNull()
  })
})
