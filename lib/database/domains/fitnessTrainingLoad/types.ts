import type {
  DatedTrainingThresholds,
  TrainingLoadInputs,
  TrainingThresholds,
  TrainingThresholdsEntry
} from '@/lib/fitness/trainingLoad'

export interface ReplaceFitnessFileLoadParams {
  fitnessFileId: string
  actorId: string
  statusId: string
  activityType: string | null
  /** The activity's start time (epoch ms), else the file's upload time. */
  activityDate: number
  inputs: TrainingLoadInputs
}

/** One countable activity's load inputs, as the training chart reads them. */
export interface StoredFitnessFileLoad extends TrainingLoadInputs {
  fitnessFileId: string
  statusId: string
  activityType: string | null
  activityDate: number
}

export interface GetFitnessFileLoadsParams {
  actorId: string
  /** Only activities on or after this instant (epoch ms). */
  since?: number | null
  /** Only activities before this instant (epoch ms). */
  until?: number | null
}

export interface RecordFitnessThresholdsParams extends TrainingThresholds {
  actorId: string
  /** When the values start to apply (epoch ms). */
  effectiveFrom: number
  /**
   * The values this save replaces. Kept as the first entry, from the epoch,
   * when the actor has no history yet, so activities from before the first
   * dated save keep the thresholds they had.
   */
  previous?: TrainingThresholds | null
}

export interface SavePastFitnessThresholdsParams extends TrainingThresholds {
  actorId: string
  /** The entry to change; a new entry when left out. */
  id?: string
  /** When the values start to apply (epoch ms). */
  effectiveFrom: number
  /**
   * The zones settings now. With no history yet they are recorded first, from
   * `now`, so the entry in use stays the settings and the past value goes
   * before it.
   */
  current: Partial<TrainingThresholds> | null
  now: number
}

/**
 * `in_use`: the entry is the one in use now, which only the zones form
 * changes. `not_before_current`: a past value must start before it.
 * `date_taken`: another entry already starts then.
 */
export type PastFitnessThresholdsError =
  'not_found' | 'in_use' | 'not_before_current' | 'date_taken'

export type SavePastFitnessThresholdsResult =
  | { ok: true; entry: TrainingThresholdsEntry }
  | { ok: false; error: PastFitnessThresholdsError }

export type DeleteFitnessThresholdsResult =
  { ok: true } | { ok: false; error: 'not_found' | 'in_use' }

export interface FitnessTrainingLoadDatabase {
  /**
   * Rewrites one file's load inputs. A file with no power and no heart rate
   * keeps no row. Refuses a deleted file, like the best efforts.
   */
  replaceFitnessFileLoad(params: ReplaceFitnessFileLoadParams): Promise<void>
  /** Which of these files already have a load row (for the backfill). */
  getFitnessFileLoadIds(params: { fitnessFileIds: string[] }): Promise<string[]>
  /**
   * The actor's countable activities with load inputs, oldest first. Only
   * activities on a post that still exists and is the actor's own.
   */
  getFitnessFileLoads(
    params: GetFitnessFileLoadsParams
  ): Promise<StoredFitnessFileLoad[]>
  /** The actor's dated thresholds, oldest first. */
  getFitnessThresholdHistory(params: {
    actorId: string
  }): Promise<DatedTrainingThresholds[]>
  /**
   * Records the thresholds that apply from `effectiveFrom`, unless they equal
   * the entry already in effect then (or, with no history, the `previous`
   * values, or nothing at all). Returns whether a row was written.
   */
  recordFitnessThresholds(
    params: RecordFitnessThresholdsParams
  ): Promise<boolean>
  /** The actor's dated entries with their ids and sources, oldest first. */
  getFitnessThresholdHistoryEntries(params: {
    actorId: string
  }): Promise<TrainingThresholdsEntry[]>
  /**
   * Adds a past entry, or changes one that is not in use now, marking it as
   * set by hand. The entry in use now (the latest) is never changed here.
   */
  savePastFitnessThresholds(
    params: SavePastFitnessThresholdsParams
  ): Promise<SavePastFitnessThresholdsResult>
  /** Removes an entry that is not in use now. */
  deleteFitnessThresholds(params: {
    actorId: string
    id: string
  }): Promise<DeleteFitnessThresholdsResult>
}
