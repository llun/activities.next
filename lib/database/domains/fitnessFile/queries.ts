import type { ExpressionBuilder } from 'kysely'

import { fitnessFileOverviewQueries } from '@/lib/database/domains/fitnessFile/overview'
import {
  toFitnessFile,
  withLenientPaging
} from '@/lib/database/domains/fitnessFile/rows'
import type {
  CountFitnessFilesByActorParams,
  GetFitnessFileByStatusParams,
  GetFitnessFileParams,
  GetFitnessFilesByActorParams,
  GetFitnessFilesByBatchIdParams,
  GetFitnessFilesByIdsParams,
  GetFitnessFilesForAccountParams,
  GetFitnessStorageUsageForAccountParams,
  GetUnfinishedFitnessFilesParams,
  PaginatedFitnessFiles
} from '@/lib/database/domains/fitnessFile/types'
import { fitnessFileWrites } from '@/lib/database/domains/fitnessFile/writes'
import {
  foldSearchText,
  getSearchTokens
} from '@/lib/database/domains/search/rows'
import type { Db } from '@/lib/database/kysely'
import { getCounterValue } from '@/lib/database/kysely/counter'
import type { DB } from '@/lib/database/kysely/db'
import { inTextList, timestampValue } from '@/lib/database/kysely/dialect'
import { pastKeyset } from '@/lib/database/kysely/keyset'
import { CounterKey } from '@/lib/database/utils/counter'
import { DUPLICATE_RECORDING_IMPORT_ERROR } from '@/lib/jobs/fitnessImportOverlap'
import {
  formatActivityTypeLabel,
  getActivityPresentation
} from '@/lib/services/fitness-files/activityPresentation'
import type { FitnessFile } from '@/lib/types/database/fitnessFile'

// The fitness file reads. The writes are in ./writes.ts and the fitness
// overview's reads (summary, calendar, day details, time bounds and whether an
// actor has fitness data at all) in ./overview.ts.

export const getFitnessFile = async (
  db: Db,
  { id }: GetFitnessFileParams
): Promise<FitnessFile | null> => {
  const row = await db
    .selectFrom('fitness_files')
    .selectAll()
    .where('id', '=', id)
    .where('deletedAt', 'is', null)
    .limit(1)
    .executeTakeFirst()

  return row ? toFitnessFile(row) : null
}

export const getFitnessFilesByIds = async (
  db: Db,
  { fitnessFileIds }: GetFitnessFilesByIdsParams
): Promise<FitnessFile[]> => {
  if (fitnessFileIds.length === 0) {
    return []
  }

  const rows = await db
    .selectFrom('fitness_files')
    .selectAll()
    .where('id', 'in', fitnessFileIds)
    .where('deletedAt', 'is', null)
    .execute()

  const fileById = new Map(rows.map((row) => [row.id, toFitnessFile(row)]))

  // In the order asked for, missing and deleted files left out.
  return fitnessFileIds
    .map((fitnessFileId) => fileById.get(fitnessFileId))
    .filter((item): item is FitnessFile => Boolean(item))
}

// The actor's files matching the filters a page read and a count share.
const fitnessFilesByActor = (
  db: Db,
  {
    actorId,
    processingStatus,
    isPrimary,
    activityType,
    startDate,
    endDate
  }: CountFitnessFilesByActorParams
) =>
  db
    .selectFrom('fitness_files')
    .where('actorId', '=', actorId)
    .where('deletedAt', 'is', null)
    .$if(Boolean(processingStatus), (qb) =>
      qb.where('processingStatus', '=', processingStatus!)
    )
    .$if(isPrimary !== undefined, (qb) =>
      qb.where('isPrimary', '=', isPrimary!)
    )
    .$if(activityType !== undefined, (qb) =>
      activityType === null
        ? qb.where('activityType', 'is', null)
        : qb.where('activityType', '=', activityType!)
    )
    .$if(Boolean(startDate), (qb) =>
      qb.where('activityStartTime', '>=', timestampValue(startDate!))
    )
    .$if(Boolean(endDate), (qb) =>
      qb.where('activityStartTime', '<=', timestampValue(endDate!))
    )

