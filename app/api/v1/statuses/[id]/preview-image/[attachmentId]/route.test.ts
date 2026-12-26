import fs from 'fs/promises'
import { NextRequest } from 'next/server'
import os from 'os'
import path from 'path'
import sharp from 'sharp'

import { MediaStorageType } from '@/lib/config/mediaStorage'
import { getTestSQLDatabase } from '@/lib/database/testUtils'
import type { Database } from '@/lib/database/types'
import { TEST_DOMAIN } from '@/lib/stub/const'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID, seedActor1 } from '@/lib/stub/seed/actor1'
import { ACTOR2_ID } from '@/lib/stub/seed/actor2'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

import {
  PREVIEW_IMAGE_GLOBAL_LIMIT,
  PREVIEW_IMAGE_MAX_CONCURRENT,
  PREVIEW_IMAGE_MAX_QUEUE,
  PREVIEW_IMAGE_PER_IP_LIMIT,
  checkPreviewImageGlobalLimit,
  resetPreviewImageRateLimitsForTests,
  runPreviewImageEncode
} from './rateLimit'
import {
  GET,
  PREVIEW_IMAGE_CACHE_CONTROL,
  setPreviewImageLimitsForTests
} from './route'

const mockDatabase = vi.hoisted(() => ({ current: null as Database | null }))
const mockStorageDir = vi.hoisted(() => ({ current: '' }))
const mockTrustProxy = vi.hoisted(() => ({ current: false }))

vi.mock('@/lib/config', () => ({
  getConfig: vi.fn(() => ({
    host: 'llun.test',
    trustedHosts: [],
    secretPhase: 'test-secret',
    allowEmails: [],
    mediaStorage: {
      type: MediaStorageType.LocalFile,
      path: mockStorageDir.current
    }
  })),
  getBaseURL: vi.fn(() => 'https://llun.test')
}))

vi.mock('@/lib/config/trustProxyIpHeaders', () => ({
  getTrustProxyIpHeadersConfig: () => mockTrustProxy.current,
  getTrustProxyIpHeaderConfig: () => undefined
}))

vi.mock('@/lib/services/domains/servedDomainSnapshot', () => ({
  getServedHostConfig: vi.fn(() => ({
    host: 'llun.test',
    trustedHosts: []
  })),
  ensureServedDomainsFresh: vi.fn(async () => {})
}))

vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase.current
}))

