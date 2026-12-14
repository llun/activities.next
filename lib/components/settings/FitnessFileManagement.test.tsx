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

/** Opens a row's ⋯ menu and picks one of its actions. */
const chooseRowAction = async (
  fileName: string,
  action: 'Download' | 'Copy ID' | 'Delete',
  scope: HTMLElement = document.body
) => {
  fireEvent.keyDown(
    within(scope).getByRole('button', { name: `Actions for ${fileName}` }),
    { key: 'ArrowDown' }
  )
  fireEvent.click(await screen.findByRole('menuitem', { name: action }))
}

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

      expect(screen.getByText('run.fit')).toBeInTheDocument()
      expect(screen.queryByText('ride.gpx')).not.toBeInTheDocument()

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
        expect(screen.getByText('ride.gpx')).toBeInTheDocument()
        expect(screen.queryByText('run.fit')).not.toBeInTheDocument()
      })
    })
  })

  describe('processed file rows', () => {
    const files = [
      {
        id: 'fitness-7',
        actorId: 'https://example.com/users/alice',
        fileName: 'tempo.fit',
        fileType: 'fit' as const,
        mimeType: 'application/vnd.ant.fit',
        bytes: 2048,
        createdAt: Date.UTC(2026, 9, 4, 9, 22),
        url: '/api/v1/fitness-files/fitness-7',
        statusId: 'https://example.com/users/alice/statuses/7'
      }
    ]
    const renderFiles = () =>
      render(
        <FitnessFileManagement
          used={2048}
          limit={10485760}
          fitnessFiles={files}
          currentPage={1}
          itemsPerPage={25}
          totalItems={60}
        />
      )

    it('lists them under "Processed files", one row of facts with the actions in a menu', async () => {
      renderFiles()

      expect(
        screen.getByRole('heading', { name: 'Processed files' })
      ).toBeInTheDocument()
      const row = screen.getByTestId('fitness-file-row')
      expect(row).toHaveTextContent('tempo.fit')
      expect(row).toHaveTextContent('fit')
      expect(row).toHaveTextContent('2 KB')
      expect(within(row).getByRole('link', { name: 'View post' })).toBeVisible()
      // The raw id is not printed on the row; Download and Delete are in the
      // menu, not buttons of their own.
      expect(row).not.toHaveTextContent('fitness-7')
      expect(
        within(row).queryByRole('button', { name: 'Delete' })
      ).not.toBeInTheDocument()

      fireEvent.keyDown(
        within(row).getByRole('button', { name: 'Actions for tempo.fit' }),
        { key: 'ArrowDown' }
      )
      const menu = await screen.findByRole('menu')
      expect(
        within(menu)
          .getAllByRole('menuitem')
          .map((item) => item.textContent)
      ).toEqual(['Download', 'Copy ID', 'Delete'])
      expect(
        within(menu).getByRole('menuitem', { name: 'Download' })
      ).toHaveAttribute('href', '/api/v1/fitness-files/fitness-7')
    })

    it('says before deleting that the post loses what came from the file', async () => {
      renderFiles()

      await chooseRowAction('tempo.fit', 'Delete')

      expect(await screen.findByRole('dialog')).toHaveTextContent(
        'its post loses the map and figures that came from it'
      )
    })

    it('copies the raw file id for the maintenance scripts', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined)
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText }
      })
      renderFiles()

      await chooseRowAction('tempo.fit', 'Copy ID')

      expect(writeText).toHaveBeenCalledWith('fitness-7')
      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent(
          'Copied the ID of tempo.fit.'
        )
      )
      // It goes again with the row's mark, so the next copy is announced.
      await waitFor(
        () => expect(screen.getByRole('status')).toBeEmptyDOMElement(),
        { timeout: 3000 }
      )
    })

    it('shows the id when the clipboard refuses', async () => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) }
      })
      renderFiles()

      await chooseRowAction('tempo.fit', 'Copy ID')

      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent(
          'Couldn’t copy. The ID of tempo.fit is fitness-7.'
        )
      )
      // The row shows it too: the status line may be scrolled out of view.
      const row = screen
        .getAllByTestId('fitness-file-row')
        .find((item) => within(item).queryByText('tempo.fit'))!
      expect(row).toHaveTextContent('Couldn’t copy. ID: fitness-7')
    })

    it('marks the page size as a list and punctuates the footer', () => {
      renderFiles()

      const pageSize = screen.getByRole('button', { name: '25 per page' })
      expect(pageSize.querySelector('svg.lucide-chevron-down')).not.toBeNull()
      expect(
        screen.getByText('Page 1 of 3 · Showing 1–25 of 60')
      ).toBeInTheDocument()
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

      const link = screen.getByRole('link', { name: 'View post' })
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
      await chooseRowAction('swim.fit', 'Delete')
      fireEvent.click(
        within(await screen.findByRole('dialog')).getByRole('button', {
          name: 'Delete'
        })
      )

      await waitFor(() => {
        expect(screen.getByText('1 file')).toBeInTheDocument()
      })
      const filesValue = screen
        .getByText('Fitness files', { selector: 'dt' })
        .parentElement?.querySelector('dd')
      expect(filesValue).toHaveTextContent('1')
    })
  })

  describe('focus after a delete', () => {
    it('moves to the next row’s menu button, or the one before for the last row', async () => {
      vi.spyOn(global, 'fetch').mockResolvedValue({
        ok: true,
        json: async () => ({})
      } as Response)
      const row = (id: string, fileName: string) => ({
        id,
        actorId: 'https://example.com/users/alice',
        fileName,
        fileType: 'fit' as const,
        mimeType: 'application/vnd.ant.fit',
        bytes: 1024,
        createdAt: Date.now(),
        url: `/api/v1/fitness-files/${id}`
      })
      render(
        <FitnessFileManagement
          used={3072}
          limit={10485760}
          fitnessFiles={[
            row('fitness-1', 'one.fit'),
            row('fitness-2', 'two.fit'),
            row('fitness-3', 'three.fit')
          ]}
          currentPage={1}
          itemsPerPage={25}
          totalItems={3}
        />
      )
      const confirmDelete = async () =>
        fireEvent.click(
          within(await screen.findByRole('dialog')).getByRole('button', {
            name: 'Delete'
          })
        )

      await chooseRowAction('one.fit', 'Delete')
      await confirmDelete()
      await waitFor(() =>
        expect(
          screen.getByRole('button', { name: 'Actions for two.fit' })
        ).toHaveFocus()
      )

      await chooseRowAction('three.fit', 'Delete')
      await confirmDelete()
      await waitFor(() =>
        expect(
          screen.getByRole('button', { name: 'Actions for two.fit' })
        ).toHaveFocus()
      )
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

      await chooseRowAction('ride.fit', 'Delete')

      const dialog = await screen.findByRole('dialog')
      // Sentence case, naming the file.
      expect(
        within(dialog).getByRole('heading', { name: 'Delete “ride.fit”?' })
      ).toBeInTheDocument()

      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))

      await waitFor(() => {
        expect(screen.getByText('Delete failed')).toBeInTheDocument()
      })
      // The dialog stays open with the error, and the row stays.
      expect(screen.getByRole('dialog')).toBeInTheDocument()
      expect(screen.getAllByText('ride.fit').length).toBeGreaterThan(0)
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

      await chooseRowAction('race.gpx', 'Delete')
      fireEvent.click(
        within(await screen.findByRole('dialog')).getByRole('button', {
          name: 'Delete'
        })
      )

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
      await chooseRowAction('broken.fit', 'Delete', brokenRow)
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
