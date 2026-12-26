import { sql } from 'kysely'

import type { Db } from '@/lib/database/kysely'
import {
  epochMilliseconds,
  forShare,
  forUpdate,
  fullTextMatch,
  fullTextRank,
  getDialectName,
  inIntegerList,
  inTextList,
  jsonFlagIsNotFalse,
  jsonFlagIsTrue,
  jsonText,
  normalizedHashtagName,
  timestampValue,
  utcDay,
  utcYearMonth
} from '@/lib/database/kysely/dialect'
import { getTestDatabaseWithInstance } from '@/lib/database/testUtils'
import { createCompileOnlyDb } from '@/lib/database/testing/compileOnlyDb'
import type { Database } from '@/lib/database/types'

// Compiles only: neither instance connects.
const sqlite = createCompileOnlyDb('sqlite')
const postgres = createCompileOnlyDb('pg')

describe('getDialectName', () => {
  it('names each backend', () => {
    expect(getDialectName(sqlite)).toBe('sqlite')
    expect(getDialectName(postgres)).toBe('postgres')
  })
})

describe('forUpdate', () => {
  it.each([
    { name: 'sqlite', instance: sqlite, suffix: '' },
    { name: 'postgres', instance: postgres, suffix: ' for update' }
  ])('locks rows only where the backend supports it ($name)', (item) => {
    const db = item.instance
    const query = forUpdate(db, db.selectFrom('likes').select('statusId'))
    expect(query.compile().sql).toMatch(
      new RegExp(`from "likes"${item.suffix}$`)
    )
  })

  it.each([
    { name: 'sqlite', instance: sqlite, suffix: '' },
    { name: 'postgres', instance: postgres, suffix: ' for update of "medias"' }
  ])('locks only the named table of a join ($name)', (item) => {
    const db = item.instance
    const query = forUpdate(
      db,
      db
        .selectFrom('medias')
        .innerJoin('actors', 'medias.actorId', 'actors.id')
        .select('medias.id'),
      'medias'
    )
    expect(query.compile().sql).toMatch(
      new RegExp(`"actors"."id"${item.suffix}$`)
    )
  })

  it('refuses a table the query does not read', () => {
    const db = postgres
    const query = db.selectFrom('medias').select('id')
    // @ts-expect-error not a table of this query
    forUpdate(db, query, 'actors')
  })
})

describe('forShare', () => {
  it.each([
    { name: 'sqlite', instance: sqlite, suffix: '' },
    { name: 'postgres', instance: postgres, suffix: ' for share' }
  ])(
    'takes a share lock only where the backend supports it ($name)',
    (item) => {
      const db = item.instance
      const query = forShare(
        db,
        db.selectFrom('follows').select('targetActorId')
      )
      expect(query.compile().sql).toMatch(
        new RegExp(`from "follows"${item.suffix}$`)
      )
    }
  )
})

describe('timestampValue', () => {
  it('binds a Date for epoch milliseconds and for a Date', () => {
    const db = sqlite
    const at = new Date('2026-04-01T00:00:00.000Z')
    const compiled = db
      .selectFrom('likes')
      .select('statusId')
      .where('createdAt', '<', timestampValue(at.getTime()))
      .where('updatedAt', '<', timestampValue(at))
      .compile()
    expect(compiled.parameters).toEqual([at, at])
  })
})

describe('timestamp column types', () => {
  it('rejects a bare number as a comparison operand', () => {
    const db = sqlite
    // A bare number fails on PostgreSQL, so the column reads as a branded
    // EpochMs, which stops bare numbers (read-back values still type-check, so
    // they must go through timestampValue() too).
    db.selectFrom('likes')
      .select('statusId')
      // @ts-expect-error a plain number is not an EpochMs
      .where('createdAt', '<', 123)
      .compile()
  })
})

