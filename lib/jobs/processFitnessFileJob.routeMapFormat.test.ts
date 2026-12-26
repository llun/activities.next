import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import sharp from 'sharp'

import { MediaStorageType } from '@/lib/config/mediaStorage'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { PROCESS_FITNESS_FILE_JOB_NAME } from '@/lib/jobs/names'
import { processFitnessFileJob } from '@/lib/jobs/processFitnessFileJob'
import { getFitnessFileBuffer } from '@/lib/services/fitness-files'
import { generateMapImage } from '@/lib/services/fitness-files/generateMapImage'
import { parseFitnessFile } from '@/lib/services/fitness-files/parseFitnessFile'
import { seedDatabase } from '@/lib/stub/database'
import { seedActor1 } from '@/lib/stub/seed/actor1'
import { Actor } from '@/lib/types/domain/actor'
import { StatusType } from '@/lib/types/domain/status'

// The suite-wide config mock carries no media storage, so the storage service is
// pointed at a real local driver over a temp directory. Everything below it —
// encoding, attachment metadata, the database rows — is the production path.
const mediaRootHolder = vi.hoisted(() => ({ path: '' }))

vi.mock('@/lib/services/medias', async () => {
  const { LocalFileStorage } = await vi.importActual<
    typeof import('@/lib/services/medias/localFile')
  >('@/lib/services/medias/localFile')
  const storageFor = (database: Database) =>
    new LocalFileStorage(
      { type: MediaStorageType.LocalFile, path: mediaRootHolder.path },
      'llun.test',
      database
    )
  return {
    saveMedia: (
      database: Database,
      actor: Actor,
      media: unknown,
      options?: unknown
    ) => storageFor(database).saveFile(actor, media as never, options as never),
    deleteMediaFile: (database: Database, filePath: string) =>
      storageFor(database).deleteFile(filePath)
  }
})

vi.mock('@/lib/services/queue', () => ({
  getQueue: vi.fn().mockReturnValue({
    publish: vi.fn().mockResolvedValue(undefined)
  })
}))

vi.mock('@/lib/services/fitness-files', async (original) => {
  const actual = await original<typeof import('@/lib/services/fitness-files')>()
  return {
    ...actual,
    getFitnessFileBuffer: vi.fn()
  }
})

vi.mock('@/lib/services/fitness-files/parseFitnessFile', () => ({
  parseFitnessFile: vi.fn(),
  isParseableFitnessFileType: vi.fn().mockReturnValue(true)
}))

vi.mock('@/lib/services/fitness-files/generateMapImage', () => ({
  generateMapImage: vi.fn()
}))

const mockSendNotificationAlerts = vi.fn()
vi.mock('@/lib/services/notifications/sendNotificationAlerts', () => ({
  sendNotificationAlerts: (...args: unknown[]) =>
    mockSendNotificationAlerts(...args)
}))

describe('processFitnessFileJob route map JPEG storage', () => {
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
    mediaRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'route-map-format-'))
    mediaRootHolder.path = mediaRoot
  })

  afterEach(async () => {
    await fs.rm(mediaRoot, { recursive: true, force: true })
  })

  it('stores a 4-channel opaque route map PNG as a 4:4:4 baseline JPEG and reuses it for email', async () => {
    // Matches generateMapImage: 4-channel RGBA PNG with an opaque background
    // and a saturated red polyline over pale tiles.
    const width = 120
    const height = 90
    const pixels = Buffer.alloc(width * height * 4)
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const offset = (y * width + x) * 4
        const onLine = Math.abs(x - y * 1.2) < 2
        pixels[offset] = onLine ? 255 : 248
        pixels[offset + 1] = onLine ? 59 : 250
        pixels[offset + 2] = onLine ? 48 : 252
        pixels[offset + 3] = 255
      }
    }
    const routeMapPng = await sharp(pixels, {
      raw: { width, height, channels: 4 }
    })
      .png()
      .toBuffer()

    const status = await database.createNote({
      id: `${actor.id}/statuses/route-map-jpeg-1`,
      url: `${actor.id}/statuses/route-map-jpeg-1`,
      actorId: actor.id,
      to: ['https://www.w3.org/ns/activitystreams#Public'],
      cc: [],
      text: 'Morning run'
    })
    const fitnessFile = await database.createFitnessFile({
      actorId: actor.id,
      statusId: status.id,
      path: 'fitness/morning-run.fit',
      fileName: 'morning-run.fit',
      fileType: 'fit',
      mimeType: 'application/vnd.ant.fit',
      bytes: 1024
    })

    vi.mocked(getFitnessFileBuffer).mockResolvedValue(Buffer.from('fit-bytes'))
    vi.mocked(parseFitnessFile).mockResolvedValue({
      coordinates: [
        { lat: 51.5007, lng: -0.1246 },
        { lat: 51.5033, lng: -0.1195 }
      ],
      trackPoints: [],
      totalDistanceMeters: 5000,
      totalDurationSeconds: 1500,
      elevationGainMeters: 40,
      activityType: 'run',
      startTime: new Date('2026-06-01T07:00:00Z')
    })
    vi.mocked(generateMapImage).mockResolvedValue(routeMapPng)

    await processFitnessFileJob(database, {
      id: 'job-route-map-jpeg',
      name: PROCESS_FITNESS_FILE_JOB_NAME,
      data: {
        actorId: actor.id,
        statusId: status.id,
        fitnessFileId: fitnessFile!.id,
        notifyOnComplete: true
      }
    })

    const updatedFile = await database.getFitnessFile({ id: fitnessFile!.id })
    expect(updatedFile?.hasMapData).toBe(true)
    expect(updatedFile?.mapImagePath?.endsWith('.jpg')).toBe(true)
    // Route map is already a baseline JPEG, so no second email copy is written.
    expect(updatedFile?.mapImageEmailPath).toBeUndefined()

    const storedStatus = await database.getStatus({
      statusId: status.id,
      withReplies: false
    })
    expect(storedStatus?.type).toBe(StatusType.enum.Note)
    if (storedStatus?.type !== StatusType.enum.Note) {
      throw new Error('Expected Note status')
    }
    expect(storedStatus.attachments).toHaveLength(1)
    const [attachment] = storedStatus.attachments
    expect(attachment.mediaType).toBe('image/jpeg')
    expect(attachment.url.endsWith('.jpg')).toBe(true)
    expect(attachment.width).toBe(width)
    expect(attachment.height).toBe(height)

    // Sniff the actual file written to disk.
    const filesOnDisk = await fs.readdir(mediaRoot)
    expect(filesOnDisk).toHaveLength(1)
    const diskBytes = await fs.readFile(path.join(mediaRoot, filesOnDisk[0]))
    const sniffed = await sharp(diskBytes).metadata()
    expect(sniffed.format).toBe('jpeg')
    expect(sniffed.chromaSubsampling).toBe('4:4:4')
    expect(sniffed.isProgressive).toBe(false)
    expect(sniffed.width).toBe(width)
    expect(sniffed.height).toBe(height)

    const mediaRow = await database.getMediaByIdForAccount({
      mediaId: attachment.mediaId!,
      accountId: actor.account!.id
    })
    expect(mediaRow?.original.mimeType).toBe('image/jpeg')
    expect(mediaRow?.original.bytes).toBe(diskBytes.length)

    // Email uses the stored JPEG directly.
    expect(mockSendNotificationAlerts).toHaveBeenCalledTimes(1)
    const emailHtml =
      mockSendNotificationAlerts.mock.calls[0][0].events[0].emailContent.html
    expect(emailHtml).toContain(`<img src="${attachment.url}"`)
  })
})
