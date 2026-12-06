import { Secp256k1Keypair } from '@atproto/crypto'
import { NextRequest } from 'next/server'
import crypto from 'node:crypto'

import { getPdsConfig, getPdsSessionKeys } from '@/lib/config/blueskyPds'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { handleGetServiceAuth } from '@/lib/services/pds/accountXrpc'
import {
  createAppPassword,
  verifyAppPassword
} from '@/lib/services/pds/appPasswords'
import { createPdsRepo } from '@/lib/services/pds/repo'
import { getPdsChatService } from '@/lib/services/pds/serviceProxy'
import { handleGetSession } from '@/lib/services/pds/sessionXrpc'
import { createPdsSession } from '@/lib/services/pds/sessions'
import { handleCreateRecord } from '@/lib/services/pds/writeXrpc'
import { TEST_PASSWORD_HASH } from '@/lib/stub/const'

import { signOAuthAccessToken } from './accessToken'
import {
  TEST_DOMAIN,
  TEST_ISSUER,
  currentDpopNonce,
  generateDpopKey,
  makeDpopProof,
  setPdsOAuthEnv
} from './fixtures/testSupport'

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
const CREATE_RECORD = '/xrpc/com.atproto.repo.createRecord'
const GET_SESSION = '/xrpc/com.atproto.server.getSession'
const GET_SERVICE_AUTH = '/xrpc/com.atproto.server.getServiceAuth'
const hash = (value: string) =>
  crypto.createHash('sha256').update(value).digest('base64url')

