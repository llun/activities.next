import crypto from 'crypto'
import type { Updateable } from 'kysely'

import {
  toFitnessPlannedRoute,
  toFitnessPlannedRouteSummary
} from '@/lib/database/domains/fitnessPlannedRoute/rows'
import type {
  CreateFitnessPlannedRouteParams,
  UpdateFitnessPlannedRouteParams
} from '@/lib/database/domains/fitnessPlannedRoute/types'
import { type Db, inTransaction } from '@/lib/database/kysely'
import type { EpochMs, FitnessPlannedRoutes } from '@/lib/database/kysely/db'
import { acquirePostgresAdvisoryXactLock } from '@/lib/database/kysely/dialect'
import type {
  FitnessPlannedRoute,
  FitnessPlannedRouteSummary
} from '@/lib/types/database/fitnessPlannedRoute'

const createFitnessPlannedRoute = async (
  db: Db,
  params: CreateFitnessPlannedRouteParams
): Promise<FitnessPlannedRoute> => {
  const currentTime = params.currentTime ?? new Date()
  const values = {
    id: crypto.randomUUID(),
    actorId: params.actorId,
    name: params.name,
    description: params.description ?? null,
    sport: params.sport,
    distanceMeters: params.distanceMeters,
    elevationGainMeters: params.elevationGainMeters ?? null,
    elevationLossMeters: params.elevationLossMeters ?? null,
    previewPolyline: params.previewPolyline,
    route: JSON.stringify(params.route),
    shareToken: null,
    createdAt: currentTime,
    updatedAt: currentTime
  }

  await db.insertInto('fitness_planned_routes').values(values).execute()

  // The values as written, not re-read: the same answer the insert gives.
  const time = currentTime.getTime() as EpochMs
  return toFitnessPlannedRoute({ ...values, createdAt: time, updatedAt: time })
}

const getFitnessPlannedRoute = async (
  db: Db,
  { id, actorId }: { id: string; actorId: string }
): Promise<FitnessPlannedRoute | null> => {
  const row = await db
    .selectFrom('fitness_planned_routes')
    .selectAll()
    .where('id', '=', id)
    .where('actorId', '=', actorId)
    .executeTakeFirst()
  return row ? toFitnessPlannedRoute(row) : null
}

// Every route of the actor: the per-actor route limit is what bounds the list.
const getFitnessPlannedRoutesByActor = async (
  db: Db,
  { actorId }: { actorId: string }
): Promise<FitnessPlannedRouteSummary[]> => {
  const rows = await db
    .selectFrom('fitness_planned_routes')
    .select([
      'id',
      'actorId',
      'name',
      'description',
      'sport',
      'distanceMeters',
      'elevationGainMeters',
      'elevationLossMeters',
      'previewPolyline',
      'shareToken',
      'createdAt',
      'updatedAt'
    ])
    .where('actorId', '=', actorId)
    .orderBy('updatedAt', 'desc')
    .orderBy('id', 'desc')
    .execute()
  return rows.map(toFitnessPlannedRouteSummary)
}

const countFitnessPlannedRoutes = async (
  db: Db,
  { actorId }: { actorId: string }
): Promise<number> => {
  const row = await db
    .selectFrom('fitness_planned_routes')
    .select((eb) => eb.fn.countAll().as('count'))
    .where('actorId', '=', actorId)
    .executeTakeFirst()
  return Number(row?.count ?? 0)
}

const updateFitnessPlannedRoute = async (
  db: Db,
  params: UpdateFitnessPlannedRouteParams
): Promise<FitnessPlannedRoute | null> => {
  const updateData: Updateable<FitnessPlannedRoutes> = {
    updatedAt: params.currentTime ?? new Date()
  }
  if ('name' in params && params.name !== undefined) {
    updateData.name = params.name
  }
  if ('description' in params)
    updateData.description = params.description ?? null
  if ('sport' in params && params.sport !== undefined) {
    updateData.sport = params.sport
  }
  if ('distanceMeters' in params && params.distanceMeters !== undefined) {
    updateData.distanceMeters = params.distanceMeters
  }
  if ('elevationGainMeters' in params) {
    updateData.elevationGainMeters = params.elevationGainMeters ?? null
  }
  if ('elevationLossMeters' in params) {
    updateData.elevationLossMeters = params.elevationLossMeters ?? null
  }
  if ('previewPolyline' in params && params.previewPolyline !== undefined) {
    updateData.previewPolyline = params.previewPolyline
  }
  if ('route' in params && params.route !== undefined) {
    updateData.route = JSON.stringify(params.route)
  }

  const result = await db
    .updateTable('fitness_planned_routes')
    .set(updateData)
    .where('id', '=', params.id)
    .where('actorId', '=', params.actorId)
    .executeTakeFirst()
  if (Number(result.numUpdatedRows) === 0) return null

  return getFitnessPlannedRoute(db, { id: params.id, actorId: params.actorId })
}

