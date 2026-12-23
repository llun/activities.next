/**
 * Checks atproto Spaces on a live PDS from outside, as an app and a sync
 * service: creates a space, writes to it, trades a delegation token for a space
 * credential, reads the space back with the credential, verifies every MAC with
 * the KEM key the PLC directory lists, reads a second space that is open to all
 * with no delegation token, and deletes both again.
 *
 * IT CHANGES THE ACCOUNT IT IS POINTED AT, so it only ever works on a test
 * account, and refuses anything it was not told about twice:
 *   - `sign-in` prints the account's handle and stops; it goes on only when
 *     that handle is given back with `--handle`;
 *   - the session file belongs to one DID; every command must name it, and a
 *     sign-in as another account is refused and revoked;
 *   - the sign-in asks for one space type (SPACE_TYPE) and plain-text blobs
 *     (one goes into the space), and every space call is checked before it is
 *     sent: only the methods below, only a space of that DID and type whose key
 *     starts with `probe-`.
 *
 * It prints step names, statuses and error names, never a token, credential,
 * key or record. The session file holds a live session: it is created with mode
 * 0600 and refused when others can read it, so keep it in a directory only you
 * can write. `sign-out` ends the session.
 *
 * Usage (Node runs it as it is: `scripts/run.cjs` cannot load the ESM-only
 * atproto packages):
 *   node scripts/maintenance/spacesProbe.ts sign-in --did <did> --session-file <path> [--handle <handle>]
 *   node scripts/maintenance/spacesProbe.ts finish --did <did> --session-file <path> < address.txt
 *   node scripts/maintenance/spacesProbe.ts run --did <did> --session-file <path>
 *   node scripts/maintenance/spacesProbe.ts sign-out --did <did> --session-file <path>
 *
 * `sign-in` prints a link, good for 5 minutes. The account's owner opens it,
 * approves, and hands back the `http://127.0.0.1/...` address the browser ends
 * on (the page itself does not load); `finish` reads it from standard input
 * within a minute. If either expired, run `sign-in` again.
 * Behind a proxy set NODE_USE_ENV_PROXY=1.
 */
import { P256Keypair } from '@atproto/crypto'
import { jsonToLex } from '@atproto/lex-json'
import {
  NodeOAuthClient,
  type OAuthSession,
  requestLocalLock
} from '@atproto/oauth-client-node'
import { buildAtprotoLoopbackClientMetadata } from '@atproto/oauth-types'
import {
  COMMIT_MAC_PROFILE,
  type MacProfile,
  RECORD_MAC_PROFILE,
  createSpaceSigHeaders,
  encapsulate,
  formatMacRequest,
  verifyCommitMac,
  verifyRecord,
  verifyRepoStarFull,
  verifySpaceToken
} from '@atproto/space'
import { SpaceRef } from '@atproto/syntax'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'

const PLC_DIRECTORY = 'https://plc.directory'
export const SPACE_TYPE = 'dev.llun.spacestest.space'
const COLLECTION = 'dev.llun.spacestest.record'
const SKEY_PREFIX = 'probe-'
const BLOB_TYPE = 'text/plain'
const REDIRECT_URI = 'http://127.0.0.1/callback'
// The collection and each `manage` are named: a bare `space:` permission takes
// its collections from the type's published lexicon and grants no management.
const SCOPE = `atproto blob:${BLOB_TYPE} space:${SPACE_TYPE}?collection=${COLLECTION}&manage=create&manage=update&manage=delete`
const POLICY = { $type: 'com.atproto.personalspace.policy' }
// Anyone reads a space under it: only the probe's own text goes in.
const PUBLIC_POLICY = {
  $type: 'com.atproto.memberspace.policy',
  publicRead: true
}
const REQUEST_TIMEOUT_MS = 30_000

type Did = `did:${string}:${string}`
type DidKey = `did:key:${string}`
type Json = Record<string, unknown>

/** A refusal or a failed check, whose message is safe to print. */
export class ProbeError extends Error {
  name = 'ProbeError'
}

