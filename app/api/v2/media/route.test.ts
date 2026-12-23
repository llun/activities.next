import { NextRequest } from 'next/server'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { deleteServerSetting } from '@/lib/database/testing/fixtures'
import {
  MediaValidationError,
  StorageFullError
} from '@/lib/services/medias/errors'
import { uploadImageFixture } from '@/lib/services/medias/uploadImage.fixture'
import { invalidateServerSettingsCache } from '@/lib/services/serverSettings'
import {
  EXPECTED_ACTOR_HEADER,
  EXPECTED_ACTOR_MISMATCH_ERROR
} from '@/lib/services/statuses/expectedActor'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID } from '@/lib/stub/seed/actor1'
import { ACTOR2_ID } from '@/lib/stub/seed/actor2'

import { POST } from './route'

const mockGetServerSession = vi.fn()
const mockStoredToken = vi.fn()
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockGetServerSession()
}))

let mockDatabase: ReturnType<typeof createTestDatabase>['database'] | null =
  null
vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({
    get: vi.fn().mockReturnValue(undefined)
  })
}))

vi.mock('better-auth/oauth2', () => ({
  verifyBearerToken: vi.fn()
}))

const mockGetConfig = vi.fn()
vi.mock('@/lib/config', () => ({
  getBaseURL: vi.fn().mockReturnValue('https://llun.test'),
  getConfig: () => mockGetConfig()
}))

const mockGenerateAltText = vi.fn()
vi.mock('@/lib/services/altText/openai', () => ({
  generateAltText: (...args: unknown[]) => mockGenerateAltText(...args)
}))

const mockExtractVideoPreviewFrame = vi.fn()
vi.mock('@/lib/services/medias/videoPreview', () => ({
  extractVideoPreviewFrame: (...args: unknown[]) =>
    mockExtractVideoPreviewFrame(...args)
}))

const mockSaveMedia = vi.fn()
vi.mock('@/lib/services/medias', () => ({
  saveMedia: (...args: unknown[]) => mockSaveMedia(...args)
}))

// Alt text is generated from the STORED copy, read back through the driver.
const mockReadStoredImage = vi.fn()
vi.mock('@/lib/services/medias/readStoredMedia', () => ({
  readStoredImage: (...args: unknown[]) => mockReadStoredImage(...args)
}))

const sampleAttachment = {
  id: '99',
  type: 'image',
  mime_type: 'image/png',
  url: 'https://llun.test/api/v1/files/medias/sample.webp',
  preview_url: 'https://llun.test/api/v1/files/medias/sample.webp',
  text_url: null,
  remote_url: null,
  meta: { original: { width: 1, height: 1, size: '1x1', aspect: 1 } },
  description: 'alt text',
  blurhash: null
}

const buildForm = () => {
  const form = new FormData()
  form.set(
    'file',
    new File([new Uint8Array([1, 2, 3])], 'image.png', { type: 'image/png' })
  )
  form.set('description', 'alt text')
  form.set('focus', '0.1,-0.2')
  return form
}

const postRequest = (
  token?: string,
  form?: FormData,
  headers: Record<string, string> = {}
) => {
  const req = new NextRequest('https://llun.test/api/v2/media', {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers
    }
  })
  // jest / undici cannot materialise a multipart body from a FormData passed to
  // NextRequest — mock formData() directly (see update_credentials route test).
  Object.defineProperty(req, 'formData', {
    value: vi.fn().mockResolvedValue(form ?? buildForm())
  })
  return req
}

