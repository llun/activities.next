import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { createSearchActor } from '@/lib/database/testing/searchTestHelpers'
import { StatusType } from '@/lib/types/domain/status'
import {
  ACTIVITY_STREAM_PUBLIC,
  ACTIVITY_STREAM_PUBLIC_COMPACT
} from '@/lib/utils/activitystream'

// Captured SQL in lower case without identifier quotes, so the assertions read
// the same on SQLite and PostgreSQL.
const normalizeSql = (sql: string) => sql.toLowerCase().replace(/[`"]/g, '')

describe('SearchDatabase hashtags', () => {
  it('indexes the other hashtags when one folds to more than the index holds', async () => {
    const testDb = createTestDatabase()
    const { database } = testDb
    const actorId = 'https://remote.test/users/alice'
    const statusId = `${actorId}/statuses/long-key`

    try {
      await testDb.prepare()
      await database.migrate()
      await createSearchActor(database, { id: actorId, username: 'alice' })
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId,
        to: [ACTIVITY_STREAM_PUBLIC_COMPACT],
        cc: [],
        text: 'Trail day'
      })
      await database.createTag({
        statusId,
        type: 'hashtag',
        name: '#trail',
        value: '',
        skipSearchIndex: true
      })

      await database.indexHashtagSearchDocuments({
        hashtags: [`#${'\ufdfa'.repeat(100)}`, '#trail']
      })
      const found = await database.searchHashtags({ q: 'trail', limit: 5 })
      expect(found.map(({ name }) => name)).toEqual(['trail'])
    } finally {
      await testDb.destroy()
    }
  })

  it.each([
    'caf\u00e9-bar',
    'caf\u00e9, bar',
    '#caf\u00e9 #bar',
    'BAR caf\u00e9'
  ])('finds a tag by the words of %s', async (q) => {
    const testDb = createTestDatabase()
    const { database } = testDb
    const actorId = 'https://remote.test/users/alice'
    const statusId = `${actorId}/statuses/words`

    try {
      await testDb.prepare()
      await database.migrate()
      await createSearchActor(database, { id: actorId, username: 'alice' })
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId,
        to: [ACTIVITY_STREAM_PUBLIC_COMPACT],
        cc: [],
        text: 'Coffee'
      })
      await database.createTag({
        statusId,
        type: 'hashtag',
        name: '#Caf\u00e9_Bar',
        value: ''
      })

      const found = await database.searchHashtags({ q, limit: 5 })
      expect(found.map(({ name }) => name)).toEqual(['caf\u00e9_bar'])
    } finally {
      await testDb.destroy()
    }
  })

  it('indexes public hashtags and returns Mastodon tag-shaped results', async () => {
    const testDb = createTestDatabase()
    const { database } = testDb
    const actorId = 'https://remote.test/users/alice'
    const statusId = `${actorId}/statuses/hashtag-search`

    try {
      await testDb.prepare()
      await database.migrate()
      await createSearchActor(database, {
        id: actorId,
        username: 'alice'
      })
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId,
        to: [ACTIVITY_STREAM_PUBLIC_COMPACT],
        cc: [],
        text: 'Trail day',
        createdAt: 1
      })
      const queries = (
        await testDb.captureQueries(async () => {
          await database.createTag({
            statusId,
            type: 'hashtag',
            name: '#Running',
            value: 'https://remote.test/tags/running'
          })
        })
      ).map(({ sql }) => normalizeSql(sql))

      await expect(
        database.searchHashtags({
          q: 'run',
          limit: 10
        })
      ).resolves.toEqual([
        expect.objectContaining({
          name: 'running',
          history: [],
          following: false,
          postCount: 1,
          lastPostAt: 1
        })
      ])
      const aggregateSql =
        queries.find((sql) => sql.includes('as hashtag_statuses')) ?? ''
      expect(aggregateSql).not.toContain('inner join recipients')
      expect(aggregateSql).toContain('recipients.statusid = statuses.id')
      expect(aggregateSql).toContain('recipients.actorid in')
      expect(aggregateSql).not.toContain('statuses.id in (select')
      expect(aggregateSql).toContain('exists')
    } finally {
      await database.destroy()
    }
  })

  it('preserves zero-valued hashtag aggregate timestamps', async () => {
    const testDb = createTestDatabase()
    const { database, db } = testDb
    const actorId = 'https://remote.test/users/alice'
    const statusId = `${actorId}/statuses/epoch-hashtag`
    const createdAt = new Date(0)

    try {
      await testDb.prepare()
      await database.migrate()
      await createSearchActor(database, {
        id: actorId,
        username: 'alice'
      })
      await db
        .insertInto('statuses')
        .values({
          id: statusId,
          url: statusId,
          urlHash: null,
          actorId,
          type: StatusType.enum.Note,
          content: JSON.stringify({
            url: statusId,
            text: 'Epoch hashtag day',
            summary: ''
          }),
          reply: '',
          replyHash: null,
          createdAt,
          updatedAt: createdAt
        })
        .execute()
      await db
        .insertInto('recipients')
        .values({
          id: crypto.randomUUID(),
          statusId,
          actorId: ACTIVITY_STREAM_PUBLIC,
          type: 'to',
          createdAt,
          updatedAt: createdAt
        })
        .execute()
      await db
        .insertInto('tags')
        .values({
          id: crypto.randomUUID(),
          statusId,
          type: 'hashtag',
          name: '#Epoch',
          value: 'https://remote.test/tags/epoch',
          nameNormalized: '#epoch',
          createdAt,
          updatedAt: createdAt
        })
        .execute()

      await database.indexHashtagSearchDocuments({
        hashtags: ['epoch']
      })

      await expect(
        database.searchHashtags({
          q: 'epoch',
          limit: 10
        })
      ).resolves.toEqual([
        expect.objectContaining({
          name: 'epoch',
          postCount: 1,
          lastPostAt: 0
        })
      ])
    } finally {
      await database.destroy()
    }
  })

  it('rebuilds and removes hashtag search aggregates as statuses change', async () => {
    const testDb = createTestDatabase()
    const { database } = testDb
    const actorId = 'https://remote.test/users/alice'
    const statusId = `${actorId}/statuses/reindex-hashtag`

    try {
      await testDb.prepare()
      await database.migrate()
      await createSearchActor(database, {
        id: actorId,
        username: 'alice'
      })
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'Trail day',
        createdAt: 1
      })
      await database.createTag({
        statusId,
        type: 'hashtag',
        name: '#Cycling',
        value: 'https://remote.test/tags/cycling'
      })
      await database.deleteHashtagSearchDocument({ hashtag: 'cycling' })

      await expect(
        database.reindexSearchHashtags({
          limit: 10
        })
      ).resolves.toEqual({ indexed: 1, nextCursor: null })
      await expect(
        database.searchHashtags({
          q: 'cycling',
          limit: 10
        })
      ).resolves.toHaveLength(1)

      await database.deleteStatus({ statusId })

      await expect(
        database.searchHashtags({
          q: 'cycling',
          limit: 10
        })
      ).resolves.toEqual([])
    } finally {
      await database.destroy()
    }
  })

  it('removes stale hashtag search documents during full reindex', async () => {
    const testDb = createTestDatabase()
    const { database } = testDb

    try {
      await testDb.prepare()
      await database.migrate()
      await database.upsertSearchDocument({
        entityType: 'hashtag',
        entityId: 'orphaned',
        documentText: 'orphaned #orphaned',
        postCount: 3,
        lastPostAt: 1
      })

      await expect(
        database.searchHashtags({
          q: 'orphaned',
          limit: 10
        })
      ).resolves.toHaveLength(1)

      await expect(
        database.reindexSearchHashtags({
          limit: 10
        })
      ).resolves.toEqual({ indexed: 0, nextCursor: null })

      await expect(
        database.searchHashtags({
          q: 'orphaned',
          limit: 10
        })
      ).resolves.toEqual([])
    } finally {
      await database.destroy()
    }
  })

  it('reports reindex progress using the raw scanned row count', async () => {
    const testDb = createTestDatabase()
    const { database, db } = testDb
    const actorId = 'https://remote.test/users/alice'
    const statusId = `${actorId}/statuses/duplicate-normalized-hashtag`
    const createdAt = new Date(1)

    try {
      await testDb.prepare()
      await database.migrate()
      await createSearchActor(database, {
        id: actorId,
        username: 'alice'
      })
      await db
        .insertInto('statuses')
        .values({
          id: statusId,
          url: statusId,
          urlHash: null,
          actorId,
          type: StatusType.enum.Note,
          content: JSON.stringify({ text: 'Duplicate normalized hashtag' }),
          reply: '',
          replyHash: null,
          originalStatusId: null,
          createdAt,
          updatedAt: createdAt
        })
        .execute()
      await db
        .insertInto('recipients')
        .values({
          id: 'duplicate-normalized-hashtag-recipient',
          statusId,
          actorId: ACTIVITY_STREAM_PUBLIC,
          type: 'to',
          createdAt,
          updatedAt: createdAt
        })
        .execute()
      await db
        .insertInto('tags')
        .values([
          {
            id: 'duplicate-normalized-hashtag-tag-1',
            statusId,
            type: 'hashtag',
            name: '#Duplicate',
            value: 'https://remote.test/tags/duplicate',
            nameNormalized: '#duplicate',
            createdAt,
            updatedAt: createdAt
          },
          {
            id: 'duplicate-normalized-hashtag-tag-2',
            statusId,
            type: 'hashtag',
            name: 'Duplicate',
            value: 'https://remote.test/tags/duplicate',
            nameNormalized: 'duplicate',
            createdAt,
            updatedAt: createdAt
          }
        ])
        .execute()

      await expect(
        database.reindexSearchHashtags({
          limit: 10
        })
      ).resolves.toMatchObject({
        indexed: 2,
        nextCursor: null
      })
    } finally {
      await database.destroy()
    }
  })

  it('uses bounded lookups when removing stale hashtag search documents', async () => {
    const testDb = createTestDatabase()
    const { database } = testDb

    try {
      await testDb.prepare()
      await database.migrate()
      await database.upsertSearchDocument({
        entityType: 'hashtag',
        entityId: 'orphaned',
        documentText: 'orphaned #orphaned',
        postCount: 3,
        lastPostAt: 1
      })

      const queries = (
        await testDb.captureQueries(async () => {
          await database.reindexSearchHashtags({
            limit: 10
          })
        })
      ).map(({ bindings, sql }) => ({ bindings, sql: normalizeSql(sql) }))

      expect(queries.some(({ sql }) => sql.includes('not exists'))).toBe(false)
      expect(
        queries.some(
          ({ sql }) =>
            sql.includes('from tags') && sql.includes('namenormalized in')
        )
      ).toBe(true)
      const staleCleanupSelect = queries.find(
        ({ sql }) =>
          sql.startsWith('select') &&
          sql.includes('from search_documents') &&
          sql.includes('order by entityid asc') &&
          sql.includes('limit')
      )
      expect(Number(staleCleanupSelect?.bindings.at(-1))).toBeLessThanOrEqual(
        100
      )
    } finally {
      await database.destroy()
    }
  })

  it('rebuilds hashtag search aggregates from legacy bare normalized tag names', async () => {
    const testDb = createTestDatabase()
    const { database, db } = testDb
    const actorId = 'https://remote.test/users/alice'
    const statusId = `${actorId}/statuses/legacy-hashtag`

    try {
      await testDb.prepare()
      await database.migrate()
      await createSearchActor(database, {
        id: actorId,
        username: 'alice'
      })
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'Legacy hashtag day',
        createdAt: 1
      })
      await db
        .insertInto('tags')
        .values({
          id: crypto.randomUUID(),
          statusId,
          type: 'hashtag',
          name: '#Legacy',
          value: 'https://remote.test/tags/legacy',
          nameNormalized: 'legacy',
          createdAt: new Date(),
          updatedAt: new Date()
        })
        .execute()

      await expect(
        database.reindexSearchHashtags({
          limit: 10
        })
      ).resolves.toEqual({ indexed: 1, nextCursor: null })
      await expect(
        database.searchHashtags({
          q: 'legacy',
          limit: 10
        })
      ).resolves.toEqual([
        expect.objectContaining({
          name: 'legacy',
          postCount: 1
        })
      ])
    } finally {
      await database.destroy()
    }
  })

  it('deduplicates hashtag search aggregates across legacy tag name variants', async () => {
    const testDb = createTestDatabase()
    const { database, db } = testDb
    const actorId = 'https://remote.test/users/alice'
    const firstStatusId = `${actorId}/statuses/duplicate-hashtag-1`
    const secondStatusId = `${actorId}/statuses/duplicate-hashtag-2`

    try {
      await testDb.prepare()
      await database.migrate()
      await createSearchActor(database, {
        id: actorId,
        username: 'alice'
      })
      await database.createNote({
        id: firstStatusId,
        url: firstStatusId,
        actorId,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'Duplicate hashtag day 1',
        createdAt: 1
      })
      await database.createNote({
        id: secondStatusId,
        url: secondStatusId,
        actorId,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'Duplicate hashtag day 2',
        createdAt: 3
      })
      await db
        .insertInto('tags')
        .values([
          {
            id: crypto.randomUUID(),
            statusId: firstStatusId,
            type: 'hashtag',
            name: '#Cycling',
            value: 'https://remote.test/tags/cycling',
            nameNormalized: '#cycling',
            createdAt: new Date(),
            updatedAt: new Date()
          },
          {
            id: crypto.randomUUID(),
            statusId: secondStatusId,
            type: 'hashtag',
            name: '#Cycling',
            value: 'https://remote.test/tags/cycling',
            nameNormalized: 'cycling',
            createdAt: new Date(),
            updatedAt: new Date()
          }
        ])
        .execute()

      const distinctTagQueries = (
        await testDb.captureQueries(() =>
          database.reindexSearchHashtags({
            limit: 10
          })
        )
      )
        .map(({ sql }) => sql)
        .filter(
          (sql) =>
            sql.toLowerCase().startsWith('select distinct') &&
            (sql.includes('from `tags`') || sql.includes('from "tags"'))
        )

      expect(distinctTagQueries).toHaveLength(1)
      expect(distinctTagQueries[0]).not.toContain('case when')

      await expect(
        database.searchHashtags({
          q: 'cycling',
          limit: 10
        })
      ).resolves.toEqual([
        expect.objectContaining({
          name: 'cycling',
          postCount: 2,
          lastPostAt: 3
        })
      ])
    } finally {
      await database.destroy()
    }
  })

  it('counts a status once when it has both hashtag storage variants', async () => {
    const testDb = createTestDatabase()
    const { database, db } = testDb
    const actorId = 'https://remote.test/users/alice'
    const statusId = `${actorId}/statuses/duplicate-variant-hashtag`

    try {
      await testDb.prepare()
      await database.migrate()
      await createSearchActor(database, {
        id: actorId,
        username: 'alice'
      })
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'Duplicate storage variant hashtag',
        createdAt: 1
      })
      await db
        .insertInto('tags')
        .values([
          {
            id: crypto.randomUUID(),
            statusId,
            type: 'hashtag',
            name: '#Cycling',
            value: 'https://remote.test/tags/cycling',
            nameNormalized: '#cycling',
            createdAt: new Date(),
            updatedAt: new Date()
          },
          {
            id: crypto.randomUUID(),
            statusId,
            type: 'hashtag',
            name: 'Cycling',
            value: 'https://remote.test/tags/cycling',
            nameNormalized: 'cycling',
            createdAt: new Date(),
            updatedAt: new Date()
          }
        ])
        .execute()

      await database.reindexSearchHashtags({
        limit: 10
      })

      await expect(
        database.searchHashtags({
          q: 'cycling',
          limit: 10
        })
      ).resolves.toEqual([
        expect.objectContaining({
          name: 'cycling',
          postCount: 1,
          lastPostAt: 1
        })
      ])
    } finally {
      await database.destroy()
    }
  })

  it('replaces hashtag search documents inside a transaction', async () => {
    const testDb = createTestDatabase()
    const { database } = testDb
    const actorId = 'https://remote.test/users/alice'
    const statusId = `${actorId}/statuses/transactional-hashtag`

    try {
      await testDb.prepare()
      await database.migrate()
      await createSearchActor(database, {
        id: actorId,
        username: 'alice'
      })
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'Transactional hashtag day',
        createdAt: 1
      })
      await database.createTag({
        statusId,
        type: 'hashtag',
        name: '#Atomic',
        value: 'https://remote.test/tags/atomic'
      })

      const queries = (
        await testDb.captureQueries(async () => {
          await database.indexHashtagSearchDocuments({
            hashtags: ['atomic']
          })
        })
      ).map(({ sql }) => normalizeSql(sql))

      const beginIndex = queries.findIndex((sql) => sql.startsWith('begin'))
      const searchDocumentWriteIndex = queries.findIndex(
        (sql) =>
          sql.includes('search_documents') &&
          (sql.startsWith('insert') ||
            sql.startsWith('update') ||
            sql.startsWith('delete'))
      )
      const commitIndex = queries.findIndex((sql) => sql.startsWith('commit'))

      expect(beginIndex).toBeGreaterThanOrEqual(0)
      expect(searchDocumentWriteIndex).toBeGreaterThan(beginIndex)
      expect(commitIndex).toBeGreaterThan(searchDocumentWriteIndex)
    } finally {
      await database.destroy()
    }
  })

  it('chunks hashtag reindex queries below SQLite bind limits', async () => {
    const testDb = createTestDatabase()
    const { database } = testDb

    try {
      await testDb.prepare()
      await database.migrate()

      await expect(
        database.indexHashtagSearchDocuments({
          hashtags: Array.from({ length: 999 }, (_, index) => `tag${index}`)
        })
      ).resolves.toBeUndefined()
    } finally {
      await database.destroy()
    }
  })

  it('refreshes hashtag search aggregates after visibility changes', async () => {
    const testDb = createTestDatabase()
    const { database } = testDb
    const actorId = 'https://remote.test/users/alice'
    const statusId = `${actorId}/statuses/visibility-hashtag`

    try {
      await testDb.prepare()
      await database.migrate()
      await createSearchActor(database, {
        id: actorId,
        username: 'alice'
      })
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId,
        to: [],
        cc: [],
        text: 'Private hashtag day',
        createdAt: 1
      })
      await database.createTag({
        statusId,
        type: 'hashtag',
        name: '#Visibility',
        value: 'https://remote.test/tags/visibility'
      })

      await expect(
        database.searchHashtags({
          q: 'visibility',
          limit: 10
        })
      ).resolves.toEqual([])

      await database.updateNoteVisibility({
        statusId,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: []
      })
      await expect(
        database.searchHashtags({
          q: 'visibility',
          limit: 10
        })
      ).resolves.toHaveLength(1)

      await database.updateNoteVisibility({
        statusId,
        to: [],
        cc: []
      })
      await expect(
        database.searchHashtags({
          q: 'visibility',
          limit: 10
        })
      ).resolves.toEqual([])
    } finally {
      await database.destroy()
    }
  })

  it('reads visibility-change hashtags inside the update transaction', async () => {
    const testDb = createTestDatabase()
    const { database } = testDb
    const actorId = 'https://remote.test/users/alice'
    const statusId = `${actorId}/statuses/transaction-visibility-hashtag`

    try {
      await testDb.prepare()
      await database.migrate()
      await createSearchActor(database, {
        id: actorId,
        username: 'alice'
      })
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId,
        to: [],
        cc: [],
        text: 'Private hashtag transaction',
        createdAt: 1
      })
      await database.createTag({
        statusId,
        type: 'hashtag',
        name: '#VisibilityTransaction',
        value: 'https://remote.test/tags/visibilitytransaction'
      })

      const queries = (
        await testDb.captureQueries(async () => {
          await database.updateNoteVisibility({
            statusId,
            to: [ACTIVITY_STREAM_PUBLIC],
            cc: []
          })
        })
      ).map(({ sql }) => normalizeSql(sql))

      const tagReadIndex = queries.findIndex(
        (sql) =>
          sql.startsWith('select statusid, name from tags') &&
          sql.includes('statusid in')
      )
      const beginIndex = queries.findLastIndex(
        (sql, index) => index < tagReadIndex && sql.startsWith('begin')
      )
      const commitIndex = queries.findIndex(
        (sql, index) => index > tagReadIndex && sql.startsWith('commit')
      )

      expect(beginIndex).toBeGreaterThanOrEqual(0)
      expect(tagReadIndex).toBeGreaterThan(beginIndex)
      expect(commitIndex).toBeGreaterThan(tagReadIndex)
    } finally {
      await database.destroy()
    }
  })

  it('refreshes hashtag search aggregates when deleting actor data', async () => {
    const testDb = createTestDatabase()
    const { database } = testDb
    const actorId = 'https://remote.test/users/alice'
    const statusId = `${actorId}/statuses/actor-delete-hashtag`

    try {
      await testDb.prepare()
      await database.migrate()
      await createSearchActor(database, {
        id: actorId,
        username: 'alice'
      })
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'Actor deletion hashtag day',
        createdAt: 1
      })
      await database.createTag({
        statusId,
        type: 'hashtag',
        name: '#Cleanup',
        value: 'https://remote.test/tags/cleanup'
      })

      await expect(
        database.searchHashtags({
          q: 'cleanup',
          limit: 10
        })
      ).resolves.toHaveLength(1)

      await database.deleteActorData({ actorId })

      await expect(
        database.searchHashtags({
          q: 'cleanup',
          limit: 10
        })
      ).resolves.toEqual([])
    } finally {
      await database.destroy()
    }
  })

  it('refreshes deleted actor hashtag search aggregates after actor data commits', async () => {
    const testDb = createTestDatabase()
    const { database } = testDb
    const actorId = 'https://remote.test/users/alice'
    const statusId = `${actorId}/statuses/actor-delete-commit-hashtag`

    try {
      await testDb.prepare()
      await database.migrate()
      await createSearchActor(database, {
        id: actorId,
        username: 'alice'
      })
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'Actor deletion commit hashtag day',
        createdAt: 1
      })
      await database.createTag({
        statusId,
        type: 'hashtag',
        name: '#CommitCleanup',
        value: 'https://remote.test/tags/commitcleanup'
      })

      const queries = (
        await testDb.captureQueries(async () => {
          await database.deleteActorData({ actorId })
        })
      ).map(({ bindings, sql }) => ({ bindings, sql: normalizeSql(sql) }))

      const actorCommitIndex = queries.findIndex((query) =>
        query.sql.startsWith('commit')
      )
      const hashtagSearchWriteIndex = queries.findIndex(
        (query) =>
          query.sql.includes('search_documents') &&
          (query.sql.startsWith('insert') || query.sql.startsWith('delete')) &&
          query.bindings.includes('hashtag')
      )

      expect(actorCommitIndex).toBeGreaterThanOrEqual(0)
      expect(hashtagSearchWriteIndex).toBeGreaterThan(actorCommitIndex)
    } finally {
      await database.destroy()
    }
  })
})