describe('jsonText', () => {
  it.each([
    {
      name: 'sqlite',
      instance: sqlite,
      sql: `select json_extract("actors"."settings", '$.followersUrl') as "url" from "actors"`
    },
    {
      name: 'postgres',
      instance: postgres,
      sql: `select "actors"."settings"::jsonb ->> 'followersUrl' as "url" from "actors"`
    }
  ])('reads a property of a JSON column ($name)', (item) => {
    const db = item.instance
    const query = db
      .selectFrom('actors')
      .select(jsonText(db, 'actors.settings', 'followersUrl').as('url'))
    expect(query.compile().sql).toBe(item.sql)
    expect(query.compile().parameters).toEqual([])
  })

  it.each([
    {
      name: 'sqlite',
      instance: sqlite,
      sql: `select json_extract("medias"."originalMetaData", '$.upload.state') as "state" from "medias"`
    },
    {
      name: 'postgres',
      instance: postgres,
      sql: `select "medias"."originalMetaData"::jsonb -> 'upload' ->> 'state' as "state" from "medias"`
    }
  ])('reads a property of a nested object ($name)', (item) => {
    const db = item.instance
    const query = db
      .selectFrom('medias')
      .select(
        jsonText(db, 'medias.originalMetaData', 'upload', 'state').as('state')
      )
    expect(query.compile().sql).toBe(item.sql)
    expect(query.compile().parameters).toEqual([])
  })
})

describe('jsonFlagIsTrue', () => {
  it.each([
    {
      name: 'sqlite',
      instance: sqlite,
      sql: `select "actors"."id" from "actors" where json_extract("actors"."settings", '$.indexable') = 1`
    },
    {
      name: 'postgres',
      instance: postgres,
      sql: `select "actors"."id" from "actors" where ("actors"."settings"::jsonb ->> 'indexable') = 'true'`
    }
  ])('checks a boolean property of a JSON column ($name)', (item) => {
    const db = item.instance
    const compiled = db
      .selectFrom('actors')
      .select('actors.id')
      .where(jsonFlagIsTrue(db, 'actors.settings', 'indexable'))
      .compile()
    expect(compiled.sql).toBe(item.sql)
    expect(compiled.parameters).toEqual([])
  })
})

describe('jsonFlagIsNotFalse', () => {
  it.each([
    {
      name: 'sqlite',
      instance: sqlite,
      sql: `select "actors"."id" from "actors" where (case when json_valid("actors"."settings") = 1 then json_type("actors"."settings", '$.discoverable') is not 'false' else 1 end)`
    },
    {
      name: 'postgres',
      instance: postgres,
      sql: `select "actors"."id" from "actors" where (("actors"."settings"::jsonb -> 'discoverable') is distinct from 'false'::jsonb)`
    }
  ])(
    'matches when a JSON boolean flag is not explicitly false ($name)',
    (item) => {
      const db = item.instance
      const compiled = db
        .selectFrom('actors')
        .select('actors.id')
        .where(jsonFlagIsNotFalse(db, 'actors.settings', 'discoverable'))
        .compile()
      expect(compiled.sql).toBe(item.sql)
      expect(compiled.parameters).toEqual([])
    }
  )
})

describe('inIntegerList', () => {
  it.each([
    {
      name: 'sqlite',
      instance: sqlite,
      sql: 'select "medias"."id" from "medias" where "medias"."id" in (select value from json_each(?))',
      parameters: ['[1,2,3]']
    },
    {
      name: 'postgres',
      instance: postgres,
      sql: 'select "medias"."id" from "medias" where "medias"."id" = any($1::integer[])',
      parameters: [[1, 2, 3]]
    }
  ])('compiles an integer list match as one parameter ($name)', (item) => {
    const db = item.instance
    const compiled = db
      .selectFrom('medias')
      .select('medias.id')
      .where(inIntegerList(db, 'medias.id', [1, 2, 3]))
      .compile()
    expect(compiled.sql).toBe(item.sql)
    expect(compiled.parameters).toEqual(item.parameters)
  })

  it.each([
    {
      name: 'sqlite',
      instance: sqlite,
      sql: 'select "medias"."id" from "medias" where "medias"."id" in (select value from json_each(?))',
      parameters: ['[]']
    },
    {
      name: 'postgres',
      instance: postgres,
      sql: 'select "medias"."id" from "medias" where "medias"."id" = any($1::integer[])',
      parameters: [[]]
    }
  ])('compiles an empty integer list ($name)', (item) => {
    const db = item.instance
    const compiled = db
      .selectFrom('medias')
      .select('medias.id')
      .where(inIntegerList(db, 'medias.id', []))
      .compile()
    expect(compiled.sql).toBe(item.sql)
    expect(compiled.parameters).toEqual(item.parameters)
  })
})

