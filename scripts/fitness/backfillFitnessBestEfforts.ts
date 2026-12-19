#!/usr/bin/env -S node scripts/run.cjs
/**
 * Backfills `fitness_best_efforts` for an actor's already-processed fitness
 * files, so activities imported before records existed show on the Records
 * page and earn PR badges. New imports compute their efforts while processing.
 * It writes what processing writes today: power for every power-curve duration
 * (the Best power list's five among them), run distances and ride distances.
 *
 * Reads each file's cached route data (`fitness_file_route_data`); a file with
 * no current cache row is parsed from storage once and its cache written, as
 * `backfillFitnessRouteData.ts` does. Pages through the actor's completed files
 * 200 at a time and skips files that already have efforts unless `--force`, so
 * an interrupted run picks up where it stopped. Files processed before the
 * power curve and ride distances were stored already have efforts, so filling
 * those in needs `--force`. Secondary (non-primary) recordings are skipped:
 * they never count toward a record. A file with no power and no run or ride
 * distance stores nothing and is looked at again on the next run (a read of
 * its cached route data, cheap).
 *
 * Usage:
 *   NODE_ENV=production scripts/fitness/backfillFitnessBestEfforts.ts \
 *     --actor-id https://<host>/users/<username> \
 *     [--force] [--dry-run [true|false]]
 */
import { loadEnvConfig } from '@next/env'

import { saveFitnessBestEfforts } from '@/lib/services/fitness-files/bestEfforts'

import { parseArgs, runFitnessFileBackfill } from './fitnessFileBackfill'

const projectDir = process.cwd()
loadEnvConfig(projectDir, process.env.NODE_ENV === 'development')

const USAGE = `Usage: NODE_ENV=production scripts/fitness/backfillFitnessBestEfforts.ts \\
  --actor-id https://<host>/users/<username> \\
  [--force] [--dry-run [true|false]]`

const backfillFitnessBestEffortsScript = (args = process.argv.slice(2)) =>
  runFitnessFileBackfill(
    {
      usage: USAGE,
      doneIds: async (database, fitnessFileIds) =>
        (await database.getFitnessBestEfforts({ fitnessFileIds })).map(
          (effort) => effort.fitnessFileId
        ),
      save: async (database, params) => {
        const efforts = await saveFitnessBestEfforts(database, params)
        return `${efforts.length} effort(s)`
      }
    },
    args
  )

if (require.main === module) {
  backfillFitnessBestEffortsScript()
    .then((exitCode) => {
      process.exit(exitCode)
    })
    .catch((error) => {
      console.error('Script failed:', error)
      process.exit(1)
    })
}

export { backfillFitnessBestEffortsScript, parseArgs }
