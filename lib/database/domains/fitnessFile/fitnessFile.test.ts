import { MAX_FITNESS_IMPORT_ERROR_LENGTH } from '@/lib/database/domains/fitnessFile/rows'
import {
  databaseBeforeAll,
  getTestDatabaseTable
} from '@/lib/database/testUtils'
import { DUPLICATE_RECORDING_IMPORT_ERROR } from '@/lib/jobs/fitnessImportOverlap'
import { seedDatabase } from '@/lib/stub/database'
import { DatabaseSeed } from '@/lib/stub/scenarios/database'
import { FitnessProcessingStatus } from '@/lib/types/database/fitnessFile'

describe('FitnessFileDatabase', () => {
  const { actors, statuses } = DatabaseSeed
  const table = getTestDatabaseTable()

  beforeAll(async () => {
    await databaseBeforeAll(table)
  })

  describe.each(table)('%s', (_, database) => {
    beforeAll(async () => {
      await seedDatabase(database)
    })

    afterAll(async () => {
      await database.destroy()
    })

    describe('createFitnessFile/getFitnessFile/getFitnessFilesByActor', () => {
      it('creates and retrieves a fitness file record', async () => {
        const created = await database.createFitnessFile({
          actorId: actors.primary.id,
          path: 'fitness/create-retrieve.fit',
          fileName: 'create-retrieve.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 2048,
          description: 'Morning run'
        })

        expect(created).toBeDefined()
        expect(created?.actorId).toBe(actors.primary.id)
        expect(created?.bytes).toBe(2048)

        const fetched = await database.getFitnessFile({ id: created!.id })
        expect(fetched).toMatchObject({
          id: created!.id,
          actorId: actors.primary.id,
          path: 'fitness/create-retrieve.fit',
          fileName: 'create-retrieve.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 2048,
          description: 'Morning run',
          processingStatus: 'pending',
          hasMapData: false
        })

        const actorFiles = await database.getFitnessFilesByActor({
          actorId: actors.primary.id,
          limit: 100
        })
        expect(actorFiles.some((item) => item.id === created!.id)).toBe(true)
      })

      it('persists and backfills the import sourceUrl', async () => {
        const created = await database.createFitnessFile({
          actorId: actors.primary.id,
          path: 'fitness/source-url.tcx',
          fileName: 'source-url.tcx',
          fileType: 'tcx',
          mimeType: 'application/vnd.garmin.tcx+xml',
          bytes: 1024,
          sourceUrl: 'https://www.strava.com/activities/123'
        })

        expect(created?.sourceUrl).toBe('https://www.strava.com/activities/123')

        const fetched = await database.getFitnessFile({ id: created!.id })
        expect(fetched?.sourceUrl).toBe('https://www.strava.com/activities/123')

        await database.updateFitnessFileActivityData(created!.id, {
          sourceUrl: 'https://www.strava.com/activities/456'
        })
        const updated = await database.getFitnessFile({ id: created!.id })
        expect(updated?.sourceUrl).toBe('https://www.strava.com/activities/456')
      })
    })

    describe('countFitnessFilesByActor', () => {
      it('counts files matching the route-heatmap filters', async () => {
        // followRequester is otherwise unused in this suite, and the created
        // files are deleted afterwards, so the shared seed DB stays isolated.
        const actorId = actors.followRequester.id
        const activityType = 'count-test-activity'
        const dates = [
          new Date('2026-02-10T08:00:00Z'),
          new Date('2026-02-20T08:00:00Z'),
          new Date('2026-03-05T08:00:00Z')
        ]
        const createdIds: string[] = []

        try {
          for (const [index, activityStartTime] of dates.entries()) {
            const file = await database.createFitnessFile({
              actorId,
              path: `fitness/count-${index}.fit`,
              fileName: `count-${index}.fit`,
              fileType: 'fit',
              mimeType: 'application/vnd.ant.fit',
              bytes: 1024
            })
            createdIds.push(file!.id)
            await database.updateFitnessFileActivityData(file!.id, {
              activityType,
              activityStartTime
            })
            await database.updateFitnessFileProcessingStatus(
              file!.id,
              'completed'
            )
            await database.updateFitnessFilePrimary(file!.id, true)
          }

          // A non-completed, non-primary file the filters must exclude.
          const pending = await database.createFitnessFile({
            actorId,
            path: 'fitness/count-pending.fit',
            fileName: 'count-pending.fit',
            fileType: 'fit',
            mimeType: 'application/vnd.ant.fit',
            bytes: 1024
          })
          createdIds.push(pending!.id)
          await database.updateFitnessFileActivityData(pending!.id, {
            activityType,
            activityStartTime: new Date('2026-02-15T08:00:00Z')
          })

          await expect(
            database.countFitnessFilesByActor({
              actorId,
              processingStatus: 'completed',
              isPrimary: true,
              activityType
            })
          ).resolves.toBe(3)

          // Date window scopes the count to the matching period.
          await expect(
            database.countFitnessFilesByActor({
              actorId,
              processingStatus: 'completed',
              isPrimary: true,
              activityType,
              startDate: new Date('2026-02-01T00:00:00Z'),
              endDate: new Date('2026-02-28T23:59:59Z')
            })
          ).resolves.toBe(2)
        } finally {
          for (const id of createdIds) {
            await database.deleteFitnessFile({ id })
          }
        }
      })

      describe('getFitnessFilesByActor and countFitnessFilesByActor parity', () => {
        const actorId = actors.followRequester.id
        const createdIds: string[] = []

        const filesData = [
          {
            key: 'primary-run-completed',
            isPrimary: true,
            processingStatus: 'completed',
            activityType: 'Run',
            activityStartTime: new Date('2026-03-01T10:00:00Z')
          },
          {
            key: 'sibling-run-completed',
            isPrimary: false,
            processingStatus: 'completed',
            activityType: 'Run',
            activityStartTime: new Date('2026-03-01T10:00:00Z')
          },
          {
            key: 'primary-ride-failed',
            isPrimary: true,
            processingStatus: 'failed',
            activityType: 'Ride',
            activityStartTime: new Date('2026-03-05T10:00:00Z')
          },
          {
            key: 'primary-null-completed',
            isPrimary: true,
            processingStatus: 'completed',
            activityType: null,
            activityStartTime: new Date('2026-03-10T10:00:00Z')
          },
          {
            key: 'primary-walk-start-boundary',
            isPrimary: true,
            processingStatus: 'completed',
            activityType: 'Walk',
            activityStartTime: new Date('2026-03-15T00:00:00Z')
          },
          {
            key: 'primary-walk-end-boundary',
            isPrimary: true,
            processingStatus: 'completed',
            activityType: 'Walk',
            activityStartTime: new Date('2026-03-20T23:59:59Z')
          },
          {
            key: 'sibling-null-pending',
            isPrimary: false,
            processingStatus: 'pending',
            activityType: null,
            activityStartTime: new Date('2026-03-25T10:00:00Z')
          }
        ]

        const filterCases = [
          { name: 'all files for actor', filter: { actorId } },
          {
            name: 'primary files only',
            filter: { actorId, isPrimary: true }
          },
          {
            name: 'non-primary (sibling) files only',
            filter: { actorId, isPrimary: false }
          },
          {
            name: 'processingStatus: failed',
            filter: { actorId, processingStatus: 'failed' }
          },
          {
            name: 'processingStatus: completed',
            filter: { actorId, processingStatus: 'completed' }
          },
          {
            name: 'processingStatus: pending',
            filter: { actorId, processingStatus: 'pending' }
          },
          {
            name: 'null activity type',
            filter: { actorId, activityType: null }
          },
          {
            name: 'activityType: Run',
            filter: { actorId, activityType: 'Run' }
          },
          {
            name: 'activityType: Walk',
            filter: { actorId, activityType: 'Walk' }
          },
          {
            name: 'activityType: Ride',
            filter: { actorId, activityType: 'Ride' }
          },
          {
            name: 'non-existent activityType',
            filter: { actorId, activityType: 'Swim' }
          },
          {
            name: 'inclusive date range (March 15 to March 20)',
            filter: {
              actorId,
              startDate: new Date('2026-03-15T00:00:00Z'),
              endDate: new Date('2026-03-20T23:59:59Z')
            }
          },
          {
            name: 'exact date point (start boundary exact)',
            filter: {
              actorId,
              startDate: new Date('2026-03-15T00:00:00Z'),
              endDate: new Date('2026-03-15T00:00:00Z')
            }
          },
          {
            name: 'combined: completed primary Run',
            filter: {
              actorId,
              processingStatus: 'completed',
              isPrimary: true,
              activityType: 'Run'
            }
          },
          {
            name: 'combined: completed primary with null activityType',
            filter: {
              actorId,
              processingStatus: 'completed',
              isPrimary: true,
              activityType: null
            }
          },
          {
            name: 'combined: failed primary Ride',
            filter: {
              actorId,
              processingStatus: 'failed',
              isPrimary: true,
              activityType: 'Ride'
            }
          },
          {
            name: 'combined: pending non-primary null activityType',
            filter: {
              actorId,
              processingStatus: 'pending',
              isPrimary: false,
              activityType: null
            }
          },
          {
            name: 'combined: date window + completed + primary + Walk',
            filter: {
              actorId,
              startDate: new Date('2026-03-14T00:00:00Z'),
              endDate: new Date('2026-03-21T00:00:00Z'),
              processingStatus: 'completed',
              isPrimary: true,
              activityType: 'Walk'
            }
          }
        ]

        beforeAll(async () => {
          for (const item of filesData) {
            const file = await database.createFitnessFile({
              actorId,
              path: `fitness/parity-${item.key}.fit`,
              fileName: `parity-${item.key}.fit`,
              fileType: 'fit',
              mimeType: 'application/vnd.ant.fit',
              bytes: 1024
            })
            createdIds.push(file!.id)

            await database.updateFitnessFileActivityData(file!.id, {
              activityType: item.activityType,
              activityStartTime: item.activityStartTime
            })
            await database.updateFitnessFileProcessingStatus(
              file!.id,
              item.processingStatus as FitnessProcessingStatus
            )
            await database.updateFitnessFilePrimary(file!.id, item.isPrimary)
          }
        })

        afterAll(async () => {
          for (const id of createdIds) {
            await database.deleteFitnessFile({ id })
          }
        })

        it.each(filterCases)(
          'count matches list length for $name',
          async ({ filter }) => {
            const list = await database.getFitnessFilesByActor({
              ...filter,
              limit: 1000,
              offset: 0
            })
            const count = await database.countFitnessFilesByActor(filter)

            expect(count).toBe(list.length)
          }
        )
      })
    })

    describe('getFitnessFileByStatus/updateFitnessFileStatus', () => {
      it('reads by status and updates status association', async () => {
        const created = await database.createFitnessFile({
          actorId: actors.replyAuthor.id,
          statusId: statuses.replyAuthor.replyToPrimary,
          path: 'fitness/by-status.gpx',
          fileName: 'by-status.gpx',
          fileType: 'gpx',
          mimeType: 'application/gpx+xml',
          bytes: 4096
        })

        expect(created).toBeDefined()

        const linkedFile = await database.getFitnessFileByStatus({
          statusId: statuses.replyAuthor.replyToPrimary
        })
        expect(linkedFile?.id).toBe(created?.id)

        const updated = await database.updateFitnessFileStatus(
          created!.id,
          statuses.replyAuthor.mentionReplyToPrimary
        )
        expect(updated).toBe(true)

        const oldStatusFile = await database.getFitnessFileByStatus({
          statusId: statuses.replyAuthor.replyToPrimary
        })
        expect(oldStatusFile).toBeNull()

        const newStatusFile = await database.getFitnessFileByStatus({
          statusId: statuses.replyAuthor.mentionReplyToPrimary
        })
        expect(newStatusFile?.id).toBe(created?.id)
      })

      it('returns primary file and full ordered status files', async () => {
        const first = await database.createFitnessFile({
          actorId: actors.primary.id,
          path: 'fitness/status-multi-1.fit',
          fileName: 'status-multi-1.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 1024
        })
        const second = await database.createFitnessFile({
          actorId: actors.primary.id,
          path: 'fitness/status-multi-2.fit',
          fileName: 'status-multi-2.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 1024
        })

        expect(first).toBeDefined()
        expect(second).toBeDefined()

        const testStatusId = statuses.primary.secondPost
        await database.updateFitnessFileStatus(first!.id, testStatusId)
        await database.updateFitnessFileStatus(second!.id, testStatusId)
        await database.updateFitnessFilePrimary(first!.id, false)
        await database.updateFitnessFilePrimary(second!.id, true)
        await database.updateFitnessFileActivityData(second!.id, {
          activityStartTime: new Date('2026-01-01T00:00:00.000Z')
        })
        await database.updateFitnessFileActivityData(first!.id, {
          activityStartTime: new Date('2026-01-02T00:00:00.000Z')
        })

        const primary = await database.getFitnessFileByStatus({
          statusId: testStatusId
        })
        expect(primary?.id).toBe(second!.id)

        const files = await database.getFitnessFilesByStatus({
          statusId: testStatusId
        })
        const ids = files
          .filter((file) => file.id === first!.id || file.id === second!.id)
          .map((item) => item.id)

        expect(ids).toEqual([second!.id, first!.id])
      })

      it('finds the file a status was made with, even once deleted or demoted', async () => {
        const testStatusId = (
          await database.createNote({
            id: `${actors.primary.id}/statuses/first-file-of-status`,
            url: `${actors.primary.id}/statuses/first-file-of-status`,
            actorId: actors.primary.id,
            text: 'Ride',
            to: [],
            cc: []
          })
        ).id
        const made = await database.createFitnessFile({
          actorId: actors.primary.id,
          path: 'fitness/status-first-made.fit',
          fileName: 'status-first-made.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 1024
        })
        await new Promise((resolve) => setTimeout(resolve, 5))
        const merged = await database.createFitnessFile({
          actorId: actors.primary.id,
          path: 'fitness/status-first-merged.fit',
          fileName: 'status-first-merged.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 1024
        })
        await database.updateFitnessFileStatus(merged!.id, testStatusId)
        await database.updateFitnessFileStatus(made!.id, testStatusId)
        await database.updateFitnessFilePrimary(made!.id, false)
        await database.updateFitnessFilePrimary(merged!.id, true)
        await database.deleteFitnessFile({ id: made!.id })

        const first = await database.getFirstFitnessFileOfStatus({
          statusId: testStatusId
        })
        expect(first?.id).toBe(made!.id)
        expect(
          await database.getFirstFitnessFileOfStatus({
            statusId: `${actors.primary.id}/statuses/no-fitness-file`
          })
        ).toBeNull()
      })
    })

    describe('updateFitnessFileProcessingStatus/updateFitnessFileActivityData', () => {
      it('updates processing status and parsed activity data', async () => {
        const created = await database.createFitnessFile({
          actorId: actors.primary.id,
          path: 'fitness/processing.fit',
          fileName: 'processing.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 1024
        })

        expect(created).toBeDefined()
        expect(created?.processingStatus).toBe('pending')

        const processingUpdated =
          await database.updateFitnessFileProcessingStatus(
            created!.id,
            'processing'
          )
        expect(processingUpdated).toBe(true)

        const metadataUpdated = await database.updateFitnessFileActivityData(
          created!.id,
          {
            totalDistanceMeters: 5_000,
            totalDurationSeconds: 1_500,
            elevationGainMeters: 120,
            activityType: 'running',
            activityStartTime: new Date('2026-01-01T00:00:00.000Z'),
            hasMapData: true,
            mapImagePath: 'medias/route-map.png'
          }
        )
        expect(metadataUpdated).toBe(true)

        const fetched = await database.getFitnessFile({ id: created!.id })
        expect(fetched).toMatchObject({
          processingStatus: 'processing',
          totalDistanceMeters: 5_000,
          totalDurationSeconds: 1_500,
          elevationGainMeters: 120,
          activityType: 'running',
          hasMapData: true,
          mapImagePath: 'medias/route-map.png'
        })
        expect(fetched?.activityStartTime).toBeDefined()
      })

      it('persists and retrieves fitness summary metrics and elevation series', async () => {
        const created = await database.createFitnessFile({
          actorId: actors.primary.id,
          path: 'fitness/summary-metrics.fit',
          fileName: 'summary-metrics.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 4096
        })

        const metadataUpdated = await database.updateFitnessFileActivityData(
          created!.id,
          {
            avgPower: 215,
            maxPower: 620,
            avgHeartRate: 142,
            maxHeartRate: 175,
            totalWorkKj: 530,
            elevationSeries: [10, 15, 20, 25, 30]
          }
        )
        expect(metadataUpdated).toBe(true)

        const fetched = await database.getFitnessFile({ id: created!.id })
        expect(fetched).toMatchObject({
          avgPower: 215,
          maxPower: 620,
          avgHeartRate: 142,
          maxHeartRate: 175,
          totalWorkKj: 530,
          elevationSeries: [10, 15, 20, 25, 30]
        })
      })

      it('keeps the map failure reason independent of the processing status', async () => {
        const created = await database.createFitnessFile({
          actorId: actors.primary.id,
          path: 'fitness/map-error.fit',
          fileName: 'map-error.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 2048
        })

        await database.updateFitnessFileActivityData(created!.id, {
          mapError: 'Failed to store generated route map image'
        })
        await database.updateFitnessFileProcessingStatus(
          created!.id,
          'completed'
        )

        // `completed` nulls `importError` by design; `mapError` must survive it,
        // or the activity looks finished with no trace of its missing map.
        const fetched = await database.getFitnessFile({ id: created!.id })
        expect(fetched).toMatchObject({
          processingStatus: 'completed',
          mapError: 'Failed to store generated route map image'
        })
        expect(fetched?.importError).toBeUndefined()

        await database.updateFitnessFileActivityData(created!.id, {
          mapError: null
        })
        expect(
          (await database.getFitnessFile({ id: created!.id }))?.mapError
        ).toBeUndefined()
      })

      it('caps an oversized map failure reason like the import reason', async () => {
        const created = await database.createFitnessFile({
          actorId: actors.primary.id,
          path: 'fitness/map-error-long.fit',
          fileName: 'map-error-long.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 2048
        })

        await database.updateFitnessFileActivityData(created!.id, {
          mapError: 'e'.repeat(5_000)
        })

        const fetched = await database.getFitnessFile({ id: created!.id })
        expect(fetched?.mapError?.length).toBeLessThanOrEqual(1_000)
      })

      it('persists moving time separately from elapsed duration', async () => {
        const created = await database.createFitnessFile({
          actorId: actors.primary.id,
          path: 'fitness/moving-time.tcx',
          fileName: 'moving-time.tcx',
          fileType: 'tcx',
          mimeType: 'application/vnd.garmin.tcx+xml',
          bytes: 4096
        })

        expect(created?.movingTimeSeconds).toBeUndefined()

        const updated = await database.updateFitnessFileActivityData(
          created!.id,
          {
            totalDistanceMeters: 31_333.8,
            totalDurationSeconds: 4_614,
            movingTimeSeconds: 4_374,
            activityType: 'Ride'
          }
        )
        expect(updated).toBe(true)

        const fetched = await database.getFitnessFile({ id: created!.id })
        expect(fetched).toMatchObject({
          totalDurationSeconds: 4_614,
          movingTimeSeconds: 4_374
        })
      })

      it('persists the email map image path alongside the map path', async () => {
        const created = await database.createFitnessFile({
          actorId: actors.primary.id,
          path: 'fitness/email-map.fit',
          fileName: 'email-map.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 1024
        })

        expect(created?.mapImageEmailPath).toBeUndefined()

        await database.updateFitnessFileActivityData(created!.id, {
          hasMapData: true,
          mapImagePath: 'medias/2026-07-26/route-map.webp',
          mapImageEmailPath: 'medias/2026-07-26/route-map.jpg'
        })

        const fetched = await database.getFitnessFile({ id: created!.id })
        expect(fetched).toMatchObject({
          mapImagePath: 'medias/2026-07-26/route-map.webp',
          mapImageEmailPath: 'medias/2026-07-26/route-map.jpg'
        })

        // Reprocessing clears both, so a run that no longer produces a map does
        // not leave the previous one referenced.
        await database.updateFitnessFileActivityData(created!.id, {
          hasMapData: false,
          mapImagePath: null,
          mapImageEmailPath: null
        })

        const cleared = await database.getFitnessFile({ id: created!.id })
        expect(cleared?.mapImagePath).toBeUndefined()
        expect(cleared?.mapImageEmailPath).toBeUndefined()
      })

      it('records the failure reason and clears it once the file processes again', async () => {
        const created = await database.createFitnessFile({
          actorId: actors.primary.id,
          path: 'fitness/broken.tcx',
          fileName: 'broken.tcx',
          fileType: 'tcx',
          mimeType: 'application/vnd.garmin.tcx+xml',
          bytes: 2048
        })

        await database.updateFitnessFileProcessingStatus(
          created!.id,
          'failed',
          'Invalid TCX file structure'
        )
        const failed = await database.getFitnessFile({ id: created!.id })
        expect(failed).toMatchObject({
          processingStatus: 'failed',
          importError: 'Invalid TCX file structure'
        })

        await database.updateFitnessFileProcessingStatus(created!.id, 'pending')
        const retried = await database.getFitnessFile({ id: created!.id })
        expect(retried?.processingStatus).toBe('pending')
        expect(retried?.importError).toBeUndefined()
      })

      it('truncates an oversized failure reason', async () => {
        const created = await database.createFitnessFile({
          actorId: actors.primary.id,
          path: 'fitness/verbose.tcx',
          fileName: 'verbose.tcx',
          fileType: 'tcx',
          mimeType: 'application/vnd.garmin.tcx+xml',
          bytes: 2048
        })

        await database.updateFitnessFileProcessingStatus(
          created!.id,
          'failed',
          'e'.repeat(5_000)
        )

        const fetched = await database.getFitnessFile({ id: created!.id })
        expect(fetched?.importError).toHaveLength(
          MAX_FITNESS_IMPORT_ERROR_LENGTH
        )
      })

      it('truncates an oversized reason written through the import status too', async () => {
        const created = await database.createFitnessFile({
          actorId: actors.primary.id,
          path: 'fitness/verbose-import.tcx',
          fileName: 'verbose-import.tcx',
          fileType: 'tcx',
          mimeType: 'application/vnd.garmin.tcx+xml',
          bytes: 2048
        })

        // Both stages write importError on the same row. If only one capped, a
        // long reason would be stored in full or truncated depending on which
        // write landed last.
        await database.updateFitnessFileImportStatus(
          created!.id,
          'failed',
          'e'.repeat(5_000)
        )

        const fetched = await database.getFitnessFile({ id: created!.id })
        expect(fetched?.importError).toHaveLength(
          MAX_FITNESS_IMPORT_ERROR_LENGTH
        )
      })
    })

    describe('import fields', () => {
      it('creates import metadata, updates import status, and lists by batch', async () => {
        const importedOne = await database.createFitnessFile({
          actorId: actors.primary.id,
          path: 'fitness/import-a.fit',
          fileName: 'import-a.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 1_000,
          importBatchId: 'batch-1'
        })
        const importedTwo = await database.createFitnessFile({
          actorId: actors.primary.id,
          path: 'fitness/import-b.gpx',
          fileName: 'import-b.gpx',
          fileType: 'gpx',
          mimeType: 'application/gpx+xml',
          bytes: 2_000,
          importBatchId: 'batch-1'
        })
        const normalUpload = await database.createFitnessFile({
          actorId: actors.primary.id,
          path: 'fitness/import-c.tcx',
          fileName: 'import-c.tcx',
          fileType: 'tcx',
          mimeType: 'application/vnd.garmin.tcx+xml',
          bytes: 3_000
        })

        expect(importedOne?.importStatus).toBe('pending')
        expect(importedOne?.isPrimary).toBe(true)
        expect(normalUpload?.importStatus).toBeUndefined()

        const failedUpdated = await database.updateFitnessFileImportStatus(
          importedTwo!.id,
          'failed',
          'parse failed'
        )
        expect(failedUpdated).toBe(true)

        const primaryUpdated = await database.updateFitnessFilePrimary(
          importedTwo!.id,
          false
        )
        expect(primaryUpdated).toBe(true)

        const batchFiles = await database.getFitnessFilesByBatchId({
          batchId: 'batch-1'
        })
        expect(batchFiles).toHaveLength(2)
        expect(batchFiles.map((item) => item.id)).toEqual([
          importedOne!.id,
          importedTwo!.id
        ])

        const failedFile = await database.getFitnessFile({
          id: importedTwo!.id
        })
        expect(failedFile?.importStatus).toBe('failed')
        expect(failedFile?.importError).toBe('parse failed')
        expect(failedFile?.isPrimary).toBe(false)
      })

      it('updates batch import state and grouped status assignment', async () => {
        const primary = await database.createFitnessFile({
          actorId: actors.primary.id,
          path: 'fitness/group-primary.fit',
          fileName: 'group-primary.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 1_000,
          importBatchId: 'batch-group'
        })
        const secondary = await database.createFitnessFile({
          actorId: actors.primary.id,
          path: 'fitness/group-secondary.fit',
          fileName: 'group-secondary.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 1_000,
          importBatchId: 'batch-group'
        })

        const importUpdated = await database.updateFitnessFilesImportStatus({
          fitnessFileIds: [primary!.id, secondary!.id],
          importStatus: 'failed',
          importError: 'temporary failure'
        })
        expect(importUpdated).toBe(2)

        const processingUpdated =
          await database.updateFitnessFilesProcessingStatus({
            fitnessFileIds: [primary!.id, secondary!.id],
            processingStatus: 'processing'
          })
        expect(processingUpdated).toBe(2)

        const assigned = await database.assignFitnessFilesToImportedStatus({
          fitnessFileIds: [primary!.id, secondary!.id],
          primaryFitnessFileId: secondary!.id,
          statusId: statuses.primary.post
        })
        expect(assigned).toBe(2)

        const updatedPrimary = await database.getFitnessFile({
          id: primary!.id
        })
        const updatedSecondary = await database.getFitnessFile({
          id: secondary!.id
        })

        expect(updatedPrimary?.statusId).toBe(statuses.primary.post)
        expect(updatedPrimary?.isPrimary).toBe(false)
        expect(updatedPrimary?.importStatus).toBe('completed')
        expect(updatedPrimary?.importError).toBeUndefined()
        expect(updatedPrimary?.processingStatus).toBe('completed')

        expect(updatedSecondary?.statusId).toBe(statuses.primary.post)
        expect(updatedSecondary?.isPrimary).toBe(true)
        expect(updatedSecondary?.importStatus).toBe('completed')
        expect(updatedSecondary?.importError).toBeUndefined()
        expect(updatedSecondary?.processingStatus).toBe('pending')
      })
    })

    describe('makeFitnessFilePrimary', () => {
      let slugCounter = 0

      // A status of its own per test: the swap acts on every file of a status,
      // so tests sharing one would see each other's recordings.
      const createStatusId = async () => {
        slugCounter += 1
        const statusId = `${actors.primary.id}/statuses/make-primary-${slugCounter}`
        await database.createNote({
          id: statusId,
          url: statusId,
          actorId: actors.primary.id,
          text: 'Merged ride',
          to: [],
          cc: []
        })
        return statusId
      }

      const createRecording = async ({
        statusId,
        slug,
        isPrimary,
        processingStatus = 'completed',
        actorId = actors.primary.id
      }: {
        statusId?: string
        slug: string
        isPrimary: boolean
        processingStatus?: FitnessProcessingStatus
        actorId?: string
      }) => {
        const file = await database.createFitnessFile({
          actorId,
          statusId,
          path: `fitness/make-primary-${slug}.fit`,
          fileName: `make-primary-${slug}.fit`,
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 1_024
        })
        await database.updateFitnessFileProcessingStatus(
          file!.id,
          processingStatus
        )
        if (!isPrimary) {
          await database.updateFitnessFilePrimary(file!.id, false)
        }
        return file!
      }

      const flagsOf = async (...ids: string[]) =>
        Promise.all(
          ids.map(
            async (id) => (await database.getFitnessFile({ id }))?.isPrimary
          )
        )

      it('moves the flag to the chosen recording and leaves the rest demoted', async () => {
        const statusId = await createStatusId()
        const oldPrimary = await createRecording({
          statusId,
          slug: 'swap-old',
          isPrimary: true
        })
        const chosen = await createRecording({
          statusId,
          slug: 'swap-chosen',
          isPrimary: false
        })
        const bystander = await createRecording({
          statusId,
          slug: 'swap-bystander',
          isPrimary: false
        })

        const result = await database.makeFitnessFilePrimary({
          fitnessFileId: chosen.id,
          actorId: actors.primary.id
        })

        expect(result).toMatchObject({
          result: 'promoted',
          previousPrimaryId: oldPrimary.id,
          fitnessFile: { id: chosen.id, isPrimary: true }
        })
        expect(await flagsOf(oldPrimary.id, chosen.id, bystander.id)).toEqual([
          false,
          true,
          false
        ])
        const primaries = (
          await database.getFitnessFilesByStatus({ statusId })
        ).filter((file) => file.isPrimary)
        expect(primaries.map((file) => file.id)).toEqual([chosen.id])
      })

      it('leaves the chosen recording completed, for the processing job to pick up', async () => {
        const statusId = await createStatusId()
        await createRecording({ statusId, slug: 'status-old', isPrimary: true })
        const chosen = await createRecording({
          statusId,
          slug: 'status-chosen',
          isPrimary: false
        })

        await database.makeFitnessFilePrimary({
          fitnessFileId: chosen.id,
          actorId: actors.primary.id
        })

        expect(
          (await database.getFitnessFile({ id: chosen.id }))?.processingStatus
        ).toBe('completed')
      })

      it('copies the old primary’s gear to a recording that has none', async () => {
        const statusId = await createStatusId()
        const gear = await database.createFitnessGear({
          actorId: actors.primary.id,
          kind: 'bike',
          name: 'Make primary bike'
        })
        const oldPrimary = await createRecording({
          statusId,
          slug: 'gear-old',
          isPrimary: true
        })
        await database.setFitnessFileGear({
          fitnessFileId: oldPrimary.id,
          actorId: actors.primary.id,
          gearId: gear.id
        })
        const chosen = await createRecording({
          statusId,
          slug: 'gear-chosen',
          isPrimary: false
        })

        const result = await database.makeFitnessFilePrimary({
          fitnessFileId: chosen.id,
          actorId: actors.primary.id
        })

        expect(result.result).toBe('promoted')
        expect((await database.getFitnessFile({ id: chosen.id }))?.gearId).toBe(
          gear.id
        )
      })

      it('keeps the gear the chosen recording already has', async () => {
        const statusId = await createStatusId()
        const oldGear = await database.createFitnessGear({
          actorId: actors.primary.id,
          kind: 'bike',
          name: 'Old primary bike'
        })
        const ownGear = await database.createFitnessGear({
          actorId: actors.primary.id,
          kind: 'bike',
          name: 'Chosen recording bike'
        })
        const oldPrimary = await createRecording({
          statusId,
          slug: 'own-gear-old',
          isPrimary: true
        })
        await database.setFitnessFileGear({
          fitnessFileId: oldPrimary.id,
          actorId: actors.primary.id,
          gearId: oldGear.id
        })
        const chosen = await createRecording({
          statusId,
          slug: 'own-gear-chosen',
          isPrimary: false
        })
        await database.setFitnessFileGear({
          fitnessFileId: chosen.id,
          actorId: actors.primary.id,
          gearId: ownGear.id
        })

        await database.makeFitnessFilePrimary({
          fitnessFileId: chosen.id,
          actorId: actors.primary.id
        })

        expect((await database.getFitnessFile({ id: chosen.id }))?.gearId).toBe(
          ownGear.id
        )
      })

      it('moves the generated route map pointers with the flag', async () => {
        const statusId = await createStatusId()
        const oldPrimary = await createRecording({
          statusId,
          slug: 'map-old',
          isPrimary: true
        })
        await database.updateFitnessFileActivityData(oldPrimary.id, {
          hasMapData: true,
          mapImagePath: 'medias/old-map.webp',
          mapImageEmailPath: 'medias/old-map.jpg',
          mapError: 'Failed to remove the route map'
        })
        const chosen = await createRecording({
          statusId,
          slug: 'map-chosen',
          isPrimary: false
        })

        await database.makeFitnessFilePrimary({
          fitnessFileId: chosen.id,
          actorId: actors.primary.id
        })

        const moved = await database.getFitnessFile({ id: chosen.id })
        expect(moved).toMatchObject({
          hasMapData: true,
          mapImagePath: 'medias/old-map.webp',
          mapImageEmailPath: 'medias/old-map.jpg'
        })
        const released = await database.getFitnessFile({ id: oldPrimary.id })
        expect(released?.hasMapData).toBe(false)
        expect(released?.mapImagePath).toBeUndefined()
        expect(released?.mapImageEmailPath).toBeUndefined()
        // Cleared with the flag; see the next test for the case with no map.
        expect(released?.mapError).toBeUndefined()
      })

      it('writes no map pointers when the old primary had no map, and still clears its map reason', async () => {
        const statusId = await createStatusId()
        const oldPrimary = await createRecording({
          statusId,
          slug: 'nomap-old',
          isPrimary: true
        })
        await database.updateFitnessFileActivityData(oldPrimary.id, {
          mapError: 'Generated map image buffer is empty'
        })
        const chosen = await createRecording({
          statusId,
          slug: 'nomap-chosen',
          isPrimary: false
        })

        await database.makeFitnessFilePrimary({
          fitnessFileId: chosen.id,
          actorId: actors.primary.id
        })

        const moved = await database.getFitnessFile({ id: chosen.id })
        expect(moved?.hasMapData).toBe(false)
        expect(moved?.mapImagePath).toBeUndefined()
        // Cleared with the flag even though no map moved: a secondary owns no
        // map, so a reason recorded against it would read as a failure of a
        // map it was never meant to have.
        expect(
          (await database.getFitnessFile({ id: oldPrimary.id }))?.mapError
        ).toBeUndefined()
      })

      it('changes nothing for a recording that already is the primary', async () => {
        const statusId = await createStatusId()
        const primary = await createRecording({
          statusId,
          slug: 'idem-primary',
          isPrimary: true
        })
        const other = await createRecording({
          statusId,
          slug: 'idem-other',
          isPrimary: false
        })

        const result = await database.makeFitnessFilePrimary({
          fitnessFileId: primary.id,
          actorId: actors.primary.id
        })

        expect(result).toMatchObject({
          result: 'already_primary',
          fitnessFile: { id: primary.id }
        })
        expect(await flagsOf(primary.id, other.id)).toEqual([true, false])
      })

      it('recovers a status whose primary failed', async () => {
        const statusId = await createStatusId()
        const failed = await createRecording({
          statusId,
          slug: 'failed-old',
          isPrimary: true,
          processingStatus: 'failed'
        })
        const chosen = await createRecording({
          statusId,
          slug: 'failed-chosen',
          isPrimary: false
        })

        const result = await database.makeFitnessFilePrimary({
          fitnessFileId: chosen.id,
          actorId: actors.primary.id
        })

        expect(result.result).toBe('promoted')
        expect(await flagsOf(failed.id, chosen.id)).toEqual([false, true])
      })

      describe('refusals', () => {
        const expectUntouched = async (
          statusId: string,
          expected: Array<[string, boolean]>
        ) => {
          const files = await database.getFitnessFilesByStatus({ statusId })
          expect(
            Object.fromEntries(files.map((file) => [file.id, file.isPrimary]))
          ).toEqual(Object.fromEntries(expected))
        }

        it('reports a missing recording as not found', async () => {
          expect(
            await database.makeFitnessFilePrimary({
              fitnessFileId: 'no-such-file',
              actorId: actors.primary.id
            })
          ).toEqual({ result: 'not_found' })
        })

        it('reports a deleted recording as not found', async () => {
          const statusId = await createStatusId()
          const primary = await createRecording({
            statusId,
            slug: 'deleted-primary',
            isPrimary: true
          })
          const deleted = await createRecording({
            statusId,
            slug: 'deleted-chosen',
            isPrimary: false
          })
          await database.deleteFitnessFile({ id: deleted.id })

          expect(
            await database.makeFitnessFilePrimary({
              fitnessFileId: deleted.id,
              actorId: actors.primary.id
            })
          ).toEqual({ result: 'not_found' })
          await expectUntouched(statusId, [[primary.id, true]])
        })

        it('reports another actor’s recording as not found', async () => {
          const statusId = await createStatusId()
          const primary = await createRecording({
            statusId,
            slug: 'foreign-primary',
            isPrimary: true
          })
          const chosen = await createRecording({
            statusId,
            slug: 'foreign-chosen',
            isPrimary: false
          })

          expect(
            await database.makeFitnessFilePrimary({
              fitnessFileId: chosen.id,
              actorId: actors.replyAuthor.id
            })
          ).toEqual({ result: 'not_found' })
          await expectUntouched(statusId, [
            [primary.id, true],
            [chosen.id, false]
          ])
        })

        it('reports a recording with no status as not found', async () => {
          const lone = await createRecording({
            slug: 'lone',
            isPrimary: true
          })

          expect(
            await database.makeFitnessFilePrimary({
              fitnessFileId: lone.id,
              actorId: actors.primary.id
            })
          ).toEqual({ result: 'not_found' })
        })

        it.each<FitnessProcessingStatus>(['pending', 'processing', 'failed'])(
          'refuses a recording that is %s',
          async (processingStatus) => {
            const statusId = await createStatusId()
            const primary = await createRecording({
              statusId,
              slug: `unusable-primary-${processingStatus}`,
              isPrimary: true
            })
            const chosen = await createRecording({
              statusId,
              slug: `unusable-chosen-${processingStatus}`,
              isPrimary: false,
              processingStatus
            })

            expect(
              await database.makeFitnessFilePrimary({
                fitnessFileId: chosen.id,
                actorId: actors.primary.id
              })
            ).toEqual({ result: 'not_ready' })
            await expectUntouched(statusId, [
              [primary.id, true],
              [chosen.id, false]
            ])
          }
        )

        it('refuses a recording whose import failed', async () => {
          const statusId = await createStatusId()
          const primary = await createRecording({
            statusId,
            slug: 'import-failed-primary',
            isPrimary: true
          })
          const chosen = await createRecording({
            statusId,
            slug: 'import-failed-chosen',
            isPrimary: false
          })
          await database.updateFitnessFileImportStatus(
            chosen.id,
            'failed',
            'parse failed'
          )

          expect(
            await database.makeFitnessFilePrimary({
              fitnessFileId: chosen.id,
              actorId: actors.primary.id
            })
          ).toEqual({ result: 'not_ready' })
          await expectUntouched(statusId, [
            [primary.id, true],
            [chosen.id, false]
          ])
        })

        it.each<FitnessProcessingStatus>(['pending', 'processing'])(
          'refuses while the current primary is %s',
          async (processingStatus) => {
            const statusId = await createStatusId()
            const primary = await createRecording({
              statusId,
              slug: `busy-primary-${processingStatus}`,
              isPrimary: true,
              processingStatus
            })
            const chosen = await createRecording({
              statusId,
              slug: `busy-chosen-${processingStatus}`,
              isPrimary: false
            })

            expect(
              await database.makeFitnessFilePrimary({
                fitnessFileId: chosen.id,
                actorId: actors.primary.id
              })
            ).toEqual({ result: 'primary_busy' })
            await expectUntouched(statusId, [
              [primary.id, true],
              [chosen.id, false]
            ])
          }
        )
      })
    })

    describe('getFitnessFilesWithStatusForAccount', () => {
      it('returns paginated fitness files scoped to account', async () => {
        const actor = await database.getActorFromId({ id: actors.primary.id })
        expect(actor?.account?.id).toBeDefined()

        const accountId = actor!.account!.id
        const before = await database.getFitnessFilesWithStatusForAccount({
          accountId,
          limit: 100,
          page: 1
        })

        const first = await database.createFitnessFile({
          actorId: actors.primary.id,
          statusId: statuses.primary.post,
          path: 'fitness/account-list-1.fit',
          fileName: 'account-list-1.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 1024
        })
        const second = await database.createFitnessFile({
          actorId: actors.primary.id,
          path: 'fitness/account-list-2.gpx',
          fileName: 'account-list-2.gpx',
          fileType: 'gpx',
          mimeType: 'application/gpx+xml',
          bytes: 2048
        })
        const otherAccount = await database.createFitnessFile({
          actorId: actors.replyAuthor.id,
          path: 'fitness/other-account.tcx',
          fileName: 'other-account.tcx',
          fileType: 'tcx',
          mimeType: 'application/vnd.garmin.tcx+xml',
          bytes: 4096
        })

        expect(first).toBeDefined()
        expect(second).toBeDefined()
        expect(otherAccount).toBeDefined()

        const pageOne = await database.getFitnessFilesWithStatusForAccount({
          accountId,
          limit: 1,
          page: 1
        })
        const pageTwo = await database.getFitnessFilesWithStatusForAccount({
          accountId,
          limit: 1,
          page: 2
        })
        const allForAccount =
          await database.getFitnessFilesWithStatusForAccount({
            accountId,
            limit: 100,
            page: 1
          })

        expect(pageOne.total).toBe(before.total + 2)
        expect(pageOne.items).toHaveLength(1)
        expect(pageTwo.items).toHaveLength(1)
        expect([pageOne.items[0]?.id, pageTwo.items[0]?.id].sort()).toEqual(
          [first!.id, second!.id].sort()
        )

        const linked = allForAccount.items.find((item) => item.id === first!.id)
        expect(linked?.statusId).toBe(statuses.primary.post)
        expect(
          allForAccount.items.some((item) => item.id === otherAccount!.id)
        ).toBe(false)
      })
    })

    describe('getUnfinishedFitnessFiles and finishedOnly', () => {
      it("splits an account's files into unfinished and finished", async () => {
        const actorId = actors.pollAuthor.id
        const actor = await database.getActorFromId({ id: actorId })
        const accountId = actor!.account!.id
        // Processing runs once a post owns the file (or an import does).
        const postId = statuses.poll.status
        const file = (name: string, importBatchId?: string) =>
          database.createFitnessFile({
            actorId,
            path: `fitness/unfinished-${name}.fit`,
            fileName: `${name}.fit`,
            fileType: 'fit',
            mimeType: 'application/vnd.ant.fit',
            bytes: 1024,
            importBatchId,
            statusId: importBatchId ? undefined : postId
          })

        const pending = await file('pending')
        // Uploaded and never posted: nothing will process it, so it is not
        // "processing" and stays in the dated list.
        const unposted = await database.createFitnessFile({
          actorId,
          path: 'fitness/unfinished-unposted.fit',
          fileName: 'unposted.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 1024
        })
        // Its post deleted after processing failed (deletion clears
        // statusId): nothing will run it again.
        const deletedPost = await database.createFitnessFile({
          actorId,
          path: 'fitness/unfinished-deleted-post.fit',
          fileName: 'deleted-post.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 1024
        })
        await database.updateFitnessFileProcessingStatus(
          deletedPost!.id,
          'failed'
        )
        const processing = await file('processing')
        await database.updateFitnessFileProcessingStatus(
          processing!.id,
          'processing'
        )
        const failed = await file('failed')
        await database.updateFitnessFileProcessingStatus(failed!.id, 'failed')
        const importing = await file('importing', 'unfinished-batch-1')
        const importFailed = await file('import-failed', 'unfinished-batch-2')
        await database.updateFitnessFileImportStatus(
          importFailed!.id,
          'failed',
          'Could not read the file'
        )
        const done = await file('done')
        await database.updateFitnessFileProcessingStatus(done!.id, 'completed')
        const importDone = await file('import-done', 'unfinished-batch-3')
        await database.updateFitnessFileImportStatus(
          importDone!.id,
          'completed'
        )
        await database.updateFitnessFileProcessingStatus(
          importDone!.id,
          'completed'
        )
        const secondary = await file('secondary')
        await database.updateFitnessFilePrimary(secondary!.id, false)
        const otherAccount = await database.createFitnessFile({
          actorId: actors.replyAuthor.id,
          path: 'fitness/unfinished-other.fit',
          fileName: 'other.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 1024
        })

        const unfinishedIds = [
          pending!.id,
          processing!.id,
          failed!.id,
          importing!.id,
          importFailed!.id,
          secondary!.id
        ]
        const finishedIds = [
          done!.id,
          importDone!.id,
          unposted!.id,
          deletedPost!.id
        ]

        const unfinished = await database.getUnfinishedFitnessFiles({
          accountId,
          limit: 100
        })
        const unfinishedSeen = unfinished.items.map((item) => item.id)
        expect(unfinishedSeen).toEqual(expect.arrayContaining(unfinishedIds))
        for (const id of [...finishedIds, otherAccount!.id]) {
          expect(unfinishedSeen).not.toContain(id)
        }
        expect(unfinished.total).toBe(unfinished.items.length)

        // Newest first, capped by limit, while the total counts them all.
        const capped = await database.getUnfinishedFitnessFiles({
          accountId,
          limit: 2
        })
        expect(capped.items.map((item) => item.id)).toEqual(
          unfinishedSeen.slice(0, 2)
        )
        expect(capped.total).toBe(unfinished.total)

        // Scoped to one actor, and to the files an activity's figures use.
        const primary = await database.getUnfinishedFitnessFiles({
          actorId,
          primaryOnly: true
        })
        const primarySeen = primary.items.map((item) => item.id)
        expect(primarySeen).toEqual(
          expect.arrayContaining(
            unfinishedIds.filter((id) => id !== secondary!.id)
          )
        )
        expect(primarySeen).not.toContain(secondary!.id)
        expect(primarySeen).not.toContain(otherAccount!.id)

        const finished = await database.getFitnessFilesWithStatusForAccount({
          accountId,
          limit: 100,
          page: 1,
          finishedOnly: true
        })
        const finishedSeen = finished.items.map((item) => item.id)
        expect(finishedSeen).toEqual(expect.arrayContaining(finishedIds))
        for (const id of unfinishedIds) {
          expect(finishedSeen).not.toContain(id)
        }
        // A count of the finished rows, not the account's counter.
        expect(finished.total).toBe(finished.items.length)

        const all = await database.getFitnessFilesWithStatusForAccount({
          accountId,
          limit: 100,
          page: 1
        })
        expect(all.items.map((item) => item.id)).toEqual(
          expect.arrayContaining([...unfinishedIds, ...finishedIds])
        )
      })

      it('leaves archives and refused recordings out when asked', async () => {
        const actorId = actors.pollAuthor.id
        const create = (name: string, fileType: 'fit' | 'zip' = 'fit') =>
          database.createFitnessFile({
            actorId,
            path: `fitness/countable-${name}.${fileType}`,
            fileName: `${name}.${fileType}`,
            fileType,
            mimeType: 'application/octet-stream',
            bytes: 1024,
            importBatchId: `countable-${name}`
          })
        const real = await create('real')
        await database.updateFitnessFileImportStatus(
          real!.id,
          'failed',
          'Could not read the file'
        )
        const refused = await create('refused')
        await database.updateFitnessFileImportStatus(
          refused!.id,
          'failed',
          DUPLICATE_RECORDING_IMPORT_ERROR
        )
        const archive = await create('archive', 'zip')

        const countable = await database.getUnfinishedFitnessFiles({
          actorId,
          countableOnly: true
        })
        const seen = countable.items.map((item) => item.id)
        expect(seen).toContain(real!.id)
        expect(seen).not.toContain(refused!.id)
        expect(seen).not.toContain(archive!.id)
        expect(countable.total).toBe(countable.items.length)

        const everything = await database.getUnfinishedFitnessFiles({
          actorId
        })
        expect(everything.items.map((item) => item.id)).toEqual(
          expect.arrayContaining([real!.id, refused!.id, archive!.id])
        )
      })

      it('returns nothing without an owner', async () => {
        const unscoped = await database.getUnfinishedFitnessFiles({
          accountId: ''
        })
        expect(unscoped).toEqual({ items: [], total: 0 })
      })
    })

    describe('deleteFitnessFile', () => {
      it('soft deletes a file and updates usage counters', async () => {
        const actor = await database.getActorFromId({ id: actors.extra.id })
        expect(actor?.account?.id).toBeDefined()

        const accountId = actor!.account!.id
        const beforeUsage = await database.getFitnessStorageUsageForAccount({
          accountId
        })

        const created = await database.createFitnessFile({
          actorId: actors.extra.id,
          path: 'fitness/delete-me.tcx',
          fileName: 'delete-me.tcx',
          fileType: 'tcx',
          mimeType: 'application/vnd.garmin.tcx+xml',
          bytes: 8192
        })
        expect(created).toBeDefined()

        const afterCreateUsage =
          await database.getFitnessStorageUsageForAccount({ accountId })
        expect(afterCreateUsage).toBe(beforeUsage + 8192)

        const deleted = await database.deleteFitnessFile({ id: created!.id })
        expect(deleted).toBe(true)

        const afterDeleteUsage =
          await database.getFitnessStorageUsageForAccount({ accountId })
        expect(afterDeleteUsage).toBe(beforeUsage)

        const deletedFile = await database.getFitnessFile({ id: created!.id })
        expect(deletedFile).toBeNull()

        const actorFiles = await database.getFitnessFilesByActor({
          actorId: actors.extra.id,
          limit: 100
        })
        expect(actorFiles.find((item) => item.id === created!.id)).toBeFalsy()
      })
    })

    describe('getRetriableFitnessImportBatchIds', () => {
      it('returns failed, failed-processing and stuck batch ids', async () => {
        const actorId = actors.empty.id
        const past = new Date(Date.now() - 60 * 60 * 1000)
        const future = new Date(Date.now() + 60 * 60 * 1000)

        // No fitness files yet.
        expect(
          await database.getRetriableFitnessImportBatchIds({
            actorId,
            stuckBefore: past
          })
        ).toHaveLength(0)

        // A file with no import batch is never batch-retriable.
        const orphan = await database.createFitnessFile({
          actorId,
          path: 'fitness/empty-orphan.fit',
          fileName: 'orphan.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 1024
        })
        await database.updateFitnessFileProcessingStatus(orphan!.id, 'failed')
        expect(
          await database.getRetriableFitnessImportBatchIds({
            actorId,
            stuckBefore: past
          })
        ).toHaveLength(0)

        // A completed batch import is not retriable.
        const completed = await database.createFitnessFile({
          actorId,
          path: 'fitness/empty-completed.fit',
          fileName: 'completed.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 1024,
          importBatchId: 'strava-activity:empty-ok'
        })
        await database.updateFitnessFileImportStatus(completed!.id, 'completed')
        await database.updateFitnessFileProcessingStatus(
          completed!.id,
          'completed'
        )
        expect(
          await database.getRetriableFitnessImportBatchIds({
            actorId,
            stuckBefore: past
          })
        ).toHaveLength(0)

        // A recording refused as one its post already has is never retried.
        const duplicate = await database.createFitnessFile({
          actorId,
          path: 'fitness/empty-duplicate.fit',
          fileName: 'duplicate.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 1024,
          importBatchId: 'empty-duplicate'
        })
        await database.updateFitnessFileImportStatus(
          duplicate!.id,
          'failed',
          DUPLICATE_RECORDING_IMPORT_ERROR
        )
        expect(
          await database.getRetriableFitnessImportBatchIds({
            actorId,
            stuckBefore: past
          })
        ).toHaveLength(0)

        // A fresh `processing` batch is not stuck for a past threshold...
        const processing = await database.createFitnessFile({
          actorId,
          path: 'fitness/empty-processing.fit',
          fileName: 'processing.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 1024,
          importBatchId: 'strava-activity:empty-proc'
        })
        await database.updateFitnessFileProcessingStatus(
          processing!.id,
          'processing'
        )
        expect(
          await database.getRetriableFitnessImportBatchIds({
            actorId,
            stuckBefore: past
          })
        ).toHaveLength(0)
        // ...but counts as stuck for a future threshold.
        expect(
          await database.getRetriableFitnessImportBatchIds({
            actorId,
            stuckBefore: future
          })
        ).toEqual(['strava-activity:empty-proc'])

        // A failed batch import is retriable regardless of the threshold.
        const failed = await database.createFitnessFile({
          actorId,
          path: 'fitness/empty-failed.fit',
          fileName: 'failed.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 1024,
          importBatchId: 'strava-activity:empty-failed'
        })
        await database.updateFitnessFileImportStatus(
          failed!.id,
          'failed',
          'boom'
        )
        const retriable = await database.getRetriableFitnessImportBatchIds({
          actorId,
          stuckBefore: past
        })
        expect(retriable).toContain('strava-activity:empty-failed')
        // The fresh `processing` batch is still not stuck for a past threshold.
        expect(retriable).not.toContain('strava-activity:empty-proc')

        // A SIGABRT-orphaned import stranded 'pending'/'pending' with no status:
        // the importer died before it could mark 'failed'. It is retriable once
        // older than the threshold (mirrors the stuck-processing case).
        await database.createFitnessFile({
          actorId,
          path: 'fitness/empty-pending-orphan.fit',
          fileName: 'pending-orphan.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 1024,
          importBatchId: 'strava-activity:empty-pending-orphan'
        })
        // Freshly created => still in-flight for a past threshold...
        expect(
          await database.getRetriableFitnessImportBatchIds({
            actorId,
            stuckBefore: past
          })
        ).not.toContain('strava-activity:empty-pending-orphan')
        // ...but retriable once older than the threshold.
        expect(
          await database.getRetriableFitnessImportBatchIds({
            actorId,
            stuckBefore: future
          })
        ).toContain('strava-activity:empty-pending-orphan')
      })
    })

    describe('getFitnessFilesByActor keyset pagination', () => {
      // Ascending, cursor-paged reads are what a whole-history scan uses; an
      // offset cannot survive one, which is the point of these tests.
      //
      // None of them assume the sort order matches the order the fixtures were
      // created in. The sort is (createdAt, id), and two files written in the
      // same millisecond — ordinary on a fast machine, and what CI hit — are
      // separated by their random uuid instead. So each test reads the
      // canonical order first and asserts against that; what is under test is
      // that paging reproduces the order, not what the order happens to be.
      const actorId = 'https://llun.test/users/keyset-scan'

      const readAllAscending = () =>
        database.getFitnessFilesByActor({
          actorId,
          orderDirection: 'asc',
          limit: 100
        })

      beforeAll(async () => {
        await database.createActor({
          actorId,
          username: 'keyset-scan',
          domain: 'llun.test',
          inboxUrl: `${actorId}/inbox`,
          followersUrl: `${actorId}/followers`,
          sharedInboxUrl: 'https://llun.test/inbox',
          publicKey: 'public-key-keyset-scan',
          privateKey: 'private-key-keyset-scan',
          createdAt: Date.now()
        })

        for (const index of [1, 2, 3, 4]) {
          await database.createFitnessFile({
            actorId,
            path: `fitness/keyset-${index}.fit`,
            fileName: `keyset-${index}.fit`,
            fileType: 'fit',
            mimeType: 'application/vnd.ant.fit',
            bytes: 1024
          })
        }
      })

      it('walks the whole history in ascending order without repeating a row', async () => {
        const expected = (await readAllAscending()).map((row) => row.id)
        const seen: string[] = []
        let cursor: { createdAt: number; id: string } | undefined

        // Two at a time, exactly how a checkpointing job pages.
        for (let page = 0; page < 4; page += 1) {
          const rows = await database.getFitnessFilesByActor({
            actorId,
            limit: 2,
            orderDirection: 'asc',
            afterCursor: cursor
          })
          if (rows.length === 0) break
          seen.push(...rows.map((row) => row.id))
          const last = rows[rows.length - 1]
          cursor = { createdAt: last.createdAt, id: last.id }
        }

        expect(seen).toEqual(expected)
      })

      it('does not skip a row when one behind the cursor is deleted mid-scan', async () => {
        // The failure an offset cannot avoid, and the reason this cursor
        // exists. A scan reads its first page, then a row it has already
        // passed is deleted; every row behind it shifts down one. Resuming at
        // `offset: 2` would hand back the FOURTH activity and silently drop the
        // third from the heatmap.
        const ordered = await readAllAscending()
        const firstPage = await database.getFitnessFilesByActor({
          actorId,
          limit: 2,
          orderDirection: 'asc'
        })
        const cursorRow = firstPage[firstPage.length - 1]

        await database.deleteFitnessFile({ id: firstPage[0].id })

        const withCursor = await database.getFitnessFilesByActor({
          actorId,
          limit: 2,
          orderDirection: 'asc',
          afterCursor: { createdAt: cursorRow.createdAt, id: cursorRow.id }
        })
        const withOffset = await database.getFitnessFilesByActor({
          actorId,
          limit: 2,
          offset: 2,
          orderDirection: 'asc'
        })

        expect(withCursor.map((row) => row.id)).toEqual([
          ordered[2].id,
          ordered[3].id
        ])
        // Pinned as the contrast, not as desired behaviour: the same resume
        // expressed as an offset loses the third activity.
        expect(withOffset.map((row) => row.id)).not.toContain(ordered[2].id)
      })

      it('pages through rows sharing a createdAt without skipping or repeating one', async () => {
        // An import writes a batch in one go, so a group of activities sharing
        // a createdAt to the millisecond is ordinary rather than exotic. The
        // clock is frozen to force that collision: left to real time these
        // inserts land a few milliseconds apart and the tiebreak never gets
        // exercised. Without it, a page boundary inside the group would skip a
        // row or serve it twice.
        const collisionActorId = 'https://llun.test/users/keyset-collision'
        await database.createActor({
          actorId: collisionActorId,
          username: 'keyset-collision',
          domain: 'llun.test',
          inboxUrl: `${collisionActorId}/inbox`,
          followersUrl: `${collisionActorId}/followers`,
          sharedInboxUrl: 'https://llun.test/inbox',
          publicKey: 'public-key-keyset-collision',
          privateKey: 'private-key-keyset-collision',
          createdAt: Date.now()
        })

        vi.useFakeTimers()
        vi.setSystemTime(new Date('2031-05-05T00:00:00.000Z'))
        try {
          for (const index of [1, 2, 3]) {
            await database.createFitnessFile({
              actorId: collisionActorId,
              path: `fitness/keyset-collision-${index}.fit`,
              fileName: `keyset-collision-${index}.fit`,
              fileType: 'fit',
              mimeType: 'application/vnd.ant.fit',
              bytes: 1024
            })
          }
        } finally {
          vi.useRealTimers()
        }

        const all = await database.getFitnessFilesByActor({
          actorId: collisionActorId,
          orderDirection: 'asc',
          limit: 100
        })
        expect(all).toHaveLength(3)
        // The collision the rest of this test depends on.
        expect(new Set(all.map((row) => row.createdAt)).size).toBe(1)
        expect(all.map((row) => row.id)).toEqual(
          [...all.map((r) => r.id)].sort()
        )

        // One row at a time, so every page boundary falls inside the group.
        const seen: string[] = []
        let cursor: { createdAt: number; id: string } | undefined
        for (let page = 0; page < 4; page += 1) {
          const rows = await database.getFitnessFilesByActor({
            actorId: collisionActorId,
            limit: 1,
            orderDirection: 'asc',
            afterCursor: cursor
          })
          if (rows.length === 0) break
          seen.push(rows[0].id)
          cursor = { createdAt: rows[0].createdAt, id: rows[0].id }
        }

        expect(seen).toEqual(all.map((row) => row.id))
      })

      it('ignores a cursor on a descending read', async () => {
        const rows = await database.getFitnessFilesByActor({
          actorId,
          orderDirection: 'desc',
          limit: 100
        })
        const withCursor = await database.getFitnessFilesByActor({
          actorId,
          orderDirection: 'desc',
          limit: 100,
          afterCursor: { createdAt: rows[0].createdAt, id: rows[0].id }
        })
        expect(withCursor.map((row) => row.id)).toEqual(
          rows.map((row) => row.id)
        )
      })
    })
  })
})
