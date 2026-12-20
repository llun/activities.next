import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { getCompatibleJSON } from '@/lib/database/utils/getCompatibleJSON'
import {
  blueskyPostId,
  blueskyQuoteFromEmbed,
  parseBlueskyPostView,
  quotedPostLinkParagraph,
  storeBlueskyPostView
} from '@/lib/services/bluesky/records'
import type { StatusNote } from '@/lib/types/domain/status'
import { BLUESKY_MODERATION_DID } from '@/lib/utils/blueskyLabels'
import { logger } from '@/lib/utils/logger'

const ALICE = `did:plc:${'a'.repeat(24)}`
const BOB = `did:plc:${'b'.repeat(24)}`
const CAROL = `did:plc:${'c'.repeat(24)}`

const postUri = (did: string, rkey: string) =>
  `at://${did}/app.bsky.feed.post/${rkey}`

const viewRecord = (
  did: string,
  rkey: string,
  text: string,
  extra: Record<string, unknown> = {}
) => ({
  $type: 'app.bsky.embed.record#viewRecord',
  uri: postUri(did, rkey),
  cid: `cid-${rkey}`,
  author: { did, handle: `${rkey}.bsky.social` },
  value: {
    $type: 'app.bsky.feed.post',
    text,
    createdAt: '2026-12-01T00:00:00.000Z'
  },
  indexedAt: '2026-12-01T00:00:00.000Z',
  ...extra
})

const quotePost = (
  did: string,
  rkey: string,
  embed: unknown,
  cid = `cid-${rkey}`
) => {
  const post = parseBlueskyPostView({
    uri: postUri(did, rkey),
    cid,
    author: { did, handle: 'alice.bsky.social' },
    record: {
      $type: 'app.bsky.feed.post',
      text: 'Look at this',
      createdAt: '2026-12-02T00:00:00.000Z'
    },
    embed
  })
  if (!post) throw new Error('unparsed post view')
  return post
}

describe('blueskyQuoteFromEmbed', () => {
  it('reads a quoted post and the post view it embeds', () => {
    const quote = blueskyQuoteFromEmbed({
      $type: 'app.bsky.embed.record#view',
      record: viewRecord(BOB, 'q1', 'Quoted words', { embeds: [] })
    })
    expect(quote).toMatchObject({
      quotedStatusId: blueskyPostId(BOB, 'q1'),
      state: 'accepted',
      quotedPost: { uri: postUri(BOB, 'q1'), embedKnown: true }
    })
  })

  it('reads the quote of a recordWithMedia view', () => {
    expect(
      blueskyQuoteFromEmbed({
        $type: 'app.bsky.embed.recordWithMedia#view',
        media: { $type: 'app.bsky.embed.images#view', images: [] },
        record: { record: viewRecord(BOB, 'q2', 'Quoted') }
      })
    ).toMatchObject({
      quotedStatusId: blueskyPostId(BOB, 'q2'),
      state: 'accepted',
      // No `embeds` key: the AppView stopped a level above it.
      quotedPost: { embedKnown: false }
    })
  })

  it.each([
    ['app.bsky.embed.record#viewNotFound', 'deleted'],
    ['app.bsky.embed.record#viewDetached', 'revoked'],
    ['app.bsky.embed.record#viewBlocked', 'accepted']
  ])('maps %s to a %s edge without a post', ($type, state) => {
    expect(
      blueskyQuoteFromEmbed({
        $type: 'app.bsky.embed.record#view',
        record: { $type, uri: postUri(BOB, 'gone') }
      })
    ).toEqual({
      quotedStatusId: blueskyPostId(BOB, 'gone'),
      state,
      quotedPost: null
    })
  })

  it('ignores quotes of anything but a post, and other embeds', () => {
    for (const embed of [
      undefined,
      { $type: 'app.bsky.embed.images#view', images: [] },
      {
        $type: 'app.bsky.embed.record#view',
        record: {
          $type: 'app.bsky.feed.defs#generatorView',
          uri: `at://${BOB}/app.bsky.feed.generator/hot`
        }
      },
      {
        $type: 'app.bsky.embed.record#view',
        record: {
          $type: 'app.bsky.embed.record#viewRecord',
          uri: `at://${BOB}/app.bsky.graph.list/l1`
        }
      },
      {
        $type: 'app.bsky.embed.record#view',
        record: { $type: 'app.bsky.embed.record#viewNotFound' }
      }
    ]) {
      expect(blueskyQuoteFromEmbed(embed)).toBeNull()
    }
  })

  it('keeps the edge but not a viewRecord whose author is not the uri owner', () => {
    expect(
      blueskyQuoteFromEmbed({
        $type: 'app.bsky.embed.record#view',
        record: {
          ...viewRecord(BOB, 'q3', 'Spoofed'),
          author: { did: CAROL, handle: 'carol.bsky.social' }
        }
      })
    ).toEqual({
      quotedStatusId: blueskyPostId(BOB, 'q3'),
      state: 'accepted',
      quotedPost: null
    })
  })
})

