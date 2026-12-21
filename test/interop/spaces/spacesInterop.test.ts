/** @vitest-size large */
// Checks our atproto Spaces methods against the reference PDS
// (`@atproto/pds` in `compose.yml`): the same calls on both sides, ours
// in-process through the XRPC route with an OAuth DPoP session, the
// reference over HTTP with a password session, which it treats as full
// access. Run with `yarn test:interop` (docs/setup.md, "Running the atproto
// Spaces interop suite"); `yarn test` leaves this directory out, and CI never
// runs it.
import { Secp256k1Keypair } from '@atproto/crypto'
import { jsonToLex } from '@atproto/lex-json'
import {
  COMMIT_MAC_PROFILE,
  RECORD_MAC_PROFILE,
  type SpaceCommit,
  encapsulate,
  formatMacRequest,
  verifyCommit,
  verifyRecord,
  verifyRepoStarFull
} from '@atproto/space'
import { readStar } from '@atproto/star'
import { NextRequest } from 'next/server'
import crypto from 'node:crypto'

import { GET as xrpcGet, POST as xrpcPost } from '@/app/xrpc/[[...nsid]]/route'
import { getPdsSessionKeys } from '@/lib/config/blueskyPds'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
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
import { TEST_PASSWORD_HASH } from '@/lib/stub/const'

const holder = vi.hoisted(() => ({ db: null as Database | null }))
vi.mock('@/lib/database', () => ({ getDatabase: () => holder.db }))

const PDS_URL = process.env.PDS_INTEROP_URL ?? ''
const PLC_URL = process.env.PDS_INTEROP_PLC_URL ?? 'http://localhost:2582'

const TYPE = 'com.example.interop.space'
const SKEY = 'interop'
const PERSONAL = { $type: 'com.atproto.personalspace.policy' }
const MEMBER = {
  $type: 'com.atproto.memberspace.policy',
  appAccess: { $type: 'com.atproto.memberspace.policy#allowAllApps' }
}
const NOTE = 'com.example.interop.note'
const AB = 'x.a.b'
const ABC = 'x.a.b.c'
const POLICY_COLLECTION = 'com.atproto.space.policy'
// A collection set that crosses `x.a.b` / `x.a.b.c`, where path byte order
// and collection-then-rkey order differ.
const COLLECTIONS = [NOTE, AB, ABC, POLICY_COLLECTION]
const LINKED_CID = 'bafyreifefhk25rzf2wzcbno5umgo5rw2gooedskscbrqjgn6fvqtvla47y'
const OWNER = 'did:plc:spacesinteropowner2345'
const CLIENT_ID = 'https://app.example/client-metadata.json'

type Answer = {
  status: number
  headers: Headers
  body: Record<string, unknown>
  bytes: Uint8Array
}

type Call = {
  params?: Record<string, string | number | boolean>
  body?: unknown
  headers?: Record<string, string>
}

type Side = {
  name: 'ours' | 'reference'
  did: string
  space: string
  kemKeyDid: () => Promise<`did:key:${string}`>
  xrpc: (method: 'GET' | 'POST', nsid: string, call?: Call) => Promise<Answer>
}

const create = (collection: string, rkey: string, value: object) => ({
  $type: 'com.atproto.space.applyWrites#create',
  collection,
  rkey,
  value
})

