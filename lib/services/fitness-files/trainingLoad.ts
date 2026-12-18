import type { Database } from '@/lib/database/types'
import {
  estimateSampleSeconds,
  resolveRecordingSeconds
} from '@/lib/fitness/bestEfforts'
import {
  type TrainingLoadInputs,
  computeTrainingLoadInputs
} from '@/lib/fitness/trainingLoad'
import { toEffortTimeline } from '@/lib/services/fitness-files/bestEfforts'
import type { PreParsedRouteDataPayload } from '@/lib/services/fitness-files/fileRouteDataCache'

/**
 * One activity's load inputs, from the same cached payload and the same
 * recording-time estimate as its best efforts, so normalized power is timed as
 * the 20-minute best is.
 */
export const computeFitnessTrainingLoadInputs = ({
  payload,
  movingTimeSeconds
}: {
  payload: PreParsedRouteDataPayload
  movingTimeSeconds?: number | null
}): TrainingLoadInputs => {
  const power = payload.powerSeries ?? []
  const heartRate = payload.heartRateSeries ?? []
  if (power.length === 0 && heartRate.length === 0) {
    return computeTrainingLoadInputs({
      power: null,
      powerSampleSeconds: 1,
      heartRate: null,
      heartRateSampleSeconds: 1
    })
  }
  const timeline = toEffortTimeline(payload)
  const lastElapsed = timeline[timeline.length - 1]?.elapsedSeconds ?? 0
  const durationSeconds = Math.max(payload.totalDurationSeconds, lastElapsed)
  const recordingSeconds = resolveRecordingSeconds({
    timeline,
    durationSeconds,
    movingTimeSeconds
  })
  return computeTrainingLoadInputs({
    power,
    powerSampleSeconds: estimateSampleSeconds(power.length, recordingSeconds),
    heartRate,
    heartRateSampleSeconds: estimateSampleSeconds(
      heartRate.length,
      recordingSeconds
    )
  })
}

/**
 * Computes one file's load inputs and rewrites its stored row, so a reprocess
 * replaces the previous run's numbers.
 */
export const saveFitnessFileLoad = async (
  database: Pick<Database, 'replaceFitnessFileLoad'>,
  params: {
    fitnessFileId: string
    actorId: string
    statusId: string
    activityType: string | null | undefined
    activityDate: number
    movingTimeSeconds?: number | null
    payload: PreParsedRouteDataPayload
  }
): Promise<TrainingLoadInputs> => {
  const inputs = computeFitnessTrainingLoadInputs(params)
  await database.replaceFitnessFileLoad({
    fitnessFileId: params.fitnessFileId,
    actorId: params.actorId,
    statusId: params.statusId,
    activityType: params.activityType ?? null,
    activityDate: params.activityDate,
    inputs
  })
  return inputs
}
