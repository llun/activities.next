import crypto from 'crypto'

import type {
  DeleteFitnessThresholdsResult,
  GetFitnessFileLoadsParams,
  RecordFitnessThresholdsParams,
  ReplaceFitnessFileLoadParams,
  SavePastFitnessThresholdsParams,
  SavePastFitnessThresholdsResult,
  StoredFitnessFileLoad
} from '@/lib/database/domains/fitnessTrainingLoad/types'
import { type Db, inTransaction } from '@/lib/database/kysely'
import { countableActivity } from '@/lib/database/kysely/countableActivity'
import { forShare, timestampValue } from '@/lib/database/kysely/dialect'
import { isUniqueConstraintError } from '@/lib/database/utils/isUniqueConstraintError'
import type {
  DatedTrainingThresholds,
  HeartRateHistogram,
  TrainingThresholds,
  TrainingThresholdsEntry
} from '@/lib/fitness/trainingLoad'

const toNumberOrNull = (value: unknown): number | null => {
  if (value === null || value === undefined) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * The stored histogram, or null for anything that is not a list of
 * `[bpm, seconds]` pairs of finite numbers.
 */
export const parseHeartRateHistogram = (
  value: unknown
): HeartRateHistogram | null => {
  if (typeof value !== 'string' || value.length === 0) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return null
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return null
  const pairs: HeartRateHistogram = []
  for (const entry of parsed) {
    if (
      !Array.isArray(entry) ||
      entry.length !== 2 ||
      !Number.isFinite(entry[0]) ||
      !Number.isFinite(entry[1])
    ) {
      return null
    }
    pairs.push([entry[0], entry[1]])
  }
  return pairs
}

export const replaceFitnessFileLoad = (
  db: Db,
  {
    fitnessFileId,
    actorId,
    statusId,
    activityType,
    activityDate,
    inputs
  }: ReplaceFitnessFileLoadParams
): Promise<void> =>
  inTransaction(db, async (trx) => {
    const parentFile = await forShare(
      trx,
      trx
        .selectFrom('fitness_files')
        .select('id')
        .where('id', '=', fitnessFileId)
        .where('deletedAt', 'is', null)
        // A file whose post was deleted mid-processing has left it: its load
        // would be an orphan the post's deletion already cleared.
        .where('statusId', '=', statusId)
        .limit(1)
    ).executeTakeFirst()
    if (!parentFile) {
      throw new Error(
        `Cannot store training load for a missing or deleted fitness file, or one no longer on its post: ${fitnessFileId}`
      )
    }

    if (inputs.normalizedPower === null && inputs.heartRateHistogram === null) {
      await trx
        .deleteFrom('fitness_file_loads')
        .where('fitnessFileId', '=', fitnessFileId)
        .execute()
      return
    }

    // An upsert, not delete-then-insert: the backfill does not take the
    // actor's import lock, so it can race a reprocess of the same file, and two
    // inserts after two empty deletes would collide on the primary key.
    const values = {
      actorId,
      statusId,
      activityType,
      activityDate: new Date(activityDate),
      powerSeconds: inputs.powerSeconds,
      normalizedPower: inputs.normalizedPower,
      heartRateSeconds: inputs.heartRateSeconds,
      heartRateHistogram: inputs.heartRateHistogram
        ? JSON.stringify(inputs.heartRateHistogram)
        : null
    }
    await trx
      .insertInto('fitness_file_loads')
      .values({ fitnessFileId, ...values, createdAt: new Date() })
      .onConflict((oc) => oc.column('fitnessFileId').doUpdateSet(values))
      .execute()
  })

export const getFitnessFileLoadIds = async (
  db: Db,
  { fitnessFileIds }: { fitnessFileIds: string[] }
): Promise<string[]> => {
  if (fitnessFileIds.length === 0) return []
  const rows = await db
    .selectFrom('fitness_file_loads')
    .select('fitnessFileId')
    .where('fitnessFileId', 'in', fitnessFileIds)
    .execute()
  return rows.map((row) => row.fitnessFileId)
}

/**
 * Countable activities only (primary, completed, not deleted: the rule every
 * fitness rollup uses), joined through the file's current `statusId` to a post
 * that exists and is the actor's own, as the Records page reads them.
 */
export const getFitnessFileLoads = async (
  db: Db,
  { actorId, since, until }: GetFitnessFileLoadsParams
): Promise<StoredFitnessFileLoad[]> => {
  const rows = await db
    .selectFrom('fitness_file_loads')
    .innerJoin(
      'fitness_files',
      'fitness_files.id',
      'fitness_file_loads.fitnessFileId'
    )
    .innerJoin('statuses', 'statuses.id', 'fitness_files.statusId')
    .select([
      'fitness_file_loads.fitnessFileId',
      'fitness_file_loads.activityType',
      'fitness_file_loads.activityDate',
      'fitness_file_loads.powerSeconds',
      'fitness_file_loads.normalizedPower',
      'fitness_file_loads.heartRateSeconds',
      'fitness_file_loads.heartRateHistogram',
      'fitness_files.statusId'
    ])
    .where('fitness_file_loads.actorId', '=', actorId)
    .$if(typeof since === 'number', (qb) =>
      qb.where(
        'fitness_file_loads.activityDate',
        '>=',
        timestampValue(since as number)
      )
    )
    .$if(typeof until === 'number', (qb) =>
      qb.where(
        'fitness_file_loads.activityDate',
        '<',
        timestampValue(until as number)
      )
    )
    .where('fitness_files.actorId', '=', actorId)
    .where('statuses.actorId', '=', actorId)
    .where((eb) => countableActivity(eb))
    .orderBy('fitness_file_loads.activityDate', 'asc')
    .orderBy('fitness_file_loads.fitnessFileId', 'asc')
    .execute()

  return rows.flatMap((row) =>
    row.statusId
      ? [
          {
            fitnessFileId: row.fitnessFileId,
            statusId: row.statusId,
            activityType: row.activityType ?? null,
            activityDate: Number(row.activityDate),
            powerSeconds: toNumberOrNull(row.powerSeconds),
            normalizedPower: toNumberOrNull(row.normalizedPower),
            heartRateSeconds: toNumberOrNull(row.heartRateSeconds),
            heartRateHistogram: parseHeartRateHistogram(row.heartRateHistogram)
          }
        ]
      : []
  )
}

export const getFitnessThresholdHistory = async (
  db: Db,
  { actorId }: { actorId: string }
): Promise<DatedTrainingThresholds[]> => {
  const rows = await db
    .selectFrom('fitness_threshold_history')
    .select([
      'effectiveFrom',
      'functionalThresholdPower',
      'maxHeartRate',
      'restingHeartRate'
    ])
    .where('actorId', '=', actorId)
    .orderBy('effectiveFrom', 'asc')
    .execute()
  return rows.map((row) => ({
    effectiveFrom: Number(row.effectiveFrom),
    functionalThresholdPower: toNumberOrNull(row.functionalThresholdPower),
    maxHeartRate: toNumberOrNull(row.maxHeartRate),
    restingHeartRate: toNumberOrNull(row.restingHeartRate)
  }))
}

const sameThresholds = (
  row: {
    functionalThresholdPower: unknown
    maxHeartRate: unknown
    restingHeartRate: unknown
  },
  values: TrainingThresholds
): boolean =>
  toNumberOrNull(row.functionalThresholdPower) ===
    values.functionalThresholdPower &&
  toNumberOrNull(row.maxHeartRate) === values.maxHeartRate &&
  toNumberOrNull(row.restingHeartRate) === values.restingHeartRate

const hasAnyThreshold = (values: TrainingThresholds): boolean =>
  values.functionalThresholdPower !== null ||
  values.maxHeartRate !== null ||
  values.restingHeartRate !== null

export const recordFitnessThresholds = (
  db: Db,
  {
    actorId,
    effectiveFrom,
    previous,
    ...thresholds
  }: RecordFitnessThresholdsParams
): Promise<boolean> =>
  inTransaction(db, async (trx) => {
    const insert = (from: Date, values: TrainingThresholds) => {
      const now = new Date()
      const row = { ...values, updatedAt: now }
      return trx
        .insertInto('fitness_threshold_history')
        .values({
          id: crypto.randomUUID(),
          actorId,
          effectiveFrom: from,
          ...row,
          createdAt: now
        })
        .onConflict((oc) =>
          oc.columns(['actorId', 'effectiveFrom']).doUpdateSet(row)
        )
        .execute()
    }

    const inEffect = await trx
      .selectFrom('fitness_threshold_history')
      .select(['functionalThresholdPower', 'maxHeartRate', 'restingHeartRate'])
      .where('actorId', '=', actorId)
      .where('effectiveFrom', '<=', timestampValue(effectiveFrom))
      .orderBy('effectiveFrom', 'desc')
      .limit(1)
      .executeTakeFirst()
    if (inEffect) {
      if (sameThresholds(inEffect, thresholds)) return false
      await insert(new Date(effectiveFrom), thresholds)
      return true
    }

    const anyEntry = await trx
      .selectFrom('fitness_threshold_history')
      .select('id')
      .where('actorId', '=', actorId)
      .limit(1)
      .executeTakeFirst()
    if (!anyEntry) {
      // The first entry. The values being replaced have applied for as long
      // as anyone knows, so they are kept from the epoch on: without them
      // every activity before today would take the new values. With no history
      // the current settings already apply everywhere, so nothing changes
      // and nothing is written when the save keeps them.
      if (previous && hasAnyThreshold(previous)) {
        if (sameThresholds(previous, thresholds)) return false
        await insert(new Date(0), previous)
      } else if (!hasAnyThreshold(thresholds)) {
        return false
      }
    }
    await insert(new Date(effectiveFrom), thresholds)
    return true
  })

/** Marks an entry the athlete added or edited in Zones → History. */
const MANUAL_SOURCE = 'manual'

const selectHistoryEntries = async (
  db: Db,
  actorId: string
): Promise<TrainingThresholdsEntry[]> => {
  const rows = await db
    .selectFrom('fitness_threshold_history')
    .select([
      'id',
      'effectiveFrom',
      'functionalThresholdPower',
      'maxHeartRate',
      'restingHeartRate',
      'source'
    ])
    .where('actorId', '=', actorId)
    .orderBy('effectiveFrom', 'asc')
    .execute()
  return rows.map((row) => ({
    id: row.id,
    effectiveFrom: Number(row.effectiveFrom),
    functionalThresholdPower: toNumberOrNull(row.functionalThresholdPower),
    maxHeartRate: toNumberOrNull(row.maxHeartRate),
    restingHeartRate: toNumberOrNull(row.restingHeartRate),
    source: row.source === MANUAL_SOURCE ? 'manual' : 'settings'
  }))
}

export const getFitnessThresholdHistoryEntries = (
  db: Db,
  { actorId }: { actorId: string }
): Promise<TrainingThresholdsEntry[]> => selectHistoryEntries(db, actorId)

export const savePastFitnessThresholds = async (
  db: Db,
  params: SavePastFitnessThresholdsParams
): Promise<SavePastFitnessThresholdsResult> => {
  try {
    return await savePastFitnessThresholdsOnce(db, params)
  } catch (error) {
    // Two saves for the same instant at once (a double submit) both pass the
    // check below; the unique index stops the second, which is the same
    // answer the check gives.
    if (isUniqueConstraintError(error)) {
      return { ok: false, error: 'date_taken' }
    }
    throw error
  }
}

const savePastFitnessThresholdsOnce = (
  db: Db,
  {
    actorId,
    id,
    effectiveFrom,
    current,
    now,
    functionalThresholdPower,
    maxHeartRate,
    restingHeartRate
  }: SavePastFitnessThresholdsParams
): Promise<SavePastFitnessThresholdsResult> =>
  inTransaction(db, async (trx) => {
    let entries = await selectHistoryEntries(trx, actorId)
    if (entries.length === 0) {
      if (id) return { ok: false, error: 'not_found' }
      // The settings will be the entry in use, from now: a value from now on
      // is refused before anything is written.
      if (effectiveFrom >= now) {
        return { ok: false, error: 'not_before_current' }
      }
      // No history yet: the settings apply everywhere. They are recorded from
      // now first, so they stay the entry in use and the past value goes
      // before them.
      const createdAt = new Date()
      await trx
        .insertInto('fitness_threshold_history')
        .values({
          id: crypto.randomUUID(),
          actorId,
          effectiveFrom: new Date(now),
          functionalThresholdPower: current?.functionalThresholdPower ?? null,
          maxHeartRate: current?.maxHeartRate ?? null,
          restingHeartRate: current?.restingHeartRate ?? null,
          createdAt,
          updatedAt: createdAt
        })
        .execute()
      entries = await selectHistoryEntries(trx, actorId)
    }

    const inUse = entries[entries.length - 1]
    if (id) {
      const existing = entries.find((entry) => entry.id === id)
      if (!existing) return { ok: false, error: 'not_found' }
      if (existing.id === inUse.id) return { ok: false, error: 'in_use' }
    }
    if (effectiveFrom >= inUse.effectiveFrom) {
      return { ok: false, error: 'not_before_current' }
    }
    if (
      entries.some(
        (entry) => entry.id !== id && entry.effectiveFrom === effectiveFrom
      )
    ) {
      return { ok: false, error: 'date_taken' }
    }

    const updatedAt = new Date()
    const values = {
      effectiveFrom: new Date(effectiveFrom),
      functionalThresholdPower,
      maxHeartRate,
      restingHeartRate,
      source: MANUAL_SOURCE,
      updatedAt
    }
    const entryId = id ?? crypto.randomUUID()
    if (id) {
      await trx
        .updateTable('fitness_threshold_history')
        .set(values)
        .where('id', '=', id)
        .where('actorId', '=', actorId)
        .execute()
    } else {
      await trx
        .insertInto('fitness_threshold_history')
        .values({ id: entryId, actorId, ...values, createdAt: updatedAt })
        .execute()
    }
    return {
      ok: true,
      entry: {
        id: entryId,
        effectiveFrom,
        functionalThresholdPower,
        maxHeartRate,
        restingHeartRate,
        source: 'manual'
      }
    }
  })

export const deleteFitnessThresholds = (
  db: Db,
  { actorId, id }: { actorId: string; id: string }
): Promise<DeleteFitnessThresholdsResult> =>
  inTransaction(db, async (trx) => {
    const entries = await selectHistoryEntries(trx, actorId)
    const index = entries.findIndex((entry) => entry.id === id)
    if (index === -1) return { ok: false, error: 'not_found' }
    if (index === entries.length - 1) return { ok: false, error: 'in_use' }
    await trx
      .deleteFrom('fitness_threshold_history')
      .where('id', '=', id)
      .where('actorId', '=', actorId)
      .execute()
    return { ok: true }
  })

export const fitnessTrainingLoadQueries = {
  replaceFitnessFileLoad,
  getFitnessFileLoadIds,
  getFitnessFileLoads,
  getFitnessThresholdHistory,
  recordFitnessThresholds,
  getFitnessThresholdHistoryEntries,
  savePastFitnessThresholds,
  deleteFitnessThresholds
}
