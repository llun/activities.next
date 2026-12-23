import fs from 'fs/promises'
import { NextRequest } from 'next/server'
import os from 'os'
import path from 'path'

import { PATCH as updateCredentials } from '@/app/api/v1/accounts/update_credentials/route'
import { PUT as updateMedia } from '@/app/api/v1/media/[id]/route'
import { POST as upload } from '@/app/api/v1/media/route'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { checkMediaJob } from '@/lib/jobs/checkMediaJob'
import { CHECK_MEDIA_JOB_NAME } from '@/lib/jobs/names'
import { seedDatabase } from '@/lib/stub/database'
import { seedActor1 } from '@/lib/stub/seed/actor1'
import type { Actor } from '@/lib/types/domain/actor'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

import { checkReplacementPicture } from './checkPicture'
import { getStoredStatusVisibility, isImportAllowed } from './isImportAllowed'
import {
  checkServices,
  createPng,
  fetchChecks,
  requestsTo,
  stubCheckServices
} from './testing/checkServices'

// Files on their way in, stored on a real disk, with the check services
// answering as each test wants.

vi.mock('@/lib/utils/safeRemoteFetch', () => ({
  safeRemoteFetch: (options: never) => fetchChecks(options)
}))

vi.mock('@/lib/services/auth/getSession', async () => ({
  getServerAuthSession: async () => ({ user: { email: seedActor1.email } })
}))

let mockDatabase: Database | null = null
vi.mock('@/lib/database', async () => ({ getDatabase: () => mockDatabase }))

const queue = vi.hoisted(() => ({ publish: vi.fn(), runsInline: false }))
vi.mock('@/lib/services/queue', async () => ({ getQueue: () => queue }))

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

