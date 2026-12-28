#!/usr/bin/env -S node scripts/run.cjs
/**
 * Script to fix fitness files stuck in 'processing' status, typically caused
 * by the Cloud Run instance being killed (e.g. OOM) mid-job before the final
 * status update could be written.
 *
 * Resolution logic per stuck file:
 *   - Activity data already parsed (totalDistanceMeters is set)
 *     → regenerate the route map image and mark 'completed'
 *   - Activity data not yet parsed
 *     → mark 'pending' so the job will be re-queued on the next page load
 *
 * Usage (fix one status by URL hash):
 *   NODE_ENV=production scripts/fitness/fixStuckFitnessProcessing.ts \
 *     --status-hash <64-char-hex>
 *
 * Usage (fix all stuck files for an actor):
 *   NODE_ENV=production scripts/fitness/fixStuckFitnessProcessing.ts \
 *     --actor-id <actor-id>
 */
import { loadEnvConfig } from '@next/env'
import { z } from 'zod'

import { getDatabase } from '@/lib/database'
import { REGENERATE_FITNESS_MAPS_JOB_NAME } from '@/lib/jobs/names'
import { regenerateFitnessMapsJob } from '@/lib/jobs/regenerateFitnessMapsJob'
import { FitnessFile } from '@/lib/types/database/fitnessFile'

import { printDatabaseBanner } from './describeConnection'

const projectDir = process.cwd()
loadEnvConfig(projectDir, process.env.NODE_ENV === 'development')

const CliArgs = z.union([
  z.object({ mode: z.literal('hash'), statusHash: z.string().length(64) }),
  z.object({ mode: z.literal('actor'), actorId: z.string().min(1) })
])

const USAGE = `Usage:
  Fix one status:
    NODE_ENV=production scripts/fitness/fixStuckFitnessProcessing.ts --status-hash <64-char-hex>

  Fix all stuck files for an actor:
    NODE_ENV=production scripts/fitness/fixStuckFitnessProcessing.ts --actor-id <actor-id>`

const parseArgs = (args: string[]) => {
  const parsed: Record<string, string> = {}

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (!arg.startsWith('--')) {
      throw new Error(`Unexpected argument: ${arg}`)
    }

    const [rawKey, inlineValue] = arg.slice(2).split('=', 2)
    const nextValue = inlineValue ?? args[i + 1]
    if (!nextValue || nextValue.startsWith('--')) {
      throw new Error(`Missing value for --${rawKey}`)
    }

    if (inlineValue === undefined) {
      i += 1
    }

    parsed[rawKey] = nextValue
  }

  if (parsed['status-hash']) {
    return CliArgs.parse({ mode: 'hash', statusHash: parsed['status-hash'] })
  }

  if (parsed['actor-id']) {
    return CliArgs.parse({ mode: 'actor', actorId: parsed['actor-id'] })
  }

  throw new Error('Provide either --status-hash or --actor-id')
}

// A file counts as already-parsed when ANY parse signal is present, not just a
// distance. Distance-less-but-valid activities (indoor rides, treadmill runs,
// some TCX) still parse duration/type/start-time, so keying only on distance
// mislabels them 'unparsed' and resets them to 'pending' where they re-stick.
const hasParseSignal = (file: FitnessFile): boolean =>
  typeof file.totalDistanceMeters === 'number' ||
  (typeof file.totalDurationSeconds === 'number' &&
    file.totalDurationSeconds > 0) ||
  (typeof file.activityType === 'string' && file.activityType.length > 0) ||
  file.activityStartTime != null

const resolveTargetStatus = (file: FitnessFile): 'completed' | 'pending' =>
  hasParseSignal(file) ? 'completed' : 'pending'

const regenerateRouteMap = async (
  database: NonNullable<ReturnType<typeof getDatabase>>,
  file: FitnessFile
) => {
  await regenerateFitnessMapsJob(database, {
    // Per run: the job records and sends a map change once for one id.
    id: `fix-stuck-fitness-map:${file.id}:${Date.now()}`,
    name: REGENERATE_FITNESS_MAPS_JOB_NAME,
    data: {
      actorId: file.actorId,
      fitnessFileIds: [file.id]
    }
  })

  const refreshedFile = await database.getFitnessFile({ id: file.id })
  // A map failure no longer marks the file `failed` — that would hide a
  // perfectly good activity — so `completed` alone no longer means a map was
  // produced. Without the mapError check this script reports success for every
  // file during a tile-server outage.
  if (refreshedFile?.mapError) {
    console.log(
      `  [${file.id}] route map regeneration failed: ${refreshedFile.mapError}`
    )
    return false
  }
  return refreshedFile?.processingStatus === 'completed'
}