const deleteFitnessPlannedRoute = async (
  db: Db,
  { id, actorId }: { id: string; actorId: string }
): Promise<boolean> => {
  const result = await db
    .deleteFrom('fitness_planned_routes')
    .where('id', '=', id)
    .where('actorId', '=', actorId)
    .executeTakeFirst()
  return Number(result.numDeletedRows) > 0
}

// Only where no token is held yet, so two concurrent share requests cannot each
// write one. A unique-constraint error is the caller's to handle. Neither share
// write touches `updatedAt`: sharing must not reorder the owner's list.
const setFitnessPlannedRouteShareToken = async (
  db: Db,
  {
    id,
    actorId,
    shareToken
  }: { id: string; actorId: string; shareToken: string }
): Promise<boolean> => {
  const result = await db
    .updateTable('fitness_planned_routes')
    .set({ shareToken })
    .where('id', '=', id)
    .where('actorId', '=', actorId)
    .where('shareToken', 'is', null)
    .executeTakeFirst()
  return Number(result.numUpdatedRows) > 0
}

const clearFitnessPlannedRouteShareToken = async (
  db: Db,
  { id, actorId }: { id: string; actorId: string }
): Promise<boolean> => {
  const result = await db
    .updateTable('fitness_planned_routes')
    .set({ shareToken: null })
    .where('id', '=', id)
    .where('actorId', '=', actorId)
    .executeTakeFirst()
  return Number(result.numUpdatedRows) > 0
}

const getFitnessPlannedRouteByShareToken = async (
  db: Db,
  { shareToken }: { shareToken: string }
): Promise<FitnessPlannedRoute | null> => {
  // The token comes straight from a public URL. No stored token holds a NUL,
  // and PostgreSQL would refuse one as a parameter instead of matching nothing.
  if (!shareToken || shareToken.includes('\u0000')) return null
  const row = await db
    .selectFrom('fitness_planned_routes')
    .selectAll()
    .where('shareToken', '=', shareToken)
    .executeTakeFirst()
  return row ? toFitnessPlannedRoute(row) : null
}

// Creates the route unless the actor already holds `maxRoutes`, and answers
// null then. The count and the insert run under one lock per actor (an
// advisory lock on PostgreSQL; SQLite runs one writer at a time), so creates
// in flight together cannot pass the limit and exactly as many as fit succeed.
const createFitnessPlannedRouteWithinLimit = (
  db: Db,
  {
    maxRoutes,
    ...params
  }: CreateFitnessPlannedRouteParams & { maxRoutes: number }
): Promise<FitnessPlannedRoute | null> =>
  inTransaction(db, async (trx) => {
    await acquirePostgresAdvisoryXactLock(
      trx,
      crypto
        .createHash('sha256')
        .update(`fitness-planned-routes:${params.actorId}`)
        .digest()
        .readBigInt64BE()
    )
    const count = await countFitnessPlannedRoutes(trx, {
      actorId: params.actorId
    })
    return count >= maxRoutes ? null : createFitnessPlannedRoute(trx, params)
  })

export const fitnessPlannedRouteQueries = {
  createFitnessPlannedRoute,
  createFitnessPlannedRouteWithinLimit,
  getFitnessPlannedRoute,
  getFitnessPlannedRoutesByActor,
  countFitnessPlannedRoutes,
  updateFitnessPlannedRoute,
  deleteFitnessPlannedRoute,
  setFitnessPlannedRouteShareToken,
  clearFitnessPlannedRouteShareToken,
  getFitnessPlannedRouteByShareToken
}
