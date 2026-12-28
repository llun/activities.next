/** @vitest-size medium */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { inTransaction } from '@/lib/database/kysely'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID } from '@/lib/stub/seed/actor1'
import { ACTOR2_ID } from '@/lib/stub/seed/actor2'

import {
  describePhotos,
  isNameVisible,
  isOldApiName,
  isOldArchiveName,
  parseArgs,
  undoDescriptions
} from './describeStravaPhotos'

describe('describeStravaPhotos parseArgs', () => {
  it('is a dry run unless told to apply', () => {
    expect(parseArgs([])).toEqual({ apply: false })
    expect(parseArgs(['--apply', '--dry-run']).apply).toBe(false)
    expect(parseArgs(['--undo', 'old.jsonl'])).toEqual({
      apply: false,
      undo: 'old.jsonl'
    })
  })

  it('reads every flag', () => {
    expect(
      parseArgs(['--apply', '--actor', ACTOR1_ID, '--save-to', 'old.jsonl'])
    ).toEqual({ apply: true, actorId: ACTOR1_ID, saveTo: 'old.jsonl' })
  })

  it.each([
    [['--actor']],
    [['--save-to', '--apply']],
    [['--undo']],
    [['--undo', 'old.jsonl', '--actor', ACTOR1_ID]],
    [['--nope']]
  ])('rejects %j', (args) => {
    expect(() => parseArgs(args)).toThrow()
  })
})

describe('the names imports wrote', () => {
  it.each([
    ['Strava photo ab-12', 'strava-99-ab-12.jpg', true],
    ['Strava photo 2', 'strava-99-2.png', true],
    ['Strava photo 3', 'strava-99-2.png', false],
    ['Strava photo ab-12 at the top', 'strava-99-ab-12.jpg', false],
    ['Strava photo ab-12', 'IMG_1.jpg', false]
  ])('API: %j on %s is %s', (name, fileName, expected) => {
    expect(isOldApiName(name, fileName)).toBe(expected)
  })

  const long = `${'a'.repeat(200)}.jpg`
  it.each([
    ['IMG_1.jpg', 'IMG_1.jpg', true],
    ['IMG_1.jpg (2)', 'IMG_1.jpg', true],
    ['IMG_1 (12).jpg', 'IMG_1.jpg', true],
    ['a'.repeat(150), long, true],
    [`${'a'.repeat(142)} (2).jpg`, long, true],
    ['IMG_1.jpg (1)', 'IMG_1.jpg', false],
    ['IMG_1.jpg (2) edited', 'IMG_1.jpg', false],
    ['IMG_2.jpg', 'IMG_1.jpg', false],
    ['The harbour', 'IMG_1.jpg', false]
  ])('archive: %j on %s is %s', (name, fileName, expected) => {
    expect(isOldArchiveName(name, fileName)).toBe(expected)
  })
})

describe('isNameVisible', () => {
  it.each([
    ['Evening loop', '🏃 Evening loop 5 km', true],
    ['Tom & me', 'With Tom & me', true],
    ['Al', 'Also ran', false],
    ['Evening loop', '', false],
    ['<br>', 'Anything', false]
  ])('%j in %j is %s', (name, text, expected) => {
    expect(isNameVisible(name, [text])).toBe(expected)
  })
})

