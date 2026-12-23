import { P256Keypair, Secp256k1Keypair } from '@atproto/crypto'
import { jsonToLex } from '@atproto/lex-json'
import {
  COMMIT_MAC_PROFILE,
  createDelegationToken,
  createSpaceCredential,
  createSpaceSigHeaders,
  encapsulate,
  formatMacRequest,
  parseSpaceToken,
  spaceHostAud,
  verifyRepoStarFull,
  verifySpaceToken
} from '@atproto/space'
import { SpaceRef } from '@atproto/syntax'
import { NextRequest } from 'next/server'
import crypto from 'node:crypto'

import { GET as xrpcGet, POST as xrpcPost } from '@/app/xrpc/[[...nsid]]/route'
import { getPdsSessionKeys } from '@/lib/config/blueskyPds'
import { APP_RATE_LIMIT_KEY_PREFIX } from '@/lib/database/domains/rateLimit/types'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import {
  createAppPassword,
  verifyAppPassword
} from '@/lib/services/pds/appPasswords'
import { MAX_PDS_SPACE_REGISTRATIONS } from '@/lib/services/pds/constants'
import { signOAuthAccessToken } from '@/lib/services/pds/oauth/accessToken'
import {
  TEST_DOMAIN,
  TEST_ISSUER,
  TEST_PDS_HOSTNAME,
  currentDpopNonce,
  generateDpopKey,
  makeDpopProof,
  setPdsOAuthEnv
} from '@/lib/services/pds/oauth/fixtures/testSupport'
import { PDS_SPACE_CONFIRMATIONS_PER_SPACE } from '@/lib/services/pds/rateLimit'
import { createPdsRepo } from '@/lib/services/pds/repo'
import { createPdsSession } from '@/lib/services/pds/sessions'
import { TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { logger } from '@/lib/utils/logger'
import {
  type SafeRemoteFetchOptions,
  safeRemoteFetch
} from '@/lib/utils/safeRemoteFetch'

import { resetPdsDidKeyCacheForTests } from './didKeys'
import {
  applySpaceWrites,
  clearSpaceRecords,
  createPdsSpaceForAccount,
  deletePdsSpaceForAccount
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

const TYPE = 'com.example.test.space'
const COLLECTION = 'com.example.note'
const POLICY = { $type: 'com.atproto.personalspace.policy' }
const CLIENT_ID = 'https://app.example/client-metadata.json'
const OWNER = 'did:plc:spacehostownerownerowner'
// Hosted and in `spaces.allowDids`; not the authority of OWNER's spaces.
const LISTED = 'did:plc:spacehostlistedlistedlis'
// Hosted, with a space of its own, but not in `spaces.allowDids`.
const UNLISTED = 'did:plc:spacehostunlistedunliste'
const ABSENT = 'did:plc:spacehostabsentabsentabs'
const REMOTE = 'did:plc:spacehostremoteremoterem'
const NOTIFY = { endpoint: 'https://sync.example', token: 'notify-token' }

type Did = `did:${string}:${string}`
type Answer = {
  status: number
  headers: Headers
  bytes: Uint8Array
  body: Record<string, unknown>
}

describe('Spaces hosting', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb
  const saved = process.env.ACTIVITIES_BLUESKY_PDS
  const savedKeys = process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS
  const signingKeys = new Map<string, Secp256k1Keypair>()
  let reader: P256Keypair
  let skey = 0

  const spacesOn = (allowDids: string[] = [OWNER, LISTED, ABSENT]) =>
    setPdsOAuthEnv({ spaces: { enabled: true, allowDids } })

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
    const signingKey = await Secp256k1Keypair.create({ exportable: true })
    signingKeys.set(did, signingKey)
    await createPdsRepo(database, {
      did,
      actorId: actor.id,
      domain: TEST_DOMAIN,
      handle: `${username}.${TEST_PDS_HOSTNAME}`,
      signingKey
    })
  }

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    holder.db = database
    spacesOn()
    await database.createServedDomain({
      domain: TEST_DOMAIN,
      status: 'on',
      blueskyHostingPolicy: 'everyone',
      blueskyClientSignIn: true
    })
    const { setServedDomainsForTests } =
      await import('@/lib/services/domains/servedDomainSnapshot')
    setServedDomainsForTests([TEST_DOMAIN])
    await createAccount('hostowner', OWNER)
    await createAccount('hostlisted', LISTED)
    await createAccount('hostunlisted', UNLISTED)
    for (const did of [ABSENT, REMOTE]) {
      signingKeys.set(did, await Secp256k1Keypair.create())
    }
    reader = await P256Keypair.create()
  })

  beforeEach(() => {
    spacesOn()
    vi.mocked(safeRemoteFetch).mockReset()
    vi.mocked(safeRemoteFetch).mockRejectedValue(new Error('no network'))
  })

  afterEach(() => {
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

  const send = async (
    method: 'GET' | 'POST',
    name: string,
    {
      params = {},
      headers = {},
      body
    }: {
      params?: Record<string, string>
      headers?: Record<string, string>
      body?: unknown
    }
  ): Promise<Answer> => {
    const nsid = `com.atproto.space.${name}`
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
    const bytes = new Uint8Array(await res.arrayBuffer())
    return {
      status: res.status,
      headers: res.headers,
      bytes,
      body: res.headers.get('content-type')?.includes('json')
        ? JSON.parse(Buffer.from(bytes).toString('utf8'))
        : {}
    }
  }

  const fullScope = (did: string) =>
    `atproto space:${TYPE}?authority=${did}&collection=${COLLECTION}&manage=update`

  // An OAuth session of an app `did` granted `scope`, as a `call` function.
  const signIn = async (did: string, scope = fullScope(did)) => {
    const key = await generateDpopKey()
    const id = `host-${crypto.randomBytes(8).toString('hex')}`
    const expiresAt = Date.now() + 600_000
    await database.createPdsOAuthSession({
      id,
      did,
      domain: TEST_DOMAIN,
      clientId: CLIENT_ID,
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
      clientId: CLIENT_ID,
      sessionId: id,
      jkt: key.jkt
    })
    return async (
      method: 'GET' | 'POST',
      name: string,
      input: { params?: Record<string, string>; body?: unknown } = {}
    ) =>
      send(method, name, {
        ...input,
        headers: {
          authorization: `DPoP ${accessToken}`,
          dpop: await makeDpopProof({
            key,
            method,
            url: `${TEST_ISSUER}/xrpc/com.atproto.space.${name}`,
            nonce: currentDpopNonce(),
            accessToken
          })
        }
      })
  }

  const createSpace = async (did: string = OWNER) => {
    const ref = new SpaceRef(did as never, TYPE as never, `s${++skey}` as never)
    await createPdsSpaceForAccount(database, { did, ref, policy: POLICY })
    return ref
  }

  const write = (ref: SpaceRef, text: string) =>
    applySpaceWrites(database, {
      did: ref.spaceDid,
      ref,
      writes: [{ action: 'create', collection: COLLECTION, record: { text } }]
    })

  const spaceIdOf = async (ref: SpaceRef) =>
    (await database.getPdsSpace({ did: ref.spaceDid, uri: ref.toString() }))!.id

  const delegate = (
    ref: SpaceRef,
    {
      iss = ref.spaceDid,
      aud = spaceHostAud(ref.spaceDid),
      sub = ref.toString(),
      keypair = signingKeys.get(iss)!,
      expiresInSec
    }: {
      iss?: string
      aud?: string
      sub?: string
      keypair?: Secp256k1Keypair
      expiresInSec?: number
    } = {}
  ) =>
    createDelegationToken({
      iss: iss as Did,
      aud: aud as never,
      sub: sub as never,
      keypair,
      expiresInSec
    })

  const authorize = async (
    ref: SpaceRef | string,
    input: Record<string, unknown> = {}
  ) =>
    send('POST', 'authorizeSpaceSync', {
      body: {
        space: ref.toString(),
        credentialKey: reader.did(),
        ...(typeof ref === 'string' || 'delegationToken' in input
          ? {}
          : { delegationToken: await delegate(ref) }),
        ...input
      }
    })

  const credentialHeaders = async (credential: string, audience: string) =>
    (
      await createSpaceSigHeaders({
        authorization: `Atproto-Space-Credential ${credential}`,
        audience: audience as Did,
        keypair: reader
      })
    ).headers

  const listWriters = async (
    ref: SpaceRef,
    params: Record<string, string> = {},
    {
      credential,
      audience = ref.spaceDid
    }: { credential?: string; audience?: string } = {}
  ) =>
    send('GET', 'listWriters', {
      params: { space: ref.toString(), ...params },
      headers: await credentialHeaders(
        credential ??
          (await createSpaceCredential({
            iss: ref.spaceDid,
            sub: ref.toString(),
            keyId: reader.did() as Did,
            keypair: signingKeys.get(ref.spaceDid)!
          })),
        audience
      )
    })

  const registrations = async (ref: SpaceRef) =>
    db
      .selectFrom('pds_space_notify_registrations')
      .selectAll()
      .where('spaceId', '=', await spaceIdOf(ref))
      .execute()

  // The endpoint echoes each challenge.
  const echo = async ({ url, body }: SafeRemoteFetchOptions) => ({
    body: JSON.stringify({ challenge: JSON.parse(body!).challenge }),
    bodyTruncated: false,
    headers: {},
    statusCode: 200,
    url
  })

  const calls = () => vi.mocked(safeRemoteFetch).mock.calls.map(([o]) => o)

  const setStatus = (
    did: string,
    status: 'active' | 'deactivated' | 'takendown'
  ) => database.updatePdsRepoStatus({ did, status })

  describe('from a session to a verified read', () => {
    it('gives a sync service a credential the space’s reads and writers accept', async () => {
      const owner = await signIn(OWNER)
      const ref = await createSpace()
      const space = ref.toString()
      await write(ref, 'first')
      await write(ref, 'second')

      const delegation = await owner('GET', 'getDelegationToken', {
        params: { space }
      })
      expect(delegation).toMatchObject({
        status: 200,
        body: { token: expect.any(String) }
      })
      expect(delegation.headers.get('cache-control')).toBe('private, no-store')
      const token = delegation.body.token as string
      expect(parseSpaceToken('delegation', token).payload).toMatchObject({
        iss: OWNER,
        sub: space,
        aud: `${OWNER}#atproto_pds`
      })

      const authorized = await authorize(ref, { delegationToken: token })
      expect(authorized).toMatchObject({
        status: 200,
        body: {
          credential: expect.any(String),
          spaceRev: expect.stringMatching(/^[2-7a-z]{13}$/)
        }
      })
      expect(authorized.headers.get('cache-control')).toBe('private, no-store')
      const credential = authorized.body.credential as string
      const { payload } = await verifySpaceToken('credential', credential, {
        sub: space,
        getSigningKey: async () => signingKeys.get(OWNER)!.did()
      })
      expect(payload).toMatchObject({
        iss: OWNER,
        cnf: { kid: reader.did() }
      })
      expect(payload.exp - payload.iat!).toBe(600)

      const mac = await encapsulate(
        (await database.getPdsRepoKemKey({ did: OWNER }))!.kemKeyDid as Did
      )
      const star = await send('GET', 'getRepo', {
        params: { space, repo: OWNER },
        headers: {
          ...(await credentialHeaders(credential, OWNER)),
          'accept-signature': formatMacRequest(COMMIT_MAC_PROFILE, mac.keyShare)
        }
      })
      expect(star.status).toBe(200)
      const repo = await verifyRepoStarFull([star.bytes], {
        ...mac,
        headers: star.headers,
        space: space as never,
        repo: OWNER
      })
      expect(repo.records).toHaveLength(2)

      const writers = await listWriters(ref, {}, { credential })
      expect(writers.status).toBe(200)
      expect(writers.headers.get('cache-control')).toBe('private, no-store')
      expect(jsonToLex(writers.body as never)).toEqual({
        cursor: authorized.body.spaceRev,
        repos: [
          {
            $type: 'com.atproto.space.defs#repoWrite',
            repo: OWNER,
            repoRev: repo.commit.rev,
            data: new Uint8Array(repo.commit.data),
            spaceRev: authorized.body.spaceRev
          }
        ]
      })
      // Nothing here asks the network.
      expect(calls()).toEqual([])
    })

    it('answers a space nobody wrote to with a credential and no spaceRev', async () => {
      const ref = await createSpace()
      const authorized = await authorize(ref)
      expect(authorized.status).toBe(200)
      expect(Object.keys(authorized.body)).toEqual(['credential'])
      expect((await listWriters(ref)).body).toEqual({ repos: [] })
    })
  })

  describe('getDelegationToken', () => {
    it('names any authority the session may read, here or not', async () => {
      const session = await signIn(OWNER, fullScope(REMOTE))
      const foreign = `at:space/${REMOTE}/${TYPE}/theirs`
      const answer = await session('GET', 'getDelegationToken', {
        params: { space: foreign }
      })
      expect(answer.status).toBe(200)
      const { payload } = await verifySpaceToken(
        'delegation',
        answer.body.token as string,
        {
          aud: `${REMOTE}#atproto_pds`,
          sub: foreign,
          getSigningKey: async (iss) => signingKeys.get(iss)!.did()
        }
      )
      expect(payload.iss).toBe(OWNER)
      expect(payload.exp - payload.iat!).toBe(60)
      expect(calls()).toEqual([])
    })

    it('refuses a session that may not read the space, and one that is not an app’s', async () => {
      const ref = await createSpace()
      const params = { space: ref.toString() }
      for (const scope of [
        fullScope(REMOTE),
        `${fullScope(OWNER)}&action=create`,
        `${fullScope(OWNER)}&action=read_self`,
        'atproto transition:generic'
      ]) {
        const session = await signIn(OWNER, scope)
        expect(
          await session('GET', 'getDelegationToken', { params }),
          scope
        ).toMatchObject({ status: 403, body: { error: 'InsufficientScope' } })
      }
      const { password } = await createAppPassword({
        database,
        did: OWNER,
        name: 'spaces',
        privileged: true
      })
      const { accessJwt } = await createPdsSession({
        database,
        domain: TEST_DOMAIN,
        appPassword: (await verifyAppPassword({
          database,
          did: OWNER,
          password
        }))!
      })
      expect(
        await send('GET', 'getDelegationToken', {
          params,
          headers: { authorization: `Bearer ${accessJwt}` }
        })
      ).toMatchObject({ status: 400, body: { error: 'InvalidToken' } })
    })

    it('refuses an authority DID over 512 characters, a malformed space and a spent budget', async () => {
      const long = `did:web:${'a'.repeat(505)}`
      const session = await signIn(OWNER, fullScope('*'))
      for (const space of [`at:space/${long}/${TYPE}/x`, 'at://nope']) {
        expect(
          await session('GET', 'getDelegationToken', { params: { space } })
        ).toMatchObject({ status: 400, body: { error: 'InvalidRequest' } })
      }
      const consume = spendAll(':pds-space-token-')
      expect(
        await session('GET', 'getDelegationToken', {
          params: { space: (await createSpace()).toString() }
        })
      ).toMatchObject({ status: 429, body: { error: 'RateLimitExceeded' } })
      expect(consume).toHaveBeenCalled()
    })

    it('is for an active account alone', async () => {
      const ref = await createSpace()
      const session = await signIn(OWNER)
      await setStatus(OWNER, 'deactivated')
      try {
        const answer = await session('GET', 'getDelegationToken', {
          params: { space: ref.toString() }
        })
        expect(answer.status).toBeGreaterThanOrEqual(400)
        expect(answer.body.token).toBeUndefined()
      } finally {
        await setStatus(OWNER, 'active')
      }
    })
  })

  // Every budget whose key holds `part` is spent; the others are as they are.
  const spendAll = (part: string) => {
    const real = database.consumeRateLimit.bind(database)
    return vi
      .spyOn(database, 'consumeRateLimit')
      .mockImplementation((params) =>
        params.key.includes(part)
          ? Promise.resolve({
              allowed: false,
              retryAfterSeconds: 9,
              limit: params.limit,
              remaining: 0,
              resetAt: Date.now() + 9000,
              durationSeconds: 300
            })
          : real(params)
      )
  }

  describe('authorizeSpaceSync', () => {
    it('spends a delegation token, so a replayed one is refused', async () => {
      const ref = await createSpace()
      const delegationToken = await delegate(ref)
      expect((await authorize(ref, { delegationToken })).status).toBe(200)
      expect(await authorize(ref, { delegationToken })).toMatchObject({
        status: 400,
        body: {
          error: 'InvalidDelegationToken',
          message: 'delegation token has already been used'
        }
      })
      // Of any number at once, one is accepted.
      const shared = await delegate(ref)
      const answers = await Promise.all(
        Array.from({ length: 5 }, () =>
          authorize(ref, { delegationToken: shared })
        )
      )
      expect(answers.filter(({ status }) => status === 200)).toHaveLength(1)
    })

    it('refuses a token that is not good for this space here', async () => {
      const ref = await createSpace()
      const other = await createSpace()
      const cases: Record<string, string> = {
        'another authority’s audience': await delegate(ref, {
          aud: spaceHostAud(LISTED)
        }),
        'an audience that is no service': await delegate(ref, { aud: OWNER }),
        'another space': await delegate(other),
        expired: await delegate(ref, { expiresInSec: -60 }),
        'another key’s signature': await delegate(ref, {
          keypair: signingKeys.get(LISTED)
        }),
        'a credential': await createSpaceCredential({
          iss: OWNER,
          sub: ref.toString(),
          keyId: reader.did() as Did,
          keypair: signingKeys.get(OWNER)!
        }),
        'not a JWT': 'junk',
        'no claims': `${Buffer.from('null').toString('base64url')}.${Buffer.from('null').toString('base64url')}.x`
      }
      for (const [what, delegationToken] of Object.entries(cases)) {
        const answer = await authorize(ref, { delegationToken })
        expect(answer, what).toMatchObject({
          status: 400,
          body: { error: 'InvalidDelegationToken' }
        })
      }
      expect(calls()).toEqual([])
    })

    it('answers any other account the same whether or not the space exists', async () => {
      const ref = await createSpace()
      const missing = SpaceRef.parse(`at:space/${OWNER}/${TYPE}/missing`)
      const answers: Answer[] = []
      for (const target of [ref, missing]) {
        answers.push(
          await authorize(target, { delegationToken: undefined }),
          // An account hosted here.
          await authorize(target, {
            delegationToken: await delegate(target, { iss: LISTED })
          })
        )
      }
      // Its authority learns the same of a space it never made.
      answers.push(await authorize(missing))
      for (const { status, body } of answers) {
        expect({ status, body }).toEqual({
          status: 400,
          body: { error: 'SpaceNotFound', message: 'Space not found' }
        })
      }
      expect(calls()).toEqual([])
      // An issuer elsewhere is looked up either way; its key cannot be read.
      for (const target of [ref, missing]) {
        resetPdsDidKeyCacheForTests()
        vi.mocked(safeRemoteFetch).mockClear()
        expect(
          await authorize(target, {
            delegationToken: await delegate(target, { iss: REMOTE })
          })
        ).toMatchObject({
          status: 400,
          body: { error: 'InvalidDelegationToken' }
        })
        expect(vi.mocked(safeRemoteFetch)).toHaveBeenCalledTimes(1)
      }
    })

    it('tells anyone a space was deleted, and refuses for an authority turned off or taken down', async () => {
      const ref = await createSpace()
      for (const [status, error] of [
        ['deactivated', 'RepoDeactivated'],
        ['takendown', 'RepoTakendown']
      ] as const) {
        await setStatus(OWNER, status)
        try {
          expect(await authorize(ref)).toMatchObject({
            status: 400,
            body: { error }
          })
          expect(await listWriters(ref)).toMatchObject({
            status: 400,
            body: { error }
          })
        } finally {
          await setStatus(OWNER, 'active')
        }
      }
      await deletePdsSpaceForAccount(database, { did: OWNER, ref })
      expect(
        await authorize(ref, { delegationToken: undefined })
      ).toMatchObject({ status: 400, body: { error: 'SpaceDeleted' } })
      expect(await listWriters(ref)).toMatchObject({
        status: 400,
        body: { error: 'SpaceNotFound' }
      })
    })

    it('refuses malformed input before anything is looked up', async () => {
      const ref = await createSpace()
      const getRepo = vi.spyOn(database, 'getPdsRepo')
      const getSpace = vi.spyOn(database, 'getPdsSpace')
      const over = 'x'.repeat(2048 - NOTIFY.endpoint.length)
      const cases: Record<string, Record<string, unknown>> = {
        'a K-256 key': { credentialKey: signingKeys.get(OWNER)!.did() },
        'no did:key': { credentialKey: OWNER },
        'an endless key': {
          credentialKey: `did:key:zDn${'a'.repeat(100_000)}`
        },
        'no space': { space: OWNER },
        'an endpoint that is no URI': { notify: { ...NOTIFY, endpoint: 'x' } },
        'a long endpoint': {
          notify: { ...NOTIFY, endpoint: `${NOTIFY.endpoint}/${over}` }
        },
        'a long token': { notify: { ...NOTIFY, token: 'é'.repeat(257) } },
        'a token PostgreSQL cannot store': {
          notify: { ...NOTIFY, token: 'a\0b' }
        },
        'no notify token': { notify: { endpoint: NOTIFY.endpoint } }
      }
      for (const [what, input] of Object.entries(cases)) {
        expect(await authorize(ref.toString(), input), what).toMatchObject({
          status: 400,
          body: { error: 'InvalidRequest' }
        })
      }
      expect(
        (await authorize(ref, { clientAttestation: 'x'.repeat(200_000) }))
          .status
      ).toBe(413)
      // The body was refused; only `ref`'s own token was made for it.
      expect(getRepo).not.toHaveBeenCalled()
      expect(getSpace).not.toHaveBeenCalled()
      expect(calls()).toEqual([])
    })

    it('counts every call per client and only an authorised one against the space', async () => {
      const ref = await createSpace()
      const consume = vi.spyOn(database, 'consumeRateLimit')
      const spent = () =>
        consume.mock.calls
          .map(([{ key }]) =>
            key.slice(APP_RATE_LIMIT_KEY_PREFIX.length).split(':')
          )
          .filter(([bucket]) => bucket.startsWith('pds-space-sync'))
          .map(([bucket]) => bucket)
      await authorize('junk')
      await authorize(ref, { delegationToken: undefined })
      await authorize(ref, {
        delegationToken: await delegate(ref, { iss: LISTED })
      })
      expect(spent()).toEqual(Array(3).fill('pds-space-sync-client'))
      await authorize(ref)
      expect(spent().slice(3)).toEqual([
        'pds-space-sync-client',
        'pds-space-sync-5min'
      ])

      consume.mockRestore()
      const getRepo = vi.spyOn(database, 'getPdsRepo')
      spendAll('pds-space-sync-client')
      expect(await authorize(ref)).toMatchObject({
        status: 429,
        body: { error: 'RateLimitExceeded' }
      })
      expect(getRepo).not.toHaveBeenCalled()
      vi.restoreAllMocks()
      spendAll('pds-space-sync-5min')
      expect((await authorize(ref)).status).toBe(429)
    })
  })

  describe('a registration for notifications', () => {
    it('is confirmed by one call that echoes a challenge, then kept until the credential expires', async () => {
      const ref = await createSpace()
      await write(ref, 'first')
      vi.mocked(safeRemoteFetch).mockImplementation(echo)
      const notify = { ...NOTIFY, endpoint: 'https://sync.example/a?b=c' }
      const stored = { ...notify, endpoint: 'https://sync.example' }
      const authorized = await authorize(ref, { notify })
      expect(authorized.status).toBe(200)

      expect(calls()).toHaveLength(1)
      const [call] = calls()
      expect(call).toMatchObject({
        url: 'https://sync.example/xrpc/com.atproto.space.confirmRegistration',
        method: 'POST',
        maxRedirects: 0,
        allowCrossHostRedirects: false,
        reuseConnections: false,
        timeoutInMilliseconds: 10_000,
        signal: expect.any(AbortSignal)
      })
      expect(call.maxBodyBytes).toBeLessThanOrEqual(64 * 1024)
      expect(JSON.parse(call.body!)).toEqual({
        space: ref.toString(),
        token: notify.token,
        challenge: expect.stringMatching(/^.{20,}$/)
      })

      const { exp } = parseSpaceToken(
        'credential',
        authorized.body.credential as string
      ).payload
      const [row, ...rest] = await registrations(ref)
      expect(rest).toEqual([])
      expect(row).toMatchObject(stored)
      expect(Number(row.expiresAt)).toBe(exp * 1000)
    })

    it('is renewed without another call, owing no earlier notice', async () => {
      const ref = await createSpace()
      vi.mocked(safeRemoteFetch).mockImplementation(echo)
      await authorize(ref, { notify: NOTIFY })
      await db
        .updateTable('pds_space_notify_registrations')
        .set({
          expiresAt: new Date(Date.now() + 60_000),
          expiryNotified: true,
          pendingNotice: 'registrationExpired',
          noticeAttempts: 2,
          noticeUntil: new Date()
        })
        .where('spaceId', '=', await spaceIdOf(ref))
        .execute()
      // However the same origin is written.
      for (const endpoint of [
        NOTIFY.endpoint,
        'https://SYNC.example:443/another/path?q#f'
      ]) {
        const notify = { ...NOTIFY, endpoint }
        expect((await authorize(ref, { notify })).status).toBe(200)
      }
      expect(calls()).toHaveLength(1)
      const [row, ...rest] = await registrations(ref)
      expect(rest).toEqual([])
      expect(Number(row.expiresAt)).toBeGreaterThan(Date.now() + 500_000)
      expect(Boolean(row.expiryNotified)).toBe(false)
      expect(row).toMatchObject({
        pendingNotice: null,
        noticeAttempts: 0,
        noticeUntil: null
      })

      // Another token at the same endpoint is another registration.
      await authorize(ref, { notify: { ...NOTIFY, token: 'second' } })
      expect(calls()).toHaveLength(2)
      expect(await registrations(ref)).toHaveLength(2)
    })

    it('is confirmed again once it has lapsed', async () => {
      const ref = await createSpace()
      mockFetch(echo)
      await authorize(ref, { notify: NOTIFY })
      const lapsed = Date.now() - 1_000
      await db
        .updateTable('pds_space_notify_registrations')
        .set({ expiresAt: new Date(lapsed) })
        .where('spaceId', '=', await spaceIdOf(ref))
        .execute()

      mockFetch(async () => {
        throw new Error('gone')
      })
      expect(await authorize(ref, { notify: NOTIFY })).toMatchObject({
        status: 400,
        body: { error: 'RegistrationNotConfirmed' }
      })
      expect(calls()).toHaveLength(2)
      const [refused] = await registrations(ref)
      expect(Number(refused.expiresAt)).toBe(lapsed)

      mockFetch(echo)
      expect((await authorize(ref, { notify: NOTIFY })).status).toBe(200)
      expect(calls()).toHaveLength(3)
      const [row, ...rest] = await registrations(ref)
      expect(rest).toEqual([])
      expect(Number(row.expiresAt)).toBeGreaterThan(Date.now())
    })

    it('is refused, with no credential, unless the endpoint echoes the challenge', async () => {
      const ref = await createSpace()
      const info = vi.spyOn(logger, 'info')
      const reply =
        (statusCode: number, body: (challenge: string) => string) =>
        async (options: SafeRemoteFetchOptions) => ({
          ...(await echo(options)),
          statusCode,
          body: body(JSON.parse(options.body!).challenge)
        })
      const cases: Record<string, Parameters<typeof mockFetch>[0]> = {
        'another challenge': reply(200, (c) =>
          JSON.stringify({ challenge: `${c}x` })
        ),
        'no challenge': reply(200, () => '{}'),
        'no JSON': reply(200, (c) => c),
        null: reply(200, () => 'null'),
        'an error that echoes': reply(400, (challenge) =>
          JSON.stringify({ challenge })
        ),
        'a redirect that echoes': reply(302, (challenge) =>
          JSON.stringify({ challenge })
        ),
        'no answer': async ({ url }) => {
          throw Object.assign(new Error(`connect ${url}`), {
            code: 'ECONNREFUSED'
          })
        }
      }
      for (const [what, reaction] of Object.entries(cases)) {
        mockFetch(reaction)
        const answer = await authorize(ref, { notify: NOTIFY })
        expect(answer, what).toMatchObject({
          status: 400,
          body: { error: 'RegistrationNotConfirmed' }
        })
        expect(answer.body.credential).toBeUndefined()
      }
      expect(calls()).toHaveLength(Object.keys(cases).length)
      expect(await registrations(ref)).toEqual([])

      const logged = JSON.stringify(info.mock.calls)
      expect(logged).toContain('ECONNREFUSED')
      for (const secret of [
        'sync.example',
        NOTIFY.token,
        ref.toString(),
        ...calls().map(({ body }) => JSON.parse(body!).challenge)
      ]) {
        expect(logged).not.toContain(secret)
      }
    })

    const mockFetch = (
      reaction: (
        options: SafeRemoteFetchOptions
      ) => ReturnType<typeof safeRemoteFetch>
    ) => vi.mocked(safeRemoteFetch).mockImplementation(reaction)

    it('never calls an address that is not a public https host', async () => {
      const ref = await createSpace()
      mockFetch(echo)
      for (const endpoint of [
        'http://sync.example',
        'https://sync.example:8443',
        'https://user:pass@sync.example',
        'https://localhost',
        'https://127.0.0.1',
        'https://[::1]',
        'https://169.254.169.254/latest',
        'https://2130706433',
        'ftp://sync.example',
        'did:web:sync.example'
      ]) {
        expect(
          await authorize(ref, { notify: { ...NOTIFY, endpoint } }),
          endpoint
        ).toMatchObject({
          status: 400,
          body: { error: 'RegistrationNotConfirmed' }
        })
      }
      expect(calls()).toEqual([])
      expect(await registrations(ref)).toEqual([])
    })

    it('makes no call for a request that is refused, or once its budget is spent', async () => {
      const ref = await createSpace()
      mockFetch(echo)
      const spent = await delegate(ref)
      await authorize(ref, { delegationToken: spent })
      for (const delegationToken of [
        undefined,
        spent,
        await delegate(ref, { iss: LISTED }),
        await delegate(ref, { aud: spaceHostAud(LISTED) })
      ]) {
        expect(
          (await authorize(ref, { delegationToken, notify: NOTIFY })).status
        ).toBe(400)
      }
      for (const budget of [
        'pds-space-confirm-authority',
        'pds-space-confirm-space',
        'pds-space-confirm-host'
      ]) {
        const consume = spendAll(budget)
        expect((await authorize(ref, { notify: NOTIFY })).status, budget).toBe(
          429
        )
        consume.mockRestore()
      }
      expect(calls()).toEqual([])
      expect(await registrations(ref)).toEqual([])
    })

    it('leaves an authority’s other spaces calls to spend', async () => {
      const [busy, other] = [await createSpace(), await createSpace()]
      await database.deleteRateLimits({ keyPrefix: APP_RATE_LIMIT_KEY_PREFIX })
      mockFetch(async () => {
        throw new Error('no answer')
      })
      const statuses: number[] = []
      for (let i = 0; i <= PDS_SPACE_CONFIRMATIONS_PER_SPACE; i++) {
        const notify = { ...NOTIFY, endpoint: `https://sync${i}.example` }
        statuses.push((await authorize(busy, { notify })).status)
      }
      expect(statuses).toEqual([
        ...Array(PDS_SPACE_CONFIRMATIONS_PER_SPACE).fill(400),
        429
      ])
      mockFetch(echo)
      expect((await authorize(other, { notify: NOTIFY })).status).toBe(200)
      expect(calls()).toHaveLength(PDS_SPACE_CONFIRMATIONS_PER_SPACE + 1)
      await database.deleteRateLimits({ keyPrefix: APP_RATE_LIMIT_KEY_PREFIX })
    })

    it('is refused, with no call, once the space has 200 others that have not lapsed', async () => {
      const ref = await createSpace()
      const spaceId = await spaceIdOf(ref)
      mockFetch(echo)
      await authorize(ref, { notify: NOTIFY })
      const fill = (count: number, expiresAt: Date) =>
        db
          .insertInto('pds_space_notify_registrations')
          .values(
            Array.from({ length: count }, (_, i) => ({
              spaceId,
              registrationKey: `${expiresAt.getTime()}-${i}`,
              endpoint: `https://filler${i}.example`,
              token: 't',
              expiresAt
            }))
          )
          .execute()
      await fill(10, new Date(Date.now() - 1))
      await fill(MAX_PDS_SPACE_REGISTRATIONS - 2, new Date(Date.now() + 60_000))
      const notify = (token: string) =>
        authorize(ref, { notify: { ...NOTIFY, token } })

      expect((await notify('last')).status).toBe(200)
      expect(calls()).toHaveLength(2)
      expect(await notify('one-more')).toMatchObject({
        status: 400,
        body: { error: 'TooManyRegistrations' }
      })
      expect(calls()).toHaveLength(2)
      // One that is there is renewed, and a credential needs no registration.
      expect((await notify(NOTIFY.token)).status).toBe(200)
      expect((await authorize(ref)).status).toBe(200)

      // The last place, gone while the endpoint answered.
      await db
        .deleteFrom('pds_space_notify_registrations')
        .where('spaceId', '=', spaceId)
        .where('token', '=', 'last')
        .execute()
      mockFetch(async (options) => {
        await fill(1, new Date(Date.now() + 90_000))
        return echo(options)
      })
      expect(await notify('raced')).toMatchObject({
        status: 400,
        body: { error: 'TooManyRegistrations' }
      })
    })

    it('is not stored for a space or an account that went while it was confirmed', async () => {
      const ref = await createSpace()
      mockFetch(async (options) => {
        await deletePdsSpaceForAccount(database, { did: OWNER, ref })
        return echo(options)
      })
      expect(await authorize(ref, { notify: NOTIFY })).toMatchObject({
        status: 400,
        body: { error: 'SpaceDeleted' }
      })
      expect(await registrations(ref)).toEqual([])

      const second = await createSpace()
      mockFetch(async (options) => {
        await setStatus(OWNER, 'takendown')
        return echo(options)
      })
      try {
        const answer = await authorize(second, { notify: NOTIFY })
        expect(answer).toMatchObject({
          status: 400,
          body: { error: 'RepoTakendown' }
        })
        expect(answer.body.credential).toBeUndefined()
      } finally {
        await setStatus(OWNER, 'active')
      }
      expect(await registrations(second)).toEqual([])
    })
  })

  describe('writers', () => {
    const revsOf = async (ref: SpaceRef) => {
      const { body } = await listWriters(ref)
      return body as {
        cursor?: string
        repos: Record<string, unknown>[]
      }
    }

    it('follow each commit of the authority, a clearing included, and listSpaces shows the spaceRev', async () => {
      const owner = await signIn(
        OWNER,
        `atproto space:${TYPE}?authority=${OWNER}&collection=${COLLECTION}`
      )
      const listed = async (ref: SpaceRef) => {
        const spaces: Record<string, unknown>[] = []
        let cursor = ''
        do {
          const { body } = await owner('GET', 'listSpaces', {
            params: { spaceDid: OWNER, spaceType: TYPE, cursor }
          })
          spaces.push(...(body.spaces as Record<string, unknown>[]))
          cursor = (body.cursor as string) ?? ''
        } while (cursor)
        return spaces.find(({ space }) => space === ref.toString())!
      }
      const ref = await createSpace()
      expect(await listed(ref)).toEqual({ space: ref.toString() })

      const seen: string[] = []
      for (const change of [
        () => write(ref, 'one'),
        () => write(ref, 'two'),
        () => clearSpaceRecords(database, { did: OWNER, ref })
      ]) {
        const { rev } = await change()
        const row = await listed(ref)
        const { repos } = await revsOf(ref)
        expect(repos).toEqual([
          {
            $type: 'com.atproto.space.defs#repoWrite',
            repo: OWNER,
            repoRev: rev,
            data: row.data,
            spaceRev: row.spaceRev
          }
        ])
        expect(row.repoRev).toBe(rev)
        seen.push(row.spaceRev as string)
      }
      expect(seen).toEqual(Array.from(new Set(seen)).sort())

      // A commit that changes nothing is no write.
      await clearSpaceRecords(database, { did: OWNER, ref })
      expect((await listed(ref)).spaceRev).toBe(seen[2])
    })

    it('are listed after a cursor, which stays with the last page', async () => {
      const ref = await createSpace()
      await write(ref, 'one')
      const { cursor } = await revsOf(ref)
      expect((await listWriters(ref, { cursor: cursor! })).body).toEqual({
        repos: []
      })
      for (const params of [
        { cursor: 'not-a-tid' },
        { limit: '0' },
        { limit: '1001' }
      ] as Record<string, string>[]) {
        expect((await listWriters(ref, params)).status).toBe(400)
      }
    })

    it('are removed by the authority, and are writers again once they write', async () => {
      const owner = await signIn(OWNER)
      const ref = await createSpace()
      await write(ref, 'one')
      const before = (await revsOf(ref)).cursor!
      const remove = (repo: string, space = ref.toString()) =>
        owner('POST', 'removeWriter', { body: { space, repo } })

      expect((await remove(LISTED)).status).toBe(200)
      expect((await revsOf(ref)).cursor).toBe(before)
      const removed = await remove(OWNER)
      expect(removed.status).toBe(200)
      expect(removed.bytes).toHaveLength(0)
      const after = await revsOf(ref)
      expect(after).toEqual({
        cursor: expect.any(String),
        repos: [
          {
            $type: 'com.atproto.space.defs#repoRemoved',
            repo: OWNER,
            spaceRev: after.cursor
          }
        ]
      })
      expect(after.cursor! > before).toBe(true)
      expect((await remove(OWNER)).status).toBe(200)
      expect((await revsOf(ref)).cursor).toBe(after.cursor)

      await write(ref, 'two')
      expect((await revsOf(ref)).repos).toMatchObject([
        { $type: 'com.atproto.space.defs#repoWrite', repo: OWNER }
      ])
      expect(
        await remove(OWNER, `at:space/${OWNER}/${TYPE}/missing`)
      ).toMatchObject({ status: 400, body: { error: 'SpaceNotFound' } })
    })

    it('are removed only with the permission, by the authority, within its write budget', async () => {
      const ref = await createSpace()
      await write(ref, 'one')
      const body = { space: ref.toString(), repo: OWNER }
      const owner = await signIn(OWNER)
      const without = await signIn(
        OWNER,
        `atproto space:${TYPE}?authority=${OWNER}&collection=${COLLECTION}&manage=delete`
      )
      expect(await without('POST', 'removeWriter', { body })).toMatchObject({
        status: 403,
        body: { error: 'InsufficientScope' }
      })
      const listed = await signIn(LISTED, fullScope(OWNER))
      expect(await listed('POST', 'removeWriter', { body })).toMatchObject({
        status: 400,
        body: { error: 'NotAuthorized' }
      })
      for (const repo of ['nobody', `did:web:${'a'.repeat(505)}`]) {
        expect(
          await owner('POST', 'removeWriter', { body: { ...body, repo } })
        ).toMatchObject({ status: 400, body: { error: 'InvalidRequest' } })
      }
      const consume = spendAll('pds-space-member-removal-hour')
      expect((await owner('POST', 'removeWriter', { body })).status).toBe(429)
      consume.mockRestore()
      expect((await revsOf(ref)).repos).toMatchObject([
        { $type: 'com.atproto.space.defs#repoWrite' }
      ])
    })

    it('are listed only for a credential of the space used at its authority', async () => {
      const ref = await createSpace()
      const other = await createSpace()
      const credential = (await authorize(ref)).body.credential as string
      expect((await listWriters(ref, {}, { credential })).status).toBe(200)
      expect(
        await listWriters(ref, {}, { credential, audience: LISTED })
      ).toMatchObject({ status: 401, body: { error: 'BadSpaceAudience' } })
      expect(await listWriters(other, {}, { credential })).toMatchObject({
        status: 400,
        body: { error: 'InvalidCredential' }
      })
      await database.addPdsSpaceRevokedCredentials({
        space: ref.toString(),
        jtis: [parseSpaceToken('credential', credential).payload.jti],
        expiresAt: Date.now() + 60_000
      })
      expect(await listWriters(ref, {}, { credential })).toMatchObject({
        status: 401,
        body: { error: 'CredentialRevoked' }
      })
      const owner = await signIn(OWNER)
      const session = await owner('GET', 'listWriters', {
        params: { space: ref.toString() }
      })
      expect(session.status).toBeGreaterThanOrEqual(400)
      expect(session.body.repos).toBeUndefined()
    })
  })

  describe('a hosted account outside spaces.allowDids', () => {
    it('answers as an authority that is not here, and lends its session nothing', async () => {
      const own = await createSpace(UNLISTED)
      await write(own, 'private')
      const absent = SpaceRef.parse(
        `at:space/${ABSENT}/${TYPE}/${own.toString().split('/').at(-1)}`
      )
      vi.mocked(safeRemoteFetch).mockImplementation(echo)
      const getSpace = vi.spyOn(database, 'getPdsSpace')
      const answers = async (ref: SpaceRef) =>
        [
          await authorize(ref),
          await authorize(ref, { delegationToken: undefined }),
          await authorize(ref, { delegationToken: 'junk' }),
          await authorize(ref, { notify: NOTIFY }),
          await listWriters(ref)
        ].map(({ status, body }) => ({ status, body }))
      const unlisted = await answers(own)
      expect(unlisted).toEqual(await answers(absent))
      for (const answer of unlisted) {
        expect(answer).toEqual({
          status: 400,
          body: { error: 'SpaceNotFound', message: 'Space not found' }
        })
      }
      // ABSENT is listed and not here; the unlisted one's space was not read.
      expect(getSpace).not.toHaveBeenCalledWith(
        expect.objectContaining({ did: UNLISTED })
      )
      expect(calls()).toEqual([])
      vi.restoreAllMocks()

      const session = await signIn(UNLISTED)
      for (const [method, name, input] of [
        ['GET', 'getDelegationToken', { params: { space: own.toString() } }],
        [
          'POST',
          'removeWriter',
          { body: { space: own.toString(), repo: UNLISTED } }
        ]
      ] as const) {
        expect(await session(method, name, input), name).toMatchObject({
          status: 403,
          body: { error: 'InsufficientScope' }
        })
      }

      // Only the list refused them.
      spacesOn([OWNER, UNLISTED])
      expect((await authorize(own)).status).toBe(200)
      expect((await listWriters(own)).body.repos).toHaveLength(1)
    })
  })
})
