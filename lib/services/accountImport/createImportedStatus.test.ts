import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { createImportedStatus } from '@/lib/services/accountImport/createImportedStatus'
import type { ImportedStatusInput } from '@/lib/services/accountImport/mappers/types'
import { getMastodonStatus } from '@/lib/services/mastodon/getMastodonStatus'
import { getMastodonStatusEdits } from '@/lib/services/mastodon/getMastodonStatusEdits'
import { seedDatabase } from '@/lib/stub/database'
import { DatabaseSeed } from '@/lib/stub/scenarios/database'
import type { Actor } from '@/lib/types/domain/actor'
import { StatusNote, StatusType } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { getISOTimeUTC } from '@/lib/utils/getISOTimeUTC'

const queueMock = vi.hoisted(() => {
  const publish = vi.fn()
  const getQueue = vi.fn(() => ({ publish }))
  return { getQueue, publish }
})

vi.mock('@/lib/services/queue', () => ({ getQueue: queueMock.getQueue }))

const published = Date.parse('2024-02-03T04:05:06.000Z')
const makeInput = (
  publicId: string,
  overrides: Partial<ImportedStatusInput> = {}
): ImportedStatusInput => ({
  sourceId: `https://archive.test/users/owner/statuses/${publicId}`,
  sourceUrl: null,
  publicId,
  published,
  visibility: 'public',
  to: [ACTIVITY_STREAM_PUBLIC],
  cc: ['https://local.test/users/owner/followers'],
  text: 'current version',
  summary: null,
  sensitive: false,
  language: null,
  replyToStatusId: null,
  externalReplyUri: null,
  quoteSourceId: null,
  quoteStatusId: null,
  quoteApprovalPolicy: 'public',
  tags: [],
  attachments: [],
  poll: null,
  pinned: false,
  edits: [],
  ...overrides
})

