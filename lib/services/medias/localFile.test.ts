import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import sharp from 'sharp'

import { MediaStorageType } from '@/lib/config/mediaStorage'
import { Database } from '@/lib/database/types'
import { extractVideoImage } from '@/lib/services/medias/extractVideoImage'
import { extractVideoMeta } from '@/lib/services/medias/extractVideoMeta'
import { Actor } from '@/lib/types/domain/actor'

import { createBrowserResizedJpeg } from './browserResizedJpeg.fixture'
import { MAX_HEIGHT, MAX_WIDTH } from './constants'
import { MediaValidationError } from './errors'
import { readMediaExif } from './exif/readMediaExif'
import { LocalFileStorage } from './localFile'
import { getServerQuotaLimit } from './quota'
import { MediaSchema } from './types'
import { uploadImageFixture } from './uploadImage.fixture'

vi.mock('@/lib/utils/logger', () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn()
  }
}))

vi.mock('@/lib/services/medias/extractVideoMeta', () => ({
  extractVideoMeta: vi.fn()
}))

vi.mock('@/lib/services/medias/extractVideoImage', () => ({
  extractVideoImage: vi.fn()
}))

const mockMaxUploadSize = vi.fn()
vi.mock('@/lib/services/medias/uploadSizeLimit', async (importActual) => {
  const actual =
    await importActual<typeof import('@/lib/services/medias/uploadSizeLimit')>()
  return {
    ...actual,
    getMaxMediaUploadSize: (
      ...args: Parameters<typeof actual.getMaxMediaUploadSize>
    ) => mockMaxUploadSize(...args) ?? actual.getMaxMediaUploadSize(...args)
  }
})

// Wrapped, not replaced: the real analysis still runs, and the test can see
// which bytes it was handed.
vi.mock('@/lib/services/medias/imageAnalysis', async (importActual) => {
  const actual =
    await importActual<typeof import('@/lib/services/medias/imageAnalysis')>()
  return { ...actual, analyzeImageBuffer: vi.fn(actual.analyzeImageBuffer) }
})

// A real 1x1 PNG, so the preview branch runs sharp for real rather than against
// a stand-in the production code could never receive: `extractVideoImage`
// resolves a frame or rejects, never null.
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

describe('LocalFileStorage.getFile', () => {
  let tempDir: string
  let mediaRoot: string

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'activities-media-'))
    mediaRoot = path.join(tempDir, 'media')
    await fs.mkdir(mediaRoot)
  })

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  const createStorage = () =>
    new LocalFileStorage(
      {
        type: MediaStorageType.LocalFile,
        path: mediaRoot
      },
      'llun.test',
      {} as Database
    )

  it('reads files inside the media root', async () => {
    await fs.writeFile(path.join(mediaRoot, 'avatar.png'), 'image-data')

    const result = await createStorage().getFile('avatar.png')

    // Streamed, not buffered (F052): the files route is unauthenticated.
    expect(result).toMatchObject({
      type: 'stream',
      contentType: 'image/png',
      contentLength: 'image-data'.length
    })
    if (result?.type !== 'stream') throw new Error('expected a stream')
    expect(result.stream).toBeInstanceOf(ReadableStream)
    await expect(new Response(result.stream).text()).resolves.toBe('image-data')
  })

  it('returns null for a missing file', async () => {
    await expect(createStorage().getFile('missing.png')).resolves.toBeNull()
  })

  it('returns null when a relative path escapes the media root', async () => {
    await fs.mkdir(path.join(mediaRoot, 'nested'))
    await fs.writeFile(path.join(tempDir, 'secret.png'), 'secret-data')

    const result = await createStorage().getFile('nested/../../secret.png')

    expect(result).toBeNull()
  })

  it('returns null when an absolute path escapes the media root', async () => {
    const outsidePath = path.join(tempDir, 'absolute-secret.png')
    await fs.writeFile(outsidePath, 'secret-data')

    const result = await createStorage().getFile(outsidePath)

    expect(result).toBeNull()
  })
})

describe('LocalFileStorage.deleteFile', () => {
  let tempDir: string
  let mediaRoot: string
  let outsidePath: string

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'activities-media-'))
    mediaRoot = path.join(tempDir, 'media')
    await fs.mkdir(mediaRoot)
    outsidePath = path.join(tempDir, 'secret.png')
    await fs.writeFile(outsidePath, 'secret-data')
  })

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  const createStorage = () =>
    new LocalFileStorage(
      {
        type: MediaStorageType.LocalFile,
        path: mediaRoot
      },
      'llun.test',
      {} as Database
    )

  it('removes a file inside the media root', async () => {
    const storedPath = path.join(mediaRoot, 'avatar.png')
    await fs.writeFile(storedPath, 'image-data')

    await expect(createStorage().deleteFile('avatar.png')).resolves.toBe(true)
    await expect(fs.access(storedPath)).rejects.toThrow()
  })

  it('refuses a relative path that escapes the media root', async () => {
    await fs.mkdir(path.join(mediaRoot, 'nested'))

    await expect(
      createStorage().deleteFile('nested/../../secret.png')
    ).resolves.toBe(false)
    await expect(fs.readFile(outsidePath, 'utf8')).resolves.toBe('secret-data')
  })

  it('refuses an absolute path outside the media root', async () => {
    await expect(createStorage().deleteFile(outsidePath)).resolves.toBe(false)
    await expect(fs.readFile(outsidePath, 'utf8')).resolves.toBe('secret-data')
  })

  // Sits directly beside the refusal above and returns the opposite boolean for
  // a path that is also not there, so pin which is which: a missing file inside
  // the root is already-deleted, a path outside it is refused.
  it('reports a missing file inside the media root as already deleted', async () => {
    await expect(createStorage().deleteFile('never-stored.png')).resolves.toBe(
      true
    )
  })

  // `ACTIVITIES_MEDIA_STORAGE_PATH` defaults to `./uploads`, so a root relative
  // to the working directory is the shipped configuration, not a curiosity.
  it('confines paths under a storage root configured relatively', async () => {
    const relativeRoot = path.relative(process.cwd(), mediaRoot)
    expect(path.isAbsolute(relativeRoot)).toBe(false)
    const storage = new LocalFileStorage(
      { type: MediaStorageType.LocalFile, path: relativeRoot },
      'llun.test',
      {} as Database
    )
    await fs.writeFile(path.join(mediaRoot, 'avatar.png'), 'image-data')

    await expect(storage.deleteFile('avatar.png')).resolves.toBe(true)
    await expect(
      storage.deleteFile(path.join('nested', '..', '..', 'secret.png'))
    ).resolves.toBe(false)
    await expect(fs.readFile(outsidePath, 'utf8')).resolves.toBe('secret-data')
  })
})

