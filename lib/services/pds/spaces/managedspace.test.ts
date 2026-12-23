import { TID } from '@atproto/common'
import { P256Keypair, Secp256k1Keypair, verifySignature } from '@atproto/crypto'
import {
  createClientAttestation,
  createDelegationToken,
  spaceHostAud
} from '@atproto/space'
import { SpaceRef } from '@atproto/syntax'
import { NextRequest } from 'next/server'
import crypto from 'node:crypto'

import { POST as xrpcPost } from '@/app/xrpc/[[...nsid]]/route'
import { resetTrustProxyIpHeadersConfigCacheForTests } from '@/lib/config/trustProxyIpHeaders'
import { APP_RATE_LIMIT_KEY_PREFIX } from '@/lib/database/domains/rateLimit/types'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { NOTIFY_SPACE_REPO_UPDATE_JOB_NAME } from '@/lib/jobs/names'
import { notifySpaceRepoUpdateJob } from '@/lib/jobs/notifySpaceRepoUpdateJob'
import { MAX_PDS_SPACE_WRITERS } from '@/lib/services/pds/constants'
import { resetPdsOAuthClientCacheForTests } from '@/lib/services/pds/oauth/clientMetadata'
import {
  TEST_DOMAIN,
  TEST_ISSUER,
  TEST_PDS_HOSTNAME,
  setPdsOAuthEnv
} from '@/lib/services/pds/oauth/fixtures/testSupport'
import {
  PDS_SPACE_CHECKS_FOR_UNKNOWN_PER_CLIENT,
  PDS_SPACE_CONFIRMATIONS_PER_SHARE,
  consumePdsSpaceCheckHostRateLimit
} from '@/lib/services/pds/rateLimit'
import { createPdsRepo } from '@/lib/services/pds/repo'
import type { JobMessage } from '@/lib/services/queue/type'
import { TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { logger } from '@/lib/utils/logger'
import {
  type SafeRemoteFetchOptions,
  safeRemoteFetch
} from '@/lib/utils/safeRemoteFetch'

import { resetPdsClientKeyCacheForTests } from './clientAttestation'
import { resetPdsDidKeyCacheForTests } from './didKeys'
import { PDS_SPACE_DECISION_ROUNDS } from './managedApp'
import {
  applySpaceWrites,
  createPdsSpaceForAccount,
  deletePdsSpaceForAccount,
  putPdsSpaceMembersForAccount,
  updatePdsSpaceForAccount
} from './repo'

const holder = vi.hoisted(() => ({
  db: null as Database | null,
  jobs: [] as JobMessage[]
}))
vi.mock('@/lib/database', () => ({ getDatabase: () => holder.db }))
vi.mock('@/lib/services/queue', () => ({
  getQueue: () => ({
    publish: async (job: JobMessage) => {
      holder.jobs.push(job)
    }
  })
}))
vi.mock('@/lib/utils/safeRemoteFetch', async (importOriginal) => {
  const safeRemoteFetch = vi.fn()
  return {
    ...(await importOriginal<typeof import('@/lib/utils/safeRemoteFetch')>()),
    safeRemoteFetch,
    createSafeRemoteFetch: () => safeRemoteFetch
  }
})

const TYPE = 'com.example.test.managed'
const COLLECTION = 'com.example.note'
const MANAGEDSPACE = 'com.atproto.managedspace.policy'
const MEMBERSPACE = 'com.atproto.memberspace.policy'
const PERSONAL = { $type: 'com.atproto.personalspace.policy' }
const CHECK = 'com.atproto.managedspace.checkAccess'
const POLICY_RECORDS = 'com.atproto.space.policy'
// An app no server hosts, on the directory with no service of its own.
const PLC_MANAGER = 'did:plc:managedmanagermanagerman'
const APP = 'https://app.example/client-metadata.json'
const OWNER = 'did:plc:managedownerownerownerow'
// Hosted here and in `spaces.allowDids`.
const LISTED = 'did:plc:managedlistedlistedliste'
// Hosted here, but not in `spaces.allowDids`.
const UNLISTED = 'did:plc:managedunlistedunlistedu'
// Accounts of other servers.
const FRIEND = 'did:plc:managedfriendfriendfrien'
const STRANGER = 'did:plc:managedstrangerstrangers'
const NOTIFY = { endpoint: 'https://sync.example', token: 'notify-token' }
const NOT_FOUND = { status: 400, body: { error: 'SpaceNotFound' } }
const FORBIDDEN = {
  status: 403,
  body: {
    error: 'Forbidden',
    message: 'Repo is not authorized to write to the space'
  }
}
const UNDECIDED = {
  status: 502,
  body: { error: 'UpstreamFailure', message: 'Managing app did not answer' }
}
const TOO_MANY = { status: 429, body: { error: 'RateLimitExceeded' } }
const ALLOWED = { status: 200, body: { credential: expect.any(String) } }

type Did = `did:${string}:${string}`
type Access = { read: boolean; write: boolean }
type Reply = {
  statusCode?: number
  contentType?: string | null
  body?: unknown
}

describe('managed Spaces', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb
  const saved = process.env.ACTIVITIES_BLUESKY_PDS
  const savedKeys = process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS
  const keys = new Map<string, Secp256k1Keypair>()
  let reader: P256Keypair
  let appKey: P256Keypair
  let appJwk: Record<string, unknown>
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

  // A managing app: its DID document at `host`, the app itself at `api.<host>`.
  // Addresses found outlive a test, so each app is a new one.
  type Manager = {
    host: string
    ref: string
    grants: Record<string, Access>
    /** Answers in place of `grants`, or does something before they do. */
    onCheck: () => Promise<Reply | void> | Reply | void
    /** The address its document names. */
    endpoint: string | undefined
  }
  const managers = new Map<string, Manager>()
  const newManager = (grants: Record<string, Access> = {}): Manager => {
    const host = `manager${managers.size}.example`
    const manager: Manager = {
      host,
      ref: `did:web:${host}#access`,
      grants,
      onCheck: () => {},
      endpoint: `https://api.${host}`
    }
    managers.set(host, manager)
    return manager
  }
  const READ = { read: true, write: false }
  const WRITE = { read: false, write: true }
  const BOTH = { read: true, write: true }
  const NONE = { read: false, write: false }

  let onConfirm: () => Promise<void> | void = () => {}
  const network = async ({ url, body }: SafeRemoteFetchOptions) => {
    const { hostname, pathname, searchParams } = new URL(url)
    const reply = ({
      statusCode = 200,
      contentType = 'application/json',
      body: value
    }: Reply) => ({
      body: typeof value === 'string' ? value : JSON.stringify(value),
      bodyTruncated: false,
      headers: contentType === null ? {} : { 'content-type': contentType },
      statusCode,
      url
    })
    if (hostname === 'plc.directory') {
      const did = decodeURIComponent(pathname.split('/')[1])
      const key = keys.get(did)!.did()
      return reply({
        body: {
          did,
          rotationKeys: [key],
          verificationMethods: { atproto: key },
          alsoKnownAs: [],
          services: {}
        }
      })
    }
    if (hostname === 'app.example') {
      return reply({
        body: {
          client_id: APP,
          redirect_uris: ['https://app.example/callback'],
          response_types: ['code'],
          grant_types: ['authorization_code'],
          scope: 'atproto',
          token_endpoint_auth_method: 'private_key_jwt',
          token_endpoint_auth_signing_alg: 'ES256',
          dpop_bound_access_tokens: true,
          jwks: { keys: [appJwk] }
        }
      })
    }
    if (pathname.endsWith('confirmRegistration')) {
      await onConfirm()
      return reply({ body: { challenge: JSON.parse(body!).challenge } })
    }
    const manager = managers.get(hostname.replace(/^api\./, ''))
    if (!manager) return reply({ body: {} })
    if (pathname === '/.well-known/did.json') {
      return reply({
        body: {
          id: `did:web:${manager.host}`,
          service: [
            {
              id: '#other',
              type: 'Other',
              serviceEndpoint: 'https://other.example'
            },
            ...(manager.endpoint === undefined
              ? []
              : [
                  {
                    id: '#access',
                    type: 'ManagingApp',
                    serviceEndpoint: manager.endpoint
                  }
                ])
          ]
        }
      })
    }
    return reply(
      (await manager.onCheck()) ?? {
        body: manager.grants[searchParams.get('repo') ?? ''] ?? NONE
      }
    )
  }

  const calls = (part: string) =>
    vi
      .mocked(safeRemoteFetch)
      .mock.calls.map(([options]) => options)
      .filter(({ url }) => url.includes(part))
  // Whom each app was asked about since the last call.
  const asked = () => {
    const about = calls(CHECK).map(({ url }) => {
      const { hostname, searchParams } = new URL(url)
      return [hostname.replace(/^api\./, ''), searchParams.get('repo')]
    })
    vi.mocked(safeRemoteFetch).mockClear()
    return about
  }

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
    for (const did of [
      OWNER,
      LISTED,
      UNLISTED,
      FRIEND,
      STRANGER,
      PLC_MANAGER
    ]) {
      keys.set(did, await Secp256k1Keypair.create({ exportable: true }))
    }
    await createAccount('managedowner', OWNER)
    await createAccount('managedlisted', LISTED)
    await createAccount('managedunlisted', UNLISTED)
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
    holder.jobs.length = 0
    vi.mocked(safeRemoteFetch).mockReset()
    vi.mocked(safeRemoteFetch).mockImplementation(network as never)
  })

  afterEach(() => {
    vi.mocked(safeRemoteFetch).mockReset()
    vi.restoreAllMocks()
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

  const send = async (
    nsid: string,
    body: unknown,
    headers: Record<string, string> = {}
  ) => {
    const res = await xrpcPost(
      new NextRequest(`${TEST_ISSUER}/xrpc/${nsid}`, {
        method: 'POST',
        headers: { host: TEST_PDS_HOSTNAME, ...headers },
        body: JSON.stringify(body)
      }),
      { params: Promise.resolve({ nsid: [nsid] }) }
    )
    const text = await res.text()
    return {
      status: res.status,
      body: (text ? JSON.parse(text) : {}) as Record<string, unknown>
    }
  }

  const managedBy = (
    { ref }: Manager,
    fields: Record<string, unknown> = {}
  ) => ({ $type: MANAGEDSPACE, managingApp: ref, ...fields })

  const update = (ref: SpaceRef, policy: Record<string, unknown>) =>
    updatePdsSpaceForAccount(database, { did: OWNER, ref, policy })

  const createSpace = async (policy: Record<string, unknown>) => {
    const ref = new SpaceRef(OWNER, TYPE, `m${++skey}`)
    await createPdsSpaceForAccount(database, { did: OWNER, ref, policy })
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

  const delegate = (ref: SpaceRef, iss: string) =>
    createDelegationToken({
      iss: iss as Did,
      aud: spaceHostAud(ref.spaceDid),
      sub: ref.toString(),
      keypair: keys.get(iss)!
    })

  const attest = (ref: SpaceRef, clientId = APP) =>
    createClientAttestation({
      clientId: clientId as never,
      aud: spaceHostAud(ref.spaceDid),
      kid: 'k1',
      keypair: appKey
    })

  // Takes what is left of each budget that `spendOne` spends whose name has
  // `part`, `limit` each when given; answers how much `spendOne` takes of them.
  const spendAll = async (
    part: string,
    spendOne: () => Promise<unknown>,
    limit?: number
  ) => {
    const consume = vi.spyOn(database, 'consumeRateLimit')
    await spendOne()
    const spent = consume.mock.calls
      .map(([params]) => params)
      .filter(({ key }) => key.includes(part))
    consume.mockRestore()
    expect(spent, part).not.toEqual([])
    if (limit !== undefined) {
      expect(spent).toEqual(spent.map((params) => ({ ...params, limit })))
    }
    for (const { cost = 1, ...params } of spent) {
      await database.consumeRateLimit({ ...params, cost: params.limit - cost })
    }
    return spent.map(({ cost }) => cost)
  }

  // `did` asks to read; nobody does when it is left out.
  const authorize = async (
    ref: SpaceRef,
    did?: string,
    input: Record<string, unknown> = {},
    ip?: string
  ) =>
    send(
      'com.atproto.space.authorizeSpaceSync',
      {
        space: ref.toString(),
        credentialKey: reader.did(),
        ...(did ? { delegationToken: await delegate(ref, did) } : {}),
        ...input
      },
      ip ? { 'x-forwarded-for': ip } : {}
    )

  // The server of `did` says it wrote.
  const notifyWrite = async (ref: SpaceRef, did: string, ip?: string) => {
    const lxm = 'com.atproto.space.notifyRepoUpdate'
    const keypair = keys.get(did)!
    const now = Math.floor(Date.now() / 1000)
    const input = [
      { typ: 'JWT', alg: keypair.jwtAlg },
      {
        iat: now,
        exp: now + 60,
        iss: did,
        aud: `${ref.spaceDid}#atproto_pds`,
        lxm,
        jti: crypto.randomUUID()
      }
    ]
      .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
      .join('.')
    const signature = await keypair.sign(Buffer.from(input))
    return send(
      lxm,
      {
        space: ref.toString(),
        repo: did,
        repoRev: TID.nextStr(),
        data: { $bytes: Buffer.alloc(32, 9).toString('base64') }
      },
      {
        authorization: `Bearer ${input}.${Buffer.from(signature).toString('base64url')}`,
        'content-type': 'application/json',
        ...(ip ? { 'x-forwarded-for': ip } : {})
      }
    )
  }

  // The jobs that tell an authority of a commit, since the last call.
  const takeWriteJobs = () =>
    holder.jobs
      .splice(0)
      .filter(({ name }) => name === NOTIFY_SPACE_REPO_UPDATE_JOB_NAME)

  // --- Tests --------------------------------------------------------------

  describe('the app', () => {
    it('decides who reads, each time, but not about the authority', async () => {
      const manager = newManager({ [FRIEND]: READ, [LISTED]: WRITE })
      const { host } = manager
      const ref = await createSpace(managedBy(manager))
      expect(await authorize(ref, FRIEND)).toMatchObject(ALLOWED)
      expect(await authorize(ref, FRIEND)).toMatchObject(ALLOWED)
      expect(asked()).toEqual([
        [host, FRIEND],
        [host, FRIEND]
      ])
      expect(await authorize(ref, OWNER)).toMatchObject(ALLOWED)
      // Hosted here, where Spaces are not on for it: nobody is asked.
      expect(await authorize(ref, UNLISTED)).toMatchObject(NOT_FOUND)
      expect(asked()).toEqual([])
      const nowhere = missing()
      for (const did of [LISTED, STRANGER, undefined]) {
        const refused = await authorize(ref, did)
        expect(refused, did).toMatchObject(NOT_FOUND)
        expect(asked(), did).toEqual([[host, did ?? null]])
        expect(refused, did).toEqual(await authorize(nowhere, did))
        expect(asked(), did).toEqual([])
      }
      // It may let in a call that names no account, too.
      manager.grants[''] = READ
      expect(await authorize(ref)).toMatchObject(ALLOWED)
      // As the reference reads an answer: any success, and nothing it adds.
      manager.onCheck = () => ({
        statusCode: 201,
        contentType: 'application/json; charset=utf-8',
        body: { ...READ, more: 1 }
      })
      expect(await authorize(ref, STRANGER)).toMatchObject(ALLOWED)
      manager.onCheck = () => {}
      // What it said last is what counts.
      manager.grants[FRIEND] = NONE
      expect(await authorize(ref, FRIEND)).toMatchObject(NOT_FOUND)
    })

    it('decides who writes, and a refusal removes nobody', async () => {
      const manager = newManager({ [FRIEND]: WRITE, [STRANGER]: READ })
      const { host } = manager
      const ref = await createSpace(managedBy(manager))
      expect(await notifyWrite(ref, FRIEND)).toMatchObject({ status: 200 })
      expect(await notifyWrite(ref, STRANGER)).toMatchObject(FORBIDDEN)
      expect(asked()).toEqual([
        [host, FRIEND],
        [host, STRANGER]
      ])
      expect(await notifyWrite(ref, OWNER)).toMatchObject({ status: 200 })
      expect(await notifyWrite(ref, UNLISTED)).toMatchObject(FORBIDDEN)
      expect(await notifyWrite(missing(), STRANGER)).toMatchObject(FORBIDDEN)
      expect(asked()).toEqual([])
      manager.grants[FRIEND] = NONE
      expect(await notifyWrite(ref, FRIEND)).toMatchObject(FORBIDDEN)
      expect(await writersOf(ref)).toEqual([FRIEND, OWNER])
    })

    it('is asked as the authority, with a token good for this one question', async () => {
      const manager = newManager({ [FRIEND]: BOTH })
      const ref = await createSpace(managedBy(manager))
      await authorize(ref, FRIEND, {
        clientAttestation: await attest(ref)
      })
      await authorize(ref)
      await notifyWrite(ref, FRIEND)
      const requests = calls(CHECK)
      const space = ref.toString()
      expect(
        requests.map(({ url }) => Object.fromEntries(new URL(url).searchParams))
      ).toEqual([
        { space, repo: FRIEND, clientId: APP },
        { space },
        { space, repo: FRIEND }
      ])
      const [options] = requests
      expect(options).toMatchObject({
        method: 'GET',
        maxRedirects: 0,
        allowCrossHostRedirects: false,
        maxBodyBytes: 16 * 1024,
        reuseConnections: false
      })
      expect(options.body).toBeUndefined()
      const { origin, pathname } = new URL(options.url)
      expect(origin + pathname).toBe(
        `https://api.${manager.host}/xrpc/${CHECK}`
      )
      const [header, payload, signature] = (
        options.headers as Record<string, string>
      ).Authorization.replace('Bearer ', '').split('.')
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString())
      expect(claims).toMatchObject({
        iss: OWNER,
        aud: manager.ref,
        lxm: CHECK,
        jti: expect.any(String)
      })
      expect(claims.exp - claims.iat).toBe(60)
      expect(
        await verifySignature(
          keys.get(OWNER)!.did(),
          Buffer.from(`${header}.${payload}`),
          Buffer.from(signature, 'base64url')
        )
      ).toBe(true)
    })

    it('has 10 seconds in all, its address included', async () => {
      const manager = newManager({ [FRIEND]: BOTH })
      const ref = await createSpace(managedBy(manager))
      const deadline = new AbortController()
      const timeout = AbortSignal.timeout.bind(AbortSignal)
      const spy = vi
        .spyOn(AbortSignal, 'timeout')
        .mockImplementation((ms) =>
          ms === 10_000 ? deadline.signal : timeout(ms)
        )
      manager.onCheck = () =>
        new Promise((_, reject) => {
          deadline.signal.addEventListener('abort', () =>
            reject(deadline.signal.reason)
          )
          deadline.abort(new DOMException('late', 'TimeoutError'))
        })
      expect(await authorize(ref, FRIEND)).toEqual(UNDECIDED)
      expect(spy).toHaveBeenCalledWith(10_000)
      const [lookup, check] = calls(manager.host)
      expect(lookup.url).toContain('did.json')
      expect(lookup.signal).toBe(deadline.signal)
      expect(check.signal).toBe(deadline.signal)
    })

    const failure = (message: string, code?: string) =>
      Object.assign(new Error(message), code ? { code } : {})
    // How it fails, and whether something answered there.
    const broken: [string, (manager: Manager) => void, boolean][] = [
      ...(
        [
          ['a server error', { statusCode: 500, body: BOTH }],
          ['an error of its own', { statusCode: 403, body: BOTH }],
          ['a redirect', { statusCode: 302, body: BOTH }],
          ['words for booleans', { body: { read: 'true', write: 'true' } }],
          ['numbers for booleans', { body: { read: 1, write: 1 } }],
          ['only one of the two', { body: { read: true } }],
          ['a list', { body: [BOTH] }],
          ['nothing', { body: 'null' }],
          ['a broken object', { body: '{"read":true,"write":true' }],
          ['a page', { contentType: 'text/html', body: BOTH }],
          ['an answer of no type', { contentType: null, body: BOTH }]
        ] as [string, Reply][]
      ).map(([name, reply]): (typeof broken)[number] => [
        name,
        (manager) => {
          manager.onCheck = () => reply
        },
        true
      ]),
      ...(
        [
          ['more than it may send', 'ERR_RESPONSE_TOO_LARGE', true],
          ['a redirect it names', 'ERR_TOO_MANY_REDIRECTS', true],
          ['no connection', 'ECONNREFUSED', false],
          ['a bad certificate', 'CERT_HAS_EXPIRED', false],
          ['no answer in time', undefined, false]
        ] as const
      ).map(([name, code, isAnswered]): (typeof broken)[number] => [
        name,
        (manager) => {
          manager.onCheck = () => Promise.reject(failure(name, code))
        },
        isAnswered
      ])
    ]
    it.each(broken)(
      'refuses nobody and lets nobody in with %s',
      async (_, fail, isAnswered) => {
        const manager = newManager({ [FRIEND]: BOTH, [STRANGER]: BOTH })
        const ref = await createSpace(managedBy(manager))
        await authorize(ref, FRIEND, { notify: NOTIFY })
        await notifyWrite(ref, FRIEND)
        fail(manager)
        asked()
        for (const did of [FRIEND, STRANGER]) {
          expect(await authorize(ref, did, { notify: NOTIFY })).toEqual(
            UNDECIDED
          )
          expect(await notifyWrite(ref, did)).toEqual(UNDECIDED)
        }
        expect(await registrationsOf(ref)).toEqual([NOTIFY.token])
        expect(await writersOf(ref)).toEqual([FRIEND])
        expect(await authorize(ref, OWNER)).toMatchObject(ALLOWED)
        // The app was looked up before the first of these four, and again
        // after each that found nobody there.
        expect(calls(CHECK)).toHaveLength(4)
        expect(calls('did.json')).toHaveLength(isAnswered ? 0 : 3)
        // The failure itself is not kept.
        manager.onCheck = () => {}
        expect(await authorize(ref, STRANGER)).toMatchObject(ALLOWED)
      }
    )

    it.each([
      ['no address', undefined],
      ['no https address', 'http://api.example'],
      ['an address that is no origin', 'https://api.example/base'],
      ['a port of its own', 'https://api.example:8443'],
      ['a private address', 'https://127.0.0.1']
    ])('is not called when its document gives %s', async (_, endpoint) => {
      const manager = newManager({ [FRIEND]: BOTH })
      const ref = await createSpace(managedBy(manager))
      manager.endpoint = endpoint
      expect(await authorize(ref, FRIEND)).toEqual(UNDECIDED)
      expect(calls(CHECK)).toEqual([])
      manager.endpoint = `https://api.${manager.host}`
      expect(await authorize(ref, FRIEND)).toMatchObject(ALLOWED)
    })

    it('is not named in the log, nor is the space, when it fails', async () => {
      const info = vi.spyOn(logger, 'info').mockReturnValue(undefined)
      const manager = newManager()
      const ref = await createSpace(managedBy(manager))
      manager.onCheck = () => Promise.reject(new Error(`no ${manager.host}`))
      await authorize(ref, FRIEND)
      manager.endpoint = undefined
      await authorize(ref, FRIEND)
      const logged = JSON.stringify(info.mock.calls)
      expect(logged).toContain('did not say who may use it')
      for (const secret of [manager.host, ref.skey, 'at:', FRIEND, 'Bearer']) {
        expect(logged).not.toContain(secret)
      }
    })
  })

  it('withdraws the registration of an account the app refuses, and no other’s', async () => {
    const manager = newManager({ [FRIEND]: READ })
    const ref = await createSpace(managedBy(manager))
    expect(await authorize(ref, FRIEND, { notify: NOTIFY })).toMatchObject(
      ALLOWED
    )
    for (const did of [STRANGER, undefined]) {
      expect(await authorize(ref, did, { notify: NOTIFY })).toMatchObject(
        NOT_FOUND
      )
    }
    expect(await registrationsOf(ref)).toEqual([NOTIFY.token])
    manager.grants = {}
    expect(await authorize(ref, FRIEND, { notify: NOTIFY })).toMatchObject(
      NOT_FOUND
    )
    expect(await registrationsOf(ref)).toEqual([])
  })

  it('asks nobody about a space that is deleted', async () => {
    const ref = await createSpace(managedBy(newManager({ [FRIEND]: BOTH })))
    await deletePdsSpaceForAccount(database, { did: OWNER, ref })
    expect(await authorize(ref, FRIEND)).toMatchObject({
      status: 400,
      body: { error: 'SpaceDeleted' }
    })
    expect(await notifyWrite(ref, FRIEND)).toMatchObject(FORBIDDEN)
    expect(asked()).toEqual([])
  })

  it('lets nobody in under a stored policy it cannot read', async () => {
    const manager = newManager({ [FRIEND]: BOTH })
    const ref = await createSpace(managedBy(manager))
    await db
      .updateTable('pds_spaces')
      .set({ policy: JSON.stringify({ $type: MANAGEDSPACE, managingApp: 1 }) })
      .where('id', '=', (await rowOf(ref)).id)
      .execute()
    for (const did of [FRIEND, OWNER]) {
      expect(await authorize(ref, did)).toMatchObject(NOT_FOUND)
      expect(await notifyWrite(ref, did)).toMatchObject(FORBIDDEN)
    }
    expect(asked()).toEqual([])
  })

  describe('while the app is asked', () => {
    it('holds no lock and no transaction', async () => {
      const manager = newManager({ [FRIEND]: BOTH, [LISTED]: BOTH })
      const ref = await createSpace(managedBy(manager))
      let done = 0
      // What needs the space's row, both accounts' locks and the database.
      manager.onCheck = async () => {
        await writeAs(OWNER, ref)
        await update(ref, managedBy(manager, { publishPolicy: done % 2 === 0 }))
        await writeAs(LISTED, ref)
        done += 1
      }
      expect(await authorize(ref, FRIEND, { notify: NOTIFY })).toMatchObject(
        ALLOWED
      )
      expect(await notifyWrite(ref, FRIEND)).toMatchObject({ status: 200 })
      const [job] = takeWriteJobs()
      await notifySpaceRepoUpdateJob(database, job)
      expect(done).toBe(2)
      await writeAs(LISTED, ref)
      await notifySpaceRepoUpdateJob(database, takeWriteJobs().at(-1)!)
      expect(done).toBe(3)
      expect((await writersOf(ref)).toSorted()).toEqual(
        [FRIEND, LISTED, OWNER].toSorted()
      )
    })

    // What the owner does before the first app's answer comes back, and what
    // the call then ends in for an account that app lets in.
    const changes: [
      string,
      (ref: SpaceRef) => Promise<unknown>,
      { read: unknown; write: unknown }
    ][] = [
      [
        'to another app that refuses',
        (ref) => update(ref, managedBy(newManager())),
        { read: NOT_FOUND, write: FORBIDDEN }
      ],
      [
        'to another app that agrees',
        (ref) => update(ref, managedBy(newManager({ [FRIEND]: BOTH }))),
        { read: ALLOWED, write: { status: 200 } }
      ],
      [
        'to another app that does not answer',
        (ref) => {
          const other = newManager()
          other.onCheck = () => ({ statusCode: 500 })
          return update(ref, managedBy(other))
        },
        { read: UNDECIDED, write: UNDECIDED }
      ],
      [
        'to a member list without the account',
        (ref) => update(ref, { $type: MEMBERSPACE }),
        { read: NOT_FOUND, write: FORBIDDEN }
      ],
      [
        'to a member list with it',
        async (ref) => {
          await update(ref, { $type: MEMBERSPACE })
          await putPdsSpaceMembersForAccount(database, {
            did: OWNER,
            ref,
            members: [{ memberDid: FRIEND, canRead: true, canWrite: true }]
          })
        },
        { read: ALLOWED, write: { status: 200 } }
      ],
      [
        'to the owner alone',
        (ref) => update(ref, PERSONAL),
        { read: NOT_FOUND, write: FORBIDDEN }
      ],
      [
        'to no space at all',
        (ref) => deletePdsSpaceForAccount(database, { did: OWNER, ref }),
        {
          read: { status: 400, body: { error: 'SpaceDeleted' } },
          write: FORBIDDEN
        }
      ]
    ]
    it.each(changes)(
      'the space may go %s, and that decides',
      async (_, change, { read, write }) => {
        const setup = async () => {
          const manager = newManager({ [FRIEND]: BOTH })
          const ref = await createSpace(managedBy(manager))
          return { manager, ref }
        }
        const once = (run: () => Promise<unknown>) => {
          let ran = false
          return async () => {
            if (ran) return
            ran = true
            await run()
          }
        }
        const reading = await setup()
        reading.manager.onCheck = once(() => change(reading.ref))
        expect(await authorize(reading.ref, FRIEND)).toMatchObject(
          read as object
        )
        // The same once the app has answered, before the registration is kept.
        const registering = await setup()
        onConfirm = once(() => change(registering.ref))
        expect(
          await authorize(registering.ref, FRIEND, { notify: NOTIFY })
        ).toMatchObject(read as object)
        onConfirm = () => {}
        const row = await rowOf(registering.ref)
        expect(
          row.deletedAt === null ? await registrationsOf(registering.ref) : []
        ).toEqual(read === ALLOWED ? [NOTIFY.token] : [])

        const writing = await setup()
        writing.manager.onCheck = once(() => change(writing.ref))
        expect(await notifyWrite(writing.ref, FRIEND)).toMatchObject(
          write as object
        )
        expect(await writersOf(writing.ref)).toEqual(
          (write as { status: number }).status === 200 ? [FRIEND] : []
        )
      }
    )

    it('the space may go to a third app, which is the last to be asked', async () => {
      // Each of the first two is replaced while it is asked.
      const chain = async () => {
        const ref = await createSpace(PERSONAL)
        const last = newManager({ [FRIEND]: BOTH })
        const [second, first] = [newManager(), newManager()]
        first.onCheck = () => update(ref, managedBy(second)).then(() => {})
        second.onCheck = () => update(ref, managedBy(last)).then(() => {})
        await update(ref, managedBy(first))
        const hosts = [first, second, last].map(({ host }) => [host, FRIEND])
        return { ref, hosts }
      }
      const reading = await chain()
      expect(await authorize(reading.ref, FRIEND)).toMatchObject(ALLOWED)
      expect(asked()).toEqual(reading.hosts)
      const writing = await chain()
      expect(await notifyWrite(writing.ref, FRIEND)).toMatchObject({
        status: 200
      })
      expect(asked()).toEqual(writing.hosts)
      expect(await writersOf(writing.ref)).toEqual([FRIEND])
    })

    it('the owner may be taken down, and then nobody gets in', async () => {
      const manager = newManager({ [FRIEND]: BOTH })
      const ref = await createSpace(managedBy(manager))
      const setStatus = (status: 'active' | 'takendown') =>
        database.updatePdsRepoStatus({ did: OWNER, status })
      manager.onCheck = async () => {
        await setStatus('takendown')
      }
      try {
        expect(await authorize(ref, FRIEND)).toMatchObject({
          status: 400,
          body: { error: 'RepoTakendown' }
        })
        expect(asked()).toHaveLength(1)
        await setStatus('active')
        expect(await notifyWrite(ref, FRIEND)).toEqual(UNDECIDED)
        await setStatus('active')
        await writeAs(LISTED, ref)
        await notifySpaceRepoUpdateJob(database, takeWriteJobs()[0])
        expect(asked()).toHaveLength(2)
        expect(takeWriteJobs()).toMatchObject([{ delaySeconds: 60 }])
      } finally {
        await setStatus('active')
      }
      expect(await writersOf(ref)).toEqual([])
      manager.onCheck = () => {}
      expect(await authorize(ref, FRIEND)).toMatchObject(ALLOWED)
    })

    it('the space may go from app to app, until nobody could say', async () => {
      const ref = await createSpace(PERSONAL)
      const hop = async () => {
        const next = newManager({ [FRIEND]: BOTH })
        next.onCheck = hop
        await update(ref, managedBy(next))
      }
      await hop()
      expect(await authorize(ref, FRIEND)).toEqual(UNDECIDED)
      expect(asked()).toHaveLength(PDS_SPACE_DECISION_ROUNDS)
      expect(await notifyWrite(ref, FRIEND)).toEqual(UNDECIDED)
      expect(asked()).toHaveLength(PDS_SPACE_DECISION_ROUNDS)
      expect(await writersOf(ref)).toEqual([])
    })

    it.each([
      [2, 200, 1],
      [3, 502, 0]
    ])(
      'the space may go to %i other apps while a syncing service signs up',
      async (changes, status, stored) => {
        const apps = Array.from({ length: changes + 1 }, () =>
          newManager({ [FRIEND]: BOTH })
        )
        const ref = await createSpace(managedBy(apps[0]))
        const rest = apps.slice(1)
        const change = async () => {
          const next = rest.shift()
          if (next) await update(ref, managedBy(next))
        }
        for (const app of apps.slice(1)) app.onCheck = change
        onConfirm = change
        expect(await authorize(ref, FRIEND, { notify: NOTIFY })).toMatchObject({
          status
        })
        expect(asked()).toHaveLength(PDS_SPACE_DECISION_ROUNDS)
        expect(await registrationsOf(ref)).toHaveLength(stored)
      }
    )
  })

  it.each(['takendown', 'deactivated'] as const)(
    'asks nobody for an owner that is %s, and leaves the write for later',
    async (status) => {
      const manager = newManager({ [FRIEND]: BOTH, [LISTED]: BOTH })
      const ref = await createSpace(managedBy(manager))
      const list = await createSpace({ $type: MEMBERSPACE })
      await putPdsSpaceMembersForAccount(database, {
        did: OWNER,
        ref: list,
        members: [{ memberDid: FRIEND, canRead: true, canWrite: true }]
      })
      await writeAs(LISTED, ref)
      const [job] = takeWriteJobs()
      await database.updatePdsRepoStatus({ did: OWNER, status })
      const consume = vi.spyOn(database, 'consumeRateLimit')
      try {
        // Costs a stranger what a space that is not there costs.
        const checks = () => {
          const spent = consume.mock.calls.filter(([{ key }]) =>
            key.includes('space-check')
          ).length
          consume.mockClear()
          return spent
        }
        expect(await notifyWrite(ref, FRIEND)).toEqual(UNDECIDED)
        const spent = checks()
        expect(spent).toBeGreaterThan(0)
        expect(await notifyWrite(missing(), FRIEND)).toMatchObject(FORBIDDEN)
        expect(checks()).toBe(spent)
        await notifySpaceRepoUpdateJob(database, job)
        expect(asked()).toEqual([])
        // A space with a list needs nobody's word, and goes on.
        expect(await notifyWrite(list, FRIEND)).toMatchObject({ status: 200 })
      } finally {
        consume.mockRestore()
        await database.updatePdsRepoStatus({ did: OWNER, status: 'active' })
      }
      expect(await writersOf(ref)).toEqual([])
      const [later] = takeWriteJobs()
      expect(later).toMatchObject({ delaySeconds: 60 })
      await notifySpaceRepoUpdateJob(database, later)
      expect(await notifyWrite(ref, FRIEND)).toMatchObject({ status: 200 })
      expect(await writersOf(ref)).toEqual([LISTED, FRIEND])
    }
  )

  it('takes 2,000 writers, whomever the app lets in', async () => {
    const ref = await createSpace(
      managedBy(newManager({ [FRIEND]: BOTH, [STRANGER]: BOTH }))
    )
    expect(await notifyWrite(ref, FRIEND)).toMatchObject({ status: 200 })
    const { id: spaceId } = await rowOf(ref)
    for (let i = 1; i < MAX_PDS_SPACE_WRITERS; i += 100) {
      const length = Math.min(100, MAX_PDS_SPACE_WRITERS - i)
      await db
        .insertInto('pds_space_writers')
        .values(
          Array.from({ length }, (_, j) => ({
            spaceId,
            writerDid: `did:plc:writer${i + j}`,
            repoRev: '3kaaaaaaaaaa2',
            data: Buffer.alloc(32),
            spaceRev: `2${String(i + j).padStart(12, '2')}`
          }))
        )
        .execute()
    }
    expect(await notifyWrite(ref, STRANGER)).toMatchObject({
      status: 400,
      body: { error: 'TooManyWriters' }
    })
    expect(await notifyWrite(ref, FRIEND)).toMatchObject({ status: 200 })
    expect(await notifyWrite(ref, OWNER)).toMatchObject({ status: 200 })
  })

  describe('checks', () => {
    it('are left to the accounts the app knows when strangers spent theirs', async () => {
      const manager = newManager({ [FRIEND]: BOTH })
      const ref = await createSpace(managedBy(manager))
      await authorize(ref, FRIEND)
      await spendAll('pds-space-check-authority-unknown', () =>
        authorize(ref, STRANGER)
      )
      asked()
      // Also about a space that is not there, or has no app.
      const others = [
        ref,
        missing(),
        await createSpace(PERSONAL),
        await createSpace({ $type: MEMBERSPACE })
      ]
      for (const space of others) {
        expect(await authorize(space, STRANGER)).toMatchObject(TOO_MANY)
        expect(await authorize(space)).toMatchObject(TOO_MANY)
        expect(await notifyWrite(space, STRANGER)).toMatchObject(TOO_MANY)
      }
      expect(asked()).toEqual([])
      expect(await authorize(ref, FRIEND)).toMatchObject(ALLOWED)
      expect(await notifyWrite(ref, FRIEND)).toMatchObject({ status: 200 })
      expect(await authorize(ref, OWNER)).toMatchObject(ALLOWED)
      expect(await notifyWrite(ref, OWNER)).toMatchObject({ status: 200 })
      // An account the app has turned away is a stranger again.
      manager.grants = {}
      expect(await authorize(ref, FRIEND)).toMatchObject(NOT_FOUND)
      expect(await authorize(ref, FRIEND)).toMatchObject(TOO_MANY)
    })

    it('of one account do not use up another’s', async () => {
      const manager = newManager({ [FRIEND]: BOTH, [STRANGER]: BOTH })
      const ref = await createSpace(managedBy(manager))
      await authorize(ref, FRIEND)
      await authorize(ref, STRANGER)
      await spendAll('pds-space-check-space-share', () =>
        authorize(ref, FRIEND)
      )
      expect(await authorize(ref, FRIEND)).toMatchObject(TOO_MANY)
      expect(await authorize(ref, STRANGER)).toMatchObject(ALLOWED)

      // Nor may it do so over all of the owner's spaces.
      const [one, two] = [
        await createSpace(managedBy(manager)),
        await createSpace(managedBy(manager))
      ]
      for (const space of [one, two]) await authorize(space, STRANGER)
      await spendAll(
        'pds-space-check-authority-share',
        () => authorize(one, STRANGER),
        1_000
      )
      expect(await authorize(two, STRANGER)).toMatchObject(TOO_MANY)
      await authorize(two, LISTED)
      manager.grants[LISTED] = BOTH
      expect(await authorize(two, LISTED)).toMatchObject(ALLOWED)
    })

    it('of one address do not use up the other strangers’', async () => {
      process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS = 'true'
      resetTrustProxyIpHeadersConfigCacheForTests()
      try {
        const ref = await createSpace(managedBy(newManager()))
        const nowhere = missing()
        const [flood, other] = ['198.51.100.1', '203.0.113.9']
        const reads = (about: SpaceRef) => (ip: string) =>
          authorize(about, STRANGER, {}, ip)
        const writes = (about: SpaceRef) => (ip: string) =>
          notifyWrite(about, STRANGER, ip)
        for (const [from, refused] of [
          [reads(ref), NOT_FOUND],
          [writes(ref), FORBIDDEN],
          [reads(nowhere), NOT_FOUND],
          [writes(nowhere), FORBIDDEN]
        ] as const) {
          await database.deleteRateLimits({
            keyPrefix: APP_RATE_LIMIT_KEY_PREFIX
          })
          await spendAll('pds-space-check-client', () => from(flood), 200)
          expect(await from(flood)).toMatchObject(TOO_MANY)
          expect(await from(other)).toMatchObject(refused)
        }
        expect(calls(CHECK).length).toBeLessThan(
          PDS_SPACE_CHECKS_FOR_UNKNOWN_PER_CLIENT
        )
      } finally {
        delete process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS
        resetTrustProxyIpHeadersConfigCacheForTests()
      }
    })

    it('hold the calls to one host over every space, strangers to a part', async () => {
      const manager = newManager({ [FRIEND]: BOTH })
      const ref = await createSpace(managedBy(manager))
      await authorize(ref, FRIEND)
      await spendAll('pds-space-check-host-unknown', () =>
        authorize(ref, STRANGER)
      )
      asked()
      // Not a 429: the app is there for others, and so is the space.
      expect(await authorize(ref, STRANGER)).toEqual(UNDECIDED)
      expect(calls(CHECK)).toEqual([])
      expect(await authorize(ref, FRIEND)).toMatchObject(ALLOWED)
      await spendAll('pds-space-check-host-hour', () => authorize(ref, FRIEND))
      asked()
      expect(await authorize(ref, FRIEND)).toEqual(UNDECIDED)
      expect(calls(CHECK)).toEqual([])
    })

    it('pay for the lookup of the app too, at the host that is asked', async () => {
      const spendHost = (host: string) =>
        spendAll('pds-space-check-host-unknown', () =>
          consumePdsSpaceCheckHostRateLimit(database, { host, isKnown: false })
        )
      const manager = newManager({ [FRIEND]: BOTH })
      await spendHost(manager.host)
      const ref = await createSpace(managedBy(manager))
      expect(await authorize(ref, FRIEND)).toEqual(UNDECIDED)
      expect(calls(manager.host)).toEqual([])

      // The app itself is another host.
      const other = newManager({ [FRIEND]: BOTH })
      await spendHost(`api.${other.host}`)
      const unasked = await createSpace(managedBy(other))
      for (let i = 0; i < 2; i += 1) {
        expect(await authorize(unasked, FRIEND)).toEqual(UNDECIDED)
      }
      expect(calls(CHECK)).toEqual([])
      // That the budget is spent says nothing of where the app is.
      expect(calls('did.json')).toHaveLength(1)

      const listed = await createSpace({
        $type: MANAGEDSPACE,
        managingApp: `${PLC_MANAGER}#access`
      })
      const lookups = () => calls(PLC_MANAGER).length
      expect(await authorize(listed, FRIEND)).toEqual(UNDECIDED)
      expect(lookups()).toBe(1)
      await spendHost('plcDirectory')
      expect(await authorize(listed, FRIEND)).toEqual(UNDECIDED)
      expect(lookups()).toBe(1)
    })

    it('cost a refused stranger the same, wherever it was refused', async () => {
      const spent = async (work: () => Promise<unknown>) => {
        const consume = vi.spyOn(database, 'consumeRateLimit')
        const look = vi.spyOn(database, 'checkRateLimit')
        await work()
        const names = consume.mock.calls
          .map(([{ key }]) => /pds-space-check-[a-z-]+/.exec(key)?.[0])
          .filter((name) => name && !name.includes('host'))
        // The calls to an app are what is different, and paid for apart.
        const looks = look.mock.calls.filter(
          ([{ key }]) => !key.includes('pds-space-check-host')
        ).length
        consume.mockRestore()
        look.mockRestore()
        return { names, looks }
      }
      const managed = await createSpace(managedBy(newManager()))
      for (const did of [STRANGER, undefined]) {
        await authorize(managed, did)
        const asIs = await spent(() => authorize(managed, did))
        expect(asIs.names.length).toBeGreaterThan(0)
        for (const other of [
          missing(),
          await createSpace(PERSONAL),
          await createSpace({ $type: MEMBERSPACE })
        ]) {
          expect(await spent(() => authorize(other, did))).toEqual(asIs)
        }
      }
      await notifyWrite(managed, STRANGER)
      const asIs = await spent(() => notifyWrite(managed, STRANGER))
      expect(asIs.names.length).toBeGreaterThan(0)
      expect(await spent(() => notifyWrite(missing(), STRANGER))).toEqual(asIs)
    })
  })

  it('gives each account the app lets in a share of the space of its own', async () => {
    const ref = await createSpace(
      managedBy(newManager({ [FRIEND]: BOTH, [LISTED]: BOTH }))
    )
    const register = async (did: string, i: number) =>
      (
        await authorize(ref, did, {
          notify: { endpoint: `https://sync${i}.example`, token: 't' }
        })
      ).status
    for (let i = 0; i < PDS_SPACE_CONFIRMATIONS_PER_SHARE; i += 1) {
      expect(await register(FRIEND, i)).toBe(200)
    }
    expect(await register(FRIEND, 100)).toBe(429)
    expect(await register(LISTED, 101)).toBe(200)
    // Nor does a writer draw on what an open member list leaves to strangers.
    const consume = vi.spyOn(database, 'consumeRateLimit')
    expect(await notifyWrite(ref, FRIEND)).toMatchObject({ status: 200 })
    expect(
      consume.mock.calls.filter(([{ key }]) => key.includes('strangers'))
    ).toEqual([])
  })

  describe('a commit of an account hosted here', () => {
    const run = (job: JobMessage) => notifySpaceRepoUpdateJob(database, job)

    it('stands at once, and a job asks whether the space counts it', async () => {
      const manager = newManager({ [LISTED]: WRITE })
      const ref = await createSpace(managedBy(manager))
      await writeAs(LISTED, ref)
      expect(await rowOf(ref, LISTED)).toMatchObject({
        rev: expect.any(String)
      })
      expect(asked()).toEqual([])
      expect(await writersOf(ref)).toEqual([])
      const [job, ...others] = takeWriteJobs()
      expect(others).toEqual([])
      expect(JSON.stringify(job)).not.toContain(ref.skey)
      await run(job)
      expect(asked()).toEqual([[manager.host, LISTED]])
      expect(await writersOf(ref)).toEqual([LISTED])
      expect(takeWriteJobs()).toEqual([])

      // One the app refuses is not told of, and not asked about again.
      manager.grants = {}
      const refusing = await createSpace(managedBy(manager))
      await writeAs(LISTED, refusing)
      await run(takeWriteJobs()[0])
      expect(asked()).toHaveLength(1)
      expect(await writersOf(refusing)).toEqual([])
      expect(takeWriteJobs()).toEqual([])
      // The authority's own needs no app.
      await writeAs(OWNER, ref)
      expect(takeWriteJobs()).toEqual([])
      expect((await writersOf(ref)).toSorted()).toEqual(
        [LISTED, OWNER].toSorted()
      )
    })

    it('is asked about again later while the app does not answer or is asked too often', async () => {
      const manager = newManager({ [LISTED]: WRITE })
      const ref = await createSpace(managedBy(manager))
      await writeAs(LISTED, ref)
      const [first] = takeWriteJobs()
      manager.onCheck = () => ({ statusCode: 503 })
      await run(first)
      const [second, ...others] = takeWriteJobs()
      expect(others).toEqual([])
      expect(second).toMatchObject({ data: first.data, delaySeconds: 60 })
      expect(await writersOf(ref)).toEqual([])

      manager.onCheck = () => {}
      await spendAll('pds-space-check-space-unknown', async () =>
        authorize(ref, STRANGER)
      )
      await run(second)
      const [third] = takeWriteJobs()
      expect(third).toMatchObject({ delaySeconds: 60 })
      await database.deleteRateLimits({ keyPrefix: APP_RATE_LIMIT_KEY_PREFIX })
      await run(third)
      expect(await writersOf(ref)).toEqual([LISTED])
      expect(takeWriteJobs()).toEqual([])
    })
  })

  describe('the policy', () => {
    it('forgets the members of the list it replaces, and the reverse', async () => {
      const manager = newManager()
      const ref = await createSpace({
        $type: MEMBERSPACE,
        publishMembers: true
      })
      await putPdsSpaceMembersForAccount(database, {
        did: OWNER,
        ref,
        members: [{ memberDid: FRIEND, canRead: true, canWrite: true }]
      })
      expect(await authorize(ref, FRIEND)).toMatchObject(ALLOWED)
      await update(ref, managedBy(manager))
      expect(await recordsOf(ref)).toEqual([])
      expect(await authorize(ref, FRIEND)).toMatchObject(NOT_FOUND)
      expect(asked()).toHaveLength(1)
      await expect(
        putPdsSpaceMembersForAccount(database, {
          did: OWNER,
          ref,
          members: [{ memberDid: FRIEND, canRead: true, canWrite: true }]
        })
      ).rejects.toMatchObject({ code: 'PolicyMismatch' })
      manager.grants[FRIEND] = BOTH
      expect(await authorize(ref, FRIEND)).toMatchObject(ALLOWED)
      await update(ref, { $type: MEMBERSPACE })
      expect(await authorize(ref, FRIEND)).toMatchObject(NOT_FOUND)
      await update(ref, managedBy(manager))
      await update(ref, PERSONAL)
      expect(await authorize(ref, FRIEND)).toMatchObject(NOT_FOUND)
    })

    it('is shown to the readers as a record while it says so', async () => {
      const manager = newManager()
      const ref = await createSpace(managedBy(manager, { publishPolicy: true }))
      const published = [`${POLICY_RECORDS}/self`]
      expect(await recordsOf(ref)).toEqual(published)
      const { rev } = await rowOf(ref)
      await update(ref, managedBy(newManager(), { publishPolicy: true }))
      expect(await recordsOf(ref)).toEqual(published)
      expect((await rowOf(ref)).rev! > rev!).toBe(true)
      await update(ref, managedBy(manager))
      expect(await recordsOf(ref)).toEqual([])
      await update(ref, managedBy(manager, { publishPolicy: true }))
      await update(ref, PERSONAL)
      expect(await recordsOf(ref)).toEqual([])
    })
  })
})
