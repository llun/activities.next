import { TID } from '@atproto/common'
import { P256Keypair, Secp256k1Keypair } from '@atproto/crypto'
import {
  createClientAttestation,
  createDelegationToken,
  createSpaceSigHeaders,
  parseSpaceToken,
  spaceHostAud
} from '@atproto/space'
import { SpaceRef } from '@atproto/syntax'
import { NextRequest } from 'next/server'
import crypto from 'node:crypto'

import { GET as xrpcGet, POST as xrpcPost } from '@/app/xrpc/[[...nsid]]/route'
import { getPdsSessionKeys } from '@/lib/config/blueskyPds'
import { resetTrustProxyIpHeadersConfigCacheForTests } from '@/lib/config/trustProxyIpHeaders'
import { APP_RATE_LIMIT_KEY_PREFIX } from '@/lib/database/domains/rateLimit/types'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import {
  MAX_PDS_SPACE_REGISTRATIONS,
  MAX_PDS_SPACE_REGISTRATIONS_PER_HOST,
  MAX_PDS_SPACE_WRITERS,
  PDS_SPACE_REGISTRATIONS_FOR_AUTHORITY
} from '@/lib/services/pds/constants'
import { withPdsRepoLock } from '@/lib/services/pds/lock'
import { signOAuthAccessToken } from '@/lib/services/pds/oauth/accessToken'
import { resetPdsOAuthClientCacheForTests } from '@/lib/services/pds/oauth/clientMetadata'
import {
  TEST_DOMAIN,
  TEST_ISSUER,
  TEST_PDS_HOSTNAME,
  currentDpopNonce,
  generateDpopKey,
  makeDpopProof,
  setPdsOAuthEnv
} from '@/lib/services/pds/oauth/fixtures/testSupport'
import {
  PDS_SPACE_CONFIRMATIONS_FOR_OTHERS,
  PDS_SPACE_CONFIRMATIONS_PER_SHARE,
  PDS_SPACE_REGISTRATIONS_PER_SHARE
} from '@/lib/services/pds/rateLimit'
import { createPdsRepo } from '@/lib/services/pds/repo'
import { TEST_PASSWORD_HASH } from '@/lib/stub/const'
import {
  type SafeRemoteFetchOptions,
  safeRemoteFetch
} from '@/lib/utils/safeRemoteFetch'

import { resetPdsClientKeyCacheForTests } from './clientAttestation'
import { resetPdsDidKeyCacheForTests } from './didKeys'
import {
  applySpaceWrites,
  buildPdsSpaceCommit,
  clearSpaceRecords,
  createPdsSpaceForAccount,
  putPdsSpaceMembersForAccount,
  removePdsSpaceMembersForAccount,
  updatePdsSpaceForAccount
} from './repo'

const holder = vi.hoisted(() => ({ db: null as Database | null }))
vi.mock('@/lib/database', () => ({ getDatabase: () => holder.db }))
vi.mock('@/lib/utils/safeRemoteFetch', async (importOriginal) => {
  const safeRemoteFetch = vi.fn()
  return {
    ...(await importOriginal<typeof import('@/lib/utils/safeRemoteFetch')>()),
    safeRemoteFetch,
    createSafeRemoteFetch: () => safeRemoteFetch
  }
})

const TYPE = 'com.example.test.members'
const COLLECTION = 'com.example.note'
const MEMBERSPACE = 'com.atproto.memberspace.policy'
const PERSONAL = { $type: 'com.atproto.personalspace.policy' }
const MEMBER_RECORDS = 'com.atproto.memberspace.member'
const POLICY_RECORDS = 'com.atproto.space.policy'
const APP = 'https://app.example/client-metadata.json'
const OWNER = 'did:plc:memberownerownerownerown'
// Hosted here and in `spaces.allowDids`.
const LISTED = 'did:plc:memberlistedlistedlisted'
// Hosted here, but not in `spaces.allowDids`.
const UNLISTED = 'did:plc:memberunlistedunlistedun'
// Accounts of other servers.
const FRIEND = 'did:plc:memberfriendfriendfriend'
const STRANGER = 'did:plc:memberstrangerstrangerst'
const UNREAD = 'did:plc:memberunreadunreadunread'
const NOTIFY = { endpoint: 'https://sync.example', token: 'notify-token' }
const NOT_FOUND = { status: 400, body: { error: 'SpaceNotFound' } }
const TOO_MANY = { status: 429, body: { error: 'RateLimitExceeded' } }
const MINUTE = 60_000
const ALLOWED = { status: 200, body: { credential: expect.any(String) } }

type Did = `did:${string}:${string}`
type Access = { read?: boolean; write?: boolean }