describe('GET /api/v1/statuses/[id]/preview-image/[attachmentId]', () => {
  let database: Database
  let seq = 0

  const nextId = (prefix: string) => `${prefix}-${++seq}`

  const writeStoredImage = async (
    fileName: string,
    width: number,
    height: number
  ) => {
    const buffer = await sharp({
      create: {
        width,
        height,
        channels: 3,
        background: { r: 60, g: 130, b: 200 }
      }
    })
      .png()
      .toBuffer()
    await fs.writeFile(path.join(mockStorageDir.current, fileName), buffer)
    return `https://llun.test/api/v1/files/${fileName}`
  }

  const createPostWithAttachment = async (options: {
    actorId?: string
    to?: string[]
    cc?: string[]
    text?: string
    summary?: string
    sensitive?: boolean
    mediaType?: string
    url: string
    thumbnailUrl?: string | null
    width?: number
    height?: number
    isRouteMap?: boolean
  }) => {
    const actorId = options.actorId ?? ACTOR1_ID
    const slug = nextId('imgpost')
    const note = await database.createNote({
      id: `${actorId}/statuses/${slug}`,
      url: `https://llun.test/@${seedActor1.username}/${slug}`,
      actorId,
      text: options.text ?? 'Post text',
      summary: options.summary ?? '',
      sensitive: options.sensitive ?? false,
      to: options.to ?? [ACTIVITY_STREAM_PUBLIC],
      cc: options.cc ?? []
    })
    const attachment = await database.createAttachment({
      actorId,
      statusId: note.id,
      mediaType: options.mediaType ?? 'image/png',
      url: options.url,
      thumbnailUrl: options.thumbnailUrl,
      width: options.width,
      height: options.height,
      name: 'Alt description',
      isRouteMap: options.isRouteMap
    })
    return { note, attachment }
  }

  const callRoute = (
    id: string,
    attachmentId: string,
    options?: { method?: string; headers?: Record<string, string> }
  ) =>
    GET(
      new NextRequest(
        `https://llun.test/api/v1/statuses/${encodeURIComponent(id)}/preview-image/${encodeURIComponent(attachmentId)}`,
        {
          method: options?.method ?? 'GET',
          headers: options?.headers
        }
      ),
      { params: Promise.resolve({ id, attachmentId }) }
    )

  beforeAll(async () => {
    mockStorageDir.current = await fs.mkdtemp(
      path.join(os.tmpdir(), 'preview-image-test-')
    )
    database = getTestSQLDatabase()
    await database.migrate()
    await seedDatabase(database)
    mockDatabase.current = database
  })

  afterAll(async () => {
    mockDatabase.current = null
    await database.destroy()
    await fs.rm(mockStorageDir.current, { recursive: true, force: true })
  })

  beforeEach(() => {
    resetPreviewImageRateLimitsForTests()
    setPreviewImageLimitsForTests(null)
    mockTrustProxy.current = false
  })

  it('serves a downscaled JPEG inside 1200x1200 with public short-lived cache headers for a public post', async () => {
    const url = await writeStoredImage('large.png', 2400, 1600)
    const { note, attachment } = await createPostWithAttachment({
      url,
      width: 2400,
      height: 1600
    })

    const res = await callRoute(note.publicId!, attachment.id)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/jpeg')
    expect(res.headers.get('cache-control')).toBe(PREVIEW_IMAGE_CACHE_CONTROL)
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('content-security-policy')).toContain(
      "default-src 'none'"
    )

    const bytes = Buffer.from(await res.arrayBuffer())
    expect(bytes.byteLength).toBeGreaterThan(0)
    expect(bytes.byteLength).toBeLessThan(300_000)
    const meta = await sharp(bytes).metadata()
    expect(meta.format).toBe('jpeg')
    expect(meta.width).toBe(1200)
    expect(meta.height).toBe(800)
  })

  it('never enlarges an image smaller than 1200x1200', async () => {
    const url = await writeStoredImage('small.png', 640, 480)
    const { note, attachment } = await createPostWithAttachment({
      url,
      width: 640,
      height: 480
    })

    const res = await callRoute(note.publicId!, attachment.id)
    expect(res.status).toBe(200)
    const meta = await sharp(Buffer.from(await res.arrayBuffer())).metadata()
    expect(meta.format).toBe('jpeg')
    expect(meta.width).toBe(640)
    expect(meta.height).toBe(480)
  })

  it('serves an unlisted post photo and a route map and a video thumbnail', async () => {
    const unlistedUrl = await writeStoredImage('unlisted.png', 1000, 800)
    const unlisted = await createPostWithAttachment({
      url: unlistedUrl,
      to: [`${ACTOR1_ID}/followers`],
      cc: [ACTIVITY_STREAM_PUBLIC]
    })
    expect(
      (await callRoute(unlisted.note.publicId!, unlisted.attachment.id)).status
    ).toBe(200)

    const mapUrl = await writeStoredImage('map.png', 1600, 1200)
    const mapPost = await createPostWithAttachment({
      url: mapUrl,
      isRouteMap: true
    })
    expect(
      (await callRoute(mapPost.note.publicId!, mapPost.attachment.id)).status
    ).toBe(200)

    const thumbUrl = await writeStoredImage('thumb.png', 1280, 720)
    const videoPost = await createPostWithAttachment({
      mediaType: 'video/mp4',
      url: 'https://llun.test/api/v1/files/clip.mp4',
      thumbnailUrl: thumbUrl
    })
    const videoRes = await callRoute(
      videoPost.note.publicId!,
      videoPost.attachment.id
    )
    expect(videoRes.status).toBe(200)
    expect(videoRes.headers.get('content-type')).toBe('image/jpeg')
  })

  it('returns 404 for private, direct, deleted, sensitive, content-warning, filtered, and suspended-author posts', async () => {
    const url = await writeStoredImage('gated.png', 800, 600)

    // Private (followers-only)
    const priv = await createPostWithAttachment({
      url,
      to: [`${ACTOR1_ID}/followers`],
      cc: []
    })
    expect(
      (await callRoute(priv.note.publicId!, priv.attachment.id)).status
    ).toBe(404)

    // Direct
    const direct = await createPostWithAttachment({
      url,
      to: [ACTOR2_ID],
      cc: []
    })
    expect(
      (await callRoute(direct.note.publicId!, direct.attachment.id)).status
    ).toBe(404)

    // Deleted
    const deleted = await createPostWithAttachment({ url })
    await database.deleteStatus({ statusId: deleted.note.id })
    expect(
      (await callRoute(deleted.note.publicId!, deleted.attachment.id)).status
    ).toBe(404)

    // Sensitive
    const sensitive = await createPostWithAttachment({ url, sensitive: true })
    expect(
      (await callRoute(sensitive.note.publicId!, sensitive.attachment.id))
        .status
    ).toBe(404)

    // Content warning
    const cw = await createPostWithAttachment({ url, summary: 'CW warning' })
    expect((await callRoute(cw.note.publicId!, cw.attachment.id)).status).toBe(
      404
    )

    // Filtered out by server filter
    const filter = await database.createServerFilter({
      title: 'Hide term',
      context: ['public', 'thread'],
      filterAction: 'hide',
      expiresAt: null,
      keywords: [{ keyword: 'blockedimgterm', wholeWord: true }]
    })
    const filtered = await createPostWithAttachment({
      url,
      text: 'Has blockedimgterm here'
    })
    expect(
      (await callRoute(filtered.note.publicId!, filtered.attachment.id)).status
    ).toBe(404)
    await database.deleteServerFilter({ id: filter.id })

    // Suspended author
    await database.createAccount({
      email: `suspendedimg@${TEST_DOMAIN}`,
      username: 'suspendedimg',
      domain: TEST_DOMAIN,
      privateKey: 'priv',
      publicKey: 'pub',
      passwordHash: 'hash',
      verificationCode: null
    })
    const suspendedActor = await database.getActorFromUsername({
      username: 'suspendedimg',
      domain: TEST_DOMAIN
    })
    const suspPost = await createPostWithAttachment({
      actorId: suspendedActor!.id,
      url
    })
    await database.setActorSuspended({
      actorId: suspendedActor!.id,
      suspended: true
    })
    expect(
      (await callRoute(suspPost.note.publicId!, suspPost.attachment.id)).status
    ).toBe(404)
  })

  it('returns 404 for unknown ids, URL/path inputs, and an id of another post media', async () => {
    const urlA = await writeStoredImage('post-a.png', 800, 600)
    const urlB = await writeStoredImage('post-b.png', 800, 600)
    const postA = await createPostWithAttachment({ url: urlA })
    const postB = await createPostWithAttachment({ url: urlB })

    // Unknown status id
    expect(
      (
        await callRoute(
          '01955555-5555-7555-8555-999999999999',
          postA.attachment.id
        )
      ).status
    ).toBe(404)

    // Unknown attachment id
    expect(
      (await callRoute(postA.note.publicId!, 'missing-att-id')).status
    ).toBe(404)

    // Another post's attachment id
    expect(
      (await callRoute(postA.note.publicId!, postB.attachment.id)).status
    ).toBe(404)

    // URL or path instead of id
    expect(
      (
        await callRoute(
          'https://llun.test/users/test1/statuses/1',
          postA.attachment.id
        )
      ).status
    ).toBe(404)
    expect(
      (await callRoute(postA.note.publicId!, '../../etc/passwd')).status
    ).toBe(404)
  })

  it('rejects an oversized input by bytes and by pixels with 413', async () => {
    const url = await writeStoredImage('oversized.png', 1000, 1000)
    const { note, attachment } = await createPostWithAttachment({ url })

    // Byte bound
    setPreviewImageLimitsForTests({ maxInputBytes: 100 })
    const byteRes = await callRoute(note.publicId!, attachment.id)
    expect(byteRes.status).toBe(413)

    // Pixel bound (1000 * 1000 = 1,000,000 > 500,000)
    setPreviewImageLimitsForTests({ maxInputPixels: 500_000 })
    const pixelRes = await callRoute(note.publicId!, attachment.id)
    expect(pixelRes.status).toBe(413)
  })

  it('enforces the rate limit and answers 429 with Retry-After and { error }', async () => {
    mockTrustProxy.current = true
    const url = await writeStoredImage('ratelimit.png', 400, 300)
    const { note, attachment } = await createPostWithAttachment({ url })

    const headers = { 'x-forwarded-for': '203.0.113.42' }
    for (let i = 0; i < PREVIEW_IMAGE_PER_IP_LIMIT; i += 1) {
      const res = await callRoute(note.publicId!, attachment.id, { headers })
      expect(res.status).toBe(200)
    }

    const limited = await callRoute(note.publicId!, attachment.id, { headers })
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(await limited.json()).toEqual({ error: 'Too many requests' })
  })
  it('spends the global allowance only on requests that read an image', async () => {
    const url = await writeStoredImage('global.png', 40, 30)
    const { note, attachment } = await createPostWithAttachment({ url })

    for (let i = 0; i < PREVIEW_IMAGE_GLOBAL_LIMIT; i += 1) {
      expect((await callRoute('x', 'y')).status).toBe(404)
    }
    expect((await callRoute('x', 'y')).headers.get('cache-control')).toBe(
      'no-store'
    )
    expect((await callRoute(note.publicId!, attachment.id)).status).toBe(200)

    while (checkPreviewImageGlobalLimit().allowed);
    const limited = await callRoute(note.publicId!, attachment.id)
    expect(limited.status).toBe(429)
    expect(limited.headers.get('cache-control')).toBe('no-store')
  })

  it('answers 429 when too many images are already waiting', async () => {
    const url = await writeStoredImage('busy.png', 40, 30)
    const { note, attachment } = await createPostWithAttachment({ url })

    let finish = () => {}
    const blocked = new Promise<void>((resolve) => {
      finish = resolve
    })
    const waiting = Array.from(
      { length: PREVIEW_IMAGE_MAX_CONCURRENT + PREVIEW_IMAGE_MAX_QUEUE },
      () => runPreviewImageEncode(() => blocked)
    )

    const busy = await callRoute(note.publicId!, attachment.id)
    expect(busy.status).toBe(429)
    expect(Number(busy.headers.get('retry-after'))).toBeGreaterThan(0)

    finish()
    await Promise.all(waiting)
    expect((await callRoute(note.publicId!, attachment.id)).status).toBe(200)
  })
})
