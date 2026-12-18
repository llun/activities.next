import type {
  DatedTrainingThresholds,
  TrainingLoadInputs,
  TrainingThresholds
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
}