describe('inTextList', () => {
  it.each([
    {
      name: 'sqlite',
      instance: sqlite,
      sql: 'select "fitness_files"."id" from "fitness_files" where "fitness_files"."id" in (select value from json_each(?))',
      parameters: ['["file-1","file-2"]']
    },
    {
      name: 'postgres',
      instance: postgres,
      sql: 'select "fitness_files"."id" from "fitness_files" where "fitness_files"."id" = any($1::text[])',
      parameters: [['file-1', 'file-2']]
    }
  ])('compiles a text list match as one parameter ($name)', (item) => {
    const db = item.instance
    const compiled = db
      .selectFrom('fitness_files')
      .select('fitness_files.id')
      .where(inTextList(db, 'fitness_files.id', ['file-1', 'file-2']))
      .compile()
    expect(compiled.sql).toBe(item.sql)
    expect(compiled.parameters).toEqual(item.parameters)
  })

  it.each([
    {
      name: 'sqlite',
      instance: sqlite,
      sql: 'select "fitness_files"."id" from "fitness_files" where "fitness_files"."id" in (select value from json_each(?))',
      parameters: ['[]']
    },
    {
      name: 'postgres',
      instance: postgres,
      sql: 'select "fitness_files"."id" from "fitness_files" where "fitness_files"."id" = any($1::text[])',
      parameters: [[]]
    }
  ])('compiles an empty text list ($name)', (item) => {
    const db = item.instance
    const compiled = db
      .selectFrom('fitness_files')
      .select('fitness_files.id')
      .where(inTextList(db, 'fitness_files.id', []))
      .compile()
    expect(compiled.sql).toBe(item.sql)
    expect(compiled.parameters).toEqual(item.parameters)
  })
})

describe('fullTextMatch', () => {
  it('joins the FTS5 table and matches each token as a prefix (sqlite)', () => {
    const db = sqlite
    const compiled = fullTextMatch(
      db,
      db.selectFrom('search_documents').select('search_documents.id'),
      ['trail', 'run_1']
    ).compile()
    expect(compiled.sql).toBe(
      'select "search_documents"."id" from "search_documents" inner join "search_documents_fts" on search_documents_fts.rowid = search_documents.rowid where search_documents_fts match ?'
    )
    expect(compiled.parameters).toEqual(['trail* run_1*'])
  })

  it('matches the to_tsvector index expression, ANDing the prefixes (postgres)', () => {
    const db = postgres
    const compiled = fullTextMatch(
      db,
      db.selectFrom('search_documents').select('search_documents.id'),
      ['trail', 'run_1']
    ).compile()
    expect(compiled.sql).toBe(
      `select "search_documents"."id" from "search_documents" where to_tsvector('simple', "documentText") @@ to_tsquery('simple', $1)`
    )
    expect(compiled.parameters).toEqual(['trail:* & run_1:*'])
  })
})

