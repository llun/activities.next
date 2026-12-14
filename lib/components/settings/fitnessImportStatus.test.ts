import {
  describeFitnessImportSummary,
  getFitnessImportFileError,
  getFitnessImportFileLabel,
  getFitnessImportFileState
} from './fitnessImportStatus'

describe('fitnessImportStatus', () => {
  describe('getFitnessImportFileState', () => {
    it('returns failed when processing status fails after import completed', () => {
      expect(
        getFitnessImportFileState({
          importStatus: 'completed',
          processingStatus: 'failed'
        })
      ).toBe('failed')
    })

    it('returns pending when processing is still running', () => {
      expect(
        getFitnessImportFileState({
          importStatus: 'completed',
          processingStatus: 'processing'
        })
      ).toBe('pending')
    })

    it('returns completed when both import and processing complete', () => {
      expect(
        getFitnessImportFileState({
          importStatus: 'completed',
          processingStatus: 'completed'
        })
      ).toBe('completed')
    })
  })

  describe('getFitnessImportFileError', () => {
    it('returns fallback error when failed by processing without importError', () => {
      expect(
        getFitnessImportFileError({
          importStatus: 'completed',
          processingStatus: 'failed',
          importError: null
        })
      ).toBe('Processing failed during import')
    })

    it('prefers importError when available', () => {
      expect(
        getFitnessImportFileError({
          importStatus: 'failed',
          processingStatus: 'pending',
          importError: 'Invalid GPX data'
        })
      ).toBe('Invalid GPX data')
    })

    it('returns null when file is not failed', () => {
      expect(
        getFitnessImportFileError({
          importStatus: 'completed',
          processingStatus: 'completed',
          importError: null
        })
      ).toBeNull()
    })
  })

  describe('getFitnessImportFileLabel', () => {
    it.each([
      ['completed', 'Imported', 'success'],
      ['failed', 'Failed', 'destructive'],
      ['pending', 'Importing', 'info']
    ] as const)('names %s as %s', (state, label, tone) => {
      expect(getFitnessImportFileLabel(state)).toEqual({ label, tone })
    })
  })

  describe('describeFitnessImportSummary', () => {
    it.each([
      {
        name: 'all imported',
        counts: { total: 5, completed: 5, failed: 0 },
        running: false,
        expected: {
          title: 'All 5 files were imported.',
          detail: null,
          tone: 'success'
        }
      },
      {
        name: 'one file imported',
        counts: { total: 1, completed: 1, failed: 0 },
        running: false,
        expected: {
          title: 'The file was imported.',
          detail: null,
          tone: 'success'
        }
      },
      {
        name: 'some failed',
        counts: { total: 5, completed: 3, failed: 2 },
        running: false,
        expected: {
          title: '3 of 5 files imported.',
          detail: '2 files failed.',
          tone: 'warning'
        }
      },
      {
        name: 'all failed',
        counts: { total: 2, completed: 0, failed: 2 },
        running: false,
        expected: {
          title: 'None of the 2 files could be imported.',
          detail: null,
          tone: 'error'
        }
      },
      {
        name: 'it stopped early with nothing imported',
        counts: { total: 100, completed: 0, failed: 2 },
        running: false,
        expected: {
          title: 'None of the 100 files were imported.',
          detail: '2 files failed.',
          tone: 'error'
        }
      },
      {
        name: 'still running',
        counts: { total: 10, completed: 3, failed: 1 },
        running: true,
        expected: {
          title: 'Importing: 3 of 10 files imported so far.',
          detail: '1 file failed. 6 files still to go.',
          tone: 'info'
        }
      },
      {
        name: 'there was nothing to import',
        counts: { total: 0, completed: 0, failed: 0 },
        running: false,
        expected: {
          title: 'No files were found to import.',
          detail: null,
          tone: 'info'
        }
      },
      {
        name: 'it failed before counting anything',
        counts: { total: null, completed: 0, failed: 0 },
        running: false,
        stopped: true,
        expected: {
          title: 'The import stopped before any files were imported.',
          detail: null,
          tone: 'error'
        }
      },
      {
        name: 'it failed part way',
        counts: { total: 10, completed: 3, failed: 1 },
        running: false,
        stopped: true,
        expected: {
          title: 'The import stopped after 3 of 10 files were imported.',
          detail: '1 file failed.',
          tone: 'warning'
        }
      },
      {
        name: 'running with no known total',
        counts: { total: null, completed: 2, failed: 0 },
        running: true,
        expected: {
          title: 'Importing: 2 files imported so far.',
          detail: null,
          tone: 'info'
        }
      }
    ])(
      'says it in words when $name',
      ({ counts, running, stopped, expected }) => {
        expect(
          describeFitnessImportSummary(counts, { running, stopped })
        ).toEqual(expected)
      }
    )

    it('names what was imported', () => {
      expect(
        describeFitnessImportSummary(
          { total: 10, completed: 9, failed: 1 },
          {},
          { singular: 'activity', plural: 'activities' }
        )
      ).toEqual({
        title: '9 of 10 activities imported.',
        detail: '1 activity failed.',
        tone: 'warning'
      })
    })
  })
})
