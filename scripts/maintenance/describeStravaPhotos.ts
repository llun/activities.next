#!/usr/bin/env -S node scripts/run.cjs
/**
 * Gives photos that older Strava imports attached the description new ones get:
 * the activity's name, or its sport when it had none ("Photo from a run"). A
 * name is used only where readers can see it with the post already: the owner
 * may have edited it out, or the import withheld it.
 * Until then an import wrote `Strava photo <id>`, and an archive import the
 * photo's file name.
 *
 * It only touches a description that is still exactly what the import wrote:
 *   - `Strava photo <key>` on a photo stored as `strava-<activity>-<key>.<ext>`.
 *     A re-import recognises a photo by either, so one stored without that file
 *     name keeps its description, or it would be attached again.
 *   - the stored file name (or what the import shortened or numbered it to) on
 *     a photo of a post that came from a Strava archive.
 * A description someone wrote never matches.
 *
 * A dry run by default. With --apply it writes each batch's old text to a file
 * first, and --undo puts that text back wherever nobody has changed it since.
 * It writes to this database only: nothing is sent to other servers, which keep
 * the description they have. Search is brought up to date with each batch. Safe
 * to repeat.
 *
 * Usage:
 *   NODE_ENV=production scripts/maintenance/describeStravaPhotos.ts \
 *     [--apply] [--actor <actorId>] [--save-to <file>]
 *   NODE_ENV=production scripts/maintenance/describeStravaPhotos.ts \
 *     --undo <file> [--apply]
 *
 * Options:
 *   --dry-run         Print counts and up to 20 examples, change nothing (default)
 *   --apply           Write the new descriptions (or, with --undo, the old ones)
 *   --actor <id>      Only this actor's photos
 *   --save-to <file>  Where to save the old text; must not exist yet
 *                     (default: backups/strava-photo-descriptions-<time>.jsonl)
 *   --undo <file>     Put back the old text a run saved in this file
 */
import { loadEnvConfig } from '@next/env'
import fs from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'

import { getConfig } from '@/lib/config'
import { indexStatusSearchDocumentsByIds } from '@/lib/database/domains/search/statuses'
import { type Db, inTransaction } from '@/lib/database/kysely'
import { isLocalActor } from '@/lib/database/kysely/visibility/localActor'
import { openScriptDatabase } from '@/lib/database/scriptDatabase'
import { parseStatusContent } from '@/lib/database/utils/parseStatusContent'
import { buildKeywordMatcher } from '@/lib/services/filters/applyFilters'
import { getActivityPhotoDescription } from '@/lib/services/fitness-files/activityPhotoDescription'
import { getActivityTitle } from '@/lib/services/fitness-files/activityTitle'
import { getStravaArchiveImportBatchId } from '@/lib/services/strava/archiveImport'
import { htmlToPlainText } from '@/lib/utils/text/htmlToPlainText'

import { printDatabaseBanner } from '../fitness/describeConnection'

const BATCH_SIZE = 200
const EXAMPLE_LIMIT = 20
// What an import wrote on the media when the activity had no name.
const UNNAMED_DESCRIPTIONS = ['Strava activity photo', 'Strava archive media']
// How long an archive import let a file name get before it cut it.
const ARCHIVE_NAME_LIMIT = 150

export interface DescribeOptions {
  apply: boolean
  actorId?: string
  saveTo?: string
  undo?: string
}

export const parseArgs = (args: string[]): DescribeOptions => {
  const options: DescribeOptions = { apply: false }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    const value = () => {
      const next = args[++i]
      if (!next || next.startsWith('--'))
        throw new Error(`${arg} needs a value`)
      return next
    }
    if (arg === '--dry-run') options.apply = false
    else if (arg === '--apply') options.apply = true
    else if (arg === '--actor') options.actorId = value()
    else if (arg === '--save-to') options.saveTo = value()
    else if (arg === '--undo') options.undo = value()
    else throw new Error(`Unknown option: ${arg}`)
  }
  if (options.undo && (options.actorId || options.saveTo)) {
    throw new Error('--undo takes no --actor or --save-to')
  }
  return options
}

/** `Strava photo <key>`, for a photo whose stored file name carries the key. */
export const isOldApiName = (name: string, fileName: string): boolean => {
  const key = /^strava-\d+-(.+)\.[^.]+$/.exec(fileName)?.[1]
  return key !== undefined && name === `Strava photo ${key}`
}

