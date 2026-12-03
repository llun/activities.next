import fetchMock from 'jest-fetch-mock'

import {
  addFitnessRecording,
  getApiErrorDescription,
  getAppleMapsToken,
  getFitnessFilesByStatus,
  getFitnessImportBatch,
  getFitnessProcessingState,
  makeFitnessFilePrimary,
  retryFitnessImportBatch
} from '@/lib/client/fitnessFiles'
import { ApiRequestError } from '@/lib/client/http'

describe('fitnessFiles client module', () => {
  beforeEach(() => {
    fetchMock.resetMocks()
  })

  describe('getFitnessImportBatch', () => {
    it('fetches fitness import batch data', async () => {
      fetchMock.mockResponseOnce(
        JSON.stringify({
          batchId: 'batch-123',
          status: 'completed',
          summary: { total: 1, pending: 0, completed: 1, failed: 0 },
          files: []
        }),
        { status: 200 }
      )

      const result = await getFitnessImportBatch('batch-123')
      expect(result.batchId).toBe('batch-123')
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/fitness/import/batch-123',
        expect.objectContaining({
          method: 'GET'
        })
      )
    })

    it('throws error when request fails', async () => {
      fetchMock.mockResponseOnce(JSON.stringify({ error: 'Not found' }), {
        status: 404
      })

      await expect(getFitnessImportBatch('batch-999')).rejects.toThrow(
        'Not found'
      )
    })
  })

  describe('retryFitnessImportBatch', () => {
    it('posts retry request with visibility', async () => {
      fetchMock.mockResponseOnce(
        JSON.stringify({ batchId: 'batch-123', retried: 2 }),
        { status: 200 }
      )

      const result = await retryFitnessImportBatch('batch-123', 'public')
      expect(result.retried).toBe(2)
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/fitness/import/batch-123',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ visibility: 'public' })
        })
      )
    })

    it('asks the retry to add to a matching post when the batch did', async () => {
      fetchMock.mockResponseOnce(
        JSON.stringify({ batchId: 'batch-123', retried: 1 }),
        { status: 200 }
      )

      await retryFitnessImportBatch('batch-123', 'public', {
        matchExistingPosts: true
      })
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/fitness/import/batch-123',
        expect.objectContaining({
          body: JSON.stringify({
            visibility: 'public',
            matchExistingPosts: true
          })
        })
      )
    })

    it('throws error when retry fails', async () => {
      fetchMock.mockResponseOnce(JSON.stringify({ error: 'Server error' }), {
        status: 500
      })

      await expect(
        retryFitnessImportBatch('batch-123', 'public')
      ).rejects.toThrow('Server error')
    })
  })

  describe('getFitnessProcessingState', () => {
    it('returns processing state for primary file', async () => {
      fetchMock.mockResponseOnce(
        JSON.stringify({
          files: [
            {
              isPrimary: true,
              processingStatus: 'completed',
              processingStuck: false,
              hasMapData: true
            }
          ]
        }),
        { status: 200 }
      )

      const state = await getFitnessProcessingState('status-1')
      expect(state).toEqual({
        processingStatus: 'completed',
        processingStuck: false,
        hasMapData: true
      })
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/fitness-files/by-status?statusId=status-1',
        expect.objectContaining({ method: 'GET' })
      )
    })

    it('returns null when no files found', async () => {
      fetchMock.mockResponseOnce(JSON.stringify({ files: [] }), { status: 200 })

      const state = await getFitnessProcessingState('status-empty')
      expect(state).toBeNull()
    })

    it('throws when endpoint returns error', async () => {
      fetchMock.mockResponseOnce(JSON.stringify({ error: 'Failed' }), {
        status: 500
      })

      await expect(getFitnessProcessingState('status-err')).rejects.toThrow(
        'Failed'
      )
    })
  })

  describe('getFitnessFilesByStatus', () => {
    it('returns list of fitness files', async () => {
      fetchMock.mockResponseOnce(
        JSON.stringify({
          files: [
            {
              id: 'file-1',
              fileName: 'run.fit',
              fileType: 'fit',
              isPrimary: true
            }
          ]
        }),
        { status: 200 }
      )

      const files = await getFitnessFilesByStatus('status-1')
      expect(files).toHaveLength(1)
      expect(files?.[0].id).toBe('file-1')
    })

    it('returns null on failure', async () => {
      fetchMock.mockResponseOnce('Server error', { status: 500 })

      const files = await getFitnessFilesByStatus('status-err')
      expect(files).toBeNull()
    })
  })

  describe('getAppleMapsToken', () => {
    it('returns token on success', async () => {
      fetchMock.mockResponseOnce(JSON.stringify({ token: 'test-token' }), {
        status: 200
      })

      const token = await getAppleMapsToken()
      expect(token).toBe('test-token')
    })

    it('returns null on error status', async () => {
      fetchMock.mockResponseOnce(JSON.stringify({ error: 'Not configured' }), {
        status: 404
      })

      const token = await getAppleMapsToken()
      expect(token).toBeNull()
    })

    it('returns null on network exception', async () => {
      fetchMock.mockRejectOnce(new Error('Network error'))

      const token = await getAppleMapsToken()
      expect(token).toBeNull()
    })
  })
  describe('makeFitnessFilePrimary', () => {
    it('posts to the primary endpoint and returns the new primary', async () => {
      fetchMock.mockResponseOnce(
        JSON.stringify({
          id: 'file/1',
          isPrimary: true,
          gearName: 'Moots',
          processed: true
        }),
        { status: 200 }
      )

      const result = await makeFitnessFilePrimary('file/1')

      expect(result.file).toMatchObject({ id: 'file/1', isPrimary: true })
      expect(result.processed).toBe(true)
      expect(result.alreadyPrimary).toBe(false)
      expect(result.file).not.toHaveProperty('processed')
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/fitness-files/file%2F1/primary',
        expect.objectContaining({ method: 'POST' })
      )
    })

    it('passes alreadyPrimary on', async () => {
      fetchMock.mockResponseOnce(
        JSON.stringify({ id: 'file-1', alreadyPrimary: true }),
        { status: 200 }
      )

      const result = await makeFitnessFilePrimary('file-1')

      expect(result.alreadyPrimary).toBe(true)
      expect(result.file).not.toHaveProperty('alreadyPrimary')
    })

    it('accepts a body that is only the id and the flag', async () => {
      fetchMock.mockResponseOnce(
        JSON.stringify({ id: 'file-1', isPrimary: true, processed: true }),
        { status: 200 }
      )

      expect(await makeFitnessFilePrimary('file-1')).toEqual({
        file: { id: 'file-1', isPrimary: true },
        processed: true,
        alreadyPrimary: false
      })
    })

    it('treats a missing processed flag as not processed yet', async () => {
      fetchMock.mockResponseOnce(JSON.stringify({ id: 'file-1' }), {
        status: 200
      })

      expect((await makeFitnessFilePrimary('file-1')).processed).toBe(false)
    })

    it.each([
      [404, 'Whatever', 'This recording could not be found.'],
      [500, 'Whatever', 'Failed to make this the primary recording.'],
      [
        409,
        'Another import is updating this activity. Try again in a moment.',
        'Another import is updating this activity. Try again in a moment.'
      ],
      [
        422,
        "This recording isn't ready yet. Wait for it to finish processing.",
        "This recording isn't ready yet. Wait for it to finish processing."
      ],
      [
        422,
        'The current primary recording is still processing. Try again once it has finished.',
        'The current primary recording is still processing. Try again once it has finished.'
      ]
    ])(
      'explains a %s in words an owner can act on',
      async (status, serverMessage, message) => {
        fetchMock.mockResponseOnce(JSON.stringify({ error: serverMessage }), {
          status
        })

        await expect(makeFitnessFilePrimary('file-1')).rejects.toMatchObject({
          message,
          status
        })
      }
    )

    it.each([
      [409, 'Another import is updating this activity. Try again in a moment.'],
      [
        422,
        'This recording cannot be made primary until its processing has finished.'
      ]
    ])(
      'falls back to fixed text for a %s without a readable message',
      async (status, message) => {
        fetchMock.mockResponseOnce('not json', { status })

        await expect(makeFitnessFilePrimary('file-1')).rejects.toMatchObject({
          message,
          status
        })
      }
    )
  })

  describe('addFitnessRecording', () => {
    const file = new File(['fit'], 'watch.fit')

    it('posts the file for the status and returns the new recording', async () => {
      fetchMock.mockResponseOnce(
        JSON.stringify({ id: 'file-new', isPrimary: false }),
        { status: 200 }
      )

      await expect(addFitnessRecording('status-1', file)).resolves.toEqual({
        id: 'file-new',
        isPrimary: false
      })
      const [url, init] = fetchMock.mock.calls[0]
      expect(url).toBe('/api/v1/fitness-files/recordings')
      expect(init?.method).toBe('POST')
      const body = init?.body as FormData
      expect(body.get('statusId')).toBe('status-1')
      expect((body.get('file') as File).name).toBe('watch.fit')
    })

    it("rejects with the server's reason for a refusal", async () => {
      fetchMock.mockResponseOnce(
        JSON.stringify({
          error: "This recording doesn't match this activity",
          error_description: 'It overlaps this activity for 40%.'
        }),
        { status: 422 }
      )

      const error = await addFitnessRecording('status-1', file).catch(
        (caught: unknown) => caught
      )
      expect(error).toBeInstanceOf(ApiRequestError)
      expect(error).toMatchObject({
        message: "This recording doesn't match this activity",
        status: 422
      })
      expect(getApiErrorDescription(error)).toBe(
        'It overlaps this activity for 40%.'
      )
    })

    it('names a missing activity', async () => {
      fetchMock.mockResponseOnce(JSON.stringify({ error: 'Not Found' }), {
        status: 404
      })

      await expect(addFitnessRecording('status-1', file)).rejects.toThrow(
        'This activity could not be found.'
      )
    })
  })
})
