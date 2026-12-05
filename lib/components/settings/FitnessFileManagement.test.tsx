/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import { DUPLICATE_RECORDING_IMPORT_ERROR } from '@/lib/jobs/fitnessImportOverlap'
import { createDeferred } from '@/lib/testing/deferred'

import { FitnessFileManagement } from './FitnessFileManagement'

vi.mock('next/navigation', () => ({
  useRouter: vi.fn(() => ({
    push: vi.fn(),
    refresh: vi.fn()
  }))
}))

describe('FitnessFileManagement', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('compare', () => {
    const file = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      actorId: 'https://example.com/users/alice',
      fileName: `${id}.fit`,
      fileType: 'fit' as const,
      mimeType: 'application/vnd.ant.fit',
      bytes: 1024,
      createdAt: Date.now(),
      url: `/api/v1/fitness-files/${id}`,
      ...extra
    })

    it('links the ticked files to the Compare page, in the order ticked, up to four', () => {
      render(
        <FitnessFileManagement
          used={0}
          limit={10485760}
          fitnessFiles={[
            file('a'),
            file('b'),
            file('c'),
            file('d'),
            file('e'),
            file('broken', { importStatus: 'failed' }),
            file('busy', { processingStatus: 'processing' }),
            file('unread', { processingStatus: 'failed' })
          ]}
          currentPage={1}
          itemsPerPage={25}
          totalItems={8}
        />
      )

      expect(
        screen.queryByRole('link', { name: /Compare/ })
      ).not.toBeInTheDocument()
      // A file that never imported has nothing to compare.
      expect(
        screen.queryByRole('checkbox', { name: 'Compare broken.fit' })
      ).not.toBeInTheDocument()
      // Nor does one still processing or one that failed to process.
      expect(
        screen.queryByRole('checkbox', { name: 'Compare busy.fit' })
      ).not.toBeInTheDocument()
      expect(
        screen.queryByRole('checkbox', { name: 'Compare unread.fit' })
      ).not.toBeInTheDocument()

      for (const id of ['c', 'a', 'b', 'd']) {
        fireEvent.click(
          screen.getByRole('checkbox', { name: `Compare ${id}.fit` })
        )
      }
      expect(screen.getByRole('link', { name: /Compare 4/ })).toHaveAttribute(
        'href',
        '/fitness/compare?files=c,a,b,d'
      )
      expect(
        screen.getByRole('checkbox', { name: 'Compare e.fit' })
      ).toBeDisabled()

      fireEvent.click(screen.getByRole('checkbox', { name: 'Compare a.fit' }))
      expect(screen.getByRole('link', { name: /Compare 3/ })).toHaveAttribute(
        'href',
        '/fitness/compare?files=c,b,d'
      )
    })
  })

  describe('pagination state sync', () => {
    it('updates displayed files when fitnessFiles prop changes', async () => {
      const firstPageFiles = [
        {
          id: 'fitness-1',
          actorId: 'https://example.com/users/alice',
          fileName: 'run.fit',
          fileType: 'fit' as const,
          mimeType: 'application/vnd.ant.fit',
          bytes: 1024,
          createdAt: Date.now(),
          url: '/api/v1/fitness-files/fitness-1'
        }
      ]

      const secondPageFiles = [
        {
          id: 'fitness-2',
          actorId: 'https://example.com/users/alice',
          fileName: 'ride.gpx',
          fileType: 'gpx' as const,
          mimeType: 'application/gpx+xml',
          bytes: 2048,
          createdAt: Date.now(),
          url: '/api/v1/fitness-files/fitness-2'
        }
      ]

      const { rerender } = render(
        <FitnessFileManagement
          used={3072}
          limit={10485760}
          fitnessFiles={firstPageFiles}
          currentPage={1}
          itemsPerPage={25}
          totalItems={2}
        />
      )

      expect(screen.getByText('ID: fitness-1')).toBeInTheDocument()
      expect(screen.queryByText('ID: fitness-2')).not.toBeInTheDocument()

      rerender(
        <FitnessFileManagement
          used={3072}
          limit={10485760}
          fitnessFiles={secondPageFiles}
          currentPage={2}
          itemsPerPage={25}
          totalItems={2}
        />
      )

      await waitFor(() => {
        expect(screen.getByText('ID: fitness-2')).toBeInTheDocument()
        expect(screen.queryByText('ID: fitness-1')).not.toBeInTheDocument()
      })
    })
  })

  describe('post link generation', () => {
    it('generates correct link for fitness file associated with a status', () => {
      const files = [
        {
          id: 'fitness-3',
          actorId: 'https://example.com/users/alice',
          fileName: 'hike.tcx',
          fileType: 'tcx' as const,
          mimeType: 'application/vnd.garmin.tcx+xml',
          bytes: 512,
          createdAt: Date.now(),
          url: '/api/v1/fitness-files/fitness-3',
          statusId: 'https://example.com/users/alice/statuses/123'
        }
      ]

      render(
        <FitnessFileManagement
          used={512}
          limit={10485760}
          fitnessFiles={files}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      const link = screen.getByText('View in post →')
      expect(link).toHaveAttribute(
        'href',
        '/@alice@example.com/https%3A%2F%2Fexample.com%2Fusers%2Falice%2Fstatuses%2F123'
      )
    })
  })

  describe('failed import retry', () => {
    it('surfaces the import error and retries the batch', async () => {
      const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue({
        ok: true,
        json: async () => ({
          batchId: 'strava-activity:19007245213',
          retried: 1
        })
      } as Response)

      const files = [
        {
          id: 'fitness-failed',
          actorId: 'https://example.com/users/alice',
          fileName: 'strava-19007245213.tcx',
          fileType: 'tcx' as const,
          mimeType: 'application/vnd.garmin.tcx+xml',
          bytes: 1024,
          createdAt: Date.now(),
          url: '/api/v1/fitness-files/fitness-failed',
          importStatus: 'failed' as const,
          importError: 'relation "collection_members" does not exist',
          importBatchId: 'strava-activity:19007245213'
        }
      ]

      render(
        <FitnessFileManagement
          used={1024}
          limit={10485760}
          fitnessFiles={files}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      expect(screen.getByText('Import failed')).toBeInTheDocument()
      expect(screen.getByText(/collection_members/)).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: /Retry import/i }))

      await waitFor(() => {
        expect(fetchSpy).toHaveBeenCalledWith(
          '/api/v1/fitness/import/strava-activity%3A19007245213',
          expect.objectContaining({ method: 'POST' })
        )
      })

      await waitFor(() => {
        expect(screen.getByText(/Retry queued/i)).toBeInTheDocument()
      })
    })

    it('shows an error message when the retry request fails', async () => {
      vi.spyOn(global, 'fetch').mockResolvedValue({
        ok: false,
        text: async () => 'Retry rejected',
        statusText: 'Bad Request'
      } as Response)

      const files = [
        {
          id: 'fitness-failed',
          actorId: 'https://example.com/users/alice',
          fileName: 'a.tcx',
          fileType: 'tcx' as const,
          mimeType: 'application/vnd.garmin.tcx+xml',
          bytes: 1024,
          createdAt: Date.now(),
          url: '/api/v1/fitness-files/fitness-failed',
          importStatus: 'failed' as const,
          importError: 'boom',
          importBatchId: 'strava-activity:1'
        }
      ]

      render(
        <FitnessFileManagement
          used={1024}
          limit={10485760}
          fitnessFiles={files}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      fireEvent.click(screen.getByRole('button', { name: /Retry import/i }))

      await waitFor(() => {
        expect(screen.getByText('Retry rejected')).toBeInTheDocument()
      })
    })

    it('disables every retry button while a retry is in flight', async () => {
      const deferred = createDeferred<unknown>()
      vi.spyOn(global, 'fetch').mockReturnValue(
        deferred.promise as unknown as Promise<Response>
      )

      const baseFile = {
        actorId: 'https://example.com/users/alice',
        fileType: 'tcx' as const,
        mimeType: 'application/vnd.garmin.tcx+xml',
        bytes: 1024,
        createdAt: Date.now(),
        importStatus: 'failed' as const,
        importError: 'boom'
      }
      const files = [
        {
          ...baseFile,
          id: 'file-a',
          fileName: 'a.tcx',
          url: '/api/v1/fitness-files/file-a',
          importBatchId: 'strava-activity:A'
        },
        {
          ...baseFile,
          id: 'file-b',
          fileName: 'b.tcx',
          url: '/api/v1/fitness-files/file-b',
          importBatchId: 'strava-activity:B'
        }
      ]

      render(
        <FitnessFileManagement
          used={2048}
          limit={10485760}
          fitnessFiles={files}
          currentPage={1}
          itemsPerPage={25}
          totalItems={2}
        />
      )

      const retryButtons = screen.getAllByRole('button', {
        name: 'Retry import'
      })
      expect(retryButtons).toHaveLength(2)

      fireEvent.click(retryButtons[0])

      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Retrying…' })).toBeDisabled()
      })
      // The other batch's button is disabled too, so it cannot be dead-clicked.
      expect(
        screen.getByRole('button', { name: 'Retry import' })
      ).toBeDisabled()

      deferred.resolve({
        ok: true,
        json: async () => ({ batchId: 'strava-activity:A', retried: 1 })
      })

      await waitFor(() => {
        expect(screen.getByText(/Retry queued/i)).toBeInTheDocument()
      })
    })

    it('re-exposes the Retry button when a queued batch is still failing after refresh', async () => {
      vi.spyOn(global, 'fetch').mockResolvedValue({
        ok: true,
        json: async () => ({ batchId: 'strava-activity:A', retried: 1 })
      } as Response)

      const failedFile = {
        id: 'file-a',
        actorId: 'https://example.com/users/alice',
        fileName: 'a.tcx',
        fileType: 'tcx' as const,
        mimeType: 'application/vnd.garmin.tcx+xml',
        bytes: 1024,
        createdAt: Date.now(),
        url: '/api/v1/fitness-files/file-a',
        importStatus: 'failed' as const,
        importError: 'boom',
        importBatchId: 'strava-activity:A'
      }

      const { rerender } = render(
        <FitnessFileManagement
          used={1024}
          limit={10485760}
          fitnessFiles={[failedFile]}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      fireEvent.click(screen.getByRole('button', { name: 'Retry import' }))
      await waitFor(() => {
        expect(screen.getByText(/Retry queued/i)).toBeInTheDocument()
      })
      expect(
        screen.queryByRole('button', { name: 'Retry import' })
      ).not.toBeInTheDocument()

      // A refresh delivers the same file still failed (the retry did not clear
      // it); the Retry button must come back rather than stay on "Retry queued".
      rerender(
        <FitnessFileManagement
          used={1024}
          limit={10485760}
          fitnessFiles={[{ ...failedFile }]}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      await waitFor(() => {
        expect(
          screen.getByRole('button', { name: 'Retry import' })
        ).toBeInTheDocument()
      })
      expect(screen.queryByText(/Retry queued/i)).not.toBeInTheDocument()
    })

    it('does not offer retry for a recording refused as a duplicate', () => {
      const files = [
        {
          id: 'fitness-duplicate',
          actorId: 'https://example.com/users/alice',
          fileName: 'duplicate.fit',
          fileType: 'fit' as const,
          mimeType: 'application/vnd.ant.fit',
          bytes: 1024,
          createdAt: Date.now(),
          url: '/api/v1/fitness-files/fitness-duplicate',
          importBatchId: 'batch-duplicate',
          importStatus: 'failed' as const,
          importError: DUPLICATE_RECORDING_IMPORT_ERROR
        }
      ]

      render(
        <FitnessFileManagement
          used={1024}
          limit={10485760}
          fitnessFiles={files}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      expect(
        screen.getByText(DUPLICATE_RECORDING_IMPORT_ERROR)
      ).toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: /Retry import/i })
      ).not.toBeInTheDocument()
    })

    it('does not offer retry for files without an import batch', () => {
      const files = [
        {
          id: 'fitness-orphan',
          actorId: 'https://example.com/users/alice',
          fileName: 'orphan.gpx',
          fileType: 'gpx' as const,
          mimeType: 'application/gpx+xml',
          bytes: 1024,
          createdAt: Date.now(),
          url: '/api/v1/fitness-files/fitness-orphan',
          importStatus: 'failed' as const,
          importError: 'something went wrong'
        }
      ]

      render(
        <FitnessFileManagement
          used={1024}
          limit={10485760}
          fitnessFiles={files}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      expect(screen.getByText('Import failed')).toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: /Retry import/i })
      ).not.toBeInTheDocument()
    })

    it.each([
      {
        description:
          'shows the map failure reason on a file that produced no map',
        hasMapData: false,
        expectedChip: 'No route map'
      },
      {
        description:
          'says the map is out of date when the previous one is still shown',
        hasMapData: true,
        expectedChip: 'Route map out of date'
      }
    ])('$description', ({ hasMapData, expectedChip }) => {
      // This page is the owner's own file list, so it is the one surface that
      // renders the reason itself rather than just the fact.
      render(
        <FitnessFileManagement
          used={1024}
          limit={10485760}
          fitnessFiles={[
            {
              id: 'fitness-map-failed',
              actorId: 'https://example.com/users/alice',
              fileName: 'ride.fit',
              fileType: 'fit' as const,
              mimeType: 'application/vnd.ant.fit',
              bytes: 1024,
              createdAt: Date.now(),
              url: '/api/v1/fitness-files/fitness-map-failed',
              importStatus: 'completed' as const,
              mapError: 'Failed to store generated route map image',
              hasMapData
            }
          ]}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      expect(screen.getByText(expectedChip)).toBeInTheDocument()
      expect(
        screen.getByText('Failed to store generated route map image')
      ).toBeInTheDocument()
      // A missing map is not a failed import.
      expect(screen.queryByText('Import failed')).not.toBeInTheDocument()
    })

    it('reports a failed import rather than its stale map reason', () => {
      render(
        <FitnessFileManagement
          used={1024}
          limit={10485760}
          fitnessFiles={[
            {
              id: 'fitness-both',
              actorId: 'https://example.com/users/alice',
              fileName: 'ride.fit',
              fileType: 'fit' as const,
              mimeType: 'application/vnd.ant.fit',
              bytes: 1024,
              createdAt: Date.now(),
              url: '/api/v1/fitness-files/fitness-both',
              importStatus: 'failed' as const,
              importError: 'Invalid TCX file structure',
              mapError: 'tile server down'
            }
          ]}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      // Two contradictory blocks for one file is worse than the bigger one.
      expect(screen.getByText('Import failed')).toBeInTheDocument()
      expect(screen.queryByText('No route map')).not.toBeInTheDocument()
    })

    it('retries every failed import at once via the Retry all failed button', async () => {
      const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue({
        ok: true,
        json: async () => ({ retried: 2, batches: 2, failedBatches: 0 })
      } as Response)

      const files = [
        {
          id: 'file-a',
          actorId: 'https://example.com/users/alice',
          fileName: 'a.tcx',
          fileType: 'tcx' as const,
          mimeType: 'application/vnd.garmin.tcx+xml',
          bytes: 1024,
          createdAt: Date.now(),
          url: '/api/v1/fitness-files/file-a',
          importStatus: 'failed' as const,
          importError: 'boom',
          importBatchId: 'strava-activity:A'
        }
      ]

      render(
        <FitnessFileManagement
          used={1024}
          limit={10485760}
          fitnessFiles={files}
          hasRetriableImport={true}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      fireEvent.click(screen.getByRole('button', { name: 'Retry all failed' }))

      await waitFor(() => {
        expect(fetchSpy).toHaveBeenCalledWith(
          '/api/v1/fitness/retry-failed',
          expect.objectContaining({ method: 'POST' })
        )
      })
    })

    it('does not show Retry all failed when no import has failed', () => {
      const files = [
        {
          id: 'file-ok',
          actorId: 'https://example.com/users/alice',
          fileName: 'ok.fit',
          fileType: 'fit' as const,
          mimeType: 'application/vnd.ant.fit',
          bytes: 1024,
          createdAt: Date.now(),
          url: '/api/v1/fitness-files/file-ok',
          importStatus: 'completed' as const,
          importBatchId: 'strava-activity:OK'
        }
      ]

      render(
        <FitnessFileManagement
          used={1024}
          limit={10485760}
          fitnessFiles={files}
          hasRetriableImport={false}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      expect(
        screen.queryByRole('button', { name: 'Retry all failed' })
      ).not.toBeInTheDocument()
    })
  })

  describe('delete', () => {
    it('counts the deleted file out of the strip and the heading', async () => {
      vi.spyOn(global, 'fetch').mockResolvedValue({
        ok: true,
        json: async () => ({})
      } as Response)

      render(
        <FitnessFileManagement
          used={2048}
          limit={10485760}
          fitnessFiles={[
            {
              id: 'fitness-5',
              actorId: 'https://example.com/users/alice',
              fileName: 'swim.fit',
              fileType: 'fit' as const,
              mimeType: 'application/vnd.ant.fit',
              bytes: 1024,
              createdAt: Date.now(),
              url: '/api/v1/fitness-files/fitness-5'
            }
          ]}
          currentPage={1}
          itemsPerPage={25}
          totalItems={2}
        />
      )

      expect(screen.getByText('2 files')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
      const deleteButtons = await screen.findAllByRole('button', {
        name: /^Delete$/
      })
      fireEvent.click(deleteButtons[deleteButtons.length - 1])

      await waitFor(() => {
        expect(screen.getByText('1 file')).toBeInTheDocument()
      })
      const filesValue = screen
        .getByText('Fitness files', { selector: 'dt' })
        .parentElement?.querySelector('dd')
      expect(filesValue).toHaveTextContent('1')
    })
  })

  describe('delete error handling', () => {
    it('shows an error message when deletion fails', async () => {
      vi.spyOn(global, 'fetch').mockResolvedValue({
        ok: false,
        text: async () => 'Delete failed',
        statusText: 'Bad Request'
      } as Response)

      const files = [
        {
          id: 'fitness-4',
          actorId: 'https://example.com/users/alice',
          fileName: 'ride.fit',
          fileType: 'fit' as const,
          mimeType: 'application/vnd.ant.fit',
          bytes: 1024,
          createdAt: Date.now(),
          url: '/api/v1/fitness-files/fitness-4'
        }
      ]

      render(
        <FitnessFileManagement
          used={1024}
          limit={10485760}
          fitnessFiles={files}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      fireEvent.click(screen.getByRole('button', { name: 'Delete' }))

      await waitFor(() => {
        expect(screen.getByText('Delete Fitness File')).toBeInTheDocument()
      })

      const deleteButtons = screen.getAllByRole('button', { name: /^Delete$/ })
      fireEvent.click(deleteButtons[deleteButtons.length - 1])

      await waitFor(() => {
        expect(screen.getByText('Delete failed')).toBeInTheDocument()
      })
      expect(screen.getByText('ID: fitness-4')).toBeInTheDocument()
    })

    it('parses API JSON errors into readable delete messages', async () => {
      vi.spyOn(global, 'fetch').mockResolvedValue({
        ok: false,
        text: async () => JSON.stringify({ error: 'Not Found' }),
        statusText: 'Not Found'
      } as Response)

      const files = [
        {
          id: 'fitness-5',
          actorId: 'https://example.com/users/alice',
          fileName: 'race.gpx',
          fileType: 'gpx' as const,
          mimeType: 'application/gpx+xml',
          bytes: 2048,
          createdAt: Date.now(),
          url: '/api/v1/fitness-files/fitness-5'
        }
      ]

      render(
        <FitnessFileManagement
          used={2048}
          limit={10485760}
          fitnessFiles={files}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
      await waitFor(() => {
        expect(screen.getByText('Delete Fitness File')).toBeInTheDocument()
      })
      const deleteButtons = screen.getAllByRole('button', { name: /^Delete$/ })
      fireEvent.click(deleteButtons[deleteButtons.length - 1])

      await waitFor(() => {
        expect(screen.getByText('Not Found')).toBeInTheDocument()
      })
    })
  })

  describe('storage meter', () => {
    it('puts used, quota and file count on the overview stat strip, with the share under the bar', () => {
      render(
        <FitnessFileManagement
          used={524288}
          limit={1048576}
          fitnessFiles={[]}
          currentPage={1}
          itemsPerPage={25}
          totalItems={3}
        />
      )

      const valueOf = (label: string) =>
        screen
          .getByText(label, { selector: 'dt' })
          .parentElement?.querySelector('dd')?.textContent
      expect(valueOf('Used')).toBe('512 KB')
      expect(valueOf('Quota')).toBe('1 MB')
      expect(valueOf('Fitness files')).toBe('3')

      const bar = screen.getByRole('progressbar', {
        name: 'Storage quota used by fitness files'
      })
      expect(bar.nextElementSibling).toHaveTextContent(
        '50.0% of your quota used'
      )
    })
  })
})
