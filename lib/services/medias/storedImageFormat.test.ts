import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand
} from '@aws-sdk/client-s3'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import sharp from 'sharp'
import { Readable } from 'stream'

import { getConfig } from '@/lib/config'
import { MediaStorageType } from '@/lib/config/mediaStorage'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { S3FileStorage } from '@/lib/services/medias/S3StorageFile'
import { MAX_HEIGHT, MAX_WIDTH } from '@/lib/services/medias/constants'
import { LocalFileStorage } from '@/lib/services/medias/localFile'
import { uploadImageFixture } from '@/lib/services/medias/uploadImage.fixture'
import { seedDatabase } from '@/lib/stub/database'
import { seedActor1 } from '@/lib/stub/seed/actor1'
import { Actor } from '@/lib/types/domain/actor'

const mockS3Send = vi.fn()

vi.mock('@/lib/config', () => ({
  getConfig: vi.fn()
}))

vi.mock('@/lib/services/storage/s3Client', () => ({
  createStorageS3Client: vi.fn(() => ({ send: mockS3Send }))
}))

vi.mock('@/lib/services/contentChecks/checkUploads', () => ({
  checkUploads: vi.fn().mockResolvedValue(undefined),
  checkAnnouncedUpload: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('@/lib/services/gallery/lookups/publishLookups', () => ({
  publishPlaceLookup: vi.fn().mockResolvedValue(false)
}))

const createPhotoLikeBuffer = (width: number, height: number) => {
  const raw = Buffer.alloc(width * height * 3)
  let seed = 12345
  const next = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed / 0x7fffffff
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 3
      const noise = Math.floor((next() - 0.5) * 28)
      raw[offset] = Math.max(
        0,
        Math.min(255, Math.floor((x / width) * 200 + 20) + noise)
      )
      raw[offset + 1] = Math.max(
        0,
        Math.min(255, Math.floor((y / height) * 180 + 30) + noise)
      )
      raw[offset + 2] = Math.max(
        0,
        Math.min(
          255,
          Math.floor(((x + y) / (width + height)) * 180 + 40) + noise
        )
      )
    }
  }
  return raw
}

const createOpaqueRgbPng = (width = 32, height = 24) =>
  sharp({
    create: { width, height, channels: 3, background: '#3366cc' }
  })
    .png()
    .toBuffer()

const createOpaqueRgbaPng = (width = 32, height = 24) =>
  sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 248, g: 250, b: 252, alpha: 1 }
    }
  })
    .png()
    .toBuffer()

const createTransparentPng = (width = 32, height = 24) => {
  const raw = Buffer.alloc(width * height * 4, 255)
  raw[3] = 128
  return sharp(raw, { raw: { width, height, channels: 4 } })
    .png()
    .toBuffer()
}

const createTransparentWebp = (width = 32, height = 24) => {
  const raw = Buffer.alloc(width * height * 4, 255)
  raw[3] = 64
  return sharp(raw, { raw: { width, height, channels: 4 } })
    .webp({ lossless: true })
    .toBuffer()
}

const createOpaqueWebp = (width = 32, height = 24) =>
  sharp({
    create: { width, height, channels: 3, background: '#3366cc' }
  })
    .webp()
    .toBuffer()

const createRealisticJpeg = (quality: number, width = 320, height = 240) =>
  sharp(createPhotoLikeBuffer(width, height), {
    raw: { width, height, channels: 3 }
  })
    .jpeg({ quality })
    .toBuffer()

const toFile = (buffer: Buffer, name: string, type: string) =>
  new File([new Uint8Array(buffer)], name, { type })