// The ids of the actor's activities that hold every word of `query`, each in
// the activity type (as stored and as the post captions it), the description
// or the gear's name, folded as post search folds. `undefined` when the query
// has no word, `null` when nothing matches. Matched in JavaScript over the
// actor's own activities so it folds the same on SQLite and PostgreSQL.
// shortcut: reads every activity row of the actor per search; fine for the
// thousands an athlete records, move to an index if that grows far past it.
const fitnessQueryMatchIds = async (
  db: Db,
  actorId: string,
  query: string
): Promise<string[] | null | undefined> => {
  const words = getSearchTokens(query)
  if (words.length === 0) return undefined
  const rows = await db
    .selectFrom('fitness_files')
    .leftJoin('fitness_gears', (join) =>
      join
        .onRef('fitness_gears.id', '=', 'fitness_files.gearId')
        .onRef('fitness_gears.actorId', '=', 'fitness_files.actorId')
        .on('fitness_gears.deletedAt', 'is', null)
    )
    .select([
      'fitness_files.id',
      'fitness_files.activityType',
      'fitness_files.description',
      'fitness_gears.name as gearName'
    ])
    .where('fitness_files.actorId', '=', actorId)
    .where('fitness_files.deletedAt', 'is', null)
    .execute()
  const ids = rows
    .filter((row) => {
      const text = foldSearchText(
        [
          row.activityType,
          row.activityType ? formatActivityTypeLabel(row.activityType) : null,
          row.activityType
            ? getActivityPresentation(row.activityType).label
            : null,
          row.description,
          row.gearName
        ]
          .filter((value): value is string => Boolean(value))
          .join(' ')
      )
      return words.every((word) => text.includes(word))
    })
    .map((row) => row.id)
  return ids.length > 0 ? ids : null
}

export const getFitnessFilesByActor = async (
  db: Db,
  params: GetFitnessFilesByActorParams
): Promise<FitnessFile[]> => {
  const {
    limit = 25,
    offset = 0,
    orderDirection = 'desc',
    afterCursor
  } = params

  const matchIds = params.query
    ? await fitnessQueryMatchIds(db, params.actorId, params.query)
    : undefined
  if (matchIds === null) return []

  const query = fitnessFilesByActor(db, params)
    .$if(matchIds !== undefined, (qb) =>
      qb.where(inTextList(db, 'fitness_files.id', matchIds!))
    )
    .selectAll()
    // Strictly after (createdAt, id) in the sort's own order. Only a forward
    // scan resumes from a cursor.
    .$if(Boolean(afterCursor) && orderDirection === 'asc', (qb) =>
      qb.where((eb) =>
        pastKeyset(
          eb,
          { createdAt: afterCursor!.createdAt, tieBreaker: afterCursor!.id },
          '>',
          'id'
        )
      )
    )
    .orderBy('createdAt', orderDirection)
    .orderBy('id', orderDirection)

  const rows = await withLenientPaging(db, query, { limit, offset }).execute()
  return rows.map(toFitnessFile)
}

export const countFitnessFilesByActor = async (
  db: Db,
  params: CountFitnessFilesByActorParams
): Promise<number> => {
  const matchIds = params.query
    ? await fitnessQueryMatchIds(db, params.actorId, params.query)
    : undefined
  if (matchIds === null) return 0
  const row = await fitnessFilesByActor(db, params)
    .$if(matchIds !== undefined, (qb) =>
      qb.where(inTextList(db, 'fitness_files.id', matchIds!))
    )
    .select((eb) => eb.fn.countAll().as('count'))
    .executeTakeFirst()

  // An aggregate has no declared type on SQLite, so it is converted here.
  return Number(row?.count ?? 0)
}

export const getRetriableFitnessImportBatchIds = async (
  db: Db,
  { actorId, stuckBefore }: { actorId: string; stuckBefore: Date }
): Promise<string[]> => {
  const stuckBeforeTime = timestampValue(stuckBefore)
  const rows = await db
    .selectFrom('fitness_files')
    .select('importBatchId')
    .distinct()
    .where('actorId', '=', actorId)
    .where('deletedAt', 'is', null)
    .where('importBatchId', 'is not', null)
    // A recording refused as one its post already has is never retried (see
    // isRetriableFitnessFile), so it alone does not offer "Retry all failed".
    .where((eb) =>
      eb.or([
        eb('importStatus', 'is', null),
        eb('importStatus', '!=', 'failed'),
        eb('importError', 'is', null),
        eb('importError', '!=', DUPLICATE_RECORDING_IMPORT_ERROR)
      ])
    )
    .where((eb) =>
      eb.or([
        eb('importStatus', '=', 'failed'),
        // Processing that failed or stopped, while a post owns the file or
        // its import still runs: a deleted post (statusId cleared) is never
        // made again by a rerun (see isRetriableFitnessFile).
        eb.and([
          eb.or([
            eb('statusId', 'is not', null),
            eb('importStatus', '=', 'pending')
          ]),
          eb.or([
            eb('processingStatus', '=', 'failed'),
            // Still running, or queued but never started, long after its
            // worker died or its job was lost (see isFitnessProcessingStuck).
            eb.and([
              eb('processingStatus', 'in', ['processing', 'pending']),
              eb('updatedAt', '<=', stuckBeforeTime)
            ])
          ])
        ]),
        // A SIGABRT/OOM crashes the importer before its catch can write
        // 'failed', stranding the file at importStatus='pending' with no
        // statusId (see isFitnessImportStuck). Those orphans are retriable too.
        eb.and([
          eb('importStatus', '=', 'pending'),
          eb('statusId', 'is', null),
          eb('updatedAt', '<=', stuckBeforeTime)
        ])
      ])
    )
    .execute()

  return rows
    .map((row) => row.importBatchId)
    .filter((batchId): batchId is string => Boolean(batchId))
}

