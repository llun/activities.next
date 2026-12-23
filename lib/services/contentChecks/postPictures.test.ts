import fs from 'fs/promises'
import { NextRequest } from 'next/server'
import os from 'os'
import path from 'path'

import { PATCH as updateProfile } from '@/app/api/v1/accounts/profile/route'
import { POST as releaseHeldPost } from '@/app/api/v1/admin/held_posts/[id]/release/route'
import { POST as upload } from '@/app/api/v1/media/route'
import { PUT as edit } from '@/app/api/v1/statuses/[id]/route'
import { POST as create } from '@/app/api/v1/statuses/route'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import {
  PROCESS_HELD_POST_JOB_NAME,
  RECHECK_POST_JOB_NAME
} from '@/lib/jobs/names'
import { processHeldPostJob } from '@/lib/jobs/processHeldPostJob'
import { resolveStatusIdParam } from '@/lib/services/mastodon/resolveClientId'
import { refreshPostsForEditedMedia } from '@/lib/services/medias/edit/refreshPostsForEditedMedia'
import { revertMediaEdit } from '@/lib/services/medias/edit/saveMediaEdit'
import { seedDatabase } from '@/lib/stub/database'
import { seedActor1 } from '@/lib/stub/seed/actor1'
import type { Actor } from '@/lib/types/domain/actor'
import type { Attachment } from '@/lib/types/domain/attachment'
import type { StatusNote } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { urlToId } from '@/lib/utils/urlToId'

import { checkFiles, hasUncheckedFile } from './checkMedia'
import {
  checkServices,
  createPng,
  fetchChecks,
  requestsTo,
  stubCheckServices
} from './testing/checkServices'

// Pictures from the upload to the post that shows them, stored on a real disk,
// with the check services answering as each test wants.

vi.mock('@/lib/utils/safeRemoteFetch', () => ({
  safeRemoteFetch: (options: never) => fetchChecks(options)
}))

vi.mock('@/lib/services/auth/getSession', async () => ({
  getServerAuthSession: async () => ({ user: { email: seedActor1.email } })
}))

let mockDatabase: Database | null = null
vi.mock('@/lib/database', async () => ({ getDatabase: () => mockDatabase }))

const queue = vi.hoisted(() => ({
  publish: vi.fn(),
  runsInline: false,
  dropsDelayedJobs: false
}))
vi.mock('@/lib/services/queue', async () => ({ getQueue: () => queue }))

const extractFrame = vi.hoisted(() => vi.fn())
vi.mock('@/lib/services/medias/videoPreview', async (importActual) => ({
  ...(await importActual<
    typeof import('@/lib/services/medias/videoPreview')
  >()),
  extractVideoPreviewFrame: extractFrame
}))

const storage = vi.hoisted(() => ({ path: '' }))
vi.mock('@/lib/config', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/config')>()),
  getBaseURL: () => 'https://llun.test',
  getConfig: () => ({
    host: 'llun.test',
    allowEmails: [],
    secretPhase: 'test-secret',
    mediaStorage: { type: 'fs', path: storage.path }
  })
}))

vi.mock('next/headers', async () => ({
  cookies: vi.fn().mockResolvedValue({ get: () => undefined })
}))

vi.mock('@/lib/services/notifications/notifyAdminReport', () => ({
  notifyAdminReport: vi.fn()
}))

type Handler = (req: NextRequest, context: never) => Promise<Response>

