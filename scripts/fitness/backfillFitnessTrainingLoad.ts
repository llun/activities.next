#!/usr/bin/env -S node scripts/run.cjs
/**
 * Backfills `fitness_file_loads` (normalized power and seconds at each heart
 * rate) for an actor's already-processed fitness files, so activities imported
 * before the training chart existed count toward fitness and fatigue. New
 * imports compute them while processing.
 *
 * Reads each file's cached route data (`fitness_file_route_data`); a file with
 * no current cache row is parsed from storage once and its cache written, as
 * `backfillFitnessRouteData.ts` does. Pages through the actor's completed files
 * 200 at a time and skips files that already have a load row unless `--force`, so
 * an interrupted run picks up where it stopped. Secondary (non-primary)
 * recordings are skipped: they never count toward the load. A file with no
 * power and no heart rate stores nothing and is looked at again on the next
 * run (a read of its cached route data, cheap).
 *
 * Usage:
 *   NODE_ENV=production scripts/fitness/backfillFitnessTrainingLoad.ts \
 *     --actor-id https://<host>/users/<username> \
 *     [--force] [--dry-run [true|false]]
 */
import { loadEnvConfig } from '@next/env'

import { saveFitnessFileLoad } from '@/lib/services/fitness-files/trainingLoad'

import { parseArgs, runFitnessFileBackfill } from './fitnessFileBackfill'

const projectDir = process.cwd()
loadEnvConfig(projectDir, process.env.NODE_ENV === 'development')

const USAGE = `Usage: NODE_ENV=production scripts/fitness/backfillFitnessTrainingLoad.ts \\
  --actor-id https://<host>/users/<username> \\
  [--force] [--dry-run [true|false]]`

const backfillFitnessTrainingLoadScript = (args = process.argv.slice(2)) =>
  runFitnessFileBackfill(
    {
      usage: USAGE,
      doneIds: (database, fitnessFileIds) =>
        database.getFitnessFileLoadIds({ fitnessFileIds }),
      save: async (database, params) => {
        const inputs = await saveFitnessFileLoad(database, params)
        return `${
          inputs.normalizedPower !== null
            ? `${inputs.normalizedPower} W normalized`
            : 'no power'
        }, ${inputs.heartRateHistogram ? 'heart rate' : 'no heart rate'}`
      }
    },
    args
  )

if (require.main === module) {
  backfillFitnessTrainingLoadScript()
    .then((exitCode) => {
      process.exit(exitCode)
    })
    .catch((error) => {
      console.error('Script failed:', error)
      process.exit(1)
    })
}

export { backfillFitnessTrainingLoadScript, parseArgs }
