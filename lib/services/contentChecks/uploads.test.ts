import fs from 'fs/promises'
import { NextRequest } from 'next/server'
import os from 'os'
import path from 'path'

import { PATCH as updateCredentials } from '@/app/api/v1/accounts/update_credentials/route'
import { PUT as updateMedia } from '@/app/api/v1/media/[id]/route'
import { POST as upload } from '@/app/api/v1/media/route'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { seedDatabase } from '@/lib/stub/database'
import { seedActor1 } from '@/lib/stub/seed/actor1'
import type { Actor } from '@/lib/types/domain/actor'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

import { checkAnnouncedUpload } from './checkUploads'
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
  // A post that shows the upload.
  const post = async (
    mediaId: string,
    { to = ACTIVITY_STREAM_PUBLIC, sensitive = false } = {}
  ) => {
    const statusId = `${actor.id}/statuses/shows-${mediaId}`
    await database.createNote({
      id: statusId,
      url: statusId,
      actorId: actor.id,
      to: [to],
      cc: [],
      text: 'A photo',
      sensitive
    })
    await database.createAttachment({
      actorId: actor.id,
      statusId,
      mediaType: 'image/png',
      url: 'https://llun.test/api/v1/files/a.png',
      name: '',
      mediaId
    })
  }
  const uploadPhoto = async () => (await send()).body.id as string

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

  it('shows an upload to nobody before it is posted', async () => {
    expect((await send()).status).toBe(200)
    expect(requestsTo('hash')).toHaveLength(1)
    expect(requestsTo('image')).toEqual([])
  })

  it('only looks up the files of the domain plan', async () => {
    await setPlan('domain')
    expect((await send()).status).toBe(200)
    expect(requestsTo('hash')).toHaveLength(1)
    expect((await setAvatar()).status).toBe(200)
    expect(requestsTo('image')).toEqual([])
  })

  it('checks nothing for an account without a plan', async () => {
    await db.deleteFrom('billing_subscriptions').execute()
    checkServices.file = 'known'
    expect((await send()).status).toBe(200)
    expect((await setAvatar()).status).toBe(200)
    expect(checkServices.requests).toEqual([])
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

  it.each([
    { image: 'ok', status: 200 },
    { image: 'sensitive', status: 422 },
    { image: 'hold', status: 422 },
    { image: 'down', status: 503 }
  ] as const)(
    'answers a new thumbnail of a posted photo that is $image with $status',
    async ({ image, status }) => {
      const mediaId = await uploadPhoto()
      await post(mediaId)
      checkServices.image = image
      expect((await setThumbnail(mediaId)).status).toBe(status)
    }
  )

  it('takes a sensitive thumbnail for a post that is marked', async () => {
    const mediaId = await uploadPhoto()
    await post(mediaId, { sensitive: true })
    checkServices.image = 'sensitive'
    expect((await setThumbnail(mediaId)).status).toBe(200)
  })

  it('leaves a photo that not everyone can see to the check of its post', async () => {
    checkServices.image = 'hold'
    const mediaId = await uploadPhoto()
    expect((await setThumbnail(mediaId)).status).toBe(200)
    await post(mediaId, { to: `${actor.id}/followers` })
    expect((await setThumbnail(mediaId)).status).toBe(200)
    expect(requestsTo('image')).toEqual([])
  })

  it('counts a new thumbnail as an upload', async () => {
    const mediaId = await uploadPhoto()
    vi.mocked(database.consumeRateLimit).mockResolvedValueOnce({
      allowed: false,
      retryAfterSeconds: 60,
      limit: 1,
      remaining: 0,
      resetAt: 0,
      durationSeconds: 3600
    })
    expect((await setThumbnail(mediaId)).status).toBe(429)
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

  it('looks up the SHA-1 of an upload that goes to the storage directly', async () => {
    const sha1 = 'a'.repeat(40)
    await checkAnnouncedUpload(database, actor, sha1)
    expect(requestsTo('hash').map(({ body }) => JSON.parse(body))).toEqual([
      { hashes: [{ sha1 }] }
    ])
    checkServices.file = 'known'
    await expect(checkAnnouncedUpload(database, actor, sha1)).rejects.toThrow()
    checkServices.file = 'down'
    await expect(checkAnnouncedUpload(database, actor, sha1)).rejects.toThrow()

    checkServices.reset()
    const noPlan = { ...actor, account: { ...actor.account!, id: 'no-plan' } }
    await checkAnnouncedUpload(database, noPlan, sha1)
    expect(checkServices.requests).toEqual([])
  })
})
