import { sql } from 'kysely'

import { deleteActorData } from '@/lib/database/domains/actor/deletion'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { BLUESKY_PROFILE_PREFIX } from '@/lib/utils/blueskyId'

// Guards deleteActorData against the schema: every column that names an actor
// (by its name, or by a foreign key to `actors`) is read from the live
// database, given a row, and must be empty after the purge. A new table is
// covered without touching this file; one the purge should leave alone has to
// be named in KEPT with the reason.

const testDb = createTestDatabase()
const db = () => testDb.db

const KEPT: Record<string, string> = {
  'accounts.defaultActorId':
    'the account outlives the profile; readers ignore a missing default',
  'actor_handles.actorId':
    'retired, never deleted: a deleted handle must not be registered again',
  'actor_migrations.targetActorId':
    'the move of another profile, which is still its history',
  'domains.blueskyBareHandleActorId': 'a server setting, not profile data',
  'domains.contactActorId': 'a server setting, not profile data',
  'direct_conversation_participants.actorId':
    'the other people in the conversation still see who was in it',
  'federated_timeline.statusActorId':
    'goes with its status, by the foreign key on statusId',
  'held_posts.decidedByActorId': 'who decided about the post of another author',
  'list_accounts.actorId': 'goes with its list, by listId',
  'moderation_actions.moderatorActorId': 'the moderation log',
  'moderation_actions.targetActorId': 'the moderation log',
  'recipients.actorId': 'the audience of a post by another author',
  'relays.actorId': 'the actor of a relay, not a profile',
  'reports.actionTakenByActorId': 'the moderation log',
  'reports.actorId': 'the moderation log',
  'reports.assignedActorId': 'the moderation log',
  'reports.targetActorId': 'the moderation log',
  'search_documents.actorId':
    'goes with its status or account, by entityType and entityId',
  'sessions.actorId': 'the account stays signed in; readers fall back'
}

type Column = {
  table: string
  name: string
  type: string
  required: boolean
  references: { table: string; column: string } | null
  onDelete: string | null
}

const readColumns = async (): Promise<Column[]> => {
  const { rows } =
    testDb.backend === 'pg'
      ? await sql<Column & { refTable: string; refColumn: string }>`
          select c.table_name as "table", c.column_name as name,
            c.data_type as type,
            (c.is_nullable = 'NO' and c.column_default is null and c.is_identity = 'NO') as required,
            fk."refTable", fk."refColumn", fk."onDelete"
          from information_schema.columns c
          join information_schema.tables t
            on t.table_name = c.table_name and t.table_schema = c.table_schema and t.table_type = 'BASE TABLE'
          left join (
            select r.relname as tbl, a.attname as col, f.relname as "refTable",
              fa.attname as "refColumn",
              case k.confdeltype when 'c' then 'CASCADE' when 'n' then 'SET NULL' else 'NO ACTION' end as "onDelete"
            from pg_constraint k
            join pg_class r on r.oid = k.conrelid
            join pg_class f on f.oid = k.confrelid
            join pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.conkey[1]
            join pg_attribute fa on fa.attrelid = k.confrelid and fa.attnum = k.confkey[1]
            where k.contype = 'f'
          ) fk on fk.tbl = c.table_name and fk.col = c.column_name
          where c.table_schema = 'public'
        `.execute(db())
      : await sql<Column & { refTable: string; refColumn: string }>`
          select m.name as "table", c.name as name, lower(c.type) as type,
            ((c."notnull" = 1 or c.pk > 0) and c.dflt_value is null) as required,
            fk."table" as "refTable", coalesce(fk."to", 'id') as "refColumn", fk.on_delete as "onDelete"
          from sqlite_master m
          join pragma_table_info(m.name) c
          left join pragma_foreign_key_list(m.name) fk on fk."from" = c.name
          where m.type = 'table' and m.name not like 'sqlite_%'
        `.execute(db())
  return rows.map(({ refTable, refColumn, ...column }) => ({
    ...column,
    // `actors` has no declared key on SQLite.
    required:
      Boolean(column.required) ||
      (column.name === 'id' && !/int/.test(column.type)),
    references: refTable ? { table: refTable, column: refColumn } : null
  }))
}

let columns: Column[] = []
let sequence = 0
const at = new Date(Date.UTC(2026, 0, 1))

const sampleValue = ({ type }: Column): unknown => {
  sequence += 1
  if (/json/.test(type)) return '[]'
  if (/bool/.test(type)) return testDb.backend === 'pg' ? false : 0
  if (/time|date/.test(type)) return at
  if (/int|double|real|float|numeric|decimal/.test(type)) return sequence
  return `x${sequence}`
}

