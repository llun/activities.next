import { FitnessImportBatchFile } from '@/lib/client'

export type FitnessImportFileState = 'pending' | 'completed' | 'failed'

type FitnessImportFileStateInput = Pick<
  FitnessImportBatchFile,
  'importStatus' | 'processingStatus'
>

type FitnessImportFileErrorInput = Pick<
  FitnessImportBatchFile,
  'importStatus' | 'processingStatus' | 'importError'
>

export const getFitnessImportFileState = (
  file: FitnessImportFileStateInput
): FitnessImportFileState => {
  if (file.importStatus === 'failed' || file.processingStatus === 'failed') {
    return 'failed'
  }

  if (
    file.importStatus === 'pending' ||
    file.processingStatus === 'pending' ||
    file.processingStatus === 'processing'
  ) {
    return 'pending'
  }

  return 'completed'
}

export const getFitnessImportFileError = (
  file: FitnessImportFileErrorInput
): string | null => {
  const state = getFitnessImportFileState(file)

  if (state !== 'failed') {
    return null
  }

  return file.importError ?? 'Processing failed during import'
}

/** How a file's row names its state, in words and a badge tone. */
export const getFitnessImportFileLabel = (
  state: FitnessImportFileState
): { label: string; tone: 'success' | 'destructive' | 'info' } => {
  if (state === 'failed') return { label: 'Failed', tone: 'destructive' }
  if (state === 'completed') return { label: 'Imported', tone: 'success' }
  return { label: 'Importing', tone: 'info' }
}

const count = (value: number, singular: string, plural: string) =>
  `${value.toLocaleString('en')} ${value === 1 ? singular : plural}`

export interface FitnessImportSummaryCounts {
  total: number | null
  completed: number
  failed: number
}

export interface FitnessImportSummaryText {
  /** The headline: how it went, in words. */
  title: string
  /** The counts that are not in the title, or what to do next. */
  detail: string | null
  tone: 'success' | 'warning' | 'error' | 'info'
}

export interface FitnessImportSummaryOptions {
  /** Still running: counts so far. */
  running?: boolean
  /**
   * Ended early (the job failed, possibly before it counted anything): it
   * says it stopped, rather than "No … were found" or "3 of 10 imported."
   * as if it had finished.
   */
  stopped?: boolean
}

/**
 * An import's result as a sentence instead of raw counters ("3/10 •
 * Failed 1"): how many imported out of how many, how many failed, and how
 * many are still running. `noun` names what was imported ("file" or
 * "activity"), with its plural.
 */
export const describeFitnessImportSummary = (
  { total, completed, failed }: FitnessImportSummaryCounts,
  { running = false, stopped = false }: FitnessImportSummaryOptions,
  noun: { singular: string; plural: string } = {
    singular: 'file',
    plural: 'files'
  }
): FitnessImportSummaryText => {
  const of = (value: number) =>
    total !== null && total > 0
      ? `${value.toLocaleString('en')} of ${count(total, noun.singular, noun.plural)}`
      : count(value, noun.singular, noun.plural)
  const failedText =
    failed > 0 ? `${count(failed, noun.singular, noun.plural)} failed.` : null

  if (running) {
    const left = total !== null ? Math.max(0, total - completed - failed) : null
    return {
      title: `Importing: ${of(completed)} imported so far.`,
      detail:
        [
          failedText,
          left !== null && left > 0
            ? `${count(left, noun.singular, noun.plural)} still to go.`
            : null
        ]
          .filter(Boolean)
          .join(' ') || null,
      tone: 'info'
    }
  }
  if (stopped) {
    return {
      title:
        completed === 0
          ? `The import stopped before any ${noun.plural} were imported.`
          : `The import stopped after ${of(completed)} ${completed === 1 && (total === null || total === 0) ? 'was' : 'were'} imported.`,
      detail: failedText,
      tone: completed === 0 ? 'error' : 'warning'
    }
  }
  // A finished import that had nothing in it (an archive with no activity
  // rows) says so, rather than "All 0 … were imported."
  if (failed === 0 && completed === 0 && (total === null || total === 0)) {
    return {
      title: `No ${noun.plural} were found to import.`,
      detail: null,
      tone: 'info'
    }
  }
  if (failed === 0) {
    return {
      title:
        total !== null && completed === total
          ? total === 1
            ? `The ${noun.singular} was imported.`
            : `All ${count(total, noun.singular, noun.plural)} were imported.`
          : `${of(completed)} imported.`,
      detail: null,
      tone: 'success'
    }
  }
  if (completed === 0) {
    // An import that stopped early (2 failed of 100) must not read as if the
    // batch held only the ones that failed.
    if (total !== null && total > failed) {
      return {
        title: `None of the ${count(total, noun.singular, noun.plural)} were imported.`,
        detail: `${count(failed, noun.singular, noun.plural)} failed.`,
        tone: 'error'
      }
    }
    return {
      title:
        failed === 1
          ? `The ${noun.singular} couldn’t be imported.`
          : `None of the ${count(failed, noun.singular, noun.plural)} could be imported.`,
      detail: null,
      tone: 'error'
    }
  }
  return {
    title: `${of(completed)} imported.`,
    detail: failedText,
    tone: 'warning'
  }
}
