import { Secp256k1Keypair } from '@atproto/crypto'
import { jsonToLex } from '@atproto/lex-json'
import { NodeOAuthClient, requestLocalLock } from '@atproto/oauth-client-node'
import type { OAuthClientMetadataInput } from '@atproto/oauth-types'
import {
  COMMIT_MAC_PROFILE,
  type SpaceCommit,
  encapsulate,
  formatMacRequest,
  verifyRepoStarFull
} from '@atproto/space'
import { NextRequest } from 'next/server'

import { GET as authorizeRoute } from '@/app/api/atproto-oauth/authorize/route'
import { POST as parRoute } from '@/app/api/atproto-oauth/par/route'
import { POST as revokeRoute } from '@/app/api/atproto-oauth/revoke/route'
import { POST as tokenRoute } from '@/app/api/atproto-oauth/token/route'
import { POST as consentRoute } from '@/app/api/v1/bluesky/hosted/oauth/consent/route'
import { GET as consentRequestRoute } from '@/app/api/v1/bluesky/hosted/oauth/request/route'
import { GET as wellKnownAuthServer } from '@/app/api/well-known/oauth-authorization-server/route'
import { GET as wellKnownProtectedResource } from '@/app/api/well-known/oauth-protected-resource/route'
import { GET as xrpcGet, POST as xrpcPost } from '@/app/xrpc/[[...nsid]]/route'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { resetPdsOAuthClientCacheForTests } from '@/lib/services/pds/oauth/clientMetadata'
import {
  TEST_DOMAIN,
  TEST_ISSUER,
  setPdsOAuthEnv
} from '@/lib/services/pds/oauth/fixtures/testSupport'
import { createPdsRepo } from '@/lib/services/pds/repo'
import { TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'
import { safeRemoteFetch } from '@/lib/utils/safeRemoteFetch'

const holder = vi.hoisted(() => ({ db: null as Database | null }))
vi.mock('@/lib/database', () => ({ getDatabase: () => holder.db }))
vi.mock('@/lib/config', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // The suite's config mock pins the host to another domain; the consent page
  // lives on the served domain, so align it and keep a secret phase for the
  // repo's encrypted signing key.
  getConfig: () =>
    ({
      host: 'social.example',
      trustedHosts: [],
      secretPhase: 'test-secret-phase'
    }) as never,
  getBaseURL: () => 'https://social.example'
}))
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: vi.fn()
}))
vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: vi.fn(),
  getAccountFromSession: vi.fn()
}))
vi.mock('@/lib/utils/safeRemoteFetch', () => ({ safeRemoteFetch: vi.fn() }))
// The space type's lexicon, which PAR loads to give a bare space: permission
// its collections.
vi.mock('@/lib/services/pds/oauth/permissionSets', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolvePdsSpaceType: vi.fn(async () => ({
    type: 'space',
    title: 'Test space',
    collections: ['com.example.test.note']
  }))
}))

const CLIENT_ID = 'https://app.example/client-metadata.json'
const REDIRECT_URI = 'https://app.example/callback'
const HANDLE = `alice.pds.${TEST_DOMAIN}`
const DID = 'did:plc:spacesendtoendspacesendt'
const SPACE_TYPE = 'com.example.test.space'
const COLLECTION = 'com.example.test.note'
// A bare space: permission grants reads and the lexicon's collections, not
// management, so creating and deleting the space is asked for too.
const SCOPE = `atproto space:${SPACE_TYPE}?manage=create&manage=delete`

const CLIENT_METADATA: OAuthClientMetadataInput = {
  client_id: CLIENT_ID,
  client_name: 'Example App',
  application_type: 'web',
  redirect_uris: [REDIRECT_URI],
  response_types: ['code'],
  grant_types: ['authorization_code', 'refresh_token'],
  scope: SCOPE,
  token_endpoint_auth_method: 'none',
  dpop_bound_access_tokens: true
}

type Handler = (
  req: NextRequest,
  context: { params: Promise<Record<string, unknown>> }
) => Promise<Response>

const routes: Record<string, Handler> = {
  '/.well-known/oauth-authorization-server': wellKnownAuthServer as Handler,
  '/.well-known/oauth-protected-resource':
    wellKnownProtectedResource as Handler,
  '/api/atproto-oauth/par': parRoute as Handler,
  '/api/atproto-oauth/token': tokenRoute as Handler,
  '/api/atproto-oauth/revoke': revokeRoute as Handler,
  '/api/atproto-oauth/authorize': authorizeRoute as Handler
}

