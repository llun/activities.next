import { TID } from '@atproto/common'
import { P256Keypair, Secp256k1Keypair } from '@atproto/crypto'
import { encode as cborEncode } from '@atproto/lex-cbor'
import { cidForCbor } from '@atproto/lex-data'
import { jsonToLex } from '@atproto/lex-json'
import {
  COMMIT_MAC_PROFILE,
  LtHash,
  RECORD_MAC_PROFILE,
  createSpaceCredential,
  createSpaceSigHeaders,
  encapsulate,
  formatMacRequest,
  verifyCommitMac,
  verifyRecord,
  verifyRepoStarFull
} from '@atproto/space'
import { SpaceRef } from '@atproto/syntax'
import { NextRequest } from 'next/server'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { GET as xrpcGet, POST as xrpcPost } from '@/app/xrpc/[[...nsid]]/route'
import { getConfig } from '@/lib/config'
import { MediaStorageType } from '@/lib/config/mediaStorage'
import { APP_RATE_LIMIT_KEY_PREFIX } from '@/lib/database/domains/rateLimit/types'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { uploadPdsBlob } from '@/lib/services/pds/blobs'
import {
  TEST_DOMAIN,
  TEST_ISSUER,
  TEST_PDS_HOSTNAME,
  setPdsOAuthEnv
} from '@/lib/services/pds/oauth/fixtures/testSupport'
import {
  PDS_SPACE_LOOKUPS_PER_ACCOUNT,
  PDS_SPACE_LOOKUPS_PER_PLC_DIRECTORY,
  PDS_SPACE_LOOKUP_ANONYMOUS_LIMIT,
  PDS_SPACE_REPO_UPDATES_PER_DAY,
  PDS_SPACE_REPO_UPDATES_PER_HOUR,
  PDS_SPACE_REVOCATIONS_PER_HOUR,
  PDS_SPACE_UNHELD_REVOCATIONS_PER_HOUR,
  PDS_SPACE_UNHELD_REVOCATIONS_PER_ISSUER,
  consumePdsSpaceUnheldRevocationRateLimit
} from '@/lib/services/pds/rateLimit'
import { createPdsRepo } from '@/lib/services/pds/repo'
import { TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { logger } from '@/lib/utils/logger'
import {
  type SafeRemoteFetchResult,
  safeRemoteFetch
} from '@/lib/utils/safeRemoteFetch'

import { resetPdsDidKeyCacheForTests } from './didKeys'
import { applySpaceWrites, createPdsSpaceForAccount } from './repo'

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
const OWNER = 'did:plc:spacecredownerownerowner'
// Hosted and in `spaces.allowDids`, but holds none of OWNER's spaces.
const LISTED = 'did:plc:spacecredlistedlistedlis'
// Hosted, with a space of its own, but not in `spaces.allowDids`.
const UNLISTED = 'did:plc:spacecredunlistedunliste'
const ABSENT = 'did:plc:spacecredabsentabsentabs'
const REMOTE = 'did:plc:spacecredremoteremoterem'
const REMOTE_WEB = 'did:web:authority.example'
const NOTIFY = 'com.atproto.space.notifyCredentialsRevoked'
const REPO_UPDATE = 'com.atproto.space.notifyRepoUpdate'

type Did = `did:${string}:${string}`
type Signer = P256Keypair | Secp256k1Keypair

// The seven reads, with what each needs besides `space` and `repo`, and the
// MAC it must be asked for.
const READS = [
  [
    'getRecord',
    { collection: COLLECTION, rkey: 'one' },
    RECORD_MAC_PROFILE,
    'RecordNotFound'
  ],
  ['listRecords', {}, null, null],
  ['getLatestCommit', {}, COMMIT_MAC_PROFILE, 'RepoNotFound'],
  ['getRepo', {}, COMMIT_MAC_PROFILE, 'RepoNotFound'],
  ['listRepoOps', {}, COMMIT_MAC_PROFILE, 'RepoNotFound'],
  ['getBlob', { cid: '' }, null, 'BlobNotFound'],
  ['listBlobs', {}, null, null]
] as const
type ReadName = (typeof READS)[number][0]

describe('Spaces reads and notices for other servers', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb
  const saved = process.env.ACTIVITIES_BLUESKY_PDS
  const savedKeys = process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS
  const config = getConfig()
  const signingKeys = new Map<string, Signer>()
  let blobDir: string
  let blobCid: string
  let space: string
  let secondSpace: string
  let unlistedSpace: string
  let reader: P256Keypair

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

  const createSpaceWithRecord = async (
    did: Did,
    skey: string,
    record: Record<string, unknown> = { text: skey }
  ) => {
    const ref = new SpaceRef(did as never, TYPE as never, skey as never)
    await createPdsSpaceForAccount(database, { did, ref, policy: POLICY })
    await applySpaceWrites(database, {
      did,
      ref,
      writes: [
        { action: 'create', collection: COLLECTION, rkey: 'one', record }
      ]
    })
    return ref.toString()
  }

  // OWNER's copy of a space another server's account is the authority of.
  const holdRemoteSpace = async (authority: string, skey: string) => {
    const uri = `at:space/${authority}/${TYPE}/${skey}`
    const { space: row } = await database.createPdsSpace({
      did: OWNER,
      uri,
      authorityDid: authority,
      spaceType: TYPE,
      skey
    })
    const value = cborEncode({ $type: COLLECTION, text: 'remote' })
    await database.commitPdsSpaceWrite({
      did: OWNER,
      space: { id: row.id },
      expectedRev: row.rev,
      rev: TID.nextStr(),
      setHash: new LtHash().state(),
      ops: [
        {
          collection: COLLECTION,
          rkey: 'one',
          cid: (await cidForCbor(value)).toString(),
          prev: null,
          value
        }
      ]
    })
    return uri
  }

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    holder.db = database
    blobDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pds-space-cred-'))
    vi.mocked(getConfig).mockReturnValue({
      ...config,
      mediaStorage: { type: MediaStorageType.LocalFile, path: blobDir }
    } as never)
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
    await createAccount('credowner', OWNER)
    await createAccount('credlisted', LISTED)
    await createAccount('credunlisted', UNLISTED)
    reader = await P256Keypair.create()

    const blob = await uploadPdsBlob(database, {
      did: OWNER,
      bytes: Buffer.from('a private picture'),
      mimeType: 'image/png'
    })
    blobCid = blob.cid
    space = await createSpaceWithRecord(OWNER, 'first', {
      text: 'first',
      file: {
        $type: 'blob',
        ref: { $link: blobCid },
        mimeType: blob.mimeType,
        size: blob.size
      }
    })
    secondSpace = await createSpaceWithRecord(OWNER, 'second')
    unlistedSpace = await createSpaceWithRecord(UNLISTED, 'own')
  })

  beforeEach(() => {
    spacesOn()
    resetPdsDidKeyCacheForTests()
    vi.mocked(safeRemoteFetch).mockReset()
    vi.mocked(safeRemoteFetch).mockRejectedValue(new Error('no network'))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.mocked(getConfig).mockReturnValue({
      ...config,
      mediaStorage: { type: MediaStorageType.LocalFile, path: blobDir }
    } as never)
  })

  afterAll(async () => {
    vi.mocked(getConfig).mockReturnValue(config)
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
    await fs.rm(blobDir, { recursive: true, force: true })
    await testDb.destroy()
  })

  const lookups = () =>
    vi.mocked(safeRemoteFetch).mock.calls.map(([{ url }]) => url)

  const json = (value: unknown): SafeRemoteFetchResult => ({
    body: JSON.stringify(value),
    bodyTruncated: false,
    headers: {},
    statusCode: 200,
    url: ''
  })

  // The PLC directory names `key` as every DID's; read at call time, so a
  // test can change it.
  const plcAnswers = (key: () => Signer) =>
    vi.mocked(safeRemoteFetch).mockImplementation(async ({ url }) =>
      json({
        did: decodeURIComponent(new URL(url).pathname.split('/')[1]),
        rotationKeys: [key().did()],
        verificationMethods: { atproto: key().did() },
        alsoKnownAs: [],
        services: {}
      })
    )

  const mint = (
    uri: string,
    {
      iss = SpaceRef.parse(uri).spaceDid,
      keypair = signingKeys.get(iss)!,
      keyId = reader.did()
    }: { iss?: string; keypair?: Signer; keyId?: string } = {}
  ) =>
    createSpaceCredential({
      iss: iss as Did,
      sub: uri as never,
      keyId: keyId as Did,
      keypair
    })

  // A JWT with any header and claims, signed by `keypair`.
  const signJwt = async (
    header: Record<string, unknown>,
    claims: Record<string, unknown>,
    keypair: Signer
  ) => {
    const input = [header, claims]
      .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
      .join('.')
    const signature = await keypair.sign(Buffer.from(input))
    return `${input}.${Buffer.from(signature).toString('base64url')}`
  }

  const jtiOf = (jwt: string) =>
    JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString())
      .jti as string

  const credentialHeaders = async (
    credential: string,
    audience: string,
    keypair: P256Keypair = reader
  ): Promise<Record<string, string>> =>
    (
      await createSpaceSigHeaders({
        authorization: `Atproto-Space-Credential ${credential}`,
        audience: audience as Did,
        keypair
      })
    ).headers

  const send = async (
    method: 'GET' | 'HEAD' | 'POST',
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
    for (const [name, value] of Object.entries(params)) {
      url.searchParams.set(name, value)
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
    const isJson =
      bytes.length > 0 && res.headers.get('content-type')?.includes('json')
    return {
      status: res.status,
      headers: res.headers,
      bytes,
      body: (isJson
        ? JSON.parse(Buffer.from(bytes).toString('utf8'))
        : {}) as Record<string, unknown>
    }
  }

  const macFor = async (
    repo: string,
    profile: typeof COMMIT_MAC_PROFILE | typeof RECORD_MAC_PROFILE | null
  ) => {
    if (!profile) return { headers: {} as Record<string, string>, mac: null }
    const stored = await database.getPdsRepoKemKey({ did: repo })
    const mac = await encapsulate(
      (stored ?? (await database.getPdsRepoKemKey({ did: OWNER })))!
        .kemKeyDid as Did
    )
    return {
      headers: { 'accept-signature': formatMacRequest(profile, mac.keyShare) },
      mac
    }
  }

  // One of the reads with a credential: by default OWNER's good one for
  // `space`, used at the repo it asks for, with the MAC the method needs.
  const read = async (
    name: ReadName,
    {
      uri = space,
      repo = OWNER,
      credential,
      audience = repo,
      headers = {},
      askMac = true,
      method = 'GET'
    }: {
      uri?: string
      repo?: string
      credential?: string
      audience?: string
      headers?: Record<string, string>
      askMac?: boolean
      method?: 'GET' | 'HEAD'
    } = {}
  ) => {
    const [, params, profile] = READS.find(([entry]) => entry === name)!
    const { headers: macHeaders, mac } = await macFor(
      repo,
      askMac ? profile : null
    )
    const answer = await send(method, `com.atproto.space.${name}`, {
      params: {
        ...params,
        ...(name === 'getBlob' ? { cid: blobCid } : {}),
        space: uri,
        repo
      },
      headers: {
        ...(await credentialHeaders(credential ?? (await mint(uri)), audience)),
        ...macHeaders,
        ...headers
      }
    })
    return { ...answer, mac: mac! }
  }

  describe('a space credential', () => {
    it('reads the space it is for through all seven methods, with verified MACs', async () => {
      const record = await read('getRecord')
      expect(record).toMatchObject({
        status: 200,
        body: { value: { $type: COLLECTION, text: 'first' } }
      })
      await verifyRecord(jsonToLex(record.body as never) as never, {
        ...record.mac,
        headers: record.headers,
        uri: `${space}/${OWNER}/${COLLECTION}/one` as never
      })

      const latest = await read('getLatestCommit')
      expect(latest.status).toBe(200)
      const commit = jsonToLex(latest.body.commit as never) as never
      verifyCommitMac(commit, { ...latest.mac, headers: latest.headers })

      const star = await read('getRepo')
      expect(star.headers.get('content-type')).toBe('application/vnd.dasl.star')
      const verified = await verifyRepoStarFull([star.bytes], {
        ...star.mac,
        headers: star.headers,
        space: space as never,
        repo: OWNER
      })
      expect(verified.records.map(({ rkey }) => rkey)).toEqual(['one'])

      const ops = await read('listRepoOps')
      expect(ops.body.ops).toHaveLength(1)
      verifyCommitMac(jsonToLex(ops.body.commit as never) as never, {
        ...ops.mac,
        headers: ops.headers
      })

      expect((await read('listRecords')).body.records).toMatchObject([
        { collection: COLLECTION, rkey: 'one', value: { text: 'first' } }
      ])
      expect((await read('listBlobs')).body.cids).toEqual([blobCid])
      const blob = await read('getBlob')
      expect(blob.status).toBe(200)
      expect(Buffer.from(blob.bytes).toString()).toBe('a private picture')

      // The authority is hosted here: its key needs no lookup.
      expect(lookups()).toEqual([])
    })

    it('answers privately, and varies on the MAC request where it can carry one', async () => {
      for (const [name, , profile] of READS) {
        for (const answer of [
          await read(name),
          await read(name, { credential: 'junk' })
        ]) {
          expect(answer.headers.get('cache-control'), name).toBe(
            'private, no-store'
          )
          expect(
            Boolean(answer.headers.get('vary')?.includes('Accept-Signature')),
            name
          ).toBe(profile !== null)
        }
      }
    })

    it('must ask for a MAC where the method can answer with one', async () => {
      for (const [name, , profile] of READS) {
        const answer = await read(name, { askMac: false })
        if (profile) {
          expect(answer, name).toMatchObject({
            status: 400,
            body: {
              error: 'InvalidSpaceMac',
              message: `A MAC must be requested with tag "${profile}"`
            }
          })
        } else {
          expect(answer.status, name).toBe(200)
        }
      }
    })

    it('is refused by every read for another space or another repo', async () => {
      const credential = await mint(space)
      for (const [name] of READS) {
        // Another space of the same account.
        expect(
          await read(name, { uri: secondSpace, credential }),
          name
        ).toMatchObject({
          status: 400,
          body: { error: 'InvalidCredential' }
        })
        // A request signed for one account, sent about another (a repo host
        // replaying what it was sent).
        expect(
          await read(name, { repo: LISTED, audience: OWNER, credential }),
          name
        ).toMatchObject({ status: 401, body: { error: 'BadSpaceAudience' } })
      }
    })

    it('finds nothing in the repo of an account that does not hold the space', async () => {
      // LISTED has no KEM key and OWNER has one: anyone can name a space of
      // their own, so no answer may show which, whatever MAC is asked for.
      const cases = [
        { repo: LISTED },
        { repo: LISTED, askMac: false },
        { uri: `at:space/${OWNER}/${TYPE}/never` },
        { uri: `at:space/${OWNER}/${TYPE}/never`, askMac: false }
      ]
      for (const options of cases)
        for (const [name, , , missing] of READS) {
          const answer = await read(name, options)
          if (missing) {
            expect(answer, name).toMatchObject({
              status: 400,
              body: { error: missing }
            })
          } else {
            expect(answer.status, name).toBe(200)
            expect(answer.body.records ?? answer.body.cids, name).toEqual([])
          }
        }
      expect(await database.getPdsRepoKemKey({ did: LISTED })).toBeNull()
    })

    it('answers HEAD as GET, without the body', async () => {
      for (const [name, , profile] of READS) {
        const head = await read(name, { method: 'HEAD' })
        expect(head.status, name).toBe(200)
        expect(head.bytes, name).toHaveLength(0)
        expect(head.headers.get('cache-control')).toBe('private, no-store')
        expect(head.headers.has('signature'), name).toBe(profile !== null)
      }
    })

    it('is refused, with the reference error, when it is not a good credential', async () => {
      const now = Math.floor(Date.now() / 1000)
      const key = signingKeys.get(OWNER)!
      const header = {
        alg: 'ES256K',
        typ: 'atproto-space-credential+jwt',
        kid: '#atproto'
      }
      const claims = {
        iss: OWNER,
        sub: space,
        iat: now,
        exp: now + 600,
        jti: 'jti',
        cnf: { kid: reader.did() }
      }
      const cases: [string, string, number, string][] = [
        ['not a JWT', 'junk', 401, 'BadJwt'],
        [
          'another type',
          await signJwt({ ...header, typ: 'JWT' }, claims, key),
          401,
          'BadJwtType'
        ],
        [
          'an issuer that is not the authority',
          await signJwt(header, { ...claims, iss: LISTED }, key),
          401,
          'BadJwtIss'
        ],
        [
          'a subject that is no space',
          await signJwt(header, { ...claims, sub: OWNER }, key),
          401,
          'BadJwtSub'
        ],
        [
          'no reader key',
          await signJwt(header, { ...claims, cnf: undefined }, key),
          401,
          'BadJwtCnf'
        ],
        [
          'another account’s signature',
          await mint(space, { keypair: signingKeys.get(LISTED)! }),
          401,
          'BadJwtSignature'
        ],
        [
          'expired',
          await signJwt(
            header,
            { ...claims, iat: now - 700, exp: now - 100 },
            key
          ),
          401,
          'JwtExpired'
        ],
        [
          'valid for longer than an hour',
          await signJwt(header, { ...claims, exp: now + 7200 }, key),
          401,
          'BadJwt'
        ]
      ]
      for (const [what, credential, status, error] of cases) {
        for (const [name] of READS) {
          expect(
            await read(name, { credential }),
            `${name}: ${what}`
          ).toMatchObject({ status, body: { error } })
        }
      }
      // The same claims, signed as they should be, are read.
      const good = await signJwt(header, claims, key)
      expect((await read('listRecords', { credential: good })).status).toBe(200)
    })

    it('is refused without the reader’s own signature over it and the audience', async () => {
      const credential = await mint(space)
      const signed = await credentialHeaders(credential, OWNER)
      const stranger = await credentialHeaders(
        credential,
        OWNER,
        await P256Keypair.create()
      )
      const elsewhere = await credentialHeaders(credential, LISTED)
      const cases: Record<string, Record<string, string>> = {
        'no signature': { signature: '', 'signature-input': '' },
        'another key’s signature': stranger,
        'no audience': { ...signed, 'atproto-space-audience': '' },
        'an audience the signature does not cover': {
          ...elsewhere,
          'atproto-space-audience': OWNER
        }
      }
      for (const [what, headers] of Object.entries(cases)) {
        for (const [name] of READS) {
          expect(
            await read(name, { credential, headers }),
            `${name}: ${what}`
          ).toMatchObject({ status: 401, body: { error: 'BadSpaceSignature' } })
        }
      }
      expect(
        await read('listRecords', {
          headers: { authorization: 'Atproto-Space-Credential' }
        })
      ).toMatchObject({ status: 400, body: { error: 'InvalidToken' } })
    })

    it('is refused as revoked until the credential could have expired', async () => {
      const credential = await mint(space)
      const other = await mint(space)
      await database.addPdsSpaceRevokedCredentials({
        space,
        jtis: [jtiOf(credential)],
        expiresAt: Date.now() + 60_000
      })
      for (const [name] of READS) {
        expect(await read(name, { credential }), name).toMatchObject({
          status: 401,
          body: { error: 'CredentialRevoked' }
        })
      }
      expect((await read('listRecords', { credential: other })).status).toBe(
        200
      )
      // The same `jti` in another space is another credential.
      await database.addPdsSpaceRevokedCredentials({
        space: secondSpace,
        jtis: [jtiOf(other)],
        expiresAt: Date.now() + 60_000
      })
      expect((await read('listRecords', { credential: other })).status).toBe(
        200
      )
    })

    it('reads nothing of an account that is turned off or taken down', async () => {
      for (const [status, error] of [
        ['deactivated', 'RepoDeactivated'],
        ['takendown', 'RepoTakendown']
      ] as const) {
        await database.updatePdsRepoStatus({ did: OWNER, status })
        try {
          for (const [name] of READS) {
            expect(await read(name), name).toMatchObject({
              status: 400,
              body: { error }
            })
          }
        } finally {
          await database.updatePdsRepoStatus({ did: OWNER, status: 'active' })
        }
      }
    })

    it('spends the public sync budget per client, before anything is checked', async () => {
      const consume = vi.spyOn(database, 'consumeRateLimit')
      for (const [name] of READS) await read(name, { credential: 'junk' })
      expect(
        consume.mock.calls.map(([{ key }]) =>
          key.slice(APP_RATE_LIMIT_KEY_PREFIX.length)
        )
      ).toEqual([
        'pds:sync:anonymous',
        'pds:sync:anonymous',
        'pds:sync:anonymous',
        'pds:sync:anonymous',
        'pds:sync:anonymous',
        'pds:blob:anonymous',
        'pds:sync:anonymous'
      ])
      consume.mockResolvedValue({
        allowed: false,
        retryAfterSeconds: 7,
        limit: 1,
        remaining: 0,
        resetAt: 0,
        durationSeconds: 60
      })
      const verify = vi.spyOn(database, 'getPdsRepo')
      expect(await read('listRecords')).toMatchObject({
        status: 429,
        body: { error: 'RateLimitExceeded' }
      })
      expect(verify).not.toHaveBeenCalled()
    })

    it('never opens a method a session alone may call', async () => {
      const headers = await credentialHeaders(await mint(space), OWNER)
      for (const [method, name] of [
        ['GET', 'getSpace'],
        ['GET', 'listSpaces'],
        ['POST', 'createRecord'],
        ['POST', 'deleteSpace'],
        ['POST', 'applyWrites']
      ] as const) {
        const answer = await send(method, `com.atproto.space.${name}`, {
          headers,
          ...(method === 'POST' ? { body: { space } } : { params: { space } })
        })
        expect(answer.status, name).toBe(401)
      }
    })
  })

  describe('an authority on another server', () => {
    let key: Secp256k1Keypair
    let held: string

    beforeAll(async () => {
      key = await Secp256k1Keypair.create()
      held = await holdRemoteSpace(REMOTE, 'held')
    })

    const remoteRead = (keypair: Signer = key, uri = held) =>
      mint(uri, { keypair }).then((credential) =>
        read('listRecords', { uri, credential })
      )

    it('is checked with its key from the PLC directory, asked once', async () => {
      plcAnswers(() => key)
      for (let i = 0; i < 3; i++) {
        expect(await remoteRead()).toMatchObject({
          status: 200,
          body: { records: [{ value: { text: 'remote' } }] }
        })
      }
      expect(lookups()).toEqual([`https://plc.directory/${REMOTE}/data`])
      expect(vi.mocked(safeRemoteFetch).mock.calls[0][0]).toMatchObject({
        method: 'GET',
        maxRedirects: 0,
        maxBodyBytes: expect.any(Number),
        timeoutInMilliseconds: 5000
      })
    })

    it('is checked with its key from its did:web document, only one naming that DID', async () => {
      const uri = await holdRemoteSpace(REMOTE_WEB, 'web')
      const webKey = await P256Keypair.create()
      const document = (id: string) =>
        json({
          id,
          verificationMethod: [
            {
              id: `${id}#atproto`,
              type: 'Multikey',
              controller: id,
              publicKeyMultibase: webKey.did().slice('did:key:'.length)
            }
          ]
        })
      vi.mocked(safeRemoteFetch).mockResolvedValue(document(REMOTE_WEB))
      expect((await remoteRead(webKey, uri)).status).toBe(200)
      expect(lookups()).toEqual([
        'https://authority.example/.well-known/did.json'
      ])
      expect(vi.mocked(safeRemoteFetch).mock.calls[0][0]).toMatchObject({
        maxRedirects: 0,
        maxBodyBytes: expect.any(Number)
      })

      resetPdsDidKeyCacheForTests()
      vi.mocked(safeRemoteFetch).mockResolvedValue(
        document('did:web:other.example')
      )
      expect(await remoteRead(webKey, uri)).toMatchObject({
        status: 401,
        body: { error: 'BadJwtIss' }
      })
    })

    it('has its key read again once for a signature the remembered one does not match', async () => {
      let current: Signer = key
      plcAnswers(() => current)
      expect((await remoteRead()).status).toBe(200)

      const rotated = await Secp256k1Keypair.create()
      current = rotated
      expect((await remoteRead(rotated)).status).toBe(200)
      expect(lookups()).toHaveLength(2)

      // A signature by neither key: one more lookup, and a refusal.
      expect(await remoteRead(await Secp256k1Keypair.create())).toMatchObject({
        status: 401,
        body: { error: 'BadJwtSignature' }
      })
      expect(lookups()).toHaveLength(3)

      // With the directory down a forged credential cannot push the good key
      // out.
      vi.mocked(safeRemoteFetch).mockRejectedValue(new Error('down'))
      expect(await remoteRead(await Secp256k1Keypair.create())).toMatchObject({
        body: { error: 'BadJwtSignature' }
      })
      expect((await remoteRead(rotated)).status).toBe(200)
    })

    it('is refused as unknown when no key can be read, without asking again at once', async () => {
      for (let i = 0; i < 2; i++) {
        expect(await remoteRead()).toMatchObject({
          status: 401,
          body: { error: 'BadJwtIss' }
        })
      }
      expect(lookups()).toHaveLength(1)
    })

    it('is refused without a lookup when its DID is over 512 characters or names no public host', async () => {
      for (const authority of [
        `did:web:${'a'.repeat(505)}`,
        'did:web:localhost',
        'did:web:127.0.0.1',
        'did:plc:short'
      ]) {
        const uri = `at:space/${authority}/${TYPE}/x`
        expect(await remoteRead(key, uri), authority).toMatchObject({
          status: 401,
          body: { error: 'BadJwtIss' }
        })
      }
      expect(lookups()).toEqual([])
    })

    it('costs the caller one of its DID lookups only when the network is asked', async () => {
      plcAnswers(() => key)
      const consume = vi.spyOn(database, 'consumeRateLimit')
      await remoteRead()
      await remoteRead()
      expect(
        consume.mock.calls
          .filter(([{ key: spent }]) => spent.includes('pds-space-lookup'))
          .map(([{ key: spent, limit }]) => [
            spent.slice(APP_RATE_LIMIT_KEY_PREFIX.length).split(':')[0],
            limit
          ])
      ).toEqual([
        ['pds-space-lookup-client-5min', PDS_SPACE_LOOKUP_ANONYMOUS_LIMIT],
        ['pds-space-lookup-account-5min', PDS_SPACE_LOOKUPS_PER_ACCOUNT],
        ['pds-space-lookup-host-5min', PDS_SPACE_LOOKUPS_PER_PLC_DIRECTORY]
      ])

      resetPdsDidKeyCacheForTests()
      consume.mockImplementation(async (params) => ({
        allowed: !params.key.includes('pds-space-lookup'),
        retryAfterSeconds: 9,
        limit: params.limit,
        remaining: 0,
        resetAt: Date.now() + 9000,
        durationSeconds: 300
      }))
      expect(await remoteRead()).toMatchObject({
        status: 429,
        body: { error: 'RateLimitExceeded' }
      })
      expect(lookups()).toHaveLength(1)
    })
  })

  describe('a hosted account outside spaces.allowDids', () => {
    it('answers every credential read as one that is not here, with no lookup, read or key made', async () => {
      const ownKey = await database.getPdsRepoKemKey({ did: UNLISTED })
      const getSpace = vi.spyOn(database, 'getPdsSpace')
      const setKemKey = vi.spyOn(database, 'setPdsRepoKemKey')
      const stranger = await P256Keypair.create()
      const answers = async (repo: string) => {
        const own = `at:space/${repo}/${TYPE}/own`
        const remote = `at:space/${REMOTE}/${TYPE}/own`
        const out: unknown[] = []
        for (const [name] of READS) {
          for (const [uri, keypair] of [
            // Its own space, signed by its real key and by another; and a
            // space of an authority elsewhere.
            [own, signingKeys.get(UNLISTED)!],
            [own, stranger],
            [remote, stranger]
          ] as const) {
            const { status, headers, body } = await read(name, {
              uri,
              repo,
              credential: await mint(uri, { keypair })
            })
            out.push({
              name,
              status,
              headers: Array.from(headers).filter(
                ([header]) => !header.startsWith('ratelimit')
              ),
              body: JSON.parse(JSON.stringify(body).replaceAll(repo, '<repo>'))
            })
          }
        }
        return out
      }
      const unlisted = await answers(UNLISTED)
      // Neither known to this server, listed or not.
      expect(await answers(ABSENT)).toEqual(unlisted)
      expect(await answers('did:plc:spacecrednobodynobodynob')).toEqual(
        unlisted
      )
      expect(unlisted).toHaveLength(READS.length * 3)
      for (const answer of unlisted) {
        expect(answer).toMatchObject({
          status: 400,
          body: {
            error: 'RepoNotFound',
            message: 'Could not find repo for DID: <repo>'
          }
        })
      }
      expect(lookups()).toEqual([])
      expect(getSpace).not.toHaveBeenCalled()
      expect(setKemKey).not.toHaveBeenCalled()
      expect(await database.getPdsRepoKemKey({ did: UNLISTED })).toEqual(ownKey)

      // The same reads work once it is listed, so only the list refused them.
      spacesOn([OWNER, UNLISTED])
      expect(
        (await read('listRecords', { uri: unlistedSpace, repo: UNLISTED }))
          .status
      ).toBe(200)
    })

    it('is an issuer like any other here, checked with no lookup', async () => {
      const forged = async (iss: string) => {
        const uri = `at:space/${iss}/${TYPE}/forged`
        const { status, body } = await read('listRecords', {
          uri,
          credential: await mint(uri, { keypair: signingKeys.get(OWNER)! })
        })
        return { status, body }
      }
      expect(await forged(UNLISTED)).toMatchObject({
        status: 401,
        body: { error: 'BadJwtSignature' }
      })
      expect(await forged(UNLISTED)).toEqual(await forged(LISTED))
      expect(lookups()).toEqual([])
    })

    it('answers a revocation notice as one that is not here, with no lookup', async () => {
      const answers = async (aud: string) => {
        const out: unknown[] = []
        for (const iss of [UNLISTED, REMOTE]) {
          const { status, body } = await notify({
            uri: `at:space/${iss}/${TYPE}/own`,
            iss,
            aud,
            keypair: signingKeys.get(UNLISTED)!
          })
          out.push({ status, body })
        }
        return out
      }
      const unlisted = await answers(UNLISTED)
      expect(await answers(ABSENT)).toEqual(unlisted)
      expect(await answers('not a did')).toEqual(unlisted)
      expect(unlisted).toEqual(
        Array(2).fill({
          status: 403,
          body: {
            error: 'Forbidden',
            message: 'Revocation audience does not match a repo hosted here'
          }
        })
      )
      expect(lookups()).toEqual([])
    })
  })

  const serviceToken = (
    {
      iss,
      aud = OWNER,
      header = {},
      ...claims
    }: {
      iss: string
      aud?: string
      header?: Record<string, unknown>
    } & Record<string, unknown>,
    keypair: Signer
  ) => {
    const now = Math.floor(Date.now() / 1000)
    return signJwt(
      { typ: 'JWT', alg: keypair.jwtAlg, ...header },
      {
        iat: now,
        exp: now + 60,
        iss,
        aud,
        lxm: NOTIFY,
        jti: crypto.randomUUID(),
        ...claims
      },
      keypair
    )
  }

  const notify = async ({
    uri = space,
    iss = SpaceRef.parse(uri).spaceDid,
    aud = OWNER,
    keypair = signingKeys.get(iss)!,
    credentials = ['jti'] as unknown[],
    token
  }: {
    uri?: string
    iss?: string
    aud?: string
    keypair?: Signer
    credentials?: unknown[]
    token?: string
  } = {}) =>
    send('POST', NOTIFY, {
      headers: {
        authorization: `Bearer ${token ?? (await serviceToken({ iss, aud }, keypair))}`,
        'content-type': 'application/json'
      },
      body: { space: uri, credentials }
    })

  const revokedExpiries = async () =>
    (
      await db
        .selectFrom('pds_space_revoked_credentials')
        .select('expiresAt')
        .execute()
    ).map(({ expiresAt }) => new Date(expiresAt as never).getTime())

  describe(NOTIFY, () => {
    beforeEach(async () => {
      await db.deleteFrom('pds_space_revoked_credentials').execute()
    })

    it('has the named credentials refused until none of them can be valid', async () => {
      const credential = await mint(space)
      const jti = jtiOf(credential)
      expect((await read('listRecords', { credential })).status).toBe(200)

      const before = Date.now()
      const answer = await notify({ credentials: [jti, 'other', jti, 'other'] })
      expect(answer.status).toBe(200)
      expect(answer.bytes).toHaveLength(0)
      expect(answer.headers.get('cache-control')).toBe('private, no-store')
      expect(await read('listRecords', { credential })).toMatchObject({
        status: 401,
        body: { error: 'CredentialRevoked' }
      })
      // Twice an hour, a credential's longest life.
      const expiries = await revokedExpiries()
      expect(expiries).toHaveLength(2)
      for (const expiresAt of expiries) {
        expect(expiresAt).toBeGreaterThanOrEqual(before + 7_200_000)
        expect(expiresAt).toBeLessThanOrEqual(Date.now() + 7_200_000)
      }
      expect(lookups()).toEqual([])
    })

    it('takes an authority elsewhere at its word about its own spaces only', async () => {
      const key = await P256Keypair.create()
      plcAnswers(() => key)
      const uri = await holdRemoteSpace(REMOTE, 'revoked')
      expect((await notify({ uri, keypair: key })).status).toBe(200)
      expect(lookups()).toEqual([`https://plc.directory/${REMOTE}/data`])
      expect(await revokedExpiries()).toHaveLength(1)

      expect(await notify({ iss: REMOTE, keypair: key })).toMatchObject({
        status: 403,
        body: {
          error: 'Forbidden',
          message: 'Revocation issuer is not the space authority'
        }
      })
      expect(await revokedExpiries()).toHaveLength(1)
    })

    it('is kept for a space elsewhere the account has no copy of yet, and answers the same', async () => {
      const key = await P256Keypair.create()
      plcAnswers(() => key)
      const shown = ({
        status,
        bytes,
        headers
      }: Awaited<ReturnType<typeof notify>>) => ({
        status,
        bytes: bytes.length,
        headers: Array.from(headers)
          .map(([name]) => name)
          .sort()
      })
      const uri = `at:space/${REMOTE}/${TYPE}/nobodys`
      const unheld = await notify({ uri, keypair: key })
      expect(await revokedExpiries()).toHaveLength(1)
      // OWNER's space, told to LISTED, which may write there next.
      const elsewhere = await notify({ aud: LISTED, credentials: ['two'] })
      expect(await revokedExpiries()).toHaveLength(2)
      // Nothing can be issued for an own space that does not exist.
      const missing = await notify({ uri: `at:space/${OWNER}/${TYPE}/none` })
      expect(await revokedExpiries()).toHaveLength(2)

      const held = await notify({ credentials: ['three'] })
      expect(await revokedExpiries()).toHaveLength(3)
      expect(held.status).toBe(200)
      expect(shown(unheld)).toEqual(shown(held))
      expect(shown(elsewhere)).toEqual(shown(held))
      expect(shown(missing)).toEqual(shown(held))
    })

    it('refuses a credential revoked before the account’s first write to its space', async () => {
      const key = await P256Keypair.create()
      plcAnswers(() => key)
      const uri = `at:space/${REMOTE}/${TYPE}/later`
      const credential = await mint(uri, { keypair: key })
      await notify({ uri, keypair: key, credentials: [jtiOf(credential)] })
      await holdRemoteSpace(REMOTE, 'later')
      expect(await read('listRecords', { uri, credential })).toMatchObject({
        status: 401,
        body: { error: 'CredentialRevoked' }
      })
      const fresh = await mint(uri, { keypair: key })
      expect(
        (await read('listRecords', { uri, credential: fresh })).status
      ).toBe(200)
    })

    it('spends a budget of the account for spaces it has no copy of, whoever sends them', async () => {
      const key = await P256Keypair.create()
      plcAnswers(() => key)
      const held = await holdRemoteSpace(REMOTE, 'budget')
      const consumeRateLimit = database.consumeRateLimit
      const spent: number[] = []
      vi.spyOn(database, 'consumeRateLimit').mockImplementation(
        async (params) => {
          if (!params.key.includes('revoked-unheld')) {
            return consumeRateLimit(params)
          }
          spent.push(params.limit)
          return {
            allowed: false,
            retryAfterSeconds: 9,
            limit: params.limit,
            remaining: 0,
            resetAt: Date.now() + 9000,
            durationSeconds: 300
          }
        }
      )
      for (const authority of [REMOTE, 'did:plc:spacecredremotetwotwotwo']) {
        expect(
          await notify({
            uri: `at:space/${authority}/${TYPE}/unheld`,
            keypair: key
          })
        ).toMatchObject({ status: 429, body: { error: 'RateLimitExceeded' } })
      }
      expect(spent).toEqual(
        Array(2).fill(PDS_SPACE_UNHELD_REVOCATIONS_PER_ISSUER)
      )
      expect(await revokedExpiries()).toEqual([])
      expect((await notify({ uri: held, keypair: key })).status).toBe(200)
      expect((await notify()).status).toBe(200)
      expect(spent).toHaveLength(2)
    })

    it('gives each sender a share of that budget, and spends neither when one is gone', async () => {
      const key = await P256Keypair.create()
      plcAnswers(() => key)
      const consume = vi.spyOn(database, 'consumeRateLimit')
      const spent = () =>
        consume.mock.calls.flatMap(([{ key, limit }]) =>
          key.includes('revoked-unheld') ? [{ key, limit }] : []
        )
      const senders = ['one', 'two'].map(
        (name) => `did:plc:spacecredshare${name}${'x'.repeat(7)}`
      )
      const send = (authority: string) =>
        notify({ uri: `at:space/${authority}/${TYPE}/unheld`, keypair: key })
      // The first has used its share up; the account's budget is as it was.
      expect((await send(senders[0])).status).toBe(200)
      const [share, total] = spent()
      expect([share.limit, total.limit]).toEqual([
        PDS_SPACE_UNHELD_REVOCATIONS_PER_ISSUER,
        PDS_SPACE_UNHELD_REVOCATIONS_PER_HOUR
      ])
      for (let used = 1; used < share.limit; used += 1) {
        await consumePdsSpaceUnheldRevocationRateLimit(database, {
          iss: senders[0],
          did: OWNER
        })
      }
      consume.mockClear()
      expect(await send(senders[0])).toMatchObject({
        status: 429,
        body: { error: 'RateLimitExceeded' }
      })
      expect(spent()).toEqual([])
      expect((await send(senders[1])).status).toBe(200)
      expect(spent().at(-1)!.key).toBe(total.key)

      // Nor does the account's spent budget cost a sender its share.
      const checkRateLimit = database.checkRateLimit
      const checked = vi
        .spyOn(database, 'checkRateLimit')
        .mockImplementation(async (params) => ({
          ...(await checkRateLimit(params)),
          ...(params.key === total.key ? { remaining: 0 } : {})
        }))
      consume.mockClear()
      const refused = await send(senders[1])
      checked.mockRestore()
      expect(refused.status).toBe(429)
      expect(spent()).toEqual([])
    })

    it('takes a token whose times have a fraction of a second', async () => {
      const now = Date.now() / 1000
      const token = await serviceToken(
        { iss: OWNER, iat: now, exp: now + 60.123456 },
        signingKeys.get(OWNER)!
      )
      expect((await notify({ token })).status).toBe(200)
      expect(await notify({ token })).toMatchObject({
        body: { error: 'JwtReplayed' }
      })
    })

    it('is taken for an account that is turned off or taken down', async () => {
      for (const status of ['deactivated', 'takendown'] as const) {
        await database.updatePdsRepoStatus({ did: OWNER, status })
        try {
          expect((await notify()).status, status).toBe(200)
        } finally {
          await database.updatePdsRepoStatus({ did: OWNER, status: 'active' })
        }
      }
    })

    it('refuses a token that is not the authority’s for this one call', async () => {
      const now = Math.floor(Date.now() / 1000)
      const key = signingKeys.get(OWNER)!
      const base = { iss: OWNER }
      const cases: [string, string, string][] = [
        ['junk', 'a.b.c', 'BadJwt'],
        [
          'a session token’s type',
          await serviceToken({ ...base, header: { typ: 'at+jwt' } }, key),
          'BadJwtType'
        ],
        [
          'expired',
          await serviceToken({ ...base, exp: now - 60 }, key),
          'JwtExpired'
        ],
        [
          'valid for a day',
          await serviceToken({ ...base, exp: now + 86_400 }, key),
          'BadJwtLifetime'
        ],
        [
          'another method',
          await serviceToken(
            { ...base, lxm: 'com.atproto.space.notifyRepoUpdate' },
            key
          ),
          'BadJwtLexiconMethod'
        ],
        [
          'no method',
          await serviceToken({ ...base, lxm: undefined }, key),
          'BadJwtLexiconMethod'
        ],
        [
          'no jti',
          await serviceToken({ ...base, jti: undefined }, key),
          'BadJwt'
        ],
        [
          'another key',
          await serviceToken(base, signingKeys.get(LISTED)!),
          'BadJwtSignature'
        ],
        [
          'another algorithm',
          await serviceToken({ ...base, header: { alg: 'none' } }, key),
          'BadJwtSignature'
        ],
        [
          'an empty algorithm',
          await serviceToken({ ...base, header: { alg: '' } }, key),
          'BadJwt'
        ]
      ]
      for (const [what, token, error] of cases) {
        expect(await notify({ token }), what).toMatchObject({
          status: 401,
          body: { error }
        })
      }
      expect(await send('POST', NOTIFY, { body: {} })).toMatchObject({
        status: 401,
        body: { error: 'MissingJwt' }
      })

      const token = await serviceToken(base, key)
      expect((await notify({ token })).status).toBe(200)
      expect(await notify({ token })).toMatchObject({
        status: 401,
        body: { error: 'JwtReplayed' }
      })
      expect(await revokedExpiries()).toHaveLength(1)
    })

    it('takes 1 to 100 credentials of a well-formed space', async () => {
      const many = Array.from({ length: 101 }, (_, i) => `jti-${i}`)
      expect((await notify({ credentials: many.slice(1) })).status).toBe(200)
      expect(await revokedExpiries()).toHaveLength(100)
      for (const body of [
        { credentials: many },
        { credentials: [] },
        { credentials: [''] },
        { credentials: [1] },
        { uri: 'at:space/nope', iss: OWNER }
      ]) {
        expect(
          await notify(body),
          JSON.stringify(body).slice(0, 40)
        ).toMatchObject({ status: 400, body: { error: 'InvalidRequest' } })
      }
      expect(
        (await notify({ credentials: ['x'.repeat(160 * 1024)] })).status
      ).toBe(413)
    })

    it('is limited per authority, once its token is verified', async () => {
      const consume = vi.spyOn(database, 'consumeRateLimit')
      const revocations = () =>
        consume.mock.calls.flatMap(([{ key, limit }]) =>
          key.includes('pds-space-notify-revoked') ? [limit] : []
        )
      await notify({ keypair: signingKeys.get(LISTED)! })
      expect(revocations()).toEqual([])
      await notify()
      expect(revocations()).toContain(PDS_SPACE_REVOCATIONS_PER_HOUR)

      const add = vi.spyOn(database, 'addPdsSpaceRevokedCredentials')
      consume.mockImplementation(async (params) => ({
        allowed: !params.key.includes('pds-space-notify-revoked'),
        retryAfterSeconds: 9,
        limit: params.limit,
        remaining: 0,
        resetAt: Date.now() + 9000,
        durationSeconds: 300
      }))
      expect(await notify()).toMatchObject({
        status: 429,
        body: { error: 'RateLimitExceeded' }
      })
      expect(add).not.toHaveBeenCalled()
    })
  })

  describe(REPO_UPDATE, () => {
    const DIGEST = { $bytes: Buffer.alloc(32, 9).toString('base64') }

    // By default OWNER's server telling OWNER of its write to `space`.
    const notifyWrite = async ({
      uri = space,
      repo = OWNER,
      iss = repo,
      aud = `${SpaceRef.parse(uri).spaceDid}#atproto_pds`,
      keypair = signingKeys.get(iss)!,
      claims = {},
      ...body
    }: {
      uri?: string
      repo?: string
      iss?: string
      aud?: string
      keypair?: Signer
      claims?: Record<string, unknown>
      repoRev?: unknown
      data?: unknown
    } = {}) =>
      send('POST', REPO_UPDATE, {
        headers: {
          authorization: `Bearer ${await serviceToken({ iss, aud, lxm: REPO_UPDATE, ...claims }, keypair)}`,
          'content-type': 'application/json'
        },
        body: {
          space: uri,
          repo,
          repoRev: TID.nextStr(),
          data: DIGEST,
          ...body
        }
      })

    const writersOf = async (uri: string) => {
      const row = await database.getPdsSpace({
        did: SpaceRef.parse(uri).spaceDid,
        uri
      })
      return database.listPdsSpaceWriters({ spaceId: row!.id })
    }

    it('tells the space’s sync services of a new write, and of no repeated one', async () => {
      const spaceId = (await database.getPdsSpace({ did: OWNER, uri: space }))!
        .id
      await database.putPdsSpaceNotifyRegistration({
        spaceId,
        endpoint: 'https://sync.example',
        token: 'inbound',
        expiresAt: Date.now() + 60_000,
        maxRegistrations: 200
      })
      const fetched = vi.mocked(safeRemoteFetch)
      fetched.mockReset()
      fetched.mockResolvedValue({ statusCode: 200 } as never)
      const repoRev = TID.nextStr()
      for (let i = 0; i < 2; i++) {
        expect((await notifyWrite({ repoRev })).status).toBe(200)
      }
      expect(fetched.mock.calls.map(([{ url }]) => url)).toEqual([
        'https://sync.example/xrpc/com.atproto.space.notifySpaceUpdate'
      ])
      expect(JSON.parse(fetched.mock.calls[0][0].body as string)).toMatchObject(
        {
          space,
          token: 'inbound',
          update: {
            $type: 'com.atproto.space.defs#repoWrite',
            repo: OWNER,
            repoRev
          }
        }
      )
      await db
        .deleteFrom('pds_space_notify_registrations')
        .where('spaceId', '=', spaceId)
        .execute()
      fetched.mockReset()
    })

    it('records the authority’s own write, addressed either way, and moves the space on', async () => {
      const uri = await createSpaceWithRecord(OWNER, 'noticed')
      const [before] = await writersOf(uri)
      for (const aud of [OWNER, `${OWNER}#atproto_pds`]) {
        const repoRev = TID.nextStr()
        const answer = await notifyWrite({ uri, aud, repoRev })
        expect(answer.status).toBe(200)
        expect(answer.bytes).toHaveLength(0)
        expect(answer.headers.get('cache-control')).toBe('private, no-store')
        const [writer] = await writersOf(uri)
        expect(writer).toMatchObject({
          writerDid: OWNER,
          repoRev,
          data: Buffer.alloc(32, 9)
        })
        expect(writer.spaceRev > before.spaceRev).toBe(true)
      }
      const [stored] = await writersOf(uri)
      // An older commit is accepted and changes nothing.
      expect((await notifyWrite({ uri, repoRev: before.repoRev })).status).toBe(
        200
      )
      expect(await writersOf(uri)).toEqual([stored])
      expect(lookups()).toEqual([])
    })

    it('refuses a writer from elsewhere alike, looked up too, for a space that is not there', async () => {
      const key = await P256Keypair.create()
      plcAnswers(() => key)
      const writers = await writersOf(space)
      const answers = []
      const missing = `at:space/${OWNER}/${TYPE}/nobodys`
      for (const uri of [space, missing]) {
        resetPdsDidKeyCacheForTests()
        const { status, body } = await notifyWrite({
          uri,
          repo: REMOTE,
          keypair: key
        })
        answers.push({ status, body })
      }
      expect(lookups()).toHaveLength(2)
      expect(answers).toEqual(
        Array(2).fill({
          status: 403,
          body: {
            error: 'Forbidden',
            message: 'Repo is not authorized to write to the space'
          }
        })
      )
      // Another listed account of this server is no writer either.
      expect(await notifyWrite({ repo: LISTED })).toMatchObject({
        status: 403
      })
      // A forged notice is refused as one, there or not.
      for (const uri of [space, missing]) {
        expect(
          await notifyWrite({
            uri,
            repo: REMOTE,
            keypair: signingKeys.get(OWNER)!
          })
        ).toMatchObject({ status: 401, body: { error: 'BadJwtSignature' } })
      }
      expect(await writersOf(space)).toEqual(writers)
    })

    it('answers SpaceNotFound for an authority that is not here or not listed, with no lookup', async () => {
      const answers = []
      for (const authority of [UNLISTED, ABSENT, REMOTE]) {
        const { status, body } = await notifyWrite({
          uri: `at:space/${authority}/${TYPE}/own`,
          repo: REMOTE,
          keypair: signingKeys.get(OWNER)!
        })
        answers.push({ status, body })
      }
      expect(answers).toEqual(
        Array(3).fill({
          status: 400,
          body: { error: 'SpaceNotFound', message: 'Space not found' }
        })
      )
      expect(
        await notifyWrite({ uri: `at:space/${OWNER}/${TYPE}/nobodys` })
      ).toMatchObject({ status: 400, body: { error: 'SpaceNotFound' } })
      expect(lookups()).toEqual([])
    })

    it('refuses a token that is not the writer’s for this authority and call', async () => {
      const refused = async (
        options: Parameters<typeof notifyWrite>[0],
        status: number,
        body: Record<string, unknown>
      ) =>
        expect(
          await notifyWrite(options),
          JSON.stringify(options)
        ).toMatchObject({ status, body })
      await refused({ iss: LISTED }, 403, {
        error: 'Forbidden',
        message: 'Notification iss does not match the repo'
      })
      for (const aud of [LISTED, `${OWNER}#atproto_labeler`]) {
        await refused({ aud }, 403, {
          error: 'Forbidden',
          message: 'Notification aud does not match the space authority'
        })
      }
      await refused({ claims: { lxm: NOTIFY } }, 401, {
        error: 'BadJwtLexiconMethod'
      })
      const jti = crypto.randomUUID()
      expect((await notifyWrite({ claims: { jti } })).status).toBe(200)
      await refused({ claims: { jti } }, 401, { error: 'JwtReplayed' })
      expect(lookups()).toEqual([])
    })

    it('is taken for an authority that is turned off or taken down, not one that moved away', async () => {
      for (const status of ['deactivated', 'takendown'] as const) {
        await database.updatePdsRepoStatus({ did: OWNER, status })
        try {
          expect((await notifyWrite()).status, status).toBe(200)
        } finally {
          await database.updatePdsRepoStatus({ did: OWNER, status: 'active' })
        }
      }
      const getRepo = database.getPdsRepo
      vi.spyOn(database, 'getPdsRepo').mockImplementation(async (params) => {
        const repo = await getRepo(params)
        return (
          repo && {
            ...repo,
            plcOperation: JSON.stringify({
              services: { atproto_pds: { endpoint: 'https://else.example' } }
            })
          }
        )
      })
      expect(await notifyWrite()).toMatchObject({
        status: 400,
        body: { error: 'SpaceNotFound' }
      })
    })

    it('takes a rev up to five minutes ahead, and no malformed notice', async () => {
      const uri = await createSpaceWithRecord(OWNER, 'future')
      const revIn = (ms: number) =>
        TID.fromTime((Date.now() + ms) * 1000, 1).toString()
      expect(
        (await notifyWrite({ uri, repoRev: revIn(4.9 * 60_000) })).status
      ).toBe(200)
      expect(
        await notifyWrite({ uri, repoRev: revIn(5.1 * 60_000) })
      ).toMatchObject({ status: 400, body: { error: 'FutureRev' } })
      const stored = await writersOf(uri)

      for (const body of [
        { repoRev: 'not a tid' },
        { data: 'text' },
        { data: { $bytes: '****' } },
        { data: { $bytes: Buffer.alloc(31).toString('base64') } },
        { data: { $bytes: Buffer.alloc(33).toString('base64') } }
      ]) {
        expect(
          await notifyWrite({ uri, ...body }),
          JSON.stringify(body)
        ).toMatchObject({ status: 400, body: { error: 'InvalidRequest' } })
      }
      expect(await writersOf(uri)).toEqual(stored)
    })

    it('is limited per writer, once its token is verified', async () => {
      const consume = vi.spyOn(database, 'consumeRateLimit')
      const spent = () =>
        consume.mock.calls.flatMap(([{ key, limit }]) =>
          /pds-space-notify-(?:hour|day):/.test(key) ? [limit] : []
        )
      await notifyWrite({ keypair: signingKeys.get(LISTED)! })
      expect(spent()).toEqual([])
      await notifyWrite()
      expect(spent()).toEqual([
        PDS_SPACE_REPO_UPDATES_PER_HOUR,
        PDS_SPACE_REPO_UPDATES_PER_DAY
      ])

      const record = vi.spyOn(database, 'recordPdsSpaceWriter')
      consume.mockImplementation(async (params) => ({
        allowed: !params.key.includes('pds-space-notify-hour'),
        retryAfterSeconds: 9,
        limit: params.limit,
        remaining: 0,
        resetAt: Date.now() + 9000,
        durationSeconds: 300
      }))
      expect(await notifyWrite()).toMatchObject({
        status: 429,
        body: { error: 'RateLimitExceeded' }
      })
      expect(record).not.toHaveBeenCalled()
    })
  })

  it('logs no credential, signature, reader key or space', async () => {
    const lines: unknown[] = []
    for (const level of ['info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(logger, level).mockImplementation((entry: unknown) => {
        const err = (entry as { err?: Error }).err
        lines.push(entry, err?.message, err?.stack)
      })
    }
    const uri = `at:space/${REMOTE}/${TYPE}/logged`
    const credential = await mint(uri, { keypair: signingKeys.get(OWNER)! })
    const headers = await credentialHeaders(credential, OWNER)
    // Unreadable keys, a forged signature, a revoked credential, a failure.
    await read('listRecords', { uri, credential })
    await read('listRecords', {
      credential: await mint(space, { keypair: signingKeys.get(LISTED)! })
    })
    await notify({ uri, iss: REMOTE, keypair: signingKeys.get(OWNER)! })
    const revoked = await mint(space)
    expect((await notify({ credentials: [jtiOf(revoked)] })).status).toBe(200)
    expect(
      (await read('listRecords', { credential: revoked })).body.error
    ).toBe('CredentialRevoked')
    vi.spyOn(database, 'isPdsSpaceCredentialRevoked').mockRejectedValue(
      new Error('boom')
    )
    expect((await read('listRecords')).status).toBe(500)

    const text = lines
      .map((line) => (typeof line === 'string' ? line : JSON.stringify(line)))
      .join('\n')
    expect(text).toContain('boom')
    expect(text).toContain(REMOTE)
    for (const secret of [
      credential,
      credential.split('.')[2],
      jtiOf(credential),
      revoked,
      jtiOf(revoked),
      headers.signature,
      reader.did(),
      'at:space',
      TYPE
    ]) {
      expect(text).not.toContain(secret)
    }
  })

  it('answers 501 to every method where Spaces is off', async () => {
    setPdsOAuthEnv()
    for (const [name] of READS) {
      expect((await read(name)).status, name).toBe(501)
    }
    expect((await notify()).status).toBe(501)
    expect(lookups()).toEqual([])
  })
})