describe('content checks of uploads', () => {
  const { database, db, prepare, destroy } = createTestDatabase()
  let actor: Actor
  let accountId = ''
  let png: Buffer

  const setPlan = async (plan: 'shared' | 'domain') => {
    await database.saveBillingSubscription({
      accountId,
      plan,
      status: 'active',
      provider: 'manual'
    })
  }

  beforeAll(async () => {
    storage.path = await fs.mkdtemp(path.join(os.tmpdir(), 'content-checks-'))
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    mockDatabase = database
    actor = (await database.getActorFromEmail({ email: seedActor1.email }))!
    accountId = actor.account!.id
    png = await createPng()
    vi.spyOn(database, 'consumeRateLimit').mockResolvedValue({
      allowed: true,
      retryAfterSeconds: 0,
      limit: 1_000,
      remaining: 999,
      resetAt: 0,
      durationSeconds: 3600
    })
  })

  beforeEach(async () => {
    checkServices.reset()
    stubCheckServices()
    queue.publish.mockReset()
    await db.deleteFrom('reports').execute()
    await setPlan('shared')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  afterAll(async () => {
    vi.restoreAllMocks()
    await destroy()
    await fs.rm(storage.path, { recursive: true, force: true })
  })

  const file = () =>
    new File([new Uint8Array(png)], 'photo.png', { type: 'image/png' })
  const request = (url: string, method: string, body: FormData) =>
    new NextRequest(`https://llun.test${url}`, {
      method,
      headers: { origin: 'https://llun.test' },
      body
    })
  const send = async (fields: Record<string, File> = { file: file() }) => {
    const form = new FormData()
    for (const [name, value] of Object.entries(fields)) form.set(name, value)
    const response = await upload(request('/api/v1/media', 'POST', form), {
      params: Promise.resolve({})
    } as never)
    return { status: response.status, body: await response.json() }
  }
  const setThumbnail = async (id: string) => {
    const form = new FormData()
    form.set('thumbnail', file())
    const response = await updateMedia(
      request(`/api/v1/media/${id}`, 'PUT', form),
      { params: Promise.resolve({ id }) } as never
    )
    return { status: response.status, body: await response.json() }
  }
  const setAvatar = async () => {
    const form = new FormData()
    form.set('avatar', file())
    const response = await updateCredentials(
      request('/api/v1/accounts/update_credentials', 'PATCH', form),
      { params: Promise.resolve({}) } as never
    )
    return { status: response.status, body: await response.json() }
  }
  const countStored = async () => {
    const { count } = await db
      .selectFrom('medias')
      .select((eb) => eb.fn.countAll().as('count'))
      .executeTakeFirstOrThrow()
    const files = await fs.readdir(storage.path, { recursive: true })
    return { rows: Number(count), files: files.length }
  }
  const reports = () => db.selectFrom('reports').select('comment').execute()
  const checkJobs = () =>
    queue.publish.mock.calls
      .map(([job]) => job)
      .filter(({ name }) => name === CHECK_MEDIA_JOB_NAME)
  const findings = (mediaId: string) =>
    database.getMediaChecks({ mediaIds: [mediaId] })
  const uploadChecked = async () => {
    const { body } = await send()
    await checkMediaJob(database, checkJobs()[0])
    return body.id as string
  }

  it.each(['shared', 'domain'] as const)(
    'refuses a known illegal file on the %s plan and keeps nothing of it',
    async (plan) => {
      await setPlan(plan)
      checkServices.file = 'known'
      const before = await countStored()

      expect((await send()).status).toBe(422)

      expect(await countStored()).toEqual(before)
      expect(await reports()).toEqual([
        { comment: expect.stringContaining('SHA-256: ') }
      ])
    }
  )

  it('looks the thumbnail up with the file', async () => {
    await send({ file: file(), thumbnail: file() })
    expect(JSON.parse(requestsTo('hash')[0].body).hashes).toHaveLength(2)
  })

  it('takes no file it could not look up', async () => {
    checkServices.file = 'down'
    const before = await countStored()
    expect((await send()).status).toBe(503)
    expect(await countStored()).toEqual(before)
    expect(await reports()).toEqual([])
  })

  it('checks an upload once, before it is posted', async () => {
    checkServices.image = 'sensitive'
    const { status, body } = await send()
    expect(status).toBe(200)
    expect(requestsTo('image')).toEqual([])

    const [job] = checkJobs()
    expect(job.data).toEqual({ accountId, mediaId: body.id })
    await checkMediaJob(database, job)
    await checkMediaJob(database, job)

    expect(requestsTo('image')).toHaveLength(1)
    expect(await findings(body.id)).toMatchObject([{ verdict: 'sensitive' }])
  })

  it('leaves an upload without a finding when the check is down', async () => {
    checkServices.image = 'down'
    const mediaId = await uploadChecked()
    expect(await findings(mediaId)).toEqual([])
  })

  it('only looks up the files of the domain plan', async () => {
    await setPlan('domain')
    expect((await send()).status).toBe(200)
    expect(requestsTo('hash')).toHaveLength(1)
    expect(checkJobs()).toEqual([])
    expect((await setAvatar()).status).toBe(200)
    expect(requestsTo('image')).toEqual([])
  })

  it('checks nothing for an account without a plan', async () => {
    await db.deleteFrom('billing_subscriptions').execute()
    checkServices.file = 'known'
    expect((await send()).status).toBe(200)
    expect((await setAvatar()).status).toBe(200)
    expect(checkServices.requests).toEqual([])
    expect(checkJobs()).toEqual([])
  })

  it.each([
    { image: 'sensitive', status: 422 },
    { image: 'hold', status: 422 },
    { image: 'down', status: 503 }
  ] as const)(
    'refuses an avatar that is $image with $status',
    async ({ image, status }) => {
      checkServices.image = image
      const before = await countStored()
      expect((await setAvatar()).status).toBe(status)
      expect(await countStored()).toEqual(before)
    }
  )

  it('refuses a known avatar and one that could not be looked up', async () => {
    checkServices.file = 'known'
    expect((await setAvatar()).status).toBe(422)
    checkServices.file = 'down'
    expect((await setAvatar()).status).toBe(503)
    expect(requestsTo('image')).toEqual([])
  })

  it('checks a new thumbnail and adds to what is known of its file', async () => {
    const mediaId = await uploadChecked()
    checkServices.image = 'hold'
    expect((await setThumbnail(mediaId)).status).toBe(422)
    expect(await findings(mediaId)).toMatchObject([{ verdict: 'ok' }])
    checkServices.image = 'down'
    expect((await setThumbnail(mediaId)).status).toBe(503)

    checkServices.image = 'sensitive'
    expect((await setThumbnail(mediaId)).status).toBe(200)
    expect(await findings(mediaId)).toMatchObject([{ verdict: 'sensitive' }])
    checkServices.image = 'ok'
    expect((await setThumbnail(mediaId)).status).toBe(200)
    expect(await findings(mediaId)).toMatchObject([{ verdict: 'sensitive' }])
  })

  it('leaves a file nobody checked to the check of its post', async () => {
    const { body } = await send()
    expect((await setThumbnail(body.id)).status).toBe(200)
    expect(await findings(body.id)).toEqual([])
  })

  it('does not put a sensitive photo in a post that is not marked', async () => {
    const mediaId = await uploadChecked()
    const statusId = `${actor.id}/statuses/shows-photo`
    await database.createNote({
      id: statusId,
      url: statusId,
      actorId: actor.id,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      text: 'A photo'
    })
    checkServices.image = 'sensitive'
    const replace = () =>
      checkReplacementPicture(database, actor, {
        mediaId,
        statusIds: [statusId],
        read: async () => png,
        mimeType: 'image/png'
      })

    expect(await replace()).toMatchObject({ status: 422 })
    expect(await findings(mediaId)).toMatchObject([{ verdict: 'ok' }])

    await database.updateNote({
      statusId,
      text: 'A photo',
      summary: null,
      sensitive: true
    })
    expect(await replace()).toBeNull()
  })

  describe('imports', () => {
    const importText = (visibility: 'public' | 'unlisted' | 'private') =>
      isImportAllowed(database, actor, () => visibility, {
        texts: ['Morning ride'],
        mediaIds: []
      })

    it.each(['sensitive', 'hold', 'down'] as const)(
      'leaves out what is %s',
      async (verdict) => {
        checkServices.text = verdict
        expect(await importText('public')).toBe(false)
        expect(await reports()).toHaveLength(verdict === 'hold' ? 1 : 0)
      }
    )

    it('takes what is ok, not public, or of an account without checks', async () => {
      expect(await importText('unlisted')).toBe(true)
      checkServices.text = 'hold'
      expect(await importText('private')).toBe(true)
      await setPlan('domain')
      expect(await importText('public')).toBe(true)
    })

    it('counts a post it cannot find as public', async () => {
      expect(
        await getStoredStatusVisibility(database, 'https://llun.test/none')
      ).toBe('public')
    })
  })
})
