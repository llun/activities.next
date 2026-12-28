import { type Selectable, sql } from 'kysely'
import { randomUUID } from 'node:crypto'

import {
  type AppealHeldPostParams,
  type CreateHeldPostParams,
  type DeleteHeldPostParams,
  type GetHeldPostByIdempotencyKeyParams,
  type GetHeldPostIdsParams,
  type GetHeldPostParams,
  type GetHeldPostsParams,
  type GetMediaChecksParams,
  type HeldPost,
  type HeldPostState,
  type IsMediaInOpenHeldPostParams,
  type MediaCheck,
  PostDraft,
  type SaveMediaCheckParams,
  type UpdateHeldPostParams
} from '@/lib/database/domains/contentCheck/types'
import { toMediaRowId } from '@/lib/database/domains/media/rows'
import type { Db } from '@/lib/database/kysely'
import type { HeldPosts, MediaChecks } from '@/lib/database/kysely/db'
import { pastKeyset } from '@/lib/database/kysely/keyset'
import type { ContentVerdict } from '@/lib/services/contentChecks/verdict'

const toMediaCheck = (
  row: Pick<Selectable<MediaChecks>, 'path' | 'verdict' | 'reasons'>
): MediaCheck => ({
  path: row.path,
  verdict: row.verdict as ContentVerdict,
  reasons: JSON.parse(row.reasons)
})

export const getMediaChecks = async (
  db: Db,
  { paths }: GetMediaChecksParams
): Promise<MediaCheck[]> => {
  if (paths.length === 0) return []
  const rows = await db
    .selectFrom('media_checks')
    .select(['path', 'verdict', 'reasons'])
    .where('path', 'in', paths)
    .execute()
  return rows.map(toMediaCheck)
}

export const saveMediaCheck = async (
  db: Db,
  { path, mediaId, verdict, reasons }: SaveMediaCheckParams
): Promise<MediaCheck> => {
  await db
    .insertInto('media_checks')
    .values((eb) => ({
      path,
      // Null as well when the upload is gone: a post can still show its file.
      mediaId:
        mediaId === null
          ? null
          : eb
              .selectFrom('medias')
              .select('medias.id')
              .where('medias.id', '=', toMediaRowId(mediaId)),
      verdict,
      reasons: JSON.stringify(reasons)
    }))
    // One recorded meanwhile can be a moderator's.
    .onConflict((oc) => oc.column('path').doNothing())
    .execute()
  const [stored] = await getMediaChecks(db, { paths: [path] })
  return stored ?? { path, verdict, reasons }
}

export const releaseMedia = async (
  db: Db,
  { paths }: GetMediaChecksParams
): Promise<void> => {
  if (paths.length === 0) return
  await db
    .updateTable('media_checks')
    .set({ verdict: 'ok', reasons: '[]' })
    .where('path', 'in', paths)
    .where('verdict', '=', 'hold')
    .execute()
}

const OPEN_HELD_POST_STATES: HeldPostState[] = ['waiting', 'held', 'released']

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
  { id = randomUUID(), actorId, draft, state, reasons }: CreateHeldPostParams
): Promise<HeldPost> => {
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

export const getHeldPostIds = async (
  db: Db,
  { actorId, states, limit }: GetHeldPostIdsParams
): Promise<string[]> => {
  const rows = await db
    .selectFrom('held_posts')
    .select('id')
    .where('actorId', '=', actorId)
    .where('state', 'in', states)
    .orderBy('createdAt', 'desc')
    .orderBy('id', 'desc')
    .limit(limit)
    .execute()
  return rows.map(({ id }) => id)
}

export const isMediaInOpenHeldPost = async (
  db: Db,
  { mediaId, accountId }: IsMediaInOpenHeldPostParams
): Promise<boolean> => {
  // By row id: both the API and a scheduled post's draft take '012' for 12.
  const id = toMediaRowId(mediaId)
  if (id === null) return false
  const rows = await db
    .selectFrom('held_posts')
    .innerJoin('actors', 'actors.id', 'held_posts.actorId')
    .select('held_posts.params')
    .where('actors.accountId', '=', accountId)
    .where('held_posts.state', 'in', OPEN_HELD_POST_STATES)
    .execute()
  return rows.some(({ params }) =>
    PostDraft.parse(JSON.parse(params)).mediaIds.some(
      (heldId) => toMediaRowId(heldId) === id
    )
  )
}

export const updateHeldPost = async (
  db: Db,
  { id, from, state, draft, reasons, statusId, decision }: UpdateHeldPostParams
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
      ...(decision
        ? {
            decidedByActorId: decision.actorId,
            decidedAt: decision.at === null ? null : new Date(decision.at)
          }
        : null)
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
    .where((eb) =>
      eb.or([
        // One a moderator decided on and the author appealed stays.
        eb.and([
          eb('state', 'in', ['waiting', 'held']),
          eb('decidedAt', 'is', null)
        ]),
        eb('state', '=', 'failed')
      ])
    )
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
  getHeldPostIds,
  getHeldPosts,
  getMediaChecks,
  releaseMedia,
  isMediaInOpenHeldPost,
  saveMediaCheck,
  updateHeldPost
}
