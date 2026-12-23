import { Secp256k1Keypair } from '@atproto/crypto'
import { cidForRawBytes } from '@atproto/lex-data'
import { isValidNsid } from '@atproto/syntax'
import { NextRequest } from 'next/server'
import crypto from 'node:crypto'

import { getPdsConfig } from '@/lib/config/blueskyPds'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { writeStoredBlueskySession } from '@/lib/services/bluesky/client'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { safeRemoteFetch } from '@/lib/utils/safeRemoteFetch'

import { createAppPassword } from './appPasswords'
import { readPdsBlob } from './blobs'
import type { PdsXrpcHandler } from './dispatch'
import {
  PDS_PROXY_RATE_LIMIT,
  PDS_SERVICE_AUTH_UPLOAD_ATTEMPTS,
  PDS_WRITE_POINTS_PER_HOUR,
  consumePdsBlobUploadRateLimit,
  consumePdsServiceAuthJti,
  consumePdsWriteRateLimit
} from './rateLimit'
import { getPdsRecordValue } from './reads'
import { createPdsRecord, createPdsRepo, deletePdsRecord } from './repo'
import { pruneStagedPdsBlobs } from './retention'
import { createServiceAuthToken } from './serviceAuth'
import { handleCreateSession } from './sessionXrpc'
import {
  countPdsUploadsInFlightForTests,
  handleApplyWrites,
  handleCreateRecord,
  handleDeleteRecord,
  handlePutRecord,
  handleUploadBlob
} from './writeXrpc'

const holder = vi.hoisted(() => ({ db: null as Database | null }))
const memory = vi.hoisted(() => new Map<string, Buffer>())
vi.mock('@/lib/database', () => ({ getDatabase: () => holder.db }))
vi.mock('@/lib/utils/safeRemoteFetch', () => ({ safeRemoteFetch: vi.fn() }))
vi.mock('@/lib/services/auth/passwordHash', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/services/auth/passwordHash')>()
  const bcrypt = (await import('bcrypt')).default
  return {
    ...actual,
    hashPassword: (password: string) => bcrypt.hash(password, 4)
  }
})
// Small limits so the byte cap and the quotas are reachable in a test.
vi.mock('./constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./constants')>()),
  MAX_PDS_BLOB_SIZE_BYTES: 1024,
  MAX_PDS_BLOB_TOTAL_BYTES: 3000,
  MAX_PDS_STAGED_BLOB_BYTES: 2000,
  MAX_PDS_UPLOAD_BYTES_IN_FLIGHT: 3000
}))
// Blob bytes live in memory instead of the configured media storage.
vi.mock('./blobStorage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./blobStorage')>()
  const { Readable } = await import('node:stream')
  const store = {
    put: async (key: string, bytes: Buffer) => {
      memory.set(key, bytes)
    },
    openRead: async (key: string) => {
      const bytes = memory.get(key)
      return bytes ? Readable.from([bytes]) : null
    },
    delete: async (key: string) => {
      memory.delete(key)
    }
  }
  return {
    ...actual,
    resolvePdsBlobObjectStore: (given?: typeof store) => given ?? store,
    deletePdsBlobFilesBestEffort: (
      keys: string[],
      options: Parameters<typeof actual.deletePdsBlobFilesBestEffort>[1] = {}
    ) =>
      actual.deletePdsBlobFilesBestEffort(keys, {
        ...options,
        store: options.store ?? store
      })
  }
})

// An XRPC answer body, read loosely.
// oxlint-disable-next-line typescript/no-explicit-any
type Answer = Record<string, any>

const PDS_HOSTNAME = `pds.${TEST_DOMAIN}`
const OTHER_DOMAIN = 'other.test'
const UPLOAD = 'com.atproto.repo.uploadBlob'
const POST = 'app.bsky.feed.post'

const post = (text: string, extra: Record<string, unknown> = {}) => ({
  $type: POST,
  text,
  createdAt: '2026-11-28T00:00:00.000Z',
  ...extra
})

const imageEmbed = (blob: unknown) => ({
  embed: {
    $type: 'app.bsky.embed.images',
    images: [{ alt: 'a picture', image: blob }]
  }
})

// The jti of a service-auth token, from its payload.
const decodeJti = (token: string): string =>
  JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).jti

