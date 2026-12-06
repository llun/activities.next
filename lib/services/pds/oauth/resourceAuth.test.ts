import { Secp256k1Keypair } from '@atproto/crypto'
import { decodeJwt } from 'jose'
import { NextRequest } from 'next/server'
import crypto from 'node:crypto'

import { getPdsConfig, getPdsSessionKeys } from '@/lib/config/blueskyPds'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import {
  handleCheckAccountStatus,
  handleGetPreferences,
  handleGetServiceAuth
} from '@/lib/services/pds/accountXrpc'
import {
  createAppPassword,
  verifyAppPassword
} from '@/lib/services/pds/appPasswords'
import { createPdsRepo } from '@/lib/services/pds/repo'
import {
  getPdsAppViewService,
  getPdsChatService,
  handleServiceProxy
} from '@/lib/services/pds/serviceProxy'
import { handleGetSession } from '@/lib/services/pds/sessionXrpc'
import { createPdsSession } from '@/lib/services/pds/sessions'
import {
  handleApplyWrites,
  handleCreateRecord,
  handleDeleteRecord,
  handlePutRecord,
  handleUploadBlob
} from '@/lib/services/pds/writeXrpc'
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
    body,
    headers = {}
  }: {
    path: string
    query?: string
    method?: string
    token: string
    key: Awaited<ReturnType<typeof generateDpopKey>>
    nonce?: string
    body?: unknown
    headers?: Record<string, string>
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
        dpop: proof,
        ...headers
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
    // The rpc: permission for the chat method decides, as on the reference.
    expect(refused.status).toBe(403)
    await expect(refused.json()).resolves.toMatchObject({
      error: 'InsufficientScope'
    })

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

  describe('granular permissions', () => {
    const appViewAud = () => encodeURIComponent(getPdsAppViewService().ref)

    // A live session granted `scope`, and its token.
    const granted = async (id: string, scope: string) => {
      const key = await generateDpopKey()
      await createOAuthSession({ id, jkt: key.jkt, scope })
      return { key, token: sign({ sessionId: id, jkt: key.jkt, scope }) }
    }

    const expectInsufficientScope = async (res: Response) => {
      expect(res.status).toBe(403)
      expect(res.headers.get('www-authenticate')).toBe(
        'DPoP error="insufficient_scope"'
      )
      await expect(res.json()).resolves.toMatchObject({
        error: 'InsufficientScope'
      })
    }

    const write = async (
      handler: typeof handleCreateRecord,
      nsid: string,
      session: Awaited<ReturnType<typeof granted>>,
      body: unknown
    ) =>
      handler({
        req: await dpopRequest({ path: `/xrpc/${nsid}`, ...session, body }),
        pdsDomain: pdsDomain(),
        nsid,
        isHead: false
      })

    it('creates only the record types the app was granted', async () => {
      const session = await granted(
        'gr-create',
        'atproto repo:app.bsky.feed.post?action=create'
      )
      const created = await write(
        handleCreateRecord,
        'com.atproto.repo.createRecord',
        session,
        createRecordBody()
      )
      expect(created.status).toBe(200)

      await expectInsufficientScope(
        await write(
          handleCreateRecord,
          'com.atproto.repo.createRecord',
          session,
          {
            repo: did,
            collection: 'app.bsky.feed.like',
            record: {
              $type: 'app.bsky.feed.like',
              subject: {
                uri: `at://${did}/app.bsky.feed.post/3kabc`,
                cid: 'bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm'
              },
              createdAt: new Date().toISOString()
            }
          }
        )
      )
    })

    it('needs both create and update for putRecord', async () => {
      const body = {
        repo: did,
        collection: 'app.bsky.actor.profile',
        rkey: 'self',
        record: { $type: 'app.bsky.actor.profile', displayName: 'OAuth' }
      }
      for (const action of ['create', 'update']) {
        await expectInsufficientScope(
          await write(
            handlePutRecord,
            'com.atproto.repo.putRecord',
            await granted(
              `gr-put-${action}`,
              `atproto repo:app.bsky.actor.profile?action=${action}`
            ),
            body
          )
        )
      }
      const both = await write(
        handlePutRecord,
        'com.atproto.repo.putRecord',
        await granted(
          'gr-put-both',
          'atproto repo:app.bsky.actor.profile?action=create&action=update'
        ),
        body
      )
      expect(both.status).toBe(200)
    })

    it('refuses a whole applyWrites batch when one write is not granted', async () => {
      const before = (await database.getPdsRepo({ did }))!.rev
      await expectInsufficientScope(
        await write(
          handleApplyWrites,
          'com.atproto.repo.applyWrites',
          await granted(
            'gr-batch',
            'atproto repo:app.bsky.feed.post?action=create'
          ),
          {
            repo: did,
            writes: [
              {
                $type: 'com.atproto.repo.applyWrites#create',
                collection: 'app.bsky.feed.post',
                value: createRecordBody().record
              },
              {
                $type: 'com.atproto.repo.applyWrites#delete',
                collection: 'app.bsky.feed.post',
                rkey: '3kabc'
              }
            ]
          }
        )
      )
      expect((await database.getPdsRepo({ did }))!.rev).toBe(before)
    })

    it('checks each write by its own action', async () => {
      const post = (action: string) =>
        granted(
          `gr-action-${action}-${crypto.randomUUID()}`,
          `atproto repo:app.bsky.feed.post?action=${action}`
        )
      const target = {
        repo: did,
        collection: 'app.bsky.feed.post',
        rkey: '3kabc'
      }
      await expectInsufficientScope(
        await write(
          handleDeleteRecord,
          'com.atproto.repo.deleteRecord',
          await post('update'),
          target
        )
      )
      const deleted = await write(
        handleDeleteRecord,
        'com.atproto.repo.deleteRecord',
        await post('delete'),
        target
      )
      expect(deleted.status).not.toBe(403)

      const batch = async (action: string, write: Record<string, unknown>) =>
        handleApplyWrites({
          req: await dpopRequest({
            path: '/xrpc/com.atproto.repo.applyWrites',
            ...(await post(action)),
            body: { repo: did, writes: [write] }
          }),
          pdsDomain: pdsDomain(),
          nsid: 'com.atproto.repo.applyWrites',
          isHead: false
        })
      await expectInsufficientScope(
        await batch('update', {
          $type: 'com.atproto.repo.applyWrites#delete',
          collection: 'app.bsky.feed.post',
          rkey: '3kabc'
        })
      )
      await expectInsufficientScope(
        await batch('create', {
          $type: 'com.atproto.repo.applyWrites#update',
          collection: 'app.bsky.feed.post',
          rkey: '3kabc',
          value: createRecordBody().record
        })
      )
    })

    it('gives any app its own account status', async () => {
      const res = await handleCheckAccountStatus({
        req: await dpopRequest({
          path: '/xrpc/com.atproto.server.checkAccountStatus',
          method: 'GET',
          ...(await granted('gr-status', 'atproto'))
        }),
        pdsDomain: pdsDomain(),
        nsid: 'com.atproto.server.checkAccountStatus',
        isHead: false
      })
      expect(res.status).toBe(200)
    })

    it('uploads only the file types the app was granted', async () => {
      const { key, token } = await granted('gr-blob', 'atproto blob:image/*')
      const upload = async (type: string) => {
        const req = await dpopRequest({
          path: '/xrpc/com.atproto.repo.uploadBlob',
          token,
          key
        })
        return handleUploadBlob({
          req: new NextRequest(req.url, {
            method: 'POST',
            headers: {
              authorization: req.headers.get('authorization')!,
              dpop: req.headers.get('dpop')!,
              ...(type ? { 'content-type': type } : {}),
              'content-length': '4'
            },
            body: new Uint8Array([1, 2, 3, 4])
          }),
          pdsDomain: pdsDomain(),
          nsid: 'com.atproto.repo.uploadBlob',
          isHead: false
        })
      }
      await expectInsufficientScope(await upload('video/mp4'))
      expect((await upload('image/png; charset=binary')).status).not.toBe(403)
      // No type at all is a bad request, not a missing permission.
      expect((await upload('')).status).toBe(400)
    })

    it('reads preferences only with the rpc: permission for them', async () => {
      const read = async (session: Awaited<ReturnType<typeof granted>>) =>
        handleGetPreferences({
          req: await dpopRequest({
            path: '/xrpc/app.bsky.actor.getPreferences',
            method: 'GET',
            ...session
          }),
          pdsDomain: pdsDomain(),
          nsid: 'app.bsky.actor.getPreferences',
          isHead: false
        })
      await expectInsufficientScope(
        await read(
          await granted('gr-prefs-none', 'atproto repo:app.bsky.feed.post')
        )
      )
      const allowed = await read(
        await granted(
          'gr-prefs',
          `atproto rpc:app.bsky.actor.getPreferences?aud=${appViewAud()}`
        )
      )
      expect(allowed.status).toBe(200)

      // Preferences always come from here: naming another service in
      // atproto-proxy never borrows that service's permission.
      const elsewhere = 'did:web:feeds.example#svc'
      const spoofed = await granted(
        'gr-prefs-spoof',
        `atproto rpc:app.bsky.actor.getPreferences?aud=${encodeURIComponent(elsewhere)}`
      )
      await expectInsufficientScope(
        await handleGetPreferences({
          req: await dpopRequest({
            path: '/xrpc/app.bsky.actor.getPreferences',
            method: 'GET',
            ...spoofed,
            headers: { 'atproto-proxy': elsewhere }
          }),
          pdsDomain: pdsDomain(),
          nsid: 'app.bsky.actor.getPreferences',
          isHead: false
        })
      )
    })

    it('checks a proxied call against the service atproto-proxy names', async () => {
      const session = await granted(
        'gr-proxy-named',
        `atproto rpc:app.bsky.feed.getTimeline?aud=${appViewAud()}`
      )
      await expectInsufficientScope(
        await handleServiceProxy({
          req: await dpopRequest({
            path: '/xrpc/app.bsky.feed.getTimeline',
            method: 'GET',
            ...session,
            headers: {
              'atproto-proxy': `${getPdsAppViewService().did}#other_service`
            }
          }),
          pdsDomain: pdsDomain(),
          nsid: 'app.bsky.feed.getTimeline',
          isHead: false
        })
      )
    })

    it('refuses a proxied method the app was not granted before any call', async () => {
      const session = await granted(
        'gr-proxy',
        `atproto rpc:app.bsky.actor.getPreferences?aud=${appViewAud()}`
      )
      await expectInsufficientScope(
        await handleServiceProxy({
          req: await dpopRequest({
            path: '/xrpc/app.bsky.feed.getTimeline',
            method: 'GET',
            ...session
          }),
          pdsDomain: pdsDomain(),
          nsid: 'app.bsky.feed.getTimeline',
          isHead: false
        })
      )
    })

    it('issues service tokens only for granted methods', async () => {
      // The audience as asked: a service reference, as the permission names.
      const session = await granted(
        'gr-service-auth',
        `atproto rpc:app.bsky.feed.getTimeline?aud=${appViewAud()}`
      )
      const ask = async (
        lxm: string,
        asking = session,
        aud = getPdsAppViewService().ref
      ) =>
        handleGetServiceAuth({
          req: await dpopRequest({
            path: GET_SERVICE_AUTH,
            query: `?${new URLSearchParams({ aud, lxm })}`,
            method: 'GET',
            ...asking
          }),
          pdsDomain: pdsDomain(),
          nsid: 'com.atproto.server.getServiceAuth',
          isHead: false
        })
      const issued = await ask('app.bsky.feed.getTimeline')
      expect(issued.status).toBe(200)
      // Signed for the service asked for, so it reaches no other one there.
      const { token } = (await issued.json()) as { token: string }
      expect(decodeJwt(token).aud).toBe(getPdsAppViewService().ref)
      await expectInsufficientScope(await ask('app.bsky.feed.getAuthorFeed'))

      // The method is checked as it is signed: an upper-case authority is
      // still chat, which generic access alone doesn't reach.
      const generic = await granted(
        'gr-service-generic',
        'atproto transition:generic'
      )
      const genericToken = await ask('app.bsky.feed.getTimeline', generic)
      expect(genericToken.status).toBe(200)
      expect(
        decodeJwt(((await genericToken.json()) as { token: string }).token).aud
      ).toBe(getPdsAppViewService().ref)
      // This PDS checks its own upload tokens against its bare DID.
      const ownUpload = await ask(
        'com.atproto.repo.uploadBlob',
        generic,
        `${pdsDomain().did}#atproto_pds`
      )
      expect(ownUpload.status).toBe(200)
      expect(
        decodeJwt(((await ownUpload.json()) as { token: string }).token).aud
      ).toBe(pdsDomain().did)
      // An explicit chat permission reaches chat on its own.
      const chat = getPdsChatService()
      const chatToken = await ask(
        'chat.bsky.convo.getLog',
        await granted(
          'gr-service-chat',
          `atproto rpc:chat.bsky.convo.getLog?aud=${encodeURIComponent(chat.ref)}`
        ),
        chat.ref
      )
      expect(chatToken.status).toBe(200)
      await expectInsufficientScope(
        await ask('CHAT.bsky.convo.getLog', generic, getPdsChatService().did)
      )
    })

    it('shows the email for account:email', async () => {
      const { key, token } = await granted('gr-email', 'atproto account:email')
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
      await expect(res.json()).resolves.toMatchObject({
        email: `oauth@${TEST_DOMAIN}`
      })
    })
  })
})
