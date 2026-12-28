import { TID } from '@atproto/common'
import { Secp256k1Keypair } from '@atproto/crypto'
import { parseCid } from '@atproto/lex-data'
import { jsonToLex } from '@atproto/lex-json'
import {
  COMMIT_MAC_PROFILE,
  RECORD_MAC_PROFILE,
  type SpaceCommit,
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
import { getPdsSessionKeys } from '@/lib/config/blueskyPds'
import { MediaStorageType } from '@/lib/config/mediaStorage'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import {
  createAppPassword,
  verifyAppPassword
} from '@/lib/services/pds/appPasswords'
import { uploadPdsBlob } from '@/lib/services/pds/blobs'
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
import { createPdsRepo } from '@/lib/services/pds/repo'
import { pruneDeletedPdsRepos } from '@/lib/services/pds/retention'
import { createPdsSession } from '@/lib/services/pds/sessions'
import { getQueue } from '@/lib/services/queue'
import { TEST_PASSWORD_HASH } from '@/lib/stub/const'

import { applySpaceWrites } from './repo'

const holder = vi.hoisted(() => ({ db: null as Database | null }))
vi.mock('@/lib/database', () => ({ getDatabase: () => holder.db }))
// A write to another authority's space queues a notice; none is delivered.
vi.mock('@/lib/services/queue', () => ({ getQueue: vi.fn() }))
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
const AUDIENCE = `did:web:${TEST_PDS_HOSTNAME}`
const TYPE = 'com.example.test.space'
const OWNER = 'did:plc:spacexrpcownerownerowner'
const OTHER = 'did:plc:spacexrpcotherotherother'
const ELSEWHERE = 'did:plc:spacexrpcelsewhereelsewh'
const POLICY = { $type: 'com.atproto.personalspace.policy' }
const PRIVATE_RKEY = TID.nextStr()
const COLLECTIONS = [
  'com.example.note',
  'x.a.b',
  'x.a.b.c',
  'app.bsky.feed.post',
  'app.bsky.graph.follow'
]
// A CID's bytes in base58btc (`z…`), a base the canonical base32 form is not.
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const toBase58btc = (bytes: Uint8Array) => {
  let value = BigInt(`0x${Buffer.from(bytes).toString('hex')}`)
  let out = ''
  while (value > 0n) {
    out = BASE58[Number(value % 58n)] + out
    value /= 58n
  }
  for (const byte of bytes) {
    if (byte !== 0) break
    out = `1${out}`
  }
  return `z${out}`
}

const hash = (value: string) =>
  crypto.createHash('sha256').update(value).digest('base64url')

const fullScope = (did: string, extra = '') =>
  `atproto space:${TYPE}?authority=${did}${COLLECTIONS.map((c) => `&collection=${c}`).join('')}&manage=create&manage=update&manage=delete${extra}`

type Credentials =
  | {
      kind: 'oauth'
      token: string
      key: Awaited<ReturnType<typeof generateDpopKey>>
    }
  | { kind: 'bearer'; token: string }
  | { kind: 'none' }

type Answer = {
  status: number
  headers: Headers
  body: Record<string, unknown>
  bytes: Uint8Array
}

describe('atproto Spaces methods', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb
  const saved = {
    pds: process.env.ACTIVITIES_BLUESKY_PDS,
    keys: process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS
  }
  const config = getConfig()
  let blobDir: string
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
      signingKey: await Secp256k1Keypair.create({ exportable: true })
    })
    return actor
  }

  const spacesOn = () =>
    setPdsOAuthEnv({ spaces: { enabled: true, allowDids: [OWNER] } })

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    holder.db = database
    blobDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pds-space-blobs-'))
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
    await createAccount('spaceowner', OWNER)
    await createAccount('spaceother', OTHER)
    const { setServedDomainsForTests } =
      await import('@/lib/services/domains/servedDomainSnapshot')
    setServedDomainsForTests([TEST_DOMAIN])
  })

  const publish = vi.fn(async (_message: unknown) => {})

  beforeEach(() => {
    spacesOn()
    publish.mockClear()
    vi.mocked(getQueue).mockReturnValue({ publish } as never)
  })

  afterAll(async () => {
    vi.mocked(getConfig).mockReturnValue(config)
    const { resetServedDomainsForTests } =
      await import('@/lib/services/domains/servedDomainSnapshot')
    resetServedDomainsForTests()
    for (const [name, value] of [
      ['ACTIVITIES_BLUESKY_PDS', saved.pds],
      ['ACTIVITIES_BLUESKY_PDS_SESSION_KEYS', saved.keys]
    ] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await fs.rm(blobDir, { recursive: true, force: true })
    await testDb.destroy()
  })

  // An OAuth session granted `scope`, as the code exchange would store it.
  const oauth = async (did: string, scope: string): Promise<Credentials> => {
    const key = await generateDpopKey()
    const id = `space-${crypto.randomBytes(8).toString('hex')}`
    const expiresAt = Date.now() + 600_000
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
    return { kind: 'oauth', token, key }
  }

  const appPassword = async (did: string): Promise<Credentials> => {
    const { password } = await createAppPassword({
      database,
      did,
      name: `app-${crypto.randomBytes(4).toString('hex')}`,
      privileged: true
    })
    const verified = await verifyAppPassword({ database, did, password })
    const tokens = await createPdsSession({
      database,
      domain: TEST_DOMAIN,
      appPassword: verified!
    })
    return { kind: 'bearer', token: tokens.accessJwt }
  }

  const xrpc = async (
    credentials: Credentials,
    method: 'GET' | 'POST',
    nsid: string,
    {
      params = {},
      body,
      headers = {}
    }: {
      params?: Record<string, string | number | boolean>
      body?: unknown
      headers?: Record<string, string>
    } = {}
  ): Promise<Answer> => {
    const url = new URL(`${TEST_ISSUER}/xrpc/${nsid}`)
    for (const [name, value] of Object.entries(params)) {
      url.searchParams.set(name, String(value))
    }
    const requestHeaders: Record<string, string> = {
      host: TEST_PDS_HOSTNAME,
      ...headers
    }
    if (credentials.kind === 'oauth') {
      requestHeaders.authorization = `DPoP ${credentials.token}`
      requestHeaders.dpop = await makeDpopProof({
        key: credentials.key,
        method,
        url: `${TEST_ISSUER}/xrpc/${nsid}`,
        nonce: currentDpopNonce(),
        accessToken: credentials.token
      })
    } else if (credentials.kind === 'bearer') {
      requestHeaders.authorization = `Bearer ${credentials.token}`
    }
    if (body !== undefined) requestHeaders['content-type'] = 'application/json'
    const req = new NextRequest(url, {
      method,
      headers: requestHeaders,
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    const handler = method === 'POST' ? xrpcPost : xrpcGet
    const res = await handler(req, {
      params: Promise.resolve({ nsid: [nsid] })
    })
    const bytes = new Uint8Array(await res.arrayBuffer())
    let parsed: Record<string, unknown> = {}
    if (res.headers.get('content-type')?.includes('json')) {
      parsed = JSON.parse(Buffer.from(bytes).toString('utf8'))
    }
    return { status: res.status, headers: res.headers, body: parsed, bytes }
  }

  // The write budgets a spy on `consumeRateLimit` saw spent, by bucket and
  // window, with their cost (the OAuth replay check is not a budget).
  const writeBudgetSpends = (consume: {
    mock: { calls: Parameters<Database['consumeRateLimit']>[] }
  }) =>
    consume.mock.calls.flatMap(([params]) => {
      const bucket = params.key.match(/:(pds-(?:space-)?write-[a-z]+):/)?.[1]
      return bucket ? [[bucket, params.cost]] : []
    })

  const createSpace = async (owner: Credentials) => {
    const res = await xrpc(owner, 'POST', 'com.atproto.space.createSpace', {
      body: { spaceType: TYPE, skey: `s${++skey}`, policy: POLICY }
    })
    expect(res.status).toBe(200)
    return res.body.space as string
  }

  const kemKeyDid = async () =>
    (await database.getPdsRepoKemKey({ did: OWNER }))!
      .kemKeyDid as `did:key:${string}`

  const toCommit = (json: unknown) => jsonToLex(json as never) as SpaceCommit

  // A space's stored records, as `collection/rkey` paths.
  const storedPaths = async (space: string) => {
    const row = await database.getPdsSpace({ did: OWNER, uri: space })
    const { records } = await database.listPdsSpaceRecords({
      spaceId: row!.id
    })
    return records.map((record) => `${record.collection}/${record.rkey}`)
  }

  describe('an own personal space, end to end', () => {
    it('writes, lists and serves a verified commit, record and STAR repo', async () => {
      const owner = await oauth(OWNER, fullScope(OWNER))
      const space = await createSpace(owner)
      expect(space).toMatch(new RegExp(`^at:space/${OWNER}/${TYPE}/s\\d+$`))

      const writes = await xrpc(
        owner,
        'POST',
        'com.atproto.space.applyWrites',
        {
          body: {
            space,
            repo: OWNER,
            writes: ['x.a.b', 'x.a.b.c', 'com.example.note'].map(
              (collection) => ({
                $type: 'com.atproto.space.applyWrites#create',
                collection,
                rkey: 'k1',
                value: { text: collection }
              })
            )
          }
        }
      )
      expect(writes.status).toBe(200)
      expect(writes.headers.get('cache-control')).toBe('private, no-store')
      expect(writes.body.results).toEqual(
        ['x.a.b', 'x.a.b.c', 'com.example.note'].map((collection) => ({
          $type: 'com.atproto.space.applyWrites#createResult',
          uri: `${space}/${OWNER}/${collection}/k1`,
          cid: expect.any(String),
          validationStatus: 'unknown'
        }))
      )

      // listRecords: descending path order, as the reference PDS lists.
      const list = await xrpc(owner, 'GET', 'com.atproto.space.listRecords', {
        params: { space, repo: OWNER }
      })
      expect(
        (list.body.records as { collection: string }[]).map((r) => r.collection)
      ).toEqual(['x.a.b', 'x.a.b.c', 'com.example.note'])

      // getLatestCommit with a commit MAC keyed to the stored KEM key.
      const commitMac = await encapsulate(await kemKeyDid())
      const latest = await xrpc(
        owner,
        'GET',
        'com.atproto.space.getLatestCommit',
        {
          params: { space, repo: OWNER },
          headers: {
            'accept-signature': formatMacRequest(
              COMMIT_MAC_PROFILE,
              commitMac.keyShare
            )
          }
        }
      )
      expect(latest.status).toBe(200)
      expect(latest.headers.get('vary')).toContain('Accept-Signature')
      expect(latest.headers.get('access-control-expose-headers')).toContain(
        'atproto-space-commit'
      )
      const commit = toCommit(latest.body.commit)
      expect(commit).toMatchObject({ ver: 1, repo: OWNER, space })
      verifyCommitMac(commit, { ...commitMac, headers: latest.headers })

      // getRepo: a STAR that verifies against the commit, in path byte order.
      const repoMac = await encapsulate(await kemKeyDid())
      const star = await xrpc(owner, 'GET', 'com.atproto.space.getRepo', {
        params: { space, repo: OWNER },
        headers: {
          'accept-signature': formatMacRequest(
            COMMIT_MAC_PROFILE,
            repoMac.keyShare
          )
        }
      })
      expect(star.status).toBe(200)
      expect(star.headers.get('content-type')).toBe('application/vnd.dasl.star')
      const verified = await verifyRepoStarFull([star.bytes], {
        ...repoMac,
        headers: star.headers,
        space: space as never,
        repo: OWNER
      })
      expect(verified.commit.rev).toBe(commit.rev)
      expect(verified.records.map((r) => `${r.collection}/${r.rkey}`)).toEqual([
        'com.example.note/k1',
        'x.a.b.c/k1',
        'x.a.b/k1'
      ])

      // getRecord with a record MAC.
      const recordMac = await encapsulate(await kemKeyDid())
      const record = await xrpc(owner, 'GET', 'com.atproto.space.getRecord', {
        params: { space, repo: OWNER, collection: 'x.a.b', rkey: 'k1' },
        headers: {
          'accept-signature': formatMacRequest(
            RECORD_MAC_PROFILE,
            recordMac.keyShare
          )
        }
      })
      expect(record.body).toMatchObject({
        uri: `${space}/${OWNER}/x.a.b/k1`,
        value: { $type: 'x.a.b', text: 'x.a.b' }
      })
      await verifyRecord(record.body as never, {
        ...recordMac,
        headers: record.headers,
        uri: `${space}/${OWNER}/x.a.b/k1` as never
      })

      // Without a MAC request the owner gets no MAC; a bad key share is refused.
      const plain = await xrpc(
        owner,
        'GET',
        'com.atproto.space.getLatestCommit',
        {
          params: { space, repo: OWNER }
        }
      )
      expect(plain.headers.get('signature')).toBeNull()
      const bad = await xrpc(
        owner,
        'GET',
        'com.atproto.space.getLatestCommit',
        {
          params: { space, repo: OWNER },
          headers: {
            'accept-signature': formatMacRequest(
              COMMIT_MAC_PROFILE,
              'did:key:zDnaeNotAKeyShareAtAll' as never
            )
          }
        }
      )
      expect(bad.status).toBe(400)
      expect(bad.body.error).toBe('InvalidSpaceMac')

      // putRecord updates, deleteRecord is idempotent, listRepoOps tells it all.
      const put = await xrpc(owner, 'POST', 'com.atproto.space.putRecord', {
        body: {
          space,
          repo: OWNER,
          collection: 'x.a.b',
          rkey: 'k1',
          record: { text: 'v2' }
        }
      })
      expect(put.status).toBe(200)
      for (let i = 0; i < 2; i++) {
        const del = await xrpc(
          owner,
          'POST',
          'com.atproto.space.deleteRecord',
          {
            body: { space, repo: OWNER, collection: 'x.a.b.c', rkey: 'k1' }
          }
        )
        expect(del).toMatchObject({ status: 200, body: {} })
      }
      const ops = await xrpc(owner, 'GET', 'com.atproto.space.listRepoOps', {
        params: { space, repo: OWNER, limit: 3 }
      })
      expect(ops.status).toBe(200)
      expect(ops.body.ops).toHaveLength(3)
      expect(ops.body.cursor).toEqual(expect.any(String))
      const rest = await xrpc(owner, 'GET', 'com.atproto.space.listRepoOps', {
        params: { space, repo: OWNER, cursor: ops.body.cursor as string }
      })
      const allOps = [
        ...(ops.body.ops as Record<string, unknown>[]),
        ...(rest.body.ops as Record<string, unknown>[])
      ]
      expect(
        allOps.map(
          (op) => `${op.collection} ${op.cid ? 'c' : '-'}${op.prev ? 'p' : '-'}`
        )
      ).toEqual([
        'x.a.b c-',
        'x.a.b.c c-',
        'com.example.note c-',
        'x.a.b cp',
        'x.a.b.c -p'
      ])
      // Only the current value of a record is served with its op.
      expect(allOps[0].value).toBeUndefined()
      expect(allOps[3].value).toMatchObject({ text: 'v2' })
      expect(allOps[2].value).toMatchObject({ text: 'com.example.note' })

      // getSpace and listSpaces.
      const got = await xrpc(owner, 'GET', 'com.atproto.space.getSpace', {
        params: { space }
      })
      expect(got.body).toEqual({ space, policy: POLICY })
      const spaces = await xrpc(owner, 'GET', 'com.atproto.space.listSpaces', {
        params: { spaceDid: OWNER, spaceType: TYPE }
      })
      const listed = (spaces.body.spaces as { space: string }[]).find(
        (s) => s.space === space
      )
      expect(listed).toMatchObject({
        repoRev: expect.any(String),
        data: { $bytes: expect.any(String) }
      })
      // An unfiltered listing needs a wildcard grant.
      const unfiltered = await xrpc(
        owner,
        'GET',
        'com.atproto.space.listSpaces'
      )
      expect(unfiltered.status).toBe(403)

      // clearRecords, then deleteSpace.
      const cleared = await xrpc(
        owner,
        'POST',
        'com.atproto.space.clearRecords',
        {
          body: { space, repo: OWNER }
        }
      )
      expect(cleared.status).toBe(200)
      const empty = await xrpc(owner, 'GET', 'com.atproto.space.listRecords', {
        params: { space, repo: OWNER }
      })
      expect(empty.body.records).toEqual([])
      const deleted = await xrpc(
        owner,
        'POST',
        'com.atproto.space.deleteSpace',
        {
          body: { space }
        }
      )
      expect(deleted.status).toBe(200)
      const gone = await xrpc(owner, 'GET', 'com.atproto.space.getSpace', {
        params: { space }
      })
      expect(gone.body.error).toBe('SpaceNotFound')
    })

    it('answers the reference PDS’s errors for bad inputs', async () => {
      const owner = await oauth(OWNER, fullScope(OWNER))
      const space = await createSpace(owner)
      const create = (collection = 'com.example.note') =>
        xrpc(owner, 'POST', 'com.atproto.space.createRecord', {
          body: { space, repo: OWNER, collection, rkey: 'dup', record: {} }
        })
      expect((await create()).status).toBe(200)
      expect((await create()).body.error).toBe('RecordAlreadyExists')
      const duplicate = await xrpc(
        owner,
        'POST',
        'com.atproto.space.createSpace',
        {
          body: {
            spaceType: TYPE,
            skey: space.split('/').pop(),
            policy: POLICY
          }
        }
      )
      expect(duplicate.body.error).toBe('SpaceAlreadyExists')
      for (const [policy, error] of [
        [{ $type: 'com.example.policy' }, 'UnsupportedPolicy'],
        [
          { $type: 'com.atproto.managedspace.policy', managingApp: OWNER },
          'InvalidRequest'
        ]
      ] as const) {
        expect(
          await xrpc(owner, 'POST', 'com.atproto.space.createSpace', {
            body: { spaceType: TYPE, policy }
          })
        ).toMatchObject({ status: 400, body: { error } })
      }
      const unknown = await xrpc(
        owner,
        'POST',
        'com.atproto.space.createRecord',
        {
          body: {
            space: `at:space/${OWNER}/${TYPE}/nope`,
            repo: OWNER,
            collection: 'com.example.note',
            record: {}
          }
        }
      )
      expect(unknown.body.error).toBe('SpaceNotFound')
      const missing = await xrpc(
        owner,
        'POST',
        'com.atproto.space.applyWrites',
        {
          body: {
            space,
            repo: OWNER,
            writes: [
              {
                $type: 'com.atproto.space.applyWrites#delete',
                collection: 'com.example.note',
                rkey: 'missing'
              }
            ]
          }
        }
      )
      expect(missing.body.error).toBe('RecordNotFound')
      const badUri = await xrpc(owner, 'GET', 'com.atproto.space.getSpace', {
        params: { space: 'at://not-a-space' }
      })
      expect(badUri.body.error).toBe('InvalidRequest')
      const noCommit = await xrpc(
        owner,
        'GET',
        'com.atproto.space.getLatestCommit',
        {
          params: { space: await createSpace(owner), repo: OWNER }
        }
      )
      expect(noCommit.body.error).toBe('RepoNotFound')
      const badCursor = await xrpc(
        owner,
        'GET',
        'com.atproto.space.listRepoOps',
        {
          params: { space, repo: OWNER, cursor: 'nope' }
        }
      )
      expect(badCursor.body.error).toBe('InvalidCursor')
    })
  })

  describe('reads, as the reference PDS reads them', () => {
    // A space with three records over two commits; the first commit's rev.
    const writtenSpace = async (owner: Credentials) => {
      const space = await createSpace(owner)
      const write = (writes: { collection: string; rkey: string }[]) =>
        xrpc(owner, 'POST', 'com.atproto.space.applyWrites', {
          body: {
            space,
            repo: OWNER,
            writes: writes.map((w) => ({
              $type: 'com.atproto.space.applyWrites#create',
              ...w,
              value: { text: w.rkey }
            }))
          }
        })
      expect(
        (
          await write([
            { collection: 'x.a.b', rkey: 'k1' },
            { collection: 'x.a.b', rkey: 'k2' }
          ])
        ).status
      ).toBe(200)
      const first = await database.getPdsSpace({ did: OWNER, uri: space })
      expect(
        (await write([{ collection: 'com.example.note', rkey: 'k3' }])).status
      ).toBe(200)
      return { space, firstRev: first!.rev! }
    }
    const get = (
      owner: Credentials,
      nsid: string,
      params: Record<string, string>,
      headers?: Record<string, string>
    ) => xrpc(owner, 'GET', `com.atproto.space.${nsid}`, { params, headers })

    it('never lists ops past the commit listRepoOps returns', async () => {
      const owner = await oauth(OWNER, fullScope(OWNER))
      const { space } = await writtenSpace(owner)
      const list = database.listPdsSpaceRecordOps.bind(database)
      const spy = vi
        .spyOn(database, 'listPdsSpaceRecordOps')
        .mockImplementationOnce(async (params) => {
          // A write lands after the handler read the commit.
          await applySpaceWrites(database, {
            did: OWNER,
            ref: SpaceRef.parse(space),
            writes: [
              {
                action: 'create',
                collection: 'com.example.note',
                rkey: 'late',
                record: {}
              }
            ]
          })
          return list(params)
        })
      try {
        const res = await get(owner, 'listRepoOps', { space, repo: OWNER })
        const commit = toCommit(res.body.commit)
        const ops = res.body.ops as { rev: string; rkey: string }[]
        expect(ops.map((op) => op.rkey)).toEqual(['k1', 'k2', 'k3'])
        for (const op of ops) expect(op.rev <= commit.rev).toBe(true)
      } finally {
        spy.mockRestore()
      }
      const next = await get(owner, 'listRepoOps', { space, repo: OWNER })
      expect((next.body.ops as unknown[]).length).toBe(4)
    })

    it('filters ops by since and leaves values out when asked', async () => {
      const owner = await oauth(OWNER, fullScope(OWNER))
      const { space, firstRev } = await writtenSpace(owner)
      const since = await get(owner, 'listRepoOps', {
        space,
        repo: OWNER,
        since: firstRev
      })
      expect(
        (since.body.ops as { rkey: string }[]).map((op) => op.rkey)
      ).toEqual(['k3'])
      for (const [nsid, key] of [
        ['listRepoOps', 'ops'],
        ['listRecords', 'records']
      ] as const) {
        const withValues = await get(owner, nsid, { space, repo: OWNER })
        const values = (withValues.body[key] as { value?: unknown }[]).map(
          (item) => item.value
        )
        expect(values).toHaveLength(3)
        expect(values.every(Boolean)).toBe(true)
        const without = await get(owner, nsid, {
          space,
          repo: OWNER,
          excludeValues: 'true'
        })
        const items = without.body[key] as { value?: unknown }[]
        expect(items).toHaveLength(3)
        expect(items.map((item) => item.value)).toEqual([
          undefined,
          undefined,
          undefined
        ])
      }
    })

    it('reads an empty cursor as none and refuses a malformed one', async () => {
      const owner = await oauth(OWNER, fullScope(OWNER))
      const { space } = await writtenSpace(owner)
      for (const [nsid, params, key] of [
        ['listRecords', { space, repo: OWNER }, 'records'],
        ['listRepoOps', { space, repo: OWNER }, 'ops'],
        ['listBlobs', { space, repo: OWNER }, 'cids'],
        ['listSpaces', { spaceDid: OWNER, spaceType: TYPE }, 'spaces']
      ] as const) {
        const plain = await get(owner, nsid, params)
        const empty = await get(owner, nsid, { ...params, cursor: '' })
        expect({ nsid, status: empty.status, body: empty.body[key] }).toEqual({
          nsid,
          status: 200,
          body: plain.body[key]
        })
      }
      for (const [nsid, cursor] of [
        ['listRecords', 'nope'],
        ['listRecords', 'x.a.b/k1/extra'],
        // The index is read with parseInt, as the reference reads it.
        ['listRepoOps', 'zzz/'],
        ['listRepoOps', 'zzz']
      ] as const) {
        const res = await get(owner, nsid, { space, repo: OWNER, cursor })
        expect({ nsid, cursor, error: res.body.error }).toEqual({
          nsid,
          cursor,
          error: 'InvalidCursor'
        })
      }
      // An index past the 32-bit column pages on (nothing more of that rev)
      // instead of failing the query on PostgreSQL.
      const ops = await get(owner, 'listRepoOps', { space, repo: OWNER })
      const lastRev = (ops.body.ops as { rev: string }[]).at(-1)?.rev
      for (const idx of [
        '3000000000',
        '100000000000000000000',
        '-3000000000'
      ]) {
        const res = await get(owner, 'listRepoOps', {
          space,
          repo: OWNER,
          cursor: `${lastRev}/${idx}`
        })
        expect({ idx, status: res.status }).toEqual({ idx, status: 200 })
      }
    })

    it('parses getBlob’s CID, in any base', async () => {
      const owner = await oauth(OWNER, fullScope(OWNER))
      const space = await createSpace(owner)
      const blob = await uploadPdsBlob(database, {
        did: OWNER,
        bytes: Buffer.from('a blob in another base'),
        mimeType: 'image/png'
      })
      const created = await xrpc(
        owner,
        'POST',
        'com.atproto.space.createRecord',
        {
          body: {
            space,
            repo: OWNER,
            collection: 'com.example.note',
            record: {
              image: {
                $type: 'blob',
                ref: { $link: blob.cid },
                mimeType: blob.mimeType,
                size: blob.size
              }
            }
          }
        }
      )
      expect(created.status).toBe(200)
      const malformed = await get(owner, 'getBlob', {
        space,
        repo: OWNER,
        cid: 'not-a-cid'
      })
      expect(malformed).toMatchObject({
        status: 400,
        body: { error: 'InvalidRequest' }
      })
      const base58 = toBase58btc(parseCid(blob.cid).bytes)
      expect(base58).not.toBe(blob.cid)
      const found = await get(owner, 'getBlob', {
        space,
        repo: OWNER,
        cid: base58
      })
      expect(found.status).toBe(200)
      expect(Buffer.from(found.bytes).toString()).toBe('a blob in another base')
    })

    it('varies on Accept-Signature in every answer of a MAC-capable method, errors included', async () => {
      const owner = await oauth(OWNER, fullScope(OWNER))
      const space = await createSpace(owner)
      const badKey = {
        'accept-signature': formatMacRequest(
          COMMIT_MAC_PROFILE,
          'did:key:zDnaeNotAKeyShareAtAll' as never
        )
      }
      for (const [nsid, params, headers] of [
        // No commit before the first write.
        ['getLatestCommit', { space, repo: OWNER }, undefined],
        ['getRepo', { space, repo: OWNER }, undefined],
        ['listRepoOps', { space, repo: OWNER }, undefined],
        [
          'getRecord',
          { space, repo: OWNER, collection: 'x.a.b', rkey: 'none' },
          undefined
        ],
        ['getLatestCommit', { space, repo: OWNER }, badKey]
      ] as const) {
        const res = await get(owner, nsid, params, headers)
        expect(res.status).toBe(400)
        expect({ nsid, vary: res.headers.get('vary') }).toEqual({
          nsid,
          vary: expect.stringContaining('Accept-Signature')
        })
      }
    })

    it('refuses a MAC request from an account with no KEM key', async () => {
      const did = 'did:plc:spacexrpcnokemnokemnokemn'
      await createAccount('spacenokem', did)
      setPdsOAuthEnv({ spaces: { enabled: true, allowDids: [OWNER, did] } })
      const session = await oauth(did, fullScope(did))
      expect(await database.getPdsRepoKemKey({ did })).toBeNull()
      const mac = await encapsulate(await kemKeyDid())
      const res = await xrpc(
        session,
        'GET',
        'com.atproto.space.getLatestCommit',
        {
          params: { space: `at:space/${did}/${TYPE}/none`, repo: did },
          headers: {
            'accept-signature': formatMacRequest(
              COMMIT_MAC_PROFILE,
              mac.keyShare
            )
          }
        }
      )
      expect(res).toMatchObject({
        status: 400,
        body: { error: 'InvalidSpaceMac', message: 'Account has no KEM key' }
      })
    })
  })

  describe('a space of another authority', () => {
    let foreign: string
    const record = (space: string, rkey = 'one') => ({
      body: {
        space,
        repo: OWNER,
        collection: 'com.example.note',
        rkey,
        record: { text: 'theirs' }
      }
    })
    const create = (credentials: Credentials, space: string, rkey?: string) =>
      xrpc(
        credentials,
        'POST',
        'com.atproto.space.createRecord',
        record(space, rkey)
      )

    beforeEach(() => {
      foreign = `at:space/${ELSEWHERE}/${TYPE}/f${++skey}`
    })

    it('is held from the first write, listed, read with a MAC and told of', async () => {
      const app = await oauth(OWNER, fullScope(ELSEWHERE))
      const list = (credentials: Credentials) =>
        xrpc(credentials, 'GET', 'com.atproto.space.listRecords', {
          params: { space: foreign, repo: OWNER }
        })
      // An empty repo, as the reference PDS reads one never written to.
      expect(await list(app)).toMatchObject({
        status: 200,
        body: { records: [] }
      })
      expect(
        await database.getPdsSpace({ did: OWNER, uri: foreign })
      ).toBeNull()

      const written = await create(app, foreign)
      expect(written).toMatchObject({
        status: 200,
        body: { uri: `${foreign}/${OWNER}/com.example.note/one` }
      })
      const row = await database.getPdsSpace({ did: OWNER, uri: foreign })
      expect(row).toMatchObject({ authorityDid: ELSEWHERE, policy: null })
      expect(publish.mock.calls).toEqual([
        [
          expect.objectContaining({
            data: {
              spaceId: row!.id,
              did: OWNER,
              firstAttemptAt: expect.any(Number)
            }
          })
        ]
      ])

      expect((await list(app)).body.records).toHaveLength(1)
      const listed = async (credentials: Credentials, spaceDid: string) =>
        JSON.stringify(
          (
            await xrpc(credentials, 'GET', 'com.atproto.space.listSpaces', {
              params: { spaceDid, spaceType: TYPE, limit: 100 }
            })
          ).body.spaces
        )
      expect(await listed(app, ELSEWHERE)).toContain(foreign)
      const owner = await oauth(OWNER, fullScope(OWNER))
      expect(await listed(owner, OWNER)).not.toContain(foreign)

      const mac = await encapsulate(await kemKeyDid())
      const star = await xrpc(app, 'GET', 'com.atproto.space.getRepo', {
        params: { space: foreign, repo: OWNER },
        headers: {
          'accept-signature': formatMacRequest(COMMIT_MAC_PROFILE, mac.keyShare)
        }
      })
      const verified = await verifyRepoStarFull([star.bytes], {
        ...mac,
        headers: star.headers,
        space: foreign as never,
        repo: OWNER
      })
      expect(verified.commit.rev).toBe(row!.rev)
      expect(verified.records).toHaveLength(1)
    })

    it('needs a permission that names its authority, or any', async () => {
      const own = await createSpace(await oauth(OWNER, fullScope(OWNER)))
      for (const [authority, space, status] of [
        [OWNER, foreign, 403],
        ['did:plc:spacexrpcthirdthirdthird', foreign, 403],
        [ELSEWHERE, own, 403],
        [ELSEWHERE, foreign, 200],
        ['*', foreign, 200],
        ['*', own, 200]
      ] as const) {
        const app = await oauth(OWNER, fullScope(authority))
        expect(
          (await create(app, space, TID.nextStr())).status,
          `${authority} ${space}`
        ).toBe(status)
      }
      // A permission to read others' spaces is none to write in them.
      const reader = await oauth(
        OWNER,
        `atproto space:${TYPE}?authority=*&collection=com.example.note&action=read`
      )
      expect((await create(reader, foreign, 'no')).status).toBe(403)
      expect(
        (
          await xrpc(reader, 'GET', 'com.atproto.space.listRecords', {
            params: { space: foreign, repo: OWNER }
          })
        ).status
      ).toBe(200)
    })

    it('is managed by its authority alone, whatever the permission', async () => {
      const app = await oauth(OWNER, fullScope('*'))
      await create(app, foreign)
      for (const [method, body] of [
        ['updateSpace', { space: foreign, policy: POLICY }],
        ['deleteSpace', { space: foreign }]
      ] as const) {
        expect(
          await xrpc(app, 'POST', `com.atproto.space.${method}`, { body }),
          method
        ).toMatchObject({ body: { error: 'NotAuthorized' } })
      }
      expect(
        (await database.getPdsSpace({ did: OWNER, uri: foreign }))!.deletedAt
      ).toBeNull()
    })

    it('leaves nothing behind for a write that is refused', async () => {
      const app = await oauth(OWNER, fullScope(ELSEWHERE))
      for (const [method, body] of [
        ['deleteRecord', { rkey: 'none' }],
        ['createRecord', { rkey: 'bad key', record: {} }],
        ['createRecord', { rkey: 'one', record: {}, collection: 'x.not.asked' }]
      ] as const) {
        await xrpc(app, 'POST', `com.atproto.space.${method}`, {
          body: {
            space: foreign,
            repo: OWNER,
            collection: 'com.example.note',
            ...body
          }
        })
      }
      const long = `at:space/did:web:${'a'.repeat(510)}/${TYPE}/x`
      expect(
        await create(await oauth(OWNER, fullScope('*')), long)
      ).toMatchObject({ status: 400, body: { error: 'InvalidRequest' } })
      for (const uri of [foreign, long]) {
        expect(await database.getPdsSpace({ did: OWNER, uri })).toBeNull()
      }
      expect(publish).not.toHaveBeenCalled()
    })

    it('is refused to an account Spaces is not on for, whatever its session was granted', async () => {
      const answer = await xrpc(
        await oauth(OTHER, fullScope('*')),
        'POST',
        'com.atproto.space.createRecord',
        { body: { ...record(foreign).body, repo: OTHER } }
      )
      expect(answer).toMatchObject({
        status: 403,
        body: {
          error: 'InsufficientScope',
          message: 'Spaces are not enabled for this account'
        }
      })
      expect(
        await database.getPdsSpace({ did: OTHER, uri: foreign })
      ).toBeNull()
    })
  })

  describe('who may call them', () => {
    it('refuses an app password, a session without space:, and another type, collection or management', async () => {
      const space = await createSpace(await oauth(OWNER, fullScope(OWNER)))
      const read = (credentials: Credentials) =>
        xrpc(credentials, 'GET', 'com.atproto.space.listRecords', {
          params: { space, repo: OWNER }
        })
      const password = await read(await appPassword(OWNER))
      expect(password).toMatchObject({
        status: 400,
        body: { error: 'InvalidToken', message: 'Bad token scope' }
      })
      // A refusal is as private as an answer.
      expect(password.headers.get('cache-control')).toBe('private, no-store')
      const generic = await read(
        await oauth(OWNER, 'atproto transition:generic')
      )
      expect(generic.status).toBe(403)
      expect(generic.body.error).toBe('InsufficientScope')
      const otherType = await read(
        await oauth(OWNER, `atproto space:com.example.other?authority=${OWNER}`)
      )
      expect(otherType.status).toBe(403)

      const noteOnly = await oauth(
        OWNER,
        `atproto space:${TYPE}?authority=${OWNER}&collection=com.example.note`
      )
      const write = await xrpc(
        noteOnly,
        'POST',
        'com.atproto.space.createRecord',
        {
          body: { space, repo: OWNER, collection: 'x.a.b', record: {} }
        }
      )
      expect(write.status).toBe(403)
      const manage = await xrpc(
        noteOnly,
        'POST',
        'com.atproto.space.deleteSpace',
        {
          body: { space }
        }
      )
      expect(manage.status).toBe(403)
      expect((await read(noteOnly)).status).toBe(200)
    })

    it('refuses an account Spaces is not on for, another repo and another authority', async () => {
      const owner = await oauth(OWNER, fullScope(OWNER))
      const space = await createSpace(owner)
      const outsider = await xrpc(
        await oauth(OTHER, fullScope(OTHER)),
        'GET',
        'com.atproto.space.listRecords',
        { params: { space, repo: OTHER } }
      )
      expect(outsider.body).toEqual({
        error: 'InsufficientScope',
        message: 'Spaces are not enabled for this account'
      })
      const otherRepoWrite = await xrpc(
        owner,
        'POST',
        'com.atproto.space.createRecord',
        {
          body: {
            space,
            repo: OTHER,
            collection: 'com.example.note',
            record: {}
          }
        }
      )
      expect(otherRepoWrite).toMatchObject({
        status: 403,
        body: { error: 'Forbidden' }
      })
      expect(otherRepoWrite.headers.get('cache-control')).toBe(
        'private, no-store'
      )
      const otherRepoRead = await xrpc(
        owner,
        'GET',
        'com.atproto.space.listRecords',
        {
          params: { space, repo: OTHER }
        }
      )
      expect(otherRepoRead).toMatchObject({
        status: 400,
        body: { error: 'RepoNotFound' }
      })
      const foreign = `at:space/${OTHER}/${TYPE}/s1`
      const foreignRead = await xrpc(
        owner,
        'GET',
        'com.atproto.space.listRecords',
        {
          params: { space: foreign, repo: OWNER }
        }
      )
      expect(foreignRead.status).toBe(403)
      const foreignWrite = await xrpc(
        owner,
        'POST',
        'com.atproto.space.createRecord',
        {
          body: {
            space: foreign,
            repo: OWNER,
            collection: 'com.example.note',
            record: {}
          }
        }
      )
      expect(foreignWrite.status).toBe(403)
      const foreignManage = await xrpc(
        owner,
        'POST',
        'com.atproto.space.updateSpace',
        {
          body: { space: foreign, policy: POLICY }
        }
      )
      expect(foreignManage.body.error).toBe('NotAuthorized')
    })

    it('lets a turned-off account read its spaces but not write them', async () => {
      const owner = await oauth(OWNER, fullScope(OWNER))
      const space = await createSpace(owner)
      await database.updatePdsRepoStatus({ did: OWNER, status: 'deactivated' })
      try {
        const read = await xrpc(owner, 'GET', 'com.atproto.space.listRecords', {
          params: { space, repo: OWNER }
        })
        expect(read.status).toBe(200)
        const write = await xrpc(
          owner,
          'POST',
          'com.atproto.space.createRecord',
          {
            body: {
              space,
              repo: OWNER,
              collection: 'com.example.note',
              record: {}
            }
          }
        )
        expect(write.body.error).toBe('AccountDeactivated')
      } finally {
        await database.updatePdsRepoStatus({ did: OWNER, status: 'active' })
      }
    })

    it('answers 501 with the switch off and for every method it does not serve', async () => {
      const owner = await oauth(OWNER, fullScope(OWNER))
      const notServed = await xrpc(
        owner,
        'POST',
        'com.atproto.space.importRepo',
        { body: { space: `at:space/${OWNER}/${TYPE}/x` } }
      )
      expect(notServed.status).toBe(501)
      setPdsOAuthEnv({ spaces: { enabled: false, allowDids: [OWNER] } })
      const off = await xrpc(owner, 'GET', 'com.atproto.space.listSpaces')
      expect(off.status).toBe(501)
    })

    it('spends the account’s Spaces write budget', async () => {
      const owner = await oauth(OWNER, fullScope(OWNER))
      const space = await createSpace(owner)
      const consume = vi.spyOn(database, 'consumeRateLimit')
      try {
        const res = await xrpc(
          owner,
          'POST',
          'com.atproto.space.createRecord',
          {
            body: {
              space,
              repo: OWNER,
              collection: 'com.example.note',
              record: {}
            }
          }
        )
        expect(Number(res.headers.get('ratelimit-limit'))).toBeGreaterThan(0)
        expect(res.headers.get('ratelimit-policy')).toBeTruthy()
        // Its own bucket, at the create price, not the public write budget.
        expect(writeBudgetSpends(consume)).toEqual([
          ['pds-space-write-hour', 3],
          ['pds-space-write-day', 3]
        ])
      } finally {
        consume.mockRestore()
      }
    })

    it('spends the account’s own reads, whichever session asks', async () => {
      const owner = await oauth(OWNER, fullScope(OWNER))
      const space = await createSpace(owner)
      const reads: [string, Record<string, string>][] = [
        ['com.atproto.space.getSpace', { space }],
        ['com.atproto.space.listRecords', { space, repo: OWNER }]
      ]
      const { consumeRateLimit } = database
      let isSpent = false
      const consume = vi
        .spyOn(database, 'consumeRateLimit')
        .mockImplementation(async (params) => ({
          ...(await consumeRateLimit(params)),
          ...(isSpent && params.key.includes(':pds-space-read-')
            ? { allowed: false, remaining: 0, retryAfterSeconds: 60 }
            : {})
        }))
      const read = ([nsid, params]: (typeof reads)[number]) =>
        xrpc(owner, 'GET', nsid, { params })
      try {
        const remaining = []
        for (const call of reads) {
          const res = await read(call)
          expect(res.status).toBe(200)
          expect(res.headers.get('ratelimit-policy')).toBe('3000;w=300')
          remaining.push(Number(res.headers.get('ratelimit-remaining')))
        }
        expect(remaining[1]).toBe(remaining[0] - 1)

        isSpent = true
        for (const call of reads) {
          expect(await read(call)).toMatchObject({
            status: 429,
            body: { error: 'RateLimitExceeded' }
          })
        }
        // Writing has a budget of its own.
        const written = await xrpc(
          owner,
          'POST',
          'com.atproto.space.createRecord',
          {
            body: {
              space,
              repo: OWNER,
              collection: 'com.example.note',
              record: {}
            }
          }
        )
        expect(written.status).toBe(200)
      } finally {
        consume.mockRestore()
      }
    })

    // A space with records the note-only sessions below may not touch.
    const seededSpace = async () => {
      const owner = await oauth(OWNER, fullScope(OWNER))
      const space = await createSpace(owner)
      const seeded = await xrpc(
        owner,
        'POST',
        'com.atproto.space.applyWrites',
        {
          body: {
            space,
            repo: OWNER,
            writes: ['x.a.b', 'com.example.note'].map((collection) => ({
              $type: 'com.atproto.space.applyWrites#create',
              collection,
              rkey: 'k1',
              value: { text: collection }
            }))
          }
        }
      )
      expect(seeded.status).toBe(200)
      const state = async () => {
        const row = await database.getPdsSpace({ did: OWNER, uri: space })
        return { rev: row!.rev, paths: await storedPaths(space) }
      }
      return { space, state, before: await state() }
    }

    it('checks every record write’s collection and stores nothing it refuses', async () => {
      const { space, state, before } = await seededSpace()
      const noteOnly = await oauth(
        OWNER,
        `atproto space:${TYPE}?authority=${OWNER}&collection=com.example.note`
      )
      const post = (nsid: string, body: Record<string, unknown>) =>
        xrpc(noteOnly, 'POST', `com.atproto.space.${nsid}`, {
          body: { space, repo: OWNER, ...body }
        })
      const write = (type: string, extra: Record<string, unknown> = {}) => ({
        $type: `com.atproto.space.applyWrites#${type}`,
        collection: 'x.a.b',
        rkey: 'k1',
        ...extra
      })
      const refused = [
        await post('putRecord', {
          collection: 'x.a.b',
          rkey: 'k1',
          record: { text: 'v2' }
        }),
        await post('putRecord', {
          collection: 'x.a.b',
          rkey: 'k2',
          record: { text: 'new' }
        }),
        await post('applyWrites', {
          writes: [write('create', { rkey: 'k2', value: {} })]
        }),
        await post('applyWrites', {
          writes: [write('update', { value: { text: 'v2' } })]
        }),
        await post('applyWrites', { writes: [write('delete')] }),
        // A granted write in the batch does not carry the refused one.
        await post('applyWrites', {
          writes: [
            {
              $type: 'com.atproto.space.applyWrites#create',
              collection: 'com.example.note',
              rkey: 'k2',
              value: {}
            },
            write('delete')
          ]
        }),
        await post('deleteRecord', { collection: 'x.a.b', rkey: 'k1' }),
        // The session may delete notes, not the x.a.b record clear would take.
        await post('clearRecords', {})
      ]
      for (const res of refused) {
        expect(res).toMatchObject({
          status: 403,
          body: { error: 'InsufficientScope' }
        })
      }
      expect(await state()).toEqual(before)
    })

    it('asks putRecord for the permission the stored record needs', async () => {
      const { space, state, before } = await seededSpace()
      const createOnly = await oauth(
        OWNER,
        `atproto space:${TYPE}?authority=${OWNER}&collection=x.a.b&action=create`
      )
      // k1 exists, so this put is an update the session was not granted.
      const update = await xrpc(
        createOnly,
        'POST',
        'com.atproto.space.putRecord',
        {
          body: {
            space,
            repo: OWNER,
            collection: 'x.a.b',
            rkey: 'k1',
            record: { text: 'v2' }
          }
        }
      )
      expect(update).toMatchObject({
        status: 403,
        body: { error: 'InsufficientScope' }
      })
      expect(await state()).toEqual(before)
      const create = await xrpc(
        createOnly,
        'POST',
        'com.atproto.space.putRecord',
        {
          body: {
            space,
            repo: OWNER,
            collection: 'x.a.b',
            rkey: 'k2',
            record: { text: 'new' }
          }
        }
      )
      expect(create.status).toBe(200)
      // An update-only grant puts over an existing record.
      const updateOnly = await oauth(
        OWNER,
        `atproto space:${TYPE}?authority=${OWNER}&collection=x.a.b&action=update`
      )
      const updated = await xrpc(
        updateOnly,
        'POST',
        'com.atproto.space.putRecord',
        {
          body: {
            space,
            repo: OWNER,
            collection: 'x.a.b',
            rkey: 'k1',
            record: { text: 'v3' }
          }
        }
      )
      expect(updated.status).toBe(200)
    })

    it('lets an update-only or delete-only grant send an empty batch and its own writes', async () => {
      const { space } = await seededSpace()
      for (const [action, write] of [
        ['update', { value: { text: 'v2' } }],
        ['delete', {}]
      ] as const) {
        const session = await oauth(
          OWNER,
          `atproto space:${TYPE}?authority=${OWNER}&collection=x.a.b&action=${action}`
        )
        for (const writes of [
          [],
          [
            {
              $type: `com.atproto.space.applyWrites#${action}`,
              collection: 'x.a.b',
              rkey: 'k1',
              ...write
            }
          ]
        ]) {
          const res = await xrpc(
            session,
            'POST',
            'com.atproto.space.applyWrites',
            { body: { space, repo: OWNER, writes } }
          )
          expect({ action, writes: writes.length, status: res.status }).toEqual(
            { action, writes: writes.length, status: 200 }
          )
        }
      }
      expect(await storedPaths(space)).toEqual(['com.example.note/k1'])
    })

    it('tells a session without the grant nothing about whether the space exists, and spends nothing', async () => {
      const { space } = await seededSpace()
      const missing = `at:space/${OWNER}/${TYPE}/never`
      const noteOnly = await oauth(
        OWNER,
        `atproto space:${TYPE}?authority=${OWNER}&collection=com.example.note`
      )
      const createOnly = await oauth(
        OWNER,
        `atproto space:${TYPE}?authority=${OWNER}&collection=com.example.note&action=create`
      )
      // Sessions of the allowed account with no write grant in this type.
      const noGrant = [
        await oauth(OWNER, 'atproto'),
        await oauth(OWNER, 'atproto transition:generic'),
        await oauth(
          OWNER,
          `atproto space:com.example.other?authority=${OWNER}&collection=com.example.note`
        )
      ]
      const batches = [
        // An empty batch is valid, and still needs a grant.
        { writes: [] },
        {
          writes: [
            {
              $type: 'com.atproto.space.applyWrites#update',
              collection: 'x.a.b',
              rkey: 'k1',
              value: {}
            }
          ]
        }
      ]
      const consume = vi.spyOn(database, 'consumeRateLimit')
      try {
        for (const [credentials, nsid, body] of [
          [
            noteOnly,
            'putRecord',
            { collection: 'x.a.b', rkey: 'k1', record: {} }
          ],
          [createOnly, 'clearRecords', {}],
          ...noGrant.flatMap((credentials) =>
            batches.map((batch) => [credentials, 'applyWrites', batch] as const)
          )
        ] as const) {
          const answers = []
          for (const target of [space, missing]) {
            const res = await xrpc(
              credentials,
              'POST',
              `com.atproto.space.${nsid}`,
              { body: { space: target, repo: OWNER, ...body } }
            )
            // The message names the space asked for, so it is left out.
            answers.push({
              status: res.status,
              error: res.body.error,
              message: String(res.body.message).replace(/&skey=[^&]+/, '')
            })
          }
          expect(answers[0]).toMatchObject({
            status: 403,
            error: 'InsufficientScope'
          })
          expect(answers[1]).toEqual(answers[0])
          // A refused write names its own scope, not a catch-all one.
          if ('writes' in body && body.writes.length > 0) {
            expect(answers[0].message).toContain(
              'collection=x.a.b&action=update'
            )
          }
        }
        expect(writeBudgetSpends(consume)).toEqual([])
      } finally {
        consume.mockRestore()
      }
    })

    it('refuses a body over 2 MiB, a record over 1 MiB and more than 200 writes', async () => {
      const owner = await oauth(OWNER, fullScope(OWNER))
      const space = await createSpace(owner)
      const create = (text: string) =>
        xrpc(owner, 'POST', 'com.atproto.space.createRecord', {
          body: {
            space,
            repo: OWNER,
            collection: 'com.example.note',
            record: { text }
          }
        })
      expect((await create('x'.repeat(2 * 1024 * 1024 + 1))).status).toBe(413)
      const large = await create('x'.repeat(1024 * 1024 + 1))
      expect(large.status).toBe(400)
      expect(String(large.body.message)).toContain('exceeds maximum')
      const many = await xrpc(owner, 'POST', 'com.atproto.space.applyWrites', {
        body: {
          space,
          repo: OWNER,
          writes: Array.from({ length: 201 }, (_, i) => ({
            $type: 'com.atproto.space.applyWrites#create',
            collection: 'com.example.note',
            rkey: `w${i}`,
            value: {}
          }))
        }
      })
      expect(many.status).toBe(400)
      expect(await storedPaths(space)).toEqual([])
    })
  })

  describe('privacy', () => {
    const PUBLIC_TABLES = [
      'pds_records',
      'pds_blocks',
      'pds_events',
      'pds_record_blobs',
      'pds_backlinks',
      'statuses',
      'notifications',
      'search_documents',
      'timelines',
      'attachments',
      'likes',
      'follows',
      'bluesky_records',
      'bluesky_crossposts',
      'bluesky_interactions',
      'bluesky_follows',
      'bluesky_record_tombstones'
    ] as const

    const countRows = async () => {
      const counts: Record<string, number> = {}
      for (const table of [...PUBLIC_TABLES, 'pds_space_records'] as const) {
        const row = await db
          .selectFrom(table)
          .select((eb) => eb.fn.countAll<number>().as('count'))
          .executeTakeFirstOrThrow()
        counts[table] = Number(row.count)
      }
      return counts
    }

    const publicView = async (cid: string) => {
      const none: Credentials = { kind: 'none' }
      const get = (nsid: string, params: Record<string, string>) =>
        xrpc(none, 'GET', nsid, { params })
      const repoCar = await get('com.atproto.sync.getRepo', { did: OWNER })
      return {
        repo: Buffer.from(repoCar.bytes).toString('base64'),
        latest: (await get('com.atproto.sync.getLatestCommit', { did: OWNER }))
          .body,
        blobs: (await get('com.atproto.sync.listBlobs', { did: OWNER })).body,
        blob: (await get('com.atproto.sync.getBlob', { did: OWNER, cid }))
          .status,
        posts: (
          await get('com.atproto.repo.listRecords', {
            repo: OWNER,
            collection: 'app.bsky.feed.post'
          })
        ).body,
        follows: (
          await get('com.atproto.repo.listRecords', {
            repo: OWNER,
            collection: 'app.bsky.graph.follow'
          })
        ).body,
        record: (
          await get('com.atproto.repo.getRecord', {
            repo: OWNER,
            collection: 'app.bsky.feed.post',
            rkey: PRIVATE_RKEY
          })
        ).status,
        describe: (await get('com.atproto.repo.describeRepo', { repo: OWNER }))
          .body
      }
    }

    it('keeps space records and their blob out of every public table and endpoint', async () => {
      const owner = await oauth(OWNER, fullScope(OWNER))
      const space = await createSpace(owner)
      const blob = await uploadPdsBlob(database, {
        did: OWNER,
        bytes: Buffer.from('a private picture'),
        mimeType: 'image/png'
      })
      const counts = await countRows()
      const before = await publicView(blob.cid)
      expect(before.blob).toBeGreaterThanOrEqual(400)

      const res = await xrpc(owner, 'POST', 'com.atproto.space.applyWrites', {
        body: {
          space,
          repo: OWNER,
          writes: [
            {
              $type: 'com.atproto.space.applyWrites#create',
              collection: 'app.bsky.feed.post',
              rkey: PRIVATE_RKEY,
              value: {
                $type: 'app.bsky.feed.post',
                text: 'only for me',
                createdAt: new Date().toISOString(),
                embed: {
                  $type: 'app.bsky.embed.images',
                  images: [
                    {
                      alt: '',
                      image: {
                        $type: 'blob',
                        ref: { $link: blob.cid },
                        mimeType: blob.mimeType,
                        size: blob.size
                      }
                    }
                  ]
                }
              }
            },
            {
              $type: 'com.atproto.space.applyWrites#create',
              collection: 'app.bsky.graph.follow',
              value: {
                $type: 'app.bsky.graph.follow',
                subject: OTHER,
                createdAt: new Date().toISOString()
              }
            }
          ]
        }
      })
      expect(res.body).toMatchObject({ results: expect.any(Array) })

      const after = await countRows()
      // The space table moved, so the comparison below is live.
      expect(after.pds_space_records).toBe(counts.pds_space_records + 2)
      for (const table of PUBLIC_TABLES) {
        expect({ table, count: after[table] }).toEqual({
          table,
          count: counts[table]
        })
      }
      expect(await publicView(blob.cid)).toEqual(before)

      // The owner reads the blob through the space, and only there.
      const listed = await xrpc(owner, 'GET', 'com.atproto.space.listBlobs', {
        params: { space, repo: OWNER }
      })
      expect(listed.body.cids).toEqual([blob.cid])
      const bytes = await xrpc(owner, 'GET', 'com.atproto.space.getBlob', {
        params: { space, repo: OWNER, cid: blob.cid }
      })
      expect(bytes.status).toBe(200)
      expect(Buffer.from(bytes.bytes).toString()).toBe('a private picture')
      expect(bytes.headers.get('content-security-policy')).toContain('sandbox')
      expect(bytes.headers.get('cache-control')).toBe('private, no-store')
      const otherSpace = await createSpace(owner)
      const elsewhere = await xrpc(owner, 'GET', 'com.atproto.space.getBlob', {
        params: { space: otherSpace, repo: OWNER, cid: blob.cid }
      })
      expect(elsewhere.body.error).toBe('BlobNotFound')
    })
  })

  describe('deletion', () => {
    const upload = (did: string, text: string) =>
      uploadPdsBlob(database, {
        did,
        bytes: Buffer.from(text),
        mimeType: 'image/png'
      })
    // A space record naming `blob`; the path of the blob's file.
    const putPhoto = async (
      credentials: Credentials,
      did: string,
      space: string,
      blob: { cid: string; size: number }
    ) => {
      const res = await xrpc(
        credentials,
        'POST',
        'com.atproto.space.createRecord',
        {
          body: {
            space,
            repo: did,
            collection: 'com.example.note',
            record: {
              image: {
                $type: 'blob',
                ref: { $link: blob.cid },
                mimeType: 'image/png',
                size: blob.size
              }
            }
          }
        }
      )
      expect(res.status).toBe(200)
      const row = await database.getPdsBlob({
        did,
        cid: blob.cid,
        includeUnreferenced: true
      })
      return path.join(blobDir, row!.storageKey)
    }
    const exists = (file: string) =>
      fs.access(file).then(
        () => true,
        () => false
      )

    it('deleteSpace removes that space’s blob files and no other', async () => {
      const owner = await oauth(OWNER, fullScope(OWNER))
      const kept = await createSpace(owner)
      const dropped = await createSpace(owner)
      const keptFile = await putPhoto(
        owner,
        OWNER,
        kept,
        await upload(OWNER, 'kept photo')
      )
      const droppedFile = await putPhoto(
        owner,
        OWNER,
        dropped,
        await upload(OWNER, 'dropped photo')
      )
      expect(await exists(droppedFile)).toBe(true)
      await xrpc(owner, 'POST', 'com.atproto.space.deleteSpace', {
        body: { space: dropped }
      })
      expect(await exists(droppedFile)).toBe(false)
      expect(await exists(keptFile)).toBe(true)
    })

    it('deleteSpace keeps a blob file another space still names', async () => {
      const owner = await oauth(OWNER, fullScope(OWNER))
      const first = await createSpace(owner)
      const second = await createSpace(owner)
      const shared = await upload(OWNER, 'shared photo')
      const file = await putPhoto(owner, OWNER, first, shared)
      expect(await putPhoto(owner, OWNER, second, shared)).toBe(file)
      await xrpc(owner, 'POST', 'com.atproto.space.deleteSpace', {
        body: { space: first }
      })
      expect(await exists(file)).toBe(true)
      await xrpc(owner, 'POST', 'com.atproto.space.deleteSpace', {
        body: { space: second }
      })
      expect(await exists(file)).toBe(false)
    })

    it('account deletion and retention leave no space rows, blob files or KEM key', async () => {
      const did = 'did:plc:spacexrpcleaverleaverlea'
      const actor = await createAccount('spaceleaver', did)
      setPdsOAuthEnv({ spaces: { enabled: true, allowDids: [OWNER, did] } })
      const leaver = await oauth(did, fullScope(did))
      const space = (
        await xrpc(leaver, 'POST', 'com.atproto.space.createSpace', {
          body: { spaceType: TYPE, policy: POLICY }
        })
      ).body.space as string
      const file = await putPhoto(
        leaver,
        did,
        space,
        await upload(did, 'leaver photo')
      )
      expect(await exists(file)).toBe(true)
      expect(await database.getPdsRepoKemKey({ did })).not.toBeNull()
      const { deleteHostedBlueskyAccount } =
        await import('@/lib/services/pds/accounts')
      await deleteHostedBlueskyAccount({
        database,
        actor,
        confirmHandle: `spaceleaver.${TEST_PDS_HOSTNAME}`
      })
      const spaceRows = async () =>
        (
          await db
            .selectFrom('pds_spaces')
            .select('id')
            .where('did', '=', did)
            .execute()
        ).length +
        (
          await db
            .selectFrom('pds_space_records')
            .select('did')
            .where('did', '=', did)
            .execute()
        ).length
      expect(await spaceRows()).toBe(0)
      expect(await database.getPdsRepoKemKey({ did })).toBeNull()
      await pruneDeletedPdsRepos(database, {
        now: Date.now() + 30 * 24 * 60 * 60 * 1000
      })
      expect(await spaceRows()).toBe(0)
      expect(await database.getPdsRepo({ did })).toBeNull()
      expect(await exists(file)).toBe(false)
    })
  })
})
