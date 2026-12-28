import sharp from 'sharp'

import { getConfig } from '@/lib/config'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { importFitnessFilesJob } from '@/lib/jobs/importFitnessFilesJob'
import {
  IMPORT_FITNESS_FILES_JOB_NAME,
  PROCESS_FITNESS_FILE_JOB_NAME,
  SEND_NOTE_JOB_NAME,
  SEND_UPDATE_NOTE_JOB_NAME
} from '@/lib/jobs/names'
import { processFitnessFileJob } from '@/lib/jobs/processFitnessFileJob'
import { generateRouteAltText } from '@/lib/services/altText/openai'
import { addElevationBand } from '@/lib/services/fitness-files/elevationBand'
import { ROUTE_MAP_ATTACHMENT_NAME } from '@/lib/services/fitness-files/mapAttachments'
import { isRetriableFitnessFile } from '@/lib/services/fitness-files/retryImports'
import { getQueue } from '@/lib/services/queue'
import { seedDatabase } from '@/lib/stub/database'
import { seedActor1 } from '@/lib/stub/seed/actor1'
import { Actor } from '@/lib/types/domain/actor'
import { StatusType } from '@/lib/types/domain/status'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'

import {
  createProcessFileHelpers,
  defaultActivityData,
  mockDeleteMediaFile,
  mockGenerateMapImage,
  mockGetFitnessFileBuffer,
  mockParseFitnessFile,
  mockSaveMedia,
  resetProcessMocks
} from './processFitnessFileJob.testUtils'

vi.mock('@/lib/services/queue', async () => ({
  getQueue: vi.fn().mockReturnValue({
    publish: vi.fn().mockResolvedValue(undefined)
  })
}))

vi.mock('@/lib/services/fitness-files', async () => {
  const actual = await vi.importActual('@/lib/services/fitness-files')
  return {
    ...actual,
    getFitnessFileBuffer: vi.fn()
  }
})

vi.mock('@/lib/services/fitness-files/parseFitnessFile', async () => ({
  parseFitnessFile: vi.fn(),
  isParseableFitnessFileType: vi.fn().mockReturnValue(true)
}))

vi.mock('@/lib/services/fitness-files/elevationBand', async (original) => {
  const actual =
    await original<
      typeof import('@/lib/services/fitness-files/elevationBand')
    >()
  return { ...actual, addElevationBand: vi.fn(actual.addElevationBand) }
})

vi.mock('@/lib/services/fitness-files/generateMapImage', async () => ({
  generateMapImage: vi.fn()
}))

vi.mock('@/lib/services/medias', async () => ({
  saveMedia: vi.fn(),
  deleteMediaFile: vi.fn()
}))

const mockSendNotificationAlerts = vi.fn()
vi.mock('@/lib/services/notifications/sendNotificationAlerts', () => ({
  sendNotificationAlerts: (...args: unknown[]) =>
    mockSendNotificationAlerts(...args)
}))

vi.mock('@/lib/services/altText/openai', () => ({
  generateRouteAltText: vi.fn()
}))

