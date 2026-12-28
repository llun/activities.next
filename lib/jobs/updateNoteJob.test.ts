import fetchMock, { enableFetchMocks } from 'jest-fetch-mock'
import type { MockInstance } from 'vitest'

import { QUOTE_ACTIVITY_CONTEXT } from '@/lib/activities/quoteContext'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { createNoteJob } from '@/lib/jobs/createNoteJob'
import { deleteObjectJob } from '@/lib/jobs/deleteObjectJob'
import {
  CREATE_NOTE_JOB_NAME,
  DELETE_OBJECT_JOB_NAME,
  FORWARD_ACTIVITY_JOB_NAME,
  UPDATE_NOTE_JOB_NAME
} from '@/lib/jobs/names'
import { updateNoteJob } from '@/lib/jobs/updateNoteJob'
import {
  MAX_FORWARD_INBOXES_PER_JOB,
  resolveForwardingInboxes
} from '@/lib/services/federation/forwardingDelivery'
import { FederationPolicyUnavailableError } from '@/lib/services/federation/policyUnavailable'
import { sendNotificationAlerts } from '@/lib/services/notifications/sendNotificationAlerts'
import { getQueue } from '@/lib/services/queue'
import type { JobMessage, Queue } from '@/lib/services/queue/type'
import {
  buildQuoteAuthorizationObject,
  buildQuoteAuthorizationUri
} from '@/lib/services/quotes/quoteAuthorization'
import { ACTIVITY_JSON_HEADERS, mockRequests } from '@/lib/stub/activities'
import { seedDatabase } from '@/lib/stub/database'
import { MockMastodonActivityPubNote } from '@/lib/stub/note'
import { ACTOR1_ID, seedActor1 } from '@/lib/stub/seed/actor1'
import { seedActor2 } from '@/lib/stub/seed/actor2'
import { EXTERNAL_ACTOR1 } from '@/lib/stub/seed/external1'
import { NotificationType } from '@/lib/types/database/operations'
import { Actor } from '@/lib/types/domain/actor'
import { Status, StatusNote, StatusType } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'

enableFetchMocks()

vi.mock('@/lib/services/notifications/sendNotificationAlerts', () => ({
  sendNotificationAlerts: vi.fn()
}))

vi.mock('@/lib/services/federation/forwardingDelivery', async () => {
  const actual = await vi.importActual<
    typeof import('@/lib/services/federation/forwardingDelivery')
  >('@/lib/services/federation/forwardingDelivery')
  // Passthrough, so a test can stand in a fan-out larger than one job message
  // without seeding hundreds of follows.
  return {
    ...actual,
    resolveForwardingInboxes: vi.fn(actual.resolveForwardingInboxes)
  }
})