describe('OAuth access tokens on PDS XRPC', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  const saved = {
    pds: process.env.ACTIVITIES_BLUESKY_PDS,
    keys: process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS
  }
  let did: string
  let handle: string

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    holder.db = database
    setPdsOAuthEnv()
    await database.createServedDomain({
      domain: TEST_DOMAIN,
      status: 'on',
      blueskyHostingPolicy: 'everyone',
      blueskyClientSignIn: true
    })
    await database.createAccount({
      email: `oauth@${TEST_DOMAIN}`,
      username: 'oauth',
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: 'priv-oauth',
      publicKey: 'pub-oauth'
    })
    const actor = (await database.getActorFromUsername({
      username: 'oauth',
      domain: TEST_DOMAIN
    }))!
    did = 'did:plc:oauthresource'
    handle = `oauth.pds.${TEST_DOMAIN}`
    await createPdsRepo(database, {
      did,
      actorId: actor.id,
      domain: TEST_DOMAIN,
      handle,
      signingKey: await Secp256k1Keypair.create({ exportable: true })
    })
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

  const createOAuthSession = async ({
    id,
    scope = 'atproto',
    jkt,
    expiresAt = Date.now() + 60_000
  }: {
    id: string
    scope?: string
    jkt: string
    expiresAt?: number
  }) => {
    await database.createPdsOAuthSession({
      id,
      did,
      domain: TEST_DOMAIN,
      clientId: CLIENT_ID,
      clientAuth: { method: 'none' },
      scope,
      dpopJkt: jkt,
      refreshTokenHash: hash(`${id}.refresh`),
      refreshExpiresAt: expiresAt,
      expiresAt
    })
  }

  const sign = ({
    sessionId,
    jkt,
    scope = 'atproto',
    issuer = TEST_ISSUER,
    audience = AUDIENCE
  }: {
    sessionId: string
    jkt: string
    scope?: string
    issuer?: string
    audience?: string
  }) =>
    signOAuthAccessToken({
      keys: getPdsSessionKeys()!,
      issuer,
      audience,
      did,
      scope,
      clientId: CLIENT_ID,
      sessionId,
      jkt
    })

  const dpopRequest = async ({
    path,
    query = '',
    method = 'POST',
    token,
    key,
    nonce = currentDpopNonce(),
    body
  }: {
    path: string
    query?: string
    method?: string
    token: string
    key: Awaited<ReturnType<typeof generateDpopKey>>
    nonce?: string
    body?: unknown
  }) => {
    const proof = await makeDpopProof({
      key,
      method,
      url: `${TEST_ISSUER}${path}`,
      nonce,
      accessToken: token
    })
    return new NextRequest(`${TEST_ISSUER}${path}${query}`, {
      method,
      headers: {
        'content-type': 'application/json',
        authorization: `DPoP ${token}`,
        dpop: proof
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
  }

  const createRecordBody = () => ({
    repo: did,
    collection: 'app.bsky.feed.post',
    record: {
      $type: 'app.bsky.feed.post',
      text: 'hello from oauth',
      createdAt: new Date().toISOString()
    }
  })

  it('accepts a DPoP token on a write', async () => {
    const key = await generateDpopKey()
    await createOAuthSession({
      id: 'req-write',
      jkt: key.jkt,
      scope: 'atproto transition:generic'
    })
    const token = sign({
      sessionId: 'req-write',
      jkt: key.jkt,
      scope: 'atproto transition:generic'
    })
    const res = await handleCreateRecord({
      req: await dpopRequest({
        path: CREATE_RECORD,
        token,
        key,
        body: createRecordBody()
      }),
      pdsDomain: pdsDomain(),
      nsid: 'com.atproto.repo.createRecord',
      isHead: false
    })
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({
      uri: expect.stringContaining(`at://${did}/app.bsky.feed.post/`)
    })
  })

  it('refuses an atproto-only token on a write with InsufficientScope', async () => {
    const key = await generateDpopKey()
    await createOAuthSession({ id: 'req-write-plain', jkt: key.jkt })
    const token = sign({ sessionId: 'req-write-plain', jkt: key.jkt })
    const res = await handleCreateRecord({
      req: await dpopRequest({
        path: CREATE_RECORD,
        token,
        key,
        body: createRecordBody()
      }),
      pdsDomain: pdsDomain(),
      nsid: 'com.atproto.repo.createRecord',
      isHead: false
    })
    expect(res.status).toBe(403)
    expect(res.headers.get('www-authenticate')).toBe(
      'DPoP error="insufficient_scope"'
    )
    expect(res.headers.get('dpop-nonce')).toBeTruthy()
    await expect(res.json()).resolves.toMatchObject({
      error: 'InsufficientScope'
    })
  })

  it('refuses a chat-only token on a write: transition:chat.bsky needs transition:generic', async () => {
    const key = await generateDpopKey()
    await createOAuthSession({
      id: 'req-write-chat-only',
      jkt: key.jkt,
      scope: 'atproto transition:chat.bsky'
    })
    const token = sign({
      sessionId: 'req-write-chat-only',
      jkt: key.jkt,
      scope: 'atproto transition:chat.bsky'
    })
    const res = await handleCreateRecord({
      req: await dpopRequest({
        path: CREATE_RECORD,
        token,
        key,
        body: createRecordBody()
      }),
      pdsDomain: pdsDomain(),
      nsid: 'com.atproto.repo.createRecord',
      isHead: false
    })
    expect(res.status).toBe(403)
    await expect(res.json()).resolves.toMatchObject({
      error: 'InsufficientScope'
    })
  })

  it('accepts a DPoP token on getSession and shows the email only with transition:email', async () => {
    const key = await generateDpopKey()
    await createOAuthSession({ id: 'req-session-plain', jkt: key.jkt })
    const plain = sign({ sessionId: 'req-session-plain', jkt: key.jkt })
    const plainRes = await handleGetSession({
      req: await dpopRequest({
        path: GET_SESSION,
        method: 'GET',
        token: plain,
        key
      }),
      pdsDomain: pdsDomain(),
      nsid: 'com.atproto.server.getSession',
      isHead: false
    })
    expect(plainRes.status).toBe(200)
    const plainBody = (await plainRes.json()) as Record<string, unknown>
    expect(plainBody).toMatchObject({ did, handle })
    expect(plainBody).not.toHaveProperty('email')

    await createOAuthSession({
      id: 'req-session-email',
      jkt: key.jkt,
      scope: 'atproto transition:email'
    })
    const withEmail = sign({
      sessionId: 'req-session-email',
      jkt: key.jkt,
      scope: 'atproto transition:email'
    })
    const emailRes = await handleGetSession({
      req: await dpopRequest({
        path: GET_SESSION,
        method: 'GET',
        token: withEmail,
        key
      }),
      pdsDomain: pdsDomain(),
      nsid: 'com.atproto.server.getSession',
      isHead: false
    })
    expect(emailRes.status).toBe(200)
    await expect(emailRes.json()).resolves.toMatchObject({
      email: `oauth@${TEST_DOMAIN}`
    })
  })

  it('refuses an OAuth token on the Bearer path', async () => {
    const key = await generateDpopKey()
    await createOAuthSession({ id: 'req-bearer', jkt: key.jkt })
    const token = sign({ sessionId: 'req-bearer', jkt: key.jkt })
    const res = await handleGetSession({
      req: new NextRequest(`${TEST_ISSUER}${GET_SESSION}`, {
        headers: { authorization: `Bearer ${token}` }
      }),
      pdsDomain: pdsDomain(),
      nsid: 'com.atproto.server.getSession',
      isHead: false
    })
    expect(res.status).toBe(400)
    await expect(res.json()).resolves.toMatchObject({ error: 'InvalidToken' })
  })

  it('refuses an app-password token on the DPoP path', async () => {
    const { password } = await createAppPassword({
      database,
      did,
      name: 'Phone',
      privileged: false
    })
    const appPassword = await verifyAppPassword({ database, did, password })
    if (!appPassword) throw new Error('Missing app password')
    const tokens = await createPdsSession({
      database,
      domain: TEST_DOMAIN,
      appPassword
    })
    const key = await generateDpopKey()
    const res = await handleGetSession({
      req: await dpopRequest({
        path: GET_SESSION,
        method: 'GET',
        token: tokens.accessJwt,
        key
      }),
      pdsDomain: pdsDomain(),
      nsid: 'com.atproto.server.getSession',
      isHead: false
    })
    expect(res.status).toBe(401)
    await expect(res.json()).resolves.toMatchObject({ error: 'InvalidToken' })
  })

  it('answers a stale nonce with 401, a fresh DPoP-Nonce and use_dpop_nonce', async () => {
    const key = await generateDpopKey()
    await createOAuthSession({ id: 'req-nonce', jkt: key.jkt })
    const token = sign({ sessionId: 'req-nonce', jkt: key.jkt })
    const res = await handleGetSession({
      req: await dpopRequest({
        path: GET_SESSION,
        method: 'GET',
        token,
        key,
        nonce: 'stale-nonce'
      }),
      pdsDomain: pdsDomain(),
      nsid: 'com.atproto.server.getSession',
      isHead: false
    })
    expect(res.status).toBe(401)
    expect(res.headers.get('dpop-nonce')).toBeTruthy()
    expect(res.headers.get('www-authenticate')).toContain('use_dpop_nonce')
  })

  it('refuses a deactivated account on a write', async () => {
    const key = await generateDpopKey()
    await createOAuthSession({ id: 'req-deactivated', jkt: key.jkt })
    const token = sign({ sessionId: 'req-deactivated', jkt: key.jkt })
    await database.updatePdsRepoStatus({ did, status: 'deactivated' })
    try {
      const res = await handleCreateRecord({
        req: await dpopRequest({
          path: CREATE_RECORD,
          token,
          key,
          body: createRecordBody()
        }),
        pdsDomain: pdsDomain(),
        nsid: 'com.atproto.repo.createRecord',
        isHead: false
      })
      expect(res.status).toBe(401)
      await expect(res.json()).resolves.toMatchObject({
        error: 'AccountDeactivated'
      })
    } finally {
      await database.updatePdsRepoStatus({ did, status: 'active' })
    }
  })

  it('refuses a token for another PDS hostname', async () => {
    const key = await generateDpopKey()
    await createOAuthSession({ id: 'req-other-host', jkt: key.jkt })
    const token = sign({
      sessionId: 'req-other-host',
      jkt: key.jkt,
      audience: 'did:web:pds.other.test'
    })
    const res = await handleGetSession({
      req: await dpopRequest({
        path: GET_SESSION,
        method: 'GET',
        token,
        key
      }),
      pdsDomain: pdsDomain(),
      nsid: 'com.atproto.server.getSession',
      isHead: false
    })
    expect(res.status).toBe(401)
    await expect(res.json()).resolves.toMatchObject({ error: 'InvalidToken' })
  })

  it('refuses an ended OAuth session', async () => {
    const key = await generateDpopKey()
    await createOAuthSession({ id: 'req-ended', jkt: key.jkt })
    const token = sign({ sessionId: 'req-ended', jkt: key.jkt })
    await database.deletePdsOAuthSession({ id: 'req-ended' })
    const res = await handleGetSession({
      req: await dpopRequest({
        path: GET_SESSION,
        method: 'GET',
        token,
        key
      }),
      pdsDomain: pdsDomain(),
      nsid: 'com.atproto.server.getSession',
      isHead: false
    })
    expect(res.status).toBe(401)
    await expect(res.json()).resolves.toMatchObject({ error: 'InvalidToken' })
  })

  it('refuses a chat service token without transition:chat.bsky', async () => {
    const key = await generateDpopKey()
    const chatDid = getPdsChatService().did
    const query = `?${new URLSearchParams({
      aud: chatDid,
      lxm: 'chat.bsky.convo.getLog'
    })}`
    await createOAuthSession({
      id: 'req-chat-plain',
      jkt: key.jkt,
      scope: 'atproto transition:generic'
    })
    const plain = sign({
      sessionId: 'req-chat-plain',
      jkt: key.jkt,
      scope: 'atproto transition:generic'
    })
    const refused = await handleGetServiceAuth({
      req: await dpopRequest({
        path: GET_SERVICE_AUTH,
        query,
        method: 'GET',
        token: plain,
        key
      }),
      pdsDomain: pdsDomain(),
      nsid: 'com.atproto.server.getServiceAuth',
      isHead: false
    })
    expect(refused.status).toBe(400)

    // transition:chat.bsky alone is not app-password-level access: refused.
    await createOAuthSession({
      id: 'req-chat-only',
      jkt: key.jkt,
      scope: 'atproto transition:chat.bsky'
    })
    const chatOnly = sign({
      sessionId: 'req-chat-only',
      jkt: key.jkt,
      scope: 'atproto transition:chat.bsky'
    })
    const chatOnlyRes = await handleGetServiceAuth({
      req: await dpopRequest({
        path: GET_SERVICE_AUTH,
        query,
        method: 'GET',
        token: chatOnly,
        key
      }),
      pdsDomain: pdsDomain(),
      nsid: 'com.atproto.server.getServiceAuth',
      isHead: false
    })
    expect(chatOnlyRes.status).toBe(403)
    await expect(chatOnlyRes.json()).resolves.toMatchObject({
      error: 'InsufficientScope'
    })

    await createOAuthSession({
      id: 'req-chat-scope',
      jkt: key.jkt,
      scope: 'atproto transition:generic transition:chat.bsky'
    })
    const withChat = sign({
      sessionId: 'req-chat-scope',
      jkt: key.jkt,
      scope: 'atproto transition:generic transition:chat.bsky'
    })
    const allowed = await handleGetServiceAuth({
      req: await dpopRequest({
        path: GET_SERVICE_AUTH,
        query,
        method: 'GET',
        token: withChat,
        key
      }),
      pdsDomain: pdsDomain(),
      nsid: 'com.atproto.server.getServiceAuth',
      isHead: false
    })
    expect(allowed.status).toBe(200)
    await expect(allowed.json()).resolves.toMatchObject({
      token: expect.any(String)
    })
  })
})