describe('fullTextRank', () => {
  it('uses negated FTS5 bm25 on sqlite', () => {
    const db = sqlite
    const compiled = db
      .selectFrom('search_documents')
      .select(
        fullTextRank(db, {
          terms: ['trail', 'run_1'],
          phrases: [['morning', 'run']]
        }).as('score')
      )
      .compile()
    expect(compiled.sql).toBe(
      'select -bm25(search_documents_fts) as "score" from "search_documents"'
    )
    expect(compiled.parameters).toEqual([])
  })

  it('uses ts_rank_cd with to_tsquery for terms on postgres', () => {
    const db = postgres
    const compiled = db
      .selectFrom('search_documents')
      .select(
        fullTextRank(db, {
          terms: ['trail', 'run_1'],
          phrases: []
        }).as('score')
      )
      .compile()
    expect(compiled.sql).toBe(
      `select ts_rank_cd(to_tsvector('simple', "documentText"), to_tsquery('simple', $1)) as "score" from "search_documents"`
    )
    expect(compiled.parameters).toEqual(['trail:* & run_1:*'])
  })

  it('uses ts_rank_cd with phraseto_tsquery for phrases on postgres', () => {
    const db = postgres
    const compiled = db
      .selectFrom('search_documents')
      .select(
        fullTextRank(db, {
          terms: [],
          phrases: [['morning', 'run']]
        }).as('score')
      )
      .compile()
    expect(compiled.sql).toBe(
      `select ts_rank_cd(to_tsvector('simple', "documentText"), phraseto_tsquery('simple', $1)) as "score" from "search_documents"`
    )
    expect(compiled.parameters).toEqual(['morning run'])
  })

  it('combines terms and phrases in ts_rank_cd on postgres', () => {
    const db = postgres
    const compiled = db
      .selectFrom('search_documents')
      .select(
        fullTextRank(db, {
          terms: ['trail'],
          phrases: [['morning', 'run']]
        }).as('score')
      )
      .compile()
    expect(compiled.sql).toBe(
      `select ts_rank_cd(to_tsvector('simple', "documentText"), (to_tsquery('simple', $1) && phraseto_tsquery('simple', $2))) as "score" from "search_documents"`
    )
    expect(compiled.parameters).toEqual(['trail:*', 'morning run'])
  })

  it('emits a zero score when neither terms nor phrases are present on postgres', () => {
    const db = postgres
    const compiled = db
      .selectFrom('search_documents')
      .select(fullTextRank(db, { terms: [], phrases: [] }).as('score'))
      .compile()
    expect(compiled.sql).toBe('select 0 as "score" from "search_documents"')
    expect(compiled.parameters).toEqual([])
  })
})

describe('normalizedHashtagName', () => {
  it.each([
    {
      name: 'sqlite',
      instance: sqlite,
      sql: 'select lower(ltrim("tags"."nameNormalized", ?)) as "name" from "tags"',
      parameters: ['#']
    },
    {
      name: 'postgres',
      instance: postgres,
      sql: `select lower(trim(leading '#' from "tags"."nameNormalized")) as "name" from "tags"`,
      parameters: []
    }
  ])('strips the leading hashes and lowercases ($name)', (item) => {
    const db = item.instance
    const compiled = db
      .selectFrom('tags')
      .select(normalizedHashtagName(db, 'tags.nameNormalized').as('name'))
      .compile()
    expect(compiled.sql).toBe(item.sql)
    expect(compiled.parameters).toEqual(item.parameters)
  })
})

describe('utcYearMonth', () => {
  it.each([
    {
      name: 'sqlite',
      instance: sqlite,
      sql: `select strftime('%Y-%m', "likes"."createdAt" / 1000.0, 'unixepoch') as "ym" from "likes"`
    },
    {
      name: 'postgres',
      instance: postgres,
      sql: `select to_char("likes"."createdAt" at time zone 'UTC', 'YYYY-MM') as "ym" from "likes"`
    }
  ])('compiles string column reference ($name)', (item) => {
    const db = item.instance
    const compiled = db
      .selectFrom('likes')
      .select(utcYearMonth(db, 'likes.createdAt').as('ym'))
      .compile()
    expect(compiled.sql).toBe(item.sql)
    expect(compiled.parameters).toEqual([])
  })

  it.each([
    {
      name: 'sqlite',
      instance: sqlite,
      sql: `select strftime('%Y-%m', "likes"."createdAt" / 1000.0, 'unixepoch') as "ym" from "likes"`
    },
    {
      name: 'postgres',
      instance: postgres,
      sql: `select to_char("likes"."createdAt" at time zone 'UTC', 'YYYY-MM') as "ym" from "likes"`
    }
  ])('compiles Expression reference ($name)', (item) => {
    const db = item.instance
    const compiled = db
      .selectFrom('likes')
      .select(utcYearMonth(db, sql.ref('likes.createdAt')).as('ym'))
      .compile()
    expect(compiled.sql).toBe(item.sql)
    expect(compiled.parameters).toEqual([])
  })

  describe('real database execution', () => {
    let database: Database
    let db: Db

    beforeAll(async () => {
      const test = getTestDatabaseWithInstance()
      database = test.database
      db = test.db
      await test.prepare()
      await database.migrate()
    })

    afterAll(async () => {
      await database.destroy()
    })

    it.each([
      {
        description: 'pre-1970 date',
        date: new Date('1965-06-15T12:00:00.000Z'),
        expected: '1965-06'
      },
      {
        description: '23:59:59.999 date',
        date: new Date('2026-03-31T23:59:59.999Z'),
        expected: '2026-03'
      },
      {
        description: 'regular date',
        date: new Date('2024-10-24T15:30:00.000Z'),
        expected: '2024-10'
      }
    ])(
      'extracts UTC year and month on active database backend ($description)',
      async ({ date, expected }) => {
        const id = `counter-${date.getTime()}`
        await db
          .insertInto('counters')
          .values({
            id,
            value: 1,
            createdAt: date,
            updatedAt: date
          })
          .execute()

        const row = await db
          .selectFrom('counters')
          .select([
            utcYearMonth(db, 'counters.createdAt').as('ymString'),
            utcYearMonth(db, sql.ref('counters.createdAt')).as('ymExpr')
          ])
          .where('id', '=', id)
          .executeTakeFirstOrThrow()

        expect(row.ymString).toBe(expected)
        expect(row.ymExpr).toBe(expected)
      }
    )
  })
})

