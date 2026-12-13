/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'

import { DUPLICATE_RECORDING_IMPORT_ERROR } from '@/lib/jobs/fitnessImportOverlap'
import {
  getUnfinishedFileState,
  getUnfinishedRetryTarget
} from '@/lib/services/fitness-files/unfinishedState'
import { createDeferred } from '@/lib/testing/deferred'

import {
  type FitnessFileItem,
  FitnessFileManagement,
  type UnfinishedFitnessFileItem
} from './FitnessFileManagement'

// A row's Retry, named with its file; not the group's "Retry all failed".
const ROW_RETRY = /^Retry (?!all failed$)/

/** A file as the Files page hands it to "Not processed". */
const asUnfinished = (
  file: FitnessFileItem & {
    processingStatus?: 'pending' | 'processing' | 'completed' | 'failed'
    updatedAt?: number
  }
): UnfinishedFitnessFileItem => {
  const since = file.updatedAt ?? file.createdAt
  const state = getUnfinishedFileState(
    { ...file, updatedAt: since },
    Date.now()
  )
  if (!state) throw new Error(`${file.id} is finished`)
  return {
    ...file,
    state,
    retry: getUnfinishedRetryTarget(file, state),
    since
  }
}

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
          fitnessFiles={[]}
          unfinishedFiles={files.map(asUnfinished)}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      expect(screen.getByText('Import failed')).toBeInTheDocument()
      expect(screen.getByText(/collection_members/)).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: ROW_RETRY }))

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
          fitnessFiles={[]}
          unfinishedFiles={files.map(asUnfinished)}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      fireEvent.click(screen.getByRole('button', { name: ROW_RETRY }))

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
          fitnessFiles={[]}
          unfinishedFiles={files.map(asUnfinished)}
          currentPage={1}
          itemsPerPage={25}
          totalItems={2}
        />
      )

      const retryButtons = screen.getAllByRole('button', {
        name: ROW_RETRY
      })
      expect(retryButtons).toHaveLength(2)

      fireEvent.click(retryButtons[0])

      await waitFor(() => {
        expect(
          screen.getByRole('button', { name: /^Retrying / })
        ).toBeDisabled()
      })
      // The other batch's button is disabled too, so it cannot be dead-clicked.
      expect(screen.getByRole('button', { name: ROW_RETRY })).toBeDisabled()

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
          fitnessFiles={[]}
          unfinishedFiles={[asUnfinished(failedFile)]}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      fireEvent.click(screen.getByRole('button', { name: ROW_RETRY }))
      await waitFor(() => {
        expect(screen.getByText(/Retry queued/i)).toBeInTheDocument()
      })
      expect(
        screen.queryByRole('button', { name: ROW_RETRY })
      ).not.toBeInTheDocument()

      // A refresh delivers the same file still failed (the retry did not clear
      // it); the Retry button must come back rather than stay on "Retry queued".
      rerender(
        <FitnessFileManagement
          used={1024}
          limit={10485760}
          fitnessFiles={[]}
          unfinishedFiles={[asUnfinished({ ...failedFile })]}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      await waitFor(() => {
        expect(
          screen.getByRole('button', { name: ROW_RETRY })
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
          fitnessFiles={[]}
          unfinishedFiles={files.map(asUnfinished)}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      expect(
        screen.getByText(DUPLICATE_RECORDING_IMPORT_ERROR)
      ).toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: ROW_RETRY })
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
          fitnessFiles={[]}
          unfinishedFiles={files.map(asUnfinished)}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      expect(screen.getByText('Import failed')).toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: ROW_RETRY })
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
          fitnessFiles={[]}
          unfinishedFiles={[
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
          ].map(asUnfinished)}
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
          fitnessFiles={[]}
          unfinishedFiles={files.map(asUnfinished)}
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

  describe('not processed', () => {
    const file = (
      id: string,
      extra: Partial<Parameters<typeof asUnfinished>[0]> = {}
    ) => ({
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

    it('lists unfinished files above Storage, and only finished ones under Files', () => {
      render(
        <FitnessFileManagement
          used={3072}
          limit={10485760}
          fitnessFiles={[file('done')]}
          unfinishedFiles={[
            asUnfinished(
              file('broken', { processingStatus: 'failed', statusId: 's1' })
            ),
            asUnfinished(
              file('reading', {
                processingStatus: 'processing',
                statusId: 's2'
              })
            )
          ]}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      const headings = screen
        .getAllByRole('heading')
        .map((heading) => heading.textContent)
      expect(headings.indexOf('Not processed')).toBeLessThan(
        headings.indexOf('Storage')
      )
      expect(screen.getByText('2 files')).toBeInTheDocument()
      expect(screen.getByText('1 file')).toBeInTheDocument()
      expect(
        screen
          .getByText('Fitness files', { selector: 'dt' })
          .parentElement?.querySelector('dd')?.textContent
      ).toBe('3')

      expect(screen.getByText('Processing failed')).toBeInTheDocument()
      expect(
        screen.getByText(
          'Couldn’t process this activity file. Your original file is safe.'
        )
      ).toBeInTheDocument()
      expect(screen.getByText('Processing')).toBeInTheDocument()
      expect(screen.getByText(/^Processing since/)).toHaveTextContent(
        'It usually takes under a minute.'
      )
      // The day too, so a file stranded for days does not read like today.
      expect(screen.getByText(/^Processing since/)).toHaveTextContent(
        /Processing since \d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2}/
      )
      // Only the failed file offers a Retry; the running one waits.
      expect(screen.getAllByRole('button', { name: ROW_RETRY })).toHaveLength(1)
      // Named with its file, so each row's Retry is told apart.
      expect(
        screen.getByRole('button', { name: ROW_RETRY })
      ).toHaveAccessibleName(/^Retry \S+\.\w+$/)
    })

    it("retries failed processing through the file's post", async () => {
      const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue({
        ok: true,
        json: async () => ({ statusId: 's1', retried: 1 })
      } as Response)

      render(
        <FitnessFileManagement
          used={1024}
          limit={10485760}
          fitnessFiles={[]}
          unfinishedFiles={[
            asUnfinished(
              file('broken', {
                processingStatus: 'failed',
                statusId: 'https://example.com/users/alice/statuses/s1'
              })
            )
          ]}
          currentPage={1}
          itemsPerPage={25}
          totalItems={0}
        />
      )

      fireEvent.click(screen.getByRole('button', { name: ROW_RETRY }))

      await waitFor(() => {
        expect(fetchSpy).toHaveBeenCalledWith(
          expect.stringMatching(/\/api\/v1\/statuses\/.+\/retry-fitness$/),
          expect.objectContaining({ method: 'POST' })
        )
      })
      await waitFor(() => {
        expect(screen.getByText(/Retry queued/i)).toBeInTheDocument()
      })
    })

    it('names processing that stopped, and offers a Retry for it', () => {
      render(
        <FitnessFileManagement
          used={1024}
          limit={10485760}
          fitnessFiles={[]}
          unfinishedFiles={[
            asUnfinished(
              file('stalled', {
                processingStatus: 'processing',
                statusId: 's1',
                updatedAt: Date.now() - 60 * 60 * 1000
              })
            )
          ]}
          currentPage={1}
          itemsPerPage={25}
          totalItems={0}
        />
      )

      expect(screen.getByText('Processing stopped')).toBeInTheDocument()
      expect(
        screen.getByRole('button', { name: ROW_RETRY })
      ).toBeInTheDocument()
      expect(screen.getByText('No processed files yet')).toBeInTheDocument()
    })

    it('says when it lists only the newest of them', () => {
      render(
        <FitnessFileManagement
          used={1024}
          limit={10485760}
          fitnessFiles={[]}
          unfinishedFiles={[
            asUnfinished(
              file('reading', {
                processingStatus: 'pending',
                statusId: 'status-reading'
              })
            )
          ]}
          unfinishedTotal={140}
          currentPage={1}
          itemsPerPage={25}
          totalItems={0}
        />
      )

      expect(
        screen.getByText('Showing the newest 1 of 140.')
      ).toBeInTheDocument()
      expect(screen.getByText('140 files')).toBeInTheDocument()
    })

    it('counts a deleted unfinished file out of its own group', async () => {
      vi.spyOn(global, 'fetch').mockResolvedValue({
        ok: true,
        json: async () => ({})
      } as Response)

      render(
        <FitnessFileManagement
          used={2048}
          limit={10485760}
          fitnessFiles={[file('done')]}
          unfinishedFiles={[
            asUnfinished(
              file('broken', { processingStatus: 'failed', statusId: 's1' })
            )
          ]}
          currentPage={1}
          itemsPerPage={25}
          totalItems={1}
        />
      )

      const brokenRow = screen.getByText('broken.fit').closest('li')!
      fireEvent.click(within(brokenRow).getByRole('button', { name: 'Delete' }))
      fireEvent.click(
        within(screen.getByRole('dialog')).getByRole('button', {
          name: 'Delete'
        })
      )

      await waitFor(() => {
        expect(
          screen.queryByRole('heading', { name: 'Not processed' })
        ).not.toBeInTheDocument()
      })
      expect(screen.getByText('done.fit')).toBeInTheDocument()
      expect(
        screen
          .getByText('Fitness files', { selector: 'dt' })
          .parentElement?.querySelector('dd')?.textContent
      ).toBe('1')
    })
  })
})