describe('LocalFileStorage image output format', () => {
  let tempDir: string
  let mediaRoot: string

  const actor = { id: 'actor-1', account: { id: 'account-1' } } as Actor

  const database = {
    createMedia: vi.fn(),
    getActorFromId: vi.fn(),
    getBillingSubscription: vi.fn().mockResolvedValue(null),
    getStorageUsageForAccount: vi.fn(),
    getFitnessStorageUsageForAccount: vi.fn()
  } as unknown as jest.Mocked<Database>

  const createPngFile = async (name = 'route-map.png') => {
    const buffer = await sharp({
      create: {
        width: 40,
        height: 30,
        channels: 3,
        background: { r: 255, g: 59, b: 48 }
      }
    })
      .png()
      .toBuffer()
    return new File([new Uint8Array(buffer)], name, { type: 'image/png' })
  }

  beforeEach(async () => {
    vi.clearAllMocks()
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'activities-media-'))
    mediaRoot = path.join(tempDir, 'media')
    await fs.mkdir(mediaRoot)

    database.getActorFromId.mockResolvedValue(actor)
    database.getStorageUsageForAccount.mockResolvedValue(0)
    database.getFitnessStorageUsageForAccount.mockResolvedValue(0)
    database.createMedia.mockImplementation((async (params: unknown) => ({
      id: 'media-1',
      actorId: actor.id,
      ...(params as object)
    })) as never)
  })

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  const createStorage = () =>
    new LocalFileStorage(
      { type: MediaStorageType.LocalFile, path: mediaRoot },
      'llun.test',
      database
    )

  const readStored = async (storedPath: string) =>
    sharp(await fs.readFile(path.join(mediaRoot, storedPath))).metadata()

  const readStoredFormat = async (storedPath: string) =>
    (await readStored(storedPath)).format

  it.each(['webp', 'gif', 'avif'] as const)(
    'accepts and stores %s uploads',
    async (format) => {
      const bytes = await uploadImageFixture(format)
      const media = MediaSchema.parse({
        file: new File([new Uint8Array(bytes)], `photo.${format}`, {
          type: `image/${format}`
        })
      })
      const result = await createStorage().saveFile(actor, media)
      const stored = database.createMedia.mock.calls[0][0]
      expect(result?.type).toBe('image')
      expect(await readStoredFormat(stored.original.path)).toBe('webp')
    }
  )

  it.each(['gif', 'webp'] as const)(
    'keeps %s frames, with a static preview and JPEG rendition',
    async (format) => {
      const bytes = await uploadImageFixture(format, { animated: true })
      const file = new File([new Uint8Array(bytes)], `animation.${format}`, {
        type: `image/${format}`
      })
      await createStorage().saveFile(actor, { file })
      const stored = database.createMedia.mock.calls[0][0]
      expect((await readStored(stored.original.path)).pages).toBe(2)
      expect(stored.original.metaData).toMatchObject({
        width: 8,
        height: 6,
        pages: 2
      })
      expect(stored.thumbnail).toBeDefined()
      expect((await readStored(stored.thumbnail!.path)).pages ?? 1).toBe(1)
      const rendition = await createStorage().saveImageRendition(
        actor,
        file,
        'jpeg'
      )
      expect(await readStored(rendition!.path)).toMatchObject({
        format: 'jpeg',
        width: 8,
        height: 6
      })
    }
  )

  it.each(['jpeg', 'webp', 'avif'] as const)(
    'strips GPS from stored %s bytes and records oriented dimensions',
    async (format) => {
      const bytes = await uploadImageFixture(format, { exif: true })
      expect((await readMediaExif(bytes)).latitude).toBe(51.5)
      await createStorage().saveFile(actor, {
        file: new File([new Uint8Array(bytes)], `photo.${format}`, {
          type: `image/${format}`
        })
      })
      const stored = database.createMedia.mock.calls[0][0]
      const storedBytes = await fs.readFile(
        path.join(mediaRoot, stored.original.path)
      )
      const storedMetadata = await sharp(storedBytes).metadata()
      expect(storedMetadata.exif).toBeUndefined()
      expect((await readMediaExif(storedBytes)).latitude).toBeNull()
      expect(storedMetadata).toMatchObject({ width: 6, height: 8 })
      expect(stored.original.metaData).toMatchObject({ width: 6, height: 8 })
    }
  )

  it('analyses the resized stored copy, not the raw upload', async () => {
    const bytes = await sharp({
      create: { width: 5000, height: 3000, channels: 3, background: '#3366cc' }
    })
      .png()
      .toBuffer()
    await createStorage().saveFile(actor, {
      file: new File([new Uint8Array(bytes)], 'large.png', {
        type: 'image/png'
      })
    })

    const { analyzeImageBuffer } =
      await import('@/lib/services/medias/imageAnalysis')
    const calls = vi.mocked(analyzeImageBuffer).mock.calls
    expect(calls.length).toBeGreaterThan(0)
    for (const [buffer] of calls) {
      const metadata = await sharp(buffer).metadata()
      expect(metadata.width).toBeLessThanOrEqual(MAX_WIDTH)
      expect(metadata.height).toBeLessThanOrEqual(MAX_HEIGHT)
    }
  })

  // A noisy JPEG at low quality re-encodes into a much larger near-lossless
  // WebP, which is the case the stored-size checks exist for. The pattern is
  // deterministic so the sizes are too.
  const createNoisyJpegFile = async (name = 'noise.jpg') => {
    const width = 300
    const height = 200
    const noise = Buffer.alloc(width * height * 3)
    let seed = 1
    for (let index = 0; index < noise.length; index += 1) {
      seed = (seed * 1103515245 + 12345) % 2147483648
      noise[index] = seed % 256
    }
    const buffer = await sharp(noise, {
      raw: { width, height, channels: 3 }
    })
      .jpeg({ quality: 10 })
      .toBuffer()
    return new File([new Uint8Array(buffer)], name, { type: 'image/jpeg' })
  }

  it('records the stored byte size, not the upload size', async () => {
    const file = await createNoisyJpegFile()
    await createStorage().saveFile(actor, { file })

    const stored = database.createMedia.mock.calls[0][0]
    const storedSize = (
      await fs.stat(path.join(mediaRoot, stored.original.path))
    ).size
    expect(stored.original.bytes).toBe(storedSize)
    expect(stored.original.bytes).toBeGreaterThan(file.size)
  })

  it('refuses when the stored copy exceeds the per-file limit', async () => {
    mockMaxUploadSize.mockResolvedValueOnce(1)

    await expect(
      createStorage().saveFile(actor, { file: await createPngFile() })
    ).rejects.toThrow(
      'Uploaded image is too large once its metadata is removed'
    )
    expect(database.createMedia).not.toHaveBeenCalled()
    await expect(fs.readdir(mediaRoot)).resolves.toEqual([])
  })

  it('refuses when the stored copy would exceed the remaining quota', async () => {
    const file = await createNoisyJpegFile()
    // Exactly enough room for the upload's own size, not for the larger copy
    // the encoder writes.
    database.getStorageUsageForAccount.mockResolvedValue(
      getServerQuotaLimit() - file.size
    )

    await expect(createStorage().saveFile(actor, { file })).rejects.toThrow(
      'This does not fit in your storage.'
    )
    expect(database.createMedia).not.toHaveBeenCalled()
    await expect(fs.readdir(mediaRoot)).resolves.toEqual([])
  })

  it.each(['png', 'garbage'] as const)(
    'refuses %s declared as webp before storing',
    async (format) => {
      const bytes =
        format === 'png'
          ? await uploadImageFixture('png')
          : Buffer.from('not an image')
      await expect(
        createStorage().saveFile(actor, {
          file: new File([new Uint8Array(bytes)], 'photo.webp', {
            type: 'image/webp'
          })
        })
      ).rejects.toBeInstanceOf(MediaValidationError)
      expect(database.createMedia).not.toHaveBeenCalled()
      expect(await fs.readdir(mediaRoot)).toEqual([])
    }
  )

  it('stores uploads as webp by default', async () => {
    const stored = await createStorage().saveFile(actor, {
      file: await createPngFile()
    })

    const storedPath = vi.mocked(database.createMedia).mock.calls[0][0].original
      .path
    expect(storedPath).toMatch(/\.webp$/)
    expect(await readStoredFormat(storedPath)).toBe('webp')
    expect(stored?.url).toBe(`https://llun.test/api/v1/files/${storedPath}`)
  })

  it('stores a jpeg rendition without creating a media row', async () => {
    const rendition = await createStorage().saveImageRendition(
      actor,
      await createPngFile(),
      'jpeg'
    )

    expect(rendition?.mimeType).toBe('image/jpeg')
    expect(rendition?.path).toMatch(/\.jpg$/)
    expect(rendition?.url).toBe(
      `https://llun.test/api/v1/files/${rendition?.path}`
    )
    expect(await readStoredFormat(rendition!.path)).toBe('jpeg')
    expect(database.createMedia).not.toHaveBeenCalled()

    // The reported size and dimensions describe the file that was WRITTEN, not
    // the image that came in — the same reason saveThumbnail reads outputInfo.
    const stored = await readStored(rendition!.path)
    expect(rendition?.bytes).toBe(
      (await fs.stat(path.join(mediaRoot, rendition!.path))).size
    )
    expect(rendition?.metaData).toEqual({
      width: stored.width,
      height: stored.height
    })
  })

  it('stores a webp rendition when webp is requested', async () => {
    const rendition = await createStorage().saveImageRendition(
      actor,
      await createPngFile(),
      'webp'
    )

    expect(rendition?.mimeType).toBe('image/webp')
    expect(rendition?.path).toMatch(/\.webp$/)
    expect(await readStoredFormat(rendition!.path)).toBe('webp')
  })

  it('returns null when the rendition input is not an image', async () => {
    const rendition = await createStorage().saveImageRendition(
      actor,
      new File(['not-an-image'], 'route.tcx', {
        type: 'application/vnd.garmin.tcx+xml'
      }),
      'jpeg'
    )

    expect(rendition).toBeNull()
  })

  // Regression (F100): the encode kept the upload's EXIF, so a phone photo
  // posted from a Mastodon client published its GPS position and device to
  // anyone with the media URL. Orientation is applied by `.rotate()` first.
  it('strips EXIF, including GPS, from the stored image', async () => {
    const jpeg = await sharp({
      create: { width: 40, height: 30, channels: 3, background: '#336699' }
    })
      .jpeg()
      .withExif({
        IFD0: { Make: 'LeakyCam', Model: 'Model X' },
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '52/1 31/1 0/1' }
      })
      .toBuffer()
    expect((await sharp(jpeg).metadata()).exif).toBeDefined()

    await createStorage().saveFile(actor, {
      file: new File([new Uint8Array(jpeg)], 'photo.jpg', {
        type: 'image/jpeg'
      })
    })

    const storedPath = vi.mocked(database.createMedia).mock.calls[0][0].original
      .path
    const storedBytes = await fs.readFile(path.join(mediaRoot, storedPath))
    expect((await sharp(storedBytes).metadata()).exif).toBeUndefined()
    expect(storedBytes.includes('LeakyCam')).toBe(false)
  })

  it('strips the EXIF grafted into a browser-resized JPEG', async () => {
    const jpeg = await createBrowserResizedJpeg()
    expect((await sharp(jpeg).metadata()).exif).toBeDefined()
    expect((await readMediaExif(Buffer.from(jpeg))).latitude).not.toBeNull()

    await createStorage().saveFile(actor, {
      file: new File([new Uint8Array(jpeg)], 'photo.jpg', {
        type: 'image/jpeg'
      })
    })

    const storedPath = vi.mocked(database.createMedia).mock.calls[0][0].original
      .path
    const storedBytes = await fs.readFile(path.join(mediaRoot, storedPath))
    expect((await sharp(storedBytes).metadata()).exif).toBeUndefined()
    expect(storedBytes.includes('LeakyCam')).toBe(false)
    const exif = await readMediaExif(storedBytes)
    expect(exif.latitude).toBeNull()
    expect(exif.longitude).toBeNull()
  })

  it('stores a photo edit render as webp with no EXIF and no media row', async () => {
    const jpeg = await sharp({
      create: { width: 40, height: 30, channels: 3, background: '#336699' }
    })
      .jpeg()
      .withExif({ IFD0: { Make: 'LeakyCam' } })
      .toBuffer()

    const render = await createStorage().saveEditedImage({
      actor,
      buffer: jpeg,
      manualFocus: { x: 0.5, y: -0.25 }
    })

    expect(render).toEqual({
      path: expect.stringMatching(/^[^/]+\.webp$/),
      bytes: (await fs.stat(path.join(mediaRoot, render.path))).size,
      mimeType: 'image/webp',
      width: 40,
      height: 30,
      blurhash: expect.any(String),
      focus: { x: 0.5, y: -0.25 }
    })
    const storedBytes = await fs.readFile(path.join(mediaRoot, render.path))
    const stored = await sharp(storedBytes).metadata()
    expect(stored.format).toBe('webp')
    expect(stored.exif).toBeUndefined()
    expect(storedBytes.includes('LeakyCam')).toBe(false)
    expect(database.createMedia).not.toHaveBeenCalled()
  })

  it.each([
    ['fits a large mask inside 1024 px', 2048, 1536, 1024, 768],
    ['keeps a small mask at its size', 400, 300, 400, 300]
  ])(
    'stores a photo edit mask as a one-channel PNG: %s',
    async (_, width, height, storedWidth, storedHeight) => {
      const rgba = await sharp({
        create: {
          width,
          height,
          channels: 4,
          background: { r: 255, g: 0, b: 0, alpha: 0.5 }
        }
      })
        .png()
        .toBuffer()

      const mask = await createStorage().saveMaskImage({ actor, buffer: rgba })

      expect(mask).toEqual({
        path: expect.stringMatching(/^[0-9a-f]{16}\.png$/),
        bytes: (await fs.stat(path.join(mediaRoot, mask.path))).size,
        mimeType: 'image/png',
        width: storedWidth,
        height: storedHeight
      })
      const storedBytes = await fs.readFile(path.join(mediaRoot, mask.path))
      expect(await sharp(storedBytes).metadata()).toMatchObject({
        format: 'png',
        width: storedWidth,
        height: storedHeight,
        channels: 1
      })
      // The first channel: red at full strength.
      const { data } = await sharp(storedBytes)
        .raw()
        .toBuffer({ resolveWithObject: true })
      expect(data[0]).toBe(255)
      expect(database.createMedia).not.toHaveBeenCalled()
    }
  )

  it('rejects a rendition that would exceed the account quota', async () => {
    database.getStorageUsageForAccount.mockResolvedValue(
      Number.MAX_SAFE_INTEGER
    )

    await expect(
      createStorage().saveImageRendition(actor, await createPngFile(), 'jpeg')
    ).rejects.toThrow(MediaValidationError)
    expect(await fs.readdir(mediaRoot)).toEqual([])
  })
})