// The row a foreign key points at. It belongs to the actor its child does, as
// in the app, and is made once per actor.
const parentRow = async (table: string, actorId: unknown) => {
  if (
    actorId === undefined ||
    !columns.some((item) => item.table === table && item.name === 'actorId')
  ) {
    return insertRow(table, {})
  }
  const { rows } = await sql<Record<string, unknown>>`
    select * from ${sql.table(table)} where ${sql.ref('actorId')} = ${actorId}
  `.execute(db())
  return rows[0] ?? insertRow(table, { actorId })
}

const insertRow = async (
  table: string,
  given: Record<string, unknown>
): Promise<Record<string, unknown>> => {
  const row: Record<string, unknown> = { ...given }
  for (const column of columns.filter((item) => item.table === table)) {
    if (column.name in row || !column.required) continue
    const target = column.references
    row[column.name] = target
      ? (await parentRow(target.table, given.actorId))[target.column]
      : sampleValue(column)
  }
  const names = Object.keys(row)
  const values =
    names.length === 0
      ? sql`default values`
      : sql`(${sql.join(names.map((name) => sql.ref(name)))}) values (${sql.join(names.map((name) => row[name]))})`
  const { rows } = await sql<Record<string, unknown>>`
    insert into ${sql.table(table)} ${values} returning *
  `.execute(db())
  return rows[0]
}

const countRows = async ({ table, name }: Column, actorId: string) => {
  const { rows } = await sql<{ count: number }>`
    select count(*) as count from ${sql.table(table)} where ${sql.ref(name)} = ${actorId}
  `.execute(db())
  return Number(rows[0].count)
}

const namesActor = (column: Column) =>
  /actorId$/i.test(column.name) || column.references?.table === 'actors'
const key = ({ table, name }: Column) => `${table}.${name}`

const seedActor = async (name: string) =>
  (
    await insertRow('actors', {
      id: `https://tables.test/users/${name}`,
      username: name,
      domain: 'tables.test'
    })
  ).id as string

beforeAll(async () => {
  await testDb.prepare()
  await testDb.database.migrate()
  columns = await readColumns()
})

afterAll(async () => {
  await testDb.destroy()
})

describe('deleteActorData and the schema', () => {
  it('clears a row in every actor column but the ones kept on purpose', async () => {
    const target = await seedActor('target')
    const neighbour = await seedActor('neighbour')
    const actorColumns = columns.filter(namesActor)
    expect(actorColumns.length).toBeGreaterThan(80)
    for (const column of actorColumns) {
      for (const actorId of [target, neighbour]) {
        // Already there as the parent of another row.
        if ((await countRows(column, actorId)) > 0) continue
        await insertRow(column.table, {
          ...Object.fromEntries(
            actorColumns
              .filter(
                (item) =>
                  item.table === column.table && item.name !== column.name
              )
              .map((item) => [
                item.name,
                item.references
                  ? neighbour
                  : `${BLUESKY_PROFILE_PREFIX}did:plc:${(sequence += 1)}`
              ])
          ),
          [column.name]: actorId
        })
      }
    }

    await deleteActorData(db(), { actorId: target })

    const left: string[] = []
    const lostByNeighbour: string[] = []
    for (const column of actorColumns) {
      // SET NULL only takes the name off the row; the rest of it stays.
      if (
        column.onDelete === 'SET NULL' ||
        (await countRows(column, target)) > 0
      ) {
        left.push(key(column))
      }
      if ((await countRows(column, neighbour)) === 0) {
        lostByNeighbour.push(key(column))
      }
    }
    expect(left.sort()).toEqual(Object.keys(KEPT).sort())
    expect(lostByNeighbour).toEqual([])
  })

  it('has a row of the actor in every fitness table, and leaves none', async () => {
    const actorId = await seedActor('athlete')
    const fitness = columns.filter(
      (column) =>
        /^(fitness_|wahoo_|strava_)/.test(column.table) && namesActor(column)
    )
    // The two whose foreign key has no ON DELETE rule stopped the purge.
    expect(fitness.map(key)).toEqual(
      expect.arrayContaining([
        'fitness_settings.actorId',
        'fitness_route_heatmaps.actorId',
        'fitness_route_heatmap_pyramids.actorId',
        'fitness_route_heatmap_tiles.actorId'
      ])
    )
    for (const column of fitness) {
      await insertRow(column.table, { [column.name]: actorId })
      expect(await countRows(column, actorId)).toBeGreaterThan(0)
    }

    await deleteActorData(db(), { actorId })

    for (const column of fitness) {
      expect([key(column), await countRows(column, actorId)]).toEqual([
        key(column),
        0
      ])
    }
    const { rows } = await sql`
      select id from actors where id = ${actorId}
    `.execute(db())
    expect(rows).toEqual([])
  })
})
