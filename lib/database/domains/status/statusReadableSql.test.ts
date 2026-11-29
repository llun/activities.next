import {
  primaryActorId,
  replyAuthorId
} from '@/lib/database/domains/status/statusTestHelpers'
import { actorVisibleStatusIds } from '@/lib/database/kysely/visibility/actorVisible'
import { potentiallyReadableStatus } from '@/lib/database/kysely/visibility/potentiallyReadable'
import {
  publiclyReadableStatus,
  publiclyReadableStatusIds
} from '@/lib/database/kysely/visibility/publiclyReadable'
import { createCompileOnlyDb } from '@/lib/database/testing/compileOnlyDb'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { seedDatabase } from '@/lib/stub/database'
import { StatusNote, StatusType } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { getHashFromString } from '@/lib/utils/getHashFromString'

describe('StatusDatabase readable status SQL', () => {
  describe('public readable status SQL', () => {
    it('stores reply hashes for created replies', async () => {
      const testDb = createTestDatabase({ backend: 'sqlite' })
      const { db, database: sqlDatabase } = testDb

      try {
        await sqlDatabase.migrate()

        const reply = 'https://remote.test/users/alice/statuses/1'
        const noteId = `${replyAuthorId}/statuses/reply-hash-note`
        const pollId = `${replyAuthorId}/statuses/reply-hash-poll`

        await sqlDatabase.createNote({
          id: noteId,
          url: noteId,
          actorId: replyAuthorId,
          text: 'Reply hash note',
          to: [],
          cc: [],
          reply
        })
        await sqlDatabase.createPoll({
          id: pollId,
          url: pollId,
          actorId: replyAuthorId,
          text: 'Reply hash poll',
          to: [],
          cc: [],
          reply,
          choices: ['Yes', 'No'],
          endAt: Date.now()
        })

        await expect(
          db
            .selectFrom('statuses')
            .select(['id', 'replyHash'])
            .where('id', 'in', [noteId, pollId])
            .orderBy('id', 'asc')
            .execute()
        ).resolves.toEqual([
          { id: noteId, replyHash: getHashFromString(reply) },
          { id: pollId, replyHash: getHashFromString(reply) }
        ])
      } finally {
        await testDb.destroy()
      }
    })

    it('uses reply hashes for recipientless parent URL visibility lookups', async () => {
      const testDb = createTestDatabase({ backend: 'sqlite' })
      const { db, database: sqlDatabase } = testDb

      try {
        await sqlDatabase.migrate()

        const visibleActorId = 'https://local.test/users/visible'
        const replyActorId = 'https://remote.test/users/reply'
        const parentStatusId = `${visibleActorId}/statuses/reply-hash-parent`
        const parentStatusUrl = `${parentStatusId}/canonical`
        const replyStatusId = `${replyActorId}/statuses/reply-hash-child`

        const parent = await sqlDatabase.createNote({
          id: parentStatusId,
          url: parentStatusUrl,
          actorId: visibleActorId,
          text: 'Reply hash parent',
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: [],
          reply: ''
        })
        await sqlDatabase.createNote({
          id: replyStatusId,
          url: replyStatusId,
          actorId: replyActorId,
          text: 'Reply hash child',
          to: [],
          cc: [],
          reply: (parent as StatusNote).url
        })
        await db
          .updateTable('statuses')
          .set({ replyHash: null })
          .where('id', '=', replyStatusId)
          .execute()

        const results = await sqlDatabase.getStatusesByIds({
          statusIds: [replyStatusId],
          visibleToActorId: visibleActorId
        })

        expect(results).toEqual([])
      } finally {
        await testDb.destroy()
      }
    })

    it('includes publicly readable legacy Announces that only store the target in content', async () => {
      // getRebloggedBy runs on Kysely; this one reaches PostgreSQL too.
      const testDb = createTestDatabase()
      const { database: sqlDatabase, db, prepare } = testDb

      try {
        await prepare()
        await sqlDatabase.migrate()
        await seedDatabase(sqlDatabase)

        const statusId = `${primaryActorId}/statuses/legacy-reblog-target`
        await sqlDatabase.createNote({
          id: statusId,
          url: statusId,
          actorId: primaryActorId,
          text: 'Public target for legacy reblog',
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: []
        })

        const legacyAnnounceId = `${replyAuthorId}/statuses/legacy-reblog`
        const createdAt = new Date('2024-04-01T00:00:00.000Z')
        await db
          .insertInto('statuses')
          .values({
            id: legacyAnnounceId,
            url: null,
            urlHash: null,
            actorId: replyAuthorId,
            type: StatusType.enum.Announce,
            reply: '',
            content: statusId,
            originalStatusId: null,
            createdAt,
            updatedAt: createdAt
          })
          .execute()
        await db
          .insertInto('recipients')
          .values({
            id: crypto.randomUUID(),
            statusId: legacyAnnounceId,
            actorId: ACTIVITY_STREAM_PUBLIC,
            type: 'to',
            createdAt,
            updatedAt: createdAt
          })
          .execute()

        await expect(
          sqlDatabase.getRebloggedBy({
            statusId,
            limit: 40,
            visibleToActorId: null
          })
        ).resolves.toEqual([
          {
            actorId: replyAuthorId,
            statusId: legacyAnnounceId
          }
        ])
      } finally {
        await testDb.destroy()
      }
    })

    it('resolves a boost through originalStatusId when content disagrees', async () => {
      // The `20260517000000_add_status_original_status_id` migration
      // backfilled `originalStatusId` by JSON-parsing `content` and writing out
      // the `.url` or `.id` it found, leaving `content` holding the raw body.
      // Migrated rows therefore carry two different non-null strings and only
      // `originalStatusId` names the boosted status — which is why the pointer
      // is `COALESCE("originalStatusId", content)` and not the other way round.
      // `createAnnounce` always writes the two identically, so only a
      // hand-written row can tell the two orders apart.
      const testDb = createTestDatabase({ backend: 'sqlite' })
      const { db, database: sqlDatabase } = testDb

      try {
        await sqlDatabase.migrate()
        await seedDatabase(sqlDatabase)

        const publicTargetId = `${primaryActorId}/statuses/divergent-public`
        const privateTargetId = `${primaryActorId}/statuses/divergent-private`
        await sqlDatabase.createNote({
          id: publicTargetId,
          url: publicTargetId,
          actorId: primaryActorId,
          text: 'Public divergent target',
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: []
        })
        await sqlDatabase.createNote({
          id: privateTargetId,
          url: privateTargetId,
          actorId: primaryActorId,
          text: 'Private divergent target',
          to: [`${primaryActorId}/followers`],
          cc: []
        })

        const insertPublicAnnounce = async ({
          id,
          originalStatusId,
          content
        }: {
          id: string
          originalStatusId: string
          content: string
        }) => {
          const createdAt = new Date('2024-05-01T00:00:00.000Z')
          await db
            .insertInto('statuses')
            .values({
              id,
              url: null,
              urlHash: null,
              actorId: replyAuthorId,
              type: StatusType.enum.Announce,
              reply: '',
              content,
              originalStatusId,
              createdAt,
              updatedAt: createdAt
            })
            .execute()
          await db
            .insertInto('recipients')
            .values({
              id: crypto.randomUUID(),
              statusId: id,
              actorId: ACTIVITY_STREAM_PUBLIC,
              type: 'to',
              createdAt,
              updatedAt: createdAt
            })
            .execute()
        }

        const before = await sqlDatabase.getActorStatusesCount({
          actorId: replyAuthorId,
          publicOnly: true
        })

        // originalStatusId names the private status, so this boost is not
        // publicly readable. Reading `content` first would resolve the public
        // one and count it.
        await insertPublicAnnounce({
          id: `${replyAuthorId}/statuses/divergent-hidden`,
          originalStatusId: privateTargetId,
          content: publicTargetId
        })
        await expect(
          sqlDatabase.getActorStatusesCount({
            actorId: replyAuthorId,
            publicOnly: true
          })
        ).resolves.toBe(before)

        // And the mirror: originalStatusId names the public status, so this one
        // counts even though `content` points somewhere unreadable.
        await insertPublicAnnounce({
          id: `${replyAuthorId}/statuses/divergent-visible`,
          originalStatusId: publicTargetId,
          content: privateTargetId
        })
        await expect(
          sqlDatabase.getActorStatusesCount({
            actorId: replyAuthorId,
            publicOnly: true
          })
        ).resolves.toBe(before + 1)
      } finally {
        await testDb.destroy()
      }
    })

    it('keeps a boosted reply out of the public replies count', async () => {
      // `getStatusRepliesCount`'s `whereNot('type', Announce)` filters the
      // REPLY row, and is not redundant with the readability predicate: an
      // Announce whose boosted original is a public Note is publicly readable,
      // so only the outer filter keeps it out of a reply count. That held when
      // the filter was the readable-ids subquery (whose `type` was the resolved
      // original's, a different row again) and still holds now that
      // `getStatusRepliesCount` uses the correlated
      // `publiclyReadableStatus`. `createAnnounce` always writes
      // `reply: ''`, so no number anyone can observe moves if that filter
      // goes — only a hand-written row pins the invariant.
      const testDb = createTestDatabase({ backend: 'sqlite' })
      const { db, database: sqlDatabase } = testDb

      try {
        await sqlDatabase.migrate()
        await seedDatabase(sqlDatabase)

        const parentId = `${primaryActorId}/statuses/boosted-reply-parent`
        await sqlDatabase.createNote({
          id: parentId,
          url: parentId,
          actorId: primaryActorId,
          text: 'Parent of a boosted reply',
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: []
        })
        await sqlDatabase.createNote({
          id: `${replyAuthorId}/statuses/boosted-reply-child`,
          url: `${replyAuthorId}/statuses/boosted-reply-child`,
          actorId: replyAuthorId,
          text: 'A real reply',
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: [],
          reply: parentId
        })

        // An Announce carrying the parent's id, but also pointing `reply` at
        // it. It resolves to a publicly readable Note, so the subquery returns
        // it; it is still a boost, not a reply.
        const boostedReplyId = `${replyAuthorId}/statuses/boosted-reply-announce`
        const createdAt = new Date('2024-06-01T00:00:00.000Z')
        await db
          .insertInto('statuses')
          .values({
            id: boostedReplyId,
            url: null,
            urlHash: null,
            actorId: replyAuthorId,
            type: StatusType.enum.Announce,
            reply: parentId,
            content: parentId,
            originalStatusId: parentId,
            createdAt,
            updatedAt: createdAt
          })
          .execute()
        await db
          .insertInto('recipients')
          .values({
            id: crypto.randomUUID(),
            statusId: boostedReplyId,
            actorId: ACTIVITY_STREAM_PUBLIC,
            type: 'to',
            createdAt,
            updatedAt: createdAt
          })
          .execute()

        await expect(
          sqlDatabase.getStatusRepliesCount({
            statusId: parentId,
            publicOnly: true
          })
        ).resolves.toBe(1)
      } finally {
        await testDb.destroy()
      }
    })

    it('keeps a Bluesky reply out of the public replies, but shows it to a signed-in viewer', async () => {
      // A Bluesky reply under a local post is stored as a public-addressed row
      // with network='bluesky' (storeBlueskyPostView maps a cross-post parent
      // to the local status). Signed-out reads must not count or return it,
      // and it must not crowd a real public reply out of a limited page.
      const testDb = createTestDatabase({ backend: 'sqlite' })
      const { db, database: sqlDatabase } = testDb

      try {
        await sqlDatabase.migrate()
        await seedDatabase(sqlDatabase)

        const parentId = `${primaryActorId}/statuses/bluesky-reply-parent`
        await sqlDatabase.createNote({
          id: parentId,
          url: parentId,
          actorId: primaryActorId,
          text: 'Parent of a Bluesky reply',
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: []
        })

        const localReplyId = `${replyAuthorId}/statuses/local-reply`
        await sqlDatabase.createNote({
          id: localReplyId,
          url: localReplyId,
          actorId: replyAuthorId,
          text: 'A real public reply',
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: [],
          reply: parentId
        })

        const blueskyReplyId = `${replyAuthorId}/statuses/bluesky-reply`
        await sqlDatabase.createNote({
          id: blueskyReplyId,
          url: blueskyReplyId,
          actorId: replyAuthorId,
          text: 'A Bluesky reply',
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: [],
          reply: parentId
        })
        await db
          .updateTable('statuses')
          // Later than the local reply, so a page of one would return it first
          // if the public predicate let it through.
          .set({ network: 'bluesky', createdAt: new Date(Date.now() + 1000) })
          .where('id', '=', blueskyReplyId)
          .execute()

        await expect(
          sqlDatabase.getStatusRepliesCount({
            statusId: parentId,
            publicOnly: true
          })
        ).resolves.toBe(1)
        await expect(
          sqlDatabase.getStatusReplies({
            statusId: parentId,
            publicOnly: true,
            limit: 1
          })
        ).resolves.toEqual([expect.objectContaining({ id: localReplyId })])

        // A signed-in read (not publicOnly) still includes the Bluesky reply.
        const signedIn = await sqlDatabase.getStatusReplies({
          statusId: parentId,
          visibleToActorId: replyAuthorId
        })
        expect(signedIn.map((status) => status.id)).toEqual(
          expect.arrayContaining([localReplyId, blueskyReplyId])
        )
      } finally {
        await testDb.destroy()
      }
    })
  })

  describe('publiclyReadableStatus SQL', () => {
    // Compiles only: neither instance connects.
    const compile = (client: 'pg' | 'better-sqlite3') => {
      const db = createCompileOnlyDb(client === 'pg' ? 'pg' : 'sqlite')
      return db
        .selectFrom('statuses')
        .select('statuses.id')
        .where((eb) => publiclyReadableStatus(db, eb))
        .compile()
    }

    it.each([['pg' as const], ['better-sqlite3' as const]])(
      'inlines the Announce literal into the %s chain pointer',
      (client) => {
        // Inlined, so nothing bound sits inside the CASE: a bound value there
        // could swap places with another binding of the recursive term.
        const { sql, parameters } = compile(client)

        expect(sql).toContain(`= 'Announce' then coalesce(`)
        expect(sql.match(/then coalesce\(/g)).toHaveLength(3)
        // The three bound Announce values are the hop test, the chain's end
        // test and the outer row's own type test.
        expect(
          parameters.filter((value) => value === StatusType.enum.Announce)
        ).toHaveLength(3)
      }
    )

    it.each([['pg' as const], ['better-sqlite3' as const]])(
      'correlates the %s chain seed to the outer row through one pointer equality',
      (client) => {
        const { sql } = compile(client)
        const unquoted = sql.replace(/"/g, '')

        expect(unquoted.toLowerCase()).toContain(
          'with recursive announce_chain(id, type, originalpointer)'
        )
        expect(unquoted).toContain(
          "chain_seed.id = case when statuses.type = 'Announce' then " +
            'coalesce(statuses.originalStatusId, statuses.content) end'
        )
        expect(unquoted).toContain(
          'inner join announce_chain as chain_previous on chain_previous.originalPointer = chain_next.id'
        )
        // UNION, not UNION ALL, is what ends a boost cycle.
        expect(unquoted).toContain(' union ')
        expect(unquoted).not.toContain('union all')
        expect(unquoted).not.toContain('originalStatusId is null and')
      }
    )
  })

  describe('publiclyReadableStatusIds (the set form) SQL', () => {
    const targetActorId = 'https://llun.test/users/set-twin'

    // Compiles only: neither instance connects.
    const compile = (client: 'pg' | 'better-sqlite3') => {
      const db = createCompileOnlyDb(client === 'pg' ? 'pg' : 'sqlite')
      return publiclyReadableStatusIds(
        db,
        db
          .selectFrom('statuses')
          .select('statuses.id')
          .where('statuses.actorId', '=', targetActorId)
      ).compile()
    }

    it.each([['pg' as const], ['better-sqlite3' as const]])(
      'inlines the Announce literal into the %s chain pointer',
      (client) => {
        const { sql, parameters } = compile(client)

        expect(sql).toContain(`= 'Announce' then coalesce(`)
        expect(sql.match(/then coalesce\(/g)).toHaveLength(2)
        // The two bound Announce values are the hop test and the chain's end
        // test; the caller's target-set value is bound once, where the target
        // set reads it.
        expect(
          parameters.filter((value) => value === StatusType.enum.Announce)
        ).toHaveLength(2)
        expect(
          parameters.filter((value) => value === targetActorId)
        ).toHaveLength(1)
        expect(sql).not.toContain(`'${targetActorId}'`)
      }
    )

    it.each([['pg' as const], ['better-sqlite3' as const]])(
      'seeds the %s recursion with the target set and follows one pointer equality',
      (client) => {
        const { sql } = compile(client)
        const unquoted = sql.replace(/"/g, '')

        expect(unquoted).toContain(
          'with recursive publicly_readable_statuses(targetId, id, type, originalPointer)'
        )
        expect(unquoted).toContain(
          'from (select statuses.id from statuses where statuses.actorId = '
        )
        // The caller's target set seeds the recursion: it is read in the
        // first term, before the union that follows the chain.
        expect(unquoted.indexOf('statuses.actorId')).toBeLessThan(
          unquoted.indexOf(' union ')
        )
        expect(unquoted).toContain(
          'inner join statuses as target_statuses on target_statuses.id = target_status_ids.id'
        )
        expect(unquoted).toContain(
          'inner join publicly_readable_statuses as readable_statuses on readable_statuses.originalPointer = original_statuses.id'
        )
        // Each row carries the target it started from; that is the answer.
        expect(unquoted).toContain(
          'select publicly_readable_statuses.targetId as id from publicly_readable_statuses'
        )
        // UNION, not UNION ALL, is what ends a boost cycle.
        expect(unquoted).toContain(' union ')
        expect(unquoted).not.toContain('union all')
        expect(unquoted).not.toContain('originalStatusId is null and')
      }
    )
  })

  // Decision 3 opts a signed-out profile read in to a hosted account's own
  // Bluesky posts. The default must stay the SQL every measurement in the
  // guide was taken on, byte for byte, and the opted-in SQL must differ from
  // it only by the outer row's network test. Placeholders are normalised to
  // `?` so one string pins both backends.
  describe('the hosted Bluesky option (decision 3)', () => {
    const normalize = (sql: string) => sql.replace(/\$\d+/g, '?')
    const DEFAULT_CORRELATED =
      'select "statuses"."id" from "statuses" where ("statuses"."network" is ' +
      'null and exists (select 1 as "one" from "recipients" where "recipients' +
      '"."statusId" = "statuses"."id" and "recipients"."actorId" in (?, ?)) a' +
      'nd (not "statuses"."type" = ? or exists (with recursive "announce_chai' +
      'n"("id", "type", "originalPointer") as (select "chain_seed"."id", "cha' +
      'in_seed"."type", case when "chain_seed"."type" = \'Announce\' then coale' +
      'sce("chain_seed"."originalStatusId", "chain_seed"."content") end as "o' +
      'riginalPointer" from "statuses" as "chain_seed" where "chain_seed"."id' +
      '" = case when "statuses"."type" = \'Announce\' then coalesce("statuses".' +
      '"originalStatusId", "statuses"."content") end and "chain_seed"."networ' +
      'k" is null and exists (select 1 as "one" from "recipients" where "reci' +
      'pients"."statusId" = "chain_seed"."id" and "recipients"."actorId" in (' +
      '?, ?)) union select "chain_next"."id", "chain_next"."type", case when ' +
      '"chain_next"."type" = \'Announce\' then coalesce("chain_next"."originalS' +
      'tatusId", "chain_next"."content") end as "originalPointer" from "statu' +
      'ses" as "chain_next" inner join "announce_chain" as "chain_previous" o' +
      'n "chain_previous"."originalPointer" = "chain_next"."id" where "chain_' +
      'previous"."type" = ? and "chain_next"."network" is null and exists (se' +
      'lect 1 as "one" from "recipients" where "recipients"."statusId" = "cha' +
      'in_next"."id" and "recipients"."actorId" in (?, ?))) select 1 as "one"' +
      ' from "announce_chain" where not "announce_chain"."type" = ?)))'
    const DEFAULT_ACTOR_SET =
      'select "id" from "attachments" where "attachments"."statusId" in (with' +
      ' recursive "publicly_readable_statuses"("targetId", "id", "type", "ori' +
      'ginalPointer") as (select "target_statuses"."id" as "targetId", "targe' +
      't_statuses"."id", "target_statuses"."type", case when "target_statuses' +
      '"."type" = \'Announce\' then coalesce("target_statuses"."originalStatusI' +
      'd", "target_statuses"."content") end as "originalPointer" from (select' +
      ' "statuses"."id" from "statuses" where "statuses"."actorId" = ?) as "t' +
      'arget_status_ids" inner join "statuses" as "target_statuses" on "targe' +
      't_statuses"."id" = "target_status_ids"."id" where "target_statuses"."i' +
      'd" in (select "recipients"."statusId" from "recipients" where "recipie' +
      'nts"."actorId" in (?, ?)) and "target_statuses"."network" is null unio' +
      'n select "readable_statuses"."targetId", "original_statuses"."id", "or' +
      'iginal_statuses"."type", case when "original_statuses"."type" = \'Annou' +
      'nce\' then coalesce("original_statuses"."originalStatusId", "original_s' +
      'tatuses"."content") end as "originalPointer" from "statuses" as "origi' +
      'nal_statuses" inner join "publicly_readable_statuses" as "readable_sta' +
      'tuses" on "readable_statuses"."originalPointer" = "original_statuses".' +
      '"id" where "readable_statuses"."type" = ? and "original_statuses"."net' +
      'work" is null and "original_statuses"."id" in (select "recipients"."st' +
      'atusId" from "recipients" where "recipients"."actorId" in (?, ?))) sel' +
      'ect "publicly_readable_statuses"."targetId" as "id" from "publicly_rea' +
      'dable_statuses" where "publicly_readable_statuses"."type" <> ?)'
    // The author is the row's own `actorId`, or, where every row is one
    // actor's (the set form), that actor bound once: an uncorrelated probe.
    const hostedDisjunct = (table: string, author: string) =>
      `("${table}"."network" is null or ("${table}"."network" = ? and "${table}"."type" <> ? and exists (select 1 as "one" from "actors" as "hosted_author" where "hosted_author"."id" = ${author} and "hosted_author"."network" = ? and "hosted_author"."accountId" is not null)))`

    const correlated = (
      client: 'pg' | 'sqlite',
      options?: { includeHostedBluesky?: boolean }
    ) => {
      const db = createCompileOnlyDb(client)
      return db
        .selectFrom('statuses')
        .select('statuses.id')
        .where((eb) => publiclyReadableStatus(db, eb, options))
        .compile()
    }
    const actorSet = (
      client: 'pg' | 'sqlite',
      includeHostedBluesky?: boolean
    ) => {
      const db = createCompileOnlyDb(client)
      return db
        .selectFrom('attachments')
        .select('id')
        .where(
          'attachments.statusId',
          'in',
          actorVisibleStatusIds(db, 'https://x.test/users/a', {
            publicOnly: true,
            includeHostedBluesky
          })!
        )
        .compile()
    }

    it.each([['pg' as const], ['sqlite' as const]])(
      'leaves the default %s SQL byte-identical',
      (client) => {
        expect(normalize(correlated(client).sql)).toBe(DEFAULT_CORRELATED)
        expect(
          normalize(correlated(client, { includeHostedBluesky: false }).sql)
        ).toBe(DEFAULT_CORRELATED)
        expect(normalize(actorSet(client).sql)).toBe(DEFAULT_ACTOR_SET)
        expect(normalize(actorSet(client, false).sql)).toBe(DEFAULT_ACTOR_SET)
      }
    )

    it.each([['pg' as const], ['sqlite' as const]])(
      'opts the %s outer row in to a hosted account post, and nothing else',
      (client) => {
        const optedIn = correlated(client, { includeHostedBluesky: true })
        expect(normalize(optedIn.sql)).toBe(
          DEFAULT_CORRELATED.replace(
            '("statuses"."network" is null and ',
            `(${hostedDisjunct('statuses', '"statuses"."actorId"')} and `
          )
        )
        // The disjunct's values come first; the chain still refuses every
        // Bluesky hop, so a boost of a Bluesky post never passes.
        expect(optedIn.parameters.slice(0, 3)).toEqual([
          'bluesky',
          StatusType.enum.Announce,
          'bluesky'
        ])
        expect(normalize(actorSet(client, true).sql)).toBe(
          DEFAULT_ACTOR_SET.replace(
            ' and "target_statuses"."network" is null union ',
            ` and ${hostedDisjunct('target_statuses', '?')} union `
          )
        )
      }
    )
  })

  describe('potentially readable status SQL', () => {
    it('quotes camelCase identifiers in PostgreSQL follower audience checks', async () => {
      // Compiles only: the instance never connects. getStatusesByIds and the
      // feeds filter through this predicate.
      const db = createCompileOnlyDb('pg')
      const { sql } = db
        .selectFrom('statuses')
        .selectAll()
        .where('id', 'in', [`${primaryActorId}/statuses/postgres-readable`])
        .where((eb) => potentiallyReadableStatus(db, eb, replyAuthorId))
        .compile()

      expect(sql).toContain(
        '"followers_recipients"."statusId" = "statuses"."id"'
      )
      expect(sql).toContain('"follows"."targetActorId" = "statuses"."actorId"')
      expect(sql).toContain(
        '"followers_recipients"."actorId" = "statuses"."actorId" || \'/followers\''
      )
      expect(sql).toContain(
        '"followers_recipients"."actorId" = "status_actors"."settings"::jsonb ->> \'followersUrl\''
      )
    })
  })
})