// Unfinished: an import still running or failed, or processing pending,
// running or failed for a post. A file with no post outside an import (never
// posted, or its post deleted) has nothing to process it: it stays in the
// dated list, and a Retry would only bring a deleted post back.
// `getUnfinishedFileState` (lib/services/fitness-files/unfinishedState.ts)
// names which state each row is in.
const isUnfinished = (eb: ExpressionBuilder<DB, 'fitness_files' | 'actors'>) =>
  eb.or([
    eb('fitness_files.importStatus', 'in', ['pending', 'failed']),
    eb.and([
      eb('fitness_files.statusId', 'is not', null),
      eb('fitness_files.processingStatus', 'in', [
        'pending',
        'processing',
        'failed'
      ])
    ])
  ])

// The complement of `isUnfinished`, with every NULL spelled out: `NOT (x IN
// …)` is NULL, not true, for a NULL column, on SQLite and PostgreSQL alike.
const isFinished = (eb: ExpressionBuilder<DB, 'fitness_files' | 'actors'>) =>
  eb.and([
    eb.or([
      eb('fitness_files.importStatus', 'is', null),
      eb('fitness_files.importStatus', 'not in', ['pending', 'failed'])
    ]),
    eb.or([
      eb('fitness_files.statusId', 'is', null),
      eb('fitness_files.processingStatus', 'is', null),
      eb('fitness_files.processingStatus', 'not in', [
        'pending',
        'processing',
        'failed'
      ])
    ])
  ])

// What the overview can count: not a Strava archive's ZIP (its activities
// are rows of their own) and not a recording refused as one its post already
// has (never retried, so those would pile up and crowd out real failures).
const isCountable = (eb: ExpressionBuilder<DB, 'fitness_files' | 'actors'>) =>
  eb.and([
    eb('fitness_files.fileType', '!=', 'zip'),
    eb.or([
      eb('fitness_files.importStatus', 'is', null),
      eb('fitness_files.importStatus', '!=', 'failed'),
      eb('fitness_files.importError', 'is', null),
      eb('fitness_files.importError', '!=', DUPLICATE_RECORDING_IMPORT_ERROR)
    ])
  ])

export const getFitnessFilesWithStatusForAccount = async (
  db: Db,
  {
    accountId,
    limit = 100,
    page = 1,
    maxCreatedAt,
    finishedOnly = false
  }: GetFitnessFilesForAccountParams
): Promise<PaginatedFitnessFiles> => {
  const base = db
    .selectFrom('fitness_files')
    .innerJoin('actors', 'fitness_files.actorId', 'actors.id')
    .where('actors.accountId', '=', accountId)
    .where('fitness_files.deletedAt', 'is', null)
    .$if(finishedOnly, (qb) => qb.where(isFinished))
  const query = base
    .selectAll('fitness_files')
    .$if(Boolean(maxCreatedAt), (qb) =>
      qb.where('fitness_files.createdAt', '<', timestampValue(maxCreatedAt!))
    )
    .orderBy('fitness_files.createdAt', 'desc')

  // Every file: the account's counter, not a count of the rows. The finished
  // ones are counted, since the counter cannot tell them apart.
  const readTotal = async () =>
    finishedOnly
      ? Number(
          (
            await base
              .select((eb) => eb.fn.countAll<number | string>().as('count'))
              .executeTakeFirst()
          )?.count ?? 0
        )
      : getCounterValue(db, CounterKey.totalFitness(accountId))

  const [total, rows] = await Promise.all([
    readTotal(),
    withLenientPaging(db, query, {
      limit,
      offset: (page - 1) * limit
    }).execute()
  ])

  return {
    items: rows.map(toFitnessFile),
    total
  }
}

