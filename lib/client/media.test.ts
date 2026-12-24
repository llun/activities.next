import fetchMock, { enableFetchMocks } from 'jest-fetch-mock'

import { getMediaWidthAndHeight } from '@/lib/utils/getMediaWidthAndHeight'

import {
  completeUploadPresignedUrl,
  createUploadPresignedUrl,
  deleteUnpostedMedia,
  getActorMedia,
  throwIfActorMismatch,
  uploadAttachment,
  uploadFileToPresignedUrl,
  uploadMedia,
  uploadMediaThumbnail
} from './media'

enableFetchMocks()

vi.mock('@/lib/utils/getMediaWidthAndHeight', () => ({
  getMediaWidthAndHeight: vi.fn()
}))

describe('client media module', () => {
  let setTimeoutSpy: ReturnType<typeof vi.spyOn>

  const presignedResponse = {
    presigned: {
      url: 'https://storage.example/upload',
      saveFileOutput: {
        id: 'media-1',
        type: 'image',
        mime_type: 'image/png',
        url: 'https://llun.test/api/v1/files/media-1.png',
        preview_url: null,
        text_url: null,
        remote_url: null,
        meta: {
          original: {
            width: 10,
            height: 20,
            size: '10x20',
            aspect: 0.5
          }
        },
        description: ''
      },
      headers: {
        'x-amz-meta-checksumsha1': 'checksum'
      }
    }
  }

  beforeEach(() => {
    fetchMock.resetMocks()
    vi.mocked(getMediaWidthAndHeight).mockReset()
    vi.mocked(getMediaWidthAndHeight).mockResolvedValue({
      width: 10,
      height: 20
    })
    setTimeoutSpy = vi
      .spyOn(globalThis, 'setTimeout')
      .mockImplementation((handler: Parameters<typeof setTimeout>[0]) => {
        if (typeof handler === 'function') {
          handler()
        }
        return 0 as unknown as ReturnType<typeof setTimeout>
      })
  })

  afterEach(() => {
    setTimeoutSpy.mockRestore()
  })

  describe('uploadMedia', () => {
    it('uploads file via multipart form and returns payload on 200', async () => {
      const mockResult = { id: 'm-1', url: 'https://llun.test/media/m-1.png' }
      fetchMock.mockResponseOnce(JSON.stringify(mockResult), { status: 200 })

      const file = new File(['data'], 'pic.png', { type: 'image/png' })
      const res = await uploadMedia({
        media: file,
        description: 'a photo'
      })

      expect(res).toEqual(mockResult)
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v2/media',
        expect.objectContaining({ method: 'POST' })
      )
    })

    it('returns null on non-200 response', async () => {
      fetchMock.mockResponseOnce('', { status: 500 })

      const file = new File(['data'], 'pic.png', { type: 'image/png' })
      const res = await uploadMedia({ media: file })

      expect(res).toBeNull()
    })

    it('treats a 409 that is not the actor mismatch as a plain failure', async () => {
      fetchMock.mockResponseOnce(JSON.stringify({ error: 'Conflict' }), {
        status: 409
      })

      const file = new File(['data'], 'pic.png', { type: 'image/png' })
      await expect(uploadMedia({ media: file })).resolves.toBeNull()
    })
  })

  describe('throwIfActorMismatch', () => {
    it('leaves the body readable when the 409 is not the mismatch', async () => {
      const response = new Response(JSON.stringify({ error: 'Conflict' }), {
        status: 409
      })

      await expect(throwIfActorMismatch(response)).resolves.toBeUndefined()
      await expect(response.json()).resolves.toEqual({ error: 'Conflict' })
    })
  })

  it.each([413, 422])(
    'passes on that an upload does not fit in the storage (%i)',
    async (status) => {
      const error = 'This does not fit in your storage.'
      vi.mocked(getMediaWidthAndHeight).mockResolvedValue({
        width: 1,
        height: 1
      })
      fetchMock.mockResponse(JSON.stringify({ error }), { status })
      const media = new File(['media'], 'photo.png', { type: 'image/png' })
      await expect(uploadMedia({ media })).rejects.toMatchObject({
        message: error,
        status
      })
      await expect(createUploadPresignedUrl({ media })).rejects.toMatchObject({
        message: error,
        status
      })
    }
  )

  describe('createUploadPresignedUrl', () => {
    it('creates presigned URL on 200', async () => {
      fetchMock.mockResponseOnce(JSON.stringify(presignedResponse), {
        status: 200
      })

      const file = new File(['data'], 'pic.png', { type: 'image/png' })
      const res = await createUploadPresignedUrl({ media: file })

      expect(res).toEqual(presignedResponse)
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/medias/presigned',
        expect.objectContaining({ method: 'POST' })
      )
    })

    it('returns null when endpoint returns 404', async () => {
      fetchMock.mockResponseOnce('', { status: 404 })

      const file = new File(['data'], 'pic.png', { type: 'image/png' })
      const res = await createUploadPresignedUrl({ media: file })

      expect(res).toBeNull()
    })

    it('returns null without requesting a URL when the browser cannot read the size', async () => {
      vi.mocked(getMediaWidthAndHeight).mockResolvedValue(null)

      const file = new File(['data'], 'clip.mov', { type: 'video/quicktime' })
      const res = await createUploadPresignedUrl({ media: file })

      expect(res).toBeNull()
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('throws error when endpoint returns other non-200 status', async () => {
      fetchMock.mockResponse('', { status: 500 })

      const file = new File(['data'], 'pic.png', { type: 'image/png' })
      await expect(createUploadPresignedUrl({ media: file })).rejects.toThrow(
        'Failed to get presigned URL'
      )
      await expect(
        createUploadPresignedUrl({ media: file })
      ).rejects.toMatchObject({
        name: 'ApiRequestError',
        status: 500,
        message: 'Failed to get presigned URL'
      })
    })
  })

  describe('uploadFileToPresignedUrl', () => {
    it('PUTs media to presigned url on success', async () => {
      fetchMock.mockResponseOnce('', { status: 200 })

      const file = new File(['bytes'], 'pic.png', { type: 'image/png' })
      const res = await uploadFileToPresignedUrl({
        presignedUrl: 'https://s3.example/upload',
        media: file,
        headers: { 'x-custom': '1' }
      })

      expect(res.ok).toBe(true)
      expect(fetchMock).toHaveBeenCalledWith(
        'https://s3.example/upload',
        expect.objectContaining({
          method: 'PUT',
          headers: expect.objectContaining({
            'Content-Type': 'image/png',
            'x-custom': '1'
          })
        })
      )
    })

    it('throws error when upload fails', async () => {
      fetchMock.mockResponseOnce('Access denied', {
        status: 403,
        statusText: 'Forbidden'
      })

      const file = new File(['bytes'], 'pic.png', { type: 'image/png' })
      await expect(
        uploadFileToPresignedUrl({
          presignedUrl: 'https://s3.example/upload',
          media: file
        })
      ).rejects.toThrow(
        'Failed to upload to storage: 403 Forbidden. Access denied'
      )
    })

    // A presigned URL that signs Content-Type rejects any other value, so a
    // caller whose file type differs from the signed one must override it.
    it('sends the override content type instead of the file type', async () => {
      fetchMock.mockResponseOnce('', { status: 200 })

      const file = new File(['bytes'], 'archive.zip', {
        type: 'application/x-zip-compressed'
      })
      await uploadFileToPresignedUrl({
        presignedUrl: 'https://s3.example/upload',
        media: file,
        contentType: 'application/zip'
      })

      expect(fetchMock).toHaveBeenCalledWith(
        'https://s3.example/upload',
        expect.objectContaining({
          method: 'PUT',
          headers: expect.objectContaining({
            'Content-Type': 'application/zip'
          })
        })
      )
    })
  })

  describe('completeUploadPresignedUrl', () => {
    it('returns attachment on 200', async () => {
      fetchMock.mockResponseOnce(
        JSON.stringify({ media: presignedResponse.presigned.saveFileOutput }),
        { status: 200 }
      )

      const res = await completeUploadPresignedUrl({ mediaId: 'media-1' })
      expect(res).toEqual({
        type: 'upload',
        id: 'media-1',
        mediaType: 'image/png',
        url: 'https://llun.test/api/v1/files/media-1.png',
        posterUrl: undefined,
        width: 10,
        height: 20,
        name: ''
      })
    })

    it('returns null on failure', async () => {
      fetchMock.mockResponseOnce('', { status: 500 })

      const res = await completeUploadPresignedUrl({ mediaId: 'media-1' })
      expect(res).toBeNull()
    })
  })

  describe('uploadAttachment', () => {
    it('asks only once when the file does not fit in the storage', async () => {
      const error = 'This does not fit in your storage.'
      fetchMock
        .mockResponseOnce(JSON.stringify(presignedResponse), { status: 200 })
        .mockResponseOnce('', { status: 200 })
        .mockResponseOnce(JSON.stringify({ error }), { status: 422 })
      await expect(
        uploadAttachment(new File(['x'], 'photo.png', { type: 'image/png' }))
      ).rejects.toThrow(error)
      expect(fetchMock).toHaveBeenCalledTimes(3)
    })

    it('retries presigned upload completion after the file PUT succeeds', async () => {
      fetchMock
        .mockResponseOnce(JSON.stringify(presignedResponse), { status: 200 })
        .mockResponseOnce('', { status: 200 })
        .mockResponseOnce('', { status: 503 })
        .mockResponseOnce('', { status: 503 })
        .mockResponseOnce(
          JSON.stringify({
            media: presignedResponse.presigned.saveFileOutput
          }),
          { status: 200 }
        )

      await expect(
        uploadAttachment(
          new File(['file-bytes'], 'photo.png', { type: 'image/png' })
        )
      ).resolves.toMatchObject({
        id: 'media-1',
        name: ''
      })

      expect(fetchMock).toHaveBeenCalledTimes(5)
      expect(fetchMock).toHaveBeenNthCalledWith(
        3,
        '/api/v1/medias/presigned',
        expect.objectContaining({ method: 'PATCH' })
      )
      expect(fetchMock).toHaveBeenNthCalledWith(
        5,
        '/api/v1/medias/presigned',
        expect.objectContaining({ method: 'PATCH' })
      )
      expect(setTimeoutSpy).toHaveBeenNthCalledWith(
        1,
        expect.any(Function),
        250
      )
      expect(setTimeoutSpy).toHaveBeenNthCalledWith(
        2,
        expect.any(Function),
        500
      )
    })

    it('cleans up pending media when presigned upload completion is exhausted', async () => {
      fetchMock
        .mockResponseOnce(JSON.stringify(presignedResponse), { status: 200 })
        .mockResponseOnce('', { status: 200 })
        .mockResponseOnce('', { status: 503 })
        .mockResponseOnce('', { status: 503 })
        .mockResponseOnce('', { status: 503 })
        .mockResponseOnce(JSON.stringify({ success: true }), { status: 200 })

      await expect(
        uploadAttachment(
          new File(['file-bytes'], 'photo.png', { type: 'image/png' })
        )
      ).resolves.toBeNull()

      expect(fetchMock).toHaveBeenLastCalledWith(
        '/api/v1/accounts/media/media-1',
        expect.objectContaining({ method: 'DELETE' })
      )
    })

    it('does not retry or clean up permanent presigned upload completion failures', async () => {
      fetchMock
        .mockResponseOnce(JSON.stringify(presignedResponse), { status: 200 })
        .mockResponseOnce('', { status: 200 })
        .mockResponseOnce('', { status: 422 })

      await expect(
        uploadAttachment(
          new File(['file-bytes'], 'photo.png', { type: 'image/png' })
        )
      ).resolves.toBeNull()

      expect(fetchMock).toHaveBeenCalledTimes(3)
      expect(setTimeoutSpy).not.toHaveBeenCalled()
      expect(fetchMock).toHaveBeenNthCalledWith(
        3,
        '/api/v1/medias/presigned',
        expect.objectContaining({ method: 'PATCH' })
      )
      expect(fetchMock).not.toHaveBeenCalledWith(
        '/api/v1/accounts/media/media-1',
        expect.anything()
      )
    })

    it('cleans up pending media when presigned upload completion is unauthorized', async () => {
      fetchMock
        .mockResponseOnce(JSON.stringify(presignedResponse), { status: 200 })
        .mockResponseOnce('', { status: 200 })
        .mockResponseOnce('', { status: 401 })
        .mockResponseOnce(JSON.stringify({ success: true }), { status: 200 })

      await expect(
        uploadAttachment(
          new File(['file-bytes'], 'photo.png', { type: 'image/png' })
        )
      ).resolves.toBeNull()

      expect(fetchMock).toHaveBeenCalledTimes(4)
      expect(setTimeoutSpy).not.toHaveBeenCalled()
      expect(fetchMock).toHaveBeenLastCalledWith(
        '/api/v1/accounts/media/media-1',
        expect.objectContaining({ method: 'DELETE' })
      )
    })

    it('returns media description from upload response instead of file name on direct upload', async () => {
      fetchMock.mockResponseOnce(JSON.stringify(null), { status: 404 })
      fetchMock.mockResponseOnce(
        JSON.stringify({
          id: 'media-123',
          type: 'image',
          mime_type: 'image/png',
          url: 'https://llun.test/files/123.png',
          preview_url: null,
          meta: { original: { width: 100, height: 100 } },
          description: 'AI alt description'
        }),
        { status: 200 }
      )

      const result = await uploadAttachment(
        new File(['test'], 'photo.png', { type: 'image/png' })
      )

      expect(result).toMatchObject({
        id: 'media-123',
        name: 'AI alt description'
      })
    })

    it('uploads posterFile via uploadMediaThumbnail when presigned upload completion lacks posterUrl', async () => {
      fetchMock
        .mockResponseOnce(JSON.stringify(presignedResponse), { status: 200 })
        .mockResponseOnce('', { status: 200 })
        .mockResponseOnce(
          JSON.stringify({
            media: {
              ...presignedResponse.presigned.saveFileOutput,
              preview_url: null
            }
          }),
          { status: 200 }
        )
        .mockResponseOnce(
          JSON.stringify({
            ...presignedResponse.presigned.saveFileOutput,
            preview_url: 'https://llun.test/api/v1/files/poster.jpg'
          }),
          { status: 200 }
        )

      const videoFile = new File(['video-bytes'], 'video.mp4', {
        type: 'video/mp4'
      })
      const posterFile = new File(['poster-bytes'], 'poster.jpg', {
        type: 'image/jpeg'
      })

      const result = await uploadAttachment(videoFile, posterFile)

      expect(result).toMatchObject({
        id: 'media-1',
        posterUrl: 'https://llun.test/api/v1/files/poster.jpg'
      })
      expect(fetchMock).toHaveBeenNthCalledWith(
        4,
        '/api/v1/media/media-1',
        expect.objectContaining({
          method: 'PUT',
          body: expect.any(FormData)
        })
      )
      const thumbnailForm = fetchMock.mock.calls[3][1]?.body as FormData
      expect(thumbnailForm.get('thumbnail')).toBe(posterFile)
    })

    it('does not call uploadMediaThumbnail when presigned upload already includes preview_url', async () => {
      fetchMock
        .mockResponseOnce(JSON.stringify(presignedResponse), { status: 200 })
        .mockResponseOnce('', { status: 200 })
        .mockResponseOnce(
          JSON.stringify({
            media: {
              ...presignedResponse.presigned.saveFileOutput,
              preview_url: 'https://llun.test/api/v1/files/server-preview.webp'
            }
          }),
          { status: 200 }
        )

      const videoFile = new File(['video-bytes'], 'video.mp4', {
        type: 'video/mp4'
      })
      const posterFile = new File(['poster-bytes'], 'poster.jpg', {
        type: 'image/jpeg'
      })

      const result = await uploadAttachment(videoFile, posterFile)

      expect(result).toMatchObject({
        id: 'media-1',
        posterUrl: 'https://llun.test/api/v1/files/server-preview.webp'
      })
      expect(fetchMock).toHaveBeenCalledTimes(3)
    })

    it('uploads directly when the browser cannot read the size', async () => {
      vi.mocked(getMediaWidthAndHeight).mockResolvedValue(null)
      fetchMock.mockResponseOnce(
        JSON.stringify({
          id: 'media-hevc',
          type: 'video',
          mime_type: 'video/quicktime',
          url: 'https://llun.test/files/hevc.mov',
          preview_url: null,
          meta: { original: { width: 1920, height: 1080 } },
          description: null
        }),
        { status: 200 }
      )

      const result = await uploadAttachment(
        new File(['test'], 'clip.mov', { type: 'video/quicktime' })
      )

      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v2/media',
        expect.objectContaining({ method: 'POST' })
      )
      expect(result).toMatchObject({
        id: 'media-hevc',
        width: 1920,
        height: 1080
      })
    })

    it('passes posterFile as thumbnail to uploadMedia on direct upload', async () => {
      fetchMock.mockResponseOnce(JSON.stringify(null), { status: 404 })
      fetchMock.mockResponseOnce(
        JSON.stringify({
          id: 'media-direct-1',
          type: 'video',
          mime_type: 'video/mp4',
          url: 'https://llun.test/files/video.mp4',
          preview_url: 'https://llun.test/files/poster.jpg',
          meta: { original: { width: 1280, height: 720 } },
          description: ''
        }),
        { status: 200 }
      )

      const videoFile = new File(['video-bytes'], 'video.mp4', {
        type: 'video/mp4'
      })
      const posterFile = new File(['poster-bytes'], 'poster.jpg', {
        type: 'image/jpeg'
      })

      const result = await uploadAttachment(videoFile, posterFile)

      expect(result).toMatchObject({
        id: 'media-direct-1',
        posterUrl: 'https://llun.test/files/poster.jpg'
      })
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        '/api/v2/media',
        expect.objectContaining({
          method: 'POST',
          body: expect.any(FormData)
        })
      )
      const directForm = fetchMock.mock.calls[1][1]?.body as FormData
      expect(directForm.get('thumbnail')).toBe(posterFile)
    })
    it('sends the expected actor on every request of a presigned upload, never to storage', async () => {
      fetchMock
        .mockResponseOnce(JSON.stringify(presignedResponse), { status: 200 })
        .mockResponseOnce('', { status: 200 })
        .mockResponseOnce(
          JSON.stringify({ media: presignedResponse.presigned.saveFileOutput }),
          { status: 200 }
        )
        .mockResponseOnce(JSON.stringify({ preview_url: 'p.jpg' }), {
          status: 200
        })

      await uploadAttachment(
        new File(['v'], 'v.mp4', { type: 'video/mp4' }),
        new File(['p'], 'p.jpg', { type: 'image/jpeg' }),
        { expectedActorId: 'https://llun.test/users/a' }
      )

      const headerOf = (call: number) =>
        new Headers(fetchMock.mock.calls[call][1]?.headers).get(
          'Activities-Expected-Actor'
        )
      expect(fetchMock).toHaveBeenCalledTimes(4)
      expect(headerOf(0)).toBe('https://llun.test/users/a')
      expect(headerOf(1)).toBeNull()
      expect(headerOf(2)).toBe('https://llun.test/users/a')
      expect(headerOf(3)).toBe('https://llun.test/users/a')
    })

    it('sends the expected actor on a direct upload', async () => {
      vi.mocked(getMediaWidthAndHeight).mockResolvedValueOnce(null)
      fetchMock.mockResponseOnce(
        JSON.stringify({
          id: 'm',
          mime_type: 'image/png',
          url: 'u',
          meta: { original: { width: 1, height: 1 } }
        }),
        { status: 200 }
      )

      await uploadAttachment(
        new File(['x'], 'x.png', { type: 'image/png' }),
        undefined,
        { expectedActorId: 'https://llun.test/users/a' }
      )

      expect(
        new Headers(fetchMock.mock.calls[0][1]?.headers).get(
          'Activities-Expected-Actor'
        )
      ).toBe('https://llun.test/users/a')
    })

    it.each([
      ['presign', 0, () => undefined],
      [
        'finalize',
        2,
        () =>
          fetchMock
            .mockResponseOnce(JSON.stringify(presignedResponse), {
              status: 200
            })
            .mockResponseOnce('', { status: 200 })
      ],
      [
        'direct upload',
        1,
        () => fetchMock.mockResponseOnce('', { status: 404 })
      ]
    ])(
      'rejects with the actor mismatch when the %s is refused',
      async (_step, before, arrange) => {
        arrange()
        fetchMock.mockResponse(
          JSON.stringify({ error: 'Signed in as a different profile' }),
          { status: 409 }
        )

        await expect(
          uploadAttachment(
            new File(['x'], 'x.png', { type: 'image/png' }),
            undefined,
            { expectedActorId: 'https://llun.test/users/a' }
          )
        ).rejects.toMatchObject({
          name: 'ApiRequestError',
          status: 409,
          message: 'Signed in as a different profile'
        })
        // Not retried as the other profile, and nothing cleaned up as it.
        expect(fetchMock).toHaveBeenCalledTimes(before + 1)
      }
    )
  })

  describe('uploadMediaThumbnail', () => {
    it('uploads thumbnail via PUT and returns updated payload on 200', async () => {
      const mockResult = {
        id: 'media-1',
        preview_url: 'https://llun.test/files/thumb.jpg'
      }
      fetchMock.mockResponseOnce(JSON.stringify(mockResult), { status: 200 })

      const file = new File(['thumb'], 'thumb.jpg', { type: 'image/jpeg' })
      const res = await uploadMediaThumbnail({
        mediaId: 'media-1',
        thumbnail: file
      })

      expect(res).toEqual(mockResult)
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/media/media-1',
        expect.objectContaining({
          method: 'PUT',
          body: expect.any(FormData)
        })
      )
      const form = fetchMock.mock.calls[0][1]?.body as FormData
      expect(form.get('thumbnail')).toBe(file)
    })

    it('returns null on failure', async () => {
      fetchMock.mockResponseOnce('', { status: 500 })

      const file = new File(['thumb'], 'thumb.jpg', { type: 'image/jpeg' })
      const res = await uploadMediaThumbnail({
        mediaId: 'media-1',
        thumbnail: file
      })

      expect(res).toBeNull()
    })

    it('returns null when fetch rejects', async () => {
      fetchMock.mockRejectOnce(new Error('Network error'))

      const file = new File(['thumb'], 'thumb.jpg', { type: 'image/jpeg' })
      const res = await uploadMediaThumbnail({
        mediaId: 'media-1',
        thumbnail: file
      })

      expect(res).toBeNull()
    })
  })

  describe('getActorMedia', () => {
    beforeEach(() => {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: { origin: 'https://llun.test' }
      })
    })

    afterEach(() => {
      Reflect.deleteProperty(globalThis, 'window')
    })

    it('asks for a merged profile network when given one', async () => {
      fetchMock.mockResponseOnce(JSON.stringify([]), { status: 200 })
      await getActorMedia({
        actorId: 'https://llun.test/users/test',
        maxCreatedAt: 12345678,
        limit: 25,
        network: 'all'
      })
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining(
          '/media?max_created_at=12345678&limit=25&network=all'
        ),
        expect.anything()
      )
    })

    it('fetches actor media with query parameters', async () => {
      fetchMock.mockResponseOnce(
        JSON.stringify([{ id: 'media-1', type: 'image' }]),
        { status: 200 }
      )

      const result = await getActorMedia({
        actorId: 'https://llun.test/users/test',
        maxCreatedAt: 12345678,
        limit: 10
      })

      expect(result).toEqual([{ id: 'media-1', type: 'image' }])
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining(
          '/api/v1/accounts/llun.test:users:test/media?max_created_at=12345678&limit=10'
        ),
        expect.objectContaining({
          method: 'GET',
          headers: { Accept: 'application/json' }
        })
      )
    })

    it('returns empty array when status is not 200', async () => {
      fetchMock.mockResponseOnce('', { status: 404 })

      const result = await getActorMedia({
        actorId: 'actor-1'
      })

      expect(result).toEqual([])
    })
  })
  describe('deleteUnpostedMedia', () => {
    it('deletes the media by id', async () => {
      fetchMock.mockResponseOnce('', { status: 200 })

      await deleteUnpostedMedia('media 1')

      expect(fetchMock).toHaveBeenCalledWith('/api/v1/media/media%201', {
        method: 'DELETE',
        headers: { Accept: 'application/json' }
      })
    })

    it('asks for a request that outlives a closing page with keepalive', async () => {
      fetchMock.mockResponseOnce('', { status: 200 })

      await deleteUnpostedMedia('m1', { keepalive: true })

      expect(fetchMock).toHaveBeenCalledWith('/api/v1/media/m1', {
        method: 'DELETE',
        headers: { Accept: 'application/json' },
        keepalive: true
      })
    })

    it('says a photo in a post cannot be deleted', async () => {
      fetchMock.mockResponseOnce(JSON.stringify({ error: 'Media in use' }), {
        status: 422
      })

      await expect(deleteUnpostedMedia('1')).rejects.toThrow(
        'This photo is in a post, so it can’t be deleted.'
      )
    })

    it('counts a photo that is already gone as deleted', async () => {
      fetchMock.mockResponseOnce(JSON.stringify({ error: 'Not found' }), {
        status: 404
      })

      await expect(deleteUnpostedMedia('1')).resolves.toBeUndefined()
    })

    it('rejects with the server message', async () => {
      fetchMock.mockResponseOnce(JSON.stringify({ error: 'Something broke' }), {
        status: 500
      })

      await expect(deleteUnpostedMedia('1')).rejects.toThrow('Something broke')
    })
  })
})