describe('utcDay', () => {
  it.each([
    {
      name: 'sqlite',
      instance: sqlite,
      sql: `select case when typeof("likes"."createdAt") in ('integer', 'real') then strftime('%Y-%m-%d', "likes"."createdAt" / 1000.0, 'unixepoch') else strftime('%Y-%m-%d', "likes"."createdAt") end as "day" from "likes"`
    },
    {
      name: 'postgres',
      instance: postgres,
      sql: `select to_char("likes"."createdAt" at time zone 'UTC', 'YYYY-MM-DD') as "day" from "likes"`
    }
  ])('compiles string column reference ($name)', (item) => {
    const db = item.instance
    const compiled = db
      .selectFrom('likes')
      .select(utcDay(db, 'likes.createdAt').as('day'))
      .compile()
    expect(compiled.sql).toBe(item.sql)
    expect(compiled.parameters).toEqual([])
  })

  it.each([
    {
      name: 'sqlite',
      instance: sqlite,
      sql: `select case when typeof("likes"."createdAt") in ('integer', 'real') then strftime('%Y-%m-%d', "likes"."createdAt" / 1000.0, 'unixepoch') else strftime('%Y-%m-%d', "likes"."createdAt") end as "day" from "likes"`
    },
    {
      name: 'postgres',
      instance: postgres,
      sql: `select to_char("likes"."createdAt" at time zone 'UTC', 'YYYY-MM-DD') as "day" from "likes"`
    }
  ])('compiles Expression reference ($name)', (item) => {
    const db = item.instance
    const compiled = db
      .selectFrom('likes')
      .select(utcDay(db, sql.ref('likes.createdAt')).as('day'))
      .compile()
    expect(compiled.sql).toBe(item.sql)
    expect(compiled.parameters).toEqual([])
  })

  describe('real database execution', () => {
    let database: Database
    let db: Db

    beforeAll(async () => {
      const test = getTestDatabaseWithInstance()
      database = test.database
      db = test.db
      await test.prepare()
      await database.migrate()
    })

    afterAll(async () => {
      await database.destroy()
    })

    it.each([
      {
        description: 'pre-1970 date',
        date: new Date('1965-06-15T12:00:00.000Z'),
        expected: '1965-06-15'
      },
      {
        description: '23:59:59.999 date',
        date: new Date('2026-03-31T23:59:59.999Z'),
        expected: '2026-03-31'
      },
      {
        description: '00:00:00 date',
        date: new Date('2026-04-01T00:00:00.000Z'),
        expected: '2026-04-01'
      }
    ])(
      'extracts the UTC calendar day on active database backend ($description)',
      async ({ date, expected }) => {
        const id = `counter-day-${date.getTime()}`
        await db
          .insertInto('counters')
          .values({
            id,
            value: 1,
            createdAt: date,
            updatedAt: date
          })
          .execute()

        const row = await db
          .selectFrom('counters')
          .select([
            utcDay(db, 'counters.createdAt').as('dayString'),
            utcDay(db, sql.ref('counters.createdAt')).as('dayExpr')
          ])
          .where('id', '=', id)
          .executeTakeFirstOrThrow()

        expect(row.dayString).toBe(expected)
        expect(row.dayExpr).toBe(expected)
      }
    )

    // SQLite's datetime columns also hold the CURRENT_TIMESTAMP default's
    // 'YYYY-MM-DD HH:MM:SS' TEXT (and ISO strings), which the integer branch
    // would divide as text.
    it('reads TEXT timestamps on SQLite', async () => {
      if (getDialectName(db) !== 'sqlite') return

      const insertText = async (id: string, text: string) => {
        await db
          .insertInto('counters')
          .values({
            id,
            value: 1,
            createdAt: sql<Date>`${text}`,
            updatedAt: sql<Date>`${text}`
          })
          .execute()
      }
      await insertText('counter-day-text-space', '2025-10-04 23:30:00')
      await insertText('counter-day-text-iso', '2025-10-04T23:30:00.000Z')

      for (const id of ['counter-day-text-space', 'counter-day-text-iso']) {
        const row = await db
          .selectFrom('counters')
          .select(utcDay(db, 'counters.createdAt').as('day'))
          .where('id', '=', id)
          .executeTakeFirstOrThrow()
        expect(row.day).toBe('2025-10-04')
      }
    })
  })
})