export const getUnfinishedFitnessFiles = async (
  db: Db,
  {
    accountId,
    actorId,
    primaryOnly = false,
    countableOnly = false,
    limit = 100
  }: GetUnfinishedFitnessFilesParams
): Promise<PaginatedFitnessFiles> => {
  // An empty owner (a session missing its account) must not mean "everyone".
  if (!accountId && !actorId) return { items: [], total: 0 }
  const base = db
    .selectFrom('fitness_files')
    .innerJoin('actors', 'fitness_files.actorId', 'actors.id')
    .where('fitness_files.deletedAt', 'is', null)
    .$if(Boolean(accountId), (qb) =>
      qb.where('actors.accountId', '=', accountId!)
    )
    .$if(Boolean(actorId), (qb) =>
      qb.where('fitness_files.actorId', '=', actorId!)
    )
    .$if(primaryOnly, (qb) => qb.where('fitness_files.isPrimary', '=', true))
    .$if(countableOnly, (qb) => qb.where(isCountable))
    .where(isUnfinished)

  const [countRow, rows] = await Promise.all([
    base
      .select((eb) => eb.fn.countAll<number | string>().as('count'))
      .executeTakeFirst(),
    base
      .selectAll('fitness_files')
      .orderBy('fitness_files.createdAt', 'desc')
      // Ties at one millisecond keep one order, so the newest-N cut is stable.
      .orderBy('fitness_files.id', 'desc')
      .limit(limit)
      .execute()
  ])

  return {
    items: rows.map(toFitnessFile),
    total: Number(countRow?.count ?? 0)
  }
}

// A status's files, the primary first, then by start time and upload time.
const fitnessFilesOfStatus = (db: Db, statusId: string) =>
  db
    .selectFrom('fitness_files')
    .selectAll()
    .where('statusId', '=', statusId)
    .where('deletedAt', 'is', null)
    .orderBy('isPrimary', 'desc')
    .orderBy('activityStartTime', 'asc')
    .orderBy('createdAt', 'asc')

export const getFitnessFileByStatus = async (
  db: Db,
  { statusId }: GetFitnessFileByStatusParams
): Promise<FitnessFile | null> => {
  const row = await fitnessFilesOfStatus(db, statusId)
    .limit(1)
    .executeTakeFirst()

  return row ? toFitnessFile(row) : null
}

export const getFitnessFilesByStatus = async (
  db: Db,
  { statusId }: GetFitnessFileByStatusParams
): Promise<FitnessFile[]> => {
  const rows = await fitnessFilesOfStatus(db, statusId).execute()
  return rows.map(toFitnessFile)
}

// The file the post was made with: the earliest saved, deleted ones included,
// since removing a recording later does not change which run made the post.
export const getFirstFitnessFileOfStatus = async (
  db: Db,
  { statusId }: GetFitnessFileByStatusParams
): Promise<FitnessFile | null> => {
  const row = await db
    .selectFrom('fitness_files')
    .selectAll()
    .where('statusId', '=', statusId)
    .orderBy('createdAt', 'asc')
    .orderBy('id', 'asc')
    .limit(1)
    .executeTakeFirst()
  return row ? toFitnessFile(row) : null
}

export const getFitnessFilesByBatchId = async (
  db: Db,
  { batchId }: GetFitnessFilesByBatchIdParams
): Promise<FitnessFile[]> => {
  const rows = await db
    .selectFrom('fitness_files')
    .selectAll()
    .where('importBatchId', '=', batchId)
    .where('deletedAt', 'is', null)
    .orderBy('createdAt', 'asc')
    .execute()

  return rows.map(toFitnessFile)
}

export const getFitnessStorageUsageForAccount = (
  db: Db,
  { accountId }: GetFitnessStorageUsageForAccountParams
): Promise<number> => getCounterValue(db, CounterKey.fitnessUsage(accountId))

// The facade getSQLDatabase binds with bindDb(): the reads here, the overview
// reads in ./overview.ts and the writes in ./writes.ts.
export const fitnessFileQueries = {
  getFitnessFile,
  getFitnessFilesByIds,
  getFitnessFilesByActor,
  countFitnessFilesByActor,
  getRetriableFitnessImportBatchIds,
  getFitnessFilesWithStatusForAccount,
  getUnfinishedFitnessFiles,
  getFitnessFileByStatus,
  getFitnessFilesByBatchId,
  getFitnessFilesByStatus,
  getFirstFitnessFileOfStatus,
  getFitnessStorageUsageForAccount,
  ...fitnessFileWrites,
  ...fitnessFileOverviewQueries
}
