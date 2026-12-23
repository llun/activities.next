import { Secp256k1Keypair } from '@atproto/crypto'
import { LtHash } from '@atproto/space'
import { SpaceRef } from '@atproto/syntax'

import { APP_RATE_LIMIT_KEY_PREFIX } from '@/lib/database/domains/rateLimit/types'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { deliverSpaceNoticesJob } from '@/lib/jobs/deliverSpaceNoticesJob'
import { deliverSpaceUpdateJob } from '@/lib/jobs/deliverSpaceUpdateJob'
import {
  DELIVER_SPACE_NOTICES_JOB_NAME,
  DELIVER_SPACE_UPDATE_JOB_NAME
} from '@/lib/jobs/names'
import * as blobStorage from '@/lib/services/pds/blobStorage'
import {
  TEST_DOMAIN,
  TEST_PDS_HOSTNAME,
  setPdsOAuthEnv
} from '@/lib/services/pds/oauth/fixtures/testSupport'
import {
  PDS_SPACE_EXPIRY_NOTICES,
  PDS_SPACE_SYNCER_CALLS_PER_AUTHORITY_AND_HOST,
  PDS_SPACE_SYNCER_SHARES,
  consumePdsSpaceSyncerCallRateLimit
} from '@/lib/services/pds/rateLimit'
import { createPdsRepo } from '@/lib/services/pds/repo'
import { getQueue } from '@/lib/services/queue'
import { NoQueue } from '@/lib/services/queue/noqueue'
import type { JobMessage } from '@/lib/services/queue/type'
import { TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { logger } from '@/lib/utils/logger'
import {
  type SafeRemoteFetchOptions,
  type SafeRemoteFetchResult,
  safeRemoteFetch
} from '@/lib/utils/safeRemoteFetch'

import { removePdsSpaceWriterForAccount } from './hosting'
import { requeueLostPdsSpaceNotices } from './noticeQueue'
import {
  applySpaceWrites,
  createPdsSpaceForAccount,
  deletePdsSpaceForAccount
} from './repo'
import { queuePdsSpaceUpdate } from './syncers'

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
const METHOD = 'com.atproto.space.notifySpaceUpdate'
const OWNER = 'did:plc:spacesyncersownerownerow'
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const WINDOW = 72 * HOUR

describe('Notices to the services that sync a space', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb
  const saved = process.env.ACTIVITIES_BLUESKY_PDS
  const savedKeys = process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS
  const publish = vi.fn<(message: JobMessage) => Promise<void>>()
  let spaces = 0

  const allow = (allowDids: string[] = [OWNER]) =>
    setPdsOAuthEnv({ spaces: { enabled: true, allowDids } })

  const newSpace = async () => {
    const ref = new SpaceRef(OWNER, TYPE as never, `s${++spaces}` as never)
    await createPdsSpaceForAccount(database, {
      did: OWNER,
      ref,
      policy: POLICY
    })
    const { id } = (await database.getPdsSpace({
      did: OWNER,
      uri: ref.toString()
    }))!
    return { ref, id }
  }

  const write = (ref: SpaceRef, text = String(Math.random())) =>
    applySpaceWrites(database, {
      did: OWNER,
      ref,
      writes: [{ action: 'create', collection: COLLECTION, record: { text } }]
    })

  const register = async (
    spaceId: number,
    host = 'sync.example',
    token = `token-${host}`,
    expiresAt = Date.now() + HOUR
  ) => {
    expect(
      await database.putPdsSpaceNotifyRegistration({
        spaceId,
        endpoint: `https://${host}`,
        token,
        expiresAt,
        maxRegistrations: 1_000
      })
    ).toBe('registered')
  }

  const rows = (spaceId: number) =>
    db
      .selectFrom('pds_space_notify_registrations')
      .selectAll()
      .where('spaceId', '=', spaceId)
      .orderBy('id', 'asc')
      .execute()

  const answer = (statusCode: number): SafeRemoteFetchResult => ({
    body: '',
    bodyTruncated: false,
    headers: {},
    statusCode,
    url: ''
  })

  const answers = (
    reply: (host: string) => SafeRemoteFetchResult = () => answer(200)
  ) =>
    vi
      .mocked(safeRemoteFetch)
      .mockImplementation(async ({ url }) => reply(new URL(url).hostname))

  const calls = () =>
    vi.mocked(safeRemoteFetch).mock.calls.map(([options]) => options)

  const bodyOf = ({ body }: SafeRemoteFetchOptions) =>
    JSON.parse(body as string) as {
      space: string
      token: string
      update: Record<string, unknown>
    }

  // What each host was told since the last call, by the kind of update.
  const told = () => {
    const found = calls()
      .map((call) => [
        new URL(call.url).hostname,
        String(bodyOf(call).update.$type).split('#')[1]
      ])
      .sort()
    vi.mocked(safeRemoteFetch).mockClear()
    return found
  }

  const takeJobs = (): JobMessage[] => {
    const jobs = publish.mock.calls.map(([message]) => message)
    publish.mockClear()
    return jobs
  }

  const takeJob = (name: string): JobMessage => {
    const jobs = takeJobs()
    expect(jobs).toEqual([expect.objectContaining({ name })])
    return jobs[0]
  }

  const run = (message: JobMessage) =>
    (message.name === DELIVER_SPACE_UPDATE_JOB_NAME
      ? deliverSpaceUpdateJob
      : deliverSpaceNoticesJob)(database, message)

  const setStatus = (status: 'active' | 'deactivated' | 'takendown') =>
    database.updatePdsRepoStatus({ did: OWNER, status })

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
    await database.createAccount({
      email: `syncersowner@${TEST_DOMAIN}`,
      username: 'syncersowner',
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: 'priv-syncersowner',
      publicKey: 'pub-syncersowner'
    })
    const actor = await database.getActorFromUsername({
      username: 'syncersowner',
      domain: TEST_DOMAIN
    })
    await createPdsRepo(database, {
      did: OWNER,
      actorId: actor!.id,
      domain: TEST_DOMAIN,
      handle: `syncersowner.${TEST_PDS_HOSTNAME}`,
      signingKey: await Secp256k1Keypair.create({ exportable: true })
    })
  })

  beforeEach(async () => {
    allow()
    await database.deleteRateLimits({ keyPrefix: APP_RATE_LIMIT_KEY_PREFIX })
    publish.mockReset().mockResolvedValue(undefined)
    vi.mocked(getQueue).mockReturnValue({ publish } as never)
    vi.mocked(safeRemoteFetch).mockReset()
    vi.mocked(safeRemoteFetch).mockRejectedValue(new Error('no network'))
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    await setStatus('active')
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

  describe('of an update', () => {
    it('go to each live registration once, through a job of ids and revs', async () => {
      const { ref, id } = await newSpace()
      await write(ref)
      expect(publish).not.toHaveBeenCalled()
      const first = await database.getPdsSpaceRev({ spaceId: id })

      await register(id, 'one.example', 'secret-one')
      await register(id, 'two.example', 'secret-two')
      await register((await newSpace()).id, 'other.example')
      const { rev } = await write(ref)
      const spaceRev = await database.getPdsSpaceRev({ spaceId: id })
      const job = takeJob(DELIVER_SPACE_UPDATE_JOB_NAME)
      expect(job).toEqual({
        id: expect.stringMatching(/^[0-9a-f]{64}$/),
        name: DELIVER_SPACE_UPDATE_JOB_NAME,
        data: { spaceId: id, spaceRev, prevSpaceRev: first }
      })
      expect(calls()).toEqual([])

      answers()
      await run(job)
      const digest = Buffer.from(
        new LtHash(
          (await database.getPdsSpace({
            did: OWNER,
            uri: ref.toString()
          }))!.setHash!
        ).digest()
      )
      expect(calls().map(({ url }) => url)).toEqual([
        `https://one.example/xrpc/${METHOD}`,
        `https://two.example/xrpc/${METHOD}`
      ])
      expect(calls().map(bodyOf)).toEqual(
        ['secret-one', 'secret-two'].map((token) => ({
          space: ref.toString(),
          token,
          update: {
            $type: 'com.atproto.space.defs#repoWrite',
            repo: OWNER,
            repoRev: rev,
            data: { $bytes: digest.toString('base64').replace(/=+$/, '') },
            spaceRev,
            prevSpaceRev: first
          }
        }))
      )
      for (const call of calls()) {
        expect(call).toMatchObject({
          method: 'POST',
          maxRedirects: 0,
          allowCrossHostRedirects: false,
          reuseConnections: false,
          maxBodyBytes: 1024,
          onBodyTooLarge: 'truncate',
          timeoutInMilliseconds: 10_000,
          signal: expect.any(AbortSignal)
        })
        expect(JSON.stringify(call.headers)).not.toMatch(/authorization/i)
      }
      expect(publish).not.toHaveBeenCalled()
    })

    it('name no revision before the space’s first, and say when a writer is removed', async () => {
      const { ref, id } = await newSpace()
      await register(id)
      await write(ref)
      answers()
      await run(takeJob(DELIVER_SPACE_UPDATE_JOB_NAME))
      const first = bodyOf(calls()[0]).update
      expect(first).not.toHaveProperty('prevSpaceRev')
      vi.mocked(safeRemoteFetch).mockClear()

      const remove = () =>
        removePdsSpaceWriterForAccount(database, {
          did: OWNER,
          ref,
          writerDid: OWNER
        })
      await remove()
      await run(takeJob(DELIVER_SPACE_UPDATE_JOB_NAME))
      expect(calls().map((call) => bodyOf(call).update)).toEqual([
        {
          $type: 'com.atproto.space.defs#repoRemoved',
          repo: OWNER,
          spaceRev: await database.getPdsSpaceRev({ spaceId: id }),
          prevSpaceRev: first.spaceRev
        }
      ])
      // It is not one of the writers any more, so nothing changes.
      await remove()
      expect(publish).not.toHaveBeenCalled()
    })

    it('are not sent once the writer has a newer one', async () => {
      const { ref, id } = await newSpace()
      await register(id)
      answers()
      await write(ref)
      await write(ref)
      await write(ref)
      const jobs = takeJobs()
      expect(new Set(jobs.map((job) => job.id)).size).toBe(3)
      for (const job of jobs) await run(job)
      expect(calls().map((call) => bodyOf(call).update.spaceRev)).toEqual([
        await database.getPdsSpaceRev({ spaceId: id })
      ])
    })

    it('are neither sent nor counted as heard while the authority’s spaces are suspended', async () => {
      const { ref, id } = await newSpace()
      await register(id)
      await register(id, 'lapsed.example', 'old', Date.now() - 1)
      await write(ref)
      const job = takeJob(DELIVER_SPACE_UPDATE_JOB_NAME)
      answers()
      for (const status of ['deactivated', 'takendown'] as const) {
        await setStatus(status)
        await run(job)
        expect(told(), status).toEqual([])
      }
      await setStatus('active')
      allow([])
      await run(job)
      expect(told()).toEqual([])
      expect(
        (await rows(id)).map(({ pendingNotice }) => pendingNotice)
      ).toEqual([null, null])
      expect(publish).not.toHaveBeenCalled()

      allow()
      await run(job)
      expect(told()).toEqual([['sync.example', 'repoWrite']])
      await run(takeJob(DELIVER_SPACE_NOTICES_JOB_NAME))
      expect(told()).toEqual([['lapsed.example', 'registrationExpired']])

      await write(ref)
      const late = takeJob(DELIVER_SPACE_UPDATE_JOB_NAME)
      await deletePdsSpaceForAccount(database, { did: OWNER, ref })
      await run(late)
      expect(told()).toEqual([])
    })

    it('are tried once, and one failure costs the others nothing', async () => {
      const info = vi.spyOn(logger, 'info').mockReturnValue(undefined)
      const { ref, id } = await newSpace()
      for (const host of ['down', 'gone', 'moved', 'up']) {
        await register(id, `${host}.example`, `secret-${host}`)
      }
      await write(ref)
      const statuses: Record<string, number> = {
        'gone.example': 404,
        'moved.example': 302,
        'up.example': 204
      }
      answers((host) => {
        if (statuses[host]) return answer(statuses[host])
        throw Object.assign(new Error(`connect ${host}`), {
          code: 'ECONNREFUSED'
        })
      })
      await run(takeJob(DELIVER_SPACE_UPDATE_JOB_NAME))
      expect(told()).toHaveLength(4)
      expect(publish).not.toHaveBeenCalled()
      expect(await rows(id)).toHaveLength(4)

      expect(info).toHaveBeenCalledTimes(1)
      const [logged] = info.mock.calls[0] as unknown as [{ reasons: string[] }]
      expect(logged).toEqual({
        message: expect.any(String),
        spaceId: id,
        called: 4,
        accepted: 1,
        reasons: expect.any(Array)
      })
      expect(logged.reasons.toSorted()).toEqual([
        'ECONNREFUSED',
        'status 302',
        'status 404'
      ])
    })

    it('never fail the write they are about', async () => {
      const error = vi.spyOn(logger, 'error').mockReturnValue(undefined)
      const { ref, id } = await newSpace()
      await register(id)
      publish.mockRejectedValue(new Error('queue down'))
      expect((await write(ref)).rev).toEqual(expect.any(String))
      await deletePdsSpaceForAccount(database, { did: OWNER, ref })
      expect(error).toHaveBeenCalledTimes(2)
      const logged = JSON.stringify(error.mock.calls)
      for (const secret of ['at:', 'sync.example', 'token-']) {
        expect(logged).not.toContain(secret)
      }
    })

    it('are sent by the write itself where there is no queue', async () => {
      const queue = new NoQueue()
      vi.spyOn(queue, 'handle').mockImplementation(run)
      vi.mocked(getQueue).mockReturnValue(queue)
      vi.spyOn(logger, 'info').mockReturnValue(undefined)
      vi.spyOn(logger, 'warn').mockReturnValue(undefined)
      const { ref, id } = await newSpace()
      await register(id)
      answers(() => answer(503))
      await write(ref)
      expect(told()).toEqual([['sync.example', 'repoWrite']])
      await deletePdsSpaceForAccount(database, { did: OWNER, ref })
      expect(told()).toEqual([['sync.example', 'spaceDeleted']])
    })
  })

  describe('at endpoints a stranger chose', () => {
    it('are at most 50 at a time, each host’s first before any host’s second', async () => {
      const { ref, id } = await newSpace()
      // The first host to register has 120 that never answer in time.
      for (let i = 0; i < 120; i++) await register(id, 'slow.example', `t${i}`)
      for (let i = 0; i < 20; i++) await register(id, `ok${i}.example`)
      await write(ref)
      const open = new Set<() => void>()
      let most = 0
      const order: string[] = []
      vi.mocked(safeRemoteFetch).mockImplementation(async ({ url }) => {
        const { hostname } = new URL(url)
        order.push(hostname)
        let release = () => {}
        const held = new Promise<void>((resolve) => {
          release = resolve
        })
        open.add(release)
        most = Math.max(most, open.size)
        if (hostname === 'slow.example') await held
        open.delete(release)
        return answer(200)
      })
      const done = run(takeJob(DELIVER_SPACE_UPDATE_JOB_NAME))
      // Every other host has heard while all of the slow one's calls hang.
      await vi.waitFor(() => expect(open.size).toBe(50))
      expect(order.slice(0, 21).toSorted()).toEqual(
        [
          'slow.example',
          ...Array.from({ length: 20 }, (_, i) => `ok${i}.example`)
        ].toSorted()
      )
      const letGo = setInterval(() => {
        for (const release of open) release()
      }, 1)
      await done
      clearInterval(letGo)
      expect(order).toHaveLength(140)
      expect(most).toBe(50)
    })

    it('are only at a public https origin, whatever is stored', async () => {
      vi.spyOn(logger, 'info').mockReturnValue(undefined)
      const { ref, id } = await newSpace()
      const endpoints = [
        'http://sync.example',
        'https://127.0.0.1',
        'https://localhost',
        'https://sync.example:8443',
        'https://sync.example/path',
        'https://user@sync.example'
      ]
      for (const endpoint of endpoints) {
        await database.putPdsSpaceNotifyRegistration({
          spaceId: id,
          endpoint,
          token: 't',
          expiresAt: Date.now() + HOUR,
          maxRegistrations: 200
        })
      }
      answers()
      await write(ref)
      await run(takeJob(DELIVER_SPACE_UPDATE_JOB_NAME))
      await deletePdsSpaceForAccount(database, { did: OWNER, ref })
      await run(takeJob(DELIVER_SPACE_NOTICES_JOB_NAME))
      expect(calls()).toEqual([])
      expect(await rows(id)).toEqual([])
    })

    it('count an update against its writer’s share at the first host that can be paid for', async () => {
      const guest = 'did:plc:spacesyncguestguestguest'
      const { ref, id } = await newSpace()
      await register(id, 'spent.example', 'a')
      await register(id, 'paid.example', 'b')
      await register(id, 'also.example', 'c')
      await database.recordPdsSpaceWriter({
        authorityDid: OWNER,
        uri: ref.toString(),
        writerDid: guest,
        repoRev: '3kaaaaaaaaaa2',
        data: new Uint8Array(32),
        nextSpaceRev: () => '3kaaaaaaaaaa3',
        mayWrite: () => true,
        maxWriters: 10
      })
      const filled = await consumePdsSpaceSyncerCallRateLimit(database, {
        authority: OWNER,
        space: ref.toString(),
        origin: 'https://spent.example',
        share: null,
        calls: PDS_SPACE_SYNCER_CALLS_PER_AUTHORITY_AND_HOST,
        isCounted: false
      })
      expect(filled.allowed).toBe(true)
      const consume = vi.spyOn(database, 'consumeRateLimit')
      answers()
      await queuePdsSpaceUpdate(database, {
        spaceId: id,
        spaceRev: '3kaaaaaaaaaa3',
        prevSpaceRev: null
      })
      await run(takeJob(DELIVER_SPACE_UPDATE_JOB_NAME))
      expect(
        told()
          .map(([host]) => host)
          .toSorted()
      ).toEqual(['also.example', 'paid.example'])
      expect(
        consume.mock.calls.filter(([{ key }]) =>
          key.includes('pds-space-syncer-space-share')
        )
      ).toHaveLength(1)
    })

    it('stop at a host once its budget cannot pay for all of its own, and go on elsewhere', async () => {
      const info = vi.spyOn(logger, 'info').mockReturnValue(undefined)
      const { ref, id } = await newSpace()
      await register(id, 'busy.example', 'a')
      await register(id, 'busy.example', 'b')
      await register(id, 'free.example')
      const { checkRateLimit } = database
      const costs: [string, number | undefined][] = []
      const { consumeRateLimit } = database
      vi.spyOn(database, 'consumeRateLimit').mockImplementation(
        async (params) => {
          if (params.key.includes('pds-space-syncer-share')) {
            costs.push([params.key, params.cost])
          }
          return consumeRateLimit(params)
        }
      )
      let left = 2
      vi.spyOn(database, 'checkRateLimit').mockImplementation(
        async (params) => {
          const status = await checkRateLimit(params)
          return params.key.includes('pds-space-syncer-host') &&
            costs.length === 0
            ? { ...status, remaining: left }
            : status
        }
      )
      answers()
      await write(ref)
      await run(takeJob(DELIVER_SPACE_UPDATE_JOB_NAME))
      expect(told()).toHaveLength(3)
      expect(costs.map(([, cost]) => cost)).toEqual([2, 1])

      costs.length = 0
      left = 1
      await write(ref)
      await run(takeJob(DELIVER_SPACE_UPDATE_JOB_NAME))
      expect(told()).toEqual([['free.example', 'repoWrite']])
      expect(info.mock.calls.at(-1)).toEqual([
        expect.objectContaining({ accepted: 1, reasons: ['budget spent'] })
      ])

      // A notice is owed, so it waits for the budget.
      costs.length = 0
      await deletePdsSpaceForAccount(database, { did: OWNER, ref })
      await run(takeJob(DELIVER_SPACE_NOTICES_JOB_NAME))
      expect(told()).toEqual([['free.example', 'spaceDeleted']])
      expect(await rows(id)).toHaveLength(2)
      expect(takeJob(DELIVER_SPACE_NOTICES_JOB_NAME)).toMatchObject({
        delaySeconds: 60
      })
    })
  })

  describe('that are owed', () => {
    it('tell a lapsed registration so, once, in place of the update that found it', async () => {
      const { ref, id } = await newSpace()
      await register(id, 'live.example')
      await register(id, 'lapsed.example', 'old', Date.now() - 1)
      answers()
      const before = Date.now()
      await write(ref)
      await run(takeJob(DELIVER_SPACE_UPDATE_JOB_NAME))
      expect(told()).toEqual([['live.example', 'repoWrite']])
      const job = takeJob(DELIVER_SPACE_NOTICES_JOB_NAME)
      const { noticeUntil } = job.data as { noticeUntil: number }
      expect(job).toEqual({
        id: expect.stringMatching(/^[0-9a-f]{64}$/),
        name: DELIVER_SPACE_NOTICES_JOB_NAME,
        data: { spaceId: id, noticeUntil: expect.any(Number), attempt: 0 }
      })
      expect(noticeUntil).toBeGreaterThanOrEqual(before + WINDOW)
      expect(noticeUntil).toBeLessThanOrEqual(Date.now() + WINDOW)

      await run(job)
      expect(calls().map(bodyOf)).toEqual([
        {
          space: ref.toString(),
          token: 'old',
          update: {
            $type: `${METHOD}#registrationExpired`,
            spaceRev: await database.getPdsSpaceRev({ spaceId: id })
          }
        }
      ])
      vi.mocked(safeRemoteFetch).mockClear()
      // The queue may run it again; and the next write finds nobody to tell.
      await run(job)
      await write(ref)
      await run(takeJob(DELIVER_SPACE_UPDATE_JOB_NAME))
      expect(told()).toEqual([['live.example', 'repoWrite']])
      expect(publish).not.toHaveBeenCalled()

      // It still hears that the space is gone, as the live one does.
      await deletePdsSpaceForAccount(database, { did: OWNER, ref })
      const deletion = takeJob(DELIVER_SPACE_NOTICES_JOB_NAME)
      await run(deletion)
      expect(calls().map((call) => bodyOf(call).update)).toEqual(
        Array(2).fill({ $type: `${METHOD}#spaceDeleted` })
      )
      expect(told().map(([host]) => host)).toEqual([
        'lapsed.example',
        'live.example'
      ])
      expect(await rows(id)).toEqual([])
      await run(deletion)
      expect(told()).toEqual([])
      expect(publish).not.toHaveBeenCalled()
    })

    it('have a share of the calls of their own, but a deletion the authority’s', async () => {
      const { ref, id } = await newSpace()
      await register(id, 'lapsed.example', 'old', Date.now() - 1)
      answers()
      await write(ref)
      await run(takeJob(DELIVER_SPACE_UPDATE_JOB_NAME))
      const job = takeJob(DELIVER_SPACE_NOTICES_JOB_NAME)
      const { others, calls } = PDS_SPACE_SYNCER_SHARES.authorityAndHost
      const spend = async (share: string) =>
        (
          await consumePdsSpaceSyncerCallRateLimit(database, {
            authority: OWNER,
            space: ref.toString(),
            origin: 'https://lapsed.example',
            share,
            calls,
            isCounted: false
          })
        ).allowed
      expect(await spend(PDS_SPACE_EXPIRY_NOTICES)).toBe(true)
      await run(job)
      expect(told()).toEqual([])
      expect(others).toBe(2 * calls)
      expect(await spend('did:plc:a')).toBe(true)
      expect(await spend('did:plc:b')).toBe(false)
      takeJobs()
      await deletePdsSpaceForAccount(database, { did: OWNER, ref })
      await run(takeJob(DELIVER_SPACE_NOTICES_JOB_NAME))
      expect(told()).toEqual([['lapsed.example', 'spaceDeleted']])
    })

    it('are retried after 1 and 10 minutes, 1, 6 and 12 hours, then every 12 hours for 72', async () => {
      const info = vi.spyOn(logger, 'info').mockReturnValue(undefined)
      const warn = vi.spyOn(logger, 'warn').mockReturnValue(undefined)
      const { ref, id } = await newSpace()
      const start = Date.now() + 10_000
      vi.useFakeTimers({ toFake: ['Date'], now: start })
      await register(id, 'down.example', 'secret-down')
      await register(id, 'up.example', 'secret-up')
      await deletePdsSpaceForAccount(database, { did: OWNER, ref })
      answers((host) => answer(host === 'up.example' ? 200 : 503))
      let job = takeJob(DELIVER_SPACE_NOTICES_JOB_NAME)
      const due: number[] = []
      const ids = new Set([job.id])
      const heard: string[][] = []
      for (;;) {
        await run(job)
        heard.push(...told())
        const [next, ...others] = takeJobs()
        expect(others).toEqual([])
        if (!next) break
        expect(next).toEqual({
          id: expect.any(String),
          name: job.name,
          data: { ...(job.data as object), attempt: due.length + 1 },
          delaySeconds: expect.any(Number)
        })
        ids.add(next.id)
        vi.setSystemTime(Date.now() + next.delaySeconds! * 1000)
        due.push(Math.round((Date.now() - start) / MINUTE))
        job = next
        expect(due.length).toBeLessThan(20)
      }
      const last = 1 + 10 + 60 + 6 * 60
      expect(due).toEqual([
        1,
        11,
        71,
        last,
        ...Array.from({ length: 5 }, (_, i) => last + (i + 1) * 12 * 60)
      ])
      expect(ids.size).toBe(due.length + 1)
      expect(heard.filter(([host]) => host === 'up.example')).toHaveLength(1)
      expect(heard.filter(([host]) => host === 'down.example')).toHaveLength(
        due.length + 1
      )
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn).toHaveBeenCalledWith({
        message: expect.stringMatching(/^Gave up/),
        spaceId: id,
        reasons: ['status 503']
      })
      const logged = JSON.stringify([info.mock.calls, warn.mock.calls])
      for (const secret of ['example', 'secret-', 'at:', OWNER]) {
        expect(logged).not.toContain(secret)
      }
      // Retention deletes what is left once the window has passed.
      expect(await rows(id)).toMatchObject([{ token: 'secret-down' }])
      vi.setSystemTime(start + WINDOW + 1_000)
      await run(job)
      expect(told()).toEqual([])
      await database.deleteExpiredPdsSpaceNotifyRegistrations({
        lapsedBefore: 0,
        noticeBefore: Date.now()
      })
      expect(await rows(id)).toEqual([])
    })

    it('are dropped by a refusal, and kept through a timeout, a 429 or a server error', async () => {
      vi.spyOn(logger, 'info').mockReturnValue(undefined)
      const { ref, id } = await newSpace()
      const statuses = [400, 404, 410, 408, 429, 500, 302]
      for (const status of statuses) {
        await register(id, `s${status}.example`, 't', Date.now() - 1)
      }
      answers((host) => answer(Number(host.slice(1, 4))))
      await write(ref)
      await run(takeJob(DELIVER_SPACE_UPDATE_JOB_NAME))
      await run(takeJob(DELIVER_SPACE_NOTICES_JOB_NAME))
      expect((await rows(id)).map(({ endpoint }) => endpoint)).toEqual(
        [408, 429, 500, 302].map((status) => `https://s${status}.example`)
      )
      expect(takeJob(DELIVER_SPACE_NOTICES_JOB_NAME)).toMatchObject({
        delaySeconds: 60
      })
    })

    it('leave alone a registration renewed while it was called', async () => {
      const { ref, id } = await newSpace()
      for (const status of [404, 503]) {
        await register(id, 'late.example', 't', Date.now() - 1)
        await write(ref)
        await run(takeJob(DELIVER_SPACE_UPDATE_JOB_NAME))
        vi.mocked(safeRemoteFetch).mockImplementation(async () => {
          await register(id, 'late.example', 't')
          return answer(status)
        })
        await run(takeJob(DELIVER_SPACE_NOTICES_JOB_NAME))
        expect(told()).toEqual([['late.example', 'registrationExpired']])
        expect(await rows(id)).toMatchObject([
          { pendingNotice: null, noticeAttempts: 0 }
        ])
        expect(publish).not.toHaveBeenCalled()
      }
    })

    it('wait while the authority’s spaces are suspended', async () => {
      vi.spyOn(logger, 'info').mockReturnValue(undefined)
      const { ref, id } = await newSpace()
      await register(id)
      await deletePdsSpaceForAccount(database, { did: OWNER, ref })
      await setStatus('deactivated')
      answers()
      await run(takeJob(DELIVER_SPACE_NOTICES_JOB_NAME))
      expect(told()).toEqual([])
      const again = takeJob(DELIVER_SPACE_NOTICES_JOB_NAME)
      expect(again).toMatchObject({ delaySeconds: 60, data: { attempt: 1 } })
      await setStatus('active')
      await run(again)
      expect(told()).toEqual([['sync.example', 'spaceDeleted']])
      expect(await rows(id)).toEqual([])
      expect(publish).not.toHaveBeenCalled()
    })

    it('are queued again by the sweep when the first publish was lost, and only then', async () => {
      vi.spyOn(logger, 'error').mockReturnValue(undefined)
      const lost = await newSpace()
      const tried = await newSpace()
      for (const { ref, id } of [lost, tried]) {
        await register(id)
        publish.mockRejectedValueOnce(new Error('queue down'))
        await deletePdsSpaceForAccount(database, { did: OWNER, ref })
      }
      const [{ noticeUntil }] = await rows(lost.id)
      await db
        .updateTable('pds_space_notify_registrations')
        .set({ noticeAttempts: 1 })
        .where('spaceId', '=', tried.id)
        .execute()
      const first = publish.mock.calls[0][0]
      takeJobs()
      const sweep = async (after: number) => {
        await requeueLostPdsSpaceNotices(database, { now: Date.now() + after })
        return takeJobs().filter(({ data }) =>
          [lost.id, tried.id].includes((data as { spaceId: number }).spaceId)
        )
      }
      // Its first job may still be on its way.
      expect(await sweep(59 * MINUTE)).toEqual([])
      expect(await sweep(HOUR + MINUTE)).toEqual([
        {
          ...first,
          data: {
            spaceId: lost.id,
            noticeUntil: Number(noticeUntil),
            attempt: 0
          }
        }
      ])
      expect(await sweep(WINDOW + MINUTE)).toEqual([])
      await setStatus('deactivated')
      expect(await sweep(HOUR + MINUTE)).toEqual([])
    })

    // Spaces of `authorityDid`, each owed a notice never tried, until `window`.
    const lose = async (
      uris: string[],
      authorityDid: string,
      window: number
    ) => {
      for (let i = 0; i < uris.length; i += 50) {
        const some = uris.slice(i, i + 50)
        await db
          .insertInto('pds_spaces')
          .values(
            some.map((uri) => ({
              did: OWNER,
              uri,
              authorityDid,
              spaceType: TYPE,
              skey: uri
            }))
          )
          .execute()
        const ids = await db
          .selectFrom('pds_spaces')
          .select('id')
          .where('uri', 'in', some)
          .execute()
        await db
          .insertInto('pds_space_notify_registrations')
          .values(
            ids.map(({ id: spaceId }) => ({
              spaceId,
              registrationKey: `k${spaceId}`,
              endpoint: 'https://sync.example',
              token: 't',
              expiresAt: new Date(),
              expiryNotified: true,
              pendingNotice: 'registrationExpired',
              noticeAttempts: 0,
              noticeUntil: new Date(window)
            }))
          )
          .execute()
      }
    }
    const forget = async () => {
      await db
        .deleteFrom('pds_space_notify_registrations')
        .where('registrationKey', 'like', 'k%')
        .where('token', '=', 't')
        .execute()
      await db
        .deleteFrom('pds_spaces')
        .where('uri', 'like', 'at:waiting/%')
        .execute()
    }

    it('are queued again 500 a sweep', async () => {
      const window = Date.now() + WINDOW
      const uris = Array.from({ length: 502 }, (_, i) => `at:waiting/${i}`)
      await lose(uris, OWNER, window)
      try {
        const now = window - WINDOW + 2 * HOUR
        const sweep = async () => {
          const queued = await requeueLostPdsSpaceNotices(database, { now })
          const ids = takeJobs().map(
            ({ data }) => (data as { spaceId: number }).spaceId
          )
          expect(ids).toHaveLength(queued)
          await db
            .updateTable('pds_space_notify_registrations')
            .set({ noticeAttempts: 1 })
            .where('spaceId', 'in', ids.length > 0 ? ids : [0])
            .execute()
          return ids
        }
        const first = await sweep()
        expect(first).toHaveLength(500)
        // The rest once those were tried.
        const rest = await sweep()
        expect(rest.length).toBeGreaterThanOrEqual(2)
        expect(new Set([...first, ...rest]).size).toBe(500 + rest.length)
        expect(await sweep()).toEqual([])
      } finally {
        await forget()
      }
    })

    it('are queued again whatever waits for suspended accounts before them', async () => {
      const window = Date.now() + WINDOW
      // More than one page of them, whose notices end at the same time.
      const waiting = Array.from({ length: 1_001 }, (_, i) => `at:waiting/${i}`)
      await lose(waiting, 'did:plc:gonegonegonegonegonegone', window)
      try {
        const { ref, id } = await newSpace()
        await register(id)
        publish.mockRejectedValueOnce(new Error('queue down'))
        vi.spyOn(logger, 'error').mockReturnValue(undefined)
        vi.useFakeTimers({ toFake: ['Date'], now: window - WINDOW })
        await deletePdsSpaceForAccount(database, { did: OWNER, ref })
        takeJobs()
        const states = vi.spyOn(database, 'getPdsRepo')
        await requeueLostPdsSpaceNotices(database, {
          now: window - WINDOW + 2 * HOUR
        })
        expect(
          takeJobs().map(({ data }) => (data as { spaceId: number }).spaceId)
        ).toContain(id)
        // Each account is asked about once.
        expect(
          states.mock.calls.filter(([{ did }]) => did?.includes('gone'))
        ).toHaveLength(1)
      } finally {
        vi.useRealTimers()
        await forget()
      }
    })

    it('are queued after the files of a deleted space are gone', async () => {
      const { ref, id } = await newSpace()
      await register(id)
      vi.spyOn(blobStorage, 'deletePdsBlobFilesBestEffort').mockImplementation(
        async () => expect(publish).not.toHaveBeenCalled()
      )
      await deletePdsSpaceForAccount(database, { did: OWNER, ref })
      expect(blobStorage.deletePdsBlobFilesBestEffort).toHaveBeenCalledOnce()
      takeJob(DELIVER_SPACE_NOTICES_JOB_NAME)
    })

    it('are sent 200 a run, each registration once an attempt', async () => {
      vi.spyOn(logger, 'info').mockReturnValue(undefined)
      const { ref, id } = await newSpace()
      const expiresAt = new Date(Date.now() - 1)
      await db
        .insertInto('pds_space_notify_registrations')
        .values(
          Array.from({ length: 250 }, (_, i) => ({
            spaceId: id,
            registrationKey: `key-${i}`,
            endpoint: `https://h${i}.example`,
            token: 't',
            expiresAt
          }))
        )
        .execute()
      await deletePdsSpaceForAccount(database, { did: OWNER, ref })
      answers((host) => answer(host === 'h0.example' ? 503 : 200))
      const first = takeJob(DELIVER_SPACE_NOTICES_JOB_NAME)
      await run(first)
      expect(told()).toHaveLength(200)
      const second = takeJob(DELIVER_SPACE_NOTICES_JOB_NAME)
      expect(second.data).toEqual(first.data)
      expect(second.id).not.toBe(first.id)
      expect(second.delaySeconds).toBeUndefined()
      await run(second)
      const rest = told().map(([host]) => host)
      expect(rest).toHaveLength(50)
      expect(rest).not.toContain('h0.example')
      expect(takeJob(DELIVER_SPACE_NOTICES_JOB_NAME)).toMatchObject({
        delaySeconds: 60,
        data: { attempt: 1 }
      })
      expect(await rows(id)).toMatchObject([
        { endpoint: 'https://h0.example', noticeAttempts: 1 }
      ])
    })
  })
})
