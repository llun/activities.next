import { NextRequest } from 'next/server'

import { Database } from '@/lib/database/types'
import { ContentCheckUnavailableError } from '@/lib/services/contentChecks/verdict'
import {
  PresignedUploadValidationError,
  getPresignedUrl
} from '@/lib/services/medias'
import { invalidateServerSettingsCache } from '@/lib/services/serverSettings'
import {
  EXPECTED_ACTOR_HEADER,
  EXPECTED_ACTOR_MISMATCH_ERROR
} from '@/lib/services/statuses/expectedActor'

import { PATCH, POST } from './route'

const mockCompletePresignedMediaUpload = vi.fn()
const mockGetAllServerSettings = vi.fn()
const mockSupportsPresignedUploads = vi.fn(() => true)
const mockCheckMediaUploadLimit = vi.fn()
const mockCurrentActor = {
  id: 'https://llun.test/users/llun',
  account: { id: 'account-1' }
}
const mockDatabase = {
  getAllServerSettings: mockGetAllServerSettings,
  getBillingSubscription: async () => null
}

vi.mock('@/lib/services/medias', () => ({
  completePresignedMediaUpload: (...params: unknown[]) =>
    mockCompletePresignedMediaUpload(...params),
  getPresignedUrl: vi.fn(),
  supportsPresignedUploads: () => mockSupportsPresignedUploads(),
  PresignedUploadValidationError: class PresignedUploadValidationError extends Error {}
}))

vi.mock('@/lib/services/billing/checkActionLimits', () => ({
  actionLimitResponse: () => new Response(null, { status: 429 }),
  checkMediaUploadLimit: () => mockCheckMediaUploadLimit()
}))

const mockGetPresignedUrl = vi.mocked(getPresignedUrl)

vi.mock('@/lib/services/guards/AuthenticatedGuard', () => ({
  AuthenticatedGuard:
    (
      handle: (
        req: NextRequest,
        context: {
          database: typeof mockDatabase
          currentActor: typeof mockCurrentActor
        }
      ) => Promise<Response> | Response
    ) =>
    (req: NextRequest) =>
      handle(req, {
        database: mockDatabase,
        currentActor: mockCurrentActor
      })
}))

describe('POST /api/v1/medias/presigned under a used-up plan', () => {
  const send = () =>
    POST(
      new NextRequest('https://llun.test/api/v1/medias/presigned', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          fileName: 'photo.png',
          checksum: 'a9993e364706816aba3e25717850c26c9cd0d89d',
          width: 10,
          height: 20,
          contentType: 'image/png',
          size: 10
        })
      }),
      { params: Promise.resolve({}) }
    )

  beforeEach(() => {
    vi.clearAllMocks()
    mockCheckMediaUploadLimit.mockResolvedValue({ error: 'No', retry: null })
  })

  afterEach(() => {
    mockCheckMediaUploadLimit.mockReset()
    mockSupportsPresignedUploads.mockReturnValue(true)
  })

  it('refuses before anything is created', async () => {
    expect((await send()).status).toBe(429)
    expect(mockGetPresignedUrl).not.toHaveBeenCalled()
  })

  it('answers 503 when the file could not be looked up', async () => {
    mockCheckMediaUploadLimit.mockResolvedValue(null)
    mockGetPresignedUrl.mockRejectedValueOnce(
      new ContentCheckUnavailableError('The list does not answer')
    )
    expect((await send()).status).toBe(503)
  })

  it('counts nothing on storage without presigned uploads, where the client uploads again directly', async () => {
    mockSupportsPresignedUploads.mockReturnValue(false)
    mockGetPresignedUrl.mockResolvedValue(null)
    expect((await send()).status).toBe(404)
    expect(mockCheckMediaUploadLimit).not.toHaveBeenCalled()
  })
})

describe('PATCH /api/v1/medias/presigned', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const createRequest = (body: string) =>
    new NextRequest('https://llun.test/api/v1/medias/presigned', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body
    })

  it('returns 422 for invalid completion input', async () => {
    const response = await PATCH(createRequest(JSON.stringify({})), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(422)
    expect(mockCompletePresignedMediaUpload).not.toHaveBeenCalled()
  })

  it('returns 500 for unexpected completion failures', async () => {
    mockCompletePresignedMediaUpload.mockRejectedValueOnce(
      new Error('storage unavailable')
    )

    const response = await PATCH(
      createRequest(JSON.stringify({ mediaId: 'media-1' })),
      {
        params: Promise.resolve({})
      }
    )

    expect(response.status).toBe(500)
    expect(mockCompletePresignedMediaUpload).toHaveBeenCalledWith(
      mockDatabase,
      mockCurrentActor,
      'media-1'
    )
  })

  it('returns 503 for an upload that could not be looked up', async () => {
    mockCompletePresignedMediaUpload.mockRejectedValueOnce(
      new ContentCheckUnavailableError('The list does not answer')
    )

    const response = await PATCH(
      createRequest(JSON.stringify({ mediaId: 'media-1' })),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(503)
  })

  it('returns 422 for presigned upload verification failures', async () => {
    mockCompletePresignedMediaUpload.mockRejectedValueOnce(
      new PresignedUploadValidationError(
        'Uploaded object does not match expected checksum'
      )
    )

    const response = await PATCH(
      createRequest(JSON.stringify({ mediaId: 'media-1' })),
      {
        params: Promise.resolve({})
      }
    )

    expect(response.status).toBe(422)
    expect(mockCompletePresignedMediaUpload).toHaveBeenCalledWith(
      mockDatabase,
      mockCurrentActor,
      'media-1'
    )
    await expect(response.json()).resolves.toEqual({
      error: 'Unprocessable entity'
    })
  })

  it('says so when the cleaned image does not fit in the storage', async () => {
    const error = 'This does not fit in your storage.'
    mockCompletePresignedMediaUpload.mockRejectedValueOnce(
      new PresignedUploadValidationError(error)
    )
    const response = await PATCH(
      createRequest(JSON.stringify({ mediaId: 'media-1' })),
      { params: Promise.resolve({}) }
    )
    expect(response.status).toBe(422)
    await expect(response.json()).resolves.toEqual({ error })
  })
})

