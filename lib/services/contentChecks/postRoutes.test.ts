import { NextRequest } from 'next/server'

import { PUT as edit } from '@/app/api/v1/statuses/[id]/route'
import { POST as create } from '@/app/api/v1/statuses/route'
import type { HeldPost } from '@/lib/database/domains/contentCheck/types'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import {
  PROCESS_HELD_POST_JOB_NAME,
  RECHECK_POST_JOB_NAME
} from '@/lib/jobs/names'
import { processHeldPostJob } from '@/lib/jobs/processHeldPostJob'
import { publishScheduledStatusJob } from '@/lib/jobs/publishScheduledStatusJob'
import { recheckPostJob } from '@/lib/jobs/recheckPostJob'
import { recheckIfNeeded } from '@/lib/services/contentChecks/existingPosts'
import { resolveStatusIdParam } from '@/lib/services/mastodon/resolveClientId'
import { seedDatabase } from '@/lib/stub/database'
import { seedActor1 } from '@/lib/stub/seed/actor1'
import type { Actor } from '@/lib/types/domain/actor'
import type { StatusNote } from '@/lib/types/domain/status'
import { urlToId } from '@/lib/utils/urlToId'

import {
  checkServices,
  fetchChecks,
  requestsTo,
  stubCheckServices
} from './testing/checkServices'

// A post from the API to where others see it, with the check services answering
// as each test wants.

vi.mock('@/lib/utils/safeRemoteFetch', () => ({
  safeRemoteFetch: (options: never) => fetchChecks(options)
}))

const mockGetServerSession = vi.fn()
vi.mock('@/lib/services/auth/getSession', async () => ({
  getServerAuthSession: () => mockGetServerSession()
}))

let mockDatabase: Database | null = null
vi.mock('@/lib/database', async () => ({ getDatabase: () => mockDatabase }))

const queue = vi.hoisted(() => ({ publish: vi.fn(), dropsDelayedJobs: false }))
vi.mock('@/lib/services/queue', async () => ({ getQueue: () => queue }))

const mockSendMail = vi.hoisted(() => vi.fn())
vi.mock('@/lib/services/email', () => ({ sendMail: mockSendMail }))

vi.mock('@/lib/config', async () => ({
  getBaseURL: () => 'https://llun.test',
  getConfig: () => ({
    host: 'llun.test',
    email: { type: 'smtp', serviceFromAddress: 'noreply@llun.test' },
    allowEmails: [],
    secretPhase: 'test-secret'
  })
}))

vi.mock('next/headers', async () => ({
  cookies: vi.fn().mockResolvedValue({ get: () => undefined })
}))

vi.mock('@/lib/services/notifications/notifyAdminReport', () => ({
  notifyAdminReport: vi.fn()
}))

const NOW_DAYS_AGO = (days: number) =>
  new Date(Date.now() - days * 24 * 60 * 60 * 1000)