describe('updateNoteJob', () => {
  const { database, prepare } = createTestDatabase()

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
  })

  afterAll(async () => {
    if (!database) return
    await database.destroy()
  })

  beforeEach(() => {
    fetchMock.resetMocks()
    mockRequests(fetchMock)
  })

  it('updates note in database', async () => {
    const note = MockMastodonActivityPubNote({
      id: `${EXTERNAL_ACTOR1}/statuses/plain-edit`,
      from: EXTERNAL_ACTOR1,
      content: '<p>Hello</p>'
    })
    await createNoteJob(database, {
      id: 'id',
      name: CREATE_NOTE_JOB_NAME,
      data: note
    })

    const updatedNote = { ...note, content: '<p>Hello Updated</p>' }
    await updateNoteJob(database, {
      id: 'id',
      name: UPDATE_NOTE_JOB_NAME,
      data: updatedNote
    })

    const status = (await database.getStatus({
      statusId: note.id
    })) as StatusNote
    expect(status).toBeDefined()
    expect(status.id).toEqual(note.id)
    expect(status.text).toEqual('<p>Hello Updated</p>')
    expect(status.type).toEqual(StatusType.enum.Note)
  })

  it('resyncs hashtags, mentions and emoji on an edit', async () => {
    const id = `${EXTERNAL_ACTOR1}/statuses/tag-resync`
    const emoji = {
      type: 'Emoji' as const,
      name: ':blob:',
      icon: { type: 'Image' as const, url: 'https://llun.dev/emoji/blob.png' }
    }
    const note = MockMastodonActivityPubNote({
      id,
      from: EXTERNAL_ACTOR1,
      content: '<p>#old #keep :blob:</p>',
      tags: [
        { type: 'Hashtag', name: '#old', href: 'https://llun.dev/tags/old' },
        { type: 'Hashtag', name: 'keep' },
        {
          type: 'Mention',
          name: '@old@llun.dev',
          href: 'https://llun.dev/users/old'
        },
        emoji
      ]
    })
    await createNoteJob(database, {
      id: 'tag-resync-create',
      name: CREATE_NOTE_JOB_NAME,
      data: note
    })
    let status = (await database.getStatus({ statusId: id })) as StatusNote
    expect(status.tags.map((t) => t.name).sort()).toEqual(
      [':blob:', '#keep', '#old', '@old@llun.dev'].sort()
    )

    await updateNoteJob(database, {
      id: 'tag-resync-update',
      name: UPDATE_NOTE_JOB_NAME,
      data: {
        ...note,
        content: '<p>#keep #new</p>',
        tag: [
          { type: 'Hashtag', name: 'keep', href: 'https://llun.dev/tags/keep' },
          { type: 'Hashtag', name: '#new', href: 'https://llun.dev/tags/new' },
          {
            type: 'Mention',
            name: '@new@llun.dev',
            href: 'https://llun.dev/users/new'
          }
        ]
      },
      verifiedSenderActorId: EXTERNAL_ACTOR1
    })

    status = (await database.getStatus({ statusId: id })) as StatusNote
    expect(status.tags.map((t) => t.name).sort()).toEqual([
      '#keep',
      '#new',
      '@new@llun.dev'
    ])
    // The removed emoji and mention are gone by name.
    expect(status.tags.some((t) => t.name === ':blob:')).toBe(false)
    expect(status.tags.some((t) => t.name === '@old@llun.dev')).toBe(false)
    expect(status.tags.find((t) => t.name === '#new')?.value).toEqual(
      'https://llun.dev/tags/new'
    )
  })

  describe('hashtag counters and tag rules on an edit', () => {
    const createRemote = async (
      id: string,
      names: string[],
      audience: { to?: string[]; cc?: string[] } = {}
    ) => {
      const note = MockMastodonActivityPubNote({
        id,
        from: EXTERNAL_ACTOR1,
        content: '<p>tags</p>',
        tags: names.map((name) => ({ type: 'Hashtag' as const, name })),
        ...audience
      })
      await createNoteJob(database, {
        id: `create-${id}`,
        name: CREATE_NOTE_JOB_NAME,
        data: note
      })
      return note
    }
    const edit = (
      note: ReturnType<typeof MockMastodonActivityPubNote>,
      names: string[]
    ) =>
      updateNoteJob(database, {
        id: `edit-${note.id}-${names.join('-')}`,
        name: UPDATE_NOTE_JOB_NAME,
        data: {
          ...note,
          tag: names.map((name) => ({ type: 'Hashtag', name }))
        },
        verifiedSenderActorId: EXTERNAL_ACTOR1
      })
    const counter = (hashtag: string) => database.getHashtagCounter({ hashtag })

    it('moves counters for added and removed hashtags of a public note', async () => {
      const stamp = Date.now()
      const [keep, drop, add] = [
        `ckeep${stamp}`,
        `cdrop${stamp}`,
        `cadd${stamp}`
      ]
      const note = await createRemote(
        `${EXTERNAL_ACTOR1}/statuses/counter-public-${stamp}`,
        [keep, drop]
      )
      expect(await counter(keep)).toBe(1)
      expect(await counter(drop)).toBe(1)

      await edit(note, [keep, add])
      expect(await counter(keep)).toBe(1)
      expect(await counter(drop)).toBe(0)
      expect(await counter(add)).toBe(1)
    })

    it('still decrements and reindexes a stored name the current rule rejects', async () => {
      const stamp = Date.now()
      const keep = `lkeep${stamp}`
      // All digits: Mastodon's rule rejects it, but an older row may hold it.
      const legacy = `${stamp}`
      const note = await createRemote(
        `${EXTERNAL_ACTOR1}/statuses/counter-legacy-${stamp}`,
        [keep]
      )
      await database.createTag({
        statusId: note.id,
        name: `#${legacy}`,
        value: '',
        type: 'hashtag'
      })
      await database.increaseHashtagCounter({ hashtag: legacy })
      expect(await counter(legacy)).toBe(1)

      await edit(note, [keep])
      expect(await counter(legacy)).toBe(0)
      expect(await counter(keep)).toBe(1)
      const status = (await database.getStatus({
        statusId: note.id
      })) as StatusNote
      expect(status.tags.map((tag) => tag.name)).toEqual([`#${keep}`])
    })

    it('does not move counters for a followers-only note', async () => {
      const stamp = Date.now()
      const [keep, add] = [`pkeep${stamp}`, `padd${stamp}`]
      const note = await createRemote(
        `${EXTERNAL_ACTOR1}/statuses/counter-private-${stamp}`,
        [keep],
        { to: [`${EXTERNAL_ACTOR1}/followers`], cc: [] }
      )
      await edit(note, [add])
      expect(await counter(keep)).toBe(0)
      expect(await counter(add)).toBe(0)
      const status = (await database.getStatus({
        statusId: note.id
      })) as StatusNote
      expect(status.tags.map((tag) => tag.name)).toEqual([`#${add}`])
    })

    it('moves no counters for a stored legacy bare `Public` row', async () => {
      const stamp = Date.now()
      const [keep, add] = [`bkeep${stamp}`, `badd${stamp}`]
      // Makes sure the remote actor exists.
      await createRemote(`${EXTERNAL_ACTOR1}/statuses/bare-seed-${stamp}`, [])
      const id = `${EXTERNAL_ACTOR1}/statuses/bare-public-${stamp}`
      // Stored before inbound recipients were canonicalised.
      await database.createNote({
        id,
        url: id,
        actorId: EXTERNAL_ACTOR1,
        to: ['Public'],
        cc: [],
        text: '<p>tags</p>',
        createdAt: Date.now()
      })
      await database.createTag({
        statusId: id,
        name: `#${keep}`,
        value: '',
        type: 'hashtag'
      })

      await edit(
        MockMastodonActivityPubNote({
          id,
          from: EXTERNAL_ACTOR1,
          content: '<p>tags</p>'
        }),
        [add]
      )
      expect(await counter(keep)).toBe(0)
      expect(await counter(add)).toBe(0)
      const status = (await database.getStatus({
        statusId: id
      })) as StatusNote
      expect(status.tags.map((tag) => tag.name)).toEqual([`#${add}`])
    })

    it('counts previous rows that differ only in case once each', async () => {
      const stamp = Date.now()
      const name = `multi${stamp}`
      const note = await createRemote(
        `${EXTERNAL_ACTOR1}/statuses/counter-multiset-${stamp}`,
        []
      )
      // A delete decrements once per stored row, so two rows hold two counts.
      for (const stored of [`#${name}`, `#${name.toUpperCase()}`]) {
        await database.createTag({
          statusId: note.id,
          name: stored,
          value: '',
          type: 'hashtag'
        })
        await database.increaseHashtagCounter({ hashtag: name })
      }
      expect(await counter(name)).toBe(2)

      // One row replaces the two: the counter follows the rows.
      await edit(note, [name])
      expect(await counter(name)).toBe(1)

      await edit(note, [])
      expect(await counter(name)).toBe(0)
    })

    it('moves counters for an unlisted note', async () => {
      const stamp = Date.now()
      const add = `uadd${stamp}`
      const note = await createRemote(
        `${EXTERNAL_ACTOR1}/statuses/counter-unlisted-${stamp}`,
        [],
        { to: [`${EXTERNAL_ACTOR1}/followers`], cc: [ACTIVITY_STREAM_PUBLIC] }
      )
      await edit(note, [add])
      expect(await counter(add)).toBe(1)
    })

    it('treats case variants as the same hashtag', async () => {
      const stamp = Date.now()
      const lower = `casevariant${stamp}`
      const note = await createRemote(
        `${EXTERNAL_ACTOR1}/statuses/counter-case-${stamp}`,
        [lower, lower.toUpperCase()]
      )
      expect(await counter(lower)).toBe(1)

      // Same tag, different case: nothing was added or removed.
      await edit(note, [`#${lower.toUpperCase()}`])
      expect(await counter(lower)).toBe(1)
      const status = (await database.getStatus({
        statusId: note.id
      })) as StatusNote
      expect(status.tags).toHaveLength(1)
    })

    it('leaves the tags and counters of a local status untouched', async () => {
      const stamp = Date.now()
      const localId = `${ACTOR1_ID}/statuses/local-tags-${stamp}`
      const hashtag = `localtag${stamp}`
      await database.createNote({
        id: localId,
        url: localId,
        actorId: ACTOR1_ID,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: `<p>#${hashtag}</p>`,
        createdAt: Date.now()
      })
      await database.createTag({
        statusId: localId,
        name: `#${hashtag}`,
        value: '',
        type: 'hashtag'
      })

      await updateNoteJob(database, {
        id: `edit-${localId}`,
        name: UPDATE_NOTE_JOB_NAME,
        data: MockMastodonActivityPubNote({
          id: localId,
          from: ACTOR1_ID,
          content: '<p>edited</p>',
          tags: [{ type: 'Hashtag', name: 'replaced' }]
        }),
        verifiedSenderActorId: ACTOR1_ID
      })

      const status = (await database.getStatus({
        statusId: localId
      })) as StatusNote
      expect(status.tags.map((tag) => tag.name)).toEqual([`#${hashtag}`])
      expect(await counter('replaced')).toBe(0)
    })

    it('ends at zero after a Create, an Update and a Delete', async () => {
      const stamp = Date.now()
      const [first, second, shared] = [
        `lifea${stamp}`,
        `lifeb${stamp}`,
        `lifec${stamp}`
      ]
      const note = await createRemote(
        `${EXTERNAL_ACTOR1}/statuses/counter-lifecycle-${stamp}`,
        [first, shared]
      )
      expect(await counter(first)).toBe(1)
      expect(await counter(shared)).toBe(1)

      await edit(note, [second, shared])
      expect(await counter(first)).toBe(0)
      expect(await counter(second)).toBe(1)
      expect(await counter(shared)).toBe(1)

      await deleteObjectJob(database, {
        id: `delete-${note.id}`,
        name: DELETE_OBJECT_JOB_NAME,
        data: { type: 'Tombstone', id: note.id },
        verifiedSenderActorId: EXTERNAL_ACTOR1
      })
      await expect(
        database.getStatus({ statusId: note.id, withReplies: false })
      ).resolves.toBeNull()
      expect(await counter(first)).toBe(0)
      expect(await counter(second)).toBe(0)
      expect(await counter(shared)).toBe(0)
    })

    it('drops invalid hashtag names on an edit without failing the job', async () => {
      const stamp = Date.now()
      const keep = `invkeep${stamp}`
      const note = await createRemote(
        `${EXTERNAL_ACTOR1}/statuses/invalid-edit-${stamp}`,
        [keep]
      )
      await edit(note, ['12345', 'has space', 'a'.repeat(300)])
      const status = (await database.getStatus({
        statusId: note.id
      })) as StatusNote
      // The all-digit and the too-long names are skipped and the job completes;
      // 'has space' is normalised to `#hasspace` (the space is stripped). The
      // edit replaces the set, as in Mastodon.
      expect(status.tags.map((tag) => tag.name)).toEqual(['#hasspace'])
      expect(await counter(keep)).toBe(0)
    })
  })

  it.each([
    { initial: false, edit: true, expected: true },
    { initial: true, edit: false, expected: false },
    { initial: true, edit: undefined, expected: true }
  ])(
    'applies an edit carrying sensitive $edit to a note stored as $initial',
    async ({ initial, edit, expected }) => {
      const note = MockMastodonActivityPubNote({
        id: `${EXTERNAL_ACTOR1}/statuses/sensitive-${initial}-${edit}`,
        from: EXTERNAL_ACTOR1,
        content: '<p>Media</p>',
        sensitive: initial
      })
      await createNoteJob(database, {
        id: `id-sensitive-${initial}-${edit}`,
        name: CREATE_NOTE_JOB_NAME,
        data: note
      })

      const { sensitive: _sensitive, ...noteWithoutFlag } = note
      const updatedNote = {
        ...noteWithoutFlag,
        content: '<p>Media edited</p>',
        ...(edit === undefined ? null : { sensitive: edit })
      }
      await updateNoteJob(database, {
        id: `id-sensitive-${initial}-${edit}`,
        name: UPDATE_NOTE_JOB_NAME,
        data: updatedNote
      })

      const status = (await database.getStatus({
        statusId: note.id
      })) as StatusNote
      expect(status.sensitive).toBe(expected)
    }
  )

  it('refreshes the language when the edit carries a contentMap', async () => {
    const note = MockMastodonActivityPubNote({
      id: 'https://somewhere.test/notes/update-language',
      from: 'https://somewhere.test/actors/test1',
      content: '<p>Hello</p>',
      contentMap: { en: '<p>Hello</p>' }
    })
    await createNoteJob(database, {
      id: 'id',
      name: CREATE_NOTE_JOB_NAME,
      data: note
    })

    const updatedNote = {
      ...note,
      content: '<p>こんにちは</p>',
      contentMap: { ja: '<p>こんにちは</p>' }
    }
    await updateNoteJob(database, {
      id: 'id',
      name: UPDATE_NOTE_JOB_NAME,
      data: updatedNote
    })

    const status = (await database.getStatus({ statusId: note.id })) as Status
    if (status.type !== StatusType.enum.Note) {
      fail('Status type must be note')
    }
    expect(status.language).toEqual('ja')
  })

  it('preserves the existing language when the edit has no contentMap', async () => {
    const note = MockMastodonActivityPubNote({
      id: 'https://somewhere.test/notes/preserve-language',
      from: 'https://somewhere.test/actors/test1',
      content: '<p>สวัสดี</p>',
      contentMap: { th: '<p>สวัสดี</p>' }
    })
    await createNoteJob(database, {
      id: 'id',
      name: CREATE_NOTE_JOB_NAME,
      data: note
    })

    const updatedNote = {
      ...note,
      content: '<p>สวัสดีครับ</p>',
      contentMap: {}
    }
    await updateNoteJob(database, {
      id: 'id',
      name: UPDATE_NOTE_JOB_NAME,
      data: updatedNote
    })

    const status = (await database.getStatus({ statusId: note.id })) as Status
    if (status.type !== StatusType.enum.Note) {
      fail('Status type must be note')
    }
    expect(status.text).toEqual('<p>สวัสดีครับ</p>')
    expect(status.language).toEqual('th')
  })

  it('re-detects the content language when the edited text changes', async () => {
    const note = MockMastodonActivityPubNote({
      id: `https://somewhere.test/notes/redetect-language-${Date.now()}`,
      from: 'https://somewhere.test/actors/test1',
      content: '<p>Hello</p>',
      contentMap: { en: '<p>Hello</p>' }
    })
    await createNoteJob(database, {
      id: 'id',
      name: CREATE_NOTE_JOB_NAME,
      data: note
    })

    const before = (await database.getStatus({ statusId: note.id })) as Status
    if (before.type !== StatusType.enum.Note) {
      fail('Status type must be note')
    }
    expect(before.detectedLanguage).toBeNull()

    const updatedNote = {
      ...note,
      content: '<p>สวัสดีครับ ผมชื่อจอห์น ผมเป็นนักพัฒนาซอฟต์แวร์ที่ทำงานในกรุงเทพมหานคร</p>',
      contentMap: {
        en: 'สวัสดีครับ ผมชื่อจอห์น ผมเป็นนักพัฒนาซอฟต์แวร์ที่ทำงานในกรุงเทพมหานคร'
      }
    }
    await updateNoteJob(database, {
      id: 'id',
      name: UPDATE_NOTE_JOB_NAME,
      data: updatedNote
    })

    const after = (await database.getStatus({ statusId: note.id })) as Status
    if (after.type !== StatusType.enum.Note) {
      fail('Status type must be note')
    }
    expect(after.language).toEqual('en')
    expect(after.detectedLanguage).toEqual('th')
  })

  it('clears a stale detected language when the edit no longer detects confidently', async () => {
    const note = MockMastodonActivityPubNote({
      id: `https://somewhere.test/notes/clear-detection-${Date.now()}`,
      from: 'https://somewhere.test/actors/test1',
      content: '<p>สวัสดีครับ ผมชื่อจอห์น ผมเป็นนักพัฒนาซอฟต์แวร์ที่ทำงานในกรุงเทพมหานคร</p>',
      contentMap: {
        en: 'สวัสดีครับ ผมชื่อจอห์น ผมเป็นนักพัฒนาซอฟต์แวร์ที่ทำงานในกรุงเทพมหานคร'
      }
    })
    await createNoteJob(database, {
      id: 'id',
      name: CREATE_NOTE_JOB_NAME,
      data: note
    })

    const before = (await database.getStatus({ statusId: note.id })) as Status
    if (before.type !== StatusType.enum.Note) {
      fail('Status type must be note')
    }
    expect(before.detectedLanguage).toEqual('th')

    const updatedNote = {
      ...note,
      content: '<p>ok</p>',
      contentMap: { en: 'ok' }
    }
    await updateNoteJob(database, {
      id: 'id',
      name: UPDATE_NOTE_JOB_NAME,
      data: updatedNote
    })

    const after = (await database.getStatus({ statusId: note.id })) as Status
    if (after.type !== StatusType.enum.Note) {
      fail('Status type must be note')
    }
    expect(after.text).toEqual('<p>ok</p>')
    expect(after.detectedLanguage).toBeNull()
  })

  it('updates image activity in database', async () => {
    const image = {
      type: 'Image',
      id: 'https://pixelfed.social/p/user/123456',
      attributedTo: 'https://pixelfed.social/users/user',
      to: ['https://www.w3.org/ns/activitystreams#Public'],
      cc: ['https://pixelfed.social/users/user/followers'],
      content: '<p>Beautiful sunset</p>',
      url: 'https://pixelfed.social/p/user/123456',
      published: new Date().toISOString(),
      mediaType: 'image/jpeg',
      name: 'Sunset',
      width: 1920,
      height: 1080,
      tag: []
    }

    await createNoteJob(database, {
      id: 'id',
      name: CREATE_NOTE_JOB_NAME,
      data: image
    })

    const updatedImage = {
      ...image,
      content: '<p>Beautiful sunset with filters</p>'
    }

    await updateNoteJob(database, {
      id: 'id',
      name: UPDATE_NOTE_JOB_NAME,
      data: updatedImage
    })

    const status = (await database.getStatus({
      statusId: image.id
    })) as StatusNote
    expect(status).toBeDefined()
    expect(status.id).toEqual(image.id)
    expect(status.text).toEqual('<p>Beautiful sunset with filters</p>')
    expect(status.type).toEqual(StatusType.enum.Note)
  })

  describe('attachments of a remote note', () => {
    const photo = (name: string) => ({
      type: 'Document',
      mediaType: 'image/jpeg',
      url: `https://llun.dev/media/${name}.jpg`,
      width: 1200,
      height: 800,
      name: `alt ${name}`
    })
    const track = {
      type: 'Document',
      mediaType: 'application/gpx+xml',
      url: 'https://llun.dev/media/ride.gpx',
      name: 'ride.gpx'
    }

    let counter = 0
    const createRemoteNote = async (attachment: unknown[]) => {
      counter += 1
      const note = {
        ...MockMastodonActivityPubNote({
          id: `${EXTERNAL_ACTOR1}/statuses/attachment-sync-${counter}`,
          from: EXTERNAL_ACTOR1,
          content: '<p>Photos</p>'
        }),
        attachment
      }
      await createNoteJob(database, {
        id: note.id,
        name: CREATE_NOTE_JOB_NAME,
        data: note
      })
      return note
    }

    const update = (note: { id: string }, data: unknown) =>
      updateNoteJob(database, {
        id: note.id,
        name: UPDATE_NOTE_JOB_NAME,
        data
      })

    it('replaces the attachments when the Update carries different files', async () => {
      const note = await createRemoteNote([photo('a'), photo('b')])

      await update(note, {
        ...note,
        attachment: [photo('a-edited'), photo('b')]
      })

      const attachments = await database.getAttachments({ statusId: note.id })
      expect(attachments.map((item) => [item.url, item.name])).toEqual([
        ['https://llun.dev/media/a-edited.jpg', 'alt a-edited'],
        ['https://llun.dev/media/b.jpg', 'alt b']
      ])
    })

    it('keeps the stored rows when the files are the same', async () => {
      const note = await createRemoteNote([photo('c'), photo('d')])
      const before = await database.getAttachments({ statusId: note.id })

      await update(note, { ...note, content: '<p>Only text changed</p>' })

      expect(await database.getAttachments({ statusId: note.id })).toEqual(
        before
      )
    })

    it('never touches a fitness file or a local media attachment', async () => {
      const note = await createRemoteNote([photo('e'), track])
      // A row pointing at a local media (as a migration could have left one).
      const local = await database.createAttachment({
        actorId: EXTERNAL_ACTOR1,
        statusId: note.id,
        mediaType: 'image/webp',
        url: 'https://llun.test/api/v1/files/medias/local.webp',
        mediaId: '424242'
      })
      const fitness = (
        await database.getAttachments({ statusId: note.id })
      ).find((item) => item.url === track.url)
      expect(fitness).toBeDefined()

      await update(note, { ...note, attachment: [photo('e-edited'), track] })

      const attachments = await database.getAttachments({ statusId: note.id })
      expect(attachments.map((item) => item.url).sort()).toEqual(
        [
          'https://llun.dev/media/e-edited.jpg',
          track.url,
          'https://llun.test/api/v1/files/medias/local.webp'
        ].sort()
      )
      expect(attachments.find((item) => item.url === track.url)?.id).toBe(
        fitness?.id
      )
      expect(attachments.find((item) => item.mediaId === '424242')?.id).toBe(
        local.id
      )
    })

    // Fitness rows are kept across an Update with the `createdAt` their place
    // in the full list gave them, so the new rows count the same way.
    it('orders the new rows around the fitness file it keeps', async () => {
      const note = await createRemoteNote([photo('g'), track, photo('h')])

      await update(note, {
        ...note,
        attachment: [photo('g-edited'), track, photo('h-edited')]
      })

      const published = new Date(note.published).getTime()
      const attachments = await database.getAttachments({ statusId: note.id })
      expect(
        attachments.map((item) => [item.url, item.createdAt - published])
      ).toEqual([
        ['https://llun.dev/media/g-edited.jpg', 0],
        [track.url, 1],
        ['https://llun.dev/media/h-edited.jpg', 2]
      ])
    })

    it('removes the attachments the Update no longer carries', async () => {
      const note = await createRemoteNote([photo('f')])

      await update(note, { ...note, attachment: [] })

      expect(await database.getAttachments({ statusId: note.id })).toEqual([])
    })
  })

  it('notifies local authors of accepted quotes when an inbound edit updates the quoted status', async () => {
    // A remote status our user quoted is edited elsewhere and arrives as an
    // inbound Update; the local quoting author should get a quoted_update.
    const quotedRemoteId = `${EXTERNAL_ACTOR1}/statuses/inbound-quoted-update`
    const note = MockMastodonActivityPubNote({
      id: quotedRemoteId,
      from: EXTERNAL_ACTOR1,
      content: '<p>original</p>'
    })
    await createNoteJob(database, {
      id: 'id',
      name: CREATE_NOTE_JOB_NAME,
      data: note
    })

    const actor1 = (await database.getActorFromUsername({
      username: seedActor1.username,
      domain: seedActor1.domain
    })) as Actor
    const quotingId = `${actor1.id}/statuses/inbound-quoted-update-quoting`
    await database.createNote({
      id: quotingId,
      url: quotingId,
      actorId: actor1.id,
      text: 'quoting',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: []
    })
    await database.createStatusQuote({
      statusId: quotingId,
      quotedStatusId: quotedRemoteId,
      state: 'accepted'
    })

    await updateNoteJob(database, {
      id: 'id',
      name: UPDATE_NOTE_JOB_NAME,
      data: { ...note, content: '<p>edited</p>' }
    })

    const notifications = await database.getNotifications({
      actorId: actor1.id,
      limit: 100,
      types: ['quoted_update']
    })
    expect(notifications.filter((n) => n.statusId === quotingId)).toHaveLength(
      1
    )
  })

  it('does not notify quoters for a metadata-only inbound Update (unchanged content)', async () => {
    // A metadata-only federated Update (e.g. an interaction/quote-policy or
    // visibility change) carries unchanged content and must not spam quoters
    // with a false "edited a post you quoted" notification.
    const quotedRemoteId = `${EXTERNAL_ACTOR1}/statuses/inbound-metadata-only`
    const note = MockMastodonActivityPubNote({
      id: quotedRemoteId,
      from: EXTERNAL_ACTOR1,
      content: '<p>unchanged</p>'
    })
    await createNoteJob(database, {
      id: 'id',
      name: CREATE_NOTE_JOB_NAME,
      data: note
    })

    const actor1 = (await database.getActorFromUsername({
      username: seedActor1.username,
      domain: seedActor1.domain
    })) as Actor
    const quotingId = `${actor1.id}/statuses/inbound-metadata-only-quoting`
    await database.createNote({
      id: quotingId,
      url: quotingId,
      actorId: actor1.id,
      text: 'quoting',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: []
    })
    await database.createStatusQuote({
      statusId: quotingId,
      quotedStatusId: quotedRemoteId,
      state: 'accepted'
    })

    // Same content as the original — only metadata would differ in a real
    // policy/visibility Update.
    await updateNoteJob(database, {
      id: 'id',
      name: UPDATE_NOTE_JOB_NAME,
      data: { ...note }
    })

    const notifications = await database.getNotifications({
      actorId: actor1.id,
      limit: 100,
      types: ['quoted_update']
    })
    expect(notifications.filter((n) => n.statusId === quotingId)).toHaveLength(
      0
    )
  })
  it('ignores our own Update delivered back to us', async () => {
    const id = `${ACTOR1_ID}/statuses/loopback`
    await database.createNote({
      id,
      url: id,
      actorId: ACTOR1_ID,
      text: 'Newer text',
      summary: null,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [`${ACTOR1_ID}/followers`],
      reply: ''
    })
    const before = await database.getStatus({ statusId: id })

    await updateNoteJob(database, {
      id: 'loopback',
      name: UPDATE_NOTE_JOB_NAME,
      verifiedSenderActorId: ACTOR1_ID,
      data: MockMastodonActivityPubNote({
        id,
        from: ACTOR1_ID,
        content: '<p>Older text</p>'
      })
    })

    expect(await database.getStatus({ statusId: id })).toEqual(before)
    expect(await database.getStatusEditHistory({ statusId: id })).toEqual([])
  })

  it('refuses an Update for a status the sender does not author', async () => {
    // Routing only checks the payload's attributedTo against the SIGNER, which
    // an attacker satisfies by attributing it to themselves while pointing `id`
    // at the victim's status. Without an owner check any federated actor can
    // rewrite the text of any stored status — local users included — and the
    // edit is recorded as a genuine revision by the victim.
    const victimNote = MockMastodonActivityPubNote({
      id: `${EXTERNAL_ACTOR1}/statuses/owned-by-victim`,
      from: EXTERNAL_ACTOR1,
      content: '<p>original</p>'
    })
    await createNoteJob(database, {
      id: 'create-owned-by-victim',
      name: CREATE_NOTE_JOB_NAME,
      data: victimNote,
      verifiedSenderActorId: EXTERNAL_ACTOR1
    })

    await updateNoteJob(database, {
      id: 'update-defacement',
      name: UPDATE_NOTE_JOB_NAME,
      data: {
        ...victimNote,
        attributedTo: 'https://evil.example/users/mallory',
        content: '<p>DEFACED by mallory</p>'
      },
      verifiedSenderActorId: 'https://evil.example/users/mallory'
    })

    const status = (await database.getStatus({
      statusId: victimNote.id
    })) as StatusNote
    expect(status.text).toEqual('<p>original</p>')
    expect(status.actorId).toEqual(EXTERNAL_ACTOR1)
  })

  describe('quote edge re-verification', () => {
    // A quoter re-federates its note as an Update the moment the quoted author
    // Accepts, so the stamp reaches the receiver on the Update rather than the
    // Create. Before this the Update ignored quote fields entirely and the edge
    // stayed pending forever, rendering "Quote pending approval" on a quote
    // every other server showed as accepted.
    const seedPendingQuote = async ({
      suffix,
      quotedAuthorId,
      quotingActorId
    }: {
      suffix: string
      quotedAuthorId: string
      quotingActorId: string
    }) => {
      const quotedStatusId = `${quotedAuthorId}/statuses/quoted-${suffix}`
      const quotingStatusId = `${quotingActorId}/statuses/quoting-${suffix}`
      await database.createNote({
        id: quotedStatusId,
        url: quotedStatusId,
        actorId: quotedAuthorId,
        text: 'quoted status',
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: []
      })
      const note = {
        ...MockMastodonActivityPubNote({
          id: quotingStatusId,
          from: quotingActorId,
          content: 'quoting note'
        }),
        quote: quotedStatusId
      }
      await createNoteJob(database, {
        id: `create-${suffix}`,
        name: CREATE_NOTE_JOB_NAME,
        data: note,
        verifiedSenderActorId: quotingActorId
      })
      return { note, quotedStatusId, quotingStatusId }
    }

    const mockStamp = ({
      stampUri,
      attributedTo,
      interactingObject,
      interactionTarget
    }: {
      stampUri: string
      attributedTo: string
      interactingObject: string
      interactionTarget: string
    }) => {
      const body = JSON.stringify(
        buildQuoteAuthorizationObject({
          stampUri,
          attributedTo,
          interactingObject,
          interactionTarget
        })
      )
      fetchMock.mockResponse(async (req) =>
        new URL(req.url).pathname.includes('/quote_authorizations/')
          ? { status: 200, headers: ACTIVITY_JSON_HEADERS, body }
          : { status: 404, body: '' }
      )
    }

    it('accepts a pending edge when the Update carries a valid stamp', async () => {
      const actor1 = (await database.getActorFromUsername({
        username: seedActor1.username,
        domain: seedActor1.domain
      })) as Actor
      const { note, quotedStatusId, quotingStatusId } = await seedPendingQuote({
        suffix: 'update-accept',
        quotedAuthorId: actor1.id,
        quotingActorId: EXTERNAL_ACTOR1
      })
      await expect(
        database.getStatusQuote({ statusId: quotingStatusId })
      ).resolves.toMatchObject({ state: 'pending' })

      const stampUri = buildQuoteAuthorizationUri(actor1.id, quotingStatusId)
      mockStamp({
        stampUri,
        attributedTo: actor1.id,
        interactingObject: quotingStatusId,
        interactionTarget: quotedStatusId
      })

      await updateNoteJob(database, {
        id: 'update-accept',
        name: UPDATE_NOTE_JOB_NAME,
        data: { ...note, quoteAuthorization: stampUri }
      })

      const edge = await database.getStatusQuote({ statusId: quotingStatusId })
      expect(edge).toMatchObject({ state: 'accepted' })
      expect(edge?.authorizationUri).toBe(stampUri)
    })

    it('leaves the edge pending when the Update carries no stamp', async () => {
      const actor1 = (await database.getActorFromUsername({
        username: seedActor1.username,
        domain: seedActor1.domain
      })) as Actor
      const { note, quotingStatusId } = await seedPendingQuote({
        suffix: 'update-no-stamp',
        quotedAuthorId: actor1.id,
        quotingActorId: EXTERNAL_ACTOR1
      })

      await updateNoteJob(database, {
        id: 'update-no-stamp',
        name: UPDATE_NOTE_JOB_NAME,
        data: { ...note, content: '<p>edited</p>' }
      })

      await expect(
        database.getStatusQuote({ statusId: quotingStatusId })
      ).resolves.toMatchObject({ state: 'pending' })
    })

    it('does not accept a stamp served from a foreign authority', async () => {
      // The stamp names the quoted author but is hosted somewhere the quoter
      // controls, which is exactly the forgery verifyRemoteQuote exists to stop.
      const actor1 = (await database.getActorFromUsername({
        username: seedActor1.username,
        domain: seedActor1.domain
      })) as Actor
      const { note, quotedStatusId, quotingStatusId } = await seedPendingQuote({
        suffix: 'update-foreign-stamp',
        quotedAuthorId: actor1.id,
        quotingActorId: EXTERNAL_ACTOR1
      })

      const forgedStampUri = `${EXTERNAL_ACTOR1}/quote_authorizations/forged`
      mockStamp({
        stampUri: forgedStampUri,
        attributedTo: actor1.id,
        interactingObject: quotingStatusId,
        interactionTarget: quotedStatusId
      })

      await updateNoteJob(database, {
        id: 'update-foreign-stamp',
        name: UPDATE_NOTE_JOB_NAME,
        data: { ...note, quoteAuthorization: forgedStampUri }
      })

      const edge = await database.getStatusQuote({ statusId: quotingStatusId })
      expect(edge).toMatchObject({ state: 'pending' })
      expect(edge?.authorizationUri).toBeNull()
    })

    it('does not create an edge for a note that had none', async () => {
      // Edge creation (including the bounded fetch of an unknown quoted note)
      // belongs to the Create path; an Update must not start a quote
      // relationship this instance never recorded.
      const actor1 = (await database.getActorFromUsername({
        username: seedActor1.username,
        domain: seedActor1.domain
      })) as Actor
      const quotedStatusId = `${actor1.id}/statuses/quoted-update-new-edge`
      await database.createNote({
        id: quotedStatusId,
        url: quotedStatusId,
        actorId: actor1.id,
        text: 'quoted status',
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: []
      })
      const note = MockMastodonActivityPubNote({
        id: `${EXTERNAL_ACTOR1}/statuses/quoting-update-new-edge`,
        from: EXTERNAL_ACTOR1,
        content: 'plain note'
      })
      await createNoteJob(database, {
        id: 'create-update-new-edge',
        name: CREATE_NOTE_JOB_NAME,
        data: note,
        verifiedSenderActorId: EXTERNAL_ACTOR1
      })

      await updateNoteJob(database, {
        id: 'update-new-edge',
        name: UPDATE_NOTE_JOB_NAME,
        data: { ...note, quote: quotedStatusId }
      })

      await expect(
        database.getStatusQuote({ statusId: note.id })
      ).resolves.toBeNull()
    })

    it('fetches the quoted note and accepts when the Update stamps a quote of a post we never stored', async () => {
      // The dominant remote-to-remote flow, and the one a local-only lookup
      // cannot settle: B quotes C's post (which this instance does not store),
      // the Create arrives stampless so the edge is `pending`, then C accepts
      // and B re-federates the Update carrying the stamp. Resolving the quoted
      // note here is what lets verifyRemoteQuote learn C's authorship at all.
      const quotedAuthorId = 'https://somewhere.test/users/remoteauthor'
      const quotedStatusId = `${quotedAuthorId}/statuses/quoted-update-remote`
      const quotingStatusId = `${EXTERNAL_ACTOR1}/statuses/quoting-update-remote`
      const note = {
        ...MockMastodonActivityPubNote({
          id: quotingStatusId,
          from: EXTERNAL_ACTOR1,
          content: 'quoting a post we do not store'
        }),
        quote: quotedStatusId
      }
      await createNoteJob(database, {
        id: 'create-update-remote',
        name: CREATE_NOTE_JOB_NAME,
        data: note,
        verifiedSenderActorId: EXTERNAL_ACTOR1
      })
      await expect(
        database.getStatusQuote({ statusId: quotingStatusId })
      ).resolves.toMatchObject({ state: 'pending' })
      await expect(
        database.getStatus({ statusId: quotedStatusId, withReplies: false })
      ).resolves.toBeNull()

      const stampUri = buildQuoteAuthorizationUri(
        quotedAuthorId,
        quotingStatusId
      )
      const stampBody = JSON.stringify(
        buildQuoteAuthorizationObject({
          stampUri,
          attributedTo: quotedAuthorId,
          interactingObject: quotingStatusId,
          interactionTarget: quotedStatusId
        })
      )
      const quotedNoteBody = JSON.stringify(
        MockMastodonActivityPubNote({
          id: quotedStatusId,
          from: quotedAuthorId,
          content: 'the quoted post',
          withContext: true
        })
      )
      fetchMock.mockResponse(async (req) => {
        const { pathname } = new URL(req.url)
        if (pathname.includes('/quote_authorizations/')) {
          return {
            status: 200,
            headers: ACTIVITY_JSON_HEADERS,
            body: stampBody
          }
        }
        if (pathname.includes('/statuses/quoted-update-remote')) {
          return {
            status: 200,
            headers: ACTIVITY_JSON_HEADERS,
            body: quotedNoteBody
          }
        }
        return { status: 404, body: '' }
      })

      await updateNoteJob(database, {
        id: 'update-remote',
        name: UPDATE_NOTE_JOB_NAME,
        data: { ...note, quoteAuthorization: stampUri }
      })

      const edge = await database.getStatusQuote({ statusId: quotingStatusId })
      expect(edge).toMatchObject({ state: 'accepted' })
      expect(edge?.authorizationUri).toBe(stampUri)
    })

    it('bounds the quoted-note fetch to a single hop', async () => {
      // The stored quoted note must not chase its OWN quote target, or a chain
      // of quoting notes (A quotes B quotes C …) drives unbounded recursive
      // fetches. The Create path has always been bounded; this pins the newly
      // added Update path, where the bound is forwarded from the resolver.
      const quotedAuthorId = 'https://somewhere.test/users/chainauthor'
      const quotedStatusId = `${quotedAuthorId}/statuses/quoted-chain`
      const nextHopId = `${quotedAuthorId}/statuses/next-hop-should-not-fetch`
      const quotingStatusId = `${EXTERNAL_ACTOR1}/statuses/quoting-chain`
      const note = {
        ...MockMastodonActivityPubNote({
          id: quotingStatusId,
          from: EXTERNAL_ACTOR1,
          content: 'head of the chain'
        }),
        quote: quotedStatusId
      }
      await createNoteJob(database, {
        id: 'create-chain',
        name: CREATE_NOTE_JOB_NAME,
        data: note,
        verifiedSenderActorId: EXTERNAL_ACTOR1
      })

      const stampUri = buildQuoteAuthorizationUri(
        quotedAuthorId,
        quotingStatusId
      )
      // The quoted note itself quotes something else AND carries its own stamp,
      // so an unbounded resolver would fetch the next hop too.
      const quotedNoteBody = JSON.stringify({
        ...MockMastodonActivityPubNote({
          id: quotedStatusId,
          from: quotedAuthorId,
          content: 'middle of the chain'
        }),
        // QUOTE_ACTIVITY_CONTEXT, not the bare AS2 one: getNote compacts what it
        // fetches, so under a context that does not define these terms they are
        // stripped and the chain cannot recurse at all — which would make this
        // test pass for the wrong reason.
        '@context': QUOTE_ACTIVITY_CONTEXT,
        quote: nextHopId,
        quoteAuthorization: buildQuoteAuthorizationUri(
          quotedAuthorId,
          quotedStatusId
        )
      })
      fetchMock.mockResponse(async (req) => {
        const { pathname } = new URL(req.url)
        if (pathname.includes('/quote_authorizations/')) {
          return {
            status: 200,
            headers: ACTIVITY_JSON_HEADERS,
            body: JSON.stringify(
              buildQuoteAuthorizationObject({
                stampUri,
                attributedTo: quotedAuthorId,
                interactingObject: quotingStatusId,
                interactionTarget: quotedStatusId
              })
            )
          }
        }
        if (pathname.includes('/statuses/quoted-chain')) {
          return {
            status: 200,
            headers: ACTIVITY_JSON_HEADERS,
            body: quotedNoteBody
          }
        }
        return { status: 404, body: '' }
      })

      await updateNoteJob(database, {
        id: 'update-chain',
        name: UPDATE_NOTE_JOB_NAME,
        data: { ...note, quoteAuthorization: stampUri }
      })

      const fetchedUrls = fetchMock.mock.calls.map((call) => String(call[0]))
      expect(fetchedUrls.some((url) => url.includes('quoted-chain'))).toBe(true)
      // The second hop is never dereferenced.
      expect(
        fetchedUrls.some((url) => url.includes('next-hop-should-not-fetch'))
      ).toBe(false)
    })

    it('refuses an Update that re-points the quote at a different target', async () => {
      const actor1 = (await database.getActorFromUsername({
        username: seedActor1.username,
        domain: seedActor1.domain
      })) as Actor
      const { note, quotingStatusId } = await seedPendingQuote({
        suffix: 'update-repoint',
        quotedAuthorId: actor1.id,
        quotingActorId: EXTERNAL_ACTOR1
      })
      const otherStatusId = `${actor1.id}/statuses/quoted-update-repoint-other`
      await database.createNote({
        id: otherStatusId,
        url: otherStatusId,
        actorId: actor1.id,
        text: 'a different status',
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: []
      })

      await updateNoteJob(database, {
        id: 'update-repoint',
        name: UPDATE_NOTE_JOB_NAME,
        data: { ...note, quote: otherStatusId }
      })

      // Fails closed: the stored edge keeps its original target untouched.
      const edge = await database.getStatusQuote({ statusId: quotingStatusId })
      expect(edge).toMatchObject({ state: 'pending' })
      expect(edge?.quotedStatusId).not.toBe(otherStatusId)
    })

    it('ignores an attributedTo claiming the quoted author, using the stored author instead', async () => {
      // verifyRemoteQuote accepts outright when quoter == quoted author. The
      // Update payload's `attributedTo` is not proof of authorship — routing
      // only requires it match the verified SENDER, not the note's stored
      // author — so taking the quoting actor from it would let an edit flip an
      // unstamped edge to `accepted`.
      const actor1 = (await database.getActorFromUsername({
        username: seedActor1.username,
        domain: seedActor1.domain
      })) as Actor
      const { note, quotingStatusId } = await seedPendingQuote({
        suffix: 'update-authorship',
        quotedAuthorId: actor1.id,
        quotingActorId: EXTERNAL_ACTOR1
      })

      await updateNoteJob(database, {
        id: 'update-authorship',
        name: UPDATE_NOTE_JOB_NAME,
        data: { ...note, attributedTo: actor1.id }
      })

      await expect(
        database.getStatusQuote({ statusId: quotingStatusId })
      ).resolves.toMatchObject({ state: 'pending' })
    })

    it('does not downgrade an accepted edge when a stampless Update arrives', async () => {
      const actor1 = (await database.getActorFromUsername({
        username: seedActor1.username,
        domain: seedActor1.domain
      })) as Actor
      const { note, quotedStatusId, quotingStatusId } = await seedPendingQuote({
        suffix: 'update-no-downgrade',
        quotedAuthorId: actor1.id,
        quotingActorId: EXTERNAL_ACTOR1
      })
      await database.updateStatusQuoteState({
        statusId: quotingStatusId,
        state: 'accepted',
        authorizationUri: `${actor1.id}/quote_authorizations/sentinel`
      })

      await updateNoteJob(database, {
        id: 'update-no-downgrade',
        name: UPDATE_NOTE_JOB_NAME,
        data: { ...note, quote: quotedStatusId, content: '<p>edited</p>' }
      })

      const edge = await database.getStatusQuote({ statusId: quotingStatusId })
      expect(edge?.state).toBe('accepted')
      expect(edge?.authorizationUri).toBe(
        `${actor1.id}/quote_authorizations/sentinel`
      )
    })
  })

  describe('Outbound Inbox Forwarding on Update', () => {
    let queueSpy: MockInstance<Queue['publish']>

    beforeEach(() => {
      queueSpy = vi.spyOn(getQueue(), 'publish').mockResolvedValue(undefined)
    })

    afterEach(() => {
      queueSpy.mockRestore()
    })

    it('enqueues ForwardActivityJob on update of public reply to local user', async () => {
      const actor1 = await database.getActorFromUsername({
        username: seedActor1.username,
        domain: seedActor1.domain
      })
      const localActorId = actor1!.id

      const localStatusId = `${localActorId}/statuses/parent-for-update-forwarding`
      await database.createNote({
        id: localStatusId,
        url: localStatusId,
        actorId: localActorId,
        text: 'parent note for update',
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: []
      })

      const followerId = 'https://update-follower.test/users/follower1'
      await database.createFollow({
        actorId: followerId,
        targetActorId: localActorId,
        status: 'Accepted',
        inbox: 'https://update-follower.test/users/follower1/inbox',
        sharedInbox: 'https://update-follower.test/inbox'
      })

      const remoteAuthor = 'https://update-author.test/users/author'
      const noteId = `${remoteAuthor}/statuses/reply-to-update`
      const initialNote = MockMastodonActivityPubNote({
        id: noteId,
        from: remoteAuthor,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [localActorId],
        inReplyTo: localStatusId,
        content: '<p>Initial content</p>'
      })

      await createNoteJob(database, {
        id: 'initial-reply-job',
        name: CREATE_NOTE_JOB_NAME,
        data: initialNote,
        verifiedSenderActorId: remoteAuthor
      })

      queueSpy.mockClear()

      const updatedNote = {
        ...initialNote,
        content: '<p>Updated content</p>',
        updated: new Date().toISOString()
      }

      await updateNoteJob(database, {
        id: 'update-reply-job',
        name: UPDATE_NOTE_JOB_NAME,
        data: updatedNote,
        verifiedSenderActorId: remoteAuthor
      })

      const forwardCalls = queueSpy.mock.calls.filter(
        ([message]: [JobMessage]) => message.name === FORWARD_ACTIVITY_JOB_NAME
      )
      expect(forwardCalls).toHaveLength(1)
      const data = forwardCalls[0][0].data as {
        activity: { type: string }
        inboxes: string[]
        localActorId: string
      }
      expect(data.activity.type).toBe('Update')
      expect(data.inboxes).toContain('https://update-follower.test/inbox')
      expect(data.localActorId).toBe(localActorId)
    })

    it('splits a large forwarding fan-out across bounded job messages', async () => {
      const actor1 = await database.getActorFromUsername({
        username: seedActor1.username,
        domain: seedActor1.domain
      })
      const localActorId = actor1!.id

      const localStatusId = `${localActorId}/statuses/parent-for-update-fanout`
      await database.createNote({
        id: localStatusId,
        url: localStatusId,
        actorId: localActorId,
        text: 'parent note for update',
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: []
      })

      const remoteAuthor = 'https://update-author.test/users/author'
      const noteId = `${remoteAuthor}/statuses/reply-to-update-fanout`
      const initialNote = MockMastodonActivityPubNote({
        id: noteId,
        from: remoteAuthor,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [localActorId],
        inReplyTo: localStatusId,
        content: '<p>Initial content</p>'
      })

      await createNoteJob(database, {
        id: 'initial-reply-fanout-job',
        name: CREATE_NOTE_JOB_NAME,
        data: initialNote,
        verifiedSenderActorId: remoteAuthor
      })

      queueSpy.mockClear()
      const manyInboxes = Array.from(
        { length: MAX_FORWARD_INBOXES_PER_JOB * 2 + 1 },
        (_, index) => `https://fanout${index}.example/inbox`
      )
      vi.mocked(resolveForwardingInboxes).mockResolvedValueOnce(manyInboxes)

      await updateNoteJob(database, {
        id: 'update-reply-fanout-job',
        name: UPDATE_NOTE_JOB_NAME,
        data: {
          ...initialNote,
          content: '<p>Updated content</p>',
          updated: new Date().toISOString()
        },
        verifiedSenderActorId: remoteAuthor
      })

      const forwardCalls = queueSpy.mock.calls.filter(
        ([message]: [JobMessage]) => message.name === FORWARD_ACTIVITY_JOB_NAME
      )
      expect(forwardCalls.length).toBeGreaterThan(1)
      const chunks = forwardCalls.map(
        ([message]) => (message.data as { inboxes: string[] }).inboxes
      )
      for (const chunk of chunks) {
        expect(chunk.length).toBeLessThanOrEqual(MAX_FORWARD_INBOXES_PER_JOB)
      }
      expect(chunks.flat()).toEqual(manyInboxes)
    })

    // The queue (and QStash) dedupe by job id, and a receiver dedupes inbound
    // activities by id, so a fixed id per note silently drops every edit after
    // the first. Each edit must forward under its own ids, while a retry of the
    // same edit must still derive the same ones.
    const seedForwardingScenario = async (suffix: string) => {
      const actor1 = await database.getActorFromUsername({
        username: seedActor1.username,
        domain: seedActor1.domain
      })
      const localActorId = actor1!.id

      const localStatusId = `${localActorId}/statuses/parent-for-update-revision-${suffix}`
      await database.createNote({
        id: localStatusId,
        url: localStatusId,
        actorId: localActorId,
        text: 'parent note for update revision',
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: []
      })

      await database.createFollow({
        actorId: `https://update-revision-follower.test/users/${suffix}`,
        targetActorId: localActorId,
        status: 'Accepted',
        inbox: `https://update-revision-follower.test/users/${suffix}/inbox`,
        sharedInbox: 'https://update-revision-follower.test/inbox'
      })

      const remoteAuthor = `https://update-revision-author.test/users/${suffix}`
      const noteId = `${remoteAuthor}/statuses/reply-to-update-revision`
      const initialNote = MockMastodonActivityPubNote({
        id: noteId,
        from: remoteAuthor,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [localActorId],
        inReplyTo: localStatusId,
        content: '<p>Initial content</p>'
      })

      await createNoteJob(database, {
        id: `initial-reply-revision-${suffix}`,
        name: CREATE_NOTE_JOB_NAME,
        data: initialNote,
        verifiedSenderActorId: remoteAuthor
      })

      return { remoteAuthor, initialNote }
    }

    const forwardedMessages = () =>
      queueSpy.mock.calls
        .filter(
          ([message]: [JobMessage]) =>
            message.name === FORWARD_ACTIVITY_JOB_NAME
        )
        .map(([message]: [JobMessage]) => message)

    const forwardedActivityId = (message: JobMessage) =>
      (message.data as { activity: { id: string } }).activity.id

    it('forwards two Update activities of the same note under different ids, even with the same updated', async () => {
      const { remoteAuthor, initialNote } =
        await seedForwardingScenario('distinct')
      // A peer that does not bump `updated` between edits still sends each
      // edit as its own Update activity.
      const updated = '2026-01-01T00:00:00.000Z'

      queueSpy.mockClear()
      await updateNoteJob(database, {
        id: 'update-revision-first',
        name: UPDATE_NOTE_JOB_NAME,
        data: { ...initialNote, content: '<p>First edit</p>', updated },
        verifiedSenderActorId: remoteAuthor
      })
      const first = forwardedMessages()
      expect(first).toHaveLength(1)

      queueSpy.mockClear()
      await updateNoteJob(database, {
        id: 'update-revision-second',
        name: UPDATE_NOTE_JOB_NAME,
        data: { ...initialNote, content: '<p>Second edit</p>', updated },
        verifiedSenderActorId: remoteAuthor
      })
      const second = forwardedMessages()
      expect(second).toHaveLength(1)

      expect(second[0].id).not.toEqual(first[0].id)
      expect(forwardedActivityId(second[0])).not.toEqual(
        forwardedActivityId(first[0])
      )
    })

    it('derives the same forwarding ids for a retry of the same Update activity', async () => {
      const { remoteAuthor, initialNote } =
        await seedForwardingScenario('retry')
      const edit = { ...initialNote, content: '<p>Retried edit</p>' }

      queueSpy.mockClear()
      await updateNoteJob(database, {
        id: 'update-retry',
        name: UPDATE_NOTE_JOB_NAME,
        data: edit,
        verifiedSenderActorId: remoteAuthor
      })
      const first = forwardedMessages()
      expect(first).toHaveLength(1)
      expect(forwardedActivityId(first[0])).toEqual(
        `${initialNote.id}#updates/${getHashFromString('update-retry')}`
      )

      queueSpy.mockClear()
      await updateNoteJob(database, {
        id: 'update-retry',
        name: UPDATE_NOTE_JOB_NAME,
        data: edit,
        verifiedSenderActorId: remoteAuthor
      })
      const second = forwardedMessages()
      expect(second).toHaveLength(1)

      expect(second[0].id).toEqual(first[0].id)
      expect(forwardedActivityId(second[0])).toEqual(
        forwardedActivityId(first[0])
      )
    })

    it('skips forwarding and completes when the policy cannot be decided', async () => {
      const { remoteAuthor, initialNote } =
        await seedForwardingScenario('policy-unavailable')
      const warn = vi.spyOn(logger, 'warn')
      vi.mocked(resolveForwardingInboxes).mockRejectedValueOnce(
        new FederationPolicyUnavailableError()
      )

      try {
        queueSpy.mockClear()
        await expect(
          updateNoteJob(database, {
            id: 'update-policy-unavailable',
            name: UPDATE_NOTE_JOB_NAME,
            data: {
              ...initialNote,
              content: '<p>Updated while policy unavailable</p>',
              updated: new Date().toISOString()
            },
            verifiedSenderActorId: remoteAuthor
          })
        ).resolves.toBeUndefined()

        expect(warn).toHaveBeenCalledWith(
          expect.objectContaining({
            message: 'Skipped inbox forwarding: federation policy unavailable'
          })
        )
        expect(forwardedMessages()).toHaveLength(0)

        const status = (await database.getStatus({
          statusId: initialNote.id
        })) as StatusNote
        expect(status.text).toEqual('<p>Updated while policy unavailable</p>')
        expect(status.edits).toHaveLength(1)
      } finally {
        warn.mockRestore()
      }
    })

    it('still propagates any other forwarding error', async () => {
      const { remoteAuthor, initialNote } = await seedForwardingScenario(
        'forward-other-error'
      )
      vi.mocked(resolveForwardingInboxes).mockRejectedValueOnce(
        new Error('forwarding exploded')
      )

      queueSpy.mockClear()
      await expect(
        updateNoteJob(database, {
          id: 'update-forward-other-error',
          name: UPDATE_NOTE_JOB_NAME,
          data: {
            ...initialNote,
            content: '<p>Updated before error</p>',
            updated: new Date().toISOString()
          },
          verifiedSenderActorId: remoteAuthor
        })
      ).rejects.toThrow('forwarding exploded')
      expect(forwardedMessages()).toHaveLength(0)
    })
  })

  describe('newly mentioned local user notifications on remote Update', () => {
    let actor1: Actor
    let actor2: Actor

    beforeAll(async () => {
      actor1 = (await database.getActorFromUsername({
        username: seedActor1.username,
        domain: seedActor1.domain
      })) as Actor
      actor2 = (await database.getActorFromUsername({
        username: seedActor2.username,
        domain: seedActor2.domain
      })) as Actor
    })

    beforeEach(() => {
      vi.mocked(sendNotificationAlerts).mockClear()
    })

    it('notifies a local user newly mentioned by a remote edit once without re-notifying existing mentions', async () => {
      const noteId = `${EXTERNAL_ACTOR1}/statuses/remote-edit-new-mention`
      const initialNote = {
        ...MockMastodonActivityPubNote({
          id: noteId,
          from: EXTERNAL_ACTOR1,
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: [actor1.id],
          content: '<p>Hello @test1</p>'
        }),
        tag: [
          {
            type: 'Mention' as const,
            href: actor1.id,
            name: '@test1@llun.test'
          }
        ]
      }
      await createNoteJob(database, {
        id: 'create-remote-edit-new-mention',
        name: CREATE_NOTE_JOB_NAME,
        data: initialNote
      })
      vi.mocked(sendNotificationAlerts).mockClear()

      await updateNoteJob(database, {
        id: 'update-remote-edit-new-mention',
        name: UPDATE_NOTE_JOB_NAME,
        data: {
          ...initialNote,
          cc: [actor1.id, actor2.id],
          content: '<p>Hello @test1 and @test2</p>',
          tag: [
            {
              type: 'Mention' as const,
              href: actor1.id,
              name: '@test1@llun.test'
            },
            {
              type: 'Mention' as const,
              href: actor2.id,
              name: '@test2@llun.test'
            }
          ]
        }
      })

      const actor2Notifications = (
        await database.getNotifications({ actorId: actor2.id, limit: 100 })
      ).filter((n) => n.statusId === noteId)
      expect(actor2Notifications).toHaveLength(1)
      expect(actor2Notifications[0]).toMatchObject({
        type: NotificationType.enum.mention,
        sourceActorId: EXTERNAL_ACTOR1,
        groupKey: `mention:${noteId}`
      })
      expect(vi.mocked(sendNotificationAlerts)).toHaveBeenCalledTimes(1)
      expect(vi.mocked(sendNotificationAlerts)).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: actor2.id,
          sourceActorId: EXTERNAL_ACTOR1,
          statusId: noteId,
          events: [
            expect.objectContaining({
              type: NotificationType.enum.mention,
              notificationId: actor2Notifications[0].id
            })
          ]
        })
      )

      const actor1Notifications = (
        await database.getNotifications({ actorId: actor1.id, limit: 100 })
      ).filter((n) => n.statusId === noteId)
      expect(actor1Notifications).toHaveLength(1)
    })

    it('notifies a local user whose Mention href is the profile URL form', async () => {
      const noteId = `${EXTERNAL_ACTOR1}/statuses/remote-edit-profile-url-mention`
      const initialNote = MockMastodonActivityPubNote({
        id: noteId,
        from: EXTERNAL_ACTOR1,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        content: '<p>Before edit</p>'
      })
      await createNoteJob(database, {
        id: 'create-remote-edit-profile-url-mention',
        name: CREATE_NOTE_JOB_NAME,
        data: initialNote
      })
      vi.mocked(sendNotificationAlerts).mockClear()

      // Some servers address a Mention by the actor's profile URL rather than
      // its id; the local actor behind it must still be notified.
      await updateNoteJob(database, {
        id: 'update-remote-edit-profile-url-mention',
        name: UPDATE_NOTE_JOB_NAME,
        data: {
          ...initialNote,
          cc: [actor1.id],
          content: '<p>Edited note mentioning @test1</p>',
          tag: [
            {
              type: 'Mention' as const,
              href: 'https://llun.test/@test1',
              name: '@test1@llun.test'
            }
          ]
        }
      })

      const notifications = (
        await database.getNotifications({ actorId: actor1.id, limit: 100 })
      ).filter((n) => n.statusId === noteId)
      expect(notifications).toHaveLength(1)
      expect(notifications[0]).toMatchObject({
        type: NotificationType.enum.mention,
        sourceActorId: EXTERNAL_ACTOR1,
        groupKey: `mention:${noteId}`
      })
      expect(vi.mocked(sendNotificationAlerts)).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: actor1.id,
          statusId: noteId
        })
      )
    })

    it('does not notify again when the same remote Update is re-delivered', async () => {
      const noteId = `${EXTERNAL_ACTOR1}/statuses/remote-edit-redelivery`
      const initialNote = MockMastodonActivityPubNote({
        id: noteId,
        from: EXTERNAL_ACTOR1,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        content: '<p>Initial note</p>'
      })
      await createNoteJob(database, {
        id: 'create-remote-edit-redelivery',
        name: CREATE_NOTE_JOB_NAME,
        data: initialNote
      })
      vi.mocked(sendNotificationAlerts).mockClear()

      const updatedPayload = {
        ...initialNote,
        cc: [actor2.id],
        content: '<p>Edited note mentioning @test2</p>',
        tag: [
          {
            type: 'Mention' as const,
            href: actor2.id,
            name: '@test2@llun.test'
          }
        ]
      }

      await updateNoteJob(database, {
        id: 'update-remote-edit-redelivery-1',
        name: UPDATE_NOTE_JOB_NAME,
        data: updatedPayload
      })
      await updateNoteJob(database, {
        id: 'update-remote-edit-redelivery-2',
        name: UPDATE_NOTE_JOB_NAME,
        data: updatedPayload
      })

      const actor2Notifications = (
        await database.getNotifications({ actorId: actor2.id, limit: 100 })
      ).filter((n) => n.statusId === noteId)
      expect(actor2Notifications).toHaveLength(1)
      expect(vi.mocked(sendNotificationAlerts)).toHaveBeenCalledTimes(1)
    })

    it('never creates a reply notification when a remote reply is edited', async () => {
      const localParentId = `${actor1.id}/statuses/parent-for-remote-reply-edit`
      await database.createNote({
        id: localParentId,
        url: localParentId,
        actorId: actor1.id,
        text: 'Local parent note',
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: []
      })

      const remoteReplyId = `${EXTERNAL_ACTOR1}/statuses/remote-reply-edited`
      const initialReply = {
        ...MockMastodonActivityPubNote({
          id: remoteReplyId,
          from: EXTERNAL_ACTOR1,
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: [actor1.id],
          inReplyTo: localParentId,
          content: '<p>@test1 initial reply</p>'
        }),
        tag: [
          {
            type: 'Mention' as const,
            href: actor1.id,
            name: '@test1@llun.test'
          }
        ]
      }
      await createNoteJob(database, {
        id: 'create-remote-reply-edited',
        name: CREATE_NOTE_JOB_NAME,
        data: initialReply
      })
      vi.mocked(sendNotificationAlerts).mockClear()

      await updateNoteJob(database, {
        id: 'update-remote-reply-edited',
        name: UPDATE_NOTE_JOB_NAME,
        data: {
          ...initialReply,
          cc: [actor1.id, actor2.id],
          content: '<p>@test1 edited reply adding @test2</p>',
          tag: [
            {
              type: 'Mention' as const,
              href: actor1.id,
              name: '@test1@llun.test'
            },
            {
              type: 'Mention' as const,
              href: actor2.id,
              name: '@test2@llun.test'
            }
          ]
        }
      })

      const actor1Notifications = (
        await database.getNotifications({ actorId: actor1.id, limit: 100 })
      ).filter((n) => n.statusId === remoteReplyId)
      expect(actor1Notifications).toHaveLength(1)
      expect(actor1Notifications[0].type).toBe(NotificationType.enum.reply)

      const actor2Notifications = (
        await database.getNotifications({ actorId: actor2.id, limit: 100 })
      ).filter((n) => n.statusId === remoteReplyId)
      expect(actor2Notifications).toHaveLength(1)
      expect(actor2Notifications[0].type).toBe(NotificationType.enum.mention)
    })

    it('does not notify when the remote author is blocked', async () => {
      await database.createBlock({
        actorId: actor1.id,
        targetActorId: EXTERNAL_ACTOR1,
        uri: `${actor1.id}#blocks/remote-edit-blocked-author`
      })

      try {
        const noteId = `${EXTERNAL_ACTOR1}/statuses/remote-edit-blocked`
        const initialNote = MockMastodonActivityPubNote({
          id: noteId,
          from: EXTERNAL_ACTOR1,
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: [],
          content: '<p>Before edit</p>'
        })
        await createNoteJob(database, {
          id: 'create-remote-edit-blocked',
          name: CREATE_NOTE_JOB_NAME,
          data: initialNote
        })
        vi.mocked(sendNotificationAlerts).mockClear()

        await updateNoteJob(database, {
          id: 'update-remote-edit-blocked',
          name: UPDATE_NOTE_JOB_NAME,
          data: {
            ...initialNote,
            cc: [actor1.id, actor2.id],
            content: '<p>Mentioning @test1 and @test2</p>',
            tag: [
              {
                type: 'Mention' as const,
                href: actor1.id,
                name: '@test1@llun.test'
              },
              {
                type: 'Mention' as const,
                href: actor2.id,
                name: '@test2@llun.test'
              }
            ]
          }
        })

        const blockedActorNotifications = (
          await database.getNotifications({ actorId: actor1.id, limit: 100 })
        ).filter((n) => n.statusId === noteId)
        const unblockedActorNotifications = (
          await database.getNotifications({ actorId: actor2.id, limit: 100 })
        ).filter((n) => n.statusId === noteId)

        expect(blockedActorNotifications).toHaveLength(0)
        expect(unblockedActorNotifications).toHaveLength(1)
        expect(vi.mocked(sendNotificationAlerts)).toHaveBeenCalledTimes(1)
        expect(vi.mocked(sendNotificationAlerts)).toHaveBeenCalledWith(
          expect.objectContaining({
            actorId: actor2.id,
            statusId: noteId
          })
        )
      } finally {
        await database.deleteBlock({
          actorId: actor1.id,
          targetActorId: EXTERNAL_ACTOR1
        })
      }
    })
  })
})