describe('storing Bluesky quotes', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  const getNote = async (statusId: string) =>
    (await database.getStatus({ statusId })) as StatusNote | null

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
  })

  afterAll(async () => {
    await database.destroy()
  })

  it('stores the quoted post and an accepted edge, and hides the link behind the card', async () => {
    const statusId = await storeBlueskyPostView(
      database,
      quotePost(ALICE, 's1', {
        $type: 'app.bsky.embed.record#view',
        record: viewRecord(BOB, 'b1', 'Quoted words', {
          embeds: [
            {
              $type: 'app.bsky.embed.images#view',
              images: [
                {
                  fullsize: 'https://cdn.bsky.app/img/full.jpg',
                  thumb: 'https://cdn.bsky.app/img/thumb.jpg',
                  alt: 'A heron'
                }
              ]
            }
          ]
        })
      })
    )
    const quotedStatusId = blueskyPostId(BOB, 'b1')
    expect(
      await database.getStatusQuote({ statusId: statusId! })
    ).toMatchObject({ quotedStatusId, state: 'accepted' })
    const status = await getNote(statusId!)
    expect(status?.text).toContain(quotedPostLinkParagraph(quotedStatusId))
    expect(status?.quote).toMatchObject({ quotedStatusId, state: 'accepted' })
    const quoted = await getNote(quotedStatusId)
    expect(quoted).toMatchObject({ text: '<p>Quoted words</p>' })
    expect(quoted?.attachments).toHaveLength(1)
  })

  it('gives the quoted post its own edge but does not store the post it quotes', async () => {
    await storeBlueskyPostView(
      database,
      quotePost(ALICE, 's2', {
        $type: 'app.bsky.embed.record#view',
        record: viewRecord(BOB, 'b2', 'Quoting Carol', {
          embeds: [
            {
              $type: 'app.bsky.embed.record#view',
              record: viewRecord(CAROL, 'c2', 'Carol says')
            }
          ]
        })
      })
    )
    expect(
      await database.getStatusQuote({ statusId: blueskyPostId(BOB, 'b2') })
    ).toMatchObject({
      quotedStatusId: blueskyPostId(CAROL, 'c2'),
      state: 'accepted'
    })
    expect(await getNote(blueskyPostId(CAROL, 'c2'))).toBeNull()
  })

  it("leaves a quoted post's edge alone when the AppView did not embed its embed", async () => {
    // b2 quotes c2 (stored above); met again two levels down, its embed is
    // unknown, which must not drop the edge.
    await storeBlueskyPostView(
      database,
      quotePost(ALICE, 's3', {
        $type: 'app.bsky.embed.record#view',
        record: viewRecord(BOB, 'b2', 'Quoting Carol')
      })
    )
    expect(
      await database.getStatusQuote({ statusId: blueskyPostId(BOB, 'b2') })
    ).toMatchObject({ quotedStatusId: blueskyPostId(CAROL, 'c2') })
  })

  it('moves the edge to revoked or deleted when the quote is detached or gone', async () => {
    const statusId = blueskyPostId(ALICE, 's4')
    const quotedStatusId = blueskyPostId(BOB, 'b4')
    await storeBlueskyPostView(
      database,
      quotePost(ALICE, 's4', {
        $type: 'app.bsky.embed.record#view',
        record: viewRecord(BOB, 'b4', 'Soon detached', { embeds: [] })
      })
    )
    await storeBlueskyPostView(
      database,
      quotePost(ALICE, 's4', {
        $type: 'app.bsky.embed.record#view',
        record: {
          $type: 'app.bsky.embed.record#viewDetached',
          uri: postUri(BOB, 'b4'),
          detached: true
        }
      })
    )
    expect(await database.getStatusQuote({ statusId })).toMatchObject({
      quotedStatusId,
      state: 'revoked'
    })
    await storeBlueskyPostView(
      database,
      quotePost(ALICE, 's4', {
        $type: 'app.bsky.embed.record#view',
        record: {
          $type: 'app.bsky.embed.record#viewNotFound',
          uri: postUri(BOB, 'b4'),
          notFound: true
        }
      })
    )
    expect(await database.getStatusQuote({ statusId })).toMatchObject({
      state: 'deleted'
    })
  })

  it.each([
    ['with the embed attribute', 0, 's5'],
    ['without it, as stored before that attribute', 1, 's5b']
  ])(
    'upgrades the link of a post stored before quote edges, %s',
    async (_name, form, rkey) => {
      const quotedStatusId = blueskyPostId(BOB, 'b5')
      const embed = {
        $type: 'app.bsky.embed.record#view',
        record: viewRecord(BOB, 'b5', 'Old quote', { embeds: [] })
      }
      const statusId = (await storeBlueskyPostView(
        database,
        quotePost(ALICE, rkey, embed)
      ))!
      // As it was stored before: the old paragraph and no edge.
      await database.setBlueskyPostQuote({ statusId, quote: null })
      // What older versions wrote, spelled out rather than taken from the
      // function under test.
      const legacy = [
        `<p data-bluesky-embed><a href="${quotedStatusId}" rel="nofollow noopener noreferrer" target="_blank">Quoted post</a></p>`,
        `<p><a href="${quotedStatusId}" rel="nofollow noopener noreferrer" target="_blank">Quoted post</a></p>`
      ][form]
      const status = await getNote(statusId)
      const legacyText = status!.text.replace(
        quotedPostLinkParagraph(quotedStatusId),
        legacy
      )
      expect(legacyText).toContain(legacy)
      const row = await testDb.db
        .selectFrom('statuses')
        .select('content')
        .where('id', '=', statusId)
        .executeTakeFirstOrThrow()
      const content = getCompatibleJSON<Record<string, unknown>>(
        row.content ?? {}
      )
      await testDb.db
        .updateTable('statuses')
        .set({ content: JSON.stringify({ ...content, text: legacyText }) })
        .where('id', '=', statusId)
        .execute()

      await storeBlueskyPostView(database, quotePost(ALICE, rkey, embed))
      const upgraded = await getNote(statusId)
      expect(upgraded?.text).toContain(quotedPostLinkParagraph(quotedStatusId))
      expect(upgraded?.text).not.toContain(legacy)
      expect(upgraded?.quote).toMatchObject({ quotedStatusId })
    }
  )

  it('stores one edge when the same new quote post is stored twice at once', async () => {
    const embed = {
      $type: 'app.bsky.embed.record#view',
      record: viewRecord(BOB, 'b7', 'Twice', { embeds: [] })
    }
    const errors = vi.spyOn(logger, 'error')
    const ids = await Promise.all([
      storeBlueskyPostView(database, quotePost(ALICE, 's7', embed)),
      storeBlueskyPostView(database, quotePost(ALICE, 's7', embed))
    ])
    // Two writers of the edge at once (only PostgreSQL really races them).
    const quote = {
      quotedStatusId: blueskyPostId(BOB, 'b7b'),
      state: 'accepted' as const,
      legacyLinkHtml: [],
      linkHtml: ''
    }
    await Promise.all([
      database.setBlueskyPostQuote({ statusId: ids[0]!, quote }),
      database.setBlueskyPostQuote({ statusId: ids[0]!, quote })
    ])
    expect(errors).not.toHaveBeenCalled()
    errors.mockRestore()
    expect(ids).toEqual([
      blueskyPostId(ALICE, 's7'),
      blueskyPostId(ALICE, 's7')
    ])
    expect(
      await database.getStatusQuote({ statusId: blueskyPostId(ALICE, 's7') })
    ).toMatchObject({ quotedStatusId: blueskyPostId(BOB, 'b7b') })
  })

  it('still stores the post when its quote cannot be stored', async () => {
    const spy = vi
      .spyOn(database, 'setBlueskyPostQuote')
      .mockRejectedValueOnce(new Error('edge write failed'))
    try {
      const statusId = await storeBlueskyPostView(
        database,
        quotePost(ALICE, 's8', {
          $type: 'app.bsky.embed.record#view',
          record: viewRecord(BOB, 'b8', 'Quoted', { embeds: [] })
        })
      )
      expect(statusId).toBe(blueskyPostId(ALICE, 's8'))
      expect(await getNote(statusId!)).not.toBeNull()
    } finally {
      spy.mockRestore()
    }
  })

  it('reads a quoted post with its labels, for the quote card to apply', async () => {
    // Stored first by another load (a Home sync), with its label.
    const hidden = parseBlueskyPostView({
      uri: postUri(BOB, 'b9'),
      cid: 'cid-b9',
      author: { did: BOB, handle: 'bob.bsky.social' },
      record: {
        $type: 'app.bsky.feed.post',
        text: 'Hidden words',
        createdAt: '2026-12-01T00:00:00.000Z'
      },
      labels: [
        {
          src: BLUESKY_MODERATION_DID,
          uri: postUri(BOB, 'b9'),
          val: '!hide',
          cts: '2026-12-01T00:00:00.000Z'
        }
      ]
    })
    await storeBlueskyPostView(database, hidden!)
    const statusId = (await storeBlueskyPostView(
      database,
      quotePost(ALICE, 's9', {
        $type: 'app.bsky.embed.record#view',
        // The AppView's viewRecord carries the label too.
        record: viewRecord(BOB, 'b9', 'Hidden words', {
          embeds: [],
          labels: hidden!.view.labels
        })
      })
    ))!
    // Stored and read as Bluesky has it; the labels go with the edge, for the
    // quote card to apply the viewer's settings (batch reads too).
    const expected = {
      quotedStatusId: blueskyPostId(BOB, 'b9'),
      state: 'accepted',
      quotedActorId: `https://bsky.app/profile/${BOB}`,
      quotedBlueskyLabels: [{ val: '!hide', src: 'moderation' }]
    }
    expect((await getNote(statusId))?.quote).toMatchObject(expected)
    const [batched] = (await database.getStatusesByIds({
      statusIds: [statusId]
    })) as StatusNote[]
    expect(batched?.quote).toMatchObject(expected)
  })

  it('removes the edge when the post no longer quotes a post', async () => {
    const statusId = (await storeBlueskyPostView(
      database,
      quotePost(ALICE, 's6', {
        $type: 'app.bsky.embed.record#view',
        record: viewRecord(BOB, 'b6', 'Quoted', { embeds: [] })
      })
    ))!
    await storeBlueskyPostView(database, quotePost(ALICE, 's6', undefined))
    expect(await database.getStatusQuote({ statusId })).toBeNull()
  })

  it('never writes the edge of a status that is not a Bluesky post', async () => {
    const statusId = 'https://local.example/users/x/statuses/1'
    await database.createNote({
      id: statusId,
      url: statusId,
      actorId: 'https://local.example/users/x',
      text: 'A local quote',
      to: ['https://www.w3.org/ns/activitystreams#Public'],
      cc: []
    })
    await database.createStatusQuote({
      statusId,
      quotedStatusId: 'https://local.example/users/y/statuses/2',
      state: 'accepted'
    })
    await database.setBlueskyPostQuote({ statusId, quote: null })
    expect(await database.getStatusQuote({ statusId })).toMatchObject({
      quotedStatusId: 'https://local.example/users/y/statuses/2'
    })
  })
})