describe('epochMilliseconds', () => {
  it.each([
    {
      name: 'sqlite',
      instance: sqlite,
      sql: `select (case when typeof("likes"."createdAt") in ('integer', 'real') then cast("likes"."createdAt" as integer) else cast(round((julianday("likes"."createdAt") - 2440587.5) * 86400000) as integer) end) as "at" from "likes"`
    },
    {
      name: 'postgres',
      instance: postgres,
      sql: `select (floor(extract(epoch from "likes"."createdAt") * 1000)::bigint) as "at" from "likes"`
    }
  ])('compiles ($name)', (item) => {
    const db = item.instance
    const compiled = db
      .selectFrom('likes')
      .select(epochMilliseconds(db, 'likes.createdAt').as('at'))
      .compile()
    expect(compiled.sql).toBe(item.sql)
    expect(compiled.parameters).toEqual([])
  })

  describe('real database execution', () => {
    let database: Database
    let db: Db

    beforeAll(async () => {
      const test = getTestDatabaseWithInstance()
      database = test.database
      db = test.db
      await test.prepare()
      await database.migrate()
    })

    afterAll(async () => {
      await database.destroy()
    })

    const readAt = async (id: string) =>
      Number(
        (
          await db
            .selectFrom('counters')
            .select(epochMilliseconds(db, 'counters.createdAt').as('at'))
            .where('id', '=', id)
            .executeTakeFirstOrThrow()
        ).at
      )

    it('reads a written timestamp back as its epoch milliseconds, and compares with one', async () => {
      const date = new Date('2026-03-31T23:59:59.999Z')
      await db
        .insertInto('counters')
        .values({
          id: 'counter-ms',
          value: 1,
          createdAt: date,
          updatedAt: date
        })
        .execute()

      expect(await readAt('counter-ms')).toBe(date.getTime())
      const match = await db
        .selectFrom('counters')
        .select('id')
        .where('id', '=', 'counter-ms')
        .where(epochMilliseconds(db, 'counters.createdAt'), '=', date.getTime())
        .executeTakeFirst()
      expect(match?.id).toBe('counter-ms')
    })

    // The CURRENT_TIMESTAMP default: TEXT on SQLite, microseconds on
    // PostgreSQL, both read as whole UTC milliseconds.
    it('reads the column default form', async () => {
      await db
        .insertInto('counters')
        .values({
          id: 'counter-default',
          value: 1,
          createdAt:
            getDialectName(db) === 'sqlite'
              ? sql<Date>`${'2025-10-04 23:30:00'}`
              : sql<Date>`${'2025-10-04 23:30:00.123456+00'}::timestamptz`,
          updatedAt: new Date()
        })
        .execute()

      expect(await readAt('counter-default')).toBe(
        Date.UTC(
          2025,
          9,
          4,
          23,
          30,
          0,
          getDialectName(db) === 'sqlite' ? 0 : 123
        )
      )
    })
  })
})
