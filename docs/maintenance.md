# Maintenance Scripts

This guide covers maintenance and administrative scripts available in Activity.next.

## Upgrading past the Knex handover

From this release on, migrations run with Kysely instead of Knex. Its first migration, `20261014000000_baseline`, stands for the 181 Knex migrations that v1.192.34 and every later release before this one ran (their files are in those releases, not in this checkout): on a database the Knex migrations built it records the baseline without changing the schema, and on an empty database it loads the frozen baseline schema (`migrations/baseline/`). It never changes or drops `knex_migrations` or `knex_migrations_lock`, so the previous image, and `yarn knex migrate:latest` from a v1.192.34 checkout, still find every Knex migration applied.

Before deploying, check the production database from a checkout of the new release, with the same database settings `yarn migrate` uses (pass them inline and start with an empty `ACTIVITIES_DATABASE=`, as for any `yarn migrate` run):

```bash
yarn migrate:status
```

It prints the database it resolved (check that it is the one you mean), then the handover state and the applied and pending migrations. It only reads: it creates no table, on PostgreSQL it reads in a read-only transaction, and it does not create a missing SQLite file (reported as `The database file does not exist yet`). It exits 1 when `yarn migrate` would refuse the database (a held SQLite migration lock included), or when the database has migrations this checkout does not ship.

| `yarn migrate:status` state          | Meaning                                                                                                                               | What to do                                                                                                                                                                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Handover: ready`                    | `knex_migrations` holds exactly the 181 Knex migrations of v1.192.34 and Knex's lock is free; the baseline is pending.                | `yarn migrate` creates `kysely_migration` and `kysely_migration_lock`, records the baseline, runs any later migrations, and changes nothing else.                                                                            |
| `Handover: recorded`                 | The baseline is already recorded.                                                                                                     | `yarn migrate` runs only the migrations listed as pending.                                                                                                                                                                   |
| `Handover: empty database`           | No `knex_migrations` and no application tables.                                                                                       | `yarn migrate` loads the baseline schema, then the later migrations.                                                                                                                                                         |
| `Handover: REFUSED (knex-missing)`   | The database is behind v1.192.34; the message names how many Knex migrations are missing and the first one.                           | Upgrade to v1.192.34 first (or any later release without `migrations/20261014000000_baseline.ts`, the last ones whose `yarn migrate` runs the Knex migrations) and run `yarn migrate` there, then come back to this release. |
| `Handover: REFUSED (knex-unknown)`   | `knex_migrations` lists migrations no release has: the database was migrated by another build and its schema may not be the baseline. | Nothing is recorded over it; find out which build migrated it before going further.                                                                                                                                          |
| `Handover: REFUSED (knex-locked)`    | `knex_migrations_lock` is held: a Knex migration run is in progress, or one was interrupted.                                          | Let it finish; if none is running, unlock it from a v1.192.34 checkout with `yarn knex migrate:unlock`, run `yarn migrate` there, and check again.                                                                           |
| `Handover: REFUSED (unknown-schema)` | The database has application tables (`accounts`, `actors`) but no migration history at all, so its schema is unknown.                 | `yarn migrate` neither loads nor records the baseline over it.                                                                                                                                                               |
| `Applied, but not in this checkout`  | The database has migrations this checkout does not ship (it was migrated by a newer release).                                         | Use that release's checkout.                                                                                                                                                                                                 |
| `Lock: held` (SQLite only)           | `kysely_migration_lock` is held: another run is going on, or one was killed.                                                          | If none is running, release it with `yarn migrate:unlock`.                                                                                                                                                                   |

When the state is `ready`, `recorded` or `empty database`, deploy as usual:

1. Run `yarn migrate` against the production database. It prints the database first, then, on the handover run, `Applied 1 migration(s):` followed by `  20261014000000_baseline` on the next line.
2. Check `yarn migrate:status` again: `Handover: recorded`, `Pending (0):`.
3. Roll out the new image. The previous image keeps working against the migrated database, since only the two new tables were added.
4. From then on, take archives with this release's scripts: an older release's `downloadProductionArchive.ts` also exports `kysely_migration` and `kysely_migration_lock`, and that release's restore refuses such an archive into an empty database.

Locks and interrupted runs:

- A refused database is refused before anything is written: `yarn migrate` creates none of its tables on it.
- On PostgreSQL, concurrent `yarn migrate` runs wait for each other (the migrator's advisory lock, which ends with the connection holding it). On SQLite a run takes the lock row in `kysely_migration_lock`, and a second run on the same file fails with `kysely_migration_lock is already locked` while it is held, without writing to the file; if two runs start at the same moment, one can instead fail with `database is locked` — run `yarn migrate` again.
- A run killed while it holds the lock leaves it held (`yarn migrate:status` shows `Lock: held`); when no run is going on, release it with `yarn migrate:unlock`. That command does not create a missing SQLite file (it exits 1 instead); on PostgreSQL it only connects (`select 1`) and says there is nothing to release; a configuration that does not reach the database fails instead (exit 1). If a run fails and the lock cannot be released either, the run's error says so and asks for `yarn migrate:unlock`.
- Concurrent `yarn migrate:down` runs are not supported: each checks which migration is last before it takes the lock.
- Each migration commits in its own transaction and is recorded right after, so a run killed between the two leaves that one migration applied but unrecorded. For the handover on a Knex database that is harmless (it wrote nothing; the next run records it). A fresh install killed after the baseline schema committed but before it was recorded is reported as `unknown-schema` by the next run: the database holds no data yet, so drop it, create it empty, and run `yarn migrate` again.

## Bundle Size Report

`yarn bundle:report` (`scripts/maintenance/bundleReport.ts`) shows what JavaScript each page ships to the browser. It has no database or network access and only reads the files of the last build, so run `yarn build` first; without `.next/diagnostics/route-bundle-stats.json` it says so and exits 1.

```bash
yarn build
yarn bundle:report                       # every route, largest gzip first
yarn bundle:report --check               # enforce PUBLIC_ROUTE_JS_BUDGETS (used in CI)
yarn bundle:report --limit 15            # only the 15 largest
yarn bundle:report --json before.json    # also save the per-route results
# change the code, then:
yarn build
yarn bundle:report --compare before.json # gzip change per route, added and removed routes
```

Each route's size is the sum of its first-load chunks (gzip level 9 on the files in `.next/static/chunks`; the uncompressed figure is the one Next reports); the header line gives the chunks every route loads. For a per-module breakdown of one build, use `yarn analyze` (see [docs/setup.md](setup.md)).

In CI, `yarn bundle:report --check` runs right after `yarn build` to guard the public routes against accidental client-bundle growth or lost code-splits. It checks each route's uncompressed and gzipped first-load JavaScript against the per-route byte ceilings in `PUBLIC_ROUTE_JS_BUDGETS` (`scripts/maintenance/bundleReport.ts`) and exits non-zero if any budgeted route exceeds its ceiling or is missing from the build. When a change intentionally ships more first-load client code on a budgeted public route, inspect the delta with `yarn bundle:report --compare` and update the route's entry in `PUBLIC_ROUTE_JS_BUDGETS` in the same PR.

## Instruction File Budget

`yarn context:budget` (`scripts/maintenance/contextBudget.ts`) checks the byte ceilings in `context-budget.json` and runs in CI's lint job; the rules it enforces are in [Documentation Maintenance](../CONTRIBUTING.md#agents-documentation-maintenance). It reads only the working tree and git. With `--base <ref>` (on a pull request in CI, the merge commit's first parent) it also fails a line the change adds to a budgeted file, or to a guide the `AGENTS.md` routing table links, that carries a PR or issue number, a phase number or a dated "since"; a line the same change removes elsewhere counts as moved. It also prints how many bytes each routing-table line makes a reader open, for information only. `--update` writes lowered ceilings after a file shrinks.

## Database Queue Worker

The database queue is the default (no `ACTIVITIES_QUEUE_TYPE`, or
`ACTIVITIES_QUEUE_TYPE=database`), and the application process runs its jobs
itself: `instrumentation.ts` starts the in-process runner. A separate worker is
optional, for running jobs in another process. Start it with the same
environment and local database configuration as the application:

```bash
node scripts/run.cjs scripts/maintenance/runQueueWorker.ts
```

`SIGINT` and `SIGTERM` share one shutdown operation. The worker stops accepting
new queue work, waits for the current runner tick to drain, and then closes the
database within a 30-second deadline. Repeated signals keep waiting for that
same operation. A failed or expired shutdown exits unsuccessfully; any claim
left in progress remains eligible for stalled-job recovery.

## Scheduled maintenance sweep

The server runs its periodic clean-ups (`runActorDeletionSweepSteps` in
`lib/services/actors/actorDeletion.ts`: actor deletions that came due or stopped half-way, expired
idempotency keys, queued Bluesky replies that have not moved, Bluesky post edits stuck for 30 minutes, remote signature schemes and account archives, stuck archive
exports and imports, the PDS retention prunes, accounts whose plan is not paid,
the queue retention in
`lib/services/queue/retention.ts`, and, last, stored Bluesky posts older than 30 days that nothing here uses (`lib/services/bluesky/prune.ts`)) plus the Bluesky Home sync publish and the
served-domain refresh on in-process timers. On a host that freezes the CPU
between requests, such as Cloud Run with request-based billing, those timers
fire while the CPU is throttled and time out (database connects, Cloud Tasks
publishes), so the sweeps run late or not at all.

There, set `ACTIVITIES_MAINTENANCE_SCHEDULE=external` on every service and let
an outside scheduler publish `RunMaintenanceSweepJob` instead: the timers stay
off, the served-domain snapshot reloads on demand while requests are served
(the standalone queue worker and PDS server keep their refresh timers: both are
long-lived, and a firehose upgrade is answered synchronously and cannot wait for
a reload), and each run of the job does one pass of every sweep. A failing step
is logged
and the job still succeeds, so the next run is the retry. For Cloud Tasks, a
Cloud Scheduler job every five minutes posts straight to the queue endpoint
with an OIDC token for the queue's service account and audience:

```bash
gcloud scheduler jobs create http activities-maintenance \
  --location=<region> --schedule='*/5 * * * *' \
  --uri=<ACTIVITIES_QUEUE_URL> --http-method=POST \
  --headers=Content-Type=application/json \
  --message-body='{"id":"maintenance","name":"RunMaintenanceSweepJob","data":{}}' \
  --oidc-service-account-email=<ACTIVITIES_QUEUE_CLOUDTASKS_SERVICE_ACCOUNT> \
  --oidc-token-audience=<ACTIVITIES_QUEUE_CLOUDTASKS_AUDIENCE or ACTIVITIES_QUEUE_URL>
```

A Cloud Tasks setup that authenticates with `ACTIVITIES_QUEUE_CLOUDTASKS_SECRET`
instead of a service account drops the two `--oidc-*` flags and adds
`x-cloudtasks-secret=<secret>` to `--headers` (a comma-separated list, so a
secret that contains a comma does not fit there).

With QStash, a QStash schedule (cron `*/5 * * * *`) that posts the same body
to the QStash queue endpoint does the same.

Create the scheduler job before switching `ACTIVITIES_MAINTENANCE_SCHEDULE`, so
there is no gap with neither running. With the database queue on an ordinary
server, keep the default `internal`; the server warns at start when `external`
leaves it no queue a scheduler can reach, except in a process whose runner is
off (`ACTIVITIES_QUEUE_DATABASE_RUNNER=off`, such as a split `pds-server.js`),
which leaves the sweeps to another process on purpose.

## Media Storage Cleanup

The `cleanupMediaStorage.ts` script helps you clean up orphaned media files that are no longer referenced in the database. This is useful for reclaiming storage space after content deletion or database recovery.

### What it does

The script:

1. Connects to your database and retrieves all media file paths — the `medias` rows (`original` and `thumbnail`), the files photo edits keep in `media_edit_files` (the uploaded original, earlier renders a post may still show, and the original's presigned `upload.clientPath`; see `scripts/maintenance/mediaEditReferences.ts`), and `fitness_files.mapImageEmailPath`, the JPEG copy of a route map kept for the activity-import email, which lives in media storage without a `medias` row of its own
2. Lists all files in your configured storage (local filesystem or S3)
3. Identifies files that exist in storage but are not referenced in the database
4. Optionally deletes these orphaned files

Stored paths are already relative to the storage root, so they are compared as-is; only an absolute path recorded by an older deployment is rebased onto the configured storage path. Always run `--dry-run` first and check that the list looks like genuine leftovers: if it names every file you have, stop — that is a symptom of a path mismatch, not of a storage full of orphans.

The script skips the storage namespaces it does not manage instead of treating them as orphans: the shared fitness prefix, `archives/` (account exports), `imports/` (archive imports) and `pds-blobs/` (the embedded PDS's raw blob bytes). Each is referenced by its own table (`fitness_files`, `account_archives`, `account_imports`, `pds_blobs`) rather than by a `medias` row, so every file in them would otherwise be reported as unreferenced and `--yes` would delete it.

### Usage

```bash
# Preview what would be deleted (recommended first step)
./scripts/maintenance/cleanupMediaStorage.ts --dry-run

# Clean up with interactive confirmation
./scripts/maintenance/cleanupMediaStorage.ts

# Clean up without confirmation (use with caution!)
./scripts/maintenance/cleanupMediaStorage.ts --yes

# Show help
./scripts/maintenance/cleanupMediaStorage.ts --help
```

### Options

- `--dry-run` - Show what would be deleted without actually deleting anything
- `--yes` - Skip confirmation prompt and delete immediately
- `--help` - Display help message

### Storage Support

The script supports all storage backends configured for Activity.next:

- **Local File Storage** (`fs`) - Scans the directory specified in `ACTIVITIES_MEDIA_STORAGE_PATH`
- **S3 Storage** (`s3`) - Lists objects in the S3 bucket specified in `ACTIVITIES_MEDIA_STORAGE_BUCKET`
- **Object Storage** (`object`) - Works with any S3-compatible storage (DigitalOcean Spaces, MinIO, etc.)

### Requirements

The script requires:

- Database connection configured (same as your main application)
- Media storage configured with appropriate environment variables
- Read/write permissions for the storage backend

### Examples

#### Local File Storage

```bash
# Set up environment
export ACTIVITIES_HOST=your.domain.tld
export ACTIVITIES_SECRET_PHASE=your-secret
export ACTIVITIES_DATABASE_CLIENT=better-sqlite3
export ACTIVITIES_DATABASE_SQLITE_FILENAME=/data/activities.db
export ACTIVITIES_MEDIA_STORAGE_TYPE=fs
export ACTIVITIES_MEDIA_STORAGE_PATH=/data/media

# Preview cleanup
./scripts/maintenance/cleanupMediaStorage.ts --dry-run

# Perform cleanup with confirmation
./scripts/maintenance/cleanupMediaStorage.ts
```

#### S3 Storage

```bash
# Set up environment
export ACTIVITIES_HOST=your.domain.tld
export ACTIVITIES_SECRET_PHASE=your-secret
export ACTIVITIES_DATABASE_CLIENT=pg
export ACTIVITIES_DATABASE_PG_HOST=localhost
export ACTIVITIES_DATABASE_PG_DATABASE=activities
export ACTIVITIES_MEDIA_STORAGE_TYPE=s3
export ACTIVITIES_MEDIA_STORAGE_BUCKET=my-media-bucket
export ACTIVITIES_MEDIA_STORAGE_REGION=us-east-1

# Preview cleanup
./scripts/maintenance/cleanupMediaStorage.ts --dry-run

# Perform cleanup without confirmation
./scripts/maintenance/cleanupMediaStorage.ts --yes
```

### When to Use

Run this script when:

- You've deleted posts or accounts and want to reclaim storage space
- After restoring from a database backup
- During regular maintenance to ensure storage consistency
- You suspect orphaned files are consuming unnecessary space

### Safety

The script includes several safety features:

- Dry-run mode to preview changes before deletion
- Interactive confirmation prompt (unless `--yes` is used)
- Only deletes files not referenced in the database
- Provides detailed output of what was deleted

**Warning**: Always run with `--dry-run` first to verify the files to be deleted are indeed orphaned.

## Production Snapshot Backup and Restore

Activity.next provides scripts to create a full, standalone archive of a production instance (database rows and storage files) and to restore that snapshot into a local development environment.

### Downloading a Production Archive

The `downloadProductionArchive.ts` script connects to your production database, exports all table data (chunked in pages), and packages referenced media/fitness files into a gzip-compressed tar archive (`.tar.gz`). The referenced files include every `media_edit_files.path` (the original and the earlier renders a photo edit keeps, so a restored photo can still be reverted) and every `pds_blobs.storageKey` (the embedded PDS's raw blob bytes, which no `medias` row references), and the tables themselves are exported with the rest:

```bash
# Download production archive with referenced media/fitness files (default)
NODE_ENV=production ./scripts/backup/downloadProductionArchive.ts

# Include all files in storage, even unreferenced ones
NODE_ENV=production ./scripts/backup/downloadProductionArchive.ts --storage-scope all

# Export database rows only (skip storage files)
NODE_ENV=production ./scripts/backup/downloadProductionArchive.ts --skip-storage

# Show help and available options
./scripts/backup/downloadProductionArchive.ts --help
```

The archive therefore holds the private data of atproto permissioned spaces too: the `pds_spaces` and `pds_space_*` rows (among them each space's member and writer lists, which are other people's DIDs, and the endpoints and tokens of the services registered for its updates), the blobs only space records name (stored under `pds-blobs/` with the rest), and each account's encrypted KEM key on `pds_repos` (useless without the instance's `ACTIVITIES_SECRET_PHASE`). Handle an archive as private data. Deleting a hosted account (`deletePdsRepoContent`, which keeps the tombstone row, or `deletePdsRepoData`) removes every space row of the DID with its blob files, and the tombstone keeps no KEM key. The PDS retention prunes delete a space's op log after 7 days, an account's copy of another authority's space that has held no record for as long, a revoked space credential once it expires, and an update registration 72 hours after it lapses, or 72 hours after its space is deleted, the time its last notice may still be delivered.

#### Options

- `--env-file <path>` — Path to the environment configuration file to load (default: `.env.production`).
- `--output-dir <path>` — Destination directory for archives (default: `backups/production-archives`).
- `--storage-scope <referenced|all>` — Scope of files to include: `referenced` (default; only files linked to database rows) or `all` (every object in storage).
- `--allow-missing-storage` — Warn and continue if a referenced storage object cannot be fetched, recording missing items in the archive manifest.
- `--skip-database` — Package storage files only without exporting database tables.
- `--skip-storage` — Export database tables only without packaging storage files.

### Restoring a Production Archive into Local Development

The `restoreProductionArchive.ts` script restores a downloaded archive into your local development environment: it checks that the archive's migrations match the local schema (migrating an empty local database first), imports database tables in topological foreign-key order, and extracts storage files into your local storage directory.

```bash
# Restore an archive into your local environment
./scripts/backup/restoreProductionArchive.ts \
  --archive backups/production-archives/activitynext-production-2026-09-01T12-00-00.tar.gz \
  --yes

# Restore only the database tables
./scripts/backup/restoreProductionArchive.ts \
  --archive backups/production-archives/activitynext-production-2026-09-01T12-00-00.tar.gz \
  --database-only \
  --yes
```

#### Options

- `--archive <path>` — **Required.** Path to the `.tar.gz` production archive to restore.
- `--yes` — **Required.** Confirmation flag acknowledging that restoring overwrites local data.
- `--env-file <path>` — Environment file to load for local target settings (default: `.env.local`).
- `--database-only` — Restore database tables only; skip extracting files.
- `--files-only` — Extract storage files only; skip restoring database tables.
- `--preserve-files` — Keep existing local files instead of replacing them during file extraction.
- `--allow-non-local-database` — Override the safety guard that prevents restoring to non-local databases (use with extreme caution).

#### Safety

To prevent accidental data loss or clobbering of a live instance:

- `restoreProductionArchive.ts` strictly refuses to run when `NODE_ENV=production`.
- The script checks that the target database hostname is a local address (e.g. `localhost`, `127.0.0.1`, `::1`, or SQLite file) and refuses remote hostnames unless `--allow-non-local-database` is explicitly passed.

#### How the database travels

- **Both scripts run on Kysely, through the app's connection code** (`openArchiveDatabase` in `scripts/backup/productionArchive.ts`, over `openScriptDatabase(config, { normalizeResults: false })`). Unlike every other connection, this one does not normalise results. On SQLite rows are exported and restored as stored: epoch milliseconds or `CURRENT_TIMESTAMP` text, `0`/`1` and JSON text. On PostgreSQL they are node-postgres's own types (`bigint` values as exact strings, booleans, JSON parsed), except `date`, `timestamp` and `timestamptz` values, which stay the text PostgreSQL sends and are bound back as that text, so they restore exactly whatever the zone of the machine running the scripts. The connection sets each of its sessions' `DateStyle` to ISO and `TimeZone` to UTC (`lib/database/connection.ts`), so that text is `2026-01-02` and `2026-02-03 04:05:06.789123+00` whatever the server, database or role defaults are; the app's own connection keeps the server's settings. A `timestamptz` written with another offset (`2026-02-03 09:35:06.789123+05:30`) restores as the same instant. node-postgres's `Date` would drop a timestamp's microseconds and read a `date` as the process's local midnight, which an export run east of UTC wrote as the previous day. Archives written before this held ISO strings (`2026-02-03T04:05:06.789Z`) for both; they still restore, with what they hold (milliseconds, and a `date` exported east of UTC a day early), and PostgreSQL archives written now also restore exactly with the earlier scripts, which bind the text the same way. `scripts/backup/productionArchive.database.test.ts` pins this with an export (run in `Asia/Bangkok`, and on PostgreSQL from a database whose sessions default to `Asia/Kolkata` and the `SQL, DMY` style) → restore round trip on both backends.
- **The export reads one snapshot**: a repeatable-read, read-only transaction on PostgreSQL (`inTransaction` with `isolationLevel` / `accessMode`), an ordinary transaction on SQLite. Every table is exported except SQLite's `sqlite_sequence`, the migration bookkeeping and lock tables (`kysely_migration`, `kysely_migration_lock`, `knex_migrations` and `knex_migrations_lock`: `MIGRATION_TABLES` and `MIGRATION_LOCK_TABLES` in `lib/database/migrate`), and the optional semantic search tables (`search_document_embeddings`, `search_semantic_status`: derived data, emptied on a PostgreSQL target that has them and rebuilt by `yarn search:semantic:backfill`). The manifest's migration list says what the source had applied, and a restored database keeps the history its own migrations wrote: those tables are never restored, and an older archive's `knex_migrations` rows are skipped.
- **The manifest's `database.migrations` is the list of migrations the source had applied** (`getAppliedMigrationNames` in `lib/database/migrate`: the rows of `kysely_migration`, in the order they ran; on a database the Knex migrations built and `yarn migrate` has not touched yet, `knex_migrations` read as the baseline when it holds all 181 Knex migrations). An archive written before the handover lists the Knex migrations; when it lists all 181 it is read as `[20261014000000_baseline]` (`normalizeMigrationNames`), so it restores with this release. A restore refuses unless the list equals the migrations this checkout ships (`getKnownMigrationNames`, the keys of `migrations/index.ts`) and, when the local database already has migrations applied, those too. A local database with none applied is migrated first (`migrateToLatest`, the same migrations `yarn migrate` runs), on a normalising connection of its own (`openScriptDatabase(config)`), not the archive's, so migrations read rows as they do under `yarn migrate`. So restore an archive with the code that wrote it (or, for an archive from v1.192.34 or a later pre-handover release, this release), into an empty database or one at the same migration.
- **SQLite's full-text search tables are not restored row by row.** The archive includes `search_documents_fts`, an external-content FTS5 table over `search_documents`, and its shadow tables (`search_documents_fts_data`, `_idx`, `_docsize`, `_config`), but SQLite refuses writes to the shadow tables. The restore skips external-content FTS5 tables (a `using fts5(…)` table whose `content=` option names a table: the option name in any case, written in full or abbreviated as FTS5 allows (`c=`, `cont=`); the table name bare or quoted with `''`, `""`, `[]` or backticks, and matched case-insensitively) and their shadow tables, and once their content table is restored it runs FTS5's `rebuild` command on each, which also drops anything a drifted local index held. Any other virtual or shadow table in the archive (a contentless or self-contained FTS5 table, an rtree) is refused before anything is deleted, because its data could not be rebuilt.
- **A restore is not atomic**: it empties the archived tables, then inserts a transaction per 250-row batch, so a failure part-way leaves the local database partly emptied (restore again, or start from an empty database). SQLite's `sqlite_sequence` is not carried, so an AUTOINCREMENT table continues after its highest restored id.

## Actor Archive Export

The `exportActorArchive.ts` script exports everything belonging to one **local**
actor into a Mastodon-compatible ActivityPub archive (`.tar.gz`): every status
regardless of visibility (public, unlisted, followers-only, direct), media
attachment bytes, fitness activity files and route maps (an extension beyond
the Mastodon archive format — includes imported activities that were never
posted), the actor profile, likes, bookmarks (without their private folders,
which only the user export below carries), and follow lists. It is
read-only against the database and storage.

> **CLI versus the user export.** This script is the operator's tool: it needs
> shell access, writes a `.tar.gz` of one actor and can fetch remote
> attachments. Account owners get their own export from the web app
> (`POST /api/v1/account/archives`, see [Account data
> export](architecture.md#account-data-export)): one zip per account with every
> profile, built by a background job and kept for 7 days under the media
> storage's `archives/` prefix. Both share the same core
> (`lib/services/accountArchive/actorArchive.ts`, re-exported by the script), so
> a fix to the Mastodon-shaped files applies to both. An operator can delete an
> export's files early by removing `archives/<id>/` from the storage; the row
> then expires on its own. `imports/` is the reserved prefix for owner-uploaded
> account archives (`imports/<id>/<storageToken>/upload.zip`). It is never
> served by the media route. The media cleanup script skips the `archives/`,
> `imports/` and `pds-blobs/` prefixes; the production backup skips the first
> two (transient staging) but includes `pds-blobs/`, because those bytes are
> durable user data a record's blob ref points at. A periodic import sweep
> checks running rows: it requeues imports with expired leases and at least an
> hour without progress, fails an unavailable or deleted owner with
> `actor_unavailable`, and fails an otherwise available import stuck for 24
> hours with `import_stuck`. The two failure cases delete the staged upload;
> terminal runner cleanup also deletes it. The same sweep expires a queued
> upload that was never started 24 hours after its import row was created,
> failing the row with `upload_expired` and deleting the upload. Actor
> deletion removes the actor's import uploads together with the rows, once
> the actor is marked `deleting`. For S3/object storage, configure a lifecycle
> rule that aborts incomplete multipart uploads after a day or two and covers
> both `archives/` and `imports/`. An interrupted export or server-streamed
> import upload can leave multipart parts behind; terminal cleanup deletes
> completed objects but cannot abort an incomplete multipart upload whose
> upload ID was lost when the process stopped.

### Usage

```bash
NODE_ENV=production ./scripts/backup/exportActorArchive.ts --username alice
NODE_ENV=production ./scripts/backup/exportActorArchive.ts --actor-id https://your-domain.tld/users/alice
NODE_ENV=production ./scripts/backup/exportActorArchive.ts --email alice@example.com

# Preview the flags without connecting to anything
./scripts/backup/exportActorArchive.ts --help
```

Pass exactly one of `--username` (optionally with `--domain`, defaulting to
the configured host), `--actor-id`, or `--email` to select the actor.

### Options

- `--env-file <path>` — env file to load (default `.env.production`; use
  `.env.local` for a local export)
- `--output-dir <path>` — output directory (default `backups/actor-archives`)
- `--page-size <n>` — pagination batch size for every collection (default 100)
- `--allow-missing-storage` — warn and continue instead of aborting when a
  referenced media or fitness file is missing from storage; failures are
  recorded per-file in the archive's `manifest.json`
- `--skip-storage` — write only the JSON/CSV files, no media or fitness bytes
  from this instance's own storage. It does **not** suppress
  `--fetch-remote-attachments`; pass neither flag for an archive with no media
  bytes at all
- `--fetch-remote-attachments` — download attachments hosted on other servers
  into the archive too (by default their absolute URL is kept as-is, since
  the export only owns the actor's own storage). These URLs come from the
  posts themselves rather than from your configuration, so each download is
  SSRF-guarded — non-HTTPS URLs and any host resolving to a loopback,
  link-local or private address are refused, re-checked on every redirect hop,
  with at most 3 hops followed — and capped at the resolved
  `media.maxFileSize` server setting, the same ceiling an upload to this
  instance gets. One attachment gets 10 minutes in total — covering every hop,
  the body as well as the headers — so a slow host cannot restart the clock by
  redirecting, and the run as a whole stops starting new downloads once
  `--remote-fetch-budget` is spent. A refused, over-size or budget-skipped
  attachment is recorded as a warning in `manifest.json` and its absolute URL
  is kept, exactly as if the flag had not been passed. Two caveats worth
  knowing before you use it on a hostile account: the size cap bounds each
  attachment on its own and nothing bounds their total, so a large history can
  still fill the temporary directory the archive is staged in even though
  `--remote-fetch-budget` now bounds how long the run takes; and a downloaded
  file's extension comes from the URL rather than from its contents, so treat
  an extracted archive's `media_attachments/remote/` as untrusted rather than
  serving it over HTTP
- `--remote-fetch-budget <seconds>` — how long the export may go on **starting**
  remote attachment downloads (default 3600). Inert without
  `--fetch-remote-attachments`. The per-attachment ten minutes above bounds one
  download; this bounds their sum, which otherwise ran to days for an account
  whose posts point at hosts that drip bytes just under that ceiling — the case
  you are most likely to meet, since the flag gets used for bans, moderation
  actions and legal requests. Exhausting it costs nothing that was already
  running: a download in flight always finishes, and every attachment reached
  afterwards simply keeps its absolute URL and is warned about, exactly as if
  the flag had not been passed. The archive records how many were skipped that
  way as its own `manifest.json` warning, distinct from a download that
  actually failed, so re-running with a larger budget is an informed choice.
  Because nothing is aborted mid-flight, the real ceiling is the budget plus
  the ten minutes the last attachment to start may still take. A budget must be
  a positive whole number of seconds; pass a very large one to go back to
  effectively no limit

### Archive layout

```
actor.json                    Person profile (avatar/header rewritten to local files)
outbox.json                   OrderedCollection of Create/Announce activities, every status
likes.json / bookmarks.json   OrderedCollections of status URIs
following_accounts.csv        Mastodon-import-compatible CSV
followers.csv                 Extension: one handle per line
avatar.* / header.*           Profile images, when present
media_attachments/files/      Attachment, thumbnail, and route-map bytes
media_attachments/remote/     Only with --fetch-remote-attachments
fitness_files/files/          .fit/.gpx/.tcx bytes
fitness_files/fitness.json    Every fitness activity, including ones with no post
status_history.json           Edit history for edited statuses
manifest.json                 Counts, storage results, and warnings
```

Unlike the ActivityPub outbox route, every attachment on a status is kept
(the federation format drops fitness attachments),
and every visibility is included — this is an owner's export, not a
visitor's view. Like `productionArchive.ts`, it prints the resolved database
connection before doing anything, and `@next/env` loads `.env.local` at
higher precedence than `.env.production` even under `NODE_ENV=production` —
verify the printed banner shows the database you intend before trusting the
output.

## Repairs that stay with earlier releases

Some one-off repair and backfill scripts are no longer in this checkout. Most are idempotent and exit `0` when there is nothing left to do; some write only with `--apply`, and `repairStravaActivityFiles.ts` re-fetches every file it is given (its `--delete-missing` cannot be undone), so read its runbook first. Run one from the release that ships it, against the database, preferably before upgrading; its runbook is in that release's `docs/maintenance.md`.

### Repairs that stay with v1.250.44

A self-hoster upgrading from a release older than the change a script covers runs it from `v1.250.44`, the last release tag that still has it:

- `scripts/maintenance/backfillMediaSortAt.ts` fills `medias.sortAt` for rows that a build older than the `20261024160234_add_media_sort_at` migration inserted while it rolled out.
- `scripts/maintenance/backfillMissingLikeActors.ts` and `scripts/maintenance/backfillGifvMetadata.ts` fill missing like actors and GIF-video metadata on stored rows.
- `scripts/fitness/backfillFitnessMovingTime.ts`, `backfillFitnessSummaryMetrics.ts`, `backfillFitnessRouteData.ts` and `backfillFitnessDevices.ts` fill moving time, summary metrics, pre-parsed route data and device gear links on already-stored fitness files.
- `scripts/fitness/normalizeFitnessActivityTypes.ts` collapses stored `activityType` values to the canonical activity types; rebuild the route heatmaps afterwards with `recreateFitnessRouteHeatmaps.ts`.
- `scripts/fitness/repairStravaActivityFiles.ts` re-fetches the full Strava streams of old activity files.

### Repairs that stay with v1.192.34

Two one-off repair scripts are not in this checkout; both ship with v1.192.34 and every later release before the handover, are idempotent, and exit `0` when there is nothing left to repair. Run one from a v1.192.34 checkout against the database, preferably before upgrading past the handover; it also works on a database the handover has already recorded, as long as no later migration has changed `statuses`, `actors`, `notifications` or `markers`. Their runbooks are in that release's `docs/maintenance.md`.

### Public ID Backfill

`scripts/maintenance/backfillPublicIds.ts` fills `publicId` for `statuses` and `actors` rows that a pre-publicId build inserted while the `20260808000000_add_public_ids` migration was rolling out (`publicId` is only minted on insert, so nothing else fills them; a row left without one keeps emitting its legacy colon-encoded id). Run it with `--dry-run` first; exit `0` means no `NULL` `publicId` remains.

### Notification ID Rewrite

`scripts/maintenance/rewriteNotificationIds.ts` rewrites notification ids that are not time-ordered (UUIDv4 ids minted while the `20261009163215_time_ordered_notification_ids` migration rolled out) into UUIDv7 ids minted from `createdAt`, and repoints or resets the `notifications` read markers that named them. Exit `0` means every notification id is time-ordered. See [Mastodon API compatibility](mastodon-api-compatibility.md) for what clients see.

## Gallery Lookup Backfill

Fills in place names, country codes and GBIF/IUCN subject status for gallery media that was uploaded before those lookups existed, or whose lookup never finished. See [Gallery Lookups](environment-variables.md#gallery-lookups) for what is sent where.

### When to Use

- After upgrading to the release that adds smart subjects. **While "Hide the place of threatened species" is on, a photo with a species subject keeps its place hidden from other people until its subject lookup has run**, so existing species photos stay place-hidden until this script (or an edit of the subject) resolves them. A subject `no-match` written by an earlier build no longer clears a place, so the script asks about those again too.
- After a provider outage left lookups `failed`, or after turning a lookup back on in **Admin → Network** (media looked up while it was off is marked `disabled`). Both place and subject lookups that are never-attempted, `pending`, `failed` or `disabled` are picked up again.

It is a script and not a queue fan-out because Nominatim's usage policy forbids bulk bursts: it walks the media in id order and calls the two job handlers directly, one media at a time, through the same in-process rate limiters the jobs use. Nominatim is called at most once a second, so a large library takes a while. Only the centre of the roughly 5 km grid cell of each photo is sent, never the stored point. A `resolved` result, and a place's `no-match`, is final and is never redone; a subject's `no-match` is redone. A place `no-match` stays final because the geocode cache key carries a tag of any non-default Nominatim endpoint, so a wrong or regional endpoint's miss never answers for another one, and a remembered miss for a cell is still used, so photos in one no-match cell cost one request. Safe to repeat.

A provider outage pauses the run instead of failing it. After a timeout, a 5xx or a 429 a provider's circuit opens (for its `Retry-After`, else 5 minutes); the script then logs `<provider> is unavailable; waiting N s before going on`, waits for the circuit to close, asks the lookup that tripped it once more (skipping the failure the lookup cache just remembered), and carries on. A run never marks the rest of a library `failed` because of one blip, and anything still `failed` at the end is picked up by the next run. Every lookup the script makes skips the failures the lookup cache remembers (from the app server, for instance), and a remembered unknown GBIF `species/{key}`, while still using its hits and its other misses (a remembered geocode miss included).

A persistent outage is bounded. After 3 lookups in a row to one provider have failed even after waiting out its circuit, the script logs `Gave up on <provider> … run the backfill again later`, skips that provider's remaining lookups, and carries on with the other one; the summary lists it under `Gave up on`. With the default 5 minute circuit that is at most about half an hour of waiting per provider (longer only if the provider sends a longer `Retry-After`). Run the script again once the provider is back. One photo can also be retried from its details dialog (`POST /api/v1/media/:id/lookups`).

### Usage

```bash
# Preview what would be looked up (the default)
NODE_ENV=production ./scripts/maintenance/backfillGalleryLookups.ts --dry-run