// The scenario both sides run, one commit per step. Every record has a fixed
// rkey, so the two repos must end up identical.
const STEPS: {
  label: string
  nsid: string
  body: (space: string, did: string) => object
}[] = [
  {
    label: 'applyWrites: four creates',
    nsid: 'com.atproto.space.applyWrites',
    body: (space, repo) => ({
      space,
      repo,
      writes: [
        create(NOTE, '3jzfcijpj2z2a', {
          $type: NOTE,
          text: 'hello',
          createdAt: '2026-12-21T00:00:00.000Z'
        }),
        // No $type: the host adds the collection's.
        create(NOTE, 'self', { text: 'untyped' }),
        create(AB, 'k1', {
          $type: AB,
          n: 42,
          nested: { list: [1, 'two', null, true], empty: {} }
        }),
        create(ABC, 'k1', {
          $type: ABC,
          bytes: { $bytes: 'AAECAwQ' },
          link: { $link: LINKED_CID }
        })
      ]
    })
  },
  {
    label: 'putRecord: update',
    nsid: 'com.atproto.space.putRecord',
    body: (space, repo) => ({
      space,
      repo,
      collection: NOTE,
      rkey: 'self',
      record: { $type: NOTE, text: 'updated' }
    })
  },
  {
    label: 'putRecord: create',
    nsid: 'com.atproto.space.putRecord',
    body: (space, repo) => ({
      space,
      repo,
      collection: NOTE,
      rkey: 'put-new',
      record: { $type: NOTE, text: 'put' }
    })
  },
  {
    label: 'createRecord with an rkey',
    nsid: 'com.atproto.space.createRecord',
    body: (space, repo) => ({
      space,
      repo,
      collection: AB,
      rkey: 'k2',
      record: { $type: AB, n: -1 }
    })
  },
  {
    label: 'deleteRecord',
    nsid: 'com.atproto.space.deleteRecord',
    body: (space, repo) => ({ space, repo, collection: AB, rkey: 'k1' })
  },
  {
    label: 'deleteRecord of a missing record',
    nsid: 'com.atproto.space.deleteRecord',
    body: (space, repo) => ({ space, repo, collection: AB, rkey: 'absent' })
  },
  {
    label: 'applyWrites: update, delete and create',
    nsid: 'com.atproto.space.applyWrites',
    body: (space, repo) => ({
      space,
      repo,
      writes: [
        {
          $type: 'com.atproto.space.applyWrites#update',
          collection: NOTE,
          rkey: '3jzfcijpj2z2a',
          value: { $type: NOTE, text: 'hello again' }
        },
        {
          $type: 'com.atproto.space.applyWrites#delete',
          collection: ABC,
          rkey: 'k1'
        },
        create(ABC, 'k3', { $type: ABC, s: 'é ✓' })
      ]
    })
  }
]

const TID_PATTERN = /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/

// A side's answers with its own names taken out: the space URI and DID become
// placeholders and each rev becomes its order of first appearance, so the two
// sides compare equal when only those differ.
const normalizer = (side: Side) => {
  const revs = new Map<string, string>()
  const walk = (value: unknown, key?: string): unknown => {
    if (typeof value === 'string') {
      if ((key === 'rev' || key === 'since') && TID_PATTERN.test(value)) {
        if (!revs.has(value)) revs.set(value, `rev#${revs.size}`)
        return revs.get(value)
      }
      return value
        .split(side.space)
        .join('<space>')
        .split(side.did)
        .join('<did>')
    }
    if (Array.isArray(value)) return value.map((item) => walk(item))
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value).map(([name, item]) => [name, walk(item, name)])
      )
    }
    return value
  }
  return (value: unknown) => walk(value)
}

// Pages of a list method, concatenated, with the cursor taken out: the two
// sides' cursors are opaque and differ (a record path here, an AT-URI there).
const pages = async (
  side: Side,
  nsid: string,
  params: Record<string, string | number | boolean>,
  key: string
) => {
  const out: unknown[][] = []
  let cursor: string | undefined
  for (let page = 0; page < 20; page += 1) {
    const answer = await side.xrpc('GET', nsid, {
      params: { ...params, ...(cursor ? { cursor } : {}) }
    })
    expect(answer.status, `${side.name} ${nsid}`).toBe(200)
    out.push(answer.body[key] as unknown[])
    cursor = answer.body.cursor as string | undefined
    if (!cursor) return out
  }
  throw new Error(`${side.name} ${nsid}: still paging after 20 pages`)
}

const answerOf = async (response: Response): Promise<Answer> => {
  const bytes = new Uint8Array(await response.arrayBuffer())
  let body: Record<string, unknown> = {}
  if (response.headers.get('content-type')?.includes('json')) {
    body = JSON.parse(Buffer.from(bytes).toString('utf8'))
  }
  return { status: response.status, headers: response.headers, body, bytes }
}