describe('content checks of posts', () => {
  const { database, db, prepare, destroy } = createTestDatabase()
  let actor: Actor

  const setPlan = async (plan: 'shared' | 'domain') => {
    await database.saveBillingSubscription({
      accountId: actor.account!.id,
      plan,
      status: 'active',
      provider: 'manual'
    })
  }
  const setAge = async (days: number) => {
    await db
      .updateTable('accounts')
      .set({ createdAt: NOW_DAYS_AGO(days) })
      .where('id', '=', actor.account!.id)
      .execute()
  }

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    mockDatabase = database
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor1.email }
    })
    actor = (await database.getActorFromEmail({ email: seedActor1.email }))!
    for (const method of ['checkRateLimit', 'consumeRateLimit'] as const) {
      vi.spyOn(database, method).mockResolvedValue({
        allowed: true,
        retryAfterSeconds: 0,
        limit: 1_000,
        remaining: 999,
        resetAt: 0,
        durationSeconds: 3600
      })
    }
  })

  beforeEach(async () => {
    checkServices.reset()
    stubCheckServices()
    queue.publish.mockReset()
    mockSendMail.mockReset()
    queue.dropsDelayedJobs = false
    await db.deleteFrom('held_posts').execute()
    await db.deleteFrom('reports').execute()
    await setPlan('shared')
    await setAge(1)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  afterAll(async () => {
    vi.restoreAllMocks()
    await destroy()
  })

  const emails = () => mockSendMail.mock.calls.map(([mail]) => mail.subject)
  const send = async (body: object, headers: Record<string, string> = {}) => {
    const response = await create(
      new NextRequest('https://llun.test/api/v1/statuses', {
        method: 'POST',
        headers: {
          origin: 'https://llun.test',
          'content-type': 'application/json',
          ...headers
        },
        body: JSON.stringify(body)
      }),
      { params: Promise.resolve({}) } as never
    )
    return { status: response.status, body: await response.json() }
  }
  const change = async (id: string, body: object) => {
    const response = await edit(
      new NextRequest('https://llun.test/api/v1/statuses/1', {
        method: 'PUT',
        headers: {
          origin: 'https://llun.test',
          'content-type': 'application/json'
        },
        body: JSON.stringify(body)
      }),
      { params: Promise.resolve({ id }) } as never
    )
    return { status: response.status, body: await response.json() }
  }
  const countStatuses = async () => {
    const row = await db
      .selectFrom('statuses')
      .select((eb) => eb.fn.countAll().as('count'))
      .executeTakeFirstOrThrow()
    return Number(row.count)
  }
  const heldPosts = () =>
    database.getHeldPosts({ actorId: actor.id, limit: 10 })
  const reports = async () =>
    db.selectFrom('reports').select(['comment', 'targetActorId']).execute()
  const jobs = (name: string) =>
    queue.publish.mock.calls
      .map(([job]) => job)
      .filter((job) => job.name === name)
  const process = (post: HeldPost, attempt = 0) =>
    processHeldPostJob(database, {
      id: 'job',
      name: PROCESS_HELD_POST_JOB_NAME,
      data: { heldPostId: post.id, attempt }
    })
  const getNote = async (id: string) =>
    (await database.getStatus({
      statusId: await resolveStatusIdParam(database, id)
    })) as StatusNote

  it('reads everything a reader can see, and nothing for an account without checks', async () => {
    await send({ status: 'Body', spoiler_text: 'Warning' })
    await send({
      status: 'Vote',
      poll: { options: ['Red', 'Blue'], expires_in: 3600 }
    })
    const inputs = requestsTo('text').map(({ body }) => JSON.parse(body).input)
    expect(inputs).toEqual([
      ['Body', 'Warning'],
      ['Vote', 'Red', 'Blue']
    ])

    checkServices.reset()
    await setPlan('domain')
    await expect(send({ status: 'Body' })).resolves.toMatchObject({
      status: 200
    })
    await setPlan('shared')
    // Not for everyone to see.
    await expect(
      send({ status: 'Body', visibility: 'private' })
    ).resolves.toMatchObject({ status: 200 })
    expect(checkServices.requests).toEqual([])
  })

  it('checks and keeps back a post without a visibility as its author’s default', async () => {
    checkServices.text = 'hold'
    const setPostingPrivacy = (defaultPrivacy: 'unlisted' | 'private') =>
      database.updateActor({ actorId: actor.id, defaultPrivacy })
    try {
      // For followers only, so not checked, as when it is asked for.
      await setPostingPrivacy('private')
      await expect(send({ status: 'Threat' })).resolves.toMatchObject({
        status: 200,
        body: { visibility: 'private' }
      })
      expect(checkServices.requests).toEqual([])

      // It keeps the audience it was written for while it waits.
      await setPostingPrivacy('unlisted')
      await expect(send({ status: 'Threat' })).resolves.toMatchObject({
        status: 422
      })
      const [post] = await heldPosts()
      expect(post.draft.visibility).toBe('unlisted')
    } finally {
      await database.updateActor({
        actorId: actor.id,
        defaultPrivacy: 'public'
      })
    }
  })

  it('publishes a post with something sensitive marked as such', async () => {
    checkServices.text = 'sensitive'
    const { status, body } = await send({ status: 'Bloody' })
    expect(status).toBe(200)
    expect(body.sensitive).toBe(true)
  })

  it.each([
    ['post', {}],
    ['unlisted post', { visibility: 'unlisted' }],
    ['poll', { poll: { options: ['a', 'b'], expires_in: 3600 } }]
  ])('keeps a %s back and asks a moderator', async (_, extra) => {
    checkServices.text = 'hold'
    const before = await countStatuses()
    const { status, body } = await send({
      status: 'Threat',
      quote_approval_policy: 'nobody',
      ...extra
    })
    expect(status).toBe(422)
    expect(body.error).toBe(
      'Your post is saved, but a moderator has to look at it before it goes out. Reason: violence.'
    )
    await expect(countStatuses()).resolves.toBe(before)
    expect(queue.publish).not.toHaveBeenCalled()
    const [post] = await heldPosts()
    expect(post).toMatchObject({ state: 'held', draft: { text: 'Threat' } })
    expect(body.held_post).toEqual({ id: post.id, state: 'held' })
    expect(emails()).toEqual([
      'A moderator has to look at your post on llun.test'
    ])
    await expect(reports()).resolves.toEqual([
      { targetActorId: actor.id, comment: expect.stringContaining(post.id) }
    ])

    // Released by a moderator, it goes out as it was written.
    const released = await database.updateHeldPost({
      id: post.id,
      from: ['held'],
      state: 'released',
      decision: { actorId: actor.id, at: Date.now() }
    })
    await process(released!)
    const published = await database.getHeldPost({ id: post.id })
    expect(published).toMatchObject({ state: 'published' })
    await expect(
      database.getStatus({ statusId: published!.statusId! })
    ).resolves.toMatchObject({
      actorId: actor.id,
      text: expect.stringContaining('Threat'),
      quoteApprovalPolicy: 'nobody'
    })
    // A second delivery of the job makes no second post.
    await process(published!)
    await process(released!)
    await expect(countStatuses()).resolves.toBe(before + 1)
    expect(jobs(RECHECK_POST_JOB_NAME)).toEqual([])
    expect(emails().slice(1)).toEqual(['Your post on llun.test is out'])
  })

  it('does not publish a released post of an account that is read-only by then', async () => {
    checkServices.text = 'hold'
    const before = await countStatuses()
    await send({ status: 'Threat' })
    const [post] = await heldPosts()
    const released = await database.updateHeldPost({
      id: post.id,
      from: ['held'],
      state: 'released',
      decision: { actorId: actor.id, at: Date.now() }
    })
    await database.saveBillingSubscription({
      accountId: actor.account!.id,
      plan: 'shared',
      status: 'canceled',
      provider: 'stripe',
      lapsedAt: NOW_DAYS_AGO(20).getTime()
    })
    await process(released!)
    await expect(countStatuses()).resolves.toBe(before)
    await expect(heldPosts()).resolves.toMatchObject([{ state: 'failed' }])
    expect(emails().slice(1)).toEqual([
      'Your post on llun.test could not be published'
    ])
  })

  it('answers a repeated request the same, and does not check it again', async () => {
    checkServices.text = 'hold'
    const headers = { 'Idempotency-Key': 'again' }
    const first = await send({ status: 'Threat' }, headers)
    checkServices.text = 'ok'
    await expect(send({ status: 'Threat' }, headers)).resolves.toEqual(first)
    expect(requestsTo('text')).toHaveLength(1)
    await expect(heldPosts()).resolves.toHaveLength(1)
    // The key belongs to the first text.
    const other = await send({ status: 'Another' }, headers)
    expect(other.status).toBe(422)
    expect(other.body).not.toEqual(first.body)

    const key = { 'Idempotency-Key': 'published' }
    const published = await send({ status: 'Fine' }, key)
    checkServices.text = 'hold'
    await expect(send({ status: 'Fine' }, key)).resolves.toMatchObject({
      status: 200,
      body: { id: published.body.id }
    })
  })

  it('reports a post once when two requests with one key arrive together', async () => {
    checkServices.text = 'hold'
    const headers = { 'Idempotency-Key': 'together' }
    const first = await send({ status: 'Bad' }, headers)
    // The other request looked before the first one had stored the post.
    const lookup = vi.spyOn(database, 'getHeldPostByIdempotencyKey')
    lookup.mockResolvedValueOnce(null)
    const second = await send({ status: 'Bad' }, headers)
    lookup.mockResolvedValueOnce(null)
    const other = await send({ status: 'Worse' }, headers)

    expect(first.status).toBe(422)
    expect(second.body).toEqual(first.body)
    expect(other.status).toBe(422)
    expect(other.body).not.toEqual(first.body)
    await expect(database.getAdminReports({})).resolves.toHaveLength(1)
    expect(emails()).toHaveLength(1)
  })

  it('tries again for ten minutes when a check is down, then asks a moderator', async () => {
    checkServices.text = 'down'
    const { status, body } = await send({ status: 'Hello' })
    expect(status).toBe(422)
    expect(body.error).toContain('goes out as soon as it is checked')
    const [post] = await heldPosts()
    expect(post.state).toBe('waiting')
    await expect(reports()).resolves.toEqual([])
    expect(jobs(PROCESS_HELD_POST_JOB_NAME)).toMatchObject([
      { data: { heldPostId: post.id, attempt: 0 }, delaySeconds: 30 }
    ])
    for (let attempt = 0; attempt < 3; attempt++) {
      queue.publish.mockClear()
      await process(post, attempt)
      expect(jobs(PROCESS_HELD_POST_JOB_NAME)).toMatchObject([
        { data: { attempt: attempt + 1 } }
      ])
    }
    queue.publish.mockClear()
    await process(post, 3)
    expect(queue.publish).not.toHaveBeenCalled()
    await expect(heldPosts()).resolves.toMatchObject([
      { state: 'held', reasons: ['it could not be checked'] }
    ])
    await expect(reports()).resolves.toHaveLength(1)
  })

  it.each([
    ['ok', { sensitive: false }],
    ['sensitive', { sensitive: true }]
  ] as const)(
    'publishes a waiting post once a check finds it %s',
    async (verdict, expected) => {
      checkServices.text = 'down'
      await send({ status: 'Hello' })
      const [post] = await heldPosts()
      checkServices.text = verdict
      await process(post)
      const [{ statusId, state }] = await heldPosts()
      expect(state).toBe('published')
      await expect(
        database.getStatus({ statusId: statusId! })
      ).resolves.toMatchObject(expected)
    }
  )

  it('keeps a waiting post back once a check objects', async () => {
    checkServices.text = 'down'
    await send({ status: 'Hello' })
    checkServices.text = 'hold'
    await process((await heldPosts())[0])
    await expect(heldPosts()).resolves.toMatchObject([
      { state: 'held', reasons: ['violence'] }
    ])
    await expect(reports()).resolves.toHaveLength(1)
    expect(emails()).toEqual([
      'A moderator has to look at your post on llun.test'
    ])
  })

  it('has nothing to say about a post that only waited for its check', async () => {
    checkServices.text = 'down'
    await send({ status: 'Hello' })
    checkServices.text = 'ok'
    await process((await heldPosts())[0])
    await expect(heldPosts()).resolves.toMatchObject([{ state: 'published' }])
    expect(emails()).toEqual([])
  })

  it('publishes a trusted post unchecked in the end, and checks it later', async () => {
    await setAge(10)
    const count = vi.spyOn(database, 'countActorPosts').mockResolvedValue(5)
    try {
      checkServices.text = 'down'
      await send({ status: 'Hello' })
      await process((await heldPosts())[0], 3)
    } finally {
      count.mockRestore()
    }
    const [{ state, statusId }] = await heldPosts()
    expect(state).toBe('published')
    const [recheck] = jobs(RECHECK_POST_JOB_NAME)
    expect(recheck).toMatchObject({
      data: { statusId, attempt: 1 },
      delaySeconds: 3600
    })

    await recheckPostJob(database, recheck)
    expect(jobs(RECHECK_POST_JOB_NAME)).toHaveLength(2)
    await expect(reports()).resolves.toEqual([])
    checkServices.text = 'hold'
    await recheckPostJob(database, recheck)
    await expect(reports()).resolves.toMatchObject([
      { comment: expect.stringContaining('violence') }
    ])
  })

  it.each([
    ['cannot wait', () => (queue.dropsDelayedJobs = true)],
    ['fails', () => queue.publish.mockRejectedValue(new Error('down'))]
  ])('asks a moderator at once when the queue %s', async (_, breakQueue) => {
    breakQueue()
    checkServices.text = 'down'
    const { status } = await send({ status: 'Hello' })
    expect(status).toBe(422)
    await expect(heldPosts()).resolves.toMatchObject([{ state: 'held' }])
    await expect(reports()).resolves.toHaveLength(1)
  })

  it('does not publish for a suspended author', async () => {
    checkServices.text = 'hold'
    await send({ status: 'Hello' })
    const [post] = await heldPosts()
    await database.updateHeldPost({
      id: post.id,
      from: ['held'],
      state: 'released'
    })
    const before = await countStatuses()
    const suspended = vi
      .spyOn(database, 'getActorFromId')
      .mockResolvedValue({ ...actor, suspendedAt: Date.now() } as Actor)
    try {
      await process(post)
    } finally {
      suspended.mockRestore()
    }
    await expect(countStatuses()).resolves.toBe(before)
    await expect(heldPosts()).resolves.toMatchObject([{ state: 'failed' }])
  })

  it('checks a scheduled post when it goes out, not before', async () => {
    const scheduled = await send({
      status: 'Later',
      scheduled_at: new Date(Date.now() + 3_600_000).toISOString()
    })
    expect(scheduled.status).toBe(200)
    expect(checkServices.requests).toEqual([])
    const { id } = scheduled.body
    await database.updateScheduledStatusAt({
      actorId: actor.id,
      id,
      scheduledAt: Date.now() - 1_000
    })
    checkServices.text = 'hold'
    const before = await countStatuses()
    await publishScheduledStatusJob(database, {
      id: 'job',
      name: 'publish',
      data: { scheduledStatusId: id }
    })
    await expect(countStatuses()).resolves.toBe(before)
    await expect(database.getScheduledStatusById({ id })).resolves.toBeNull()
    await expect(heldPosts()).resolves.toMatchObject([
      { state: 'held', draft: { text: 'Later' } }
    ])
  })

  describe('edits', () => {
    const createPost = async (body: object = {}) => {
      const { body: post } = await send({ status: 'Original', ...body })
      checkServices.requests = []
      return post.id as string
    }

    it('refuses an edit the checks object to and changes nothing', async () => {
      const id = await createPost()
      checkServices.text = 'hold'
      const { status, body } = await change(id, { status: 'Threat' })
      expect(status).toBe(422)
      expect(body.error).toBe('This cannot be published. Reason: violence.')
      expect((await getNote(id)).text).toContain('Original')
      await expect(heldPosts()).resolves.toEqual([])
    })

    it('marks an edited post as sensitive and keeps the author from undoing it', async () => {
      const id = await createPost()
      checkServices.text = 'sensitive'
      await expect(change(id, { status: 'Bloody' })).resolves.toMatchObject({
        status: 200,
        body: { sensitive: true }
      })
      await expect(change(id, { sensitive: false })).resolves.toMatchObject({
        status: 200,
        body: { sensitive: true }
      })
    })

    it('checks a post before it is shown to more people', async () => {
      const id = await createPost({ visibility: 'private' })
      checkServices.text = 'hold'
      await expect(change(id, { visibility: 'public' })).resolves.toMatchObject(
        { status: 422 }
      )
      expect(JSON.parse(requestsTo('text')[0].body).input).toContain('Original')
      checkServices.text = 'sensitive'
      await expect(change(id, { visibility: 'public' })).resolves.toMatchObject(
        { status: 200, body: { visibility: 'public', sensitive: true } }
      )
    })

    it('refuses a new account while a check is down, and rechecks a trusted one', async () => {
      const id = await createPost()
      checkServices.text = 'down'
      await expect(change(id, { status: 'Edited' })).resolves.toMatchObject({
        status: 503
      })
      await setAge(10)
      const count = vi.spyOn(database, 'countActorPosts').mockResolvedValue(5)
      try {
        await expect(change(id, { status: 'Edited' })).resolves.toMatchObject({
          status: 200
        })
        expect(jobs(RECHECK_POST_JOB_NAME)).toHaveLength(1)
        // Nothing left to check it again: a moderator is asked.
        queue.publish.mockImplementation(async ({ name }) => {
          if (name === RECHECK_POST_JOB_NAME) throw new Error('down')
        })
        await expect(change(id, { status: 'Twice' })).resolves.toMatchObject({
          status: 200
        })
        await expect(reports()).resolves.toHaveLength(1)
        // A queue that drops the job without a word leaves nothing either.
        queue.publish.mockReset()
        queue.dropsDelayedJobs = true
        await expect(change(id, { status: 'Thrice' })).resolves.toMatchObject({
          status: 200
        })
        await expect(reports()).resolves.toHaveLength(2)
      } finally {
        count.mockRestore()
      }
    })

    it('reads the choices of an edited poll', async () => {
      const id = await createPost({
        poll: { options: ['Red', 'Blue'], expires_in: 3600 }
      })
      await change(id, { status: 'Vote now' })
      expect(JSON.parse(requestsTo('text')[0].body).input).toEqual(
        expect.arrayContaining(['Vote now', 'Red', 'Blue'])
      )
      checkServices.text = 'hold'
      await expect(change(id, { status: 'Threat' })).resolves.toMatchObject({
        status: 422
      })
    })
  })

  it('reads the edit of the profile’s own Bluesky post', async () => {
    const did = `did:plc:${'f'.repeat(24)}`
    const actorId = (await database.upsertBlueskyActor({
      did,
      handle: 'own.bsky.social'
    })) as string
    const { statusId } = (await database.upsertBlueskyPost({
      uri: `at://${did}/app.bsky.feed.post/own`,
      cid: 'cid-own',
      did,
      rkey: 'own',
      actorId,
      text: '<p>Hello</p>',
      createdAt: Date.now(),
      attachments: []
    }))!
    await database.saveBlueskyAccount({
      actorId: actor.id,
      did,
      handle: 'own.bsky.social',
      pdsUrl: 'https://pds.example.net/',
      authType: 'app_password',
      domainHandle: false
    })
    try {
      checkServices.text = 'hold'
      await expect(
        change(urlToId(statusId), { status: 'Threat' })
      ).resolves.toMatchObject({
        status: 422,
        body: { error: expect.stringContaining('Reason: violence') }
      })
      expect(JSON.parse(requestsTo('text')[0].body).input).toContain('Threat')

      // One that went out unchecked is checked, and reported, as the profile's.
      await recheckIfNeeded(
        database,
        { checked: true, recheck: true },
        await database.getStatus({ statusId }),
        actor.id
      )
      await recheckPostJob(database, jobs(RECHECK_POST_JOB_NAME)[0])
      await expect(reports()).resolves.toMatchObject([
        { targetActorId: actor.id }
      ])
    } finally {
      await database.deleteBlueskyAccount({ actorId: actor.id })
    }
  })

  it('refuses a reply to a Bluesky post at once', async () => {
    const did = `did:plc:${'e'.repeat(24)}`
    const actorId = (await database.upsertBlueskyActor({
      did,
      handle: 'someone.bsky.social'
    })) as string
    const { statusId } = (await database.upsertBlueskyPost({
      uri: `at://${did}/app.bsky.feed.post/one`,
      cid: 'cid-one',
      did,
      rkey: 'one',
      actorId,
      text: '<p>Hello</p>',
      createdAt: Date.now(),
      attachments: []
    }))!
    checkServices.text = 'hold'
    await expect(
      send({ status: 'Threat', in_reply_to_id: urlToId(statusId) })
    ).resolves.toMatchObject({
      status: 422,
      body: { error: 'This cannot be published. Reason: violence.' }
    })
    await expect(heldPosts()).resolves.toEqual([])
  })
})