# Run the lookups
NODE_ENV=production ./scripts/maintenance/backfillGalleryLookups.ts --apply

# One actor, subjects only, first 200 media
NODE_ENV=production ./scripts/maintenance/backfillGalleryLookups.ts \
  --apply --actor https://example.com/users/me --only subjects --limit 200

# Also delete expired lookup cache rows
NODE_ENV=production ./scripts/maintenance/backfillGalleryLookups.ts --apply --prune-cache
```

To populate ranks after upgrading, preview an actor-limited batch first, then add `--apply`:

```bash
NODE_ENV=production ./scripts/maintenance/backfillGalleryLookups.ts \
  --only subjects --missing-subject-ranks --actor https://example.com/users/me \
  --limit 200 --after-id 0
```

Use the reported last id examined as the next `--after-id`, so permanently ambiguous subjects cannot consume every bounded rerun. When a provider is given up mid-run, the reported id stays before the first photo that still needed it, so resuming never skips a photo that was not looked up; the other provider keeps going, and the run stops once every provider it uses is given up. Broad names and unavailable providers may remain unconfirmed. Apply the schema first and replace all old app and worker processes before writing ranks or backfilling: older writers do not clear rank when identity changes. Re-lookup can refresh IUCN and therefore affect place visibility under the existing privacy rule.

### Options

- `--dry-run` - Report what would be looked up and change nothing (default)
- `--apply` - Run the lookups and write the results
- `--actor <id>` - Only this actor's media
- `--limit <n>` - Stop after `n` media
- `--only subjects|places` - Only one kind of lookup
- `--missing-subject-ranks` - Requires `--only subjects`; rechecks species-like subjects with a null rank, including resolved legacy rows, using the same sequential subject job. Ranked rows are skipped.
- `--after-id <id>` - Resume after a non-negative numeric media id. The summary reports the last id examined, attempted subjects, rank-filled, still-unresolved, disabled and failed outcomes separately; a dry run attempts no jobs.
- `--prune-cache` - Also delete expired rows from `gallery_lookup_cache` (with `--apply`)

## Search Index Rebuild

The `rebuildSearchIndex.ts` script rebuilds full-text search indexes for accounts, hashtags, and statuses. It scans records, regenerates search tokens and searchable text, and updates the search documents table in batches.

A status's searchable text is its text and content warning plus what any reader of the post can already see on it: each attachment's alt text (not the route map's fixed label, nor a remote note's activity file), the species name, scientific name and category (`subjectName`, `subjectScientificName`, `subjectCategory`) of each photo its owner attached, which the photo's public details show, the poll options, and the activity type and description of the recording the post shows. A photo's place, coordinates and anything else its owner can withhold from viewers are never indexed. Every document's text (accounts, hashtags and statuses), and every query token, is lowercased with its compatibility forms folded and its Latin, Greek and Cyrillic accents removed (`foldSearchText` in `lib/database/domains/search/rows.ts`), so PostgreSQL's `'simple'` configuration matches `cafe` to `café` as SQLite's FTS5 does; Thai, Lao, kana and Hangul are left whole, and a query word keeps the marks (`ค่ำ`) and zero-width non-joiners (`می‌خواهم`) inside it, as PostgreSQL's parser indexes them. A status is re-indexed when a post, a remote note, an inbound edit or an account import writes its attachments, when an attached photo's species changes, and when its activity is linked, deleted, gets its activity type or finishes processing; photos a Strava import adds to an existing post wait for the next rebuild. Run this script after upgrading to a version that changes these rules: a document indexed before the folding was added keeps its old text, so until it is rebuilt an accented query no longer finds it on PostgreSQL, and on either backend a query is folded where the document is not (`ﬁ`, full-width letters, Thai or Lao SARA AM).

You can run it directly or via the convenience package script:

```bash
# Using the yarn script
yarn search:reindex

# Or directly through node
node scripts/run.cjs scripts/maintenance/rebuildSearchIndex.ts
```

Batch sizing can be controlled with the `SEARCH_REINDEX_BATCH_SIZE` environment variable, a positive integer (default: `500`, also used for any other value):

```bash
SEARCH_REINDEX_BATCH_SIZE=1000 yarn search:reindex
```

## Hosted Bluesky Identity Snapshot

`scripts/maintenance/hostedBlueskyIdentitySnapshot.ts` prints, as sorted JSON, every `pds_repos` row (keyed by DID), every outside Bluesky link, and two lists of leftovers. It only reads: everything runs in one transaction that is `REPEATABLE READ, READ ONLY` on PostgreSQL (one consistent view) and `PRAGMA query_only` on SQLite (the connection's previous setting is put back), so a write would fail rather than land; it refuses to run inside a transaction that is already open, and works as a database role that may only `SELECT`.

```bash
node scripts/run.cjs scripts/maintenance/hostedBlueskyIdentitySnapshot.ts > before.json
```

Per repo it reports:

- `ownership`, one of:
  - `bluesky`: the whole invariant holds. `pds_repos.actorId` is `https://bsky.app/profile/<did>`; that actor row is a Bluesky actor with no signing key and the profile's (non-null) `accountId`; a `bluesky_profile_merges` row joins it to a local profile (an account and a signing key); and the hosted `bluesky_accounts` row is on it.
  - `bluesky-no-account-row`: all of that except the hosted account row, which was never written (the Settings card writes it).
  - `broken: …`: the repo is on its Bluesky actor but the checks that failed are listed (`no merge row`, `owner is not a keyless Bluesky actor`, `owner has no account`, `merged profile is not a local profile`, `owner and profile are on different accounts`, `hosted account row not on the owner`, `no hosted account row`), or a live repo is keyed by a `deleted:` id or another DID's Bluesky actor.
  - `profile`: the profile owns it (a row the migration leaves alone: the copy a finished move-out leaves, a repo whose profile has no account or no signing key, or an outside link of the same DID).
  - `tombstone` for a deleted repo keyed `deleted:<did>`, and `tombstone keyed <id>` for one that is not.
- `profileId` and `profilePublicId`: the hosting profile and its `publicId`; `blueskyActorPublicId`: the `publicId` of the Bluesky actor row of the DID, or `null` when there is none.
- `repo`: domain, handle, status, `rootCid`, `rev`, `signingKeyDid`, `recoveryKeyDid`, and SHA-256 digests of the stored signing key and PLC operation.
- `pds`: the row count in each `pds_*` table and the highest event `seq`.
- `account`: the account row's handle, PDS URL, auth type and settings (`domainHandle`, `instanceHandle`, `crosspostByDefault`, `notificationsSeenAt`, `lastSyncedAt`, `syncError`).
- Counts and digests of the follows, likes and reposts the DID made, and of the profile's cross-posts, Home rows and notifications (with read state).

Per outside link it reports the actor, the account row and the follow and interaction digests. `orphanMerges` lists merge rows whose Bluesky actor has no live repo, and `ownedBlueskyActorsWithoutRepo` the Bluesky actors with an account and no live repo; both are empty when every hosted account is whole.

