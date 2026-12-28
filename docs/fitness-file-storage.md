# Fitness File Storage and Processing

This document describes the current fitness file upload, processing, display, and import pipeline in Activity.next.

## Overview

Users can upload `.fit`, `.gpx`, and `.tcx` activity files. Fitness files use the same account-level storage quota as regular media and can be stored on the local filesystem, S3, or any supported S3-compatible object storage.

After a file is attached to a status, the background processor parses activity data, stores metrics on the `fitness_files` row, generates a route map when GPS data is available, populates a pre-parsed route data cache (`fitness_file_route_data`) used to render status detail maps and analysis charts without re-downloading or re-parsing source files, stores the activity's best efforts (`fitness_best_efforts`) for the Records page, and queues route heatmap cache jobs.

Imports for an account with an active move or redirect still store and process fitness files, so the owner can see them in fitness lists and activity detail, with their gear and heatmap data. They retain a local backing status because processing and detail links require a `statusId`, but its recipients are empty: it is not inserted into timelines, federated as an ActivityPub `Create`, or announced with an import completion notification. The status is marked `createdWhileMoved` (stored in the status content blob, preserved through text edits), which is what distinguishes it from an ordinary `direct` import status — direct visibility with no mentions also addresses nobody, so empty recipients alone cannot identify these statuses. Clearing the redirect does not publish these statuses: a text edit keeps them hidden, and only a visibility change whose audience differs from the current one clears the marker and makes them ordinary posts that merge with later imports like any other. Choosing `direct` on a still-hidden status with no mentions is the same audience and keeps it, so the status stays isolated; a change to `direct` clears the marker only when the status had another audience before, or when mentions are added. A later import whose recording overlaps one of these marked statuses creates a separate published status instead of merging into the still-hidden one (`isIsolatedFromFitnessImport` in `lib/jobs/fitnessImportIsolation.ts` is the single rule, applied by the import job; the Strava job passes every overlap candidate through to it). A Wahoo revision of an already-imported workout is not a new recording: it stays on its existing status across the move boundary instead of being isolated into a new one. An unmarked status — including a `direct` import from an account that never moved — merges as before, so two direct imports of one ride stay one post and a later public import of a ride the user kept private attaches to the existing direct status rather than creating a public one. A Strava activity with no exportable file also skips its fallback note while the account is moved. Imports for accounts without a move keep their configured post visibility and normal publication behavior.

### Wahoo cloud imports

Wahoo is an independent fitness connection alongside Strava. In **Fitness → Wahoo**, enter the alphanumeric client ID, confidential client secret, webhook token, application environment, and default post visibility from a Wahoo developer application. The client secret and webhook token are encrypted at rest and are never returned to the browser; webhook lookup uses a secret-keyed digest rather than a reusable plaintext hash. Leaving a saved secret field blank preserves it. The application must request `user_read`, `workouts_read`, and `offline_data`; `power_zones_read` can remain enabled but is not needed for workout import. Use these exact registered URLs for the deployed host:

- OAuth redirect: `https://<host>/api/v1/settings/fitness/wahoo/callback`
- Webhook: `https://<host>/api/v1/webhooks/wahoo/`

Save, then select **Connect Wahoo** to authorize. The Wahoo user ID is checked against every webhook, along with the supplied webhook token. Automatic imports and date-range history imports require a durable queue (the default database queue, QStash, or Cloud Tasks); the inline `NoQueue` backend (Vercel with no queue configured) cannot safely acknowledge or retry webhook work. The database queue's jobs run in the app process, or in its optional worker process. A webhook returns HTTP 200 only after its import has been stored and queued. The settings page shows recent failures and supports per-workout retry; history import supports progress, cancellation, and retry. Workouts whose summaries have no FIT file remain visible as unsupported and can be retried when Wahoo supplies one.

Downloaded FIT files pass the same parser, storage, overlap merge, privacy, map, gear, and post pipeline as direct uploads. Wahoo and Strava import under one actor-level lock, so recordings of the same activity can share one post. If a Wahoo FIT recording has a route or a richer format than the existing primary file, it becomes the primary data source; a newer revision of the same Wahoo workout replaces its earlier primary file. When a newer summary carries an identical FIT file, the existing fitness file is reused without creating duplicate records or re-attaching files. A repeated provider event does not create another post or completion notification, and importing an updated source file keeps existing post text and visibility. Historical imports do not send completion emails or federation Create messages. Disconnecting Wahoo cancels its active history import and erases the stored Wahoo credentials; local files, posts, and workout identity tombstones remain. Wahoo-side deauthorization actions configured in its developer portal are not invoked by this local disconnect.

If processing a promoted Wahoo file must be retried, its prior generated route map stays attached until the replacement is stored or the current privacy settings require its removal. Cancelling a history import remains terminal for that run even if an in-flight page fetch finishes afterward; retry starts it explicitly.

## Configuration

Fitness storage is configured in `lib/config/fitnessStorage.ts`.

- `ACTIVITIES_FITNESS_STORAGE_TYPE` - Storage type: `fs`, `s3`, or `object`
- `ACTIVITIES_FITNESS_STORAGE_PATH` - Local filesystem path
- `ACTIVITIES_FITNESS_STORAGE_BUCKET` - S3 bucket name
- `ACTIVITIES_FITNESS_STORAGE_REGION` - S3 region
- `ACTIVITIES_FITNESS_STORAGE_HOSTNAME` - Optional public hostname/CDN used to serve fitness files
- `ACTIVITIES_FITNESS_STORAGE_ENDPOINT` - Optional S3-compatible API endpoint for storage operations and presigned uploads
- `ACTIVITIES_FITNESS_STORAGE_PREFIX` - S3 key prefix, default `fitness/`
- `ACTIVITIES_FITNESS_STORAGE_MAX_FILE_SIZE` - Max file size, default 50 MiB
- `ACTIVITIES_FITNESS_STORAGE_QUOTA_PER_ACCOUNT` - Account quota override shared by media and fitness files
- `ACTIVITIES_FITNESS_MAP_PROVIDER` - Map provider for browser maps and static route images: `apple` or `osm`. Missing or invalid credentials for the selected provider fall back to keyless `osm` (MapLibre GL JS + OpenFreeMap tiles); an unset or unknown value (including the removed `mapbox`) is `osm`.
- `ACTIVITIES_FITNESS_APPLE_MAPS_TEAM_ID`, `ACTIVITIES_FITNESS_APPLE_MAPS_KEY_ID`, `ACTIVITIES_FITNESS_APPLE_MAPS_PRIVATE_KEY` - Apple MapKit JS credentials, required when the provider is `apple`

With the `apple` provider, per-activity route-map images are rendered by Apple Web Snapshots. A heatmap embed image may or may not be: a heatmap draws one polyline overlay per segment, and each overlay costs ~145 characters of the ~5,000-character snapshot URL limit, so an input past `MAX_SNAPSHOT_OVERLAYS` is refused before simplification runs. The image path answers that by trying its next-coarsest source rather than giving up — tile geometry first, then the stored blob, which is roughly one polyline per activity — and only falls through to the built-in SVG heatmap renderer when neither fits.

Activity route maps can also receive AI-generated accessibility alt-text descriptions describing the route geometry when `ACTIVITIES_ALT_TEXT_*` is configured at instance level and the actor has enabled **Generate AI route description** under Fitness Settings (`/fitness/privacy`, off by default). Route descriptions describe the shape and key features of the route directly without meta-preambles, and failures degrade gracefully without blocking activity processing or map regeneration. Existing activities can receive descriptions by running **Redraw maps of older posts** from the same page.

See [environment-variables.md](./environment-variables.md) for the full provider reference.

If no fitness-specific storage is configured, the app falls back to the media storage backend with a separate local `fitness` directory or S3 `fitness/` prefix. The fallback needs a usable media storage configuration: if the `ACTIVITIES_MEDIA_STORAGE_*` variable it reads is set but blank, fitness storage is disabled too rather than defaulting to a directory under the application root.

Setting `ACTIVITIES_FITNESS_STORAGE_TYPE` to a non-empty value opts out of that fallback entirely. If it is set but the configuration is unusable — a blank `ACTIVITIES_FITNESS_STORAGE_PATH`/`_BUCKET`/`_REGION`, or an unrecognised type — fitness storage is disabled with a warning naming the variable, rather than silently falling back to the media backend. In that state `scripts/maintenance/cleanupMediaStorage.ts` refuses to run, because it cannot tell which stored objects belong to fitness and would report them all as orphaned media.

## Storage Implementations

- `LocalFileFitnessStorage` (`lib/services/fitness-files/localFile.ts`) stores files on disk.
- `S3FitnessStorage` (`lib/services/fitness-files/S3StorageFile.ts`) stores files in S3 or S3-compatible object storage.
- Both implementations enforce file type, file size, and combined media + fitness quota checks before saving.
- The Strava archive presigned PUT (`S3FitnessStorage.getPresignedForSaveFileUrl`) always stores `application/zip` and signs `Content-Type`, so the browser must send exactly that type. `POST /api/v1/fitness/strava/archive/presigned` accepts the ZIP aliases browsers report (`application/x-zip-compressed`, `application/x-zip`, `multipart/x-zip`, or an empty string) and normalises them to `application/zip`; any other type is a `422`.

## Database Schema

The `fitness_files` table was created by the `20260211210400_add_fitness_files_table` migration and extended by later migrations for async processing, import tracking, activity metadata, and device info.

Important columns include:

- `id`, `actorId`, `statusId`
- `path`, `fileName`, `fileType`, `mimeType`, `bytes`
- `description`
- `processingStatus`
- `isPrimary`, `importBatchId`, `importStatus`, `importError`
- `totalDistanceMeters`, `totalDurationSeconds`, `elevationGainMeters`
- `movingTimeSeconds` — time (seconds) the athlete was actually moving, with stops excluded. Kept separate from `totalDurationSeconds` (elapsed time) so average pace/speed is computed over moving time, matching how Strava reports it. Nullable: records parsed before this column existed, or files with no per-point data to derive it, fall back to elapsed time (historical files can be backfilled with `scripts/fitness/backfillFitnessMovingTime.ts` from `v1.250.44`).
- `activityType` — the sport, stored as a canonical **activity type** (`ride`, `gravel_ride`, `mountain_bike_ride`, `ebike_ride`, `virtual_ride`, `run`, `trail_run`, `walk`, `hike`, `swim`, `training`, `rowing`, `yoga`, `climbing`, `ski`, `skating`, `surfing`, `racket_sports`, `martial_arts`, `team_sports`, `golf`, `other`), not as the raw string the source file carried. Four vocabularies reach the parser — FIT `sport`/`sub_sport` (`cycling`, `gravel_cycling`), Garmin TCX `Sport` (`Biking`), Strava `sport_type` (`Ride`, `GravelRide`, written verbatim into the TCX built for an import) and free-form GPX `<trk><type>` text — so the same ride arrived spelled three ways and everything that GROUPS or FILTERS on the value counted it as three activities: the fitness overview breakdown, the calendar filter, and the per-type route-heatmap cache key. `toActivityData` in `activityData.ts` (`parseFitnessFile.ts`) is the single funnel every parser returns through, so normalizing there covers uploads and the Strava webhook alike. Any value that does not match a known sport key or canonical non-gear activity defaults to `other`. Nullable. History imported before this rule is swept by `scripts/fitness/normalizeFitnessActivityTypes.ts` from `v1.250.44`.
- `activityStartTime`
- `hasMapData`, `mapImagePath`
- `mapError` — why the route map is missing, when one was expected. Deliberately separate from `processingStatus`/`importError`: those mean "this activity is not usable" and gate the activity page's map, figures and charts, the post's stat grid, the fitness overview, the profile's Fitness tab and every stats/heatmap rollup, so reusing them for a missing image would hide hundreds of good imports during a tile-server or storage outage. Nullable, and null is the norm — no GPS data, a privacy location leaving no exposed route, and a map that rendered fine all leave it null. Cleared on every successful (re)processing run. The post surfaces it to its **owner only**, and as a closed vocabulary rather than the reason — `fitness.mapFailure` is `missing` (none could be produced) or `stale` (the previous one is still shown, because the run that should have replaced it failed), so each surface's copy matches what the post actually shows. The status payload is readable by every viewer, while the reason is a raw error string that can name internal infrastructure, so it is rendered only on the owner's own fitness files page.
- `mapImageEmailPath` — path of the JPEG copy of the route map that older activities' import emails point at. Route maps are stored as baseline JPEG now, so the import email links to `mapImagePath` itself and new imports write no copy; the column and its cleanup remain for rows written while maps were WebP, which Outlook desktop (Word rendering engine) and Windows Mail cannot decode. Such a copy is not attached to the status and never federates. Because it has no `medias` row, the fitness file is its only reference: it is deleted wherever that reference is dropped — deleting the activity, deleting the post with `delete_media=true`, reprocessing the file, re-importing it (for a post's primary recording, in the processing job that follows), and **Regenerate maps** replacing or removing the map it was made from (`deleteEmailMapImage`) — `scripts/maintenance/cleanupMediaStorage.ts` treats it as referenced rather than orphaned, and `scripts/backup/productionArchive.ts` archives it with the other media. Deleting a post _without_ `delete_media` keeps the copy, which is the same thing that happens to the map the post displayed: the activity itself, and so the reference, survives.
- `deviceManufacturer`, `deviceName`
- `gearId` — the bike or pair of shoes this activity is attributed to, or null. See Gear Tracking below. Deliberately a plain indexed column with no database-level foreign key: adding one through `alterTable` needs a table rebuild on SQLite, so the relationship is enforced in `lib/database/domains/fitnessGear/queries.ts` instead, and deleting gear nulls the column in the same transaction.
- `deviceGearId` — the `kind: 'device'` gear row for the head unit or watch that recorded this activity, or null. Resolved from `deviceName`/`deviceManufacturer` on import; those two stay the immutable recorded facts while the gear row carries the owner's editable name, brand, model and product page. Same plain-indexed-column-with-no-FK treatment as `gearId`, and deleting the device detaches it the same way.
- `avgPower`, `maxPower` — average and maximum power in watts, computed across recorded non-negative power samples (including 0 W coasting). Nullable.
- `avgHeartRate`, `maxHeartRate` — average and maximum heart rate in bpm, excluding 0 bpm sensor dropouts. Nullable.
- `totalWorkKj` — total work done in kilojoules (`round(avgPower * totalDurationSeconds / 1000)`). Nullable.
- `elevationSeries` — downsampled elevation profile series (up to 120 points) stored as a JSON array string. Enables rendering the Overview tab elevation profile chart immediately in SSR without client-side route data fetching or layout shifts. Historical files can be backfilled with `scripts/fitness/backfillFitnessSummaryMetrics.ts` from `v1.250.44`.
- `createdAt`, `updatedAt`, `deletedAt`

Route heatmap caches are stored in `fitness_route_heatmaps`. They are keyed by actor, activity type, period, and region and store serialized route segments rather than generated PNG files. A nullable `shareToken` column backs the shareable/embeddable heatmap views (iframe + image). The token is a bearer capability, so it is revoked rather than parked: soft-deleting a heatmap (single delete, or the actor-wide clear the recreate script uses) nulls it, and restoring a soft-deleted row in place (`updateFitnessRouteHeatmapStatus` with `clearDeleted`) drops any token a pre-fix row still carries, so regeneration never re-exposes a heatmap behind an old link. A token also only resolves for the all-activities, all-time row — the one scope the heatmap page shares and so can unshare (it posts all sports · all time even while its menus show a sport or a year); a token on a sport- or period-filtered row (an old share) resolves to nothing on every public surface, and the share `POST` refuses such rows. User-assigned names for heatmap regions are persisted separately in `fitness_route_heatmap_region_names` (keyed by actor and region) so they survive reloads.

### Pre-parsed route data cache

Pre-parsed route samples and chart series are cached in `fitness_file_route_data` (added by the `20261015000000_add_fitness_file_route_data` migration). The table is keyed by `fitnessFileId` (primary key referencing `fitness_files.id` with `ON DELETE CASCADE`), references `actorId` (foreign key to `actors.id` with `ON DELETE CASCADE`, indexed by `fitness_file_route_data_actor_id_idx`), and stores a serialized JSON payload in `routeData` (`text`), accompanied by `sourceVersion` (integer, default 1), `createdAt`, and `updatedAt`. Because `fitness_files` rows are soft-deleted (`deletedAt`), `deleteFitnessFile` explicitly deletes the matching `fitness_file_route_data` row inside the same transaction (just as it does for `fitness_file_routes`), and `createFitnessFileRouteData` locks the parent `fitness_files` row with `forShare` while verifying `deletedAt` is null (`ON DELETE CASCADE` covers only hard row removal).

The cached payload represents `PreParsedRouteDataPayload`, stored **pre-privacy** so that privacy zones and permissions can be resolved dynamically in memory per viewer without re-reading object storage:

- `routeSamples`: downsampled to at most `MAX_CACHED_ROUTE_SAMPLE_POINTS` (15,000 points — 10× the 1,500-point response cap) with precision-rounded latitude/longitude (5 decimal places, ~1 m), elapsed time, timestamps, and recorded metrics (heart rate, power, cadence, altitude, speed, temperature, left/right balance, grade percent, and cumulative distance meters rounded to 1 decimal place).
- `metricSamples`: time-aligned metric samples for GPS-less / indoor activities, downsampled to the same `MAX_CACHED_ROUTE_SAMPLE_POINTS` as route samples and cut to the 1,500-point response cap when served, so the Compare page can read them at full detail.
- Downsampled series (`powerSeries`, `heartRateSeries`, `altitudeSeries`, `speedSeries`), `laps`, and `calories`.

`PRE_PARSED_ROUTE_DATA_VERSION` (`lib/services/fitness-files/fileRouteDataCache.ts`) stamps both `sourceVersion` on the row and `version` inside the JSON payload (and is included in the route-data `ETag`). Bump `PRE_PARSED_ROUTE_DATA_VERSION` whenever parser output, sample mapping, or rounding changes so rows written under an older version are treated as cache misses and re-derived on the next request. `ROUTE_DATA_RESPONSE_VERSION` in the same file is also included in the route-data `ETag`; bump it whenever read-time privacy trimming (`privacy.ts`), `MAX_ROUTE_SAMPLE_POINTS`, or `toResponseSegments` response shaping changes so browser and edge caches invalidate without re-parsing stored rows.

By caching pre-privacy data at fixed coordinate and metric precisions, `/api/v1/fitness-files/:id/route-data` can serve route points and chart data directly from the database without touching object storage or running parser CPU overhead on every view.

### Best efforts and records

`fitness_best_efforts` (added by the `20261105185059_add_fitness_best_efforts` migration) holds each fitness file's best efforts, one row per effort, keyed by (`fitnessFileId`, `kind`, `key`):

