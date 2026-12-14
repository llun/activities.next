/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  getFitnessImportBatch,
  retryFitnessImportBatch,
  startFitnessImport
} from '@/lib/client'
import {
  markSharePurgePending,
  readSharePurgePending
} from '@/lib/client/share-target/pendingSharePurge'
import {
  peekStagedShare,
  stageShareFiles
} from '@/lib/client/share-target/shareTargetDb'

import { FitnessImport } from './FitnessImport'

vi.mock('@/lib/client', () => ({
  startFitnessImport: vi.fn(),
  getFitnessImportBatch: vi.fn(),
  retryFitnessImportBatch: vi.fn()
}))

// A 4-byte limit, so an "oversize" workout needs no 50 MiB fixture.
vi.mock('@/lib/services/fitness-files/constants', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/lib/services/fitness-files/constants')
  >()),
  DEFAULT_FITNESS_MAX_FILE_SIZE: 4
}))

const file = (name: string, type: string, bytes = [1, 2, 3]) =>
  new File([new Uint8Array(bytes)], name, { type })

describe('FitnessImport share intake', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.mocked(startFitnessImport).mockReset()
    localStorage.clear()
    window.history.replaceState(null, '', '/fitness/files')
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  // Null, never the stored state: Next takes a state carrying its marker for
  // its own write and leaves the router on the address with the parameter.
  it('strips ?share= with a null state', async () => {
    window.history.replaceState(
      { __NA: true },
      '',
      '/fitness/files?share=gone&keep=1#top'
    )
    const replaceState = vi.spyOn(window.history, 'replaceState')

    render(<FitnessImport />)

    // The router takes its address from this write: the rest of it is kept.
    await waitFor(() => expect(window.location.search).toBe('?keep=1'))
    expect(replaceState).toHaveBeenCalledTimes(1)
    expect(replaceState).toHaveBeenCalledWith(
      null,
      '',
      '/fitness/files?keep=1#top'
    )
  })

  // Any site can submit a share: the preselected workouts upload only when
  // the reader presses Import, and the share is kept until then.
  it('preselects the shared workouts and uploads nothing before Import', async () => {
    vi.mocked(startFitnessImport).mockResolvedValue({ batchId: 'b1' } as never)
    const id = await stageShareFiles([
      file('run.fit', 'application/vnd.ant.fit'),
      file('ride.gpx', 'application/gpx+xml')
    ])
    window.history.replaceState(null, '', `/fitness/files?share=${id}`)

    render(<FitnessImport />)

    await waitFor(() =>
      expect(screen.getByText('2 files chosen')).toBeInTheDocument()
    )
    expect(screen.getByText('run.fit')).toBeInTheDocument()
    expect(screen.getByText('ride.gpx')).toBeInTheDocument()
    expect(startFitnessImport).not.toHaveBeenCalled()
    expect(window.location.search).toBe(`?share=${id}`)
    expect(await peekStagedShare(id!)).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Import 2' }))

    await waitFor(() => expect(startFitnessImport).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(window.location.search).toBe(''))
    expect(await peekStagedShare(id!)).toBeNull()
  })

  it('skips oversize workouts and files without a fitness extension', async () => {
    const id = await stageShareFiles([
      file('run.fit', 'application/vnd.ant.fit'),
      file('huge.gpx', 'application/gpx+xml', [1, 2, 3, 4, 5]),
      file('notes.xml', 'text/xml')
    ])
    window.history.replaceState(null, '', `/fitness/files?share=${id}`)

    render(<FitnessImport />)

    await waitFor(() =>
      expect(
        screen.getByText('Some shared files were skipped')
      ).toBeInTheDocument()
    )
    expect(screen.getByText(/1 workout is over the/)).toBeInTheDocument()
    expect(
      screen.getByText(/1 file is not a .fit, .gpx or .tcx file/)
    ).toBeInTheDocument()
    expect(screen.getByText('run.fit')).toBeInTheDocument()
    expect(screen.queryByText('huge.gpx')).not.toBeInTheDocument()
    expect(screen.queryByText('notes.xml')).not.toBeInTheDocument()
  })

  it('notes the photos a batch share could not import', async () => {
    const id = await stageShareFiles([
      file('run.fit', 'application/vnd.ant.fit'),
      file('ride.gpx', 'application/gpx+xml'),
      file('photo.jpg', 'image/jpeg')
    ])
    window.history.replaceState(null, '', `/fitness/files?share=${id}`)

    render(<FitnessImport />)

    await waitFor(() =>
      expect(screen.getByText("Photos weren't imported")).toBeInTheDocument()
    )
    expect(screen.getByText(/1 shared photo was left out/)).toBeInTheDocument()
    expect(screen.getByText('2 files chosen')).toBeInTheDocument()
  })

  // 21 workouts: the worker staged 20 and counted one in `skipped`.
  it('names the files the worker could not stage', async () => {
    const id = await stageShareFiles(
      [
        file('run.fit', 'application/vnd.ant.fit'),
        file('ride.gpx', 'application/gpx+xml')
      ],
      { skipped: 1 }
    )
    window.history.replaceState(null, '', `/fitness/files?share=${id}`)

    render(<FitnessImport />)

    expect(
      await screen.findByText(
        /1 file was past the share limit of 20 files and 250 MB/
      )
    ).toBeInTheDocument()
    expect(screen.getByText('2 files chosen')).toBeInTheDocument()
  })

  it("preselects nothing from a failed sign-out's shares", async () => {
    const id = await stageShareFiles([
      file('run.fit', 'application/vnd.ant.fit'),
      file('ride.gpx', 'application/gpx+xml')
    ])
    await markSharePurgePending(Date.now())
    window.history.replaceState(null, '', `/fitness/files?share=${id}`)

    render(<FitnessImport />)

    await waitFor(() => expect(window.location.search).toBe(''))
    expect(screen.getByText('No files chosen')).toBeInTheDocument()
    expect(await peekStagedShare(id!)).toBeNull()
    expect(await readSharePurgePending()).toBe('none')
  })

  // A stale tab: the workouts were preselected before a sign-out elsewhere
  // failed its clear. Import must not upload the previous account's files.
  it('uploads nothing when a purge is marked after the files were preselected', async () => {
    const id = await stageShareFiles([
      file('run.fit', 'application/vnd.ant.fit'),
      file('ride.gpx', 'application/gpx+xml')
    ])
    window.history.replaceState(null, '', `/fitness/files?share=${id}`)
    render(<FitnessImport />)
    await waitFor(() =>
      expect(screen.getByText('2 files chosen')).toBeInTheDocument()
    )

    await markSharePurgePending(Date.now() + 1)
    fireEvent.click(screen.getByRole('button', { name: 'Import 2' }))

    expect(
      await screen.findByText(/This share has expired/)
    ).toBeInTheDocument()
    expect(startFitnessImport).not.toHaveBeenCalled()
    expect(screen.getByText('No files chosen')).toBeInTheDocument()
  })

  // As on /app: a purge that cannot run reads nothing and deletes nothing.
  it('leaves the record alone when the purge marker cannot be read', async () => {
    const id = await stageShareFiles([
      file('run.fit', 'application/vnd.ant.fit'),
      file('ride.gpx', 'application/gpx+xml')
    ])
    window.history.replaceState(null, '', `/fitness/files?share=${id}`)
    vi.stubGlobal('caches', {
      open: async () => ({
        keys: async () => {
          throw new Error('keys rejected')
        }
      })
    })

    render(<FitnessImport />)

    await waitFor(() => expect(window.location.search).toBe(''))
    expect(screen.getByText('No files chosen')).toBeInTheDocument()
    vi.stubGlobal('caches', undefined)
    expect(await peekStagedShare(id!)).not.toBeNull()
  })

  it('does nothing without a share parameter', async () => {
    render(<FitnessImport />)

    expect(screen.getByText('No files chosen')).toBeInTheDocument()
    expect(
      screen.queryByText("Photos weren't imported")
    ).not.toBeInTheDocument()
  })
})