/**
 * The name an archive import gave a photo: its file name, cut to 150
 * characters, and numbered from 2 when the post already had one of that name
 * (after the extension by the job, before it by `importStravaArchive.ts`).
 */
export const isOldArchiveName = (name: string, fileName: string): boolean => {
  const cut = (text: string) => text.slice(0, ARCHIVE_NAME_LIMIT)
  if (name === cut(fileName)) return true
  const suffix = / \((?:[2-9]|[1-9]\d{1,2})\)/.exec(name)?.[0]
  if (!suffix) return false
  const { name: stem, ext } = path.parse(fileName)
  return (
    name === cut(`${cut(fileName)}${suffix}`) ||
    name ===
      `${stem.slice(0, ARCHIVE_NAME_LIMIT - ext.length - suffix.length)}${suffix}${ext}`
  )
}

const SavedChange = z.object({
  attachmentId: z.string(),
  oldText: z.string(),
  newText: z.string()
})
type SavedChange = z.infer<typeof SavedChange>
type Change = SavedChange & { statusId: string }

// The posts of activities that came from a Strava archive.
const archiveStatusIds = (db: Db) =>
  db
    .selectFrom('fitness_files')
    .select('statusId')
    .where('importBatchId', 'like', `${getStravaArchiveImportBatchId('')}%`)
    .where('statusId', 'is not', null)

// One keyset page of photos whose text may be an import's, by attachment id.
// The exact match is made in JS, on the stored file name. A photo without a
// media row is only counted, and only here: other servers name theirs so too.
const selectCandidates = (db: Db, afterId: string, actorId?: string) =>
  db
    .selectFrom('attachments')
    .leftJoin('medias', 'medias.id', 'attachments.mediaId')
    .select((eb) => [
      'attachments.id',
      'attachments.statusId',
      'attachments.name',
      'medias.originalFileName as fileName',
      'medias.description',
      eb('attachments.statusId', 'in', archiveStatusIds(db)).as('isArchivePost')
    ])
    .where('attachments.id', '>', afterId)
    .where('attachments.statusId', 'is not', null)
    .where('attachments.isRouteMap', '=', false)
    .where((eb) =>
      eb.or([
        eb('medias.id', 'is not', null),
        eb(
          'attachments.actorId',
          'in',
          eb.selectFrom('actors').select('actors.id').where(isLocalActor)
        )
      ])
    )
    .where((eb) =>
      eb.or([
        eb('attachments.name', 'like', 'Strava photo %'),
        eb('attachments.statusId', 'in', archiveStatusIds(db))
      ])
    )
    .$if(actorId !== undefined, (qb) =>
      qb.where('attachments.actorId', '=', actorId!)
    )
    .orderBy('attachments.id', 'asc')
    .limit(BATCH_SIZE)
    .execute()

type PostActivity = {
  activityType: string | null
  /** What readers see of the activity's words: the post's text and its title. */
  visibleTexts: string[]
}

const getActivityByStatusId = async (db: Db, statusIds: string[]) => {
  if (statusIds.length === 0) return new Map<string, PostActivity>()
  const rows = await db
    .selectFrom('statuses')
    .leftJoin('fitness_files', (join) =>
      join
        .onRef('fitness_files.statusId', '=', 'statuses.id')
        .on('fitness_files.isPrimary', '=', true)
    )
    .select([
      'statuses.id',
      'statuses.content',
      'fitness_files.activityType',
      'fitness_files.description',
      'fitness_files.fileName',
      'fitness_files.deletedAt'
    ])
    .where('statuses.id', 'in', statusIds)
    .execute()
  // A live file last, so that it is the one kept beside a deleted one.
  rows.sort((a, b) => Number(!a.deletedAt) - Number(!b.deletedAt))
  return new Map(
    rows.map((row): [string, PostActivity] => {
      const content = parseStatusContent(row.content)
      const read = (value: unknown) => (typeof value === 'string' ? value : '')
      const postText =
        typeof content === 'string' ? content : read(content?.text)
      const title = getActivityTitle({
        postSummary: typeof content === 'string' ? '' : read(content?.summary),
        postText,
        // A deleted file is not on the post any more.
        description: row.deletedAt ? null : row.description,
        fileName: ''
      })
      return [
        row.id,
        {
          activityType: row.activityType,
          visibleTexts: [htmlToPlainText(postText), title]
        }
      ]
    })
  )
}

