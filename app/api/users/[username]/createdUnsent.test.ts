import { NextRequest } from 'next/server'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { type Actor } from '@/lib/types/domain/actor'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

import { GET as getFeatured } from './collections/featured/route'
import { GET as getOutbox } from './outbox/route'
import { GET as getReplies } from './statuses/[statusId]/replies/route'
import { GET as getStatus } from './statuses/[statusId]/route'

const ACTOR_ID = 'https://example.com/users/test'
const IMPORTED_ID = `${ACTOR_ID}/statuses/imported`
const PARENT_ID = `${ACTOR_ID}/statuses/parent`

const { database, prepare } = createTestDatabase()

vi.mock('@/lib/services/guards/OnlyLocalUserGuard', () => ({
  OnlyLocalUserGuard:
    (handle: (...params: unknown[]) => Promise<Response>) =>
    (req: NextRequest, query: unknown) =>
      handle(
        database,
        { id: ACTOR_ID, username: 'test', domain: 'example.com' } as Actor,
        req,
        query
      )
}))

type Handler = (req: NextRequest, query: unknown) => Promise<Response>

// An import's post that was never sent keeps its mark only until an answer of
// this server can have put a copy on another one.
describe('answers that hand an unsent post to other servers', () => {
  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await database.createAccount({
      email: 'test@example.com',
      username: 'test',
      passwordHash: 'hash',
      domain: 'example.com',
      privateKey: 'private',
      publicKey: 'public'
    })
  })

  afterAll(async () => {
    await database.destroy()
  })

  const get = (handler: unknown, path: string, accept: string, id?: string) =>
    (handler as Handler)(
      new NextRequest(`${ACTOR_ID}/${path}`, { headers: { accept } }),
      { params: Promise.resolve({ username: 'test', statusId: id }) }
    )
  const isUnsent = async (statusId: string) => {
    const status = await database.getStatus({ statusId, withReplies: false })
    return status !== null && 'createdUnsent' in status
  }

  it.each([
    { name: 'the post', handler: getStatus, path: 'statuses/x', own: true },
    { name: 'its parent', handler: getStatus, path: 'statuses/x', own: false },
    { name: 'replies', handler: getReplies, path: 'statuses/x', own: false },
    { name: 'the outbox', handler: getOutbox, path: 'outbox?page=true' },
    { name: 'pinned posts', handler: getFeatured, path: 'featured' }
  ])('$name', async ({ name, handler, path, own }) => {
    const suffix = name.replaceAll(' ', '-')
    const statusId = `${IMPORTED_ID}-${suffix}`
    const parentId = `${PARENT_ID}-${suffix}`
    const note = { actorId: ACTOR_ID, to: [ACTIVITY_STREAM_PUBLIC], cc: [] }
    await database.createNote({
      ...note,
      id: parentId,
      url: parentId,
      text: 'Parent'
    })
    await database.createNote({
      ...note,
      id: statusId,
      url: statusId,
      text: 'Imported ride',
      reply: parentId,
      createdUnsent: true
    })
    await database.pinStatus({ actorId: ACTOR_ID, statusId })
    const target = (own ? statusId : parentId).split('/').pop()

    if (own) {
      await get(handler, path, 'text/html', target)
      expect(await isUnsent(statusId)).toBe(true)
    }
    const response = await get(
      handler,
      path,
      'application/activity+json',
      target
    )

    expect(response.status).toBe(200)
    expect(await response.text()).toContain(statusId)
    expect(await isUnsent(statusId)).toBe(false)
  })

  it('a boost, whose answer holds the post', async () => {
    const statusId = `${IMPORTED_ID}-boosted`
    const note = { actorId: ACTOR_ID, to: [ACTIVITY_STREAM_PUBLIC], cc: [] }
    await database.createNote({
      ...note,
      id: statusId,
      url: statusId,
      text: 'Imported ride',
      createdUnsent: true
    })
    await database.createAnnounce({
      ...note,
      id: `${statusId}-boost`,
      originalStatusId: statusId
    })

    const response = await get(
      getStatus,
      'statuses/x',
      'application/activity+json',
      'imported-boosted-boost'
    )

    expect(await response.json()).toMatchObject({ id: statusId })
    expect(await isUnsent(statusId)).toBe(false)
  })
})
