import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { CONTENT_OK } from '@/lib/services/contentChecks/verdict'
import * as contentChecksMigration from '@/migrations/20261223100500_add_content_checks'

import type { HeldPostState, MediaCheck, PostDraft } from './types'

const draft: PostDraft = {
  text: 'Hello',
  summary: null,
  mediaIds: [],
  poll: null,
  sensitive: false,
  language: null,
  applicationId: null
}

describe('ContentCheckDatabase', () => {
  const { database, db, prepare, destroy } = createTestDatabase()
  let actorId = ''
  let otherId = ''

  const createActor = async (username: string) => {
    const id = await database.createAccount({
      email: `${username}@example.com`,
      username,
      domain: 'pay.example',
      passwordHash: 'hash',
      privateKey: 'private',
      publicKey: 'public'
    })
    const actor = await database.getActorFromUsername({
      username,
      domain: 'pay.example'
    })
    return { accountId: id, actorId: actor!.id }
  }

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    ;({ actorId } = await createActor('author'))
    ;({ actorId: otherId } = await createActor('other'))
  })

  afterAll(async () => {
    await destroy()
  })

  const hold = (
    params: Partial<Parameters<typeof database.createHeldPost>[0]> = {}
  ) =>
    database.createHeldPost({
      actorId,
      draft,
      state: 'held',
      reasons: ['hate'],
      ...params
    })

  it('keeps the first finding of a file until a moderator releases it', async () => {
    const media = await database.createMedia({
      actorId,
      original: {
        path: 'a.png',
        bytes: 1,
        mimeType: 'image/png',
        metaData: { width: 1, height: 1 }
      }
    })
    const mediaId = String(media!.id)
    const checks = () =>
      database.getMediaChecks({ paths: ['a.png', 'b.png', 'avatar.png'] })
    await expect(checks()).resolves.toEqual([])
    await expect(database.getMediaChecks({ paths: [] })).resolves.toEqual([])

    const held: MediaCheck = {
      path: 'a.png',
      verdict: 'hold',
      reasons: ['gore']
    }
    const blood: MediaCheck = {
      path: 'b.png',
      verdict: 'sensitive',
      reasons: ['blood']
    }
    await database.saveMediaCheck({ ...held, mediaId })
    await database.saveMediaCheck({ ...blood, mediaId })
    await database.saveMediaCheck({
      path: 'avatar.png',
      mediaId: null,
      verdict: 'ok',
      reasons: []
    })
    const ok = CONTENT_OK
    await expect(
      database.saveMediaCheck({ path: 'a.png', mediaId, ...ok })
    ).resolves.toEqual(held)

    await database.releaseMedia({ paths: ['a.png', 'b.png'] })
    expect(await checks()).toHaveLength(3)
    expect(await checks()).toEqual(
      expect.arrayContaining([
        { path: 'a.png', ...ok },
        blood,
        { path: 'avatar.png', ...ok }
      ])
    )

    await database.deleteMedia({ mediaId })
    await expect(checks()).resolves.toEqual([{ path: 'avatar.png', ...ok }])
  })

  it('stores one post for one idempotency key of an actor', async () => {
    const idempotency = { key: 'once', contentHash: 'a' }
    const first = await hold({ draft: { ...draft, idempotency } })
    const again = await hold({
      draft: { ...draft, text: 'Other', idempotency }
    })
    expect(again).toEqual(first)
    expect(first.draft).toEqual({ ...draft, idempotency })
    await expect(
      database.getHeldPostByIdempotencyKey({ actorId, key: 'once' })
    ).resolves.toEqual(first)
    await expect(
      database.getHeldPostByIdempotencyKey({ actorId: otherId, key: 'once' })
    ).resolves.toBeNull()
    // Posts without a key never collide.
    expect((await hold()).id).not.toBe((await hold()).id)
  })

  it('pages through the posts of one author or in one state', async () => {
    const posts = []
    for (let index = 0; index < 3; index++) {
      posts.push(await hold({ actorId: otherId }))
    }
    const newestFirst = await database.getHeldPosts({
      actorId: otherId,
      limit: 10
    })
    expect(newestFirst.map(({ id }) => id).toSorted()).toEqual(
      posts.map(({ id }) => id).toSorted()
    )
    const [first, ...rest] = newestFirst
    await expect(
      database.getHeldPosts({ actorId: otherId, limit: 10, maxId: first.id })
    ).resolves.toEqual(rest)
    await expect(
      database.getHeldPosts({
        actorId: otherId,
        states: ['waiting'],
        limit: 10
      })
    ).resolves.toEqual([])
  })

  it('reads the ids of posts of one author in the states asked for', async () => {
    const { actorId: authorId } = await createActor('counted')
    const read = async (states: HeldPostState[], limit = 10) =>
      new Set(
        await database.getHeldPostIds({ actorId: authorId, states, limit })
      )
    await expect(read(['held'])).resolves.toEqual(new Set())

    const one = await hold({ actorId: authorId })
    const two = await hold({ actorId: authorId })
    const waiting = await hold({
      actorId: authorId,
      state: 'waiting',
      reasons: []
    })
    await hold({ actorId: otherId })

    await expect(read(['held'])).resolves.toEqual(new Set([one.id, two.id]))
    await expect(read(['waiting', 'held'])).resolves.toEqual(
      new Set([one.id, two.id, waiting.id])
    )
    await expect(read(['waiting', 'held'], 2)).resolves.toHaveProperty(
      'size',
      2
    )
    await expect(read(['upheld'])).resolves.toEqual(new Set())
  })

  it('moves a post on only from the states it is asked to', async () => {
    const { id } = await hold({ state: 'waiting', reasons: [] })
    await expect(
      database.updateHeldPost({ id, from: ['held'], state: 'released' })
    ).resolves.toBeNull()
    await expect(
      database.updateHeldPost({
        id,
        from: ['waiting'],
        state: 'released',
        draft: { ...draft, sensitive: true }
      })
    ).resolves.toMatchObject({
      state: 'released',
      draft: { sensitive: true },
      decidedAt: null
    })
    await expect(
      database.updateHeldPost({
        id,
        from: ['released'],
        state: 'upheld',
        decision: { actorId: otherId, at: Date.now() }
      })
    ).resolves.toMatchObject({
      state: 'upheld',
      decidedByActorId: otherId,
      decidedAt: expect.any(Number)
    })
  })

  it('takes one appeal, from the author', async () => {
    const { id } = await hold()
    await expect(
      database.appealHeldPost({ id, actorId: otherId, text: 'Please' })
    ).resolves.toBeNull()
    await database.updateHeldPost({
      id,
      from: ['held'],
      state: 'upheld',
      decision: { actorId: otherId, at: Date.now() }
    })
    await expect(
      database.appealHeldPost({ id, actorId, text: 'Please' })
    ).resolves.toMatchObject({
      state: 'held',
      appealText: 'Please',
      appealedAt: expect.any(Number)
    })
    await expect(
      database.appealHeldPost({ id, actorId, text: 'Again' })
    ).resolves.toBeNull()
  })

  it('counts a post that stays back as a sanction while it does', async () => {
    const { accountId: sanctionedId, actorId: sanctioned } =
      await createActor('sanctioned')
    const { id } = await hold({ actorId: sanctioned })
    const latest = () =>
      database.getLatestSanctionAt({ accountId: sanctionedId })
    await expect(latest()).resolves.toBeNull()
    const upheld = await database.updateHeldPost({
      id,
      from: ['held'],
      state: 'upheld',
      decision: { actorId: otherId, at: Date.now() }
    })
    await expect(latest()).resolves.toBe(upheld!.decidedAt)
    await database.appealHeldPost({ id, actorId: sanctioned, text: 'Please' })
    // An appeal lifts nothing, and does not let the author delete the post.
    await expect(latest()).resolves.toBe(upheld!.decidedAt)
    await expect(
      database.deleteHeldPost({ id, actorId: sanctioned })
    ).resolves.toBe(false)
    await database.updateHeldPost({
      id,
      from: ['held'],
      state: 'released',
      decision: { actorId: otherId, at: Date.now() }
    })
    await expect(latest()).resolves.toBeNull()
  })

  it('lets only the author give up a post, and only before it is decided', async () => {
    const { id } = await hold()
    await expect(
      database.deleteHeldPost({ id, actorId: otherId })
    ).resolves.toBe(false)
    await expect(database.deleteHeldPost({ id, actorId })).resolves.toBe(true)
    await expect(database.getHeldPost({ id })).resolves.toBeNull()
    const { id: decided } = await hold()
    await database.updateHeldPost({
      id: decided,
      from: ['held'],
      state: 'upheld'
    })
    await expect(
      database.deleteHeldPost({ id: decided, actorId })
    ).resolves.toBe(false)
  })

  it('keeps the files of a post that may still go out', async () => {
    const { accountId, actorId: author } = await createActor('photographer')
    const media = await database.createMedia({
      actorId: author,
      original: {
        path: 'kept.png',
        bytes: 1,
        mimeType: 'image/png',
        metaData: { width: 1, height: 1 }
      }
    })
    const mediaId = String(media!.id)
    const remove = () => database.deleteMediaForAccount({ mediaId, accountId })
    const { id } = await hold({
      actorId: author,
      draft: { ...draft, mediaIds: [mediaId] }
    })
    await expect(remove()).resolves.toEqual({ status: 'in-use' })
    await database.updateHeldPost({ id, from: ['held'], state: 'released' })
    await expect(remove()).resolves.toEqual({ status: 'in-use' })
    await database.updateHeldPost({ id, from: ['released'], state: 'upheld' })
    await expect(remove()).resolves.toMatchObject({ status: 'deleted' })
  })

  it('rolls the migration down and up again', async () => {
    await contentChecksMigration.down(db)
    await contentChecksMigration.down(db)
    const tables = (await db.introspection.getTables()).map(({ name }) => name)
    expect(tables).not.toContain('held_posts')
    expect(tables).not.toContain('media_checks')
    await contentChecksMigration.up(db)
    await contentChecksMigration.up(db)
    await expect(hold()).resolves.toMatchObject({ state: 'held' })
  })
})