describe('POST /api/v1/medias/presigned', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetAllServerSettings.mockResolvedValue([])
    // The resolver caches per database instance, and this mock is shared across
    // the file, so drop the cached view between cases.
    invalidateServerSettingsCache(mockDatabase as unknown as Database)
    mockGetPresignedUrl.mockResolvedValue({
      url: 'https://llun.test/upload',
      saveFileOutput: {} as never
    } as never)
  })

  const createRequest = (size: number, contentType = 'image/png') =>
    new NextRequest('https://llun.test/api/v1/medias/presigned', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fileName: 'photo.png',
        checksum: 'a9993e364706816aba3e25717850c26c9cd0d89d',
        width: 10,
        height: 20,
        contentType,
        size
      })
    })

  it.each(['webp', 'gif', 'avif', 'heic'] as const)(
    'validates %s contentType on presigned URL request',
    async (format) => {
      const response = await POST(createRequest(100, `image/${format}`), {
        params: Promise.resolve({})
      })

      if (format === 'heic') {
        expect(response.status).toBe(422)
        expect(await response.json()).toEqual({ error: expect.any(String) })
        expect(mockGetPresignedUrl).not.toHaveBeenCalled()
      } else {
        expect(response.status).toBe(200)
        expect(mockGetPresignedUrl).toHaveBeenCalledTimes(1)
      }
    }
  )

  it.each([
    {
      description: 'rejects a size over the admin-configured media.maxFileSize',
      maxFileSize: 1_000,
      size: 1_001,
      expectedStatus: 422,
      expectedPresignCalls: 0
    },
    {
      description: 'accepts a size at the admin-configured media.maxFileSize',
      maxFileSize: 1_000,
      size: 1_000,
      expectedStatus: 200,
      expectedPresignCalls: 1
    }
  ])(
    '$description',
    async ({ maxFileSize, size, expectedStatus, expectedPresignCalls }) => {
      mockGetAllServerSettings.mockResolvedValue([
        { key: 'media.maxFileSize', value: maxFileSize }
      ])

      const response = await POST(createRequest(size), {
        params: Promise.resolve({})
      })

      expect(response.status).toBe(expectedStatus)
      expect(mockGetPresignedUrl).toHaveBeenCalledTimes(expectedPresignCalls)
    }
  )
})

describe('Activities-Expected-Actor on /api/v1/medias/presigned', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetAllServerSettings.mockResolvedValue([])
    invalidateServerSettingsCache(mockDatabase as unknown as Database)
    mockGetPresignedUrl.mockResolvedValue({
      url: 'https://llun.test/upload',
      saveFileOutput: {} as never
    } as never)
    mockCompletePresignedMediaUpload.mockResolvedValue({ id: 'media-1' })
  })

  const requests = {
    POST: {
      handler: POST,
      body: {
        fileName: 'photo.png',
        checksum: 'a9993e364706816aba3e25717850c26c9cd0d89d',
        width: 10,
        height: 20,
        contentType: 'image/png',
        size: 10
      },
      storageCall: () => mockGetPresignedUrl
    },
    PATCH: {
      handler: PATCH,
      body: { mediaId: 'media-1' },
      storageCall: () => mockCompletePresignedMediaUpload
    }
  }

  const send = (method: 'POST' | 'PATCH', headers: Record<string, string>) =>
    requests[method].handler(
      new NextRequest('https://llun.test/api/v1/medias/presigned', {
        method,
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(requests[method].body)
      }),
      { params: Promise.resolve({}) }
    )

  describe.each(['POST', 'PATCH'] as const)('%s', (method) => {
    it.each([
      { description: 'absent', headers: {} as Record<string, string> },
      {
        description: 'the current actor',
        headers: { [EXPECTED_ACTOR_HEADER]: mockCurrentActor.id }
      }
    ])('proceeds when the header is $description', async ({ headers }) => {
      const response = await send(method, headers)

      expect(response.status).toBe(200)
      expect(requests[method].storageCall()).toHaveBeenCalledTimes(1)
    })

    it('refuses another actor with 409 and creates nothing', async () => {
      const response = await send(method, {
        [EXPECTED_ACTOR_HEADER]: 'https://llun.test/users/other'
      })

      expect(response.status).toBe(409)
      expect(await response.json()).toEqual({
        error: EXPECTED_ACTOR_MISMATCH_ERROR
      })
      expect(requests[method].storageCall()).not.toHaveBeenCalled()
    })
  })
})