describe('describePhotos', () => {
  let testDatabase: ReturnType<typeof createTestDatabase>
  let database: Database
  const db = () => testDatabase.db
  let directory: string
  let saveTo: string
  let log: ReturnType<typeof vi.fn<(message: string) => void>>

  const seedPhoto = async ({
    key,
    actorId = ACTOR1_ID,
    name,
    fileName,
    description = null,
    batch = null,
    activityType = 'run',
    text = description ?? key,
    title = null,
    hasMedia = true
  }: {
    key: string
    actorId?: string
    name: string
    fileName: string | null
    description?: string | null
    batch?: string | null
    activityType?: string | null
    /** What the post says: the activity's name unless a test takes it out. */
    text?: string
    /** The activity's own title, shown when the post says nothing. */
    title?: string | null
    hasMedia?: boolean
  }) => {
    const statusId = `${actorId}/statuses/${key}`
    await database.createNote({
      id: statusId,
      url: statusId,
      actorId,
      to: ['https://www.w3.org/ns/activitystreams#Public'],
      cc: [],
      text
    })
    const now = new Date()
    await db()
      .insertInto('fitness_files')
      .values({
        id: `file-${key}`,
        actorId,
        statusId,
        path: `fitness/${key}.fit`,
        fileName: `${key}.fit`,
        fileType: 'fit',
        mimeType: 'application/vnd.ant.fit',
        bytes: 1,
        processingStatus: 'completed',
        isPrimary: true,
        activityType,
        description: title,
        importBatchId: batch,
        createdAt: now,
        updatedAt: now
      })
      .execute()
    const media = await db()
      .insertInto('medias')
      .values({
        actorId,
        original: `medias/${key}.jpg`,
        originalBytes: 1,
        originalMimeType: 'image/jpeg',
        originalMetaData: JSON.stringify({ width: 1, height: 1 }),
        originalFileName: fileName,
        description,
        createdAt: now,
        updatedAt: now
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    await database.createAttachment({
      actorId,
      statusId,
      mediaType: 'image/jpeg',
      url: `https://llun.test/api/v1/files/medias/${key}.jpg`,
      name,
      mediaId: `${media.id}`
    })
    if (!hasMedia) {
      await db().deleteFrom('medias').where('id', '=', media.id).execute()
    }
  }

  const names = async () =>
    Object.fromEntries(
      (
        await db()
          .selectFrom('attachments')
          .select(['url', 'name'])
          .where('url', 'like', '%/files/medias/%')
          .execute()
      ).map(({ url, name }) => [path.parse(url!).name, name])
    )

  const ARCHIVE = 'strava-archive:archive-1'
  const before = {
    api: 'Strava photo p1',
    unnamed: 'Strava photo p2',
    written: 'Strava photo of the harbour',
    stray: 'Strava photo p4',
    archive: 'IMG_1.jpg',
    'archive-written': 'Two riders on a bridge',
    'archive-composer': 'IMG_3.jpg',
    'not-archive': 'IMG_4.jpg',
    other: 'Strava photo p5'
  }

  beforeEach(async () => {
    testDatabase = createTestDatabase()
    database = testDatabase.database
    await testDatabase.prepare()
    await database.migrate()
    await seedDatabase(database)
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'strava-photos-'))
    saveTo = path.join(directory, 'saved', 'old.jsonl')
    log = vi.fn()

    const photo = (
      key: keyof typeof before,
      values: Omit<Parameters<typeof seedPhoto>[0], 'key' | 'name'>
    ) => seedPhoto({ key, name: before[key], ...values })
    await photo('api', {
      fileName: 'strava-1-p1.jpg',
      description: 'Evening loop'
    })
    await photo('unnamed', {
      fileName: 'strava-1-p2.jpg',
      description: 'Strava activity photo'
    })
    await photo('written', {
      fileName: 'strava-1-p3.jpg',
      description: 'Evening loop'
    })
    await photo('stray', { fileName: null, description: 'Evening loop' })
    await photo('archive', {
      fileName: 'IMG_1.jpg',
      description: 'Sunday ride',
      batch: ARCHIVE
    })
    await photo('archive-written', {
      fileName: 'IMG_2.jpg',
      description: 'Sunday ride',
      batch: ARCHIVE
    })
    // Added by hand to an imported post: the person typed the file's name.
    await photo('archive-composer', {
      fileName: 'IMG_3.jpg',
      description: 'IMG_3.jpg',
      batch: ARCHIVE
    })
    await photo('not-archive', {
      fileName: 'IMG_4.jpg',
      description: 'Sunday ride'
    })
    await photo('other', {
      actorId: ACTOR2_ID,
      fileName: 'strava-2-p5.jpg',
      description: 'Lunch walk'
    })
  })

  afterEach(async () => {
    await database.destroy()
    await fs.rm(directory, { recursive: true, force: true })
  })

  const after = {
    ...before,
    api: 'Evening loop',
    unnamed: 'Photo from a run',
    archive: 'Sunday ride',
    other: 'Lunch walk'
  }

  it('prints what it would do and writes nothing in a dry run', async () => {
    const summary = await describePhotos({
      db: db(),
      options: { apply: false, saveTo },
      log
    })

    expect(summary).toEqual({
      fromApi: 3,
      fromArchive: 1,
      nameNotShownFromApi: 0,
      nameNotShownFromArchive: 0,
      left: 1,
      changed: 0
    })
    expect(log).toHaveBeenCalledWith('  "Strava photo p1" -> "Evening loop"')
    expect(await names()).toEqual(before)
    await expect(fs.stat(saveTo)).rejects.toThrow('ENOENT')
  })

  it('changes only what an import wrote, after saving the old text', async () => {
    const summary = await describePhotos({
      db: db(),
      options: { apply: true, saveTo },
      log
    })

    expect(summary).toMatchObject({ changed: 4, savedTo: saveTo })
    expect(await names()).toEqual(after)
    const saved = (await fs.readFile(saveTo, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(saved.map(({ oldText }) => oldText).sort()).toEqual([
      'IMG_1.jpg',
      'Strava photo p1',
      'Strava photo p2',
      'Strava photo p5'
    ])
    // Search finds the photo by what it says now, and nothing is queued for
    // other servers.
    const document = await db()
      .selectFrom('search_documents')
      .select('documentText')
      .where('entityId', '=', `${ACTOR1_ID}/statuses/api`)
      .executeTakeFirstOrThrow()
    expect(document.documentText.toLowerCase()).toContain('evening loop')
    expect(
      await db().selectFrom('queue_jobs').selectAll().execute()
    ).toHaveLength(0)
  })

  it('uses a name only where the post already shows it', async () => {
    const seed = (
      key: string,
      values: Partial<Parameters<typeof seedPhoto>[0]>
    ) =>
      seedPhoto({
        key,
        name: `Strava photo ${key}`,
        fileName: `strava-9-${key}.jpg`,
        description: 'Home to the clinic',
        text: '🏃 Run\n5 km in 30m',
        ...values
      })
    const archive = { name: 'IMG_9.jpg', fileName: 'IMG_9.jpg', batch: ARCHIVE }
    await seed('gone', {})
    await seed('gone-archive', archive)
    // The title is on the file, but the post shows its own text instead.
    await seed('hidden-title', { ...archive, title: 'Home to the clinic' })
    await seed('titled', { ...archive, text: '', title: 'Home to the clinic' })

    const summary = await describePhotos({
      db: db(),
      options: { apply: true, saveTo },
      log
    })

    expect(summary).toMatchObject({
      fromApi: 4,
      fromArchive: 4,
      nameNotShownFromApi: 1,
      nameNotShownFromArchive: 2
    })
    expect(await names()).toEqual({
      ...after,
      gone: 'Photo from a run',
      'gone-archive': 'Photo from a run',
      'hidden-title': 'Photo from a run',
      titled: 'Home to the clinic'
    })
    expect(log).toHaveBeenCalledWith(
      "Photos from Strava imports:  4 (1 by sport: the post does not show the activity's name)"
    )
  })

  it('counts a photo without a media row, but not another server’s', async () => {
    await seedPhoto({
      key: 'rowless',
      name: 'Strava photo p6',
      fileName: 'strava-1-p6.jpg',
      hasMedia: false
    })
    const remoteId = 'https://other.test/users/runner'
    const statusId = `${remoteId}/statuses/1`
    await database.createNote({
      id: statusId,
      url: statusId,
      actorId: remoteId,
      to: ['https://www.w3.org/ns/activitystreams#Public'],
      cc: [],
      text: 'Run'
    })
    await database.createAttachment({
      actorId: remoteId,
      statusId,
      mediaType: 'image/jpeg',
      url: 'https://other.test/p7.jpg',
      name: 'Strava photo p7'
    })

    const summary = await describePhotos({
      db: db(),
      options: { apply: false },
      log
    })
    expect(summary.left).toBe(2)
  })

  it('joins a transaction that is already open', async () => {
    const summary = await inTransaction(db(), (trx) =>
      describePhotos({ db: trx, options: { apply: true, saveTo }, log })
    )
    expect(summary.changed).toBe(4)
    expect(await names()).toEqual(after)
  })

  it('finds nothing more to do the second time', async () => {
    const options = { apply: true, saveTo }
    await describePhotos({ db: db(), options, log })
    const again = await describePhotos({
      db: db(),
      options: { ...options, saveTo: path.join(directory, 'second.jsonl') },
      log
    })

    expect(again).toMatchObject({ fromApi: 0, fromArchive: 0, changed: 0 })
    expect(await names()).toEqual(after)
  })

  it('stops before writing when the file to save to exists', async () => {
    await fs.mkdir(path.dirname(saveTo))
    await fs.writeFile(saveTo, 'an earlier run')

    await expect(
      describePhotos({ db: db(), options: { apply: true, saveTo }, log })
    ).rejects.toThrow('EEXIST')
    expect(await names()).toEqual(before)
    expect(await fs.readFile(saveTo, 'utf8')).toBe('an earlier run')
  })

  it('keeps to one actor when asked', async () => {
    await describePhotos({
      db: db(),
      options: { apply: true, saveTo, actorId: ACTOR2_ID },
      log
    })
    expect(await names()).toEqual({ ...before, other: 'Lunch walk' })
  })

  it('puts the old text back, but not over a later edit', async () => {
    await describePhotos({ db: db(), options: { apply: true, saveTo }, log })
    await db()
      .updateTable('attachments')
      .set({ name: 'Me at the top' })
      .where('name', '=', 'Sunday ride')
      .where('statusId', '=', `${ACTOR1_ID}/statuses/archive`)
      .execute()
    const undo = (apply: boolean) =>
      undoDescriptions({ db: db(), options: { apply, undo: saveTo }, log })

    expect(await undo(false)).toEqual({ saved: 4, changed: 0 })
    expect(await names()).toEqual({ ...after, archive: 'Me at the top' })

    expect(await undo(true)).toEqual({ saved: 4, changed: 3 })
    expect(await names()).toEqual({ ...before, archive: 'Me at the top' })
  })

  it('ignores a last line that was cut off while saving', async () => {
    await describePhotos({ db: db(), options: { apply: true, saveTo }, log })
    await fs.appendFile(saveTo, '{"attachmentId":"a","oldT')
    expect(
      await undoDescriptions({
        db: db(),
        options: { apply: true, undo: saveTo },
        log
      })
    ).toEqual({ saved: 4, changed: 4 })
    expect(await names()).toEqual(before)
  })

  it('changes nothing from a damaged file', async () => {
    await describePhotos({ db: db(), options: { apply: true, saveTo }, log })
    await fs.appendFile(saveTo, '{"attachmentId":\n')
    await expect(
      undoDescriptions({
        db: db(),
        options: { apply: true, undo: saveTo },
        log
      })
    ).rejects.toThrow()
    expect(await names()).toEqual(after)
  })
})