- `kind` `power`: the best average power (`value`, watts) for each `key` in `POWER_CURVE_DURATIONS` (1 s to 5 h, the Records page's power curve; it holds the five `BEST_EFFORT_DURATIONS`, 5, 60, 300, 1200 and 3600 s, that the Best power list and the PR badge read), for any activity with a power series. A duration longer than the recording is not stored.
- `kind` `distance`: the fastest elapsed time (`value`, seconds to one decimal) over each `key` in `RUN_EFFORT_DISTANCES` (1000, 5000, 10000, 21097.5 and 42195 m), for runs only (`isRunActivity` in `sportTypes.ts`: `run` and `trail_run`). A distance longer than the run is not stored.
- `kind` `ride`: the same over each `key` in `RIDE_EFFORT_DISTANCES` (40000 and 100000 m), for rides only (the sports whose gear is a bike, as the training load decides).
- `actorId` (foreign key to `actors.id`, `ON DELETE CASCADE`), `statusId`, `activityType` and `activityDate` (the activity's start time, `activityStartTime`, else the file's upload time; see [Fitness Activity Dates](#agents-fitness-activity-dates)), `createdAt`. `fitnessFileId` references `fitness_files.id` with `ON DELETE CASCADE`. The `fitness_best_efforts_actor_kind_key_date_idx` index on (`actorId`, `kind`, `key`, `activityDate`) serves "the best per key since a date".

**The maths is shared with the activity page.** `computeBestEfforts`, `computeDistanceEfforts`, `estimateSampleSeconds`, `estimateRecordingSeconds` and `resolveRecordingSeconds` live in the dependency-free `lib/fitness/bestEfforts.ts`, which the page (through `fitnessActivityMetrics.ts`) and the server both import, so a stored power effort is timed as the page times it: the full-resolution power series against how long the recorder was running. The server reads the timeline from the cached `routeSamples`, or `metricSamples` for a file with no GPS (each up to 15,000 points), where the page reads the served 1,500, so the recording-time estimate, and with it a sparse recording's power figure, can differ slightly between the two. Distance efforts run two two-pointer passes over the cumulative distance (`cumulativeDistances` in `lib/fitness/cumulativeDistance.ts`, which the page's `buildActivityTimeline` also reads: the file's own distance where a point has it, otherwise measured along the track or integrated from speed), one ending each window on a point and interpolating its start, the other the reverse, so the fastest window is found exactly even when no two points are the distance apart.

**When they are written.** `processFitnessFileJob` builds the pre-parsed payload once, caches it, and after storing the activity columns calls `saveFitnessBestEfforts` (`lib/services/fitness-files/bestEfforts.ts`) with it. `replaceFitnessBestEfforts` deletes the file's rows and inserts the new ones in one transaction, so a reprocess replaces them, and like `createFitnessFileRouteData` it share-locks the parent row and refuses a soft-deleted file. A failure is logged and never fails the import; the backfill below or the next reprocess writes the rows. The lazy route-data fill in `GET /api/v1/fitness-files/:id/route-data` does not compute efforts.

**When they go.** Deleting a file (`deleteFitnessFile`) deletes its rows in the soft-delete transaction, deleting a post deletes the rows of the files it held before it clears their `statusId`, and the foreign keys cascade on a hard delete of the file or the actor.

**Who sees them.** Only the owner. `GET /api/v1/fitness/records?range=all|<year>|90d&time_zone=<IANA zone>` (session only, no actor parameter) answers the signed-in actor's own records: for every key of each kind, the best value and the activity that holds it (`statusId`, `statusPath`, `title` as the calendar day details title it, `activityDate`), or `value: null` and `activity: null` when nothing in the range has one. Years are the viewer's own: `time_zone` (a named zone, UTC when absent) sets where a year starts, so a four-digit year (1970 to 9998) runs from its 1 January in that zone to the next, `90d` from 90 days back, and `year` (kept for older callers) is the current year in that zone; any other range, or an offset or unknown zone, is `400 { error }`. Beside them it answers `years` (every calendar year, in that zone, the actor has a countable activity in, newest first), the longest ride and the ride with the most climbing in the range (from each countable activity's own `totalDistanceMeters` and `elevationGainMeters`, `getFitnessActivityTotals`, rides matched as above), the range's power curve (`getFitnessPowerCurve`: the best watts per stored duration) with the all-time curve to compare, an FTP estimate (95% of the range's 20-minute best, `FTP_FROM_TWENTY_MINUTES`) and the zones in use today. `getFitnessPersonalRecords` reads one row per key: only countable activities (primary, completed, not deleted, the rule every rollup uses), joined through the file's current `statusId` to a post that exists and is the actor's own, highest power or shortest time first, and the earlier activity on a tie. The **Records** page (`/fitness/records`) puts a season `SegmentedControl` on top (All time, each year from `years`, Last 90 days) and under it: the "Power curve" (an SVG on a log time axis, the season in the brand colour and the all-time curve dashed, the 20-minute point marked; a longer duration's best is carried down to every shorter one, so activities stored before the full curve never make it rise) with the FTP estimate in its footer; a "Best power" list (any activity with a power series, a run with a power meter included); "Ride bests" (longest ride, most climbing, fastest 40 and 100 km with the average speed); and "Fastest runs" (runs only, each time with its pace per km). Each row is a whole-row link to the activity with the date first and the activity muted, a muted dash with its reason ("No power data yet", "No ride yet", "No climbing yet", "No ride long enough yet" or "No run long enough yet") marks an empty row, and an `EmptyState` shows when the season has no record at all. **Use as my FTP** saves the estimate through `POST /api/v1/fitness/general` with the heart rates read again from `GET /api/v1/fitness/general` just before saving (so a change made elsewhere is kept, and nothing is saved when that read fails), so it is dated in the threshold history like any zones save (see [Training load](#training-load)); nothing changes until it is pressed, and it is disabled while a season loads, when the zones already use that FTP, or when the estimate is outside the form's 50–700 W. The power curve is keyboard readable (arrow keys, Home and End step its readout) and lists its points for screen readers.

**The PR badge.** On the activity page, a power effort equal to the owner's all-time best for its duration shows a small trophy and "PR" (`text-warning-text`). The page reads `getPersonalRecordDurations` on the server only when the viewer is the post's local owner and hands the durations, per fitness file, through `StatusBox` to `FitnessStatusDetail`, which passes them to `ActivityBestEfforts` only while `isOwner`. Everyone else gets the page as before. Equality is decided on the stored values, so the badge agrees with the Records page. A run's distance efforts are not shown on the activity page (its Best efforts strip, like any activity's, shows power only when it has a power series): they are stored and listed on the Records page only.

Files stored before best efforts existed, or before the power curve and ride distances were stored, are backfilled with `scripts/fitness/backfillFitnessBestEfforts.ts` (`--force` for files that already have rows; see [maintenance](maintenance.md#backfillfitnessbesteffortsts)).

### Training load

`fitness_file_loads` holds what each fitness file's training load is worked out from, one row per file (cascading with `fitness_files`): normalized power and how long the power series runs, and the seconds spent at each heart rate, dated like the best efforts. A file with no power and no heart rate keeps no row, and a series of zero watts counts as no power.

**Only threshold-free inputs are stored.** The load depends on the athlete's FTP and heart rates, so it is computed when read, from the thresholds in effect on the activity's date: changing an FTP or a max heart rate never re-reads a file. The maths (TSS from power, Banister TRIMP from heart rate scaled to the same 100-per-threshold-hour, and the 42- and 7-day fitness, fatigue and form) is the pure `lib/fitness/trainingLoad.ts`. Power is scored only for ride sports, since an FTP is a cycling threshold; any other activity, or a ride with no FTP, falls back to heart rate.

**Dated thresholds.** `fitness_threshold_history` keeps the FTP, max and resting heart rate from an `effectiveFrom` instant on, unique per actor and instant. A zones save (`POST /api/v1/fitness/general`) records its values, unless they equal the entry already in effect, before writing the settings, so a failed history write fails the save with nothing changed. Every other save, after its own write, records the zones it reads back when they differ from the entry in effect, so a zones save whose settings write failed (or that raced it) is put right from that save on; until then activities are scored with the entry that save left. A failure there is logged and retried by the next save. The first entry for an athlete who set zones before the history existed is those earlier values, dated from the epoch, so activities before the first change keep them. `thresholdsAt` picks the latest entry that started on or before the activity, the earliest entry for an older activity, and the current settings when there is no history.

**Zones → History.** The Zones page lists the entries newest first under the zones form (`FitnessThresholdHistory`, `/api/v1/fitness/zones/history`, owner-only, no actor parameter). The newest entry is "In use now" and changes only through the zones form; the athlete can add a past value or edit or remove an older one (`savePastFitnessThresholds`, `deleteFitnessThresholds`), which sets `source` to `'manual'` ("Added by hand"; NULL is a zones-form save). A past value must start before the entry in use and on an instant no other entry has (a race on the unique index answers the same); its date is the start of the picked day in the viewer's zone, or 0 when left empty, and an edit that keeps the day keeps the entry's own instant. The oldest row reads "Before <next date>", since `thresholdsAt` also scores everything before it with it. Adding one with no history first records the current settings from now, so the entry in use is always the settings; a first value from now on is refused before anything is written.

**When rows are written and go.** `processFitnessFileJob` writes the row right after the best efforts, from the same cached payload, and a reprocess replaces it (or removes it when the file no longer has power or heart rate). Like the best efforts, a failed write is logged and never fails the import; a reprocess or `scripts/fitness/backfillFitnessTrainingLoad.ts` (see [Maintenance](maintenance.md#backfillfitnesstrainingloadts)) writes it again. Deleting a file or its post deletes the row in the same transaction as the best efforts. Reads count only countable activities on the actor's own posts, like the Records page, and are the owner's alone.

**Training page.** **Fitness → Training** (`/fitness/training`) is the owner's own view of the load (`GET /api/v1/fitness/training?range=90d|6m|1y&time_zone=`, owner-only, no actor parameter; `getFitnessTrainingSummary` in `lib/services/fitness-files/trainingSummary.ts`). It scores every stored load up to the end of today with `thresholdsAt`, sums them per local day in the viewer's zone and runs `computeTrainingTrend` from the first load, so the range only picks which days are shown: fitness and fatigue at its start already carry the training before it. The stat strip reads the last day, so its form is the one today starts with, as in `computeTrainingTrend` and the Form chart (banded by `trainingFormBand`), and this Monday-to-Sunday week's load and hours. Weekly hours come from the activities in the range, stacked by sport group (`trainingSportGroup`), and every activity in the range that adds no load (no power and no heart rate, or none of the thresholds its sport needs) is counted in the page's note. With no FTP and no max heart rate anywhere (settings or history) the page asks for zones instead of drawing an empty chart. Every line, bar, band and axis label in the charts keeps at least 3:1 against the panel it is drawn on, in light and dark (`TREND_MARKS`, `SPORT_FILL`, `SPORT_SWATCH` and `TRAINING_COLOURS`, checked from the token values by `TrainingCharts.contrast.test.ts`), and the axes step in round numbers (`roundAxisTicks`, 1, 2 or 5 times a power of ten).

### Route heatmap tile pyramid

Storing a whole heatmap as one blob of segments means fitting it to a single global vertex budget, and that is why the map's precision falls off as its coverage grows: a city-sized heatmap fits the budget at the 1 m simplification floor and looks sharp, while a world-spanning one is coarsened to hundreds of meters and cuts across roads. Zooming in never reveals more detail, because the geometry is simplified once and reused at every zoom.

Three tables (added by the `20260817000000_add_fitness_route_heatmap_tiles` migration) hold the replacement, a zoom-tiled pyramid per actor and map variant whose precision is fixed per screen pixel at every zoom rather than shared out across the whole map:

- `fitness_file_routes` caches each activity's simplified polyline, keyed by `fitnessFileId`, with the route's bounding box and a `sourceVersion` for invalidating the cached representation. Geometry otherwise exists only inside the original FIT/GPX/TCX in object storage, so without this every rebuild re-downloads and re-parses every file. An activity with no GPS gets a row with no points and null bounds — a negative cache, so rebuilds stop re-reading treadmill files to rediscover they have no route.
- `fitness_route_heatmap_pyramids` holds one build-state row per actor and `variantKey` (unique together; `''` is the full map, `all_time:all:<sport>` a sport and `yearly:<year>:` a UTC year — see `pyramidVariantKey`), with `lastOpenedAt` for when its owner last opened it: a monotonic build `version`, the `(cursorCreatedAt, cursorId)` keyset resume position, and the progress counters. Build ownership is a compare-and-swap on a separate `claimSeq` that every claim bumps — including a resume, which by definition keeps its `version`, so guarding on the version instead would leave a resumed build with no fence at all. `updatedAt` doubles as the heartbeat that tells an abandoned build apart from a running one — except for a build's own continuation, which identifies itself by row and token and is exempt (see below). The token is necessary but **not sufficient**: a claim also re-asserts, at the moment of the write, every part of the state its decision was made on — `status`, `completedAt` and `updatedAt` for whether the build is takeable, and, when the claim RESOLVED to a resume rather than merely being offered one, the cursor columns it will carry on from. An incumbent moves all of those without ever touching the token, so guarding on the token alone would let a claim steal a build that heartbeated, discard one that finished, or resume one whose cursor had just been cleared and rescan from the beginning into its own tiles. The JS and SQL views of "has a cursor" are deliberately identical, both testing the two columns for null rather than for truthiness: a state one side calls resumable and the other does not is a row whose claim can never match, which wedges that actor's pyramid permanently. Every tile write is fenced on the same token, and that check doubles as a heartbeat, so flushing tiles is itself what proves a pass is alive.
- `fitness_route_heatmap_tiles` holds the geometry, one row per `(pyramidId, tileKey)` where `pyramidId` is the pyramid row whose build wrote it and the key is `"z:x:y"`, alongside the numeric `z`/`x`/`y` a viewport range-scans. Each row records the build `version` that wrote it, so a resumed pass adds to its own tiles, a fresh build replaces them, and sweeping older versions on completion is how activities deleted BETWEEN builds drop out — with no per-activity bookkeeping and no decrementing of visit counts. Not one deleted during the build it is part of: that activity's page was already fetched, so it is folded from the route cache and its tiles carry the current version, which the sweep cannot reach. The next build does not scan it and sweeps it then. Every tile read and write names a pyramid row, never only an actor, so one variant's tiles never answer for another's; `actorId` stays, with its own index, for the actor foreign key's cascade.

Both JSON payload columns use the same `mediumtext`-on-MySQL treatment as the route cache's, since a long ride and a dense city tile can each outgrow a 64 KiB `text`.

`fitness_file_routes` is live. Processing an uploaded or imported file caches its polyline as a side effect of the parse that already happened (`lib/services/fitness-files/fileRouteCache.ts`), and heatmap generation reads those routes in small batches, falling back to the source file only for activities with no usable row and writing through when it does. A history uploaded since the cache existed regenerates without touching object storage. The write is best-effort in both places and records no failure signal on the activity: a missing row is invisible, because the next generation simply parses the file as it always did.

The batch is deliberately much smaller than the page of activities being scanned. Each row is a decoded polyline held until its batch is done, and one row is capped at `filePointLimit` points, so reading a whole page ahead would put a page's worth of geometry live at once — past the job's own memory threshold, on histories that completed fine when it held a single parse at a time. The accumulation memory guard cannot recover from that (it downsamples the accumulated segments, a different object), and neither can a retry, since the checkpoint cursor points back at the same page.

A row is only a hit when its `sourceVersion` matches **and** its stored points match its own `pointCount`. The count is what separates an unreadable payload from a real one: the row parser answers "no points" for a payload it cannot decode, which is byte-identical to the negative-cache row a GPS-less activity legitimately writes, so without the cross-check one corrupt row would be served forever and its activity would vanish from every heatmap until the file was reprocessed.

Points are cached **pre-privacy**. Privacy zones are a live setting, so a cache that had already trimmed the route could never grow those ends back without re-downloading the file; trimming happens when the heatmap is built, from the settings in force then. The rows are never serialized to a client, and they hold the same coordinates the source file in object storage already does. A `sourceVersion` mismatch is treated as a miss rather than a stale hit, so changing how routes are built re-derives them instead of serving geometry the old rules produced.

Heatmap generation builds the pyramid, two routes serve it as tiles, the static image reads it directly, and **every map now reads it**: a surface draws the untiled `fitness_route_heatmaps` geometry until its first batch of tiles resolves, then draws the tiles instead. The blob is still written exactly as it always was — it is what frames the map before any viewport exists, what a heatmap with no pyramid falls back to, and what a browser that cannot fetch tiles keeps showing — so the two are complementary rather than sequential.

The all-activities/all-time heatmap always builds the full-map pyramid. A single sport or a single year builds its own pyramid only when its job asks for one (`buildTiles`), and a month never does; a job without the flag stays on the blob path, so viewing or sharing a filtered heatmap never creates tiles by itself. The scan a variant run already does is that variant's filter, so its pyramid folds exactly the files of its sport and year. Region is orthogonal: tiles are stored unclipped and a region is applied when they are served, so whichever region row wins the claim builds the same pyramid. Only the owner is ever served a sport or year pyramid: the owner's heatmap `GET` advertises it as that row's `tileSource`, and the owner tile route serves it when the request names that sport and year. The owner's trigger sets `buildTiles` for a sport or year the owner has routes in (`getRouteHeatmapFilterOptions`), so a caller cannot mint pyramids for scopes that hold nothing, and for one that already has a pyramid, so a rebuild drops a route the owner deleted. Such a run's job id carries the pyramid's state (and, unless it is completed, the hour), so the queue's dedupe of an earlier run without tiles cannot swallow it, and a trigger for a row whose run is already generating is answered as queued without a second job, unless it is a `retry`, which is also how a run stuck generating is restarted. The full map's job id gets the same pyramid state only while its pyramid has not completed (it failed, was cancelled or is left generating), so a retry of a failed full-map tile build is not dropped as a duplicate of the run that built the row. Every public surface reads the full map only. An empty activity type gets no pyramid at all: the file query reads it as a filter matching nothing, so keyed as the full map it would sweep that empty.

`getRouteHeatmapFilterOptions` lists what the sport and year menus can offer: each sport with the UTC years it has routes in, and every such year, newest first, over the activities a heatmap would fold (completed, primary, not deleted) that have a route (a map image, or a cached route with points). It offers only what a request can name: a type stored with surrounding spaces is left out, because the API trims what it is sent and the job matches exactly, and so is a year a yearly heatmap does not accept as a key.

An actor keeps at most `KEPT_VARIANT_PYRAMIDS` (8) sport and year pyramids besides the full map. When a variant build completes, `evictFitnessRouteHeatmapVariantPyramids` deletes the least recently used past that, ordered by `lastOpenedAt`, else `completedAt`, with the build that just completed counted as newest and a row with neither (a build never finished, or a rebuild in progress, failed or abandoned, since a claim clears `completedAt`) counted as oldest however new it is: it serves nothing. The full map is never a candidate. Each row goes in its own transaction, deleting the row and then its tiles by `pyramidId` (tiles have no foreign key to their pyramid), fenced on the `claimSeq`, `status` and `lastOpenedAt` it read and refusing a `generating` row that still heartbeats, so a claim, a completion or an open racing the eviction has one winner and a running build is never pulled out from under its worker. A completion moves `status` but not the token, which is why the token alone is not enough. Eviction runs after the completion like the sweep and has its own guard: a failure is logged and leaves the finished build alone. `lastOpenedAt` is written by `touchFitnessRouteHeatmapPyramidOpened` at most once an hour per row and never touches `updatedAt`, which is the build's heartbeat — a view that refreshed it would make an abandoned build look alive to every claimant.

The client picks which rung to draw from the viewport, in `useHeatmapTiles`. It rounds UP to the smallest rung at least as detailed as the view, because a rung is simplified to one pixel AT ITS OWN zoom and drawing z12 tiles at view zoom 13 would magnify that simplification into view. Two unit conversions matter: MapLibre reports zoom on a 512px tile grid while the pyramid is built on 256px tiles, so GL's zoom is one level short of the pyramid's; and MapKit has no zoom at all, so it is derived from the region and the element width rather than through `getZoomLevelForBounds`, which walks integers and returns the FLOOR — feeding a floored value into a round-UP rule gives back a rung up to two levels coarser than the view.

A view routinely needs more tiles than one request carries, so batching is the normal path: the ladder steps by 2, and a view just past a rung rounds up nearly two levels — 273 tiles at 1280x720, 558 at 1920x1080 and 984 at 2560x1440 for a full-bleed embed, against a 128-tile request. `MAX_TILES_PER_VIEW` sits above all three deliberately, because a view that exceeds it is COARSENED — stepped down the ladder until it fits — and coarsening is not free: it draws the map a whole rung softer than its zoom asked for, which is the simplification this feature exists to remove. A ceiling below ~1000 would do that to an ordinary desktop map at every rung boundary rather than in some rare corner; a 4K map still coarsens, which is the right place for the trade to begin. Only a view that fits at no rung at all — a span of a whole world or more, which normalisation would otherwise collapse into a drawable sliver — falls back to the untiled geometry.

The cache is bounded twice, and the second bound is the one that matters. It must hold more than one view, which is a correctness bound rather than a tuning one: tiles are inserted batch by batch and eviction takes the oldest first, so a smaller cache would evict the batches a view had already fetched and assemble a map with holes it cannot detect. But a tile COUNT is a poor proxy for memory — the format deliberately has no per-tile point ceiling, and a decoded vertex is a `{lat, lng}` object measured at ~82 bytes, so two thousand dense city tiles are over 200 MB. So the cache is also capped by total vertices, and eviction never touches a tile the current view needs: a single dense view can exceed the vertex budget on its own, and evicting from it would produce exactly the holes the first bound exists to prevent.

Tiles REPLACE the untiled geometry rather than drawing over it: the two describe the same roads at different fidelities, so together every line renders at twice its opacity. The swap happens only once a batch resolves, so a pan never blanks the map, and a failed fetch leaves the previous view standing — tiles are detail on top of geometry the surface already drew.

Two routes serve the pyramid AS TILES: `GET /api/v1/accounts/[id]/fitness-route-heatmap/tiles` for the signed-in owner, and `GET /embed/heatmap/[token]/tiles` for a public share. (A third reader, the static share image, queries the tile rows directly rather than through either route — see The static share image below.) Both take a ladder zoom and a list of `x:y` indices (at most `MAX_TILES_PER_REQUEST`, rejected rather than truncated so a client cannot silently render a map with holes it has no way to notice) and answer `{version, tiles}` — one entry per requested index, `null` for empty, clipped away, or unavailable. A heatmap that has tiles says so with a `tileSource` on its own payload: the version its URLs must carry, the ladder, and `variant`, the key of the pyramid it describes. It is null unless the row's own pyramid (`pyramidVariantKey`) has completed a build, and on a public surface unless the row is the all-activities/all-time full map. Versions count per pyramid, so the client keys its tile cache on the variant and the version together.

The public route refuses more than it clips. A share token resolves to a heatmap ROW, and that row carries three axes of scope — sport, period and region — of which the pyramid answers only the third. So the route reads only through `getSharedHeatmapPyramid` and asks `buildSharedHeatmapTileSource` the same question the pages ask before advertising tiles, and a null answer is a 404: a share cut down to "runs in 2019" is not served from a store covering every sport and every year. Region clipping cannot catch that one, because such a share is usually world-wide. Deriving the refusal from the same helper the pages use, rather than re-deriving the conditions, is deliberate: one predicate cannot drift between the serving path and the advertising path. It also decides `activityType` by testing for null rather than for falsiness, matching the job's own gate: a stored empty string would filter to nothing in the job while reading as "no filter" here, which is the disagreement that serves a whole history behind a row showing none of it. The OWNER route has no equivalent gate and needs none: every pyramid it can reach is the caller's own, so it takes the sport and year from the request (`parseHeatmapVariantQuery`), and the public route never reads those parameters.

Neither route reads the share's geometry. `segments` on that row is the entire untiled heatmap, and a panning viewport hits these routes many times; a summary-shaped read (`getFitnessRouteHeatmapSummaryByShareToken`) takes the actor, status, scope and region and leaves the megabytes on disk. The two routes also share one query parser, which is not tidiness: two routes that must behave identically disagreeing about how a query is read (a repeated parameter resolving to its last value on one and its first on the other, a malformed `v`) is how the next scope-bearing parameter becomes a leak.

Only a `completed` pyramid serves anything, and only tiles stamped with its own version. A build in flight has two versions in the table at once — the previous build's wherever it has not reached, and its own partial ones — and drawing those together shows heat that no build ever produced. The version filter also catches what the sweep failed to: completion and the sweep are separate steps, so a build that completes after its sweep throws leaves exactly those leftovers behind. The `v` request parameter is a cache-buster and never a tile filter: a well-formed version that has since moved is answered with the current tiles and the current version, because refusing it would blank a map the instant a rebuild finished underneath a client still holding the previous `tileSource`. A malformed one is a 400 on both routes — a client that believes it is busting a cache with a value the server cannot read should be told, not quietly served from the entry it meant to bypass.

**On the public route, clipping to the shared row's region is the security boundary.** The pyramid covers the actor's whole history; a share covers one rectangle of it, and the caller sends tile indices and nothing else. Without server-side clipping a rect share is a lookup oracle for everywhere its owner has ever been. Tiles whose coordinates put them outside the region are settled before any read; a boundary tile is clipped vertex by vertex through the untiled heatmap's own `splitSegmentByBounds`, so the result cannot contain a point the region does not, and a run left with a single vertex is dropped because it draws no line and its presence alone would leak that something was there. The classification may be pessimistic — a union of rects covering a tile reads as straddling and clips to the same geometry, just more slowly — but never optimistic.

The region resolver fails closed, which is subtler than it sounds. `getRegionBounds` answers an empty list both for the whole world and for a region string it could not parse a single rectangle out of, and an empty list means "clip nothing" everywhere downstream — so a rect share whose stored token failed to parse would hand back the world pyramid it was cut from. Only the empty string, the world sentinel `serializeRegions` emits, reaches the unclipped path; any other region that resolves to no bounds is a 404, and the resolution runs ahead of the conditional-request check so no response — 200 or 304 — can be produced without it. A writer really can produce such a token: a rectangle thinner than the 0.01° serialization step is well formed, but rounding it collapses it, and the token it emits deserializes to nothing — world scope to every consumer. Serialization validates the rounded box, so such a scope becomes the world sentinel and is labelled as the world, and the region picker refuses to save a box that would collapse rather than letting it silently take the world's key. Rows written before that are still out there, and for them the job already baked the whole world into `segments` — there is nothing left to clip, so every PUBLIC surface refuses to render one: the share page, the embed page, the embed image and the embed tiles route. The OWNER tile route is deliberately not among them — it clips to the region its own caller sent, having authenticated that caller as the actor whose history it is. No backfill is performed; such a row keeps its data and simply stops being publishable. The refusal stays because the cost of being wrong is asymmetric: a false refusal costs the whole share — page, embed and image all 404 — while a false pass publishes an actor's entire history.

The public route also strips the privacy class from every run while keeping its geometry, through `flattenTilePrivacyForPublic` — deliberately placed beside the untiled `flattenPrivacySegmentsForPublic` so both public surfaces answer to one doctrine rather than drifting apart. And it re-encodes every byte it returns: the owner route may forward a stored payload verbatim for a tile that needed neither clipping nor stripping, but a public response is always rebuilt from segments the decoder was willing to accept. Responses are cacheable for five minutes with a weak `ETag` of the pyramid version, matching the sibling image route's posture — the share URL is a capability that can be revoked, and the TTL bounds how long a CDN keeps serving what it already has.

Each activity is folded through `lib/services/fitness-files/heatmapTiles/`, which quantizes its polyline to one unit per screen pixel at each zoom on the ladder and reduces it to a set of undirected edges. An activity contributes each edge exactly once, so the stored count is the number of distinct activities that used a stretch of road, and 1-pixel quantization is what makes GPS-jittered repeat rides snap onto the same edge instead of accumulating parallel lines. Deltas are folded into an in-memory map and merged into tile rows at a flush, never per activity: without a per-tile cap a downtown tile's edge set grows without bound, and exploding and reassembling it once per activity is quadratic in exactly the tiles that matter most.

**Tile counts accumulate, which makes resuming the delicate part.** Re-folding an activity inflates its heat permanently — a wrong number rather than a missing one, and unlike a missing tile nothing later notices. Three rules keep that from happening, and each answers a way the naive version got it wrong.

_A build only completes over a history it actually scanned._ The count it is measured against is taken immediately before the decision, not from the start of the pass, because an activity that finished processing in between is invisible to both a stale count and the page query that ran with it. Certifying a short scan is worse than the tiles it misses: `completedAt` is what makes the next claim answer `already-fresh`, so a regenerate requested before that completion would be refused and the hole would become permanent. Such a pass hands the build back instead, and the cost is a rebuild that nothing schedules. Route heatmaps are generated on a user action or by `scripts/fitness/recreateFitnessRouteHeatmaps.ts` — an upload does not enqueue one — so a build discarded because an activity arrived mid-run waits for the next time somebody presses Generate. If a second Generate is what caused the discard, that job is itself refused `build-in-progress` while the chain is still running, and by resetting the region row it makes the in-flight continuation stale, so neither of the two builds a pyramid. Resuming on the build's own keyset cursor is what removes the discard; nothing re-enqueues a handed-back build today.

_A build folds an activity only if its own cursor says it has not already._ The scan runs newest-first and the build records the last file it took, so anything sorting at or after that cursor is skipped. Asking where a file sits, rather than counting how many came before it, is what makes the fold idempotent: a page redelivered after a crash, an offset that shifted because an activity was uploaded between two passes, a checkpoint whose progress write was lost — each re-presents files the build has already seen, and a counter cannot tell any of them from honest progress. It guards that direction only: the scan is still the legacy integer paging, so an activity _deleted_ from the part already scanned shifts every later row up an offset and the file between is never presented to the gate at all. That hole is inherited — the legacy blob skips the same activity in the same run — and the coverage check does NOT catch it: a deletion lowers the recount by the same one the shift skipped, so the pass looks exactly as covered as it would have been. Such a build completes, missing one activity, until the next full generate rebuilds from the beginning. The check catches the opposite shift, an activity ADDED while the build runs, where the recount rises above what the scan reached — but only while that rise survives to the decision. The recount is taken after the scan, so a deletion landing between the final page read and it cancels the addition's shortfall exactly, and the build completes having re-presented a file. That is the window the fold's own `foldedThisFile` guard exists for, and it is why that guard is not redundant with this check. Closing the deletion half properly means resuming on the build's own keyset cursor, which is what retires the legacy paging.

The cursor advances for every file the pass finished with, GPS or not, so a treadmill session at the front of a history does not leave it stuck — and a file whose download or parse threw advances it too. That last case is not tidiness: a build with no cursor cannot be resumed, so a first pass whose every readable file threw (a storage outage, which is also how the time budget gets consumed) would hand its own continuation a token the claim then refuses, and every later pass carries a non-zero offset and can start nothing either. The pyramid would simply never be built.

_A build is either fresh or continuing, and only a token proves which._ Keeping a build's version — adding to its tiles instead of replacing them — is safe only for a pass carrying on from where that build left off, so resuming requires presenting the build's own token. A caller's say-so is not enough: the heatmap API sets `resume: true` on any retry of a failed or partial region row, carrying that row's offset and no pyramid token, and a run like that would adopt an abandoned build, skip every activity before its offset and then mark the pyramid completed over the hole — with the version unmoved, so the sweep could never clear it.

Such a pass does not claim at all. Whether it could ever own a build is knowable from its job data — it needs either a token or a scan starting from the beginning — and that matters because the claim is destructive: its compare-and-swap bumps the version, stamps `generating`, and clears the counters, the cursor and `completedAt`. Claiming first and declining afterwards would take a healthy completed pyramid to a failed, empty one over tiles it no longer described, and rebuild nothing. A claimer scanning from the beginning without a token still gets a fresh version — a full rebuild that sweeps the old build away, which is merely wasteful where the alternative is silently wrong. And a pass that does end up holding a build it must not use hands it back rather than sitting on it: its claim has already stamped a fresh heartbeat, and a live-looking build with no writer blocks every other claimant until the staleness window lapses. That applies to every exit — a cancelled run, a continuation dropped because its region row moved on or was cleared under it (which holds the only copy of its build's token, so walking away strands the build _and_ refuses the Generate that displaced it), a run that stopped at the file page limit and so has no successor to finish what it started, a pass whose scan fell short of the history it was told to cover, and a pass that simply threw before it could claim.

Which is why the release for a build a pass was merely _carrying_ happens in one place — the handler's `finally` — rather than at each of those exits. Four separate guards drop a continuation, a per-guard release is easy to miss on any of them, and none of them covers a throw between reading the token and making the claim. It runs unconditionally because it is fenced on the carried token and every claim moves that token: once this pass adopted the build, or anyone else took it over, the release matches nothing at all.

_A continuation carries the build forward in its job data._ Flushing _is_ the heartbeat, so the pass that just checkpointed leaves a fresh `generating` row that its own continuation would otherwise read as somebody else's live build, and no pyramid would ever outlive one checkpoint. What it carries names the pyramid ROW as well as the token, because `claimSeq` counts from zero per row and clearing an actor's heatmaps deletes the row — token 1 before a clear and token 1 after it are different builds, and that collision lands on the likeliest value of all. None of this bypasses the fence: the compare-and-swap still moves the token, so a continuation delivered twice has exactly one winner. A request from the API carries nothing and competes on the usual terms.

Tiles and the progress describing them land in **one** guarded statement, and the cursor advances as each activity is folded rather than after it, so the cursor a flush commits always covers exactly the tiles committed with it — including the flushes that fire part-way through an activity, which is routine rather than exotic: the accumulation guard trips on a plain point counter, so every large build hits it. The region row's checkpoint follows, leaving the pyramid at or ahead of it and never behind — the harmless direction, since anything the region row hands back a second time is recognised by the cursor and skipped. Every write names the pyramid **row** as well as the token, for the same reason the claim does, and that includes the completion sweep: it is the write that _deletes_, so unfenced a build sweeping at version 2 whose call landed after a clear would remove the replacement build's version-1 tiles, and that build would then stamp itself `completed` over tiles that were gone. The claim's compare-and-swap and the read that confirms it share one transaction, which is what makes the row it reports the row it wrote: a failure between them leaves the row stamped `generating` at a token the caller never learned it held, and a rival claim or a clear landing there would be reported as this pass's own build.

Sweeping is not part of completing, either, and it is the only irreversible step in the whole path. It runs after the guarded completion write has already stamped the row, and the release a completion failure triggers is fenced on a token that write does not move — so a sweep sharing the completion's error handling would rewrite a finished, correct pyramid to `failed` over the tiles it had just certified. A build that could not READ every file it walked past is a different matter, and not one the sweep can fix. The count is carried across continuations with the build's token rather than accumulated on the row, so the pass that completes reports the whole build's losses and not just its own — the pass that finishes a long history is rarely the one that hit the outage. Such a build still completes — an unreadable activity is skipped by the legacy blob too, and refusing to complete would wedge any actor with one permanently missing object — but it records the loss in the row's `error` instead of implying there was none. Withholding the sweep does not protect the missing geometry: tiles are one row per `(pyramidId, tileKey)` and a merge REPLACES a tile whose stored version is older, so the moment a readable activity folds into a tile the unreadable one's contribution to that tile is gone — and it would block the sweep forever for an actor with a permanently unreadable file, so activities deleted since the last build never left the pyramid. The whole of it is isolated from the legacy blob: any tile-path failure — the tiler, a flush, the completion — abandons the build, records why on the pyramid row, and lets the run finish the heatmap the user can actually see. Two writes have nothing to record on and are only logged: the CLAIM, since it is a transaction that either happened or did not, and the completion SWEEP, which runs after the build is already `completed`. The claim's one gap is a commit whose acknowledgement is lost, which leaves a claimed row its caller never learns about and which waits out the staleness window like any build whose worker died.

The pyramid tables are also wired into deletion, and it is one transaction rather than two statements. Order alone is not enough in either direction: tiles first lets a running build write more of them before the row goes, and those carry a version no later sweep can reach; the row first fences that build, but on its own lets a _new_ one claim the freshly-absent row and flush tiles that the tile delete then removes, leaving a build that completes over nothing. So the transaction deletes every pyramid row of the actor first, holding their locks, and then only the tiles of the rows it deleted. A row a claim creates after that delete belongs to a build that started after the clear, so its tiles are not the clear's to delete, and an actor with no row has no tiles: nothing has to be created first just to have a row to lock.

#### The static share image

`GET /embed/heatmap/:token/image` renders the still image the share dialog hands
out for embedding in another page, beside the interactive iframe. It draws from
the pyramid too, but it chooses its rung differently
from an interactive map: there is no viewport to read, so the rung comes from
the image's own size, along whichever axis the renderer fits by. `buildHeatmapSvg`
fits a projected box with `min(innerWidth / spanX, innerHeight / spanY)`, so a
tall scope in a wide frame is limited by its height — measured in projected
units rather than degrees, because a degree of latitude is not a fixed number of
pixels in Mercator and at 52 degrees north it is about 1.6 times a degree of
longitude. Reading longitude alone asks for a rung finer than the image can draw
and reads tiles nobody sees. The keyless SVG renderer shades each stroke by visit
count from the same `heatOpacityForCount` ramp the interactive maps paint with,
so a road ridden thirty times reads darker than one ridden once, and colours it
along the same `HEAT_COUNT_COLOR_STOPS` the interactive map blends over, from its
orange stop (four visits, so a road ridden one to four times is all orange) to
its yellow one (twelve or more): the share image is the design's
orange-to-yellow heat, not the red the interactive map starts a single visit at.
The Apple snapshot's flat overlay is the route orange (`ROUTE_COLOR`); the
basemap renderer does not read the count.

The image is rendered on each request (and held at the edge for 60 seconds), not
stored, so a change to these colours reaches every share link at once. A copy
that something else already fetched — a link-preview card on another service, an
image saved out of an embed — keeps the colours it was drawn with until that
service fetches again; nothing here regenerates it.

The image path enforces the same two boundaries the tile routes do, because
every path that reads the pyramid has to enforce them again: it refuses a share
`buildSharedHeatmapTileSource` answers null for, and it clips each tile to the shared
row's region. Every failure keeps the stored blob — no completed build, a read
that throws, or a pyramid holding nothing for this view — because a stale image
beats no image and a pyramid outage should not take out a working share link.

That blob is still load-bearing for a second reason. Tile geometry is one run
per way per tile where the blob is roughly one polyline per activity, and the Apple
basemap renderer is built for the latter shape: it refuses an input past its
overlay ceiling outright. So each renderer is offered the tiles first and the blob second and decides for
itself, and an instance keeps its basemap instead of trading it away for
fidelity it cannot draw. The keyless SVG renderer has neither limit and always
takes the tiles.

##### The link-preview card

The same route is what the public share page's `og:image` points at.
`/u/heatmaps/:token` publishes OpenGraph and Twitter card tags from
`generateMetadata`, and rather than adding a fifth public surface — each of
which would have to re-enforce the share guards for itself — the card reuses
`GET /embed/heatmap/:token/image` with `?w=1200&h=600&format=png`.

Both callers build that URL through one `buildHeatmapEmbedImageUrl`
(`lib/fitness/heatmapEmbedImageUrl.ts`) — the share dialog in the browser and
the card on the server — so the route's query shape has a single owner rather
than two implementations free to drift apart.

`format=png` is the part that makes a card possible at all. The Apple
renderer already answers with raster bytes, but an instance without an Apple
key falls through to the keyless renderer, which
serves SVG — and no link-preview crawler (X, Facebook, Mastodon, Slack,
Discord) renders SVG, so an `og:image` pointing at one produces a card with no
image rather than a broken one. The parameter is opt-in because SVG is what
that path has always served: it scales, and the embed snippet the share dialog
hands out already points at the same URL. Anything but the exact string `png`
takes the default, so the parameter collapses onto two cache variants instead
of widening the surface `DIMENSION_STEP` exists to bound, and a rasterization
failure degrades to the SVG rather than 500ing — a browser still draws it, and
the crawler was going to ignore the image either way. The declared `1200x600`
is what the route will actually serve, since each axis snaps to a step of 100
and a requested 630 would come back as 600; only the Apple path differs, at
1280x640 for the same 2:1 ratio.

Everything the card says — the region title, the owner's name and handle, the
generated date — comes from the same `buildSharedHeatmapView` the page renders,
through one `cache()`-memoized `loadSharedHeatmap` shared by `generateMetadata`
and the page body. The page's bounding-box caption is deliberately not among
them: as a card subtitle `TL 52.50°N 4.80°E → BR 52.30°N 5.00°E` reads as debug
output, and the map locates the share better than its corners do. A second lookup path would be free to
drift from the first, and the failure that matters is a card describing a share
the page refuses: a revoked token, a share re-queued for generation and a region
that cannot be resolved all 404, and each returns the bare metadata with no card
at all. The page keeps `noindex, nofollow` — the token is the secret, and a
shared heatmap turning up in a search index is the one outcome sharing it is not
meant to produce — which costs the card nothing, because crawlers read
OpenGraph without consulting robots directives.

Adding an activity could extend the pyramid incrementally at upload time rather
than requiring a full regenerate. The hook is reserved and the design allows it;
it is deliberately not built.

## Gear Tracking

Bikes, shoes and recording devices all live in `fitness_gears`, the parts bolted to a bike in `fitness_gear_components`, and the stretches during which each part was fitted in `fitness_gear_component_periods` (the first two tables added by the `20260811000000_add_fitness_gear` migration; the device kind's identity and product-page columns by `20260813000000_add_fitness_device_gear`; the periods table by `20260826120000_add_fitness_gear_component_periods`).

**Lifetime distance is never stored** — a gear total is derived from the activities it is used on, and a component total from its install periods. The derivation, the shared stats predicate and the timestamp edge cases are ruled in [Fitness Gear](#agents-fitness-gear) under Contributor rules.

`fitness_gears` columns: `id`, `actorId`, `kind` (`bike`, `shoes` or `device`), `name`, `brand`, `model`, `bikeType`, `weightKilograms`, `defaultSports` (a JSON-encoded array of canonical sport keys, in a `text` column so every backend behaves alike), `alertDistanceMeters`, `lastAlertedDistanceMeters`, `notes`, `deviceKey`, `productUrl`, `retiredAt`, and the usual timestamps with a soft-delete `deletedAt`.

- **`productUrl` belongs to every kind** — a bike, a pair of shoes and a recording device alike. The validation and rendering rules live in [Fitness Gear](#agents-fitness-gear).

`fitness_gear_components` columns: `id`, `gearId`, `componentType` (named that way to avoid the MySQL reserved word `type`), `brand`, `model`, `productUrl`, `serviceDistanceMeters`, `lastAlertedDistanceMeters`, timestamps and `deletedAt`.

`fitness_gear_component_periods` columns: `id`, `componentId`, `installSequence`, `addedAt`, `removedAt` and timestamps, with `UNIQUE (componentId, installSequence)`.

- **A part's install history is a list of periods, not a single window** — each stretch during which the part was fitted is a period row, and the component's own `addedAt`/`removedAt` pair is derived from them. Retiring, refitting and editing periods are ruled in [Fitness Gear](#agents-fitness-gear).

- **Default sports** map an incoming activity to gear automatically — the canonical sport keys, the normalizer and the single-editor rules live in [Fitness Gear](#agents-fitness-gear).
- **Retiring** takes gear out of the pickers and out of auto-assign while keeping it explicitly assignable — see [Fitness Gear](#agents-fitness-gear).
- **A gear's page shows its activities as the posts they were published as**; a bike switches between **Components** and **Activities**, shoes and devices go straight to the feed — see [Fitness Gear](#agents-fitness-gear).
- **Recording devices are a third kind** (`kind: 'device'`, added by the `20260813000000_add_fitness_device_gear` migration) with no components, no default sports, no distance total, no service reminder and no retiring; their rules live in [Fitness Gear](#agents-fitness-gear). Existing history is linked by `scripts/fitness/backfillFitnessDevices.ts` from `v1.250.44`.
- **Strava's own gear is deliberately ignored** — no import reads it or creates a gear row, and an imported activity is attributed from the owner's default-sport mapping like an uploaded one. See [Fitness Gear](#agents-fitness-gear).
- **Service reminders** fire once per threshold crossing, evaluated on write rather than on a schedule — see [Fitness Gear](#agents-fitness-gear).

## Planned Routes

A planned route is a line an actor drew in Fitness › Routes before riding or running it. It is not an activity and has no status. Each one is a row of `fitness_planned_routes` (the `20261130223002_add_fitness_planned_routes` migration), whose `sport` is any canonical sport key except `virtual_ride`. Deleting a route removes its row, and deleting its actor removes its routes: `deleteActorData` does that explicitly although the foreign key cascades, because a shared route is public through its link and must not outlive its owner on a database that does not enforce foreign keys.

- **`route` is the document the planner edits**, JSON in a `text` column: `{ version: 1, waypoints, legs }`, with one leg per stretch between two consecutive waypoints. A leg is `{ kind, line, elevation }`. `kind` says where the line came from: `snapped` from the routing server, `straight` for a straight line, `file` for a stretch of an uploaded file. `line` is a precision-6 polyline, and `elevation` has one value in metres for each point of that line, or is `null`. The types, the limits (200 waypoints, 20,000 points a leg, 50,000 a route, 2,000 km, 500 routes an actor) and every calculation on the document live in `lib/fitness/plannedRoute/`, which the browser and the server both import. The planner checks a route against them as it is drawn (`getPlannedRouteLimit`): it names the limit a route breaks and keeps Save off, rather than letting the API refuse the save. An uploaded file is simplified to the route's point limit less one point for each inner waypoint it may get (the waypoint limit less the start and end), because each stretch repeats the point it shares with the next.
- **The totals are derived on the server.** A create, and an update that carries a `route`, recompute `distanceMeters`, the gain, the loss and `previewPolyline` from the document; the client's own numbers are never stored. Gain and loss are smoothed first (`getElevationGainLoss`), because elevation looked up from a terrain model is noisy enough to add hundreds of metres to a flat route. Both are `null` when no leg has elevation.
- **`previewPolyline`** is the route simplified to at most 120 points, so a list draws each route's outline without reading its document.
- **`shareToken`** is the capability behind a share link: 16 random bytes, `null` until the owner shares the route, unique, and cleared to revoke the link. It is written only while the column is `null`, so two concurrent requests end with one token.

### Route pages

- **Fitness › Routes** (`/fitness/routes`, after Heatmaps in the Fitness menu) lists the actor's routes, most recently edited first, as rows: the outline drawn from `previewPolyline`, the name, the sport, distance, climb and estimated moving time, how long ago it was edited, and a Shared badge. With no routes it shows an empty state; both offer Create route.
- **A route's page** (`/fitness/routes/<id>`, owner only, `404` for another actor's id) shows the whole line on the map, the totals (distance, smoothed gain and loss, estimated moving time), the elevation profile and the description, with Edit, Download GPX and Delete. The estimate uses the owner's own average speed for the sport over the last four weeks of activities (`getPlannedRouteSpeeds`), and a default speed per sport where there is none. Download GPX builds the file in the browser from the route document; nothing is fetched.
- **Sharing is turned on and off from the route's page.** Create share link mints the token and shows the link (`<actor's origin>/u/routes/<token>`) with Copy link and Stop sharing; Stop sharing clears the token, and the old link answers `404`. A shared route shows its **whole line**, as planned: unlike an activity's map, nothing is trimmed around a privacy location. Instead the owner is warned: when the first or last point of the route is inside one of their privacy locations (`routeTouchesPrivacyLocation`), Create share link first asks "Share the whole route?", and while the route stays shared the page keeps a warning above the link. Only that yes or no reaches the browser, never the locations.
- **The shared page** (`/u/routes/<token>`, `app/u/routes/[token]/`) is public and read-only, in the shared heatmap page's frame: the name, the owner's handle, the sport, the map, the totals, the elevation profile, the description, Copy link and Download GPX. Its estimate uses the default speeds only, never the owner's, and it shows nothing else about the owner: no privacy locations, no other routes, no ids. It asks search engines not to index it (`robots: noindex, nofollow`) and its link card is text only, with no image. It answers `404`, with no card, for an unknown or revoked token, a deleted route, a route with fewer than two points, and an owner who is missing, suspended or whose account is disabled. The token is a path segment the client error reports redact (`CLIENT_ERROR_SECRET_ROUTES`), and nothing on the page logs it.

### Route snapping

Snapping a stretch to roads is a call from this server to a [Valhalla](https://valhalla.github.io/valhalla/) server. It is off until `ACTIVITIES_FITNESS_ROUTING_ENDPOINT` names one ([Fitness Route Planning](environment-variables.md#fitness-route-planning)). No public server is a default: the OpenStreetMap demo server asks applications to register and is not meant for third-party production use.

- **What leaves the server** is the exact coordinates of the stretch and the sport, and nothing about the account. Unlike the gallery's place lookups the points cannot be rounded first, so a route planned from home sends that point to the routing server. The request is a `POST`, which keeps the coordinates out of URLs and access logs, and this server's host name goes in `User-Agent` and `X-Client-Id`.
- **Elevation arrives as samples along the leg**, one every 30 m, not one per point. `mergeLegElevation` gives every point an interpolated value and adds a point at each sample that lies far from any vertex, so a long straight road keeps its hills. A sample outside −500 to 9,000 m is a router's "no data" and leaves the whole leg without elevation, which keeps the route saveable.
- **Only some of Valhalla's HTTP 400 answers mean no route exists.** Valhalla answers every request it rejects with a 400 and an `error_code`; the codes for a path longer than the server allows, unconnected regions, no road near a point and no path (`NO_ROUTE_ERROR_CODES`) are "no route", and any other code is a failure, so a request this client builds wrongly cannot pass for "no road here". An answer the planner could not hold is also answered as no route: a stretch with more points than a leg may have, which the planner draws as a stretch that could not be snapped (a dashed straight line, and Retry gets the same answer; a point added in between lets the shorter stretches snap), or legs with more points or distance together than a whole route. Every other failure is a `LookupError` from the lookup helper the gallery uses, and its message never carries the endpoint URL or the API key.

## API Endpoints

### Upload and Retrieval

- `POST /api/v1/fitness-files` uploads a fitness file through multipart form data. An optional `description` longer than the instance's post character limit (`posts.maxCharacters`) is refused with `400`: it is stored as unbounded text outside the byte quota, so it is held to the same length as a post.
- `GET /api/v1/fitness-files/:id` returns the original uploaded file content. **Owner only** — every other request, signed in or not, gets a `404` whatever the attached status's visibility (see Security and Privacy). Responses are `private, no-store`, `nosniff`, and `Content-Disposition: attachment`.
- `PATCH /api/v1/fitness-files/:id` attributes the activity to a piece of gear, or clears it with `{ "gearId": null }`. Owner only; every rejection is a `404`, including a gear id that is not the owner's, so the response cannot confirm that an id exists.
- `POST /api/v1/fitness-files/:id/primary` makes one recording of an activity its primary (no body). Owner only; `404` for a missing, deleted, someone else's or status-less file, `422` with an `{ error }` text for a recording that has not finished importing ("isn't ready yet") or, as a different sentence, while the status's current primary is still processing, `409` with an `{ error }` text when another import held the actor's import lock for the whole wait (nothing changed; retry), and `200` with the file (as `GET /api/v1/fitness-files/by-status` lists it) plus `processed` and `alreadyPrimary` otherwise. `alreadyPrimary` is true when nothing changed (nothing is re-queued then), and the page says so rather than promising a map update. Once the swap has committed the answer is always a 200: if the file cannot be read back (a failed read, or a racing delete) the body is only `{ id, isPrimary: true, processed, alreadyPrimary }`, which the page merges into the file it already holds. `processed` is true only when the processing job has already run by the time the response is sent (an inline queue), so the map is final. See **Several recordings of one activity** below.
- `GET /api/v1/fitness-files/:id/route-data` returns parsed route samples and analysis series for status detail maps and charts. Each sample also carries `power`, `cadence`, `temperature`, `leftRightBalance` (percent of power from the left leg) and `distanceMeters` when the file recorded them, and the payload carries `laps` (time offsets, an absolute `startTimestamp` in epoch ms when the file gives one, and aggregates, with no coordinates; FIT durations are elapsed time, TCX durations are timer time) and `calories` when present. Activities with no GPS track points also get `metricSamples`: time-aligned samples (`elapsedSeconds`, optional `timestamp`, `distanceMeters`, `power`, `heartRate`, `cadence`, `speed`, `altitude`, `temperature`, `leftRightBalance`) picked down to the same sample limit, so indoor activities can still be charted; outdoor activities never receive it. For viewers other than the owner, `distanceMeters` on route samples is re-measured from the first sample left after privacy trimming. `cadence` is the raw file value (for running, strides per minute of one foot, not steps per minute). Route data retrieval follows a cache-first read path via `loadPreParsedRouteData`. When cached pre-parsed route data exists in `fitness_file_route_data`, it is resolved directly in memory. On a cache miss, the endpoint downloads the original file buffer from storage, parses it with `parseFitnessFile`, lazily backfills the cache with `savePreParsedRouteData`, and constructs the payload. Privacy zones and viewer permissions are dynamically resolved in memory via `resolveRouteDataFromPreParsed` (trimming hidden segments for non-owners and rebasing visible distance) before returning the response.
- `GET /api/v1/fitness-files/by-status?statusId=...` returns fitness files attached to a status.
- `POST /api/v1/fitness-files/recordings` adds a recording to one of the owner's activity posts (multipart `statusId` and `file`; `400` without either). Owner only; `404` for a missing status, someone else's, or a post with no recording. `422` with `{ error, error_description }` when the file is refused: too large, unreadable, not overlapping one of the post's recordings by the import rule, or a recording the post already has; nothing is stored then. `413` past the storage quota, `409` when another import held the actor's import lock for the whole wait, and `200` with the new recording as `by-status` lists it. See **Adding a recording to a post** below.
- `DELETE /api/v1/accounts/fitness-files/:fitnessFileId` deletes an uploaded fitness file, including one a post uses (Fitness → Files). With `?if_unposted=true` it answers `422` and keeps a file a post uses (`statusId` set), and any value other than `true` or `false` is `400 { error }`, so a typo never falls through to the delete; the composer and the drafts Discard/Delete always ask this way (`deleteUnpostedFitnessFile`), because another tab may have sent the draft that holds the file.

### Placing photos on a ride

`GET` and `POST /api/v1/statuses/:id/photo-places` place the photos of an activity post on its track, for a camera with no location of its own. Owner only (anyone else gets the `404` a missing post gets; `read` scope for `GET`, `write` for `POST`): the answer carries the photos' times and positions inside privacy zones.

- **Which photos.** The post's own image attachments (never its route map) whose `medias` row is the owner's, has a `takenAt` and has no place yet. A photo with a place, its own or one saved here, is never offered again.
- **The track.** The primary completed recording's cached `routeSamples` (up to `MAX_CACHED_ROUTE_SAMPLE_POINTS`), timed samples only, marked with the owner's privacy zones as the map marks them. `track` says `ready`, `no_ride`, `no_timestamps`, or `not_ready` while `fitness_file_route_data` has no current payload; the route never downloads or parses the file, so the activity page's own route-data load caches it first.
- **The match** (`lib/fitness/photoPlacement.ts`, pure): the photo's time plus the clock offset is placed between the two samples around it, linearly; across a gap of more than 60 s it takes the nearer sample. Within 2 minutes of either end it snaps to that end; further out it is `before` or `after` the ride. A place at or next to a hidden sample (the trimmed start and finish, as the map trims them), or inside any privacy zone's circle, is `hidden_by_privacy`.
- **`GET`** (`?clock_offset_seconds=`, a whole number within ±48 h) answers each photo's placement at that offset, else at `remembered_clock_offset_seconds` (the `gallery_gears.clockOffsetSeconds` of the camera most of the photos came from, the first photo's on a tie; null when that camera has none), else at `suggested_clock_offset_seconds` (when nothing is remembered: the whole-hour shift within ±14 h that puts the most photos on the ride, the smallest first, for a camera kept in local time without an EXIF offset), else 0. Nothing is written.
- **`POST`** (`{ clock_offset_seconds, media_ids? }`: the offset a JSON number, never a string or `null`; `media_ids`, by `medias` id or attachment id, limiting it to the photos the panel showed, any other id ignored) writes each placed photo's coordinates through `updateMedia` with the owner's `defaultPlacePrecision`, or the photo's own precision when that is stricter (one saved with only a typed place name), or `hidden` for one `hidden_by_privacy`, publishes its place lookup, and stores the offset on every camera of the batch. A photo before or after the ride comes back in `skipped`, unchanged. `409` with `track` while the track is not `ready`. The photos are read as unplaced earlier in the same request, so a place set in that instant is overwritten.
- **The panel** (`RidePhotoPlacesPanel`, worded for the activity type (ride, run, ...), under the Overview on the owner's activity page, shown when the post has an image of its own): asks `GET` once the page has read the route data (and once more 3 s later while `track` is `not_ready`; a later route load asks again only until an answer gets past `not_ready`, so it never resets the clock), and shows nothing unless the track is `ready` with photos to place. It lists each photo with its corrected time in the viewer's zone, where it lands (`km 4.1`, before or after the ride) and whether it is placed, hidden in a privacy zone or not placed. The camera clock control starts at the `GET` default (so a suggested whole hour or the camera's last value, said under it) and moves a minute per press; the rows are read again at the new offset 300 ms after the last press, and Save places, off until they are and while no photo lands, posts that offset with the photos shown, then refreshes the page for the pins. Not now hides it until the next visit.
- **Privacy zones are applied once, at save.** The public place rule (`getPublicPlace`) re-checks the gallery's hidden locations on every read but not the fitness privacy zones, so a zone added or enlarged later does not hide photos placed earlier inside it.
- **Pins on the activity map.** The activity page (`loadRidePhotoPins`, read with the page) draws the post's own placed photos as the gallery map's thumbnail pins, on both map renderers; a pin opens the photo in the post's media viewer. The owner sees every stored place. Anyone else sees a photo only where `getPublicPlace` gives it an `exact` place, and not inside a fitness privacy zone's circle or at or next to a sample the zones trim from the start or finish of whichever of the post's recordings passes closest; with zones set and any completed recording's route data not cached, they see none. The GL map's pan limit takes the pins in, so a photo placed off the route can still be reached. While the post's photos are covered (a sensitive post or a media label), no pin is drawn. The map is one `role="img"`, so a pin is a pointer shortcut only (no focus, hidden from assistive technology); the photos stay in the post's media.

### Account Fitness Data

- `GET /api/v1/accounts/:id/fitness-summary?from=YYYY-MM-DD&to=YYYY-MM-DD&time_zone=<IANA>` returns per-activity-type totals for the viewer-local days `from` to `to`, inclusive. Untyped activities are their own `activityType: null` group, so the totals equal the calendar's sum for the same range.
- `GET /api/v1/accounts/:id/fitness-calendar?from=…&to=…&time_zone=…[&activity_type=…]` returns per-local-day totals (`date`, `count`, distance, duration, elevation gain), ascending, with no entry for a day without a countable activity.
- `GET /api/v1/accounts/:id/fitness-calendar/day?date=YYYY-MM-DD&time_zone=…[&limit&offset]` returns one page of the activities behind a calendar day, oldest first: `{ date, timeZone, activities, hasMore, nextOffset }`. Each row carries only what the day details render, and `title` and `statusPath` are `null` when the post behind it is gone. A post with a content warning is titled by the warning, never by its body, even when the warning is only emoji; a warning made only of invisible characters (zero-width or other format characters, or bare combining marks; also a few known blank characters such as the Hangul filler U+3164) is titled `Content warning`, and a line made only of them is skipped when choosing a first line. `limit` defaults to 20 and is clamped to 1–50, an odd `limit` or `offset` is clamped rather than rejected, and `nextOffset` counts activity rows, not posts. Owner only, like its siblings.
- `GET /api/v1/accounts/:id/fitness-activity-types`
- `GET` and `DELETE /api/v1/accounts/:id/fitness-route-heatmaps`
- `GET`, `POST`, and `DELETE /api/v1/accounts/:id/fitness-route-heatmap`. `GET` also answers `tileBuild` (`status`, `scannedCount`, `totalCount`; never the failure reason, which can be a raw error naming internal infrastructure), where the pyramid of that row's scope stands, since its build may run under another region's row, or `null` when the scope has no pyramid yet or never gets one (a month).
- `GET /api/v1/accounts/:id/fitness-route-heatmap/tiles` returns the owner's own pyramid tiles for a view. Owner only, bounded per request. Optional `activity_type`, `period_type` (`all_time` or `yearly`) and `period_key` name a sport or year pyramid; without them it serves the full map, a month or a malformed scope is a 400, and a pyramid never built answers version 0.
- `POST` and `DELETE /api/v1/accounts/:id/fitness-route-heatmap/share` mint and revoke the share token the public views are reached by. `POST` answers 400 for any row other than the all-activities, all-time heatmap (see Database Schema).

The summary, calendar and day routes share one query contract (`lib/services/fitness-files/calendarQuery.ts`). The client sends calendar days and its IANA zone, never instants: `from`/`to` are real `YYYY-MM-DD` dates from 1970 on (`to` inclusive and not before `from`), and `time_zone` is a named IANA zone (offset forms such as `+05:30` are rejected because they carry no daylight-saving rules; the route and the browser share one pattern, `NAMED_TIME_ZONE_PATTERN` in `lib/fitness/calendar/localDay.ts`). The calendar's `activity_type` is at most 255 characters and must not contain a NUL byte, which PostgreSQL rejects in a bound parameter (`ActivityTypeParam` in `lib/services/fitness-files/queryParams.ts`, shared with the route heatmap). The route turns the days into one half-open instant window with `localDayWindow`. There is deliberately no server-side minimum span: the 7-day minimum for custom ranges is the client's range validator, and the This month and Year to date presets must load on their first day. A malformed or impossible value answers `400` with `{ "error": "Invalid <param>: <reason>" }` naming the first bad parameter; the client throws an `ApiRequestError` carrying that message for any non-OK response (and a plain error for a malformed body), so a failed read shows an error with a retry rather than an empty calendar.

The route heatmap's `activity_type` and `period_key` — the query of `GET`/`DELETE /fitness-route-heatmap` and `DELETE /fitness-route-heatmap/share`, and the body of `POST /fitness-route-heatmap` and `POST /fitness-route-heatmap/share` — answer `400` with `{ "error": "Bad Request" }` and CORS headers before any lookup when either carries a NUL byte (`NulFreeString` in `lib/services/fitness-files/queryParams.ts`); unchecked, PostgreSQL turned it into a `500` while SQLite matched nothing. Only NUL is refused, not a shape, so an unknown but NUL-free `period_key` is not rejected and is answered exactly like any other key that matches no heatmap (a `POST` without `cancel` queues a generation for it, as for any new key). Other control characters are accepted in `activity_type`, since a stored type may hold them. Only `activity_type` is trimmed, and a missing or blank one means all activities (`TrimmedOptionalActivityTypeParam`).

The `POST /api/v1/accounts/:id/fitness-route-heatmap` body takes an optional `retry` flag to restart a run and a `cancel` flag to stop an in-flight (`pending`/`generating`) generation. Cancelling moves the run to a terminal `cancelled` state (resetting its progress so a later Generate/Retry starts clean) and returns `{ cancelled }`; the region detail view surfaces Cancel while generating and Retry once cancelled.

### Records

- `GET /api/v1/fitness/records?range=all|<year>|90d&time_zone=<IANA zone>` — the signed-in actor's own records for a season, its years read in `time_zone` (UTC when absent): best power per duration, the power curve and an FTP estimate, ride bests, and the fastest run per distance, with the activity behind each. Owner only by construction; see [Best efforts and records](#best-efforts-and-records).
- `GET /api/v1/fitness/training?range=90d|6m|1y&time_zone=<IANA zone>` — the signed-in actor's own fitness, fatigue and form per day, this week's load and hours, and weekly hours by sport; `range` defaults to `6m`, and a bad range or zone is `400 { error }`. See [Training load](#training-load).

### Zones history

- `GET /api/v1/fitness/zones/history` — the signed-in actor's own dated thresholds, oldest first, each with `id`, `effectiveFrom`, the three values and `source` (`settings` or `manual`).
- `POST /api/v1/fitness/zones/history` adds a past value (`effectiveFrom` in epoch ms, at least one of the three values, resting below max); `PATCH` and `DELETE /api/v1/fitness/zones/history/:id` edit or remove one. Owner only by construction: an id that is not one of the actor's own entries is `404`. The entry in use, a date on or after it and a date another entry has are each `422 { error }` with a sentence for the page. See [Training load](#training-load).

### Settings and Imports

- `GET` and `POST /api/v1/fitness/general`
- `POST /api/v1/fitness/general/regenerate-maps`
- `GET`, `POST`, and `DELETE /api/v1/fitness/strava`
- `GET /api/v1/fitness/strava/authorize`
- `GET /api/v1/fitness/strava/callback`
- `GET`, `POST`, and `PATCH /api/v1/fitness/strava/archive`
- `POST /api/v1/fitness/strava/archive/presigned`
- `POST /api/v1/fitness/import` — multipart `files` and `visibility`, plus `matchExistingPosts=true` for **Add to a matching post** (see **Adding a recording to a post** below); with an inline queue such an import runs in the request, and answers `409` (the upload rolled back) when another import held the actor's import lock for the whole wait; a matching retry answers `409` the same way
- `GET` and `POST /api/v1/fitness/import/:batchId` — `GET` marks each file on a post whose primary recording is not one of this batch's files with `joinedExistingPost: true` (the import page shows it only for a batch that asked to match); `summary.retriable` counts the failed files a retry would retry (not the refused duplicates); `POST` retries them and takes `matchExistingPosts: true` to retry them the same way
- `POST /api/v1/webhooks/strava/:webhookToken`

### Gear

Every gear endpoint is owner-scoped, and answers `404` rather than `403` for anything the signed-in actor does not own.

- `GET` and `POST /api/v1/fitness/gear` — list and create. Each list entry carries its derived rollup, batched into one grouped query **per kind**: bikes and shoes report `distanceMeters` and `activityCount`, devices report `activityCount` and `firstUsedAt` (with `distanceMeters` fixed at 0). `POST` accepts only `bike` and `shoes` (and takes `productUrl` alongside the rest of the form's fields); a `device` is a 422.
- `PATCH` and `DELETE /api/v1/fitness/gear/:id` — `kind` is immutable, and so is a device's `deviceKey`. `productUrl` is accepted for every kind — unlike `bikeType`/`weightKilograms`, which are bike-only, and `alertDistanceMeters`, which is shoes-only. Deleting soft-deletes the gear, nulls `gearId` and `deviceGearId` on its activities, and releases the device key — all in the same transaction.
- `POST /api/v1/fitness/gear/:id/retire` — one idempotent toggle taking `{ "retired": true | false }`, rather than separate retire and unretire verbs. A device is a 422: retiring means "out of the pickers and out of auto-assign", and a device is in neither.
- `GET /api/v1/fitness/gear/:id/activities` — a page of the activities attributed to this gear, newest first, **as the posts they were published as**, matching on `deviceGearId` for a device and `gearId` for everything else. Takes `limit` (default 20, clamped to 1–100) and `offset`, and answers `{ statuses, hasMore, nextOffset }`: `statuses` is the app-domain `Status` shape the timelines render, loaded in one batched read and hydrated for the caller. `hasMore` comes from fetching one row past the page rather than a second COUNT over a history that can run to five figures. `nextOffset` counts ACTIVITY ROWS, not the statuses returned — deleting a status only nulls `fitness_files.statusId`, so a row with no post left still occupies an offset, and paging from `statuses.length` would re-request everything in between.
- `GET` and `POST /api/v1/fitness/gear/:id/components` — a device is a 422 on every component endpoint; it has no parts to service. `POST` accepts `productUrl` alongside component type, brand, model, addedAt, and serviceDistanceMeters.
- `PATCH` and `DELETE /api/v1/fitness/gear/:id/components/:componentId` — `PATCH` accepts `productUrl` to update or clear the manufacturer's link.
- `POST /api/v1/fitness/gear/:id/components/:componentId/retire` — closes the fitted part at today's date; the successor is added explicitly through `POST .../components`.

### Planned routes

Every endpoint is owner-scoped, and answers `404` for a route of another actor and for an id that is not a UUID.

- `POST /api/v1/fitness/routes` — create from `{ name, description, sport, route }`. A `422` with `Route limit reached` at 500 routes.
- `PATCH` and `DELETE /api/v1/fitness/routes/:id` — on `PATCH` every field is optional and an absent one is left alone.
- `POST` and `DELETE /api/v1/fitness/routes/:id/share` — `POST` answers `{ shareToken }` and returns the existing token when the route is already shared; `DELETE` clears it.
- `POST /api/v1/fitness/routes/directions` — `{ sport, points }` with 2 to 20 points, answering `{ legs }`, one leg per stretch. `503` when no routing endpoint is configured. `404` when no route exists between the points, which keeps it apart from the `422` for a body the route cannot read. `429` with `Retry-After` past 120 requests a minute for one actor, when this server's own queue for the routing server is full, and when the routing server answers 429. `502` for any other upstream failure. While the routing server's circuit is open no request goes out, and the answer is the one the failure that opened it got (`429` or `502`), with `Retry-After` saying how long the circuit stays open.

### Map Provider Tokens

- `GET /api/v1/fitness/apple-maps-token` returns a short-lived (30 minute) signed MapKit JS token used to initialise Apple Maps in the browser. It responds `404` unless `ACTIVITIES_FITNESS_MAP_PROVIDER=apple`.

This endpoint is **anonymous / unauthenticated** on purpose: public embeds and shared heatmap pages render maps for logged-out visitors, so there is no session to authenticate against. Abuse of a leaked token is bounded by the token's `origin` claim, which is restricted to this instance's own origins (`ACTIVITIES_HOST`, any trusted hosts and the domains turned on in Admin › Served domains) and compared by MapKit against the browser's `Origin` header. Responses are sent with `Cache-Control: no-store` so no intermediary cache or CDN stores and replays the credential.

## Processing Pipeline

1. The post box uploads the selected fitness file and attaches its ID to a new status.
2. `processFitnessFileJob` downloads the stored file, parses `.fit`, `.gpx`, or `.tcx` data, updates the `fitness_files` metadata, caches simplified polyline points in `fitness_file_routes` via `writeFitnessFileRoute`, saves pre-parsed route data in `fitness_file_route_data` via `savePreParsedRouteData`, and rewrites the file's best efforts in `fitness_best_efforts` via `saveFitnessBestEfforts` (see [Best efforts and records](#best-efforts-and-records)).
3. Privacy locations from fitness settings are applied before route maps or route-data responses expose coordinates. They trim the route's **head and tail only** — never its middle. When an end of the route falls inside a zone, points are dropped from that end until one is both outside every zone and at least that zone's hide radius along the recorded track, measured as cumulative point-to-point distance; the largest radius wins when zones overlap, and an end that sits in no zone is not trimmed at all. Everything between the trimmed ends is exposed as one unbroken line, **including where the route passes back through a zone**. That is a deliberate exchange: hiding each pass individually punched a circular gap into the polyline at every re-entry, which pinpointed the private location at least as precisely as the coordinates did, and it fragmented one activity into several disconnected lines. If no qualifying point exists on an end, or the two trims cross, nothing is exposed and no route map is produced. (Trims that meet exactly leave a single point, which is not a drawable route either.)
4. If visible GPS coordinates remain, a route map is rendered to an RGBA PNG buffer and stored as media — re-encoded to a baseline 4:4:4 JPEG, which keeps thin saturated lines crisp and is what every mail client can decode — then attached to the status with `attachments.isRouteMap` set and `Activity route map` as its name (a ride's map is named with its plain words instead, see [Activity captions](#activity-captions)). The flag is what marks the map for the readers that show it: the gallery's activity photo filters, which leave it out, hydration, which lists the map first on a status with a live fitness file (the attachment showing the primary file's `mapImagePath`, else the first flagged one, so a map the photo editor re-rendered still leads), and the post frame (`getRouteMapAttachmentIndex`, which falls back to the name only for a post without the flag). The map jobs find the map a file owns by that file's `mapImagePath` instead (`findRouteMapAttachments`, see the reprocessing paragraph below), so one file of a merged ride never replaces another's map. The name is only the map's alt text (a post shows a generated one, the default or a ride's plain words, as the image's label, never as a caption under it): an edit of the post keeps it unless that request sets the map's alt text through `media_attributes`, which then becomes its name. (Taken from the media row instead, as `PUT /api/v1/statuses/:id` does for a photo when a Mastodon client resends `media_ids`, it would be emptied, since the map's media row has no description unless route alt text was generated or the map is a ride's.) The photo editor's **Update posts** keeps the name and the flag too, an edit that drops the map and a later one that puts it back flags it again (its url, its media's live file, or a file its photo edits keep is the `mapImagePath` of one of the status's live fitness files), and an account archive carries the flag (an archive written before it marks the map by its default name). The flag never reaches the Mastodon API or federation. A migration set it on existing maps from the old name, the file's `mapImagePath` as a url suffix, the media's `original`, or one of its `media_edit_files`. The map counts toward the status's `MAX_STORED_MEDIA_ATTACHMENTS` ceiling, so a fitness post keeps one slot free for it: a create that carries a fitness file (`POST /api/v1/statuses`) accepts at most one media item fewer, and an edit (`PUT /api/v1/statuses/:id`) accepts at most that many ids besides the attached map. The edit recognises the map by the file's `mapImagePath` among the files of the media it sends: the media's live file, or, once the photo editor has re-rendered the map, a file its edits keep (the uploaded original stays in their original slot). So the slot stays free for a map this job attaches after an edit, and an edit that sends every media id back, the map included, is accepted. If automated alt text generation is configured (`ACTIVITIES_ALT_TEXT_*`) and enabled by the actor in Fitness Settings, an LLM generates a concise description of the route shown on the map for the media record's alt text description; if unconfigured, disabled, or generation fails, a ride's map gets the plain-words description from its distance and climbing (see [Activity captions](#activity-captions)) and any other map is stored without a description, ensuring activity processing is never blocked. A ride's map attachment is named with those plain words either way, so every reader gets them as alt text. A ride's map also carries its elevation band.
5. A route map that cannot be rendered or stored does **not** fail the import — a post without a map beats no post, so the status keeps its text, its parsed stats, and its federation, and the file stays `completed`. The failure is recorded rather than swallowed: the reason goes to `fitness_files.mapError` (and to the log as a `logger.error` carrying the error object, so error reporting gets a stack). The post then offers its owner a retry, which re-runs this job. A first import still notifies the owner, because the activity itself did arrive; its email simply carries no map image. `regenerateFitnessMapsJob` records a failed regeneration the same way, and additionally keeps the map the file already had — that run produced no replacement, so removing the old one would turn a failed regeneration into data loss.
6. Empty fitness posts are backfilled with an activity summary.
7. The status is published to followers and route heatmap cache jobs are queued.

**When a post created by `importFitnessFiles` is stamped depends on why the import ran.** Every bulk path — the Strava archive walker, a multi-file upload, the retry-all endpoint and the `scripts/fitness` recovery tools — backdates the status to the earliest target activity's start time, falling back to the fitness file row's own `createdAt` (the upload moment) when the parse yielded no start time at all, as a GPX carrying no timestamps does. The URI tail is a v7 `publicId` minted from whichever of those two the import resolved, so it always sorts with the post. The **Strava webhook** is the single caller that opts out, through `postAtImportTime`: it fires minutes after a ride ends and its post is the news that the ride happened, so backdating buried a four-hour ride four hours down the timeline, below everything published while it was still being ridden. That is deliberately unconditional: Strava fires `create` for a late device sync, a back-dated manual entry and a bulk file upload as well, and none of them is treated differently, so restoring a season of old rides files them all at the top in upload order rather than chronologically. Only the stamp on the post moves — the recorded start time lives on `fitness_files.activityStartTime`, which is what the activity page and every fitness rollup read — and a webhook import that merges into a sibling's existing post (the same ride recorded on two devices) keeps whatever stamp that post already carries. Webhook imports are created and federated at the account's configured "Webhook Activity Visibility" (from fitness settings); the activity's Strava-side privacy setting is not consulted.

**Strava photos added after the upload.** A Strava import attaches up to four of the activity's photos within the post's `MAX_IMPORTED_ACTIVITY_ATTACHMENTS`. A photo is described by the activity's name, or by its sport when it has none ("Photo from a run"; `getActivityPhotoDescription`), as an archive import's photos are. The description is as public as the post, so the name is checked on its own first (`getImportedPhotoDescription`), and one the content check refuses or cannot check is replaced by the sport. It is recognised on a later look by its stored file name, `strava-<activity id>-<photo id>` (`medias.originalFileName`; its place in Strava's list when Strava gives no id), and by the description older imports wrote, `Strava photo <id>` (see [Describing old Strava photos](maintenance.md#describing-old-strava-photos)). Strava sends no webhook when photos are added later, and apps such as Rouvy add theirs only after uploading the activity, so the webhook import usually runs before they exist. A fresh webhook import therefore queues `RecheckStravaActivityPhotosJob`, which looks again 10 minutes later and once more about an hour after the import (`STRAVA_PHOTO_RECHECK_DELAYS_SECONDS`), attaching photos the post does not have yet. Each check carries the Strava photo ids already seen on the post and never attaches those again, so a photo the owner removed stays removed; a seen photo still counts toward the four, and a check skips photos Strava gives no id, since it cannot tell a removed one from a new one. Checks stop once four photos have been seen. A check that attached something queues `SendUpdateNoteJob` only under the import's own photo-Update gate (the webhook opt-in, an account that has not moved, a process job that was queued) and only when the post's primary file has finished processing, which is what queues the Create; until then the Create itself carries the photos, and an Update sent ahead of it would have Mastodon make the post from a version without the route map and then ignore the Create. The import holds its own photo Update to the same rule. Nothing records that a Create was sent, so a primary whose Create publish failed, or one that failed and was retried by hand, still reads as completed and the check cannot tell it apart. It stops quietly when the post was deleted or Strava disconnected. The bulk callers, a moved account and the in-process NoQueue (which drops delayed jobs) get no re-check.

**A media change a job makes itself is recorded as an edit before its Update.** The import's late photos, the re-check, **Regenerate maps** and a reprocess that changes a post's map write attachments directly, which leaves `statuses.updatedAt` alone, and Mastodon ignores the media of an Update whose `updated` is not newer than the version it has. Each therefore calls `recordAttachmentsEdit` (`lib/services/statuses/recordAttachmentsEdit.ts`) before queueing the Update: one `status_history` revision with the earlier media except route maps, and an `updatedAt` later than the stored one. It writes nothing when the attachments did not change, nor twice for one job message (`editKey`), and a failure is logged without holding back the photos or the Update. Route maps stay out, the current one included, because a post's edit history is as public as the post and the owner may hide that route later. `updateNote` leaves them out of the owner's own edits the same way, and reading the history drops the ones older revisions still hold.

None of that governs the **streamless** Strava activity, which never reaches `importFitnessFiles`: an activity with no positive duration and no streams gets `getOrCreateStravaFallbackNote` instead, which has always stamped the post at import time on every caller (`createNote` defaults to now) and mints its URI tail as a deterministic sha256 of the actor and Strava activity ids rather than a `publicId`, so that a re-import finds the same status instead of duplicating it.

Reprocessing a file (a retry, a recovery script, a re-import) attaches its new route map first and removes the previous attachment and media only once that replacement is stored — the other order turns a failed reprocess into data loss, leaving an activity that had a map with none at all. The previous map is the attachment whose own url, live media file, or photo-editor files include the file's recorded `mapImagePath` (`findRouteMapAttachments` in `lib/services/fitness-files/mapAttachments.ts`, shared with `regenerateFitnessMapsJob`; its file lookup, `getMediaFilePaths`, is the one the edit's slot check in step 4 uses), never the attachment's name: **Update posts** points the post's attachment at the render while the uploaded original stays in the edit's original slot, a **Gallery only** revert makes that original the live file again while the post keeps the render, and an edit that resends the media can rename the attachment, so neither the name nor the url alone still finds a map the owner re-rendered. A re-import therefore leaves `mapImagePath` alone on a file that is on a post, whoever started it: without the path the old map would stay there, next to the new one or after its route was hidden. The processing job that `importFitnessFilesJob` queues takes an id derived from the import's own job (`importJobId`), since the queue drops a job whose id it has already run. On a merged same-ride post each file's map sits at its own path, so one file's run never removes the other's. Removing it at all is what stops the post rendering the same route twice, and what stops a stale image — which no column points at any more — from showing a route a privacy location added since would have hidden. A cleanup that fails while replacing a map is logged and leaves a stale attachment: the replacement is already stored, so it costs a leftover and nothing more, and a retry would attach a third map rather than remove the second — `scripts/maintenance/cleanupMediaStorage.ts` reclaims the bytes. When the removal is the whole point, though — a privacy location now leaves no exposed route — a failure IS recorded in `mapError` and the file keeps pointing at the map it could not remove: there a retry re-attempts exactly that removal, and until it succeeds the post is still showing the route the owner hid. Both jobs then tell other servers through `sendRouteMapUpdate` (`lib/services/fitness-files/sendRouteMapUpdate.ts`): **Regenerate maps** for every map it changed, and a reprocess that sends no Create (a retry, a new primary, a re-import) when it replaced, removed or added the post's map; a first import never does, since its Create carries the map. The post records that it owes the `Update` (`routeMapUpdateOwed` in its content) from before the map changes until one is queued, so a run that dies, or whose `Update` the queue refuses, or whose edit could not be recorded, leaves it to the next reprocess of the primary recording or to **Regenerate maps**. Until then the post's `fitness.mapFailure` is `not-sent`, which offers the owner the map retry; a long **Regenerate maps** sends its `Update`s last, so its finished posts show that note until then. No `Update` goes out for a post that has not left this server: an import and a post with a fitness file start as `createdUnsent`, and the mark goes away when the post is first sent, or first handed to a server that fetches it (`clearCreatedUnsent`: a quote request, its address, the replies of another post, the outbox, the pinned posts). A like, a boost or a reply from elsewhere needs one of these first, so it is covered. When the map changes in the moment of that first send, the post owes the `Update` too. The skip is there because Mastodon makes a post it does not know from an `Update` when the post is less than about a day old. A post from before the mark counts as sent.

### Several recordings of one activity

A status holds more than one fitness file when the importer merged overlapping recordings of the same activity (a watch and a bike computer), and exactly one of them is `isPrimary`. The primary drives the stat grid, the generated route map, the source of the route heatmap and the totals every rollup reads. It does not drive the post's text: that keeps what was written when the activity was imported, and nothing here rewrites it.

**Which post a new recording joins.** `importFitnessFiles` groups recordings whose overlap is at least 80% of the _shorter_ one's duration (`groupFitnessActivitiesByOverlap` in `lib/jobs/fitnessImportOverlap.ts`), against the actor's files that already own a post near the activity's start (`getOverlapContextFitnessFileIds`). Grouping is transitive, so one long recording can reach several existing posts — a GPS-less trainer recording covering a three-minute Rouvy warm-up and the main Rouvy ride after it overlaps both by 100%. Each new recording then joins the post it overlaps most (its largest overlap with any file of that post), a tie going to the earliest post; a recording that has no overlap at all with any post's file, only with another new recording, follows the post the new recordings' combined overlap picks (`assignActivitiesToStatusIds`, `selectMostOverlappingStatusId`); a Wahoo revision still lands on its own status. A run never merges two existing posts into one and never moves a file that already belongs to a post onto another (`splitGroupByExistingStatus` in `importFitnessFilesJob.ts`). When the long recording is imported first, each later recording it covers merges into its post the same way, so the trainer post collects both rides and keeps the trainer file as primary unless the caller prefers a richer primary (Wahoo does; Strava does not). `scripts/fitness/storedImportPlan.ts` mirrors this rule for its preview. Known limitation: if a short warm-up is imported first, then a long trainer recording that covers it and the main ride, then the main ride, all three land on the warm-up's post and the warm-up stays the primary recording, because neither later recording ranks above the warm-up as a primary (equal primary quality, so neither a Strava nor a Wahoo import promotes).

**The activity page (`FitnessStatusDetail`) switches between them from the card's "Recorded with" line**, which is the whole control: there is no separate "Activity file" card and no source-file row in the footer.

- With more than one file, the device name is an outline menu trigger (`FitnessRecordingPicker`, in the chrome of `SectionNavSelect`) over a "Recordings" menu. Each row shows the recording's device (the gear row's name, else the recorded device, else the file name), a "Primary" pill on the primary, and `<distance> · <elapsed time> · <TYPE>` with the parts the file lacks left out. Choosing a row only changes which file the page describes (stats, sections, gear); it changes nothing stored. A single file keeps the plain "Recorded with <device>" line.
- **The owner gets a download button beside it** (a 30 px outline icon button, "Download FIT file"; the type follows the file) for the selected recording, served by `GET /api/v1/fitness-files/:id`. With no device to name, the line is that button alone, labelled "Original file". Visitors see neither.
- **The owner also gets "Make primary"** on every other row, a second menu item beside the row's own (never a button inside it, so the arrow keys reach both). The menu also ends with a link item for the selected recording's device (see **The device name links to the device page for the OWNER only** below), and the trigger is named "<device>, choose recording" (the visible "Recorded with" just before it is not repeated). "Make primary" is offered only on a recording that has finished processing, so the action is never one the server will refuse for that reason. It calls `POST /api/v1/fitness-files/:id/primary` and shows its progress in one place, a live region under the line that is always mounted (empty when idle, so a screen reader announces the change rather than a newly inserted node). On success it selects the new primary; it re-reads the page (`router.refresh()`) only when the response says `processed`, since with a real queue the job runs after the response and a refresh then would just show the old map again. A failure is a surface-kit `Alert` showing the server's own sentence for a `409` or `422` (another import is running; this recording or the current primary is not ready yet), with a Retry for the same recording. Pressing Retry moves focus to the picker trigger first, while the Alert is still mounted, so it is never dropped to the page body; the Alert is then cleared and the request is sent like a first attempt. Nothing touches focus after the response, so a slow request cannot pull it back from wherever the owner went, and a repeat failure mounts a fresh Alert, which a screen reader announces even when the message is the same. If the file is by then the primary (or gone), the Alert is cleared instead of being left with a dead button.

`makeFitnessFilePrimary` (the database method behind the endpoint) moves everything that has to agree with the flag in one transaction: the old primary is demoted and the target promoted; gear the target lacks is copied from the old primary (the guarded `assignFitnessFileGearIfUnset` the importer uses, so a manual attribution on the target wins); and the generated route map's pointers (`hasMapData`, `mapImagePath`, `mapImageEmailPath`) move from the old primary to the new one, exactly as the importer does when it promotes a richer file, because the processing job replaces only the map the file it is given points at. It leaves `processingStatus` alone: a finished recording is already `completed`, the job marks the file `processing` itself, and `pending` would take a good activity out of the rollups for the queue wait. The endpoint then publishes `ProcessFitnessFileJob` for the new primary (`publishSendNote: false`, `notifyOnComplete: false`, `retryingMapFailure: true` so a failed run records a missing map instead of demoting the live activity, and a job id salted with the time so it is not deduplicated against the import's). That job re-parses the file, redraws the post's map from it and drops the old one, and caches the file's polyline. If the job cannot be queued the swap stays, and the new primary gets a `mapError`, which makes the post offer its owner the usual map retry. The swap and the publish run under the importer's per-actor lock with `failOnTimeout`, like the importers rather than like the best-effort Wahoo routes: after the wait the request answers `409` instead of swapping underneath an import that is merging into the same status. With an inline queue the job runs inside the lock, so it takes the importers' 5-minute TTL. If recording the queue failure on the new primary (`mapError`) throws as well, the swap is still reported as done, because it is, and the error is logged.

A demoted recording's `mapError` is cleared with its flag, since a secondary owns no map.

**The new map goes out as an `Update`, and no heatmap is rebuilt.** The processing job sends it as for any reprocess, also for a primary the importer promotes (see Processing Pipeline). Route heatmaps are only ever built on explicit request (see Processing Pipeline), so a heatmap generated before the swap keeps the old primary's route until it is regenerated. The two recordings overlap, so the difference is the path the second device drew.

### Adding a recording to a post

Uploaded files join existing posts only when the owner asks, in one of two places. Both use the import rule above (at least 80% of the shorter recording, `SAME_ACTIVITY_OVERLAP_THRESHOLD`), never route shape, and both keep the post's text, date, visibility and primary recording; nothing is federated, unless the post had lost its primary recording: the new file then becomes it, and its map goes out as an `Update`.

- **"Add to a matching post"** on **Fitness → Files → Import activities**, under "Existing posts", unchecked by default. Unchecked, no file joins a post that existed before the batch, as before (recordings of one ride in the same batch still share a new post). Checked, the import job gets `matchExistingPosts`: after parsing, it adds the actor's files near each recording that already own a post as overlap context (an upload's start is only known once it is read), and runs under the actor's import lock like the Strava and Wahoo imports. A file that matches no post makes a new one. The results list says "Added to an existing post" on a file that joined one. Its "Retry" keeps the batch's choice; a file's "Retry" and "Retry all failed" on **Fitness → Files** retry without matching, because the choice is not stored with the files.
- **Import results read as words.** `describeFitnessImportSummary` (`lib/components/settings/fitnessImportStatus.ts`) turns a batch's counts into a sentence ("3 of 5 files imported.", "2 files failed.", "Importing: 3 of 10 activities imported so far."): Import activities shows it as an Alert in the outcome's tone, with the Retry, above one row per file (an Imported, Failed or Importing badge and, for a failure, its reason), and the Strava archive import shows it for the running import's activities or the finished batch (an import that failed says it stopped, before any or after N of M), pointing at Files for what was imported or failed. Neither shows a batch id or a raw status.
- **"Add recording"** on the activity page, a labelled button ("Add recording", 40px under touch) after the owner's download button. It calls `POST /api/v1/fitness-files/recordings` (`addRecordingToStatus` in `lib/services/fitness-files/addRecording.ts`), which checks the quota, then reads the file and decides with the pure `checkRecordingMatchesActivity` before storing anything, then imports it with `expectedExistingStatusId`, so it can only land on that post, as a secondary (or as its primary when the post has none left, after its primary file was deleted). A refusal is an error `Alert` naming the overlap it found and the 80% rule, with "Choose another file". A post the importer keeps apart from new recordings (`isIsolatedFromFitnessImport`: one from before an account move, or one saved while moved and still hidden) refuses every file with that reason.

On both paths a recording with the same start and duration (within a second) and the same device as one of the post's recordings is refused as a duplicate (`isSameRecording`): the import marks the file failed with "This recording is already on this activity.", which no retry button offers or retries, and Add recording answers that in its Alert.

## User-Facing Features

- **Fitness file** item in the post box's **Post options** menu (new posts only; hidden when replying or editing). It opens the file picker of a hidden `.fit`/`.gpx`/`.tcx` input (`FitnessFileInput`), which keeps the extension check and its error message. A workout file dropped on or pasted into a new post goes in the same way
- Fitness activity status detail (see **The activity page** below); for an activity with several recordings, a picker in the "Recorded with" line, the owner's download button and "Make primary" (see **Several recordings of one activity**), the owner's Compare (see [Comparing recordings](#comparing-recordings)), and the owner's "Add recording" (see **Adding a recording to a post**)
- Settings pages for storage usage, file management, default visibility, Strava, training zones (`/fitness/zones`), privacy locations, the ride caption averages switch, and route map regeneration
- Fitness overview with a viewer-local training calendar, date range picker and per-day activity details, and the route heatmap view
- **Fitness › Heatmaps** (`/fitness/heatmap`): a list of regions, each opening its own map. The region's header has a **Sport** menu (All sports, then each sport with routes) and a **Year** menu (All time, then each UTC year with routes, newest first); each lists only what has routes with the other's pick, the page reads them from `getRouteHeatmapFilterOptions`, and the pick stays as the owner moves between regions. The address names the open region, sport and year (`?region=&sport=&year=`), the region as `world` or a short hash of its key (`regionAddressKey`), never its coordinates, since a drawn area can box in someone's home. The region list always shows each region's full map. Opening a sport or year map with no row, or with a finished row whose tiles were never built or were dropped, builds it without a click, once per visit, so a failure shows Retry instead of looping; the full map keeps its Generate button. While a finished map's tiles still build, possibly under another region's run, the map shows with "Sharpening map… N%" under it and the page keeps polling; a failed tile build shows "Couldn't sharpen this map" with Retry. Sharing always publishes the region's full map: while a filter is on, the share panel says "Sharing uses All sports · All time. Filters aren't shared.", leaves out its live preview, reads the token from the owner's heatmap list (which carries `shareToken`), and disables Create public link until that full map is generated. Removing a region deletes every map cached for it, sport and year maps included, so none brings it back.
- **Activities not counted yet.** `getUnfinishedFitnessFiles` reads the files whose import is pending or failed, or whose processing is pending, running or failed for a post (a file with no post outside an import, never posted or its post deleted, has nothing to process it and stays in the dated list, so a Retry never brings a deleted post back), always scoped to one account or actor (`countableOnly` also leaves out ZIPs and refused recordings in SQL), and `getUnfinishedFileState` (`lib/services/fitness-files/unfinishedState.ts`) names each one `processing`, `failed`, `stuck` (still marked running, or queued for processing that never started, past `STUCK_PROCESSING_THRESHOLD_MS`) or `refused` (a recording its post already has, `DUPLICATE_RECORDING_IMPORT_ERROR`). `getUnfinishedRetryTarget` says what Retry runs: the import batch when the import failed or never reached its post, else the post's `retry-fitness` when the viewer wrote that post (it refuses anyone else, so another actor's file on the account reruns its batch); nothing while a file still runs or for a refused one. A batch Retry that cannot be queued puts a failed file back as it was and a stuck one back as failed, with the queue error as its reason (a stuck map-only retry goes back to completed with its `mapError`, so its activity stays live), so its Retry is offered again at once (rewriting it as running would restart its clock).
  - The overview puts a standing `UnfinishedActivitiesNotice` (an `Alert` with `live={false}`) above the totals, or above "No activity yet" for a first upload, for the actor's own primary files, leaving out a Strava archive's ZIP and refused recordings (`countableOnly`, so its count is exact past the newest 200). It is blue while they only process ("Your first activity is processing", "N activities are processing") and amber with Retry once one failed or stopped ("N activities aren't on your overview yet", with what happened to each). Both link to Files. Its Retry runs each distinct target, four at a time. It reads once with the page and does not poll.
  - **Fitness → Files** lists them first, under "Not processed" above Storage (the newest 100, saying so when there are more), with "Retry all failed" in its header (like every batch retry, `isRetriableFitnessFile` and `getRetriableFitnessImportBatchIds` skip a file whose processing failed or stopped after its post was deleted, so no retry remakes a deleted post). Each row has a badge (Processing failed, Import failed, Processing stopped, Not added, or a blue Processing with "Processing since" with the day and time in the viewer's zone), the reason (the import's or the processing's error when one was stored), and its own Retry. The dated "Processed files" list (`getFitnessFilesWithStatusForAccount` with `finishedOnly`) holds only finished files and counts them (unfiltered, its total is the account's file counter); the Storage strip counts both groups. Every row (`FileRow` in `FitnessFileManagement.tsx`) is one line on a wide screen (name, type, size, upload date, View post) and two on a phone (the name, then the facts), with Download, Copy ID and Delete in its ⋯ menu; the raw file id the maintenance scripts take is not printed but copied by Copy ID (shown in the status line when the clipboard refuses), and Delete asks through `ConfirmDialog`.
- Routes (`/fitness/routes`): planned routes, each with its own page and an optional public share link (see [Route pages](#route-pages))
- A search box over the overview's recent activities, kept in the URL as `?q=` beside `?activity=`: every word, folded like post search, must appear in the activity type (as stored or as captioned, so `cycling` finds rides), the description or the name of its non-deleted gear (`getFitnessFilesByActor` and `countFitnessFilesByActor` take `query`; matched in JS over the actor's own activity rows, then applied as one id list). **Show more** under the list adds ten more at a time through `?show=` (5 to 100, `readRecentLimitParam`), beside "5 of 49", which counts only activities that still have a post (`hasStatus`); a new sport or search starts from five again
- Records (`/fitness/records`): the owner's power curve with an FTP estimate, best power, ride bests and fastest runs (each run with its pace) over all time, a calendar year or the last 90 days (`?range=`; a year without activities shows all time), under "Power curve", "Best power", "Ride bests" and "Fastest runs"; each held record is one whole-row link to its activity (`FramedListItem` with `chevron`), the record's date first and the activity name muted after it; and a PR badge on the activity page's best efforts
- Training (`/fitness/training`): the owner's fitness, fatigue and form over 90 days, 6 months or 1 year (`?range=`), this week's load and hours, and weekly hours by sport (see [Training load](#training-load))
- Training, Records and Heatmaps keep their filters in the address with `useAddressParams` (`lib/hooks/`): a reload, Back and a shared link open the same view, a change adds no history entry, the default has no parameter, and a value the page does not offer reads as the default
- Strava OAuth and webhook imports
- Strava archive ZIP upload with progress, retry, and cancel support

### The activity page

`FitnessStatusDetail` (`app/(timeline)/[actor]/[status]/`) composes the page from one component per part, all on the surface kit, and the padded sections column sits directly under the post's figures and action row, before the thread (the athlete's follow-ups and the replies, which `ActivityReplies` renders after its `afterPost` slot); it is the `@container` whose width the section breakpoints read, so every breakpoint below is that column's width, not the window's. The page has no section menu: each part is a `Section` with its own anchor (`#overview`, `#analysis`, `#best-efforts`, `#laps`, `#climbs`), the row that holds the heart-rate zones, power zones, power distribution and power curve sections is anchored as a whole at `#zones` (that row's sections carry no id of their own), and the post's engagement lives in its own footer: the shared action row for a signed-in viewer, and for a signed-out one, who gets no action row, a read-only row of reply, boost and like counts (`StatusStatStrip`) in its place.

- **Every fitness post is an activity page, in every processing state.** `page.tsx` and `StatusBox` choose the activity layout for any fitness post, so its title ("Activity") and post chrome do not change when processing finishes. Until the primary file is `completed` (`isActivityReady`), `ActivityProcessingState` sits where the figure band goes and the page shows no sections and fetches no route data. While the file is queued or processing it is an `EmptyState` with a static `Hourglass` and a stage bar ("Processing your activity file" for the owner, "Processing this activity" for everyone else), and it polls like the feed card (`useFitnessProcessingPoll`); when the file settles it refreshes the page, which fills the figures and sections in place. A failed or stuck file is a standing `Alert` with a Retry for the owner (`FitnessRetryAlert`, "Couldn't process this activity file" or "Processing stopped before it finished", "Your original file is safe. Try again."), which turns back into the processing panel; everyone else gets a quiet `EmptyState` ("Activity details aren't available"), never an alert. In a feed the owner's failure is the same standalone `Alert`, placed after the activity chip and never inside it, and everyone else gets a muted line in the chip. A missing or stale route map is a standing info `Alert` with Retry at the top of the sections column (`RetryFitnessButton` `layout="alert"`); the feed chip keeps its quiet inline note.
- **Pace or speed** follows the sport everywhere it is printed (`getFitnessPaceUnit`): per kilometre for runs, walks and hikes, per 100 m for swims, and km/h for everything else.
- **The post** (`ActivityPostFrame`) keeps the post chrome every post has (header, the "Recorded with" line and its picker, download, Make primary, gear, caption) and is laid out like the focused post on the post page (flush under the page header, no box of its own, sections divided by full-width hairlines) and adds an edge-to-edge band of figures (`StatStrip` `band`, 2×2 then 4-up from 560px, cells divided by 1px hairlines; the sections column's `border-t` closes the post before Overview and goes with the column when it is empty, and the action row's `border-t` is the only line under the band unless reaction chips follow, when the band draws its own bottom line): distance, moving time, elevation (only when the climbing rounds to at least 1 m) and weighted power (average power until the route data arrives, pace or speed when the file has no power). A slot left empty, such as on an indoor ride with no distance or climbing, is filled in turn by average heart rate, work and calories, and the band shows four tiles or two (or one), never three, and `band` also lets the last cell span the row, so it never leaves a hole. The photos are the shared `Attachments` media strip with the route map image left out, since Overview draws the route. A quoted post shows as the feed's `QuoteCard` under them (its in-text "RE:" fallback hidden), and the link card stays out, as it does beside any activity in the feed. Signed-in readers other than the author get the inline Translate under the caption, and the author gets "Translate…" in the post menu (`getPostTranslation`, as on a post). A content warning (the post's `summary`) and a moderation label's warning (`usePostModeration`) work as in the feed: the label's card holds the author's, each opens on its own, and together they hold the caption, the photos and the quoted post. The figures, the sections and the charts stay visible, but the route map waits with them: until every warning is open, Overview shows `HiddenRouteMap` in its place ("The route map is hidden with the post's content."), since a route can show where someone lives or was hurt. Once they are open, a map whose post has its photos covered (`mediaCover`: a sensitive post, a media label, or the reader's Media display) waits behind the same cover with a "Show map" button, because in the feed the route image is one of those photos, and focus moves to the map it shows. The map and the photo strip reveal separately, and while the photos are covered the enlarged map opens on its own, without them; the author's own map is never covered. Closing a warning hides everything it held again, the author's warning inside it and a map shown past its cover included, as the feed's card does. While the map is hidden, the Analysis hint does not mention following the time point on it, and its loading placeholder's hint line is the shorter one. `useActivityContentWarnings` holds the open state, which `ContentWarning` takes as a controlled `open` here. The conversation the activity is part of renders above the post, inside the same frame, the way the post page renders a post's ancestors ("Load earlier posts", the posts above it, and the athlete's own earlier parts of a self-thread as a run). Replies sit in the post after the sections column, separated from it by a full-width line (`ActivityReplies`): a "Replies (N)" button (N excludes the athlete's own follow-ups, which render as a rail of the parts after the activity, after the sections, and are left out of paging and the toggle) that hides and shows them (open by default, remembered per browser under `activities.fitness.repliesExpanded`, and reopened by Reply), the first five replies with "Load more replies" (which shows the loaded ones five at a time and then asks the server for more), and the inline reply composer at the top of the list. "No replies yet" shows only for an activity on its own, not one inside a conversation. A signed-out reader's reply count is the post's own reply count, not the number of replies loaded.
- **Overview** puts the route map beside up to four groups of figures (the activity, power, heart rate, cadence and weather) from a 820px column, and above them, at 16:9, below that. A row the file has no value for is left out, and so is a group left empty. Each group is as tall as its rows (no stretched empty block beside a longer group); a row's label never wraps and a value is never cut: one too long to sit beside its label takes the line under it. Time at 0 W is in Power, named "Coasting time" on a ride.
- **Route data comes with the page** when it is cached: `page.tsx` reads the first recording's (the primary, else the first in `sortStatusFitnessFiles` order, the one `useStatusFitnessFiles` shows first) with `loadInitialRouteData` (`lib/services/fitness-files/initialRouteData.ts`): a `fitness_file_route_data` hit only (never a storage download or a parse), for a completed file of this status, resolved with `resolveRouteDataFromPreParsed` exactly as the route-data API answers that viewer (hidden zones shown only to the owner's account, trimmed for everyone else). It travels through `StatusBox` and `FitnessStatusDetail` into `useActivityRouteData`, which starts loaded and does not fetch that recording again (another recording, or Retry on that recording, still fetches). A miss, a failure or a payload over `MAX_INITIAL_ROUTE_DATA_BYTES` (1.5 MB of JSON) leaves the page to fetch in the browser as before, which is when the pending state below shows. Size: the route samples are capped at `MAX_ROUTE_SAMPLE_POINTS` and sent twice (flat and in segments), about 0.5-0.7 MB with the usual sensors, and the power, heart-rate, altitude and speed series are not capped, about 70 KB more per hour at 1 Hz, so only a ride of roughly ten hours or more falls back. The page payload is not cached like the API's 304, so each `router.refresh()` on the page (after a reply, an alt-text edit, Make primary) sends it again (about 60-100 KB gzipped).
- **The map hands over from the route image.** While the route loads the map shows no loading mark and no "Open route map image" key: the stored image is complete content and is itself the button that opens it (on the activity page the Analysis section announces the load, so the map passes `announceLoading={false}`). With no stored image the frame is a skeleton until the route arrives. When the first interactive map renders, the image stays laid over it (`route-map-cover`, `aria-hidden`) until that map is ready (GL: `idle` after the route is framed, or `MAP_COVER_MAX_MS` after `load`, whichever comes first; MapKit: `onDrawn`, once the overlays are in and the region is set, so its tiles may still be filling in), then fades out. Over an Apple map it carries the same `AppleMapsChip` as the static preview, since the crop cuts Apple's baked-in logo. Until then each engine's own load watchdog bounds it: a map that never loads falls back to the static preview. The image shows the recording the page arrived with, so `FitnessStatusDetail` passes `coverWhileDrawing` only while that recording is on screen; once another is picked, or the first map is taken down for the static preview, the cover does not return.
- **While route data is pending**, Overview uses the status and fitness-file summary already in the page to keep known rows in place: distance and duration shape the activity group, stored power and heart-rate totals keep their groups and derived rows. The summary has no availability flags for calories, laps, cadence, left/right balance or decoupling. For these route-only rows, a structured file with summary power or heart rate is the best available signal; a sensor-free sparse ride reserves only its speed row, not calories, laps or sensor groups. Cadence uses the same sensor signal for structured running and riding files. The placeholders contain no route values or coordinates.
- **Analysis** charts every series the file recorded (elevation, speed, power, heart rate, cadence, temperature and the grade derived from elevation) on one shared time axis, overlaid or as separate rows, with a readout that follows the pointer and moves a marker on the map. The axis is elapsed time with each pause (an auto-pause or a stop, found as in `estimateRecordingSeconds`) cut down to one usual record gap (`buildChartTimeAxis`), so the lines run on across a stop instead of breaking, as on Strava; its labels and the readout's time are on that clock, and laps, climbs, the crosshair and the map marker convert through `toChartSeconds` / `toElapsedSeconds`. Empty time before the first sample and after the last one is cut the same way, including the head and tail a privacy zone hides from other viewers, so those count as pauses too. Graph display switches Separate/Combined with a `SegmentedControl` and picks the series with `SeriesToggle` chips (`FitnessAnalysisCharts.tsx`, shared with Compare's stream toggles): on, a filled swatch and a border in the series colour; off, full-contrast text and an empty swatch. Compare's toggles count the recordings that have a stream ("1 of 2") only when some lack it. A "Show pauses" switch in Graph display (off by default, shown only when the activity has a pause) goes back to plain elapsed time with each pause shaded. Activities with no GPS track are charted from `metricSamples`. A band of laps above the chart, all the same width (scrolling once they reach their minimum), picks a lap; a lap or climb picked here or in its table is shaded on the chart and drawn over the route on the map.
- The Analysis loading state sizes its series chips from the summary: elevation and grade from stored elevation, speed from stored distance and duration, power and heart rate from their stored totals, and cadence from the structured-file sensor signal. It reserves the lap band only when a structured file also has summary sensor totals (matching the Overview laps row), sizes the controls hint for its two-line wrap below 520px when a map is present, and reserves the combined chart title, time labels and plot at the chart's plot height. A route-data load that fails with no answer, a 408, a 429 or a 5xx is tried once more on its own after `ROUTE_DATA_SILENT_RETRY_MS` (1 s) before the page says anything (any other 4xx shows at once); a Retry the reader presses answers at once. If it still fails, one warning `Alert` ("Couldn't load the route and charts for this activity", then "Try again in a moment." with Retry, or "The route data for this activity isn't available." with no Retry for any other 4xx, which another try would only repeat) sits at the top of the sections column, above Overview, and is the only thing that says so: Overview drops its reserved rows and keeps only what the stored summary gives, the sections that need the route (Analysis, Best efforts, the zone and power charts, laps and climbs) are left out, and the map keeps its route image with no banner of its own (the map's own banner is only for an interactive map that failed to draw, inset clear of the expand control). Retry moves focus to the Analysis loading region that replaces the alert, then to the next alert's Retry if that load fails too (the alert itself when it has no Retry), or to the Analysis heading (Overview's when there is no Analysis) once it loads, but only for that Retry's own load and only when the loading region still held focus as it went (a reader who clicked elsewhere meanwhile keeps their place). That heading, or an alert with no Retry, takes focus without a ring, as a reading position.
- **Best efforts** (the best average power for 5 s, 1, 5, 20 and 60 min; for the owner, a trophy and "PR" on each that equals their all-time best), then heart rate zones, power zones, the power distribution and the power curve. Each is left out when the file has no power or heart rate; power zones are also left out until the author sets an FTP, and for anyone but the author. The author sees their own zones; others see the default ones (see **Training zones** below).
- **Laps and Climbs** are two tables with the same columns (time, distance, speed or pace, power, heart rate, cadence, gain, grade), each column shown only when one of them has a value for it; below `sm` a table keeps the name, distance and time (Laps) or gain (Climbs) and folds the other figures into a mono line under the name. Laps come from the file and are shown only when there are at least two. Climbs are detected from the elevation (`detectClimbs` in `fitnessActivityMetrics.ts`): altitude is smoothed over five points; a climb runs from a low point to the highest point before the road gives back 10 m or stays flat for 1,000 m; each end is trimmed while the next 200 m rises by less than 2%; and it is kept only when it gains at least 20 m over at least 300 m at an average of at least 1%.
- Running cadence is shown in steps per minute (the file's per-foot value doubled) and labelled `spm`.

The power and heart-rate figures (best efforts, normalized power, time at 0 W, the power distribution and the heart-rate zones) are timed against how long the recorder was running, not elapsed time: the larger of the file's moving time and the timeline's own record gaps with long pauses taken out (`estimateRecordingSeconds`). An auto-paused file has no records for its stops, and a recorder that keeps writing through them (smart recording, about one record every 2 s) runs for longer than its moving time, so neither is read against the wrong clock.

#### Training zones

The zone charts on the author's own view use their training zones, set at **Fitness → Zones** (`/fitness/zones`) and stored as three nullable integers on their `general` `fitness_settings` row: `maxHeartRate` (100–240 bpm), `restingHeartRate` (30–120 bpm, below max) and `functionalThresholdPower` (50–700 W). `POST /api/v1/fitness/general` takes all three together (`null` clears one) and validates them with zod; `GET` returns them. Each save is also dated in `fitness_threshold_history` when they changed, for the training load (see **Training load** above). The page reads them on the server (`getTrainingZoneSettings`, which passes only those three fields on, never the row's privacy locations) and passes them to the client, which buckets the samples. The maths is `lib/fitness/trainingZones.ts`, dependency-free so the settings form previews the same zones the page draws; every bound is rounded to a whole number and Z1 always starts at 0:

- **Heart rate, max HR only:** Z1–Z5 (Recovery, Endurance, Tempo, Threshold, Anaerobic) start at 0, 66 %, 76 %, 85 % and 92 % of max HR (186 bpm gives 123/141/158/171).
- **Heart rate with resting HR (Karvonen):** each bound is resting + share × (max − resting), with shares 60 %, 70 %, 80 % and 90 % for Z2–Z5. A resting HR without a max HR is stored but has no effect.
- **Power (Coggan):** six zones (Active recovery, Endurance, Tempo, Threshold, VO2 max, Anaerobic) start at 0, 55 %, 75 %, 90 %, 105 % and 120 % of FTP (260 W gives 143/195/234/273/312). Unlike heart rate, 0 W readings count (coasting is Z1). Z1–Z5 share the heart-rate palette and Z6 has its own violet (`ZONE_COLORS`), so the top two zones never read as one colour. The activity page's zone panels and the Zones preview draw every row with the same `ZoneRow` (`lib/components/fitness/ZoneRow.tsx`).
- **Defaults:** without a max HR the heart-rate chart uses the fixed zones every activity used before (122/142/158/172 bpm) and says "Default zones" under it. A remote author never has personal zones here.

**Who sees the personal zones.** A personal zone's bounds give away the author's max HR, resting HR or FTP, so the page loads them only for the author's own view (a local status whose `actorId` is the signed-in actor): `page.tsx` passes `trainingZones` only then, and the client buckets the samples with them. Every other viewer, signed in or not, gets no zone inputs at all and sees the default heart-rate zones (with their ranges and "Default zones", since those are no one's own numbers) and no power-zone chart. The numbers never reach their page data. `FitnessStatusDetail` also ignores zones passed for anyone but the author, as a second guard. With an FTP the author's row can hold four sections (heart-rate zones, power zones, power distribution, power curve), which pair up two by two, and the loading skeleton reserves the same four (`distributionGridClass`).

All of the maths is pure and unit-tested: `fitnessActivityMetrics.ts` (the timeline, splits, climbs, power and heart-rate figures), `activityAnalysis.ts` (what the page derives from one route-data response) and `fitnessChartData.ts` (chart geometry).

### Comparing recordings

`<activity path>/compare?files=a,b` (`app/(timeline)/[actor]/[status]/compare/`) lines up two to four (`MAX_COMPARE_FILES`) of the recordings merged into one activity, with or without GPS, so an indoor trainer file and a virtual-ride app's file of the same ride can be read stream by stream. It never compares files of different activities. Only the activity's owner can open it (anyone else gets a 404, and a signed-out visitor the sign-in page), and only once the activity has two finished recordings (`getCompareRecordingsHref`; with fewer the page sends the owner back to the activity). Ways in: Compare on the activity's Analysis section and the compare button beside its recordings picker, both shown only then; Add recording on the page puts back one of the activity's recordings that was taken off it. Without `files` the page shows the first four, primary first, and the last recording on it cannot be removed.

- **Data.** `page.tsx` resolves the status as the activity page does, checks `canCompareStatusRecordings`, and reads the page data with `getComparePageData`: the requested ids among the activity's finished recordings, in the order asked, a count of the rest, its other finished recordings for Add recording, and the owner's training zones. Each file's streams come from `GET /api/v1/fitness-files/:id/route-data?detail=streams`, which answers the owner only (404 for anyone else, even on a public post, since it skips privacy trimming) with one column per stream from the cached payload (`toCompareStreams`, at most `MAX_COMPARE_STREAM_POINTS`, about one sample a second for two hours) and no positions. A file with a GPS track is read from its positioned samples, so records before the first fix or in a tunnel are not in its streams (the parser keeps position-less samples only for a file with no position at all).
- **Alignment.** Files from overlapping clock spans are one session and line up by clock (`isSameSession`); otherwise from each start with pauses cut short (a gap over 10 s, or over three usual record gaps for a file recorded less often, counts as one usual gap). Distance is offered when every file has it, and From lap when every file has at least two laps (laps are placed by their clock time when they have one, so a late first GPS fix does not shift them). Per-file offsets (±1 s steps, within ±10 min) and Auto-sync (`estimateSyncOffset`: the shift within ±2 min, on the chosen axis's own clock, moving or lap time, with the best power, else heart-rate, correlation) live in the URL beside `axis`, `base` (the baseline file) and `lap`; `offset` follows the order of `files`, and a file the server left out takes its offset with it.
- **Views.** One chart row per metric, coloured by file (A–D, `COMPARE_FILE_COLOURS`, whose letter tiles' `letter` colour clears 4.5:1 on its fill in both themes, checked by `palette.test.ts` against Tailwind's own values), with a shared crosshair and a power-difference row against the baseline; a summary table (with each value's difference from the baseline), a power curve computed from the streams (stored best efforts exist only for a post's primary file), heart-rate and power zones, and laps matched by number.

All of the maths is pure and unit-tested in `lib/fitness/compareStreams.ts`.

## Maintenance Scripts

Fitness maintenance scripts live in `scripts/`:

- `scripts/fitness/importStravaArchive.ts`
- `scripts/fitness/resumeStravaProcessing.ts`
- `scripts/fitness/recreateFitnessRouteHeatmaps.ts`
- `scripts/fitness/fixStuckFitnessProcessing.ts`
- `scripts/fitness/diagnoseFitnessImport.ts` — read-only preflight: which database, actor, Strava settings/token, stored files, and same-ride overlap
- `scripts/fitness/repairFailedFitnessImports.ts` — re-runs failed **and** crash-orphaned imports (stuck at `pending` with no status after an uncatchable OOM/SIGABRT)
- `scripts/fitness/importStoredFitnessFile.ts` — rebuilds a post from the already-stored file with no Strava call (deleted-from-Strava case); merges same-ride files into one post
- `scripts/fitness/backfillFitnessBestEfforts.ts` — computes `fitness_best_efforts` for an actor's already-processed files from their cached route data, parsing the stored file (and caching its route data) only for a file with no current cache row; pages through the files 200 at a time and skips files that already have efforts and secondary (non-primary) recordings, which never count toward a record, so it is resumable and idempotent; a file with no power and no run distance stores nothing and is read again (from its cache) on the next run; supports `--actor-id <id>`, `--dry-run [true|false]` and `--force` (recompute every file)
- `scripts/fitness/backfillFitnessTrainingLoad.ts` — the same backfill for `fitness_file_loads` (shared runner `scripts/fitness/fitnessFileBackfill.ts`); skips files that already have a row
- `scripts/fitness/importFitnessGear.ts` — creates gear and component history from a JSON file and attributes existing activities to it, by Strava activity id or file name where the file names one and by `activityStartTime` otherwise, for activities imported before gear tracking existed; reports the activities left with no gear, which is what a gear total short against Strava is short by; idempotent, supports `--dry-run`, `--overwrite` and `--tolerance-seconds`
- `scripts/fitness/convertStravaExportToGearImport.ts` — builds that import file's assignments from a Strava export's `activities.csv` (the only record of which gear each historical activity used), merged with a hand-authored gear description
- `scripts/fitness/retrigerStravaActivities.ts`
- `scripts/fitness/runImportStravaActivity.ts`
- `scripts/fitness/listStravaWebhooks.ts`
- `scripts/maintenance/describeStravaPhotos.ts` — describes photos older Strava imports attached with the activity's name; a dry run by default (see [Describing Old Strava Photos](maintenance.md#describing-old-strava-photos))

Every recovery script prints the resolved database target on start — check it is
your production host, since `.env.local` shadows `.env.production` even under
`NODE_ENV=production`.

See [Maintenance Scripts](maintenance.md) for general script guidance.

## Security and Privacy

- Fitness files can contain sensitive location data.
- Fitness posts default to private visibility in Strava flows unless the user chooses otherwise.
- **An activity's own Strava privacy setting is not carried over.** Every activity imported from Strava is posted at the actor's configured import visibility, including ones marked "Only you" or "Followers" on Strava. The default is safe — `private` at every layer, which is followers-only — but an actor who selects public or unlisted federates those activities world-readable, route map and stats included. The setting is disclosed in the Strava settings form, which warns when public or unlisted is selected; the archive upload is the one import path that does not read it and carries its own visibility instead.
- **One reader resolves that setting.** `resolveStravaDefaultVisibility` (`lib/services/strava/defaultVisibility.ts`) is what both the webhook route and the import job call. `fitness_settings.defaultVisibility` is a plain varchar whose row mapper asserts rather than parses, so a value the write path would have rejected can still be read back; anything that is not a visibility falls back to `private` and is logged. Both arms must share the one reader: the job's arm is the one every retry and repair path takes.
- **A Strava webhook event is imported only for the athlete it belongs to.** Strava allows one webhook subscription per app, so every athlete's events arrive at whichever connection registered it. The token identifies the fitness settings row (and so the actor), but the event's `owner_id` is the Strava athlete id; the import job compares it with the athlete id stored on the connection (`providerUserId`, written by the OAuth callback) and skips the event on a mismatch, before any Strava fetch. The webhook route requires `owner_id` on an activity `create` event and refuses one without it, so the check cannot be skipped by a missing field. Strava's refresh-token response carries no athlete, so a connection made before the id was stored has none to compare against: the job asks `GET /api/v3/athlete` once with the connection's access token, stores the answer as `providerUserId`, and then applies the check. If that lookup fails the event is imported as before and the failure is logged, so an existing user is not broken by the extra request.
- Privacy locations trim the head and tail of a route — not its middle — from route maps and route-data responses. A route that re-enters a zone part-way through is exposed there; see the Processing Pipeline above for why. When the trims leave no route, the map image is not rendered at all.
- **Route heatmaps are the exception, and always were: the trim changes what the owner's own view highlights, not what a public embed shows.** The heatmap cache stores the head/tail flag per activity — annotated per file, before the activities are pooled, so every activity's own ends are marked rather than only the first and last of the pool — and the owner's authenticated view renders those segments distinctly. `flattenPrivacySegmentsForPublic` then drops the flag for public and shared embeds while **keeping every coordinate**, deliberately: a hole where a route's ends should be pinpoints the private location as precisely as the coordinates do, so neither a gap nor a highlight is an option. Public heatmap embeds therefore render full near-home geometry, unchanged by this rule. See the comment on `flattenPrivacySegmentsForPublic` for the trade-off the instance owner accepted.
- **The uploaded file is owner-only, because trimming cannot apply to bytes the server merely stores.** `GET /api/v1/fitness-files/:id` serves the original `.fit`/`.gpx`/`.tcx`, which still contains the full track including the ends the map and route data trim — so serving it to a viewer hands back exactly what every other surface had just hidden. The route is restricted to the owner, and so is every download surface: the owner downloads the selected recording from the icon button beside the "Recorded with" picker (the "Original file" button where nothing names a device), and nobody else sees a download there. **The file name is not owner-only**: it still renders for every viewer on the shared post's fitness card and the DM attachment card, where it is the card's label, and the picker labels a recording by its device with the file name as the fallback when there is none, so a GPX export with no device information shows its file name to visitors in that menu. Only the download goes — if you would not want the file name itself read by strangers, rename it or keep the activity below public visibility. Nothing federated is affected: the URL is stripped from every outbound payload and never appeared in an email.
- **Fitness objects must never be reachable through the media route, and `GET /api/v1/files/*` refuses them.** This guard is load-bearing, not defensive: with `ACTIVITIES_FITNESS_STORAGE_TYPE` unset — the default — fitness storage falls back to media storage _inside the media root_, under a `fitness/` key prefix in the same S3 bucket, or a `fitness` directory under `ACTIVITIES_MEDIA_STORAGE_PATH`. The media route has no access control at all and redirects to the public CDN hostname when one is configured, so without the reservation it is a way around the owner-only gate above. The reserved prefixes come from `getMediaReservedFitnessPathPrefixes` and cover the configurable `ACTIVITIES_FITNESS_STORAGE_PREFIX` as well; media objects are written under `medias/` — including route maps and their JPEG email copies — so nothing legitimate is caught.
- Best efforts and records are the owner's alone: the records route reads only the signed-in actor's rows, and the activity page reads the PR durations only for the post's owner. Nothing about them is federated or in the status payload.
- File type validation and quota enforcement prevent unsupported uploads and storage abuse.
- Anonymous public route-data responses rely on HTTP caching plus upstream deployment controls for flood protection. Configure a CDN or reverse-proxy rate limiter for `/api/v1/fitness-files/*/route-data` on self-hosted public instances.

---

## Contributor rules

Read the applicable rules and review checks below before changing this subsystem. The mandatory workflow remains in [AGENTS.md](../AGENTS.md) and [CONTRIBUTING.md](../CONTRIBUTING.md).

- [Fitness Stat Strips](#agents-fitness-stat-strips)
- [Apple Maps Basemap](#agents-apple-maps-basemap)
- [Fitness Activity Dates](#agents-fitness-activity-dates)
- [Fitness Route Heatmap Pyramid](#agents-fitness-route-heatmap-pyramid)
- [Fitness Gear](#agents-fitness-gear)

<a id="agents-fitness-stat-strips"></a>

### Fitness Stat Strips

- **Every labelled stat strip renders through `StatStrip`**
  (`@/lib/components/surface/StatStrip`): the `band` variant (the activity
  post's edge-to-edge figures band), the `chip`
  variant (the inline fitness chip in a timeline post) and the `summary`
  variant (the hairline totals strip of the Fitness overview, the gear and
  Device pages, Gallery, Albums and Files, filled with `StatCell`s). Do not
  hand-roll a `grid-cols-*` strip beside them, and put a new stat strip on this
  component rather than on a threshold of its own.
- **The column rule is a CONTAINER query, never a viewport breakpoint.** The
  design system's `FitnessKit.StatGrid` and `FitnessChip` grids measure their
  own width with a `ResizeObserver` for the same reason `useCompactActionBar`
  does on the post action row: a strip can sit in a narrow column on a wide
  window. A viewport breakpoint cannot see the column a strip sits in: on a
  tablet the detail page would keep four `text-[28px]` tiles side by side in a
  565px column and wrap "31.1 km/h" onto two lines, while a chip in a wide
  column stays needlessly 2-up at any window under 640px.
- The three variants differ, and it is the type size that separates them.
  `detail` is 2×2 and 4-up from **560px** (values are 24px, so a cell needs
  ~130px), the activity design's own layout. `chip` is 2-up and 4-up from **424px**
  (`text-sm` values fit four cells in 4×100px + 3×8px of gap) and never drops to
  one column — a 4-row chip in a feed is a worse trade than a slightly tight
  cell. `summary` (the overview's Activities / Distance / Duration / Elevation)
  is 1-up below **16rem**, 2×2 from **16rem** and 4-up from **43.75rem**
  (256px and 700px at the default text size): its values are `text-xl` and a
  long total such as "1,234h 56m" needs ~175px a cell. Its thresholds alone are
  `rem`, not `px`, so they follow the reader's text size: at 200% text a narrow
  column stacks to one column rather than clipping "22.2 km". A 1px gap over a
  border-coloured track draws its hairline dividers.
- The activity page's best efforts use the `summary` strip's five-value
  layout (`columns={5}`: three over two, then 5-up from **30rem**), and on a
  column of 520px or less a list with a bar per duration instead.
- `@container` goes on a **wrapper**, never on the grid itself: a container
  query styles a container's descendants, not the container, so a grid cannot
  both establish the container and read it. Not test-guarded: jsdom does not
  evaluate container queries, so check it in a browser.

<a id="agents-apple-maps-basemap"></a>
<a id="review-apple-maps-basemap"></a>

### Apple Maps Basemap

- **Every Apple-rendered map draws the `mutedStandard` basemap, interactive and
  static alike.** The four MapKit components (`ActivityRouteMapKit`,
  `RouteHeatmapMapKit`, `RegionMapKit`, `PrivacyZoneMapKit`) pass
  `mapType: mutedStandardMapType(mapkit)` to `new mapkit.Map(...)`, and the Web
  Snapshot URL that renders stored route images carries the same basemap as
  `t=mutedStandard` (`lib/services/fitness-files/appleMapsSnapshot.ts`). It is
  the standard road map with its land, water and POI colours de-saturated, which
  is the same reason the GL providers render heatmaps on `light-v11` /
  `positron`: the route lines, heat runs and privacy circles drawn on top have to
  stay the most prominent thing on the map. Do not give one surface its own map
  type, and do not re-enable `showsMapTypeControl` — a reader switching to
  satellite loses that contrast.
- **Every interactive map follows the page's theme.** On a dark page the Apple
  maps draw MapKit's dark `colorScheme` (`useMapKitColorScheme`, which sets it
  on the live map when the theme changes, so its view and overlays stay), and
  the GL maps draw the provider's dark style (`buildGlProviderOptions` with
  `{ dark: true }`: OpenFreeMap `dark`, from the same origin, so no CSP
  change). A theme change rebuilds a GL map on the new style (the planned-route
  map is keyed on the theme, since it reads its provider once), except the
  heatmap region picker, which swaps the style in place (`setStyle` with
  `diff: false`; one standing `style.load` listener re-adds the box when its
  source is missing, so quick toggles add it once) so the drawn box and
  view stay and the reader's location never re-seeds it. Both read
  `useIsDarkTheme` (the `.dark` class on `<html>`), so they need no
  `ThemeProvider`. Stored route images are always the light basemap: the cover
  the activity page shows while its map draws is dimmed on a dark page
  (`dark:brightness-[0.55]`) so the frame does not flash bright.
- **`mutedStandardMapType` falls back to the literal on purpose.**
  `mapkit.Map.MapTypes` is a static of the `map` library rather than of
  `mapkit.core.js`, and every component builds its map inside a `try` that drops
  the whole map to the static/OSM fallback renderer on throw — so reading
  straight through an absent `MapTypes` would trade a purely visual option for no
  Apple map at all. The enum member is defined as exactly
  `MAPKIT_MUTED_STANDARD_MAP_TYPE`, so the fallback renders identically. The test
  double carries the real static, so the components exercise the enum read.
- The snapshot module keeps its own copy of the literal rather than importing the
  component one: it is server-only (`lib/services/**`) and must not reach into
  the client component tree — see **Server/Client Module Boundary** in `docs/architecture.md`.
- Adding a query parameter to the snapshot URL shifts `MAX_SNAPSHOT_OVERLAYS`,
  which is derived from `buildPath`. Re-check the ceiling rather than assuming
  it.
- Changing the basemap does **not** restyle already-stored route images. They are
  re-rendered only by **Redraw maps of older posts** (`/fitness/privacy`,
  `POST /api/v1/fitness/general/regenerate-maps`).
- **`ActivityRouteMapKit` draws its own +/− buttons, so it creates the map with
  `showsZoomControl: false`.** MapKit's native zoom control is on by default and
  would otherwise be a second pair, partly under the "Apple Maps" chip
  (`AppleMapsChip`). The other three MapKit components draw no zoom buttons of
  their own and keep the native one.
- **The static route preview keeps the Apple attribution visible.** Apple bakes
  its logo into the lower-left corner of the stored snapshot, and the activity
  detail page shows the image `object-cover` in a frame wider than its 4:3, which
  crops that corner off. `ActivityMapPanel` therefore draws the same
  `AppleMapsChip` (bottom-left, where the logo was) over the preview whenever the
  instance's map provider is Apple. The crop is left alone: pinning it to the
  bottom would trade the logo for the top of the route. The provider is the
  instance's current one, not the one that rendered a given image — which is not
  recorded — so an image Apple failed to render (and OSM drew instead) or one
  from before a switch to Apple still carries the chip, while an Apple-rendered
  image on an instance that has since switched away shows none (its logo stays
  cropped) until **Redraw maps of older posts** re-renders it.

<a id="agents-fitness-activity-dates"></a>

### Fitness Activity Dates

- **A fitness post's `createdAt` is NOT the activity's start time — read
  `fitness_files.activityStartTime`.** A post created through
  `importFitnessFiles` was backdated to the earliest target activity's start —
  or, with no parsed start time, to the fitness file row's own `createdAt` —
  until the Strava webhook opted into `postAtImportTime`
  (`lib/jobs/importFitnessFilesJob.ts`), which stamps the status when the import
  publishes it so a just-finished ride is not filed hours down the timeline
  behind everything posted while it was still being ridden. It does that for
  ANY activity the webhook delivers, however old — Strava fires `create` for a
  late device sync and a back-dated manual entry too. Every other caller still
  backdates, because each replays history. Do not read any of that as "the two
  used to be equal" and derive one from the other for old rows: they already
  diverged for a merged multi-device activity whose primary file is not its
  earliest (`createdAt` follows the earliest start, `status.fitness` follows
  `isPrimary`, and the primary is the LONGEST outdoor file), for a file whose
  parse yielded no start time at all, and for the streamless Strava fallback
  note, which never reaches `importFitnessFiles` and has always been stamped at
  import time. Anything rendering, sorting or grouping by "when the activity
  happened" therefore has to read the file, not
  the post: `FitnessStatusDetail`'s date, the import email
  (`fitness?.activityStartTime ?? status.createdAt`) and
  `getActivityImportGroupKey` all do. The status payload carries
  `StatusFitnessFile.activityStartTime` precisely so a surface holding only a
  status has it — a surface that substitutes `status.createdAt` silently
  starts dating rides wrongly the moment the two diverge. The post's own `createdAt` remains correct for what it means: when
  the post was published, which is what the timeline, the relative timestamp and
  the ActivityPub `published` should show.
- **The detail page shows that start time in the viewer's own time zone**, and
  any surface that files an activity under a day (such as the training
  calendar) must bucket by the viewer's zone too: otherwise a 23:30 run in New
  York is dated the 24th on one and the 25th (its UTC date) on the other. The
  server does not know the viewer's zone, so
  `ActivityStartTime` (`app/(timeline)/[actor]/[status]/ActivityStartTime.tsx`,
  a `FormattedTime` in `lib/components/formatted-time.tsx`) renders UTC on the
  server and during hydration and switches to local time on the next render via
  `useHasHydrated` (`lib/hooks/useHasHydrated.ts`). Do not
  format it in the browser's zone during render and paper over the mismatch
  with `suppressHydrationWarning`: React then keeps the server's UTC text.
- **The overview's days are viewer-local, end to end, and the database never
  sees a time zone.** The client sends calendar days plus its IANA zone
  (`useViewerTimeZone`), and `localDayWindow` (`lib/fitness/calendar/localDay.ts`)
  turns them into one half-open instant window, which all three reads (summary,
  calendar, day details) apply as a plain `activityStartTime` comparison through
  the single `countableActivitiesInWindow` predicate. The calendar then buckets
  the rows into days in JavaScript with `bucketByLocalDay`, which checks each
  bucket against the same `startOfLocalDay` that built the window, so a day's
  calendar entry, its day details and the summary cannot disagree. Do not
  bucket in SQL (`DATE(... AT TIME ZONE ...)`, `strftime`, an `isSQLite`
  branch): that is how the calendar used to bucket by UTC date, and a SQL
  expression cannot share the window's day boundaries, daylight-saving days
  included. "Today" and which days are future also come from the viewer's zone.
  Gear dates stay UTC.

<a id="agents-fitness-route-heatmap-pyramid"></a>
<a id="review-fitness-route-heatmap-pyramid"></a>

### Fitness Route Heatmap Pyramid

#### Folding and claiming a build

- **Tile visit counts ACCUMULATE, so an activity must be folded into a build
  exactly once.** Folding one twice inflates its heat permanently, and unlike a
  missing tile nothing downstream can detect it — the number is wrong, not
  absent, and if the build's `version` never moved then completion's stale sweep
  can never clear it either. Every rule below exists for that one hazard.
- **The fold gate is POSITIONAL, never a counter.** A build folds an activity
  only when its own `(createdAt, id)` cursor says it has not already, with the
  scan running descending. Counting scanned files cannot tell honest progress
  from a page already seen — a redelivered page after a crash, an offset shifted
  because an activity was uploaded between two passes, a lost progress write all
  look identical to a counter. It guards the double-fold direction only: the
  scan is still the legacy integer paging, so an activity DELETED from the part
  already scanned shifts every later row up an offset and the file between is
  never presented to the gate at all. That hole is inherited (the legacy blob
  skips the same activity in the same run) and heals on the next full generate;
  closing it means resuming on the build's own keyset cursor.
- **The cursor advances for every file the pass finished with, GPS or not, and
  it advances WITH the fold.** With, rather than after, because a flush can fire
  part-way through an activity and writes its tiles and cursor in one statement.
  For every file, including one whose download or parse threw, because a build
  with no cursor cannot be resumed — so a pass whose files all threw would hand
  its own continuation a token the claim then refuses, releasing the build, and
  every later pass in the chain carries a non-zero offset and can start nothing
  either. That is why the advance lives in a `finally`, not at the end of the
  `try`.
- **Resuming a build requires presenting its token, not declaring an intent.**
  Keeping a build's `version` means adding to its tiles, which is safe only for
  a pass carrying on from where that build left off. `resume: true` on a job is
  NOT that: the heatmap API sets it for any retry of a failed or partial region
  row, carrying that row's offset and no pyramid token.
- **A pass that provably cannot own a build must not CLAIM one.** Only a pass
  scanning from the beginning or carrying the build's token can cover what a
  build promises, and both are knowable from the job data before the claim —
  which matters because the claim is destructive: its compare-and-swap bumps
  `version`, stamps `generating`, and clears the counters, the cursor and
  `completedAt`. Deciding afterwards is too late; a routine region-row retry
  would take a healthy completed pyramid to a failed, empty one over tiles it
  no longer described, and rebuild nothing. A claimer at offset zero with no
  token
  still gets a fresh version — a full rebuild that sweeps the old build away,
  which is merely wasteful where the alternative is silently wrong.
- **Every fence names the pyramid ROW as well as `claimSeq`.** The sequence
  counts from zero per row and clearing an actor's heatmaps deletes the row, so
  token 1 before a clear and token 1 after it are different builds — the
  likeliest collision there is. This applies to the claim, the tile flush, the
  progress/status write and the completion sweep alike — the sweep especially,
  since it is the write that DELETES: unfenced, a build sweeping at version 2
  whose call landed after a clear would delete the replacement build's
  version-1 tiles, and that build would then stamp itself `completed` over
  tiles that were gone. The tiles are keyed by that row too
  (`(pyramidId, tileKey)`), so a write that passes the fence can only reach
  its own row's tiles, never another variant's.

#### Failure handling and completion

- **Tile work never fails the run.** Every map renders the pyramid, but only
  after its first batch of tiles resolves — until then, and whenever a fetch
  fails, it draws the untiled blob. So losing a build costs zoom detail while
  failing the run costs the user the heatmap they can actually see.
  - Every tile-path error — the tiler, a flush, the completion — abandons the
    build, records why on the pyramid row, and lets the legacy path finish.
  - Two writes have nothing to record on and are only logged: the CLAIM,
    because its compare-and-swap and the read confirming it share one
    transaction, so it either happens and is reported or does not happen; and
    the completion SWEEP, which runs after the build is already `completed`,
    so its failure leaves stale tiles for the next build's sweep and nothing
    else.
  - The claim's exception is a transaction that commits and loses its
    acknowledgement, where the row is claimed and the caller never learns
    it: that build waits out the staleness window like any other whose worker
    died. The same shape applies to the completion write, whose caller treats
    a lost response as a failure and releases a build that is in fact
    finished; both are what an at-least-once queue and a non-idempotent write
    cost, not something a guard here removes.
- **A build this pass was CARRYING rather than holding is released from one
  place, the handler's `finally`.** Four separate guards drop a continuation,
  and a per-guard release is easy to miss on any of them; no per-guard release
  covers a throw between reading the token and making the claim either. The
  release is unconditional because it is fenced on the carried token and every
  claim moves the token: once this pass adopted the build, or anyone else took
  it over, it matches nothing. (A build the pass went on to CLAIM is a different
  thing, and is released at each of the exits that can abandon one.) A dropped
  continuation is the case that matters most — it holds the only copy of its
  build's token, so walking away strands the build AND refuses the Generate that
  displaced it, for the whole staleness window.
- **A build only completes over a history it actually scanned, counted again at
  the moment of the decision.** The count comes from a fresh
  `countFitnessFilesByActor`, because the snapshot taken before the scan is
  blind to exactly the upload in question.
  - It catches an activity ADDED during the build, where the recount rises
    above what the scan reached — but only while that rise survives to the
    decision: the recount runs AFTER the scan, so a deletion landing between
    the final page read and it cancels the shortfall exactly, and the build
    completes having re-presented a file. That window is why the fold's
    `foldedThisFile` guard is not redundant with this check.
  - It does NOT catch an activity DELETED from the already-scanned part: that
    shift skips a file AND lowers the recount by the same one, so the pass
    looks exactly as covered as it would have been, and the build completes
    missing an activity until the next full generate.
  - `completedAt` is what makes the next claim answer `already-fresh`, so
    certifying a scan that fell short does not merely lose tiles — it
    refuses the regenerate that would have picked them up, turning a
    transient hole permanent.
  - An activity uploaded while the build runs sorts first and lands before
    the offset a continuation resumes at, so it is never presented to the
    fold gate at all; the pass hands the build back rather than stamping it.
- **A build that could not READ every file it walked past still completes, and
  says so on the row.** The cursor advances for a file whose download or parse
  threw — it must, or the build is unresumable — so "reached the end" and "read
  what it reached" are different facts, and the second one is a degradation
  the row records in `error` rather than a reason to withhold the build.
  Refusing to complete would wedge any actor with one permanently unreadable
  object, which the legacy blob simply skips.
  - The unreadable count is carried across continuations with the build's
    token, because the pass that finishes a long history is rarely the one
    that hit the outage and a per-pass count reads `error: null` over a build
    that lost activities.
  - Withholding the SWEEP does not protect the missing geometry: tiles are
    one row per `(pyramidId, tileKey)` and `mergeTileDelta` REPLACES a tile
    whose stored version is older, so a readable activity destroys an
    unreadable one's contribution to every tile they share — and it would
    block the sweep forever for an actor with a permanently unreadable
    file, so activities deleted since the last build never left the pyramid.
- **Completing a build and sweeping the previous one's tiles are separate
  steps.** The sweep runs after the guarded completion write has already
  stamped the row, and the release that a completion failure triggers is
  fenced on a token completion does not move — so a sweep inside the same
  `try` would rewrite a finished, correct pyramid to `failed` over the very
  tiles it had just certified. A failed sweep costs some tiles at an older
  version, which the next build's own sweep removes.

#### Gating and public shares

- **Tiles are stored UNCLIPPED and a region is applied when they are served.**
  A pyramid covers its sport and year everywhere, so whichever region row
  wins the claim builds the same tiles, and every region of that scope reads
  them. Which pyramid a surface may read is decided in one place per side:
  for the OWNER, `buildHeatmapTileSource` answers from the row's own pyramid
  (`pyramidVariantKey`) and refuses one of another variant; for everyone else,
  `getSharedHeatmapPyramid` is the only read and `buildSharedHeatmapTileSource`
  the only gate, and both answer for the full map alone (`isFullMapHeatmap`),
  whatever the row or the pyramid handed to them.
- **The public token route refuses any share the pyramid cannot answer, using
  the SAME predicate that decides whether a heatmap advertises a `tileSource`.**
  A share scoped to one sport or one year is not something the full-map,
  all-time pyramid can answer, and serving it from there publishes every sport
  and every year — a leak that region clipping cannot catch, because such a
  share is usually world-wide. Deriving the route's go/no-go from
  `buildSharedHeatmapTileSource` rather than re-deriving the conditions is what stops
  the serving path and the advertising path drifting apart. The predicate
  therefore tests `activityType` for null rather than for falsiness: the job
  keys only a null type as the full map (`pyramidVariantKey`), and reading an
  empty string as "no
  filter" here while the job read it as a filter matching nothing would serve a
  whole history behind a row showing none of it.
  The OWNER route has no such gate and needs none: every pyramid it can reach
  is the caller's own, so the sport and year come from its request.
- **On the public token route, clipping to the SHARED ROW's region is the
  security boundary — not a view option.** The caller sends tile indices and
  nothing else; the region comes from the row the token resolved to. Without
  that, a share cut to one rectangle is a lookup oracle for the actor's whole
  history. Out-of-region tiles are settled from their coordinates BEFORE any
  read, boundary tiles are clipped vertex by vertex through the untiled
  heatmap's own `splitSegmentByBounds`, and the classification is allowed to be
  pessimistic (a union covering a tile reads `partial` and clips to the same
  geometry) but never optimistic.
- **The region resolver FAILS CLOSED.** `getRegionBounds` answers `[]` both for
  the whole world and for a region string it could not parse a rectangle out
  of, and `[]` means "clip nothing" everywhere downstream — so a rect share
  whose stored token failed to parse would serve the world. Only the empty
  string, the world sentinel `serializeRegions` emits, reaches the unclipped
  path; anything else that resolves to no bounds is refused. It runs before
  the conditional-request check, so no response — 200 or 304 — is produced
  without it.
  - A writer really can produce such a row: a rectangle thinner than the
    0.01° serialization step is well formed, but rounding collapses it, and
    rows written before the serializer validated the rounded box still hold
    one. For such a row the generation job baked the whole world into the
    untiled `segments` too, so **all four PUBLIC surfaces** refuse it through
    the one `resolveSharedHeatmapRegionBounds` — the share page, the embed
    page, the embed image and the embed tile route. The OWNER tile route is
    deliberately not among them: it clips to the region its own
    authenticated caller sent. Over-refusing costs the whole share, not just
    its zoom detail.
  - Anything that PRODUCES a rectangle gates on `isSerializableRect`, the
    same predicate `serializeRegions` applies, so a producer and the
    serializer cannot drift — a box thinner than the 0.01° serialization
    step is well formed and still has no canonical key of its own, and
    saving one takes the WORLD's key.
  - The three route-heatmap surfaces that take a region from a client
    normalize it with the one shared `normalizeRegionParam`; the region-names
    route keeps its own variant, which answers null rather than `''` for the
    world sentinel because a world scope is not a nameable region.

#### Serving tiles

- **The public tile route reads the share row WITHOUT its geometry**
  (`getFitnessRouteHeatmapSummaryByShareToken`). It answers from the pyramid
  and needs the row only for its actor, status, scope and variant, while
  `segments` holds the entire untiled heatmap — which a panning viewport would
  otherwise drag off disk and through `JSON.parse` once per tile batch, and
  before the conditional-request short-circuit at that.
- **The public route re-encodes every byte it returns.** The owner path may
  forward a stored payload verbatim for a tile that needed neither clipping nor
  stripping; the public one always goes through `decodeTile` (which validates
  ranges) and back out through `encodeTile`. `flattenTilePrivacyForPublic` lives
  beside `flattenPrivacySegmentsForPublic` so both public surfaces answer to one
  doctrine — the privacy FLAG goes, the geometry stays.
- **Only a `completed` pyramid serves tiles, and only at its own `version`.** A
  build in flight has two versions in the table at once, and drawing them
  together shows heat no build ever produced. The version filter is not
  belt-and-braces: completion's stale sweep runs in its own `try/catch`, so a
  build that completes after the sweep throws leaves exactly those leftovers.
  The response reports the version it actually served (0 for none) and its keys
  are the ones the REQUEST named, never the ones the read returned.
- **Every read of the pyramid from a surface that is not about tiles is
  best-effort.** The owner's heatmap GET and both public pages read it only to
  publish a `tileSource`, so each wraps the call in `.catch(() => null)`:
  letting it throw would trade the whole untiled response — the map the user can
  actually see — for tiles it may not even have, which is the trade the rule
  above exists to forbid. The owner `GET`'s `lastOpenedAt` touch for a sport or
  year pyramid is best-effort the same way.
- **The `v` request parameter is a cache-buster, never a tile filter.** A
  well-formed version that has since moved is answered with the current tiles
  and the current version; refusing it would blank a map the instant a rebuild
  finished underneath a client still holding the previous `tileSource`. A
  MALFORMED one is a 400 on both routes — a client that thinks it is busting a
  cache with a value the server cannot read should be told, not quietly served
  from the entry it meant to bypass.
- **Both tile routes parse their query through one `parseTileBatchQuery`.** Two
  routes that must agree cannot each parse their own query: a divergence over
  a repeated parameter or a malformed `v` is how the next scope-bearing
  parameter becomes a leak.

#### Client rendering

- **The client picks its rung by rounding UP, and two unit conversions guard
  that.** GL reports zoom on a 512px tile grid while the pyramid is built on
  256px tiles, so `map.getZoom() + 1` is the pyramid's zoom; MapKit has no zoom
  at all and derives a FRACTIONAL one from its region and element width, never
  `getZoomLevelForBounds`, which returns the floor and would undo the rounding.
  - A view needing more than `MAX_TILES_PER_VIEW` is COARSENED down the
    ladder, not refused; the ceiling is sized ABOVE what real viewports ask
    for (273 tiles at 1280x720, 558 at 1920x1080, 984 at 2560x1440) because
    coarsening costs a whole rung of detail.
  - The tile cache must hold more than one view or a view evicts its own
    fetched batches — and it is bounded by VERTICES as well as tile count,
    since a decoded vertex is a ~82-byte object and the format has no
    per-tile point ceiling. Eviction never touches the current view's tiles.
- **The tile cache is keyed by variant AND version.** Versions count per
  pyramid, so a sport's pyramid and the full map can both be at version 3;
  switching between them clears the cache and aborts the pass in flight, so a
  late reply for the pyramid left behind is never drawn. "Only ever forward"
  compares versions within one variant.
- **Tiles REPLACE the untiled geometry, never draw beside it.** The two describe
  the same roads at different fidelities, so together every line renders at
  twice its opacity. The swap waits for a batch to resolve, so a pan never
  blanks the map, and a failed fetch leaves the previous view standing.
- **The GL and MapKit maps draw ONE heat ramp.** GL interpolates colour and
  width over the visit count in a data-driven paint; MapKit has no such thing,
  so each run's `Style` is sampled from the same stops at its own count —
  `heatColorForCount(count, HEAT_COUNT_COLOR_STOPS)` and
  `heatWidthForCount(count)` (stops in `HEAT_COUNT_WIDTH_STOPS`), both in
  `heatmapTiles/constants.ts` — rather than snapped to flat tiers, which painted
  every road ridden four to eleven times the same orange. Do not re-introduce a
  copy of the stops in either component.

#### The static share image and link-preview card

- **The STATIC share image reads the pyramid too, and enforces the same two
  boundaries the tile routes do.** `buildHeatmapSegmentsFromTiles` takes the
  heatmap ROW, not a bare actor id — pairing a scope with the wrong actor's
  history is the mistake the signature exists to prevent — reads only through
  `getSharedHeatmapPyramid`, gates on `buildSharedHeatmapTileSource` BEFORE the
  tile read, and clips every tile to the shared
  row's region.
  - Clipping cannot substitute for the variant gate: it bounds geography and
    nothing else, so a share scoped to one sport or one year drawn from the
    whole-history pyramid publishes every sport and every year.
  - The rung comes from the IMAGE's own size along whichever axis the
    renderer fits by (`min(width / spanX, height / spanY)`, in projected
    units — a degree of latitude is not a fixed number of pixels in
    Mercator), and geometry is placed with each ROW's own `z`/`x`/`y`, never
    the rung the view computed.
- **Each static renderer is offered the tiles FIRST and the stored blob SECOND,
  and the blob is why the dual-write still exists.** Tile geometry is one run
  per way per tile where the blob is roughly one polyline per activity, so a
  street-level view is hundreds of overlays rather than tens — a shape
  the basemap renderer cannot draw.
  - Apple refuses outright past `MAX_SNAPSHOT_OVERLAYS` (24), which drops
    those instances to the keyless SVG and costs them their basemap.
  - Do NOT remove the fallback, and do NOT make pyramid rows store
    `segments = null`, until the raster path can stand alone (coarsening
    down the ladder until the geometry fits a renderer's ceiling is the
    open design).
  - Only the keyless SVG renderer has neither limit — and it is the only one
    that shades and colours strokes by visit count (orange to yellow along
    the interactive map's ramp); Apple draws every stroke at a
    flat 0.9 in one colour.
- **The share page's link-preview card points at that same image route, and
  `format=png` is what makes it work.** `/u/heatmaps/<token>` publishes
  OpenGraph and Twitter tags through `generateMetadata`; its `og:image` is the
  existing `/embed/heatmap/<token>/image`, deliberately NOT a fifth public
  surface, so the share guards that route already enforces are the ones that
  apply.
  - That route answers SVG whenever it falls through to the keyless renderer
    — which is what every instance without an Apple key
    serves — and no card crawler (X, Facebook, Mastodon, Slack, Discord)
    renders SVG, so the raster parameter is load-bearing rather than a
    nicety.
  - It is opt-in because the SVG scales and the embed snippet the share
    dialog hands out already points at that URL, and anything but the exact
    string `png` collapses onto the default, so the parameter cannot widen
    the cache variants `DIMENSION_STEP` exists to bound.
  - Both callers build that URL through the one `buildHeatmapEmbedImageUrl`
    — the share dialog in the browser and the card on the server — so the
    route's query shape has a single owner. A rasterization failure degrades
    to the SVG rather than 500ing, on the same reasoning every other
    tile-path failure follows.
  - The declared `1200x600` is what the route will actually serve — 630
    snaps to 600, and only the Apple path differs (1280x640, same ratio).
- **The card's facts come from the SAME view the page renders, and a share that
  will not render gets NO card.** One `cache()`-memoized `loadSharedHeatmap`
  feeds both `generateMetadata` and the page body, so a card cannot describe a
  share the page refuses — the alternative is a second lookup path free to
  drift from the first.
  - A revoked token, a share re-queued for generation and an unresolvable
    region all 404, and each returns the bare metadata: an `og:title` for one
    publishes the region name, the owner's handle and a thumbnail that the
    refusal exists to withhold.
  - The page stays `noindex` because the token is the secret, which costs
    the card nothing — crawlers read OpenGraph without consulting robots,
    this instance's own `parseOpenGraph` included.
- Full design and rationale: the [Route heatmap tile pyramid](#route-heatmap-tile-pyramid) section above.

<a id="agents-fitness-gear"></a>

### Fitness Gear

#### Storage model and retiring

- **A gear total is derived, never stored.** `fitness_gears` and
  `fitness_gear_components` carry no distance column: a gear's lifetime distance
  is `SUM(fitness_files.totalDistanceMeters) WHERE gearId = ?`, and a
  component's is the same sum restricted to activities whose `activityStartTime`
  falls in one of its install periods (see below). Do not add a cached total
  "for performance" — it would have to be reconciled on every back-dated upload,
  archive re-import, edit and delete, and the whole point of the model is that
  totals always agree with the calendar.
- **A component's install history is a LIST of periods, not one window.**
  `fitness_gear_component_periods` holds a row per stretch the part was fitted
  (`installSequence`, `addedAt`, `removedAt`), and `fitness_gear_components` has
  no `addedAt`/`removedAt` columns at all. The component's own `addedAt` and
  `removedAt` are DERIVED — the first period's start and the LAST period's end —
  so they still mean "when it first went on" and "when it last came off" (null
  while fitted), and every existing reader is unaffected, including
  `evaluateGearServiceReminders`' "is it fitted now" and `diffGearComponents`'
  `(type, brand, model, addedAt)` identity.
  - A single window cannot describe a part that comes off and goes back on:
    clearing `removedAt` would reopen the ORIGINAL window and credit the part
    every activity ridden while it sat off the bike.
  - Do not reintroduce the columns as a denormalised copy of the latest
    period, for the reason the totals are derived: a second source of truth
    for the same fact drifts and nothing downstream can tell.
- **Retiring closes the open period; refitting opens the NEXT one at today.**
  `POST /api/v1/fitness/gear/:id/components/:componentId/refit` is its own
  endpoint precisely because it is NOT the mirror of `/retire` — reopening the
  closed period is the retroactive credit above. A new period costs at most the
  gap between the retirement and the refit: seconds for a misclick (so the
  card's one-click, unarmed Refit still reads as an undo), and the truth for a
  wheelset that really did spend a winter on the shelf. Retired components offer
  Refit and Delete (Edit is reserved for active components).
  - `PATCH { removedAt: null }` remains the precise "this retirement never
    happened" — it reopens the LAST period — and PATCH's
    `addedAt`/`removedAt` reach only the outermost bounds (first period's
    start, last period's end), which is what keeps an edit from making two
    periods OVERLAP.
  - Keeping a period from being INVERTED is a separate hazard, and the route
    checks each bound against the other end of the period it lands on: the
    component's own `addedAt` and `removedAt` are derived from two DIFFERENT
    periods once a part has been refitted, so validating the request against
    that derived pair compares bounds that do not belong together and lets
    `[May 1, Feb 15)` through — a period no activity can fall inside, which
    drops its distance silently and for good. The mistake is easy to miss
    because for a single-period component the first and last period are the
    same row and the two formulations coincide.
  - **The route's check is not sufficient on its own, and the write guards
    its own ordering too.** The route validates the periods it READ;
    `updateFitnessGearComponent` resolves which period is first or last when
    it WRITES, and a refit landing between the two appends one — so a bound
    lands on a row the check never saw. Once a further refit buries that
    period in the middle, nothing re-examines it, because only the first and
    last are ever checked. How the write guards it depends on where the
    bounds land: when they land on DIFFERENT rows each carries an SQL
    predicate against the other end that row keeps, but when they land on
    the SAME row — one period, which is every component never refitted —
    they are written together and the ordering is settled in JS.
    Per-bound predicates there would compare the new `addedAt` against the
    OLD `removedAt` the same statement is about to replace, so a wholesale
    window move would apply one half and silently drop the other behind a 200.
- **Retiring is not deleting and not un-assignable.** Retired gear is out of the
  pickers and out of auto-assign, but stays explicitly assignable so old
  activities can still be attributed to a bike that has since been sold.
  A retired gear's detail page provides a **Delete** action with a confirmation
  modal, which soft-deletes the gear, detaches all past activities (clearing
  their `gearId`), and navigates back to `/fitness/gear`. On active gear the
  same button stays in the row, disabled and described by "Retire it first to
  delete it.", so the route to it is visible. The meta line shows the bike
  type through `formatBikeTypeLabel` (capitalised; an `other` placeholder is
  left out), and the retired badge reads "Retired".
- **Periods must never overlap, and `UNIQUE (componentId, installSequence)` is
  what enforces it against a race.** The rollup joins the periods and sums over
  them, so an activity inside two of them is counted twice — a permanently wrong
  number nothing downstream can detect. Two concurrent refits both read the
  highest sequence and both try to claim the next one; the unique index lets
  exactly one win, and the loser reports "already fitted". The loser identifies
  itself from the ERROR, through the shared `isUniqueConstraintError` — never by
  re-reading the component and suppressing when it happens to look fitted, which
  cannot tell that transaction's unique violation from a dropped connection or a
  bug in either write, and would report a real fault as a tidy 404. Do
  **not** replace it with the partial `(componentId) WHERE removedAt IS NULL`
  that expresses "at most one open period" directly as a tidy-up:
  MySQL-compatible clients drop a partial index's predicate (leaving a bare
  `UNIQUE(componentId)` that forbids a second period outright), and the refit
  path and its tests are written against the plain index —
  `schemaInvariants.test.ts` pins it. Changing it is a migration and a review
  of this path.
- **`installSequence`, not `addedAt`, is the ordering key.** The first period's
  `addedAt` is nullable ("since the gear's beginning") and the backends disagree
  on where NULLs sort — the same reason `getFitnessGearComponents` splits its own
  list in JS rather than in SQL.
- **`fitness_files.gearId` has no database-level foreign key**, because adding
  one via `alterTable` needs a table rebuild on SQLite. Ownership is enforced in
  `lib/database/domains/fitnessGear/queries.ts`, and `deleteFitnessGear` nulls
  the column in the same transaction that soft-deletes the gear.

#### Distance rollups and service reminders

- **Both rollups reuse the stats predicate**
  (`deletedAt IS NULL` + `processingStatus = 'completed'` + `isPrimary`) that
  `getFitnessActivitySummary` uses, so gear numbers line up with the fitness
  overview. A new rollup that filters differently will quietly disagree with
  every other surface. Two deliberate asymmetries: the summary additionally
  requires a non-null `activityStartTime` because it buckets by it (an untyped
  activity is counted, as its own `activityType: null` group), so a
  timestamp-less GPX counts toward a gear total and is invisible there; and an
  activity with no `activityStartTime` counts only for a component with a
  period open on that side, since it cannot be placed inside
  `[addedAt, removedAt)`. A gear total may therefore exceed the sum of its
  components.
- **Evaluate service reminders only after the activity is `completed`.** The
  rollups count completed activities, so a reminder computed while the file is
  still `processing` reads the total from before the ride that caused the
  crossing — the notification then arrives one activity late, or never if that
  was the last ride on that gear.
- **Batch, don't loop.** `getFitnessGearDistanceRollups` and
  `getFitnessGearComponentDistanceRollups` each answer a whole page in one
  grouped query; the component one puts the install window in the JOIN condition
  (not the WHERE clause) so a component with no matching activity still returns
  a row and counts 0. The window compares `activityStartTime` column-to-column
  against the bounds, which is safe because all three are written in the same
  representation per backend — never add raw date arithmetic there without a
  dialect helper in `lib/database/kysely/dialect.ts`. The component query
  additionally joins `fitness_gear_component_periods` and carries
  `p.id IS NOT NULL` in the file join: a component with no period row is a
  shape nothing creates, but without that clause BOTH window tests read as
  TRUE against the missing row's NULLs and the component claims every activity
  on the gear (`fitnessGearComponentPeriods.test.ts`).
- **Service reminders are evaluated on write, not on a schedule** — this
  instance has no recurring job infrastructure (the queue can delay a message
  but not repeat one). `evaluateGearServiceReminders` runs where a total can
  change — after an activity is marked `completed`, and when one is attributed
  by hand — and compares the derived totals against `alertDistanceMeters`
  (shoes) and `serviceDistanceMeters` (components), recording the distance it
  fired at in `lastAlertedDistanceMeters` so each crossing notifies exactly
  once. A raised threshold, replacing a part, or retiring and unretiring
  re-arms it.

#### The components table

- **The components table pins both bookends (`Type` left, `Actions` right) on
  a scroller of at least 480px, and snaps whole middle columns whenever not all
  columns fit** — `useGearTableColumns`
  (`@/app/(timeline)/fitness/gear/useGearTableColumns`), which is the design
  system's `useGKSnapCols`. It pins the first column (`Type`, 120px) to the left
  edge (`STICKY_COLUMN`) and the last column (`Actions`, 140px) to the right edge
  (`STICKY_RIGHT_COLUMN`), so the action buttons ("Edit" and "Retire" on active
  rows, "Refit" and "Delete" on retired rows) stay in reach without scrolling,
  centred between symmetric `px-2` padding.
  - Only the components table uses the hook so far: the gear list's
    bikes/shoes/devices tables pin but do not snap. Below `sm` they fold
    instead (Product page and Default sports drop out, the activity count and
    sports move under the name), so Distance and Edit stay on a phone screen;
    from `sm` they carry a `min-w-[560px]`. The design runs all four tables
    through whole-column snapping (150px targets for the three gear tables,
    104px for the components one).
  - Whenever the middle scroll area ($W_{\text{avail}} = W - 120 - 140$)
    cannot fit all 6 middle data columns at the 150px target width (a
    scroller under 1160px), `useGearTableColumns` enables whole-column
    scroll snapping (`scroll-snap-type: x mandatory`, `scroll-padding-left:
120px`, `scroll-padding-right: 140px`, and `scroll-snap-align: start` on
    the middle columns). It divides the middle area among an exact integer
    number of columns, $N_{\text{fit}} = \max(1, \min(6, \lfloor
    W_{\text{avail}} / 150 \rfloor))$, each $W_{\text{col}} = \lfloor
    W_{\text{avail}} / N_{\text{fit}} \rfloor$ wide, so columns fit
    edge-to-edge without cutting off a half column. On the standard timeline
    desktop content width (`max-w-content` 940px, a ~906px scroller inside
    the card's padding and border, leaving ~646px between the pins) that is
    **exactly 4 whole middle columns** (6 of the 8 columns on screen at
    once).
  - **On a phone the actions column is not pinned.** Below a 480px scroller
    (the 120px left pin plus two columns at the 180px
    `DEFAULT_TARGET_COLUMN_WIDTH`), where only `Type` and one more column
    fit, a second pin would squeeze the data into a ~130px sliver between
    the two. There `useGearTableColumns` reports `isRightPinned: false` and
    the actions column becomes the 7th snapped data column again: one whole
    column per swipe beside `Type`, $\max(1, \lfloor (W - 120) / 180 \rfloor)
    = 1$ with the floor and overhang rules below, buttons right-aligned
    (`justify-end`), and no `scroll-padding-right`. The right pin holds
    before the first measurement (the server-rendered wide layout), and the
    first client layout corrects it before paint.
  - While snapping, the snapped columns animate their `width`, `min-width`
    and `max-width` (250ms, `cubic-bezier(0.4, 0, 0.2, 1)`) as the scroller
    resizes, so a change in the visible column count does not jump;
    crossing into the wide layout is not animated. Scroll cues show which
    way content is hidden: an edge shadow on a pinned column
    (`STICKY_LEFT_SHADOW`, `STICKY_RIGHT_SHADOW`), fading in over 200ms
    (`EDGE_SHADOW_TRANSITION`) while content sits past it, and `<`/`>`
    chevrons in the card header that step one column at a time. The
    chevrons are `aria-disabled` at either end, never `disabled`, so
    keyboard focus survives reaching the edge (the same rule as the post
    media strip). The hook observes the table as well as its scroller, so
    the cues follow content that re-snaps, animates or grows without the
    scroller resizing. Revealing retired components fades each revealed row
    in (`animate-in fade-in-0 duration-300`) through its **cells** — and
    through the pinned cells' content, never the pinned cells — for the
    dimming rule's reason below, and the toggle's chevron rotates. Under
    `prefers-reduced-motion` none of it animates: the columns resize
    instantly, the chevrons step without smooth scrolling, the edge shadows
    switch without fading, and the row fade and chevron rotation are off.
  - An armed action reads **"Confirm"**, with what it confirms kept in its
    accessible name ("Confirm retire Chain", "Confirm delete Chain"):
    "Refit" beside "Confirm delete" measures 152px against the 124px inside
    the pinned column's padding and spills across its divider and off the
    card. Widen the column, or keep armed labels to one word — never let a
    pinned cell's content overflow. Under the single-column threshold
    ($N_{\text{fit}} = 1$), the column width is floored at 184px so the
    distance cell's wear line still fits, subject to a 12px overhang
    allowance (the cell's own right padding) to prevent clipping on small
    viewports (such as 320px). The hook measures the table's **own scroll
    container** with a `ResizeObserver`, attaching through a **callback**
    ref so it reliably binds when components mount.
- **Do not put `min-w-[720px]` back on the components table.** The per-cell
  minimums (120 Type + 140 Brand + 160 Model + 130 Product page + 140 Distance +
  130 Added + 110 Retired + 140 Actions = 1070px) already provide generous room
  for values and keep action buttons on a single line, and dynamic whole-column
  snapping with dual-pinned bookends automatically adapts the visible column count
  to any container width without stranding cut-off columns.
- **Every cell in the components table carries `wrap-anywhere`.** A `<td>`'s
  width is advisory, and the component type, brand and model are all free text
  to 255 characters (`gearRequests.ts`) — a long unbroken value widens its
  column past the snap interval, and under `x mandatory` a column wider than its
  interval has a tail the scroller can never rest on. `break-word` is **not** a
  substitute: `overflow-wrap: break-word` does not reduce a box's min-content
  contribution, only `anywhere` does, and the difference is invisible in
  Chromium (which honours the explicit width anyway) while breaking elsewhere.

#### Sport attribution and imports

- **Match sports through `normalizeActivityTypeToSportKey`**
  (`@/lib/services/fitness-files/sportTypes`), never against the raw
  `activityType`. Gear stores canonical keys; the normalizer maps the dialects
  onto them and returns null rather than guessing, so an unrecognised type
  simply does not auto-assign. Prefer null over a plausible guess: a wrong
  mapping silently attributes activities to the wrong bike.
- **`fitness_files.activityType` is WRITTEN as a canonical activity type**, via
  `normalizeStoredActivityType` in `toActivityData` — the one function all three
  parsers return through, so it covers uploads and the Strava webhook alike (the
  webhook writes its `sport_type` into a generated TCX and parses it back). Four
  vocabularies still arrive at that funnel (FIT `cycling`, TCX `Biking`, Strava
  `GravelRide`, free-form GPX), and rows imported before this rule keep whichever
  one they came in with until `scripts/fitness/normalizeFitnessActivityTypes.ts` (from `v1.250.44`)
  sweeps them — which is why matching still goes through the normalizer rather
  than comparing strings. Normalized stored types cover the 9 gear sport keys plus
  canonical non-gear activities (`swim`, `training`, `rowing`, `yoga`, `climbing`,
  `ski`, `skating`, `surfing`, `racket_sports`, `martial_arts`, `team_sports`, `golf`,
  and defaulting anything else to `other`). Missing or whitespace-only values normalize to null.
- **A sport belongs to at most one of an actor's gears**, retired ones included
  — scoping the invariant to active gear only would let unretiring produce two
  holders and make auto-assign arbitrary. Claiming a sport takes it off whoever
  had it, inside the create/update transaction. It is enforced by that
  read-then-write rather than by a constraint (`defaultSports` is a JSON text
  column), so two genuinely concurrent creates can both end up holding a sport;
  auto-assign stays deterministic regardless, because
  `findFitnessGearByDefaultSport` resolves oldest-first.
- **Nothing is imported from Strava's own gear, and no import ever creates a
  gear row.** Neither the webhook path (`activity.gear_id` plus
  `GET /gear/{id}`) nor the archive path (the `Activity Gear` column and
  `bikes.csv`/`shoes.csv`) reads gear from Strava. The reason is `kind`: an
  imported gear would need its `kind` guessed from an undocumented id prefix
  or an optional CSV, `kind` is immutable by design, and a bike filed as shoes
  shows no components card, refuses a frame type, and offers shoe advice in
  its reminder — repairable only by deleting the gear and detaching every
  activity on it. So the shed is the athlete's alone: an imported activity is
  attributed exactly like an uploaded one, by `processFitnessFileJob` from
  the gear whose `defaultSports` claims the parsed sport. Do not reintroduce a
  "create the gear we saw" path in any importer.
- **The default-sport mapping has a second editor, on the Strava settings
  page** (`StravaGearDefaultsSection`), listing it the other way round —
  activity type → gear — because that is the question someone connecting an
  import source is asking. It is a view over `fitness_gears.defaultSports`,
  **not** a table of its own: pointing a sport at a gear is one PATCH of that
  gear, and the database's own steal takes the sport off whoever held it. That
  is also why the editor re-reads the whole list after every write — the
  response carries only the gear that was written, never the one it was taken
  from.
- **Import jobs assign with `assignFitnessFileGearIfUnset`**, whose
  `whereNull('gearId')` guard is the correctness guarantee rather than an
  optimisation: those jobs re-run, and a manual assignment made between a read
  and the write must survive. This mapping is the **only** source of automatic
  attribution. Only the owner's own PATCH uses `setFitnessFileGear`, which
  overwrites.

#### Activity captions

- **Naming a sport for a post caption is `getActivityPresentation`**
  (`@/lib/services/fitness-files/activityPresentation`) — the import job and the
  Strava summary builder both go through it, and nothing else should grow its
  own table. Matching substrings on a raw `sport_type` is exactly what captioned
  a `MountainBikeRide` with the road-bike glyph. It deliberately keeps **gerund**
  labels ("Cycling", "Gravel cycling") separate from `SPORT_LABELS`' UI nouns
  ("Ride", "Gravel ride"): caption text is federated and stored forever, so
  rewording it changes published posts.
- **Caption from the RAW sport, not the stored key** —
  `FitnessActivityData.rawActivityType` carries the source file's own spelling
  beside the canonical `activityType`, and `buildActivitySummary` prefers it.
  The key answers "which bike or which shoes", so it folds `Handcycle` and
  `Velomobile` into `ride` and `VirtualRun` into `run`; a caption is not
  answering that, and "Cycling" erases a distinction the athlete made. Those
  three have their own entries in `SPECIFIC_ACTIVITY_LABELS`, checked **before**
  the sport-key lookup because they do resolve to a key and would never reach
  the unmodelled table. Reading the stored key here would make a directly
  uploaded handcycle ride disagree with the same ride imported from Strava,
  which captions from its own raw `sport_type` — guarded end to end in
  `processFitnessFileJob.test.ts`, since a unit test on the presenter alone
  cannot catch a caller handing it the wrong value.
- **A ride's caption adds its climbing** — `buildActivitySummary`
  (`lib/services/fitness-files/activityCaption.ts`) appends "· 540 m climbing"
  to a ride (`getGearKindForActivityType` is `bike`) whose gain rounds to a
  metre or more, and, only when the owner turned on **Add averages to the
  caption** (`fitness_settings.captionAverages`, the general row, off by
  default, on `/fitness/privacy`), its average speed (distance over moving
  time), power and heart rate, each only when recorded. Other sports keep the
  caption they had. The caption is written once, when an uploaded file's post
  has no text, so turning the switch on or off never rewrites a published post;
  Strava imports keep their own summary, which already carries the gain.
- **A ride's route map carries an elevation band** — `addElevationBand`
  (`lib/services/fitness-files/elevationBand.ts`) extends the rendered map by a
  band 16% of its width tall, under the map rather than over it: the profile
  along the distance (the samples with an altitude, then the track points, then
  the altitude series), "0 km" and the distance at the ends, and the climbing
  and highest point in the middle. The band is part of the image file, so it
  federates with it. Its labels are drawn as stroked paths from a small glyph
  table rather than SVG text, because the production image has no fonts for
  librsvg to render text with; a label needing a character the table lacks
  needs that glyph added. The highest point is read from every recorded
  sample, before the profile is thinned for drawing. When the owner's privacy
  zones hide part of the route, the band draws only the stretch the map shows:
  its profile and highest point come from the visible track points alone, and
  it has no distance labels, since that stretch's length beside the caption's
  total would tell how much the zones hide (a recording whose track points
  carry no altitude then gets no band). Both map jobs add it, so a redraw
  keeps it. A ride with no altitude gets the plain map, and so does one
  whose band fails to draw (logged as an error): the band never costs a post
  its map.
- **A ride's map always has alt text** — "Route map of a 62.4 km ride with
  540 m of climbing" (`buildRideRouteMapAltText`): the sport, distance and
  climbing, never a place. It is the map attachment's name, which every reader
  gets as alt text (the web, the Mastodon API's `description`, federation's
  `Document.name`; a Bluesky copy leaves the map out), even when an AI route
  description exists:
  that one, which may name a place, stays on the media row only. A post shows
  neither as a caption (`isGeneratedRouteMapName`); alt text the owner writes
  for the map does.

#### The activity page and gear feeds

- **The activity page carries gear inline in the header's metadata line** —
  `date · visibility · gear`, the way `FAGearRow` does in the design system's
  `ui_kits/web/FitnessActivity.jsx`, not as a labelled field with a row of its
  own — and that line **reports**, it does not edit. The gear is a LINK to its
  gear page for the owner, plain text with the kind's icon for everyone else
  (`/fitness/gear/<id>` is owner-scoped, so a link offered to a viewer would only
  ever 404 — the same constraint `BrandedDeviceLink` resolves the same way on the
  line below it), and nothing at all when no gear is attributed. The lifetime
  distance rides in the link's `title` rather than on the line, which is already
  carrying the date and the visibility.
- **Changing the assignment is "Change gear" in the post's own ⋯ menu**, as
  `FAMoreMenu` has it — a submenu listing each candidate with its lifetime
  distance (what tells two similar bikes apart at a glance) plus a "No gear" row
  that clears it. It reaches the shared `PostMenu` through `Actions`'
  `extraMenuItems`, which can only **add** to the action set (see **Status Posts
  & Actions**), and it is absent entirely for an owner with nothing to pick — a
  submenu whose only entry is "No gear" is dead UI, the same rule that keeps the
  metadata line clear.
  - The submenu trigger is disabled along with its rows while the PATCH is in
    flight, because two quick changes otherwise race and the loser's rollback
    restores a value the server has already replaced; a menu of choices none
    of which respond is worse than one that will not open. A failure reports
    on the metadata line beside the gear it was for, not in the menu, which
    closes itself on select.
  - Whatever is assigned is always in the list even when the kind filter or
    its retirement would drop it: a picker that cannot represent its own value
    renders the assignment as something else, which reads as the gear having
    changed on its own. In a post's inline chip, gear sits on the card's meta
    line beside the activity date (its own row, under the activity-type
    headline, with the file name a muted line below), never in a stat cell.
- **A gear's activities are the POSTS they were published as, rendered through
  the shared `Posts` feed.** `GearActivitiesFeed`
  (`app/(timeline)/fitness/gear/[id]/GearActivitiesFeed.tsx`) is the single
  implementation, used by a bike's Activities view and by the whole of a
  device's page, so the same ride reads identically on either — same body, same
  stat chip, same action row as in the timeline. It is not a bespoke list: a
  fitness activity is a status, and **Status Posts & Actions** in
  `docs/mastodon-api-compatibility.md` applies to it like every other surface.
  - The feed pages over ACTIVITY ROWS and the endpoint answers `nextOffset`
    from those rows, not from the statuses in the page: deleting a status only
    nulls `fitness_files.statusId`, so a row with no post left still occupies
    an offset (and still counts toward the gear's totals), and paging from
    `statuses.length` would re-request everything in between forever.
  - Because such a row yields nothing to render, the **Activities tile and
    the feed may legitimately disagree** — the tile counts activities, the
    feed shows the ones still posted. A page that comes back entirely
    postless is walked past rather than handed to the reader as a "Load
    more" that adds nothing — by the INITIAL load as much as by "Load more",
    both of which go through the same walk, because a first page empty for
    that reason would otherwise render "no activities" above an enabled
    button that disproves it — capped the way the bookmarks timeline caps
    its own continuations. The empty state is therefore gated on `!hasMore`
    rather than on an empty list: the walk makes that state rare and
    `onPostDeleted` can produce it at any time regardless.
- **A bike switches between Components and Activities; shoes and devices do
  not.** The switcher is `SectionNavSelect`
  (`@/lib/components/section-nav-select`), the state-driven twin of
  `SectionNavDropdown` — same chrome, but its rows call `onChange` instead of
  navigating, and the current one is marked with the boolean `aria-current`
  because nothing is a page. Only a bike renders a components card, so only a
  bike has a second view to reach: shoes and devices go straight to the feed,
  since a menu with one entry is dead UI (the same rule that keeps the "No
  gear" picker off an empty shed). Do not write a third copy of this dropdown —
  the fitness activity detail's section nav is the other consumer.

#### Gear table chrome

- **Orange TEXT uses `text-primary-text`, not `text-primary`.** `--primary`
  (`hsl(24 95% 46%)`) is the brand orange for icons, fills and accents; as a
  foreground it is only 3.37:1 on the card, so link text set in it fails WCAG 2.1
  AA (SC 1.4.3) at body sizes. `--primary-text` is the same hue tuned per theme
  until it clears 4.5:1 on every surface such a link sits on — including the
  `--muted` row-hover, which is stricter than the card — darker in light mode
  (37%) and _lighter_ in dark (55%), because on the dark ramp contrast comes from
  going up. This is the split the design system makes itself (`GK_ORANGE` vs
  `GK_ORANGE_TEXT`). It backs the gear list's retired toggle, the gear
  product-page link, and the components card's retired toggle and per-row
  Retire action;
  `app/globals.contrast.test.ts` recomputes both ratios from the live token
  values, so collapsing the two tokens back together fails the suite. Orange text
  follows this rule, with the exceptions listed in `docs/architecture.md`.
- **Every gear table pins its first column, through the shared constants in
  `app/(timeline)/fitness/gear/gearUi.ts`** — `STICKY_COLUMN` and
  `STICKY_CLICKABLE_COLUMN`, used by the gear list's bikes/shoes/devices tables
  and by the components table on a gear's page. The design builds these tables
  from a pinned first column with a hairline down its right edge, and that
  hairline is the table's structure — it is the table's only vertical rule, and
  it is what separates each row's subject from its numbers. Rendered as plain
  columns with no rule, the rows read as loose text. Four details are
  load-bearing.
  - **The pinned column's surface is the surface the table sits on.** The
    tables sit on the page in a `rounded-lg border` frame rather than in a
    `Card`, so that is `bg-background`; the pinned header cell paints the
    header band's tint pre-mixed and opaque (`STICKY_HEAD_CELL`), and the
    pinned cell itself takes the table's own colour so the hairline is the
    only thing separating it. That literal colour is there to make the sticky
    cell opaque, not to step the column off anything — a colour other than
    the table's own reads as a bright stripe in light mode and a sunk well in
    dark. Whatever the colour, it must be **opaque**, or the data columns
    scroll straight through the pinned cell.
  - The divider is an inset shadow, not a `border-r`, because
    `border-collapse: collapse` (Tailwind's preflight default) hands border
    painting to the table and drops a sticky cell's own right border. A dimmed
    row (retired gear, a retired component) dims its **cells**, never the
    `<tr>` and never the pinned `<td>` itself — `opacity` fades an element's
    background along with its text, so either one takes the pinned column's
    surface down with it. The hover colour is the OPAQUE `bg-muted` on both
    the row and its pinned cell, never `bg-muted/50`: a translucent hover
    replaces the cell's own surface rather than layering over it, so the cell
    would turn 50% transparent exactly while the pointer is on the row. Rows
    separate with `border-t`, so the header carries no rule of its own and
    the last row no trailing one.
  - The pinned width is not part of the constants — the components table
    takes **120px** rather than the design's 104px because our pinned cell is
    `px-4` where the design runs a flat `px-3`: at 104px the content box is
    72px and "Handlebar" (72.6px at `text-sm font-medium`) breaks mid-word,
    which is what `wrap-anywhere` does to a word that does not fit. 120px
    leaves 88px, clear of "Chainrings" at 74.7px, the widest single word in
    `COMPONENT_TYPE_OPTIONS`; multi-word values still wrap at their spaces,
    and fitting "Front brake pads" on one line would take a 149px pin, 38% of
    a 390px phone. Similarly, the Brand column takes at least **140px**
    off-snap rather than 96px: at 96px with `px-3` (24px horizontal padding),
    the 72px content box wraps "Continental" (~75px at `text-sm font-normal`)
    — its trailing 'l' to a new line under `wrap-anywhere`. 140px leaves
    116px of content width, fitting "Continental" with ample slack across
    platform system fonts. The actions column takes **140px** and keeps its
    two buttons on one line (`flex-nowrap`): pinned, a wrapped pair would
    double the row's height for every row, and unpinned on a phone the snapped
    column is wider than that anyway (see the components table bullet above
    for the armed-label budget).
  - `STICKY_CLICKABLE_COLUMN` belongs only on a row that has its own `hover:`
    and the `group` class — a row carrying `group` without a `hover:` lights the
    first column alone, and a row with neither never matches the variant at
    all.
- **Every gear table's horizontal scroller is `GEAR_TABLE_SCROLLER`
  (`relative overflow-x-auto`), and the `relative` is load-bearing.** The
  tables carry `sr-only` spans — `position: absolute` — in cells that are not
  positioned: the "Actions" headers (always on the gear and device tables; on
  the components table once its actions column unpins on a phone), the gear
  list's "Edit" button text on a narrow table, and the "Install N:" labels in
  a refitted component's Added/Retired cells. `overflow` clips an absolutely
  positioned descendant only when its containing block is the scroller or
  inside it, so with no positioned scroller those spans resolve against the
  page, escape the clip at their unscrolled x and widen the document sideways
  into blank space. Never wrap a gear table in a bare `overflow-x-auto`.
- **Gear list tables use fixed column widths, and the three tables line up.**
  In `app/(timeline)/fitness/gear/GearListView.tsx`, all tables (Bikes, Shoes,
  Devices) use `table-fixed w-full sm:min-w-[560px] text-sm` and define fixed
  column widths via `<colgroup>` from `sm` (the widths below). Below `sm` they
  fold like the gallery's gear list: the Product page and Default sports
  columns are hidden, the name column takes what Distance (or Activities) and
  Edit leave, and a muted line under the name carries the activity count and
  default sports.
  - Bikes and Shoes (5 columns) allocate `33.5%` (Name), `22.5%` (Product
    page), `14.5%` (Default sports), `19.5%` (Distance), and `10%` (Actions);
    Name, Product page and Distance are sized from their widest content and
    Default sports is the column that gives, truncating its cells (the
    comment above that `<colgroup>` has the arithmetic). Devices (4 columns)
    allocates `33.5%` (Device), `22.5%` (Product page), `34%` (Activities),
    and `10%` (Actions).
  - The first two columns and the Actions column are the same on all three
    tables, so Name and Product page start at the same edges, and every
    table's data columns end at `90%`: the right-aligned Distance (Bikes /
    Shoes) and Activities (Devices) values and the Actions column align
    vertically. The Actions cell is `px-2` with its button centred (the
    components table's pinned actions use the same padding).
  - The **"Edit" label shows only where its own cell has the room for it**.
    The column is `10%` of the table, so its width follows the table's (56px
    at the 560px minimum, 90.6px at the 906px maximum) and "pencil + Edit"
    measures 62.5px: the label is `sr-only @min-[4rem]:not-sr-only` inside
    an `@container` wrapper that is as wide as the cell's content, so a
    table of about 800px or more shows it and a narrower one shows the
    pencil alone, with the accessible name `Edit <gear>` either way. Do not
    use a viewport breakpoint for it (`sm:` would show the label from 640px
    and overflow the column by up to 14px): the table's width follows the
    page's side navigation, not the viewport.
  - Unlike the components table's, this Actions column is **not pinned
    right**: these tables do not snap to whole columns (the known gap in the
    components bullet above), and a pinned cell over a table that overflows
    its scroller (a scroller under 560px) covers the end of the Distance
    column until the table is scrolled.

#### Product pages

- **Every kind and component carries a product page, and one component renders
  it.** `fitness_gears.productUrl` and `fitness_gear_components.productUrl`
  are the manufacturer's page for a bike, a pair of shoes, a head unit, or an
  individual component alike. It is edited in the "Product page" field of
  `GearFormDialog` or `GearComponentFormDialog`
  (`app/(timeline)/fitness/gear/[id]/GearComponentFormDialog.tsx`) used for
  creating and editing components in `GearComponentsCard`, and rendered by the
  one `GearProductLink` (`app/(timeline)/fitness/gear/`) everywhere it appears
  — every gear page header, the gear list's bikes/shoes/devices tables, and
  the components table alike.
  - The API accepts the field on create and update for every kind, and only
    http/https: the value becomes an `href`, so `javascript:`/`data:` there
    would be a script injection, and a bare `garmin.com` would render as a
    link back to this instance. Do not reintroduce a kind check around it.
  - Hostname only ("moots.com", not the whole URL), leading `ExternalLink`,
    `target="_blank"` with `rel="noopener noreferrer"`, and an `aria-label`
    because a bare domain is no accessible name. The anchor is gated on
    `getProductUrlHostname`, never on the string being non-empty: it returns
    null for anything that is not an http(s) URL, which is what stops a row
    written before the API validated the column from rendering a
    `javascript:` href.
  - Two props are what let one component serve every surface: `onEdit` makes
    the empty state the prompt that opens the gear form, and without it that
    state is an em dash (the component table has no form to open from the
    cell); `onClick` is where a clickable row passes `stopPropagation`,
    without which the anchor opens the vendor's page and the row pushes the
    gear's route behind it. The hostname takes `text-primary-text` —
    `text-primary` is 3.37:1 on the card and fails AA for text.
  - Only a device's is ever pre-filled: `resolveDeviceGear` seeds it from the
    brand map when the import creates the row.

#### Recording devices

- **A recording device is a third kind, and almost nothing above applies to
  it.** `kind: 'device'` rows have no components, no default sports, no
  distance total, no service reminder and cannot be retired; a device page
  reports an activity count and a first-used date, then its activities. A
  head unit records rides and runs alike, so one summed distance would be a
  number with no meaning, and claiming a sport would take that sport off the
  bike or shoes that should hold it. `SPORT_KIND` is therefore typed
  `Record<SportKey, UserCreatableGearKind>` and `getSportKeysForKind('device')`
  answers `[]` with no special case.
  - The device rollups **replace** `isPrimary` rather than relaxing it,
    because for a device it answers the wrong question: the merge groups
    files by TIME OVERLAP and never looks at the device columns, so which
    file won says nothing about which device recorded it. Two devices on one
    ride leave two files and the non-primary one is the only evidence the
    second device exists (with `isPrimary` it reports 0 activities forever);
    one device that produced two files for one ride — a `.fit` beside a
    `.gpx`, a manual upload beside the Strava sync — also leaves two, and
    counting both reports one ride twice.
  - The rule is therefore per RIDE per DEVICE, not per file: of the
    countable files sharing a `(statusId, deviceGearId)`, exactly one
    survives — the primary if that device owns it, otherwise the lowest id.
    It is written as "nothing else beats me", so it needs no window function
    and reads the same on both backends. It deliberately never defers to a
    file that is itself uncountable: a merge writes the primary `pending`
    and the secondaries `completed`, so deferring to an unfinished (or
    permanently `failed`) primary would drop the ride from the device
    entirely.
  - The rollup and the activity list apply the identical predicate, so the
    count and the page can only ever differ by an activity whose post was
    deleted — which the rollup still counts and the feed has nothing to
    render for.
- **A device's identity and its display fields are separate on purpose.**
  `fitness_gears.deviceKey` is derived only from what the file recorded
  (`name:<lowercased, whitespace-collapsed deviceName>`, else `mfr:<brand key>`,
  else nothing — and then no row exists), is UNIQUE with `actorId`, and is never
  rewritten. `name`/`brand`/`model`/`productUrl` are the owner's to edit.
  Keying on the name instead would fork a duplicate row the first time someone
  renamed "Garmin Edge 840" to "the Edge", and every later ride would land on
  the new row while the earlier ones stayed on the old.
  `fitness_files.deviceName`/`deviceManufacturer` stay the immutable recorded
  facts; `deviceGearId` is the editable link.
- **`resolveDeviceGear` is the only thing that creates a device**, and it never
  mutates one it finds. It is called by every import path through the shared
  `linkFitnessFileDeviceGear`, which is best-effort throughout: attribution is
  metadata on an activity that has already parsed and stored, so losing it must
  never fail the import. Unlike `assignFitnessFileGearIfUnset`, that write is an
  unconditional overwrite — which bike a ride was on is a judgement the owner
  may correct, while which head unit recorded it is a fact the file states, so
  re-runs converge instead of preserving a stale row. `POST
/api/v1/fitness/gear` rejects `device` with a 422: a hand-made row would carry
  no `deviceKey` and match no upload.
- **Deleting a device releases its `deviceKey` in the same transaction.** The
  `(actorId, deviceKey)` unique index covers soft-deleted rows, so without that
  release the next upload from that device could never create one again — the
  insert would fail against a row nothing can see.
- **`fitness_files.gearId` never points at a device**, and `setFitnessFileGear`
  is where that is enforced rather than in the picker. `gearId` answers "what
  was this ride done on", which a head unit never is, and an activity pointed at
  one falls out of every rollup at once: the device rollups match on
  `deviceGearId` and the distance rollups skip devices entirely, so its distance
  counts toward nothing, `assignFitnessFileGearIfUnset`'s `whereNull` guard
  refuses to auto-assign it ever again, and the status meta line names the head
  unit as the bike.
- **Devices never appear in the activity gear picker**, and the filter that
  excludes them runs BEFORE the kind narrowing in `FitnessStatusDetail`. An
  unrecognised activity type narrows to nothing and offers every active gear, so
  filtering afterwards would put the head unit that recorded the ride in the
  list of things the ride could have been done on. They are excluded from the
  Strava page's default-gear editor for the same reason — and there, also
  because every empty state on it keys on `gears.length`.
- **The device name links to the device page for the OWNER only.**
  `/fitness/gear/<id>` is owner-scoped, so everyone else keeps the branded
  manufacturer link `BrandedDeviceLink` has always rendered — labelled with the
  gear row's name where one exists, since a rename is a rename of the device
  rather than a private note about it. `getDeviceLinkTarget`
  (`lib/utils/fitnessDeviceBrands.ts`) is the one place that decides where the
  link goes, or that there is none. Both render sites (`post.tsx`'s "Via:" line
  and the activity detail's "Recorded with") gate on the gear name OR the
  recorded label, so a device renamed to something the brand map cannot resolve
  does not vanish from the post. With several recordings the "Recorded with"
  device is a picker rather than a link, so the picker's menu ends with a
  separator and one link item for the SELECTED recording, by the same rules:
  "Device page" (to `/fitness/gear/<id>`, same tab) for the owner of a device
  with a gear row, otherwise "<Brand> website" (new tab) when the brand
  resolves, and neither the item nor the separator when `BrandedDeviceLink`
  would have rendered plain text.

#### Concurrent writes

- **A state change is a predicate on the UPDATE, never a decision taken from a
  read in front of it** — that goes for the reminder claim and for the
  retire/unretire toggle alike. Two concurrent requests (two tabs, a retry, any
  API client) would otherwise both read the old state and both write. Where a
  no-op legitimately writes no row, the result comes from a re-read rather than
  the affected-row count, so "already in that state" stays distinguishable from
  "no such gear of yours" — the latter is the route's 404.
