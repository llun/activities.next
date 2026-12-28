import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import sharp from 'sharp'

import { getConfig } from '@/lib/config'
import { MediaStorageType } from '@/lib/config/mediaStorage'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { isImportAllowed } from '@/lib/services/contentChecks/isImportAllowed'
import { LocalFileStorage } from '@/lib/services/medias/localFile'
import type { StravaActivity } from '@/lib/services/strava/activity'
import { attachStravaPhotosToStatus } from '@/lib/services/strava/attachStravaPhotos'
import { seedDatabase } from '@/lib/stub/database'
import { seedActor1 } from '@/lib/stub/seed/actor1'
import { Actor } from '@/lib/types/domain/actor'
import { safeImageFetch } from '@/lib/utils/safeImageDownload'

vi.mock('@/lib/config', () => ({
  getConfig: vi.fn()
}))

vi.mock('@/lib/utils/safeImageDownload', () => ({
  safeImageFetch: vi.fn()
}))

vi.mock('@/lib/services/contentChecks/checkUploads', () => ({
  checkUploads: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('@/lib/services/contentChecks/isImportAllowed', () => ({
  getStoredStatusVisibility: vi.fn().mockResolvedValue('public'),
  isImportAllowed: vi.fn().mockResolvedValue(true)
}))

const mockGetStravaActivityPhotos = vi.fn()
vi.mock('@/lib/services/strava/activity', async (original) => {
  const actual =
    await original<typeof import('@/lib/services/strava/activity')>()
  return {
    ...actual,
    getStravaActivityPhotos: (...args: unknown[]) =>
      mockGetStravaActivityPhotos(...args)
  }
})

describe('attachStravaPhotosToStatus image storage format', () => {
  const { database, prepare } = createTestDatabase()
  let actor: Actor
  let mediaRoot: string

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    actor = (await database.getActorFromUsername({
      username: seedActor1.username,
      domain: seedActor1.domain
    })) as Actor
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(async () => {
    vi.clearAllMocks()
    mediaRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'strava-photo-format-'))
    // Reset singleton so LocalFileStorage picks up the per-test temp directory.
    ;(LocalFileStorage as unknown as { _instance?: unknown })._instance =
      undefined
    vi.mocked(getConfig).mockReturnValue({
      host: 'llun.test',
      mediaStorage: {
        type: MediaStorageType.LocalFile,
        path: mediaRoot
      }
    } as ReturnType<typeof getConfig>)
  })

  afterEach(async () => {
    ;(LocalFileStorage as unknown as { _instance?: unknown })._instance =
      undefined
    await fs.rm(mediaRoot, { recursive: true, force: true })
  })

  it('stores opaque Strava photos as JPEG and transparent PNGs as PNG with matching attachment metadata', async () => {
    const status = await database.createNote({
      id: `${actor.id}/statuses/strava-photo-format-1`,
      url: `${actor.id}/statuses/strava-photo-format-1`,
      actorId: actor.id,
      to: ['https://www.w3.org/ns/activitystreams#Public'],
      cc: [],
      text: 'Ride with photos'
    })

    const opaqueWebp = await sharp({
      create: { width: 40, height: 30, channels: 3, background: '#3366cc' }
    })
      .webp()
      .toBuffer()
    const transparentRaw = Buffer.alloc(24 * 24 * 4, 255)
    transparentRaw[3] = 0
    const transparentPng = await sharp(transparentRaw, {
      raw: { width: 24, height: 24, channels: 4 }
    })
      .png()
      .toBuffer()

    vi.mocked(safeImageFetch)
      .mockResolvedValueOnce(
        new Response(new Uint8Array(opaqueWebp), {
          status: 200,
          headers: { 'content-type': 'image/webp' }
        })
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array(transparentPng), {
          status: 200,
          headers: { 'content-type': 'image/png' }
        })
      )

    mockGetStravaActivityPhotos
      .mockResolvedValueOnce([
        { id: 'photo-webp', url: 'https://strava.example/p1.webp' }
      ])
      .mockResolvedValueOnce([
        { id: 'photo-png', url: 'https://strava.example/p2.png' }
      ])

    const result = await attachStravaPhotosToStatus({
      database,
      actor,
      actorId: actor.id,
      statusId: status.id,
      stravaActivityId: '998877',
      accessToken: 'token',
      activity: {
        id: 998877,
        name: 'Morning ride',
        photos: {
          primary: {
            unique_id: 'photo-webp',
            urls: { '600': 'https://strava.example/p1.webp' }
          }
        }
      },
      skipPhotoIds: undefined
    })

    // First test checks the primary opaque WebP photo stored as JPEG.
    expect(result.attachedCount).toBe(1)
    const attachments = await database.getAttachments({ statusId: status.id })
    expect(attachments).toHaveLength(1)
    expect(attachments[0].mediaType).toBe('image/jpeg')
    expect(attachments[0].url.endsWith('.jpg')).toBe(true)

    const row = await database.getMediaByIdForAccount({
      mediaId: attachments[0].mediaId!,
      accountId: actor.account!.id
    })
    const diskBytes = await fs.readFile(
      path.join(mediaRoot, row!.original.path)
    )
    const sniffed = await sharp(diskBytes).metadata()
    expect(sniffed.format).toBe('jpeg')
    expect(row?.original.mimeType).toBe('image/jpeg')
    expect(row?.original.bytes).toBe(diskBytes.length)
    expect(attachments[0].width).toBe(40)
    expect(attachments[0].height).toBe(30)

    // Second test checks a transparent PNG photo stays PNG.
    const status2 = await database.createNote({
      id: `${actor.id}/statuses/strava-photo-format-2`,
      url: `${actor.id}/statuses/strava-photo-format-2`,
      actorId: actor.id,
      to: ['https://www.w3.org/ns/activitystreams#Public'],
      cc: [],
      text: 'Ride with transparent badge'
    })
    await attachStravaPhotosToStatus({
      database,
      actor,
      actorId: actor.id,
      statusId: status2.id,
      stravaActivityId: '998878',
      accessToken: 'token',
      activity: {
        id: 998878,
        name: 'Badge ride',
        photos: {
          primary: {
            unique_id: 'photo-png',
            urls: { '600': 'https://strava.example/p2.png' }
          }
        }
      }
    })
    const attachments2 = await database.getAttachments({ statusId: status2.id })
    expect(attachments2).toHaveLength(1)
    expect(attachments2[0].mediaType).toBe('image/png')
    expect(attachments2[0].url.endsWith('.png')).toBe(true)
    const row2 = await database.getMediaByIdForAccount({
      mediaId: attachments2[0].mediaId!,
      accountId: actor.account!.id
    })
    const diskBytes2 = await fs.readFile(
      path.join(mediaRoot, row2!.original.path)
    )
    expect((await sharp(diskBytes2).metadata()).format).toBe('png')
    expect(row2?.original.bytes).toBe(diskBytes2.length)
  })

  const newStatus = (key: string) =>
    database.createNote({
      id: `${actor.id}/statuses/${key}`,
      url: `${actor.id}/statuses/${key}`,
      actorId: actor.id,
      to: ['https://www.w3.org/ns/activitystreams#Public'],
      cc: [],
      text: 'Ride with photos'
    })

  const attach = async (
    statusId: string,
    stravaActivityId: string,
    photos: { id?: string; url: string }[],
    activity: Partial<StravaActivity> = {}
  ) => {
    const jpeg = await sharp({
      create: { width: 8, height: 8, channels: 3, background: '#3366cc' }
    })
      .jpeg()
      .toBuffer()
    vi.mocked(safeImageFetch).mockImplementation(
      async () =>
        new Response(new Uint8Array(jpeg), {
          status: 200,
          headers: { 'content-type': 'image/jpeg' }
        })
    )
    mockGetStravaActivityPhotos.mockResolvedValueOnce(photos)
    return attachStravaPhotosToStatus({
      database,
      actor,
      actorId: actor.id,
      statusId,
      stravaActivityId,
      accessToken: 'token',
      activity: { id: Number(stravaActivityId), ...activity }
    })
  }

  it('describes photos with the activity’s name, or its sport without one', async () => {
    const photo = { id: 'p1', url: 'https://strava.example/p1.jpg' }
    const named = await newStatus('strava-photo-named')
    await attach(named.id, '501', [photo], { name: ' Evening loop ' })
    const [attachment] = await database.getAttachments({ statusId: named.id })
    expect(attachment.name).toBe('Evening loop')
    const media = await database.getMediaByIdForAccount({
      mediaId: attachment.mediaId!,
      accountId: actor.account!.id
    })
    expect(media?.description).toBe('Evening loop')

    const unnamed = await newStatus('strava-photo-unnamed')
    await attach(unnamed.id, '502', [photo], { name: ' ', sport_type: 'Run' })
    expect(
      (await database.getAttachments({ statusId: unnamed.id }))[0].name
    ).toBe('Photo from a run')
  })

  it.each([
    ['refuses', async () => false],
    ['fails on', async () => Promise.reject(new Error('down'))]
  ])(
    'leaves out a name the content check %s, asking once',
    async (key, answer) => {
      const status = await newStatus(`strava-photo-name-${key}`)
      vi.mocked(isImportAllowed).mockImplementation(
        async (_database, _actor, _visibility, { texts }) =>
          texts.length === 0 || answer()
      )
      try {
        await attach(
          status.id,
          '505',
          [
            { id: 'p1', url: 'https://strava.example/p1.jpg' },
            { id: 'p2', url: 'https://strava.example/p2.jpg' }
          ],
          { name: 'A refused name', sport_type: 'Run' }
        )
        expect(
          vi
            .mocked(isImportAllowed)
            .mock.calls.map(([, , , { texts }]) => texts)
            .filter((texts) => texts.length > 0)
        ).toEqual([['A refused name']])
      } finally {
        vi.mocked(isImportAllowed).mockResolvedValue(true)
      }

      const attachments = await database.getAttachments({ statusId: status.id })
      expect(attachments.map(({ name }) => name)).toEqual([
        'Photo from a run',
        'Photo from a run'
      ])
      const medias = await database.getMediaByIdsForAccount({
        mediaIds: attachments.map(({ mediaId }) => mediaId!),
        accountId: actor.account!.id
      })
      expect(medias.map(({ description }) => description)).toEqual([
        'Photo from a run',
        'Photo from a run'
      ])
    }
  )

  it('never attaches a photo twice, whatever it is described as', async () => {
    const status = await newStatus('strava-photo-again')
    const photos = [
      { id: 'p1', url: 'https://strava.example/p1.jpg' },
      { id: undefined, url: 'https://strava.example/p2.jpg' }
    ]
    const first = await attach(status.id, '503', photos, { name: 'Loop' })
    expect(first.attachedCount).toBe(2)

    // The activity got another name on Strava since.
    const again = await attach(status.id, '503', photos, { name: 'Hill loop' })
    expect(again).toMatchObject({ attachedCount: 0, seenPhotoIds: ['p1'] })
    expect(await database.getAttachments({ statusId: status.id })).toHaveLength(
      2
    )
  })

  it('recognises a photo stored under the old name', async () => {
    const status = await newStatus('strava-photo-old-name')
    // As old as an attachment gets: no media row to read a file name from.
    await database.createAttachment({
      actorId: actor.id,
      statusId: status.id,
      mediaType: 'image/jpeg',
      url: 'https://llun.test/api/v1/files/old.jpg',
      name: 'Strava photo p1'
    })

    const result = await attach(
      status.id,
      '504',
      [
        { id: 'p1', url: 'https://strava.example/p1.jpg' },
        { id: 'p2', url: 'https://strava.example/p2.jpg' }
      ],
      { name: 'Loop' }
    )
    expect(result).toMatchObject({
      attachedCount: 1,
      seenPhotoIds: ['p1', 'p2']
    })
  })
})
