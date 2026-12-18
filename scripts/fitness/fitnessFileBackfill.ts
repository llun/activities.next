/**
 * The shared run of the per-file fitness backfills
 * (`backfillFitnessBestEfforts.ts`, `backfillFitnessTrainingLoad.ts`): parse
 * `--actor-id`, `--force` and `--dry-run`, page through the actor's completed
 * files 200 at a time, skip files already done (unless `--force`), deleted
 * files and secondary recordings, read each file's cached route data (parsing
 * it from storage once and writing the cache when it is missing, as
 * `backfillFitnessRouteData.ts` does) and hand it to the backfill's own save.
 */
import { z } from 'zod'

import { getDatabase } from '@/lib/database'
import type { Database } from '@/lib/database/types'
import { getFitnessFileBuffer } from '@/lib/services/fitness-files'
import {
  type PreParsedRouteDataPayload,
  createPreParsedRouteDataPayload,
  loadPreParsedRouteData,
  savePreParsedRouteData
} from '@/lib/services/fitness-files/fileRouteDataCache'
import {
  isParseableFitnessFileType,
  parseFitnessFile
} from '@/lib/services/fitness-files/parseFitnessFile'

import { printDatabaseBanner } from './describeConnection'

const CliArgs = z.object({
  actorId: z.string().min(1),
  force: z.boolean().default(false),
  dryRun: z.boolean().default(false)
})

const ACTOR_SCAN_PAGE_SIZE = 200

const parseBooleanFlagValue = (value?: string) => {
  if (value === undefined || value === 'true') return true
  if (value === 'false') return false
  throw new Error(`Invalid boolean value: ${value}. Use true or false.`)
}

export const parseArgs = (args: string[]) => {
  const parsed: Record<string, string | boolean> = {}

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]
    if (!argument.startsWith('--')) {
      throw new Error(`Unexpected argument: ${argument}`)
    }

    const [rawKey, inlineValue] = argument.slice(2).split('=', 2)

    if (rawKey === 'force' || rawKey === 'dry-run') {
      const nextValue = args[index + 1]
      if (inlineValue !== undefined) {
        parsed[rawKey] = parseBooleanFlagValue(inlineValue)
        continue
      }
      if (nextValue && !nextValue.startsWith('--')) {
        parsed[rawKey] = parseBooleanFlagValue(nextValue)
        index += 1
        continue
      }
      parsed[rawKey] = true
      continue
    }

    const nextValue = inlineValue ?? args[index + 1]
    if (!nextValue || nextValue.startsWith('--')) {
      throw new Error(`Missing value for --${rawKey}`)
    }
    if (inlineValue === undefined) index += 1
    parsed[rawKey] = nextValue
  }

  return CliArgs.parse({
    actorId: parsed['actor-id'],
    force: parsed['force'] ?? false,
    dryRun: parsed['dry-run'] ?? false
  })
}

export interface FitnessFileBackfillSaveParams {
  fitnessFileId: string
  actorId: string
  statusId: string
  activityType: string | null
  activityDate: number
  movingTimeSeconds: number | null
  payload: PreParsedRouteDataPayload
}

interface FitnessFileBackfill {
  usage: string
  /** The ids among `fitnessFileIds` that already have what the backfill writes. */
  doneIds: (database: Database, fitnessFileIds: string[]) => Promise<string[]>
  /** Saves one file and returns the text logged after its id. */
  save: (
    database: Database,
    params: FitnessFileBackfillSaveParams
  ) => Promise<string>
}

export const runFitnessFileBackfill = async (
  { usage, doneIds, save }: FitnessFileBackfill,
  args: string[]
) => {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(usage)
    return 0
  }

  let input: z.infer<typeof CliArgs>
  try {
    input = parseArgs(args)
  } catch (error) {
    console.error((error as Error).message)
    console.error(usage)
    return 1
  }

  const database = getDatabase()
  if (!database) {
    console.error('Error: Database is not available')
    return 1
  }

  try {
    printDatabaseBanner()

    const actor = await database.getActorFromId({ id: input.actorId })
    if (!actor) {
      console.error(`Error: Actor not found: ${input.actorId}`)
      return 1
    }

    console.log(`Scanning fitness files for actor: ${actor.id}`)
    const totals = { updated: 0, skipped: 0, failed: 0 }
    let offset = 0

    for (;;) {
      const page = await database.getFitnessFilesByActor({
        actorId: actor.id,
        limit: ACTOR_SCAN_PAGE_SIZE,
        offset,
        processingStatus: 'completed'
      })
      if (page.length === 0) break

      const done = input.force
        ? new Set<string>()
        : new Set(
            await doneIds(
              database,
              page.map((file) => file.id)
            )
          )

      for (const file of page) {
        const statusId = file.statusId
        // A secondary recording never counts toward a record or the load, so
        // it is not worth a read.
        if (
          file.deletedAt ||
          file.isPrimary === false ||
          !statusId ||
          !isParseableFitnessFileType(file.fileType) ||
          done.has(file.id)
        ) {
          totals.skipped += 1
          continue
        }
        if (input.dryRun) {
          totals.updated += 1
          console.log(`  [dry-run] would backfill ${file.id}`)
          continue
        }

        try {
          let payload = await loadPreParsedRouteData(database, file.id)
          if (!payload) {
            const buffer = await getFitnessFileBuffer(database, file.id, file)
            const activityData = await parseFitnessFile({
              fileType: file.fileType,
              buffer
            })
            payload = createPreParsedRouteDataPayload(activityData)
            await savePreParsedRouteData(database, {
              fitnessFileId: file.id,
              actorId: file.actorId,
              payload
            })
          }
          const summary = await save(database, {
            fitnessFileId: file.id,
            actorId: file.actorId,
            statusId,
            activityType: file.activityType ?? null,
            activityDate: file.activityStartTime ?? file.createdAt,
            movingTimeSeconds: file.movingTimeSeconds ?? null,
            payload
          })
          totals.updated += 1
          console.log(`  ${file.id}: ${summary}`)
        } catch (error) {
          totals.failed += 1
          console.error(`  ${file.id}: failed`, error)
        }
      }

      if (page.length < ACTOR_SCAN_PAGE_SIZE) break
      offset += ACTOR_SCAN_PAGE_SIZE
    }

    console.log(
      `\nDone${input.dryRun ? ' (dry run)' : ''}: ${totals.updated} updated, ` +
        `${totals.skipped} skipped, ${totals.failed} error(s).`
    )

    return totals.failed > 0 ? 1 : 0
  } finally {
    await database.destroy()
  }
}