describe('content checks of pictures in posts', () => {
  const { database, db, prepare, destroy } = createTestDatabase()
  let actor: Actor
  let png: Buffer

  beforeAll(async () => {
    storage.path = await fs.mkdtemp(path.join(os.tmpdir(), 'post-pictures-'))
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    mockDatabase = database
    actor = (await database.getActorFromEmail({ email: seedActor1.email }))!
    png = await createPng()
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
    await db
      .updateTable('accounts')
      .set({ role: 'admin' })
      .where('id', '=', actor.account!.id)
      .execute()
    await database.saveBillingSubscription({
      accountId: actor.account!.id,
      plan: 'shared',
      status: 'active',
      provider: 'manual'
    })
  })

  beforeEach(async () => {
    checkServices.reset()
    stubCheckServices()
    queue.publish.mockReset()
    await db.deleteFrom('held_posts').execute()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  afterAll(async () => {
    vi.restoreAllMocks()
    await destroy()
    await fs.rm(storage.path, { recursive: true, force: true })
  })

  const call = async (
    handler: Handler,
    method: string,
    body: object | FormData,
    params: object = {}
  ) => {
    const response = await handler(
      new NextRequest('https://llun.test/api', {
        method,
        headers: {
          origin: 'https://llun.test',
          ...(body instanceof FormData
            ? {}
            : { 'content-type': 'application/json' })
        },
        body: body instanceof FormData ? body : JSON.stringify(body)
      }),
      { params: Promise.resolve(params) } as never
    )
    return { status: response.status, body: await response.json() }
  }
  const uploadPhoto = async (description = '') => {
    const form = new FormData()
    form.set(
      'file',
      new File([new Uint8Array(png)], 'a.png', { type: 'image/png' })
    )
    form.set('description', description)
    const { body } = await call(upload as Handler, 'POST', form)
    return body as { id: string; url: string }
  }
  const send = (body: object) => call(create as Handler, 'POST', body)
  const change = (id: string, body: object) =>
    call(edit as Handler, 'PUT', body, { id })
  const readTexts = () =>
    requestsTo('text').flatMap(({ body }) => JSON.parse(body).input)
  const heldPosts = () => database.getHeldPosts({ limit: 10 })
  const release = async (id: string) => {
    const { status } = await call(
      releaseHeldPost as Handler,
      'POST',
      {},
      { id }
    )
    expect(status).toBe(200)
    await processHeldPostJob(database, {
      id: 'job',
      name: PROCESS_HELD_POST_JOB_NAME,
      data: { heldPostId: id, attempt: 0 }
    })
    const { statusId } = (await database.getHeldPost({ id }))!
    return (await database.getStatus({ statusId: statusId! })) as StatusNote
  }

  it('reads what a photo is described and tagged as', async () => {
    const { id } = await uploadPhoto('A quiet pond')
    await db
      .updateTable('medias')
      .set({ subjectName: 'Grey heron' })
      .where('id', '=', Number(id))
      .execute()
    await send({ status: 'Look', media_ids: [id] })
    expect(readTexts()).toEqual(['Look', 'A quiet pond', 'Grey heron'])
    expect(requestsTo('image')).toHaveLength(1)
  })

  it('marks a post with a sensitive photo', async () => {
    checkServices.image = 'sensitive'
    const { id } = await uploadPhoto()
    expect(await send({ status: 'Look', media_ids: [id] })).toMatchObject({
      status: 200,
      body: { sensitive: true }
    })
  })

  it('keeps a post waiting while its photo cannot be checked', async () => {
    checkServices.image = 'down'
    const { id } = await uploadPhoto()
    expect((await send({ status: 'Look', media_ids: [id] })).status).toBe(422)
    expect(await heldPosts()).toMatchObject([{ state: 'waiting' }])
  })

  it('looks at a frame of a video, and keeps back one it cannot see', async () => {
    const createVideo = async (name: string) => {
      await fs.writeFile(path.join(storage.path, name), 'a video')
      const media = await database.createMedia({
        actorId: actor.id,
        original: {
          path: name,
          bytes: 7,
          mimeType: 'video/mp4',
          metaData: { width: 100, height: 100 }
        }
      })
      return String(media!.id)
    }
    extractFrame.mockResolvedValue(png)
    checkServices.image = 'sensitive'
    expect(
      await send({ status: 'Look', media_ids: [await createVideo('seen.mp4')] })
    ).toMatchObject({ status: 200, body: { sensitive: true } })
    expect(requestsTo('image')).toHaveLength(1)

    extractFrame.mockRejectedValue(new Error('no frame'))
    expect(
      (
        await send({
          status: 'Look',
          media_ids: [await createVideo('unseen.mp4')]
        })
      ).status
    ).toBe(422)
    expect(await heldPosts()).toMatchObject([
      { state: 'held', reasons: ['the file could not be assessed'] }
    ])
  })

  it('publishes a released post whole, and lets its author edit it', async () => {
    const other = `${actor.id}/statuses/answered`
    await database.createNote({
      id: other,
      url: other,
      actorId: actor.id,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      text: 'Answer me'
    })
    checkServices.image = 'hold'
    const { id: mediaId } = await uploadPhoto('A quiet pond')
    await send({
      status: 'Look',
      media_ids: [mediaId],
      in_reply_to_id: urlToId(other),
      quoted_status_id: urlToId(other)
    })
    const [held] = await heldPosts()
    expect(held.state).toBe('held')

    const status = await release(held.id)
    expect(status).toMatchObject({
      reply: other,
      quote: { quotedStatusId: other },
      attachments: [{ mediaId, name: 'A quiet pond' }]
    })
    expect(
      await change(urlToId(status.id), { status: 'Look here' })
    ).toMatchObject({ status: 200 })
  })

  it('lets an edit take out what a check objects to', async () => {
    const { id: mediaId } = await uploadPhoto('Alt text')
    const { body: post } = await send({ status: 'Look', media_ids: [mediaId] })
    checkServices.reset()
    await change(post.id, {
      media_attributes: [{ id: mediaId, description: 'Better' }]
    })
    expect(readTexts()).toContain('Better')
    expect(readTexts()).not.toContain('Alt text')

    checkServices.reset()
    await change(post.id, { status: 'Look', media_ids: [] })
    expect(readTexts()).toEqual(['Look'])

    // Nothing new to read.
    checkServices.reset()
    checkServices.text = 'hold'
    expect(await change(post.id, { sensitive: true })).toMatchObject({
      status: 200,
      body: { sensitive: true }
    })
    expect(checkServices.requests).toEqual([])
  })

  it('checks a stored file before it becomes the avatar or the header', async () => {
    let url = ''
    for (const field of ['iconUrl', 'headerImageUrl']) {
      const set = async () =>
        (await call(updateProfile as Handler, 'PATCH', { [field]: url })).status
      for (const [image, status] of [
        ['hold', 422],
        ['sensitive', 422],
        ['down', 503],
        ['ok', 200]
      ] as const) {
        checkServices.image = image
        url = (await uploadPhoto()).url
        expect(await set()).toBe(status)
      }
      // Trying it over and over asks nobody again.
      checkServices.requests = []
      expect(await set()).toBe(200)
      expect(requestsTo('image')).toEqual([])
    }
    // What is there already is not looked at again.
    checkServices.reset()
    await call(updateProfile as Handler, 'PATCH', {
      headerImageUrl: url,
      name: 'New'
    })
    expect(checkServices.requests).toEqual([])
  })

  // The upload with another picture as its live file.
  const editPhoto = async (mediaId: string, name: string) => {
    await fs.writeFile(path.join(storage.path, name), png)
    await database.applyMediaEdit({
      mediaId,
      accountId: actor.account!.id,
      baseVersion: 0,
      saveId: name,
      recipe: JSON.stringify({ v: 1 }),
      render: {
        path: name,
        bytes: png.length,
        mimeType: 'image/png',
        width: 8,
        height: 8,
        blurhash: null,
        focus: null
      }
    })
  }
  const recheckJobs = () =>
    queue.publish.mock.calls.filter(
      ([{ name }]) => name === RECHECK_POST_JOB_NAME
    )

  it('looks at a file once however often it is posted', async () => {
    const { id } = await uploadPhoto()
    await send({ status: 'One', media_ids: [id] })
    await send({ status: 'Two', media_ids: [id] })
    expect(requestsTo('image')).toHaveLength(1)
    expect(recheckJobs()).toEqual([])
  })

  it('shows the pictures of a private post to nobody until it is public', async () => {
    const { id: mediaId } = await uploadPhoto()
    const { body: post } = await send({
      status: 'A secret',
      visibility: 'private',
      media_ids: [mediaId]
    })
    // The post keeps the file it shows, and the upload gets another one.
    await editPhoto(mediaId, 'gallery-only.png')
    await change(post.id, { status: 'Nothing to see' })
    expect(
      checkServices.requests.filter(({ url }) => !/hash/.test(url))
    ).toEqual([])

    checkServices.image = 'hold'
    expect(await change(post.id, { visibility: 'public' })).toMatchObject({
      status: 422
    })
    // The file it shows, the one the gallery would, and what it said before.
    expect(requestsTo('image')).toHaveLength(2)
    expect(readTexts()).toEqual(
      expect.arrayContaining(['Nothing to see', 'A secret'])
    )
  })

  it('looks at pictures of earlier versions before they become public', async () => {
    const { id: mediaId } = await uploadPhoto()
    const { body: post } = await send({
      status: 'Look',
      visibility: 'private',
      media_ids: [mediaId]
    })
    await change(post.id, { status: 'Look', media_ids: [] })
    checkServices.image = 'hold'
    expect(await change(post.id, { visibility: 'public' })).toMatchObject({
      status: 422
    })
    expect(requestsTo('image')).toHaveLength(1)
  })

  it('checks a photo again that changed while its post was checked', async () => {
    const { id: mediaId } = await uploadPhoto()
    const { getMediaByIdsForAccount } = database
    const read = vi
      .spyOn(database, 'getMediaByIdsForAccount')
      .mockImplementation(async (params) => {
        const medias = await getMediaByIdsForAccount(params)
        // What the checks read is not what the post was made with.
        return medias.map((media) => ({
          ...media,
          original: { ...media.original, path: 'other.png' }
        }))
      })
    await fs.writeFile(path.join(storage.path, 'other.png'), png)
    read.mockImplementationOnce(getMediaByIdsForAccount)
    expect((await send({ status: 'Look', media_ids: [mediaId] })).status).toBe(
      200
    )
    read.mockRestore()
    expect(recheckJobs()).toHaveLength(1)
  })

  it('checks the photo as it was before an edit is taken back', async () => {
    const accountId = actor.account!.id
    const { id: mediaId } = await uploadPhoto()
    await editPhoto(mediaId, 'render.png')
    const { body: post } = await send({ status: 'Look', media_ids: [mediaId] })
    const statusId = await resolveStatusIdParam(database, post.id)
    const shown = async () =>
      ((await database.getStatus({ statusId })) as StatusNote).attachments[0]
        .url
    const before = await shown()
    const revert = () =>
      revertMediaEdit({
        database,
        accountId,
        actor,
        mediaId,
        host: 'llun.test',
        baseVersion: 1,
        saveId: 'revert',
        applyToPosts: 'update'
      })

    checkServices.image = 'hold'
    expect(await revert()).toMatchObject({ ok: false, status: 422 })
    expect(await shown()).toBe(before)
    const state = await database.getMediaEditState({ mediaId })
    await database.releaseMedia({ paths: [state!.original!.path] })
    expect(await revert()).toMatchObject({ ok: true })
  })

  it('checks a post again that an edit running at the same time changed', async () => {
    const accountId = actor.account!.id
    const { id: mediaId } = await uploadPhoto()
    await send({ status: 'Look', media_ids: [mediaId] })
    // No public post showed it when the edit looked, so nobody checked this one.
    await editPhoto(mediaId, 'late.png')
    const media = (await database.getMediaByIdForAccount({
      mediaId,
      accountId
    }))!
    const { updated } = await refreshPostsForEditedMedia({
      database,
      media,
      version: media.edit!.version,
      accountId
    })
    expect(updated).toHaveLength(1)
    expect(recheckJobs()).toHaveLength(1)
  })

  it('has nothing to look at in an upload that was deleted', async () => {
    const { id } = await uploadPhoto()
    const missing = { path: 'gone.png', mimeType: 'image/png' }
    await expect(
      checkFiles(database, [{ ...missing, mediaId: '999999' }])
    ).resolves.toEqual({ verdict: 'ok', reasons: [] })
    // Nor is there anything to check a post again for.
    const shows = (mediaId: string) =>
      hasUncheckedFile(database, [
        {
          url: 'https://llun.test/api/v1/files/gone.png',
          mediaType: 'image/png',
          mediaId
        } as unknown as Attachment
      ])
    await expect(shows('999999')).resolves.toBe(false)
    await expect(shows(id)).resolves.toBe(true)
    await expect(
      database.getMediaChecks({ paths: ['gone.png'] })
    ).resolves.toEqual([])
    await expect(
      checkFiles(database, [{ ...missing, mediaId: id }])
    ).rejects.toThrow('missing')
    // Its file can still be there.
    await fs.writeFile(path.join(storage.path, 'left.png'), png)
    await expect(
      checkFiles(database, [
        { ...missing, path: 'left.png', mediaId: '999999' }
      ])
    ).resolves.toMatchObject({ verdict: 'ok' })
    await expect(
      database.getMediaChecks({ paths: ['left.png'] })
    ).resolves.toHaveLength(1)
  })

  it('does not count a release that could not be queued against the author', async () => {
    checkServices.text = 'hold'
    await send({ status: 'Threat' })
    const [{ id }] = await heldPosts()
    const press = () => call(releaseHeldPost as Handler, 'POST', {}, { id })
    expect((await press()).status).toBe(200)
    queue.publish.mockRejectedValueOnce(new Error('down'))
    expect((await press()).status).toBe(503)
    await expect(heldPosts()).resolves.toMatchObject([
      { state: 'held', decidedAt: null, decidedByActorId: null }
    ])
  })
})