describe('createImportedStatus', () => {
  const { database, db, prepare, destroy } = createTestDatabase({
    backend: 'sqlite'
  })
  let actor: Actor
  let otherActorId: string

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    actor = (await database.getActorFromId({
      id: DatabaseSeed.actors.primary.id
    })) as Actor
    otherActorId = DatabaseSeed.actors.replyAuthor.id
  }, 30_000)

  afterAll(async () => {
    await destroy()
  })

  beforeEach(() => {
    queueMock.getQueue.mockClear()
    queueMock.publish.mockClear()
  })

  const sideEffectCounts = async () => ({
    timelines: (await db.selectFrom('timelines').selectAll().execute()).length,
    notifications: (await db.selectFrom('notifications').selectAll().execute())
      .length,
    federatedTimeline: (
      await db.selectFrom('federated_timeline').selectAll().execute()
    ).length,
    queueJobs: (await db.selectFrom('queue_jobs').selectAll().execute()).length,
    linkPreviews: (
      await db.selectFrom('status_link_previews').selectAll().execute()
    ).length
  })

  it('writes quietly, stores edits and pins, drops foreign quotes and unknown emoji, and is idempotent', async () => {
    const externalQuoteId = `${otherActorId}/statuses/account-import-quote-target`
    await database.createNote({
      id: externalQuoteId,
      url: externalQuoteId,
      actorId: otherActorId,
      text: 'someone else status',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: []
    })
    const before = await sideEffectCounts()
    const input = makeInput('018d0000-0000-7000-8000-000000000001', {
      pinned: true,
      quoteSourceId: externalQuoteId,
      quoteStatusId: externalQuoteId,
      tags: [
        {
          type: 'hashtag',
          name: '#archive',
          value: 'https://archive.test/tags/archive'
        },
        {
          type: 'mention',
          name: '@someone@elsewhere.test',
          value: 'https://elsewhere.test/users/someone'
        },
        {
          type: 'emoji',
          name: ':missing_local_emoji:',
          value: 'https://archive.test/emoji.png'
        }
      ],
      edits: [
        {
          text: 'old version',
          summary: null,
          sensitive: false,
          attachments: null,
          pollOptions: null,
          supersededAt: published + 1
        },
        {
          text: 'middle version',
          summary: null,
          sensitive: false,
          attachments: null,
          pollOptions: null,
          supersededAt: published + 2
        }
      ]
    })

    const created = await createImportedStatus(database, actor, input)
    expect(created).toMatchObject({
      createdUnsent: true,
      createdAt: published,
      text: 'current version',
      type: StatusType.enum.Note
    })

    const history = await db
      .selectFrom('status_history')
      .selectAll()
      .where('statusId', '=', created.id)
      .execute()
    expect(history).toHaveLength(2)
    const revisions = history.map((item) =>
      typeof item.data === 'string' ? JSON.parse(item.data) : item.data
    )
    expect(revisions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: 'old version' }),
        expect.objectContaining({ text: 'middle version' })
      ])
    )

    // The archived edit times survive into the Mastodon API: the edit
    // timeline carries them, and edited_at is the newest supersede time.
    const edits = await getMastodonStatusEdits(
      database,
      created as StatusNote,
      actor.id
    )
    expect(edits.map((edit) => edit.created_at)).toEqual([
      getISOTimeUTC(published),
      getISOTimeUTC(published + 1),
      getISOTimeUTC(published + 2)
    ])
    expect(edits[0].content).toContain('old version')
    expect(edits[1].content).toContain('middle version')
    expect(edits[2].content).toContain('current version')
    const mastodonStatus = await getMastodonStatus(
      database,
      created as StatusNote,
      actor.id
    )
    expect(mastodonStatus?.edited_at).toBe(getISOTimeUTC(published + 2))

    const tags = await database.getTags({ statusId: created.id })
    expect(tags.map((tag) => tag.type)).toEqual(
      expect.arrayContaining(['hashtag', 'mention'])
    )
    expect(tags.some((tag) => tag.name.includes('missing_local_emoji'))).toBe(
      false
    )
    expect(await database.getStatusQuote({ statusId: created.id })).toBeNull()
    expect(
      await db
        .selectFrom('status_pins')
        .selectAll()
        .where('statusId', '=', created.id)
        .execute()
    ).toHaveLength(1)
    expect(await sideEffectCounts()).toEqual(before)
    expect(queueMock.getQueue).not.toHaveBeenCalled()
    expect(queueMock.publish).not.toHaveBeenCalled()

    const replay = await createImportedStatus(database, actor, input)
    expect(replay).toMatchObject({
      id: created.id,
      publicId: input.publicId,
      text: 'current version',
      updatedAt: created.updatedAt
    })
    expect(
      await db
        .selectFrom('status_history')
        .selectAll()
        .where('statusId', '=', created.id)
        .execute()
    ).toHaveLength(2)
    expect(await sideEffectCounts()).toEqual(before)
  })

  it('creates polls already closed at the published timestamp', async () => {
    const input = makeInput('018d0000-0000-7000-8000-000000000002', {
      text: 'poll question',
      poll: {
        pollType: 'oneOf',
        choices: [
          { title: 'yes', totalVotes: 7 },
          { title: 'no', totalVotes: 3 }
        ],
        endAt: published + 60_000,
        hideTotals: false
      }
    })
    const status = await createImportedStatus(database, actor, input)
    expect(status.type).toBe(StatusType.enum.Poll)
    if (status.type === StatusType.enum.Poll) {
      expect(status.endAt).toBe(published)
      expect(status.choices.map((choice) => choice.title)).toEqual([
        'yes',
        'no'
      ])
    }
    expect(queueMock.getQueue).not.toHaveBeenCalled()
    expect(queueMock.publish).not.toHaveBeenCalled()
  })

  it('imports under a fresh publicId when another actor already owns the deterministic one', async () => {
    const publicId = '018d0000-0000-7000-8000-000000000003'
    const otherStatus = await database.createNote({
      id: `${otherActorId}/statuses/import-collision`,
      url: `${otherActorId}/statuses/import-collision`,
      actorId: otherActorId,
      publicId,
      text: 'someone else status',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: []
    })
    const otherRowBefore = await database.getStatus({
      statusId: otherStatus.id
    })

    const created = await createImportedStatus(
      database,
      actor,
      makeInput(publicId)
    )
    // A fresh random UUIDv7, not the contested deterministic id, and never
    // the other actor's row.
    expect(created.id).not.toBe(otherStatus.id)
    expect(created.actorId).toBe(actor.id)
    expect(created.publicId).not.toBe(publicId)
    expect(created.publicId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    )
    expect(
      await database.getStatusFromPublicId({
        publicId: created.publicId as string,
        currentActorId: actor.id
      })
    ).toMatchObject({ id: created.id, actorId: actor.id })
    // The other actor's row is untouched.
    expect(await database.getStatus({ statusId: otherStatus.id })).toEqual(
      otherRowBefore
    )
    expect(queueMock.getQueue).not.toHaveBeenCalled()
    expect(queueMock.publish).not.toHaveBeenCalled()
  })

  it('stores a kept foreign reply parent as data without fetching it', async () => {
    const externalReplyUri = 'https://elsewhere.test/users/someone/statuses/99'
    const created = await createImportedStatus(
      database,
      actor,
      makeInput('018d0000-0000-7000-8000-000000000004', {
        externalReplyUri
      })
    )

    const row = await db
      .selectFrom('statuses')
      .select('reply')
      .where('id', '=', created.id)
      .executeTakeFirst()
    expect(row?.reply).toBe(externalReplyUri)
    expect(queueMock.getQueue).not.toHaveBeenCalled()
    expect(queueMock.publish).not.toHaveBeenCalled()
  })

  it('leaves no partial status behind when a dependent write fails mid-way', async () => {
    const statusesBefore = (
      await db
        .selectFrom('statuses')
        .select('id')
        .where('actorId', '=', actor.id)
        .execute()
    ).map((row) => row.id)
    vi.spyOn(database, 'createTag').mockRejectedValueOnce(
      new Error('tag write exploded')
    )

    await expect(
      createImportedStatus(
        database,
        actor,
        makeInput('018d0000-0000-7000-8000-000000000005', {
          tags: [
            {
              type: 'hashtag',
              name: '#rollback',
              value: 'https://archive.test/tags/rollback'
            }
          ]
        })
      )
    ).rejects.toThrow('tag write exploded')

    const statusesAfter = await db
      .selectFrom('statuses')
      .select('id')
      .where('actorId', '=', actor.id)
      .execute()
    expect(statusesAfter.map((row) => row.id).sort()).toEqual(
      [...statusesBefore].sort()
    )
    const danglingTags = await db
      .selectFrom('tags')
      .select('statusId')
      .where('name', '=', '#rollback')
      .execute()
    expect(danglingTags).toHaveLength(0)
  })

  it('stores each hashtag once and leaves out one no page could show', async () => {
    const hashtag = (name: string) => ({
      type: 'hashtag' as const,
      name,
      value: ''
    })
    const created = await createImportedStatus(
      database,
      actor,
      makeInput('018d0000-0000-7000-8000-000000000015', {
        tags: [
          hashtag('#Kr\u00e4he'),
          hashtag('#kra\u0308he'),
          // As this app exports it: the marks are part of the shown name.
          hashtag('#हिन्दी'),
          hashtag('#foo-bar'),
          // Fits the column, but its key is 18 times as long.
          hashtag(`#${'\ufdfa'.repeat(100)}`),
          hashtag('#123')
        ]
      })
    )
    const tags = await database.getTags({ statusId: created.id })
    expect(tags.map((tag) => tag.name).sort()).toEqual(
      ['#Kr\u00e4he', '#foobar', '#हिन्दी'].sort()
    )
  })

  it('discards a status a crash left half-written and writes it again fully', async () => {
    const publicId = '018d0000-0000-7000-8000-000000000006'
    const media = await database.createMedia({
      actorId: actor.id,
      original: {
        path: '/tests/r2code-partial.png',
        bytes: 8,
        mimeType: 'image/png',
        metaData: { width: 1, height: 1 }
      }
    })
    const input = makeInput(publicId, {
      tags: [
        {
          type: 'hashtag',
          name: '#partial',
          value: 'https://archive.test/tags/partial'
        }
      ],
      attachments: [
        {
          mediaId: String(media!.id),
          sourceUrl: 'https://archive.test/media/r2code-partial.png',
          mediaType: 'image/png',
          name: 'Partial image',
          width: 1,
          height: 1,
          thumbnailUrl: null
        }
      ]
    })
    // The crash: the process died right after the note row was written, so
    // no tag or attachment ever landed and the item never reached done.
    const partial = await createImportedStatus(database, actor, {
      ...input,
      tags: [],
      attachments: [],
      edits: []
    })
    expect(
      await db
        .selectFrom('tags')
        .selectAll()
        .where('statusId', '=', partial.id)
        .execute()
    ).toHaveLength(0)
    const accountImport = await database.createAccountImport({
      id: 'import-partial-status',
      accountId: actor.account!.id,
      actorId: actor.id,
      options: '{}'
    })
    await database.upsertAccountImportItems({
      importId: accountImport.id,
      actorId: actor.id,
      items: [{ kind: 'status', sourceId: input.sourceId, position: 1 }]
    })

    const retried = await createImportedStatus(database, actor, input)

    // The retry never marks the item done over the partial row: the row is
    // discarded and written again with its tags and attachments.
    expect(retried.id).toBe(partial.id)
    const tags = await database.getTags({ statusId: retried.id })
    expect(tags.map((tag) => tag.name)).toContain('#partial')
    const attachments = await db
      .selectFrom('attachments')
      .select('mediaId')
      .where('statusId', '=', retried.id)
      .execute()
    expect(attachments).toHaveLength(1)
    expect(String(attachments[0].mediaId)).toBe(String(media!.id))
  })

  it('keeps the route map flag an archive carries', async () => {
    const createImage = async (path: string) =>
      (await database.createMedia({
        actorId: actor.id,
        original: {
          path,
          bytes: 8,
          mimeType: 'image/webp',
          metaData: { width: 1, height: 1 }
        }
      }))!
    const map = await createImage('/tests/r2code-route-map.webp')
    const photo = await createImage('/tests/r2code-ride-photo.webp')
    const attachment = (mediaId: string, name: string) => ({
      mediaId,
      sourceUrl: `https://archive.test/media/${name}.webp`,
      mediaType: 'image/webp',
      name,
      width: 1,
      height: 1,
      thumbnailUrl: null
    })

    const status = await createImportedStatus(
      database,
      actor,
      makeInput('018d0000-0000-7000-8000-000000000007', {
        attachments: [
          { ...attachment(map.id, 'Loop around the lake'), isRouteMap: true },
          attachment(photo.id, 'Summit')
        ]
      })
    )

    const rows = await db
      .selectFrom('attachments')
      .select(['mediaId', 'isRouteMap'])
      .where('statusId', '=', status.id)
      .execute()
    expect(
      Object.fromEntries(
        rows.map((row) => [String(row.mediaId), Boolean(row.isRouteMap)])
      )
    ).toEqual({ [map.id]: true, [photo.id]: false })
  })
})