describe('FitnessImport "Add to a matching post"', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.mocked(startFitnessImport).mockReset()
    vi.mocked(getFitnessImportBatch).mockReset()
    localStorage.clear()
    window.history.replaceState(null, '', '/fitness/files')
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const chooseWorkout = (container: HTMLElement) => {
    const input =
      container.querySelector<HTMLInputElement>('input[type="file"]')!
    fireEvent.change(input, {
      target: { files: [file('ride.fit', 'application/vnd.ant.fit')] }
    })
  }

  it('is unchecked by default, so no file joins an existing post', async () => {
    vi.mocked(startFitnessImport).mockResolvedValue({ batchId: 'b1' } as never)
    vi.mocked(getFitnessImportBatch).mockResolvedValue({
      batchId: 'b1',
      status: 'pending',
      summary: { total: 1, pending: 1, completed: 0, failed: 0 },
      files: []
    } as never)
    const { container } = render(<FitnessImport />)

    const checkbox = screen.getByRole('checkbox', {
      name: 'Add to a matching post'
    })
    expect(checkbox).not.toBeChecked()
    expect(checkbox).toHaveAccessibleDescription(
      expect.stringContaining('Matches when the recordings overlap by 80%')
    )

    chooseWorkout(container)
    fireEvent.click(screen.getByRole('button', { name: 'Import 1' }))

    await waitFor(() =>
      expect(startFitnessImport).toHaveBeenCalledWith(
        [expect.any(File)],
        expect.any(String),
        { matchExistingPosts: false }
      )
    )
  })

  it('sends the option when checked and names the files that joined a post', async () => {
    vi.mocked(startFitnessImport).mockResolvedValue({ batchId: 'b2' } as never)
    vi.mocked(getFitnessImportBatch).mockResolvedValue({
      batchId: 'b2',
      status: 'completed',
      summary: { total: 1, pending: 0, completed: 1, failed: 0 },
      files: [
        {
          id: 'f1',
          fileName: 'ride.fit',
          fileType: 'fit',
          importStatus: 'completed',
          processingStatus: 'completed',
          isPrimary: false,
          statusId: 'https://llun.test/users/llun/statuses/1',
          joinedExistingPost: true
        }
      ]
    } as never)
    const { container } = render(<FitnessImport />)

    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Add to a matching post' })
    )
    chooseWorkout(container)
    fireEvent.click(screen.getByRole('button', { name: 'Import 1' }))

    await waitFor(() =>
      expect(startFitnessImport).toHaveBeenCalledWith(
        [expect.any(File)],
        expect.any(String),
        { matchExistingPosts: true }
      )
    )
    expect(
      await screen.findByText('Added to an existing post')
    ).toBeInTheDocument()
  })

  it('labels no joined post for a batch started without the option', async () => {
    vi.mocked(startFitnessImport).mockResolvedValue({ batchId: 'b4' } as never)
    vi.mocked(getFitnessImportBatch).mockResolvedValue({
      batchId: 'b4',
      status: 'completed',
      summary: { total: 1, pending: 0, completed: 1, failed: 0, retriable: 0 },
      files: [
        {
          id: 'f1',
          fileName: 'ride.fit',
          fileType: 'fit',
          importStatus: 'completed',
          processingStatus: 'completed',
          isPrimary: false,
          statusId: 'https://llun.test/users/llun/statuses/1',
          joinedExistingPost: true
        }
      ]
    } as never)
    const { container } = render(<FitnessImport />)

    chooseWorkout(container)
    fireEvent.click(screen.getByRole('button', { name: 'Import 1' }))

    expect(
      await screen.findByText('The file was imported.')
    ).toBeInTheDocument()
    expect(
      screen.queryByText('Added to an existing post')
    ).not.toBeInTheDocument()
  })

  it('reports a mixed result in words, with each failure and its reason', async () => {
    vi.mocked(startFitnessImport).mockResolvedValue({ batchId: 'b6' } as never)
    vi.mocked(getFitnessImportBatch).mockResolvedValue({
      batchId: 'b6',
      status: 'partially_failed',
      summary: { total: 2, pending: 0, completed: 1, failed: 1, retriable: 1 },
      files: [
        {
          id: 'f1',
          fileName: 'ride.fit',
          fileType: 'fit',
          importStatus: 'completed',
          processingStatus: 'completed',
          isPrimary: true,
          statusId: null
        },
        {
          id: 'f2',
          fileName: 'broken.gpx',
          fileType: 'gpx',
          importStatus: 'failed',
          importError: 'Invalid GPX data',
          processingStatus: 'pending',
          isPrimary: false,
          statusId: null
        }
      ]
    } as never)
    const { container } = render(<FitnessImport />)

    chooseWorkout(container)
    fireEvent.click(screen.getByRole('button', { name: 'Import 1' }))

    const alert = await screen.findByText('1 of 2 files imported.')
    expect(alert.closest('[data-slot="alert"]')).toHaveAttribute(
      'data-tone',
      'warning'
    )
    expect(screen.getByText('1 file failed.')).toBeInTheDocument()
    // No raw batch id or status enum.
    expect(screen.queryByText(/b6/)).not.toBeInTheDocument()
    expect(screen.queryByText(/partially_failed/)).not.toBeInTheDocument()
    const list = screen.getByRole('list', { name: 'Imported files' })
    const failedRow = within(list).getByText('broken.gpx').closest('li')!
    expect(failedRow).toHaveTextContent('Failed')
    expect(failedRow).toHaveTextContent('Why it failed: Invalid GPX data')
    expect(within(list).getByText('ride.fit').closest('li')).toHaveTextContent(
      'Imported'
    )
  })

  it('offers no retry when the only failure is a refused duplicate', async () => {
    vi.mocked(startFitnessImport).mockResolvedValue({ batchId: 'b5' } as never)
    vi.mocked(getFitnessImportBatch).mockResolvedValue({
      batchId: 'b5',
      status: 'failed',
      summary: { total: 1, pending: 0, completed: 0, failed: 1, retriable: 0 },
      files: [
        {
          id: 'f1',
          fileName: 'ride.fit',
          fileType: 'fit',
          importStatus: 'failed',
          importError: 'This recording is already on this activity.',
          processingStatus: 'pending',
          isPrimary: false,
          statusId: null
        }
      ]
    } as never)
    const { container } = render(<FitnessImport />)

    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Add to a matching post' })
    )
    chooseWorkout(container)
    fireEvent.click(screen.getByRole('button', { name: 'Import 1' }))

    expect(
      await screen.findByText('This recording is already on this activity.')
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /^Retry/ })
    ).not.toBeInTheDocument()
  })

  it('retries a batch the way it was started, even after the box changes', async () => {
    vi.mocked(startFitnessImport).mockResolvedValue({ batchId: 'b3' } as never)
    vi.mocked(retryFitnessImportBatch).mockResolvedValue({
      batchId: 'b3',
      retried: 1
    } as never)
    vi.mocked(getFitnessImportBatch).mockResolvedValue({
      batchId: 'b3',
      status: 'failed',
      summary: { total: 1, pending: 0, completed: 0, failed: 1 },
      files: [
        {
          id: 'f1',
          fileName: 'ride.fit',
          fileType: 'fit',
          importStatus: 'failed',
          processingStatus: 'failed',
          importError: 'parse failed'
        }
      ]
    } as never)
    const { container } = render(<FitnessImport />)

    const checkbox = screen.getByRole('checkbox', {
      name: 'Add to a matching post'
    })
    fireEvent.click(checkbox)
    chooseWorkout(container)
    fireEvent.click(screen.getByRole('button', { name: 'Import 1' }))
    const retry = await screen.findByRole('button', {
      name: 'Retry the failed file'
    })
    fireEvent.click(checkbox)
    expect(checkbox).not.toBeChecked()

    fireEvent.click(retry)

    await waitFor(() =>
      expect(retryFitnessImportBatch).toHaveBeenCalledWith(
        'b3',
        expect.any(String),
        { matchExistingPosts: true }
      )
    )
  })
})