describe('LocalFileStorage.saveFile image sizing', () => {
  let tempDir: string
  let mediaRoot: string

  const actor = { id: 'actor-1' } as Actor

  const database = {
    createMedia: vi.fn(),
    getActorFromId: vi.fn(),
    getBillingSubscription: vi.fn().mockResolvedValue(null),
    getStorageUsageForAccount: vi.fn(),
    getFitnessStorageUsageForAccount: vi.fn()
  } as unknown as jest.Mocked<Database>

  beforeEach(async () => {
    vi.clearAllMocks()
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'activities-media-'))
    mediaRoot = path.join(tempDir, 'media')
    await fs.mkdir(mediaRoot)

    database.getActorFromId.mockResolvedValue({
      id: 'actor-1',
      account: { id: 'account-1' }
    } as never)
    database.getStorageUsageForAccount.mockResolvedValue(0)
    database.getFitnessStorageUsageForAccount.mockResolvedValue(0)
    database.createMedia.mockImplementation((async (params: unknown) => ({
      id: 'media-1',
      ...(params as object)
    })) as never)
  })

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  const createStorage = () =>
    new LocalFileStorage(
      {
        type: MediaStorageType.LocalFile,
        path: mediaRoot
      },
      'llun.test',
      database
    )

  const createPngFile = async (width: number, height: number) => {
    const buffer = await sharp({
      create: { width, height, channels: 3, background: '#3366cc' }
    })
      .png()
      .toBuffer()
    return new File([new Uint8Array(buffer)], 'route-map.png', {
      type: 'image/png'
    })
  }

  // Thumbnails are written alongside the original as `<prefix>-thumbnail.webp`,
  // so each helper has to pick out the file it means.
  const readStored = async (kind: 'original' | 'thumbnail') => {
    const files = await fs.readdir(mediaRoot)
    const match = files.find(
      (file) => file.endsWith('-thumbnail.webp') === (kind === 'thumbnail')
    )
    if (!match) throw new Error(`No stored ${kind} in [${files.join(', ')}]`)
    return sharp(await fs.readFile(path.join(mediaRoot, match))).metadata()
  }

  const readStoredImage = () => readStored('original')

  // Regression: `fit: 'inside'` enlarges by default, so the MAX_WIDTH/MAX_HEIGHT
  // box was an upscale rather than a cap — an 800x600 route map was stored as a
  // 4000x3000 WebP, at a size no surface ever displays. Asserting on the bytes
  // actually written is what catches it: `original.metaData` is read from the
  // INPUT image, so it reported 800x600 either way.
  it.each([
    {
      description: 'stores an image below the cap at its own dimensions',
      source: { width: 800, height: 600 },
      stored: { width: 800, height: 600 }
    },
    {
      description: 'scales an image above the cap down to fit',
      source: { width: MAX_WIDTH + 200, height: (MAX_HEIGHT + 200) / 2 },
      stored: { width: MAX_WIDTH, height: MAX_HEIGHT / 2 }
    }
  ])('$description', async ({ source, stored }) => {
    await createStorage().saveFile(actor, {
      file: await createPngFile(source.width, source.height)
    })

    await expect(readStoredImage()).resolves.toMatchObject(stored)
  })

  // The thumbnail path is where the upscale reached the database: unlike the
  // original, `thumbnail.metaData`/`bytes` come from `outputInfo` — the stored
  // WebP — so an upscaled thumbnail was reported as 4000x3000 in the Mastodon
  // attachment's `meta.small` and charged to the account's storage quota.
  it('records the thumbnail dimensions actually stored', async () => {
    const thumbnail = await createStorage().saveThumbnail(
      actor,
      await createPngFile(800, 600)
    )

    expect(thumbnail?.metaData).toEqual({ width: 800, height: 600 })
    await expect(readStored('thumbnail')).resolves.toMatchObject({
      width: 800,
      height: 600
    })
  })

  it('reports the stored thumbnail as meta.small on the attachment', async () => {
    const attachment = await createStorage().saveFile(actor, {
      file: await createPngFile(800, 600),
      thumbnail: await createPngFile(400, 300)
    })

    expect(attachment?.meta.small).toMatchObject({
      width: 400,
      height: 300
    })
  })
})