describe('member Spaces', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb
  const saved = process.env.ACTIVITIES_BLUESKY_PDS
  const savedKeys = process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS
  const keys = new Map<string, Secp256k1Keypair>()
  let reader: P256Keypair
  let appKey: P256Keypair
  let skey = 0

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
      handle: `${username}.${TEST_PDS_HOSTNAME}`,
      signingKey: keys.get(did)!
    })
  }

  // Each sync service echoes its challenge unless `onConfirm` says otherwise.
  let onConfirm: () => Promise<void> | void = () => {}
  const network = async ({ url, body }: SafeRemoteFetchOptions) => {
    const { hostname, pathname } = new URL(url)
    const answer = (value: unknown) => ({
      body: JSON.stringify(value),
      bodyTruncated: false,
      headers: {},
      statusCode: 200,
      url
    })
    if (hostname === 'plc.directory') {
      const did = decodeURIComponent(pathname.split('/')[1])
      const key = keys.get(did)!.did()
      return answer({
        did,
        rotationKeys: [key],
        verificationMethods: { atproto: key },
        alsoKnownAs: [],
        services: {}
      })
    }
    if (hostname === 'app.example') {
      return answer({
        client_id: APP,
        redirect_uris: ['https://app.example/callback'],
        response_types: ['code'],
        grant_types: ['authorization_code'],
        scope: 'atproto',
        token_endpoint_auth_method: 'private_key_jwt',
        token_endpoint_auth_signing_alg: 'ES256',
        dpop_bound_access_tokens: true,
        jwks: { keys: [appJwk] }
      })
    }
    if (pathname.endsWith('confirmRegistration')) {
      await onConfirm()
      return answer({ challenge: JSON.parse(body!).challenge })
    }
    return answer({})
  }
  let appJwk: Record<string, unknown>

  const calls = (part: string) =>
    vi
      .mocked(safeRemoteFetch)
      .mock.calls.map(([options]) => options)
      .filter(({ url }) => url.includes(part))
  const told = () =>
    calls('notifySpaceUpdate').map(({ body }) => JSON.parse(body as string))

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    holder.db = database
    setPdsOAuthEnv({ spaces: { enabled: true, allowDids: [OWNER, LISTED] } })
    await database.createServedDomain({
      domain: TEST_DOMAIN,
      status: 'on',
      blueskyHostingPolicy: 'everyone',
      blueskyClientSignIn: true
    })
    const { setServedDomainsForTests } =
      await import('@/lib/services/domains/servedDomainSnapshot')
    setServedDomainsForTests([TEST_DOMAIN])
    for (const did of [OWNER, LISTED, UNLISTED, FRIEND, STRANGER, UNREAD]) {
      keys.set(did, await Secp256k1Keypair.create({ exportable: true }))
    }
    await createAccount('memberowner', OWNER)
    await createAccount('memberlisted', LISTED)
    await createAccount('memberunlisted', UNLISTED)
    reader = await P256Keypair.create()
    appKey = await P256Keypair.create({ exportable: true })
    const jwk = crypto.createPublicKey({
      key: Buffer.concat([
        Buffer.from(
          '3039301306072a8648ce3d020106082a8648ce3d030107032200',
          'hex'
        ),
        appKey.publicKeyBytes()
      ]),
      format: 'der',
      type: 'spki'
    })
    appJwk = { ...jwk.export({ format: 'jwk' }), kid: 'k1', alg: 'ES256' }
  })

  beforeEach(async () => {
    resetPdsDidKeyCacheForTests()
    resetPdsClientKeyCacheForTests()
    resetPdsOAuthClientCacheForTests()
    await database.deleteRateLimits({ keyPrefix: APP_RATE_LIMIT_KEY_PREFIX })
    onConfirm = () => {}
    vi.mocked(safeRemoteFetch).mockReset()
    vi.mocked(safeRemoteFetch).mockImplementation(network as never)
  })

  afterAll(async () => {
    const { resetServedDomainsForTests } =
      await import('@/lib/services/domains/servedDomainSnapshot')
    resetServedDomainsForTests()
    for (const [name, value] of [
      ['ACTIVITIES_BLUESKY_PDS', saved],
      ['ACTIVITIES_BLUESKY_PDS_SESSION_KEYS', savedKeys]
    ] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await testDb.destroy()
  })

  // --- Helpers ------------------------------------------------------------

  // What the last call answered besides its status and body.
  let answered = new Headers()

  const send = async (
    method: 'GET' | 'POST',
    nsid: string,
    {
      params = {},
      headers = {},
      body
    }: {
      params?: Record<string, string>
      headers?: Record<string, string>
      body?: unknown
    }
  ) => {
    const url = new URL(`${TEST_ISSUER}/xrpc/${nsid}`)
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value)
    }
    const res = await (method === 'POST' ? xrpcPost : xrpcGet)(
      new NextRequest(url, {
        method,
        headers: { host: TEST_PDS_HOSTNAME, ...headers },
        body: body === undefined ? undefined : JSON.stringify(body)
      }),
      { params: Promise.resolve({ nsid: [nsid] }) }
    )
    const text = await res.text()
    answered = res.headers
    return {
      status: res.status,
      body: (text ? JSON.parse(text) : {}) as Record<string, unknown>
    }
  }

  const signIn = async (did: string, scope: string) => {
    const key = await generateDpopKey()
    const id = `member-${crypto.randomBytes(8).toString('hex')}`
    const expiresAt = Date.now() + 600_000
    await database.createPdsOAuthSession({
      id,
      did,
      domain: TEST_DOMAIN,
      clientId: APP,
      clientAuth: { method: 'none' },
      scope,
      dpopJkt: key.jkt,
      refreshTokenHash: crypto
        .createHash('sha256')
        .update(id)
        .digest('base64url'),
      refreshExpiresAt: expiresAt,
      expiresAt
    })
    const accessToken = signOAuthAccessToken({
      keys: getPdsSessionKeys()!,
      issuer: TEST_ISSUER,
      audience: `did:web:${TEST_PDS_HOSTNAME}`,
      did,
      scope,
      clientId: APP,
      sessionId: id,
      jkt: key.jkt
    })
    return async (
      method: 'GET' | 'POST',
      nsid: string,
      input: { params?: Record<string, string>; body?: unknown }
    ) =>
      send(method, nsid, {
        ...input,
        headers: {
          authorization: `DPoP ${accessToken}`,
          dpop: await makeDpopProof({
            key,
            method,
            url: `${TEST_ISSUER}/xrpc/${nsid}`,
            nonce: currentDpopNonce(),
            accessToken
          })
        }
      })
  }

  const put = (ref: SpaceRef, members: Record<string, Access>) =>
    putPdsSpaceMembersForAccount(database, {
      did: OWNER,
      ref,
      members: Object.entries(members).map(
        ([memberDid, { read = false, write = false }]) => ({
          memberDid,
          canRead: read,
          canWrite: write
        })
      )
    })

  const remove = (ref: SpaceRef, dids: string[]) =>
    removePdsSpaceMembersForAccount(database, { did: OWNER, ref, dids })

  const update = (ref: SpaceRef, policy: Record<string, unknown>) =>
    updatePdsSpaceForAccount(database, {
      did: OWNER,
      ref,
      policy: { $type: MEMBERSPACE, ...policy }
    })

  const createSpace = async (
    policy: Record<string, unknown> = {},
    members: Record<string, Access> = {}
  ) => {
    const ref = new SpaceRef(OWNER, TYPE, `m${++skey}`)
    await createPdsSpaceForAccount(database, {
      did: OWNER,
      ref,
      policy: { $type: MEMBERSPACE, ...policy }
    })
    if (Object.keys(members).length > 0) await put(ref, members)
    return ref
  }
  const missing = () => new SpaceRef(OWNER, TYPE, `nothing${++skey}`)

  const rowOf = async (ref: SpaceRef, did: string = ref.spaceDid) =>
    (await database.getPdsSpace({ did, uri: ref.toString() }))!

  const recordsOf = async (ref: SpaceRef) =>
    (
      await db
        .selectFrom('pds_space_records')
        .select(['collection', 'rkey', 'cid'])
        .where('spaceId', '=', (await rowOf(ref)).id)
        .orderBy('collection')
        .orderBy('rkey')
        .execute()
    ).map(({ collection, rkey }) => `${collection}/${rkey}`)

  const writersOf = async (ref: SpaceRef) =>
    (
      await database.listPdsSpaceWriters({ spaceId: (await rowOf(ref)).id })
    ).map(({ writerDid, removedAt }) =>
      removedAt === null ? writerDid : `-${writerDid}`
    )

  const registrationsOf = async (ref: SpaceRef) =>
    (
      await db
        .selectFrom('pds_space_notify_registrations')
        .select(['endpoint', 'token'])
        .where('spaceId', '=', (await rowOf(ref)).id)
        .execute()
    ).map(({ token }) => token)

  const writeAs = (did: string, ref: SpaceRef) =>
    applySpaceWrites(database, {
      did,
      ref,
      writes: [
        { action: 'create', collection: COLLECTION, record: { text: 'x' } }
      ]
    })

  const delegate = (
    ref: SpaceRef,
    iss: string,
    {
      keypair = keys.get(iss)!,
      expiresInSec
    }: { keypair?: Secp256k1Keypair; expiresInSec?: number } = {}
  ) =>
    createDelegationToken({
      iss: iss as Did,
      aud: spaceHostAud(ref.spaceDid),
      sub: ref.toString(),
      keypair,
      expiresInSec
    })

  const attest = (ref: SpaceRef, clientId = APP) =>
    createClientAttestation({
      clientId: clientId as never,
      aud: spaceHostAud(ref.spaceDid),
      kid: 'k1',
      keypair: appKey
    })

  // Takes what is left of each budget that `spendOne` spends whose name has
  // `part`; answers how much `spendOne` takes of them.
  const spendAll = async (part: string, spendOne: () => Promise<unknown>) => {
    const consume = vi.spyOn(database, 'consumeRateLimit')
    await spendOne()
    const spent = consume.mock.calls
      .map(([params]) => params)
      .filter(({ key }) => key.includes(part))
    consume.mockRestore()
    expect(spent, part).not.toEqual([])
    for (const { cost = 1, ...params } of spent) {
      await database.consumeRateLimit({ ...params, cost: params.limit - cost })
    }
    return spent.map(({ cost }) => cost)
  }

  // `did` asks to read; nobody does when it is left out.
  const authorize = async (
    ref: SpaceRef,
    did?: string,
    input: Record<string, unknown> = {}
  ) =>
    send('POST', 'com.atproto.space.authorizeSpaceSync', {
      body: {
        space: ref.toString(),
        credentialKey: reader.did(),
        ...(did ? { delegationToken: await delegate(ref, did) } : {}),
        ...input
      }
    })

  const signedCall = async (
    lxm: string,
    {
      iss,
      aud,
      body,
      keypair = keys.get(iss)!
    }: {
      iss: string
      aud: string
      body: unknown
      keypair?: Secp256k1Keypair
    }
  ) => {
    const now = Math.floor(Date.now() / 1000)
    const input = [
      { typ: 'JWT', alg: keypair.jwtAlg },
      { iat: now, exp: now + 60, iss, aud, lxm, jti: crypto.randomUUID() }
    ]
      .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
      .join('.')
    const signature = await keypair.sign(Buffer.from(input))
    return send('POST', lxm, {
      headers: {
        authorization: `Bearer ${input}.${Buffer.from(signature).toString('base64url')}`,
        'content-type': 'application/json'
      },
      body
    })
  }

  // The server of `did` says it wrote.
  const notifyWrite = (
    ref: SpaceRef,
    did: string,
    keypair?: Secp256k1Keypair
  ) =>
    signedCall('com.atproto.space.notifyRepoUpdate', {
      iss: did,
      aud: `${ref.spaceDid}#atproto_pds`,
      keypair,
      body: {
        space: ref.toString(),
        repo: did,
        repoRev: TID.nextStr(),
        data: { $bytes: Buffer.alloc(32, 9).toString('base64') }
      }
    })
  const FORBIDDEN = {
    status: 403,
    body: {
      error: 'Forbidden',
      message: 'Repo is not authorized to write to the space'
    }
  }

  // --- Tests --------------------------------------------------------------

  describe('the member methods', () => {
    const methods = {
      put: 'com.atproto.memberspace.putMembers',
      remove: 'com.atproto.memberspace.removeMembers',
      list: 'com.atproto.memberspace.listMembers'
    }
    const manage = `atproto space:${TYPE}?authority=${OWNER}&manage=update&action=read_self`

    it('put, list and remove members for the authority’s session', async () => {
      const ref = await createSpace()
      const call = await signIn(OWNER, manage)
      const space = ref.toString()
      expect(
        await call('POST', methods.put, {
          body: {
            space,
            members: [
              { did: FRIEND, read: true, write: true },
              { did: STRANGER, read: true, write: true },
              // The last entry of a DID named twice is the one that counts.
              { did: FRIEND, read: true, write: false }
            ]
          }
        })
      ).toEqual({ status: 200, body: {} })
      const list = (params: Record<string, string> = {}) =>
        call('GET', methods.list, { params: { space, ...params } })
      const friend = { did: FRIEND, read: true, write: false }
      const stranger = { did: STRANGER, read: true, write: true }
      expect(await list()).toEqual({
        status: 200,
        body: { cursor: STRANGER, members: [friend, stranger] }
      })
      expect((await list({ limit: '1' })).body).toEqual({
        cursor: FRIEND,
        members: [friend]
      })
      expect((await list({ cursor: FRIEND })).body.members).toEqual([stranger])
      expect(await list({ cursor: 'x' })).toMatchObject({
        status: 400,
        body: { error: 'InvalidCursor' }
      })
      expect(
        await call('POST', methods.remove, {
          body: { space, dids: [STRANGER, LISTED] }
        })
      ).toEqual({ status: 200, body: {} })
      expect((await list()).body.members).toEqual([friend])
      // Nothing to do costs nothing and changes nothing.
      expect(
        await call('POST', methods.put, { body: { space, members: [] } })
      ).toMatchObject({ status: 200 })
    })

    it('are refused without the permission, for another authority’s space and for a space with no list', async () => {
      const ref = await createSpace({}, { [LISTED]: { read: true } })
      const space = ref.toString()
      const requests = [
        ['POST', methods.put, { body: { space, members: [] } }],
        ['POST', methods.remove, { body: { space, dids: [FRIEND] } }],
        ['GET', methods.list, { params: { space } }]
      ] as const
      const weak = await signIn(OWNER, 'atproto space:com.example.other')
      // A member may not read the list either.
      const member = await signIn(LISTED, `atproto space:${TYPE}?authority=*`)
      for (const [method, nsid, input] of requests) {
        expect((await weak(method, nsid, input)).status, nsid).toBe(403)
        expect(await member(method, nsid, input), nsid).toMatchObject({
          status: 400,
          body: { error: 'NotAuthorized' }
        })
      }
      await updatePdsSpaceForAccount(database, {
        did: OWNER,
        ref,
        policy: PERSONAL
      })
      const owner = await signIn(OWNER, manage)
      for (const [method, nsid, input] of requests) {
        expect(await owner(method, nsid, input), nsid).toMatchObject({
          status: 400,
          body: { error: 'PolicyMismatch' }
        })
      }
    })

    it('take access away when no write point is left, and give none', async () => {
      const ref = await createSpace(
        { publicWrite: true },
        {
          [FRIEND]: { read: true, write: true },
          [LISTED]: { read: true, write: true }
        }
      )
      const call = await signIn(OWNER, manage)
      const space = ref.toString()
      const putOne = (did: string, read: boolean, write: boolean) =>
        call('POST', methods.put, {
          body: { space, members: [{ did, read, write }] }
        })
      const listed = async () =>
        (await call('GET', methods.list, { params: { space } })).body.members
      const friend = { did: FRIEND, read: true, write: true }
      await spendAll('pds-space-write', () => putOne(UNLISTED, true, false))
      expect(await putOne(STRANGER, true, false)).toMatchObject(TOO_MANY)
      expect(await putOne(UNLISTED, true, true)).toMatchObject(TOO_MANY)
      expect(await putOne(UNLISTED, false, true)).toMatchObject(TOO_MANY)
      // Another member of the same call that gains something.
      expect(
        await call('POST', methods.put, {
          body: {
            space,
            members: [
              { did: FRIEND, read: true, write: false },
              { did: UNLISTED, read: true, write: true }
            ]
          }
        })
      ).toMatchObject(TOO_MANY)
      expect(await listed()).toContainEqual(friend)

      expect((await putOne(FRIEND, true, false)).status).toBe(200)
      expect((await putOne(LISTED, false, false)).status).toBe(200)
      // Kept out of a space anyone else may write to.
      expect((await putOne(STRANGER, false, false)).status).toBe(200)
      expect(
        (
          await call('POST', methods.remove, {
            body: { space, dids: [UNLISTED] }
          })
        ).status
      ).toBe(200)
      expect(await listed()).toEqual(
        [
          { did: FRIEND, read: true, write: false },
          { did: LISTED, read: false, write: false },
          { did: STRANGER, read: false, write: false }
        ].toSorted((a, b) => (a.did < b.did ? -1 : 1))
      )
      // A writer goes from the same budget, and so does a policy that lets
      // fewer in.
      expect((await notifyWrite(ref, STRANGER)).status).toBe(403)
      const writer = `did:plc:${'w'.repeat(24)}`
      await database.recordPdsSpaceWriter({
        authorityDid: OWNER,
        uri: space,
        writerDid: writer,
        repoRev: TID.nextStr(),
        data: new Uint8Array(32),
        mayWrite: () => true,
        maxWriters: 10,
        nextSpaceRev: () => TID.nextStr()
      })
      expect(
        (
          await call('POST', 'com.atproto.space.removeWriter', {
            body: { space, repo: writer }
          })
        ).status
      ).toBe(200)
      expect(await writersOf(ref)).toContain(`-${writer}`)
      const reconfigure = (policy: Record<string, unknown>) =>
        call('POST', 'com.atproto.space.updateSpace', {
          body: { space, policy: { $type: MEMBERSPACE, ...policy } }
        })
      expect(await reconfigure({ publicRead: true })).toMatchObject(TOO_MANY)
      expect(
        await reconfigure({ publicWrite: true, publishPolicy: true })
      ).toMatchObject(TOO_MANY)
      expect((await reconfigure({})).status).toBe(200)
      expect((await rowOf(ref)).policy).toContain('"publicWrite":false')
      // So does a whole space.
      const closing = await createSpace()
      const remover = await signIn(
        OWNER,
        `atproto space:${TYPE}?authority=${OWNER}&manage=delete&action=read_self`
      )
      expect(
        (
          await remover('POST', 'com.atproto.space.deleteSpace', {
            body: { space: closing.toString() }
          })
        ).status
      ).toBe(200)
      expect((await rowOf(closing)).deletedAt).not.toBeNull()
      // That has an end too.
      await spendAll('pds-space-member-removal', () =>
        call('POST', methods.remove, { body: { space, dids: [UNLISTED] } })
      )
      expect(
        await call('POST', methods.remove, { body: { space, dids: [FRIEND] } })
      ).toMatchObject(TOO_MANY)
    })

    it('cost, and publish, only what they change', async () => {
      const ref = await createSpace(
        { publishMembers: true },
        { [FRIEND]: { read: true, write: true }, [LISTED]: { read: true } }
      )
      await writeAs(OWNER, ref)
      const call = await signIn(OWNER, manage)
      const space = ref.toString()
      const consume = vi.spyOn(database, 'consumeRateLimit')
      // What a call spends, of which budget, and whether it makes a commit.
      const cost = async (method: string, body: Record<string, unknown>) => {
        consume.mockClear()
        const { rev } = await rowOf(ref)
        expect(
          (await call('POST', method, { body: { space, ...body } })).status
        ).toBe(200)
        return [
          ...consume.mock.calls.flatMap(([{ key, cost }]) => {
            const name = /pds-space-(write|member-removal)-hour/.exec(key)
            return name ? [name[1], cost] : []
          }),
          (await rowOf(ref)).rev === rev ? 'no commit' : 'commit'
        ]
      }
      const entry = (did: string, read: boolean, write: boolean) => ({
        did,
        read,
        write
      })
      const friend = entry(FRIEND, true, true)
      const listed = entry(LISTED, true, false)
      const removal = 'member-removal'
      const nobody = Array.from(
        { length: 100 },
        (_, i) => `did:plc:${String(i).padStart(24, 'a')}`
      )
      try {
        expect(await cost(methods.put, { members: [friend, listed] })).toEqual([
          removal,
          1,
          'no commit'
        ])
        expect(await cost(methods.put, { members: [] })).toEqual([
          removal,
          1,
          'no commit'
        ])
        expect(await cost(methods.remove, { dids: nobody })).toEqual([
          removal,
          1,
          'no commit'
        ])
        // One of two gains, one of three.
        expect(
          await cost(methods.put, {
            members: [friend, entry(LISTED, true, true)]
          })
        ).toEqual(['write', 2, 'commit'])
        expect(
          await cost(methods.put, {
            members: [
              entry(FRIEND, false, true),
              listed,
              entry(STRANGER, false, false)
            ]
          })
        ).toEqual([removal, 3, 'commit'])
        const { rev, id } = await rowOf(ref)
        const ops = await db
          .selectFrom('pds_space_record_oplog')
          .select('rkey')
          .where('spaceId', '=', id)
          .where('rev', '=', rev)
          .execute()
        expect(ops).toHaveLength(3)
        expect(
          await cost(methods.put, {
            members: [friend, listed, entry(STRANGER, false, false)]
          })
        ).toEqual(['write', 2, 'commit'])
        expect(
          await cost(methods.remove, {
            dids: [FRIEND, LISTED, ...nobody.slice(2)]
          })
        ).toEqual([removal, 2, 'commit'])
      } finally {
        consume.mockRestore()
      }
    })

    it('are priced by the list as it is once the account’s lock is theirs', async () => {
      const ref = await createSpace(
        {},
        { [FRIEND]: { read: true, write: true } }
      )
      const call = await signIn(OWNER, manage)
      const body = (write: boolean) => ({
        body: {
          space: ref.toString(),
          members: [{ did: FRIEND, read: true, write }]
        }
      })
      await spendAll('pds-space-write', () =>
        call('POST', 'com.atproto.space.updateSpace', {
          body: { space: ref.toString(), policy: { $type: MEMBERSPACE } }
        })
      )
      let waiting: ReturnType<typeof call> | undefined
      await withPdsRepoLock(database, OWNER, async () => {
        // Changes nothing yet; by its turn it gives back what was taken.
        waiting = call('POST', methods.put, body(true))
        await new Promise((resolve) => setTimeout(resolve, 100))
        await database.configurePdsSpace({
          did: OWNER,
          spaceId: (await rowOf(ref)).id,
          putMembers: [{ memberDid: FRIEND, canRead: true, canWrite: false }],
          nextSpaceRev: () => TID.nextStr()
        })
      })
      expect(await waiting).toMatchObject(TOO_MANY)
      expect((await call('POST', methods.put, body(false))).status).toBe(200)
    })

    it('take no lock about a space that is not there or has no list', async () => {
      const call = await signIn(OWNER, manage)
      const personal = new SpaceRef(OWNER, TYPE, `m${++skey}`)
      await createPdsSpaceForAccount(database, {
        did: OWNER,
        ref: personal,
        policy: PERSONAL
      })
      const lock = vi.spyOn(database, 'acquireImportLock')
      try {
        for (const [method, body] of [
          [methods.put, { members: [] }],
          [methods.remove, { dids: [] }],
          ['com.atproto.space.updateSpace', { policy: { $type: MEMBERSPACE } }]
        ] as const) {
          expect(
            await call('POST', method, {
              body: { space: missing().toString(), ...body }
            })
          ).toMatchObject(NOT_FOUND)
          if (method.endsWith('updateSpace')) continue
          expect(
            await call('POST', method, {
              body: { space: personal.toString(), ...body }
            })
          ).toMatchObject({ status: 400, body: { error: 'PolicyMismatch' } })
        }
        expect(lock).not.toHaveBeenCalled()
      } finally {
        lock.mockRestore()
      }
    })

    it('refuse a second spelling of a member, which would share its record', async () => {
      const [encoded, plain] = [
        'did:web:localhost%3A2583',
        'did:web:localhost:2583'
      ]
      const ref = await createSpace(
        { publishMembers: true },
        { [encoded]: { read: true } }
      )
      const refused = { code: 'InvalidRequest' }
      await expect(put(ref, { [plain]: { read: true } })).rejects.toMatchObject(
        refused
      )
      // The member itself can be changed, and so can others be added.
      await put(ref, { [encoded]: {}, 'did:web:localhost%3A2584': {} })
      const other = await createSpace({ publishMembers: true })
      await expect(
        put(other, { [encoded]: { read: true }, [plain]: { read: true } })
      ).rejects.toMatchObject(refused)
      expect(await recordsOf(other)).toEqual([])
      await remove(ref, [plain])
      expect(await recordsOf(ref)).toEqual([
        `${MEMBER_RECORDS}/${plain}`,
        `${MEMBER_RECORDS}/did:web:localhost:2584`
      ])
      await remove(ref, [encoded])
      await put(ref, { [plain]: { read: true } })
      expect(await recordsOf(ref)).toHaveLength(2)
    })

    it('hold a list to its size', async () => {
      const ref = await createSpace({}, { [FRIEND]: { read: true } })
      vi.spyOn(database, 'countPdsSpaceMembers').mockResolvedValue(1000)
      try {
        await expect(
          put(ref, { [STRANGER]: { read: true } })
        ).rejects.toMatchObject({ code: 'TooManyMembers' })
        // One that is on it can still be changed.
        await put(ref, { [FRIEND]: { write: true } })
      } finally {
        vi.restoreAllMocks()
      }
    })
  })

  describe('the published configuration', () => {
    it('is written with the change it shows, and withdrawn with it', async () => {
      const ref = await createSpace({ publishPolicy: true })
      expect(await recordsOf(ref)).toEqual([`${POLICY_RECORDS}/self`])
      await put(ref, { [FRIEND]: { read: true } })
      expect(await recordsOf(ref)).toEqual([`${POLICY_RECORDS}/self`])

      const before = (await rowOf(ref)).rev!
      await update(ref, { publishPolicy: true, publishMembers: true })
      const row = await rowOf(ref)
      expect(await recordsOf(ref)).toEqual([
        `${MEMBER_RECORDS}/${FRIEND}`,
        `${POLICY_RECORDS}/self`
      ])
      expect(row.rev! > before).toBe(true)
      // One commit for both.
      const ops = await db
        .selectFrom('pds_space_record_oplog')
        .select('rev')
        .where('spaceId', '=', row.id)
        .where('rev', '>', before)
        .execute()
      expect(ops.map(({ rev }) => rev)).toEqual([row.rev, row.rev])
      expect(buildPdsSpaceCommit(row)).not.toBeNull()

      await put(ref, { [STRANGER]: { read: true, write: true } })
      await remove(ref, [FRIEND])
      expect(await recordsOf(ref)).toEqual([
        `${MEMBER_RECORDS}/${STRANGER}`,
        `${POLICY_RECORDS}/self`
      ])
      await update(ref, {})
      expect(await recordsOf(ref)).toEqual([])
      expect(await database.countPdsSpaceMembers({ spaceId: row.id })).toBe(1)
    })

    it('costs a write point per member to show or hide, and nothing when refused', async () => {
      const ref = await createSpace(
        {},
        {
          [FRIEND]: { read: true },
          [LISTED]: { read: true },
          [STRANGER]: { read: true }
        }
      )
      const call = await signIn(
        OWNER,
        `atproto space:${TYPE}?authority=${OWNER}&manage=update&action=read_self`
      )
      const publish = (publishMembers: boolean) =>
        call('POST', 'com.atproto.space.updateSpace', {
          body: {
            space: ref.toString(),
            policy: { $type: MEMBERSPACE, publishMembers }
          }
        })
      const consume = vi.spyOn(database, 'consumeRateLimit')
      const points = async (publishMembers: boolean) => {
        consume.mockClear()
        expect((await publish(publishMembers)).status).toBe(200)
        return consume.mock.calls
          .filter(([{ key }]) => key.includes('pds-space-write'))
          .map(([{ cost }]) => cost)
      }
      // An update's two, of the hour and of the day.
      expect(await points(false)).toEqual([2, 2])
      expect(await points(true)).toEqual([5, 5])
      expect(await recordsOf(ref)).toHaveLength(3)
      expect(await points(true)).toEqual([2, 2])
      expect(await points(false)).toEqual([5, 5])
      expect(await recordsOf(ref)).toEqual([])

      // Four are left.
      const spent = consume.mock.calls.at(-1)![0]
      const { remaining } = await database.checkRateLimit(spent)
      await database.consumeRateLimit({ ...spent, cost: remaining - 4 })
      consume.mockClear()
      for (let i = 0; i < 3; i++) {
        expect(await publish(true)).toMatchObject(TOO_MANY)
      }
      expect(await recordsOf(ref)).toEqual([])
      expect((await rowOf(ref)).policy).toContain('"publishMembers":false')
      expect(await points(false)).toEqual([2, 2])
      consume.mockRestore()
    })

    it('is not changed when the change cannot be made', async () => {
      const ref = await createSpace({ publishMembers: true })
      const { rev } = await rowOf(ref)
      vi.spyOn(database, 'configurePdsSpace').mockResolvedValue({
        configured: false
      })
      try {
        await expect(
          put(ref, { [FRIEND]: { read: true } })
        ).rejects.toMatchObject({ code: 'SpaceNotFound' })
      } finally {
        vi.restoreAllMocks()
      }
      expect((await rowOf(ref)).rev).toBe(rev)
      expect(await recordsOf(ref)).toEqual([])
    })

    it('is nobody’s to write, and stays when the account clears its records', async () => {
      const ref = await createSpace(
        { publishPolicy: true, publishMembers: true },
        { [FRIEND]: { read: true } }
      )
      await writeAs(OWNER, ref)
      for (const collection of [MEMBER_RECORDS, POLICY_RECORDS]) {
        await expect(
          applySpaceWrites(database, {
            did: OWNER,
            ref,
            writes: [{ action: 'delete', collection, rkey: 'self' }]
          })
        ).rejects.toMatchObject({ code: 'InvalidRequest' })
      }
      const authorizeClear = vi.fn()
      await clearSpaceRecords(database, {
        did: OWNER,
        ref,
        authorize: authorizeClear
      })
      expect(authorizeClear).toHaveBeenCalledWith([
        { action: 'delete', collection: COLLECTION }
      ])
      const row = await rowOf(ref)
      expect(await recordsOf(ref)).toEqual([
        `${MEMBER_RECORDS}/${FRIEND}`,
        `${POLICY_RECORDS}/self`
      ])
      // The commit covers what stayed, so a reader's own sum still agrees.
      const same = await createSpace(
        { publishPolicy: true, publishMembers: true },
        { [FRIEND]: { read: true } }
      )
      expect(Buffer.from(row.setHash!)).toEqual(
        Buffer.from((await rowOf(same)).setHash!)
      )
    })
  })

  it('forgets the members when the space becomes one of another type', async () => {
    const ref = await createSpace(
      { publishMembers: true },
      { [FRIEND]: { read: true, write: true } }
    )
    // The same type keeps them.
    await update(ref, { publishMembers: true, publicRead: false })
    expect(await authorize(ref, FRIEND)).toMatchObject(ALLOWED)
    await updatePdsSpaceForAccount(database, {
      did: OWNER,
      ref,
      policy: PERSONAL
    })
    expect(await authorize(ref, FRIEND)).toMatchObject(NOT_FOUND)
    expect(await recordsOf(ref)).toEqual([])
    await update(ref, { publishMembers: true })
    expect(await authorize(ref, FRIEND)).toMatchObject(NOT_FOUND)
    expect(await recordsOf(ref)).toEqual([])
  })

  describe('reading', () => {
    it('gives a credential to a member that may read, and to nobody else', async () => {
      const ref = await createSpace(
        {},
        {
          [FRIEND]: { read: true },
          [LISTED]: { write: true },
          [UNLISTED]: { read: true, write: true }
        }
      )
      const answer = await authorize(ref, FRIEND)
      expect(answer).toMatchObject(ALLOWED)
      expect(
        parseSpaceToken('credential', answer.body.credential as string).payload
      ).toMatchObject({ iss: OWNER, sub: ref.toString() })
      expect(await authorize(ref, OWNER)).toMatchObject(ALLOWED)
      // A writer that may not read, one hosted here that may not use Spaces,
      // one that is no member, and a call that names no account.
      const nowhere = missing()
      for (const did of [LISTED, UNLISTED, STRANGER, undefined]) {
        const refused = await authorize(ref, did)
        expect(refused, did).toMatchObject(NOT_FOUND)
        expect(refused, did).toEqual(await authorize(nowhere, did))
      }
    })

    it('refuses another’s signature, and a token that lives too long', async () => {
      const ref = await createSpace({}, { [FRIEND]: { read: true } })
      const forged = await delegate(ref, FRIEND, {
        keypair: keys.get(STRANGER)
      })
      const long = await delegate(ref, FRIEND, { expiresInSec: 3600 })
      for (const delegationToken of [forged, long]) {
        expect(
          await authorize(ref, undefined, { delegationToken })
        ).toMatchObject({
          status: 400,
          body: { error: 'InvalidDelegationToken' }
        })
      }
    })

    it('needs no account under publicRead', async () => {
      const ref = await createSpace(
        { publicRead: true },
        { [LISTED]: { write: true } }
      )
      expect(await authorize(ref)).toMatchObject(ALLOWED)
      expect(await authorize(ref, STRANGER)).toMatchObject(ALLOWED)
      expect(await authorize(ref, LISTED)).toMatchObject(ALLOWED)
      // A bad token is not ignored.
      expect(
        await authorize(ref, undefined, { delegationToken: 'junk' })
      ).toMatchObject({
        status: 400,
        body: { error: 'InvalidDelegationToken' }
      })
    })

    it('ends for a member that loses it, whose sync service hears nothing more', async () => {
      const ref = await createSpace(
        {},
        { [FRIEND]: { read: true }, [STRANGER]: { read: true } }
      )
      expect(await authorize(ref, FRIEND, { notify: NOTIFY })).toMatchObject(
        ALLOWED
      )
      expect(await registrationsOf(ref)).toEqual([NOTIFY.token])
      await remove(ref, [FRIEND, STRANGER])
      // Another refused account cannot withdraw it by naming it.
      expect(await authorize(ref, STRANGER, { notify: NOTIFY })).toMatchObject(
        NOT_FOUND
      )
      expect(await authorize(ref, undefined, { notify: NOTIFY })).toMatchObject(
        NOT_FOUND
      )
      expect(await registrationsOf(ref)).toEqual([NOTIFY.token])
      expect(await authorize(ref, FRIEND, { notify: NOTIFY })).toMatchObject(
        NOT_FOUND
      )
      expect(await registrationsOf(ref)).toEqual([])
    })

    it('stores no registration for access that went while it was confirmed', async () => {
      const ref = await createSpace({}, { [FRIEND]: { read: true } })
      onConfirm = async () => {
        await remove(ref, [FRIEND])
      }
      expect(await authorize(ref, FRIEND, { notify: NOTIFY })).toMatchObject(
        NOT_FOUND
      )
      expect(await registrationsOf(ref)).toEqual([])
    })
  })

  describe('allowedApps', () => {
    it('lets in only the apps it names, proven, after the account', async () => {
      const ref = await createSpace(
        { allowedApps: [APP] },
        { [FRIEND]: { read: true } }
      )
      const refused = { status: 400, body: { error: 'AppNotAuthorized' } }
      expect(await authorize(ref, FRIEND)).toMatchObject(refused)
      expect(await authorize(ref, OWNER)).toMatchObject(refused)
      expect(await authorize(ref, STRANGER)).toMatchObject(NOT_FOUND)
      expect(
        await authorize(ref, FRIEND, { clientAttestation: await attest(ref) })
      ).toMatchObject(ALLOWED)
      expect(
        await authorize(ref, STRANGER, { clientAttestation: await attest(ref) })
      ).toMatchObject(NOT_FOUND)

      await update(ref, { allowedApps: ['https://other.example/client.json'] })
      expect(
        await authorize(ref, FRIEND, { clientAttestation: await attest(ref) })
      ).toMatchObject(refused)
      await update(ref, { allowedApps: [] })
      expect(await authorize(ref, FRIEND)).toMatchObject(refused)
    })

    it('refuses a proof that is not good, whatever the policy', async () => {
      const ref = await createSpace({ publicRead: true })
      const elsewhere = new SpaceRef(LISTED, TYPE, 'x')
      const spent = await attest(ref)
      expect(
        await authorize(ref, undefined, { clientAttestation: spent })
      ).toMatchObject(ALLOWED)
      for (const clientAttestation of [
        spent,
        await attest(elsewhere),
        'junk'
      ]) {
        expect(
          await authorize(ref, undefined, { clientAttestation })
        ).toMatchObject({
          status: 400,
          body: { error: 'InvalidClientAttestation' }
        })
      }
    })

    it('takes an empty token for none, as the reference does', async () => {
      const ref = await createSpace({ publicRead: true })
      const empty = { delegationToken: '', clientAttestation: '' }
      expect(await authorize(ref, undefined, empty)).toMatchObject(ALLOWED)
      expect(
        await authorize(await createSpace(), undefined, empty)
      ).toMatchObject(NOT_FOUND)
      await update(ref, { publicRead: true, allowedApps: [APP] })
      expect(await authorize(ref, undefined, empty)).toMatchObject({
        status: 400,
        body: { error: 'AppNotAuthorized' }
      })
    })

    it('lets in an app that signs with a key it has just added to its document', async () => {
      const ref = await createSpace({ publicRead: true, allowedApps: [APP] })
      const enter = async () =>
        authorize(ref, undefined, { clientAttestation: await attest(ref) })
      const published = appJwk
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
      try {
        appJwk = { ...published, kid: 'k0' }
        expect((await enter()).status).toBe(400)
        appJwk = published
        // Not asked again at once, whoever signs.
        expect((await enter()).status).toBe(400)
        expect(calls('app.example')).toHaveLength(1)
        vi.setSystemTime(Date.now() + MINUTE)
        expect(await enter()).toMatchObject(ALLOWED)
        expect(calls('app.example')).toHaveLength(2)
      } finally {
        appJwk = published
        vi.useRealTimers()
      }
    })
  })

  describe('writing', () => {
    it('counts a member that may write as a writer, and one that may not as nothing', async () => {
      const ref = await createSpace(
        {},
        { [FRIEND]: { write: true }, [STRANGER]: { read: true } }
      )
      expect(await notifyWrite(ref, FRIEND)).toMatchObject({ status: 200 })
      expect(await notifyWrite(ref, STRANGER)).toMatchObject(FORBIDDEN)
      expect(await notifyWrite(missing(), STRANGER)).toMatchObject(FORBIDDEN)
      expect(await notifyWrite(ref, FRIEND, keys.get(STRANGER))).toMatchObject({
        status: 401
      })
      expect(await writersOf(ref)).toEqual([FRIEND])
    })

    it('lets anyone write under publicWrite but a member the list keeps out', async () => {
      const ref = await createSpace(
        { publicWrite: true },
        { [FRIEND]: { read: true } }
      )
      expect(await notifyWrite(ref, STRANGER)).toMatchObject({ status: 200 })
      expect(await notifyWrite(ref, FRIEND)).toMatchObject(FORBIDDEN)
      // Hosted here, but Spaces are not on for it.
      expect(await notifyWrite(ref, UNLISTED)).toMatchObject(FORBIDDEN)
      expect(await writersOf(ref)).toEqual([STRANGER])
      // It may write; that does not let it read.
      expect(await authorize(ref, STRANGER)).toMatchObject(NOT_FOUND)
    })

    it('decides on a member hosted here at its commit', async () => {
      const ref = await createSpace({}, { [LISTED]: { write: true } })
      await writeAs(LISTED, ref)
      expect(await writersOf(ref)).toEqual([LISTED])
      const other = await createSpace({}, { [LISTED]: { read: true } })
      // Its own copy is its own business; the space does not count it.
      await writeAs(LISTED, other)
      expect(await writersOf(other)).toEqual([])
    })

    it('ends for a member that loses it, and sync services hear of the removal', async () => {
      const ref = await createSpace(
        {},
        { [FRIEND]: { write: true }, [STRANGER]: { write: true } }
      )
      await notifyWrite(ref, FRIEND)
      await notifyWrite(ref, STRANGER)
      await authorize(ref, OWNER, { notify: NOTIFY })
      vi.mocked(safeRemoteFetch).mockClear()
      await put(ref, { [FRIEND]: { read: true } })
      await remove(ref, [STRANGER])
      expect(told()).toMatchObject(
        [FRIEND, STRANGER].map((repo) => ({
          space: ref.toString(),
          token: NOTIFY.token,
          update: { $type: 'com.atproto.space.defs#repoRemoved', repo }
        }))
      )
      expect(await writersOf(ref)).toEqual([`-${FRIEND}`, `-${STRANGER}`])
      expect(await notifyWrite(ref, FRIEND)).toMatchObject(FORBIDDEN)
      expect(await notifyWrite(ref, STRANGER)).toMatchObject(FORBIDDEN)
      // Back on the list, it is a writer once it writes.
      await put(ref, { [FRIEND]: { write: true } })
      expect(await writersOf(ref)).toEqual([`-${FRIEND}`, `-${STRANGER}`])
      await notifyWrite(ref, FRIEND)
      expect(await writersOf(ref)).toEqual([`-${STRANGER}`, FRIEND])
    })

    it('tells sync services of the published change', async () => {
      const ref = await createSpace({ publishMembers: true })
      await authorize(ref, OWNER, { notify: NOTIFY })
      vi.mocked(safeRemoteFetch).mockClear()
      await put(ref, { [FRIEND]: { read: true } })
      expect(told()).toMatchObject([
        {
          update: {
            $type: 'com.atproto.space.defs#repoWrite',
            repo: OWNER,
            repoRev: (await rowOf(ref)).rev
          }
        }
      ])
    })
  })

  describe('shares', () => {
    const at = (i: number) => ({
      notify: { endpoint: `https://sync${i}.example`, token: 't' }
    })

    it('leave a member, and the authority, calls that another cannot spend', async () => {
      const ref = await createSpace(
        { publicRead: true },
        { [FRIEND]: { read: true }, [LISTED]: { read: true } }
      )
      const statuses = async (
        did: string | undefined,
        from: number,
        count: number
      ) => {
        const out: number[] = []
        for (let i = 0; i < count; i++) {
          out.push((await authorize(ref, did, at(from + i))).status)
        }
        return out
      }
      const share = Array(PDS_SPACE_CONFIRMATIONS_PER_SHARE).fill(200)
      // Everyone who is no member shares one share, named or not.
      expect(await statuses(undefined, 0, 3)).toEqual(share.slice(0, 3))
      expect(await statuses(STRANGER, 10, 3)).toEqual([200, 200, 429])
      expect(await statuses(FRIEND, 20, share.length + 1)).toEqual([
        ...share,
        429
      ])
      expect(await statuses(LISTED, 30, share.length)).toEqual(share)
      expect(calls('confirmRegistration')).toHaveLength(
        PDS_SPACE_CONFIRMATIONS_FOR_OTHERS
      )
      expect(await statuses(OWNER, 40, 5)).toEqual(share)
    })

    it('hold the updates of strangers, whom no other writer pays for', async () => {
      const ref = await createSpace(
        { publicWrite: true },
        { [FRIEND]: { write: true } }
      )
      await spendAll('pds-space-notify-strangers', () =>
        notifyWrite(ref, STRANGER)
      )
      expect(await notifyWrite(ref, STRANGER)).toMatchObject(TOO_MANY)
      expect((await notifyWrite(ref, FRIEND)).status).toBe(200)
      expect((await notifyWrite(ref, OWNER)).status).toBe(200)
    })

    it('are not spent by a writer that is refused', async () => {
      const ref = await createSpace({}, { [FRIEND]: { write: true } })
      const consume = vi.spyOn(database, 'consumeRateLimit')
      try {
        expect(await notifyWrite(ref, STRANGER)).toMatchObject(FORBIDDEN)
        expect(
          consume.mock.calls.filter(([{ key }]) => key.includes('strangers'))
        ).toEqual([])
      } finally {
        consume.mockRestore()
      }
    })

    it('end at 2,000 writers for those the list does not name', async () => {
      const ref = await createSpace(
        { publicWrite: true },
        { [FRIEND]: { write: true } }
      )
      const { id: spaceId } = await rowOf(ref)
      const row = (i: number) => ({
        spaceId,
        writerDid: `did:plc:writer${i}`,
        repoRev: '3kaaaaaaaaaa2',
        data: Buffer.alloc(32),
        spaceRev: `2${String(i).padStart(12, '2')}`
      })
      for (let i = 0; i < MAX_PDS_SPACE_WRITERS; i += 100) {
        await db
          .insertInto('pds_space_writers')
          .values(Array.from({ length: 100 }, (_, j) => row(i + j)))
          .execute()
      }
      expect(await notifyWrite(ref, STRANGER)).toMatchObject({
        status: 400,
        body: { error: 'TooManyWriters' }
      })
      expect((await notifyWrite(ref, FRIEND)).status).toBe(200)
    })

    it('hold the updates each writer has told, so that the others’ still are', async () => {
      const ref = await createSpace(
        { publicWrite: true },
        {
          [FRIEND]: { write: true },
          [LISTED]: { write: true },
          [UNLISTED]: { write: true }
        }
      )
      expect(await authorize(ref, OWNER, { notify: NOTIFY })).toMatchObject(
        ALLOWED
      )
      // Whom the sync service hears of when each of them has written.
      const heard = async () => {
        vi.mocked(safeRemoteFetch).mockClear()
        await new Promise((resolve) => setTimeout(resolve, 2))
        await notifyWrite(ref, STRANGER)
        await notifyWrite(ref, FRIEND)
        await writeAs(LISTED, ref)
        await writeAs(OWNER, ref)
        return told().map(({ update }) => update.repo)
      }
      expect(await heard()).toEqual([STRANGER, FRIEND, LISTED, OWNER])
      const share = 'pds-space-syncer-authority-host-share'
      await spendAll(share, () => notifyWrite(ref, STRANGER))
      expect(await heard()).toEqual([FRIEND, LISTED, OWNER])
      await spendAll(share, () => notifyWrite(ref, FRIEND))
      expect(await heard()).toEqual([LISTED, OWNER])
      // All of the others' part gone, the authority goes on, and is still
      // heard about those it takes out.
      await spendAll('pds-space-syncer-authority-host-others', () =>
        writeAs(LISTED, ref)
      )
      expect(await heard()).toEqual([OWNER])
      vi.mocked(safeRemoteFetch).mockClear()
      await remove(ref, [FRIEND])
      expect(told()).toMatchObject([
        {
          update: { $type: 'com.atproto.space.defs#repoRemoved', repo: FRIEND }
        }
      ])
    })

    it('are not used up by what others registered', async () => {
      const ref = await createSpace({}, { [FRIEND]: { write: true } })
      const { id: spaceId } = await rowOf(ref)
      const others = 25
      for (let i = 0; i <= others; i++) {
        await database.putPdsSpaceNotifyRegistration({
          spaceId,
          endpoint: `https://sync${i % 5}.example`,
          token: `t${i}`,
          expiresAt: Date.now() + MINUTE,
          maxRegistrations: MAX_PDS_SPACE_REGISTRATIONS
        })
      }
      const consume = vi.spyOn(database, 'consumeRateLimit')
      try {
        await notifyWrite(ref, FRIEND)
        const spent = (name: string) =>
          consume.mock.calls
            .filter(([{ key }]) =>
              key.includes(`pds-space-syncer-${name}-hour`)
            )
            .map(([{ cost }]) => cost)
        const registered = [6, 5, 5, 5, 5]
        for (const each of ['authority-share', 'space-share']) {
          // Once an update, however many hosts hear of it.
          expect(spent(each), each).toEqual([1])
        }
        for (const all of [
          'host',
          'authority',
          'space',
          'share',
          'space-others',
          'space-calls'
        ]) {
          expect(spent(all), all).toEqual(registered)
        }
        expect(told()).toHaveLength(others + 1)
      } finally {
        consume.mockRestore()
      }
    })

    it('hold how often one account registers, however many it is live for', async () => {
      const ref = await createSpace({}, { [FRIEND]: { read: true } })
      const register = async (did: string) =>
        (await authorize(ref, did, { notify: NOTIFY })).status
      for (let i = 0; i < PDS_SPACE_REGISTRATIONS_PER_SHARE; i++) {
        expect(await register(FRIEND)).toBe(200)
      }
      expect(await register(FRIEND)).toBe(429)
      // It may still read.
      expect(await authorize(ref, FRIEND)).toMatchObject(ALLOWED)
      expect(await register(OWNER)).toBe(200)
    })

    it('keep places for the authority among the registrations', async () => {
      const ref = await createSpace({}, { [FRIEND]: { read: true } })
      const { id } = await rowOf(ref)
      const others =
        MAX_PDS_SPACE_REGISTRATIONS - PDS_SPACE_REGISTRATIONS_FOR_AUTHORITY
      const fill = async (from: number, to: number) => {
        for (let i = from; i < to; i++) {
          await database.putPdsSpaceNotifyRegistration({
            spaceId: id,
            endpoint: `https://filler${i}.example`,
            token: 't',
            expiresAt: Date.now() + MINUTE,
            maxRegistrations: MAX_PDS_SPACE_REGISTRATIONS
          })
        }
      }
      const full = { status: 400, body: { error: 'TooManyRegistrations' } }
      await fill(0, others - 1)
      // The last place, which another takes while this one is confirmed.
      onConfirm = () => fill(others, others + 1)
      expect(await authorize(ref, FRIEND, at(1))).toMatchObject(full)
      onConfirm = () => {}
      vi.mocked(safeRemoteFetch).mockClear()
      expect(await authorize(ref, FRIEND, at(1))).toMatchObject(full)
      expect(calls('confirmRegistration')).toEqual([])
      expect(await authorize(ref, OWNER, at(2))).toMatchObject(ALLOWED)
      await fill(1000, 1000 + PDS_SPACE_REGISTRATIONS_FOR_AUTHORITY)
      expect(await authorize(ref, OWNER, at(3))).toMatchObject(full)
    })

    it('hold the registrations of one address, but not the authority’s', async () => {
      const ref = await createSpace({}, { [FRIEND]: { read: true } })
      const { id } = await rowOf(ref)
      for (let i = 0; i < MAX_PDS_SPACE_REGISTRATIONS_PER_HOST; i++) {
        await database.putPdsSpaceNotifyRegistration({
          spaceId: id,
          endpoint: NOTIFY.endpoint,
          token: `filler${i}`,
          expiresAt: Date.now() + 60_000,
          maxRegistrations: 200
        })
      }
      expect(await authorize(ref, FRIEND, { notify: NOTIFY })).toMatchObject({
        status: 400,
        body: { error: 'TooManyRegistrations' }
      })
      expect(calls('confirmRegistration')).toEqual([])
      expect(await authorize(ref, FRIEND, at(1))).toMatchObject(ALLOWED)
      expect(await authorize(ref, OWNER, { notify: NOTIFY })).toMatchObject(
        ALLOWED
      )
    })
  })

  describe('once forged tokens spent the authority’s key lookups', () => {
    const later = async (ms: number) => {
      vi.setSystemTime(Date.now() + ms)
      // The list of domains lapses too.
      const { setServedDomainsForTests } =
        await import('@/lib/services/domains/servedDomainSnapshot')
      setServedDomainsForTests([TEST_DOMAIN])
    }
    const forge = async (ref: SpaceRef, iss: string) => ({
      delegationToken: await delegate(ref, iss, {
        keypair: await Secp256k1Keypair.create()
      })
    })
    const spendLookups = async () => {
      const ref = missing()
      await spendAll('pds-space-lookup-account', async () =>
        authorize(ref, undefined, await forge(ref, UNREAD))
      )
    }

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
      process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS = 'true'
      resetTrustProxyIpHeadersConfigCacheForTests()
    })
    afterEach(() => {
      vi.useRealTimers()
      delete process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS
      resetTrustProxyIpHeadersConfigCacheForTests()
    })

    it('lets in the members, writers and apps it knows, and refuses the rest alike', async () => {
      const ref = await createSpace(
        { allowedApps: [APP] },
        { [FRIEND]: { read: true, write: true } }
      )
      const enter = async () =>
        authorize(ref, FRIEND, { clientAttestation: await attest(ref) })
      expect(await enter()).toMatchObject(ALLOWED)
      // Past the ten minutes the keys are good for without asking.
      await later(11 * MINUTE)
      await spendLookups()
      vi.mocked(safeRemoteFetch).mockClear()
      expect(await enter()).toMatchObject(ALLOWED)
      expect(await notifyWrite(ref, FRIEND)).toMatchObject({ status: 200 })

      // When the account's budget is whole again is not told either.
      await later(MINUTE)
      // One whose key was never read, and a forgery in the name of one whose
      // was, about a space that is there or not.
      for (const input of [
        { delegationToken: await delegate(ref, STRANGER) },
        await forge(ref, FRIEND),
        await forge(ref, STRANGER)
      ]) {
        expect(await authorize(ref, undefined, input)).toMatchObject(TOO_MANY)
        expect(answered.get('Retry-After')).toBe('300')
        // The account's budget is not the caller's to see.
        expect(
          [...answered.keys()].filter((name) => /ratelimit/i.test(name))
        ).toEqual([])
      }
      expect(await authorize(missing(), STRANGER)).toMatchObject(TOO_MANY)
      expect(safeRemoteFetch).not.toHaveBeenCalled()

      // For an hour after the key was read.
      await later(50 * MINUTE)
      await spendLookups()
      expect(await enter()).toMatchObject(TOO_MANY)
    })

    it('does not let one address do it, nor keep its own old keys good', async () => {
      const ref = await createSpace(
        { allowedApps: [APP] },
        { [FRIEND]: { read: true } }
      )
      const from = async (ip: string, about: SpaceRef, input: object) =>
        send('POST', 'com.atproto.space.authorizeSpaceSync', {
          headers: { 'x-forwarded-for': ip },
          body: {
            space: about.toString(),
            credentialKey: reader.did(),
            ...input
          }
        })
      const enter = async (ip: string) =>
        from(ip, ref, {
          delegationToken: await delegate(ref, FRIEND),
          clientAttestation: await attest(ref)
        })
      const flood = async () => {
        const about = new SpaceRef(LISTED, TYPE, 'none')
        for (let i = 0; i < 70; i++) {
          await from('198.51.100.1', about, {
            clientAttestation: await attest(
              about,
              `https://app.example/${crypto.randomUUID()}.json`
            )
          })
        }
      }
      expect(await enter('203.0.113.9')).toMatchObject(ALLOWED)
      // Longer than an old key would do.
      await later(61 * MINUTE)
      await flood()
      expect(await enter('198.51.100.1')).toMatchObject(TOO_MANY)
      expect(await enter('203.0.113.9')).toMatchObject(ALLOWED)
      await later(11 * MINUTE)
      await flood()
      // The app's keys are remembered, but this address could read them again.
      expect(await enter('198.51.100.1')).toMatchObject(TOO_MANY)
      expect(await enter('203.0.113.9')).toMatchObject(ALLOWED)
    })
  })

  it('does the same reads for a stranger whether or not the space is there', async () => {
    const ref = await createSpace({}, { [FRIEND]: { read: true } })
    const work = async (to: SpaceRef, did?: string) => {
      const spies = (
        ['checkRateLimit', 'getPdsSpace', 'getPdsSpaceMember'] as const
      ).map((name) => vi.spyOn(database, name))
      try {
        expect(await authorize(to, did, { notify: NOTIFY })).toMatchObject(
          NOT_FOUND
        )
        return spies.map((spy) => spy.mock.calls.length)
      } finally {
        for (const spy of spies) spy.mockRestore()
      }
    }
    for (const did of [undefined, STRANGER]) {
      // Its key is remembered from here on.
      await work(ref, did)
      expect(await work(missing(), did)).toEqual(await work(ref, did))
    }
  })

  it('keeps an early revocation for a member without spending the budget of the unheld', async () => {
    const own = await createSpace({}, { [LISTED]: { read: true } })
    const spent = vi.spyOn(database, 'consumeRateLimit')
    const revoke = async (ref: SpaceRef) => {
      spent.mockClear()
      const answer = await signedCall(
        'com.atproto.space.notifyCredentialsRevoked',
        {
          iss: OWNER,
          aud: LISTED,
          body: { space: ref.toString(), credentials: [`jti-${ref.skey}`] }
        }
      )
      expect(answer.status).toBe(200)
      return spent.mock.calls.some(([{ key }]) => key.includes('unheld'))
    }
    try {
      expect(await revoke(own)).toBe(false)
      expect(await revoke(await createSpace())).toBe(true)
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('lets a member’s sync service read the authority’s records with its credential', async () => {
    const ref = await createSpace({}, { [FRIEND]: { read: true } })
    await writeAs(OWNER, ref)
    const { body } = await authorize(ref, FRIEND)
    const { headers } = await createSpaceSigHeaders({
      authorization: `Atproto-Space-Credential ${body.credential as string}`,
      audience: OWNER,
      keypair: reader
    })
    expect(
      await send('GET', 'com.atproto.space.listWriters', {
        params: { space: ref.toString() },
        headers
      })
    ).toMatchObject({ status: 200, body: { repos: [{ repo: OWNER }] } })
  })
})