describe('POST /api/v2/media', () => {
  // Honours TEST_DATABASE_TYPE, so the gallery settings it writes are read
  // back on PostgreSQL too.
  const { database, db, prepare } = createTestDatabase()

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    mockDatabase = database
    vi.spyOn(database, 'getOAuthAccessTokenByHash').mockImplementation(() =>
      mockStoredToken()
    )
  })

  afterAll(async () => {
    mockDatabase = null
    await database.destroy()
  })

  beforeEach(async () => {
    vi.clearAllMocks()
    mockGetServerSession.mockResolvedValue(null)
    mockStoredToken.mockResolvedValue(null)
    mockSaveMedia.mockResolvedValue(sampleAttachment)
    mockGetConfig.mockReturnValue({
      allowEmails: [],
      host: 'llun.test',
      secretPhase: 'test-secret'
    })
    mockGenerateAltText.mockResolvedValue(null)
    mockReadStoredImage.mockResolvedValue({
      buffer: Buffer.from('stored-webp'),
      mimeType: 'image/webp'
    })
    mockExtractVideoPreviewFrame.mockReset()
    await deleteServerSetting(db, { key: 'media.maxFileSize' })
    invalidateServerSettingsCache(database)
  })

  it.each(['webp', 'gif', 'avif', 'heic'] as const)(
    'validates %s through the multipart endpoint',
    async (format) => {
      mockStoredToken.mockResolvedValue({
        expiresAt: Date.now() + 60_000,
        referenceId: ACTOR1_ID,
        scopes: 'write:media'
      })
      const bytes =
        format === 'heic'
          ? Buffer.from('unsupported')
          : await uploadImageFixture(format)
      const form = new FormData()
      form.set(
        'file',
        new File([new Uint8Array(bytes)], `photo.${format}`, {
          type: `image/${format}`
        })
      )
      const response = await POST(postRequest('write-media-token', form), {
        params: Promise.resolve({})
      })
      if (format === 'heic') {
        expect(response.status).toBe(422)
        expect(await response.json()).toEqual({ error: expect.any(String) })
        expect(mockSaveMedia).not.toHaveBeenCalled()
      } else {
        expect(response.status).toBe(200)
        expect(mockSaveMedia).toHaveBeenCalledTimes(1)
      }
    }
  )

  it('requires a bearer token (401 when unauthenticated)', async () => {
    const response = await POST(postRequest(), { params: Promise.resolve({}) })
    expect(response.status).toBe(401)
    expect(mockSaveMedia).not.toHaveBeenCalled()
  })

  it('accepts a write:media token and returns 200 with the attachment', async () => {
    mockStoredToken.mockResolvedValue({
      expiresAt: Date.now() + 60_000,
      referenceId: ACTOR1_ID,
      scopes: 'write:media'
    })

    const response = await POST(postRequest('write-media-token'), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(200)
    const data = await response.json()
    expect(data).toMatchObject({ id: '99', type: 'image', blurhash: null })

    // The parsed focus/description are forwarded to saveMedia.
    const media = mockSaveMedia.mock.calls[0][2]
    expect(media.description).toBe('alt text')
    expect(media.focus).toEqual({ x: 0.1, y: -0.2 })
    expect(mockSaveMedia.mock.calls[0][3]).toEqual({
      withGalleryDetails: true
    })
  })

  it('accepts the coarser write scope', async () => {
    mockStoredToken.mockResolvedValue({
      expiresAt: Date.now() + 60_000,
      referenceId: ACTOR1_ID,
      scopes: 'write'
    })

    const response = await POST(postRequest('write-token'), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(200)
  })

  it('returns 422 when the uploaded file is invalid', async () => {
    mockStoredToken.mockResolvedValue({
      expiresAt: Date.now() + 60_000,
      referenceId: ACTOR1_ID,
      scopes: 'write:media'
    })

    const form = new FormData()
    form.set(
      'file',
      new File([new Uint8Array([1])], 'bad.txt', { type: 'text/plain' })
    )

    const response = await POST(postRequest('write-media-token', form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(422)
    expect(mockSaveMedia).not.toHaveBeenCalled()
  })

  // The upload cap is the resolved `media.maxFileSize` server setting. It used
  // to be a synchronous FileSchema refine reading getConfig(), so a cap set only
  // in the admin UI (no env var) was never enforced. The sample upload is 3
  // bytes.
  it.each([
    {
      description: 'rejects a file over the admin-configured media.maxFileSize',
      maxFileSize: 2,
      expectedStatus: 422,
      expectedSaveCalls: 0
    },
    {
      description:
        'accepts a file within the admin-configured media.maxFileSize',
      maxFileSize: 3,
      expectedStatus: 200,
      expectedSaveCalls: 1
    }
  ])(
    '$description',
    async ({ maxFileSize, expectedStatus, expectedSaveCalls }) => {
      mockStoredToken.mockResolvedValue({
        expiresAt: Date.now() + 60_000,
        referenceId: ACTOR1_ID,
        scopes: 'write:media'
      })
      await database.setServerSettings([
        { key: 'media.maxFileSize', value: maxFileSize }
      ])
      invalidateServerSettingsCache(database)

      const response = await POST(postRequest('write-media-token'), {
        params: Promise.resolve({})
      })

      expect(response.status).toBe(expectedStatus)
      expect(mockSaveMedia).toHaveBeenCalledTimes(expectedSaveCalls)
    }
  )

  it('returns 422 when the thumbnail exceeds the admin-configured media.maxFileSize', async () => {
    mockStoredToken.mockResolvedValue({
      expiresAt: Date.now() + 60_000,
      referenceId: ACTOR1_ID,
      scopes: 'write:media'
    })
    await database.setServerSettings([{ key: 'media.maxFileSize', value: 3 }])
    invalidateServerSettingsCache(database)

    const form = buildForm()
    form.set(
      'thumbnail',
      new File([new Uint8Array([1, 2, 3, 4])], 'thumb.png', {
        type: 'image/png'
      })
    )

    const response = await POST(postRequest('write-media-token', form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(422)
    expect(mockSaveMedia).not.toHaveBeenCalled()
  })

  it('returns 422 for a malformed multipart body', async () => {
    mockStoredToken.mockResolvedValue({
      expiresAt: Date.now() + 60_000,
      referenceId: ACTOR1_ID,
      scopes: 'write:media'
    })

    const req = new NextRequest('https://llun.test/api/v2/media', {
      method: 'POST',
      headers: { Authorization: 'Bearer write-media-token' }
    })
    // A malformed multipart body makes formData() throw — a client error (422),
    // not an internal failure (500).
    Object.defineProperty(req, 'formData', {
      value: vi.fn().mockRejectedValue(new Error('Could not parse content'))
    })

    const response = await POST(req, { params: Promise.resolve({}) })

    expect(response.status).toBe(422)
    expect(mockSaveMedia).not.toHaveBeenCalled()
  })

  it('returns 422 for client-actionable upload failures (quota / invalid media)', async () => {
    mockStoredToken.mockResolvedValue({
      expiresAt: Date.now() + 60_000,
      referenceId: ACTOR1_ID,
      scopes: 'write:media'
    })
    mockSaveMedia.mockRejectedValue(
      new MediaValidationError('Storage quota exceeded')
    )

    const response = await POST(postRequest('write-media-token'), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(422)
  })

  it('says so when the upload does not fit in the storage', async () => {
    mockStoredToken.mockResolvedValue({
      expiresAt: Date.now() + 60_000,
      referenceId: ACTOR1_ID,
      scopes: 'write:media'
    })
    mockSaveMedia.mockRejectedValue(
      new StorageFullError('This does not fit in your storage.')
    )

    const response = await POST(postRequest('write-media-token'), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(422)
    await expect(response.json()).resolves.toEqual({
      error: 'This does not fit in your storage.'
    })
  })

  it('returns 500 when saving throws an unexpected internal error', async () => {
    mockStoredToken.mockResolvedValue({
      expiresAt: Date.now() + 60_000,
      referenceId: ACTOR1_ID,
      scopes: 'write:media'
    })
    mockSaveMedia.mockRejectedValue(new Error('storage unavailable'))

    const response = await POST(postRequest('write-media-token'), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(500)
  })

  describe('Activities-Expected-Actor', () => {
    beforeEach(() => {
      mockStoredToken.mockResolvedValue({
        expiresAt: Date.now() + 60_000,
        referenceId: ACTOR1_ID,
        scopes: 'write:media'
      })
    })

    it.each([
      { description: 'absent', headers: {} as Record<string, string> },
      {
        description: 'the token actor',
        headers: { [EXPECTED_ACTOR_HEADER]: ACTOR1_ID }
      }
    ])('uploads when the header is $description', async ({ headers }) => {
      const response = await POST(
        postRequest('write-media-token', undefined, headers),
        { params: Promise.resolve({}) }
      )

      expect(response.status).toBe(200)
      expect(mockSaveMedia).toHaveBeenCalledTimes(1)
    })

    it('refuses another actor with 409 before reading or storing the upload', async () => {
      const req = postRequest('write-media-token', undefined, {
        [EXPECTED_ACTOR_HEADER]: ACTOR2_ID,
        Origin: 'https://other.test'
      })

      const response = await POST(req, { params: Promise.resolve({}) })

      expect(response.status).toBe(409)
      expect(await response.json()).toEqual({
        error: EXPECTED_ACTOR_MISMATCH_ERROR
      })
      // A CORS route: the refusal stays readable cross-origin.
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe(
        'https://other.test'
      )
      expect(req.formData).not.toHaveBeenCalled()
      expect(mockSaveMedia).not.toHaveBeenCalled()
    })
  })

  describe('automatic alt text generation', () => {
    it('generates alt text via LLM when image has no description and altText is configured', async () => {
      mockStoredToken.mockResolvedValue({
        expiresAt: Date.now() + 60_000,
        referenceId: ACTOR1_ID,
        scopes: 'write:media'
      })
      mockGetConfig.mockReturnValue({
        allowEmails: [],
        host: 'llun.test',
        secretPhase: 'test-secret',
        altText: {
          endpoint: 'https://api.openai.com/v1/chat/completions',
          apiKey: 'sk-test',
          model: 'gpt-4o-mini'
        }
      })
      mockSaveMedia.mockResolvedValue({
        ...sampleAttachment,
        description: null
      })
      mockGenerateAltText.mockResolvedValue(
        'A generated description of the image.'
      )

      const form = new FormData()
      form.set(
        'file',
        new File([new Uint8Array([1, 2, 3])], 'photo.png', {
          type: 'image/png'
        })
      )

      const response = await POST(postRequest('write-media-token', form), {
        params: Promise.resolve({})
      })

      expect(response.status).toBe(200)
      const data = await response.json()
      expect(data.description).toBe('A generated description of the image.')
      // The stored copy, not the raw upload: the analysis decodes a bounded
      // image and the declared type describes the bytes actually sent.
      expect(mockReadStoredImage).toHaveBeenCalled()
      expect(mockGenerateAltText).toHaveBeenCalledWith(
        {
          endpoint: 'https://api.openai.com/v1/chat/completions',
          apiKey: 'sk-test',
          model: 'gpt-4o-mini'
        },
        Buffer.from('stored-webp'),
        'image/webp'
      )
    })

    it('does not generate alt text when the owner turned auto-describe off', async () => {
      mockStoredToken.mockResolvedValue({
        expiresAt: Date.now() + 60_000,
        referenceId: ACTOR1_ID,
        scopes: 'write:media'
      })
      mockGetConfig.mockReturnValue({
        allowEmails: [],
        host: 'llun.test',
        secretPhase: 'test-secret',
        altText: {
          endpoint: 'https://api.openai.com/v1/chat/completions',
          apiKey: 'sk-test',
          model: 'gpt-4o-mini'
        }
      })
      mockSaveMedia.mockResolvedValue({
        ...sampleAttachment,
        description: null
      })
      mockGenerateAltText.mockResolvedValue('Should never be used')
      await mockDatabase!.updateGallerySettings({
        actorId: ACTOR1_ID,
        autoDescribe: false
      })

      try {
        const response = await POST(
          postRequest('write-media-token', buildForm()),
          { params: Promise.resolve({}) }
        )

        expect(response.status).toBe(200)
        expect((await response.json()).description).toBeNull()
        expect(mockGenerateAltText).not.toHaveBeenCalled()
      } finally {
        await mockDatabase!.updateGallerySettings({
          actorId: ACTOR1_ID,
          autoDescribe: true
        })
      }
    })

    it('does not generate alt text when user already provided a description', async () => {
      mockStoredToken.mockResolvedValue({
        expiresAt: Date.now() + 60_000,
        referenceId: ACTOR1_ID,
        scopes: 'write:media'
      })
      mockGetConfig.mockReturnValue({
        allowEmails: [],
        host: 'llun.test',
        secretPhase: 'test-secret',
        altText: {
          endpoint: 'https://api.openai.com/v1/chat/completions',
          apiKey: 'sk-test',
          model: 'gpt-4o-mini'
        }
      })
      mockSaveMedia.mockResolvedValue({
        ...sampleAttachment,
        description: 'User provided alt'
      })

      const form = buildForm()
      const response = await POST(postRequest('write-media-token', form), {
        params: Promise.resolve({})
      })

      expect(response.status).toBe(200)
      const data = await response.json()
      expect(data.description).toBe('User provided alt')
      expect(mockGenerateAltText).not.toHaveBeenCalled()
    })

    it('does not generate alt text when altText is not configured', async () => {
      mockStoredToken.mockResolvedValue({
        expiresAt: Date.now() + 60_000,
        referenceId: ACTOR1_ID,
        scopes: 'write:media'
      })
      mockGetConfig.mockReturnValue({
        allowEmails: [],
        host: 'llun.test',
        secretPhase: 'test-secret'
      })
      mockSaveMedia.mockResolvedValue({
        ...sampleAttachment,
        description: null
      })

      const form = new FormData()
      form.set(
        'file',
        new File([new Uint8Array([1, 2, 3])], 'photo.png', {
          type: 'image/png'
        })
      )

      const response = await POST(postRequest('write-media-token', form), {
        params: Promise.resolve({})
      })

      expect(response.status).toBe(200)
      const data = await response.json()
      expect(data.description).toBeNull()
      expect(mockGenerateAltText).not.toHaveBeenCalled()
    })

    it('leaves description null when LLM generation fails or returns null', async () => {
      mockStoredToken.mockResolvedValue({
        expiresAt: Date.now() + 60_000,
        referenceId: ACTOR1_ID,
        scopes: 'write:media'
      })
      mockGetConfig.mockReturnValue({
        allowEmails: [],
        host: 'llun.test',
        secretPhase: 'test-secret',
        altText: {
          endpoint: 'https://api.openai.com/v1/chat/completions',
          apiKey: 'sk-test',
          model: 'gpt-4o-mini'
        }
      })
      mockSaveMedia.mockResolvedValue({
        ...sampleAttachment,
        description: null
      })
      mockGenerateAltText.mockResolvedValue(null)

      const form = new FormData()
      form.set(
        'file',
        new File([new Uint8Array([1, 2, 3])], 'photo.png', {
          type: 'image/png'
        })
      )

      const response = await POST(postRequest('write-media-token', form), {
        params: Promise.resolve({})
      })

      expect(response.status).toBe(200)
      const data = await response.json()
      expect(data.description).toBeNull()
    })

    it('generates video alt text from the extracted preview frame', async () => {
      mockStoredToken.mockResolvedValue({
        expiresAt: Date.now() + 60_000,
        referenceId: ACTOR1_ID,
        scopes: 'write:media'
      })
      mockGetConfig.mockReturnValue({
        allowEmails: [],
        host: 'llun.test',
        secretPhase: 'test-secret',
        altText: {
          endpoint: 'https://api.openai.com/v1/chat/completions',
          apiKey: 'sk-test',
          model: 'gpt-4o-mini'
        }
      })
      mockSaveMedia.mockResolvedValue({
        ...sampleAttachment,
        type: 'video',
        mime_type: 'video/mp4',
        description: null
      })
      const previewFrame = Buffer.from('preview-frame')
      mockExtractVideoPreviewFrame.mockResolvedValue(previewFrame)
      mockGenerateAltText.mockResolvedValue('A cyclist riding through a park.')

      const form = new FormData()
      form.set(
        'file',
        new File([new Uint8Array([1, 2, 3])], 'video.mp4', {
          type: 'video/mp4'
        })
      )

      const response = await POST(postRequest('write-media-token', form), {
        params: Promise.resolve({})
      })

      expect(response.status).toBe(200)
      const data = await response.json()
      expect(data.description).toBe('A cyclist riding through a park.')
      expect(mockExtractVideoPreviewFrame).toHaveBeenCalledTimes(1)
      expect(mockExtractVideoPreviewFrame).toHaveBeenCalledWith(
        Buffer.from([1, 2, 3]),
        '.mp4'
      )
      expect(mockGenerateAltText).toHaveBeenCalledTimes(1)
      expect(mockGenerateAltText).toHaveBeenCalledWith(
        {
          endpoint: 'https://api.openai.com/v1/chat/completions',
          apiKey: 'sk-test',
          model: 'gpt-4o-mini'
        },
        previewFrame,
        'image/jpeg'
      )
    })

    // Frame extraction for alt text is best-effort: a preview frame the model
    // cannot get must still complete the upload, just without a generated
    // description. `saveMedia` is mocked here, so this covers the alt-text
    // extraction specifically — the poster extraction `saveMedia` performs is
    // independently fatal for an undecodable clip.
    it('leaves description null when preview-frame extraction for alt text fails', async () => {
      mockStoredToken.mockResolvedValue({
        expiresAt: Date.now() + 60_000,
        referenceId: ACTOR1_ID,
        scopes: 'write:media'
      })
      mockGetConfig.mockReturnValue({
        allowEmails: [],
        host: 'llun.test',
        secretPhase: 'test-secret',
        altText: {
          endpoint: 'https://api.openai.com/v1/chat/completions',
          apiKey: 'sk-test',
          model: 'gpt-4o-mini'
        }
      })
      mockSaveMedia.mockResolvedValue({
        ...sampleAttachment,
        type: 'video',
        mime_type: 'video/mp4',
        description: null
      })
      mockExtractVideoPreviewFrame.mockRejectedValue(
        new Error('ffmpeg found no frame')
      )

      const form = new FormData()
      form.set(
        'file',
        new File([new Uint8Array([1, 2, 3])], 'video.mp4', {
          type: 'video/mp4'
        })
      )

      const response = await POST(postRequest('write-media-token', form), {
        params: Promise.resolve({})
      })

      expect(response.status).toBe(200)
      const data = await response.json()
      expect(data.description).toBeNull()
      expect(mockExtractVideoPreviewFrame).toHaveBeenCalledTimes(1)
      expect(mockGenerateAltText).not.toHaveBeenCalled()
    })
  })
})