async function fixFile(
  database: Awaited<ReturnType<typeof getDatabase>>,
  file: FitnessFile
): Promise<'completed' | 'pending' | 'skipped' | 'error'> {
  if (!database) return 'error'

  if (file.processingStatus !== 'processing') {
    console.log(
      `  [${file.id}] ${file.fileName} — not stuck (${file.processingStatus}), skipping`
    )
    return 'skipped'
  }

  const target = resolveTargetStatus(file)

  try {
    if (target === 'completed') {
      console.log(
        `  [${file.id}] ${file.fileName} → regenerating route map` +
          (file.activityType ? ` (${file.activityType})` : '')
      )

      const regenerated = await regenerateRouteMap(database, file)
      if (!regenerated) {
        console.error(
          `  [${file.id}] ${file.fileName} — route map regeneration failed`
        )
        return 'error'
      }
    } else {
      await database.updateFitnessFileProcessingStatus(file.id, target)
    }

    console.log(
      `  [${file.id}] ${file.fileName} → ${target}` +
        (file.activityType ? ` (${file.activityType})` : '')
    )
    return target
  } catch (error) {
    const nodeError = error as Error
    console.error(
      `  [${file.id}] ${file.fileName} — failed: ${nodeError.message}`
    )
    return 'error'
  }
}

export async function fixStuckFitnessProcessing(args = process.argv.slice(2)) {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE)
    return 0
  }

  let input: z.infer<typeof CliArgs>
  try {
    input = parseArgs(args)
  } catch (error) {
    const nodeError = error as Error
    console.error(nodeError.message)
    console.error(USAGE)
    return 1
  }

  printDatabaseBanner()

  const database = getDatabase()
  if (!database) {
    console.error('Error: Database is not available')
    return 1
  }

  let filesToFix: FitnessFile[] = []

  if (input.mode === 'hash') {
    const status = await database.getStatusFromUrlHash({
      urlHash: input.statusHash
    })
    if (!status) {
      console.error(`No status found for hash: ${input.statusHash}`)
      return 1
    }

    const fitnessFile = await database.getFitnessFileByStatus({
      statusId: status.id
    })
    if (!fitnessFile) {
      console.error(`No fitness file linked to status: ${status.id}`)
      return 1
    }

    filesToFix = [fitnessFile]
  } else {
    const PAGE_SIZE = 200
    let offset = 0

    while (true) {
      const page = await database.getFitnessFilesByActor({
        actorId: input.actorId,
        limit: PAGE_SIZE,
        offset
      })

      filesToFix.push(
        ...page.filter((f) => f.processingStatus === 'processing')
      )

      if (page.length < PAGE_SIZE) break
      offset += PAGE_SIZE
    }

    if (filesToFix.length === 0) {
      console.log('No fitness files stuck in processing for this actor')
      return 0
    }

    console.log(
      `Found ${filesToFix.length} stuck file(s) for actor ${input.actorId}`
    )
  }

  const counts = { completed: 0, pending: 0, skipped: 0, error: 0 }

  for (const file of filesToFix) {
    const result = await fixFile(database, file)
    counts[result] += 1
  }

  console.log(
    `\nDone: ${counts.completed} → completed, ${counts.pending} → pending, ` +
      `${counts.skipped} skipped, ${counts.error} errors`
  )

  if (counts.completed > 0) {
    console.log(
      '\nFiles marked completed had route map regeneration attempted.'
    )
  }

  if (counts.pending > 0) {
    console.log(
      '\nFiles reset to pending will be re-queued automatically on the next page load.'
    )
  }

  return counts.error > 0 ? 1 : 0
}

if (require.main === module) {
  fixStuckFitnessProcessing()
    .then((exitCode) => {
      process.exit(exitCode)
    })
    .catch((error) => {
      console.error('Script failed:', error)
      process.exit(1)
    })
}
