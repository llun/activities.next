import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import sharp from 'sharp'

import { getConfig } from '@/lib/config'
import { MediaStorageType } from '@/lib/config/mediaStorage'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { LocalFileStorage } from '@/lib/services/medias/localFile'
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
})