describe('stored image output format across storage drivers', () => {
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
    mediaRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'stored-image-format-'))
    vi.mocked(getConfig).mockReturnValue({
      host: 'llun.test',
      mediaStorage: {
        type: MediaStorageType.LocalFile,
        path: mediaRoot
      }
    } as ReturnType<typeof getConfig>)
  })

  afterEach(async () => {
    await fs.rm(mediaRoot, { recursive: true, force: true })
  })

  const createLocalStorage = () =>
    new LocalFileStorage(
      { type: MediaStorageType.LocalFile, path: mediaRoot },
      'llun.test',
      database
    )

  const createS3Storage = () =>
    new S3FileStorage(
      {
        type: MediaStorageType.S3Storage,
        bucket: 'test-bucket',
        region: 'us-east-1'
      },
      'llun.test',
      database
    )

  const captureS3Puts = () => {
    const puts: { key: string; contentType: string; body: Buffer }[] = []
    mockS3Send.mockImplementation(async (command: unknown) => {
      if (command instanceof PutObjectCommand) {
        puts.push({
          key: command.input.Key ?? '',
          contentType: command.input.ContentType ?? '',
          body: Buffer.from(command.input.Body as Uint8Array)
        })
      }
      return {}
    })
    return puts
  }

  describe('LocalFileStorage', () => {
    it.each([
      {
        label: 'opaque RGB PNG -> JPEG',
        create: () => createOpaqueRgbPng(),
        fileName: 'opaque.png',
        inputType: 'image/png',
        expectedFormat: 'jpeg',
        expectedMime: 'image/jpeg',
        expectedExt: '.jpg'
      },
      {
        label: 'transparent PNG -> PNG',
        create: () => createTransparentPng(),
        fileName: 'transparent.png',
        inputType: 'image/png',
        expectedFormat: 'png',
        expectedMime: 'image/png',
        expectedExt: '.png'
      },
      {
        label: 'RGBA PNG with all opaque pixels -> JPEG',
        create: () => createOpaqueRgbaPng(),
        fileName: 'opaque-alpha.png',
        inputType: 'image/png',
        expectedFormat: 'jpeg',
        expectedMime: 'image/jpeg',
        expectedExt: '.jpg'
      },
      {
        label: 'still opaque WebP -> JPEG',
        create: () => createOpaqueWebp(),
        fileName: 'still.webp',
        inputType: 'image/webp',
        expectedFormat: 'jpeg',
        expectedMime: 'image/jpeg',
        expectedExt: '.jpg'
      },
      {
        label: 'still transparent WebP -> PNG',
        create: () => createTransparentWebp(),
        fileName: 'still-alpha.webp',
        inputType: 'image/webp',
        expectedFormat: 'png',
        expectedMime: 'image/png',
        expectedExt: '.png'
      }
    ])(
      'stores $label with matching bytes, mimeType, extension and size',
      async ({
        create,
        fileName,
        inputType,
        expectedFormat,
        expectedMime,
        expectedExt
      }) => {
        const saved = await createLocalStorage().saveFile(actor, {
          file: toFile(await create(), fileName, inputType)
        })
        expect(saved).not.toBeNull()
        expect(saved?.mime_type).toBe(expectedMime)
        expect(saved?.url.endsWith(expectedExt)).toBe(true)

        const row = await database.getMediaByIdForAccount({
          mediaId: saved!.id,
          accountId: actor.account!.id
        })
        expect(row?.original.mimeType).toBe(expectedMime)
        expect(row?.original.path.endsWith(expectedExt)).toBe(true)

        const diskBytes = await fs.readFile(
          path.join(mediaRoot, row!.original.path)
        )
        const sniffed = await sharp(diskBytes).metadata()
        expect(sniffed.format).toBe(expectedFormat)
        expect(row?.original.bytes).toBe(diskBytes.length)
        expect(row?.original.metaData).toMatchObject({
          width: sniffed.width,
          height: sniffed.height
        })
      }
    )

    it('keeps JPEG uploads as JPEG without growing needlessly', async () => {
      const inputBytes = await createRealisticJpeg(85)
      const saved = await createLocalStorage().saveFile(actor, {
        file: toFile(inputBytes, 'photo.jpg', 'image/jpeg')
      })
      const row = await database.getMediaByIdForAccount({
        mediaId: saved!.id,
        accountId: actor.account!.id
      })
      const diskBytes = await fs.readFile(
        path.join(mediaRoot, row!.original.path)
      )
      const sniffed = await sharp(diskBytes).metadata()

      expect(sniffed.format).toBe('jpeg')
      expect(row?.original.mimeType).toBe('image/jpeg')
      expect(row?.original.path.endsWith('.jpg')).toBe(true)
      expect(row?.original.bytes).toBe(diskBytes.length)
      expect(diskBytes.length).toBeLessThanOrEqual(inputBytes.length)
    })

    it.each(['webp', 'gif'] as const)(
      'keeps animated %s as animated WebP with a still JPEG preview',
      async (format) => {
        const inputBytes = await uploadImageFixture(format, { animated: true })
        const saved = await createLocalStorage().saveFile(actor, {
          file: toFile(inputBytes, `anim.${format}`, `image/${format}`)
        })
        const row = await database.getMediaByIdForAccount({
          mediaId: saved!.id,
          accountId: actor.account!.id
        })
        const diskBytes = await fs.readFile(
          path.join(mediaRoot, row!.original.path)
        )
        const sniffed = await sharp(diskBytes).metadata()

        expect(sniffed.format).toBe('webp')
        expect(sniffed.pages).toBe(2)
        expect(row?.original.mimeType).toBe('image/webp')
        expect(row?.original.path.endsWith('.webp')).toBe(true)
        expect(row?.original.bytes).toBe(diskBytes.length)

        expect(row?.thumbnail?.mimeType).toBe('image/jpeg')
        expect(row?.thumbnail?.path.endsWith('-thumbnail.jpg')).toBe(true)
        const thumbBytes = await fs.readFile(
          path.join(mediaRoot, row!.thumbnail!.path)
        )
        expect((await sharp(thumbBytes).metadata()).format).toBe('jpeg')
        expect(row?.thumbnail?.bytes).toBe(thumbBytes.length)
      }
    )

    it('records the resized dimensions when an upload exceeds the 4000px cap', async () => {
      const large = await createOpaqueRgbPng(
        MAX_WIDTH + 200,
        (MAX_HEIGHT + 200) / 2
      )
      const saved = await createLocalStorage().saveFile(actor, {
        file: toFile(large, 'large.png', 'image/png')
      })
      const row = await database.getMediaByIdForAccount({
        mediaId: saved!.id,
        accountId: actor.account!.id
      })
      const diskBytes = await fs.readFile(
        path.join(mediaRoot, row!.original.path)
      )
      const sniffed = await sharp(diskBytes).metadata()

      expect(sniffed.width).toBe(MAX_WIDTH)
      expect(sniffed.height).toBe(MAX_HEIGHT / 2)
      expect(row?.original.metaData).toMatchObject({
        width: MAX_WIDTH,
        height: MAX_HEIGHT / 2
      })
    })
  })

  describe('S3FileStorage synchronous upload', () => {
    it.each([
      {
        label: 'opaque RGB PNG -> JPEG',
        create: () => createOpaqueRgbPng(),
        fileName: 'opaque.png',
        inputType: 'image/png',
        expectedFormat: 'jpeg',
        expectedMime: 'image/jpeg',
        expectedExt: '.jpg'
      },
      {
        label: 'transparent PNG -> PNG',
        create: () => createTransparentPng(),
        fileName: 'transparent.png',
        inputType: 'image/png',
        expectedFormat: 'png',
        expectedMime: 'image/png',
        expectedExt: '.png'
      },
      {
        label: 'RGBA PNG with all opaque pixels -> JPEG',
        create: () => createOpaqueRgbaPng(),
        fileName: 'opaque-alpha.png',
        inputType: 'image/png',
        expectedFormat: 'jpeg',
        expectedMime: 'image/jpeg',
        expectedExt: '.jpg'
      },
      {
        label: 'still opaque WebP -> JPEG',
        create: () => createOpaqueWebp(),
        fileName: 'still.webp',
        inputType: 'image/webp',
        expectedFormat: 'jpeg',
        expectedMime: 'image/jpeg',
        expectedExt: '.jpg'
      },
      {
        label: 'still transparent WebP -> PNG',
        create: () => createTransparentWebp(),
        fileName: 'still-alpha.webp',
        inputType: 'image/webp',
        expectedFormat: 'png',
        expectedMime: 'image/png',
        expectedExt: '.png'
      }
    ])(
      'stores $label with matching S3 ContentType, key, bytes and DB mimeType',
      async ({
        create,
        fileName,
        inputType,
        expectedFormat,
        expectedMime,
        expectedExt
      }) => {
        const puts = captureS3Puts()
        const saved = await createS3Storage().saveFile(actor, {
          file: toFile(await create(), fileName, inputType)
        })
        expect(puts).toHaveLength(1)
        expect(puts[0].contentType).toBe(expectedMime)
        expect(puts[0].key.endsWith(expectedExt)).toBe(true)

        const sniffed = await sharp(puts[0].body).metadata()
        expect(sniffed.format).toBe(expectedFormat)

        const row = await database.getMediaByIdForAccount({
          mediaId: saved!.id,
          accountId: actor.account!.id
        })
        expect(saved?.mime_type).toBe(expectedMime)
        expect(row?.original.mimeType).toBe(expectedMime)
        expect(row?.original.path).toBe(puts[0].key)
        expect(row?.original.bytes).toBe(puts[0].body.length)
        expect(row?.original.metaData).toMatchObject({
          width: sniffed.width,
          height: sniffed.height
        })
      }
    )

    it('keeps JPEG uploads as JPEG without growing needlessly on S3', async () => {
      const puts = captureS3Puts()
      const inputBytes = await createRealisticJpeg(85)
      const saved = await createS3Storage().saveFile(actor, {
        file: toFile(inputBytes, 'photo.jpg', 'image/jpeg')
      })
      expect(puts).toHaveLength(1)
      expect(puts[0].contentType).toBe('image/jpeg')
      expect(puts[0].key.endsWith('.jpg')).toBe(true)
      expect((await sharp(puts[0].body).metadata()).format).toBe('jpeg')
      expect(puts[0].body.length).toBeLessThanOrEqual(inputBytes.length)

      const row = await database.getMediaByIdForAccount({
        mediaId: saved!.id,
        accountId: actor.account!.id
      })
      expect(row?.original.bytes).toBe(puts[0].body.length)
    })
  })

  describe('S3FileStorage presigned completion', () => {
    const completePresigned = async (
      inputBytes: Buffer,
      declaredType: string,
      fileName: string
    ) => {
      const pendingKey = `medias/2026-01-01/pending-${path.extname(fileName)}`
      const created = await database.createMedia({
        actorId: actor.id,
        original: {
          path: pendingKey,
          bytes: inputBytes.length,
          mimeType: declaredType,
          metaData: {
            width: 1,
            height: 1,
            upload: {
              state: 'pending',
              contentType: declaredType,
              size: inputBytes.length
            }
          },
          fileName
        }
      })
      const puts: { key: string; contentType: string; body: Buffer }[] = []
      mockS3Send.mockImplementation(async (command: unknown) => {
        if (command instanceof HeadObjectCommand) {
          return {
            ContentLength: inputBytes.length,
            ContentType: declaredType,
            Metadata: {}
          }
        }
        if (command instanceof GetObjectCommand) {
          return { Body: Readable.from([inputBytes]) }
        }
        if (command instanceof PutObjectCommand) {
          puts.push({
            key: command.input.Key ?? '',
            contentType: command.input.ContentType ?? '',
            body: Buffer.from(command.input.Body as Uint8Array)
          })
          return {}
        }
        if (command instanceof DeleteObjectCommand) {
          return {}
        }
        return {}
      })

      const result = await createS3Storage().completePresignedUpload(
        actor,
        created!.id
      )
      const row = await database.getMediaByIdForAccount({
        mediaId: created!.id,
        accountId: actor.account!.id
      })
      return { result, row, puts }
    }

    it.each([
      {
        label: 'opaque RGB PNG -> JPEG',
        create: () => createOpaqueRgbPng(),
        fileName: 'opaque.png',
        inputType: 'image/png',
        expectedFormat: 'jpeg',
        expectedMime: 'image/jpeg',
        expectedExt: '.jpg'
      },
      {
        label: 'transparent PNG -> PNG',
        create: () => createTransparentPng(),
        fileName: 'transparent.png',
        inputType: 'image/png',
        expectedFormat: 'png',
        expectedMime: 'image/png',
        expectedExt: '.png'
      },
      {
        label: 'RGBA PNG with all opaque pixels -> JPEG',
        create: () => createOpaqueRgbaPng(),
        fileName: 'opaque-alpha.png',
        inputType: 'image/png',
        expectedFormat: 'jpeg',
        expectedMime: 'image/jpeg',
        expectedExt: '.jpg'
      },
      {
        label: 'still opaque WebP -> JPEG',
        create: () => createOpaqueWebp(),
        fileName: 'still.webp',
        inputType: 'image/webp',
        expectedFormat: 'jpeg',
        expectedMime: 'image/jpeg',
        expectedExt: '.jpg'
      },
      {
        label: 'still transparent WebP -> PNG',
        create: () => createTransparentWebp(),
        fileName: 'still-alpha.webp',
        inputType: 'image/webp',
        expectedFormat: 'png',
        expectedMime: 'image/png',
        expectedExt: '.png'
      }
    ])(
      'completes presigned $label with matching S3 ContentType, key, bytes and DB mimeType',
      async ({
        create,
        fileName,
        inputType,
        expectedFormat,
        expectedMime,
        expectedExt
      }) => {
        const { result, row, puts } = await completePresigned(
          await create(),
          inputType,
          fileName
        )

        expect(puts).toHaveLength(1)
        expect(puts[0].contentType).toBe(expectedMime)
        expect(puts[0].key.endsWith(expectedExt)).toBe(true)

        const sniffed = await sharp(puts[0].body).metadata()
        expect(sniffed.format).toBe(expectedFormat)

        expect(result?.mime_type).toBe(expectedMime)
        expect(result?.url.endsWith(expectedExt)).toBe(true)
        expect(row?.original.mimeType).toBe(expectedMime)
        expect(row?.original.path).toBe(puts[0].key)
        expect(row?.original.bytes).toBe(puts[0].body.length)
        expect(row?.original.metaData).toMatchObject({
          width: sniffed.width,
          height: sniffed.height
        })
      }
    )

    it('keeps presigned animated WebP as animated WebP with a still JPEG preview', async () => {
      const inputBytes = await uploadImageFixture('webp', { animated: true })
      const { result, row, puts } = await completePresigned(
        inputBytes,
        'image/webp',
        'anim.webp'
      )

      expect(puts).toHaveLength(2)
      expect(puts[0].contentType).toBe('image/webp')
      expect(puts[0].key.endsWith('.webp')).toBe(true)
      const sniffed = await sharp(puts[0].body).metadata()
      expect(sniffed.format).toBe('webp')
      expect(sniffed.pages).toBe(2)

      expect(puts[1].contentType).toBe('image/jpeg')
      expect(puts[1].key.endsWith('-thumbnail.jpg')).toBe(true)
      expect((await sharp(puts[1].body).metadata()).format).toBe('jpeg')

      expect(result?.mime_type).toBe('image/webp')
      expect(row?.original.mimeType).toBe('image/webp')
      expect(row?.thumbnail?.mimeType).toBe('image/jpeg')
    })

    it('keeps presigned JPEG as JPEG without growing needlessly', async () => {
      const inputBytes = await createRealisticJpeg(85)
      const { row, puts } = await completePresigned(
        inputBytes,
        'image/jpeg',
        'photo.jpg'
      )

      expect(puts).toHaveLength(1)
      expect(puts[0].contentType).toBe('image/jpeg')
      expect((await sharp(puts[0].body).metadata()).format).toBe('jpeg')
      expect(puts[0].body.length).toBeLessThanOrEqual(inputBytes.length)
      expect(row?.original.bytes).toBe(puts[0].body.length)
    })
  })
})
