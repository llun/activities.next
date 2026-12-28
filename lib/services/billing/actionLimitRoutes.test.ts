import { NextRequest } from 'next/server'

import { POST as follow } from '@/app/api/v1/accounts/[id]/follow/route'
import { PATCH as updateCredentials } from '@/app/api/v1/accounts/update_credentials/route'
import { POST as uploadV1 } from '@/app/api/v1/media/route'
import { POST as presign } from '@/app/api/v1/medias/presigned/route'
import { PUT as pleromaReact } from '@/app/api/v1/pleroma/statuses/[id]/reactions/[emoji]/route'
import { POST as favourite } from '@/app/api/v1/statuses/[id]/favourite/route'
import { POST as react } from '@/app/api/v1/statuses/[id]/react/[name]/route'
import { POST as reblog } from '@/app/api/v1/statuses/[id]/reblog/route'
import { PUT as edit } from '@/app/api/v1/statuses/[id]/route'
import { POST as createStatus } from '@/app/api/v1/statuses/route'
import { POST as uploadV2 } from '@/app/api/v2/media/route'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { seedDatabase } from '@/lib/stub/database'
import { DatabaseSeed } from '@/lib/stub/scenarios/database'
import { seedActor1 } from '@/lib/stub/seed/actor1'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { urlToId } from '@/lib/utils/urlToId'

// Every route a person acts through, each refused once the account's plan is
// used up, with nothing written.

const mockGetServerSession = vi.fn()
vi.mock('@/lib/services/auth/getSession', async () => ({
  getServerAuthSession: () => mockGetServerSession()
}))

let mockDatabase: Database | null = null
vi.mock('@/lib/database', async () => ({ getDatabase: () => mockDatabase }))

vi.mock('@/lib/config', async () => ({
  getBaseURL: () => 'https://llun.test',
  getConfig: () => ({
    host: 'llun.test',
    allowEmails: [],
    mediaStorage: {
      type: 'object',
      bucket: 'media',
      region: 'eu',
      hostname: 'media.llun.test'
    }
  })
}))

vi.mock('@/lib/services/queue', async () => ({
  getQueue: () => ({ publish: vi.fn(), dropsDelayedJobs: false })
}))

vi.mock('next/headers', async () => ({
  cookies: vi.fn().mockResolvedValue({ get: () => undefined })
}))

const OWN_POST = `${DatabaseSeed.actors.primary.id}/statuses/post-1`
const OTHER_POST = `${DatabaseSeed.actors.replyAuthor.id}/statuses/post-2`

type Handler = (
  req: NextRequest,
  context: { params: Promise<Record<string, string>> }
) => Promise<Response> | Response

const image = (field = 'file') => {
  const form = new FormData()
  form.append(field, new File(['x'], 'x.png', { type: 'image/png' }))
  return form
}

const cases: [string, unknown, string, Record<string, string>, BodyInit][] = [
  ['post', createStatus, 'POST', {}, JSON.stringify({ status: 'Hi' })],
  [
    'scheduled post',
    createStatus,
    'POST',
    {},
    JSON.stringify({
      status: 'Hi',
      scheduled_at: new Date(Date.now() + 3_600_000).toISOString()
    })
  ],
  [
    'poll',
    createStatus,
    'POST',
    {},
    JSON.stringify({
      status: 'Hi',
      poll: { options: ['a', 'b'], expires_in: 3600 }
    })
  ],
  [
    'edit',
    edit,
    'PUT',
    { id: urlToId(OWN_POST) },
    JSON.stringify({ status: 'Edited' })
  ],
  ['boost', reblog, 'POST', { id: urlToId(OTHER_POST) }, '{}'],
  ['like', favourite, 'POST', { id: urlToId(OTHER_POST) }, '{}'],
  ['reaction', react, 'POST', { id: urlToId(OTHER_POST), name: '👍' }, '{}'],
  [
    'Pleroma reaction',
    pleromaReact,
    'PUT',
    { id: urlToId(OTHER_POST), emoji: '👍' },
    '{}'
  ],
  [
    'follow',
    follow,
    'POST',
    { id: urlToId(DatabaseSeed.actors.extra.id) },
    '{}'
  ],
  ['media upload', uploadV1, 'POST', {}, image()],
  ['media upload (v2)', uploadV2, 'POST', {}, image()],
  ['new avatar', updateCredentials, 'PATCH', {}, image('avatar')],
  [
    'presigned upload',
    presign,
    'POST',
    {},
    JSON.stringify({
      fileName: 'x.png',
      checksum: 'a'.repeat(40),
      width: 1,
      height: 1,
      contentType: 'image/png',
      size: 1
    })
  ]
]