// What an error says that is safe to print: the probe's own refusal, the kind of
// a DOMException (`TimeoutError`), or the code an OAuth server answered with.
const reasonOf = (error: Error): string | null => {
  if (error instanceof ProbeError) return error.message
  if (error instanceof DOMException) return error.name
  const { error: answered, params } = error as {
    error?: unknown
    params?: unknown
  }
  const code =
    answered ?? (params instanceof URLSearchParams ? params.get('error') : null)
  return typeof code === 'string' && /^[a-z_]{1,64}$/.test(code) ? code : null
}

// Never another error's message, which can quote what it was handling: its
// class, and the first reason found in it or behind it.
const describeError = (error: unknown): string => {
  if (!(error instanceof Error)) return 'unknown error'
  if (error instanceof ProbeError || error instanceof DOMException) {
    return reasonOf(error) as string
  }
  const name = error.constructor.name
  let cause: unknown = error
  while (cause instanceof Error) {
    const reason = reasonOf(cause)
    if (reason) return `${name}: ${reason}`
    cause = cause.cause
  }
  return name
}

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export type ProbeIo = {
  fetch: typeof globalThis.fetch
  print: (line: string) => void
  /** Standard input, for `finish`. */
  readInput: () => Promise<string>
}

export type ProbeOptions = {
  did: string
  sessionFile: string
  /** `sign-in`: the handle the DID was shown to have. */
  handle?: string
}

// --- The account ------------------------------------------------------------

type Identity = {
  did: Did
  handle: string | null
  pds: string
  signingKey: DidKey
  kemKey: DidKey | null
}

