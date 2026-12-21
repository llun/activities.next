import { Secp256k1Keypair } from '@atproto/crypto'
import type {
  SpacePermissionMatchOperation,
  SpaceTarget
} from '@atproto/oauth-scopes'
import { NextRequest } from 'next/server'
import crypto from 'node:crypto'

import { getPdsConfig, getPdsSessionKeys } from '@/lib/config/blueskyPds'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { writeStoredBlueskySession } from '@/lib/services/bluesky/client'
import {
  createAppPassword,
  verifyAppPassword
} from '@/lib/services/pds/appPasswords'
import type { PdsXrpcHandler } from '@/lib/services/pds/dispatch'
import { signOAuthAccessToken } from '@/lib/services/pds/oauth/accessToken'
import {
  TEST_DOMAIN,
  TEST_ISSUER,
  currentDpopNonce,
  generateDpopKey,
  makeDpopProof,
  setPdsOAuthEnv
} from '@/lib/services/pds/oauth/fixtures/testSupport'
import { createPdsRepo } from '@/lib/services/pds/repo'
import { createPdsSession } from '@/lib/services/pds/sessions'
import { xrpcJsonResponse } from '@/lib/services/pds/xrpc'
import { TEST_PASSWORD_HASH } from '@/lib/stub/const'

import {
  type PdsSpaceAccess,
  assertPdsSpacePermission,
  withSpaceSession
} from './auth'

const holder = vi.hoisted(() => ({ db: null as Database | null }))
vi.mock('@/lib/database', () => ({ getDatabase: () => holder.db }))
vi.mock('@/lib/services/auth/passwordHash', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/services/auth/passwordHash')>()
  const bcrypt = (await import('bcrypt')).default
  return {
    ...actual,
    hashPassword: (password: string) => bcrypt.hash(password, 4)
  }
})

const CLIENT_ID = 'https://app.example/client-metadata.json'
const AUDIENCE = `did:web:pds.${TEST_DOMAIN}`
const PATH = '/xrpc/com.atproto.space.createRecord'
const SPACE_TYPE = 'com.example.bookmarks'
const COLLECTION = 'com.example.bookmark'
const hash = (value: string) =>
  crypto.createHash('sha256').update(value).digest('base64url')

// A stand-in for a PR3 Spaces handler: the session rule, then the space:
// permission for a record write (or a read) in the account's own space.
const stubHandler =
  (
    access: PdsSpaceAccess,
    collection = COLLECTION,
    spaceType = SPACE_TYPE,
    authority?: string
  ): PdsXrpcHandler =>
  (context) =>
    withSpaceSession(context, access, async (_database, session) => {
      assertPdsSpacePermission(
        session,
        {
          spaceType,
          authority: authority ?? session.did,
          skey: 'self'
        } as SpaceTarget,
        (access === 'write'
          ? { action: 'create', collection }
          : { action: 'read_self' }) as SpacePermissionMatchOperation
      )
      return xrpcJsonResponse({ ok: true, did: session.did })
    })

