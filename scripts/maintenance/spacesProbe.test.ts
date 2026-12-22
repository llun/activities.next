import { P256Keypair, Secp256k1Keypair } from '@atproto/crypto'
import { NextRequest } from 'next/server'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { GET as authorizeRoute } from '@/app/api/atproto-oauth/authorize/route'
import { POST as parRoute } from '@/app/api/atproto-oauth/par/route'
import { POST as revokeRoute } from '@/app/api/atproto-oauth/revoke/route'
import { POST as tokenRoute } from '@/app/api/atproto-oauth/token/route'
import { POST as consentRoute } from '@/app/api/v1/bluesky/hosted/oauth/consent/route'
import { GET as wellKnownAuthServer } from '@/app/api/well-known/oauth-authorization-server/route'
import { GET as wellKnownProtectedResource } from '@/app/api/well-known/oauth-protected-resource/route'
import { GET as xrpcGet, POST as xrpcPost } from '@/app/xrpc/[[...nsid]]/route'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import {
  TEST_DOMAIN,
  TEST_ISSUER,
  setPdsOAuthEnv
} from '@/lib/services/pds/oauth/fixtures/testSupport'
import { createPdsRepo } from '@/lib/services/pds/repo'
import { TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import { SPACE_TYPE, assertProbeSpace, main } from './spacesProbe'

// The probe against this server's own route handlers and a stand-in PLC
// directory: no test here reaches a network.

const holder = vi.hoisted(() => ({
  db: null as Database | null,
  blobs: ''
}))
vi.mock('@/lib/database', () => ({ getDatabase: () => holder.db }))
vi.mock('@/lib/config', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getConfig: () =>
    ({
      host: 'social.example',
      trustedHosts: [],
      secretPhase: 'test-secret-phase',
      mediaStorage: { type: 'fs', path: holder.blobs }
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

const DID = 'did:plc:spacesprobespacesprobesp'
const OTHER = 'did:plc:anotheranotheranotherano'
const HANDLE = `probe.pds.${TEST_DOMAIN}`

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

describe('spacesProbe', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb
  const saved = {
    pds: process.env.ACTIVITIES_BLUESKY_PDS,
    keys: process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS
  }
  let actor: Awaited<ReturnType<Database['getActorFromUsername']>>
  let signingKey: Secp256k1Keypair
  let directory: string
  let sessionFile: string
  let publishKem: boolean
  let printed: string[]
  let requested: { url: URL; body: string | undefined }[]
  // The time limit each of the OAuth library's own requests carries.
  let signals: AbortSignal[]
  // Answers in a route's place, when set.
  let respond: (path: string) => Promise<Response> | null

  // A real PLC `/data` answer for DID; the KEM key once it is "published".
  const plcData = async (did: string) => ({
    did,
    rotationKeys: [],
    alsoKnownAs: [`at://${HANDLE}`],
    verificationMethods: {
      atproto: signingKey.did(),
      ...(publishKem
        ? {
            atproto_kem: (await database.getPdsRepoKemKey({ did: DID }))
              ?.kemKeyDid
          }
        : {})
    },
    services: {
      atproto_pds: { type: 'AtprotoPersonalDataServer', endpoint: TEST_ISSUER }
    }
  })

  const routeFetch = async (
    input: string | URL | Request,
    init?: RequestInit
  ): Promise<Response> => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    const body = ['GET', 'HEAD'].includes(request.method)
      ? undefined
      : await request.text()
    requested.push({ url, body })
    if (url.origin === 'https://plc.directory') {
      return Response.json(await plcData(url.pathname.split('/')[1]))
    }
    const headers = new Headers(request.headers)
    headers.set('host', url.host)
    const nextRequest = new NextRequest(url, {
      method: request.method,
      headers,
      body
    })
    if (url.pathname.startsWith('/xrpc/')) {
      const answer = respond(url.pathname)
      if (answer) return answer
      return (request.method === 'POST' ? xrpcPost : xrpcGet)(nextRequest, {
        params: Promise.resolve({ nsid: [url.pathname.slice('/xrpc/'.length)] })
      })
    }
    const handler = routes[url.pathname]
    if (!handler) return new Response('Not Found', { status: 404 })
    signals.push(request.signal)
    return (
      respond(url.pathname) ??
      handler(nextRequest, { params: Promise.resolve({}) })
    )
  }

  const oauthSessions = async () =>
    (
      await db
        .selectFrom('pds_oauth_sessions')
        .select('id')
        .where('did', '=', DID)
        .execute()
    ).length

  const probe = (command: string, extra: string[] = [], input = '') => {
    printed = []
    return main(
      {
        fetch: routeFetch as typeof fetch,
        print: (line) => printed.push(line),
        readInput: async () => input
      },
      [command, '--did', DID, '--session-file', sessionFile, ...extra]
    )
  }

  // The owner opens the link and approves; the address the browser ends on.
  const approve = async (link: string): Promise<string> => {
    const authorized = await routeFetch(link)
    const requestUri = new URL(
      authorized.headers.get('location') as string
    ).searchParams.get('request_uri')
    const consent = await consentRoute(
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
    expect(consent.status).toBe(200)
    return (await consent.json()).redirect
  }

  const signIn = async () => {
    expect(await probe('sign-in', ['--handle', HANDLE])).toBe(0)
    const address = await approve(printed.at(-1)!)
    expect(await probe('finish', [], `${address}\n`)).toBe(0)
    expect(printed).toEqual([`Signed in as ${HANDLE}`])
    expect(await oauthSessions()).toBe(1)
    return address
  }

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    holder.db = database
    setPdsOAuthEnv({ spaces: { enabled: true, allowDids: [DID] } })
    await database.createServedDomain({
      domain: TEST_DOMAIN,
      status: 'on',
      blueskyHostingPolicy: 'everyone',
      blueskyClientSignIn: true
    })
    await database.createAccount({
      email: `probe@${TEST_DOMAIN}`,
      username: 'probe',
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: 'priv-probe',
      publicKey: 'pub-probe'
    })
    actor = await database.getActorFromUsername({
      username: 'probe',
      domain: TEST_DOMAIN
    })
    signingKey = await Secp256k1Keypair.create({ exportable: true })
    await createPdsRepo(database, {
      did: DID,
      actorId: actor!.id,
      domain: TEST_DOMAIN,
      handle: HANDLE,
      signingKey
    })
    const { setServedDomainsForTests } =
      await import('@/lib/services/domains/servedDomainSnapshot')
    setServedDomainsForTests([TEST_DOMAIN])
  })

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'spaces-probe-'))
    sessionFile = path.join(directory, 'session.json')
    publishKem = true
    printed = []
    signals = []
    requested = []
    respond = () => null
    holder.blobs = path.join(directory, 'blobs')
    vi.mocked(getServerAuthSession).mockResolvedValue({
      user: { email: `probe@${TEST_DOMAIN}` }
    } as never)
    vi.mocked(getActorFromSession).mockResolvedValue(actor as never)
  })

  afterEach(async () => {
    await db.deleteFrom('pds_oauth_sessions').execute()
    fs.rmSync(directory, { recursive: true, force: true })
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

  it('signs in, passes every step, leaves no space behind and prints no secret', async () => {
    const address = await signIn()
    expect(fs.statSync(sessionFile).mode & 0o777).toBe(0o600)
    expect(fs.readdirSync(directory)).toEqual(['session.json'])

    // The account gets its KEM key with its first space, and publishes it.
    await probe('run')
    // What the probe says it uploaded is stored, until its space goes.
    const blobs = () => database.getPdsBlobUsage({ did: DID })
    const stored = { before: await blobs(), during: await blobs() }
    const { deletePdsSpace } = database
    const deletion = vi
      .spyOn(database, 'deletePdsSpace')
      .mockImplementation(async (params) => {
        // The first of its spaces is the one with the blob.
        if (deletion.mock.calls.length === 1) stored.during = await blobs()
        return deletePdsSpace(params)
      })
    const code = await probe('run')
    deletion.mockRestore()
    expect(stored.before.totalBytes).toBe(0)
    expect(stored.during.totalBytes).toBeGreaterThan(0)
    expect(await blobs()).toEqual(stored.before)
    expect(printed.filter((line) => line.startsWith('FAIL'))).toEqual([])
    expect(code).toBe(0)
    expect(printed).toEqual([
      'ok    read the public repo',
      'ok    createSpace',
      'ok    uploadBlob',
      'ok    applyWrites',
      'ok    getDelegationToken',
      'ok    authorizeSpaceSync',
      'ok    a replayed delegation token is refused',
      'ok    a request with no delegation token is refused',
      'ok    listRecords with the credential',
      'ok    getRecord with a verified MAC',
      'ok    getRepo with a verified MAC',
      'ok    getLatestCommit with a verified MAC',
      'ok    listWriters',
      'ok    a publicRead space is read with no delegation token',
      'ok    the public repo shows nothing new',
      'ok    delete the probe’s spaces',
      'ok    the deleted space says so',
      'All steps passed'
    ])
    expect((await database.listPdsSpaces({ did: DID })).spaces).toEqual([])
    for (const { url } of requested) {
      expect([TEST_ISSUER, 'https://plc.directory']).toContain(url.origin)
    }

    const file = JSON.parse(fs.readFileSync(sessionFile, 'utf8'))
    const { tokenSet, dpopJwk } = file.session[DID]
    const output = printed.join('\n')
    for (const secret of [
      tokenSet.access_token,
      tokenSet.refresh_token,
      dpopJwk.d,
      new URL(address).searchParams.get('code')
    ]) {
      expect(secret).toEqual(expect.any(String))
      expect(output).not.toContain(secret)
    }

    expect(await probe('sign-out')).toBe(0)
    expect(printed).toEqual(['Signed out'])
    expect(await oauthSessions()).toBe(0)
    expect(fs.existsSync(sessionFile)).toBe(false)
    expect(await probe('run')).toBe(1)
    expect(printed).toEqual(['Sign in first'])
  })

  it('reports a failed step, still cleans up, and says when the KEM key is not published', async () => {
    await signIn()
    publishKem = false
    expect(await probe('run')).toBe(1)
    expect(printed).toContain(
      'FAIL  getRepo with a verified MAC: The DID document lists no #atproto_kem key: publish it first'
    )
    expect(printed).toContain('ok    listRecords with the credential')
    expect(printed.at(-1)).toBe('3 step(s) failed')
    expect((await database.listPdsSpaces({ did: DID })).spaces).toEqual([])

    // A key that is not the one the server answers with is a failure too.
    publishKem = true
    const kem = vi
      .spyOn(database, 'getPdsRepoKemKey')
      .mockImplementationOnce(async () => ({
        kemKey: '',
        kemKeyDid: (await P256Keypair.create()).did(),
        kemPublishedAt: null
      }))
    expect(await probe('run')).toBe(1)
    kem.mockRestore()
    expect(
      printed.filter((line) => /^FAIL {2}get(?:Repo|Record|Latest)/.test(line))
    ).toHaveLength(3)
  })

  it('keeps the session file, and says so, until the server ends the session', async () => {
    await signIn()
    const stored = fs.readFileSync(sessionFile, 'utf8')
    let asks = 0
    for (const [reply, status] of [
      [async () => new Response('{}', { status: 503 }), '503'],
      [
        async () => {
          throw new TypeError('no network')
        },
        'no answer'
      ]
    ] as const) {
      respond = (path) => {
        if (!path.endsWith('/revoke')) return null
        // Whole while the server is asked, so a stopped probe loses nothing.
        expect(fs.readFileSync(sessionFile, 'utf8')).toBe(stored)
        asks += 1
        return reply()
      }
      expect(await probe('sign-out')).toBe(1)
      expect(printed).toEqual([
        expect.stringMatching(
          `^The server did not end the session \\(${status}\\)\\. .*Signed-in apps`
        )
      ])
      expect(await oauthSessions()).toBe(1)
      expect(fs.readFileSync(sessionFile, 'utf8')).toBe(stored)
      expect(fs.statSync(sessionFile).mode & 0o777).toBe(0o600)
    }
    expect(asks).toBeGreaterThanOrEqual(2)
    // Only the last answer counts: a server may ask for a DPoP nonce first.
    let asked = false
    respond = (path) => {
      if (asked || !path.endsWith('/revoke')) return null
      asked = true
      return Promise.resolve(
        Response.json(
          { error: 'use_dpop_nonce' },
          { status: 400, headers: { 'dpop-nonce': 'fresh' } }
        )
      )
    }
    expect(await probe('sign-out')).toBe(0)
    expect(asked).toBe(true)
    expect(await oauthSessions()).toBe(0)
    expect(await probe('sign-out')).toBe(1)
    expect(printed).toEqual(['There is no session file'])
  })

  it('refuses a sign-in as another account, and ends it', async () => {
    await probe('sign-in', ['--handle', HANDLE])
    expect(printed.at(-2)).toMatch(/within 5 minutes.*within 1 minute/)
    const address = await approve(printed.at(-1)!)
    expect(await oauthSessions()).toBe(0)
    let issued = 0
    const token = routes['/api/atproto-oauth/token']
    routes['/api/atproto-oauth/token'] = async (req, context) => {
      const response = await token(req, context)
      if (!response.ok) return response
      issued = await oauthSessions()
      return Response.json({ ...(await response.json()), sub: OTHER })
    }
    try {
      expect(await probe('finish', [], address)).toBe(1)
    } finally {
      routes['/api/atproto-oauth/token'] = token
    }
    expect(printed).toEqual([
      expect.stringMatching(
        /^Failed: OAuthCallbackError: Signed in as another account\. .*check Signed-in apps in that account’s settings$/
      )
    ])
    expect(issued).toBe(1)
    expect(await oauthSessions()).toBe(0)
    expect(JSON.parse(fs.readFileSync(sessionFile, 'utf8')).session).toEqual({})
  })

  it('does not ask after a space it could not create', async () => {
    await signIn()
    const create = vi
      .spyOn(database, 'createPdsSpace')
      .mockRejectedValue(new Error('no'))
    expect(await probe('run')).toBe(1)
    create.mockRestore()
    expect(printed).toEqual([
      'ok    read the public repo',
      expect.stringMatching(/^FAIL {2}createSpace: 500/),
      'ok    delete the probe’s spaces',
      '1 step(s) failed'
    ])
  })

  it('limits the time of the library’s requests, and says what an error was', async () => {
    const clock = new AbortController()
    const limit = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(clock.signal)
    for (const [reply, said] of [
      [
        async () => {
          throw new DOMException('at a secret address', 'TimeoutError')
        },
        /^Failed: \w+: TimeoutError$/
      ],
      [
        async () =>
          Response.json(
            {
              error: 'invalid_client',
              error_description: 'secret'
            },
            { status: 400 }
          ),
        /^Failed: \w+: invalid_client$/
      ],
      [
        async () => Response.json({ error: 'Secret code!' }, { status: 400 }),
        /^Failed: \w+$/
      ]
    ] as const) {
      respond = (path) => (path.endsWith('/par') ? reply() : null)
      expect(await probe('sign-in', ['--handle', HANDLE])).toBe(1)
      expect(printed.at(-1)).toMatch(said)
      expect(printed.join('\n')).not.toMatch(/secret/i)
    }
    expect(new Set(limit.mock.calls.flat())).toEqual(new Set([30_000]))
    limit.mockRestore()
    expect(signals.length).toBeGreaterThanOrEqual(3)
    clock.abort()
    expect(signals.every((signal) => signal.aborted)).toBe(true)
  })

  it('refuses an uploadBlob answer that is not the blob it sent', async () => {
    await signIn()
    for (const blob of [
      undefined,
      'blob',
      { ref: { $link: 'bafy' }, mimeType: 'text/plain', size: 1 }
    ]) {
      respond = (path) =>
        path.endsWith('uploadBlob')
          ? Promise.resolve(Response.json({ blob }))
          : null
      expect(await probe('run')).toBe(1)
      expect(printed).toContain(
        'FAIL  uploadBlob: The answer is not the blob that was sent'
      )
      expect((await database.listPdsSpaces({ did: DID })).spaces).toEqual([])
    }
  })

  it('sends nothing until the account’s own handle is given back', async () => {
    expect(await probe('sign-in')).toBe(1)
    expect(printed).toContain(`Handle:  ${HANDLE}`)
    expect(printed.at(-1)).toMatch(/^Nothing was sent\./)
    expect(await probe('sign-in', ['--handle', 'someone.else'])).toBe(1)
    expect(printed.at(-1)).toMatch(/^Nothing was sent\./)
    expect(requested.map(({ url }) => url.origin)).toEqual([
      'https://plc.directory',
      'https://plc.directory'
    ])
    expect(fs.existsSync(sessionFile)).toBe(false)
  })

  it('refuses a session file of another DID, or one others can read', async () => {
    const file = (content: unknown, mode = 0o600) => {
      fs.rmSync(sessionFile, { force: true })
      fs.writeFileSync(sessionFile, JSON.stringify(content), { mode })
      fs.chmodSync(sessionFile, mode)
    }
    file({ did: OTHER, state: {}, session: {} })
    for (const command of ['run', 'finish', 'sign-out']) {
      expect(await probe(command)).toBe(1)
      expect(printed).toEqual(['The session file belongs to another DID'])
    }
    expect(await probe('sign-in', ['--handle', HANDLE])).toBe(1)
    for (const content of [
      null,
      [],
      { did: DID },
      { did: DID, state: 'x', session: {} },
      { did: DID, state: {}, session: [] }
    ]) {
      file(content)
      expect(await probe('run')).toBe(1)
      expect(printed).toEqual(['The session file is not one this probe wrote'])
    }
    file({ did: DID, state: {}, session: {} }, 0o644)
    expect(await probe('run')).toBe(1)
    expect(printed).toEqual([
      'The session file must be a file only you can read'
    ])
    expect(
      requested.every(({ url }) => url.origin === 'https://plc.directory')
    ).toBe(true)
  })

  it('refuses a space that is not one of its own', () => {
    assertProbeSpace(DID, `at:space/${DID}/${SPACE_TYPE}/probe-1`)
    for (const space of [
      `at:space/${OTHER}/${SPACE_TYPE}/probe-1`,
      `at:space/${DID}/com.example.space/probe-1`,
      `at:space/${DID}/${SPACE_TYPE}/family`,
      'nonsense',
      undefined
    ]) {
      expect(() => assertProbeSpace(DID, space)).toThrow(/^Refused/)
    }
  })

  it('takes only the address of its own sign-in, and its own arguments', async () => {
    expect(await probe('finish', [], 'http://127.0.0.1/callback?code=x')).toBe(
      1
    )
    expect(printed).toEqual(['No sign-in was started with this session file'])
    await probe('sign-in', ['--handle', HANDLE])
    for (const input of ['junk', 'https://evil.example/callback?code=x']) {
      expect(await probe('finish', [], input)).toBe(1)
    }
    expect(await probe('finish', [], 'http://127.0.0.1/callback?code=x')).toBe(
      1
    )
    expect(printed).toEqual(['Failed: OAuthCallbackError'])
    expect(await probe('delete-everything')).toBe(1)
    expect(printed[0]).toMatch(/^Usage/)
  })
})