// Routes the client's fetch in-process to the route handlers, with the PDS
// hostname as the Host header the handlers read.
const routeFetch = async (
  input: string | URL | Request,
  init?: RequestInit
): Promise<Response> => {
  const request = input instanceof Request ? input : new Request(input, init)
  const url = new URL(request.url)
  const headers = new Headers(request.headers)
  headers.set('host', url.host)
  const body =
    request.method === 'GET' || request.method === 'HEAD'
      ? undefined
      : await request.text()
  const nextRequest = new NextRequest(url, {
    method: request.method,
    headers,
    body
  })
  if (url.pathname.startsWith('/xrpc/')) {
    const nsid = url.pathname.slice('/xrpc/'.length)
    const handler = request.method === 'POST' ? xrpcPost : xrpcGet
    return handler(nextRequest, {
      params: Promise.resolve({ nsid: [nsid] })
    })
  }
  const handler = routes[url.pathname]
  if (!handler) return new Response('Not Found', { status: 404 })
  return handler(nextRequest, { params: Promise.resolve({}) })
}

const memoryStore = <T>() => {
  const map = new Map<string, T>()
  return {
    get: async (key: string) => map.get(key),
    set: async (key: string, value: T) => {
      map.set(key, value)
    },
    del: async (key: string) => {
      map.delete(key)
    }
  }
}

const SPACES_ON = { spaces: { enabled: true, allowDids: [DID] } }