Run it before and after the `migrate_hosted_bluesky_ownership` migration and `diff` the two files; see [Upgrading hosted Bluesky accounts to account-owned identities](setup.md#upgrading-hosted-bluesky-accounts-to-account-owned-identities) for the changes to expect. The migration's upgrade test compares the same snapshot.

## Bluesky Native Copies Reconcile

`scripts/maintenance/reconcileBlueskyNativeCopies.ts` stores the accounts' own Bluesky posts the Home sync has not stored yet and repairs Bluesky replies and notifications stored under a fediverse post to name its Bluesky copy. A dry run unless given `--apply`; idempotent. See [Storing the account's own Bluesky posts](setup.md#storing-the-accounts-own-bluesky-posts).

## Spaces Probe

`scripts/maintenance/spacesProbe.ts` checks [atproto Spaces](mastodon-api-compatibility.md#embedded-bluesky-pds-preview) on a live server from outside, as an app and a sync service: it creates a space, writes to it, trades a delegation token for a space credential, reads the space back with it, checks the MACs with the KEM key in the PLC directory, reads a second space that is `publicRead` with no delegation token, and deletes both. A blob goes into the space too, to check that the public repo and its blob list stay as they were. **It writes to the account it signs in to, so use a test account.** Its DID must be in the server's `spaces.allowDids`.

```bash
node scripts/maintenance/spacesProbe.ts sign-in --did <did> --session-file <path>
node scripts/maintenance/spacesProbe.ts sign-in --did <did> --session-file <path> --handle <handle>
node scripts/maintenance/spacesProbe.ts finish --did <did> --session-file <path> < address.txt
node scripts/maintenance/spacesProbe.ts run --did <did> --session-file <path>
node scripts/maintenance/spacesProbe.ts sign-out --did <did> --session-file <path>
```

Run it with Node itself: `scripts/run.cjs` cannot load the atproto packages, which are ESM only. The first `sign-in` prints the account's handle and stops; the second, with that handle, prints a link. The account's owner opens it within 5 minutes and approves, and within 1 minute of that `finish` reads the `http://127.0.0.1/…` address the browser ends on (the page itself does not load); run `sign-in` again if either expired. Behind a proxy, set `NODE_USE_ENV_PROXY=1`. The sign-in asks for the space type `dev.llun.spacestest.space` and for `text/plain` blobs, every space call is limited to spaces of that account and type whose key starts with `probe-`, and nothing secret is printed. The session file is created with mode `0600` and holds a live session: keep it in a directory only its owner can write, and end the session with `sign-out`. When the server does not confirm that the session ended, `sign-out` exits with 1 and keeps the file: run it again, or end the session under Signed-in apps in the account's settings and delete the file.

## Semantic search (optional)

Semantic search adds vector similarity to post search on PostgreSQL so relevance queries can match posts by meaning alongside exact keywords. Instances running SQLite, PostgreSQL without `pgvector`, or no embeddings provider configuration search exactly as before: no extra tables, and without a provider configured no extra queries (with one configured but the database not ready, the app logs one info line at startup and re-checks availability every five minutes).

### Requirements

- PostgreSQL with the `pgvector` extension version `0.8.0` or newer (needed for `halfvec` HNSW iterative scans; Google Cloud SQL for PostgreSQL 18 ships `pgvector` `0.8.5`).
- An embeddings provider configured through `ACTIVITIES_SEARCH_EMBEDDINGS_*` (see [Environment Variables](environment-variables.md#semantic-search-optional)): any OpenAI-compatible `/embeddings` API (the default, e.g. Mistral, OpenAI, Ollama, or LM Studio) or the native Gemini API.

### Database setup

The semantic tables (`search_document_embeddings` and `search_semantic_status`) live outside the shared Kysely migrations so deployments without `pgvector` are unaffected. They hold only derived data, so the production archive scripts leave them out; after a restore, run the setup and the backfill again. Create them with `yarn search:semantic:setup`:

```bash
# Run as a database user that may create extensions (e.g. `postgres`, a
# cloudsqlsuperuser member on Cloud SQL) and grant the app user read, write
# and truncate (the archive restore empties these tables) on them:
yarn search:semantic:setup --grant-to activitynext

# Optional: override the vector length (defaults to ACTIVITIES_SEARCH_EMBEDDINGS_DIMENSIONS, 768)
yarn search:semantic:setup --dimensions 768 --grant-to activitynext

# Changing vector dimensions drops stored embeddings and rebuilds the table:
yarn search:semantic:setup --dimensions 1536 --recreate --grant-to activitynext
```

The setup script is idempotent when the table already matches the configured dimensions. Changing `ACTIVITIES_SEARCH_EMBEDDINGS_DIMENSIONS` without `--recreate` fails rather than silently dropping vectors; pass `--recreate` to drop and rebuild `search_document_embeddings` (which also resets the backfill cursor), then run the backfill below. `--recreate` always drops the stored embeddings, even when the dimensions match, so it also serves as a clean rebuild; a model change alone does not need it.

### What is embedded and how visibility works

Only text that any stranger could already read is ever sent to the embeddings provider:

- Local `Note` and `Poll` posts addressed to Public in `to` or `cc` (public and unlisted).
- Remote `Note` and `Poll` posts addressed to Public in `to` whose author opted in to search (`indexable`) and is not on an instance domain blocked with `suspend` or `silence` (judged on both the handle's domain and the host of the actor id).
- Posts by authors who are being deleted, suspended, or silenced, and all followers-only and direct posts, are never embedded.

Every search query still re-checks post visibility, `indexable`, blocks, mutes, domain rules, `in:library`, phrases, exclusions, and search operators at query time, so an existing embedding can never expose a post the viewer may not see. When a remote author turns off `indexable`, their stored embeddings are deleted; when they turn it back on, their newest 1,000 public posts are queued for embedding again (at most once a day per author in each process, best effort; older posts wait for the backfill).

### Ongoing indexing and health signal

When semantic search is active, a write hook on status search-document writes marks documents pending in `search_document_embeddings` — every document that already has a row, and a new one only when it qualifies, so a followers-only post never schedules work — and schedules `EmbedSearchDocumentsJob` (under a real queue at most one per process per 10-second window, delayed past it; under the in-process queue one per write, run at once). A job claims up to 64 rows no other job holds (`FOR UPDATE SKIP LOCKED` with a 120-second lease and a claim token that fences every write, so a job that outlived its lease changes nothing), skips documents whose text hash, model and dimensions are unchanged, drops documents that no longer qualify (re-checked again after the provider answers), and takes further batches while claimable rows remain: under a real queue up to eight, then a continuation job; under the in-process queue (which runs it detached from the request) until none is left. A retryable provider error (429, 5xx, timeout) releases the claims and is thrown so the queue retries with backoff. Any other failure — a bad key or model, or a document the provider refuses as input (narrowed down so the rest of the batch is stored) — keeps the mark and backs the row off (`attempts`, `retryAfter`: one minute, doubling, at most a day); the next job after the back-off retries it, a new edit of the post starts it over, and `yarn search:semantic:backfill` settles it at once (the way to recover after fixing a key or model). A refused batch is narrowed down by trying the first, middle and last document alone: all three refused counts as a problem with the request (a bad key some providers answer with 400) rather than with the documents.

Failures from background embedding, backfills, or live search queries are persisted in the `search_semantic_status` table (`id = 'embeddings'`: `lastError`, `lastErrorAt`, `failureCount`, and `lastSuccessAt`). Inspect the current status with `psql`:

```bash
psql "$DATABASE_URL" -c 'SELECT "lastSuccessAt", "lastErrorAt", "failureCount", "lastError" FROM search_semantic_status WHERE id = '\''embeddings'\'';'
```

### Backfill and model changes

After initial setup — or after switching embedding models, or after `yarn search:reindex` (scripts do not run the write hook; the app and `scripts/maintenance/runQueueWorker.ts` do) — embed existing eligible posts with `yarn search:semantic:backfill`:

```bash
# Preview eligible post count and estimated tokens without calling the provider
yarn search:semantic:backfill --dry-run

# Run the backfill (defaults: --batch-size 64, --delay-ms 1000)
yarn search:semantic:backfill --batch-size 64 --delay-ms 1000

# Start from the beginning instead of resuming from the saved cursor
yarn search:semantic:backfill --restart
```

The backfill marks the posts of each page that need an embedding and runs the embedding job's own passes on them in the script, so it writes through the same claims as the background job and never races it (a mark also lifts a back-off). It saves its cursor in `search_semantic_status."backfillCursor"` after each page, so an interrupted run resumes where it left off unless `--restart` is passed; a failure of the whole request (a bad key or model) stops it before the cursor moves.

- **Changing the model (same dimensions):** update `ACTIVITIES_SEARCH_EMBEDDINGS_MODEL` and run `yarn search:semantic:backfill --restart`. Because stored rows record their `model` column, the backfill re-embeds rows made by the old model, and queries only search rows matching the active model.
- **Changing the dimensions:** update `ACTIVITIES_SEARCH_EMBEDDINGS_DIMENSIONS`, run `yarn search:semantic:setup --recreate` (with `--grant-to <app user>` if needed), and then run `yarn search:semantic:backfill`.
- **Cost note:** a typical post is roughly 100 tokens (documents are capped at 2,000 characters), so backfilling 100,000 posts sends roughly 10 million tokens. Use `--dry-run` first to estimate your instance's total. `mistral-embed` always answers 1024 dimensions, so set `ACTIVITIES_SEARCH_EMBEDDINGS_DIMENSIONS=1024` (or pass `--dimensions 1024` to `yarn search:semantic:setup`) before the first setup; the default 768 does not match it.

### Hybrid query behavior

When `GET /api/v2/search` runs a status search with `sort=relevance` and at least one plain word, semantic search embeds the plain query text (never the search operators) with a 2-second timeout, cached in-process for 10 minutes (LRU up to 500 entries, keyed by model, dimensions, and folded query) and counted against the per-actor search rate limit. PostgreSQL fetches up to the top 100 nearest embeddings matching all visibility checks, phrases, exclusions, and operators (`hnsw.iterative_scan = relaxed_order` inside a transaction) and merges them with the keyword ranking using Reciprocal Rank Fusion (`k = 60`). `sort=latest` ignores semantic search. Any provider error, timeout or database error falls back to keyword results for that request and records the error in `search_semantic_status`; a spent rate limit skips the semantic side without recording anything.

## Fixing Attachment URLs

The `fixAttachmentUrls.ts` script fixes attachment URLs that were mistakenly stored with a local or incorrect host (such as `localhost:3000`) instead of your production domain. It inspects `attachments.url` and replaces the mismatched host with the target domain.

### Usage

```bash
# Preview changes without modifying any records (recommended first)
NODE_ENV=production ./scripts/maintenance/fixAttachmentUrls.ts --wrong-host localhost:3000 --dry-run

# Run the replacement
NODE_ENV=production ./scripts/maintenance/fixAttachmentUrls.ts --wrong-host localhost:3000

# Explicitly override the target replacement host (defaults to ACTIVITIES_HOST from config)
NODE_ENV=production ./scripts/maintenance/fixAttachmentUrls.ts \
  --wrong-host localhost:3000 \
  --correct-host your-domain.tld
```

### Options

- `--wrong-host <host>` — The bad host to find and replace (default: `localhost:3000`).
- `--correct-host <host>` — The replacement host (defaults to `ACTIVITIES_HOST` read from configuration).
- `--dry-run` — Print rows that would be modified without updating the database.

## Describing Old Strava Photos

New photos from Strava are described with the activity's name, or with its sport when it has none (see [Processing Pipeline](fitness-file-storage.md#processing-pipeline)). Photos imported before that read `Strava photo <id>`, or the photo's file name when they came from an archive. `describeStravaPhotos.ts` gives those the activity's name when readers can already see it with the post: the post's text contains it, or the title shown for the activity does. Otherwise, for example when the owner edited the name out or the import withheld it, the photo gets the sport wording. These are counted apart, for imports and for archives.

It is a dry run unless you pass `--apply`, and it only changes a description that is still exactly what the import wrote, so one that somebody edited is left alone. A photo of a profile on this server whose stored file does not carry its Strava id, or that has no media record any more, is also left, and counted: a later import recognises it by that description only, and would attach it again. It writes to this database and its search index only. Other servers are not told, and keep the description they have. Running it again changes nothing more.

### Usage

```bash
# Counts and up to 20 examples; changes nothing (run this first)
NODE_ENV=production ./scripts/maintenance/describeStravaPhotos.ts

# Write the new descriptions; the old ones are saved to a file first
NODE_ENV=production ./scripts/maintenance/describeStravaPhotos.ts --apply

# Put the old descriptions back (leave out --apply to preview)
NODE_ENV=production ./scripts/maintenance/describeStravaPhotos.ts \
  --undo backups/strava-photo-descriptions-<time>.jsonl --apply
```

`--undo` skips a description that has changed since the script wrote it. A last line that a stopped run left half written is ignored: its change never reached the database.

### Options

- `--apply` — Write the changes. Without it the script only reports.
- `--actor <id>` — Only this actor's photos.
- `--save-to <file>` — Where to save the old descriptions (default: `backups/strava-photo-descriptions-<time>.jsonl`). The file must not exist yet. It holds activity names, private ones too, so only its owner can read it: keep it until you are happy with the result, then delete it.
- `--undo <file>` — Put back the descriptions saved in this file.

## Other Scripts

### Create Mock User

Creates a test user for development/testing:

```bash
./scripts/mock/createMockUser.ts [username] [email] [password]
```

> **Note:** This script is for development and testing purposes only. In production, users should register through the web interface at `/auth/signup`.

### Create Mock Statuses

Creates realistic mock statuses (including threaded conversations, polls, mentions, and image attachments) for a local test user to populate timelines for development:

```bash
node scripts/run.cjs scripts/mock/createMockStatuses.ts [username]
```

Defaults to `testuser` if omitted. Run after `createMockUser.ts`.

### Create Mock Fitness Data

Seeds completed primary fitness files (runs, rides, walks with realistic GPS tracks and device metadata) and linked fitness posts for a local test user, so the `/fitness` Overview, calendar, and Recent activities feeds render with realistic data:

```bash
node scripts/run.cjs scripts/mock/createMockFitnessData.ts [username]
```

Defaults to `testuser` if omitted. Run after `createMockUser.ts`.

### Create Mock Fitness Calendar Data

Seeds a deterministic set of fitness activities for a local test user so the `/fitness` Overview's calendar, summary and day details can be checked against the same edge cases every time: viewer-local day boundaries (a 23:45 and a 00:10 activity either side of local midnight), the two daylight-saving days, a leap day, month and year edges, a 22-activity day for day-details pagination, mixed types including an untyped one, and rows the Overview must not count (deleted, non-primary, pending or failed). Nothing is random, so two runs with the same flags write identical rows.

```bash
set -a; . ./.env.local; set +a
node scripts/run.cjs scripts/mock/createMockFitnessCalendarData.ts \
  --anchor 2026-10-04 --time-zone Europe/Amsterdam [--username testuser]
```

`--anchor` is "today" for the seed (nothing is written after the start of that day, plus five minutes) and `--time-zone` is the IANA zone the seed's wall-clock times are read in. Pass both or neither; the defaults are `2026-10-04` and `Europe/Amsterdam`. Open the Overview with the browser in the same zone to see the days where the seed meant them to land. `--username` defaults to `testuser`; run `createMockUser.ts` first.

It **refuses to run against anything but a local database** (local SQLite, or PostgreSQL on `localhost`, `127.0.0.1`, `::1`, `activities.local`, `host.docker.internal` or `postgres`) and prints which database it is about to touch first. Like the other mock scripts it does not load `.env.local`, so export the variables as shown. It is idempotent: every row it writes has a file path under `mock-calendar/` and every post carries the `mock-calendar` application name, so a run deletes the actor's earlier rows under that prefix and inserts the set again, leaving other activities untouched. It ends with the row counts and a SHA-256 `Checksum:` over the rows it owns, read the way the app reads them (timestamps as epoch milliseconds, booleans as booleans), so the same options print the same checksum on SQLite and on PostgreSQL and a rerun can be compared with the run before it.

### Create Web Vitals Fixtures

Seeds a deterministic public-page fixture set for repeatable Web Vitals (Lighthouse / trace) measurements: a `vitals` actor (`test@example.com` / `testpassword123`) with 30 follower/following accounts, photo posts of every shape, text and `#vitalsphoto` posts, a public gallery album, public posts by four of the extra accounts, fitness rides imported through the real pipeline (dense, sparse, indoor, and one corrupt file that fails to import) and the all-time route heatmap with a fixed share token. Nothing is federated.

Run it **once** against a freshly migrated, **empty** local SQLite file, then serve the same file with the app:

```bash
export ACTIVITIES_DATABASE= ACTIVITIES_DATABASE_CLIENT=better-sqlite3 \
  ACTIVITIES_DATABASE_SQLITE_FILENAME=/abs/path/vitals.sqlite3 \
  ACTIVITIES_HOST=localhost:3210 ACTIVITIES_INSECURE_AUTH=true \
  ACTIVITIES_SECRET_PHASE=<32+ chars> ACTIVITIES_MEDIA_STORAGE_TYPE=fs \
  ACTIVITIES_MEDIA_STORAGE_PATH=/abs/path/storage
yarn migrate    # creates the empty SQLite file and prints the database target
node scripts/run.cjs scripts/mock/createWebVitalsFixtures.ts \
  --landing hero|feed --manifest /abs/path/manifest.json [--no-offline-map-tiles]
```

- `--landing` (required) picks the logged-out landing variant. The landing page previews the public feed only once the server holds `LANDING_FEED_MIN_POSTS` (100) local public posts, and that count is cached per process, so `hero` seeds fewer than 100 and `feed` at least 120. Use **one database file and one storage directory per landing mode**.
- `--manifest` (required, absolute) is where the JSON manifest is written. It lists the host, database, media and fitness storage paths, the actor, the random ids (account, album, heatmap, fitness files and posts), the pages to measure with the content markers that prove each page rendered, and the counts. `identityHash` is the SHA-256 of the deterministic content only (post text and public ids, image and TCX SHA-256, counts, share token); the random ids are excluded, so re-seeding with the same script and sharp build gives the same hash.
- `--offline-map-tiles` (default on; `--no-offline-map-tiles` or `--offline-map-tiles=false` to disable) answers `https://tile.openstreetmap.org/z/x/y.png` inside the script's own process with a generated PNG so the stored static route map renders offline. While it is on, other non-loopback requests through `globalThis.fetch` are rejected, and only their origin and path (never the query string) are recorded in `blockedExternalRequests`. With it off no fetch wrapper is installed, so real OpenStreetMap tile requests go out over the network. The flag accepts only `true` or `false` after `=`.

It refuses to run (before writing anything) unless the database client is `better-sqlite3` on an existing absolute file path (not `:memory:`), `ACTIVITIES_HOST` is loopback, media storage is local `fs` with an absolute path, the effective fitness storage is local `fs` with an absolute path inside the media storage path (so a fitness S3 or object-storage setting is refused), no job queue is configured (no `ACTIVITIES_QUEUE_TYPE`; the script then forces the in-process queue with `forceInlineQueueForTooling()` so every job, the route map render included, runs in its own process), the map provider resolves to `osm`, and the database holds no accounts and no local public posts. Like the other mock scripts it does not load `.env.local`. See also [Local Manual / Browser Testing](../CONTRIBUTING.md#local-manual-browser-testing).

### Render Email Previews

Renders every email template to standalone HTML files so a template change can
be checked visually. Emails are not pages, so there is no dev-server route to open —
this is the visual verification step for anything under
`lib/services/email/templates/`.

```bash
./scripts/mock/renderEmailPreviews.ts [outDir]
```

It writes one file per covered template plus an `index.html` that shows each rendered
email beside its plain-text alternative, then prints a `file://` URL. Output goes
to a temporary directory unless `outDir` is given, so nothing lands in the working
tree.

Nothing is sent, no database is opened, and no network request is made — but
`getConfig()` validates the whole environment schema, so a database entry must be
present even though nothing connects to it. Either source an existing
`.env.local`:

```bash
set -a; . ./.env.local; set +a
./scripts/mock/renderEmailPreviews.ts
```

…or pass throwaway values inline:

```bash
ACTIVITIES_HOST=llun.social ACTIVITIES_SECRET_PHASE=preview \
ACTIVITIES_DATABASE_CLIENT=better-sqlite3 \
ACTIVITIES_DATABASE_SQLITE_FILENAME=./unused.sqlite3 \
./scripts/mock/renderEmailPreviews.ts
```

`ACTIVITIES_HOST` is what the templates render in the header and build every link
from, so set it to the instance you want the preview to look like.

> **Note:** A browser is a lower bar than a mail client. For a change to the
> shared layout, also send at least one email to a real inbox and check it in
> Gmail, Apple Mail **and Outlook**, including dark mode. Outlook is the only
> client where the `mso-` properties and the ghost table do anything, so it is
> the one a browser preview cannot stand in for.

### Admin Role Management

Adds or removes the admin role for an account by email:

```bash
NODE_ENV=production ./scripts/maintenance/manageAdminRole.ts add admin@example.com
NODE_ENV=production ./scripts/maintenance/manageAdminRole.ts remove admin@example.com
```

### Fitness, Strava, and Wahoo Maintenance

Wahoo stores each external workout identity and import outcome in `wahoo_imports`; history scans and their progress live in `wahoo_history_imports`. Owners can retry failed or FIT-less workouts individually from **Fitness → Wahoo**, or retry an interrupted date-range scan there. The page shows the last webhook and successful import times. The registered webhook URL ends in `/api/v1/webhooks/wahoo/` and requires the Wahoo application's `offline_data` scope and webhook token. Check the queue worker and Admin → Queues for terminal job failures if an import remains pending; do not delete the provider identity row to force a retry. Status deletion marks its Wahoo imports as durable tombstones in the deletion transaction, including a file attached just before its import row gains a status ID, so delayed revisions cannot recreate an intentionally deleted post. Disconnecting cancels active history work, clears stored Wahoo credentials, and preserves local activities.

Every script below prints the resolved database target on start — verify it is production: `@next/env` loads `.env.local` at higher precedence than `.env.production` **even under** `NODE_ENV=production`, so a stray `.env.local` silently points a script at your **local** database (which then reports "nothing to do"). Move it aside for the run (`mv .env.local .env.local.off`, restore it after), and confirm the `[1] Database connection` line from `diagnoseFitnessImport.ts` shows your production host.

#### fixStuckFitnessProcessing.ts

```bash
NODE_ENV=production ./scripts/fitness/fixStuckFitnessProcessing.ts --actor-id https://your-domain.tld/users/username
```

It has no dry-run/preview mode — it updates stuck files immediately. It also supports a `--status-hash <64-char-hex>` mode instead of `--actor-id`.

#### recreateFitnessRouteHeatmaps.ts

```bash
NODE_ENV=production ./scripts/fitness/recreateFitnessRouteHeatmaps.ts --actor-id https://your-domain.tld/users/username --dry-run
```

It soft-deletes the actor's heatmap rows and queues a generation job per variant and region, each rebuilding its own row on its own clock. The all-activities/all-time row also rebuilds that actor's **tile pyramid** — what the interactive maps and the share image draw street-level detail from — and a sport or year row rebuilds that variant's pyramid only when the actor already had one (a month never has one), so a rebuild is heavier than the queued-job count suggests. A sport or year pyramid whose activities are all gone is deleted with its tiles instead, since no rebuild would reach it, unless a build of it is still running or finished after the recreate read the activities; `--dry-run` lists those without deleting them. That cleanup runs after the jobs are queued, and a failure there is logged without stopping the rebuild. While that pyramid is `generating` rather than `completed`, nothing serves tiles at all: a row already rebuilt draws its stored geometry, and street-level detail returns only once the build stamps itself completed. A row soft-deleted and not yet rebuilt has nothing to serve, and deleting it also clears its share token, so a previously shared heatmap stays unshared after the rebuild until its owner shares it again.

#### backfillFitnessBestEfforts.ts

Fills `fitness_best_efforts` (the per-activity best power for every power curve duration and, for runs and rides, fastest distances behind Fitness › Records and the PR badge) for an actor's completed primary fitness files, from the cached route data; a file with no cache row is parsed from storage and its cache row written on the way. It pages through files 200 at a time and skips files that already have efforts, so an interrupted run can be resumed; `--force` recomputes them, and `--dry-run` previews without writing. Secondary recordings are skipped: a recording made primary is reprocessed, which computes them.

```bash
# Preview, then backfill
NODE_ENV=production ./scripts/fitness/backfillFitnessBestEfforts.ts --actor-id https://your-domain.tld/users/username --dry-run
NODE_ENV=production ./scripts/fitness/backfillFitnessBestEfforts.ts --actor-id https://your-domain.tld/users/username

# Recompute files that already have efforts (needed once for files stored
# before the power curve and the ride distances were)
NODE_ENV=production ./scripts/fitness/backfillFitnessBestEfforts.ts --actor-id https://your-domain.tld/users/username --force
```

#### backfillFitnessTrainingLoad.ts

Fills `fitness_file_loads` (normalized power and seconds at each heart rate, which the training load is computed from; see [Training load](fitness-file-storage.md#training-load)) for an actor's completed primary fitness files, the same way: from the cached route data, parsing a file with no cache row once. It skips files that already have a row, `--force` recomputes them, and `--dry-run` previews without writing.

```bash
NODE_ENV=production ./scripts/fitness/backfillFitnessTrainingLoad.ts --actor-id https://your-domain.tld/users/username --dry-run
NODE_ENV=production ./scripts/fitness/backfillFitnessTrainingLoad.ts --actor-id https://your-domain.tld/users/username
```

#### importFitnessGear.ts

```bash
NODE_ENV=production ./scripts/fitness/importFitnessGear.ts --actor-id https://your-domain.tld/users/username --input ./gear-import.json --dry-run
```

Gear tracking arrived after most activities did, so anything imported earlier has
no gear at all. Re-importing would duplicate the posts, and automatic attribution
only runs while a file is being processed, which a healthy stored activity never
is again — so `scripts/fitness/importFitnessGear.ts` fills the gap: it creates the gear and its
component history from a JSON file, then attributes existing activities to it.

Each entry is matched by identity first: its `stravaActivityId` against the
activity's `sourceUrl` (or the `strava-<id>.tcx` name the webhook importer
writes), then its `filename` against the stored file name, compared as basenames
with any `.gz` stripped. That names the very row, so it holds however far the two
clocks have drifted — and it reaches an activity carrying no start time at all,
which nothing else can. Only when neither side names the row does the timestamp
decide, matching the nearest activity within `--tolerance-seconds` (default 60).

An entry that matches nothing, ties between two activities, or lands on an
activity another entry already claimed is reported and skipped — never guessed
at, and a skipped entry still reserves the activities it named so a date window
cannot quietly attribute them to a different gear. Two activities sharing one
Strava id tie the same way; a repeated _file name_ does not, since it is weaker
evidence than the timestamp and falls through to it. Activities that already
carry gear are left alone unless `--overwrite` is given, so re-running is free
and never undoes a manual correction.

Always `--dry-run` first. The report lists how far the nearest activity was for
every unmatched entry, so a systematic clock problem shows up as a uniform offset
before anything is written — and it ends with the **unattributed activities**:
the completed, distance-carrying activities the whole plan leaves with no gear,
totalled and broken down by year. Gear totals are derived from exactly those
rows, so that list is what a gear page short against Strava is short by; an
activity whose type maps to no sport key is called out, because nothing can
attribute it automatically.

The script refuses to write at all when the actor has no activities but the file
has assignments (almost always the wrong `--actor-id`, and creating the gear
there would strip default sports off that actor's real gear), when two entries
resolve to the same existing gear, or when a gear exists with a different `kind`.
It exits non-zero if no assignment reached any activity, so a wrong target cannot
pass for a clean run in a script.

```jsonc
{
  "gears": [
    {
      "name": "Moots", // required; the name assignments refer to
      "kind": "bike", // "bike" | "shoes"
      "brand": "Moots",
      "model": "Vamoots RSL disc",
      "bikeType": "Road bike", // bikes only
      "weightKilograms": 8.0, // bikes only
      "alertDistanceMeters": null, // shoes only
      "defaultSports": [], // sport keys this gear auto-claims (see below)
      "retired": false,
      "components": [
        {
          "type": "Chain",
          "brand": "Shimano",
          "model": "CN-HG901-11",
          "addedAt": "2019-09-24", // omit for "since the gear's beginning"
          "removedAt": "2020-04-01" // omit while still installed
        }
      ],
      "windows": [
        // Fallback for activities no assignment names. Half-open [from, to);
        // omit "sports" to cover every sport of the gear's kind.
        { "from": "2018-09-07", "to": null, "sports": ["ride", "virtual_ride"] }
      ]
    }
  ],
  // Written by the converter below, not by hand. "stravaActivityId" and
  // "filename" are the identity keys the matcher prefers; an entry carrying
  // neither has only "time" and the tolerance window to find its activity.
  "assignments": [
    {
      "time": "2015-10-06T09:44:23Z",
      "gear": "Brompton S6R",
      "stravaActivityId": "404639743",
      "filename": "activities/404639743.gpx.gz"
    }
  ]
}
```

Dates are either a `YYYY-MM-DD` day (read as UTC midnight) or a full datetime
carrying an explicit `Z`/offset — a bare local datetime is rejected, because
JavaScript would read it in the running machine's zone and silently shift every
activity by hours. The whole file is validated before anything is written.

A component's `addedAt`/`removedAt` seed its **first install period** — the
import creates one period per component and never a second. A part that came off
and went back on is refitted from the gear's own page afterwards, which opens a
new period rather than reopening the first (see **Gear Tracking** in
`docs/fitness-file-storage.md`).

#### convertStravaExportToGearImport.ts

`scripts/fitness/convertStravaExportToGearImport.ts` builds the `assignments`
half from a Strava export. The export's `activities.csv` records which gear each
activity used against a UTC timestamp, but `components.csv` carries no dates at
all — install and removal dates exist only on Strava's gear pages, so the `gears`
half is hand-authored from those pages and merged in:

```bash
./scripts/fitness/convertStravaExportToGearImport.ts \
  --export-dir ./strava-export --gears ./gears.json --output ./gear-import.json
```

It reports per-gear activity counts and Strava's own distance totals, which
should match what the Strava gear page shows — the cheapest check that the gear
names were transcribed correctly.

> **Note:** `defaultSports` decides which gear future uploads auto-attach to, and
> a sport belongs to one gear at a time — giving it to imported gear takes it
> from whatever holds it now (the script warns when it is about to). A purely
> historical import should leave it empty.
>
> **Note:** the import does not evaluate service reminders, so backfilling years
> of activities sends no alerts. The next real activity on gear whose new total
> already exceeds its threshold fires one — that is the reminder working, not a
> bug.

#### diagnoseFitnessImport.ts

When an import failed after saving the file to storage but before creating the status (an orphaned file — visible in the Files list on Fitness → Files with no matching post), first run this read-only preflight. It reports **which database** you are actually connected to and whether the actor, Strava settings/token, stored file, and same-ride overlap are present:

```bash
NODE_ENV=production ./scripts/fitness/diagnoseFitnessImport.ts \
  --actor-id https://your-domain.tld/users/username \
  --activity-id 123456789 [--activity-id ...] [--skip-token]
```

#### retrigerStravaActivities.ts

If the Strava activity still exists, this re-fetches it (restoring caption/photos):

```bash
NODE_ENV=production ./scripts/fitness/retrigerStravaActivities.ts --actor-id https://your-domain.tld/users/username --activity-id 123456789
```

#### importStoredFitnessFile.ts

If the activity was **deleted from Strava** (the re-trigger 404s), rebuild the post straight from the already-stored file — no Strava call:

```bash
NODE_ENV=production ./scripts/fitness/importStoredFitnessFile.ts \
  --actor-id https://your-domain.tld/users/username \
  --activity-id 123456789 [--activity-id ...] [--visibility private] [--dry-run]
```

Passing several `--activity-id`s at once groups them by same-ride overlap (≥80% on start+duration), so one ride recorded as two Strava activities merges into a single post instead of duplicates. To consolidate existing duplicate posts, delete them first (deleting a status detaches its files back to orphans), then re-run with all the activity ids.

#### repairFailedFitnessImports.ts

To recover all failed or orphaned imports for an actor without re-triggering each activity individually, run `repairFailedFitnessImports.ts`. It re-executes the appropriate background importer directly from stored files:

```bash
NODE_ENV=production ./scripts/fitness/repairFailedFitnessImports.ts \
  --actor-id https://your-domain.tld/users/username \
  [--batch-id <batch-id>] [--visibility private] [--dry-run]
```

Recreated manual-upload posts default to `private`, because a failed upload does not record the visibility it was sent with; pass `--visibility public` (or another value) only when you know that is what the owner wanted. `importStoredFitnessFile.ts` follows the same default, and the import jobs themselves treat an omitted `visibility` as `private`.

#### listStravaWebhooks.ts

```bash
NODE_ENV=production ./scripts/fitness/listStravaWebhooks.ts @username@your-domain.tld
```

Lists the Strava webhooks registered for an actor.

#### Local archive and one-off imports

For local archive or one-off activity imports, see the `--help` output from:

```bash
./scripts/fitness/importStravaArchive.ts --help
./scripts/fitness/resumeStravaProcessing.ts --help
./scripts/fitness/runImportStravaActivity.ts --help
```

## Import Remote Status

The `importRemoteStatus.ts` script fetches an arbitrary remote post (by its web URL or ActivityPub URI) and processes it through `createNoteJob`. This persists the status, populates tags and mentions, resolves author profiles, links reply threads, and fans out the post to timelines for local followers and recipients. It refuses a document whose `id` is not on the origin of the URL it was fetched from, whose `attributedTo` is not on the note's own origin, or whose id is a local one — the fetched document is otherwise only the remote server's claim, and the import hands it to `createNoteJob` as verified by its author. Cross-host redirects are not followed, so pass the post's own URL on its home server.

### When to Use

Use this script to recover federated statuses that were dropped due to federation downtime, delivery errors, or network outages (such as missed inbox deliveries).

### Usage

```bash
# Preview what would be imported (dry-run mode)
NODE_ENV=production node scripts/run.cjs scripts/maintenance/importRemoteStatus.ts <statusUrl> --dry-run

# Import and persist the status into the database
NODE_ENV=production node scripts/run.cjs scripts/maintenance/importRemoteStatus.ts <statusUrl>
```

### Examples

```bash
NODE_ENV=production node scripts/run.cjs scripts/maintenance/importRemoteStatus.ts https://mastodon.in.th/@lluu/117228726176772772
```

## Docker Image Verification

The `verifyDockerImages.ts` script verifies both the minimal and full Docker images by default; pass `--only <minimal|full>` to verify just one. CI runs the same verifier in two jobs — `Docker Images Smoke Test (minimal)` and `Docker Images Smoke Test (full)` — each with `--only` set to its half.

### What it does

1. **Minimal image verification:**
   - Verifies that optional workspace SDKs (`@google-cloud/tasks`, `@upstash/qstash`, `pg`) are completely absent from the runtime image.
   - Exercises native Sharp image processing.
   - Starts the minimal container with local SQLite, polls `/api/v2/instance` for readiness, and validates the response metadata.
2. **Full image verification:**
   - Verifies that optional queue SDKs (`@google-cloud/tasks`, `@upstash/qstash`) and the PostgreSQL client (`pg`) can be loaded and initialized without contacting cloud services.
   - Verifies that the container can connect to and query a local PostgreSQL instance.

### Usage

```bash
# Verify both minimal and full images (builds images if not present)
node scripts/run.cjs scripts/maintenance/verifyDockerImages.ts

# Verify only one of the two images (builds it if not present)
node scripts/run.cjs scripts/maintenance/verifyDockerImages.ts --only minimal
node scripts/run.cjs scripts/maintenance/verifyDockerImages.ts --only full

# Force rebuild before verification
node scripts/run.cjs scripts/maintenance/verifyDockerImages.ts --build

# Verify specific image tags without rebuilding
node scripts/run.cjs scripts/maintenance/verifyDockerImages.ts \
  --skip-build \
  --minimal-image activities:test-minimal \
  --full-image activities:test-full
```

## Related Documentation

- [Setup Guide](setup.md) — Initial setup and configuration
- [Environment Variables](environment-variables.md) — Complete configuration reference
- [SQLite Setup](sqlite-setup.md) — SQLite-specific setup and backups
- [PostgreSQL Setup](postgresql-setup.md) — PostgreSQL-specific setup and backups

---

## Contributor rules

Read the applicable rules below before changing this subsystem. The mandatory workflow remains in [AGENTS.md](../AGENTS.md) and [CONTRIBUTING.md](../CONTRIBUTING.md).

- [Deleting Media a Post Uses](#agents-deleting-media-a-post-uses)
- [Security & Configuration Tips](#agents-security-configuration-tips)
- [Composite Index Column Order on statuses (PostgreSQL 18)](#agents-composite-index-column-order-on-statuses-postgresql-18)
- [Database Compatibility Guidelines](#agents-database-compatibility-guidelines)

### Media Details, EXIF and Gallery Settings

An uploaded image carries optional owner-edited details on its `medias` row: `subjectName`, `subjectScientificName`, `subjectCategory`, `takenAt`, `cameraGearId`, `lensGearId`, `exposure` (JSON text: focal length, aperture, shutter, ISO), the place (`placeName`, `placeLatitude`, `placeLongitude`, `placePrecision`) and `inGallery`. Camera and lens live in `gallery_gears` (unique per actor on `deviceKey`); a camera row also keeps `clockOffsetSeconds`, how far its clock was off the last time its photos were placed on a ride (seconds added to `takenAt`, null until set, written only through `setGalleryGearClockOffset`, which refuses a lens and leaves `updatedAt` alone; the ride photo-places save sets it, see [Placing photos on a ride](fitness-file-storage.md#placing-photos-on-a-ride)); per-actor behaviour lives in `gallery_settings` (one row per actor, defaults returned when absent).

- **EXIF is read once, at upload, from the original bytes, and no stored copy keeps it.** `readMediaExif` (`lib/services/medias/exif/readMediaExif.ts`) uses `exifr` (with sharp extracting the TIFF block from WebP/AVIF containers), never throws, applies `OffsetTimeOriginal`, and treats `0,0` and out-of-range GPS as missing. `exifr` revives `DateTimeOriginal` in the _process's_ timezone, so the wall-clock fields are rebuilt with `Date.UTC` (`toTakenAt`); `takenAt` must not depend on the server's `TZ` (tested under several zones with `withTimeZone`). `buildUploadMediaDetails` (`lib/services/gallery/uploadMediaDetails.ts`) turns it into row details for both the synchronous path (`saveMediaFile`) and the presigned completion (`S3StorageFile`), honouring `galleryDefault` and `defaultPlacePrecision`. Videos skip EXIF but still get `inGallery`. The browser resize (`resizeImage`, over 4000x4000) would drop EXIF, so the composer and Add to gallery pass `keepMetadata: true`, which grafts the original JPEG's Exif APP1 segment into the resized file with Orientation reset to 1 (`lib/utils/jpegExif.ts`; resetting it avoids a double rotation by the server's `.rotate()` on re-encode, in the sync pipeline and the presigned strip `_stripPresignedImageMetadata`, and by the presigned probe's dimension swap). Avatars and headers do not keep it, and PNG is not grafted.
- **The synchronous path** re-encodes without `keepExif()`, records the **stored** original's byte size and auto-oriented width/height on the row, and refuses (422) when that copy exceeds the per-file limit or the remaining quota — the same rule the presigned path applies — with the early `file.size` checks kept as a first gate. **The presigned path** receives the client's bytes at a public key, so completion reads the EXIF first and then re-encodes image originals by the same stored-format rule as the synchronous path (still without transparency to JPEG, still with a non-opaque pixel to PNG, animated GIF/WebP kept animated WebP; orientation applied and resized inside 4000×4000 without enlarging) into a **new key** beside the client's object (`_stripPresignedImageMetadata`). A still WebP, GIF or AVIF is therefore not served as WebP. The client's object is never overwritten while the row is pending: `markMediaUploadVerified` swaps the row to the stripped key (`originalPath`), its size (`originalBytes`) and its type (`originalMimeType`) in the same update that marks it verified, and the client's presign key is recorded in `originalMetaData.upload.clientPath` (the 600-second presigned PUT URL stays valid after the swap, so a re-PUT can recreate an untracked object there; `deleteMediaForAccount` returns that key beside the original and thumbnail so every media delete path removes it too), and only then is the unstripped object deleted (a failure to delete it is logged as an error, since `GET /api/v1/files/...` serves any media key). `markMediaUploadVerified` is a read-check-write in one transaction, with the row locked `FOR UPDATE` on PostgreSQL (SQLite serialises transactions on its one connection), and the update itself is conditional on `upload.state = 'pending'` (`->>` on PostgreSQL, `json_extract` on SQLite): only the call whose update changed the row makes the transition and moves the account's media usage counter by the size difference, and it reports `transitioned: true`; a repeated or concurrent completion gets the verified media back with `transitioned: false`, deletes its own stripped copy and returns that media without redoing the decoration. A transient failure anywhere before the swap (including the verify update itself) deletes only that attempt's copy and leaves the upload pending with the client's bytes intact, so a retry validates and strips them again with their EXIF. A validation failure re-reads the row first and never deletes one a concurrent completion has already verified (whose cleanup is what made the object "missing"). A re-encode that fails refuses the upload and removes its object and row (fail closed). The completed media's `url` is the stripped key, not the one in the presign response, so clients must use the completion response. This runs for images of any size (sharp reads the temp file; only the EXIF read and the blurhash/alt-text analysis are capped at `PRESIGNED_ANALYSIS_MAX_BYTES`). Details are built before those size and analysis gates and are passed to `markMediaUploadVerified`, which writes them (through the same column mapping as `createMedia`/`updateMedia`) in that same conditional pending → verified update, so they commit with the swap or not at all — the client's original, the only source of the EXIF, is deleted right after, so a later separate write that failed would lose them for good. They therefore survive an analysis failure or a failed decoration `updateMedia`, and an owner's `galleryDefault` applies to a 200 MB video as well. Only blurhash, focus, alt text and a video's poster are written afterwards.
- **Gear is resolved by `resolveGalleryGear` (`lib/services/gallery/galleryGear.ts`)** from a normalised `camera:<make>|<model>` / `lens:<lensModel>` key; it is race-safe, reuses an existing row and never edits one. Because the key comes from client-controlled EXIF strings, creation goes through `createGalleryGearWithinLimit` with the same 500-row cap as the manual route: at the cap an upload gets no gear link (logged at `info`) rather than a new row, while gear the actor already holds still resolves. `gallery_gears` is soft-deleted but its `(actorId, deviceKey)` unique index covers deleted rows while the device-key lookup skips them, so **any delete path must null `deviceKey` in the same update that sets `deletedAt`** (as `deleteFitnessGear` in `lib/database/domains/fitnessGear/queries.ts` does), or the next upload from that camera could neither find nor re-create its gear. `POST /api/v1/gallery/gears` returns the existing row (200) for the same kind and case-insensitive, whitespace-collapsed name, and answers 422 `{ "error": "Too many gear items" }` past 500 non-deleted rows per actor. Both checks and the insert run in `createGalleryGearWithinLimit`, one transaction serialised on the actor row (`FOR UPDATE` on PostgreSQL; SQLite's single writer already serialises), so concurrent submits of one name add one row and concurrent creates cannot overshoot the cap — there is no name index to enforce it, since manual gear has no `deviceKey`. A client-supplied `camera_gear_id` / `lens_gear_id` must belong to the media's actor and be of the right kind, else 422.
- **Public details never leak more than the owner chose.** `GET /api/v1/gallery/media/:mediaId/details` answers only for media attached to a status the viewer may read (404 otherwise), and only an attachment written by an actor on the media owner's account counts (`getMediaWithAttachedStatusIds`): `attachments.mediaId` is a bare pointer any actor can write, so another account's public post pointing at the id must not unlock the details. `createNote` likewise writes `mediaId` only for an id `resolveOwnedAttachments` resolved to a row on the author's account; an unowned one is stored without a media link. `placePrecision` `exact` returns coordinates, `area` snaps them to a 0.05° grid, `country` returns the country's name from `placeCountryCode` (the owner's own name only when there is no usable code, and never a geocoded name), unset returns the owner's own name only (a geocoded name with no precision is not shown at all: the owner never chose to publish anything), `hidden` returns nothing, and a threatened or not-yet-cleared species overrides every precision with no place at all (see "Smart subjects" below); gear and exposure are returned only when `showGear` is on (`lib/services/gallery/publicMediaDetails.ts`).
- **Owner routes**: `GET`/`PUT`/`PATCH /api/v1/media/:id` return and accept the details (snake_case); `POST /api/v1/media/:id/describe` returns generated alt text without saving it; both it and `subject-suggestions` refuse a pending upload with `422 { error }` before reading the bytes, so unverified presigned bytes never reach sharp; `POST /api/v1/media/:id/subject-suggestions` returns (or, with `refresh`, re-runs) the vision model's subject candidates, 30 runs per actor per hour, and answers `409 { error }` without reading the image when the owner's `subjectSuggestionMode` is `off` (enforced on the server, so a stale tab or another client never sends the photo to the model); a candidate named only by a common name gets a GBIF key only when the job itself would confirm that name (a complete, exhaustive search with exactly one exact hit at species rank in the candidate's kingdom), and a match from another kingdom never replaces the model's category; `POST /api/v1/media/:id/lookups` re-queues the place and subject lookups that have not finished (the dialog's Retry), 20 per actor per hour, or only one of them with `{ "kind": "subject" }` or `{ "kind": "place" }` (the dialog sends the kind of the Retry pressed); `GET /api/v1/gallery/taxa?q=` searches GBIF for the species picker, 60 per actor per minute; `GET`/`POST /api/v1/gallery/gears`, `GET /api/v1/gallery/taxa` and `GET`/`PUT /api/v1/gallery/settings` are session-authenticated, the media routes take OAuth or the session.
- **Photo edit routes** (owner-only, `write`/`write:media`, 404 `{ error: 'Record not found' }` for anyone else; the storage model, slots and pruning are under "Photo edits are non-destructive" in [architecture.md](architecture.md#media--file-storage)):
  - `GET /api/v1/media/:id/edit` answers `{ media, edit, usage, capabilities }`: the owner media entity, the stored recipe with its `version`/`saveId`/`editedAt`, the pixel size and type of the source decoded from the stored file (not `original.metaData`, which on older rows describes the uploaded file before the 4000 px cap), how many of the account's posts use the photo, the stored masks of the recipe (`edit.masks: [{ id, url }]`, each URL the owner-only mask route below with `?v=<row id>`), and `capabilities`: `subjectModel` is `{ baseUrl, files: { encoder, decoder } }` (each `{ path, bytes, sha256 }`) from `ACTIVITIES_PHOTO_MASK_MODEL_BASE_URL`, or `null` when it is `off` (photo editing uses client-side Look Presets rather than a server-side enhance endpoint). A media that is not a JPEG/PNG/WebP/GIF/AVIF still image (a still GIF or AVIF is stored as JPEG, or PNG when it has transparency, and the source is sniffed from the stored bytes; an animated one answers "Animated images can't be edited"), is a pending upload, is over 50 MP (by its row, and again by the decoded source, in `readEditSource`) or whose source cannot be read is 422.
  - `GET /api/v1/media/:id/edit/source` streams the uploaded original from this origin (`Cache-Control: private, max-age=300`), so the editor's canvas is never tainted.
  - `GET /api/v1/media/:id/edit/masks/:maskId` streams one stored mask PNG the same way (`Cache-Control: private, max-age=300`); 404 for a mask the photo does not store. Masks are never federated and are in no public entity.
  - `POST /api/v1/media/:id/edit` (multipart: `file`, `recipe`, `base_version`, `save_id`, `apply_to_posts`, `focus`, and a `mask_<id>` part per new or changed subject or brush mask) stores the browser's render. 60 saves per actor per hour (429); the render must match the recipe's output size within 2 px (422) and, with its mask parts, fit the quota (413). A mask part is an `image/png` of at most 2 MiB (413 past it) in the source's shape, at most 1024 px on its long edge (else 422); a new subject or brush mask without one, when no `mask:<id>` slot is stored, is `422 { error: 'Missing mask image' }`, and a part for a background mask or a mask the recipe lacks is `422 { error: 'Unexpected mask image' }`. A save replaces the slots of the masks it sent, keeps the others of the recipe and removes the rest, deleting the released files after the commit. A stale `base_version` is `409 { error: 'stale', edit: { version, saveId } }`; a client whose `save_id` matches treats its lost answer as saved. `apply_to_posts` is required when posts use the photo: `update` edits each post (history, `edited_at`, `Update(Note)`, quoter notice) and prunes earlier renders; `gallery` leaves the posts on their file. A recipe that renders the same pixels as the stored one (equal once normalized, ignoring `aspect` and `aspectPortrait` and ignoring masks that have no adjustment, which draw nothing and so are not a render change, with their points, feather and `mask_<id>` parts; a subject counts when its background has adjustments: `isSameRender` and `getEffectiveMaskIds` in `lib/services/medias/edit/recipe.ts`) is answered 200 with the current state, the version unchanged and `posts: { updated: [], skipped: [] }`, storing nothing and editing no post.
  - `POST /api/v1/media/:id/edit/revert` (JSON `{ base_version, save_id, apply_to_posts? }`) puts the original back with its BlurHash, focus and metadata; `409 { error: 'Nothing to revert' }` when the photo is unedited.
- **Settings** (`gallery_settings`, `GET`/`PUT /api/v1/gallery/settings`): `autoDescribe`, `allowEmptyDescription`, `subjectHashtags`, `galleryDefault`, `defaultPlacePrecision`, `showGear`, `mapPublic`, `lifeListPublic`, `hiddenLocations`, `hideThreatenedPlaces` (default on), `subjectSuggestionMode` (`model` or `off`; `classifier` is reserved and refused) and `subjectConfidenceThreshold` (50 to 95 in steps of 5, default 70) and `photoEnhance` (default on; legacy setting retained for compatibility; photo editor presets now run locally in the browser). The response also reports what this server can do (`subjectSuggestionsAvailable`, `subjectModel`, `speciesLookupsAvailable`, `placeLookupsAvailable`, `photoEnhanceAvailable`, `photoEnhanceModel`). Settings → Media & AI exposes `autoDescribe`, `allowEmptyDescription`, `subjectHashtags`, the subject suggestion settings and the **AI enhance** switch (disabled with "Not set up on this server" when `photoEnhanceAvailable` is false), with links to Gallery → Privacy and Gallery → Gear; `defaultPlacePrecision`, `hideThreatenedPlaces`, `showGear`, `mapPublic`, `lifeListPublic` and `hiddenLocations` live on Gallery → Privacy (`/gallery/privacy`). `defaultPlacePrecision` defaults to `hidden` (the privacy-safe default, closest to Mastodon stripping EXIF): a GPS upload stores its coordinates for the owner but publishes no place until the owner picks a precision on the photo or changes the default.
  - **Subject hashtags** (`appendSubjectHashtags`, called from `createNote`) append a de-duplicated PascalCase tag per attached subject before hashtags are extracted, when `subjectHashtags` is on. These tags stay ASCII (`Côte` gives `Cote`) although a typed hashtag may use any script, because existing posts carry them and gallery pages link by them.
  - **`autoDescribe`** gates automatic alt text on upload in both the synchronous (`handleSyncMediaUpload`) and the presigned paths, even when the instance has an alt text service configured.
  - **`allowEmptyDescription`** (default on): when `false`, the composer requires a description on every attached media before it will post (`post-box.tsx`).
- **Gallery section** (`/gallery`, owner-only pages that call `lib/services/gallery/galleryQueries.ts` with `OWNER_GALLERY_AUDIENCE`; the date sorts and filters read `medias.sortAt`, added by the `add_media_sort_at` migration).
  - **Routes**: `GET /api/v1/accounts/:id/gallery/{media,subjects,life-list,map}` are CORS `GET`s behind `OptionalOAuthGuard`; a missing or remote actor is 404. `media` takes `limit` (1-60, default 30), `max_id` (paging for the `uploaded` order), `subject` (a `toSubjectKey` key), `category`, `q` (at most the search query length; every word, case- and accent-folded with `foldSearchText` as post search folds, must appear in the photo's alt text, species name, scientific name or taxon path, or start or pluralise its group, so `bir`, `birds` and `fungi` find their group; everyone searches the media posted on statuses they may read by those posts' alt text (the attachment's `name`, what the tile shows), the owner also searches every media row of theirs with its own alt text and place name, and anyone else never searches the media row's alt text or the place, so a hidden location, a threatened species' place or a precision that withholds the name cannot be found by searching it; matched in JS (`galleryQueryMatchIds`), then applied as one `id` list beside every other filter, sort and cursor) and `show` (`all`, `in_gallery`, `hidden`, `not_posted` or `not_in_album`, validated with zod; owner only, ignored for anyone else, who always get the in-gallery set); `gear_id` is owner-only (422 for anyone else, an empty page for an unknown id). Owner-only query params on `media`: `sort` (`taken_desc` default for UI, `uploaded` default for API/non-owner, `taken_asc`), `cursor` (opaque date cursor `<sortAt ms>:<mediaId>` for date sorts), `taken_from` / `taken_to` (`YYYY-MM-DD` inclusive UTC day), `place` (place name or `none`), `activity_id` (fitness file id or `none`), `album_id` (adds `inAlbumTotal` to the response: how many matching photos are already in that album) `include_days` and `day_key` (owner only, dropped for anyone else) and `include_total=true` (the owner's first page then also returns `total`, the matches across the entire query; it is opt-in because the count is an extra query, so the profile tab, subject and gear pages leave it off and the All media view and the album picker ask for it). `include_days=true` adds `days`, a map keyed by the day a photo is shown under — `YYYY-MM-DD` (the UTC day of `medias.sortAt`) for a dated photo under a date sort, `uploaded:YYYY-MM-DD` (the UTC day of `medias.createdAt`) for a dateless photo under a date sort and for every photo under `sort=uploaded` — each entry carrying the full-day `count` under the page's scope and filters, `inAlbum` (only with `album_id`), the day's most common `placeName` (the most-used raw spelling of the top place key) and its busiest countable `activity` (`{ id, activityType, distanceMeters }`); a page answers the days it spans (first to last row's day), so a day split across pages is answered twice with the same numbers and the client merges by key. shortcut: under `sort=uploaded` the day bound compares the `utcDay(medias.createdAt)` expression as a string, a scan of the owner's scope per page (SQLite's `createdAt` column is mixed-type), accepted until a stored upload-day column exists; date sorts bound by `sortAt` and use `medias_actorId_sortAt_id_idx`. A non-owner's copies of these owner-only params are dropped before validation, so they are ignored, even malformed ones; only `gear_id` and `ids_only` answer 422 to a non-owner. `ids_only=true` with `day_key=<GalleryDayKey>` (owner only; 422 `{ error: 'ids_only is only available to the owner' }` for anyone else, checked on the raw query string before the owner-only strip, like `gear_id`) answers `{ mediaIds }`: one page of that day's matches in `sort` order, minus the `album_id` album's members; `limit` is capped at the album item cap, not the page's 60, and `offset` is an integer from 0 to 100,000 defaulting to 0 (422 outside that range). Under `ids_only`, `album_id` means exclusion, not `inAlbumTotal`. Owner 422s: an invalid `day_key` on either read; `ids_only` without a `day_key` (`day_key is required with ids_only`); a `day_key` that does not match `sort` (`day_key does not match sort`); and `ids_only` with `cursor` or `max_id` (`ids_only takes no cursor`). On a normal list read, `day_key` restricts the page to that day and keeps normal cursor or `max_id` pagination. For the owner, validation answers 422 when `cursor` is sent with a non-date sort (`uploaded`), when it is not a `<sortAt ms>:<mediaId>` pair or its key is outside the range of a JS Date (±8.64e15), when `max_id` is sent with a date sort (`taken_desc` or `taken_asc`), or when `taken_from` > `taken_to`. `medias.sortAt` is nullable (SQLite cannot add a NOT NULL column), and a build older than the `add_media_sort_at` migration keeps inserting rows without it during a rollout; the date sorts leave such rows out on both backends (NULLs sort first on SQLite and last on PostgreSQL), the month facets skip them, and `uploaded` still lists them. `backfillMediaSortAt.ts` from v1.250.44 fills them (see [Repairs that stay with v1.250.44](#repairs-that-stay-with-v125044)). `GET /api/v1/gallery/media/facets?show=<GalleryShow>` is an owner-only facets route returning filter counts across the owner's media in `show`: `total`, `species` (`[{ key, name, scientificName, category, count }]`), `places` (`[{ name, count }]`), `noPlaceCount`, `months` (`[{ month, count }]`, `YYYY-MM` UTC of sortAt), `activities` (`[{ id, activityType, startTime, distanceMeters, placeName, count }]`), and `notFromActivityCount`. The map accepts no bounding box or proximity parameter. If one is ever added, filter on the disclosed coordinates, never the stored ones, or bisection reveals the exact point. `map?preview=public` (owner) runs the logged-out query itself, not the owner rows re-projected; any other `preview` is 422.
  - **Gallery scope**: a media row is in the gallery when `medias.inGallery` is set and some attachment of the owner's, with a `statusId` the audience may read (`actorVisibleStatusIds`), points at it. A visitor, and any other actor, only ever sees posted media, so unposted uploads never appear for them; deleting a post drops its media out. The one exception is the owner's own **additions**: `medias.galleryAddedAt` (nullable timestamp, migration `add_media_gallery_added_at`) is set when an upload is confirmed in Gallery → All media → Add (`POST /api/v1/gallery/media`), and for the owner audience only a row with `galleryAddedAt` set and no attachment is also in the scope (`galleryMediaScope` in `lib/database/kysely/visibility/galleryMedia.ts`; the album reads in `lib/database/domains/gallery/albums.ts` use it too, with `requireInGallery: false`, and `galleryMediaEquivalence.test.ts` checks that their join to `medias` selects what a plain read does under both option sets). Composer uploads that were never confirmed (`galleryAddedAt` null) stay out, so abandoning a post never leaks a file into the gallery. Those rows have `attachment: null`, `statusId: null` in `GalleryMediaRow`; the projection (`toUnpostedAttachment`) builds the tile's attachment from the media row's file, and the owner's items carry `posted: boolean` beside `inGallery`. Everything the owner's gallery lists reads this scope, so Subjects, the Life list, Gear, the Map (points have `statusId: null`, so there is no post to open) and the owner's albums include additions with no other change; posting the photo later attaches it and clears nothing, and if that post is deleted (or the photo is edited out of it) the photo returns to the owner's Not posted list as "Only you" instead of being deleted, while every visitor loses it at once (a followers-only post shows it to followers only, as any post would). **All media** (`/gallery/media`, formerly Recent) now defaults to date taken via stored `medias.sortAt = takenAt ?? createdAt` (column, migration backfill in `20261024160234_add_media_sort_at`, sync points on `createMedia`, `markMediaUploadVerified`, and `updateMedia`, and index `(actorId, sortAt, id)` via `medias_actorId_sortAt_id_idx`), replacing ordering by `medias.id DESC` with a `max_id` cursor. Date orders use the opaque `<sortAt ms>:<mediaId>` keyset cursor (`nextCursor`), while non-owner calls and the API default order remain `uploaded` (`medias.id DESC` with `max_id` cursor). Its owner-only **Show** filter (`show=all|in_gallery|hidden|not_posted|not_in_album`, `GalleryShow` in `lib/types/database/gallery.ts`) widens that scope inside `galleryMediaScope`: `all` is posted or added and drops the `inGallery` condition, `hidden` flips it (posted or added media with Show in my gallery switched off), `not_posted` is the owner's additions with no attachment yet, `not_in_album` is every posted or added media that none of the owner's albums holds (owner only, a NOT EXISTS over the owner's album items), `in_gallery` (the default for every other caller and audience) keeps it. Only the owner audience can widen it, so a visitor's `show` is dropped before it reaches SQL. Owner items carry `inGallery: boolean` (never present for visitors), which draws the tile's "Hidden" badge, and `uploadedAt`.
  - **Index scan and caps**: Subjects and Life list scan the owner's whole index for the audience (`getGalleryMediaIndex`, newest first, in keyset batches of `GALLERY_INDEX_BATCH` (1,000) rows) and fold each row in JS into per-subject totals keyed by `toSubjectKey`, keeping no rows; they are complete up to `GALLERY_AGGREGATE_ROW_CEILING` (100,000) rows and answer `truncated: true` only past it. They stay in JS rather than SQL `GROUP BY` because the subject key (NFC, collapsed whitespace, en-US lowercase) and the viewer's place (`getPublicPlace` against hidden-location radii, threat status and precision) cannot be matched in SQL on both backends. The Map keeps its render cap of `GALLERY_MAP_POINT_CAP` (5,000) points and says `truncated: true` past it. Subject and category filters on the photo list run in SQL over all rows, so that list has no cap.
  - **Suggestions** (`/gallery/suggestions`, owner only, no API route): how often the stored subject suggestions matched the subject the owner saved. `getSavedSubjectSuggestions` reads only `medias.actorId = owner` rows with `subjectSuggestions` and a saved name or scientific name, in keyset pages by media id; `lib/services/gallery/suggestionAccuracy.ts` scores them. A candidate is right only for the same species (`compareSpecies`): by GBIF taxon key when both have one; two different keys are different species unless one side is below species (a subspecies has its own key), and then the scientific names decide. Names compare case-insensitively at species level (genus and epithet), so a subspecies, variety or author matches its species; a bracketed subgenus and a hybrid sign before the genus or epithet are left out, while a name with cf., aff. or a cross stays whole. When only common names are there to compare (a suggestion or save with no key and no scientific name, or a subspecies key with no name), the photo cannot be compared: it is counted apart, outside both shares and the misses, and a line under the tables says how many. A save above species (a non-species `subjectTaxonRank`; with no rank, a one-word scientific name, an open name such as "Turdus sp.", or a genus with its author such as "Turdus L."; or a bare group pick such as "Bird") is never right and is a "broader" miss. Top suggestion right and Right in top 3 are shares of the photos left once No suggestion (stored suggestions naming no candidate) and those that cannot be compared are set aside; a right top suggestion under the owner's `subjectConfidenceThreshold` still counts as right and is also listed as a miss ("Right, below your N% floor"), since the composer would not have offered it. Landscapes are left out; a subject with no category counts as Other. Recent misses are the 10 newest by `takenAt`, else upload time.
  - **Life list identification**: the additive `counts: { species, groups, unknown }` partitions `total`, and `countsByCategory` partitions each existing numeric `byCategory` total. Entries add `taxonRank` and `identificationLevel` (`species`, `group`, `unknown`). Only resolved species-or-lower evidence confirms a species; resolved GENUS/FAMILY evidence confirms a group. Legacy null ranks, unchecked lookups and conflicting non-null ranks or taxon keys remain unknown. A legacy null row can share a name group with confirmed evidence. All existing entry fields, name grouping, first-seen ordering and numeric totals retain their meaning; this does not deduplicate by GBIF identity or merge subspecies into parent species. The UI counts and numbers species only, shows the group count as "Not to species", labels groups by rank and unknowns as Unconfirmed, and treats an older response without `counts` as unknown. Where a row leads somewhere (the owner's subject page, a species page or the profile tab's filter) the whole row is the target, with a hover tint and a trailing chevron; on a phone the scientific name and the first-seen date stay under the name as sublines. Each row shows the photo of its first sighting: `getGalleryLifeList({ withFirstPhotos: true })` (the owner's page and `GET /api/v1/accounts/:id/gallery/life-list`) adds `firstPhoto: { url, alt, focus? }`, read for the whole list in one `getGalleryMediaByIds` through the list's own audience, so it is the first sighting that viewer may see. It is `null`, for the owner too, when that photo's post is sensitive, has a content warning or carries moderation labels (`isCoveredAttachment`, `lib/services/gallery/galleryPicture.ts`), when a moderator marked the account sensitive, or when it is a video with no thumbnail; every `null` draws the same placeholder and a later photo never stands in. Rank never changes place disclosure.
  - **`mediaId` comparison**: `attachments.mediaId` and `medias.id` are both integers on SQLite and PostgreSQL, so the gallery scope, the attachment pick and the unattached check join them directly (`galleryMediaIdRef`) and SQLite probes `attachments_mediaId_idx` (`galleryMediaQueryPlan.test.ts` reads the plans). `createAttachment` writes the row id as an integer (`toAttachmentMediaId`).
  - **Life list by year and country** (owner page only): `/gallery/life-list` reads `?year=YYYY` and `?country=CC` (`parseLifeListFilter` in `lib/services/gallery/lifeListFilter.ts`; anything malformed reads as all) and passes them to `getGalleryLifeList` as `filter`. With a filter the index scan folds only the matching rows (a row's year is the UTC year of `takenAt ?? createdAt`, the dates the page shows; its country is the owner's stored code), so every figure, row, first-seen date, place and species number follows the pick (a row's category, such as bird or landscape, still comes from all its rows, so a pick never shows a subject the whole list leaves out; species, genus or unconfirmed follows the pick's rows), and adds `filters`: the picked year and country, every year and country code with a sighting on the unfiltered list (landscapes left out), and `newSpecies`. With a year picked a confirmed species whose first sighting ever, in any country, falls in that year carries `isNew` (the New tag) and the tiles read Species in / New in that year in place of Not to species. A year or country not in the lists redirects to the page without it. Past `GALLERY_AGGREGATE_ROW_CEILING` the oldest rows are never read, so a truncated list keeps any pick and has no New tags. Export CSV (`GET /api/v1/gallery/life-list/export`, same query, cookie session via `AuthenticatedGuard`, owner's own list only) writes one row per table row: number (species only), name, scientific name, group, first seen (UTC date), country (English name of the country of the photo the place came from, or the earliest country when no photo has a place name), place and photo count; a cell starting `=`, `+`, `-`, `@`, tab or CR gets a leading `'`. Without `filter` (the profile tab, `GET /api/v1/accounts/:id/gallery/life-list`) the response has no `filters`, `isNew` or `firstCountryCode` and is unchanged.
  - **Species pages** (`/@user@domain/species/<slug>`, `app/(timeline)/[actor]/species/[name]/`; no migration): a life list row with a scientific name has a page whose slug is that name lowercased with spaces as hyphens (`toSpeciesSlug` in `lib/services/gallery/gallerySpecies.ts`, which the page also applies to the address, so case and `%20` do not matter). The page reads the same unfiltered `getGalleryLifeList` as the profile tab, for the visitor's own `GalleryAudience`, and shows the first row whose slug matches (`findLifeListSpecies`): its figures, "Where" and photos (`getGalleryMediaPage` with that row's `subjectKey`) are therefore only from posts the visitor may read, each place at the visitor's precision, and its "Lifer #N" is the row's number among confirmed species on that visitor's list (none on a truncated list or a row not named to species). A visitor gets 404 unless `lifeListPublic` is on; a missing owner, a species with no photo they may see and a malformed address are the same 404 with `noindex` tags. The owner always sees their own page, with a note saying whether visitors can open it. On the profile's Life list tab a row with a scientific name links to its page (`getLifeListSpeciesPaths`); the other rows, and a later row whose slug repeats an earlier one's (`bursa pastoris` beside `bursa-pastoris`), still filter the grid in place. The link preview (`gallerySpeciesMetadata.ts`: title, description, canonical address and picture) is computed for `PUBLIC_GALLERY_AUDIENCE` whoever asks, like an album's, and its picture is the newest of the last 12 photos that is not covered; a species a signed-out visitor cannot open gets no card, only its name in the tab and `noindex`. An owner who is suspended, disabled, unconfirmed, awaiting approval or being deleted gets no card either (`isPublicLocalPreviewActor`). `generateMetadata` and the page share one lookup per request (React `cache()`), and the viewer comes from `resolveOptionalSessionActor`, so a suspended or unconfirmed session reads as logged out.
  - **Lifer tags on posts** (no migration): under a photo of a local post that is the first sighting of a confirmed species on its author's life list, the site shows a line with the species' name (linked to its species page), its scientific name and "Lifer #N" (`LiferCaption`, `lib/components/posts/`). When the photo's own caption (its alt text) only names the species, the line stands in for it; the alt text stays the photo's label. The browser asks `GET /api/v1/accounts/:id/gallery/lifers?media_ids[]=` (`useGalleryLifer` batches a moment's photos into one request per author, at most `GALLERY_LIFERS_MAX_MEDIA_IDS` ids, and stops asking about an author whose list is hidden from the viewer). The route has the life list's gate, answered as `{ lifers: [], lifeListHidden: true }` rather than a 404 so a visitor's console stays clean (anyone but the owner, unless `lifeListPublic`; a missing or remote account is a 404) and answers from `getGalleryLifers`, which reads the same unfiltered life list for the caller's audience: the Lifer photo is the row's earliest sighting (an older row wins a tie), numbers follow that list, so they can change when an older photo is added, a photo the caller may not see is never answered, and a truncated list answers nothing. The life list and Subjects responses never carry the first sighting's media id. Nothing is added to the federated post, the Mastodon API status or Bluesky.
  - **Privacy per view** (non-owner means `audience.kind === 'viewer'`): every item is gallery-scope media from an attachment the viewer may read, with `place` from `getPublicPlace` and gear and exposure only when `showGear` is on (gear ids are never sent); Subjects and Life list are built from the viewer-scoped index only, so a subject that exists only on hidden posts is absent; Life list and Map answer 404 unless `lifeListPublic` / `mapPublic`; the Map lists only `area` (snapped to the 0.05° grid) and `exact` points outside every hidden location, ordered by media id; the profile Gallery tab uses the viewer-scoped `getActorHasGalleryMedia` and `getActorHasVisibleGalleryAlbums` and offers only the subviews the settings allow. The owner sees everything, with `publicState` on map points marking what the public gets.
  - **Hidden locations** are `{ latitude, longitude, hideRadiusMeters }` (at most 50, parsed by `parseGalleryHiddenLocations`; radii snap up to 50, 100, 200, 500 or 1000, above 1000 is 422). A photo inside one gets `place: null` for every non-owner, which now includes `GET /api/v1/gallery/media/:mediaId/details`.
  - **Gear**: `GET /api/v1/gallery/gears?include=usage` adds `photoCount` (gallery media only, photos and videos), `videoCount` (the videos among them), `countryCount` (distinct stored `placeCountryCode`s over the same media, owner-only so unprojected; null when none has a code, which the page shows as a dash) and `firstUsedAt` and `lastUsedAt` (all the owner's posted media, `takenAt` else upload time, reduced in JS). `GET`/`PATCH`/`DELETE /api/v1/gallery/gears/:id` and `POST .../:id/retire` are session-only and 404 on a missing or foreign id. Delete soft-deletes, sets `deviceKey = null` in the same update so the camera can be re-created, and nulls `cameraGearId` / `lensGearId` on that actor's media only. Gear lists are not public.
- **Public albums** (`/@user@domain/albums/[id]`, `GET /api/v1/accounts/:id/gallery/albums[/:albumId]`; no migration). Everything is read through the same `GalleryAudience` as the rest of the gallery; `resolveGalleryAudience` is the one place a session becomes an audience for the routes and the page. Keep these properties when changing it: the Open Graph tags come from `getGalleryAlbumShare`, which takes no viewer; a visitor response never carries `coverMediaId`, a non-zero `hiddenPlaceCount` or any IUCN/lookup field, nor the album's stored `createdAt`/`updatedAt` (they move with photos the viewer cannot see; `summarize` in `lib/database/domains/gallery/albums.ts` replaces them with the visible items' first and latest added-at, and the visitor list order uses that) (the owner path is the only one that reads `getGalleryAlbumPlaceIndexes`); an album a viewer cannot open is the same 404 whether private, missing, foreign, empty or only holding photos from posts they cannot read, and the route answers it before it looks at the query. The read limit (300 per viewer per minute, in process, `tryAlbumRead`) keys a logged-out caller by `getTrustedClientIp` (`lib/utils/getTrustedClientIp.ts`, shared with `POST /api/v1/apps`), which is undefined unless `ACTIVITIES_TRUST_PROXY_IP_HEADERS` is on, in which case the read is not counted. An unavailable album page is HTTP 200 with `noindex` because of the album's own `albums/[id]/loading.tsx` streaming, like a missing profile. Tests: the visibility matrix lives in `galleryAlbumVisitor.test.ts` on a shared fixture (`galleryAlbumMatrixFixtures.ts`: owner `test6`; follower, stranger and blocked accounts; one photo per post visibility, a deleted post, a photo outside the gallery, and one per place rule); the routes and the page test run the same fixture. Extend the fixture, not each test.
- **Smart subjects and place names** (columns on `medias`, owned by the lookups; none is writable through `createMedia`/`updateMedia`).
  - **Columns.** `subjectTaxonKey` (GBIF usage key, also writable by the owner's picker), `subjectTaxonRank` (nullable uppercase GBIF rank, lookup-owned; identity edits and failed or disabled results clear it), `subjectTaxonPath` (kingdom to family, stored at resolve time so a public read never looks anything up), `subjectIucnCategory`, `subjectLookupStatus` (`pending`, `resolved`, `failed`, `disabled`, and `no-match`, which only earlier builds wrote and which no longer clears a place; null is "never attempted or not species-like"), `subjectLookupAt`, `subjectSuggestions` (owner-only JSON, at most 16 KiB), `placeCountryCode`, `placeNameSource` (`owner` or `geocoder`; null is legacy and counts as owner), `placeLookupStatus` and `placeLookupAt`. Changing the subject resets the IUCN category, path and status (to `pending` when species-like) in the same UPDATE, and clears a taxon key the edit did not send; setting or changing the coordinates (an upload with GPS included) clears the country code and sets the place status to `pending` with `placeLookupAt`, because the lookup is queued right after the write (null when the point was cleared); a typed `place_name` marks the name as the owner's, so a geocoded name never overwrites it.
  - **Suggestions are never decisions.** The vision model's candidates are stored as owner-only suggestions (`POST /api/v1/media/:id/subject-suggestions`, on request, not as a job) and the `subject*` columns change only when the owner saves. Posting without review sets no subject and adds no hashtag, so every saved subject is owner-confirmed. Mastodon API clients get no suggestions.
  - **Suggestions know the country and month, nothing finer.** The route passes `toSubjectContext` (`lib/services/gallery/subjects/subjectContext.ts`) to `suggestSubjects`: the media's `placeCountryCode` (upper-cased, two letters, else none) and the month of `takenAt` in UTC, either of which may be missing. The user prompt then names them in English ("What is the main subject of this photo? It was taken in Japan in May."); with neither it is the plain prompt and the stored row has no `context`. Coordinates and place names are never sent to the vision model, and the system prompt's JSON contract is unchanged. When a country is known and GBIF matched a candidate at species rank or lower, `GbifClient.hasOccurrencesInCountry` asks `occurrence/search?taxonKey=<key>&country=<CC>&limit=0` whether GBIF has any record of it there (at most `MAX_SUGGESTED_CANDIDATES` calls, run together, gated by `speciesLookupsAvailable` like every GBIF call; cached as `gbif-occurrence` for 30 days, a failure for 10 minutes). The candidate stores `recordedInCountry`: `true`, `false`, or `null` when GBIF could not say, since a failure means unknown, never rare. Candidates with `false` move after the others, each group keeping the model's order, and confidence stays as the model gave it. The dialog's caption adds "for Japan in May" (only the parts known), and a species chip whose `recordedInCountry` is `false` shows a "rare here" tag in the warning tone, part of the chip's accessible name. `context` and `recordedInCountry` are optional in the stored JSON, so rows stored before them read as they always did.
  - **A threatened species never shows a place publicly.** "Threatened" is IUCN CR, EN or VU. `isPlaceWithheldForThreat` (`lib/services/gallery/threatenedSpecies.ts`, one rule behind `getPublicPlace`) withholds the place from every non-owner when `hideThreatenedPlaces` is on and the subject is species-like (a taxon key, a scientific name, or a common name in a living category) unless the lookup cleared it, and the only thing that clears it is **one species confirmed as not threatened**: `resolved` with a category outside CR/EN/VU. `no-match` never clears a species-like subject (a name GBIF cannot place, or places among several species, may still be a threatened one), and `resolved` with no category (a genus or family) does not either. **What the job stores is decided in one place**, `decideSubjectLookup` (`lib/services/gallery/lookups/subjectDecision.ts`), from the evidence the job gathered, and it is fail-closed by construction: a place is shown only when the subject resolves to exactly one taxon at species rank or lower whose Red List category was read (GBIF's 204 is `NE`) and is outside CR/EN/VU, each field checked; everything else (an unknown shape, a null taxon, a key GBIF answers 404 for, any branch the code does not know) is `failed`, or `resolved` with CR, EN or VU, or `resolved` with no category. It never writes `no-match`. The allow-list: (1) a readable `species/{key}` record at species rank or lower for the stored key, or for the key of a confident `EXACT`/`FUZZY` match on the scientific name that itself named a species. **A stored key is checked against the subject's own names**, because any key can arrive (an API client's `subject_taxon_key`, a stale picker, an old suggestion chip): with a scientific name the record's canonical or full scientific name must be it; with only a common name one of the record's vernacular names must be it exactly (the record's own, or a backbone search that lists the key as a result with that name); a living category must name the record's kingdom and, when GBIF files the record under a category, be that category. A key whose readable record disagrees is set aside and the subject's names are asked instead, under their own rules ((1)'s confident match or (2), never (3)), so a synonym or FUZZY name the job matched once (it stores the accepted key but keeps the owner's own name) resolves again after a rename or a category edit that kept the key, while a giant panda saved with the key of the tree _Panda oleosa_ still ends up `failed` and hidden; a key-only subject with no names is checked on its record alone, and fails on any disagreement; (2) a common-name `species/search` that is **exhaustive** (GBIF's `endOfRecords: true`), every result readable, with **exactly one** result naming the subject exactly across **all** its vernacular names (not just the 20 kept for display), whose record is at species rank or lower and in the kingdom the subject's category names (`Animalia` for the animal categories, `Plantae`, `Fungi`); (3) an unhinted name GBIF placed in a species without a confident match (a `HIGHERRANK` answer, or one below the confidence bar, such as "Pongo abelii xyz" placed in the Sumatran orangutan) whose readable category is LC, NT, DD or NE, stored `resolved` with that category but no taxon key or path (CR, EN or VU is stored the same way and stays hidden; EX, EW, or a name placed only in a genus is `failed`; never for a subject whose stored key was set aside, because GBIF has stopped knowing it or its record disagrees with the names). Everything else stays hidden: GBIF's `NONE`; a search whose page is not the last (live, "Tiger" has 1556 results and _Panthera tigris_ is not in the first 400), whose results could not all be read, with no exact hit, or with several ("Pangolin" names seven _Manis_ species, "Vaquita" a beetle, an orchid and a ladybird but not the porpoise); a hit in another kingdom ("Panda" filed as a mammal finds only the tree _Panda oleosa_); and a genus or family, which is stored `resolved` with its key and path but **no category**, because GBIF never assesses a group and its `NE` says nothing of its species (every _Pongo_ is CR). The owner sees "We couldn't confirm the species, so the place stays hidden. Pick the species to show it." with the species picker (and Retry for `failed`). The category's kingdom hint is only trusted when it yields a confident match: any other hinted answer is asked again without the hint, because a wrong category ("Panthera tigris" filed as a plant) makes GBIF answer a kingdom, or `NONE`, for a name it matches exactly. `resolveMediaSubjectJob.property.test.ts` runs the real job and client over thousands of random combinations of odd GBIF answers and checks a place is never public off this list. A key GBIF just named in a match or search that `species/{key}` then answers 404 for (the two services on different backbones) is `failed`, as is a stored key with no name left to try; the owner's Retry asks GBIF about such a key again rather than waiting out its cached miss. **It fails closed**: `pending`, `failed`, `disabled`, never-attempted, or `resolved` with no category are all withheld, so a server with lookups off or unreachable hides every species photo's place while the switch is on, and media uploaded before the lookups existed stays hidden until `backfillGalleryLookups.ts` has run (see "Gallery Lookup Backfill"). It overrides the precision and hidden locations alike, and the map drops the point (the owner sees it with `publicState: 'threatened-species'`, checked before `in-hidden-location`, and counted in "not on the public map"). `toPublicPlaceInput(row)` replaces the old map-row details spread so a new rule input cannot silently read as null on map rows; its guard test iterates every `PublicPlaceInput` key.
  - **What the IUCN data discloses.** The category and lookup status are owner-only and only drive the rule; they are never in a public entity. The taxon key, rank (`taxonRank`, beside `taxonKey`) and path are public species facts and are sent.
  - **`country` precision tightened.** A public `country` place is now the country name from `placeCountryCode` when the code is known. Without a usable code it falls back to the stored `placeName` only when the owner wrote it (`placeNameSource` `owner`, or a legacy null); a geocoded name is never shown for `country`, since it names the town and without a code there is no telling which part is the country. So a geocoded "Pak Chong, Thailand" cannot leak through `country`. A public place carries `countryCode` whenever it has a precision; a place with no precision (an owner's own name such as "Home", shown on its own) never does, since the code is the geocoder's reading of a point the owner never published, so it adds nothing to the public country counts either.
  - **An unreadable provider answer fails closed.** Each GBIF call names the only non-200 answer it reads as "nothing here": a 204 from `iucnRedListCategory` is "not assessed" (`NE`, which clears the place of a confirmed species), and a 404 with GBIF's own JSON error from `species/{key}` is an unknown key (the job then tries the subject's names). Any other non-200, including every 404 from `species/match` or `species/search` (which answer 200 for a real no-match) and an HTML 404 from a wrong or retired endpoint, is an `http` failure, recorded `failed`; a 200 whose category the client cannot read (no known `code`, nor a known long `category` name such as `ENDANGERED`), a `species/{key}` record or `species/match` answer in a shape it does not know, or a search whose results all fail to read is a `parse` failure, so the subject is recorded `failed` and the place stays hidden. Reading a changed shape as "not threatened" or "no match" would publish a threatened species' place. Nominatim's `{"error": …}` is a cell with no name; any other answer without an `address` is a failure too.
  - **Lookups after an edit are never dropped as duplicates.** Each publish that follows a reset (a `PUT`) or a Retry carries a random part in its job id, so editing back to an earlier subject or point (A, B, A) queues a new job instead of colliding with the first one, which the database queue keeps for days and QStash deduplicates. Only the upload paths keep a purely deterministic id, so a doubled verify step collapses. A subject or place reset to `pending` records when (`subjectLookupAt`, `placeLookupAt`), and the owner entity's `subject.lookupStale` and `place.lookupStale` turn true after two minutes (`STALE_SUBJECT_LOOKUP_MS`, `STALE_PLACE_LOOKUP_MS` in `lib/services/medias/lookupStaleness.ts`), which is when the dialog offers Retry beside "Checking IUCN status…" or "Looking up the place name…". Until then the dialog reads the media again, up to four times, three seconds apart, with a fresh budget for each new pending state (each Retry, and each re-queue, stamps a new `lookupAt`) and carrying on past a failed read; and an open dialog marks a lookup stale itself once two minutes have passed since its `lookupAt` (sent as `subject.lookupAt` and `place.lookupAt`), so Retry shows without reopening it. The subject job's compare-and-set includes the category, which is its kingdom hint, so a result worked out under an older category is dropped. Coordinates with a null place status (saved before the lookups existed) get a Retry too. A `PUT` that re-sends the stored subject queues no lookup, so it cannot overwrite a finished result. A Retry marks the lookups it re-queues `pending`, re-queues only those that have not finished (and only the kind whose Retry was pressed; a place `no-match` is finished), and tells each job to skip the failure the lookup cache remembers, so it asks the provider again at once (an open circuit still fails fast).
  - **Countries are counted from projected places only.** `countryCount`/`countryCodes` (Subjects "Places", the map summary, a subject's "Where", the gear page's "Places" for the owner) and the life list's `firstPlaceName` are computed from the viewer-scoped, public-projected places, so a withheld place adds no country and a count cannot reveal a hidden location. The owner's own counts use stored codes. A count is `null` (the cell is omitted, never "0") when no visible place has a code, which is also the state with place lookups off.
  - **Place names are looked up, not guessed.** Reverse geocoding fills `placeName` (source `geocoder`, "From file" in the dialog) and `placeCountryCode`; a cell near a border can get the neighbouring country, which is accepted. The details Place section credits "Place names © OpenStreetMap contributors", the species picker "Names from the GBIF Backbone Taxonomy", and the owner-only status "IUCN Red List status via GBIF". The outbound side, jobs and cache are in [architecture.md](architecture.md#gallery-lookup-jobs).
  - **Scientific hashtags.** With `subjectHashtags` on, a `#GenusSpecies` tag (`#AlcedoAtthis`) is appended next to `#CommonKingfisher`, de-duplicated the same way. Only a well-formed binomial (capitalised genus, lower-case epithet, no hybrid mark or `sp.`) gets one, and a subspecies shares its species' tag; the rule lives once in `lib/utils/text/subjectHashtagRules.ts`.
  - **Degradation.** No alt-text endpoint (or `ACTIVITIES_GALLERY_SUBJECTS=off`): no suggestions, the dialog is manual. GBIF off or unreachable: suggestions come back unchecked, species search says it is unavailable, and species places stay hidden (the privacy page says so). Nominatim off or unreachable: no automatic place name, countries are omitted. Neither affects uploads, posting or the gallery.
- **Edit in Gallery**: on the owner's own Gallery grids, and on the signed-in actor's own posts anywhere the photo viewer opens (the timelines, a profile's posts, a thread and the status page, through `OwnPostMediasModal`), the viewer shows an **Edit** button beside Details (`MediasModal`'s `onEdit`, given only when `albumsOwnerId` names the signed-in actor; `canEdit` limits it to photos with a media id whose `actorId` is that actor, so never another account's or a remote post's photos). Select mode's bar has **Edit details**, capped at 40 selected photos (`MAX_EDIT_DETAILS_PHOTOS`: it reads each photo's details and opens one dialog). Both open `GalleryEditDetailsDialog`, the composer's `MediaDetailsDialog` with `context="gallery"` (titled "Edit details", no "1 of 1" counter for one photo), loaded with the owner's `getMedia` details (the opening photo first, four at a time) and the gallery settings. Subject, place, gear and Show in my gallery are saved by `PUT /api/v1/media/:id` as in the composer. A posted photo's alt text is not: the dialog sends it as an edit of the post, `PUT /api/v1/statuses/:id` with `media_attributes` only, which records the status history and federates an Update (Mastodon behaviour, noted under the field as "Changing alt text edits the post, like Mastodon. Followers see it as edited.", with an **Open post** link in the footer). Alt text for several photos of one post goes out as one edit with every changed `media_attributes` entry, after the media rows are saved, so followers get one Update. The dialog's **Focal point** section (`lib/components/media-details/focal-point-picker.tsx`, still photos only) sets `focus` by a tap or click on the photo, nudges it with the arrow keys (Shift for bigger steps), takes it typed as whole percents in From left and From top (the path for a screen reader in browse mode, which keeps the arrow keys for itself) and has Reset to center; it is saved through `PUT /api/v1/media/:id` `focus` (`"x,y"`, -1 to 1, y up), except for a posted photo, where it goes only as that entry's `focus` in the same post edit as alt text, so it federates an Update too (the status route also writes it to the media row when the post shows the live file, and keeps it off when the post shows an earlier one). When the post still shows an earlier file of a photo edited "Gallery only" (the owner-only `postShowsEarlierFile` on the tile, `post.showsEarlierFile` on the dialog item, and after a photo edit in the same dialog whether that save updated every post of the photo, counted from the editor's `posts` since it names stored status ids, `postShowsEditedFile`; `GalleryEditDetailsDialog` sets or drops the tile's flag by the same count, so the dialog opened again on that tile knows it too), the point was measured on the live file, so it goes to the media row only. The picker opens at the point the media already has: the server's smart focus for a new upload (read with the upload's details in the composer and Add to gallery). A photo edit saved from the dialog puts the picker at the new file's own point (the server keeps the photo's current point when the recipe frames the photo as the live render does, so a point set after an earlier edit survives an exposure-only re-edit, keeps the upload's point for an uncropped frame, and computes one again from the render when the crop, turn, flip or straighten changes: `getRenderFocus`, `isSameFrame`) and drops a point picked or saved on the frame it replaced, so Save never sends one measured on another frame. The composer editing a published post shows no picker for the photos already in it, since Update sends their alt text only, and points to Edit details in Gallery instead. A `media_attributes`-only edit changes the alt text of only the photos it describes: the others keep what the post already publishes, not their media row's description (the two can differ, as the composer stores the alt text on the attachment). That route's per-attachment `description` cap is `MAX_MEDIA_DESCRIPTION_LENGTH`, the same as `PUT /api/v1/media/:id`. If the details save but the post edit fails, the dialog keeps the failed alt text for a retry and still reports the details that saved; a retry is applied on top of the tile the first save produced (`GalleryEditDetailsDialog` keeps it). After a save the grid swaps in the edited tiles (`applySavedToItem`); a tile that leaves the list under the current Show filter (a grid with no `show` is the gallery list) is dropped only when the viewer closes (or at once from Select mode, which also forgets its pick), so the viewer keeps its place. All media reuses the server-rendered first page only until a filter is changed. Add to album takes hidden photos too; the selection survives Category and Show changes; the dialog shows per-album 'N of M already in'.
- **Add to gallery** (Gallery → All media): photos and videos kept in the gallery with no post, visible only to the owner. **Rule: nothing unposted is ever visible to anyone else, and nothing is ever federated.** The flow reuses the composer's upload-on-attach: `AddToGalleryDialog` (`lib/components/gallery/`) uploads each picked or dropped file through `uploadAttachment` (three at a time, the same `resizeImage`, poster and size-limit steps as the composer), reads its details with `getMedia` and asks for subject suggestions two at a time, and shows it in `MediaDetailsDialog` with `context="add"` (title "Add to gallery", the strip shows each file uploading or failed, an **Apply to all** row of Subject, Place and Gear chips copies one photo's choice to the rest, the footer says "Only you can see these until you post them"). Add is disabled while any file is still uploading, a failed file is left out, and **Add N to gallery** saves each photo's details through `PUT /api/v1/media/:id`, then calls `POST /api/v1/gallery/media` with `{ media_ids }` (at most `MAX_ADD_TO_GALLERY_MEDIA`, 40; `write` or `write:media`; idempotent: repeating it keeps the first `galleryAddedAt` and does not switch **Show in my gallery** back on for a photo the owner has hidden since). The route keeps only media that belong to the caller, are not in any post and have finished uploading (`getUnattachedMedia`), then `addMediaToGallery` sets `inGallery` and `galleryAddedAt` (both only the first time) in one transaction per chunk, and answers `{ media_ids }` with the ids it kept (404 when none). Cancel (after a confirmation when something was edited) deletes the uploads with `DELETE /api/v1/media/:id`, which already removes the album items and files and refuses media a post uses (422); that includes an upload put in an album from the dialog, since an upload with neither a post nor a gallery addition is shown nowhere, not even to its owner. Leaving the dialog any other way (the page navigates away and unmounts it) cleans up the same way, and a closing tab (`pagehide`, not a page kept for Back) sends the deletes with `keepalive`. From the moment Add starts saving the details until it fails, leaving deletes nothing (the dialog's `onAddPending`), so a delete never races the add. There is no scheduled sweep of abandoned uploads. Deleting an addition from Select mode or Edit details uses the same route behind an in-page confirmation (`ConfirmDeleteMediaDialog`); posted photos never offer Delete. Each uploaded photo has the dialog's Albums section (`MediaAlbumsControl`, `ownerId` from All media): a pending upload is addable, a toggle is saved on the spot, and the hint says albums apply when the photos are added. There is no Apply to all of albums. Add and the page-wide file drop are offered only when media storage is configured. **Files and privacy**: unposted files are stored and served like composer uploads, at unauthenticated, unguessable `/api/v1/files/<date>/<random>.<ext>` URLs that are only ever returned to the owner. "Only you can see these" therefore rests on the URL never being disclosed: a URL the owner copies, or one a browser extension reads, opens for anyone. Image EXIF (including GPS) is stripped when the file is stored, but video container metadata (for example a QuickTime location atom) is not re-encoded. A future change (signed URLs, or an owner-gated lookup of `galleryAddedAt` rows with no attachment) should be judged against that. The viewer's Details overlay for an unposted photo is answered to its owner by `GET /api/v1/gallery/media/:mediaId/details` with the same privacy-trimmed shape (anyone else gets the usual 404).
- **Post handoff**: **Post them** (the toast), **Post** (Select mode, enabled only when every selected photo is unposted and the count is at most the instance's `maxMediaAttachments`, otherwise "Up to N per post") and **Post…** (Edit details, which saves the details first and posts every unposted photo of the dialog, the one on screen first, up to the limit) all navigate to `/?media=<id>,<id>` in the picked order. `app/(timeline)/(home)/page.tsx` parses it with `parseComposerMediaParam` (decimal ids only, repeats dropped, capped at `MAX_STORED_MEDIA_ATTACHMENTS`) and `getComposerPrefillAttachments` (`lib/services/gallery/composerMedia.ts`) keeps only the signed-in actor's own media that no post uses and whose upload has finished, so a crafted link can never attach somebody else's file or a photo already posted; the alt text is the media row's description. `MainPageTimeline` hands them to the top `PostBox` as `initialMedia`, which attaches them once for a new post (not a reply, quote or edit), trimmed to the instance limit (the **Post them** toast is disabled with "Up to N per post" when more than that were added, so nothing is dropped silently), reads their details like any attachment and never deletes them if the composer is abandoned or the tile removed (`keptMediaIdsRef`): they are the owner's gallery photos. Posting attaches them through the normal create path, after which they are posted media like any other.
- **Viewer**: the lightbox (`MediasModal`) fetches `GET /api/v1/gallery/media/:mediaId/details` for the open media and renders it read-only through `MediaDetailsPanel`, in the viewer's **Details** overlay (subject with its taxonomy path, taken-at, camera and lens, exposure, place), which is hidden on every open and also holds the alt text, while the owner's albums button is in the top bar (between Details and Edit), and the photo keeps one viewport-based size cap whatever it carries. For a photo **Full size** comes last before Close, a link that opens the stored picture in a new tab (a remote attachment only when its address is http or https; never for a video or audio); below `md` Full size and Edit are icons, so an owner's five controls fit beside the counter down to 320px. The panel shows exactly what the privacy-trimmed endpoint returned and nothing when it answers 404. It adds "<category> · confirmed by <owner>" only where the modal is told the owner (`ownerName`, passed from the status page), which is always true of a saved subject because suggestions are never applied without the owner, and "#<ScientificName> on the fediverse" linking to `/tags/<tag>`. It has no "More in <owner>'s gallery" link: the profile's tabs are client state with no URL to deep link to. The tag is built by `toScientificHashtag` (`lib/utils/text/subjectHashtagRules.ts`), the same pure function the server uses when it appends the tag to a post, so the tag shown is always the tag posts get.

- Covered by the tests beside each module: `lib/database/domains/gallery/{gallery,galleryMedia,galleryQueries,galleryLookupCache,galleryMediaQueryPlan,galleryAlbums,galleryAlbumQueries,galleryAlbumSuggestions,galleryMediaFilters,galleryMediaFacets}.test.ts`, `lib/database/domains/media/{mediaDetails,mediaSortAt,savedSubjectSuggestions}.test.ts`, `lib/database/migrate/addMediaSortAt.test.ts`, `lib/database/kysely/visibility/galleryMediaEquivalence.test.ts`, `lib/services/gallery/{galleryQueries,galleryProjection,hiddenLocations,galleryGearUsage,galleryAlbumQueries,galleryAlbumVisitor,galleryAlbumRouteSupport,galleryAlbumUrls,galleryAlbumSuggestions,galleryAlbumSuggestions.windows,galleryAlbumSuggestionGroups,galleryAlbumSuggestionTitles,suggestionAccuracy,getGallerySuggestionAccuracy}.test.ts`, `lib/utils/getTrustedClientIp.test.ts`, `app/(timeline)/[actor]/albums/**/*.test.{ts,tsx}`, `lib/components/gallery/*.test.tsx`, `app/(timeline)/gallery/{albums,media,recent,suggestions}/**/*.test.{ts,tsx}`, `app/api/v1/media/[id]/albums/route.test.ts`, `app/api/v1/gallery/**/route.test.ts` (including `app/api/v1/gallery/albums/**` and `app/api/v1/gallery/media/facets/route.test.ts`) and `app/api/v1/accounts/[id]/gallery/**/route.test.ts`. `galleryAlbums.test.ts`, both `galleryAlbumQueries.test.ts` (the store's in `lib/database/domains/gallery/` and the service's) and `galleryAlbumVisitor.test.ts` (the full viewer by post-visibility by place matrix: owner, follower, stranger, blocked and logged out against public, unlisted, followers-only and direct posts, a deleted post and a photo outside the gallery, and each place rule; its fixture is `galleryAlbumMatrixFixtures.ts`, shared with the route and page tests) also run against PostgreSQL in CI (they pin the actor-lock caps and cover races, which SQLite's single writer cannot show), and so do the suggestions' store and service tests, both named `galleryAlbumSuggestions.test.ts` (they pin the day and trip grouping on both timestamp types).

<a id="review-stored-media"></a>

#### Stored image pipelines

- **Accepted image inputs are JPEG, PNG, WebP, GIF and AVIF**, including profile images and both synchronous and presigned media uploads. The actual decoded format must match the declared MIME type. HEIC/HEIF remain rejected: sharp 0.35's bundled libvips/libheif uses AOM for AVIF and has no HEVC decoder; HEIC would require a custom libvips with libde265 and an explicit policy change.
- **Every stored image's format comes from `resolveImageOutputFormat` in `lib/services/medias/imageOutputFormat.ts`, and every encode goes through `encodeImageOutput`/`encodeStoredImage` in the same module.** A still image without real transparency is stored as baseline JPEG (quality 90, 4:2:0; route maps pass 4:4:4 so thin lines stay crisp), one with an alpha channel that is not fully opaque is stored as PNG, and a multi-frame animation stays animated WebP. Animated GIF/WebP originals are encoded as animated WebP; previews, BlurHash and focus use the first frame. Both drivers and the presigned copy call the same helper, so the stored bytes, the `medias` row's mime type, the key extension and the S3 `ContentType` cannot disagree. An upload that is already a JPEG is re-encoded once at a lower quality if the default quality grows it. Keep `pages` in the original metadata so the photo editor cannot flatten an animated WebP. These are image attachments, not the video-container `gifv` playback path. Validate all-frame input pixels (width × frame height × pages, at most 100 million) before an animated decode, and keep sharp's `limitInputPixels` enabled. AVIF has a lower single-frame cap of 40 million pixels (`MAX_AVIF_INPUT_PIXELS`): libheif/libaom cannot shrink-on-load, so the whole frame is decoded before any resize. Byte limits and quotas apply as usual.
- **The browser only resizes JPEG/PNG.** GIF/WebP/AVIF pass through unchanged to preserve animation and avoid relying on browser AVIF decoding. The server applies the dimension cap and strips EXIF. Read WebP/AVIF EXIF before re-encoding; GIF has none.

- **Stored-image pipelines are built with `createStoredImagePipeline` (`lib/services/medias/storedImagePipeline.ts`), never an inline `{ fit: 'inside' }` chain (the helper sets `withoutEnlargement`).** sharp's `fit: 'inside'` **enlarges** by default, so a bare `MAX_WIDTH`/`MAX_HEIGHT` box is an upscale, not a cap — it inflates every stored image below the cap, silently, with no error and no test failure. A photo edit mask is the one exception: `createStoredMaskPipeline` (same module, same resize options) keeps the first channel inside 1024 px and does not apply EXIF orientation, because a mask is in the source's pixel space.
- **A stored image carries no EXIF — never add `keepExif()`/`keepMetadata()` to the encode.** The stored file is public, and an API or Mastodon-client upload's EXIF is its GPS position and device. Orientation is applied by the pipeline's `.rotate()` before the metadata is dropped.
- **A sharp call that decides whether input is usable is a pipeline output (`toBuffer`/`toFile`), never `stats()`, and it decodes through the encode's own input chain (`createStoredImagePipeline`) so it rejects exactly what the encode would.** sharp learns why libvips failed from one process-wide error buffer that every sharp call clears as it finishes, so with other sharp work in flight a failure can arrive with no message. The pipeline rejects anyway; `stats()` resolves with an empty `channels` instead, which is how a truncated PNG passed `readValidThumbnail`'s `stats()` gate under concurrent load and then failed in the encode as a 500 instead of a 422, while every serial test refused it.
- `original.*` and `thumbnail.*` on a `medias` row describe the **stored** files: type, bytes, width and height. On rows written while every image was stored as WebP, `original.mimeType` and `original.metaData` describe the **uploaded** file instead, so read the bytes when the answer must be exact. `thumbnail.*` feeds `meta.small`.
- **The two storage drivers must answer the same input identically.** `LocalFileStorage` and `S3FileStorage` are edited one at a time and drift silently, and that divergence reaches every client reading the status, not just the upload response: an attachment row snapshots `thumbnailUrl` (resolved off `meta.small`) and `getMastodonAttachment` serves it as `preview_url`. Only federation is blind to it — the AP `Document` has no thumbnail field. Shared policy belongs in a module both import (`medias/thumbnailInput` validates a supplied thumbnail; `medias/fileName` handles supplied names), and a change to one driver's `saveFile` needs the matching test in **both** `localFile.test.ts` and `S3StorageFile.saveFile.test.ts`.

<a id="agents-deleting-media-a-post-uses"></a>

### Deleting Media a Post Uses

- **The two media DELETE routes disagree on purpose, and neither is a bug.**
  `DELETE /api/v1/media/:id` is Mastodon-compatible and refuses media a posted
  status uses (`deleteMediaForAccount` answers `in-use` → 422).
  `DELETE /api/v1/accounts/media/:mediaId`, behind the Settings → Media & AI
  button, deliberately allows it, promising "Posts containing this media will
  show a placeholder image". Do not "reconcile" them by making the settings
  route 422 — that revokes a shipped capability. **The promise holds only for an
  attachment that already carries a BlurHash**: `lib/components/posts/media.tsx`
  gates the `<img>` at `opacity-0` until `onLoad` (which a 404 never fires) ONLY
  inside `if (blurhash)`; a falsy one falls through to a bare `<img>`, so a 404
  is a broken-image icon, and once the bytes are gone nothing can compute one.
  Do not dismiss a broken-image report as handled by design.
- **Fitness files follow the same split.** `DELETE /api/v1/accounts/fitness-files/:fitnessFileId`
  deletes a file a post uses, because Fitness → Files deletes a posted
  activity on purpose; its opt-in guard `?if_unposted=true` answers 422 instead
  (any value other than `true` or `false` is 400), and the composer and drafts
  always ask that way. See [Fitness file storage](fitness-file-storage.md).
- **Deleting a `medias` row therefore leaves `attachments.mediaId` pointing at a
  row that is gone, and clearing it would be a regression, not a cleanup.** A
  NULL `mediaId` is how a FEDERATED attachment is stored, and
  `isReplaceableMediaAttachment` (`lib/database/domains/status/edits.ts`) reads exactly
  that to decide an attachment is not the owner's to replace. Nulling it would
  turn a broken attachment the author can still remove by editing the post into
  one that never can be, and destroy the only record that it was backed by local
  media; `lib/database/domains/status/statusWrite.test.ts` → `clears only editable media while
preserving legacy and fitness attachments` pins the surviving-null behaviour.
  Deleting the attachment row instead removes the promised placeholder and
  silently rewrites a published status whose federated copies keep it.
- **Deleting a `medias` row also takes it out of every gallery album.** The
  `gallery_album_items` rows cascade on PostgreSQL, but an album's
  `coverMediaId` is a plain column with no foreign key, and SQLite may run
  without foreign keys, so `deleteMedia` and `deleteMediaForAccount` call
  `removeMediaFromGalleryAlbums` (`lib/database/domains/media/galleryAlbumCleanup.ts`)
  inside their own transaction, and the actor delete (`deleteActorData`) removes
  the actor's `gallery_album_items` and `gallery_albums` before their `medias`.
  **Lock order matters:** those two media paths take the owner's actor-row lock
  (`lockGalleryAlbumActor`) first, then clear the album rows, then delete the
  `medias` row, the same order every album write uses (`createGalleryAlbumWithinLimit`,
  `addGalleryAlbumItems`, `updateGalleryAlbum`, `removeGalleryAlbumItems`,
  `deleteGalleryAlbum`). Each of those album writes runs it as the first
  statement of its own `inTransaction` (`lib/database/domains/gallery/albums.ts`),
  never through the facade, which would take a second connection and lock
  outside it. Deleting the media row first and locking afterwards
  can deadlock against a concurrent remove, and skipping the lock lets a cover
  set a moment earlier outlive its photo. `galleryAlbums.test.ts` pins the
  media and actor-delete cleanup on both backends (the actor delete with
  SQLite's foreign keys switched off) and the races on PostgreSQL;
  `mediaWrites.test.ts` pins the statement order of both media deletes (the
  actor lock, the media row lock, the album rows, then the `medias` row) and
  that each album write takes the lock first, and runs every statement, inside
  its own transaction.

- **Deleting a media deletes the files its photo edits keep.** The uploaded
  original and every superseded render live in `media_edit_files`.
  `deleteMediaForAccount` (`DELETE /api/v1/media/:id`) and `deleteMediaWithFiles`
  (`DELETE /api/v1/accounts/media/:mediaId` and the route map replacement in
  `lib/services/fitness-files/mapAttachments.ts`) remove those rows (the
  foreign key cascades them on PostgreSQL only) and their bytes from the
  account's usage, and return every path the row kept (live file, presigned
  `clientPath`, thumbnail, edit files) for the caller to delete after the
  commit. Both lock the `medias` row (`FOR UPDATE` on PostgreSQL) after the
  owner's album lock and before they read those paths and bytes: a photo edit
  locks the same row, so a save committing at the same moment is either wholly
  in what the delete removes or finds the row gone, and no file is orphaned or
  left counted. Do not read the paths before the delete's transaction, since a
  save in between moves `original` and adds
  rows. `deleteMedia` returns only a boolean and is left to the presigned-upload
  cleanup, whose pending media cannot have been edited; the actor delete
  collects the edit paths itself. A post still showing a superseded render then
  shows the placeholder like any other deleted media. The edit files and a
  photo's mask PNGs (`mask:<id>` slots, which a save replaces or removes and a
  revert removes) are metered in the account's `mediaUsage` until a revert, a
  prune or a delete frees them, and any new code that lists, archives, cleans
  up or deletes a media's files must read `getMediaEditFilePaths` too, or it
  orphans or loses them. The hourly `media-bytes` bucket only ever grows;
  pruning frees usage, not bucket bytes.

<a id="agents-security-configuration-tips"></a>

### Security & Configuration Tips

- Store secrets and instance settings in environment variables; avoid committing secrets.
- Review `docs/setup.md` and the database setup guides before changing auth, host, or database settings.
- The full environment-variable catalog lives in `.env.example` (annotated) and `docs/environment-variables.md` — consult both before adding a new `ACTIVITIES_*` variable in `lib/config/`.
- **The photo editor's subject model is downloaded by the browser from Hugging Face by default.** That puts `https://huggingface.co`, `https://*.hf.co` and `'wasm-unsafe-eval'` into every page's CSP and has each owner's browser fetch about 14 MB from Hugging Face once. To keep browsers on your own infrastructure, copy `onnx/vision_encoder_quantized.onnx` and `onnx/prompt_encoder_mask_decoder_quantized.onnx` from revision `5850ab45f587c112167512ffef949107115e26a0` of `Xenova/slimsam-77-uniform` to an https server that sends CORS headers, and set `ACTIVITIES_PHOTO_MASK_MODEL_BASE_URL` to the directory above `onnx/` (with a trailing `/`); the CSP then allows that origin only. The browser checks each file's size and SHA-256 against the constants in `lib/config/photoEditor.ts`, so a modified or different file is refused. To drop the CSP additions and the download entirely, set it to `off`: Select subject disappears and the brush still works. An invalid value logs a warning and counts as `off`.

<a id="review-uploaded-file-names"></a>

#### Uploaded file names are untrusted input

- **In the upload storage drivers (`lib/services/medias/`, `lib/services/fitness-files/`), never join, `extname`, or persist a supplied file name directly — put it through `@/lib/services/medias/fileName` first.** `File.name` and the presigned flows' `fileName` field are plain client-controlled strings: only a browser multipart upload is guaranteed to send a bare basename. Every non-browser Mastodon client (`POST /api/v1/media`, `POST /api/v2/media`, `POST /api/v1/medias/presigned`) puts whatever it likes there, and so do the fitness uploads (`POST /api/v1/fitness-files`, `POST /api/v1/fitness/import`, `POST /api/v1/fitness/strava/archive`, `POST /api/v1/fitness/strava/archive/presigned`). The module lives under `medias/` and is shared, the same way `medias/quota` already is. Apply the same treatment to any new code that accepts an uploaded name.
- `sanitizeStoredFileName` reduces a name to one inert path segment (cuts at the last `/` **or** `\`, drops control, C1, bidi and invisible-spacing characters, rejects `.`/`..`, caps it at 200 bytes so it fits both `varchar(255)` and a filesystem name). Use it for anything persisted or handed to another system — the stored name is federated and becomes the attachment's `name`/alt text on other instances, so bidi overrides there are a display-spoofing vector, and both `medias.originalFileName` and `fitness_files.fileName` are rendered back to users. The cap is not only cosmetic: those columns are `varchar(255)`, so an unbounded name is an insert failure on PostgreSQL. It deliberately keeps U+200C/U+200D, which Persian and Indic spelling and emoji sequences need.
- `createMediaTempFilePath` is the only sanctioned way to build a temp path from a supplied name. `path.join` resolves `..`, so `join(tmpdir(), randomHex + file.name)` escaped `tmpdir()` given three or more `..` (the first is absorbed by the prefix's own segment). With fewer, the name instead cancels the prefix out and lands on a **predictable** `<tmpdir>/<name>`, so one upload can overwrite another's temp file. The helper adds the separator and asserts the result's parent is still `tmpdir()`.
- **A video's preview frame is extracted through `extractVideoPreviewFrame` (`lib/services/medias/videoPreview.ts`), which both storage drivers share, and on the synchronous `saveFile` path it runs _before_ the video is stored — never after.** `extractVideoImage` rejects whenever ffmpeg finds no decodable frame, and a stored file with no `medias` row is unreachable by everything except `scripts/maintenance/cleanupMediaStorage.ts`, so extracting from the already-stored file orphaned it on every failure. The step lives in one module precisely because the two drivers are edited one at a time. The presigned completion path extracts from the object it has downloaded, generates and persists a thumbnail image if possible, and catches the failure because the media row and object are already committed (see **Video preview frames and automated alt text**).
- **The temp copy that ffmpeg decodes carries no part of the supplied name.** ffmpeg picks its demuxer from the path as well as from the bytes, and the `image2`/`mjpeg` demuxers beat content probing for an image extension paired with a `%0Nd` number pattern or a `*` glob — so a perfectly good H.264 mp4 uploaded as `IMG_%04d.jpg` sent ffmpeg hunting for a numbered image sequence and answered 500 for a file the instance can store. The path still comes from `createMediaTempFilePath`, so it keeps the random prefix and the `tmpdir()` assertion, but the name handed to it is the server-derived `video<ext>` from `getStoredMediaExtension` — which makes that helper's sanitizer a second line of defence here rather than the only one. Validate the container **first**, too: `MediaValidationError` is the caller's 422, and deciding it from the probe alone is what keeps an audio-only mp4 — a voice memo the browser labels `video/mp4` — from spawning ffmpeg and coming back as a logged 500 the client will retry.
- `getStoredMediaExtension(contentType, fileName)` derives a generated path's extension from the **validated content type**, not the name. `extname('clip.mp4/../../evil.html')` is `.html`, which on the local driver became the stored filename and made `/api/v1/files/…` serve an mp4/HTML polyglot as `text/html` on the instance origin; a 300-character extension produces a local filename no filesystem accepts. It falls back to the name's extension only for content types outside the map — which the upload routes already reject — and then only for an allowlisted media extension. The `.mov` check is case-insensitive, so `MOVIE.MOV` stores as `.mov`.
- **Every entry of `ACCEPTED_FILE_TYPES` must have a mapping in `EXTENSION_BY_CONTENT_TYPE`.** A type without one falls through to the supplied name, which is the hole this module closes; `fileName.test.ts` asserts the map covers the list.
- In `lib/services/fitness-files/`, only the stored name is sanitized. `getFitnessFileType` keeps reading the **raw** name: the 200-byte cap can truncate a long name past its extension, and that function throws when neither the name nor the MIME type identifies a type. Its return is one of four literals and is the only part of a supplied name that reaches a storage path.
- Covered by `lib/services/medias/fileName.test.ts` plus entry-point regression tests in `localFile.test.ts` of both `medias/` and `fitness-files/`, `S3StorageFile.saveFile.test.ts` / `S3StorageFile.presigned.test.ts` in `medias/`, and `S3StorageFile.test.ts` in `fitness-files/`.

#### Stored bytes served from our own origin

- **`GET /api/v1/files/...` never trusts a stored object's content type.** It is unauthenticated and serves from the app origin, whose CSP allows inline script, and an object-storage object's type is whatever its PUT declared. `getServedMediaHeaders` (`lib/services/medias/servedMediaHeaders.ts`) serves only an allow-listed media type inline; anything else (`text/html`, `image/svg+xml`, an empty type) goes out as an `application/octet-stream` attachment. Every response, the removed-media placeholder included, carries `nosniff` and the sandboxed `MEDIA_FILE_CONTENT_SECURITY_POLICY`.
- **That CSP is set in `proxy.ts`, not only in the route.** Next keeps a header the middleware response already carries over the route's own, so the route cannot tighten the app policy by itself; the proxy matches the decoded, slash-collapsed path.
- **The presigned media PUT signs `Content-Type`** (`signableHeaders`), which the presigner otherwise leaves unsigned, and returns it in `headers` so the client sends exactly that value. A PUT that is never completed still leaves its object in the bucket, so verifying the type at completion alone was not enough. The URL also outlives the upload it was made for: `watchPresignedUpload` (`lib/services/storage/unusedUploads.ts`) queues a job for an hour after it expires that deletes the object unless the media or fitness file still has it, and looks once more a day later, so a file sent again after its upload was deleted does not stay in the bucket. The in-process queue has no delayed jobs, so nothing does this there. The Strava archive and account-archive presigned PUTs sign it the same way, both fixed to `application/zip` (`PRESIGNED_UPLOAD_SIGNED_HEADERS` in `lib/services/storage/presignedUpload.ts`), so their clients must send exactly that type. The storage S3 client computes request checksums only when an operation requires one (`requestChecksumCalculation: 'WHEN_REQUIRED'` in `lib/services/storage/s3Client.ts`): the SDK default signs the empty body's CRC32 into a presigned URL, and S3 then rejects the real upload.
- **The object-storage driver reads and redirects only under `medias/`** (`isObjectStorageMediaKey`, `lib/services/medias/reservedPaths.ts`), checked on both the raw key and its canonical form, so the route is not a proxy for anything else an operator keeps in the bucket.
- **Both drivers stream the object** (`type: 'stream'`) instead of buffering it, so a request cannot pin a whole object in memory.
- Covered by `app/api/v1/files/[...pathname]/route.test.ts`, `test/proxy.test.ts`, `lib/services/medias/reservedPaths.test.ts` (the `medias/` prefix check), `S3StorageFile.presigned.test.ts` (the signed `Content-Type`), `lib/jobs/deleteUnusedUploadJob.test.ts`, `lib/services/fitness-files/S3StorageFile.test.ts` and `lib/services/accountArchive/objectStore.test.ts` (the signed archive `Content-Type`), and `S3StorageFile.saveFile.test.ts` (the streamed `getFile`) / `localFile.test.ts` in `lib/services/medias/`.

#### What the gallery lookups disclose to third parties

- **Reverse geocoding sends a location to a third party.** `ResolveMediaPlaceJob` sends only the 0.05 degree snapped cell centre (about 5 km, the grid the public `area` precision uses) to Nominatim, never the stored point, and does it for every GPS upload, including those whose precision is `hidden` (so the place can be prefilled for the owner). Public Nominatim (OSMF) is the default; an admin can turn it off under Admin → Network → Lookups (Look up place names) or point `ACTIVITIES_GALLERY_NOMINATIM_ENDPOINT` at their own. The request carries a `User-Agent` and, when `ACTIVITIES_GALLERY_NOMINATIM_EMAIL` is set, an `email` parameter, as Nominatim's usage policy asks.
- **Species lookups send a subject name to GBIF**, nothing about the photo's owner or its point. The one exception is the suggestions' country check, which sends a candidate's GBIF key and the photo's two-letter country code (`occurrence/search`), never the point or a place name. The vision request for suggestions sends the image to the endpoint configured for alt text (`ACTIVITIES_ALT_TEXT_*`), exactly like generated alt text, plus the photo's country and the month it was taken (never coordinates or a place name), and the API key is never forwarded to GBIF or Nominatim.
- **`gallery_lookup_cache` is a coarse location trace.** It has no actor column, but each `geocode` key is a 5 km cell, so the table records where the instance's photos were taken, and each `gbif-occurrence` key ends in `<taxonKey>|<country code>`, so it also records which species were looked up as suggestion candidates for which country (threatened ones included). Prune it with `backfillGalleryLookups.ts --prune-cache` and treat it like the other media tables when backing up or exporting.
- **Threatened-species hiding fails closed**, so with lookups off or unreachable the price is that every species photo's place stays hidden from others while `hideThreatenedPlaces` is on. Choosing "unknown means shown" instead would publish the places of the very animals the switch exists to protect, and is not offered.
- Covered by `lib/services/gallery/{publicMediaDetails,galleryProjection,galleryQueries}.test.ts` (the threat-status matrix) and `lib/services/gallery/lookups/*.test.ts`.

#### Video preview frames and automated alt text

- **A video's preview frame comes from ffmpeg's `thumbnail` filter, which picks a representative frame instead of frame 0.** `extractVideoImage` (`lib/services/medias/extractVideoImage.ts`) runs `ffmpeg -threads 2 -max_pixels <8192²> -i <file> -map 0:v:0 -vf <VIDEO_PREVIEW_FILTER> -frames:v 1 -update 1`, where the filter first scales into a 1280px box and then runs `thumbnail=n=50`. Taking the first decodable frame yields a black or blank poster, and that same frame is what the alt-text model is asked to describe. **The scale must stay before `thumbnail`, and the batch small**: `thumbnail` holds its whole batch uncompressed, and at its default 100 frames at input resolution a short 4K clip peaked at ~1.6 GB resident (~245 MB scaled). Uploaded videos are also refused when **any** video stream is above `MAX_VIDEO_DIMENSION` per side by `getAcceptedVideoDimensions` (`lib/services/medias/videoProbe.ts`), the one acceptance rule both drivers and the presigned completion share. Checking only the first stream is not enough: without `-map` ffmpeg's automatic selection decodes the largest or default-disposition track, so a 64x64 first track could vouch for a 12000x12000 second one (measured at 1.37 GB resident for five frames). `extractVideoImage` therefore also pins decoding to `-map 0:v:0`, the stream the probe reports, and passes `-max_pixels` (8192², before `-i` so it configures the input decoders, including the ones ffmpeg's own stream probe opens) so a resolution change after the probed header — a mid-stream H.264 SPS — cannot grow the decoder past the cap either. The upload's `ffprobe` runs before this check and is not pixel-capped: its stream-info pass decodes about a frame per stream (~180 MB resident for an 8000x8000 track), not a 50-frame batch. Two limits are worth knowing rather than assuming: `thumbnail` scores only its first batch (50 frames, so a second or two depending on frame rate), so a longer black or blank opening still yields a blank frame; and `-update 1` is not strictly required for a single image2 output (ffmpeg warns and still writes the file) but is kept to make the single-file intent explicit. Every extraction goes through `extractVideoPreviewFrame` (`lib/services/medias/videoPreview.ts`), which writes a server-named temp copy first; see **Uploaded file names are untrusted input** above for why the name takes nothing from the upload.
- **Automated alt text is best-effort decoration and must never fail an upload.** `generateAltText` (`lib/services/altText/openai.ts`, a thin wrapper over the shared `requestVisionCompletion` that subject suggestions also use, so both obey the same timeout, body cap and `safeRemoteFetch` rules) sends the media bytes as a base64 data URL to the OpenAI-compatible vision chat-completions endpoint configured by `ACTIVITIES_ALT_TEXT_*`. Every readable input is re-encoded to WebP (orientation applied, inside 1536 px) and declared `image/webp`, because the vision endpoint does not take AVIF or GIF; only bytes sharp cannot read fall back to the original buffer and its declared type. For a video it is handed the preview frame. It only runs when the client supplied no description, and its entire body is wrapped in try/catch so it returns null and logs a warn on any provider or network failure. Callers therefore do not need a `catch` around it — the surrounding try/catch on the sync path (`handleSyncMediaUpload`) exists to guard the buffer read, frame extraction and `updateMedia` write, not the generation itself. Similarly, `generateRouteAltText` describes fitness activity route maps using route-specific prompts without meta-preambles when enabled in the actor's Fitness Settings (`generateRouteDescription`, off by default), returning null on failure so background activity processing and map regeneration are never blocked.
- **Both upload paths call it, and the object-storage presigned path only within its byte cap.** The synchronous handler (`lib/services/medias/handleSyncMediaUpload.ts`) reads the **stored** image back for an image (the resized encoding, so the raw upload is not decoded again) and declares the type `readStoredImage` reports for those bytes — a stored JPEG, PNG or animated WebP, never a guess from the upload — and extracts the frame from the uploaded buffer for a video before calling the model, and the presigned handler (`lib/services/medias/S3StorageFile.ts`'s `completePresignedUpload`) does the same after downloading the stored object, bounded by `PRESIGNED_ANALYSIS_MAX_BYTES`. When a preview frame is extracted, `completePresignedUpload` uploads it as a thumbnail and attaches it to the media record. Presigned verification (`markMediaUploadVerified`) has already committed by then, so an extraction or vision failure is logged and the upload still completes. **That leniency covers decoration only, never the type check.** Before the row is marked verified, `completePresignedUpload` streams the object to a server-named temp file (whatever its size, holding none of it in memory) and `probePresignedMedia` (`lib/services/medias/presignedProbe.ts`) confirms the bytes are the declared type — sharp must read an image as that exact format, a video must pass `getAcceptedVideoDimensions`, `audio/mp4` must carry an audio stream. Any failure is a `PresignedUploadValidationError`: the object and row are deleted and the route answers 422. A video's probed width and height replace the client's declared ones; an image's come from its stored copy. A storage read failure is NOT a validation failure and leaves both in place for a retry. The prompt instructs the model to describe the scene directly, without meta-preambles such as "This video shows" or "Screenshot of".
- **A stored file with no `medias` row is unreachable**, so whatever fails after a write must reclaim it — only `scripts/maintenance/cleanupMediaStorage.ts` can find it otherwise. Equally, do not report a storage failure as a `MediaValidationError`: that is a 422 the client will not retry, and `handleSyncMediaUpload` deliberately logs nothing for it. Validate input first, then let a genuine fault stay a logged 500.
- Covered by `lib/services/medias/extractVideoImage.test.ts`, `lib/services/medias/videoPreview.test.ts`, `lib/services/altText/openai.test.ts`, `app/api/v2/media/route.test.ts`, `lib/jobs/processFitnessFileJob.routeMap.test.ts`, `lib/jobs/regenerateFitnessMapsJob.test.ts` and `lib/services/medias/S3StorageFile.{saveFile,completion,analysis}.test.ts`.

#### A federated blurhash is untrusted input

- **A blurhash is the one media field a remote actor supplies directly, and `normalizeBlurhash` (`lib/services/medias/imageAnalysis.ts`) is what decides its stored form.** It returns the string to persist or null, never a boolean, because the check normalises before deciding: a whitespace-padded hash on a federated note would otherwise be approved on the trimmed copy and stored in a form `decode` throws on (`length is 29 but it should be 28`). Both halves of the check are load-bearing and neither subsumes the other — `BLURHASH_REGEX` covers the base83 alphabet, which `isBlurhashValid` never looks at, and `isBlurhashValid` covers the structure the regex cannot see, that the length must be `4 + 2 * componentX * componentY` for the size flag in the value's own first character, which is why `'aaaaaa'` is well-formed base83 of a legal length and still throws. `createNoteJob` is the only path that stores a peer-supplied hash; every other writer, `medias.blurhash` included, gets one from `computeBlurhash`, i.e. from `encode`, so it is canonical by construction. Reject any new caller that tests the value and then stores its own argument.

#### A stored media URL is only ours if the host says so

- **Recover a stored media path from a URL with `getMediaPathFromFileUrl` (`lib/services/medias/mediaFileUrl.ts`) — never by checking the `/api/v1/files/` prefix on its own.** That route is this project's own, so **every other activities.next instance serves its attachment URLs under exactly that path**. A path-only check therefore reads a remote instance's URL as one of our storage paths: the lookup misses in storage, and at a caller that treats "not local" as "fetch it over HTTP instead" the download branch is skipped entirely, so the archive or backfill references a file it never obtained. `scripts/backup/actorArchive.ts` (attachment URLs plus the actor's `iconUrl`/`headerImageUrl`) uses this shared, host-aware parser. `isOwnInstanceHost` strips both default ports, so `https://<our-host>:80/api/v1/files/…` is accepted — the same hostname either way, and pinned by a test. It is the inverse of `getMediaFileUrl` and lives beside it.
- **The host question is `isOwnInstanceHost` (`lib/utils/host.ts`), not `isHostTrustedByRules`.** It must include `ACTIVITIES_TRUSTED_HOSTS` and the active Admin › Served domains rows (pass it `getServedHostConfig()`, never a bare `getConfig()`): a multi-domain instance builds a media URL from the OWNING actor's domain (`getAttachmentMediaMetadata` is handed `currentActor.domain`), which is not necessarily the configured primary host. And it must not be `isHostTrustedByRules` alone — that answers the narrower "may an inbound `X-Forwarded-Host` be believed", for which `normalizeHost` deliberately rejects loopback names, so on a `localhost:3000` development instance it says no to the instance's own host. `isOwnInstanceHost` compares canonical authorities first (covering that case and every exact `host:port` match), then defers to the rules matcher for wildcard entries.
- **A recovered path that walks upwards, that is absolute, or that carries a NUL byte is refused too (`isTraversingStoragePath`) — and the check has to run AFTER decoding.** `new URL()` resolves dot segments, and decodes the dots themselves to find them, but only where the separators are literal slashes: `https://<our-host>/api/v1/files/..%2f..%2fsecrets/env` therefore reaches the decoder still spelled `..%2f` and comes back as `../../secrets/env`. The host-relative branch parses no URL at all, so there a plain `/api/v1/files/../../secrets/env` is never normalised either. Only a segment that RESOLVES to `..` is refused, so `ab/..cd.webp` stays an ordinary stored file name. **Windows is covered deliberately** — the archive and maintenance scripts run wherever the operator runs them — so `\` is a separator, `C:` is absolute, and a segment of bare dots and spaces carrying two or more dots is refused, because Windows normalises trailing dots away and Node's own `path.win32` does not model that. Refusing the whole shape is deliberately wider than the exact spellings Win32 collapses; nothing this instance stores is named out of dots, so over-refusing costs nothing and does not depend on getting the platform's rules exactly right. That is TRAVERSAL coverage, not a claim that every Win32 quirk is handled — a reserved device name like `CON` still resolves to a device, as it already does for `LocalFileStorage.getFile`. The rule is single-sourced; do not fork it. The check reads the DECODED path, so the one shape that escapes it is a path whose escapes cannot be decoded at all — `decodeURIComponent` throws on the first bad escape anywhere in its input, so `..%2f..%2fetc%2fpasswd%zz` comes back still-encoded and reads as one segment. That is inert only because no consumer decodes again (`path.join` and an S3 key both treat `%2f` literally); a consumer that does decode needs its own check.
- **`copyProfileImage` resolves and confirms containment for itself as well**, through the shared `resolveStorageFilePath` (`lib/services/medias/storagePath.ts`), rather than trusting the parser — the same reason `createMediaTempFilePath` asserts its own result is still under `tmpdir()`. It is the step that turns a stored path into a file read off the operator's machine, and its signature says nothing about where that path came from. Resolving rather than joining is what lets an absolute path be seen as outside instead of silently reinterpreted; `LocalFileStorage.getFile` already makes the identical check against its storage root, while `S3FileStorage.getFile` only refuses a key outside the `medias/` prefix (`isObjectStorageMediaKey`) — inside it, an S3 key that traverses is merely inert, not refused, and with a CDN `hostname` configured it is string-concatenated into a redirect URL — which is why the decision belongs in the parser rather than being left to "the driver will reject it".
- **A wildcard `ACTIVITIES_TRUSTED_HOSTS` entry must never be compared as a literal authority, and the check belongs AFTER parsing.** `new URL()` accepts `*` in a host, so `isOwnInstanceHost`'s exact-authority pass matched a URL whose authority was spelled exactly `*.cdn.example` and handed back its path as one of our own. **Both passes need their own guard, for different reasons.** The exact pass reads RAW rules, so it skips any rule containing `*`. The rules pass normalises first, and normalisation must not leave a `*` behind as a literal hostname: `*example.com` (a plausible typo of the documented `*.example.com` form), `cdn.*` and `foo.*.example.com` are all hostnames carrying a `*`, which `hostMatchesRule` would compare literally, and `new URL()` percent-decodes `%2a` in an authority, so a caller could spell one exactly and be believed. `normalizeHost` refuses any parsed hostname still containing `*`, and reads the `*.` marker off the AUTHORITY so a scheme-prefixed rule still expands. It is dropped **silently by `normalizeHost` itself** — `normalizeHostRules` flat-maps the null away, and it is a per-request path behind a cache, so it is the wrong place to log from; `buildTrustedOrigins` is the one consumer that warns.
- **An authority asked about is one host, never a list.** `normalizeHost` keeps only the first entry of a comma-separated value, because a forwarded-host header (`X-Forwarded-Host: a, b`) can carry several; `selectHeaderHost`, `isHostTrustedByRules` and the proxy rely on that. Only that header is a list. The proxy answers `400` to a request whose `Host` holds a comma, because Next.js copies `Host` into a missing `X-Forwarded-Host` and reads its first entry in its own Server Action origin check. That covers only the routes the proxy matcher runs on: a multipart `POST` to an unknown `/api/*` path skips the proxy and still reaches a page, so Next's own check reads the copied value there (session cookies are host-only and `SameSite=Lax`, so no admin session travels with such a request). Behind that, `getHostHeaderValue` (`lib/utils/host.ts`) refuses a `Host` or `X-Activity-Next-Host` value that holds a comma, and an `X-Forwarded-Host` identical to such a `Host`, so each is skipped like any malformed host instead of having its first entry read; and an `ACTIVITIES_TRUSTED_HOSTS` entry holding a comma stops the config from loading (the proxy, which only reads the list, drops it). The split runs on the RAW value, so `normalizeHost` also refuses a host whose PARSED hostname still carries a `,` — `%2c`, or a fullwidth comma IDNA maps to `,`, only becomes one there — otherwise `X-Forwarded-Host: a.edge.ours%2cx.evil.example` is selected as `a.edge.ours,x.evil.example`, because the second `normalizeHost` inside `isHostTrustedByRules` reads its first entry. A URL parser keeps a literal `,` in a hostname, though, so `createHostRulesMatcher` (behind `isOwnInstanceHost`, `isHostServedByRules` and `createServedDomainMatcher`, which federation policy's `isLocal` uses) refuses any authority containing `,` before normalising it. The CSRF guard (`sameOriginProof`), which checks an `Origin`/`Referer` host through `isHostTrustedByRules`, refuses one too. Otherwise `https://our.host,x.evil.example/...` would be read as `our.host` and treated as ours.
- **A misplaced wildcard has to be refused at every consumer, because each interprets it differently** (a well-formed wildcard entry is trusted for forwarded hosts and sign-in only: `getServedDomainRules` leaves every wildcard out of the served domains, so it never makes a domain this server's own for federation or approves creating actors on it), and **each must read the PARSED hostname — the parser is what MAKES the `*`** (it percent-decodes the authority, applies IDNA mapping and strips tab/CR/LF, so `%2aexample.com`, `user@%2aevil.com` and a fullwidth `＊example.com` all arrive already spelled with one). Four consumers apply it: `normalizeHost` and `getServedAuthority` (`lib/utils/host.ts`; the latter is behind `createServedDomainMatcher` — what `isLocalDomain` / `getLocalDomainMatcher` use for "is this domain ours?" over the host and the concrete trusted hosts — the federation policy's local exemption, and `normalizeServedDomainChoice`, which picks an actor's domain), `buildTrustedOrigins` (`lib/services/auth/trustedOrigins.ts`) and `toHostname` (`lib/services/auth/servedDomains.ts`). `buildTrustedOrigins` matters most: better-auth routes any pattern containing `*` through `wildcardMatch`, so `*example.com` GLOBBED `evilexample.com`, gating both the Origin check on state-changing auth requests and `callbackURL`/`redirectTo` — an open redirect carrying auth callbacks. It must also **require a web scheme**, because it checks `hostname` but pushes `origin`, and `blob:` derives its origin from the inner URL in its PATH while reporting an empty host — the one scheme where the two disagree. **`getAllowedOrigins` in `app/api/v1/fitness/apple-maps-token/route.ts` is a fifth consumer that does NOT filter**, minting the MapKit JWT's `origin` claim straight from `host` + `trustedHosts`; whether Apple treats `*` as a glob there is unverified, so filtering could equally close a hole or break a multi-domain deployment. Establish that before sweeping it. `getCanonicalAuthority` is exported for a different question entirely: it is the shape `getMediaFileUrl` consumes, so a fallback authority is normalised the way the comparison normalises one, instead of by another copy of the same regex chain. Not `getConfiguredHost`, which falls back to the RAW value whenever `normalizeHost` refuses it — every loopback and every malformed one — and must never decide trust.
- **A profile image URL a client submits is validated on write with `parseProfileImageUrl` (`lib/services/accounts/profileImageUrl.ts`), which accepts ONLY a URL SHAPED like one this instance serves its own media from — our own host, under `/api/v1/files/`, no traversal.** It checks the host and path, not the `medias` table: a well-formed URL naming a file that was never uploaded still validates, which is fine, because what this closes is the URL pointing somewhere we do not control. an avatar URL on an arbitrary host is a tracking pixel for every viewer of the profile, and the actor's icon is republished as `icon.url` to every instance that fetches the actor. **`z.url()` is NOT this check and does not stand in for it**: in Zod 4 it accepts `javascript:`, `data:` and `file:` URLs, so shape validation alone leaves exactly the schemes worth refusing. **The protocol allowlist needs a test case that ALSO passes the host and path checks** — `ftp://<our-host>/api/v1/files/abc.jpg` — because every scheme case that fails those anyway leaves the allowlist unpinned: delete it and they all still pass. `new URL` gives `ftp:`/`ws:` a real authority where `javascript:`/`data:` have none, so one of those carrying our own host and a media-shaped path sails through `getMediaPathFromFileUrl` unopposed. The allowlist must run BEFORE the host check for the same reason `getProductUrlHostname` needs one — `new URL` parses an authority for non-special schemes too, so `javascript://<our-host>/%0aalert(1)` presents a perfectly good hostname. A host-relative `/api/v1/files/...` is refused as well, even though `getMediaPathFromFileUrl` resolves one: the value is federated as `icon.url`, where a relative reference names the READER's origin. `POST /api/v1/accounts/image` (the account avatar) shares the one helper. The rule is **input-time only** — a remote actor's `iconUrl` is written from its actor document by `getPersistableProfile` and is legitimately remote, so there is no render-time host gate and existing rows are not re-validated.
- **An empty submitted value CLEARS the image, and the settings field is read-only for that reason.** `ImageUploadField` submits both fields on every save, so an empty one has to mean something; `updateActor` already reads `null` as an explicit clear. Its text box is `readOnly` because the only values the routes accept are the ones its own upload button produces — a typeable box would offer a remote URL the server refuses — so clearing is an explicit Remove button. Do not reintroduce the `placeholder` prop suggesting `https://example.com/avatar.jpg`.
- **A submitted value that MATCHES the one already stored is "no change" and is not re-validated, and that is load-bearing.** `ImageUploadField` (used by the account image form) seeds its hidden input from the stored URL and resubmits it untouched; the profile images are saved with `PATCH /api/v1/accounts/profile`, which applies the same echo rule (the native POST route still accepts them but General no longer sends them, and an absent image key leaves the stored image alone). Without the `currentValue` argument to `parseProfileImageUrl`, an actor carrying a legacy URL would 422 the WHOLE form while editing only their display name, losing that edit to a bare `apiErrorResponse` JSON body (no `Location`, so a native form post renders it in place of the page) and leaving no way to save anything until the image is removed first. It gives nothing away: a NEW value still has to pass and clearing still works, so a stale value stays removable rather than sticky. **An EXACT echo is decided first, then an empty submission, then a trimmed match** — three branches because a legacy value that is nothing but whitespace makes all three collide — nothing on the read path trims, so a legacy value can carry copy-paste whitespace, and one that is nothing BUT whitespace is truthy while trimming to `''`, which collides with the empty submission Remove sends. A field the user never touched echoes the stored value BYTE FOR BYTE while Remove submits `''` exactly, so comparing raw first keeps an untouched save from writing `null` over that row; testing the empty submission next keeps the trimmed match from swallowing Remove and leaving the one control that can clear such a row a silent no-op, since the field is read-only and nothing else writes it. The three tests are ordered, not interchangeable: a legacy stored value can be nothing but whitespace — truthy, yet trimming to the same `''` an empty submission does — so each of the three guards a case the other two collide on. They live in `classifySubmission`, which answers `unchanged`/`clear`/`candidate` and carries that reasoning; do not collapse or reorder them. `POST /api/v1/accounts/image` must then SKIP its write on "no change" — `updateAccountImage` always writes, so `iconUrl.value ?? null` would clear the image the form was resubmitting unchanged.
- **`ImageUploadField`'s Remove button hands focus to Upload, and its read-only field names the `dark:` variant explicitly.** Remove is rendered only while a value is set, so activating it unmounts the button that was just pressed — and a focused element removed from the document drops focus to `<body>`, sending the next Tab back to the top of the page (WCAG 2.4.3). This is the same mechanism **Post media layout** documents for the media strip's arrows, but their fix (keep boundary controls mounted with guarded `aria-disabled` and hand focus to the opposite arrow) does NOT transfer: Remove is the only way to clear the image. React batches the state update, so the call would work after it too; it sits first so the handoff does not depend on that. Separately, the field's muted surface must be spelled `bg-muted dark:bg-muted` — `Input`'s own base carries `dark:bg-input-surface/30`, and this project compiles the dark variant as `&:is(.dark *)`, where `:is()` takes its most specific argument's specificity, so a bare `bg-muted` LOSES the cascade and the field stays indistinguishable from an editable one in dark mode. Naming the same variant lets `twMerge` drop the base instead. Nothing catches this automatically: a jsdom `toHaveClass('bg-muted')` passes against the broken form, which is why the test asserts `dark:bg-input-surface/30` is ABSENT from the rendered class list. The field stays `readOnly` rather than `disabled` because the preview beside it is a background-image `div` assistive tech cannot see, making this field the only announced representation of which image is set.
- **The settings endpoint owns the settings form's fields and nothing else.** `ProfileRequest` also declared `publicKey`, `followersUrl`, `inboxUrl` and `sharedInboxUrl` as free strings that `updateActor` persists, letting any signed-in user rewrite the public key and inbox endpoints their own actor publishes. No form ever sent them. Zod strips unknown keys, so they are simply absent from the schema now; don't add a field back without a form that sends it.
- **`getAttachmentMediaPath` (`lib/utils/getAttachmentMediaPath.ts`) is a different question and not a substitute.** It always returns a string and matches on `indexOf`, because its callers hold a URL this instance just wrote to its own storage. Use it only there — and **never where the recovered path reaches a DESTRUCTIVE storage call**, which is the case that looks like a fit and is not. `deleteSavedMedia` in `app/api/v1/admin/custom_emojis/route.ts` is the illustration: its `saved.url` genuinely is a URL this instance minted a few statements earlier, so the host check there is REDUNDANT — but the path it recovers is handed to `deleteMediaFile`, and never returning null means a URL that is not a media URL falls back to the whole pathname and gets deleted anyway. Redundant is not the same as harmful: it uses `getMediaPathFromFileUrl`, whose null refuses what it cannot prove, for one `getConfig()`. That choice is also what gives the delete `isTraversingStoragePath` for free — the guard lives in the parser precisely so every caller inherits it, and `getAttachmentMediaPath` has none.
- **The traversal refusal moves URLs INTO this guard's branch, which is why the ordering was safe.** `getMediaPathFromFileUrl` returns null for an own-host URL whose decoded path traverses, and that movement is strictly one-directional — it only ever adds null returns — so such a URL stops taking the local-storage branch and starts taking the remote-fetch branch. Against an unguarded `registerAttachmentUrl`, it would WIDEN the plain-`fetch` surface by exactly that set. With the guard in place both cases are safe: an own-host traversing URL becomes an ordinary unauthenticated HTTPS request to our own public file route (which any anonymous user can already issue, and `LocalFileStorage.getFile` contains), and a host-relative one throws in `new URL()` and is refused.
- **Once the host check says a URL is NOT ours, fetching it is an SSRF question — use `safeImageFetch` (`@/lib/utils/safeImageDownload`) plus a byte cap, never a plain `fetch`.** `attachment.url` is attacker-controlled by the account owner: a status written by the removed `POST /api/v1/accounts/outbox` route stored a client-supplied `url` verbatim (`createAttachment`, `lib/actions/createNote.ts`). So `registerAttachmentUrl` in `scripts/backup/actorArchive.ts`, whose `--fetch-remote-attachments` branch is reached exactly when `getMediaPathFromFileUrl` says the URL is not ours, would otherwise make the exporting machine issue an owner-chosen request and write the response body into `media_attachments/remote/<sha>.<ext>` of the tarball the owner receives — link-local `169.254.169.254` included. The guard pairs `safeImageFetch` (which refuses non-HTTPS, embedded credentials, and any hostname resolving to a restricted address, re-checking **every** redirect hop, and pins the resolved address into the connection through `createFixedDnsLookup` so the transport cannot re-resolve the name between the check and the connect) with `readResponseArrayBufferWithLimit`. No content-type check, unlike `downloadRemoteImage`: an archived attachment can legitimately be video or audio. The pinned address closes the DNS-rebinding race, so a binary-mode `createSafeRemoteFetch` is not needed.
- **The guard belongs on the untrusted input, not on the shared fetch helper.** `fetchPublicStorageResponse` (`scripts/backup/productionArchive.ts`) keeps its plain `fetch`, because its other caller `downloadPublicStorageFile` builds URLs from `getStorageEndpoint(hostname)` — the **operator's own** configured storage endpoint, which may legitimately be a private-network MinIO or a plain-http loopback in dev, both of which `safeImageFetch` refuses by design. Pushing the guard down into the helper would have broken the trusted caller while fixing the untrusted one.
- **A timeout that bounds a body read is also a throughput floor, so it cannot be inherited from a header-only one.** A header-only timeout clears its timer the moment headers arrive, leaving the body read untimed; `safeImageFetch` keeps its `AbortSignal.timeout` live for the whole read. A 60s body timeout would require a sustained 3.5 MB/s to reach even the default 200 MiB cap — silently dropping large federated video from archives, which in a _backup_ is the worst place for silent data loss. Hence `REMOTE_ATTACHMENT_FETCH_TIMEOUT_MS` (10 minutes). It is passed to `safeImageFetch` **twice** — as the per-hop `timeoutMs` and as an overall `signal` deadline — because `timeoutMs` alone restarts on every hop, and the loop runs `hop <= MAX_SAFE_IMAGE_REDIRECTS`, i.e. **four** fetches, not three. Per-hop only, a host stalling just under the limit at each hop costs 40 minutes for ONE attachment, and while a single status is capped at `MAX_STORED_MEDIA_ATTACHMENTS`, an actor's whole history is not — the export walks every one of them sequentially, so an account facing a ban or a legal request, exactly when `--fetch-remote-attachments` gets used, could stall the export for days. The deadline is what bounds an attachment rather than a request. Note it bounds the FETCHES only: `resolveSafeImageDownloadTarget`'s DNS lookup runs before the signal is attached, so the true ceiling is the deadline plus resolution time at each hop.
- **The per-attachment deadline bounds one attachment; `--remote-fetch-budget` bounds their sum, and it may only decline to START work.** Ten minutes times an actor's whole history is still days, and aborting a legitimate large download in flight would trade a stall for silent data loss, which is worse in a backup. A budget that stops STARTING new downloads once exhausted, never aborting one in flight, avoids both: it degrades through the warn-and-keep-the-absolute-URL path `registerAttachmentUrl` already takes for every refused, over-size or failed attachment, which is exactly the behaviour of omitting `--fetch-remote-attachments`, applied to the tail. That loses nothing (default 3600s). **Four details are load-bearing.** The gate sits BELOW the local-storage branch, because a path this instance already holds costs no network and an exhausted budget must not start dropping the actor's own media. The deadline is stamped ONCE where `remoteFetch` is built, not per attachment — recomputed per attachment it is no bound at all, since every attachment then finds a full budget ahead of it. **That one is proved by running a whole export** (`scripts/backup/actorArchiveExport.test.ts`, which charges the mocked clock per download so the budget demonstrably runs out partway): a regex can say where an expression is written, never how often it is evaluated, and a helper defined above the loop and CALLED inside it is textually indistinguishable from the correct code — don't put that guard back. The sibling property — `remoteFetch.deadline` is read exactly once, by the gate, because wiring it into `safeImageFetch` as a signal is the abort-in-flight mistake — stays a source assertion in `actorArchive.attachments.test.ts`, and legitimately: it only misbehaves once real time elapses, so catching it behaviourally would mean racing the machine the test runs on. It is wall-clock rather than a meter of time spent inside fetches, because metering the fetches leaves the run unbounded the moment the slowness comes from anywhere else. And the skipped count is reported as its OWN `manifest.json` line (`buildRemoteFetchBudgetWarning`), because "this run ran out of time" is answered by re-running with a larger budget and "these downloads failed" is not. Because nothing is aborted, the true ceiling is the budget plus one `REMOTE_ATTACHMENT_FETCH_TIMEOUT_MS`.
- **The cap is the RESOLVED `media.maxFileSize`, threaded in as a parameter — never the `MAX_FILE_SIZE` constant.** That constant is only the default; an admin may raise the setting to `MAX_CONFIGURABLE_FILE_SIZE` (1 GiB), and `getMaxMediaUploadSize` resolves env -> database -> default (and the lower cap of the uploading account's plan, when it has one). Reading the constant refused a remote attachment this instance's own upload path would accept, and the media upload paths resolve the setting for exactly this reason. `exportActorArchive` resolves it once before the status loop (it is a database read behind a 15s cache, and the cap must not shift mid-run). Being a parameter is also what makes the byte cap testable: at a realistic 200 MiB the streaming accumulator is unreachable from a test, so a cap test pinned to the constant proves only the `content-length` short-circuit.
- **A refusal from `safeImageFetch` has three causes, the warning must not name only one, and that wording is a SECURITY property rather than operator ergonomics.** It answers `null` for an unsafe URL, for a redirect with no usable `Location`, and for exhausting `MAX_SAFE_IMAGE_REDIRECTS` — so naming only "unsafe address" sends an operator whose CDN merely chains four redirects hunting a DNS problem that does not exist. The deeper reason to keep one string for all three: `resolveSafeImageDownloadTarget` resolves through `lookup(...).catch(() => [])`, so a hostname that does not exist and one that resolves to a private address produce the SAME refusal. Splitting the message per cause would hand the account owner — who chose the URL — an oracle for internal DNS, telling them which names exist inside the network. Do not "improve" it into distinct messages.
- **The SPACE half of the residual is still open: the time half is now bounded across the export, the bytes are not.** `readResponseArrayBufferWithLimit` buffers, and `Buffer.concat` briefly holds both copies, so one attachment peaks near twice the resolved cap — up to ~2 GiB where an admin has raised `media.maxFileSize` to `MAX_CONFIGURABLE_FILE_SIZE` — while nothing bounds the total written into `os.tmpdir()` across an actor's whole history. `--remote-fetch-budget` bounds it only incidentally, by ending the phase that writes. The fix is the same shape as the time budget and degrades the same non-destructive way — decline to START a download once a byte budget is spent, never abandon one — and it is unbuilt, not rejected. Still strictly better than an unbounded read.
- **The archived file's extension comes from the attacker's URL and is unrelated to its bytes.** There is deliberately no content-type check (an archived attachment may be video or audio), so `extname` on the URL path is all there is. `path.extname` reads the basename, so it can never contain a separator and cannot traverse — proved against percent-encoded slashes, backslashes and `%00` — and the bytes are inert inside a tarball. It matters only if an operator ever serves an extracted archive over HTTP, which is the same shape as the `text/html`-from-`extname` bug the local media driver had.
- **The refusal tests run the REAL guard, not a mock.** Mocking `safeImageFetch` itself proves only the wiring, and a revert to a plain `fetch` would still pass. What makes the real guard usable in a test is that `test/setup/vitest.setup.ts` mocks `node:dns/promises` to resolve every hostname to the public `93.184.216.34`, so the hostname-based happy-path tests still reach the mocked network. Note the refusal rows themselves never reach DNS: IP literals take the `isIP` branch, `localhost` is caught by the hostname-name check before the lookup, and a `http://` URL is refused on protocol before the hostname is parsed.

#### A stored path is confined to the storage root

- **Every filesystem path a local STORAGE DRIVER builds runs through `resolveStorageFilePath` / `assertStorageFilePath` (`lib/services/medias/storagePath.ts`) — never a bare `path.resolve(root, filePath)`.** A stored path is data: it reaches a driver from a `medias` / `fitness_files` row, from a URL path segment, or from an archive entry, and `path.resolve` walks straight out of the root given `../` or an absolute path. The escape is silent, because the read or the unlink simply lands somewhere else on disk. `resolveStorageFilePath` answers null, for a read or delete that has somewhere to return it, and logs the refusal — the only signal an operator gets from a branch that should never fire; `assertStorageFilePath` throws, for a write whose only alternative is creating a file the driver does not own. A caller that wants its own context in the error takes `resolveStorageFilePath` and throws its own, as `scripts/maintenance/cleanupMediaStorage.ts` does.
- **The rule covers delete and write, not just read.** Nearly every caller **reads** a server-generated path from a row — but two do not, and `GET /api/v1/files/[...pathname]` is the one that matters: it hands the CLIENT's own URL segments to `getMedia` and so to the driver. Keep its own `path.isAbsolute(normalizedPath) || /^[a-zA-Z]:/` refusal: it is what makes that a 404 at the edge. Behind it, per the bullet above, `resolveStorageFilePath` answers null on an out-of-root path and `LocalFileStorage.getFile` returns that null unchanged, leaving the ROUTE to turn it into the served placeholder. The other **derives** rather than reads: `deleteSavedMedia` (`app/api/v1/admin/custom_emojis/route.ts`) slices the tail off a `/api/v1/files/` URL and `decodeURIComponent`s it, which would turn `%2e%2e%2f` into traversal the moment its input stopped being `saveMedia`'s own output. Containment must be a property of the driver, not of its callers; an unlink is the more damaging half. The write paths generate their own names, so the assert there is the belt rather than the braces, and is applied anyway so confinement is a property of the driver.
- **The module lives under `medias/` and is shared, the same way `medias/fileName` and `medias/quota` already are.** `lib/services/fitness-files/localFile.ts`, `lib/jobs/importStravaArchiveJob.ts`, `scripts/maintenance/cleanupMediaStorage.ts` and `scripts/backup/actorArchive.ts`'s `copyProfileImage` import it too. The helper appends `path.sep` to the root, so a sibling directory whose name the root prefixes is refused (`/srv/uploads` must not accept `../uploads-backup/x`). Note the root itself resolves to itself; only a path that leaves the root is refused. **A call site that already asks the containment question correctly still moves to the shared helper**: `copyProfileImage` asked the same question with `path.relative` — `'..'`, a `..` + separator prefix, or an absolute answer — which carries the separator boundary for free. It uses the helper anyway, because a fourth spelling of one question is a fourth place to forget; its test pins the shared helper's log, since on every input that can reach it the two forms return the same value and push the same warning, leaving the log as the only observable difference.
- **The check is CASE-SENSITIVE, and `cleanupMediaStorage.ts` inverts that — do not reconcile the two.** Its `getContainedRelativePath` resolves symlinks and, where `process.platform` says the filesystem folds case, compares segments case-insensitively, because for a tool that DELETES files, concluding "unrelated" is the expensive direction to be wrong in; here the trade is inverted and over-refusing costs nothing. No live caller reaches the difference — but resist writing down WHY as a closed list, and resist saying which platform takes which branch. Both are claims about a moving set: state the rule, not the inventory. It is the one input where the `path.relative` spelling `copyProfileImage` used disagreed, and `storagePath.test.ts` now pins the refusal as a **characterization** test — it records that the direction is deliberate, so loosening it means re-arguing the trade rather than deleting an unexplained line.
- **The check is LEXICAL, so a symlink under a storage root defeats it.** It never calls `fs.realpath`, so a link inside the root pointing outside resolves to a path that passes — a read would follow it, though an unlink would only remove the link. Nothing creates symlinks in either root (the Strava archive reader decompresses entries into memory, not onto disk, so there is no zip-slip route to plant one), which is why this stays a documented residual rather than a `realpath` call. Anything that gains the ability to create a link under a storage root changes that.
- **The call-site rule is LINT-ENFORCED, by two AST rules in `lint/agentsRules.mjs`.** `agents/no-storage-path-builder` bans `path.resolve`/`path.join` in the two local drivers, which `.oxlintrc.json` names exactly; `agents/no-resolved-path-prefix-check` bans `startsWith` against a resolved path everywhere. Both resolve names through scope, so a renamed import, a destructured `const { resolve } = path`, `path['resolve']`, `path?.resolve`, `path.posix.join` and a `require('path')` alias are all the same node — and so is a call `prettier --write` wrapped across lines, since the rule never sees text. `extname`/`dirname`/`relative` READ a path rather than build one and are untouched, as are `Array#join` and `Promise.resolve`.
- **The extracted-variable spelling is the residual these rules exist to close.** `const root = path.resolve(base); … full.startsWith(root)` carries the identical missing-separator bug as the inline form, and telling it apart from a name that merely reads like a resolved path needs the declaration. The rule follows the binding, so the string-initialised one stays quiet, and so does the correct idiom, whose prefix is built by a conditional that appends `path.sep`.
- **`scripts/**` is in `.oxlintrc.json`'s `ignorePatterns`, and dropping it from this rule would narrow coverage.** Un-ignoring the tree wholesale would put ~50 rules onto files that have never satisfied them (15 errors today), so `yarn lint` instead runs oxlint a **second time**, `oxlint -c lint/oxlintrc.scripts.json scripts`, with that one rule and nothing else enabled. Keep that config minimal: anything added to it starts linting the whole scripts tree.
- **What the rules still do NOT catch, and a reviewer is the enforcement for:** a helper module that resolves on a driver's behalf, a path built by string concatenation or `path.normalize`, a binding imported from another module, a nested destructure (`const { posix: { resolve } } = path`), and an alias chain longer than `MAX_ALIAS_DEPTH` hops.
- **Every predicate strips `TRANSPARENT_WRAPPERS` first — the node types that wrap an expression without changing the value it evaluates to.** An optional chain, TypeScript's `as` / `satisfies` / `<T>` / `!` assertions, and a bare generic instantiation (`foo<T>`), all erased at runtime. A type switch stops at any of them, they NEST, and they arrive in different POSITIONS — which is why it is a loop over a set and not a check at one site: `path?.resolve` is a `ChainExpression` AROUND the member, `path!.resolve` is a plain member whose OBJECT is the wrapper, and `path.resolve(base) as string` wraps the CALL. An inline `path?.resolve(x)` is caught with no unwrapping at all, because there the chain wraps the call and the rule reads its callee — which is exactly what hid the class.
- **`MAX_ALIAS_DEPTH` counts one unit per hop.** A helper delegating within the same hop passes `depth` through rather than adding to it. Charging twice makes a three-step rename fall off a budget of five, while the sibling predicate, which recurses into itself, needs four.
- **Every `TRANSPARENT_WRAPPERS` entry is pinned by a fixture that fails when it is removed; nothing goes in unpinned.** An unpinned entry is a claim the suite does not check. `TSInstantiationExpression` is reachable: `(path.resolve as unknown as GenericResolver)<string>` compiles clean under `yarn typecheck`, and with the entry gone both rules report nothing for the call. **Mind which expression a diagnostic code describes** — bare, `path.resolve<string>` is a TS2635; add the call parens and `path.resolve<string>(a, b)` is TS2558, same file and same tsconfig, because it is a different node.
- **Do not reintroduce a raw-text scan (the old `storagePathCallSites.test.ts`) for this.** Every evasion shape — a destructured rename, a nested call, a `prettier --write` wrap across lines, `path['resolve']`, a wrapped import that an import regex matches nothing on — needs to know what a NAME refers to, which is scope resolution. A text scan is still right for a LITERAL token rule — that is what the other grep-style guards in this repo do — but not for a call-site invariant.
- **A lint rule can be silenced with a comment — the one property a raw-text scan did not have.** `// oxlint-disable-next-line agents/no-storage-path-builder`, or a file-level `/* oxlint-disable */`, turns either rule off with no diagnostic and nothing reporting the suppression. That escape hatch is the repo-wide convention for every `agents/*` rule and is not worth revoking for these two, but it means a disable comment on one of them is a **review** event: it is the one edit that turns the guard off, and it looks like housekeeping. The driver-level traversal tests in `localFile.test.ts` still cover the existing call sites behaviourally; a NEW call site added with a suppression comment and no test is what nothing catches.
- **`lint/agentsRules.test.ts` guards both rules, and guards their WIRING separately.** Fixture-config tests prove what each rule decides, including that it stays quiet on `path.extname`, on the name-reuse shape and on the separator-boundary idiom. A second group runs the repo's OWN `.oxlintrc.json` and `lint/oxlintrc.scripts.json` — relocated over a fixture tree, with only the plugin path rewritten — because a rule cannot prove it is pointed at anything: an override naming a driver that has since moved reports nothing, silently. That group also asserts both driver paths exist and that `yarn lint` still runs the scripts pass.
- **The object-storage drivers are a different question.** An S3 key has no filesystem root to escape, so `medias/S3StorageFile.ts` and `fitness-files/S3StorageFile.ts` are deliberately not covered by this.
- Covered by `lib/services/medias/storagePath.test.ts` and `lint/agentsRules.test.ts`, plus driver-level regression tests in `lib/services/medias/localFile.test.ts`, `lib/services/fitness-files/localFile.test.ts` and `scripts/backup/actorArchive.test.ts` — including a storage root configured **relatively**, which is what `ACTIVITIES_MEDIA_STORAGE_PATH`'s `./uploads` default ships.
- **"Is this string shaped like traversal?" is a DIFFERENT question from "does this resolve inside THIS root?" — do not fold one into the other.** A shape check takes no root, has to run after decoding, and is where over-refusing `\` and NUL for Windows operators belongs — that is `isTraversingStoragePath` (`lib/services/medias/mediaFileUrl.ts`), which is what a path recovered from a URL needs. `resolveStorageFilePath` takes exactly one root, is meaningless without it, and is what a path handed to a storage driver needs. Neither subsumes the other — `scripts/backup/actorArchive.ts`'s `copyProfileImage` is the clearest illustration, because it is behind both: the shape check refuses the traversal at URL recovery, and the root check refuses it again at the copy, where the root is finally known.
- **`productionArchive.ts` keeps its OWN containment check, and that is not drift.** `scripts/backup/productionArchive.ts` builds paths under the same storage roots through `assertRelativeFilePath` / `normalizeStoragePath`, which reject any `..` outright — stricter than this module, and applied to an archive entry's name rather than to a root-relative stored path. They answer a different question on different input; what this module owns is the drivers.

#### The archive manifest withholds where storage lives

- **`manifest.json`'s `storage[].failedFiles[].error` never carries a storage-driver message.** `redactStorageSource` (`scripts/backup/productionArchive.ts`) keeps only `kind` and `prefix`, dropping the bucket, region, endpoint, CDN hostname and local root — and that field sits in the same manifest, which would put all of it straight back. **This binds the actor archive too** — `scripts/backup/actorArchive.ts` imports the same `archiveStorage`, and that manifest is handed to the user whose data it is, not to the operator.
- **The claim is about that one field, not the whole manifest.** `actorArchive.ts`'s own `warnings` array, serialized into the same `manifest.json`, still interpolates a raw `error.message` for a failed **remote** attachment fetch. That is deliberate and is not the same disclosure: the fetch is to a third-party host whose URL the warning already names on purpose, and the messages that describe the fetch are `fetch failed`, `HTTP <status>` and `This operation was aborted`, none of which names this instance's own storage. That `try` also spans `new URL` and the staging-directory write, so a local `EACCES`/`ENOSPC` can land there naming the STAGING path — still not the storage root, and still not what `redactStorageSource` withholds, but do not read the list as exhaustive. Do not read the bullet above as covering it, and do not "fix" it by pointing `redactStorageError` at a remote URL it has no source to redact against.
- **`redactStorageError` is an ALLOWLIST, not a scrubber, and that is the point.** It reports the syscall, code, name and HTTP status — `getaddrinfo ENOTFOUND`, `copyfile ENOENT`, `NoSuchKey HTTP 404`, `HTTP 503` — and never the message. A message is free text a driver interpolates whatever it likes into, so a denylist over one is a guess about the forms someone thought of; an allowlist is a guarantee. Two filters back it: a **shape** check (`/^[A-Za-z][A-Za-z0-9_]{0,63}$/`) refuses anything carrying a dot, dash, colon, slash or space, which is what keeps `minio.internal`, `10.4.2.11` and `activitynext-prod-media` out without naming them; on the S3 path **all three of `code`, `name` and `syscall` are whatever the storage server sent** — none is a libuv constant, so never relax the shape check for `code` or `syscall` on the belief that it is one (the mechanism is recorded at the filter) — and a **value** check refuses any token equal to something `redactStorageSource` dropped, for the single-label case the shape check cannot see (a Docker-network `hostname: 'minio'`). Both derive from one definition of "sensitive about a storage source", so a **string** field added to `StorageSource` later is withheld from both halves for free. A non-string one is not, and has to be taught to the value set by hand — the filter records why.
- **It withholds the LOCATION, not every trace of the backend.** A vendor code such as `XMinioStorageFull` still names the storage software. That fingerprint is the price of a code an operator can act on and is worth paying — so state the trade rather than writing that the output says nothing about storage.
- `unknown` is the honest answer for a failure that classifies itself only in its message, and the loss is bounded: **the export console still prints the driver's message in full**, on the operator's own machine, as each file fails. That is why the console line is deliberately NOT redacted — it never enters the archive. The status on our own public-storage failure is attached to the thrown error as `httpStatusCode` rather than only interpolated, because only a structured field survives the allowlist. **And the redactor itself must never throw**: it runs inside the `catch` that lets `--allow-missing-storage` continue, so it falls back to `unknown` rather than turning one tolerated missing file into a failed export.
- Covered by `scripts/backup/productionArchive.storage.test.ts` — a table over `redactStorageError` plus five `archiveStorage` tests that assert the whole manifest, serialized, contains no internal hostname, bucket name, bare IP or local storage root. Reverting the call site to `error.message` fails all five plus the pre-existing partial-file test, and the fifth — which drives the S3 → public-storage fallback — is additionally the only thing that notices if the `httpStatusCode` attachment is dropped. `MAX_ERROR_CAUSE_DEPTH` is pinned in both directions by a chain that resolves at the cap and one that truncates past it.

#### Served domains (Admin › Served domains)

- **Request-time host trust reads `getServedHostConfig()` (`lib/services/domains/servedDomainSnapshot.ts`), not `getConfig()`.** It is the env host rules plus the active rows of the `domains` table, held in memory because `headerHost`, `selectHeaderHost` and the other trust checks are synchronous. A new trust check that passes `getConfig()` silently ignores every domain an admin added; on an async path, `await ensureServedDomainsFresh()` first where the answer is durable (auth, sign-up, local-domain matching, the instance and NodeInfo documents), and before `headerHost`, which reads the snapshot: a stale one hands an added domain's request to the primary. Every `traceApiRoute` handler already gets the refresh from the wrapper; a page or an unwrapped route calls it itself.
- **The snapshot fails CLOSED.** It is refreshed at boot (`instrumentation.ts`, the queue worker, the PDS server), every 30 seconds (in the web server only on demand when `ACTIVITIES_MAINTENANCE_SCHEDULE=external`, so a synchronous reader on the request that starts the reload sees the stale or empty list) and after every admin write; a snapshot older than five minutes since its last successful load contributes no database domain at all. After a failed load neither `ensureServedDomainsFresh` nor a synchronous read tries again before 30 seconds are up, so a database outage does not hold every request on a fresh failing query. Do not add a fallback that keeps the last list "for availability": a turned-off domain must stop being trusted.
- **Env domains are never trusted through a row.** A concrete `ACTIVITIES_TRUSTED_HOSTS` entry gets a `domains` row only to hold its sign-up settings, and that row is stored `off`, so removing the entry from the env cannot leave the domain trusted by its leftover row. Wildcards never get a row.
- **`proxy.ts` decides hosts from the env alone** (Edge runtime, no database). A bare `/@user` on a host the env does not list is rewritten to `/api/handle-redirect`, which answers a relative redirect onto `headerHost` (the visited host when it is an active row, the primary otherwise). Never put the request's raw host into a path or a header in the proxy.
- **The domain check proves reachability, not ownership of DNS.** `checkDomainReachability` (`lib/services/domains/domainCheck.ts`) asks `https://<domain>/.well-known/activities-domain-check` through `safeRemoteFetch` (no redirects, public addresses only) and compares an HMAC of a fresh nonce and the Host the answer saw, keyed by a key derived from `ACTIVITIES_SECRET_PHASE` with its own label. Turning a domain on re-runs it; a stored "passed" never turns a domain on by itself.
- **Sign-up is per domain, with no fallback.** `resolveSignUpDomain` (`lib/services/domains/signUpDomain.ts`) gives the primary the server's `registrations.*` and every other served domain its own row; a domain without open sign-ups is closed even when the primary is open. The first actor is created on the visited domain. Actor creation for existing users (`getActorDomainRules`) only ever approves concrete domains: never through a wildcard, in `ACTIVITIES_TRUSTED_HOSTS` or in `federation.allowActorDomains`. An account that signed up on a domain other than the primary (`accounts.signUpDomain`) is also held to each other env domain's own sign-up rules (`filterActorDomainsForAccount`, used by `POST /api/v1/actors` and `GET /api/v1/actors/domains`): a profile on the primary or another concrete `ACTIVITIES_TRUSTED_HOSTS` entry needs that domain open with a list that allows its address, unless the account already has a profile there, so joining run.example never passes the primary's gate. An account that signed up on the primary (or predates the column) keeps every env domain, and a domain an admin added stays decided by its "Existing users can add profiles here".
- **A domain can sell a plan (`domains.signupPlan`).** Its sign-ups stay closed, whatever its switch says, until `getPaidSignUpSetup` (`lib/services/billing/setup.ts`) finds everything paid hosting needs set up; a new part of paid hosting adds its requirement there. That gate reads settings only, since sessions and the instance documents ask it; whether Stripe answers for the prices is asked when someone signs up (`registerAccount`, the sign-up and start pages refuse without them) and on the admin page (`checkPaidSignUpSetup`), so the instance documents can say open while Stripe is down. It takes at most `domains.signupDailyLimit` new accounts in 24 hours (50 while that is not set, `signUpLimit.ts`): `resolveSignUpDomain` then says `open: false` and `full: true`, and `createAccount` counts again behind a lock on the domain's row. One client address may take a tenth of them, at least three, in a day (`getAddressSignUpLimit`; it needs a trusted proxy header, like every limit by address), so that nobody uses up the day alone. An admin sets both with `PATCH /api/v1/admin/domains/:domain` (`signupPlan`, `signupDailyLimit`), whose `paidSignUpSetup` (`checkPaidSignUpSetup`) lists what is still missing; the Paid plan box on the domain's page edits them, and `PaidSignUpSetupList` below it names each requirement and where it is set, so a new one needs its line there. A domain that has everything is open as soon as its “Sign-ups open” is on: no other switch holds it back. Such a domain keeps to itself both ways: an account that signed up on one gets profiles only there, and only an admin may add a profile there from elsewhere (`filterActorDomainsForAccount`). An account's plan is its `billing_subscriptions` row alone, read through `getAccountEntitlements` (`getAccountPlan` for a page, which needs the dates too): no row means no plan and the server's own limits. A plan's own limits (its storage, a setting read by `getBillingConfig`, and `PLAN_LIMITS`: image and video size, profiles) replace the server's quota, lower its per-file cap and refuse one more profile; `getQuotaLimit` and `getMaxMediaUploadSize` apply them, so every upload path has to pass the account. The profile limit is counted again inside `createActorForAccount`, behind a lock on the account. An account on a plan may not host a Bluesky account here (`isHostingAllowed`): its repo and blobs are outside every plan limit.
- **An account made on such a domain is not approved until it has paid.** `createAccount` writes `approvedAt: null` and the `pending` plan row in one transaction, and the first payment approves it. Until then it can sign in, but only to pay: see [An Unconfirmed Account May Not Act](architecture.md#agents-an-unconfirmed-account-may-not-act).
- **An account on a plan is limited in how often it acts** (`lib/services/billing/actionLimits.ts`, by plan and trust level): posts, edits, boosts, likes, reactions, uploads, follows, links, and mentions of or direct posts to people who do not follow it. The checks sit in the API routes (`checkActionLimits.ts`), so imports stay exempt except for the cap on how many people a profile follows; a new route a person posts, follows or uploads through has to call them (`actionLimitRoutes.test.ts` lists the ones that do). An action the plan refuses uses nothing up (one refused later, for another reason, still counts), and repeating a like, boost, reaction or follow that exists costs nothing. A refusal is a 429 with `Retry-After` and `X-RateLimit-*` when waiting helps, else a 422. Trust is worked out from the account's age, posts, confirmed email, paid periods and the last moderator action against it (`trustLevel.ts`), never stored. An account without a plan has none of these limits.
- **What an account on a plan posts is checked before anyone sees it** (`lib/services/contentChecks`). Every picture and video is looked up in the list of known illegal files before it is stored (`checkUploads`, both plans) and, when it goes to the storage directly, by its SHA-1 before the upload is signed too (`checkAnnouncedUpload`; that lookup is worth something only when the object storage refuses a body that does not match the signed `x-amz-checksum-sha1`, as Amazon S3 does: try it with a wrong body before selling a plan); a path that stores a member's media has to go through it, and only files the server made itself pass `skipUploadCheck`. Fitness files are not looked up: only their owner can read them. On the `shared` plan the text and pictures of public and unlisted posts are classified too: `decideNewPost` in front of every create a person or a schedule starts, `decideChange` in front of every edit and of what goes to Bluesky at once, `checkImport` in imports, `checkProfilePicture` for avatars and headers, `checkReplacementPicture` for a new file of a photo that a public post shows. A new way to publish has to call one of them, and `recheckIfNeeded` once the post is saved. A photo can be edited while its post is checked, so the files a post is saved with are compared with what was found (`hasUnpassedFile`): a new post that would show another file is not sent (`requiresPassedMedia` of `createNoteFromUserInput`; the API answers 422, a scheduled post is tried again), an edit that would is refused in the same way, and `recheckIfNeeded` checks a saved post at once that still shows one. A photo in a post that is kept back cannot be edited until that is decided. The text and pictures of a post that not everyone can see never leave the server; making it public checks its earlier versions too. A post the checks object to is a `held_posts` row and never a `statuses` row, so no timeline, count or serializer can show it; `ProcessHeldPostJob` publishes it from its draft once it may go out. Its author reads it, with the reason, on the Drafts page, can delete it or send the moderators one note, cannot delete a file it still needs with the media API (`isMediaInOpenHeldPost`; Settings > Media deletes any file, and the post then cannot go out), and gets an email when it is kept back and when it is decided. A moderator decides inside the report about it (Admin > Reports); every open report about that post closes with the decision (`resolveHeldPostReports`). The same happens when a check is down (`ContentCheckUnavailableError`, never "fine"): it is tried for about ten minutes, then a new account's post waits for a moderator, and a trusted one's goes out and is checked later (`RecheckPostJob`). A moderator's "stays back" (`upheld`) lowers the author's trust like any other action against them (`getLatestSanctionAt`). Findings are kept in `media_checks` by the path of the file and not by upload, because an edited photo has several files and a post can show an earlier one; only a moderator's release changes one. An image the model will not look at is held (`classifyImage`), never counted as an outage. Not covered: display names, bios, profile fields, gallery titles and the names given to subjects and places; of a video, one frame is looked at.
- **An account whose plan is not paid keeps everything for 14 days, can post nothing until day 45, is frozen until day 90 and then deleted** (`getBillingAccess`, `lib/services/billing/access.ts`). An account without a plan is never touched. `AuthenticatedGuard` and `OAuthGuard` refuse the writes of a read-only account with 403, except the routes in `lib/services/billing/readOnlyWrites.ts`: reading, its own settings (who may see its profile, but not what the profile says), sign-in, taking something back, keeping others away, exporting, moving away and paying; every `DELETE` passes. So a new route that writes is closed to it unless it is added there (`readOnlyWrites.test.ts` lists the open ones). What does not go through those guards asks itself: a route that resolves the session alone calls `refuseReadOnlyWrite`, a job that publishes for somebody calls `isAccountReadOnly`, and writes to a hosted Bluesky repo go through `refusePdsWrite`. A scheduled post that comes due stays in the owner's list to be given a new time.
- **The web app says that a plan ended in three places, and all three have to agree.** `PlanLapsedNotice` stands above the Timeline's composer and `/account/billing` says the same with the way to pay; from day 45 `PausedAccount` stands in for every page except the few in its `OPEN_PATHS`. The `(timeline)` layout and Home draw them from `getAccountPlan`. `OfflineAppShell`, which the service worker serves for Home, draws them from `planLapsed` in the bootstrap, so a change to one belongs in both. They only show the state: what the account may do is decided by the guards above.
- **The maintenance sweep carries a lapse through** (`sweepLapsedPlans`, `lib/services/billing/lapse.ts`): an email when payment stops and at each step, two warnings (14 and 3 days before), then the deletion of every profile and, once they are gone, of the account. `billing_subscriptions.lapseNotice` holds the newest email sent, saved after it went out, and an account is never deleted before both warnings and the days they promise, so a server that cannot send mail deletes nobody. The same sweep removes sign-ups that were not paid for within 48 hours. Each step runs inside `withBillingLock` and reads the subscription again there; whatever saves a plan has to hold the same lock, or an account could be deleted while its owner pays. A plan an admin granted (`provider` `manual`) never lapses.
- **What a member pays for is always read from Stripe, never from an event** (`syncStripeSubscription`, `lib/services/billing/stripe/syncSubscription.ts`). The webhook, the member coming back from paying (`POST /api/v1/billing/refresh`) and the maintenance sweep all end there; it reads the subscription again behind `withBillingLock` and writes the whole row, so events may be late, repeated or lost. `billing_events` remembers which events were applied and why one failed. The sweep asks about plans whose paid time ended without word, ends subscriptions of accounts without profiles, and looks for a missed payment before it deletes anything; while Stripe does not answer, nothing is deleted. A subscription counts once its first invoice is paid, not when Stripe calls it active, which it does before a bank debit arrives. A second subscription of an account, or one whose account or last profile is gone, is ended and, within 14 days of the payment, paid back; every other refund is made by hand in Stripe. A refund that Stripe refuses, and a subscription it does not know, are kept in `billing_events` as `failed` (`refund`, `subscription.unknown`). Checkout writes this server's host and the account id on the subscription: one without that mark, or one no account here was saved with, is never touched, because the Stripe account may sell other things and their buyers can type an account id. All requests go through `requestStripe` (pinned API version, `safeRemoteFetch`), whose errors never repeat what Stripe said, because it can quote the member's data.
- **Extra storage is a second item on the member's own subscription** (`lib/services/billing/stripe/extraStorage.ts`): a price for one step, whose size is a setting, and a quantity. The rows keep steps, never bytes. Read a subscription's items through `splitSubscriptionItems`, never as `items.data[0]`. More storage is charged at once and only counts when that invoice is paid (Stripe holds the change back until then). Less costs nothing and counts from the next period: Stripe's quantity goes down at once, and `storage_kept` in the subscription's metadata holds what was paid for until the period ends, which `readExtraStorage` turns into `extraStorage` (now) and `nextExtraStorage` on `billing_subscriptions`. A change names what the member saw (`from`, and when the price was worked out), so nobody pays for something else than was shown, and more is refused while another payment is open or while less is planned (that is taken back first). Files over the limit stay; only new ones are refused. That refusal is worded in `lib/services/medias/storageFull.ts`, and an upload error in the web app goes through `StorageFullText`, which links Plan & payment.
- **No amount, currency, tax rule or plan size is in the code.** Prices are set up by hand in Stripe, and pages show what Stripe answers; the storage of a plan and of a step of extra storage are settings without a default. A server that has more to say about its prices, such as the tax that comes on top or another currency for some visitors, replaces three files and nothing else: `lib/services/billing/priceTerms.ts` (used on both sides), `lib/services/billing/stripe/priceTerms.ts` (what is read from Stripe and sent to its checkout) and `lib/components/billing/usePriceTerms.tsx` (what people see). Here they do nothing, so a price never gets a rule of its own next to them. What a plan costs goes through `usePriceTerms` until it is paid, and what it gives through `getPlanIncluded` (`lib/services/billing/planIncluded.ts`), the one list the front page, the sign-up form and the pay page show, with the storage read from `getBillingConfig`. Plan & payment names amounts alone, without words of the server's own: what a member pays comes from `getPaidPrice` and what more storage costs them from `getPaidPrice` when they have some, else from `getPriceForMember`, so both have to answer with what is really paid, and what is due today for more storage is Stripe's own quote, which the three files cannot change. Prices are only added up with `addPrices`; `stripe/priceTerms.test.ts`, `usePriceTerms.test.tsx` and the test of the Plan & payment page check those with stand-ins. Amounts in tests are made up.
- **A paid domain (one with a `signupPlan`) is a server of its own to everyone outside it.** With no such domain nothing below applies: `getLocalDomainScope` answers null and every query stays as it was. `getPaidDomain` and `getLocalDomainScope` (`lib/services/domains/localScope.ts`) read the set from the table; the primary is never in it.
  - **Its pages and mail name only the domain.** Whatever a page, head tag, oEmbed answer or email names as "this server" goes through `getNamedHost`/`getNamedBaseURL` (`lib/services/domains/visitedHost.ts`), and brand images through `getVisitedBrandAssetSrc` and `brandAssetURL`, so the primary's address is not in what a visitor sees or in the page's links; a new use of `getConfig().host` or `getBaseURL()` in a page needs the same. The `host` prop feeds take is still the primary: it only shortens handles.
  - **Lists of this server's own profiles take a `scope`.** The local timeline, trends, directory, suggestions, local tag timelines, NodeInfo and instance counts show only the domain's own profiles on a paid domain, and leave paid domains out everywhere else. Search and the full tag timelines keep remote content and leave out only the profiles on the other side; an exact handle or URL still opens. A new list, count or feed of local profiles must take the scope of `headerHost`, and a cache in front of one must carry `getLocalDomainScopeKey` in its key. `GET /api/v1/instance/activity` answers 404 on a paid domain, because its buckets cover the whole server, and WebFinger answers only for profiles on the visited side.
  - **Federation requests are signed by the domain's own instance actor.** Pass `getFederationSigningActor` the profile the work is for. Work that starts from a delivery has only a domain: `withSigningDomain` puts it on the job (`JobMessage.signingDomain`), and a job that queues another must hand it on. A forwarded activity is split per side (`groupForwardingTargets`), so no delivery is signed by a profile of another domain. Leave both out only for work done for no one profile (relays, maintenance, a logged-out visit), which the primary signs.
  - **It never names the server's admin.** Its contact is the profile in `domains.contactActorId` (local, on that domain, confirmed, not moved or suspended; read again on every use) and its own `contactEmail`, or nothing. `domains.emailFromAddress` is the address its mail is sent from (any served domain may set one, and the mail provider must accept it); without one mail keeps the `ACTIVITIES_EMAIL_FROM` address. An admin sets both with `PATCH /api/v1/admin/domains/:domain` (`contactProfile` as `username@domain`, `emailFromAddress`), or in the Paid plan box on the domain's page.
- **A domain's identity comes only from a usable row of a served domain.** `resolveDomainIdentity` (`lib/services/domains/domainIdentity.ts`) layers a row's name, description, contact email, terms and privacy over the server's (Admin › Server settings) per field, only for an env domain or an active row in the snapshot, and only while the row is usable (an added row must be `on`). Always pass it `headerHost(...)`, never a raw Host header or a body field, and keep it never-throwing: the instance, NodeInfo and policy routes are public. The policy texts stay out of `ServedDomainData` (the lists and the 30-second snapshot read every row): read them with `getServedDomainWithPolicies`. Every admin write that changes what a domain shows (`updateDomainSettings`, `setDomainStatus`, `removeDomain`) must call `invalidateDomainIdentityCache(database)`; other instances converge within the 15-second TTL. A domain page gets the server's side from `getServerIdentityView`, which says whether the server has terms and a privacy policy but never sends their text.
- **A domain's allowed emails.** At sign-in (`isEmailAllowedForAccount`) an empty list on the domain the account signed up on lets it in whether that domain's sign-ups are open or closed, as closing the primary's sign-ups locks no member out; on a domain the account only added a profile on, an empty list means anyone only while sign-ups are open there, so a closed domain with no list (a new row's default) never lets an address past the primary's `registrations.allowEmails`. A domain that is off or gone counts for nobody. The same gate decides on the web session, an app's bearer token (`OAuthGuard`; anonymous where a token is optional), the consent that issues one (`resolveConsentReferenceId`) and the new address of a confirmed account (`POST /api/v1/accounts/email`), so taking an address off a list ends app access too. Sessions of a hosted PDS account are not covered: they follow the profile's own state (`resolveEffectivePdsRepoStatus`), so suspend the profile to end them. An account that has not confirmed yet changing its address is held to the list of the domain it signed up on (`isEmailAllowedForSignUpDomain`: the server's `registrations.allowEmails` for the primary, that domain's own list otherwise; the server's list never stands in for another domain's), and refused outright when that domain is off or gone. A stored list that cannot be read closes that domain's sign-ups and lets nobody in at sign-in on that domain's say-so, sign-up domain or not: `getServedDomain` hands it back as `allowedEmails: null`, never as an empty list. The sign-up domain is `accounts.signUpDomain`, which `createAccount` writes from the first actor in the same transaction, never inferred from the oldest remaining actor (a member could change that by deleting their first one); it is null on every account created before the column, and null means the primary, where all of them signed up.

<a id="agents-composite-index-column-order-on-statuses-postgresql-18"></a>

### Composite Index Column Order on `statuses` (PostgreSQL 18)

- **Order a composite index so the columns EVERY caller constrains come first.** `statuses_announce_original_actor_idx` is `(type, "originalStatusId", "actorId")` and the `20260822000000_reorder_status_announce_index` migration put it that way round deliberately; the original `(type, "actorId", "originalStatusId")` order serves `getActorAnnounceStatus`, `getActorAnnouncedStatusId` and the batched announce hydration in `getStatusesHydrationContext` — all three pin all three columns, so the order is invisible to them and to every result-based test. It does **not** serve `getRebloggedBy` (`GET /api/v1/statuses/:id/reblogged_by`), which pins `type` and `originalStatusId` and leaves `actorId` free: with `actorId` in the middle, `originalStatusId` cannot become an index condition, so that endpoint bitmap-scans every Announce row and filters — on production, **8,973 buffers / 18.4 ms, 19,892 rows scanned to return 1**, growing linearly with the Announce count forever. `lib/database/testing/schemaInvariants.test.ts` reads the index definition rather than asserting the index merely exists, because a revert is functionally identical.
- **Do not rewrite `getRebloggedBy`'s predicate to use `announceOriginalPointer`.** That helper exists for the outbox CTE, where the pointer is a **projection** — `case when type = 'Announce' then coalesce("originalStatusId", content) end` — and collapsing the two-branch `OR` there was the whole win. `getRebloggedBy` uses the same two forms as a **predicate**, and `WHERE coalesce("originalStatusId", content) = ?` is an expression over two columns that no plain column index can serve: it would undo this change and put the endpoint straight back to scanning every Announce row. The `OR` form is what lets PostgreSQL build a `BitmapOr` of two index conditions — `(type, "originalStatusId") = ('Announce', $1)` and `(type, "originalStatusId" IS NULL)` — against the reordered index. Unifying the two call sites looks like tidying and is a regression.
- **PostgreSQL 18 will pick an index whose leading column your query does not constrain, and that is usually fine — do not chase it; measure the alternative before proposing anything.** PG 18's B-tree skip scan makes `(type, …)` a candidate for an `actorId`-only lookup by skipping the three `type` values, and `cost_index` prices the heap I/O from the **leading** column's `correlation`, which a low-cardinality column scores high on for no real reason — production reads `type` at 0.787 against `actorId` at -0.181. So the planner can believe the announce index is ~30% cheaper than `statuses_actorId_idx` while it actually reads ~5% **more** buffers. That is the whole effect: an `actorId`-only lookup is dominated by heap fetches, which are the same set either way (production: 1,955 of ~2,000 buffers are heap). On a local PostgreSQL 18.6 seeded to production's shape the two came out at 1,911 and 1,902 buffers. Reordering the announce index takes it out of the running as a side effect; it was never the reason to reorder.
- **There is no `enable_indexskipscan` GUC.** PostgreSQL 18.6 exposes no toggle for skip scan (the diagnostics script dumps every `enable_*` setting, and it is not among them), so there is no read-only way to A/B it on a live server. Do not A/B by dropping an index on production either, even inside a transaction you mean to roll back: `DROP INDEX` takes an ACCESS EXCLUSIVE lock and blocks every query on the table until the rollback. Measure it on a local seed instead.
- **`statuses_actorId_idx` (`actorId`, `createdAt`, `updatedAt`) is load-bearing even though plans often name a different index for `actorId` predicates.** It is what the owner's profile timeline (`getActorStatuses` with no visibility filter) scans backward to satisfy `ORDER BY "createdAt" DESC, id DESC LIMIT 30` with `Index Searches: 1` and early termination — 29 buffers on production, against 693 on a seed with the index removed — and what the nodeinfo active-user rollup uses as an index-only scan with `createdAt` as a second index condition. Production has scanned it millions of times. Seeing another index in one plan is not evidence it is unused; check `pg_stat_user_indexes.idx_scan` before proposing to drop it.
- **A local seed reproduces row counts and column widths, not statistics.** Match the shape that matters — row count, distinct values per column, average heap bytes per row, and the physical insert order, since scattered inserts are what leave `actorId` uncorrelated — then say "seeded to production's shape", never "reproduced production's plan". A seed matched production to within ~2% on statuses, type mix, distinct Announce originals and heap width, and still put `actorId`'s correlation at 0.002 where production reads -0.181.

<a id="agents-database-compatibility-guidelines"></a>
<a id="review-database-migrations"></a>

### Database Compatibility Guidelines

#### Dialect differences

- **All database operations must work with SQLite and PostgreSQL. Only the `better-sqlite3` and `pg` clients are supported; any other client fails at startup.**
- Use a query builder for all database operations (Kysely in the domains, the better-auth adapter and the operator scripts; see **Kysely** below)—avoid raw SQL unless absolutely necessary.
- When writing raw SQL, ensure syntax is compatible across all supported databases.
- Avoid database-specific features unless wrapped with conditional logic or fallback behavior for each backend.
- Test migrations and queries against SQLite (used in tests) to catch compatibility issues early.
- Use standard SQL types and avoid vendor-specific extensions (e.g., use `text` instead of PostgreSQL's `varchar[]`).
- **A client-supplied id compared against a numeric column must be coerced first — PostgreSQL turns a bad id into an error, not a miss.** `medias.id` (and `attachments.mediaId`) are `integer` on both backends, so on PostgreSQL `where('medias.id', 'abc')` raises `invalid input syntax for type integer` and a 404 becomes a 500. SQLite's dynamic typing just matches nothing, so the default test run never sees it: `TEST_DATABASE_TYPE=sqlite` is what CI pins, and only `TEST_DATABASE_TYPE=pg` catches this class of bug. In the media domain (the reads in `lib/database/domains/media/queries.ts`, the writes in `lib/database/domains/media/writes.ts`) every method that **compares** a `mediaId` against `medias.id` runs it through `toMediaRowId` (`lib/database/domains/media/rows.ts`) first, so the caller reports "not found" without touching the database. (`createAttachment` **writes** `mediaId` rather than comparing it, through `toAttachmentMediaId`, which throws for an id that is not a row id rather than coercing it to a missing link, since that would silently drop the link instead of surfacing a bad id. So a route that ever hands a client-supplied attachment id to `lib/actions/createNote.ts` must shape-check it with `toMediaRowId` first and answer 422: a malformed id would fail the insert on PostgreSQL **after** the status row is committed — a 500, and a published status whose media has silently vanished, because `createNote.ts` opens no transaction to roll back. Validate at the route rather than in the action: the action runs after the status write, so it is too late to refuse. `POST /api/v1/statuses` and `PUT /api/v1/statuses/:id` never had this hole: they resolve `media_ids` through `getMediaByIdForAccount` and build each attachment from the returned row, so a malformed id resolves to nothing instead of reaching a write.) The guard is shape-checked and range-bounded on purpose, not a bare `Number()` (where in JavaScript `Number('0x10') === 16` and `Number('0b101') === 5` silently resolve a **different** row instead of rejecting) — it accepts optional leading zeros, digits, an optional all-zero fraction, and a value in 1..2147483647, and nothing else. Be aware this is deliberately **tighter than the backends themselves**, so on PostgreSQL it is a behaviour change, not only a bug fix: PostgreSQL accepts non-decimal integer literals, so `'0x10'` and `'0b101'` would resolve media 16 and 5 there, and `'+12'`/`' 12 '` resolve media 12 on both backends — the guard makes all of them 404, which is the Mastodon answer for something that is not a row id. `'abc'`, `'1e3'` and anything above 2147483647 raise `invalid input syntax`/`value out of range` on PostgreSQL — the 500s the guard exists to fix. `'12.0'` is the one spelling kept rather than tightened away: it resolved on SQLite, where `attachments.mediaId` was once a `varchar` that an id bound as a JS number could land in as `'1.0'`. The column is an integer on both backends, so nothing stores that spelling; it stays accepted because a client may still send it, and `createAttachment` writes it as the row id. Apply the same treatment to any new query that compares a caller-supplied value against a numeric column, and give test fixtures values the column can actually hold.

<a id="review-unique-constraints-toctou"></a>

#### Unique constraints (TOCTOU)

- Pre-checking uniqueness (email/username exists?) before an insert/update is a Time-of-Check to Time-of-Use race: concurrent requests slip past the check and hit a DB unique-constraint violation that surfaces as a 500.
- Wrap the write and catch the specific violation (e.g. `isUniqueConstraintError`), mapping it to a `422 Unprocessable Entity` instead of letting the raw DB error propagate. The pre-check is a UX nicety; the caught violation is the guarantee.
- When a write can violate several unique constraints (multi-column / multi-table inserts), identify the offending field by re-running the existence checks — do not parse backend-specific constraint names or messages, which differ across SQLite and PostgreSQL.

#### Migrations & schema dumps

- Any PR that adds/edits/removes a migration regenerates **both** `migrations/schema.sql` (PostgreSQL) and `migrations/schema.sqlite.sql` (SQLite) in the same PR, against fresh local DBs — never hand-edited — and then `lib/database/kysely/db.ts` (see [Regenerating the Kysely DB types](setup.md#regenerating-the-kysely-db-types)). Commit a schema-only regeneration as `none:`. (CI's schema drift checks, run in the first PostgreSQL test shard, catch schema-dump and Kysely-type drift.)
- A new migration is a TypeScript module from `yarn migrate:make`, registered in `migrations/index.ts` with its name in `migrations/names.ts` (the runner reads that map, the startup check the names; `yarn typecheck` fails when the two disagree, and `lib/database/migrate/index.test.ts` when they and the files do). It takes the `Kysely<any>` it is given — a transaction unless it exports `config = { transaction: false }` — never the root instance (refused inside the transaction; under `transaction: false` on SQLite it would deadlock), and it works on both backends. `migrations/baseline/*.sql` is frozen: a schema change is a new migration on top, never an edit to it.
- A per-column type difference between the two schema dumps is not automatically drift — a backend-conditional migration makes them legitimately differ (none does now: the `20260207223000_fix_attachments_media_id_type` migration converted `attachments.mediaId` on PostgreSQL only, and the `20261012100000_attachments_media_id_integer_sqlite` migration did the same on SQLite). Read the migration before asking for a regeneration.
- SQLite cannot change a column's type in place, so a migration that does rebuilds the table in one transaction (the `20261012100000_attachments_media_id_integer_sqlite` migration, in v1.192.34's `migrations/`, is the pattern): rename the old table, create the new one with the original definition (backtick-quoted, so the schema dump keeps its style) and the new type, copy the rows through an explicit conversion, drop the old table and re-create its indexes from their stored definitions. It first checks that no table references the one it drops, because dropping a referenced table runs the foreign key actions of its children, and it fails, rolling back, if the row count changes. Its test (`attachmentsMediaIdIntegerMigration.test.ts`, in v1.192.34) pinned the column type, the copied values, the indexes and `down`; a new rebuild needs the same test. It re-creates indexes only: the rename moves the table's triggers to the old table and repoints views that name it, so the drop deletes those triggers and breaks those views — a rebuild of a table that has either must re-create them from their stored SQL too (or refuse, as this one does, for a referenced table, a trigger or a view). A rebuilt table sits at the end of `migrations/schema.sqlite.sql`, where its `CREATE TABLE` and indexes are re-emitted.
- Better-auth plugins are only registered once their required tables exist in a migration; admin/dashboard plugins are gated with explicit access control.

#### Kysely

Every query the app runs goes through Kysely, on a connection Kysely owns (`createDatabaseConnection` in `lib/database/connection.ts`). Migrations run on Kysely too. Everything that runs migrations or asks which ones a database has goes through `lib/database/migrate` (`migrateToLatest`, `migrateDown`, `getMigrationStatus`, `getAppliedMigrationNames`, `getKnownMigrationNames`): `yarn migrate` (`scripts/database/migrate.ts`), the facade's `migrate()` and the production archive's restore. It runs Kysely's `Migrator` on the caller's Kysely (the root instance of a normalising connection; it refuses a transaction) over the static map in `migrations/index.ts`, records them in `kysely_migration`, and runs each migration in its own `inTransaction` unless the module exports `config = { transaction: false }`, so a migration takes the `trx` it is given and the root instance is refused inside it like anywhere else. On PostgreSQL the lock is the migrator's advisory lock; on SQLite, where the migrator's lock is a no-op, `lib/database/migrate` takes the lock row in `kysely_migration_lock` around the run, refuses a second run (another process, or a concurrent call in the same one) while it is held, and `yarn migrate:unlock` releases it after a killed run. Unordered migrations are allowed: one merged with an older timestamp than one already applied still runs. The first migration, `20261014000000_baseline`, is the Knex handover (`lib/database/migrate/baseline.ts`; see [Upgrading past the Knex handover](#upgrading-past-the-knex-handover)); the Knex migrations before it ran in v1.192.34 and earlier releases, and this checkout does not have them. The app logs an error at startup when migrations are pending or the database would be refused (`lib/database/migrate/startupCheck.ts`), and starts anyway. The check reads through `lib/database/migrate/status.ts`, which compares the database against the names in `migrations/names.ts` and loads neither the migrator nor a migration module, and `next.config.ts` keeps `migrations/` out of the standalone output (`outputFileTracingExcludes`): the server never runs a migration. Outside the facade, the better-auth adapter (`lib/services/auth/kyselyAdapter.ts`) runs on Kysely through `getKysely()` (`lib/database/index.ts`, the facade's own Kysely instance), and so do the operator scripts under `scripts/` (see the **Operator scripts run on Kysely too** bullet below). `backup/productionArchive.ts` runs on Kysely through `openScriptDatabase` with results not normalised (see [How the database travels](#how-the-database-travels)). Routes and guards never do: `OAuthGuard` reads the bearer token with `getOAuthAccessTokenByHash`, the token endpoint's PKCE preflight asks `isOAuthClientPKCERequired` and its Basic-auth translation asks `getOAuthClientTokenEndpointAuthMethod`, `POST /api/v1/apps` throttles with `countRecentAppRegistrations` and inserts with `createOAuthClientRegistration` (`lib/database/domains/oauth/queries.ts`), `POST /api/v1/actors/switch` calls `setSessionActorIdByToken` and `GET /api/v1/passkeys` calls `getAccountPasskeys` (`lib/database/domains/account/`). A new route or guard that needs a query adds a named query to its domain and calls it on the `Database` it is given (or `getDatabase()`), the way these do.

- **Domain code is Kysely.** A domain lives in `lib/database/domains/<name>/` as plain query functions `(db: Db, params) => …` (`Db` is the root Kysely instance or a transaction), with its parameter types in `types.ts` and its query object (`likeQueries`, …) in `queries.ts`. `getSQLDatabase(db, { migrate, destroy })` (`lib/database/getSQLDatabase.ts`) binds each query object to the root Kysely instance with `bindDb(() => db, queries)` and spreads them into the facade under the `Database` method names; besides that it only provides `migrate()` and `destroy()`, which run the options it is given (`migrate()` throws without one). A new domain adds its query object there and its interface to `Database` (`lib/database/types.ts`). `lib/database/domains/like/` is the worked example. A domain's tests sit beside its code (`lib/database/domains/<name>/*.test.ts`, with the helpers only that domain uses next to them); tests of the facade or of several domains sit in `lib/database/`, test helpers several domains share in `lib/database/testing/`, and utilities several domains share (`getCompatibleTime`, `isUniqueConstraintError`, the counter keys, …) in `lib/database/utils/`.
- **Transactions go through `inTransaction(db, fn)`** (`lib/database/kysely/`), which reuses the transaction it is given or opens one; `isInTransaction(db)` tells the two apart. Pass the `trx` it hands you to every query inside it. A query that turns its own failure into a return value (for example `replayQueueJob` returning `false`) rethrows instead when it runs inside a caller's transaction, so that transaction does not commit half the change.
- **The connection is `createDatabaseConnection(config, { sqlcommenter })`** (`lib/database/connection.ts`), on Kysely's own SQLite and PostgreSQL dialects. It returns `{ backend, db, destroy, onQuery, onQueryEnd, pendingAcquires, executeScript }`, and nothing connects until the first query. The app opens one (`lib/database/index.ts`, with `sqlcommenter` on), and so do `openScriptDatabase()` (`lib/database/scriptDatabase.ts`), `scripts/maintenance/generateDatabaseTypes.ts` and `createTestDatabase`. On SQLite it opens better-sqlite3 and serialises every statement on its one connection, binding a `Date` as epoch milliseconds and a boolean as 0/1, the form the stored rows already have. On PostgreSQL it opens a node-postgres pool: `pool.min`/`pool.max` from the configuration (2 and 10 when `pool` is absent; the `ACTIVITIES_DATABASE_PG_POOL_*` variables default to 1 and 5), a query waits up to `acquireConnectionTimeout` milliseconds (60 000 unless set) for a free connection and then fails with `timeout exceeded when trying to connect`, an idle connection is closed after 30 seconds, `application_name` defaults to `Activities.next`, and a connection the server drops (a restart, `pg_terminate_backend`) is logged and replaced on the next query instead of crashing the process. With `sqlcommenter` on, every statement, `begin` and `commit` included, ends with the active span's `/* traceparent='…' */` comment (`lib/database/sqlcommenter.ts`) for Cloud SQL Insights. `onQuery` and `onQueryEnd` report each statement `{ sql, bindings, connection }` before it runs and again with `durationMs` (and `error`) after; a throwing `onQuery` listener fails the statement, which is how the tests refuse one. `destroy()` closes the pool or the SQLite file, and later queries fail with `driver has already been destroyed`, even when nothing had connected yet. `executeScript(sql)` runs a multi-statement script (the schema dumps): the stock PostgreSQL driver returns no rows for a multi-statement query, so run one statement per query everywhere else.
- **Operator scripts run on Kysely too.** A script that uses the app's connection (`getDatabase()`) gets its Kysely instance from `getKysely()` in `lib/database/index.ts`: the facade's own pool, which `database.destroy()` closes. A script that opens a connection of its own calls `openScriptDatabase(getConfig().database)` from `lib/database/scriptDatabase.ts` and closes the pool with the `destroy` it returns on every way out (`fixAttachmentUrls.ts` and `cleanupMediaStorage.ts` in a `finally`). Both return plain Kysely, so a script's query is written like a domain's (timestamps read as epoch milliseconds and written as `Date`, booleans as booleans). Give a script function that needs the database a `db: Db` parameter instead of reaching for the accessor, so its test passes `createTestDatabase().db` and seeds the real schema. Prefer a facade method or a domain query when one already does the job; write the query in the script when it is only the script's.
- **Never use the root instance inside a transaction of the same database.** A root query inside `inTransaction`'s callback would need a second pooled connection (a deadlock on SQLite's single connection) and would run outside the transaction on PostgreSQL; it throws `TransactionScopeError` (`lib/database/kysely/guard.ts`) at once instead, on both backends. The guard follows async context, so it also refuses work started without `await` inside the callback (for example `void getDatabase().isActorLikedStatus(…)`), and an instance derived from the root one (`withPlugin`, …) is refused too; another database, and other requests running while the transaction is open, are not. Don't start detached (un-awaited) database work inside a transaction; run it after the transaction resolves. The guard only knows the transactions `inTransaction` opens, so application code opens transactions with `inTransaction` only: `db.transaction()`, `db.startTransaction()` and `db.connection()` are allowed only in `lib/database/kysely/`, the connection and the `holdTransaction` test helper, which `lib/database/kysely/transactionCallSites.test.ts` checks. `inTransaction` takes the isolation level and access mode of the transaction it opens (`{ isolationLevel: 'repeatable read', accessMode: 'read only' }` for the production archive's export snapshot), and refuses them when `db` already is a transaction.
- **Results are normalised by the connection** (`lib/database/kysely/normalize.ts`, pinned value by value on both backends by `normalizeGolden.test.ts`): timestamps read as epoch milliseconds, int8/numeric as numbers, booleans as booleans and JSON parsed, on both backends, so domain code needs no `getCompatibleTime`/`getCompatibleJSON` shims. SQLite expression columns (`count(*)`, `max(…)`) have no declared type and are converted in the domain mapper. Write timestamps as `Date`, compare timestamp columns only through `timestampValue()` (the branded `EpochMs` stops bare numbers, which PostgreSQL rejects, but not read-back values, which must also go through `timestampValue()`), and write JSON as a `JSON.stringify`'d string. The one connection that skips this is the production archive's (`normalizeResults: false` on `createDatabaseConnection` / `openScriptDatabase`), which reads and writes rows as the drivers read them, with PostgreSQL dates and timestamps as the server's text in ISO style and UTC (see [How the database travels](#how-the-database-travels)).
- **A SQLite timestamp column can hold epoch milliseconds or zone-less UTC text, and the query reads both as the same instant.** A `Date` written through the driver (what better-auth's adapter writes, for example `passkey.createdAt` and `oauthAccessToken.expiresAt`) is stored as epoch milliseconds, while a column default (`CURRENT_TIMESTAMP`) stores `YYYY-MM-DD HH:MM:SS` UTC text. A route or guard therefore takes a timestamp from a domain query (`getOAuthAccessTokenByHash`, `getAccountPasskeys`: epoch milliseconds) and never parses the stored value itself; `oauthRouteQueries.test.ts` and `accountRouteQueries.test.ts` pin both storage forms.
- **Put dialect-specific SQL in `lib/database/kysely/dialect.ts`** and use Kysely's `sql` tag for it there, rather than branching in a domain (for example `forUpdate()` and `forShare()`, which are no-ops on SQLite where Kysely would emit `for update` / `for share`). On a join, pass `forUpdate(db, query, 'medias')` to lock only that table's rows (`for update of "medias"`); without it PostgreSQL locks the rows of every joined table.
- `jsonText(db, column, ...path)` in `dialect.ts` reads a string property of a JSON column (`json_extract` on SQLite, `::jsonb ->> key` on PostgreSQL), NULL when the column or the property is missing; more than one key reads a nested property (`jsonText(db, 'medias.originalMetaData', 'upload', 'state')` is `$.upload.state` on SQLite and `::jsonb -> 'upload' ->> 'state'` on PostgreSQL). The keys are spliced in as literals, so they must be fixed property names. `jsonFlagIsTrue(db, column, key)` checks for JSON `true`, and `jsonFlagIsNotFalse(db, column, key)` matches anything other than an explicit JSON `false` without throwing on NULL, scalar, or, on SQLite, malformed JSON (used by `isActorDiscoverable` in `lib/database/kysely/visibility/discoverable.ts` for both `getLocalMastodonActors` and `getFriendsOfFriendsSuggestions`, before `LIMIT`/`OFFSET`; a remote actor's own `discoverable` is stored by `getPersistableProfile`, absent counting as on).
- `fullTextMatch(db, query, tokens)` in `dialect.ts` keeps the `search_documents` rows whose text contains every token as a word prefix: SQLite joins the FTS5 table `search_documents_fts` on `rowid` and matches `token*`, PostgreSQL matches the `to_tsvector('simple', "documentText")` expression the GIN index is built on, so keep the two spellings in step with the index migration.
- `normalizedHashtagName(db, column)` in `dialect.ts` is a stored hashtag name without its leading `#`s, lowercased (`ltrim` on SQLite, `trim(leading '#' from …)` on PostgreSQL), so `#name` rows and legacy bare `name` rows group as one name. It reads a key `normalizeHashtagSearchName` already folded; SQL never folds a typed name.
- `attachments.mediaId` and `medias.id` are both integers on SQLite and PostgreSQL (the SQLite column was a `varchar` until `20261012100000_attachments_media_id_integer_sqlite`), so the gallery joins them directly through `galleryMediaIdRef` (`lib/database/kysely/visibility/galleryMedia.ts`) and SQLite probes `attachments_mediaId_idx` (`galleryMediaQueryPlan.test.ts` reads the plans of the scope and of every gallery statement that compares the two). The domain still carries media ids as strings, like `Media.id`: `toAttachment` stringifies the integer on the way out and `createAttachment` / `updateNote` turn the id back into a row id with `toAttachmentMediaId` on the way in.
- `hashtagsOnPublicStatuses(db)` (`lib/database/domains/search/hashtags.ts`) selects the hashtag rows of publicly addressed Notes and Polls joined to their status; hashtag search, featured tags and trends all build on it so they count the same rows.
- `potentiallyReadableStatus(db, eb, viewerId)` (`lib/database/kysely/visibility/potentiallyReadable.ts`) is the statuses a viewer may be able to read; `visibility.test.ts` pins what it selects for each viewer over one seeded set of statuses.
- `isLocalActor` (`lib/database/kysely/visibility/localActor.ts`) is "this actor is local": a non-null, non-empty `privateKey` — never a hand-written `privateKey is not null`, because legacy rows store `privateKey = ''` for remote actors. In JS the test is `Boolean(actor.privateKey)`, never `actor.privateKey !== ''`: the row mapper drops the field when falsy, so that comparison is always true and filters nothing.
- `countableActivity(eb, { forDeviceLink })` (`lib/database/kysely/countableActivity.ts`) is the activities every fitness rollup counts: the gear rollups, the fitness overview reads and the cached route aggregates (`countFitnessFileRoutesIntersecting`, `getFitnessFileRouteBounds`) all filter with it. `countableActivity.test.ts` checks the predicate against the rule written out in JavaScript, so change both together.
- `actorVisibleStatusIds(db, actorId, audience)` (`lib/database/kysely/visibility/actorVisible.ts`) is the ids of an actor's statuses an audience may see, or `null` for the owner's unfiltered view. `getActorStatuses`, `getAttachmentsForActor`, `getActorHasFitnessData` and the gallery scope `galleryMediaScope` use it. `actorVisible.test.ts` pins what it selects for every audience. `actorVisibleRecipientIds(actorId, audience)` (same file) is the recipient list behind it, for a Note or Poll only (an Announce's readability follows its boost chain); `getRepliesTabStatusIds` reads it to walk only through ancestors the audience may read.
- `sameActorReplyParentMatches({ parent, child, actorId })` (`lib/database/domains/status/replyParent.ts`) is the one "this reply's parent is the same actor's status" rule, as its two match forms (parent by id, or by `urlHash` and url). `getActorStatuses`' `excludeReplies` turns each into an EXISTS; `getRepliesTabStatusIds` (`repliesTab.ts`, the profile's Posts/Replies split) joins on either form in a recursive CTE that takes one step past `SELF_CHAIN_DEPTH_CAP`, with a `UNION` recursive step (never `UNION ALL`: a reply matching two parents would double the rows per step). `repliesTab.test.ts` runs it on both backends, including an id/url ladder that pins the row count.
- `galleryMediaScope(db, actorId, audience, options)` (`lib/database/kysely/visibility/galleryMedia.ts`) is the gallery's visibility rule. Every gallery read in `lib/database/domains/gallery/` goes through it, the album reads (`albums.ts`) on their `gallery_album_items` join with `{ requireInGallery: false }`; `galleryMediaEquivalence.test.ts` checks that join selects the same media as a plain read of `medias` under both option sets for the owner, other and unknown actors and every combination of the viewer flags.
- The list timeline's predicates are in `lib/database/kysely/visibility/` too: `listEligibleStatus` and `listRepliesPolicyAllows` (`listEligible.ts`), `withoutBlockedOrMutedAuthors` (`blockMute.ts`) and `selectFollowTargetActorIds` (`followTarget.ts`, whose `forShare` option locks the follow rows on PostgreSQL through `forShare()`), and the home feed's `notFromExclusiveListMember` (`exclusiveLists.ts`). `visibility.test.ts` pins what each selects for each viewer, owner and replies policy over the same seeded statuses.
- `publiclyReadableStatus(db, eb)` (`lib/database/kysely/visibility/publiclyReadable.ts`) is "this status is publicly readable", correlated to the outer `statuses` row; the local public timeline, the reply feed and count (`getStatusReplies`, `getStatusRepliesCount`) and the actor feed (`getActorStatuses`) read through it. Its comment records when to use it rather than the set form below.
- `publiclyReadableStatusIds(db, targetStatusIds)` (same file) is the set form: the publicly readable ids among a target set (a query selecting one `id` column), from one recursive CTE (`publicly_readable_statuses`) seeded with the whole set. `getRebloggedBy` and `getActorStatusesCount` use it, for the reasons recorded there. `publiclyReadable.test.ts` runs both forms over the same rows, including a target set of Announces, and `statusReadableSql.test.ts` pins their compiled SQL (the inlined `'Announce'` in the chain pointer, one pointer equality per hop, `UNION` rather than `UNION ALL`).
- Keyset cursors go through `pastKeyset(eb, cursor, op, tieBreakerColumn)` (`lib/database/kysely/keyset.ts`). A cursor read back from a row whose `createdAt` may be NULL, or one with no tie-breaker (the list timeline's fallback to a purged row's status), goes through `pastStoredKeyset`: a NULL `createdAt` only reaches the NULL rows past its tie-breaker, and a cursor with neither value matches nothing. The home and direct feeds (and the local public and federated ones) return an empty page for a cursor row with a NULL `createdAt` (`createdAt < NULL` is never true), while `pastStoredKeyset` alone would return the other NULL rows past its tie-breaker. Such a feed therefore also needs the `hasNullCreatedAt` guard in front of it (`lib/database/domains/timeline/queries.ts`), which returns an empty page for such a cursor before `pastStoredKeyset` runs.
- **The conversation, list and timeline domains take their status hydration injected, and call it only outside their own transactions.** The direct conversation domain hydrates statuses through the status facade: `getSQLDatabase` binds `createConversationQueries(statusDatabase)` (`lib/database/domains/conversation/queries.ts`), and only the reads call `getStatusesByIds`, after their queries, never inside `syncDirectConversationForStatus` or `markDirectConversationRead`'s transaction (a call on the root instance there would trip the transaction guard). The list and timeline domains take `getStatusesByIds` the same way (`createListQueries`, `createTimelineQueries`), called after the feed rows are read and never inside `createTimelineStatus`'s transaction. The status reads run on the root instance, through `bindDb(kysely, statusQueries)`. Any other domain that needs another domain's queries imports its functions instead: the follow domain calls the actor domain's `getActorFromId` and its pure `getActor` row mapper, and the list domain its `getMastodonActors`.
- **The status domain is Kysely.** Its lookups, poll reads, hashtag reads, pins, the favourited-by and reblogged-by pages, its writes (the note, poll and announce creates in `writes.ts`, the edits in `edits.ts`, the tag writes and hashtag counters in `hashtags.ts`, and the poll votes in `polls.ts`), its reads and hydration (the reply and actor feeds, `getStatusesByIds` and the counts in `reads.ts`, `getStatus` and row hydration in `hydration.ts`, the edit history in `history.ts`) and its deletions (`deleteStatus`, `deleteStatusWithQueueJob` and `deleteStatusEditHistory` in `deletion.ts`) are in `lib/database/domains/status/`, and `getSQLDatabase` binds them with `bindDb(…, statusQueries)`. A status deletion runs in one `inTransaction`: the reply tree (at most 100 reply levels, else it throws before writing), the counters it moved, every row keyed on the deleted statuses, the `lastStatusAt` recompute behind the actor row lock, the search documents and the status counters, and for `deleteStatusWithQueueJob` the queue job, only when something was deleted; the affected hashtags' search documents are refreshed after it commits, best effort. The actor purge `deleteActorData` (`lib/database/domains/actor/deletion.ts`) is one `inTransaction` the same way, ending with the actor row and its search document. The lookups, hashtag reads and writes take their hydration as an argument: `statusHydrationFor(db)` binds this domain's `getStatus`, `getStatusesByIds` and `hydrateStatusRow` (kept off the facade) to the same `db`, so their tests can record what they hydrate. They call it after their own queries, never inside a transaction: `updateNote` and `updateNoteVisibility` read the status they rewrite before their transaction, every edit returns its status hydrated after its transaction commits, `createAnnounce` reads the boosted status before and after its transaction, and a create that lost a race on the status id hydrates the winner's row after its failed transaction (the other creates build the status they return from what they wrote). Hydration bound to the root instance and called inside a transaction is refused by the transaction guard (`TransactionScopeError`, `lib/database/kysely/guard.ts`), since it would need a second pooled connection and run outside the transaction, so a transaction that ever needs a hydrated status has to hydrate through its `trx` or after it commits.
- **Kysely supports better-sqlite3 and pg only, and so does the app.** `lib/config/database.ts` refuses any other client (`mysql`, `mysql2`, `sqlite3`, `pg-native`) when the configuration is read, and `createDatabaseConnection` refuses it again, naming the driver, so a misconfiguration fails at startup instead of on the first like query.
- Counters go through `lib/database/kysely/counter.ts` (one atomic upsert per adjustment, `setCounterValue` to overwrite one, `getCounterValues` for several ids in one statement, `deleteCounterValue` and the chunked `deleteCounterValues` to drop them). The row keys (`CounterKey`) and `parseCounterValue` are in `lib/database/utils/counter.ts`.
- Hour-bucket counters (`bucket:<type>:<YYYYMMDDHH>` rows with a `bucketHour`) go through `incrementBucket` and `getBucketStats` in `lib/database/kysely/counterBucket.ts`.
- **Big `IN` lists and multi-row inserts go through `lib/database/kysely/inList.ts`** (`selectInChunks`, `insertInChunks`, and `getWhereInBatchSize`, `getInsertBatchSize` and `chunkArray` for a loop of your own), so one statement stays under SQLite's 999 bound values (`SQLITE_MAX_BINDINGS`).
- **A statement whose failure the code catches inside a transaction (a unique violation to skip) runs in `inSavepoint(trx, fn)`** (`lib/database/kysely/savepoint.ts`). PostgreSQL aborts the whole transaction when any statement fails, SQLite does not, so a bare `try`/`catch` passes the SQLite run and breaks every later statement on PostgreSQL.
- **Delete sessions through `deleteSessionsWithTokenDetach(db, scope)`** (`lib/database/domains/account/sessions.ts`) rather than a bare `deleteFrom('sessions')`. It nulls `sessionId` on the OAuth access and refresh tokens of the doomed sessions first (the columns reference `sessions.id` with no `ON DELETE` action, so PostgreSQL refuses the delete otherwise) and keeps both steps in one transaction, locking the matched session rows `FOR UPDATE` on PostgreSQL (a no-op on SQLite) so a concurrent OAuth exchange's token insert either commits before the lock and is detached, or blocks and fails its own foreign key instead of breaking the delete. The better-auth adapter's `delete`, `deleteMany` and `consumeOne` on sessions go through it too (sign-out, session revocation and expired-session cleanup); it works in `SESSION_ID_CHUNK_SIZE` chunks, and `sessionTokenDetach.test.ts` pins the rows it leaves behind across a chunk boundary. `rejectPendingAccount` (moderation domain) goes through it too, and drops the account's OAuth grants before deleting the account row (their `userId` references `accounts.id` with no `ON DELETE` action). It revokes those grants while the account's `actors` rows still exist, because `revokeAccountOAuthTokens` also matches a grant by `referenceId` against a subquery over them, and it nulls `oauthClient.userId` for the account before the delete (that column references `accounts.id` with no `ON DELETE` action either, so an account that registered an app could not otherwise be deleted on PostgreSQL).
- **Username lookups go through `findActorRowByUsername` in `lib/database/kysely/usernameMatch.ts`**: the exact `(username, domain)` row first, then the `lower(username)` arm (backed by the functional index) ordered by `createdAt, id`. It has no MySQL branch, since Kysely runs on better-sqlite3 and pg only. It serves both `getActorFromUsername` and `isUsernameExists`.
- The viewer's own follow row is read with `getViewerFollow`
  (`lib/services/getViewerFollow.ts`) on **read** paths — it is
  `cache()`d, so a profile render resolves it once instead of once per call site
  — and with `database.getAcceptedOrRequestedFollow` everywhere else. Its
  arguments are positional because `cache` keys on argument identity; an options
  object memoizes nothing. Never route a **mutating** route's own pre-mutation
  read through it: follow, unfollow, block and follow-request
  authorize/reject read the row, change it, then report the result, so a value
  cached from before their write would describe the state they replaced.
- The local public timeline passes local actor ids in as literal values and must
  not join `actors`. Joining on that unique key collapses the planner's estimate
  and loses `LIMIT` early termination at every page size once the `<> ''`
  predicate is present (on a local seed matching production's shape, 176
  buffers vs ~16,700 at a page of 30, and the join is no better at 23). The id
  fetch carries an explicit `LIMIT` of one past what the query can bind — it
  runs on an anonymous path, which is why the bound is required, not what
  supplies it.
- Cursor-based pagination: pass the raw cursor row (with its stored
  representations, e.g. a `Date`) to the query builder's cursor helper rather
  than pre-normalizing it (e.g. to a millisecond `number`), so it matches the
  column's backend representation. When resolving a cursor record by id, don't
  filter the lookup by mutable status fields (`pending`, `requested`, …) — the
  row must still resolve if its status changed between page requests.
- Mastodon pagination: `since_id` and `min_id` are not interchangeable —
  `since_id` returns the newest band above the cursor (descending), `min_id` the
  oldest band immediately after it (ascending, then reversed). Order each query
  accordingly.
- Idempotency-key storage uses `.onConflict().ignore()`, not `.merge()`, so the
  first stored resource id is preserved when a request is retried. On
  `POST /api/v1/statuses`, the key and its normalized request `contentHash` are
  claimed atomically inside the `createNoteWithResult` / `createPollWithResult`
  transaction (`recoverFromDuplicateInsert` resolves a concurrent unique-key
  collision back to the winning status, throwing `IdempotencyConflictError` on a
  hash mismatch or `IdempotencyDeletedError` if the status was deleted);
  `deleteStatus` leaves `idempotency_keys` rows intact so retries of a deleted
  status answer `410 Gone`, while `discardUnpublishedStatus` (a create whose
  completion steps failed before its federation job was queued) deletes the
  status and its key in one transaction, so the retry creates it afresh. The
  discard deletes the key only while it is still `pending` and otherwise keeps
  the post, because a retry has taken the key over and sent it. It does not
  decrement hashtag counters: a create counts its hashtags only after its
  completion steps (just before the publish), so a discarded status's were
  never counted. A retry that reads the key, then finds its status gone,
  re-reads the key (as does a lost unique-key claim) and answers `410` only if
  the key still names that status; otherwise the create was discarded in
  between and the retry may create the post afresh.
  `idempotency_keys.state` (`pending` from the claim, `publishing` while a
  request waits for the queue, then `publish_failed` or `complete`; `complete`
  by default for rows written before the column)
  is what lets a retry tell a finished create from one whose publish failed,
  which it re-queues under the same job id (`getHashFromString(statusId)`), and
  from one still running in another process (`409` while a `pending` key is
  younger than `IDEMPOTENCY_PENDING_STALE_MS`, 60 seconds, by its `createdAt`,
  or a `publishing` key by its `stateChangedAt`; after that it is treated as
  `publish_failed`). Whoever queues the job first takes the key with one
  conditional `UPDATE … SET state = 'publishing', "stateChangedAt" = now`
  (`claimIdempotencyKeyPublish`, checked through `numUpdatedRows`): the create
  from `pending`, a retry from `publish_failed`, from a stale `pending` or from
  a stale `publishing`. The key moves to `complete` only once the queue has
  accepted the job, and to `publish_failed` when it refuses, each only while
  it is still `publishing` (so a late answer from a request a retry took the
  key over from is rejected once the retry has answered; a late `publish_failed`
  that lands while the retry is itself `publishing` still matches and leaves the
  key `publish_failed`, so the next retry re-queues the same job id, with the
  deduplication described below); when either write
  fails the key stays `publishing`, and a retry re-queues the same job id once
  that is 60 seconds old. So of the create and its retries one queues the job
  at a time. QStash (whose deduplication id is the
  job id) and the database queue (`onConflict(id).doNothing()`) also
  deduplicate a re-queue; **Cloud Tasks and the inline NoQueue (Vercel with no
  queue configured) do not**: Cloud Tasks tasks carry no name, and NoQueue runs the whole
  `SendNoteJob` inline on every publish. So a re-queue after a
  `publish_failed` whose job was in fact accepted (on NoQueue, one that failed
  part-way through its fan-out) can run `SendNoteJob` twice for the same status
  and deliver the same `Create` (same object id) twice, which receiving servers
  drop as a repeat. Crash caveats: a process that dies after the key claim
  and before its publish claim leaves a `pending` key behind, and a
  retry 60 seconds later sends that post as it was left, which may lack the
  completion steps the crash skipped. That retry only re-queues the federation
  job: the steps after the publish (the quote request, notifications and their
  alerts, link preview sync) never run for the recovered post, and are not
  re-run because a create that got further would notify twice. Hashtag
  counters run before the publish, so they are counted unless the process died
  before reaching them. A process that dies after taking the key to
  `publishing` leaves it there, and a retry 60 seconds later re-queues the
  same job id. What remains is a queue that accepted the job but whose answer
  never reached the process, or a publish that outlasts 60 seconds (on NoQueue,
  a slow inline fan-out): a stale retry then queues the same job id again,
  which QStash and the database queue drop and Cloud Tasks and NoQueue run a
  second time. A post kept
  because a retry took its key over while its own completion step was failing
  never had its hashtags counted, and its later deletion decrements them. The
  key row is stamped with the
  request time, not the status's (possibly backdated) `createdAt`;
  `deleteExpiredIdempotencyKeys`, run by the actor-deletion sweep, deletes keys
  older than 7 days (`IDEMPOTENCY_KEY_TTL_MS`), and `deleteActorData` deletes an
  erased actor's keys.
- **`deleted_attachment_media` holds a 7-day redraft mapping (`DELETED_ATTACHMENT_MEDIA_TTL_MS`).**
  Before `deleteStatus` removes `attachments` rows, it records `attachmentId -> mediaId`
  for attachments with a non-null `mediaId` owned by the deleting status's author
  (`onConflict('attachmentId').doNothing()`) and prunes rows older than 7 days
  via `timestampValue()` in the same transaction. `getDeletedAttachmentMediaIds`
  filters to the caller's `actorId` and `createdAt >= cutoff`, and
  `deleteActorData` deletes all rows for an erased actor so no mapping outlives
  its owner.
- **`remote_signature_schemes` holds a 7-day per-host outbound signature scheme (`REMOTE_SIGNATURE_SCHEME_TTL_MS`).**
  `signedActivityPubRequest` writes a row only for an inbox delivery: when its
  Knock 2 learns or flips a normalized host's scheme (`cavage` or `rfc9421`),
  or when its Knock 1 works with a scheme only the process cache knew. It
  refreshes `expiresAt` at most once every 24 hours
  (`REMOTE_SIGNATURE_SCHEME_REFRESH_INTERVAL_MS`) when a stored scheme answers
  2xx on a same-host Knock 1 of an inbox delivery. A 5-minute
  in-process LRU (`SIGNATURE_SCHEME_CACHE_TTL_MS`, 2048 hosts) caches both hits
  and negative misses in front of the table, and
  `deleteExpiredRemoteSignatureSchemes`, run by the maintenance sweep in
  batches of 500 (up to 10 per pass), prunes expired rows. Rows come only from
  our own inbox deliveries (`persistScheme: true` in `deliverActivityJob` and
  `postActivityToInbox`); fetches whose target remote content chose (the inbox
  guard's pre-verification key fetch, forwarded objects, quotes, lookups) learn
  into the process cache only, and a `GET` counts only when it returned an
  ActivityPub document after a `401` on its first knock. So the table grows by at most one row per host we
  deliver to: a stranger cannot add rows by sending unverified input, though
  a verified remote whose actors advertise inboxes on many hosts still adds one
  row per host it gets deliveries on (pruned after 7 days).
