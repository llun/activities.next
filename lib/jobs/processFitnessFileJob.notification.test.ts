import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import {
  PROCESS_FITNESS_FILE_JOB_NAME,
  SEND_NOTE_JOB_NAME
} from '@/lib/jobs/names'
import { processFitnessFileJob } from '@/lib/jobs/processFitnessFileJob'
import { ROUTE_MAP_ATTACHMENT_NAME } from '@/lib/services/fitness-files/mapAttachments'
import { getQueue } from '@/lib/services/queue'
import type { Queue } from '@/lib/services/queue/type'
import { seedDatabase } from '@/lib/stub/database'
import { seedActor1 } from '@/lib/stub/seed/actor1'
import { Actor } from '@/lib/types/domain/actor'
import { StatusType } from '@/lib/types/domain/status'

import {
  createProcessFileHelpers,
  defaultActivityData,
  mockDeleteMediaFile,
  mockGenerateMapImage,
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

  const { createStatusWithFitnessFile } = createProcessFileHelpers(
    database,
    () => actor
  )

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

  describe('import notification', () => {
    // An earlier test in this file leaves general fitness privacy settings on
    // the actor that hide a 50m radius around the default route's first point.
    // That trims the default route to a single visible point, so it produces no
    // map at all — use a route well clear of the hidden radius wherever the map
    // matters.
    const visibleRouteCoordinates = [
      { lat: 51.5007, lng: -0.1246 },
      { lat: 51.5033, lng: -0.1195 }
    ]

    const arrangeRouteWithMap = () =>
      mockParseFitnessFile.mockResolvedValue({
        ...defaultActivityData,
        coordinates: visibleRouteCoordinates,
        trackPoints: visibleRouteCoordinates
      })

    it('redirects stale primary jobs and suppresses duplicate silent processing', async () => {
      const { statusId, fitnessFileId: oldPrimaryId } =
        await createStatusWithFitnessFile({ text: 'Morning run' })
      const newPrimary = await database.createFitnessFile({
        actorId: actor.id,
        statusId,
        path: 'fitness/wahoo-promoted-primary.fit',
        fileName: 'wahoo-promoted-primary.fit',
        fileType: 'fit',
        mimeType: 'application/vnd.ant.fit',
        bytes: 4_096
      })
      expect(newPrimary).toBeDefined()
      await database.assignFitnessFilesToImportedStatus({
        fitnessFileIds: [oldPrimaryId, newPrimary!.id],
        primaryFitnessFileId: newPrimary!.id,
        statusId
      })
      arrangeRouteWithMap()

      // The old primary's job was already queued with these first-import
      // effects when the Wahoo FIT revision promoted itself. Run it alongside
      // the silent job enqueued for the new primary to cover a delivery race.
      await Promise.all([
        processFitnessFileJob(database, {
          id: 'job-stale-old-primary',
          name: PROCESS_FITNESS_FILE_JOB_NAME,
          data: {
            actorId: actor.id,
            statusId,
            fitnessFileId: oldPrimaryId,
            publishSendNote: true,
            notifyOnComplete: true
          }
        }),
        processFitnessFileJob(database, {
          id: 'job-silent-new-primary',
          name: PROCESS_FITNESS_FILE_JOB_NAME,
          data: {
            actorId: actor.id,
            statusId,
            fitnessFileId: newPrimary!.id,
            publishSendNote: false,
            notifyOnComplete: false
          }
        })
      ])

      const currentPrimary = await database.getFitnessFile({
        id: newPrimary!.id
      })
      expect(currentPrimary).toMatchObject({
        isPrimary: true,
        processingStatus: 'completed',
        hasMapData: true
      })
      expect(mockGenerateMapImage).toHaveBeenCalled()
      expect(mockSendNotificationAlerts).toHaveBeenCalledTimes(1)
      const status = await database.getStatus({ statusId, withReplies: false })
      if (status?.type !== StatusType.enum.Note) {
        fail('Expected a note status')
      }
      expect(
        status.attachments.filter(
          (attachment) => attachment.name === ROUTE_MAP_ATTACHMENT_NAME
        )
      ).toHaveLength(1)
      const sendNoteCalls = (
        getQueue().publish as jest.MockedFunction<Queue['publish']>
      ).mock.calls.filter(([message]) => message.name === SEND_NOTE_JOB_NAME)
      expect(sendNoteCalls).toHaveLength(1)
      expect(sendNoteCalls[0]?.[0].data).toEqual({
        actorId: actor.id,
        statusId
      })
    })

    it('delivers initial side effects from a stale job when the new primary already completed', async () => {
      const { statusId, fitnessFileId: oldPrimaryId } =
        await createStatusWithFitnessFile({ text: 'Morning run' })
      const newPrimary = await database.createFitnessFile({
        actorId: actor.id,
        statusId,
        path: 'fitness/wahoo-already-processed-primary.fit',
        fileName: 'wahoo-already-processed-primary.fit',
        fileType: 'fit',
        mimeType: 'application/vnd.ant.fit',
        bytes: 4_096
      })
      expect(newPrimary).toBeDefined()
      await database.assignFitnessFilesToImportedStatus({
        fitnessFileIds: [oldPrimaryId, newPrimary!.id],
        primaryFitnessFileId: newPrimary!.id,
        statusId
      })
      arrangeRouteWithMap()

      await processFitnessFileJob(database, {
        id: 'job-new-primary-completes-first',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: {
          actorId: actor.id,
          statusId,
          fitnessFileId: newPrimary!.id,
          publishSendNote: false,
          notifyOnComplete: false
        }
      })
      await processFitnessFileJob(database, {
        id: 'job-stale-primary-delivers-first-side-effects',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: {
          actorId: actor.id,
          statusId,
          fitnessFileId: oldPrimaryId,
          publishSendNote: true,
          notifyOnComplete: true
        }
      })

      expect(mockGenerateMapImage).toHaveBeenCalledTimes(1)
      expect(mockSendNotificationAlerts).toHaveBeenCalledTimes(1)
      const status = await database.getStatus({ statusId, withReplies: false })
      if (status?.type !== StatusType.enum.Note) {
        fail('Expected a note status')
      }
      expect(
        status.attachments.filter(
          (attachment) => attachment.name === ROUTE_MAP_ATTACHMENT_NAME
        )
      ).toHaveLength(1)
      const sendNoteCalls = (
        getQueue().publish as jest.MockedFunction<Queue['publish']>
      ).mock.calls.filter(([message]) => message.name === SEND_NOTE_JOB_NAME)
      expect(sendNoteCalls).toHaveLength(1)
    })

    // The queued-import branch (a stale job for a non-primary file whose
    // primary already completed) reads the map back off the post to put it in
    // the first-import email. A map the photo editor re-rendered is attached
    // at its render, not at the path the fitness file recorded, so the lookup
    // has to go through the media's files.
    it('emails the re-rendered map when a stale job delivers the first-import side effects', async () => {
      const { statusId, fitnessFileId: oldPrimaryId } =
        await createStatusWithFitnessFile({ text: 'Morning run' })
      const newPrimary = await database.createFitnessFile({
        actorId: actor.id,
        statusId,
        path: 'fitness/wahoo-rerendered-map-primary.fit',
        fileName: 'wahoo-rerendered-map-primary.fit',
        fileType: 'fit',
        mimeType: 'application/vnd.ant.fit',
        bytes: 4_096
      })
      expect(newPrimary).toBeDefined()
      await database.assignFitnessFilesToImportedStatus({
        fitnessFileIds: [oldPrimaryId, newPrimary!.id],
        primaryFitnessFileId: newPrimary!.id,
        statusId
      })
      arrangeRouteWithMap()

      // The job's map media has to be a real row for the photo editor to edit,
      // so the mocked saveMedia hands back a media created here.
      const mapMedia = await database.createMedia({
        actorId: actor.id,
        original: {
          path: 'medias/route-map.webp',
          bytes: 1000,
          mimeType: 'image/webp',
          metaData: { width: 800, height: 600 }
        }
      })
      expect(mapMedia).toBeDefined()
      mockSaveMedia.mockResolvedValue({
        id: mapMedia!.id,
        type: 'image',
        mime_type: 'image/webp',
        url: 'https://llun.test/api/v1/files/medias/route-map.webp',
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
      })

      await processFitnessFileJob(database, {
        id: 'job-rerendered-map-primary',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: {
          actorId: actor.id,
          statusId,
          fitnessFileId: newPrimary!.id,
          publishSendNote: false,
          notifyOnComplete: false
        }
      })

      const imported = await database.getStatus({
        statusId,
        withReplies: false
      })
      if (imported?.type !== StatusType.enum.Note) {
        fail('Expected a note status')
      }
      const mapAttachment = imported.attachments.find(
        (attachment) => attachment.name === ROUTE_MAP_ATTACHMENT_NAME
      )
      expect(mapAttachment).toBeDefined()
      expect(mapAttachment!.mediaId).toBe(mapMedia!.id)

      // The owner re-rendered the map and chose "Update posts": the post now
      // shows the render while the fitness file still records the original.
      const renderPath = 'medias/edited-route-map.webp'
      const edited = await database.applyMediaEdit({
        mediaId: mapMedia!.id,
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
      await database.deleteAttachmentsByIds({
        attachmentIds: [mapAttachment!.id]
      })
      await database.createAttachment({
        actorId: actor.id,
        statusId,
        mediaType: 'image/webp',
        url: `https://llun.test/api/v1/files/${renderPath}`,
        width: 800,
        height: 600,
        name: 'Edited map',
        mediaId: mapMedia!.id
      })

      await processFitnessFileJob(database, {
        id: 'job-rerendered-map-stale-primary',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: {
          actorId: actor.id,
          statusId,
          fitnessFileId: oldPrimaryId,
          publishSendNote: true,
          notifyOnComplete: true
        }
      })

      expect(mockSendNotificationAlerts).toHaveBeenCalledTimes(1)
      const { html } =
        mockSendNotificationAlerts.mock.calls[0][0].events[0].emailContent
      expect(html).toContain(
        `<img src="https://llun.test/api/v1/files/${renderPath}"`
      )
    })

    it('tells the actor when a first import completes', async () => {
      const { statusId, fitnessFileId } = await createStatusWithFitnessFile({
        text: 'Morning run'
      })

      await processFitnessFileJob(database, {
        id: 'job-notify',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: {
          actorId: actor.id,
          statusId,
          fitnessFileId,
          notifyOnComplete: true
        }
      })

      expect(mockSendNotificationAlerts).toHaveBeenCalledTimes(1)
      const call = mockSendNotificationAlerts.mock.calls[0][0]
      expect(call.actorId).toBe(actor.id)
      expect(call.events[0].type).toBe('activity_import')

      // The whole point of this PR: the email actually goes out, and it goes
      // out from here — after the map and the parsed stats exist — rather than
      // where the import was enqueued.
      const emailContent = call.events[0].emailContent
      expect(emailContent.recipientEmail).toBe(actor.account?.email)
      expect(emailContent.subject).toContain(
        'Your fitness activity was imported'
      )
      expect(emailContent.html).toContain('>View post</a>')
      expect(emailContent.html.toLowerCase()).not.toContain('strava')
    })

    it('points the email at the stored map, with no second copy', async () => {
      const { statusId, fitnessFileId } = await createStatusWithFitnessFile({
        text: 'Morning run'
      })
      arrangeRouteWithMap()

      await processFitnessFileJob(database, {
        id: 'job-notify-stored-map',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: {
          actorId: actor.id,
          statusId,
          fitnessFileId,
          notifyOnComplete: true
        }
      })

      // The stored map is a baseline 4:4:4 JPEG every mail client renders, so
      // the email links to it directly instead of a copy of its own.
      const { html } =
        mockSendNotificationAlerts.mock.calls[0][0].events[0].emailContent
      expect(html).toContain(
        '<img src="https://llun.test/api/v1/files/medias/route-map.webp"'
      )

      const updatedFitnessFile = await database.getFitnessFile({
        id: fitnessFileId
      })
      expect(updatedFitnessFile).toMatchObject({
        mapImagePath: 'medias/route-map.webp'
      })
      expect(updatedFitnessFile?.mapImageEmailPath).toBeUndefined()
    })

    it('deletes the copy an earlier run left on the fitness file', async () => {
      const { statusId, fitnessFileId } = await createStatusWithFitnessFile({
        text: 'Morning run'
      })
      // A row written while maps were WebP still points at the JPEG twin that
      // only existed for that reason.
      await database.updateFitnessFileActivityData(fitnessFileId, {
        mapImagePath: 'medias/old-route-map.webp',
        mapImageEmailPath: 'medias/route-map.jpg'
      })
      arrangeRouteWithMap()

      // A retry or a recovery script reprocesses with notifyOnComplete false, so
      // nothing rewrites the column — the file has to be deleted explicitly or
      // it is orphaned, and an unfiltered earlier route stays fetchable at its
      // unchanged URL after the owner adds a privacy location.
      await processFitnessFileJob(database, {
        id: 'job-reprocess-stale-copy',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: { actorId: actor.id, statusId, fitnessFileId }
      })

      expect(mockDeleteMediaFile).toHaveBeenCalledWith(
        database,
        'medias/route-map.jpg'
      )
      const reprocessed = await database.getFitnessFile({ id: fitnessFileId })
      expect(reprocessed?.mapImageEmailPath).toBeUndefined()
    })

    it('stays silent when the run is a reprocess rather than a first import', async () => {
      const { statusId, fitnessFileId } = await createStatusWithFitnessFile({
        text: 'Morning run'
      })

      // notifyOnComplete defaults to false, which is what a retry, a backfill
      // script and a direct upload all get.
      await processFitnessFileJob(database, {
        id: 'job-no-notify',
        name: PROCESS_FITNESS_FILE_JOB_NAME,
        data: { actorId: actor.id, statusId, fitnessFileId }
      })

      expect(mockSendNotificationAlerts).not.toHaveBeenCalled()
    })
  })
})
