import { Secp256k1Keypair } from '@atproto/crypto'
import { NextRequest } from 'next/server'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { GET as atprotoDid } from '@/app/api/well-known/atproto-did/route'
import { GET as didJson } from '@/app/api/well-known/did.json/route'
import { getConfig } from '@/lib/config'
import { getPdsConfig } from '@/lib/config/blueskyPds'
import { MediaStorageType } from '@/lib/config/mediaStorage'
import { getDatabase } from '@/lib/database'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import {
  refreshServedDomains,
  resetServedDomainsForTests
} from '@/lib/services/domains/servedDomainSnapshot'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { safeRemoteFetch } from '@/lib/utils/safeRemoteFetch'

import { FilePdsBlobObjectStore } from './blobStorage'
import { uploadPdsBlob } from './blobs'
import { getPdsXrpcDispatchEntry } from './dispatch'
import type { PdsEventSource } from './firehose/source'
import { createPdsFirehoseSubscriber } from './firehose/subscriber'
import { checkPdsSyncRateLimit } from './rateLimit'
import { createPdsRecord, createPdsRepo } from './repo'

vi.mock('@/lib/database', () => ({ getDatabase: vi.fn() }))
vi.mock('@/lib/utils/safeRemoteFetch', () => ({ safeRemoteFetch: vi.fn() }))

// The role docs/setup.md tells operators to give `node pds-server.js`: every
// table the public reads and the firehose touch must be granted there, and
// the only table they may write is "rateLimit".

const PDS_HOSTNAME = `pds.${TEST_DOMAIN}`
const DID = 'did:plc:grantsgrantsgrantsgrants'
const HANDLE = `grants.${PDS_HOSTNAME}`