const readIdentity = async (io: ProbeIo, did: string): Promise<Identity> => {
  if (!/^did:plc:[a-z2-7]{24}$/.test(did)) {
    throw new ProbeError('--did must be a did:plc')
  }
  const response = await io.fetch(`${PLC_DIRECTORY}/${did}/data`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  if (!response.ok) {
    throw new ProbeError(`The PLC directory answered ${response.status}`)
  }
  const data = (await response.json()) as {
    did?: string
    alsoKnownAs?: string[]
    verificationMethods?: Record<string, string>
    services?: Record<string, { endpoint?: string }>
  }
  const endpoint = data.services?.atproto_pds?.endpoint
  const signingKey = data.verificationMethods?.atproto
  if (data.did !== did || !endpoint?.startsWith('https://') || !signingKey) {
    throw new ProbeError('The DID has no https PDS and signing key')
  }
  return {
    did: did as Did,
    handle:
      data.alsoKnownAs
        ?.find((name) => name.startsWith('at://'))
        ?.slice('at://'.length) ?? null,
    pds: new URL(endpoint).origin,
    signingKey: signingKey as DidKey,
    kemKey: (data.verificationMethods?.atproto_kem as DidKey) ?? null
  }
}

// --- The session file -------------------------------------------------------

type SessionFile = {
  did: string
  state: Record<string, unknown>
  session: Record<string, unknown>
}

const readSessionFile = (file: string, did: string): SessionFile | null => {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return null
  if (!stat.isFile() || (stat.mode & 0o077) !== 0) {
    throw new ProbeError('The session file must be a file only you can read')
  }
  let stored: SessionFile | null
  try {
    stored = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    // Not the parser's error, which quotes the file.
    throw new ProbeError('The session file is not valid JSON')
  }
  if (!stored?.did || !isObject(stored.state) || !isObject(stored.session)) {
    throw new ProbeError('The session file is not one this probe wrote')
  }
  if (stored.did !== did) {
    throw new ProbeError('The session file belongs to another DID')
  }
  return stored
}

// Written beside the file and renamed over it: never readable by others, and
// never half written.
const writeSessionFile = (file: string, content: SessionFile) => {
  const temporary = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${crypto.randomBytes(6).toString('hex')}`
  )
  try {
    fs.writeFileSync(temporary, JSON.stringify(content), {
      mode: 0o600,
      flag: 'wx'
    })
    fs.renameSync(temporary, file)
  } finally {
    fs.rmSync(temporary, { force: true })
  }
}

const createClient = (
  io: ProbeIo,
  identity: Identity,
  sessionFile: string,
  { keepSession = false }: { keepSession?: boolean } = {}
): NodeOAuthClient => {
  const store = (part: 'state' | 'session') => ({
    get: async (key: string) =>
      readSessionFile(sessionFile, identity.did)?.[part][key] as never,
    set: async (key: string, value: unknown) => {
      const stored = readSessionFile(sessionFile, identity.did) ?? {
        did: identity.did,
        state: {},
        session: {}
      }
      stored[part][key] = value
      writeSessionFile(sessionFile, stored)
    },
    del: async (key: string) => {
      const stored = readSessionFile(sessionFile, identity.did)
      if (!stored) return
      delete stored[part][key]
      writeSessionFile(sessionFile, stored)
    }
  })
  return new NodeOAuthClient({
    clientMetadata: buildAtprotoLoopbackClientMetadata({
      scope: SCOPE,
      redirect_uris: [REDIRECT_URI]
    }),
    // The library's own requests (metadata, PAR, tokens) have no time limit.
    fetch: (input, init) => {
      const signals = [
        AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        input instanceof Request ? input.signal : null,
        init?.signal
      ].filter((signal) => signal instanceof AbortSignal)
      return io.fetch(input, { ...init, signal: AbortSignal.any(signals) })
    },
    // Knows the one DID, as the directory describes it.
    identityResolver: {
      resolve: async (input: string) => {
        if (input !== identity.did) {
          throw new ProbeError(
            'Signed in as another account. The server was asked to end that session: check Signed-in apps in that account’s settings'
          )
        }
        return {
          did: identity.did,
          handle: identity.handle ?? 'handle.invalid',
          didDoc: {
            '@context': ['https://www.w3.org/ns/did/v1'],
            id: identity.did,
            service: [
              {
                id: '#atproto_pds',
                type: 'AtprotoPersonalDataServer',
                serviceEndpoint: identity.pds
              }
            ]
          }
        }
      }
    } as never,
    stateStore: store('state'),
    sessionStore: {
      ...store('session'),
      // The file stays whole until the server has answered, so stopping the
      // probe in between loses no live session.
      ...(keepSession ? { del: async () => {} } : {})
    },
    requestLock: requestLocalLock
  })
}

// --- Signing in and out -----------------------------------------------------

export const signIn = async (
  io: ProbeIo,
  { did, sessionFile, handle }: ProbeOptions
): Promise<void> => {
  const identity = await readIdentity(io, did)
  readSessionFile(sessionFile, did)
  io.print(`Account: ${did}`)
  io.print(`Handle:  ${identity.handle ?? '(none)'}`)
  io.print(`PDS:     ${identity.pds}`)
  if (!identity.handle || handle !== identity.handle) {
    throw new ProbeError(
      handle === undefined
        ? 'Nothing was sent. This probe writes to the account: if it is the test account, run this again with --handle and the handle above'
        : 'Nothing was sent. --handle is not the handle of this DID'
    )
  }
  const url = await createClient(io, identity, sessionFile).authorize(did, {
    scope: SCOPE
  })
  io.print(
    'Open this link within 5 minutes and approve, then give `finish` the address it ends on within 1 minute. If either expired, run sign-in again.'
  )
  io.print(url.toString())
}

export const finishSignIn = async (
  io: ProbeIo,
  { did, sessionFile }: ProbeOptions
): Promise<void> => {
  const identity = await readIdentity(io, did)
  if (!readSessionFile(sessionFile, did)) {
    throw new ProbeError('No sign-in was started with this session file')
  }
  let address: URL
  try {
    address = new URL((await io.readInput()).trim())
  } catch {
    throw new ProbeError('Standard input is not an address')
  }
  if (address.origin + address.pathname !== REDIRECT_URI) {
    throw new ProbeError(`The address does not start with ${REDIRECT_URI}`)
  }
  const client = createClient(io, identity, sessionFile)
  // Another account's session is refused, and ended, by the client: its
  // identity resolver knows only this DID.
  await client.callback(address.searchParams)
  io.print(`Signed in as ${identity.handle ?? did}`)
}

export const signOut = async (
  io: ProbeIo,
  { did, sessionFile }: ProbeOptions
): Promise<void> => {
  const identity = await readIdentity(io, did)
  const stored = readSessionFile(sessionFile, did)
  if (!stored) throw new ProbeError('There is no session file')
  if (stored.session[did]) {
    // The client hides a failed revocation, so its answer is read here: the last
    // POST's, as the first may ask for a nonce.
    let status: number | null = null
    const fetch: ProbeIo['fetch'] = async (input, init) => {
      const post =
        (input instanceof Request ? input.method : init?.method) === 'POST'
      if (post) status = null
      const response = await io.fetch(input, init)
      if (post) status = response.status
      return response
    }
    await createClient({ ...io, fetch }, identity, sessionFile, {
      keepSession: true
    })
      .revoke(did as Did)
      .catch(() => {})
    if (status !== 200) {
      throw new ProbeError(
        `The server did not end the session (${status ?? 'no answer'}). The session file is kept: run sign-out again, or end the session under Signed-in apps in the account’s settings and delete the file`
      )
    }
  }
  fs.rmSync(sessionFile, { force: true })
  io.print('Signed out')
}

// --- The calls --------------------------------------------------------------

const SESSION_METHODS: Record<string, 'GET' | 'POST'> = {
  createSpace: 'POST',
  applyWrites: 'POST',
  deleteSpace: 'POST',
  listSpaces: 'GET',
  getDelegationToken: 'GET'
}

/** Refuses anything but one of the probe's own spaces on `did`. */
export const assertProbeSpace = (did: string, space: unknown): void => {
  let ref: SpaceRef
  try {
    ref = SpaceRef.parse(String(space))
  } catch {
    throw new ProbeError('Refused: not a space')
  }
  if (
    ref.spaceDid !== did ||
    ref.spaceType !== SPACE_TYPE ||
    !ref.skey.startsWith(SKEY_PREFIX)
  ) {
    throw new ProbeError('Refused: not one of this probe’s own spaces')
  }
}

const assertProbeCall = (did: string, name: string, input: Json): void => {
  if (!Object.hasOwn(SESSION_METHODS, name)) {
    throw new ProbeError(`Refused: ${name} is not a method of this probe`)
  }
  if (name === 'createSpace') {
    assertProbeSpace(did, `at:space/${did}/${input.spaceType}/${input.skey}`)
  } else if (name === 'listSpaces') {
    if (input.spaceDid !== did || input.spaceType !== SPACE_TYPE) {
      throw new ProbeError('Refused: lists only its own space type')
    }
  } else {
    assertProbeSpace(did, input.space)
  }
  if (input.repo !== undefined && input.repo !== did) {
    throw new ProbeError('Refused: another account’s repo')
  }
}

type Answer = {
  status: number
  headers: Headers
  bytes: Uint8Array
  body: Json
}

const toAnswer = async (response: Response): Promise<Answer> => {
  const bytes = new Uint8Array(await response.arrayBuffer())
  let body: Json = {}
  if (response.headers.get('content-type')?.includes('json')) {
    try {
      body = JSON.parse(Buffer.from(bytes).toString('utf8')) as Json
    } catch {
      throw new ProbeError(`${response.status} with a body that is not JSON`)
    }
  }
  return { status: response.status, headers: response.headers, bytes, body }
}

const errorName = ({ status, body }: Answer) =>
  `${status} ${typeof body.error === 'string' ? body.error.slice(0, 64) : ''}`.trim()

const expectOk = (answer: Answer): Answer => {
  if (answer.status !== 200) throw new ProbeError(errorName(answer))
  return answer
}

const expectError = (answer: Answer, name: string): void => {
  if (answer.body.error !== name) {
    throw new ProbeError(`Expected ${name}, got ${errorName(answer)}`)
  }
}

const check = (condition: boolean, message: string): void => {
  if (!condition) throw new ProbeError(message)
}

const query = (params: Json) =>
  new URLSearchParams(
    Object.entries(params).map(([key, value]) => [key, String(value)])
  )

const callAsApp = async (
  session: OAuthSession,
  name: string,
  input: Json
): Promise<Answer> => {
  assertProbeCall(session.did, name, input)
  const method = SESSION_METHODS[name]
  const target = `/xrpc/com.atproto.space.${name}`
  return toAnswer(
    await session.fetchHandler(
      method === 'GET' ? `${target}?${query(input)}` : target,
      {
        method,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        ...(method === 'POST'
          ? {
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(input)
            }
          : {})
      }
    )
  )
}

// A blob of no space or record until a record names it. Its text is this run's
// own, so no public record has the same blob.
const uploadBlob = async (
  session: OAuthSession,
  text: string
): Promise<unknown> => {
  const answer = await session.fetchHandler(
    '/xrpc/com.atproto.repo.uploadBlob',
    {
      method: 'POST',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { 'content-type': BLOB_TYPE },
      body: text
    }
  )
  const { blob } = expectOk(await toAnswer(answer)).body
  check(
    isObject(blob) &&
      isObject(blob.ref) &&
      typeof blob.ref.$link === 'string' &&
      blob.mimeType === BLOB_TYPE &&
      blob.size === Buffer.byteLength(text),
    'The answer is not the blob that was sent'
  )
  return blob
}

// A public call, or one that authenticates in its own headers or body.
const callPds = async (
  io: ProbeIo,
  identity: Identity,
  nsid: string,
  {
    params = {},
    headers = {},
    body
  }: { params?: Json; headers?: Record<string, string>; body?: Json }
): Promise<Answer> =>
  toAnswer(
    await io.fetch(`${identity.pds}/xrpc/${nsid}?${query(params)}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        ...headers,
        ...(body ? { 'content-type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
  )

// --- The probe --------------------------------------------------------------

/** Runs every step and answers how many failed. */
export const runProbe = async (
  io: ProbeIo,
  { did, sessionFile }: ProbeOptions
): Promise<number> => {
  const identity = await readIdentity(io, did)
  if (!readSessionFile(sessionFile, did)) {
    throw new ProbeError('Sign in first')
  }
  const session = await createClient(io, identity, sessionFile).restore(
    did as Did
  )

  let failures = 0
  const step = async <T>(
    name: string,
    run: () => Promise<T>
  ): Promise<T | null> => {
    try {
      const result = await run()
      io.print(`ok    ${name}`)
      return result
    } catch (error) {
      failures += 1
      io.print(`FAIL  ${name}: ${describeError(error)}`)
      return null
    }
  }
  const asApp = (name: string, input: Json) => callAsApp(session, name, input)

  const readPublicRepo = async () => {
    const [latest, blobs] = await Promise.all(
      ['com.atproto.sync.getLatestCommit', 'com.atproto.sync.listBlobs'].map(
        (nsid) => callPds(io, identity, nsid, { params: { did } })
      )
    )
    return JSON.stringify([expectOk(latest).body, expectOk(blobs).body])
  }

  const deleteProbeSpaces = async () => {
    // From the start each time: a deleted space leaves the listing. Bounded, in
    // case one does not.
    for (let page = 0; page < 10; page += 1) {
      const { body } = expectOk(
        await asApp('listSpaces', {
          spaceDid: did,
          spaceType: SPACE_TYPE,
          limit: 100
        })
      )
      const spaces = (body.spaces as { space: string }[])
        .map(({ space }) => space)
        .filter((space) => SpaceRef.parse(space).skey.startsWith(SKEY_PREFIX))
      if (spaces.length === 0) return
      for (const space of spaces) {
        expectOk(await asApp('deleteSpace', { space }))
      }
    }
    throw new ProbeError('Deleted spaces are still listed')
  }

  const before = await step('read the public repo', readPublicRepo)

  const skey = `${SKEY_PREFIX}${crypto.randomBytes(8).toString('hex')}`
  const space = `at:space/${did}/${SPACE_TYPE}/${skey}`
  const reader = await P256Keypair.create()
  const authorize = (delegationToken?: string, of = space) =>
    callPds(io, identity, 'com.atproto.space.authorizeSpaceSync', {
      body: { space: of, credentialKey: reader.did(), delegationToken }
    })
  const readAs = async (
    credential: unknown,
    name: string,
    params: Json,
    headers: Record<string, string> = {}
  ) => {
    const signed = await createSpaceSigHeaders({
      authorization: `Atproto-Space-Credential ${credential as string}`,
      audience: did as Did,
      keypair: reader
    })
    return expectOk(
      await callPds(io, identity, `com.atproto.space.${name}`, {
        params,
        headers: { ...signed.headers, ...headers }
      })
    )
  }
  const delegate = async () =>
    expectOk(await asApp('getDelegationToken', { space })).body.token as string

  let created: boolean | null = false
  const probe = async () => {
    created = await step('createSpace', async () => {
      const { body } = expectOk(
        await asApp('createSpace', {
          spaceType: SPACE_TYPE,
          skey,
          policy: POLICY
        })
      )
      check(body.space === space, 'Another space was created')
      return true
    })
    if (!created) return

    const blob = await step('uploadBlob', () => uploadBlob(session, skey))
    await step('applyWrites', async () => {
      expectOk(
        await asApp('applyWrites', {
          space,
          repo: did,
          validate: false,
          writes: ['one', 'two'].map((rkey) => ({
            $type: 'com.atproto.space.applyWrites#create',
            collection: COLLECTION,
            rkey,
            value: { $type: COLLECTION, text: rkey, ...(blob ? { blob } : {}) }
          }))
        })
      )
    })

    const delegation = await step('getDelegationToken', delegate)
    if (!delegation) return
    const authorized = await step('authorizeSpaceSync', async () => {
      const { body } = expectOk(await authorize(delegation))
      const credential = body.credential as string
      await verifySpaceToken('credential', credential, {
        sub: space as never,
        getSigningKey: async () => identity.signingKey
      })
      return { credential, spaceRev: body.spaceRev as string }
    })
    await step('a replayed delegation token is refused', async () =>
      expectError(await authorize(delegation), 'InvalidDelegationToken')
    )
    await step('a request with no delegation token is refused', async () =>
      expectError(await authorize(), 'SpaceNotFound')
    )
    if (!authorized) return

    const read = async (name: string, params: Json, profile?: MacProfile) => {
      if (profile && !identity.kemKey) {
        throw new ProbeError(
          'The DID document lists no #atproto_kem key: publish it first'
        )
      }
      const mac = profile ? await encapsulate(identity.kemKey!) : null
      const answer = await readAs(
        authorized.credential,
        name,
        { space, ...params },
        mac && profile
          ? { 'accept-signature': formatMacRequest(profile, mac.keyShare) }
          : {}
      )
      return { ...answer, mac: mac! }
    }

    await step('listRecords with the credential', async () => {
      const { body } = await read('listRecords', { repo: did })
      check((body.records as unknown[]).length === 2, 'Expected two records')
    })
    await step('getRecord with a verified MAC', async () => {
      const { body, headers, mac } = await read(
        'getRecord',
        { repo: did, collection: COLLECTION, rkey: 'one' },
        RECORD_MAC_PROFILE
      )
      await verifyRecord(jsonToLex(body as never) as never, {
        ...mac,
        headers,
        uri: `${space}/${did}/${COLLECTION}/one` as never
      })
    })
    await step('getRepo with a verified MAC', async () => {
      const { bytes, headers, mac } = await read(
        'getRepo',
        { repo: did },
        COMMIT_MAC_PROFILE
      )
      const repo = await verifyRepoStarFull([bytes], {
        ...mac,
        headers,
        space: space as never,
        repo: did as Did
      })
      check(repo.records.length === 2, 'Expected two records')
    })
    const commit = await step(
      'getLatestCommit with a verified MAC',
      async () => {
        const { body, headers, mac } = await read(
          'getLatestCommit',
          { repo: did },
          COMMIT_MAC_PROFILE
        )
        verifyCommitMac(jsonToLex(body.commit as never) as never, {
          ...mac,
          headers
        })
        return body.commit as { rev: string; data: unknown }
      }
    )
    await step('listWriters', async () => {
      const { body } = await read('listWriters', {})
      const [writer, ...others] = body.repos as Json[]
      check(
        others.length === 0 && writer?.repo === did,
        'Expected the account as the only writer'
      )
      check(
        writer.spaceRev === authorized.spaceRev,
        'The writer is not at the space’s revision'
      )
      if (commit) {
        check(
          writer.repoRev === commit.rev &&
            JSON.stringify(writer.data) === JSON.stringify(commit.data),
          'The writer is not at the latest commit'
        )
      }
    })
    await step(
      'a publicRead space is read with no delegation token',
      async () => {
        const open = `${space}-public`
        expectOk(
          await asApp('createSpace', {
            spaceType: SPACE_TYPE,
            skey: `${skey}-public`,
            policy: PUBLIC_POLICY
          })
        )
        expectOk(
          await asApp('applyWrites', {
            space: open,
            repo: did,
            validate: false,
            writes: [
              {
                $type: 'com.atproto.space.applyWrites#create',
                collection: COLLECTION,
                rkey: 'open',
                value: { $type: COLLECTION, text: 'open' }
              }
            ]
          })
        )
        const { body } = expectOk(await authorize(undefined, open))
        const { body: read } = await readAs(body.credential, 'listRecords', {
          space: open,
          repo: did
        })
        check((read.records as unknown[]).length === 1, 'Expected one record')
      }
    )
    if (before) {
      await step('the public repo shows nothing new', async () =>
        check((await readPublicRepo()) === before, 'The public repo changed')
      )
    }
  }

  try {
    await probe()
  } finally {
    // An earlier run that was cut short may have left one behind.
    await step('delete the probe’s spaces', deleteProbeSpaces)
  }
  if (created) {
    await step('the deleted space says so', async () =>
      expectError(await authorize(), 'SpaceDeleted')
    )
  }
  io.print(failures === 0 ? 'All steps passed' : `${failures} step(s) failed`)
  return failures
}

// --- Command line -----------------------------------------------------------

const COMMANDS: Record<
  string,
  (io: ProbeIo, options: ProbeOptions) => Promise<number | void>
> = {
  'sign-in': signIn,
  finish: finishSignIn,
  run: runProbe,
  'sign-out': signOut
}

export const main = async (io: ProbeIo, args: string[]): Promise<number> => {
  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        did: { type: 'string' },
        'session-file': { type: 'string' },
        handle: { type: 'string' }
      }
    })
    const [name] = positionals
    if (
      positionals.length !== 1 ||
      !Object.hasOwn(COMMANDS, name) ||
      !values.did ||
      !values['session-file']
    ) {
      throw new ProbeError(
        'Usage: spacesProbe.ts sign-in|finish|run|sign-out --did <did> --session-file <path> [--handle <handle>]'
      )
    }
    const failures = await COMMANDS[name](io, {
      did: values.did,
      sessionFile: path.resolve(values['session-file']),
      handle: values.handle
    })
    return failures ? 1 : 0
  } catch (error) {
    io.print(
      error instanceof ProbeError
        ? error.message
        : `Failed: ${describeError(error)}`
    )
    return 1
  }
}

if (process.argv[1]?.endsWith('spacesProbe.ts')) {
  void main(
    {
      fetch: globalThis.fetch,
      print: (line) => console.log(line),
      readInput: async () => {
        let input = ''
        for await (const chunk of process.stdin) input += chunk
        return input
      }
    },
    process.argv.slice(2)
  ).then((code) => process.exit(code))
}