describe('LocalFileStorage.saveFile with a video', () => {
  let tempDir: string
  let mediaRoot: string
  // The bytes the temp copy held when the extraction was handed its path.
  let extractedFrom: Buffer | null

  const actor = { id: 'actor-1', account: { id: 'account-1' } } as Actor

  const database = {
    createMedia: vi.fn(),
    getActorFromId: vi.fn(),
    getFitnessStorageUsageForAccount: vi.fn(),
    getBillingSubscription: vi.fn().mockResolvedValue(null),
    getStorageUsageForAccount: vi.fn()
  } as unknown as jest.Mocked<Database>

  beforeEach(async () => {
    vi.clearAllMocks()
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'activities-media-'))
    mediaRoot = path.join(tempDir, 'media')
    await fs.mkdir(mediaRoot)

    database.getActorFromId.mockResolvedValue(actor)
    database.getStorageUsageForAccount.mockResolvedValue(0)
    database.getFitnessStorageUsageForAccount.mockResolvedValue(0)
    database.createMedia.mockResolvedValue({
      id: 'media-1',
      actorId: 'actor-1',
      original: {
        path: 'clip.mp4',
        bytes: 11,
        mimeType: 'video/mp4',
        metaData: { width: 10, height: 10 },
        fileName: 'clip.mp4'
      }
    } as never)
    vi.mocked(extractVideoMeta).mockResolvedValue({
      streams: [{ codec_type: 'video', width: 10, height: 10 }],
      format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2' }
    })
    // ffmpeg reads the path it is given, so the mock does too: an
    // implementation that never wrote the temp copy — or that removed it too
    // early — fails here instead of passing on a path alone.
    extractedFrom = null
    vi.mocked(extractVideoImage).mockImplementation(async (filePath) => {
      extractedFrom = await fs.readFile(filePath)
      return ONE_PIXEL_PNG
    })
  })

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  const createStorage = () =>
    new LocalFileStorage(
      {
        type: MediaStorageType.LocalFile,
        path: mediaRoot
      },
      'llun.test',
      database
    )

  const createPngFile = async (width: number, height: number) => {
    const buffer = await sharp({
      create: { width, height, channels: 3, background: '#3366cc' }
    })
      .png()
      .toBuffer()
    return new File([new Uint8Array(buffer)], 'route-map.png', {
      type: 'image/png'
    })
  }

  const readStoredThumbnail = async () => {
    const files = await fs.readdir(mediaRoot)
    const match = files.find((file) => file.endsWith('-thumbnail.webp'))
    if (!match) throw new Error(`No stored thumbnail in [${files.join(', ')}]`)
    return sharp(await fs.readFile(path.join(mediaRoot, match))).metadata()
  }

  // A guard, not a regression: this driver always built its path from a
  // generated prefix plus an extension, and `path.extname` can never return a
  // separator, so a supplied name never reached the stored path. Keep the guard
  // so that stays true.
  it('keeps a traversing file name inside the media root', async () => {
    const file = new File([Buffer.from('video-bytes')], '../../evil.mp4', {
      type: 'video/mp4'
    })

    await createStorage().saveFile(actor, { file })

    const storedPath = vi.mocked(database.createMedia).mock.calls[0][0].original
      .path
    expect(storedPath).toMatch(/^[0-9a-f]{16}\.mp4$/)
    // The video plus the WebP thumbnail rendered from the preview frame.
    const stored = await fs.readdir(mediaRoot)
    expect(stored).toContain(storedPath)
    expect(stored).toHaveLength(2)
  })

  it('stores a sanitized original file name', async () => {
    const file = new File(
      [Buffer.from('video-bytes')],
      '/etc/cron.d/evil.mp4',
      {
        type: 'video/mp4'
      }
    )

    await createStorage().saveFile(actor, { file })

    expect(database.createMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        original: expect.objectContaining({ fileName: 'evil.mp4' })
      })
    )
  })

  // Regression: the video was written into the media root and the preview frame
  // extracted from it only afterwards, so a clip ffmpeg cannot decode left the
  // bytes on disk with no `medias` row — and a row is the only handle anything
  // but `scripts/maintenance/cleanupMediaStorage.ts` has on a stored path.
  it('stores nothing when the preview frame cannot be extracted', async () => {
    vi.mocked(extractVideoImage).mockRejectedValue(new Error('ffmpeg failed'))
    const file = new File([Buffer.from('video-bytes')], 'clip.mp4', {
      type: 'video/mp4'
    })

    // The extraction's own error, not a `MediaValidationError`: a storage-side
    // fault stays a logged 500 rather than the 422 a client will not retry.
    await expect(createStorage().saveFile(actor, { file })).rejects.toThrow(
      'ffmpeg failed'
    )

    expect(await fs.readdir(mediaRoot)).toEqual([])
    expect(database.createMedia).not.toHaveBeenCalled()
    // Nor may the temp copy the extraction read outlive the failure.
    expect(extractVideoImage).toHaveBeenCalledTimes(1)
    const tempPath = vi.mocked(extractVideoImage).mock.calls[0][0]
    await expect(fs.access(tempPath)).rejects.toThrow()
  })

  it('removes the temp video once the frame is extracted', async () => {
    const file = new File([Buffer.from('video-bytes')], 'clip.mp4', {
      type: 'video/mp4'
    })

    await createStorage().saveFile(actor, { file })

    expect(extractVideoImage).toHaveBeenCalledTimes(1)
    const tempPath = vi.mocked(extractVideoImage).mock.calls[0][0]
    await expect(fs.access(tempPath)).rejects.toThrow()
  })

  // The temp path only means anything if the bytes are actually there when
  // ffmpeg opens it — the `beforeEach` mock reads the file it is handed, so
  // dropping the write fails every video test here rather than passing green.
  it('hands the extraction a temp copy of the uploaded video', async () => {
    const file = new File([Buffer.from('video-bytes')], 'clip.mp4', {
      type: 'video/mp4'
    })

    await createStorage().saveFile(actor, { file })

    expect(extractedFrom).toEqual(Buffer.from('video-bytes'))
  })

  // The temp name is server-derived. ffmpeg picks its demuxer from the path as
  // well as from the bytes, and `image2` beats content probing for an image
  // extension paired with a `%0Nd` or `*` pattern — so a client that named a
  // perfectly good mp4 `IMG_%04d.jpg` sent ffmpeg hunting for a numbered image
  // sequence and turned a storable upload into a 500. Taking nothing from the
  // supplied name also makes the traversal question moot.
  it('builds the temp video name from the content type, not the supplied name', async () => {
    const file = new File([Buffer.from('video-bytes')], 'IMG_%04d.jpg', {
      type: 'video/mp4'
    })

    await createStorage().saveFile(actor, { file })

    expect(extractVideoImage).toHaveBeenCalledTimes(1)
    const tempPath = vi.mocked(extractVideoImage).mock.calls[0][0]
    expect(path.resolve(path.dirname(tempPath))).toBe(path.resolve(os.tmpdir()))
    expect(path.basename(tempPath)).toMatch(/^[0-9a-f]{16}-video\.mp4$/)
  })

  // An audio-only mp4 — a voice memo, or an mp4 with its video track stripped —
  // is the systematic case for this branch, and the browser labels it
  // `video/mp4` from the extension. It is the caller's 422, so it must be
  // decided from the probe alone, before ffmpeg is ever spawned: extracting
  // first turned it into a logged 500 the client would retry.
  it('rejects a container with no video stream without extracting a frame', async () => {
    vi.mocked(extractVideoMeta).mockResolvedValue({
      streams: [{ codec_type: 'audio' }],
      format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2' }
    })
    const file = new File([Buffer.from('audio-bytes')], 'memo.mp4', {
      type: 'video/mp4'
    })

    await expect(createStorage().saveFile(actor, { file })).rejects.toThrow(
      MediaValidationError
    )

    expect(extractVideoImage).not.toHaveBeenCalled()
    expect(await fs.readdir(mediaRoot)).toEqual([])
    expect(database.createMedia).not.toHaveBeenCalled()
  })

  // Regression (F000): probed dimensions were recorded but never bounded, and
  // every decoded frame costs memory in proportion to its area.
  it('rejects a video above the dimension cap without extracting a frame', async () => {
    vi.mocked(extractVideoMeta).mockResolvedValue({
      streams: [{ codec_type: 'video', width: 15360, height: 8640 }],
      format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2' }
    })
    const file = new File([Buffer.from('video-bytes')], 'clip.mp4', {
      type: 'video/mp4'
    })

    await expect(createStorage().saveFile(actor, { file })).rejects.toThrow(
      MediaValidationError
    )

    expect(extractVideoImage).not.toHaveBeenCalled()
    expect(await fs.readdir(mediaRoot)).toEqual([])
    expect(database.createMedia).not.toHaveBeenCalled()
  })

  it('stores nothing and writes no temp video when probing fails', async () => {
    vi.mocked(extractVideoMeta).mockRejectedValue(new Error('ffprobe failed'))
    const file = new File([Buffer.from('video-bytes')], 'clip.mp4', {
      type: 'video/mp4'
    })

    await expect(createStorage().saveFile(actor, { file })).rejects.toThrow(
      'ffprobe failed'
    )

    expect(extractVideoImage).not.toHaveBeenCalled()
    expect(await fs.readdir(mediaRoot)).toEqual([])
    expect(database.createMedia).not.toHaveBeenCalled()
  })

  it('derives the stored extension from the content type', async () => {
    const file = new File([Buffer.from('video-bytes')], 'MOVIE.MOV', {
      type: 'video/quicktime'
    })

    await createStorage().saveFile(actor, { file })

    // `endsWith('.mov')` used to miss the uppercase spelling and store the file
    // as `.MOV`, which local `getFile` then served as `video/quicktime`.
    const storedPath = vi.mocked(database.createMedia).mock.calls[0][0].original
      .path
    expect(storedPath).toMatch(/^[0-9a-f]{16}\.mp4$/)
  })

  // Which of the two thumbnail sources wins was untested on this driver, so the
  // precedence could be inverted here — reintroducing exactly the bug the S3
  // driver had — with nothing failing. The file count matters as much as the
  // dimensions: a variant that writes both and then picks one leaves the loser
  // on disk with no `medias` row to reclaim it by.
  it.each([
    {
      description:
        'prefers a caller-supplied thumbnail over the extracted video frame',
      suppliedThumbnail: { width: 400, height: 300 },
      stored: { width: 400, height: 300 }
    },
    {
      description:
        'falls back to the extracted video frame when no thumbnail is supplied',
      suppliedThumbnail: null,
      // The mocked `extractVideoImage` frame.
      stored: { width: 1, height: 1 }
    }
  ])('$description', async ({ suppliedThumbnail, stored }) => {
    const file = new File([Buffer.from('video-bytes')], 'clip.mp4', {
      type: 'video/mp4'
    })

    await createStorage().saveFile(actor, {
      file,
      ...(suppliedThumbnail
        ? {
            thumbnail: await createPngFile(
              suppliedThumbnail.width,
              suppliedThumbnail.height
            )
          }
        : null)
    })

    // The video plus exactly one thumbnail — the losing source is not written.
    await expect(fs.readdir(mediaRoot)).resolves.toHaveLength(2)
    await expect(readStoredThumbnail()).resolves.toMatchObject(stored)
  })
})