describe('Spaces session rule', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  const saved = {
    pds: process.env.ACTIVITIES_BLUESKY_PDS,
    keys: process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS
  }
  let ownerDid: string
  let otherDid: string

  const createAccount = async (username: string, did: string) => {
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
    await createPdsRepo(database, {
      did,
      actorId: actor.id,
      domain: TEST_DOMAIN,
      handle: `${username}.pds.${TEST_DOMAIN}`,
      signingKey: await Secp256k1Keypair.create({ exportable: true })
    })
  }

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    holder.db = database
    ownerDid = 'did:plc:spacesowner'
    otherDid = 'did:plc:spacesother'
    setPdsOAuthEnv({ spaces: { enabled: true, allowDids: [ownerDid] } })
    await database.createServedDomain({
      domain: TEST_DOMAIN,
      status: 'on',
      blueskyHostingPolicy: 'everyone',
      blueskyClientSignIn: true
    })
    await createAccount('spacesowner', ownerDid)
    await createAccount('spacesother', otherDid)
  })

  beforeEach(() => {
    setPdsOAuthEnv({ spaces: { enabled: true, allowDids: [ownerDid] } })
  })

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

  const pdsDomain = () => getPdsConfig()![TEST_DOMAIN]

  // An OAuth session and a DPoP request with its token, as the code exchange
  // would grant `scope` to `did`.
  const oauthRequest = async (did: string, scope: string) => {
    const key = await generateDpopKey()
    const id = `req-${crypto.randomBytes(8).toString('hex')}`
    const expiresAt = Date.now() + 60_000
    await database.createPdsOAuthSession({
      id,
      did,
      domain: TEST_DOMAIN,
      clientId: CLIENT_ID,
      clientAuth: { method: 'none' },
      scope,
      dpopJkt: key.jkt,
      refreshTokenHash: hash(`${id}.refresh`),
      refreshExpiresAt: expiresAt,
      expiresAt
    })
    const token = signOAuthAccessToken({
      keys: getPdsSessionKeys()!,
      issuer: TEST_ISSUER,
      audience: AUDIENCE,
      did,
      scope,
      clientId: CLIENT_ID,
      sessionId: id,
      jkt: key.jkt
    })
    const proof = await makeDpopProof({
      key,
      method: 'POST',
      url: `${TEST_ISSUER}${PATH}`,
      nonce: currentDpopNonce(),
      accessToken: token
    })
    return new NextRequest(`${TEST_ISSUER}${PATH}`, {
      method: 'POST',
      headers: { authorization: `DPoP ${token}`, dpop: proof }
    })
  }

  const spaceScope = (did: string) =>
    `atproto space:${SPACE_TYPE}?authority=${did}&collection=${COLLECTION}`

  const call = async (
    handler: PdsXrpcHandler,
    req: NextRequest
  ): Promise<{ status: number; body: Record<string, unknown> }> => {
    const res = await handler({
      req,
      pdsDomain: pdsDomain(),
      nsid: 'com.atproto.space.createRecord',
      isHead: false
    })
    return { status: res.status, body: await res.json() }
  }

  it('runs for an allowed account’s OAuth session with the space: permission', async () => {
    for (const access of ['read', 'write'] as const) {
      const res = await call(
        stubHandler(access),
        await oauthRequest(ownerDid, spaceScope(ownerDid))
      )
      expect(res).toEqual({
        status: 200,
        body: { ok: true, did: ownerDid }
      })
    }
  })

  it('refuses an app-password session with 400 InvalidToken "Bad token scope"', async () => {
    const { password } = await createAppPassword({
      database,
      did: ownerDid,
      name: 'Phone',
      privileged: true
    })
    const appPassword = await verifyAppPassword({
      database,
      did: ownerDid,
      password
    })
    if (!appPassword) throw new Error('Missing app password')
    const tokens = await createPdsSession({
      database,
      domain: TEST_DOMAIN,
      appPassword
    })
    const res = await call(
      stubHandler('read'),
      new NextRequest(`${TEST_ISSUER}${PATH}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tokens.accessJwt}` }
      })
    )
    expect(res).toEqual({
      status: 400,
      body: { error: 'InvalidToken', message: 'Bad token scope' }
    })
  })

  it('refuses an OAuth session with transition:generic only', async () => {
    const res = await call(
      stubHandler('read'),
      await oauthRequest(ownerDid, 'atproto transition:generic')
    )
    expect(res.status).toBe(403)
    expect(res.body.error).toBe('InsufficientScope')
  })

  it('refuses another space type or collection than the one granted', async () => {
    const otherType = await call(
      stubHandler('read', COLLECTION, 'com.example.other'),
      await oauthRequest(ownerDid, spaceScope(ownerDid))
    )
    expect(otherType.status).toBe(403)
    expect(otherType.body.error).toBe('InsufficientScope')
    const otherCollection = await call(
      stubHandler('write', 'com.example.other'),
      await oauthRequest(ownerDid, spaceScope(ownerDid))
    )
    expect(otherCollection.status).toBe(403)
  })

  it('refuses a space of another authority even with a permission that covers it', async () => {
    // A wildcard grant PAR never issues, as a handler's guard against it.
    const wide = `atproto space:*?authority=*&collection=*`
    for (const authority of [otherDid, '*']) {
      const res = await call(
        stubHandler('read', COLLECTION, SPACE_TYPE, authority),
        await oauthRequest(ownerDid, wide)
      )
      expect(res).toEqual({
        status: 403,
        body: {
          error: 'InsufficientScope',
          message: 'Only your own spaces are served here'
        }
      })
    }
    const own = await call(
      stubHandler('read'),
      await oauthRequest(ownerDid, wide)
    )
    expect(own.status).toBe(200)
  })

  it('reads the authority of a space ref string', () => {
    const session = {
      kind: 'oauth' as const,
      did: ownerDid,
      permissions: undefined
    }
    expect(() =>
      assertPdsSpacePermission(
        session,
        `at:space/${otherDid}/${SPACE_TYPE}/self` as SpaceTarget,
        { action: 'read_self' }
      )
    ).toThrow('Only your own spaces are served here')
  })

  it('refuses an account the domain does not list, and everyone with an empty list', async () => {
    const res = await call(
      stubHandler('read'),
      await oauthRequest(otherDid, spaceScope(otherDid))
    )
    expect(res).toEqual({
      status: 403,
      body: {
        error: 'InsufficientScope',
        message: 'Spaces are not enabled for this account'
      }
    })
    setPdsOAuthEnv({ spaces: { enabled: true } })
    const nobody = await call(
      stubHandler('read'),
      await oauthRequest(ownerDid, spaceScope(ownerDid))
    )
    expect(nobody.status).toBe(403)
  })

  it('lets a turned-off account read its own spaces but not write them', async () => {
    await database.updatePdsRepoStatus({ did: ownerDid, status: 'deactivated' })
    try {
      const read = await call(
        stubHandler('read'),
        await oauthRequest(ownerDid, spaceScope(ownerDid))
      )
      expect(read.status).toBe(200)
      const write = await call(
        stubHandler('write'),
        await oauthRequest(ownerDid, spaceScope(ownerDid))
      )
      expect(write.status).toBe(401)
      expect(write.body.error).toBe('AccountDeactivated')
    } finally {
      await database.updatePdsRepoStatus({ did: ownerDid, status: 'active' })
    }
  })

  it('refuses writes while a move out is under way', async () => {
    await writeStoredBlueskySession(database, ownerDid, {
      type: 'move-out',
      pdsUrl: 'https://dest.pds.example',
      destDid: 'did:web:dest.pds.example',
      handle: 'owner.dest.pds.example',
      accessJwt: 'a',
      refreshJwt: 'r',
      importedRev: null,
      switchedAt: null
    })
    const write = await call(
      stubHandler('write'),
      await oauthRequest(ownerDid, spaceScope(ownerDid))
    )
    expect(write.status).toBe(409)
    expect(write.body.error).toBe('MoveOutPending')
    const read = await call(
      stubHandler('read'),
      await oauthRequest(ownerDid, spaceScope(ownerDid))
    )
    expect(read.status).toBe(200)
  })
})
