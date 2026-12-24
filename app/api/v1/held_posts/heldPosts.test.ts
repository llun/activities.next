import { NextRequest } from 'next/server'

import { POST as release } from '@/app/api/v1/admin/held_posts/[id]/release/route'
import { POST as uphold } from '@/app/api/v1/admin/held_posts/[id]/uphold/route'
import { GET as adminList } from '@/app/api/v1/admin/held_posts/route'
import type {
  HeldPostState,
  PostDraft
} from '@/lib/database/domains/contentCheck/types'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { PROCESS_HELD_POST_JOB_NAME } from '@/lib/jobs/names'
import { getAuthorHeldPosts } from '@/lib/services/contentChecks/serializeHeldPosts'
import { seedDatabase } from '@/lib/stub/database'
import { seedActor1 } from '@/lib/stub/seed/actor1'
import { seedActor2 } from '@/lib/stub/seed/actor2'
import type { Actor } from '@/lib/types/domain/actor'

import { POST as appeal } from './[id]/appeal/route'
import { DELETE as remove } from './[id]/route'
import { GET as list } from './route'

let mockDatabase: Database | null = null
vi.mock('@/lib/database', async () => ({ getDatabase: () => mockDatabase }))

const session = vi.hoisted(() => ({ email: '' }))
vi.mock('@/lib/services/auth/getSession', async () => ({
  getServerAuthSession: async () => ({ user: { email: session.email } })
}))

const mockGetAdmin = vi.fn()
vi.mock('@/lib/utils/getAdminFromSession', () => ({
  getAdminFromSession: () => mockGetAdmin()
}))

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

const DRAFT: PostDraft = {
  text: '',
  summary: null,
  mediaIds: [],
  poll: null,
  sensitive: false,
  language: null,
  applicationId: null
}

type Handler = (req: NextRequest, context: never) => Promise<Response>

