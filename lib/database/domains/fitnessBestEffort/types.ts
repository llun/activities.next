/** Power for any activity, `distance` for runs, `ride` for rides. */
export type FitnessBestEffortKind = 'power' | 'distance' | 'ride'

/**
 * One best effort: `key` is seconds (power) or metres (`distance`, `ride`).
 */
export interface FitnessBestEffortValue {
  kind: FitnessBestEffortKind
  key: number
  /** Watts for power, elapsed seconds for a distance. */
  value: number
}

export interface StoredFitnessBestEffort extends FitnessBestEffortValue {
  fitnessFileId: string
}

/** The best stored effort for one (kind, key), with the activity it is from. */
export interface FitnessPersonalRecord extends StoredFitnessBestEffort {
  statusId: string
  activityDate: number
  activityType: string | null
  description: string | null
  fileName: string
}

export interface ReplaceFitnessBestEffortsParams {
  fitnessFileId: string
  actorId: string
  statusId: string
  activityType: string | null
  /** The activity's start time (epoch ms), else the file's upload time. */
  activityDate: number
  efforts: FitnessBestEffortValue[]
}

export interface GetFitnessBestEffortsParams {
  fitnessFileIds: string[]
}

export interface GetFitnessPersonalRecordsParams {
  actorId: string
  /** Only activities on or after this instant (epoch ms); all time when unset. */
  since?: number | null
  /** Only activities before this instant (epoch ms); no end when unset. */
  until?: number | null
}

/** The best watts the actor held for one duration over a range. */
export interface FitnessPowerCurveRow {
  seconds: number
  watts: number
}

/**
 * One countable activity's totals, for the records that read a whole
 * activity (the longest ride, the most climbing) rather than a best effort.
 */
export interface FitnessActivityTotals {
  fitnessFileId: string
  statusId: string
  activityType: string | null
  activityDate: number
  totalDistanceMeters: number | null
  elevationGainMeters: number | null
}

export interface GetFitnessActivityTotalsParams {
  actorId: string
}

export interface FitnessBestEffortDatabase {
  replaceFitnessBestEfforts(
    params: ReplaceFitnessBestEffortsParams
  ): Promise<void>
  getFitnessBestEfforts(
    params: GetFitnessBestEffortsParams
  ): Promise<StoredFitnessBestEffort[]>
  getFitnessPersonalRecords(
    params: GetFitnessPersonalRecordsParams
  ): Promise<FitnessPersonalRecord[]>
  getFitnessPowerCurve(
    params: GetFitnessPersonalRecordsParams
  ): Promise<FitnessPowerCurveRow[]>
  getFitnessActivityTotals(
    params: GetFitnessActivityTotalsParams
  ): Promise<FitnessActivityTotals[]>
}
