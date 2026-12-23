/** @vitest-size large */
// Checks our atproto Spaces methods against the reference PDS
// (`@atproto/pds` in `compose.yml`): the same calls on both sides, ours
// in-process through the XRPC route with an OAuth DPoP session, the
// reference over HTTP with a password session, which it treats as full
// access; then both with a space credential and as a space's authority; then
// each writing to a space of the other and telling it so, with ours served to
// the reference's container by `ourServer.ts`. Run with `yarn test:interop`
// (docs/setup.md, "Running the atproto Spaces interop suite"); `yarn test`
// leaves this directory out, and CI never runs it.
import { TID } from '@atproto/common'
import { P256Keypair, Secp256k1Keypair } from '@atproto/crypto'
import { jsonToLex } from '@atproto/lex-json'
import {
  COMMIT_MAC_PROFILE,
  RECORD_MAC_PROFILE,
  type SpaceCommit,
  createDelegationToken,
  createSpaceCredential,
  createSpaceSigHeaders,
  encapsulate,
  formatMacRequest,
  spaceHostAud,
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
import {
  type PlcSignedOperation,
  cidForOperation,
  createGenesisOperation,
  createUpdateOperation
} from '@/lib/services/pds/plc'
import { createPdsRepo } from '@/lib/services/pds/repo'
import { createServiceAuthToken } from '@/lib/services/pds/serviceAuth'
import {
  publishPdsKemKey,
  reviewPdsKemPublish
} from '@/lib/services/pds/spaces/kemPublish'
import { TEST_PASSWORD_HASH } from '@/lib/stub/const'
import type { Actor } from '@/lib/types/domain/actor'

import {
  type AppReply,
  runInReferenceContainer,
  startManagingApp,
  startOurServer,
  startSyncer
} from './ourServer'

const holder = vi.hoisted(() => ({
  db: null as Database | null,
  // The notices our side sent the reference, with its answers.
  sent: [] as { url: string; status: number; body: string }[],
  // Where this process reaches the stand-in sync service.
  syncer: '',
  // The stand-in managing app: its address in its DID document, which the
  // reference calls, and where this process reaches it.
  manager: { origin: '', localOrigin: '' }
}))
vi.mock('@/lib/database', () => ({ getDatabase: () => holder.db }))
// Our side's outbound calls are https to public hosts only. Here the PLC
// directory's are answered by the stack's own, whose documents name the
// reference PDS at a public address that stands for it, calls to that address
// go to the reference, those to another to the sync service and those to a
// third, for the one its DID document gives, to the managing app, and nothing
// else is answered.
vi.mock('@/lib/utils/safeRemoteFetch', async (importOriginal) => {
  const REFERENCE_ORIGIN = 'https://pds.reference.example'
  const SYNCER_ORIGIN = 'https://sync.interop.example'
  const MANAGER_ORIGIN = 'https://manager.interop.example'
  const safeRemoteFetch = async ({
    url,
    method,
    headers,
    body: requestBody
  }: {
    url: string
    method?: string
    headers?: Record<string, string>
    body?: string
  }) => {
    const { origin, pathname, search } = new URL(url)
    let response: Response
    let body: string
    if (origin === 'https://plc.directory') {
      response = await fetch(
        `${process.env.PDS_INTEROP_PLC_URL ?? 'http://localhost:2582'}${pathname}`,
        { method, headers, body: requestBody }
      )
      // `PDS_HOSTNAME` and `PDS_PORT` in compose.yml.
      body = (await response.text())
        .split('http://localhost:2583')
        .join(REFERENCE_ORIGIN)
      if (holder.manager.origin) {
        body = body.split(holder.manager.origin).join(MANAGER_ORIGIN)
      }
    } else if (origin === REFERENCE_ORIGIN) {
      response = await fetch(`${process.env.PDS_INTEROP_URL}${pathname}`, {
        method,
        headers,
        body: requestBody
      })
      body = await response.text()
      holder.sent.push({ url, status: response.status, body })
    } else if (origin === SYNCER_ORIGIN) {
      response = await fetch(`${holder.syncer}${pathname}`, {
        method,
        headers,
        body: requestBody
      })
      body = await response.text()
    } else if (origin === MANAGER_ORIGIN) {
      response = await fetch(
        `${holder.manager.localOrigin}${pathname}${search}`,
        { method, headers }
      )
      body = await response.text()
    } else {
      throw new Error(`No ${origin} here`)
    }
    return {
      body,
      bodyTruncated: false,
      headers: Object.fromEntries(
        [...response.headers].filter(([name]) => name === 'content-type')
      ),
      statusCode: response.status,
      url
    }
  }
  return {
    ...(await importOriginal<typeof import('@/lib/utils/safeRemoteFetch')>()),
    safeRemoteFetch,
    createSafeRemoteFetch: () => safeRemoteFetch
  }
})

const PDS_URL = process.env.PDS_INTEROP_URL ?? ''
const PLC_URL = process.env.PDS_INTEROP_PLC_URL ?? 'http://localhost:2582'

const TYPE = 'com.example.interop.space'
const SKEY = 'interop'
const PERSONAL = { $type: 'com.atproto.personalspace.policy' }
const MEMBER = { $type: 'com.atproto.memberspace.policy' }
const MANAGED = 'com.atproto.managedspace.policy'
const NOTE = 'com.example.interop.note'
const AB = 'x.a.b'
const ABC = 'x.a.b.c'
const NOTIFY = 'com.atproto.space.notifyCredentialsRevoked'
const REPO_UPDATE = 'com.atproto.space.notifyRepoUpdate'
const SPACE_UPDATE = 'com.atproto.space.notifySpaceUpdate'
const POLICY_COLLECTION = 'com.atproto.space.policy'
// A collection set that crosses `x.a.b` / `x.a.b.c`, where path byte order
// and collection-then-rkey order differ.
const COLLECTIONS = [NOTE, AB, ABC, POLICY_COLLECTION]
const LINKED_CID = 'bafyreifefhk25rzf2wzcbno5umgo5rw2gooedskscbrqjgn6fvqtvla47y'
// Our account's DID, created on the stack's PLC directory (`ourSide`), so the
// reference can look its signing key up.
let OWNER = ''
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
  /** A call as the account, on its session. */
  xrpc: (method: 'GET' | 'POST', nsid: string, call?: Call) => Promise<Answer>
  /** A call with no session: only the headers it is given. */
  send: (method: 'GET' | 'POST', nsid: string, call?: Call) => Promise<Answer>
  /** Service auth the account signs for `aud` and `lxm`. */
  serviceAuth: (aud: string, lxm: string) => Promise<string>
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
    keys: process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS,
    rotationKey: process.env.ACTIVITIES_BLUESKY_PDS_ROTATION_KEY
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

  let ourServer: Awaited<ReturnType<typeof startOurServer>>
  let owner: Actor
  let ownerRotationKey: Secp256k1Keypair
  // Our account's operations once `publishOwnerKey` ran, and what it answered.
  let published: {
    review: Awaited<ReturnType<typeof reviewPdsKemPublish>>
    state: Awaited<ReturnType<typeof publishPdsKemKey>>
    log: { cid: string; nullified: boolean; operation: PlcSignedOperation }[]
  }

  const readPlc = async (did: string, path: string) =>
    (await fetch(`${PLC_URL}/${did}/${path}`)).json()

  // As a syncer finds it: the `atproto_kem` key in the account's DID document.
  const publishedKemKey = async (did: string) =>
    (
      (await readPlc(did, 'data')) as {
        verificationMethods: Record<string, string>
      }
    ).verificationMethods.atproto_kem as `did:key:${string}`

  const submitPlc = async (did: string, signed: PlcSignedOperation) => {
    const response = await fetch(`${PLC_URL}/${did}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(signed)
    })
    expect(response.status, await response.text()).toBe(200)
  }

  // Our account, on the stack's PLC directory as `accounts.ts` puts one on the
  // real one.
  const registerOwner = async (signingKey: Secp256k1Keypair) => {
    ownerRotationKey = await Secp256k1Keypair.create({ exportable: true })
    process.env.ACTIVITIES_BLUESKY_PDS_ROTATION_KEY = Buffer.from(
      await ownerRotationKey.export()
    ).toString('hex')
    const { did, operation } = await createGenesisOperation({
      rotationKeys: [ownerRotationKey.did()],
      signingKeyDid: signingKey.did(),
      handle: `owner.${TEST_PDS_HOSTNAME}`,
      pdsEndpoint: TEST_ISSUER,
      rotationKeypair: ownerRotationKey
    })
    await submitPlc(did, operation)
    return did
  }

  // Publishes our account's KEM key as Settings does. Then moves its endpoint
  // to the address the reference reaches this process by, which the publish
  // would refuse as another server.
  const publishOwnerKey = async () => {
    const review = await reviewPdsKemPublish({ database, actor: owner })
    const state = await publishPdsKemKey({
      database,
      actor: owner,
      reviewedPrev: review.prev
    })
    const log = (await readPlc(OWNER, 'log/audit')) as typeof published.log
    published = { review, state, log }
    const last = log.at(-1)!
    await submitPlc(
      OWNER,
      await createUpdateOperation({
        previous: last.operation,
        previousCid: last.cid,
        changes: {
          services: {
            atproto_pds: {
              ...last.operation.services.atproto_pds,
              endpoint: ourServer.origin
            }
          }
        },
        rotationKeypair: ownerRotationKey
      })
    )
  }

  const ourSide = async (): Promise<Side> => {
    const signingKey = await Secp256k1Keypair.create({ exportable: true })
    OWNER = await registerOwner(signingKey)
    spacesOn()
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
    owner = (await database.getActorFromUsername({
      username: 'owner',
      domain: TEST_DOMAIN
    }))!
    await createPdsRepo(database, {
      did: OWNER,
      actorId: owner.id,
      domain: TEST_DOMAIN,
      handle: `owner.${TEST_PDS_HOSTNAME}`,
      signingKey
    })
    const { setServedDomainsForTests } =
      await import('@/lib/services/domains/servedDomainSnapshot')
    setServedDomainsForTests([TEST_DOMAIN])

    const send: Side['send'] = async (
      method,
      nsid,
      { params = {}, body, headers = {} } = {}
    ) => {
      const url = new URL(`${TEST_ISSUER}/xrpc/${nsid}`)
      for (const [name, value] of Object.entries(params)) {
        url.searchParams.set(name, String(value))
      }
      const handler = method === 'POST' ? xrpcPost : xrpcGet
      return answerOf(
        await handler(
          new NextRequest(url, {
            method,
            headers: {
              host: TEST_PDS_HOSTNAME,
              ...headers,
              ...(body === undefined
                ? {}
                : { 'content-type': 'application/json' })
            },
            body: body === undefined ? undefined : JSON.stringify(body)
          }),
          { params: Promise.resolve({ nsid: [nsid] }) }
        )
      )
    }

    // A bare `space:<type>` grants no management under
    // @atproto/oauth-scopes, so the session asks for it, and for every
    // collection the scenario writes: as close to the reference's password
    // session as an OAuth grant gets.
    const scope = `atproto space:${TYPE}?authority=*${COLLECTIONS.map((c) => `&collection=${c}`).join('')}&manage=create&manage=update&manage=delete`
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
      kemKeyDid: () => publishedKemKey(OWNER),
      send,
      xrpc: async (method, nsid, { headers = {}, ...call } = {}) =>
        send(method, nsid, {
          ...call,
          headers: {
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
        }),
      serviceAuth: (aud, lxm) =>
        createServiceAuthToken({ keypair: signingKey, iss: OWNER, aud, lxm })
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
    const send: Side['send'] = async (
      method,
      nsid,
      { params = {}, body, headers = {} } = {}
    ) => {
      const url = new URL(`${PDS_URL}/xrpc/${nsid}`)
      for (const [name, value] of Object.entries(params)) {
        url.searchParams.set(name, String(value))
      }
      return answerOf(
        await fetch(url, {
          method,
          headers: {
            ...(body === undefined
              ? {}
              : { 'content-type': 'application/json' }),
            ...headers
          },
          body: body === undefined ? undefined : JSON.stringify(body)
        })
      )
    }
    const xrpc: Side['xrpc'] = (method, nsid, { headers = {}, ...call } = {}) =>
      send(method, nsid, {
        ...call,
        headers: { authorization: `Bearer ${token}`, ...headers }
      })
    return {
      name: 'reference',
      did,
      space: `at:space/${did}/${TYPE}/${SKEY}`,
      kemKeyDid: () => publishedKemKey(did),
      send,
      xrpc,
      serviceAuth: async (aud, lxm) => {
        const answer = await xrpc('GET', 'com.atproto.server.getServiceAuth', {
          params: { aud, lxm }
        })
        expect(answer.status, JSON.stringify(answer.body)).toBe(200)
        return answer.body.token as string
      }
    }
  }

  /** Has OWNER write its record to the reference account's personal space. */
  const writeToReferenceSpace = async (space = sides.reference.space) => {
    const written = await sides.ours.xrpc(
      'POST',
      'com.atproto.space.putRecord',
      {
        body: {
          space,
          repo: OWNER,
          collection: NOTE,
          rkey: 'ours',
          record: { $type: NOTE, text: 'in their space' }
        }
      }
    )
    expect(written.status, JSON.stringify(written.body)).toBe(200)
    return space
  }

  const both = async <T>(run: (side: Side) => Promise<T>) => ({
    ours: await run(sides.ours),
    reference: await run(sides.reference)
  })

  // A delegation token of the side's account for `space`.
  const delegate = async (side: Side, space = side.space) => {
    const answer = await side.xrpc(
      'GET',
      'com.atproto.space.getDelegationToken',
      { params: { space } }
    )
    expect(answer.status, JSON.stringify(answer.body)).toBe(200)
    return answer.body.token as string
  }

  const authorize = (side: Side, body: Record<string, unknown>) =>
    side.send('POST', 'com.atproto.space.authorizeSpaceSync', {
      body: { space: side.space, credentialKey: reader.did(), ...body }
    })

  /** A space credential of the side's own `space`, for `keyId`. */
  const mint = async (side: Side, space: string, keyId: string) => {
    const answer = await authorize(side, {
      space,
      credentialKey: keyId,
      delegationToken: await delegate(side, space)
    })
    expect(answer.status, JSON.stringify(answer.body)).toBe(200)
    return answer.body.credential as string
  }

  const newSpace = async (
    side: Side,
    skey: string,
    policy: object = PERSONAL,
    members: object[] = []
  ) => {
    const created = await side.xrpc('POST', 'com.atproto.space.createSpace', {
      body: { spaceType: TYPE, skey, policy }
    })
    expect(created.status, JSON.stringify(created.body)).toBe(200)
    const space = created.body.space as string
    if (members.length > 0) await putMembers(side, space, members)
    return space
  }

  const putMembers = async (side: Side, space: string, members: object[]) => {
    const added = await side.xrpc(
      'POST',
      'com.atproto.memberspace.putMembers',
      { body: { space, members } }
    )
    expect(added.status, JSON.stringify(added.body)).toBe(200)
  }

  const latestCommit = (side: Side) =>
    side.xrpc('GET', 'com.atproto.space.getLatestCommit', {
      params: { space: side.space, repo: side.did }
    })

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    holder.db = database
    ourServer = await startOurServer(TEST_PDS_HOSTNAME)
    sides.ours = await ourSide()
    sides.reference = await referenceSide()

    for (const side of Object.values(sides)) {
      const created = await side.xrpc('POST', 'com.atproto.space.createSpace', {
        body: { spaceType: TYPE, skey: SKEY, policy: PERSONAL }
      })
      expect(created.status, `${side.name} createSpace`).toBe(200)
      expect(created.body).toEqual({ space: side.space })
      if (side.name === 'ours') await publishOwnerKey()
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
    await ourServer?.close()
    const { resetServedDomainsForTests } =
      await import('@/lib/services/domains/servedDomainSnapshot')
    resetServedDomainsForTests()
    for (const [name, value] of [
      ['ACTIVITIES_BLUESKY_PDS', saved.pds],
      ['ACTIVITIES_BLUESKY_PDS_SESSION_KEYS', saved.keys],
      ['ACTIVITIES_BLUESKY_PDS_ROTATION_KEY', saved.rotationKey]
    ] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await testDb.destroy()
  })

  it('published our Spaces key with one operation that changes nothing else', async () => {
    const { review, state, log } = published
    const { kemKeyDid } = (await database.getPdsRepoKemKey({ did: OWNER }))!
    expect(review).toEqual({
      key: kemKeyDid,
      prev: log[0].cid,
      alreadyPublished: false,
      checks: {
        canSign: true,
        hostedHere: true,
        unchanged: true,
        noOtherKey: true
      }
    })
    expect(state.spacesKey).toEqual({ publishedAt: expect.any(Number) })
    expect(log.map(({ nullified }) => nullified)).toEqual([false, false])
    const [genesis, added] = log.map(({ operation }) => operation)
    expect(added).toEqual({
      ...genesis,
      sig: added.sig,
      prev: log[0].cid,
      verificationMethods: {
        ...genesis.verificationMethods,
        atproto_kem: kemKeyDid
      }
    })
    expect(log[1].cid).toBe(await cidForOperation(added))
    expect(await sides.ours.kemKeyDid()).toBe(kemKeyDid)
    // As the DID document names it, for whoever resolves it.
    expect(await readPlc(OWNER, '')).toMatchObject({
      verificationMethod: expect.arrayContaining([
        expect.objectContaining({
          id: `${OWNER}#atproto_kem`,
          publicKeyMultibase: kemKeyDid.slice('did:key:'.length)
        })
      ])
    })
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

    it('takes a managed space only with an app that is a DID and a service id', async () => {
      const answers = await both(async (side) => {
        const out: unknown[] = []
        for (const [skey, managingApp] of [
          ['managed-a', 'did:web:app.example#manager'],
          ['managed-b', 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa#x'],
          ['managed-c', 'did:web:localhost%3A2583#manager'],
          ['managed-d', 'did:web:app.example'],
          ['managed-e', '#manager'],
          ['managed-f', 'did:web:app.example#'],
          ['managed-g', 'did:web:app.example#a#b'],
          ['managed-h', 'did:key:zQ3shX#manager'],
          ['managed-i', 'https://app.example#manager'],
          ['managed-j', undefined]
        ]) {
          out.push(
            errorOf(
              await side.xrpc('POST', 'com.atproto.space.createSpace', {
                body: {
                  spaceType: TYPE,
                  skey,
                  policy: { $type: MANAGED, managingApp }
                }
              })
            )
          )
        }
        return out
      })
      expect(answers.reference).toEqual([
        ...Array(3).fill({ status: 200, error: undefined }),
        ...Array(7).fill({ status: 400, error: 'InvalidRequest' })
      ])
      expect(answers.ours).toEqual(answers.reference)
    })
  })

  // Reads with a space credential, as a sync service makes them: no session,
  // the credential bound to a key of the reader's, and that key's signature.
  type CredentialRead = {
    space?: string
    credential?: string
    audience?: string
    signWith?: P256Keypair
    mac?: boolean
    drop?: string
    params?: Record<string, string | number>
  }
  let reader: P256Keypair
  const PROFILES: Record<
    string,
    typeof COMMIT_MAC_PROFILE | typeof RECORD_MAC_PROFILE | undefined
  > = {
    getRecord: RECORD_MAC_PROFILE,
    getLatestCommit: COMMIT_MAC_PROFILE,
    getRepo: COMMIT_MAC_PROFILE,
    listRepoOps: COMMIT_MAC_PROFILE
  }

  const readAs = async (
    side: Side,
    method: string,
    {
      space = side.space,
      credential,
      audience = side.did,
      signWith = reader,
      mac = true,
      drop,
      params = {}
    }: CredentialRead = {}
  ) => {
    const { headers: signed } = await createSpaceSigHeaders({
      authorization: `Atproto-Space-Credential ${credential ?? (await mint(side, space, reader.did()))}`,
      audience: audience as `did:plc:${string}`,
      keypair: signWith
    })
    const headers: Record<string, string> = { ...signed }
    if (drop) delete headers[drop]
    const profile = mac ? PROFILES[method] : undefined
    const encapsulation = await encapsulate(await side.kemKeyDid())
    if (profile) {
      headers['accept-signature'] = formatMacRequest(
        profile,
        encapsulation.keyShare
      )
    }
    const answer = await side.send('GET', `com.atproto.space.${method}`, {
      params: { space, repo: side.did, ...params },
      headers
    })
    return { answer, encapsulation }
  }

  const RECORD = { collection: ABC, rkey: 'k3' }

  describe('check 6: reads with a space credential', () => {
    beforeAll(async () => {
      reader = await P256Keypair.create()
    })

    it('answers the same as the reference, with MACs that verify', async () => {
      const answers = await both(async (side) => {
        const normalize = normalizer(side)
        const out: Record<string, unknown> = {}
        for (const [method, params] of [
          ['getRecord', RECORD],
          ['listRecords', { limit: 100 }],
          ['getLatestCommit', {}],
          ['listRepoOps', { limit: 100 }],
          ['listBlobs', {}]
        ] as const) {
          const { answer, encapsulation } = await readAs(side, method, {
            params
          })
          expect(
            answer.status,
            `${side.name} ${method} ${JSON.stringify(answer.body)}`
          ).toBe(200)
          out[method] = normalize({ ...answer.body, cursor: undefined })
          const mac = { ...encapsulation, headers: answer.headers }
          if (method === 'getRecord') {
            await verifyRecord(jsonToLex(answer.body as never) as never, {
              ...mac,
              uri: `${side.space}/${side.did}/${ABC}/k3` as never
            })
          } else if (PROFILES[method]) {
            verifyCommit(
              jsonToLex(answer.body.commit as never) as SpaceCommit,
              { ...mac, space: side.space as never, repo: side.did as never }
            )
          }
        }
        const { answer: star, encapsulation } = await readAs(side, 'getRepo')
        const verified = await verifyRepoStarFull([star.bytes], {
          ...encapsulation,
          headers: star.headers,
          space: side.space as never,
          repo: side.did as never
        })
        out.getRepo = verified.records.map(({ cid }) => cid.toString())
        return out
      })
      expect(answers.ours.getRepo).toHaveLength(5)
      expect(answers.ours).toEqual(answers.reference)
    })

    it.each<{
      description: string
      method?: string
      input: (side: Side) => CredentialRead | Promise<CredentialRead>
      expected: { status: number; error: string }
    }>([
      ...['getRecord', 'getLatestCommit', 'getRepo', 'listRepoOps'].map(
        (method) => ({
          description: `${method} without a MAC request`,
          method,
          input: () => ({
            mac: false,
            params: method === 'getRecord' ? RECORD : {}
          }),
          expected: { status: 400, error: 'InvalidSpaceMac' }
        })
      ),
      {
        description: 'a credential for another space',
        input: async (side) => ({
          credential: await mint(side, side.space, reader.did()),
          space: `at:space/${side.did}/${TYPE}/another`
        }),
        expected: { status: 400, error: 'InvalidCredential' }
      },
      {
        description: 'a request signed for another account',
        input: () => ({ audience: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa' }),
        expected: { status: 401, error: 'BadSpaceAudience' }
      },
      {
        description: 'a request signed by another key',
        input: async () => ({ signWith: await P256Keypair.create() }),
        expected: { status: 401, error: 'BadSpaceSignature' }
      },
      {
        description: 'a request with no signature',
        input: () => ({ drop: 'signature' }),
        expected: { status: 401, error: 'BadSpaceSignature' }
      },
      {
        description: 'a request with no audience',
        input: () => ({ drop: 'atproto-space-audience' }),
        expected: { status: 401, error: 'BadSpaceSignature' }
      },
      {
        description: 'a credential another key signed',
        input: async (side) => ({
          credential: await createSpaceCredential({
            iss: side.did as never,
            sub: side.space as never,
            keyId: reader.did() as never,
            keypair: await Secp256k1Keypair.create()
          })
        }),
        expected: { status: 401, error: 'BadJwtSignature' }
      },
      {
        description: 'a credential that is not the authority’s',
        input: async (side) => ({
          credential: await createSpaceCredential({
            iss: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa',
            sub: side.space as never,
            keyId: reader.did() as never,
            keypair: await Secp256k1Keypair.create()
          })
        }),
        expected: { status: 401, error: 'BadJwtIss' }
      },
      {
        description: 'a credential that is no token',
        input: () => ({ credential: 'junk' }),
        expected: { status: 401, error: 'BadJwt' }
      },
      {
        description: 'service auth in place of a credential',
        input: async (side) => ({
          credential: await side.serviceAuth(side.did, NOTIFY)
        }),
        expected: { status: 401, error: 'BadJwtType' }
      }
    ])(
      'refuses $description as the reference does',
      async ({ method = 'listRecords', input, expected }) => {
        const errors = await both(async (side) =>
          errorOf((await readAs(side, method, await input(side))).answer)
        )
        expect(errors.reference, 'the reference').toEqual(expected)
        expect(errors.ours, 'ours').toEqual(expected)
      }
    )

    it('takes a credential the reference issued, for our copy of its space', async () => {
      const space = await writeToReferenceSpace()
      const credential = await mint(sides.reference, space, reader.did())
      const { answer } = await readAs(sides.ours, 'listRecords', {
        space,
        credential
      })
      expect(answer).toMatchObject({
        status: 200,
        body: { records: [{ rkey: 'ours', value: { text: 'in their space' } }] }
      })
    })
  })

  describe('check 7: notifyCredentialsRevoked', () => {
    const jtiOf = (jwt: string) =>
      JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'))
        .jti as string
    const notify = (
      side: Side,
      token: string | null,
      credentials: string[],
      space = side.space
    ) =>
      side.send('POST', NOTIFY, {
        headers: token === null ? {} : { authorization: `Bearer ${token}` },
        body: { space, credentials }
      })

    it('revokes a credential on both sides', async () => {
      const results = await both(async (side) => {
        const credential = await mint(side, side.space, reader.did())
        const before = await readAs(side, 'listRecords', { credential })
        const notice = await notify(
          side,
          await side.serviceAuth(side.did, NOTIFY),
          [jtiOf(credential), jtiOf(credential)]
        )
        const after = await readAs(side, 'listRecords', { credential })
        return {
          before: before.answer.status,
          notice: [notice.status, notice.bytes.length],
          after: errorOf(after.answer)
        }
      })
      expect(results.reference).toEqual({
        before: 200,
        notice: [200, 0],
        after: { status: 401, error: 'CredentialRevoked' }
      })
      expect(results.ours).toEqual(results.reference)
    })

    it('takes the reference’s notice about its own space', async () => {
      const space = await writeToReferenceSpace()
      const credential = await mint(sides.reference, space, reader.did())
      const token = await sides.reference.serviceAuth(OWNER, NOTIFY)
      const read = () =>
        readAs(sides.ours, 'listRecords', { space, credential })
      expect((await read()).answer.status).toBe(200)
      const notice = await notify(sides.ours, token, [jtiOf(credential)], space)
      expect(notice.status, JSON.stringify(notice.body)).toBe(200)
      expect(errorOf((await read()).answer)).toEqual({
        status: 401,
        error: 'CredentialRevoked'
      })
      // Good for one call here (the reference takes it again until it expires).
      expect(
        errorOf(await notify(sides.ours, token, ['another'], space))
      ).toEqual({ status: 401, error: 'JwtReplayed' })
    })

    it.each<{
      description: string
      token: (side: Side) => Promise<string | null>
      space?: string
      credentials?: string[]
      expected: { status: number; error: string }
    }>([
      {
        description: 'a space of another authority',
        token: (side) => side.serviceAuth(side.did, NOTIFY),
        space: `at:space/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/${TYPE}/x`,
        expected: { status: 403, error: 'Forbidden' }
      },
      {
        description: 'an account hosted elsewhere',
        token: (side) =>
          side.serviceAuth('did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', NOTIFY),
        expected: { status: 403, error: 'Forbidden' }
      },
      {
        description: 'a token for another method',
        token: (side) =>
          side.serviceAuth(side.did, 'com.atproto.space.notifyRepoUpdate'),
        expected: { status: 401, error: 'BadJwtLexiconMethod' }
      },
      {
        description: 'no token',
        token: async () => null,
        expected: { status: 401, error: 'MissingJwt' }
      },
      {
        description: 'a token another key signed',
        token: async (side) =>
          createServiceAuthToken({
            keypair: await Secp256k1Keypair.create(),
            iss: side.did,
            aud: side.did,
            lxm: NOTIFY
          }),
        expected: { status: 401, error: 'BadJwtSignature' }
      },
      {
        description: 'over 100 credentials',
        token: (side) => side.serviceAuth(side.did, NOTIFY),
        credentials: Array.from({ length: 101 }, (_, i) => `jti-${i}`),
        expected: { status: 400, error: 'InvalidRequest' }
      }
    ])(
      'refuses $description as the reference does',
      async ({ token, space, credentials = ['jti'], expected }) => {
        const errors = await both(async (side) =>
          errorOf(await notify(side, await token(side), credentials, space))
        )
        expect(errors.reference, 'the reference').toEqual(expected)
        expect(errors.ours, 'ours').toEqual(expected)
      }
    )
  })

  describe('check 8: a space’s host', () => {
    const removeWriter = (side: Side, body: Record<string, unknown>) =>
      side.xrpc('POST', 'com.atproto.space.removeWriter', {
        body: { space: side.space, repo: side.did, ...body }
      })
    const writers = async (
      side: Side,
      read: CredentialRead = {}
    ): Promise<Answer> => (await readAs(side, 'listWriters', read)).answer

    it('tracks the authority’s writes, removals and spaceRev the same', async () => {
      const results = await both(async (side) => {
        const normalize = normalizer(side)
        const listed = async () => {
          const { body } = await side.xrpc(
            'GET',
            'com.atproto.space.listSpaces',
            { params: { spaceDid: side.did, spaceType: TYPE } }
          )
          return (body.spaces as Record<string, unknown>[]).find(
            ({ space }) => space === side.space
          )!
        }
        const snapshot = async () => {
          const page = await writers(side)
          expect(page.status, JSON.stringify(page.body)).toBe(200)
          const space = await listed()
          const authorized = await authorize(side, {
            delegationToken: await delegate(side)
          })
          // One revision, wherever it is read.
          expect(space.spaceRev).toBe(page.body.cursor)
          expect(authorized.body.spaceRev).toBe(page.body.cursor)
          const { rev, data } = (await latestCommit(side)).body.commit as {
            rev: string
            data: unknown
          }
          const [writer] = page.body.repos as Record<string, unknown>[]
          return {
            keys: Object.keys(authorized.body).sort(),
            atCommit:
              writer.repoRev === rev &&
              JSON.stringify(writer.data) === JSON.stringify(data),
            page: normalize({
              ...page.body,
              cursor: undefined,
              repos: (page.body.repos as object[]).map((repo) => ({
                ...repo,
                spaceRev: undefined,
                repoRev: undefined
              }))
            })
          }
        }
        const written = await snapshot()
        const cursor = (await writers(side)).body.cursor as string
        const rest = await writers(side, { params: { cursor } })
        const removed = await removeWriter(side, {})
        const afterRemoval = await snapshot()
        const newer = (await writers(side, { params: { cursor } })).body
        const again = await removeWriter(side, {})
        return {
          written,
          rest: rest.body,
          removed: [removed.status, removed.bytes.length],
          afterRemoval,
          newer: [
            (newer.repos as unknown[]).length,
            (newer.cursor as string) > cursor
          ],
          again: again.status,
          unmoved: (await writers(side)).body.cursor === newer.cursor,
          stranger: (
            await removeWriter(side, {
              repo: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
            })
          ).status
        }
      })
      expect(results.reference).toMatchObject({
        written: { keys: ['credential', 'spaceRev'], atCommit: true },
        rest: { repos: [] },
        removed: [200, 0],
        afterRemoval: { atCommit: false },
        newer: [1, true],
        again: 200,
        unmoved: true,
        stranger: 200
      })
      expect(results.ours).toEqual(results.reference)
    })

    it.each<{
      description: string
      body: (side: Side) => Promise<Record<string, unknown>>
      error: string
    }>([
      {
        description: 'a replayed delegation token',
        body: async (side) => {
          const delegationToken = await delegate(side)
          expect((await authorize(side, { delegationToken })).status).toBe(200)
          return { delegationToken }
        },
        error: 'InvalidDelegationToken'
      },
      {
        description: 'a delegation token for another space',
        body: async (side) => ({
          delegationToken: await delegate(side, `${side.space}-other`)
        }),
        error: 'InvalidDelegationToken'
      },
      {
        description: 'a delegation token for another authority',
        body: async (side) => ({
          delegationToken: await delegate(
            side,
            `at:space/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/${TYPE}/x`
          )
        }),
        error: 'InvalidDelegationToken'
      },
      {
        description: 'a delegation token another key signed',
        body: async (side) => ({
          delegationToken: await createDelegationToken({
            iss: side.did as `did:plc:${string}`,
            sub: side.space as never,
            aud: spaceHostAud(side.did as `did:plc:${string}`),
            keypair: await Secp256k1Keypair.create()
          })
        }),
        error: 'InvalidDelegationToken'
      },
      {
        description: 'no delegation token',
        body: async () => ({}),
        error: 'SpaceNotFound'
      },
      {
        description: 'a space nobody made',
        body: async (side) => ({
          space: `${side.space}-absent`,
          delegationToken: await delegate(side, `${side.space}-absent`)
        }),
        error: 'SpaceNotFound'
      },
      {
        description: 'a space of an authority that is not there',
        body: async () => ({
          space: `at:space/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/${TYPE}/x`
        }),
        error: 'SpaceNotFound'
      },
      {
        description: 'a key that is not P-256',
        body: async (side) => ({
          credentialKey: (await Secp256k1Keypair.create()).did(),
          delegationToken: await delegate(side)
        }),
        error: 'InvalidRequest'
      },
      {
        description: 'an endpoint that does not confirm',
        body: async (side) => ({
          delegationToken: await delegate(side),
          notify: { endpoint: 'https://sync.invalid', token: 'token' }
        }),
        error: 'RegistrationNotConfirmed'
      },
      {
        description: 'a token over 512 bytes to notify with',
        body: async (side) => ({
          delegationToken: await delegate(side),
          notify: { endpoint: 'https://sync.invalid', token: 'x'.repeat(513) }
        }),
        error: 'InvalidRequest'
      }
    ])(
      'refuses authorizeSpaceSync with $description as the reference does',
      async ({ body, error }) => {
        const errors = await both(async (side) =>
          errorOf(await authorize(side, await body(side)))
        )
        expect(errors.reference, 'the reference').toEqual({
          status: 400,
          error
        })
        expect(errors.ours, 'ours').toEqual(errors.reference)
      }
    )

    it('refuses listWriters and removeWriter as the reference does', async () => {
      const errors = await both(async (side) => ({
        audience: errorOf(
          await writers(side, { audience: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa' })
        ),
        otherSpace: errorOf(
          await writers(side, {
            space: `${side.space}-other`,
            credential: await mint(side, side.space, reader.did())
          })
        ),
        signature: errorOf(
          await writers(side, { signWith: await P256Keypair.create() })
        ),
        limit: errorOf(await writers(side, { params: { limit: 1001 } })),
        unknown: errorOf(
          await removeWriter(side, { space: `${side.space}-absent` })
        ),
        otherAuthority: errorOf(
          await removeWriter(side, {
            space: `at:space/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/${TYPE}/x`
          })
        ),
        noDid: errorOf(await removeWriter(side, { repo: 'nobody' }))
      }))
      expect(errors.reference).toEqual({
        audience: { status: 401, error: 'BadSpaceAudience' },
        otherSpace: { status: 400, error: 'InvalidCredential' },
        signature: { status: 401, error: 'BadSpaceSignature' },
        limit: { status: 400, error: 'InvalidRequest' },
        unknown: { status: 400, error: 'SpaceNotFound' },
        otherAuthority: { status: 400, error: 'NotAuthorized' },
        noDid: { status: 400, error: 'InvalidRequest' }
      })
      expect(errors.ours).toEqual(errors.reference)
    })

    it('says a deleted space is deleted, to anyone', async () => {
      const errors = await both(async (side) => {
        const space = await newSpace(side, 'gone')
        const credential = await mint(side, space, reader.did())
        await side.xrpc('POST', 'com.atproto.space.deleteSpace', {
          body: { space }
        })
        return {
          authorize: errorOf(await authorize(side, { space })),
          writers: errorOf(await writers(side, { space, credential }))
        }
      })
      expect(errors.reference).toEqual({
        authorize: { status: 400, error: 'SpaceDeleted' },
        writers: { status: 400, error: 'SpaceNotFound' }
      })
      expect(errors.ours).toEqual(errors.reference)
    })

    it('issues a delegation token the reference takes for a space of its own', async () => {
      const { reference, ours } = sides
      const { body } = await reference.xrpc(
        'POST',
        'com.atproto.space.createSpace',
        { body: { spaceType: TYPE, skey: 'shared', policy: MEMBER } }
      )
      const space = body.space as string
      const attempt = async (forged = false) =>
        authorize(reference, {
          space,
          delegationToken: forged
            ? await createDelegationToken({
                iss: OWNER as `did:plc:${string}`,
                sub: space as never,
                aud: spaceHostAud(reference.did as `did:plc:${string}`),
                keypair: await Secp256k1Keypair.create()
              })
            : await delegate(ours, space)
        })
      // Verified, but no member yet; one with another signature is not.
      expect(errorOf(await attempt())).toEqual({
        status: 400,
        error: 'SpaceNotFound'
      })
      expect(errorOf(await attempt(true))).toEqual({
        status: 400,
        error: 'InvalidDelegationToken'
      })
      const added = await reference.xrpc(
        'POST',
        'com.atproto.memberspace.putMembers',
        { body: { space, members: [{ did: OWNER, read: true, write: true }] } }
      )
      expect(added.status, JSON.stringify(added.body)).toBe(200)
      const authorized = await attempt()
      expect(authorized.status, JSON.stringify(authorized.body)).toBe(200)
      expect(authorized.body.credential).toEqual(expect.any(String))
    })

    it('issues a credential the reference reads its copy of our space for', async () => {
      const { reference, ours } = sides
      const written = await reference.xrpc(
        'POST',
        'com.atproto.space.createRecord',
        {
          body: {
            space: ours.space,
            repo: reference.did,
            collection: NOTE,
            rkey: 'theirs',
            record: { $type: NOTE, text: 'in our space' }
          }
        }
      )
      expect(written.status, JSON.stringify(written.body)).toBe(200)
      const credential = await mint(ours, ours.space, reader.did())
      const { answer } = await readAs(reference, 'listRecords', {
        space: ours.space,
        credential
      })
      expect(answer).toMatchObject({
        status: 200,
        body: { records: [{ rkey: 'theirs', value: { text: 'in our space' } }] }
      })
    })
  })

  describe('check 9: writes to a space of the other, and their notices', () => {
    const FOREIGN_WRITER = {
      error: 'Forbidden',
      message: 'Repo is not authorized to write to the space'
    }
    const spaceData = async (side: Side, space: string) => {
      const { body } = await side.xrpc(
        'GET',
        'com.atproto.space.getLatestCommit',
        { params: { space, repo: side.did } }
      )
      return body.commit as { rev: string; data: unknown }
    }
    const referenceSpace = (skey: string, members: object[]) =>
      newSpace(sides.reference, skey, MEMBER, members)
    const listedWriters = async (space: string) =>
      (await readAs(sides.reference, 'listWriters', { space })).answer.body
        .repos as Record<string, unknown>[]
    const refused = ({ status, body }: { status: number; body: string }) => ({
      status,
      body: JSON.parse(body)
    })

    beforeEach(() => {
      holder.sent.length = 0
      ourServer.calls.length = 0
    })

    it('has the reference refuse our notice about a personal space, as we refuse its own', async () => {
      await writeToReferenceSpace()
      expect(holder.sent.map(refused)).toEqual([
        { status: 403, body: FOREIGN_WRITER }
      ])

      const written = await sides.reference.xrpc(
        'POST',
        'com.atproto.space.putRecord',
        {
          body: {
            space: sides.ours.space,
            repo: sides.reference.did,
            collection: NOTE,
            rkey: 'theirs',
            record: { $type: NOTE, text: 'in our space' }
          }
        }
      )
      expect(written.status, JSON.stringify(written.body)).toBe(200)
      await vi.waitFor(() => expect(ourServer.calls).toHaveLength(1), 20_000)
      expect(ourServer.calls[0].nsid).toBe(REPO_UPDATE)
      expect(refused(ourServer.calls[0])).toEqual({
        status: 403,
        body: FOREIGN_WRITER
      })
      // The records stand on both sides, and neither authority lists the
      // other's account.
      const { answer } = await readAs(sides.ours, 'listWriters')
      expect(JSON.stringify(answer.body)).not.toContain(sides.reference.did)
    })

    it('has the reference list our account once it may write, at each commit', async () => {
      const space = await referenceSpace('writers', [
        { did: OWNER, read: true, write: true }
      ])
      await writeToReferenceSpace(space)
      expect(holder.sent).toEqual([
        {
          url: `https://pds.reference.example/xrpc/${REPO_UPDATE}`,
          status: 200,
          body: ''
        }
      ])
      const listed = async () =>
        (await listedWriters(space)).find(({ repo }) => repo === OWNER)
      const first = await spaceData(sides.ours, space)
      expect(await listed()).toMatchObject({
        repoRev: first.rev,
        data: first.data
      })

      const cleared = await sides.ours.xrpc(
        'POST',
        'com.atproto.space.clearRecords',
        { body: { space, repo: OWNER } }
      )
      expect(cleared.status, JSON.stringify(cleared.body)).toBe(200)
      const second = await spaceData(sides.ours, space)
      expect(second.rev > first.rev).toBe(true)
      expect(holder.sent).toHaveLength(2)
      expect(await listed()).toMatchObject({
        repoRev: second.rev,
        data: second.data
      })
    })

    it('has the reference refuse a member that may only read, or none', async () => {
      for (const members of [[{ did: OWNER, read: true, write: false }], []]) {
        const space = await referenceSpace(`readers${members.length}`, members)
        await writeToReferenceSpace(space)
        expect(holder.sent.splice(0).map(refused)).toEqual([
          { status: 403, body: FOREIGN_WRITER }
        ])
        expect(await listedWriters(space)).toEqual([])
      }
    })

    it.each<{
      description: string
      token: (side: Side) => Promise<string>
      body?: (side: Side) => Record<string, unknown>
      expected: { status: number; error: string }
    }>([
      {
        description: 'another writer than its issuer',
        token: (side) => side.serviceAuth(side.did, REPO_UPDATE),
        body: () => ({ repo: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa' }),
        expected: { status: 403, error: 'Forbidden' }
      },
      {
        description: 'an audience that is not the authority',
        token: (side) =>
          side.serviceAuth('did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', REPO_UPDATE),
        expected: { status: 403, error: 'Forbidden' }
      },
      {
        description: 'a token for another method',
        token: (side) => side.serviceAuth(side.did, NOTIFY),
        expected: { status: 401, error: 'BadJwtLexiconMethod' }
      },
      {
        description: 'an authority that is not there',
        token: (side) =>
          side.serviceAuth('did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', REPO_UPDATE),
        body: () => ({
          space: `at:space/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/${TYPE}/x`
        }),
        expected: { status: 400, error: 'SpaceNotFound' }
      },
      {
        description: 'an own space nobody made',
        token: (side) => side.serviceAuth(side.did, REPO_UPDATE),
        body: (side) => ({ space: `${side.space}-absent` }),
        expected: { status: 400, error: 'SpaceNotFound' }
      },
      {
        description: 'a rev in the future',
        token: (side) => side.serviceAuth(side.did, REPO_UPDATE),
        body: () => ({
          repoRev: TID.fromTime((Date.now() + 600_000) * 1000, 1).toString()
        }),
        expected: { status: 400, error: 'FutureRev' }
      },
      {
        description: 'a rev that is no TID',
        token: (side) => side.serviceAuth(side.did, REPO_UPDATE),
        body: () => ({ repoRev: 'soon' }),
        expected: { status: 400, error: 'InvalidRequest' }
      }
    ])(
      'refuses a notice with $description as the reference does',
      async ({ token, body, expected }) => {
        const errors = await both(async (side) =>
          errorOf(
            await side.send('POST', REPO_UPDATE, {
              headers: { authorization: `Bearer ${await token(side)}` },
              body: {
                space: side.space,
                repo: side.did,
                repoRev: TID.nextStr(),
                data: { $bytes: Buffer.alloc(32, 1).toString('base64') },
                ...body?.(side)
              }
            })
          )
        )
        expect(errors.reference, 'the reference').toEqual(expected)
        expect(errors.ours, 'ours').toEqual(expected)
      }
    )

    it('serves a repo and MACs the reference’s own library verifies from its container', async () => {
      const { ours } = sides
      const credentialKeypair = await P256Keypair.create({ exportable: true })
      const verified = await runInReferenceContainer<{
        latest: string
        records: string[]
        tampered: boolean
      }>(
        `
import { P256Keypair } from '@atproto/crypto'
import { jsonToLex } from '@atproto/lex-json'
import * as space from '@atproto/space'
const input = INPUT
const keypair = await P256Keypair.import(input.key)
const { verificationMethods, services } = await (
  await fetch('http://plc:2582/' + input.repo + '/data')
).json()
const read = async (method) => {
  const mac = await space.encapsulate(verificationMethods.atproto_kem)
  const { headers } = await space.createSpaceSigHeaders({
    authorization: 'Atproto-Space-Credential ' + input.credential,
    audience: input.repo,
    keypair
  })
  const url = new URL(services.atproto_pds.endpoint + '/xrpc/com.atproto.space.' + method)
  url.searchParams.set('space', input.space)
  url.searchParams.set('repo', input.repo)
  const response = await fetch(url, {
    headers: {
      ...headers,
      'accept-signature': space.formatMacRequest(space.COMMIT_MAC_PROFILE, mac.keyShare)
    }
  })
  if (!response.ok) throw new Error(method + ' ' + response.status + ' ' + (await response.text()))
  return { response, expected: { ...mac, headers: response.headers, space: input.space, repo: input.repo } }
}
const latest = await read('getLatestCommit')
const commit = jsonToLex((await latest.response.json()).commit)
space.verifyCommit(commit, latest.expected)
let tampered = false
try {
  space.verifyCommit({ ...commit, rev: '3aaaaaaaaaa2a' }, latest.expected)
} catch {
  tampered = true
}
const repo = await read('getRepo')
const archive = await space.verifyRepoStarFull(
  [new Uint8Array(await repo.response.arrayBuffer())],
  repo.expected
)
console.log(JSON.stringify({
  latest: commit.rev,
  records: archive.records.map((record) => record.cid.toString()).sort(),
  tampered
}))
`,
        {
          key: Buffer.from(await credentialKeypair.export()).toString('hex'),
          repo: OWNER,
          space: ours.space,
          credential: await mint(ours, ours.space, credentialKeypair.did())
        }
      )
      const listed = await ours.xrpc('GET', 'com.atproto.space.listRecords', {
        params: { space: ours.space, repo: OWNER, limit: 100 }
      })
      expect(verified).toEqual({
        latest: (await spaceData(ours, ours.space)).rev,
        records: (listed.body.records as { cid: string }[])
          .map(({ cid }) => cid)
          .sort(),
        tampered: true
      })
      expect(verified.records.length).toBeGreaterThan(0)
      expect(ourServer.calls.map(({ nsid, status }) => [nsid, status])).toEqual(
        [
          ['com.atproto.space.getLatestCommit', 200],
          ['com.atproto.space.getRepo', 200]
        ]
      )
    })
  })

  describe('check 10: what a registered sync service is told', () => {
    let syncer: Awaited<ReturnType<typeof startSyncer>>

    beforeAll(async () => {
      syncer = await startSyncer()
      holder.syncer = syncer.localOrigin
    })

    afterAll(async () => {
      await syncer?.close()
    })

    // The syncer's calls about `space` since the last time, once there are
    // `count`: the reference makes them after it has answered.
    const told = async (space: string, count: number) => {
      const about = () =>
        syncer.calls.filter(({ body }) => body.space === space)
      await vi.waitFor(() => expect(about()).toHaveLength(count), 20_000)
      return about()
    }

    it('gets the same calls from both for a write, a removal and the deletion', async () => {
      const results = await both(async (side) => {
        const space = await newSpace(side, 'synced')
        const token = `token-${side.name}`
        const authorized = await authorize(side, {
          space,
          delegationToken: await delegate(side, space),
          notify: {
            // Each side's own way to the one service.
            endpoint:
              side.name === 'ours'
                ? 'https://sync.interop.example'
                : syncer.origin,
            token
          }
        })
        expect(authorized.status, JSON.stringify(authorized.body)).toBe(200)
        const post = async (method: string, body: Record<string, unknown>) => {
          const answer = await side.xrpc(
            'POST',
            `com.atproto.space.${method}`,
            {
              body: { space, ...body }
            }
          )
          expect(answer.status, JSON.stringify(answer.body)).toBe(200)
        }
        const write = (text: string) =>
          post('putRecord', {
            repo: side.did,
            collection: NOTE,
            rkey: 'one',
            record: { $type: NOTE, text }
          })
        await write('first')
        await told(space, 2)
        const { commit } = (
          await side.xrpc('GET', 'com.atproto.space.getLatestCommit', {
            params: { space, repo: side.did }
          })
        ).body as { commit: { rev: string; data: unknown } }
        await write('second')
        await told(space, 3)
        // Nothing changed, so there is nothing to tell.
        await post('deleteRecord', {
          repo: side.did,
          collection: NOTE,
          rkey: 'absent'
        })
        await post('removeWriter', { repo: side.did })
        await told(space, 4)
        await post('deleteSpace', {})
        const calls = await told(space, 5)

        const [, first, second, removed] = calls.map(
          ({ body }) => body.update as Record<string, string>
        )
        expect(first).toMatchObject({ repoRev: commit.rev, data: commit.data })
        // Each names the revision before it, so a missed one shows.
        expect(second.prevSpaceRev).toBe(first.spaceRev)
        expect(removed.prevSpaceRev).toBe(second.spaceRev)
        expect(first.spaceRev < second.spaceRev).toBe(true)
        expect(second.spaceRev < removed.spaceRev).toBe(true)
        return {
          raw: calls,
          compared: calls.map(({ nsid, body }) => ({
            nsid,
            body: JSON.parse(
              JSON.stringify(body, (key, value) =>
                ['challenge', 'repoRev', 'spaceRev', 'prevSpaceRev'].includes(
                  key
                )
                  ? `<${key}>`
                  : value
              )
                .replaceAll(space, '<space>')
                .replaceAll(side.did, '<did>')
                .replaceAll(token, '<token>')
            )
          }))
        }
      })
      expect(results.reference.compared.map(({ nsid }) => nsid)).toEqual([
        'com.atproto.space.confirmRegistration',
        ...Array(4).fill(SPACE_UPDATE)
      ])
      expect(
        results.reference.compared
          .slice(1)
          .map(({ body }) => (body.update as { $type: string }).$type)
      ).toEqual([
        'com.atproto.space.defs#repoWrite',
        'com.atproto.space.defs#repoWrite',
        'com.atproto.space.defs#repoRemoved',
        `${SPACE_UPDATE}#spaceDeleted`
      ])
      expect(results.ours.compared).toEqual(results.reference.compared)
    })

    it('is told once that its registration lapsed, as the reference’s lexicon has it', async () => {
      const side = sides.ours
      const space = await newSpace(side, 'lapsing')
      const authorized = await authorize(side, {
        space,
        delegationToken: await delegate(side, space),
        notify: { endpoint: 'https://sync.interop.example', token: 'lapsing' }
      })
      expect(authorized.status, JSON.stringify(authorized.body)).toBe(200)
      const { id: spaceId } = (await database.getPdsSpace({
        did: OWNER,
        uri: space
      }))!
      await testDb.db
        .updateTable('pds_space_notify_registrations')
        .set({ expiresAt: new Date(Date.now() - 1) })
        .where('spaceId', '=', spaceId)
        .execute()
      for (const text of ['first', 'second']) {
        const written = await side.xrpc('POST', 'com.atproto.space.putRecord', {
          body: {
            space,
            repo: OWNER,
            collection: NOTE,
            rkey: 'one',
            record: { $type: NOTE, text }
          }
        })
        expect(written.status, JSON.stringify(written.body)).toBe(200)
      }
      const [, notice, ...others] = await told(space, 2)
      expect(others).toEqual([])
      expect(notice).toEqual({
        nsid: SPACE_UPDATE,
        body: {
          space,
          token: 'lapsing',
          update: {
            $type: `${SPACE_UPDATE}#registrationExpired`,
            spaceRev: expect.stringMatching(TID_PATTERN)
          }
        }
      })
      // Everything our side sent the service, and one body that is not good.
      const bodies = syncer.calls
        .filter(
          ({ nsid, body }) =>
            nsid === SPACE_UPDATE && (body.space as string).includes(OWNER)
        )
        .map(({ body }) => body)
      const valid = await runInReferenceContainer<boolean[]>(
        `
import { jsonToLex } from '@atproto/lex-json'
import * as method from './dist/lexicons/com/atproto/space/notifySpaceUpdate.defs.js'
console.log(JSON.stringify(
  INPUT.bodies.map((body) => method.$input.schema.safeParse(jsonToLex(body)).success)
))
`,
        {
          bodies: [
            ...bodies,
            {
              ...notice.body,
              update: {
                $type: `${SPACE_UPDATE}#registrationExpired`,
                spaceRev: 'soon'
              }
            }
          ]
        }
      )
      expect(bodies).toHaveLength(5)
      expect(valid).toEqual([...bodies.map(() => true), false])
    })
  })

  describe('check 11: spaces with members', () => {
    const other = (side: Side) =>
      side.name === 'ours' ? sides.reference : sides.ours

    const putNote = async (side: Side, space: string, text: string) => {
      const written = await side.xrpc('POST', 'com.atproto.space.putRecord', {
        body: {
          space,
          repo: side.did,
          collection: NOTE,
          rkey: 'note',
          record: { $type: NOTE, text }
        }
      })
      expect(written.status, JSON.stringify(written.body)).toBe(200)
    }

    const writersOf = async (side: Side, space: string) =>
      (await readAs(side, 'listWriters', { space })).answer.body
        .repos as Record<string, unknown>[]

    // Reads `holder`'s repo in the space with `credential`, whole, and checks
    // its MAC with the KEM key of the holder's DID document.
    const readNotes = async (
      holderSide: Side,
      space: string,
      credential: string
    ) => {
      const { answer, encapsulation } = await readAs(holderSide, 'getRepo', {
        space,
        credential
      })
      expect(answer.status, JSON.stringify(answer.body)).toBe(200)
      const verified = await verifyRepoStarFull([answer.bytes], {
        ...encapsulation,
        headers: answer.headers,
        space: space as never,
        repo: holderSide.did as never
      })
      const { body } = (
        await readAs(holderSide, 'listRecords', { space, credential })
      ).answer
      const records = body.records as { cid: string; value: { text: string } }[]
      expect(verified.records.map(({ cid }) => cid.toString())).toEqual(
        records.map(({ cid }) => cid)
      )
      return records.map(({ value }) => value.text)
    }

    it('lets a member hosted by the other read and write, until it is taken off the list', async () => {
      const outcomes = await both(async (side) => {
        const guest = other(side)
        const member = { did: guest.did, read: true, write: true }
        const space = await newSpace(side, 'guests', MEMBER, [member])
        await putNote(side, space, 'from the authority')
        await putNote(guest, space, 'from the guest')

        // The guest's server vouches for it at the authority's.
        const attempt = async () =>
          authorize(side, {
            space,
            delegationToken: await delegate(guest, space)
          })
        const authorized = await attempt()
        expect(authorized.status, JSON.stringify(authorized.body)).toBe(200)
        const credential = authorized.body.credential as string
        expect(await readNotes(side, space, credential)).toEqual([
          'from the authority'
        ])
        expect(await readNotes(guest, space, credential)).toEqual([
          'from the guest'
        ])

        // The guest's server told the authority's of the write.
        const { body: latest } = await guest.xrpc(
          'GET',
          'com.atproto.space.getLatestCommit',
          { params: { space, repo: guest.did } }
        )
        const commit = latest.commit as { rev: string; data: unknown }
        await vi.waitFor(
          async () =>
            expect(await writersOf(side, space)).toEqual([
              expect.objectContaining({ repo: side.did }),
              {
                $type: 'com.atproto.space.defs#repoWrite',
                repo: guest.did,
                repoRev: commit.rev,
                data: commit.data,
                spaceRev: expect.stringMatching(TID_PATTERN)
              }
            ]),
          20_000
        )

        await putMembers(side, space, [{ ...member, write: false }])
        const afterWrite = await writersOf(side, space)
        expect(errorOf(await attempt()).status).toBe(200)
        const removed = await side.xrpc(
          'POST',
          'com.atproto.memberspace.removeMembers',
          { body: { space, dids: [guest.did] } }
        )
        expect(removed.status, JSON.stringify(removed.body)).toBe(200)
        const { body: listed } = await side.xrpc(
          'GET',
          'com.atproto.memberspace.listMembers',
          { params: { space } }
        )
        return {
          writers: afterWrite.map(({ $type, repo }) => [
            $type,
            repo === guest.did ? '<guest>' : '<authority>'
          ]),
          refused: errorOf(await attempt()),
          listed: listed.members
        }
      })
      expect(outcomes.reference).toEqual({
        writers: [
          ['com.atproto.space.defs#repoWrite', '<authority>'],
          ['com.atproto.space.defs#repoRemoved', '<guest>']
        ],
        refused: { status: 400, error: 'SpaceNotFound' },
        listed: []
      })
      expect(outcomes.ours).toEqual(outcomes.reference)
    })

    it('opens a public space to a call with no delegation token', async () => {
      const outcomes = await both(async (side) => {
        const open = await newSpace(side, 'open', {
          ...MEMBER,
          publicRead: true
        })
        const closed = await newSpace(side, 'closed', MEMBER)
        await putNote(side, open, 'for anyone')
        const authorized = await authorize(side, { space: open })
        expect(authorized.status, JSON.stringify(authorized.body)).toBe(200)
        return {
          notes: await readNotes(
            side,
            open,
            authorized.body.credential as string
          ),
          closed: errorOf(await authorize(side, { space: closed }))
        }
      })
      expect(outcomes.reference).toEqual({
        notes: ['for anyone'],
        closed: { status: 400, error: 'SpaceNotFound' }
      })
      expect(outcomes.ours).toEqual(outcomes.reference)
    })

    it('refuses apps and policies by the same names', async () => {
      const outcomes = await both(async (side) => {
        const guest = other(side)
        const space = await newSpace(
          side,
          'apps',
          { ...MEMBER, allowedApps: [CLIENT_ID] },
          [{ did: guest.did, read: true, write: false }]
        )
        const attempt = async (
          from: Side | null,
          body: Record<string, unknown> = {}
        ) =>
          errorOf(
            await authorize(side, {
              space,
              ...(from ? { delegationToken: await delegate(from, space) } : {}),
              ...body
            })
          )
        const post = async (method: string, body: Record<string, unknown>) =>
          errorOf(await side.xrpc('POST', `com.atproto.${method}`, { body }))
        const personal = await newSpace(side, 'memberless')
        return {
          member: await attempt(guest),
          authority: await attempt(side),
          nobody: await attempt(null),
          junk: await attempt(guest, { clientAttestation: 'junk' }),
          noList: await post('memberspace.putMembers', {
            space: personal,
            members: []
          }),
          noListRemove: await post('memberspace.removeMembers', {
            space: personal,
            dids: []
          }),
          notItsOwn: await post('memberspace.putMembers', {
            space: `at:space/${guest.did}/${TYPE}/guests`,
            members: []
          }),
          badPolicy: await post('space.updateSpace', {
            space,
            policy: { ...MEMBER, publicRead: 'yes' }
          }),
          direct: await post('space.putRecord', {
            space,
            repo: side.did,
            collection: 'com.atproto.memberspace.member',
            rkey: guest.did,
            record: { read: true, write: true }
          })
        }
      })
      expect(outcomes.reference).toMatchObject({
        member: { status: 400, error: 'AppNotAuthorized' },
        authority: { status: 400, error: 'AppNotAuthorized' },
        nobody: { status: 400, error: 'SpaceNotFound' }
      })
      expect(outcomes.ours).toEqual(outcomes.reference)
    })

    it('publishes the same policy and member records, and withdraws them the same', async () => {
      const outcomes = await both(async (side) => {
        const published = async (space: string) => {
          const { body } = await side.xrpc(
            'GET',
            'com.atproto.space.listRecords',
            { params: { space, repo: side.did, limit: 100 } }
          )
          return (body.records as Record<string, unknown>[]).map(
            ({ collection, rkey, cid, value }) => ({
              collection,
              rkey,
              cid,
              value
            })
          )
        }
        const out: unknown[] = []
        const space = await newSpace(side, 'published', {
          ...MEMBER,
          publishPolicy: true
        })
        out.push(await published(space))
        // The same members on both sides, so the records are the same.
        await putMembers(side, space, [
          { did: sides.ours.did, read: true, write: true },
          { did: sides.reference.did, read: true, write: false },
          { did: 'did:web:localhost%3A2583', read: false, write: true }
        ])
        for (const policy of [
          { ...MEMBER, publishPolicy: true, publishMembers: true },
          {
            ...MEMBER,
            publicRead: true,
            allowedApps: [CLIENT_ID],
            publishPolicy: true,
            publishMembers: true
          },
          { ...MEMBER, publishMembers: true },
          PERSONAL,
          MEMBER
        ]) {
          const updated = await side.xrpc(
            'POST',
            'com.atproto.space.updateSpace',
            { body: { space, policy } }
          )
          expect(updated.status, JSON.stringify(updated.body)).toBe(200)
          out.push(await published(space))
        }
        const { body } = await side.xrpc(
          'GET',
          'com.atproto.memberspace.listMembers',
          { params: { space } }
        )
        return { out, members: body.members }
      })
      expect(
        outcomes.reference.out.map((records) => (records as unknown[]).length)
      ).toEqual([1, 4, 4, 3, 0, 0])
      expect(outcomes.reference.members).toEqual([])
      expect(outcomes.ours).toEqual(outcomes.reference)
    })
  })

  describe('check 12: spaces an app manages', () => {
    const other = (side: Side) =>
      side.name === 'ours' ? sides.reference : sides.ours
    const UPSTREAM_FAILURE = {
      status: 502,
      body: { error: 'UpstreamFailure', message: 'Managing app did not answer' }
    }
    const said = ({ status, body: { error, message } }: Answer) => ({
      status,
      body: { error, message }
    })
    const NONE = { read: false, write: false }

    let app: Awaited<ReturnType<typeof startManagingApp>>
    let managingApp = ''
    // What the app says about each account; `failure` replaces every answer.
    const grants: Record<string, object> = {}
    let failure: AppReply | null | undefined

    beforeAll(async () => {
      app = await startManagingApp(({ repo }) =>
        failure === undefined ? { body: grants[repo ?? ''] ?? NONE } : failure
      )
      holder.manager = app
      // A did:plc of its own, on the stack's directory.
      const rotationKeypair = await Secp256k1Keypair.create()
      const { did, operation } = await createGenesisOperation({
        rotationKeys: [rotationKeypair.did()],
        signingKeyDid: (await Secp256k1Keypair.create()).did(),
        handle: 'manager.example',
        pdsEndpoint: 'https://pds.example',
        rotationKeypair
      })
      await submitPlc(did, operation)
      await submitPlc(
        did,
        await createUpdateOperation({
          previous: operation,
          previousCid: await cidForOperation(operation),
          changes: {
            services: {
              ...operation.services,
              manager: { type: 'ManagingApp', endpoint: app.origin }
            }
          },
          rotationKeypair
        })
      )
      managingApp = `${did}#manager`
    })

    beforeEach(() => {
      for (const did of Object.keys(grants)) delete grants[did]
      failure = undefined
      app.calls.length = 0
    })

    afterAll(async () => {
      await app?.close()
    })

    const managed = (side: Side, skey: string) =>
      newSpace(side, skey, { $type: MANAGED, managingApp })

    // `from`'s account asks to read `space` of `side`; nobody when it is null.
    const attempt = async (
      side: Side,
      space: string,
      from: Side | null,
      body: Record<string, unknown> = {}
    ) =>
      authorize(side, {
        space,
        ...(from ? { delegationToken: await delegate(from, space) } : {}),
        ...body
      })

    // The server of the other side's account says that it wrote.
    const notifyWrite = async (side: Side, space: string) => {
      const guest = other(side)
      return side.send('POST', REPO_UPDATE, {
        headers: {
          authorization: `Bearer ${await guest.serviceAuth(`${side.did}#atproto_pds`, REPO_UPDATE)}`
        },
        body: {
          space,
          repo: guest.did,
          repoRev: TID.nextStr(),
          data: { $bytes: Buffer.alloc(32, 1).toString('base64') }
        }
      })
    }

    it('lets in the accounts the app says, on both', async () => {
      const outcomes = await both(async (side) => {
        const guest = other(side)
        const space = await managed(side, 'managed')
        const out: unknown[] = []
        app.calls.length = 0
        for (const answer of [
          NONE,
          { read: true, write: false },
          { read: false, write: true },
          { read: true, write: true }
        ]) {
          grants[guest.did] = answer
          out.push([
            errorOf(await attempt(side, space, guest)),
            errorOf(await notifyWrite(side, space))
          ])
        }
        out.push(errorOf(await attempt(side, space, null)))
        const asked = app.calls.splice(0)
        out.push(
          errorOf(await attempt(side, space, side)),
          // The authority itself needs no app.
          app.calls.splice(0)
        )
        const { body } = (await readAs(side, 'listWriters', { space })).answer
        const name = (value: unknown) =>
          value === guest.did
            ? '<guest>'
            : value === side.did
              ? '<authority>'
              : value === space
                ? '<space>'
                : value
        return {
          out,
          writers: (body.repos as { repo: string }[]).map(({ repo }) =>
            name(repo)
          ),
          asked: asked.map(({ path, query, claims }) => ({
            path,
            query: Object.fromEntries(
              Object.entries(query).map(([key, value]) => [key, name(value)])
            ),
            iss: name(claims.iss),
            aud: claims.aud,
            lxm: claims.lxm
          }))
        }
      })
      const ok = { status: 200, error: undefined }
      const unread = { status: 400, error: 'SpaceNotFound' }
      const unwritten = { status: 403, error: 'Forbidden' }
      const { out, writers, asked } = outcomes.reference
      expect(out).toEqual([
        [unread, unwritten],
        [ok, unwritten],
        [unread, ok],
        [ok, ok],
        unread,
        ok,
        []
      ])
      expect(writers).toEqual(['<guest>'])
      const question = {
        path: 'GET /xrpc/com.atproto.managedspace.checkAccess',
        iss: '<authority>',
        aud: managingApp,
        lxm: 'com.atproto.managedspace.checkAccess'
      }
      expect(asked).toEqual([
        ...Array(8).fill({
          ...question,
          query: { space: '<space>', repo: '<guest>' }
        }),
        { ...question, query: { space: '<space>' } }
      ])
      expect(outcomes.ours).toEqual(outcomes.reference)
    })

    it('refuses nobody while the app gives no answer, on both', async () => {
      const failures: Record<string, AppReply | null> = {
        unreachable: null,
        'a server error': { status: 500, body: { read: true, write: true } },
        'an XRPC error': { status: 403, body: { error: 'Forbidden' } },
        'words for booleans': { body: { read: 'true', write: 'true' } },
        'one of the two': { body: { read: true } },
        'a page': { type: 'text/html', body: '<p>yes</p>' },
        'no JSON': { body: 'yes' }
      }
      const outcomes = await both(async (side) => {
        const guest = other(side)
        const space = await managed(side, 'silent')
        grants[guest.did] = { read: true, write: true }
        expect(errorOf(await notifyWrite(side, space)).status).toBe(200)
        const out: Record<string, unknown> = {}
        for (const [name, reply] of Object.entries(failures)) {
          failure = reply
          out[name] = [
            said(await attempt(side, space, guest)),
            said(await notifyWrite(side, space))
          ]
        }
        failure = undefined
        // One whose DID document names no such service.
        const nowhere = await newSpace(side, 'nowhere', {
          $type: MANAGED,
          managingApp: `${managingApp}-gone`
        })
        out['no address'] = [
          said(await attempt(side, nowhere, guest)),
          said(await notifyWrite(side, nowhere))
        ]
        const { body } = (await readAs(side, 'listWriters', { space })).answer
        return {
          out,
          writers: (body.repos as unknown[]).length,
          after: errorOf(await attempt(side, space, guest)).status
        }
      })
      expect(outcomes.reference).toEqual({
        out: Object.fromEntries(
          [...Object.keys(failures), 'no address'].map((name) => [
            name,
            [UPSTREAM_FAILURE, UPSTREAM_FAILURE]
          ])
        ),
        writers: 1,
        after: 200
      })
      expect(outcomes.ours).toEqual(outcomes.reference)
    })

    it('publishes the same policy record, and forgets the members, on both', async () => {
      const outcomes = await both(async (side) => {
        const guest = other(side)
        const space = await newSpace(
          side,
          'became-managed',
          { ...MEMBER, publishMembers: true },
          [{ did: guest.did, read: true, write: true }]
        )
        const out: unknown[] = []
        for (const policy of [
          { $type: MANAGED, managingApp, publishPolicy: true },
          { $type: MANAGED, managingApp },
          MEMBER,
          { $type: MANAGED, managingApp, publishPolicy: true },
          PERSONAL
        ]) {
          const updated = await side.xrpc(
            'POST',
            'com.atproto.space.updateSpace',
            { body: { space, policy } }
          )
          expect(updated.status, JSON.stringify(updated.body)).toBe(200)
          const { body } = await side.xrpc(
            'GET',
            'com.atproto.space.listRecords',
            { params: { space, repo: side.did, limit: 100 } }
          )
          const got = await side.xrpc('GET', 'com.atproto.space.getSpace', {
            params: { space }
          })
          out.push({
            records: (body.records as Record<string, unknown>[]).map(
              ({ collection, rkey, cid, value }) => ({
                collection,
                rkey,
                cid,
                value
              })
            ),
            policy: got.body.policy,
            guest: errorOf(await attempt(side, space, guest))
          })
        }
        return out
      })
      expect(
        outcomes.reference.map(
          (step) => (step as { records: unknown[] }).records.length
        )
      ).toEqual([1, 0, 0, 1, 0])
      expect(outcomes.ours).toEqual(outcomes.reference)
    })
  })
})