describe('held posts API', () => {
  const { database, db, prepare, destroy } = createTestDatabase()
  let author: Actor
  let moderator: Actor

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    mockDatabase = database
    author = (await database.getActorFromEmail({ email: seedActor1.email }))!
    moderator = (await database.getActorFromEmail({ email: seedActor2.email }))!
  })

  beforeEach(async () => {
    session.email = seedActor1.email
    mockGetAdmin.mockResolvedValue({
      id: moderator.account!.id,
      defaultActorId: moderator.id
    })
    queue.publish.mockReset()
    mockSendMail.mockReset()
    await db.deleteFrom('held_posts').execute()
    await db.deleteFrom('reports').execute()
  })

  afterAll(async () => {
    await destroy()
  })

  const call = async (
    handler: Handler,
    {
      id,
      body,
      query = ''
    }: { id?: string; body?: object; query?: string } = {}
  ) => {
    const response = await handler(
      new NextRequest(`https://llun.test/api/v1/held_posts${query}`, {
        method: 'POST',
        headers: {
          origin: 'https://llun.test',
          'content-type': 'application/json'
        },
        ...(body ? { body: JSON.stringify(body) } : {})
      }),
      { params: Promise.resolve(id ? { id } : {}) } as never
    )
    return {
      status: response.status,
      link: response.headers.get('link'),
      body: await response.json()
    }
  }
  const hold = async (
    state: HeldPostState = 'held',
    text = 'Kept back'
  ): Promise<string> => {
    const post = await database.createHeldPost({
      actorId: author.id,
      draft: { ...DRAFT, text },
      reasons: ['violence'],
      state: state === 'waiting' ? 'waiting' : 'held'
    })
    if (state === 'upheld') {
      await database.updateHeldPost({
        id: post.id,
        from: ['held'],
        state,
        decision: { actorId: moderator.id, at: Date.now() }
      })
    }
    return post.id
  }
  const stateOf = async (id: string) =>
    (await database.getHeldPost({ id }))?.state
  const reports = () => db.selectFrom('reports').select('comment').execute()
  const actions = () =>
    db.selectFrom('moderation_actions').select('text').execute()

  it('lists the posts of their author, page by page', async () => {
    const first = await hold('held', 'One')
    // Posts held in the same millisecond list in the order of their random ids.
    await db
      .updateTable('held_posts')
      .set({ createdAt: new Date(Date.now() - 1000) })
      .where('id', '=', first)
      .execute()
    const second = await hold('waiting', 'Two')

    const page = await call(list, { query: '?limit=1' })
    expect(page.body).toMatchObject([
      { id: second, state: 'waiting', text: 'Two', reasons: ['violence'] }
    ])
    expect(page.link).toContain(`max_id=${second}`)
    expect(
      (await call(list, { query: `?max_id=${second}` })).body
    ).toMatchObject([{ id: first, state: 'held', appeal: null }])
    expect((await call(list, { query: '?limit=0' })).status).toBe(400)

    session.email = seedActor2.email
    expect((await call(list)).body).toEqual([])
  })

  it('takes one appeal from the author and tells the moderators', async () => {
    const id = await hold()
    expect((await call(appeal, { id, body: { text: ' ' } })).status).toBe(422)

    const appealed = await call(appeal, { id, body: { text: 'It is a film' } })
    expect(appealed).toMatchObject({
      status: 200,
      body: { id, appeal: { text: 'It is a film' } }
    })
    expect(await reports()).toEqual([
      { comment: expect.stringContaining('It is a film') }
    ])

    expect((await call(appeal, { id, body: { text: 'Again' } })).status).toBe(
      422
    )
    expect(await reports()).toHaveLength(1)
  })

  it('answers nobody else about a post', async () => {
    const id = await hold()
    session.email = seedActor2.email
    expect((await call(appeal, { id, body: { text: 'Mine' } })).status).toBe(
      404
    )
    expect((await call(remove, { id })).status).toBe(404)
    expect(await stateOf(id)).toBe('held')
    expect(await reports()).toEqual([])
  })

  it('deletes a post its author gives up, but not one a moderator kept', async () => {
    const id = await hold()
    expect((await call(remove, { id })).status).toBe(200)
    expect(await stateOf(id)).toBeUndefined()

    const upheld = await hold('upheld')
    expect((await call(remove, { id: upheld })).status).toBe(404)
    expect(await stateOf(upheld)).toBe('upheld')
  })

  it('is for moderators only on the admin side', async () => {
    const id = await hold()
    mockGetAdmin.mockResolvedValue(null)
    for (const handler of [adminList, release, uphold]) {
      expect((await call(handler, { id })).status).toBeGreaterThanOrEqual(401)
    }
    expect(await stateOf(id)).toBe('held')
  })

  it('lists what a moderator has to decide, with its author', async () => {
    const id = await hold()
    await hold('upheld')
    const { body } = await call(adminList)
    expect(body).toMatchObject([
      { id, state: 'held', account: { username: author.username } }
    ])
    expect(
      (await call(adminList, { query: '?state=upheld' })).body
    ).toHaveLength(1)
    expect((await call(adminList, { query: '?state=other' })).status).toBe(400)
  })

  it('sends a released post out', async () => {
    const id = await hold()
    expect(await call(release, { id })).toMatchObject({
      status: 200,
      body: { id, state: 'released' }
    })
    expect(queue.publish).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        name: PROCESS_HELD_POST_JOB_NAME,
        data: expect.objectContaining({ heldPostId: id })
      })
    )
    expect(await actions()).toContainEqual({
      text: expect.stringContaining(id)
    })
    expect((await call(uphold, { id })).status).toBe(422)
    // Its job may have been lost: a second release queues it again.
    expect((await call(release, { id })).status).toBe(200)
    const [[first], [second]] = queue.publish.mock.calls
    expect(second.id).not.toBe(first.id)
  })

  it('puts a post it could not send back in front of the moderators', async () => {
    const id = await hold()
    queue.publish.mockRejectedValue(new Error('queue down'))
    expect((await call(release, { id })).status).toBe(503)
    expect(await stateOf(id)).toBe('held')
    // Nobody decided anything yet: its author can still give it up.
    expect(await database.deleteHeldPost({ id, actorId: author.id })).toBe(true)
  })

  it('upholds a post, and can still release it later', async () => {
    const id = await hold()
    expect(await call(uphold, { id })).toMatchObject({
      status: 200,
      body: { state: 'upheld' }
    })
    expect(
      await database.getLatestSanctionAt({ accountId: author.account!.id })
    ).not.toBeNull()
    expect((await call(release, { id })).status).toBe(200)
    expect(
      await database.getLatestSanctionAt({ accountId: author.account!.id })
    ).toBeNull()
  })

  it('emails the author of a post that stays back, and not yet of a released one', async () => {
    await call(release, { id: await hold() })
    expect(mockSendMail).not.toHaveBeenCalled()

    await call(uphold, { id: await hold('held', 'My words') })
    expect(mockSendMail).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        to: [author.account!.email],
        content: expect.objectContaining({
          text: expect.stringContaining('My words')
        })
      })
    )

    // The decision stands when the email cannot be sent.
    mockSendMail.mockRejectedValue(new Error('mail down'))
    expect((await call(uphold, { id: await hold() })).status).toBe(200)
  })

  it('closes the reports about a post once it is decided, and no others', async () => {
    const [id, other] = [await hold(), await hold()]
    await call(appeal, { id, body: { text: 'One' } })
    await call(appeal, { id: other, body: { text: 'Two' } })
    // A member's own report, even one that ends the same way.
    await database.createReport({
      actorId: moderator.id,
      targetActorId: author.id,
      comment: `Held post: ${id}`
    })

    session.email = seedActor2.email
    await call(uphold, { id })

    const closed = await database.getAdminReports({ resolved: true })
    expect(closed).toMatchObject([
      {
        comment: expect.stringContaining('One'),
        actionTakenByActorId: moderator.id
      }
    ])
    await expect(
      database.getAdminReports({ resolved: false })
    ).resolves.toHaveLength(2)
  })

  it('says what the author can still do with a post, as the endpoints decide it', async () => {
    const upheld = await hold('upheld')
    const waiting = await hold('waiting')
    const appealed = await hold('upheld')
    await call(appeal, { id: appealed, body: { text: 'Please' } })
    const held = await hold()

    const { body } = await call(list)
    expect(
      Object.fromEntries(
        body.map((post: Record<string, unknown>) => [
          post.id,
          [post.can_appeal, post.can_delete]
        ])
      )
    ).toEqual({
      [upheld]: [true, false],
      [waiting]: [false, true],
      [appealed]: [false, false],
      [held]: [true, true]
    })
    expect((await call(remove, { id: appealed })).status).toBe(404)
  })

  it('leaves out what is over on the Drafts page', async () => {
    const id = await hold()
    const old = await hold('upheld')
    const published = await hold()
    await database.updateHeldPost({
      id: published,
      from: ['held'],
      state: 'published'
    })
    const day = 24 * 60 * 60 * 1000
    const idsAt = async (now: number) =>
      (await getAuthorHeldPosts(database, author, now))
        .map((post) => post.id)
        .sort()

    await expect(idsAt(Date.now())).resolves.toEqual([old, id].sort())
    await expect(idsAt(Date.now() + 31 * day)).resolves.toEqual([id])
    await expect(
      getAuthorHeldPosts(database, moderator, Date.now())
    ).resolves.toEqual([])
  })

  it('knows no post that is not there', async () => {
    expect((await call(release, { id: 'none' })).status).toBe(404)
    expect((await call(uphold, { id: 'none' })).status).toBe(404)
  })
})