describe('PDS write XRPC handlers', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  const saved = {
    pds: process.env.ACTIVITIES_BLUESKY_PDS,
    keys: process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS
  }

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    holder.db = database
    process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
      [TEST_DOMAIN]: { enabled: true, hostname: PDS_HOSTNAME },
      [OTHER_DOMAIN]: { enabled: true, hostname: `pds.${OTHER_DOMAIN}` }
    })
    process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS = JSON.stringify([
      { kid: 'k1', secret: crypto.randomBytes(32).toString('base64') }
    ])
    for (const domain of [TEST_DOMAIN, OTHER_DOMAIN]) {
      await database.createServedDomain({
        domain,
        status: 'on',
        blueskyHostingPolicy: 'everyone',
        blueskyClientSignIn: true
      })
    }
  })

  beforeEach(() => {
    vi.mocked(safeRemoteFetch).mockReset()
  })

  afterEach(() => {
    // Nothing here may reach another server.
    expect(safeRemoteFetch).not.toHaveBeenCalled()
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

  const hosted = async (username: string, domain = TEST_DOMAIN) => {
    await database.createAccount({
      email: `${username}@${domain}`,
      username,
      passwordHash: TEST_PASSWORD_HASH,
      domain,
      privateKey: `priv-${username}`,
      publicKey: `pub-${username}`
    })
    const actor = (await database.getActorFromUsername({ username, domain }))!
    const did = `did:plc:${username
      .replace(/[^a-z]/g, '')
      .padEnd(24, 'a')
      .slice(0, 24)}`
    const handle = `${username}.pds.${domain}`
    const keypair = await Secp256k1Keypair.create({ exportable: true })
    await createPdsRepo(database, {
      did,
      actorId: actor.id,
      domain,
      handle,
      signingKey: keypair
    })
    return { actor, did, handle, keypair }
  }

  const signIn = async (username: string, { privileged = false } = {}) => {
    const account = await hosted(username)
    const { password } = await createAppPassword({
      database,
      did: account.did,
      name: 'Phone',
      privileged
    })
    const res = await handleCreateSession({
      req: new NextRequest(
        `https://${PDS_HOSTNAME}/xrpc/com.atproto.server.createSession`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ identifier: account.handle, password })
        }
      ),
      pdsDomain: pdsDomain(),
      nsid: 'com.atproto.server.createSession',
      isHead: false
    })
    const { accessJwt } = (await res.json()) as { accessJwt: string }
    return { ...account, token: accessJwt }
  }

  const call = async (
    handler: PdsXrpcHandler,
    nsid: string,
    token: string | undefined,
    body: unknown
  ) => {
    const res = await handler({
      req: new NextRequest(`https://${PDS_HOSTNAME}/xrpc/${nsid}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {})
        },
        body: JSON.stringify(body)
      }),
      pdsDomain: pdsDomain(),
      nsid,
      isHead: false
    })
    const text = await res.text()
    return {
      status: res.status,
      headers: res.headers,
      body: (text ? JSON.parse(text) : null) as Answer
    }
  }

  const createRecord = (token: string, body: Record<string, unknown>) =>
    call(handleCreateRecord, 'com.atproto.repo.createRecord', token, body)
  const putRecord = (token: string, body: Record<string, unknown>) =>
    call(handlePutRecord, 'com.atproto.repo.putRecord', token, body)
  const deleteRecord = (token: string, body: Record<string, unknown>) =>
    call(handleDeleteRecord, 'com.atproto.repo.deleteRecord', token, body)
  const applyWrites = (token: string, body: Record<string, unknown>) =>
    call(handleApplyWrites, 'com.atproto.repo.applyWrites', token, body)

  const upload = async (
    token: string | undefined,
    body: BodyInit,
    headers: Record<string, string> = { 'content-type': 'image/png' }
  ) => {
    const res = await handleUploadBlob({
      req: new NextRequest(`https://${PDS_HOSTNAME}/xrpc/${UPLOAD}`, {
        method: 'POST',
        headers: {
          ...headers,
          ...(token ? { authorization: `Bearer ${token}` } : {})
        },
        body,
        duplex: 'half'
      } as ConstructorParameters<typeof NextRequest>[1]),
      pdsDomain: pdsDomain(),
      nsid: UPLOAD,
      isHead: false
    })
    return {
      status: res.status,
      body: (await res.json()) as Answer
    }
  }

  const bytesOf = (size: number, seed: number) =>
    new Uint8Array(size).map((_, index) => (index * 31 + seed) % 251)

  const readRecord = (did: string, collection: string, rkey: string) =>
    getPdsRecordValue(database, { did, collection, rkey })

  describe('createRecord, putRecord, deleteRecord and applyWrites', () => {
    it('creates a post and answers its uri, cid, commit and validation status', async () => {
      const { did, token } = await signIn('write-create')
      const res = await createRecord(token, {
        repo: did,
        collection: POST,
        record: post('hello from the app')
      })
      expect(res.status).toBe(200)
      expect(res.headers.get('access-control-allow-origin')).toBe('*')
      expect(res.body).toEqual({
        uri: expect.stringMatching(new RegExp(`^at://${did}/${POST}/`)),
        cid: expect.any(String),
        commit: { cid: expect.any(String), rev: expect.any(String) },
        validationStatus: 'valid'
      })
      const rkey = res.body.uri.split('/').pop()
      expect((await readRecord(did, POST, rkey))?.value.text).toBe(
        'hello from the app'
      )
    })

    it('accepts the account’s own handle as repo and refuses any other repo', async () => {
      const { did, handle, token } = await signIn('write-repo')
      const other = await hosted('write-repo-other')

      const byHandle = await createRecord(token, {
        repo: handle.toUpperCase(),
        collection: POST,
        rkey: '3kwriterepo22',
        record: post('by handle')
      })
      expect(byHandle.status).toBe(200)
      expect(byHandle.body.uri).toBe(`at://${did}/${POST}/3kwriterepo22`)

      for (const repo of [other.did, other.handle]) {
        const res = await createRecord(token, {
          repo,
          collection: POST,
          rkey: '3kwriterepo23',
          record: post('elsewhere')
        })
        expect(res.status).toBe(401)
        expect(res.body.error).toBe('AuthenticationRequired')
      }
      const missing = await createRecord(token, {
        repo: 'nobody.example',
        collection: POST,
        record: post('elsewhere')
      })
      expect(missing.status).toBe(403)
      expect(missing.body.error).toBe('AccountNotFound')
      expect(await readRecord(other.did, POST, '3kwriterepo23')).toBeNull()
      expect(await readRecord(did, POST, '3kwriterepo23')).toBeNull()
    })

    it('refuses a record whose $type is not the collection', async () => {
      const { did, token } = await signIn('write-type')
      const res = await createRecord(token, {
        repo: did,
        collection: POST,
        record: { ...post('x'), $type: 'app.bsky.feed.like' }
      })
      expect(res.status).toBe(400)
      expect(res.body.error).toBe('InvalidRequest')
      expect(res.body.message).toContain('$type')
    })

    it('puts with swapRecord and swapCommit, and refuses a stale or wrong swap', async () => {
      const { did, token } = await signIn('write-put')
      const rkey = '3kwriteput222'
      const first = await putRecord(token, {
        repo: did,
        collection: POST,
        rkey,
        record: post('first'),
        swapRecord: null
      })
      expect(first.status).toBe(200)
      expect(first.body.validationStatus).toBe('valid')

      // null swapRecord means "must not exist": the record exists now.
      const mustNotExist = await putRecord(token, {
        repo: did,
        collection: POST,
        rkey,
        record: post('again'),
        swapRecord: null
      })
      expect(mustNotExist.status).toBe(400)
      expect(mustNotExist.body.error).toBe('InvalidSwap')

      const second = await putRecord(token, {
        repo: did,
        collection: POST,
        rkey,
        record: post('second'),
        swapRecord: first.body.cid,
        swapCommit: first.body.commit.cid
      })
      expect(second.status).toBe(200)

      const stale = await putRecord(token, {
        repo: did,
        collection: POST,
        rkey,
        record: post('stale'),
        swapRecord: first.body.cid
      })
      expect(stale.status).toBe(400)
      expect(stale.body.error).toBe('InvalidSwap')

      const staleCommit = await putRecord(token, {
        repo: did,
        collection: POST,
        rkey,
        record: post('stale commit'),
        swapCommit: first.body.commit.cid
      })
      expect(staleCommit.status).toBe(400)
      expect(staleCommit.body.error).toBe('InvalidSwap')

      expect((await readRecord(did, POST, rkey))?.value.text).toBe('second')

      // An unchanged record commits nothing.
      const same = await putRecord(token, {
        repo: did,
        collection: POST,
        rkey,
        record: post('second')
      })
      expect(same.status).toBe(200)
      expect(same.body.commit).toBeUndefined()
      expect(same.body.cid).toBe(second.body.cid)
    })

    it('deletes, answers a missing record with no commit, and refuses a wrong swap', async () => {
      const { did, token } = await signIn('write-delete')
      const created = await createRecord(token, {
        repo: did,
        collection: POST,
        rkey: '3kwritedel222',
        record: post('to delete')
      })

      const wrongSwap = await deleteRecord(token, {
        repo: did,
        collection: POST,
        rkey: '3kwritedel222',
        swapRecord: created.body.commit.cid
      })
      expect(wrongSwap.status).toBe(400)
      expect(wrongSwap.body.error).toBe('InvalidSwap')

      const deleted = await deleteRecord(token, {
        repo: did,
        collection: POST,
        rkey: '3kwritedel222',
        swapRecord: created.body.cid
      })
      expect(deleted.status).toBe(200)
      expect(deleted.body).toEqual({
        commit: { cid: expect.any(String), rev: expect.any(String) }
      })
      expect(await readRecord(did, POST, '3kwritedel222')).toBeNull()

      const missing = await deleteRecord(token, {
        repo: did,
        collection: POST,
        rkey: '3kwritedel222'
      })
      expect(missing.status).toBe(200)
      expect(missing.body).toEqual({})

      const missingWithSwap = await deleteRecord(token, {
        repo: did,
        collection: POST,
        rkey: '3kwritedel222',
        swapRecord: created.body.cid
      })
      expect(missingWithSwap.status).toBe(400)
      expect(missingWithSwap.body.error).toBe('InvalidSwap')
    })

    it('applies a mixed batch in one commit with typed results', async () => {
      const { did, token } = await signIn('write-apply')
      await createRecord(token, {
        repo: did,
        collection: POST,
        rkey: '3kwriteapply2',
        record: post('update me')
      })
      await createRecord(token, {
        repo: did,
        collection: POST,
        rkey: '3kwriteapply3',
        record: post('delete me')
      })
      const res = await applyWrites(token, {
        repo: did,
        writes: [
          {
            $type: 'com.atproto.repo.applyWrites#create',
            collection: POST,
            rkey: '3kwriteapply4',
            value: post('new')
          },
          {
            $type: 'com.atproto.repo.applyWrites#update',
            collection: POST,
            rkey: '3kwriteapply2',
            value: post('updated')
          },
          {
            $type: 'com.atproto.repo.applyWrites#delete',
            collection: POST,
            rkey: '3kwriteapply3'
          },
          {
            $type: 'com.atproto.repo.applyWrites#create',
            collection: 'com.example.unknown',
            rkey: 'anything',
            value: { $type: 'com.example.unknown', any: 'thing' }
          }
        ]
      })
      expect(res.status).toBe(200)
      expect(res.body).toEqual({
        commit: { cid: expect.any(String), rev: expect.any(String) },
        results: [
          {
            $type: 'com.atproto.repo.applyWrites#createResult',
            uri: `at://${did}/${POST}/3kwriteapply4`,
            cid: expect.any(String),
            validationStatus: 'valid'
          },
          {
            $type: 'com.atproto.repo.applyWrites#updateResult',
            uri: `at://${did}/${POST}/3kwriteapply2`,
            cid: expect.any(String),
            validationStatus: 'valid'
          },
          { $type: 'com.atproto.repo.applyWrites#deleteResult' },
          {
            $type: 'com.atproto.repo.applyWrites#createResult',
            uri: `at://${did}/com.example.unknown/anything`,
            cid: expect.any(String),
            validationStatus: 'unknown'
          }
        ]
      })
      expect((await readRecord(did, POST, '3kwriteapply2'))?.value.text).toBe(
        'updated'
      )
      expect(await readRecord(did, POST, '3kwriteapply3')).toBeNull()
    })

    it('refuses a body over 2 MiB, bad JSON and a request with no token', async () => {
      const { did, token } = await signIn('write-body')
      const big = await createRecord(token, {
        repo: did,
        collection: POST,
        record: post('x'.repeat(2 * 1024 * 1024))
      })
      expect(big.status).toBe(413)

      const res = await handleCreateRecord({
        req: new NextRequest(
          `https://${PDS_HOSTNAME}/xrpc/com.atproto.repo.createRecord`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${token}`
            },
            body: '{not json'
          }
        ),
        pdsDomain: pdsDomain(),
        nsid: 'com.atproto.repo.createRecord',
        isHead: false
      })
      expect(res.status).toBe(400)

      const anonymous = await createRecord('', {
        repo: did,
        collection: POST,
        record: post('x')
      })
      expect(anonymous.status).toBe(401)
      expect(anonymous.body.error).toBe('AuthenticationRequired')
    })
  })

  describe('lexicon validation', () => {
    const invalidPost = { $type: POST, text: 'no date' }
    const unknown = { $type: 'com.example.thing', anything: true }
    let lexCase = 0

    it('checks a known key on create, put and applyWrites', async () => {
      const { did, token } = await signIn('lexicon-keys')
      const record = post('key test')
      const write = {
        repo: did,
        collection: POST,
        rkey: 'valid-syntax',
        record
      }
      const batch = {
        repo: did,
        writes: [
          {
            $type: 'com.atproto.repo.applyWrites#create',
            collection: POST,
            rkey: write.rkey,
            value: record
          }
        ]
      }
      for (const result of [
        await createRecord(token, write),
        await putRecord(token, write),
        await applyWrites(token, batch)
      ]) {
        expect(result.status).toBe(400)
        expect(result.body.error).toBe('InvalidRequest')
        expect(result.body.message).toContain('Invalid record key')
      }
      expect(await readRecord(did, POST, write.rkey)).toBeNull()
      const unchecked = await applyWrites(token, { ...batch, validate: false })
      expect(unchecked.status).toBe(200)
      expect(unchecked.body.results[0]).not.toHaveProperty('validationStatus')
    })

    it.each([
      [undefined, post('ok'), 200, 'valid'],
      [true, post('ok'), 200, 'valid'],
      [false, post('ok'), 200, undefined],
      [undefined, invalidPost, 400, 'InvalidRequest'],
      [true, invalidPost, 400, 'InvalidRequest'],
      [false, invalidPost, 200, undefined],
      [undefined, unknown, 200, 'unknown'],
      [true, unknown, 400, 'InvalidRequest'],
      [false, unknown, 200, undefined]
    ] as const)(
      'validate %s with %o answers %i %s',
      async (validate, record, status, outcome) => {
        const { did, token } = await signIn(
          `lex-case-${String.fromCharCode(97 + lexCase++)}`
        )
        const res = await createRecord(token, {
          repo: did,
          collection: record.$type,
          record,
          ...(validate !== undefined ? { validate } : {})
        })
        expect(res.status).toBe(status)
        if (status === 200) {
          expect(res.body.validationStatus).toBe(outcome)
        } else {
          expect(res.body.error).toBe(outcome)
        }
      }
    )

    it('names the failing path of an invalid record', async () => {
      const { did, token } = await signIn('lex-path')
      const res = await createRecord(token, {
        repo: did,
        collection: POST,
        record: post('x'.repeat(301))
      })
      expect(res.status).toBe(400)
      expect(res.body).toEqual({
        error: 'InvalidRequest',
        message: expect.stringContaining('Record/text')
      })
    })

    it('requires rkey self for the profile and the chat declaration, which any session may write', async () => {
      const { did, token } = await signIn('lex-self')
      for (const [collection, record] of [
        ['app.bsky.actor.profile', { displayName: 'App name' }],
        ['chat.bsky.actor.declaration', { allowIncoming: 'following' }]
      ] as const) {
        const value = { $type: collection, ...record }
        const noKey = await createRecord(token, {
          repo: did,
          collection,
          record: value
        })
        expect(noKey.status).toBe(400)
        // `validate: false` skips the key check too, as the reference does.
        const otherKey = await putRecord(token, {
          repo: did,
          collection,
          rkey: 'other',
          record: value,
          validate: false
        })
        expect(otherKey.status).toBe(200)
        expect(otherKey.body).not.toHaveProperty('validationStatus')
        const self = await putRecord(token, {
          repo: did,
          collection,
          rkey: 'self',
          record: value
        })
        expect(self.status).toBe(200)
        expect(self.body.validationStatus).toBe('valid')
      }
    })
  })

  describe('blob references', () => {
    it('refuses a record naming a blob this repo never stored or with another type or size, also from the website', async () => {
      const { did, token } = await signIn('blob-ref')
      const bytes = bytesOf(100, 1)
      const uploaded = await upload(token, bytes)
      expect(uploaded.status).toBe(200)
      const phantom = {
        $type: 'blob',
        ref: { $link: (await cidForRawBytes(bytesOf(100, 2))).toString() },
        mimeType: 'image/png',
        size: 100
      }
      for (const blob of [
        phantom,
        { ...uploaded.body.blob, mimeType: 'image/jpeg' },
        { ...uploaded.body.blob, size: 99 }
      ]) {
        const res = await createRecord(token, {
          repo: did,
          collection: POST,
          record: post('with media', imageEmbed(blob))
        })
        expect(res.status).toBe(400)
        expect(res.body).toEqual({
          error: 'InvalidRequest',
          message: `Could not find blob: ${blob.ref.$link}`
        })
      }

      // The website's own writes get the same check.
      await expect(
        createPdsRecord(database, {
          did,
          collection: POST,
          record: post('web', imageEmbed(phantom))
        })
      ).rejects.toThrow(`Could not find blob: ${phantom.ref.$link}`)

      // Another account's blob is not this repo's either.
      const other = await signIn('blob-ref-other')
      const res = await createRecord(other.token, {
        repo: other.did,
        collection: POST,
        record: post('borrowed', imageEmbed(uploaded.body.blob))
      })
      expect(res.status).toBe(400)

      const ok = await createRecord(token, {
        repo: did,
        collection: POST,
        record: post('with media', imageEmbed(uploaded.body.blob))
      })
      expect(ok.status).toBe(200)
    })

    it('checks every blob a gallery names, as it does an image', async () => {
      const { did, token } = await signIn('blob-gallery')
      const uploaded = await upload(token, bytesOf(100, 1))
      expect(uploaded.status).toBe(200)
      const phantom = {
        $type: 'blob',
        ref: { $link: (await cidForRawBytes(bytesOf(100, 2))).toString() },
        mimeType: 'image/png',
        size: 100
      }
      const gallery = (blob: unknown) => ({
        embed: {
          $type: 'app.bsky.embed.gallery',
          items: [
            {
              $type: 'app.bsky.embed.gallery#image',
              image: blob,
              alt: '',
              aspectRatio: { width: 1, height: 1 }
            }
          ]
        }
      })

      const refused = await createRecord(token, {
        repo: did,
        collection: POST,
        record: post('gallery', gallery(phantom))
      })
      expect(refused.status).toBe(400)
      expect(refused.body).toEqual({
        error: 'InvalidRequest',
        message: `Could not find blob: ${phantom.ref.$link}`
      })

      const ok = await createRecord(token, {
        repo: did,
        collection: POST,
        record: post('gallery', gallery(uploaded.body.blob))
      })
      expect(ok.status).toBe(200)
    })
  })

  describe('lifecycle', () => {
    const write = (token: string, did: string) =>
      createRecord(token, { repo: did, collection: POST, record: post('x') })

    it('refuses a suspended or taken down account as the session methods do', async () => {
      const suspended = await signIn('life-suspended')
      await database.setActorSuspended({
        actorId: suspended.actor.id,
        suspended: true
      })
      const res = await write(suspended.token, suspended.did)
      expect(res.status).toBe(401)
      expect(res.body.error).toBe('AccountTakedown')

      const takendown = await signIn('life-takendown')
      await database.updatePdsRepoStatus({
        did: takendown.did,
        status: 'takendown'
      })
      const down = await write(takendown.token, takendown.did)
      expect(down.status).toBe(401)
      expect(down.body.error).toBe('AccountTakedown')
      const blob = await upload(takendown.token, bytesOf(10, 1))
      expect(blob.status).toBe(401)
    })

    it('refuses writes and uploads while a move out is under way', async () => {
      const moving = await signIn('life-moving')
      await writeStoredBlueskySession(database, moving.did, {
        type: 'move-out',
        pdsUrl: 'https://dest.pds.example',
        destDid: 'did:web:dest.pds.example',
        handle: 'alice.dest.pds.example',
        accessJwt: 'a',
        refreshJwt: 'r',
        importedRev: null,
        switchedAt: null
      })
      const res = await write(moving.token, moving.did)
      expect(res.status).toBe(409)
      expect(res.body.error).toBe('MoveOutPending')
      const blob = await upload(moving.token, bytesOf(10, 1))
      expect(blob.status).toBe(409)
      expect(blob.body.error).toBe('MoveOutPending')
    })

    it("refuses writes and uploads while the owner's plan is not paid", async () => {
      const lapsed = await signIn('life-lapsed')
      await database.saveBillingSubscription({
        accountId: lapsed.actor.account!.id,
        plan: 'shared',
        status: 'canceled',
        provider: 'stripe',
        lapsedAt: Date.now() - 20 * 24 * 60 * 60 * 1000
      })
      const res = await write(lapsed.token, lapsed.did)
      expect(res.status).toBe(403)
      expect(res.body.error).toBe('AccountReadOnly')
      const blob = await upload(lapsed.token, bytesOf(10, 1))
      expect(blob.status).toBe(403)
      expect(blob.body.error).toBe('AccountReadOnly')
    })
  })

  describe('uploadBlob', () => {
    it('stores the body as is and keeps it private until a record references it', async () => {
      const { did, token } = await signIn('upload-access')
      const bytes = bytesOf(200, 3)
      const res = await upload(token, bytes, {
        'content-type': 'image/png; charset=binary'
      })
      expect(res.status).toBe(200)
      const cid = (await cidForRawBytes(bytes)).toString()
      expect(res.body).toEqual({
        blob: {
          $type: 'blob',
          ref: { $link: cid },
          mimeType: 'image/png',
          size: 200
        }
      })

      expect(await readPdsBlob(database, { did, cid })).toBeNull()
      await createRecord(token, {
        repo: did,
        collection: POST,
        record: post('now public', imageEmbed(res.body.blob))
      })
      const served = await readPdsBlob(database, { did, cid })
      expect(served?.size).toBe(200)
      served?.stream.destroy()
    })

    it('requires a valid Content-Type', async () => {
      const { token } = await signIn('upload-type')
      for (const headers of [{}, { 'content-type': 'not a mime' }] as Record<
        string,
        string
      >[]) {
        const res = await upload(token, bytesOf(10, 1), headers)
        expect(res.status).toBe(400)
        expect(res.body.error).toBe('InvalidRequest')
      }
    })

    it('stops at the byte cap without a Content-Length and with a lying one', async () => {
      const { token } = await signIn('upload-cap')
      const stream = () =>
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (let i = 0; i < 4; i++) controller.enqueue(bytesOf(400, i))
            controller.close()
          }
        })
      const noLength = await upload(token, stream())
      expect(noLength.status).toBe(413)
      expect(noLength.body.error).toBe('BlobTooLarge')

      const lying = await upload(token, stream(), {
        'content-type': 'image/png',
        'content-length': '10'
      })
      expect(lying.status).toBe(413)
      expect(lying.body.error).toBe('BlobTooLarge')

      const declared = await upload(token, bytesOf(10, 1), {
        'content-type': 'image/png',
        'content-length': '5000'
      })
      expect(declared.status).toBe(413)
    })

    it('keeps staged and total bytes within the account’s quota', async () => {
      const { did, token } = await signIn('upload-quota')
      const a = await upload(token, bytesOf(900, 1))
      const b = await upload(token, bytesOf(900, 2))
      expect([a.status, b.status]).toEqual([200, 200])

      const overStaged = await upload(token, bytesOf(900, 3))
      expect(overStaged.status).toBe(400)
      expect(overStaged.body.error).toBe('BlobQuotaExceeded')

      // Referenced, they no longer count as staged, only toward the total.
      const used = await createRecord(token, {
        repo: did,
        collection: POST,
        record: post('two pictures', {
          embed: {
            $type: 'app.bsky.embed.images',
            images: [
              { alt: 'a', image: a.body.blob },
              { alt: 'b', image: b.body.blob }
            ]
          }
        })
      })
      expect(used.status).toBe(200)
      expect((await upload(token, bytesOf(900, 3))).status).toBe(200)

      const overTotal = await upload(token, bytesOf(900, 4))
      expect(overTotal.status).toBe(400)
      expect(overTotal.body.error).toBe('BlobQuotaExceeded')
    })

    describe('service-auth tokens', () => {
      const serviceToken = async (
        account: { did: string; keypair: Secp256k1Keypair },
        overrides: {
          iss?: string
          aud?: string
          lxm?: string
          exp?: number
          now?: number
          keypair?: Secp256k1Keypair
        } = {}
      ) =>
        createServiceAuthToken({
          keypair: overrides.keypair ?? account.keypair,
          iss: overrides.iss ?? account.did,
          aud: overrides.aud ?? pdsDomain().did,
          lxm: overrides.lxm ?? UPLOAD,
          ...(overrides.exp !== undefined ? { exp: overrides.exp } : {}),
          ...(overrides.now !== undefined ? { now: overrides.now } : {})
        })

      it('accepts a token the account signed for this PDS once and refuses its replay', async () => {
        const account = await hosted('service-ok')
        const now = Math.floor(Date.now() / 1000)
        const token = await serviceToken(account, { exp: now + 25 * 60 })
        const first = await upload(token, bytesOf(50, 1), {
          'content-type': 'video/mp4'
        })
        expect(first.status).toBe(200)
        expect(first.body.blob.mimeType).toBe('video/mp4')

        const replay = await upload(token, bytesOf(50, 2), {
          'content-type': 'video/mp4'
        })
        expect(replay.status).toBe(401)
        expect(replay.body.error).toBe('InvalidToken')
      })

      it('accepts a token whose exp is 1,800 s plus a clock skew ahead', async () => {
        const account = await hosted('service-skew')
        const now = Math.floor(Date.now() / 1000)
        const token = await serviceToken(account, { exp: now + 1800 + 30 })
        const res = await upload(token, bytesOf(20, 1), {
          'content-type': 'video/mp4'
        })
        expect(res.status).toBe(200)
      })

      it('keeps a token usable after a body read failure', async () => {
        const account = await hosted('service-body-retry')
        const now = Math.floor(Date.now() / 1000)
        const token = await serviceToken(account, { exp: now + 25 * 60 })
        const tooLong = await upload(
          token,
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(bytesOf(20, 1))
              controller.close()
            }
          }),
          { 'content-type': 'video/mp4', 'content-length': '10' }
        )
        expect(tooLong.status).toBe(413)
        const retried = await upload(token, bytesOf(20, 1), {
          'content-type': 'video/mp4'
        })
        expect(retried.status).toBe(200)
      })

      it('lets one token try at most five uploads, failed ones included', async () => {
        const account = await hosted('service-attempt-cap')
        const now = Math.floor(Date.now() / 1000)
        const token = await serviceToken(account, { exp: now + 25 * 60 })
        for (let i = 0; i < PDS_SERVICE_AUTH_UPLOAD_ATTEMPTS; i += 1) {
          const tooLong = await upload(token, bytesOf(20, 1), {
            'content-type': 'video/mp4',
            'content-length': '10'
          })
          expect(tooLong.status).toBe(413)
        }
        const sixth = await upload(token, bytesOf(20, 1), {
          'content-type': 'video/mp4'
        })
        expect(sixth.status).toBe(401)
        expect(sixth.body.error).toBe('InvalidToken')
      })

      it('keeps a spent token spent after its exp, for any upload still open', async () => {
        const account = await hosted('service-spent-past-exp')
        const now = Math.floor(Date.now() / 1000)
        const exp = now + 60
        const token = await serviceToken(account, { exp })
        const first = await upload(token, bytesOf(20, 1), {
          'content-type': 'video/mp4'
        })
        expect(first.status).toBe(200)
        // An upload accepted before exp that finishes two minutes after it.
        vi.useFakeTimers({ toFake: ['Date'] })
        try {
          vi.setSystemTime((exp + 120) * 1000)
          const claims = { iss: account.did, jti: decodeJti(token), exp }
          expect(await consumePdsServiceAuthJti(database, claims)).toBe(false)
        } finally {
          vi.useRealTimers()
        }
      })

      it('keeps a token usable after a storage failure and refuses it once spent', async () => {
        const account = await hosted('service-storage-retry')
        const now = Math.floor(Date.now() / 1000)
        const token = await serviceToken(account, { exp: now + 25 * 60 })
        const create = vi
          .spyOn(database, 'createPdsBlob')
          .mockRejectedValueOnce(new Error('storage down'))
        try {
          const failed = await upload(token, bytesOf(20, 1), {
            'content-type': 'video/mp4'
          })
          expect(failed.status).toBe(500)
        } finally {
          create.mockRestore()
        }

        const retried = await upload(token, bytesOf(20, 1), {
          'content-type': 'video/mp4'
        })
        expect(retried.status).toBe(200)

        const replay = await upload(token, bytesOf(20, 2), {
          'content-type': 'video/mp4'
        })
        expect(replay.status).toBe(401)
        expect(replay.body.error).toBe('InvalidToken')
      })

      it('refuses tokens with the wrong claims, issuer or signature', async () => {
        const account = await hosted('service-bad')
        const now = Math.floor(Date.now() / 1000)
        const otherServer = getPdsConfig()![OTHER_DOMAIN].did
        const elsewhere = await hosted('service-elsewhere', OTHER_DOMAIN)
        const stranger = await Secp256k1Keypair.create()
        const tokens = [
          await serviceToken(account, { aud: 'did:web:api.bsky.app' }),
          await serviceToken(account, { aud: otherServer }),
          await serviceToken(account, { lxm: 'com.atproto.repo.createRecord' }),
          await serviceToken(account, {
            now: (now - 120) * 1000,
            exp: now - 60
          }),
          await serviceToken(account, { exp: now + 61 * 60 }),
          await serviceToken(account, { now: (now + 120) * 1000 }),
          await serviceToken(elsewhere),
          await serviceToken(account, {
            iss: 'did:plc:notahostedaccount0000000',
            keypair: stranger
          }),
          await serviceToken(account, { keypair: stranger })
        ]
        for (const token of tokens) {
          const res = await upload(token, bytesOf(20, 1))
          expect(res.status).toBe(401)
          expect(res.body.error).toBe('InvalidToken')
        }
      })

      it('never takes an access token as service auth or a service token as an access token', async () => {
        const account = await signIn('service-swap')
        const service = await serviceToken(account)

        // A service token on a method that takes only access tokens.
        const write = await createRecord(service, {
          repo: account.did,
          collection: POST,
          record: post('x')
        })
        expect(write.status).toBe(400)
        expect(write.body.error).toBe('InvalidToken')

        // An access token whose header claims ES256K is not service auth.
        const [, payload, signature] = account.token.split('.')
        const relabelled = [
          Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256K' })).toString(
            'base64url'
          ),
          payload,
          signature
        ].join('.')
        const res = await upload(relabelled, bytesOf(20, 1))
        expect(res.status).toBe(401)
        expect(res.body.error).toBe('InvalidToken')

        // A service token whose header claims HS256 is not an access token.
        const [, servicePayload, serviceSignature] = service.split('.')
        const asAccess = [
          Buffer.from(
            JSON.stringify({ typ: 'at+jwt', alg: 'HS256', kid: 'k1' })
          ).toString('base64url'),
          servicePayload,
          serviceSignature
        ].join('.')
        const refused = await upload(asAccess, bytesOf(20, 1))
        expect(refused.status).toBe(400)
        expect(refused.body.error).toBe('InvalidToken')
      })
    })
  })

  describe('staged blob clean-up', () => {
    it('deletes only unreferenced blobs older than a day, with their files', async () => {
      const { did, token } = await signIn('gc-blobs')
      const old = Date.now() - 25 * 60 * 60 * 1000
      const stage = async (seed: number, createdAt?: number) => {
        const bytes = Buffer.from(bytesOf(30, seed))
        const cid = (await cidForRawBytes(bytes)).toString()
        const storageKey = `pds-blobs/gc/${cid}`
        memory.set(storageKey, bytes)
        await database.createPdsBlob({
          did,
          cid,
          mimeType: 'image/png',
          size: 30,
          storageKey,
          ...(createdAt !== undefined ? { createdAt } : {})
        })
        return {
          storageKey,
          blob: {
            $type: 'blob',
            ref: { $link: cid },
            mimeType: 'image/png',
            size: 30
          }
        }
      }
      const oldStaged = await stage(1, old)
      const oldReferenced = await stage(2, old)
      const fresh = await stage(3)
      await createRecord(token, {
        repo: did,
        collection: POST,
        record: post('keeps it', imageEmbed(oldReferenced.blob))
      })

      expect(await pruneStagedPdsBlobs(database)).toBe(1)

      const exists = async ({ blob }: { blob: { ref: { $link: string } } }) =>
        (await database.getPdsBlob({
          did,
          cid: blob.ref.$link,
          includeUnreferenced: true
        })) !== null
      expect(await exists(oldStaged)).toBe(false)
      expect(memory.has(oldStaged.storageKey)).toBe(false)
      expect(await exists(oldReferenced)).toBe(true)
      expect(memory.has(oldReferenced.storageKey)).toBe(true)
      expect(await exists(fresh)).toBe(true)
      expect(memory.has(fresh.storageKey)).toBe(true)
    })
  })

  describe('rate limits', () => {
    it('adds up applyWrites points and answers 429 with Retry-After', async () => {
      const { did, token } = await signIn('rate-writes')
      await consumePdsWriteRateLimit(database, did, 4990)
      // Four creates are 12 points: one each would have fit, 12 does not.
      const res = await applyWrites(token, {
        repo: did,
        writes: Array.from({ length: 4 }, (_, index) => ({
          $type: 'com.atproto.repo.applyWrites#create',
          collection: POST,
          rkey: `3kwriterate2${index + 2}`,
          value: post(`n${index}`)
        }))
      })
      expect(res.status).toBe(429)
      expect(res.body.error).toBe('RateLimitExceeded')
      expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0)
      expect(res.headers.get('RateLimit-Limit')).toBe(
        String(PDS_WRITE_POINTS_PER_HOUR)
      )
      expect(res.headers.get('RateLimit-Policy')).toBe(
        `${PDS_WRITE_POINTS_PER_HOUR};w=3600`
      )
      expect(res.headers.get('RateLimit-Remaining')).toBe('0')
      expect(Number(res.headers.get('RateLimit-Reset'))).toBeGreaterThan(
        Math.floor(Date.now() / 1000)
      )
      expect(await readRecord(did, POST, '3kwriterate22')).toBeNull()
    })

    it('carries the limiter’s RateLimit headers on a successful write', async () => {
      const { did, token } = await signIn('rate-write-headers')
      const res = await createRecord(token, {
        repo: did,
        collection: POST,
        record: post('headers')
      })
      expect(res.status).toBe(200)
      expect(res.headers.get('RateLimit-Limit')).toBe(
        String(PDS_PROXY_RATE_LIMIT)
      )
      expect(res.headers.get('RateLimit-Policy')).toBe(
        `${PDS_PROXY_RATE_LIMIT};w=300`
      )
      expect(res.headers.get('RateLimit-Remaining')).toBe(
        String(PDS_PROXY_RATE_LIMIT - 1)
      )

      await consumePdsWriteRateLimit(database, did, 2_500)
      const next = await createRecord(token, {
        repo: did,
        collection: POST,
        record: post('tighter write budget')
      })
      expect(next.status).toBe(200)
      expect(next.headers.get('RateLimit-Limit')).toBe(
        String(PDS_WRITE_POINTS_PER_HOUR)
      )
      expect(next.headers.get('RateLimit-Policy')).toBe(
        `${PDS_WRITE_POINTS_PER_HOUR};w=3600`
      )
      expect(next.headers.get('RateLimit-Remaining')).toBe(
        String(PDS_WRITE_POINTS_PER_HOUR - 2_506)
      )
      expect(Number(next.headers.get('RateLimit-Reset'))).toBeGreaterThan(
        Number(res.headers.get('RateLimit-Reset'))
      )
    })

    it('limits uploads per account', async () => {
      const { did, token } = await signIn('rate-uploads')
      for (let i = 0; i < 100; i++) {
        await consumePdsBlobUploadRateLimit(database, did)
      }
      const res = await upload(token, bytesOf(10, 1))
      expect(res.status).toBe(429)
      expect(res.body.error).toBe('RateLimitExceeded')
    })
  })

  describe('review round 1', () => {
    const rawUpload = (token: string, body: BodyInit, headers = {}) =>
      handleUploadBlob({
        req: new NextRequest(`https://${PDS_HOSTNAME}/xrpc/${UPLOAD}`, {
          method: 'POST',
          headers: {
            'content-type': 'image/png',
            authorization: `Bearer ${token}`,
            ...headers
          },
          body,
          duplex: 'half'
        } as ConstructorParameters<typeof NextRequest>[1]),
        pdsDomain: pdsDomain(),
        nsid: UPLOAD,
        isHead: false
      })

    const uploadToken = (
      account: { did: string; keypair: Secp256k1Keypair },
      { exp, now }: { exp?: number; now?: number } = {}
    ) =>
      createServiceAuthToken({
        keypair: account.keypair,
        iss: account.did,
        aud: pdsDomain().did,
        lxm: UPLOAD,
        ...(exp !== undefined ? { exp } : {}),
        ...(now !== undefined ? { now } : {})
      })

    const stagedBlob = async (did: string, seed: number, createdAt: number) => {
      const bytes = Buffer.from(bytesOf(30, seed))
      const cid = (await cidForRawBytes(bytes)).toString()
      const storageKey = `pds-blobs/rr/${cid}`
      memory.set(storageKey, bytes)
      await database.createPdsBlob({
        did,
        cid,
        mimeType: 'image/png',
        size: 30,
        storageKey,
        createdAt
      })
      return {
        cid,
        storageKey,
        bytes,
        blob: {
          $type: 'blob',
          ref: { $link: cid },
          mimeType: 'image/png',
          size: 30
        }
      }
    }
    const stillStored = async (did: string, cid: string) =>
      (await database.getPdsBlob({ did, cid, includeUnreferenced: true })) !==
      null
    const DAY_AGO = () => Date.now() - 25 * 60 * 60 * 1000

    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('refuses a blob map with extra keys or a negative size, whatever validate says and from the website', async () => {
      const { did, token } = await signIn('rr-blob-shape')
      const link = (await cidForRawBytes(bytesOf(10, 9))).toString()
      const extra = {
        $type: 'blob',
        ref: { $link: link },
        mimeType: 'image/png',
        size: 10,
        extra: 1
      }
      const negative = { ...extra, extra: undefined, size: -1 }
      for (const [collection, validate] of [
        [POST, undefined],
        [POST, false],
        ['com.example.unknown', undefined]
      ] as const) {
        for (const blob of [extra, negative]) {
          const res = await createRecord(token, {
            repo: did,
            collection,
            record: post('x', { ...imageEmbed(blob), $type: collection }),
            ...(validate !== undefined ? { validate } : {})
          })
          expect(res.status).toBe(400)
          expect(res.body.error).toBe('InvalidRequest')
        }
      }
      await expect(
        createPdsRecord(database, {
          did,
          collection: POST,
          record: post('web', imageEmbed(extra))
        })
      ).rejects.toThrow('Invalid blob ref')
    })

    it('checks a service token’s signature before the account’s state', async () => {
      const account = await hosted('rr-sig-first')
      await database.setActorSuspended({
        actorId: account.actor.id,
        suspended: true
      })
      const forged = await createServiceAuthToken({
        keypair: await Secp256k1Keypair.create(),
        iss: account.did,
        aud: pdsDomain().did,
        lxm: UPLOAD
      })
      const res = await upload(forged, bytesOf(10, 1))
      expect(res.status).toBe(401)
      expect(res.body.error).toBe('InvalidToken')
    })

    it('refuses a service token whose exp is not after its iat', async () => {
      const account = await hosted('rr-exp-iat')
      const now = Math.floor(Date.now() / 1000)
      const token = await uploadToken(account, {
        now: (now + 20) * 1000,
        exp: now + 10
      })
      const res = await upload(token, bytesOf(10, 1))
      expect(res.status).toBe(401)
      expect(res.body.error).toBe('InvalidToken')
    })

    it('answers InvalidToken, not a 500, when the stored key cannot verify', async () => {
      const account = await hosted('rr-bad-key')
      await testDb.db
        .updateTable('pds_repos')
        .set({ signingKeyDid: 'did:key:znotakey' })
        .where('did', '=', account.did)
        .execute()
      const res = await upload(await uploadToken(account), bytesOf(10, 1))
      expect(res.status).toBe(401)
      expect(res.body.error).toBe('InvalidToken')
    })

    it('limits service-token checks per client before verifying any', async () => {
      const account = await hosted('rr-sa-client')
      const consume = database.consumeRateLimit.bind(database)
      vi.spyOn(database, 'consumeRateLimit').mockImplementation(
        async (params) =>
          params.key.includes('pds-service-auth')
            ? {
                allowed: false,
                retryAfterSeconds: 60,
                limit: 0,
                remaining: 0,
                resetAt: 0,
                durationSeconds: 0
              }
            : consume(params)
      )
      const res = await upload(await uploadToken(account), bytesOf(10, 1))
      expect(res.status).toBe(429)
      expect(res.body.error).toBe('RateLimitExceeded')
    })

    it('refuses null for swapCommit and for deleteRecord’s swapRecord', async () => {
      const { did, token } = await signIn('rr-null-swap')
      for (const res of [
        await createRecord(token, {
          repo: did,
          collection: POST,
          record: post('x'),
          swapCommit: null
        }),
        await deleteRecord(token, {
          repo: did,
          collection: POST,
          rkey: '3krrnullswap2',
          swapRecord: null
        }),
        await applyWrites(token, {
          repo: did,
          swapCommit: null,
          writes: [
            {
              $type: 'com.atproto.repo.applyWrites#delete',
              collection: POST,
              rkey: '3krrnullswap2'
            }
          ]
        })
      ]) {
        expect(res.status).toBe(400)
        expect(res.body.error).toBe('InvalidRequest')
      }
    })

    it('spends the account’s call budget before reading a write’s body', async () => {
      const { token } = await signIn('rr-budget')
      const consume = database.consumeRateLimit.bind(database)
      vi.spyOn(database, 'consumeRateLimit').mockImplementation(
        async (params) =>
          params.key.includes('pds-proxy')
            ? {
                allowed: false,
                retryAfterSeconds: 60,
                limit: 0,
                remaining: 0,
                resetAt: 0,
                durationSeconds: 0
              }
            : consume(params)
      )
      const res = await handleCreateRecord({
        req: new NextRequest(
          `https://${PDS_HOSTNAME}/xrpc/com.atproto.repo.createRecord`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${token}`
            },
            body: '{not json'
          }
        ),
        pdsDomain: pdsDomain(),
        nsid: 'com.atproto.repo.createRecord',
        isHead: false
      })
      expect(res.status).toBe(429)
    })

    it('refuses a collection NSID over 255 characters, also from the website, and answers a missing body with 400', async () => {
      const { did, token } = await signIn('rr-long-nsid')
      const long = [
        'com',
        'a'.repeat(63),
        'b'.repeat(63),
        'c'.repeat(63),
        'd'.repeat(63)
      ].join('.')
      expect(long.length).toBeGreaterThan(255)
      expect(isValidNsid(long)).toBe(true)
      const res = await createRecord(token, {
        repo: did,
        collection: long,
        rkey: '3krrlongnsid2',
        record: { $type: long }
      })
      expect(res.status).toBe(400)
      await expect(
        createPdsRecord(database, {
          did,
          collection: long,
          rkey: '3krrlongnsid2',
          record: { $type: long }
        })
      ).rejects.toThrow('Invalid collection NSID')
      await expect(
        deletePdsRecord(database, { did, collection: long, rkey: 'x' })
      ).rejects.toThrow('Invalid collection NSID')

      const empty = await handleCreateRecord({
        req: new NextRequest(
          `https://${PDS_HOSTNAME}/xrpc/com.atproto.repo.createRecord`,
          { method: 'POST', headers: { authorization: `Bearer ${token}` } }
        ),
        pdsDomain: pdsDomain(),
        nsid: 'com.atproto.repo.createRecord',
        isHead: false
      })
      expect(empty.status).toBe(400)
      expect((await empty.json()).error).toBe('InvalidRequest')
    })

    it('reads each distinct blob once in a commit', async () => {
      const { did, token } = await signIn('rr-blob-once')
      const uploaded = await upload(token, bytesOf(40, 5))
      const getPdsBlob = vi.spyOn(database, 'getPdsBlob')
      const res = await createRecord(token, {
        repo: did,
        collection: POST,
        record: post('twice', {
          embed: {
            $type: 'app.bsky.embed.images',
            images: [
              { alt: 'a', image: uploaded.body.blob },
              { alt: 'b', image: uploaded.body.blob }
            ]
          }
        })
      })
      expect(res.status).toBe(200)
      expect(getPdsBlob).toHaveBeenCalledTimes(1)
    })

    // Bodies that wait until `release()`, each marking when its read began.
    const slowBodies = () => {
      let release!: () => void
      const released = new Promise<void>((resolve) => {
        release = resolve
      })
      const started: Promise<void>[] = []
      const body = (seed: number) => {
        let markStarted!: () => void
        started.push(new Promise<void>((resolve) => (markStarted = resolve)))
        return new ReadableStream<Uint8Array>(
          {
            async pull(controller) {
              markStarted()
              await released
              controller.enqueue(bytesOf(20, seed))
              controller.close()
            }
          },
          { highWaterMark: 0 }
        )
      }
      return { body, started, release }
    }

    it('lets the four images of a post upload at once', async () => {
      const { token } = await signIn('rr-four-images')
      const slow = slowBodies()
      const pending = [1, 2, 3, 4].map((seed) =>
        rawUpload(token, slow.body(seed), { 'content-length': '20' })
      )
      await Promise.all(slow.started)
      slow.release()
      expect((await Promise.all(pending)).map((res) => res.status)).toEqual([
        200, 200, 200, 200
      ])
    })

    it('refuses uploads past the in-flight byte budget without spending the hourly budget', async () => {
      const { token } = await signIn('rr-byte-budget')
      const slow = slowBodies()
      // No Content-Length: each counts as the largest blob (1024 here).
      const pending = [1, 2].map((seed) => rawUpload(token, slow.body(seed)))
      await Promise.all(slow.started)
      const consume = vi.spyOn(database, 'consumeRateLimit')
      const third = await rawUpload(token, bytesOf(20, 3))
      expect(third.status).toBe(429)
      expect((await third.json()).error).toBe('RateLimitExceeded')
      expect(
        consume.mock.calls.filter(([params]) =>
          params.key.includes('pds-upload')
        )
      ).toEqual([])
      slow.release()
      expect((await Promise.all(pending)).map((res) => res.status)).toEqual([
        200, 200
      ])
      // The budget comes back once they finish.
      expect((await rawUpload(token, bytesOf(20, 4))).status).toBe(200)
    })

    it('refuses a replayed service token before it reserves bytes or spends the upload limits', async () => {
      const account = await signIn('rr-replay-free')
      const token = await uploadToken(account)
      expect((await upload(token, bytesOf(10, 1))).status).toBe(200)
      // Two uploads hold 2048 of the 3000-byte budget, so a replay that
      // reserved its 1024 would be refused for the budget instead.
      const slow = slowBodies()
      const pending = [2, 3].map((seed) =>
        rawUpload(account.token, slow.body(seed))
      )
      await Promise.all(slow.started)
      const consume = vi.spyOn(database, 'consumeRateLimit')
      const replay = await rawUpload(token, bytesOf(10, 4))
      expect(replay.status).toBe(401)
      expect((await replay.json()).error).toBe('InvalidToken')
      expect(
        consume.mock.calls.filter(([params]) =>
          /pds-upload-(hour|day)/.test(params.key)
        )
      ).toEqual([])
      slow.release()
      await Promise.all(pending)
    })

    it('accepts one of two parallel uploads with the same fresh token', async () => {
      const account = await hosted('rr-jti-race')
      const token = await uploadToken(account)
      const answers = await Promise.all([
        upload(token, bytesOf(10, 1)),
        upload(token, bytesOf(10, 2))
      ])
      expect(answers.map((res) => res.status).sort()).toEqual([200, 401])
    })

    it('leaves no in-flight entry behind for an empty upload', async () => {
      const { token } = await signIn('rr-empty-upload')
      const res = await rawUpload(token, new Uint8Array(0), {
        'content-length': '0'
      })
      expect(res.status).toBe(200)
      expect(countPdsUploadsInFlightForTests()).toBe(0)
    })

    it('counts an empty Content-Length as the largest blob', async () => {
      const { token } = await signIn('rr-empty-length')
      const slow = slowBodies()
      const pending = [1, 2].map((seed) =>
        rawUpload(token, slow.body(seed), { 'content-length': ' ' })
      )
      await Promise.all(slow.started)
      const third = await rawUpload(token, slow.body(3), {
        'content-length': ''
      })
      expect(third.status).toBe(429)
      slow.release()
      await Promise.all(pending)
    })

    it('reads no more than the declared Content-Length', async () => {
      const { token } = await signIn('rr-declared-cap')
      const res = await rawUpload(
        token,
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytesOf(20, 1))
            controller.close()
          }
        }),
        { 'content-length': '10' }
      )
      expect(res.status).toBe(413)
    })

    it('answers 400, not 500, for a deeply nested $type', async () => {
      const { did, token } = await signIn('rr-deep-type')
      // Deep enough to overflow String() even in a worker thread's stack;
      // written by hand because JSON.stringify would overflow first.
      const depth = 200_000
      const body = `{"repo":"${did}","collection":"${POST}","record":{"$type":${'['.repeat(depth)}${']'.repeat(depth)},"text":"x","createdAt":"2026-11-28T00:00:00.000Z"}}`
      const res = await handleCreateRecord({
        req: new NextRequest(
          `https://${PDS_HOSTNAME}/xrpc/com.atproto.repo.createRecord`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${token}`
            },
            body
          }
        ),
        pdsDomain: pdsDomain(),
        nsid: 'com.atproto.repo.createRecord',
        isHead: false
      })
      expect(res.status).toBe(400)
      expect((await res.json()).error).toBe('InvalidRequest')
    })

    it('keeps a service token usable after a refusal before the body is read', async () => {
      const account = await hosted('rr-jti-retry')
      const token = await uploadToken(account)
      const refused = await upload(token, bytesOf(20, 1), {})
      expect(refused.status).toBe(400)
      const accepted = await upload(token, bytesOf(20, 1))
      expect(accepted.status).toBe(200)
      expect((await upload(token, bytesOf(20, 2))).body.error).toBe(
        'InvalidToken'
      )
    })

    it('runs a service token’s free checks before spending the client limiter', async () => {
      const account = await hosted('rr-free-first')
      const consume = database.consumeRateLimit.bind(database)
      vi.spyOn(database, 'consumeRateLimit').mockImplementation(
        async (params) =>
          params.key.includes('pds-service-auth')
            ? {
                allowed: false,
                retryAfterSeconds: 60,
                limit: 0,
                remaining: 0,
                resetAt: 0,
                durationSeconds: 0
              }
            : consume(params)
      )
      const wrongAud = await createServiceAuthToken({
        keypair: account.keypair,
        iss: account.did,
        aud: 'did:web:elsewhere.example',
        lxm: UPLOAD
      })
      const res = await upload(wrongAud, bytesOf(10, 1))
      expect(res.status).toBe(401)
      expect(res.body.error).toBe('InvalidToken')
    })

    it('says the same for an unknown issuer and a bad signature', async () => {
      const account = await hosted('rr-same-message')
      const stranger = await Secp256k1Keypair.create()
      const unknownIssuer = await createServiceAuthToken({
        keypair: stranger,
        iss: 'did:plc:nobodyhostedhere00000000',
        aud: pdsDomain().did,
        lxm: UPLOAD
      })
      const badSignature = await createServiceAuthToken({
        keypair: stranger,
        iss: account.did,
        aud: pdsDomain().did,
        lxm: UPLOAD
      })
      const answers = [
        await upload(unknownIssuer, bytesOf(10, 1)),
        await upload(badSignature, bytesOf(10, 1))
      ]
      expect(answers.map((res) => [res.status, res.body])).toEqual([
        [401, { error: 'InvalidToken', message: 'Invalid service token' }],
        [401, { error: 'InvalidToken', message: 'Invalid service token' }]
      ])
    })

    it('answers 400, not 500, for a legacy ref to a non-raw CID, deep nesting and a huge array', async () => {
      const { did, token } = await signIn('rr-prepare-400')
      let deep: unknown = 'bottom'
      for (let i = 0; i < 5000; i++) deep = { next: deep }
      const records = [
        {
          image: {
            cid: 'bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm',
            mimeType: 'image/png'
          }
        },
        { deep },
        // Enough to overflow a spread push even in a worker thread, still under
        // the 2 MiB body and 1 MiB record caps.
        { many: Array.from({ length: 600_000 }, () => 0) }
      ]
      for (const fields of records) {
        const res = await createRecord(token, {
          repo: did,
          collection: 'com.example.shape',
          record: { $type: 'com.example.shape', ...fields }
        })
        expect([Object.keys(fields)[0], res.status]).toEqual([
          Object.keys(fields)[0],
          400
        ])
        expect(res.body.error).toBe('InvalidRequest')
      }
    })

    it('restarts a staged blob’s clock when it is uploaded again', async () => {
      const { did, token } = await signIn('rr-restage')
      const bytes = bytesOf(30, 7)
      const first = await upload(token, bytes)
      const cid = first.body.blob.ref.$link
      await testDb.db
        .updateTable('pds_blobs')
        .set({ createdAt: new Date(DAY_AGO()) })
        .where('did', '=', did)
        .where('cid', '=', cid)
        .execute()
      expect((await upload(token, bytes)).status).toBe(200)
      expect(await pruneStagedPdsBlobs(database)).toBe(0)
      expect(await stillStored(did, cid)).toBe(true)
    })

    it('keeps a blob re-uploaded after the sweep listed it', async () => {
      const { did, token } = await signIn('rr-restage-race')
      const staged = await stagedBlob(did, 11, DAY_AGO())
      const list = database.listStalePdsBlobs.bind(database)
      vi.spyOn(database, 'listStalePdsBlobs').mockImplementation(
        async (params) => {
          const rows = await list(params)
          await upload(token, staged.bytes)
          return rows
        }
      )
      await pruneStagedPdsBlobs(database, { maxBatches: 1 })
      expect(await stillStored(did, staged.cid)).toBe(true)
    })

    it('keeps a blob a commit referenced after the sweep listed it, with its file', async () => {
      const { did, token } = await signIn('rr-gc-race')
      const staged = await stagedBlob(did, 12, DAY_AGO())
      const list = database.listStalePdsBlobs.bind(database)
      vi.spyOn(database, 'listStalePdsBlobs').mockImplementation(
        async (params) => {
          const rows = await list(params)
          const res = await createRecord(token, {
            repo: did,
            collection: POST,
            record: post('just in time', imageEmbed(staged.blob))
          })
          expect(res.status).toBe(200)
          return rows
        }
      )
      await pruneStagedPdsBlobs(database, { maxBatches: 1 })
      expect(await stillStored(did, staged.cid)).toBe(true)
      expect(memory.has(staged.storageKey)).toBe(true)
    })

    it('goes on to the next account when one account’s clean-up fails', async () => {
      const failing = await hosted('rr-gc-failing')
      const fine = await hosted('rr-gc-fine')
      const bad = await stagedBlob(failing.did, 13, DAY_AGO() - 1000)
      const good = await stagedBlob(fine.did, 14, DAY_AGO())
      const remove = database.deletePdsBlob.bind(database)
      vi.spyOn(database, 'deletePdsBlob').mockImplementation(async (params) => {
        if (params.did === failing.did) throw new Error('lock lost')
        return remove(params)
      })
      await expect(
        pruneStagedPdsBlobs(database, { maxBatches: 1 })
      ).resolves.toBeGreaterThanOrEqual(1)
      expect(await stillStored(fine.did, good.cid)).toBe(false)
      expect(await stillStored(failing.did, bad.cid)).toBe(true)
    })

    it('leaves an account whose clean-up failed out of the rest of the run', async () => {
      const stuck = await hosted('rr-gc-stuck')
      const other = await hosted('rr-gc-other')
      const tenDaysAgo = Date.now() - 10 * 24 * 60 * 60 * 1000
      const stuckBlobs = [
        await stagedBlob(stuck.did, 31, tenDaysAgo),
        await stagedBlob(stuck.did, 32, tenDaysAgo + 1000)
      ]
      const good = await stagedBlob(other.did, 33, DAY_AGO())
      const remove = database.deletePdsBlob.bind(database)
      vi.spyOn(database, 'deletePdsBlob').mockImplementation(async (params) => {
        if (params.did === stuck.did) throw new Error('lock lost')
        return remove(params)
      })
      await pruneStagedPdsBlobs(database, { batchSize: 2, maxBatches: 3 })
      expect(await stillStored(other.did, good.cid)).toBe(false)
      for (const blob of stuckBlobs) {
        expect(await stillStored(stuck.did, blob.cid)).toBe(true)
      }
    })

    it('lets exactly one of two concurrent uploads past the staged quota', async () => {
      const { token } = await signIn('rr-quota-race')
      const results = await Promise.all([
        upload(token, bytesOf(1010, 21)),
        upload(token, bytesOf(1010, 22))
      ])
      expect(results.map((res) => res.status).sort()).toEqual([200, 400])
      expect(results.find((res) => res.status === 400)?.body.error).toBe(
        'BlobQuotaExceeded'
      )
    })
  })

  describe('native Bluesky copies', () => {
    // The copy this server stored of a post in the repo, and the fediverse
    // post it is the copy of.
    const storeCopy = async (
      actorId: string,
      did: string,
      rkey: string,
      crosspostActorId = actorId
    ) => {
      const uri = `at://${did}/${POST}/${rkey}`
      const owner = (await database.upsertBlueskyActor({
        did,
        handle: `${rkey}.copy.test`
      })) as string
      const copy = (await database.upsertBlueskyPost({
        uri,
        cid: `cid-${rkey}`,
        did,
        rkey,
        actorId: owner,
        text: '<p>copy</p>',
        createdAt: Date.now(),
        attachments: []
      }))!
      const statusId = `${crosspostActorId}/statuses/${rkey}`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: crosspostActorId,
        to: ['https://www.w3.org/ns/activitystreams#Public'],
        cc: [],
        text: 'original'
      })
      await database.claimBlueskyCrosspost({
        statusId,
        actorId: crosspostActorId,
        did
      })
      const attemptId = await database.beginBlueskyCrosspostAttempt({
        statusId
      })
      await database.markBlueskyCrosspostPosted({
        statusId,
        attemptId: attemptId!,
        uri,
        cid: `cid-${rkey}`
      })
      return { uri, copyId: copy.statusId, statusId }
    }

    it('removes the copy and its cross-post row when an app deletes the post', async () => {
      const { actor, did, token } = await signIn('copy-delete')
      const created = await createRecord(token, {
        repo: did,
        collection: POST,
        record: post('from the app')
      })
      const rkey = created.body.uri.split('/').pop()
      const pair = await storeCopy(actor.id, did, rkey)

      expect(
        (await deleteRecord(token, { repo: did, collection: POST, rkey }))
          .status
      ).toBe(200)

      expect(await database.getStatus({ statusId: pair.copyId })).toBeNull()
      expect(await database.isBlueskyRecordTombstoned({ uri: pair.uri })).toBe(
        true
      )
      expect(
        await database.getBlueskyCrosspost({ statusId: pair.statusId })
      ).toBeNull()
      expect(
        await database.getStatus({ statusId: pair.statusId })
      ).not.toBeNull()
    })

    it('does the same through applyWrites, and keeps another profile’s cross-post row', async () => {
      const { actor, did, token } = await signIn('copy-apply')
      await hosted('copy-apply-other')
      const otherId = (await database.getActorFromUsername({
        username: 'copy-apply-other',
        domain: TEST_DOMAIN
      }))!.id
      const created = await applyWrites(token, {
        repo: did,
        writes: [
          {
            $type: 'com.atproto.repo.applyWrites#create',
            collection: POST,
            rkey: '3kcopyapplyaa',
            value: post('a')
          },
          {
            $type: 'com.atproto.repo.applyWrites#create',
            collection: POST,
            rkey: '3kcopyapplyba',
            value: post('b')
          }
        ]
      })
      expect(created.status).toBe(200)
      const own = await storeCopy(actor.id, did, '3kcopyapplyaa')
      const foreign = await storeCopy(actor.id, did, '3kcopyapplyba', otherId)

      const deleted = await applyWrites(token, {
        repo: did,
        writes: ['3kcopyapplyaa', '3kcopyapplyba'].map((rkey) => ({
          $type: 'com.atproto.repo.applyWrites#delete',
          collection: POST,
          rkey
        }))
      })
      expect(deleted.status).toBe(200)

      for (const pair of [own, foreign]) {
        expect(await database.getStatus({ statusId: pair.copyId })).toBeNull()
        expect(
          await database.isBlueskyRecordTombstoned({ uri: pair.uri })
        ).toBe(true)
      }
      expect(
        await database.getBlueskyCrosspost({ statusId: own.statusId })
      ).toBeNull()
      expect(
        await database.getBlueskyCrosspost({ statusId: foreign.statusId })
      ).not.toBeNull()
    })

    it('leaves the stored replies below a post an app deletes', async () => {
      const { did, token } = await signIn('copy-thread')
      const owner = (await database.upsertBlueskyActor({
        did,
        handle: 'copy-thread.thread.test'
      })) as string
      const stored: string[] = []
      for (const rkey of ['3kthreadaaaaa', '3kthreadbaaaa', '3kthreadcaaaa']) {
        await createRecord(token, {
          repo: did,
          collection: POST,
          rkey,
          record: post(rkey)
        })
        stored.push(
          (await database.upsertBlueskyPost({
            uri: `at://${did}/${POST}/${rkey}`,
            cid: `cid-${rkey}`,
            did,
            rkey,
            actorId: owner,
            text: `<p>${rkey}</p>`,
            createdAt: Date.now(),
            replyToStatusId: stored.at(-1),
            attachments: []
          }))!.statusId
        )
      }

      await deleteRecord(token, {
        repo: did,
        collection: POST,
        rkey: '3kthreadaaaaa'
      })

      expect(await database.getStatus({ statusId: stored[0] })).toBeNull()
      for (const statusId of stored.slice(1)) {
        expect(await database.getStatus({ statusId })).not.toBeNull()
      }
    })

    it('clears the tombstone when an app writes the post again', async () => {
      const { did, token } = await signIn('copy-rewrite')
      const created = `at://${did}/${POST}/3kcopyrewrite`
      const updated = `at://${did}/${POST}/3kcopyupdatea`
      const applied = `at://${did}/${POST}/3kcopyapplied`
      for (const uri of [created, updated, applied]) {
        await database.deleteBlueskyNativeCopy({ uri })
      }

      await createRecord(token, {
        repo: did,
        collection: POST,
        rkey: '3kcopyrewrite',
        record: post('again')
      })
      await putRecord(token, {
        repo: did,
        collection: POST,
        rkey: '3kcopyupdatea',
        record: post('put')
      })
      await applyWrites(token, {
        repo: did,
        writes: [
          {
            $type: 'com.atproto.repo.applyWrites#create',
            collection: POST,
            rkey: '3kcopyapplied',
            value: post('applied')
          }
        ]
      })

      for (const uri of [created, updated, applied]) {
        expect(await database.isBlueskyRecordTombstoned({ uri })).toBe(false)
      }
    })
  })

  describe('backlink dedupe over XRPC', () => {
    const subjectCid =
      'bafyreie5cvv4h45feadgeuwhbcutmh6t2ceseocckahdoe6uat64zmz454'
    const subjectUri =
      'at://did:plc:xrpcsubject1111111111111/app.bsky.feed.post/3kxrpcpost001'

    it('omits commit and keeps validationStatus on a deduped createRecord and all-deduped applyWrites, and skips dedupe on validate: false', async () => {
      const { did, token } = await signIn('dedupe-xrpc')
      const like = {
        $type: 'app.bsky.feed.like',
        subject: { uri: subjectUri, cid: subjectCid },
        createdAt: '2026-12-01T00:00:00.000Z'
      }

      const first = await createRecord(token, {
        repo: did,
        collection: 'app.bsky.feed.like',
        record: like
      })
      expect(first.status).toBe(200)
      expect(first.body.commit).toBeDefined()
      expect(first.body.validationStatus).toBe('valid')

      const dup = await createRecord(token, {
        repo: did,
        collection: 'app.bsky.feed.like',
        record: { ...like, createdAt: '2026-12-01T00:01:00.000Z' }
      })
      expect(dup.status).toBe(200)
      expect(dup.body).toEqual({
        uri: first.body.uri,
        cid: first.body.cid,
        validationStatus: 'valid'
      })
      expect('commit' in dup.body).toBe(false)

      const allDeduped = await applyWrites(token, {
        repo: did,
        writes: [
          {
            $type: 'com.atproto.repo.applyWrites#create',
            collection: 'app.bsky.feed.like',
            value: { ...like, createdAt: '2026-12-01T00:02:00.000Z' }
          }
        ]
      })
      expect(allDeduped.status).toBe(200)
      expect('commit' in allDeduped.body).toBe(false)
      expect(allDeduped.body.results).toEqual([
        {
          $type: 'com.atproto.repo.applyWrites#createResult',
          uri: first.body.uri,
          cid: first.body.cid,
          validationStatus: 'valid'
        }
      ])

      const unvalidated = await createRecord(token, {
        repo: did,
        collection: 'app.bsky.feed.like',
        validate: false,
        record: { ...like, createdAt: '2026-12-01T00:03:00.000Z' }
      })
      expect(unvalidated.status).toBe(200)
      expect(unvalidated.body.uri).not.toBe(first.body.uri)
      expect(unvalidated.body.commit).toBeDefined()
    })
  })
})