/** Whether one of the texts has this name in it, as whole words. */
export const isNameVisible = (name: string, texts: string[]): boolean => {
  const plainName = htmlToPlainText(name).trim()
  if (!plainName) return false
  const matcher = buildKeywordMatcher(plainName, true)
  return texts.some((text) => matcher.test(text))
}

// Sets each photo's description, only where it still reads `from`, and
// refreshes the posts' search text. Answers how many it changed.
const rewrite = async (
  db: Db,
  changes: { attachmentId: string; from: string; to: string }[]
): Promise<number> => {
  const changed = await inTransaction(db, async (trx) => {
    const ids: string[] = []
    for (const { attachmentId, from, to } of changes) {
      const result = await trx
        .updateTable('attachments')
        .set({ name: to })
        .where('id', '=', attachmentId)
        .where('name', '=', from)
        .executeTakeFirst()
      if (Number(result.numUpdatedRows) > 0) ids.push(attachmentId)
    }
    return ids
  })
  if (changed.length > 0) {
    await indexStatusSearchDocumentsByIds(db, async () => {
      const rows = await db
        .selectFrom('attachments')
        .select('statusId')
        .where('id', 'in', changed)
        .execute()
      return rows.flatMap(({ statusId }) => statusId ?? [])
    })
  }
  return changed.length
}

type Log = (message: string) => void

const logExamples = (log: Log, examples: { from: string; to: string }[]) => {
  for (const { from, to } of examples.slice(0, EXAMPLE_LIMIT)) {
    log(`  ${JSON.stringify(from)} -> ${JSON.stringify(to)}`)
  }
}

export interface DescribeSummary {
  fromApi: number
  fromArchive: number
  /** Of those, the ones whose post does not show the activity's name. */
  nameNotShownFromApi: number
  nameNotShownFromArchive: number
  /** `Strava photo <id>` without its Strava file name, or without a media row. */
  left: number
  changed: number
  savedTo?: string
}

export const describePhotos = async ({
  db,
  options,
  log = console.log
}: {
  db: Db
  options: DescribeOptions
  log?: Log
}): Promise<DescribeSummary> => {
  const summary: DescribeSummary = {
    fromApi: 0,
    fromArchive: 0,
    nameNotShownFromApi: 0,
    nameNotShownFromArchive: 0,
    left: 0,
    changed: 0
  }
  const examples: { from: string; to: string }[] = []

  let file: fs.FileHandle | undefined
  // The old text reaches the disk before the database loses it.
  const save = async (changes: Change[]) => {
    if (!file) {
      const savedTo =
        options.saveTo ??
        `backups/strava-photo-descriptions-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`
      await fs.mkdir(path.dirname(savedTo), { recursive: true })
      // Never over an earlier run's file, and for this user only: the text is
      // private posts' too.
      file = await fs.open(savedTo, 'wx', 0o600)
      summary.savedTo = savedTo
      log(`Saving the old descriptions to ${savedTo}`)
    }
    await file.appendFile(
      changes
        .map(
          ({ attachmentId, oldText, newText }) =>
            `${JSON.stringify({ attachmentId, oldText, newText })}\n`
        )
        .join('')
    )
    await file.sync()
  }

  try {
    let afterId = ''
    while (true) {
      const rows = await selectCandidates(db, afterId, options.actorId)
      if (rows.length === 0) break
      afterId = rows[rows.length - 1].id

      const matches = rows.flatMap((row) => {
        const { name, fileName, description } = row
        if (!name) return []
        if (fileName && isOldApiName(name, fileName)) {
          return [{ ...row, name, isArchive: false }]
        }
        // An import always describes the media. A photo added by hand reads the
        // same in both places, or nothing.
        if (
          row.isArchivePost &&
          fileName &&
          description &&
          description !== name &&
          isOldArchiveName(name, fileName)
        ) {
          return [{ ...row, name, isArchive: true }]
        }
        if (/^Strava photo \S+$/.test(name)) summary.left += 1
        return []
      })
      const activities = await getActivityByStatusId(db, [
        ...new Set(matches.flatMap(({ statusId }) => statusId ?? []))
      ])
      const changes = matches.flatMap((row): Change[] => {
        const activity = activities.get(row.statusId!)
        const name = row.description?.trim()
        const hasName = !!name && !UNNAMED_DESCRIPTIONS.includes(name)
        const isShown =
          hasName && isNameVisible(name, activity?.visibleTexts ?? [])
        const newText = getActivityPhotoDescription({
          activityName: isShown ? name : null,
          activityType: activity?.activityType
        })
        if (newText === row.name) return []
        if (row.isArchive) summary.fromArchive += 1
        else summary.fromApi += 1
        if (hasName && !isShown) {
          if (row.isArchive) summary.nameNotShownFromArchive += 1
          else summary.nameNotShownFromApi += 1
        }
        return [
          {
            attachmentId: row.id,
            statusId: row.statusId!,
            oldText: row.name,
            newText
          }
        ]
      })
      if (changes.length === 0) continue

      examples.push(
        ...changes
          .slice(0, EXAMPLE_LIMIT - examples.length)
          .map(({ oldText, newText }) => ({ from: oldText, to: newText }))
      )
      if (!options.apply) continue
      await save(changes)
      summary.changed += await rewrite(
        db,
        changes.map(({ attachmentId, oldText, newText }) => ({
          attachmentId,
          from: oldText,
          to: newText
        }))
      )
      log(`  ${summary.changed} changed so far`)
    }
  } finally {
    await file?.close()
  }

  const notShown = (count: number) =>
    `(${count} by sport: the post does not show the activity's name)`
  log(
    `Photos from Strava imports:  ${summary.fromApi} ${notShown(summary.nameNotShownFromApi)}`
  )
  log(
    `Photos from Strava archives: ${summary.fromArchive} ${notShown(summary.nameNotShownFromArchive)}`
  )
  log(`Left, no Strava file name:   ${summary.left}`)
  if (examples.length > 0) log('Examples:')
  logExamples(log, examples)
  log(
    options.apply
      ? `Changed ${summary.changed}.${summary.savedTo ? ` Undo with --undo ${summary.savedTo} --apply` : ''}`
      : 'Dry run: nothing was changed. Use --apply to write.'
  )
  return summary
}

