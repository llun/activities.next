import { TID } from '@atproto/common'
import { Secp256k1Keypair, verifySignature } from '@atproto/crypto'
import { LtHash } from '@atproto/space'
import { SpaceRef } from '@atproto/syntax'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { NOTIFY_SPACE_REPO_UPDATE_JOB_NAME } from '@/lib/jobs/names'
import { notifySpaceRepoUpdateJob } from '@/lib/jobs/notifySpaceRepoUpdateJob'
import {
  TEST_DOMAIN,
  TEST_PDS_HOSTNAME,
  setPdsOAuthEnv
} from '@/lib/services/pds/oauth/fixtures/testSupport'
import {
  PDS_SPACE_REPO_UPDATES_PER_DAY,
  PDS_SPACE_REPO_UPDATES_PER_HOUR
} from '@/lib/services/pds/rateLimit'
import { createPdsRepo } from '@/lib/services/pds/repo'
import { getQueue } from '@/lib/services/queue'
import { NoQueue } from '@/lib/services/queue/noqueue'
import type { JobMessage } from '@/lib/services/queue/type'
import { TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { logger } from '@/lib/utils/logger'
import {
  type SafeRemoteFetchResult,
  safeRemoteFetch
} from '@/lib/utils/safeRemoteFetch'

import {
  applySpaceWrites,
  clearSpaceRecords,
  createPdsSpaceForAccount
} from './repo'

vi.mock('@/lib/services/queue', () => ({ getQueue: vi.fn() }))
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
const METHOD = 'com.atproto.space.notifyRepoUpdate'
const WRITER = 'did:plc:spacenotifywriterwriterw'
const HOSTED = 'did:plc:spacenotifyhostedhostedh'
const UNLISTED = 'did:plc:spacenotifyunlistedunlis'
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

describe('Spaces write notices to an authority', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  const saved = process.env.ACTIVITIES_BLUESKY_PDS
  const savedKeys = process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS
  const publish = vi.fn<(message: JobMessage) => Promise<void>>()
  let signingKey: Secp256k1Keypair
  let authorities = 0

  // Every authority is a did:web of its own: the addresses found outlive a
  // test.
  const newSpace = () => {
    const host = `authority${++authorities}.example`
    return {
      host,
      ref: new SpaceRef(`did:web:${host}`, TYPE as never, 'shared' as never)
    }
  }

  const write = (ref: SpaceRef, rkey = 'one', did = WRITER) =>
    applySpaceWrites(database, {
      did,
      ref,
      writes: [
        {
          action: 'put',
          collection: COLLECTION,
          rkey,
          record: { text: `${rkey} ${Math.random()}` }
        }
      ]
    })

  const copyOf = async (ref: SpaceRef, did = WRITER) =>
    (await database.getPdsSpace({ did, uri: ref.toString() }))!

  const answer = (statusCode: number, body = ''): SafeRemoteFetchResult => ({
    body,
    bodyTruncated: false,
    headers: {},
    statusCode,
    url: ''
  })

  // Each authority's document names its server at `pds.<host>`, which answers
  // a notice with `reply`.
  const authorityAnswers = (reply: () => SafeRemoteFetchResult) =>
    vi.mocked(safeRemoteFetch).mockImplementation(async ({ url }) => {
      const { hostname, pathname } = new URL(url)
      if (pathname !== '/.well-known/did.json') return reply()
      return answer(
        200,
        JSON.stringify({
          id: `did:web:${hostname}`,
          service: [
            {
              id: '#atproto_pds',
              type: 'AtprotoPersonalDataServer',
              serviceEndpoint: `https://pds.${hostname}`
            }
          ]
        })
      )
    })

  const notices = () =>
    vi
      .mocked(safeRemoteFetch)
      .mock.calls.map(([options]) => options)
      .filter(({ url }) => url.includes('/xrpc/'))

  // The one job published since the last call.
  const takeJob = (): JobMessage => {
    expect(publish).toHaveBeenCalledTimes(1)
    const [message] = publish.mock.calls[0]
    publish.mockClear()
    return message
  }

  const run = (message: JobMessage) =>
    notifySpaceRepoUpdateJob(database, message)

  const allow = (allowDids: string[] = [WRITER, HOSTED]) =>
    setPdsOAuthEnv({ spaces: { enabled: true, allowDids } })

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    allow()
    await database.createServedDomain({
      domain: TEST_DOMAIN,
      status: 'on',
      blueskyHostingPolicy: 'everyone',
      blueskyClientSignIn: true
    })
    const { setServedDomainsForTests } =
      await import('@/lib/services/domains/servedDomainSnapshot')
    setServedDomainsForTests([TEST_DOMAIN])
    for (const [username, did] of [
      ['notifywriter', WRITER],
      ['notifyhosted', HOSTED],
      ['notifyunlisted', UNLISTED]
    ]) {
      await database.createAccount({
        email: `${username}@${TEST_DOMAIN}`,
        username,
        passwordHash: TEST_PASSWORD_HASH,
        domain: TEST_DOMAIN,
        privateKey: `priv-${username}`,
        publicKey: `pub-${username}`
      })
      const actor = await database.getActorFromUsername({
        username,
        domain: TEST_DOMAIN
      })
      const key = await Secp256k1Keypair.create({ exportable: true })
      if (did === WRITER) signingKey = key
      await createPdsRepo(database, {
        did,
        actorId: actor!.id,
        domain: TEST_DOMAIN,
        handle: `${username}.${TEST_PDS_HOSTNAME}`,
        signingKey: key
      })
    }
  })

  beforeEach(() => {
    allow()
    publish.mockReset().mockResolvedValue(undefined)
    vi.mocked(getQueue).mockReturnValue({ publish } as never)
    vi.mocked(safeRemoteFetch).mockReset()
    vi.mocked(safeRemoteFetch).mockRejectedValue(new Error('no network'))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  afterAll(async () => {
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
    await testDb.destroy()
  })

  describe('after a commit', () => {
    it('queues one job of ids and a time for an authority elsewhere, and calls nobody', async () => {
      const { ref } = newSpace()
      const before = Date.now()
      await write(ref)
      const { id: spaceId } = await copyOf(ref)
      const message = takeJob()
      expect(message).toEqual({
        id: expect.stringMatching(/^[0-9a-f]{64}$/),
        name: NOTIFY_SPACE_REPO_UPDATE_JOB_NAME,
        data: { spaceId, did: WRITER, firstAttemptAt: expect.any(Number) }
      })
      const { firstAttemptAt } = message.data as { firstAttemptAt: number }
      expect(firstAttemptAt).toBeGreaterThanOrEqual(before)
      expect(firstAttemptAt).toBeLessThanOrEqual(Date.now() + 1)
      expect(safeRemoteFetch).not.toHaveBeenCalled()

      await clearSpaceRecords(database, { did: WRITER, ref })
      expect(takeJob().data).toMatchObject({ spaceId })
      // Nothing was stored, so there is nothing to tell.
      await clearSpaceRecords(database, { did: WRITER, ref })
      expect(publish).not.toHaveBeenCalled()
    })

    it('keeps the commit when the queue refuses the job', async () => {
      const { ref } = newSpace()
      const error = vi.spyOn(logger, 'error').mockReturnValue(undefined)
      publish.mockRejectedValue(new Error('queue down'))
      expect((await write(ref)).rev).toBe((await copyOf(ref)).rev)
      expect(error).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(error.mock.calls)).not.toContain('at:')
    })

    it('queues nothing for an authority hosted here, whose policy decides who it lists', async () => {
      const own = new SpaceRef(WRITER, TYPE as never, 'own' as never)
      await createPdsSpaceForAccount(database, {
        did: WRITER,
        ref: own,
        policy: POLICY
      })
      await write(own)
      const listed = async (ref: SpaceRef) =>
        (
          await database.listPdsSpaceWriters({
            spaceId: (await copyOf(ref, ref.spaceDid)).id
          })
        ).map(({ writerDid }) => writerDid)
      expect(await listed(own)).toEqual([WRITER])

      // A personal space takes its authority alone. The write stands: it is
      // the writer's own repo.
      const theirs = new SpaceRef(HOSTED, TYPE as never, 'theirs' as never)
      await createPdsSpaceForAccount(database, {
        did: HOSTED,
        ref: theirs,
        policy: POLICY
      })
      expect((await write(theirs)).rev).toBe((await copyOf(theirs)).rev)
      expect(await listed(theirs)).toEqual([])

      // Hosted here but not allowed Spaces: nobody hears of it.
      const unserved = new SpaceRef(UNLISTED, TYPE as never, 'x' as never)
      expect((await write(unserved)).rev).toBe((await copyOf(unserved)).rev)
      expect(publish).not.toHaveBeenCalled()
      expect(safeRemoteFetch).not.toHaveBeenCalled()
    })
  })

  describe('the job', () => {
    it('sends the rev and set hash of the moment, signed by the writer for the authority alone', async () => {
      const { host, ref } = newSpace()
      await write(ref)
      const job = takeJob()
      authorityAnswers(() => answer(200))
      await run(job)

      const [notice, ...others] = notices()
      expect(others).toEqual([])
      expect(notice).toMatchObject({
        url: `https://pds.${host}/xrpc/${METHOD}`,
        method: 'POST',
        maxRedirects: 0,
        allowCrossHostRedirects: false,
        maxBodyBytes: 16 * 1024,
        timeoutInMilliseconds: 10_000,
        reuseConnections: false,
        signal: expect.any(AbortSignal)
      })
      const space = await copyOf(ref)
      const digest = Buffer.from(new LtHash(space.setHash!).digest())
      expect(JSON.parse(notice.body as string)).toEqual({
        space: ref.toString(),
        repo: WRITER,
        repoRev: space.rev,
        data: { $bytes: digest.toString('base64').replace(/=+$/, '') }
      })

      const { Authorization: authorization } = notice.headers as Record<
        string,
        string
      >
      const [header, payload, signature] = authorization
        .replace(/^Bearer /, '')
        .split('.')
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString())
      expect(claims).toMatchObject({
        iss: WRITER,
        aud: `did:web:${host}#atproto_pds`,
        lxm: METHOD,
        jti: expect.any(String)
      })
      expect(claims.exp - claims.iat).toBe(60)
      expect(
        await verifySignature(
          signingKey.did(),
          Buffer.from(`${header}.${payload}`),
          Buffer.from(signature, 'base64url')
        )
      ).toBe(true)
      expect(publish).not.toHaveBeenCalled()
    })

    it('is retried after 1 and 10 minutes, then hourly, for a day', async () => {
      const { ref } = newSpace()
      const start = Date.now() + 10_000
      vi.useFakeTimers({ toFake: ['Date'], now: start })
      await write(ref)
      let job = takeJob()
      authorityAnswers(() => answer(503))
      const { firstAttemptAt } = job.data as { firstAttemptAt: number }
      const due: number[] = []
      const ids = new Set([job.id])
      for (;;) {
        await run(job)
        if (publish.mock.calls.length === 0) break
        const next = takeJob()
        expect(next).toEqual({
          ...job,
          id: next.id,
          delaySeconds: expect.any(Number)
        })
        ids.add(next.id)
        vi.setSystemTime(Date.now() + next.delaySeconds! * 1000)
        due.push(Math.round((Date.now() - firstAttemptAt) / MINUTE))
        job = next
        expect(due.length).toBeLessThan(40)
      }
      expect(due).toEqual([
        1,
        11,
        ...Array.from({ length: 23 }, (_, hour) => 11 + 60 * (hour + 1))
      ])
      expect(ids.size).toBe(due.length + 1)
      expect(notices()).toHaveLength(due.length + 1)
      expect(Date.now() - firstAttemptAt).toBeLessThan(DAY)
    })

    it('is tried once where the queue drops delayed jobs', async () => {
      vi.spyOn(logger, 'info').mockReturnValue(undefined)
      const warn = vi.spyOn(logger, 'warn').mockReturnValue(undefined)
      const queue = new NoQueue()
      const handle = vi
        .spyOn(queue, 'handle')
        .mockImplementation((message) => run(message))
      vi.mocked(getQueue).mockReturnValue(queue)
      authorityAnswers(() => answer(503))
      const { ref } = newSpace()
      expect((await write(ref)).rev).toBe((await copyOf(ref)).rev)
      expect(handle).toHaveBeenCalledTimes(1)
      expect(notices()).toHaveLength(1)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn.mock.calls[0][0]).toEqual({
        name: NOTIFY_SPACE_REPO_UPDATE_JOB_NAME,
        delaySeconds: 60
      })
    })

    it('ends at once, with no lookup or budget, for an authority that can have no address', async () => {
      const warn = vi.spyOn(logger, 'warn').mockReturnValue(undefined)
      const authorities = ['did:web:localhost', 'did:plc:short']
      for (const authority of authorities) {
        const ref = new SpaceRef(
          authority as never,
          TYPE as never,
          'x' as never
        )
        await write(ref)
        const job = takeJob()
        const consume = vi.spyOn(database, 'consumeRateLimit')
        await run(job)
        expect(consume, authority).not.toHaveBeenCalled()
        consume.mockRestore()
      }
      expect(publish).not.toHaveBeenCalled()
      expect(safeRemoteFetch).not.toHaveBeenCalled()
      expect(warn).toHaveBeenCalledTimes(authorities.length)
    })

    it('ends on a refusal, and goes on after 429, a server error or no connection', async () => {
      const outcomes: [number | Error, boolean][] = [
        [200, false],
        [204, false],
        [400, false],
        [401, false],
        [403, false],
        [404, false],
        [408, true],
        [429, true],
        [500, true],
        [502, true],
        // Redirects are not followed.
        [302, true],
        [new Error('connect refused'), true]
      ]
      for (const [outcome, retried] of outcomes) {
        const { ref } = newSpace()
        await write(ref)
        const job = takeJob()
        authorityAnswers(() => {
          if (outcome instanceof Error) throw outcome
          return answer(outcome, '{"error":"Forbidden"}')
        })
        await run(job)
        expect(publish.mock.calls.length, String(outcome)).toBe(retried ? 1 : 0)
        publish.mockClear()
      }
    })

    it('goes on when the authority names no public server, or a budget is spent', async () => {
      for (const serviceEndpoint of [
        undefined,
        'http://pds.example',
        'https://127.0.0.1',
        'https://localhost',
        'https://pds.example:8443'
      ]) {
        const { host, ref } = newSpace()
        await write(ref)
        const job = takeJob()
        vi.mocked(safeRemoteFetch).mockResolvedValue(
          answer(
            200,
            JSON.stringify({
              id: `did:web:${host}`,
              service: serviceEndpoint
                ? [{ id: '#atproto_pds', type: 'x', serviceEndpoint }]
                : []
            })
          )
        )
        const consume = vi.spyOn(database, 'consumeRateLimit')
        await run(job)
        // Nothing left, so none of the day's sends is used up.
        expect(
          consume.mock.calls.filter(([{ key }]) => key.includes('notify-send'))
        ).toEqual([])
        consume.mockRestore()
        expect(notices()).toEqual([])
        expect(takeJob().delaySeconds, serviceEndpoint).toBe(60)
      }

      authorityAnswers(() => answer(200))
      const consumeRateLimit = database.consumeRateLimit
      for (const bucket of ['pds-space-notify-send', 'pds-outside-lookup']) {
        const { ref } = newSpace()
        await write(ref)
        const job = takeJob()
        const limits: number[] = []
        vi.spyOn(database, 'consumeRateLimit').mockImplementation(
          async (params) => {
            const result = await consumeRateLimit(params)
            if (!params.key.includes(bucket)) return result
            limits.push(params.limit)
            return { ...result, allowed: false }
          }
        )
        await run(job)
        expect(limits.length, bucket).toBeGreaterThan(0)
        if (bucket === 'pds-space-notify-send') {
          expect([
            PDS_SPACE_REPO_UPDATES_PER_HOUR,
            PDS_SPACE_REPO_UPDATES_PER_DAY
          ]).toContain(limits[0])
        }
        expect(notices(), bucket).toEqual([])
        expect(takeJob().delaySeconds).toBe(60)
        vi.mocked(database.consumeRateLimit).mockRestore()
      }
    })

    it('leaves a commit that a newer one followed to the newer one’s job', async () => {
      const { ref } = newSpace()
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 })
      await write(ref)
      const first = takeJob()
      vi.setSystemTime(Date.now() + 1000)
      await write(ref, 'two')
      const second = takeJob()
      authorityAnswers(() => answer(200))
      await run(first)
      expect(safeRemoteFetch).not.toHaveBeenCalled()
      await run(second)
      expect(notices()).toHaveLength(1)
      expect(JSON.parse(notices()[0].body as string).repoRev).toBe(
        (await copyOf(ref)).rev
      )
    })

    it('is sent for a rev that runs ahead of the clock', async () => {
      const { ref } = newSpace()
      const now = Date.now() + 120_000
      vi.useFakeTimers({ toFake: ['Date'], now })
      await write(ref)
      publish.mockClear()
      // The clock went back; TIDs do not.
      vi.setSystemTime(now - 90_000)
      await write(ref, 'two')
      const job = takeJob()
      expect(TID.fromStr((await copyOf(ref)).rev!).timestamp()).toBeGreaterThan(
        Date.now() * 1000
      )
      authorityAnswers(() => answer(200))
      await run(job)
      expect(notices()).toHaveLength(1)
    })

    it('waits while the account is turned off, and ends once it may not use Spaces or is gone', async () => {
      const { ref } = newSpace()
      await write(ref)
      const job = takeJob()
      authorityAnswers(() => answer(200))
      for (const status of ['deactivated', 'takendown'] as const) {
        await database.updatePdsRepoStatus({ did: WRITER, status })
        try {
          await run(job)
        } finally {
          await database.updatePdsRepoStatus({ did: WRITER, status: 'active' })
        }
        expect(takeJob().delaySeconds, status).toBe(60)
      }

      allow([HOSTED])
      await run(job)
      allow()
      const getRepo = database.getPdsRepo
      vi.spyOn(database, 'getPdsRepo').mockImplementation(async (params) => {
        const repo = await getRepo(params)
        return repo && { ...repo, status: 'deleted' as const }
      })
      await run(job)
      vi.mocked(database.getPdsRepo).mockRestore()
      const data = job.data as Record<string, unknown>
      await run({ ...job, data: { ...data, spaceId: 999_999 } })
      await run({ ...job, data: { ...data, did: HOSTED } })
      await run({ ...job, data: {} })
      expect(publish).not.toHaveBeenCalled()
      expect(safeRemoteFetch).not.toHaveBeenCalled()

      await run(job)
      expect(notices()).toHaveLength(1)
    })

    it('calls nobody for an authority this server has come to host', async () => {
      const ref = new SpaceRef(
        'did:plc:spacenotifymovesinmoves2',
        TYPE as never,
        'x' as never
      )
      await write(ref)
      const job = takeJob()
      authorityAnswers(() => answer(200))
      const getRepo = database.getPdsRepo
      vi.spyOn(database, 'getPdsRepo').mockImplementation((params) =>
        getRepo(params.did === ref.spaceDid ? { did: HOSTED } : params)
      )
      await run(job)
      expect(safeRemoteFetch).not.toHaveBeenCalled()
      expect(publish).not.toHaveBeenCalled()
    })

    it('logs and queues no space, address or token, whatever the answer', async () => {
      const logs = (['info', 'warn', 'error'] as const).map((level) =>
        vi.spyOn(logger, level).mockReturnValue(undefined)
      )
      const { host, ref } = newSpace()
      await write(ref)
      const job = takeJob()
      const queued: JobMessage[] = [job]
      const tokens = new Set<string>()
      for (const outcome of [
        403,
        500,
        new Error(`connect ECONNREFUSED pds.${host}`)
      ]) {
        authorityAnswers(() => {
          if (outcome instanceof Error) throw outcome
          return answer(outcome, `{"error":"X","message":"${ref}"}`)
        })
        await run(job)
        queued.push(...publish.mock.calls.map(([message]) => message))
      }
      for (const { headers } of notices()) {
        tokens.add((headers as Record<string, string>).Authorization.slice(7))
      }
      expect(tokens.size).toBe(3)
      // The authority's document itself could not be read.
      const unread = newSpace()
      await write(unread.ref)
      const unreadJob = publish.mock.calls.at(-1)![0]
      vi.mocked(safeRemoteFetch).mockRejectedValue(
        new Error(`connect ECONNREFUSED ${unread.host}`)
      )
      await run(unreadJob)
      queued.push(...publish.mock.calls.map(([message]) => message))
      expect(logs.flatMap((log) => log.mock.calls)).toHaveLength(5)
      const seen = JSON.stringify([
        queued,
        logs.flatMap((log) => log.mock.calls)
      ])
      for (const secret of [
        host,
        unread.host,
        'at:space',
        'shared',
        ...tokens
      ]) {
        expect(seen).not.toContain(secret)
      }
    })

    // These two leave the last TID far ahead of the clock.
    it('has an id of its own for each commit, also while the rev runs ahead of the clock', async () => {
      const { ref } = newSpace()
      const now = Date.now() + 600_000
      vi.useFakeTimers({ toFake: ['Date'], now })
      await write(ref)
      takeJob()
      // The clock went back; TIDs step on by microseconds, so these commits
      // fall in one millisecond.
      vi.setSystemTime(now - 90_000)
      const jobs: JobMessage[] = []
      for (const rkey of ['two', 'three', 'four']) {
        await write(ref, rkey)
        jobs.push(takeJob())
      }
      const times = jobs.map(
        ({ data }) => (data as { firstAttemptAt: number }).firstAttemptAt
      )
      expect(new Set(times).size).toBeLessThan(jobs.length)
      expect(new Set(jobs.map(({ id }) => id)).size).toBe(jobs.length)
    })

    it('says so, by ids and a code alone, when it gives up for good', async () => {
      const info = vi.spyOn(logger, 'info').mockReturnValue(undefined)
      const warn = vi.spyOn(logger, 'warn').mockReturnValue(undefined)
      const { ref } = newSpace()
      const start = Date.now() + 1_200_000
      vi.useFakeTimers({ toFake: ['Date'], now: start })
      await write(ref)
      const { id: spaceId } = await copyOf(ref)
      const job = takeJob()
      authorityAnswers(() => answer(503))
      await run(job)
      expect(takeJob().delaySeconds).toBe(60)
      expect(info).toHaveBeenCalledTimes(1)
      expect(warn).not.toHaveBeenCalled()

      vi.setSystemTime(start + DAY)
      await run(job)
      expect(publish).not.toHaveBeenCalled()
      expect(warn.mock.calls).toEqual([
        [
          {
            message: 'A Spaces write notice could not be delivered',
            did: WRITER,
            spaceId,
            reason: 'status 503'
          }
        ]
      ])
    })
  })
})
