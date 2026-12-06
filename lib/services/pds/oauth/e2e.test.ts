import { Secp256k1Keypair } from '@atproto/crypto'
import { NodeOAuthClient, requestLocalLock } from '@atproto/oauth-client-node'
import type { OAuthClientMetadataInput } from '@atproto/oauth-types'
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
import { createPdsRepo } from '@/lib/services/pds/repo'
import { TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'
import { safeRemoteFetch } from '@/lib/utils/safeRemoteFetch'

import { resetPdsOAuthClientCacheForTests } from './clientMetadata'
import {
  TEST_DOMAIN,
  TEST_ISSUER,
  setPdsOAuthEnv
} from './fixtures/testSupport'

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

const CLIENT_ID = 'https://app.example/client-metadata.json'
const REDIRECT_URI = 'https://app.example/callback'
const HANDLE = `alice.pds.${TEST_DOMAIN}`
const DID = 'did:plc:abcdefghijklmnopqrstuvwx'

const CLIENT_METADATA: OAuthClientMetadataInput = {
  client_id: CLIENT_ID,
  client_name: 'Example App',
  application_type: 'web',
  redirect_uris: [REDIRECT_URI],
  response_types: ['code'],
  grant_types: ['authorization_code', 'refresh_token'],
  scope: 'atproto transition:generic',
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

describe('atproto OAuth sign-in end to end', () => {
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
    setPdsOAuthEnv()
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
    setPdsOAuthEnv()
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

  it('signs in, reads and writes over XRPC, refreshes and revokes', async () => {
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
      scope: 'atproto transition:generic'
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

    // The token works on an XRPC method.
    const sessionResponse = await session.fetchHandler(
      '/xrpc/com.atproto.server.getSession'
    )
    expect(sessionResponse.status).toBe(200)
    // A successful answer refreshes the client's nonce, so no call needs a retry.
    expect(sessionResponse.headers.get('dpop-nonce')).toBeTruthy()
    const sessionBody = await sessionResponse.json()
    expect(sessionBody.did).toBe(DID)
    expect(sessionBody.handle).toBe(HANDLE)

    // transition:generic covers a write, made with a DPoP proof.
    const writeResponse = await session.fetchHandler(
      '/xrpc/com.atproto.repo.createRecord',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          repo: DID,
          collection: 'app.bsky.feed.post',
          record: {
            $type: 'app.bsky.feed.post',
            text: 'hello over OAuth',
            createdAt: new Date().toISOString()
          }
        })
      }
    )
    expect(writeResponse.status).toBe(200)
    expect(writeResponse.headers.get('dpop-nonce')).toBeTruthy()
    await expect(writeResponse.json()).resolves.toMatchObject({
      uri: expect.stringContaining(`at://${DID}/app.bsky.feed.post/`)
    })

    // A forced refresh rotates the token.
    const before = (
      (await sessionStore.get(DID)) as { tokenSet: { access_token: string } }
    ).tokenSet.access_token
    const restored = await client.restore(DID, true)
    const after = (
      (await sessionStore.get(DID)) as { tokenSet: { access_token: string } }
    ).tokenSet.access_token
    expect(after).not.toBe(before)
    expect(restored.did).toBe(DID)

    // Revoking ends the session. The client swallows revoke errors, so the
    // server-side row is what proves it.
    const sessionId = JSON.parse(
      Buffer.from(after.split('.')[1], 'base64url').toString()
    ).sid as string
    await expect(
      database.getPdsOAuthSession({ id: sessionId })
    ).resolves.not.toBeNull()
    await client.revoke(DID)
    await expect(
      database.getPdsOAuthSession({ id: sessionId })
    ).resolves.toBeNull()
    await expect(client.restore(DID)).rejects.toThrow()
  })
})