export const undoDescriptions = async ({
  db,
  options,
  log = console.log
}: {
  db: Db
  options: DescribeOptions & { undo: string }
  log?: Log
}): Promise<{ saved: number; changed: number }> => {
  // Read whole before anything is written, so a damaged file changes nothing.
  const lines = (await fs.readFile(options.undo, 'utf8')).split('\n')
  const saved = lines.flatMap((line, index) => {
    if (line.trim() === '') return []
    try {
      return [SavedChange.parse(JSON.parse(line))]
    } catch (error) {
      // Every line ends in a newline, so a last one without is where a run
      // stopped while saving, before it changed what the line names.
      if (index === lines.length - 1) return []
      throw error
    }
  })
  let changed = 0
  if (options.apply) {
    for (let i = 0; i < saved.length; i += BATCH_SIZE) {
      changed += await rewrite(
        db,
        saved
          .slice(i, i + BATCH_SIZE)
          .map(({ attachmentId, oldText, newText }) => ({
            attachmentId,
            from: newText,
            to: oldText
          }))
      )
    }
  }
  log(`Descriptions in the file: ${saved.length}`)
  logExamples(
    log,
    saved.map(({ oldText, newText }) => ({ from: newText, to: oldText }))
  )
  log(
    options.apply
      ? `Put back ${changed}; left ${saved.length - changed} that read something else now.`
      : 'Dry run: nothing was changed. Use --apply to put them back.'
  )
  return { saved: saved.length, changed }
}

if (process.argv[1]?.includes('describeStravaPhotos')) {
  const main = async () => {
    loadEnvConfig(process.cwd(), process.env.NODE_ENV === 'development')
    const options = parseArgs(process.argv.slice(2))
    printDatabaseBanner()
    const { db, destroy } = openScriptDatabase(getConfig().database)
    try {
      if (options.undo !== undefined) {
        await undoDescriptions({
          db,
          options: { ...options, undo: options.undo }
        })
      } else {
        await describePhotos({ db, options })
      }
    } finally {
      await destroy()
    }
  }

  main()
    .then(() => process.exit(0))
    .catch((error) => {
      console.error('Describing Strava photos failed:', error)
      process.exit(1)
    })
}