const errorOf = (answer: Answer) => ({
  status: answer.status,
  error: answer.body.error
})

describe.skipIf(!PDS_URL)('atproto Spaces against the reference PDS', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  const saved = {
    pds: process.env.ACTIVITIES_BLUESKY_PDS,
    keys: process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS
  }
  const sides = {} as Record<'ours' | 'reference', Side>
  // Each side's answer to every scenario step, and the commit after it.
  const steps = {} as Record<
    'ours' | 'reference',
    { answer: Answer; commit: Answer }[]
  >
  // Once: the session keys it sets sign our side's access token.
  const spacesOn = () =>
    setPdsOAuthEnv({ spaces: { enabled: true, allowDids: [OWNER] } })

  const ourSide = async (): Promise<Side> => {
    await database.createServedDomain({
      domain: TEST_DOMAIN,
      status: 'on',
      blueskyHostingPolicy: 'everyone',
      blueskyClientSignIn: true
    })
    await database.createAccount({
      email: `owner@${TEST_DOMAIN}`,
      username: 'owner',
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: 'priv-owner',
      publicKey: 'pub-owner'
    })
    const actor = (await database.getActorFromUsername({
      username: 'owner',
      domain: TEST_DOMAIN
    }))!
    await createPdsRepo(database, {
      did: OWNER,
      actorId: actor.id,
      domain: TEST_DOMAIN,
      handle: `owner.${TEST_PDS_HOSTNAME}`,
      signingKey: await Secp256k1Keypair.create({ exportable: true })
    })
    const { setServedDomainsForTests } =
      await import('@/lib/services/domains/servedDomainSnapshot')
    setServedDomainsForTests([TEST_DOMAIN])

    // A bare `space:<type>` grants no management under
    // @atproto/oauth-scopes, so the session asks for it, and for every
    // collection the scenario writes: as close to the reference's password
    // session as an OAuth grant gets.
    const scope = `atproto space:${TYPE}?authority=${OWNER}${COLLECTIONS.map((c) => `&collection=${c}`).join('')}&manage=create&manage=update&manage=delete`
    const key = await generateDpopKey()
    const id = `interop-${crypto.randomBytes(8).toString('hex')}`
    const expiresAt = Date.now() + 3_600_000
    await database.createPdsOAuthSession({
      id,
      did: OWNER,
      domain: TEST_DOMAIN,
      clientId: CLIENT_ID,
      clientAuth: { method: 'none' },
      scope,
      dpopJkt: key.jkt,
      refreshTokenHash: crypto
        .createHash('sha256')
        .update(`${id}.refresh`)
        .digest('base64url'),
      refreshExpiresAt: expiresAt,
      expiresAt
    })
    const token = signOAuthAccessToken({
      keys: getPdsSessionKeys()!,
      issuer: TEST_ISSUER,
      audience: `did:web:${TEST_PDS_HOSTNAME}`,
      did: OWNER,
      scope,
      clientId: CLIENT_ID,
      sessionId: id,
      jkt: key.jkt
    })

    return {
      name: 'ours',
      did: OWNER,
      space: `at:space/${OWNER}/${TYPE}/${SKEY}`,
      kemKeyDid: async () =>
        (await database.getPdsRepoKemKey({ did: OWNER }))!
          .kemKeyDid as `did:key:${string}`,
      xrpc: async (method, nsid, { params = {}, body, headers = {} } = {}) => {
        const url = new URL(`${TEST_ISSUER}/xrpc/${nsid}`)
        for (const [name, value] of Object.entries(params)) {
          url.searchParams.set(name, String(value))
        }
        const requestHeaders: Record<string, string> = {
          host: TEST_PDS_HOSTNAME,
          authorization: `DPoP ${token}`,
          dpop: await makeDpopProof({
            key,
            method,
            url: `${TEST_ISSUER}/xrpc/${nsid}`,
            nonce: currentDpopNonce(),
            accessToken: token
          }),
          ...headers
        }
        if (body !== undefined) {
          requestHeaders['content-type'] = 'application/json'
        }
        const handler = method === 'POST' ? xrpcPost : xrpcGet
        return answerOf(
          await handler(
            new NextRequest(url, {
              method,
              headers: requestHeaders,
              body: body === undefined ? undefined : JSON.stringify(body)
            }),
            { params: Promise.resolve({ nsid: [nsid] }) }
          )
        )
      }
    }
  }

  const referenceSide = async (): Promise<Side> => {
    const handle = `i${crypto.randomBytes(6).toString('hex')}.test`
    const password = crypto.randomBytes(16).toString('hex')
    const account = await answerOf(
      await fetch(`${PDS_URL}/xrpc/com.atproto.server.createAccount`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          handle,
          email: `${handle}@example.com`,
          password
        })
      })
    )
    expect(account.status, JSON.stringify(account.body)).toBe(200)
    const did = account.body.did as string
    const token = account.body.accessJwt as string
    return {
      name: 'reference',
      did,
      space: `at:space/${did}/${TYPE}/${SKEY}`,
      // As a syncer finds it: the `atproto_kem` key in the account's DID
      // document, from the local PLC directory.
      kemKeyDid: async () => {
        const data = (await (await fetch(`${PLC_URL}/${did}/data`)).json()) as {
          verificationMethods: Record<string, string>
        }
        return data.verificationMethods.atproto_kem as `did:key:${string}`
      },
      xrpc: async (method, nsid, { params = {}, body, headers = {} } = {}) => {
        const url = new URL(`${PDS_URL}/xrpc/${nsid}`)
        for (const [name, value] of Object.entries(params)) {
          url.searchParams.set(name, String(value))
        }
        return answerOf(
          await fetch(url, {
            method,
            headers: {
              authorization: `Bearer ${token}`,
              ...(body === undefined
                ? {}
                : { 'content-type': 'application/json' }),
              ...headers
            },
            body: body === undefined ? undefined : JSON.stringify(body)
          })
        )
      }
    }
  }

  const both = async <T>(run: (side: Side) => Promise<T>) => ({
    ours: await run(sides.ours),
    reference: await run(sides.reference)
  })

  const latestCommit = (side: Side) =>
    side.xrpc('GET', 'com.atproto.space.getLatestCommit', {
      params: { space: side.space, repo: side.did }
    })

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    holder.db = database
    spacesOn()
    sides.ours = await ourSide()
    sides.reference = await referenceSide()

    for (const side of Object.values(sides)) {
      const created = await side.xrpc('POST', 'com.atproto.space.createSpace', {
        body: { spaceType: TYPE, skey: SKEY, policy: PERSONAL }
      })
      expect(created.status, `${side.name} createSpace`).toBe(200)
      expect(created.body).toEqual({ space: side.space })
      steps[side.name] = []
      for (const step of STEPS) {
        const answer = await side.xrpc('POST', step.nsid, {
          body: step.body(side.space, side.did)
        })
        expect(answer.status, `${side.name} ${step.label}`).toBe(200)
        steps[side.name].push({ answer, commit: await latestCommit(side) })
      }
    }
  })

  afterAll(async () => {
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
    await testDb.destroy()
  })

  describe('check 1: the same records give the same repo', () => {
    it('answers every write with the same uri, cid and validation status', () => {
      const ours = normalizer(sides.ours)
      const reference = normalizer(sides.reference)
      // Not a comparison of two empty answers.
      expect(steps.ours[0].answer.body.results).toHaveLength(4)
      STEPS.forEach((step, index) => {
        expect(
          ours(steps.ours[index].answer.body),
          `${step.label}: our answer`
        ).toEqual(reference(steps.reference[index].answer.body))
      })
    })

    it('commits the same set hash and the same rev sequence after every step', () => {
      const ours = normalizer(sides.ours)
      const reference = normalizer(sides.reference)
      const commits = (name: 'ours' | 'reference', normalize = ours) =>
        steps[name].map(({ commit }) => {
          expect(commit.status).toBe(200)
          return normalize(commit.body)
        })
      expect(commits('ours')).toEqual(commits('reference', reference))
    })

    it('lists the same records in the same order, whole and in pages', async () => {
      const listed = await both(async (side) => {
        const normalize = normalizer(side)
        const params = { space: side.space, repo: side.did }
        return normalize({
          all: await pages(
            side,
            'com.atproto.space.listRecords',
            { ...params, limit: 100 },
            'records'
          ),
          paged: await pages(
            side,
            'com.atproto.space.listRecords',
            { ...params, limit: 2 },
            'records'
          ),
          collection: await pages(
            side,
            'com.atproto.space.listRecords',
            { ...params, collection: NOTE, limit: 100 },
            'records'
          ),
          keysOnly: await pages(
            side,
            'com.atproto.space.listRecords',
            { ...params, limit: 100, excludeValues: true },
            'records'
          )
        })
      })
      expect(listed.ours).toEqual(listed.reference)
      // Descending path byte order: `x.a.b/k2` comes before `x.a.b.c/k3`
      // because `/` sorts after `.`, where collection-then-rkey order would
      // put `x.a.b.c` first.
      const all = (listed.ours as { all: { collection: string }[][] }).all
      expect(all.flat().map((record) => record.collection)).toEqual([
        AB,
        ABC,
        NOTE,
        NOTE,
        NOTE
      ])
    })

    it('answers getRecord with the same uri, cid and value', async () => {
      const records = await both(async (side) =>
        normalizer(side)(
          (
            await side.xrpc('GET', 'com.atproto.space.getRecord', {
              params: {
                space: side.space,
                repo: side.did,
                collection: ABC,
                rkey: 'k3'
              }
            })
          ).body
        )
      )
      expect(records.ours).toEqual(records.reference)
    })
  })

  describe('check 2: getRepo', () => {
    it('serves a STAR whose record entries are byte-identical and that verifies against the side’s commit', async () => {
      const archives = await both(async (side) => {
        const commit = jsonToLex(
          (await latestCommit(side)).body.commit as never
        ) as SpaceCommit
        const encapsulation = await encapsulate(await side.kemKeyDid())
        const answer = await side.xrpc('GET', 'com.atproto.space.getRepo', {
          params: { space: side.space, repo: side.did },
          headers: {
            'accept-signature': formatMacRequest(
              COMMIT_MAC_PROFILE,
              encapsulation.keyShare
            )
          }
        })
        expect(answer.status, `${side.name} getRepo`).toBe(200)
        expect(answer.headers.get('content-type')).toContain(
          'application/vnd.dasl.star'
        )
        const verified = await verifyRepoStarFull([answer.bytes], {
          ...encapsulation,
          headers: answer.headers,
          space: side.space as never,
          repo: side.did as never
        })
        // The STAR's metadata is the commit, typed as a repo archive.
        expect(verified.commit).toEqual({
          $type: 'atproto-space-repo',
          ...commit
        })

        const reader = await readStar([answer.bytes])
        const pairs: { key: string; value: string }[] = []
        for await (const pair of reader.pairs) {
          pairs.push({
            key: Buffer.from(pair.key).toString('utf8'),
            value: Buffer.from(pair.value).toString('hex')
          })
        }
        return {
          meta: normalizer(side)(
            JSON.parse(
              JSON.stringify(reader.meta, (_key, value) =>
                value instanceof Uint8Array
                  ? Buffer.from(value).toString('hex')
                  : value
              )
            )
          ),
          records: verified.records.map((record) => [
            record.collection,
            record.rkey,
            record.cid.toString()
          ]),
          pairs
        }
      })
      expect(archives.ours.pairs).toHaveLength(5)
      expect(archives.ours.pairs).toEqual(archives.reference.pairs)
      expect(archives.ours.records).toEqual(archives.reference.records)
      expect(archives.ours.meta).toEqual(archives.reference.meta)
    })
  })

  describe('check 3: listRepoOps', () => {
    it('lists the same ops in the same order, whole, in pages and since a rev', async () => {
      const listed = await both(async (side) => {
        const normalize = normalizer(side)
        const params = { space: side.space, repo: side.did }
        const all = await pages(
          side,
          'com.atproto.space.listRepoOps',
          { ...params, limit: 100 },
          'ops'
        )
        const firstRev = (all[0][0] as { rev: string }).rev
        return normalize({
          all,
          paged: await pages(
            side,
            'com.atproto.space.listRepoOps',
            { ...params, limit: 3 },
            'ops'
          ),
          keysOnly: await pages(
            side,
            'com.atproto.space.listRepoOps',
            { ...params, limit: 100, excludeValues: true },
            'ops'
          ),
          since: await pages(
            side,
            'com.atproto.space.listRepoOps',
            { ...params, since: firstRev, limit: 100 },
            'ops'
          ),
          commit: (
            await side.xrpc('GET', 'com.atproto.space.listRepoOps', {
              params: { ...params, limit: 1 }
            })
          ).body.commit
        })
      })
      expect(listed.ours).toEqual(listed.reference)
    })
  })

  describe('check 4: MACs', () => {
    it('verifies a commit MAC and a record MAC from each side’s KEM key', async () => {
      await both(async (side) => {
        const commitMac = await encapsulate(await side.kemKeyDid())
        const latest = await side.xrpc(
          'GET',
          'com.atproto.space.getLatestCommit',
          {
            params: { space: side.space, repo: side.did },
            headers: {
              'accept-signature': formatMacRequest(
                COMMIT_MAC_PROFILE,
                commitMac.keyShare
              )
            }
          }
        )
        expect(latest.status, `${side.name} getLatestCommit`).toBe(200)
        verifyCommit(jsonToLex(latest.body.commit as never) as SpaceCommit, {
          ...commitMac,
          headers: latest.headers,
          space: side.space as never,
          repo: side.did as never
        })

        const recordMac = await encapsulate(await side.kemKeyDid())
        const record = await side.xrpc('GET', 'com.atproto.space.getRecord', {
          params: {
            space: side.space,
            repo: side.did,
            collection: NOTE,
            rkey: 'self'
          },
          headers: {
            'accept-signature': formatMacRequest(
              RECORD_MAC_PROFILE,
              recordMac.keyShare
            )
          }
        })
        expect(record.status, `${side.name} getRecord`).toBe(200)
        await verifyRecord(
          {
            ...(record.body as { uri: string; cid: string }),
            value: jsonToLex(record.body.value as never) as never
          },
          {
            ...recordMac,
            headers: record.headers,
            uri: `${side.space}/${side.did}/${NOTE}/self` as never
          }
        )
      })
    })

    it('refuses a MAC a wrong key share asks for, on both sides', async () => {
      const errors = await both(async (side) => {
        // A key share that is a did:key, but not a P-256 one.
        const wrong = (await Secp256k1Keypair.create()).did()
        return errorOf(
          await side.xrpc('GET', 'com.atproto.space.getLatestCommit', {
            params: { space: side.space, repo: side.did },
            headers: {
              'accept-signature': formatMacRequest(
                COMMIT_MAC_PROFILE,
                wrong as never
              )
            }
          })
        )
      })
      expect(errors.ours).toEqual(errors.reference)
      expect(errors.ours).toEqual({ status: 400, error: 'InvalidSpaceMac' })
    })
  })

  describe('check 5: error names', () => {
    const unknownSpace = (side: Side) => `at:space/${side.did}/${TYPE}/absent`

    it.each([
      {
        description: 'duplicate create',
        method: 'POST' as const,
        nsid: 'com.atproto.space.createRecord',
        input: (side: Side) => ({
          body: {
            space: side.space,
            repo: side.did,
            collection: NOTE,
            rkey: 'self',
            record: { $type: NOTE, text: 'again' }
          }
        }),
        expected: { status: 400, error: 'RecordAlreadyExists' }
      },
      {
        description: 'duplicate create in applyWrites',
        method: 'POST' as const,
        nsid: 'com.atproto.space.applyWrites',
        input: (side: Side) => ({
          body: {
            space: side.space,
            repo: side.did,
            writes: [create(NOTE, 'self', { $type: NOTE, text: 'again' })]
          }
        }),
        expected: { status: 400, error: 'RecordAlreadyExists' }
      },
      {
        description: 'update of a missing record',
        method: 'POST' as const,
        nsid: 'com.atproto.space.applyWrites',
        input: (side: Side) => ({
          body: {
            space: side.space,
            repo: side.did,
            writes: [
              {
                $type: 'com.atproto.space.applyWrites#update',
                collection: NOTE,
                rkey: 'absent',
                value: { $type: NOTE, text: 'x' }
              }
            ]
          }
        }),
        expected: { status: 400, error: 'RecordNotFound' }
      },
      {
        description: 'getRecord of a missing record',
        method: 'GET' as const,
        nsid: 'com.atproto.space.getRecord',
        input: (side: Side) => ({
          params: {
            space: side.space,
            repo: side.did,
            collection: NOTE,
            rkey: 'absent'
          }
        }),
        expected: { status: 400, error: 'RecordNotFound' }
      },
      {
        description: 'duplicate space',
        method: 'POST' as const,
        nsid: 'com.atproto.space.createSpace',
        input: () => ({
          body: { spaceType: TYPE, skey: SKEY, policy: PERSONAL }
        }),
        expected: { status: 400, error: 'SpaceAlreadyExists' }
      },
      {
        description: 'a space.policy record write',
        method: 'POST' as const,
        nsid: 'com.atproto.space.createRecord',
        input: (side: Side) => ({
          body: {
            space: side.space,
            repo: side.did,
            collection: POLICY_COLLECTION,
            rkey: 'self',
            record: { ...PERSONAL }
          }
        }),
        expected: { status: 400, error: 'InvalidRequest' }
      },
      {
        description: 'a write to an unknown space',
        method: 'POST' as const,
        nsid: 'com.atproto.space.createRecord',
        input: (side: Side) => ({
          body: {
            space: unknownSpace(side),
            repo: side.did,
            collection: NOTE,
            rkey: 'x',
            record: { $type: NOTE, text: 'x' }
          }
        }),
        expected: { status: 400, error: 'SpaceNotFound' }
      },
      {
        description: 'getSpace of an unknown space',
        method: 'GET' as const,
        nsid: 'com.atproto.space.getSpace',
        input: (side: Side) => ({ params: { space: unknownSpace(side) } }),
        expected: { status: 400, error: 'SpaceNotFound' }
      },
      {
        description: 'commit of an unknown space',
        method: 'GET' as const,
        nsid: 'com.atproto.space.getLatestCommit',
        input: (side: Side) => ({
          params: { space: unknownSpace(side), repo: side.did }
        }),
        expected: { status: 400, error: 'RepoNotFound' }
      },
      {
        description: 'another repo',
        method: 'GET' as const,
        nsid: 'com.atproto.space.listRecords',
        input: (side: Side) => ({
          params: {
            space: side.space,
            repo: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
          }
        }),
        expected: { status: 400, error: 'RepoNotFound' }
      },
      {
        description: 'a malformed space',
        method: 'GET' as const,
        nsid: 'com.atproto.space.listRecords',
        input: (side: Side) => ({
          params: { space: 'not-a-space', repo: side.did }
        }),
        expected: { status: 400, error: 'InvalidRequest' }
      }
    ])('$description', async ({ method, nsid, input, expected }) => {
      const errors = await both(async (side) =>
        errorOf(await side.xrpc(method, nsid, input(side)))
      )
      expect(errors.reference, 'the reference').toEqual(expected)
      expect(errors.ours, 'ours').toEqual(expected)
    })

    it('refuses a memberspace policy here, which the reference creates', async () => {
      const errors = await both(async (side) =>
        errorOf(
          await side.xrpc('POST', 'com.atproto.space.createSpace', {
            body: { spaceType: TYPE, skey: 'members', policy: MEMBER }
          })
        )
      )
      expect(errors.reference).toEqual({ status: 200, error: undefined })
      expect(errors.ours).toEqual({ status: 400, error: 'UnsupportedPolicy' })
    })
  })
})