describe('routes under a used-up plan', () => {
  const { database, prepare, destroy, db } = createTestDatabase()

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    mockDatabase = database
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor1.email }
    })
    const actor = await database.getActorFromEmail({ email: seedActor1.email })
    await database.saveBillingSubscription({
      accountId: actor!.account!.id,
      plan: 'shared',
      status: 'active',
      provider: 'manual'
    })
    vi.spyOn(database, 'consumeRateLimit').mockResolvedValue({
      allowed: false,
      retryAfterSeconds: 90,
      limit: 10,
      remaining: -1,
      resetAt: 1_800_000_000,
      durationSeconds: 3600
    })
  })

  afterAll(async () => {
    vi.restoreAllMocks()
    await destroy()
  })

  const countRows = async () =>
    Promise.all(
      (
        [
          'statuses',
          'likes',
          'follows',
          'medias',
          'status_reactions',
          'status_history',
          'scheduled_statuses'
        ] as const
      ).map(async (table) => {
        const row = await db
          .selectFrom(table)
          .select((eb) => eb.fn.countAll().as('count'))
          .executeTakeFirstOrThrow()
        return Number(row.count)
      })
    )

  const send = (
    handler: unknown,
    method: string,
    params: Record<string, string>,
    body: BodyInit
  ) =>
    (handler as Handler)(
      new NextRequest('https://llun.test/api/v1/statuses', {
        method,
        headers: {
          origin: 'https://llun.test',
          ...(typeof body === 'string'
            ? { 'content-type': 'application/json' }
            : {})
        },
        body
      }),
      { params: Promise.resolve(params) }
    )

  it.each(cases)(
    'refuses a %s with 429 and writes nothing',
    async (_, handler, method, params, body) => {
      const before = await countRows()
      const response = await send(handler, method, params, body)
      expect(response.status).toBe(429)
      expect(Object.fromEntries(response.headers)).toMatchObject({
        'retry-after': '90',
        'x-ratelimit-limit': expect.stringMatching(/^\d+$/),
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': '2027-01-15T08:00:00.000Z'
      })
      expect((await response.json()).error).toContain('Try again later.')
      await expect(countRows()).resolves.toEqual(before)
    }
  )

  it('refuses an edit of a Bluesky post', async () => {
    const did = `did:plc:${'d'.repeat(24)}`
    const actorId = (await database.upsertBlueskyActor({
      did,
      handle: 'member.bsky.social'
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
    const response = await send(
      edit,
      'PUT',
      { id: urlToId(statusId) },
      JSON.stringify({ status: 'Edited' })
    )
    expect(response.status).toBe(429)
  })

  it('refuses an edit that sends a post to people it mentioned in public', async () => {
    const statusId = `${DatabaseSeed.actors.primary.id}/statuses/turned-direct`
    await database.createNote({
      id: statusId,
      url: statusId,
      actorId: DatabaseSeed.actors.primary.id,
      text: '@stranger@far.example hi',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: []
    })
    await database.createTag({
      statusId,
      name: '@stranger@far.example',
      type: 'mention',
      value: 'https://far.example/users/stranger'
    })
    const response = await send(
      edit,
      'PUT',
      { id: urlToId(statusId) },
      JSON.stringify({ status: 'Buy my stuff', visibility: 'direct' })
    )
    expect(response.status).toBe(429)
    expect((await response.json()).error).toContain('on their first day')
  })

  it('answers 422 to a post no waiting helps', async () => {
    const response = await send(
      createStatus,
      'POST',
      {},
      JSON.stringify({ status: 'https://a.example https://b.example' })
    )
    expect(response.status).toBe(422)
    expect(response.headers.get('retry-after')).toBeNull()
    expect(await response.json()).toEqual({
      error: 'New accounts can put up to 1 link in a post.'
    })
  })

  it('takes the audience of a post without one from the profile, scheduled or not', async () => {
    const { id } = DatabaseSeed.actors.primary
    await database.updateActor({ actorId: id, defaultPrivacy: 'direct' })
    try {
      const body = { status: '@stranger@far.example hi' }
      const scheduledAt = new Date(Date.now() + 3_600_000).toISOString()
      const errorOf = async (extra: object) => {
        const response = await send(
          createStatus,
          'POST',
          {},
          JSON.stringify({ ...body, ...extra })
        )
        expect(response.status).toBe(429)
        return (await response.json()).error
      }
      const refusedDirect = expect.stringContaining('on their first day')
      await expect(errorOf({})).resolves.toEqual(refusedDirect)
      await expect(errorOf({ visibility: 'public' })).resolves.not.toEqual(
        refusedDirect
      )
      await expect(errorOf({ scheduled_at: scheduledAt })).resolves.toEqual(
        refusedDirect
      )
    } finally {
      await database.updateActor({ actorId: id, defaultPrivacy: 'public' })
    }
  })

  it('charges nothing for a like, boost or reaction that exists already', async () => {
    const actorId = DatabaseSeed.actors.primary.id
    await database.createLike({ actorId, statusId: OTHER_POST })
    await database.createAnnounce({
      id: `${actorId}/statuses/boost-limit`,
      actorId,
      to: [],
      cc: [],
      originalStatusId: OTHER_POST
    })
    await database.createStatusReaction({
      actorId,
      statusId: OTHER_POST,
      name: '👍'
    })
    const consume = vi.mocked(database.consumeRateLimit)
    consume.mockClear()
    const id = urlToId(OTHER_POST)
    for (const [handler, params] of [
      [favourite, { id }],
      [reblog, { id }],
      [react, { id, name: '👍' }]
    ] as const) {
      const response = await send(handler, 'POST', params, '{}')
      expect(response.status).not.toBe(429)
    }
    expect(consume).not.toHaveBeenCalled()
  })
})