describe('processFitnessFileJob', () => {
  const { database, prepare } = createTestDatabase()
  let actor: Actor

  const { createStatusWithFitnessFile, setPrivacyZone } =
    createProcessFileHelpers(database, () => actor)

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    actor = (await database.getActorFromUsername({
      username: seedActor1.username,
      domain: seedActor1.domain
    })) as Actor
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(() => {
    resetProcessMocks()
  })

  describe('route map failures', () => {
    // A route entirely clear of any privacy radius. Later tests in this file
    // leave general fitness settings on the shared actor that hide 50m around
    // the default route's first point, which would trim it to a single visible
    // point and skip map generation altogether — every assertion here would
    // then pass vacuously, whatever the source did. Not order-dependent.
    const visibleRouteCoordinates = [
      { lat: 51.5007, lng: -0.1246 },
      { lat: 51.5033, lng: -0.1195 }
    ]

    beforeEach(() => {
      mockParseFitnessFile.mockResolvedValue({
        ...defaultActivityData,
        coordinates: visibleRouteCoordinates,
        trackPoints: visibleRouteCoordinates
      })
    })

    // Real media rows with distinct paths, as production produces: `saveMedia`
    // is mocked, so its stub id resolves to nothing and the cleanup's media
    // lookup would find nothing to delete.
    const storeMapMedia = async (path: string) => {
      const media = await database.createMedia({
        actorId: actor.id,
        original: {
          path,
          bytes: 1_400,
          mimeType: 'image/webp',
          metaData: { width: 800, height: 600 }
        }
      })
      return {
        id: String(media!.id),
        type: 'image' as const,
        mime_type: 'image/webp',
        url: `https://llun.test/api/v1/files/${path}`,
        preview_url: null,
        text_url: null,
        remote_url: null,
        meta: {
          original: {
            width: 800,
            height: 600,
            size: '800x600',
            aspect: 1.3333333333
          }
        },
        description: 'Route map',
        blurhash: null
      }
    }

    // The route map is one of this instance's biggest media producers, and the
    // attachment row is what every reader serves — so the placeholder and
    // focal point `saveMedia` just computed have to land on it, not only on
    // the media row one join away.
    it('copies the stored map media snapshot onto the attachment', async () => {
      const { statusId, fitnessFileId } = await createStatusWithFitnessFile({
        text: ''
      })
      const storedMap = await storeMapMedia('medias/route-map-snapshot.webp')
      mockGenerateMapImage.mockResolvedValue(Buffer.from('png-map-image'))
      mockSaveMedia.mockResolvedValue({
        ...storedMap,
        blurhash: 'LEHV6nWB2yk8pyo0adR*',
        preview_url: 'https://llun.test/api/v1/files/medias/map-thumbnail.webp',
        meta: {
          ...storedMap.meta,
          small: { width: 200, height: 150, size: '200x150', aspect: 1.33 },
          focus: { x: 0.25, y: -0.5 }
        }
      })

      await processFitnessFileJob(database, {
        id: 'job-map-attachment-snapshot',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: { actorId: actor.id, statusId, fitnessFileId }
      })

      const attachments = await database.getAttachments({ statusId })
      const mapAttachment = attachments.find(
        (attachment) => attachment.isRouteMap
      )
      expect(mapAttachment).toMatchObject({
        name: ROUTE_MAP_ATTACHMENT_NAME,
        blurhash: 'LEHV6nWB2yk8pyo0adR*',
        focus: { x: 0.25, y: -0.5 },
        thumbnailUrl: 'https://llun.test/api/v1/files/medias/map-thumbnail.webp'
      })
    })

    // A map failure is a degraded success, not a dead import: the activity
    // arrived, so the file stays `completed` — anything else hides a good
    // activity behind every `completed` gate — and the post keeps its summary
    // text, its stats and its federation. What must never happen is the failure
    // passing silently, so the reason lands in `mapError`.
    it.each([
      {
        description: 'records the reason when map rendering throws',
        arrange: () =>
          mockGenerateMapImage.mockRejectedValue(
            new Error('map rendering failed')
          ),
        expectedError: 'map rendering failed',
        expectMediaStored: false
      },
      {
        description: 'records the reason when the renderer produces no image',
        arrange: () => mockGenerateMapImage.mockResolvedValue(null),
        expectedError: 'Generated map image buffer is empty',
        expectMediaStored: false
      },
      {
        description: 'records the reason when storing the map image fails',
        arrange: () => mockSaveMedia.mockResolvedValue(null),
        expectedError: 'Failed to store generated route map image',
        expectMediaStored: true
      },
      {
        description: 'records the reason when attaching the map fails',
        arrange: () =>
          vi
            .spyOn(database, 'createAttachment')
            .mockRejectedValueOnce(new Error('attachment write failed')),
        expectedError: 'attachment write failed',
        expectMediaStored: true
      }
    ])(
      '$description',
      async ({ arrange, expectedError, expectMediaStored }) => {
        const { statusId, fitnessFileId } = await createStatusWithFitnessFile({
          text: ''
        })
        arrange()

        await processFitnessFileJob(database, {
          id: `job-map-failure-${expectedError}`,
          name: PROCESS_FITNESS_FILE_JOB_NAME,
          data: { actorId: actor.id, statusId, fitnessFileId }
        })

        const updatedFitnessFile = await database.getFitnessFile({
          id: fitnessFileId
        })
        expect(updatedFitnessFile).toMatchObject({
          // `completed`, NOT `failed`: that flag gates the detail dashboard,
          // the post's stat grid, the fitness overview, the profile's Fitness
          // tab and every stats/heatmap rollup, and this activity is fine.
          processingStatus: 'completed',
          mapError: expectedError,
          hasMapData: false,
          // The parsed activity survives the map failure.
          totalDistanceMeters: 5_200,
          activityType: 'running'
        })
        expect(updatedFitnessFile?.mapImagePath).toBeUndefined()
        // The reason is a map reason — the import itself did not fail.
        expect(updatedFitnessFile?.importError).toBeUndefined()
        // Nothing here is the whole-file failure the batch retry re-imports.
        expect(isRetriableFitnessFile(updatedFitnessFile!)).toBe(false)

        // Proves the map path actually ran rather than being skipped.
        expect(mockGenerateMapImage).toHaveBeenCalledTimes(1)
        expect(mockSaveMedia).toHaveBeenCalledTimes(expectMediaStored ? 1 : 0)

        const status = await database.getStatus({
          statusId,
          withReplies: false
        })
        if (status?.type !== StatusType.enum.Note)
          fail('Expected a note status')
        expect(status.text).toContain('Running')
        expect(status.attachments).toHaveLength(0)

        // Exactly one publish: the note still federates, and the import must
        // not queue heatmap regeneration on the failure path either.
        expect(getQueue().publish).toHaveBeenCalledTimes(1)
        expect(getQueue().publish).toHaveBeenCalledWith({
          id: getHashFromString(`${statusId}:send-note`),
          name: SEND_NOTE_JOB_NAME,
          data: {
            actorId: actor.id,
            statusId
          }
        })
      }
    )

    it('reports the failure with a real error object for error reporting', async () => {
      const { statusId, fitnessFileId } = await createStatusWithFitnessFile({
        text: ''
      })
      const loggerError = vi.spyOn(logger, 'error')
      // A thrown non-Error still has to arrive as an Error, or the logger's
      // formatter has no `err.stack` to emit as `stack_trace`.
      mockGenerateMapImage.mockRejectedValue('socket hang up')

      await processFitnessFileJob(database, {
        id: 'job-map-failure-logging',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: { actorId: actor.id, statusId, fitnessFileId }
      })

      expect(loggerError).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Failed to generate route map for fitness activity',
          fitnessFileId,
          error: 'socket hang up',
          err: expect.any(Error)
        })
      )
      expect(
        (await database.getFitnessFile({ id: fitnessFileId }))?.mapError
      ).toBe('socket hang up')
    })

    it('still tells the actor the activity arrived, without a map image', async () => {
      const { statusId, fitnessFileId } = await createStatusWithFitnessFile({
        text: 'Morning run'
      })

      mockGenerateMapImage.mockRejectedValue(new Error('map rendering failed'))

      await processFitnessFileJob(database, {
        id: 'job-map-failure-notify',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: {
          actorId: actor.id,
          statusId,
          fitnessFileId,
          notifyOnComplete: true
        }
      })

      // Guards against the map block being skipped, which would make every
      // assertion below vacuous.
      expect(
        (await database.getFitnessFile({ id: fitnessFileId }))?.mapError
      ).toBe('map rendering failed')

      // The activity DID arrive — only its map is missing — so the import
      // notification still fires, unlike a processing failure that leaves no
      // post worth announcing.
      expect(mockSendNotificationAlerts).toHaveBeenCalledTimes(1)
      const { html } =
        mockSendNotificationAlerts.mock.calls[0][0].events[0].emailContent
      expect(html).not.toContain('route-map')
    })

    it('clears the map failure when a retry succeeds', async () => {
      const { statusId, fitnessFileId } = await createStatusWithFitnessFile({
        text: 'Morning run'
      })

      mockGenerateMapImage.mockRejectedValue(new Error('tile server down'))
      await processFitnessFileJob(database, {
        id: 'job-map-failure-first',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: { actorId: actor.id, statusId, fitnessFileId }
      })
      expect(
        (await database.getFitnessFile({ id: fitnessFileId }))?.mapError
      ).toBe('tile server down')

      mockGenerateMapImage.mockResolvedValue(Buffer.from('png-map-image'))
      await processFitnessFileJob(database, {
        id: 'job-map-failure-retry',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: { actorId: actor.id, statusId, fitnessFileId }
      })

      const retriedFitnessFile = await database.getFitnessFile({
        id: fitnessFileId
      })
      expect(retriedFitnessFile).toMatchObject({
        processingStatus: 'completed',
        hasMapData: true,
        mapImagePath: 'medias/route-map.webp'
      })
      expect(retriedFitnessFile?.mapError).toBeUndefined()
    })

    it('keeps the map it already had when the reprocess fails to make a new one', async () => {
      const { statusId, fitnessFileId } = await createStatusWithFitnessFile({
        text: 'Morning run'
      })

      await processFitnessFileJob(database, {
        id: 'job-map-keep-first',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: { actorId: actor.id, statusId, fitnessFileId }
      })

      mockDeleteMediaFile.mockClear()
      mockGenerateMapImage.mockRejectedValue(new Error('tile server down'))
      await processFitnessFileJob(database, {
        id: 'job-map-keep-retry',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: { actorId: actor.id, statusId, fitnessFileId }
      })

      // Removing the old map before producing a replacement would turn a failed
      // retry into data loss — during an outage the owner would end up with no
      // map at all, having started with one.
      const refreshed = await database.getFitnessFile({ id: fitnessFileId })
      expect(refreshed).toMatchObject({
        processingStatus: 'completed',
        hasMapData: true,
        mapImagePath: 'medias/route-map.webp',
        mapError: 'tile server down'
      })
      expect(mockDeleteMediaFile).not.toHaveBeenCalled()

      const status = await database.getStatus({ statusId, withReplies: false })
      if (status?.type !== StatusType.enum.Note) fail('Expected a note status')
      expect(status.attachments).toHaveLength(1)
    })

    describe('a route map the photo editor re-rendered', () => {
      const rerenderMap = async ({
        mediaId,
        statusId,
        revert = false
      }: {
        mediaId: string
        statusId: string
        revert?: boolean
      }) => {
        const renderPath = `medias/edited-route-map-${mediaId}.webp`
        const edited = await database.applyMediaEdit({
          mediaId,
          accountId: actor.account!.id,
          baseVersion: 0,
          saveId: 'route-map-edit',
          recipe: '{"v":1}',
          render: {
            path: renderPath,
            bytes: 300,
            mimeType: 'image/webp',
            width: 800,
            height: 600,
            blurhash: null,
            focus: null
          }
        })
        expect(edited.status).toBe('ok')
        const attachments = await database.getAttachmentsWithMedia({ statusId })
        const attachment = attachments.find(
          (item) => String(item.mediaId) === mediaId
        )
        expect(attachment).toBeDefined()
        await database.deleteAttachmentsByIds({
          attachmentIds: [attachment!.id]
        })
        await database.createAttachment({
          actorId: actor.id,
          statusId,
          mediaType: 'image/webp',
          url: `https://llun.test/api/v1/files/${renderPath}`,
          width: 800,
          height: 600,
          name: 'Edited map',
          mediaId
        })
        if (revert) {
          const reverted = await database.revertMediaEdit({
            mediaId,
            accountId: actor.account!.id,
            baseVersion: 1,
            saveId: 'route-map-revert'
          })
          expect(reverted.status).toBe('ok')
        }
      }

      it.each([
        { state: 'untouched', edited: false, revert: false },
        { state: 'Update posts', edited: true, revert: false },
        { state: 'Gallery only revert', edited: true, revert: true }
      ])(
        'replaces the $state map on reprocess without adding an attachment',
        async ({ edited, revert }) => {
          const { statusId, fitnessFileId } = await createStatusWithFitnessFile(
            { text: 'Route map reprocess' }
          )
          const firstMap = await storeMapMedia(
            `medias/reprocess-${fitnessFileId}.webp`
          )
          const secondMap = await storeMapMedia(
            `medias/reprocess-${fitnessFileId}-new-route-map.webp`
          )
          mockSaveMedia
            .mockResolvedValueOnce(firstMap)
            .mockResolvedValueOnce(secondMap)
          await processFitnessFileJob(database, {
            id: 'job-edited-map-first',
            name: PROCESS_FITNESS_FILE_JOB_NAME,
            data: { actorId: actor.id, statusId, fitnessFileId }
          })
          if (edited)
            await rerenderMap({ mediaId: firstMap.id, statusId, revert })

          await processFitnessFileJob(database, {
            id: 'job-edited-map-reprocess',
            name: PROCESS_FITNESS_FILE_JOB_NAME,
            data: { actorId: actor.id, statusId, fitnessFileId }
          })

          const status = await database.getStatus({
            statusId,
            withReplies: false
          })
          if (status?.type !== StatusType.enum.Note)
            throw new Error('Expected a note status')
          expect(status.attachments).toHaveLength(1)
          expect(status.attachments[0].url).toBe(secondMap.url)
          expect(
            await database.getMediaByIdForAccount({
              mediaId: firstMap.id,
              accountId: actor.account!.id
            })
          ).toBeNull()
        }
      )

      it('reprocesses only the edited map on a merged two-file status', async () => {
        const { statusId, fitnessFileId } = await createStatusWithFitnessFile({
          text: 'Merged route map reprocess'
        })
        const firstMap = await storeMapMedia(
          `medias/merged-${fitnessFileId}.webp`
        )
        const secondMap = await storeMapMedia(
          `medias/merged-${fitnessFileId}-new-route-map.webp`
        )
        mockSaveMedia
          .mockResolvedValueOnce(firstMap)
          .mockResolvedValueOnce(secondMap)
        await processFitnessFileJob(database, {
          id: 'job-edited-merged-first',
          name: PROCESS_FITNESS_FILE_JOB_NAME,
          data: { actorId: actor.id, statusId, fitnessFileId }
        })
        const otherMap = await storeMapMedia(
          `medias/merged-${fitnessFileId}-other.webp`
        )
        await database.createAttachment({
          actorId: actor.id,
          statusId,
          mediaType: 'image/webp',
          url: otherMap.url,
          width: 800,
          height: 600,
          name: ROUTE_MAP_ATTACHMENT_NAME,
          mediaId: otherMap.id
        })
        const otherFile = await database.createFitnessFile({
          actorId: actor.id,
          statusId,
          path: `fitness/merged-${fitnessFileId}-other.fit`,
          fileName: 'other-device.fit',
          fileType: 'fit',
          mimeType: 'application/vnd.ant.fit',
          bytes: 4_096
        })
        await database.updateFitnessFileActivityData(otherFile!.id, {
          hasMapData: true,
          mapImagePath: `medias/merged-${fitnessFileId}-other.webp`
        })
        await rerenderMap({ mediaId: firstMap.id, statusId })

        await processFitnessFileJob(database, {
          id: 'job-edited-merged-reprocess',
          name: PROCESS_FITNESS_FILE_JOB_NAME,
          data: { actorId: actor.id, statusId, fitnessFileId }
        })

        const status = await database.getStatus({
          statusId,
          withReplies: false
        })
        if (status?.type !== StatusType.enum.Note)
          throw new Error('Expected a note status')
        expect(status.attachments).toHaveLength(2)
        expect(status.attachments.map((attachment) => attachment.url)).toEqual(
          expect.arrayContaining([secondMap.url, otherMap.url])
        )
        expect(
          await database.getMediaByIdForAccount({
            mediaId: firstMap.id,
            accountId: actor.account!.id
          })
        ).toBeNull()
        expect(
          await database.getMediaByIdForAccount({
            mediaId: otherMap.id,
            accountId: actor.account!.id
          })
        ).toMatchObject({
          original: { path: `medias/merged-${fitnessFileId}-other.webp` }
        })
      })
    })

    it('replaces the previous map instead of attaching a second one', async () => {
      const { statusId, fitnessFileId } = await createStatusWithFitnessFile({
        text: 'Morning run'
      })

      const firstMap = await storeMapMedia('medias/route-map-first.webp')
      const secondMap = await storeMapMedia('medias/route-map-second.webp')
      mockSaveMedia
        .mockResolvedValueOnce(firstMap)
        .mockResolvedValueOnce(secondMap)

      await processFitnessFileJob(database, {
        id: 'job-map-replace-first',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: { actorId: actor.id, statusId, fitnessFileId }
      })

      mockDeleteMediaFile.mockClear()
      await processFitnessFileJob(database, {
        id: 'job-map-replace-second',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: { actorId: actor.id, statusId, fitnessFileId }
      })

      // Without cleanup the reprocess appends a second attachment and the post
      // renders the same route twice — the stale one from an image no column
      // points at any more (and, after a privacy change, an unfiltered route).
      const status = await database.getStatus({ statusId, withReplies: false })
      if (status?.type !== StatusType.enum.Note) fail('Expected a note status')
      expect(status.attachments).toHaveLength(1)
      expect(status.attachments[0].url).toContain('route-map-second.webp')

      // The bytes and the media row go too, or every reprocess leaks a file
      // that no cleanup pass can attribute to anything.
      expect(mockDeleteMediaFile).toHaveBeenCalledWith(
        database,
        'medias/route-map-first.webp'
      )
      expect(
        await database.getMediaByIdForAccount({
          mediaId: firstMap.id,
          accountId: actor.account!.id
        })
      ).toBeNull()
    })

    describe('telling other servers about a changed map', () => {
      const run = (
        id: string,
        ids: { statusId: string; fitnessFileId: string },
        data: Record<string, unknown> = {}
      ) =>
        processFitnessFileJob(database, {
          id,
          name: PROCESS_FITNESS_FILE_JOB_NAME,
          data: { actorId: actor.id, ...ids, ...data }
        })
      // What the retry and the make-primary endpoints queue.
      const reprocess = { publishSendNote: false, retryingMapFailure: true }
      const getUpdates = (statusId: string) =>
        vi
          .mocked(getQueue().publish)
          .mock.calls.map(([job]) => job)
          .filter(
            (job) =>
              job.name === SEND_UPDATE_NOTE_JOB_NAME &&
              (job.data as { statusId: string }).statusId === statusId
          )

      const expectOneEditWithoutMedia = async (statusId: string) =>
        expect(await database.getStatusEditHistory({ statusId })).toEqual([
          expect.objectContaining({ text: 'Morning run', attachments: [] })
        ])

      it('records an edit without the maps and queues the Update when a reprocess replaces it', async () => {
        const ids = await createStatusWithFitnessFile({ text: 'Morning run' })
        mockSaveMedia
          .mockResolvedValueOnce(await storeMapMedia('medias/sent-1.webp'))
          .mockResolvedValueOnce(await storeMapMedia('medias/sent-2.webp'))
        await run('job-map-update-first', ids)
        expect(getUpdates(ids.statusId)).toEqual([])

        await run('job-map-update-second', ids, reprocess)

        expect(getUpdates(ids.statusId)).toHaveLength(1)
        await expectOneEditWithoutMedia(ids.statusId)
      })

      it('queues the Update when a hidden route takes the map away', async () => {
        const ids = await createStatusWithFitnessFile({ text: 'Morning run' })
        mockSaveMedia.mockResolvedValueOnce(
          await storeMapMedia('medias/hidden-1.webp')
        )
        await run('job-map-hidden-first', ids)

        mockParseFitnessFile.mockResolvedValue({
          ...defaultActivityData,
          coordinates: [],
          trackPoints: []
        })
        await run('job-map-hidden-second', ids, reprocess)

        expect(getUpdates(ids.statusId)).toHaveLength(1)
        await expectOneEditWithoutMedia(ids.statusId)

        // Nothing is left to take away.
        await run('job-map-hidden-third', ids, reprocess)
        expect(getUpdates(ids.statusId)).toHaveLength(1)
      })

      it.each([
        { kind: 'replaces the map', name: 'shown', hidden: false },
        {
          kind: 'removes the map of a route hidden since',
          name: 'gone',
          hidden: true
        }
      ])('$kind when the file is imported again', async ({ name, hidden }) => {
        const ids = await createStatusWithFitnessFile({ text: 'Morning run' })
        mockSaveMedia
          .mockResolvedValueOnce(await storeMapMedia(`medias/${name}-1.webp`))
          .mockResolvedValueOnce(await storeMapMedia(`medias/${name}-2.webp`))
        await run(`job-map-reimport-${name}`, ids)

        // The queue drops a job whose id it has seen, so the redraw counts only
        // when each import gives it an id of its own.
        const importFile = async (id: string) => {
          await importFitnessFilesJob(database, {
            id,
            name: IMPORT_FITNESS_FILES_JOB_NAME,
            data: {
              actorId: actor.id,
              batchId: `reimport-${name}`,
              fitnessFileIds: [ids.fitnessFileId]
            }
          })
          return vi
            .mocked(getQueue().publish)
            .mock.calls.map(([job]) => job)
            .findLast((job) => job.name === PROCESS_FITNESS_FILE_JOB_NAME)!
        }
        const first = await importFile(`import-${name}-1`)
        expect((await importFile(`import-${name}-1`)).id).toBe(first.id)

        if (hidden) {
          mockParseFitnessFile.mockResolvedValue({
            ...defaultActivityData,
            coordinates: [],
            trackPoints: []
          })
        }
        const again = await importFile(`import-${name}-2`)
        expect(again.id).not.toBe(first.id)
        await processFitnessFileJob(database, again)

        const status = await database.getStatus({ statusId: ids.statusId })
        if (status?.type !== StatusType.enum.Note) fail('Expected a note')
        expect(status.attachments.map(({ url }) => url)).toEqual(
          hidden ? [] : [expect.stringContaining(`${name}-2.webp`)]
        )
        expect(getUpdates(ids.statusId)).toHaveLength(1)
        await expectOneEditWithoutMedia(ids.statusId)
      })

      it('queues the Update when a retry adds the map a live post was missing', async () => {
        const ids = await createStatusWithFitnessFile({ text: 'Morning run' })
        mockGenerateMapImage.mockRejectedValueOnce(new Error('tiles down'))
        await run('job-map-added-first', ids)

        await run('job-map-added-second', ids, reprocess)

        expect(getUpdates(ids.statusId)).toHaveLength(1)
        await expectOneEditWithoutMedia(ids.statusId)
      })

      it('queues none when the new map fails', async () => {
        const ids = await createStatusWithFitnessFile({ text: 'Morning run' })
        mockSaveMedia.mockResolvedValueOnce(
          await storeMapMedia('medias/kept-1.webp')
        )
        await run('job-map-none-first', ids)

        mockGenerateMapImage.mockRejectedValueOnce(new Error('tiles down'))
        await run('job-map-none-second', ids, reprocess)

        expect(getUpdates(ids.statusId)).toEqual([])
        expect(
          await database.getStatusEditHistory({ statusId: ids.statusId })
        ).toEqual([])
      })

      it('keeps the activity completed and offers the retry when the Update cannot be queued', async () => {
        const ids = await createStatusWithFitnessFile({ text: 'Morning run' })
        await run('job-map-queue-first', ids)
        vi.mocked(getQueue().publish).mockRejectedValueOnce(
          new Error('queue down')
        )

        mockParseFitnessFile.mockResolvedValue({
          ...defaultActivityData,
          coordinates: [],
          trackPoints: []
        })
        await run('job-map-queue-second', ids, reprocess)

        expect(
          await database.getFitnessFile({ id: ids.fitnessFileId })
        ).toMatchObject({
          processingStatus: 'completed'
        })
        // What the owner is told on the post.
        expect(
          await database.getStatus({ statusId: ids.statusId })
        ).toHaveProperty('fitness.mapFailure', 'not-sent')

        vi.mocked(getQueue().publish).mockClear()
        await run('job-map-queue-third', ids, reprocess)
        expect(getUpdates(ids.statusId)).toHaveLength(1)
        expect(
          (await database.getFitnessFile({ id: ids.fitnessFileId }))?.mapError
        ).toBeUndefined()
      })

      it('offers no retry while a run that goes well is still going', async () => {
        const ids = await createStatusWithFitnessFile({ text: 'Morning run' })
        await run('job-map-gap-first', ids)
        await database.updateFitnessFileProcessingStatus(
          ids.fitnessFileId,
          'processing'
        )
        let during: unknown
        vi.mocked(getQueue().publish).mockImplementationOnce(async () => {
          during = await database.getStatus({ statusId: ids.statusId })
        })
        await run('job-map-gap-second', ids, reprocess)

        expect(during).toHaveProperty('fitness.processingStatus', 'processing')
        expect(during).not.toHaveProperty('fitness.mapFailure')
      })

      it('queues none for a post never sent, and owes none once it is', async () => {
        const ids = await createStatusWithFitnessFile({
          text: 'Morning run',
          createdUnsent: true
        })
        let owedFirst: unknown
        const createAttachment = database.createAttachment.bind(database)
        vi.spyOn(database, 'createAttachment').mockImplementationOnce(
          async (params) => {
            owedFirst = await database.getStatus({ statusId: ids.statusId })
            return createAttachment(params)
          }
        )
        await run('job-map-unsent', ids, { publishSendNote: false })
        await run('job-map-unsent-again', ids, reprocess)

        const status = await database.getStatus({ statusId: ids.statusId })
        expect(status).toHaveProperty('attachments.0.isRouteMap', true)
        // A run that dies while it attaches the map still owes the Update.
        expect(owedFirst).toHaveProperty('routeMapUpdateOwed', true)
        expect(getUpdates(ids.statusId)).toEqual([])

        await database.clearStatusCreatedUnsent({ statusId: ids.statusId })
        mockGenerateMapImage.mockRejectedValueOnce(new Error('tiles down'))
        await run('job-map-unsent-failed', ids, reprocess)
        expect(getUpdates(ids.statusId)).toEqual([])
      })

      it('queues one for every change under a job id used again', async () => {
        const ids = await createStatusWithFitnessFile({ text: 'Morning run' })
        await run('job-map-same-first', ids)
        await run('job-map-same', ids, reprocess)
        await run('job-map-same', ids, reprocess)

        const updates = getUpdates(ids.statusId)
        expect(updates).toHaveLength(2)
        expect(updates[0].id).not.toBe(updates[1].id)
      })

      it('sends none while the old map cannot be removed, then one', async () => {
        const ids = await createStatusWithFitnessFile({ text: 'Morning run' })
        mockSaveMedia.mockResolvedValueOnce(
          await storeMapMedia('medias/kept-2.webp')
        )
        await run('job-map-kept-first', ids)
        mockParseFitnessFile.mockResolvedValue({
          ...defaultActivityData,
          coordinates: [],
          trackPoints: []
        })
        // A killed worker leaves the same: the post owes the Update already.
        let owed: unknown
        vi.spyOn(database, 'deleteAttachmentsByIds').mockImplementationOnce(
          async () => {
            owed = await database.getStatus({ statusId: ids.statusId })
            throw new Error('database gone')
          }
        )
        await run('job-map-kept-second', ids, reprocess)
        expect(owed).toHaveProperty('routeMapUpdateOwed', true)
        expect(getUpdates(ids.statusId)).toEqual([])

        await run('job-map-kept-third', ids, reprocess)
        expect(getUpdates(ids.statusId)).toHaveLength(1)
        await expectOneEditWithoutMedia(ids.statusId)
        expect(
          await database.getStatus({ statusId: ids.statusId })
        ).not.toHaveProperty('routeMapUpdateOwed')
      })

      it.each([
        { kind: 'map retry', retryingMapFailure: true },
        { kind: 'full reprocess', retryingMapFailure: false }
      ])(
        'still owes the Update when a $kind stops after removing the map',
        async ({ retryingMapFailure }) => {
          const ids = await createStatusWithFitnessFile({ text: 'Morning run' })
          await run(`job-map-stop-first-${retryingMapFailure}`, ids)
          const before = await database.getStatus({ statusId: ids.statusId })
          mockParseFitnessFile.mockResolvedValue({
            ...defaultActivityData,
            coordinates: [],
            trackPoints: []
          })
          const setData = database.updateFitnessFileActivityData.bind(database)
          let stop = true
          const spy = vi
            .spyOn(database, 'updateFitnessFileActivityData')
            .mockImplementation(async (id, data) => {
              if (stop && data.hasMapData === false) {
                stop = false
                throw new Error('database gone')
              }
              return setData(id, data)
            })
          await run(`job-map-stop-second-${retryingMapFailure}`, ids, {
            ...reprocess,
            retryingMapFailure
          })
          spy.mockRestore()

          expect(getUpdates(ids.statusId)).toEqual([])
          expect(
            await database.getStatus({ statusId: ids.statusId })
          ).toHaveProperty('routeMapUpdateOwed', true)

          await run(`job-map-stop-third-${retryingMapFailure}`, ids, reprocess)

          expect(getUpdates(ids.statusId)).toHaveLength(1)
          const after = await database.getStatus({ statusId: ids.statusId })
          expect(after?.updatedAt).toBeGreaterThan(before?.updatedAt ?? 0)
          await expectOneEditWithoutMedia(ids.statusId)
        }
      )
    })

    it('keeps a live activity completed when a map retry fails again', async () => {
      const { statusId, fitnessFileId } = await createStatusWithFitnessFile({
        text: 'Morning run'
      })

      await processFitnessFileJob(database, {
        id: 'job-retry-preserve-first',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: { actorId: actor.id, statusId, fitnessFileId }
      })

      // The retry endpoint's shape: the activity is live, only its map failed,
      // and this run dies before it ever reaches the map — a storage blip.
      mockGetFitnessFileBuffer.mockRejectedValue(new Error('storage timeout'))
      await processFitnessFileJob(database, {
        id: 'job-retry-preserve-second',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: {
          actorId: actor.id,
          statusId,
          fitnessFileId,
          publishSendNote: false,
          retryingMapFailure: true
        }
      })

      // `failed` would hide a fully imported, federated activity behind every
      // surface gated on `completed` — over a transient storage error.
      const refreshed = await database.getFitnessFile({ id: fitnessFileId })
      expect(refreshed).toMatchObject({
        processingStatus: 'completed',
        mapError: 'storage timeout'
      })
      expect(refreshed?.importError).toBeUndefined()
    })

    it('keeps the map pointer when a privacy-hidden route cannot be removed', async () => {
      const { statusId, fitnessFileId } = await createStatusWithFitnessFile({
        text: 'Morning run'
      })
      mockSaveMedia.mockResolvedValueOnce(
        await storeMapMedia('medias/privacy-1.webp')
      )

      await processFitnessFileJob(database, {
        id: 'job-privacy-pointer-first',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: { actorId: actor.id, statusId, fitnessFileId }
      })

      // The whole route is now hidden, so the existing map has to go — and it
      // is the one showing the route the owner just hid.
      mockParseFitnessFile.mockResolvedValue({
        ...defaultActivityData,
        coordinates: [],
        trackPoints: []
      })
      vi.spyOn(database, 'deleteAttachmentsByIds').mockRejectedValueOnce(
        new Error('attachment delete failed')
      )
      await processFitnessFileJob(database, {
        id: 'job-privacy-pointer-second',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: { actorId: actor.id, statusId, fitnessFileId }
      })

      // Nulling the pointer while the attachment survives would leave that
      // route on a public post with nothing able to find it again — and unlike
      // a failed replacement, a retry here re-attempts exactly this removal, so
      // the owner is offered one.
      const refreshed = await database.getFitnessFile({ id: fitnessFileId })
      expect(refreshed).toMatchObject({
        processingStatus: 'completed',
        mapImagePath: 'medias/privacy-1.webp',
        mapError: 'Failed to remove the route map'
      })

      // And the next run does remove it.
      await processFitnessFileJob(database, {
        id: 'job-privacy-pointer-third',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: { actorId: actor.id, statusId, fitnessFileId }
      })
      const status = await database.getStatus({ statusId, withReplies: false })
      if (status?.type !== StatusType.enum.Note) fail('Expected a note status')
      expect(status.attachments).toHaveLength(0)
      expect(
        (await database.getFitnessFile({ id: fitnessFileId }))?.mapImagePath
      ).toBeUndefined()
    })

    it('keeps the activity intact when the previous map cannot be removed', async () => {
      const { statusId, fitnessFileId } = await createStatusWithFitnessFile({
        text: 'Morning run'
      })
      mockSaveMedia
        .mockResolvedValueOnce(await storeMapMedia('medias/cleanup-1.webp'))
        .mockResolvedValueOnce(await storeMapMedia('medias/cleanup-2.webp'))

      await processFitnessFileJob(database, {
        id: 'job-map-cleanup-first',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: { actorId: actor.id, statusId, fitnessFileId }
      })

      vi.spyOn(database, 'deleteAttachmentsByIds').mockRejectedValueOnce(
        new Error('attachment delete failed')
      )
      await processFitnessFileJob(database, {
        id: 'job-map-cleanup-second',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: { actorId: actor.id, statusId, fitnessFileId }
      })

      // The replacement is stored and attached by the time the cleanup runs, so
      // a failure there costs a stale attachment and nothing else: it must not
      // read as a map failure (the map exists) nor as an activity failure.
      const refreshed = await database.getFitnessFile({ id: fitnessFileId })
      expect(refreshed).toMatchObject({
        processingStatus: 'completed',
        hasMapData: true,
        mapImagePath: 'medias/cleanup-2.webp'
      })
      expect(refreshed?.mapError).toBeUndefined()
    })

    it('leaves another fitness file’s map on the same status alone', async () => {
      const { statusId, fitnessFileId } = await createStatusWithFitnessFile({
        text: 'Merged same-ride post'
      })

      // A merged same-ride post: the other device has its own fitness file, and
      // that file claims its own map on the same status. Reprocessing this file
      // must not touch it.
      const otherMedia = await database.createMedia({
        actorId: actor.id,
        original: {
          path: 'medias/other-device-route-map.webp',
          bytes: 1_400,
          mimeType: 'image/webp',
          metaData: { width: 800, height: 600 }
        }
      })
      await database.createAttachment({
        actorId: actor.id,
        statusId,
        mediaType: 'image/webp',
        url: `https://llun.test/api/v1/files/${otherMedia!.original.path}`,
        width: 800,
        height: 600,
        name: 'Activity route map',
        mediaId: otherMedia!.id,
        isRouteMap: true
      })
      const otherFitnessFile = await database.createFitnessFile({
        actorId: actor.id,
        statusId,
        path: 'fitness/other-device.fit',
        fileName: 'other-device.fit',
        fileType: 'fit',
        mimeType: 'application/vnd.ant.fit',
        bytes: 4_096
      })
      await database.updateFitnessFileActivityData(otherFitnessFile!.id, {
        hasMapData: true,
        mapImagePath: otherMedia!.original.path
      })

      mockSaveMedia
        .mockResolvedValueOnce(await storeMapMedia('medias/merged-1.webp'))
        .mockResolvedValueOnce(await storeMapMedia('medias/merged-2.webp'))

      await processFitnessFileJob(database, {
        id: 'job-map-other-file-first',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: { actorId: actor.id, statusId, fitnessFileId }
      })
      await processFitnessFileJob(database, {
        id: 'job-map-other-file-second',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: { actorId: actor.id, statusId, fitnessFileId }
      })

      // Matching on this file's own recorded path is what keeps the other
      // file's map out of the cleanup, though both are flagged route maps.
      const status = await database.getStatus({ statusId, withReplies: false })
      if (status?.type !== StatusType.enum.Note) fail('Expected a note status')
      expect(
        status.attachments.some((attachment) =>
          attachment.url.includes('other-device-route-map.webp')
        )
      ).toBe(true)
      expect(
        await database.getMediaByIdForAccount({
          mediaId: String(otherMedia!.id),
          accountId: actor.account!.id
        })
      ).toBeTruthy()
      expect(status.attachments[0]).toMatchObject({
        name: 'Activity route map'
      })
    })
  })

  describe('ride posts', () => {
    const route = [
      { lat: 51.5007, lng: -0.1246 },
      { lat: 51.5033, lng: -0.1195 }
    ]
    const ride = {
      ...defaultActivityData,
      coordinates: route,
      trackPoints: route,
      activityType: 'ride',
      rawActivityType: 'cycling',
      totalDistanceMeters: 62_400,
      totalDurationSeconds: 7_500,
      movingTimeSeconds: 7_200,
      elevationGainMeters: 540,
      avgPower: 212,
      avgHeartRate: 142,
      metricPoints: Array.from({ length: 200 }, (_, index) => ({
        distanceMeters: (index / 199) * 62_400,
        altitude: 400 + 100 * Math.sin(index / 20)
      }))
    }

    const runRide = async (jobId: string) => {
      const { statusId, fitnessFileId } = await createStatusWithFitnessFile({
        text: ''
      })
      await processFitnessFileJob(database, {
        id: jobId,
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: { actorId: actor.id, statusId, fitnessFileId }
      })
      const status = await database.getStatus({ statusId, withReplies: false })
      const saved = mockSaveMedia.mock.calls.find(
        ([, , media]) => media.file.name === `${fitnessFileId}-route-map.png`
      )
      return { status, saved }
    }

    beforeEach(async () => {
      mockParseFitnessFile.mockResolvedValue(ride)
      mockGenerateMapImage.mockResolvedValue(
        await sharp({
          create: {
            width: 800,
            height: 600,
            channels: 3,
            background: { r: 230, g: 230, b: 230 }
          }
        })
          .png()
          .toBuffer()
      )
    })

    it('captions the climbing, describes the map and draws the elevation band', async () => {
      const { status, saved } = await runRide('job-ride-caption')

      expect(status?.type === StatusType.enum.Note && status.text).toBe(
        '🚴 Cycling — 62.4 km in 2:05:00 hr · 540 m climbing'
      )
      expect(saved?.[2]?.description).toBe(
        'Route map of a 62.4 km ride with 540 m of climbing'
      )
      // The attachment's name is the alt text every reader gets: the web,
      // Mastodon apps, federation and Bluesky.
      expect(
        status?.type === StatusType.enum.Note &&
          status.attachments.find((attachment) => attachment.isRouteMap)?.name
      ).toBe('Route map of a 62.4 km ride with 540 m of climbing')
      const image = Buffer.from(await saved![2].file.arrayBuffer())
      const { width, height } = await sharp(image).metadata()
      expect(width).toBe(800)
      expect(height).toBe(600 + 128)
    })

    it('adds the averages once the owner turned them on', async () => {
      await setPrivacyZone({ captionAverages: true })
      try {
        const { status } = await runRide('job-ride-caption-averages')
        expect(status?.type === StatusType.enum.Note && status.text).toBe(
          '🚴 Cycling — 62.4 km in 2:05:00 hr · 540 m climbing · 31.2 km/h · 212 W · 142 bpm'
        )
      } finally {
        await setPrivacyZone({ captionAverages: false })
      }
    })

    it('draws the band only for the stretch the privacy zones leave', async () => {
      // Two more points past the zone, so the map still has a line to draw.
      const longer = [
        ...route,
        { lat: 51.506, lng: -0.1145 },
        { lat: 51.5087, lng: -0.1095 }
      ]
      mockParseFitnessFile.mockResolvedValue({
        ...ride,
        coordinates: longer,
        trackPoints: longer
      })
      await setPrivacyZone({
        privacyHomeLatitude: route[0].lat,
        privacyHomeLongitude: route[0].lng,
        privacyHideRadiusMeters: 100
      })
      try {
        await runRide('job-ride-band-privacy')
        expect(vi.mocked(addElevationBand)).toHaveBeenLastCalledWith(
          expect.any(Buffer),
          expect.objectContaining({ activityType: 'ride' }),
          [
            expect.objectContaining({
              lat: route[0].lat,
              lng: route[0].lng,
              radiusMeters: 100
            })
          ]
        )
      } finally {
        await setPrivacyZone({
          privacyHomeLatitude: null,
          privacyHomeLongitude: null,
          privacyHideRadiusMeters: 0
        })
      }
    })

    it('keeps the AI route description over the plain one', async () => {
      await setPrivacyZone({ generateRouteDescription: true })
      vi.mocked(generateRouteAltText).mockResolvedValueOnce(
        'A hilly loop along the river.'
      )
      const config = getConfig()
      vi.mocked(getConfig).mockReturnValue({
        ...config,
        altText: {
          endpoint: 'https://api.openai.com/v1',
          apiKey: 'test-key',
          model: 'gpt-4o-mini'
        }
      } as unknown as ReturnType<typeof getConfig>)
      try {
        const { status, saved } = await runRide('job-ride-ai-description')
        expect(saved?.[2]?.description).toBe('A hilly loop along the river.')
        // Readers still get the plain words, which never name a place.
        expect(
          status?.type === StatusType.enum.Note &&
            status.attachments.find((attachment) => attachment.isRouteMap)?.name
        ).toBe('Route map of a 62.4 km ride with 540 m of climbing')
      } finally {
        vi.mocked(getConfig).mockReturnValue(config)
        await setPrivacyZone({ generateRouteDescription: false })
      }
    })
  })

  describe('route map description', () => {
    it('generates route map description using LLM when altText is configured and user enabled it', async () => {
      await setPrivacyZone({ generateRouteDescription: true })
      try {
        const { statusId, fitnessFileId } = await createStatusWithFitnessFile({
          text: 'Morning run'
        })

        vi.mocked(generateRouteAltText).mockResolvedValueOnce(
          'A scenic 5km loop around the waterfront.'
        )

        const config = getConfig()
        vi.mocked(getConfig).mockReturnValue({
          ...config,
          altText: {
            endpoint: 'https://api.openai.com/v1',
            apiKey: 'test-key',
            model: 'gpt-4o-mini'
          }
        } as unknown as ReturnType<typeof getConfig>)

        try {
          await processFitnessFileJob(database, {
            id: 'job-route-alt-text-success',
            name: PROCESS_FITNESS_FILE_JOB_NAME,
            data: { actorId: actor.id, statusId, fitnessFileId }
          })
        } finally {
          vi.mocked(getConfig).mockReturnValue(config)
        }

        expect(generateRouteAltText).toHaveBeenCalledTimes(1)
        expect(generateRouteAltText).toHaveBeenCalledWith(
          expect.objectContaining({ model: 'gpt-4o-mini' }),
          expect.any(Buffer),
          'image/png'
        )

        expect(mockSaveMedia).toHaveBeenCalledWith(
          database,
          expect.objectContaining({ id: actor.id }),
          expect.objectContaining({
            description: 'A scenic 5km loop around the waterfront.'
          }),
          // The server drew it, so it is not looked up, and its lines are
          // kept crisp with 4:4:4 chroma.
          { skipUploadCheck: true, jpegChromaSubsampling: '4:4:4' }
        )

        const attachments = await database.getAttachments({ statusId })
        expect(
          attachments.some(
            (attachment) => attachment.name === ROUTE_MAP_ATTACHMENT_NAME
          )
        ).toBe(true)
      } finally {
        await setPrivacyZone({ generateRouteDescription: false })
      }
    })

    it('stores route map without description when generateRouteDescription is disabled despite altText being configured', async () => {
      await setPrivacyZone({ generateRouteDescription: false })
      const { statusId, fitnessFileId } = await createStatusWithFitnessFile({
        text: 'Morning run'
      })

      const config = getConfig()
      vi.mocked(getConfig).mockReturnValue({
        ...config,
        altText: {
          endpoint: 'https://api.openai.com/v1',
          apiKey: 'test-key',
          model: 'gpt-4o-mini'
        }
      } as unknown as ReturnType<typeof getConfig>)

      try {
        await processFitnessFileJob(database, {
          id: 'job-route-alt-text-user-disabled',
          name: PROCESS_FITNESS_FILE_JOB_NAME,
          data: { actorId: actor.id, statusId, fitnessFileId }
        })
      } finally {
        vi.mocked(getConfig).mockReturnValue(config)
      }

      expect(generateRouteAltText).not.toHaveBeenCalled()
      const saveMediaCall = mockSaveMedia.mock.calls.find(
        ([, , media]) => media.file.name === `${fitnessFileId}-route-map.png`
      )
      expect(saveMediaCall).toBeDefined()
      expect(saveMediaCall?.[2]?.description).toBeUndefined()
    })

    it('stores route map without description when altText is not configured', async () => {
      const { statusId, fitnessFileId } = await createStatusWithFitnessFile({
        text: 'Morning run'
      })

      await processFitnessFileJob(database, {
        id: 'job-route-alt-text-no-config',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: { actorId: actor.id, statusId, fitnessFileId }
      })

      expect(generateRouteAltText).not.toHaveBeenCalled()
      const saveMediaCall = mockSaveMedia.mock.calls.find(
        ([, , media]) => media.file.name === `${fitnessFileId}-route-map.png`
      )
      expect(saveMediaCall).toBeDefined()
      expect(saveMediaCall?.[2]?.description).toBeUndefined()
    })

    it('stores route map without description when route alt text generation returns null', async () => {
      await setPrivacyZone({ generateRouteDescription: true })
      try {
        const { statusId, fitnessFileId } = await createStatusWithFitnessFile({
          text: 'Morning run'
        })

        vi.mocked(generateRouteAltText).mockResolvedValueOnce(null)

        const config = getConfig()
        vi.mocked(getConfig).mockReturnValue({
          ...config,
          altText: {
            endpoint: 'https://api.openai.com/v1',
            apiKey: 'test-key',
            model: 'gpt-4o-mini'
          }
        } as unknown as ReturnType<typeof getConfig>)

        try {
          await processFitnessFileJob(database, {
            id: 'job-route-alt-text-null',
            name: PROCESS_FITNESS_FILE_JOB_NAME,
            data: { actorId: actor.id, statusId, fitnessFileId }
          })
        } finally {
          vi.mocked(getConfig).mockReturnValue(config)
        }

        expect(generateRouteAltText).toHaveBeenCalledTimes(1)
        const saveMediaCall = mockSaveMedia.mock.calls.find(
          ([, , media]) => media.file.name === `${fitnessFileId}-route-map.png`
        )
        expect(saveMediaCall).toBeDefined()
        expect(saveMediaCall?.[2]?.description).toBeUndefined()
      } finally {
        await setPrivacyZone({ generateRouteDescription: false })
      }
    })
  })
})