// Mirrors `S3StorageFile.saveFile.test.ts`'s block of the same name: a thumbnail
// uploaded beside the file is client input on both drivers, and the two must
// answer it identically.
describe('LocalFileStorage.saveFile with a caller-supplied thumbnail', () => {
  let tempDir: string
  let mediaRoot: string

  const actor = { id: 'actor-1', account: { id: 'account-1' } } as Actor

  const database = {
    createMedia: vi.fn(),
    getActorFromId: vi.fn(),
    getFitnessStorageUsageForAccount: vi.fn(),
    getBillingSubscription: vi.fn().mockResolvedValue(null),
    getStorageUsageForAccount: vi.fn()
  } as unknown as jest.Mocked<Database>

  beforeEach(async () => {
    vi.clearAllMocks()
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'activities-media-'))
    mediaRoot = path.join(tempDir, 'media')
    await fs.mkdir(mediaRoot)

    database.getActorFromId.mockResolvedValue(actor)
    database.getStorageUsageForAccount.mockResolvedValue(0)
    database.getFitnessStorageUsageForAccount.mockResolvedValue(0)
    database.createMedia.mockImplementation((async (params: unknown) => ({
      id: 'media-1',
      actorId: actor.id,
      ...(params as object)
    })) as never)
  })

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  const createStorage = () =>
    new LocalFileStorage(
      { type: MediaStorageType.LocalFile, path: mediaRoot },
      'llun.test',
      database
    )

  const createPngFile = async (width: number, height: number) => {
    const buffer = await sharp({
      create: { width, height, channels: 3, background: '#3366cc' }
    })
      .png()
      .toBuffer()
    return new File([new Uint8Array(buffer)], 'route-map.png', {
      type: 'image/png'
    })
  }

  // A PNG with an intact header and a missing body: it passes the cheap header
  // check and only fails once the encoder reaches the bytes that are not there.
  const createTruncatedPngFile = async (width: number, height: number) => {
    const file = await createPngFile(width, height)
    const bytes = new Uint8Array(await file.arrayBuffer())
    return new File(
      [bytes.subarray(0, Math.floor(bytes.length * 0.6))],
      'cut.png',
      {
        type: 'image/png'
      }
    )
  }

  // The dedicated thumbnail endpoint (PUT /api/v1/media/:id) has to answer the
  // same bytes the same way — it used to reach sharp unguarded and 500.
  it('refuses unreadable bytes on the standalone thumbnail path', async () => {
    const thumbnail = new File([Buffer.from('not-an-image')], 'evil.png', {
      type: 'image/png'
    })

    await expect(
      createStorage().saveThumbnail(actor, thumbnail)
    ).rejects.toThrow(MediaValidationError)
    await expect(fs.readdir(mediaRoot)).resolves.toHaveLength(0)
  })

  // `MediaSchema.thumbnail` accepts every ACCEPTED_FILE_TYPES entry, videos
  // included. Reaching sharp with one rejects with a plain Error — a 500, not
  // the 422 every other bad upload gets — and by then the original is already
  // written with no `medias` row to reclaim it by.
  it('refuses a thumbnail that is not an image before storing anything', async () => {
    const thumbnail = new File([Buffer.from('video-bytes')], 'clip.mp4', {
      type: 'video/mp4'
    })

    await expect(
      createStorage().saveFile(actor, {
        file: await createPngFile(800, 600),
        thumbnail
      })
    ).rejects.toThrow(MediaValidationError)
    await expect(fs.readdir(mediaRoot)).resolves.toHaveLength(0)
    expect(database.createMedia).not.toHaveBeenCalled()
  })

  // `createMedia` meters the thumbnail's bytes too, so the pre-check has to
  // reserve for them — otherwise an upload that fits only without its thumbnail
  // is accepted and leaves the account over its quota.
  it('counts the thumbnail against the account quota', async () => {
    const file = await createPngFile(800, 600)
    const thumbnail = await createPngFile(400, 300)
    // Exactly enough room for the original on its own.
    database.getStorageUsageForAccount.mockResolvedValue(
      getServerQuotaLimit() - file.size
    )

    await expect(
      createStorage().saveFile(actor, { file, thumbnail })
    ).rejects.toThrow(MediaValidationError)
    await expect(fs.readdir(mediaRoot)).resolves.toHaveLength(0)
    // The same upload without the thumbnail still fits, so the thumbnail's
    // bytes are what tipped it over.
    await expect(
      createStorage().saveFile(actor, { file })
    ).resolves.toBeTruthy()
  })

  // The case a header parse would let through: the driver has to decode the
  // thumbnail fully before it stores the original, or the encoder is the first
  // thing to notice and the caller gets a 500 for its own corrupt bytes.
  it('refuses a truncated thumbnail before storing anything', async () => {
    await expect(
      createStorage().saveFile(actor, {
        file: await createPngFile(800, 600),
        thumbnail: await createTruncatedPngFile(400, 300)
      })
    ).rejects.toThrow(MediaValidationError)
    expect(database.createMedia).not.toHaveBeenCalled()
    await expect(fs.readdir(mediaRoot)).resolves.toHaveLength(0)
  })

  it('refuses truncated bytes on the standalone thumbnail path', async () => {
    await expect(
      createStorage().saveThumbnail(
        actor,
        await createTruncatedPngFile(400, 300)
      )
    ).rejects.toThrow(MediaValidationError)
    await expect(fs.readdir(mediaRoot)).resolves.toHaveLength(0)
  })

  // The row is written last, so a database failure leaves both files stored and
  // unreferenced — the same reclaim as a missing row.
  it('reclaims both stored files when the media row write fails', async () => {
    database.createMedia.mockRejectedValue(new Error('deadlock detected'))

    await expect(
      createStorage().saveFile(actor, {
        file: await createPngFile(800, 600),
        thumbnail: await createPngFile(400, 300)
      })
    ).rejects.toThrow('deadlock detected')
    await expect(fs.readdir(mediaRoot)).resolves.toHaveLength(0)
  })

  // A row is the only handle anything else has on these paths, so without one
  // both stored files are unreachable.
  it('reclaims both stored files when the media row cannot be created', async () => {
    database.createMedia.mockResolvedValue(null as never)

    await expect(
      createStorage().saveFile(actor, {
        file: await createPngFile(800, 600),
        thumbnail: await createPngFile(400, 300)
      })
    ).rejects.toThrow('Fail to store media')
    await expect(fs.readdir(mediaRoot)).resolves.toHaveLength(0)
  })

  it('computes blurhash and smart focus on image saveFile', async () => {
    const result = await createStorage().saveFile(actor, {
      file: await createPngFile(200, 150)
    })

    expect(result?.blurhash).toBeDefined()
    expect(typeof result?.blurhash).toBe('string')
    expect(database.createMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        blurhash: expect.any(String),
        focus: expect.objectContaining({
          x: expect.any(Number),
          y: expect.any(Number)
        })
      })
    )
  })

  it('preserves manual focus when provided in saveFile', async () => {
    const manualFocus = { x: 0.5, y: -0.5 }
    const result = await createStorage().saveFile(actor, {
      file: await createPngFile(200, 150),
      focus: manualFocus
    })

    expect(result?.meta.focus).toEqual(manualFocus)
    expect(database.createMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        focus: manualFocus,
        blurhash: expect.any(String)
      })
    )
  })

  it('computes blurhash on saveThumbnail', async () => {
    const thumbnail = await createStorage().saveThumbnail(
      actor,
      await createPngFile(100, 100)
    )

    expect(thumbnail?.blurhash).toBeDefined()
    expect(typeof thumbnail?.blurhash).toBe('string')
  })
})