describe('atproto Spaces end to end with an OAuth client', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  const saved = {
    pds: process.env.ACTIVITIES_BLUESKY_PDS,
    keys: process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS
  }
  let actor: Awaited<ReturnType<Database['getActorFromUsername']>>

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    holder.db = database
    setPdsOAuthEnv(SPACES_ON)
    await database.createServedDomain({
      domain: TEST_DOMAIN,
      status: 'on',
      blueskyHostingPolicy: 'everyone',
      blueskyClientSignIn: true
    })
    await database.createAccount({
      email: `alice@${TEST_DOMAIN}`,
      username: 'alice',
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: 'priv-alice',
      publicKey: 'pub-alice'
    })
    actor = await database.getActorFromUsername({
      username: 'alice',
      domain: TEST_DOMAIN
    })
    if (!actor) throw new Error('Missing actor')
    await createPdsRepo(database, {
      did: DID,
      actorId: actor.id,
      domain: TEST_DOMAIN,
      handle: HANDLE,
      signingKey: await Secp256k1Keypair.create({ exportable: true })
    })
    const { setServedDomainsForTests } =
      await import('@/lib/services/domains/servedDomainSnapshot')
    setServedDomainsForTests([TEST_DOMAIN])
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

  beforeEach(() => {
    vi.resetAllMocks()
    setPdsOAuthEnv(SPACES_ON)
    resetPdsOAuthClientCacheForTests()
    vi.mocked(safeRemoteFetch).mockResolvedValue({
      body: JSON.stringify(CLIENT_METADATA),
      bodyTruncated: false,
      headers: {},
      statusCode: 200
    } as never)
    vi.mocked(getServerAuthSession).mockResolvedValue({
      user: { email: `alice@${TEST_DOMAIN}` }
    } as never)
    vi.mocked(getActorFromSession).mockResolvedValue(actor as never)
  })

  it('creates a space, writes, lists, syncs and deletes it through NodeOAuthClient', async () => {
    const stateStore = memoryStore<unknown>()
    const sessionStore = memoryStore<unknown>()
    const client = new NodeOAuthClient({
      clientMetadata: CLIENT_METADATA,
      fetch: routeFetch,
      identityResolver: {
        resolve: async () => ({
          did: DID,
          handle: HANDLE,
          didDoc: {
            '@context': ['https://www.w3.org/ns/did/v1'],
            id: DID,
            service: [
              {
                id: '#atproto_pds',
                type: 'AtprotoPersonalDataServer',
                serviceEndpoint: TEST_ISSUER
              }
            ]
          }
        })
      } as never,
      stateStore: stateStore as never,
      sessionStore: sessionStore as never,
      requestLock: requestLocalLock
    })

    // authorize() pushes the request (PAR) and answers the authorize URL.
    const authorizeUrl = await client.authorize(HANDLE, {
      scope: SCOPE
    })
    expect(authorizeUrl.origin).toBe(TEST_ISSUER)
    expect(authorizeUrl.searchParams.get('request_uri')).toMatch(
      /^urn:ietf:params:oauth:request_uri:/
    )

    // The authorize endpoint sends the browser to the consent page.
    const authorizeResponse = await routeFetch(authorizeUrl)
    expect(authorizeResponse.status).toBe(303)
    const consentLocation = new URL(
      authorizeResponse.headers.get('location') as string
    )
    expect(consentLocation.origin).toBe('https://social.example')
    expect(consentLocation.pathname).toBe('/oauth/bluesky')
    const requestUri = consentLocation.searchParams.get('request_uri') as string

    // The consent page reads the request as the signed-in owner.
    const viewResponse = await consentRequestRoute(
      new NextRequest(
        `https://social.example/api/v1/bluesky/hosted/oauth/request?request_uri=${encodeURIComponent(requestUri)}`
      ),
      { params: Promise.resolve({}) }
    )
    expect(viewResponse.status).toBe(200)
    const view = await viewResponse.json()
    expect(view.client.name).toBe('Example App')
    expect(view.accounts).toEqual([{ did: DID, handle: HANDLE, name: 'alice' }])
    expect(view.autoApprove).toBe(false)

    // The owner approves.
    const consentResponse = await consentRoute(
      new NextRequest(
        'https://social.example/api/v1/bluesky/hosted/oauth/consent',
        {
          method: 'POST',
          headers: {
            Origin: 'https://social.example',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            request_uri: requestUri,
            did: DID,
            decision: 'allow'
          })
        }
      ),
      { params: Promise.resolve({}) }
    )
    expect(consentResponse.status).toBe(200)
    const { redirect } = await consentResponse.json()
    const callbackUrl = new URL(redirect)
    expect(callbackUrl.origin + callbackUrl.pathname).toBe(REDIRECT_URI)

    // The client exchanges the code for a DPoP-bound token.
    const { session } = await client.callback(
      new URLSearchParams(callbackUrl.searchParams)
    )
    expect(session.did).toBe(DID)

    const call = async (
      nsid: string,
      { params, body }: { params?: Record<string, string>; body?: unknown } = {}
    ) => {
      const query = params ? `?${new URLSearchParams(params)}` : ''
      const response = await session.fetchHandler(`/xrpc/${nsid}${query}`, {
        method: body === undefined ? 'GET' : 'POST',
        ...(body === undefined
          ? {}
          : {
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body)
            })
      })
      return response
    }
    const json = async (response: Response) => {
      expect(response.status).toBe(200)
      return response.json()
    }

    const { space } = await json(
      await call('com.atproto.space.createSpace', {
        body: {
          spaceType: SPACE_TYPE,
          skey: 'e2e',
          policy: { $type: 'com.atproto.personalspace.policy' }
        }
      })
    )
    expect(space).toBe(`at:space/${DID}/${SPACE_TYPE}/e2e`)

    const { results } = await json(
      await call('com.atproto.space.applyWrites', {
        body: {
          space,
          repo: DID,
          writes: ['one', 'two'].map((rkey) => ({
            $type: 'com.atproto.space.applyWrites#create',
            collection: COLLECTION,
            rkey,
            value: { text: rkey }
          }))
        }
      })
    )
    expect(results).toHaveLength(2)

    const { records } = await json(
      await call('com.atproto.space.listRecords', {
        params: { space, repo: DID }
      })
    )
    expect(records.map((record: { rkey: string }) => record.rkey)).toEqual([
      'two',
      'one'
    ])

    const latest = await json(
      await call('com.atproto.space.getLatestCommit', {
        params: { space, repo: DID }
      })
    )
    const commit = jsonToLex(latest.commit) as SpaceCommit
    expect(commit).toMatchObject({ ver: 1, repo: DID, space })

    // getRepo with a commit MAC keyed to the account's KEM key, as a syncer
    // asks for it: the STAR verifies against the MAC and the commit.
    const kem = await database.getPdsRepoKemKey({ did: DID })
    const encapsulation = await encapsulate(
      kem!.kemKeyDid as `did:key:${string}`
    )
    const star = await session.fetchHandler(
      `/xrpc/com.atproto.space.getRepo?${new URLSearchParams({ space, repo: DID })}`,
      {
        headers: {
          'accept-signature': formatMacRequest(
            COMMIT_MAC_PROFILE,
            encapsulation.keyShare
          )
        }
      }
    )
    expect(star.status).toBe(200)
    const verified = await verifyRepoStarFull(
      [new Uint8Array(await star.arrayBuffer())],
      { ...encapsulation, headers: star.headers, space, repo: DID }
    )
    expect(verified.records.map((record) => record.rkey)).toEqual([
      'one',
      'two'
    ])
    expect(verified.commit.rev).toBe(commit.rev)

    const { ops } = await json(
      await call('com.atproto.space.listRepoOps', {
        params: { space, repo: DID }
      })
    )
    expect(ops).toHaveLength(2)

    await json(
      await call('com.atproto.space.deleteRecord', {
        body: { space, repo: DID, collection: COLLECTION, rkey: 'one' }
      })
    )
    const deleted = await call('com.atproto.space.deleteSpace', {
      body: { space }
    })
    // deleteSpace has no output.
    expect(deleted.status).toBe(200)
    const gone = await call('com.atproto.space.listRecords', {
      params: { space, repo: DID }
    })
    expect(await gone.json()).toEqual({ records: [] })
  })
})
