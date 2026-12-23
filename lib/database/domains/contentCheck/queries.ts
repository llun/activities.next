import { type Selectable, sql } from 'kysely'
import { randomUUID } from 'node:crypto'

import {
  type AppealHeldPostParams,
  type CreateHeldPostParams,
  type DeleteHeldPostParams,
  type GetHeldPostByIdempotencyKeyParams,
  type GetHeldPostParams,
  type GetHeldPostsParams,
  type GetMediaChecksParams,
  type HeldPost,
  type HeldPostState,
  type MediaCheck,
  PostDraft,
  type SaveMediaCheckParams,
  type UpdateHeldPostParams
} from '@/lib/database/domains/contentCheck/types'
import { toMediaRowId } from '@/lib/database/domains/media/rows'
import type { Db } from '@/lib/database/kysely'
import type { HeldPosts, MediaChecks } from '@/lib/database/kysely/db'
import { pastKeyset } from '@/lib/database/kysely/keyset'
import {
  type ContentVerdict,
  combineResults
} from '@/lib/services/contentChecks/verdict'

const toMediaCheck = (
  row: Pick<Selectable<MediaChecks>, 'mediaId' | 'verdict' | 'reasons'>
): MediaCheck => ({
  mediaId: String(row.mediaId),
  verdict: row.verdict as ContentVerdict,
  reasons: JSON.parse(row.reasons)
})

export const getMediaChecks = async (
  db: Db,
  { mediaIds }: GetMediaChecksParams
): Promise<MediaCheck[]> => {
  const rowIds = mediaIds.map(toMediaRowId).filter((id) => id !== null)
  if (rowIds.length === 0) return []
  const rows = await db
    .selectFrom('media_checks')
    .select(['mediaId', 'verdict', 'reasons'])
    .where('mediaId', 'in', rowIds)
    .execute()
  return rows.map(toMediaCheck)
}

export const saveMediaCheck = async (
  db: Db,
  { mediaId, verdict, reasons }: SaveMediaCheckParams
): Promise<MediaCheck> => {
  const rowId = toMediaRowId(mediaId)
  if (rowId === null) throw new Error(`Not a media id: ${mediaId}`)
  const [earlier] = await getMediaChecks(db, { mediaIds: [mediaId] })
  const result = combineResults([
    ...(earlier ? [earlier] : []),
    { verdict, reasons }
  ])
  const values = {
    verdict: result.verdict,
    reasons: JSON.stringify(result.reasons)
  }
  await db
    .insertInto('media_checks')
    .values({ mediaId: rowId, ...values })
    .onConflict((oc) => oc.column('mediaId').doUpdateSet(values))
    .execute()
  return { mediaId: String(rowId), ...result }
}

const toHeldPost = (row: Selectable<HeldPosts>): HeldPost => ({
  id: row.id,
  actorId: row.actorId,
  draft: PostDraft.parse(JSON.parse(row.params)),
  state: row.state as HeldPostState,
  reasons: JSON.parse(row.reasons),
  statusId: row.statusId ?? null,
  appealText: row.appealText ?? null,
  appealedAt: row.appealedAt ?? null,
  decidedAt: row.decidedAt ?? null,
  decidedByActorId: row.decidedByActorId ?? null,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt
})

export const getHeldPost = async (
  db: Db,
  { id }: GetHeldPostParams
): Promise<HeldPost | null> => {
  const row = await db
    .selectFrom('held_posts')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst()
  return row ? toHeldPost(row) : null
}

export const getHeldPostByIdempotencyKey = async (
  db: Db,
  { actorId, key }: GetHeldPostByIdempotencyKeyParams
): Promise<HeldPost | null> => {
  const row = await db
    .selectFrom('held_posts')
    .selectAll()
    .where('actorId', '=', actorId)
    .where('idempotencyKey', '=', key)
    .executeTakeFirst()
  return row ? toHeldPost(row) : null
}

export const createHeldPost = async (
  db: Db,
  { actorId, draft, state, reasons }: CreateHeldPostParams
): Promise<HeldPost> => {
  const id = randomUUID()
  const now = new Date()
  const key = draft.idempotency?.key ?? null
  await db
    .insertInto('held_posts')
    .values({
      id,
      actorId,
      params: JSON.stringify(draft),
      state,
      reasons: JSON.stringify(reasons),
      idempotencyKey: key,
      createdAt: now,
      updatedAt: now
    })
    .onConflict((oc) => oc.columns(['actorId', 'idempotencyKey']).doNothing())
    .execute()
  const saved =
    (await getHeldPost(db, { id })) ??
    (key ? await getHeldPostByIdempotencyKey(db, { actorId, key }) : null)
  if (!saved) throw new Error('Held post was not saved')
  return saved
}

export const getHeldPosts = async (
  db: Db,
  { actorId, states, limit, maxId }: GetHeldPostsParams
): Promise<HeldPost[]> => {
  const cursor = maxId ? await getHeldPost(db, { id: maxId }) : null
  const rows = await db
    .selectFrom('held_posts')
    .selectAll()
    .$if(actorId !== undefined, (qb) => qb.where('actorId', '=', actorId!))
    .$if(states !== undefined, (qb) => qb.where('state', 'in', states!))
    .$if(cursor !== null, (qb) =>
      qb.where((eb) =>
        pastKeyset(
          eb,
          { createdAt: cursor!.createdAt, tieBreaker: cursor!.id },
          '<',
          'id'
        )
      )
    )
    .orderBy('createdAt', 'desc')
    .orderBy('id', 'desc')
    .limit(limit)
    .execute()
  return rows.map(toHeldPost)
}

export const updateHeldPost = async (
  db: Db,
  {
    id,
    from,
    state,
    draft,
    reasons,
    statusId,
    decidedByActorId
  }: UpdateHeldPostParams
): Promise<HeldPost | null> => {
  const now = new Date()
  const row = await db
    .updateTable('held_posts')
    .set({
      state,
      updatedAt: now,
      ...(draft ? { params: JSON.stringify(draft) } : null),
      ...(reasons ? { reasons: JSON.stringify(reasons) } : null),
      ...(statusId ? { statusId } : null),
      ...(decidedByActorId ? { decidedByActorId, decidedAt: now } : null)
    })
    .where('id', '=', id)
    .where('state', 'in', from)
    .returningAll()
    .executeTakeFirst()
  return row ? toHeldPost(row) : null
}

export const appealHeldPost = async (
  db: Db,
  { id, actorId, text }: AppealHeldPostParams
): Promise<HeldPost | null> => {
  const now = new Date()
  const row = await db
    .updateTable('held_posts')
    .set({ state: 'held', appealText: text, appealedAt: now, updatedAt: now })
    .where('id', '=', id)
    .where('actorId', '=', actorId)
    .where('state', 'in', ['held', 'upheld'])
    .where('appealedAt', 'is', null)
    .returningAll()
    .executeTakeFirst()
  return row ? toHeldPost(row) : null
}

export const deleteHeldPost = async (
  db: Db,
  { id, actorId }: DeleteHeldPostParams
): Promise<boolean> => {
  const row = await db
    .deleteFrom('held_posts')
    .where('id', '=', id)
    .where('actorId', '=', actorId)
    .where('state', 'in', ['waiting', 'held', 'failed'])
    .returning(sql`1`.as('deleted'))
    .executeTakeFirst()
  return Boolean(row)
}

export const contentCheckQueries = {
  appealHeldPost,
  createHeldPost,
  deleteHeldPost,
  getHeldPost,
  getHeldPostByIdempotencyKey,
  getHeldPosts,
  getMediaChecks,
  saveMediaCheck,
  updateHeldPost
}