const readGuideGrants = async () => {
  const guide = await fs.readFile(
    path.join(process.cwd(), 'docs/setup.md'),
    'utf8'
  )
  // Each table's privileges, every one parsed on its own.
  const byTable = new Map<string, Set<string>>()
  for (const [, privileges, tables] of guide.matchAll(
    /^GRANT ([A-Z, ]+) ON (?!SCHEMA)(.+) TO \w+;$/gm
  )) {
    const names = tables.split(',').map((name) => name.trim().replace(/"/g, ''))
    for (const name of names) {
      const granted = byTable.get(name) ?? new Set<string>()
      for (const privilege of privileges.split(',')) {
        granted.add(privilege.trim())
      }
      byTable.set(name, granted)
    }
  }
  const tablesWith = (...privileges: string[]) =>
    new Set(
      [...byTable]
        .filter(([, granted]) => privileges.some((p) => granted.has(p)))
        .map(([name]) => name)
    )
  return {
    byTable,
    select: tablesWith('SELECT'),
    write: tablesWith('INSERT', 'UPDATE', 'DELETE')
  }
}

const identifier = '"?([A-Za-z_]\\w*)"?'
const READ = new RegExp(`\\b(?:from|join)\\s+${identifier}`, 'gi')
const WRITE = [
  new RegExp(
    `\\b(?:insert(?:\\s+or\\s+\\w+)?\\s+into|replace\\s+into|delete\\s+from)\\s+${identifier}`,
    'gi'
  ),
  // Not `on conflict ... do update set`.
  new RegExp(`(?<!\\bdo\\s)\\bupdate\\s+${identifier}\\s+set\\b`, 'gi')
]
const CTE = new RegExp(`(?:\\bwith|,)\\s+${identifier}\\s+as\\s+\\(`, 'gi')

const tablesIn = (statements: { sql: string }[]) => {
  const read = new Set<string>()
  const written = new Set<string>()
  for (const { sql } of statements) {
    const ctes = new Set([...sql.matchAll(CTE)].map((match) => match[1]))
    for (const [, table] of sql.matchAll(READ)) {
      if (!ctes.has(table)) read.add(table)
    }
    for (const pattern of WRITE) {
      for (const [, table] of sql.matchAll(pattern)) written.add(table)
    }
  }
  return { read, written }
}

class IdleEventSource implements PdsEventSource {
  subscribe(): () => void {
    return () => {}
  }
  async close(): Promise<void> {}
}

describe('the PDS process database role in docs/setup.md', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  const originalPdsEnv = process.env.ACTIVITIES_BLUESKY_PDS
  let tempDir: string
  let blobCid: string
  let rkey: string

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    await database.createServedDomain({ domain: TEST_DOMAIN, status: 'on' })
    process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
      [TEST_DOMAIN]: {
        enabled: true,
        hostname: PDS_HOSTNAME,
        allowEmails: [],
        allowActors: [`grants@${TEST_DOMAIN}`, `grantsbare@${TEST_DOMAIN}`]
      }
    })
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pds-grants-test-'))
    vi.mocked(getDatabase).mockReturnValue(database)
    vi.mocked(getConfig).mockReturnValue({
      ...getConfig(),
      mediaStorage: { type: MediaStorageType.LocalFile, path: tempDir }
    } as ReturnType<typeof getConfig>)

    await database.createAccount({
      email: `grants@${TEST_DOMAIN}`,
      username: 'grants',
      domain: TEST_DOMAIN,
      passwordHash: TEST_PASSWORD_HASH,
      privateKey: 'priv-grants',
      publicKey: 'pub-grants'
    })
    // A bare served-domain handle its holder may not keep (not an admin), so
    // resolveHandle runs the holder check and refuses it.
    await database.createAccount({
      email: `grantsbare@${TEST_DOMAIN}`,
      username: 'grantsbare',
      domain: TEST_DOMAIN,
      passwordHash: TEST_PASSWORD_HASH,
      privateKey: 'priv-grantsbare',
      publicKey: 'pub-grantsbare'
    })
    await createPdsRepo(database, {
      did: 'did:plc:grantsbaregrantsbaregran',
      actorId: `https://${TEST_DOMAIN}/users/grantsbare`,
      domain: TEST_DOMAIN,
      handle: TEST_DOMAIN,
      signingKey: await Secp256k1Keypair.create({ exportable: true })
    })
    vi.mocked(safeRemoteFetch).mockResolvedValue({
      body: JSON.stringify({ did: 'did:plc:fromappview' }),
      bodyTruncated: false,
      headers: { 'content-type': 'application/json' },
      statusCode: 200,
      url: ''
    })
    await createPdsRepo(database, {
      did: DID,
      actorId: `https://${TEST_DOMAIN}/users/grants`,
      domain: TEST_DOMAIN,
      handle: HANDLE,
      signingKey: await Secp256k1Keypair.create({ exportable: true })
    })
    const upload = await uploadPdsBlob(
      database,
      {
        did: DID,
        bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        mimeType: 'image/png'
      },
      {
        store: new FilePdsBlobObjectStore({
          type: MediaStorageType.LocalFile,
          path: tempDir
        })
      }
    )
    blobCid = upload.cid
    rkey = '3kgrants00001'
    await createPdsRecord(database, {
      did: DID,
      collection: 'app.bsky.feed.post',
      rkey,
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Grants',
        createdAt: '2026-12-01T00:00:00.000Z',
        embed: {
          $type: 'app.bsky.embed.images',
          images: [{ alt: 'png', image: upload.blob }]
        }
      }
    })
  })

  afterAll(async () => {
    resetServedDomainsForTests()
    if (originalPdsEnv === undefined) {
      delete process.env.ACTIVITIES_BLUESKY_PDS
    } else {
      process.env.ACTIVITIES_BLUESKY_PDS = originalPdsEnv
    }
    await fs.rm(tempDir, { recursive: true, force: true })
    await database.destroy()
  })

  const read = async (
    nsid: string,
    query: Record<string, string> = {},
    status = 200
  ) => {
    const entry = getPdsXrpcDispatchEntry('GET', nsid)
    expect(entry?.category).toBe('public-read')
    const req = new NextRequest(
      `https://${PDS_HOSTNAME}/xrpc/${nsid}?${new URLSearchParams(query)}`,
      { headers: { host: PDS_HOSTNAME } }
    )
    const res = await entry!.handler!({
      req,
      pdsDomain: getPdsConfig()![TEST_DOMAIN],
      nsid,
      isHead: false
    })
    expect(res.status, nsid).toBe(status)
    await res.arrayBuffer()
  }

  it('grants every table the public reads and the firehose read, and they write only "rateLimit"', async () => {
    const grants = await readGuideGrants()
    expect([...grants.write]).toEqual(['rateLimit'])
    // The limiter reads, inserts, updates and prunes its rows.
    expect([...(grants.byTable.get('rateLimit') ?? [])].sort()).toEqual([
      'DELETE',
      'INSERT',
      'SELECT',
      'UPDATE'
    ])

    const record = { repo: DID, collection: 'app.bsky.feed.post', rkey }
    const statements = await testDb.captureQueries(async () => {
      await refreshServedDomains(database)

      await read('com.atproto.server.describeServer')
      await read('com.atproto.repo.describeRepo', { repo: DID })
      await read('com.atproto.repo.getRecord', record)
      await read('com.atproto.repo.listRecords', {
        repo: HANDLE,
        collection: 'app.bsky.feed.post'
      })
      await read('com.atproto.sync.getLatestCommit', { did: DID })
      await read('com.atproto.sync.getRepoStatus', { did: DID })
      await read('com.atproto.sync.getRepo', { did: DID })
      await read('com.atproto.sync.getBlob', { did: DID, cid: blobCid })
      await read('com.atproto.sync.listBlobs', { did: DID })
      await read('com.atproto.sync.listRepos')
      await read('com.atproto.sync.getRecord', {
        did: DID,
        collection: record.collection,
        rkey
      })
      await read('com.atproto.identity.resolveHandle', { handle: HANDLE })
      // Its refusal (an unheld name below the PDS hostname) and its AppView
      // lookups (a bare served domain its holder may not keep, and an
      // outside handle).
      await read(
        'com.atproto.identity.resolveHandle',
        { handle: `nobody.${PDS_HOSTNAME}` },
        400
      )
      for (const handle of [TEST_DOMAIN, 'alice.bsky.social']) {
        await read('com.atproto.identity.resolveHandle', { handle })
      }
      expect(safeRemoteFetch).toHaveBeenCalledTimes(2)

      for (const [route, host] of [
        [didJson, PDS_HOSTNAME],
        [atprotoDid, HANDLE]
      ] as const) {
        const res = await route(
          new NextRequest(`https://${host}/.well-known/x`, {
            headers: { host }
          }),
          { params: Promise.resolve({}) }
        )
        expect(res.status, host).toBe(200)
      }
      // The PDS hostname itself is no handle: 404, reading no linked claim.
      const own = await atprotoDid(
        new NextRequest(`https://${PDS_HOSTNAME}/.well-known/atproto-did`, {
          headers: { host: PDS_HOSTNAME }
        }),
        { params: Promise.resolve({}) }
      )
      expect(own.status).toBe(404)

      // The firehose: the upgrade's limit, then the backfill from cursor 0.
      const limit = await checkPdsSyncRateLimit(
        database,
        new Request(`https://${PDS_HOSTNAME}/`),
        'sync'
      )
      expect(limit.allowed).toBe(true)
      const frames: Uint8Array[] = []
      const subscriber = createPdsFirehoseSubscriber({
        database,
        domain: TEST_DOMAIN,
        cursor: 0,
        source: new IdleEventSource(),
        transport: {
          send: (frame) => frames.push(frame),
          bufferedAmount: () => 0,
          close: () => {}
        }
      })
      await subscriber.start()
      subscriber.stop()
      expect(frames.length).toBeGreaterThan(0)
    })

    const { read: tablesRead, written } = tablesIn(statements)
    expect([...written]).toEqual(['rateLimit'])
    expect(tablesRead).not.toContain('bluesky_accounts')
    expect(
      [...tablesRead].filter((table) => !grants.select.has(table))
    ).toEqual([])

    // Permissioned spaces are private: the role needs, and is granted, nothing
    // on any of their tables.
    const spaceTables = (await testDb.db.introspection.getTables())
      .map((table) => table.name)
      .filter((name) => /^pds_space(?:s$|_)/.test(name))
    expect(spaceTables).toEqual(
      expect.arrayContaining([
        'pds_spaces',
        'pds_space_members',
        'pds_space_writers',
        'pds_space_notify_registrations',
        'pds_space_revoked_credentials'
      ])
    )
    for (const table of spaceTables) {
      expect(tablesRead).not.toContain(table)
      expect(grants.byTable.has(table), table).toBe(false)
    }
  })
})
