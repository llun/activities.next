import sharp from 'sharp'

import { buildUpdateNoteActivity } from '@/lib/activities'
import { getConfig } from '@/lib/config'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import {
  REGENERATE_FITNESS_MAPS_JOB_NAME,
  SEND_UPDATE_NOTE_JOB_NAME
} from '@/lib/jobs/names'
import { regenerateFitnessMapsJob } from '@/lib/jobs/regenerateFitnessMapsJob'
import { generateRouteAltText } from '@/lib/services/altText/openai'
import { getFitnessFile } from '@/lib/services/fitness-files'
import { addElevationBand } from '@/lib/services/fitness-files/elevationBand'
import { generateMapImage } from '@/lib/services/fitness-files/generateMapImage'
import { parseFitnessFile } from '@/lib/services/fitness-files/parseFitnessFile'
import { deleteMediaFile, saveMedia } from '@/lib/services/medias'
import { getQueue } from '@/lib/services/queue'
import { seedDatabase } from '@/lib/stub/database'
import { seedActor1 } from '@/lib/stub/seed/actor1'
import { Actor } from '@/lib/types/domain/actor'
import { Status, StatusNote } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'

vi.mock('@/lib/services/queue', async () => ({
  getQueue: vi.fn().mockReturnValue({
    publish: vi.fn().mockResolvedValue(undefined)
  })
}))

vi.mock('@/lib/services/fitness-files', async () => {
  const actual = await vi.importActual('@/lib/services/fitness-files')
  return {
    ...actual,
    getFitnessFile: vi.fn()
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

vi.mock('@/lib/services/altText/openai', () => ({
  generateRouteAltText: vi.fn()
}))

const mockGetFitnessFile = getFitnessFile as jest.MockedFunction<
  typeof getFitnessFile
>
const mockParseFitnessFile = parseFitnessFile as jest.MockedFunction<
  typeof parseFitnessFile
>
const mockGenerateMapImage = generateMapImage as jest.MockedFunction<
  typeof generateMapImage
>
const mockSaveMedia = saveMedia as jest.MockedFunction<typeof saveMedia>
const mockDeleteMediaFile = deleteMediaFile as jest.MockedFunction<
  typeof deleteMediaFile
>

describe('regenerateFitnessMapsJob', () => {
  const { database, prepare } = createTestDatabase()
  let actor: Actor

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
    vi.clearAllMocks()
    vi.mocked(generateRouteAltText).mockReset()

    mockGetFitnessFile.mockResolvedValue({
      type: 'buffer',
      buffer: Buffer.from('fitness-file-bytes'),
      contentType: 'application/vnd.ant.fit'
    })
    mockParseFitnessFile.mockResolvedValue({
      coordinates: [
        { lat: 37.78, lng: -122.42 },
        { lat: 37.79, lng: -122.41 }
      ],
      trackPoints: [
        { lat: 37.78, lng: -122.42 },
        { lat: 37.79, lng: -122.41 }
      ],
      totalDistanceMeters: 1_250,
      totalDurationSeconds: 420,
      elevationGainMeters: 42,
      activityType: 'running',
      startTime: new Date('2026-01-06T07:00:00.000Z')
    })
    mockGenerateMapImage.mockResolvedValue(Buffer.from('new-map-image'))
    mockDeleteMediaFile.mockResolvedValue(true)
    // Numeric ids: attachments.mediaId is an integer column on PostgreSQL.
    mockSaveMedia.mockResolvedValue({
      id: '9101',
      type: 'image',
      mime_type: 'image/webp',
      url: 'https://llun.test/api/v1/files/medias/new-route-map.webp',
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
  })

  const setupStatusWithOldMap = async (
    note: { createdUnsent?: boolean } = {}
  ) => {
    const postId = `regenerate-${Date.now()}-${Math.random().toString(16).slice(2)}`
    const statusId = `${actor.id}/statuses/${postId}`

    await database.createNote({
      id: statusId,
      url: `https://${actor.domain}/${actor.username}/${postId}`,
      actorId: actor.id,
      text: 'Old route map',
      summary: null,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [`${actor.id}/followers`],
      reply: '',
      ...note
    })

    const oldMedia = await database.createMedia({
      actorId: actor.id,
      original: {
        path: 'medias/old-route-map.webp',
        bytes: 1400,
        mimeType: 'image/webp',
        metaData: { width: 800, height: 600 }
      }
    })
    expect(oldMedia).toBeDefined()

    await database.createAttachment({
      actorId: actor.id,
      statusId,
      mediaType: 'image/webp',
      url: `https://llun.test/api/v1/files/${oldMedia!.original.path}`,
      width: 800,
      height: 600,
      name: 'Activity route map',
      mediaId: oldMedia!.id,
      isRouteMap: true
    })

    const fitnessFile = await database.createFitnessFile({
      actorId: actor.id,
      statusId,
      path: `fitness/${postId}.fit`,
      fileName: `${postId}.fit`,
      fileType: 'fit',
      mimeType: 'application/vnd.ant.fit',
      bytes: 2_048
    })
    expect(fitnessFile).toBeDefined()

    const oldEmailMapPath = `medias/old-route-map-${postId}.jpg`
    await database.updateFitnessFileActivityData(fitnessFile!.id, {
      hasMapData: true,
      mapImagePath: oldMedia!.original.path,
      mapImageEmailPath: oldEmailMapPath
    })

    return {
      statusId,
      fitnessFileId: fitnessFile!.id,
      oldMediaId: String(oldMedia!.id),
      oldEmailMapPath
    }
  }

  const setupStatusWithMultipleOldMaps = async () => {
    const postId = `multi-${Date.now()}-${Math.random().toString(16).slice(2)}`
    const statusId = `${actor.id}/statuses/${postId}`

    await database.createNote({
      id: statusId,
      url: `https://${actor.domain}/${actor.username}/${postId}`,
      actorId: actor.id,
      text: 'Old route maps',
      summary: null,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [`${actor.id}/followers`],
      reply: ''
    })

    const entries: Array<{
      fitnessFileId: string
      oldMediaId: string
      oldEmailMapPath: string
    }> = []

    for (const index of [1, 2]) {
      const oldMedia = await database.createMedia({
        actorId: actor.id,
        original: {
          path: `medias/old-route-map-${postId}-${index}.webp`,
          bytes: 1400,
          mimeType: 'image/webp',
          metaData: { width: 800, height: 600 }
        }
      })
      expect(oldMedia).toBeDefined()

      await database.createAttachment({
        actorId: actor.id,
        statusId,
        mediaType: 'image/webp',
        url: `https://llun.test/api/v1/files/${oldMedia!.original.path}`,
        width: 800,
        height: 600,
        name: 'Activity route map',
        mediaId: oldMedia!.id,
        isRouteMap: true
      })

      const fitnessFile = await database.createFitnessFile({
        actorId: actor.id,
        statusId,
        path: `fitness/${postId}-${index}.fit`,
        fileName: `${postId}-${index}.fit`,
        fileType: 'fit',
        mimeType: 'application/vnd.ant.fit',
        bytes: 2_048
      })
      expect(fitnessFile).toBeDefined()

      const oldEmailMapPath = `medias/old-route-map-${postId}-${index}.jpg`
      await database.updateFitnessFileActivityData(fitnessFile!.id, {
        hasMapData: true,
        mapImagePath: oldMedia!.original.path,
        mapImageEmailPath: oldEmailMapPath
      })

      entries.push({
        fitnessFileId: fitnessFile!.id,
        oldMediaId: String(oldMedia!.id),
        oldEmailMapPath
      })
    }

    return { statusId, entries }
  }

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
      await database.deleteAttachmentsByIds({ attachmentIds: [attachment!.id] })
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
      'replaces the $state map without adding an attachment',
      async ({ edited, revert }) => {
        const { statusId, fitnessFileId, oldMediaId } =
          await setupStatusWithOldMap()
        if (edited) await rerenderMap({ mediaId: oldMediaId, statusId, revert })

        await regenerateFitnessMapsJob(database, {
          id: 'job-regenerate-edited-map',
          name: REGENERATE_FITNESS_MAPS_JOB_NAME,
          data: { actorId: actor.id, fitnessFileIds: [fitnessFileId] }
        })

        const status = (await database.getStatus({
          statusId,
          withReplies: false
        })) as StatusNote
        expect(status.attachments).toHaveLength(1)
        expect(status.attachments[0].url).toContain('new-route-map.webp')
        expect(
          await database.getMediaByIdForAccount({
            mediaId: oldMediaId,
            accountId: actor.account!.id
          })
        ).toBeNull()
      }
    )

    it('replaces only the edited map on a merged two-file status', async () => {
      const { statusId, entries } = await setupStatusWithMultipleOldMaps()
      const [first, other] = entries
      await rerenderMap({ mediaId: first.oldMediaId, statusId })
      const otherMedia = await database.getMediaByIdForAccount({
        mediaId: other.oldMediaId,
        accountId: actor.account!.id
      })
      expect(otherMedia).toBeTruthy()

      await regenerateFitnessMapsJob(database, {
        id: 'job-regenerate-edited-merged',
        name: REGENERATE_FITNESS_MAPS_JOB_NAME,
        data: { actorId: actor.id, fitnessFileIds: [first.fitnessFileId] }
      })

      const status = (await database.getStatus({
        statusId,
        withReplies: false
      })) as StatusNote
      expect(status.attachments).toHaveLength(2)
      expect(status.attachments.map((attachment) => attachment.url)).toEqual(
        expect.arrayContaining([
          'https://llun.test/api/v1/files/medias/new-route-map.webp',
          `https://llun.test/api/v1/files/${otherMedia!.original.path}`
        ])
      )
      expect(
        await database.getMediaByIdForAccount({
          mediaId: first.oldMediaId,
          accountId: actor.account!.id
        })
      ).toBeNull()
      expect(
        await database.getMediaByIdForAccount({
          mediaId: other.oldMediaId,
          accountId: actor.account!.id
        })
      ).toEqual(otherMedia)
    })
  })

  it('replaces old maps and publishes an update note job', async () => {
    const { statusId, fitnessFileId, oldMediaId, oldEmailMapPath } =
      await setupStatusWithOldMap()

    await regenerateFitnessMapsJob(database, {
      id: 'job-regenerate-success',
      name: REGENERATE_FITNESS_MAPS_JOB_NAME,
      data: {
        actorId: actor.id,
        fitnessFileIds: [fitnessFileId]
      }
    })

    const refreshedFitnessFile = await database.getFitnessFile({
      id: fitnessFileId
    })
    expect(refreshedFitnessFile?.processingStatus).toBe('completed')
    expect(refreshedFitnessFile?.hasMapData).toBe(true)
    expect(refreshedFitnessFile?.mapImagePath).toBe('medias/new-route-map.webp')

    // The JPEG copy of the replaced map belonged to an email that was sent when
    // the activity first arrived. Regeneration has nothing to replace it with,
    // and after a privacy change it may show a route the owner has since
    // hidden, so it is dropped rather than left fetchable at its old URL.
    expect(refreshedFitnessFile?.mapImageEmailPath).toBeUndefined()
    expect(mockDeleteMediaFile).toHaveBeenCalledWith(database, oldEmailMapPath)

    const refreshedStatus = (await database.getStatus({
      statusId,
      withReplies: false
    })) as StatusNote
    const mapAttachments = refreshedStatus?.attachments.filter((attachment) => {
      return attachment.isRouteMap
    })
    expect(mapAttachments).toHaveLength(1)
    expect(mapAttachments?.[0]?.url).toContain('new-route-map.webp')
    expect(mapAttachments?.[0]?.name).toBe('Activity route map')

    const oldMedia = await database.getMediaByIdForAccount({
      mediaId: oldMediaId,
      accountId: actor.account!.id
    })
    expect(oldMedia).toBeNull()

    expect(getQueue().publish).toHaveBeenCalledWith({
      id: getHashFromString(
        `${statusId}:job-regenerate-success:send-update-note:fitness-map`
      ),
      name: SEND_UPDATE_NOTE_JOB_NAME,
      data: {
        actorId: actor.id,
        statusId
      }
    })
  })

  const redrawRecording = async (
    jobId: string,
    activityType: 'ride' | 'run',
    route = [
      { lat: 37.78, lng: -122.42 },
      { lat: 37.79, lng: -122.41 }
    ]
  ) => {
    const { statusId, fitnessFileId } = await setupStatusWithOldMap()
    mockParseFitnessFile.mockResolvedValueOnce({
      coordinates: route,
      trackPoints: route,
      totalDistanceMeters: 62_400,
      totalDurationSeconds: 7_500,
      elevationGainMeters: 540,
      activityType,
      metricPoints: [
        { distanceMeters: 0, altitude: 400 },
        { distanceMeters: 31_200, altitude: 510 },
        { distanceMeters: 62_400, altitude: 420 }
      ]
    })
    mockGenerateMapImage.mockResolvedValueOnce(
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

    await regenerateFitnessMapsJob(database, {
      id: jobId,
      name: REGENERATE_FITNESS_MAPS_JOB_NAME,
      data: { actorId: actor.id, fitnessFileIds: [fitnessFileId] }
    })

    const saved = mockSaveMedia.mock.calls.find(
      ([, , media]) => media.file.name === `${fitnessFileId}-route-map.png`
    )
    const image = Buffer.from(await saved![2].file.arrayBuffer())
    const status = (await database.getStatus({
      statusId,
      withReplies: false
    })) as StatusNote
    return {
      description: saved?.[2]?.description,
      name: status.attachments.find((attachment) => attachment.isRouteMap)
        ?.name,
      height: (await sharp(image).metadata()).height
    }
  }

  it('redraws a ride with its elevation band and plain-words description', async () => {
    expect(await redrawRecording('job-regenerate-ride', 'ride')).toEqual({
      description: 'Route map of a 62.4 km ride with 540 m of climbing',
      name: 'Route map of a 62.4 km ride with 540 m of climbing',
      height: 600 + 128
    })
  })

  it('redraws a run as it was, with no band or plain-words description', async () => {
    expect(await redrawRecording('job-regenerate-run', 'run')).toEqual({
      description: undefined,
      name: 'Activity route map',
      height: 600
    })
  })

  it('draws the band only for the stretch the privacy zones leave', async () => {
    const general = await database.getFitnessSettings({
      actorId: actor.id,
      serviceType: 'general'
    })
    const settingsId =
      general?.id ??
      (
        await database.createFitnessSettings({
          actorId: actor.id,
          serviceType: 'general'
        })
      ).id
    await database.updateFitnessSettings({
      id: settingsId,
      privacyHomeLatitude: 37.78,
      privacyHomeLongitude: -122.42,
      privacyHideRadiusMeters: 100
    })
    try {
      await redrawRecording('job-regenerate-ride-privacy', 'ride', [
        { lat: 37.78, lng: -122.42 },
        { lat: 37.79, lng: -122.41 },
        { lat: 37.8, lng: -122.4 },
        { lat: 37.81, lng: -122.39 }
      ])
      expect(vi.mocked(addElevationBand)).toHaveBeenLastCalledWith(
        expect.any(Buffer),
        expect.objectContaining({ activityType: 'ride' }),
        [
          expect.objectContaining({
            lat: 37.78,
            lng: -122.42,
            radiusMeters: 100
          })
        ]
      )
    } finally {
      await database.updateFitnessSettings({
        id: settingsId,
        privacyHomeLatitude: null,
        privacyHomeLongitude: null,
        privacyHideRadiusMeters: 0
      })
    }
  })

  it('keeps the AI route description of a ride over the plain one', async () => {
    const general = await database.getFitnessSettings({
      actorId: actor.id,
      serviceType: 'general'
    })
    const settingsId =
      general?.id ??
      (
        await database.createFitnessSettings({
          actorId: actor.id,
          serviceType: 'general'
        })
      ).id
    await database.updateFitnessSettings({
      id: settingsId,
      generateRouteDescription: true
    })
    vi.mocked(generateRouteAltText).mockResolvedValueOnce(
      'A hilly loop along the bay.'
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
      expect(
        await redrawRecording('job-regenerate-ride-ai', 'ride')
      ).toMatchObject({
        description: 'A hilly loop along the bay.',
        // Readers still get the plain words, which never name a place.
        name: 'Route map of a 62.4 km ride with 540 m of climbing'
      })
    } finally {
      vi.mocked(getConfig).mockReturnValue(config)
      await database.updateFitnessSettings({
        id: settingsId,
        generateRouteDescription: false
      })
    }
  })

  it('derives repeatable child job IDs from parent message.id (identical on redelivery, distinct across generations)', async () => {
    const { statusId, fitnessFileId } = await setupStatusWithOldMap()

    // Generation 1 execution
    await regenerateFitnessMapsJob(database, {
      id: 'job-regen-gen1',
      name: REGENERATE_FITNESS_MAPS_JOB_NAME,
      data: {
        actorId: actor.id,
        fitnessFileIds: [fitnessFileId]
      }
    })

    const gen1Calls = (getQueue().publish as jest.Mock).mock.calls
    const gen1Call = gen1Calls[gen1Calls.length - 1][0]
    const expectedGen1Id = getHashFromString(
      `${statusId}:job-regen-gen1:send-update-note:fitness-map`
    )
    expect(gen1Call.id).toBe(expectedGen1Id)

    // Parent redelivery of Generation 1: identical parent message.id produces identical child ID
    await regenerateFitnessMapsJob(database, {
      id: 'job-regen-gen1',
      name: REGENERATE_FITNESS_MAPS_JOB_NAME,
      data: {
        actorId: actor.id,
        fitnessFileIds: [fitnessFileId]
      }
    })

    const redeliveryCalls = (getQueue().publish as jest.Mock).mock.calls
    const redeliveryCall = redeliveryCalls[redeliveryCalls.length - 1][0]
    expect(redeliveryCall.id).toBe(expectedGen1Id)

    // Generation 2 execution: new parent message.id produces a different child ID
    await regenerateFitnessMapsJob(database, {
      id: 'job-regen-gen2',
      name: REGENERATE_FITNESS_MAPS_JOB_NAME,
      data: {
        actorId: actor.id,
        fitnessFileIds: [fitnessFileId]
      }
    })

    const gen2Calls = (getQueue().publish as jest.Mock).mock.calls
    const gen2Call = gen2Calls[gen2Calls.length - 1][0]
    const expectedGen2Id = getHashFromString(
      `${statusId}:job-regen-gen2:send-update-note:fitness-map`
    )
    expect(gen2Call.id).toBe(expectedGen2Id)
    expect(gen2Call.id).not.toBe(expectedGen1Id)
  })

  // Every branch records the reason in `mapError` and leaves the file
  // `completed` — the same policy processFitnessFileJob applies on the import
  // path. `failed` would hide an activity this job never even touched behind
  // every surface gated on `completed`.
  it.each([
    {
      description: 'keeps old map untouched when map rendering throws',
      arrange: () =>
        mockGenerateMapImage.mockRejectedValue(new Error('map failed')),
      expectedError: 'map failed'
    },
    {
      description:
        'keeps old map untouched when the renderer produces no image',
      arrange: () => mockGenerateMapImage.mockResolvedValue(null),
      expectedError: 'Generated map image buffer is empty'
    },
    {
      description: 'keeps old map untouched when storing the new map fails',
      arrange: () => mockSaveMedia.mockResolvedValue(null),
      expectedError: 'Failed to store generated route map image'
    }
  ])('$description', async ({ arrange, expectedError }) => {
    const { statusId, fitnessFileId, oldMediaId, oldEmailMapPath } =
      await setupStatusWithOldMap()
    const loggerError = vi.spyOn(logger, 'error')
    arrange()

    await regenerateFitnessMapsJob(database, {
      id: 'job-regenerate-failed',
      name: REGENERATE_FITNESS_MAPS_JOB_NAME,
      data: {
        actorId: actor.id,
        fitnessFileIds: [fitnessFileId]
      }
    })

    const refreshedFitnessFile = await database.getFitnessFile({
      id: fitnessFileId
    })
    expect(refreshedFitnessFile?.processingStatus).toBe('completed')
    expect(refreshedFitnessFile?.mapError).toBe(expectedError)
    // A map failure is not an import failure.
    expect(refreshedFitnessFile?.importError).toBeUndefined()
    expect(refreshedFitnessFile?.mapImagePath).toBe('medias/old-route-map.webp')
    // The reference must survive a failed regeneration, or the copy is orphaned.
    expect(refreshedFitnessFile?.mapImageEmailPath).toBe(oldEmailMapPath)
    expect(mockDeleteMediaFile).not.toHaveBeenCalledWith(
      database,
      oldEmailMapPath
    )

    const oldMedia = await database.getMediaByIdForAccount({
      mediaId: oldMediaId,
      accountId: actor.account!.id
    })
    expect(oldMedia).toBeTruthy()

    const refreshedStatus = (await database.getStatus({
      statusId,
      withReplies: false
    })) as StatusNote
    const mapAttachments = refreshedStatus?.attachments.filter((attachment) => {
      return attachment.name === 'Activity route map'
    })
    expect(mapAttachments).toHaveLength(1)
    expect(mapAttachments?.[0]?.url).toContain('old-route-map.webp')

    expect(getQueue().publish).not.toHaveBeenCalledWith(
      expect.objectContaining({
        name: SEND_UPDATE_NOTE_JOB_NAME
      })
    )

    // Reported at error level with the error object itself, so the stack
    // reaches error reporting instead of a bare message string.
    expect(loggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Failed to regenerate route map for fitness activity',
        fitnessFileId,
        error: expectedError,
        err: expect.any(Error)
      })
    )
  })

  it('clears a recorded map failure once regeneration succeeds', async () => {
    const { fitnessFileId } = await setupStatusWithOldMap()
    mockGenerateMapImage.mockRejectedValue(new Error('tile server down'))

    await regenerateFitnessMapsJob(database, {
      id: 'job-regenerate-clears-first',
      name: REGENERATE_FITNESS_MAPS_JOB_NAME,
      data: { actorId: actor.id, fitnessFileIds: [fitnessFileId] }
    })
    expect(
      (await database.getFitnessFile({ id: fitnessFileId }))?.mapError
    ).toBe('tile server down')

    mockGenerateMapImage.mockResolvedValue(Buffer.from('new-map-image'))
    await regenerateFitnessMapsJob(database, {
      id: 'job-regenerate-clears-second',
      name: REGENERATE_FITNESS_MAPS_JOB_NAME,
      data: { actorId: actor.id, fitnessFileIds: [fitnessFileId] }
    })

    const refreshed = await database.getFitnessFile({ id: fitnessFileId })
    expect(refreshed?.mapError).toBeUndefined()
    expect(refreshed?.mapImagePath).toBe('medias/new-route-map.webp')
  })

  it('keeps the regenerated map when the previous one cannot be removed', async () => {
    const { statusId, fitnessFileId } = await setupStatusWithOldMap()
    vi.spyOn(database, 'deleteAttachmentsByIds').mockRejectedValueOnce(
      new Error('attachment delete failed')
    )

    await regenerateFitnessMapsJob(database, {
      id: 'job-regenerate-cleanup-failure',
      name: REGENERATE_FITNESS_MAPS_JOB_NAME,
      data: { actorId: actor.id, fitnessFileIds: [fitnessFileId] }
    })

    // The regenerated map is stored and attached by now, so a cleanup failure
    // must not undo it: the activity stays `completed` with its new map, and
    // the leftover attachment is logged rather than reported as a map failure
    // the owner cannot act on.
    const refreshed = await database.getFitnessFile({ id: fitnessFileId })
    expect(refreshed).toMatchObject({
      processingStatus: 'completed',
      mapImagePath: 'medias/new-route-map.webp'
    })
    expect(refreshed?.mapError).toBeUndefined()

    const status = (await database.getStatus({
      statusId,
      withReplies: false
    })) as StatusNote
    const mapAttachments = status?.attachments.filter(
      (attachment) => attachment.name === 'Activity route map'
    )
    expect(mapAttachments).toHaveLength(2)
  })

  it('clears a stale map reason when the whole file fails', async () => {
    const { fitnessFileId } = await setupStatusWithOldMap()
    await database.updateFitnessFileActivityData(fitnessFileId, {
      mapError: 'tile server down'
    })
    mockParseFitnessFile.mockRejectedValue(new Error('Invalid TCX structure'))

    await regenerateFitnessMapsJob(database, {
      id: 'job-regenerate-hard-failure',
      name: REGENERATE_FITNESS_MAPS_JOB_NAME,
      data: { actorId: actor.id, fitnessFileIds: [fitnessFileId] }
    })

    // The file's own status now carries the diagnostic; leaving the map reason
    // set too makes the fitness files page report a missing map instead.
    const refreshed = await database.getFitnessFile({ id: fitnessFileId })
    expect(refreshed?.processingStatus).toBe('failed')
    expect(refreshed?.importError).toBe('Invalid TCX structure')
    expect(refreshed?.mapError).toBeUndefined()
  })

  it('removes the map and its email copy when no visible coordinates remain', async () => {
    const { statusId, fitnessFileId, oldMediaId, oldEmailMapPath } =
      await setupStatusWithOldMap()

    // A reason left over from an earlier failed regeneration. There is now no
    // map to produce at all, so it must not survive — a stale reason keeps the
    // post offering its owner a retry forever.
    await database.updateFitnessFileActivityData(fitnessFileId, {
      mapError: 'tile server down'
    })

    // Nothing left to draw — the same end state a privacy location that
    // swallows the whole route produces — so the map is removed, not
    // regenerated. Stubbed at the parse boundary rather than through settings so
    // the branch is reached directly.
    mockParseFitnessFile.mockResolvedValueOnce({
      coordinates: [],
      trackPoints: [],
      totalDistanceMeters: 0,
      totalDurationSeconds: 600,
      activityType: 'running'
    })

    await regenerateFitnessMapsJob(database, {
      id: 'job-regenerate-no-coordinates',
      name: REGENERATE_FITNESS_MAPS_JOB_NAME,
      data: {
        actorId: actor.id,
        fitnessFileIds: [fitnessFileId]
      }
    })

    expect(mockGenerateMapImage).not.toHaveBeenCalled()

    const refreshedFitnessFile = await database.getFitnessFile({
      id: fitnessFileId
    })
    expect(refreshedFitnessFile?.processingStatus).toBe('completed')
    expect(refreshedFitnessFile?.hasMapData).toBe(false)
    expect(refreshedFitnessFile?.mapImagePath).toBeUndefined()
    expect(refreshedFitnessFile?.mapError).toBeUndefined()
    // The copy must not outlive the map: it shows the route the owner just hid.
    expect(refreshedFitnessFile?.mapImageEmailPath).toBeUndefined()
    expect(mockDeleteMediaFile).toHaveBeenCalledWith(database, oldEmailMapPath)

    const oldMedia = await database.getMediaByIdForAccount({
      mediaId: oldMediaId,
      accountId: actor.account!.id
    })
    expect(oldMedia).toBeNull()

    const refreshedStatus = (await database.getStatus({
      statusId,
      withReplies: false
    })) as StatusNote
    const mapAttachments = refreshedStatus?.attachments.filter(
      (attachment) => attachment.name === 'Activity route map'
    )
    expect(mapAttachments).toHaveLength(0)
  })

  it('keeps the map pointer and records a reason when a hidden route cannot be removed', async () => {
    const { statusId, fitnessFileId } = await setupStatusWithOldMap()

    // The privacy case this job exists for: the whole route is hidden now, so
    // the existing map — the one showing that route — has to go.
    mockParseFitnessFile.mockResolvedValueOnce({
      coordinates: [],
      trackPoints: [],
      totalDistanceMeters: 0,
      totalDurationSeconds: 600,
      activityType: 'running'
    })
    vi.spyOn(database, 'deleteAttachmentsByIds').mockRejectedValueOnce(
      new Error('attachment delete failed')
    )

    await regenerateFitnessMapsJob(database, {
      id: 'job-regenerate-hidden-route-cleanup-failure',
      name: REGENERATE_FITNESS_MAPS_JOB_NAME,
      data: { actorId: actor.id, fitnessFileIds: [fitnessFileId] }
    })

    // Dropping the pointer while the attachment survives would leave that route
    // on a public post with nothing able to identify it again; the recorded
    // reason is what offers the owner the retry that re-attempts the removal.
    const refreshed = await database.getFitnessFile({ id: fitnessFileId })
    expect(refreshed).toMatchObject({
      processingStatus: 'completed',
      mapImagePath: 'medias/old-route-map.webp',
      mapError: 'Failed to remove the route map'
    })

    const status = (await database.getStatus({
      statusId,
      withReplies: false
    })) as StatusNote
    expect(
      status?.attachments.filter(
        (attachment) => attachment.name === 'Activity route map'
      )
    ).toHaveLength(1)
  })

  describe('the edit other servers apply the new map from', () => {
    const run = (id: string, fitnessFileIds: string[]) =>
      regenerateFitnessMapsJob(database, {
        id,
        name: REGENERATE_FITNESS_MAPS_JOB_NAME,
        data: { actorId: actor.id, fitnessFileIds }
      })
    const readNote = async (statusId: string) =>
      (await database.getStatus({ statusId, withReplies: false })) as StatusNote
    const getUpdated = (status: Status) =>
      (buildUpdateNoteActivity({ status })?.object as { updated: string })
        .updated
    const hideRoute = () =>
      mockParseFitnessFile.mockResolvedValueOnce({
        coordinates: [],
        trackPoints: [],
        totalDistanceMeters: 0,
        totalDurationSeconds: 600,
        activityType: 'running'
      })

    it('is newer than the last version, keeps the old map out of the history and is recorded once across a retry', async () => {
      const { statusId, fitnessFileId } = await setupStatusWithOldMap()
      await database.createAttachment({
        actorId: actor.id,
        statusId,
        mediaType: 'image/jpeg',
        url: 'https://llun.test/api/v1/files/medias/ride-photo.jpg',
        name: 'Strava photo p1'
      })
      const before = await readNote(statusId)
      const photo = before.attachments.filter(
        (attachment) => !attachment.isRouteMap
      )
      expect(photo).toHaveLength(1)
      // NoQueue builds the Update as it is queued.
      let queuedUpdated = ''
      vi.mocked(getQueue().publish).mockImplementationOnce(async () => {
        queuedUpdated = getUpdated(await readNote(statusId))
      })

      await run('job-edit', [fitnessFileId])

      const after = await readNote(statusId)
      expect(queuedUpdated).toBe(getUpdated(after))
      expect(getUpdated(after) > getUpdated(before)).toBe(true)
      const history = await database.getStatusEditHistory({ statusId })
      expect(history).toHaveLength(1)
      expect(history[0]).toMatchObject({
        text: 'Old route map',
        attachments: [expect.objectContaining({ id: photo[0].id })],
        supersededAt: after.updatedAt
      })

      await run('job-edit', [fitnessFileId])

      expect(await database.getStatusEditHistory({ statusId })).toHaveLength(1)
      expect((await readNote(statusId)).updatedAt).toBe(after.updatedAt)

      // A later regeneration is an edit of its own.
      await run('job-edit-again', [fitnessFileId])

      expect(await database.getStatusEditHistory({ statusId })).toHaveLength(2)
    })

    it('is recorded when a hidden route takes the map away', async () => {
      const { statusId, fitnessFileId } = await setupStatusWithOldMap()
      const before = await readNote(statusId)
      hideRoute()

      await run('job-edit-hidden', [fitnessFileId])

      const after = await readNote(statusId)
      expect(after.attachments).toEqual([])
      expect(getUpdated(after) > getUpdated(before)).toBe(true)
      const history = await database.getStatusEditHistory({ statusId })
      expect(history).toHaveLength(1)
      expect(JSON.stringify(history)).not.toContain('old-route-map')
    })

    it('is neither recorded nor sent for a post imported without being sent', async () => {
      const { statusId, fitnessFileId } = await setupStatusWithOldMap({
        createdUnsent: true
      })

      await run('job-edit-unsent', [fitnessFileId])

      const [map] = (await readNote(statusId)).attachments
      expect(map.url).toContain('new-route-map')
      expect(await database.getStatusEditHistory({ statusId })).toEqual([])
      expect(getQueue().publish).not.toHaveBeenCalled()
      expect(
        (await database.getFitnessFile({ id: fitnessFileId }))?.mapError
      ).toBeUndefined()

      // Another server fetched it meanwhile.
      await database.clearStatusCreatedUnsent({ statusId })
      await run('job-edit-fetched', [fitnessFileId])

      expect(getQueue().publish).toHaveBeenCalledTimes(1)
    })

    it('is recorded and sent by the next run when this one stopped after removing the map', async () => {
      const { statusId, fitnessFileId } = await setupStatusWithOldMap()
      // The state such a run leaves: no map, no revision, the Update owed.
      const [map] = (await readNote(statusId)).attachments
      await database.deleteAttachmentsByIds({ attachmentIds: [map.id] })
      await database.updateFitnessFileActivityData(fitnessFileId, {
        mapImagePath: null,
        hasMapData: false
      })
      await database.setStatusRouteMapUpdateOwed({ statusId, owed: true })
      const before = await readNote(statusId)
      hideRoute()

      await run('job-edit-owed', [fitnessFileId])

      expect(getQueue().publish).toHaveBeenCalledTimes(1)
      expect(getUpdated(await readNote(statusId)) > getUpdated(before)).toBe(
        true
      )
      expect(await readNote(statusId)).not.toHaveProperty('routeMapUpdateOwed')
    })

    it('is owed before a new map is added', async () => {
      const { statusId, fitnessFileId } = await setupStatusWithOldMap()
      const createAttachment = database.createAttachment.bind(database)
      let owed: unknown
      vi.spyOn(database, 'createAttachment').mockImplementationOnce(
        async (params) => {
          owed = await readNote(statusId)
          return createAttachment(params)
        }
      )

      await run('job-edit-add-order', [fitnessFileId])

      expect(owed).toHaveProperty('routeMapUpdateOwed', true)
      expect(await readNote(statusId)).not.toHaveProperty('routeMapUpdateOwed')
    })

    it.each([
      { kind: 'a hidden route', isPrimary: true },
      { kind: 'the stray map of a second recording', isPrimary: false }
    ])(
      'is owed before $kind goes, and sent once it is gone',
      async ({ isPrimary }) => {
        const { statusId, fitnessFileId } = await setupStatusWithOldMap()
        const getFitnessFile = database.getFitnessFile.bind(database)
        const spy = vi
          .spyOn(database, 'getFitnessFile')
          .mockImplementation(async ({ id }) => {
            const file = await getFitnessFile({ id })
            return file && { ...file, isPrimary }
          })
        hideRoute()
        let owed: unknown
        const deleteAttachments = vi
          .spyOn(database, 'deleteAttachmentsByIds')
          .mockImplementationOnce(async () => {
            owed = await readNote(statusId)
            throw new Error('worker died')
          })

        await run('job-edit-order', [fitnessFileId])
        deleteAttachments.mockRestore()

        expect(owed).toHaveProperty('routeMapUpdateOwed', true)
        expect(getQueue().publish).not.toHaveBeenCalled()

        mockParseFitnessFile.mockReset()
        hideRoute()
        await run('job-edit-order-again', [fitnessFileId])
        spy.mockRestore()

        expect((await readNote(statusId)).attachments).toEqual([])
        expect(getQueue().publish).toHaveBeenCalledTimes(1)
      }
    )

    it('is sent on the redelivery for the stray map of a second recording', async () => {
      const { fitnessFileId } = await setupStatusWithOldMap()
      const getFitnessFile = database.getFitnessFile.bind(database)
      const spy = vi
        .spyOn(database, 'getFitnessFile')
        .mockImplementation(async ({ id }) => {
          const file = await getFitnessFile({ id })
          return file && { ...file, isPrimary: false }
        })
      vi.mocked(getQueue().publish).mockRejectedValueOnce(
        new Error('queue down')
      )
      await expect(run('job-edit-stray', [fitnessFileId])).rejects.toThrow(
        'queue down'
      )
      vi.mocked(getQueue().publish).mockClear()

      await run('job-edit-stray', [fitnessFileId])
      spy.mockRestore()

      expect(getQueue().publish).toHaveBeenCalledTimes(1)
    })

    it('goes out on the next run when a hidden route left no map and the queue failed', async () => {
      const { statusId, fitnessFileId } = await setupStatusWithOldMap()
      vi.mocked(getQueue().publish).mockRejectedValueOnce(
        new Error('queue down')
      )
      hideRoute()
      await expect(run('job-edit-queue', [fitnessFileId])).rejects.toThrow(
        'queue down'
      )
      expect(await readNote(statusId)).toHaveProperty(
        'fitness.mapFailure',
        'not-sent'
      )
      vi.mocked(getQueue().publish).mockClear()

      hideRoute()
      await run('job-edit-queue-again', [fitnessFileId])

      expect(getQueue().publish).toHaveBeenCalledTimes(1)
      expect(
        (await database.getFitnessFile({ id: fitnessFileId }))?.mapError
      ).toBeUndefined()
      expect((await readNote(statusId)).attachments).toEqual([])
    })

    it('is one edit for a post with several files', async () => {
      const { statusId, entries } = await setupStatusWithMultipleOldMaps()

      await run(
        'job-edit-multi',
        entries.map((entry) => entry.fitnessFileId)
      )

      const history = await database.getStatusEditHistory({ statusId })
      expect(history).toHaveLength(1)
      expect(history[0].attachments).toEqual([])
    })

    it('is sent and still owed when one map changed and another could not go', async () => {
      const { statusId, entries } = await setupStatusWithMultipleOldMaps()
      await database.updateFitnessFilePrimary(entries[1].fitnessFileId, false)
      const [main, stray] = entries.map((entry) => entry.fitnessFileId)
      const deleteAttachments = database.deleteAttachmentsByIds.bind(database)
      const spy = vi
        .spyOn(database, 'deleteAttachmentsByIds')
        .mockImplementationOnce(deleteAttachments)
        .mockRejectedValueOnce(new Error('database gone'))

      await run('job-edit-partly', [main, stray])
      spy.mockRestore()

      expect(getQueue().publish).toHaveBeenCalledTimes(1)
      expect(await readNote(statusId)).toHaveProperty(
        'routeMapUpdateOwed',
        true
      )

      await run('job-edit-rest', [stray])

      expect(getQueue().publish).toHaveBeenCalledTimes(2)
      expect((await readNote(statusId)).attachments).toHaveLength(1)
      expect(await readNote(statusId)).not.toHaveProperty('routeMapUpdateOwed')
    })

    it('is not recorded when the maps did not change', async () => {
      const { statusId, fitnessFileId } = await setupStatusWithOldMap()
      const before = await readNote(statusId)
      mockGenerateMapImage.mockRejectedValueOnce(new Error('tiles down'))

      await run('job-edit-failed', [fitnessFileId])

      hideRoute()
      vi.spyOn(database, 'deleteAttachmentsByIds').mockRejectedValueOnce(
        new Error('attachment delete failed')
      )
      await run('job-edit-not-removed', [fitnessFileId])

      expect((await readNote(statusId)).updatedAt).toBe(before.updatedAt)
      expect(await database.getStatusEditHistory({ statusId })).toEqual([])
    })
  })

  it('heals a non-primary file by removing its stray map instead of regenerating', async () => {
    const { statusId, entries } = await setupStatusWithMultipleOldMaps()
    const primaryEntry = entries[0]
    const nonPrimaryEntry = entries[1]

    // A status carries at most one route map, owned by its primary file. The
    // second device of a merged same-ride post is non-primary and must not
    // keep its own map, otherwise the post renders duplicate images.
    await database.updateFitnessFilePrimary(
      nonPrimaryEntry.fitnessFileId,
      false
    )
    // This file is not supposed to own a map, so a reason recorded when it
    // tried is not a pending problem — left behind it makes the status look
    // permanently retriable.
    await database.updateFitnessFileActivityData(
      nonPrimaryEntry.fitnessFileId,
      { mapError: 'tile server down' }
    )

    await regenerateFitnessMapsJob(database, {
      id: 'job-regenerate-non-primary',
      name: REGENERATE_FITNESS_MAPS_JOB_NAME,
      data: {
        actorId: actor.id,
        fitnessFileIds: [nonPrimaryEntry.fitnessFileId]
      }
    })

    // The non-primary file is never regenerated.
    expect(mockGenerateMapImage).not.toHaveBeenCalled()

    const refreshedNonPrimary = await database.getFitnessFile({
      id: nonPrimaryEntry.fitnessFileId
    })
    expect(refreshedNonPrimary?.hasMapData).toBe(false)
    expect(refreshedNonPrimary?.mapImagePath).toBeUndefined()
    expect(refreshedNonPrimary?.processingStatus).toBe('completed')
    expect(refreshedNonPrimary?.mapError).toBeUndefined()

    // The stray map's email copy goes with it: it has no `medias` row, so the
    // fitness file was its only reference.
    expect(refreshedNonPrimary?.mapImageEmailPath).toBeUndefined()
    expect(mockDeleteMediaFile).toHaveBeenCalledWith(
      database,
      nonPrimaryEntry.oldEmailMapPath
    )

    // Its stray map media is deleted, while the primary file's map is left
    // untouched.
    const removedMedia = await database.getMediaByIdForAccount({
      mediaId: nonPrimaryEntry.oldMediaId,
      accountId: actor.account!.id
    })
    expect(removedMedia).toBeNull()
    const primaryMedia = await database.getMediaByIdForAccount({
      mediaId: primaryEntry.oldMediaId,
      accountId: actor.account!.id
    })
    expect(primaryMedia).toBeTruthy()

    const refreshedStatus = (await database.getStatus({
      statusId,
      withReplies: false
    })) as StatusNote
    const mapAttachments = refreshedStatus?.attachments.filter((attachment) => {
      return attachment.name === 'Activity route map'
    })
    expect(mapAttachments).toHaveLength(1)
    expect(mapAttachments?.[0]?.url).toContain(
      `old-route-map-${statusId.split('/').pop()}-1.webp`
    )
  })

  it('keeps regenerated maps for other fitness files on the same status', async () => {
    const { statusId, entries } = await setupStatusWithMultipleOldMaps()

    mockSaveMedia
      .mockResolvedValueOnce({
        id: '9111',
        type: 'image',
        mime_type: 'image/webp',
        url: 'https://llun.test/api/v1/files/medias/new-route-map-1.webp',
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
        description: 'Route map 1',
        blurhash: null
      })
      .mockResolvedValueOnce({
        id: '9112',
        type: 'image',
        mime_type: 'image/webp',
        url: 'https://llun.test/api/v1/files/medias/new-route-map-2.webp',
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
        description: 'Route map 2',
        blurhash: null
      })

    await regenerateFitnessMapsJob(database, {
      id: 'job-regenerate-multi-status',
      name: REGENERATE_FITNESS_MAPS_JOB_NAME,
      data: {
        actorId: actor.id,
        fitnessFileIds: entries.map((entry) => entry.fitnessFileId)
      }
    })

    const refreshedStatus = (await database.getStatus({
      statusId,
      withReplies: false
    })) as StatusNote
    const mapAttachments = refreshedStatus?.attachments.filter((attachment) => {
      return attachment.name === 'Activity route map'
    })

    expect(mapAttachments).toHaveLength(2)
    expect(mapAttachments?.map((item) => item.url)).toEqual(
      expect.arrayContaining([
        'https://llun.test/api/v1/files/medias/new-route-map-1.webp',
        'https://llun.test/api/v1/files/medias/new-route-map-2.webp'
      ])
    )

    await Promise.all(
      entries.map(async (entry) => {
        const oldMedia = await database.getMediaByIdForAccount({
          mediaId: entry.oldMediaId,
          accountId: actor.account!.id
        })
        expect(oldMedia).toBeNull()
      })
    )
  })

  describe('route map description', () => {
    const setFitnessGeneralSettings = async (settings: {
      generateRouteDescription?: boolean
    }) => {
      const existing = await database.getFitnessSettings({
        actorId: actor.id,
        serviceType: 'general'
      })
      if (existing) {
        await database.updateFitnessSettings({ id: existing.id, ...settings })
        return existing.id
      }
      const created = await database.createFitnessSettings({
        actorId: actor.id,
        serviceType: 'general',
        generateRouteDescription: settings.generateRouteDescription ?? false
      })
      return created.id
    }

    it('generates route map description using LLM when altText is configured and user enabled it', async () => {
      await setFitnessGeneralSettings({ generateRouteDescription: true })
      try {
        const { fitnessFileId, statusId } = await setupStatusWithOldMap()

        vi.mocked(generateRouteAltText).mockResolvedValueOnce(
          'A scenic 10km mountain loop.'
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
          await regenerateFitnessMapsJob(database, {
            id: 'job-regen-alt-text-success',
            name: REGENERATE_FITNESS_MAPS_JOB_NAME,
            data: { actorId: actor.id, fitnessFileIds: [fitnessFileId] }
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
            description: 'A scenic 10km mountain loop.'
          }),
          // The server drew it, so it is not looked up, and its lines are
          // kept crisp with 4:4:4 chroma.
          { skipUploadCheck: true, jpegChromaSubsampling: '4:4:4' }
        )

        const attachments = await database.getAttachments({ statusId })
        expect(
          attachments.some(
            (attachment) => attachment.name === 'Activity route map'
          )
        ).toBe(true)
      } finally {
        await setFitnessGeneralSettings({ generateRouteDescription: false })
      }
    })

    it('stores route map without description when generateRouteDescription is disabled despite altText being configured', async () => {
      await setFitnessGeneralSettings({ generateRouteDescription: false })
      const { fitnessFileId } = await setupStatusWithOldMap()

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
        await regenerateFitnessMapsJob(database, {
          id: 'job-regen-alt-text-user-disabled',
          name: REGENERATE_FITNESS_MAPS_JOB_NAME,
          data: { actorId: actor.id, fitnessFileIds: [fitnessFileId] }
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
      const { fitnessFileId } = await setupStatusWithOldMap()

      await regenerateFitnessMapsJob(database, {
        id: 'job-regen-alt-text-no-config',
        name: REGENERATE_FITNESS_MAPS_JOB_NAME,
        data: { actorId: actor.id, fitnessFileIds: [fitnessFileId] }
      })

      expect(generateRouteAltText).not.toHaveBeenCalled()
      const saveMediaCall = mockSaveMedia.mock.calls.find(
        ([, , media]) => media.file.name === `${fitnessFileId}-route-map.png`
      )
      expect(saveMediaCall).toBeDefined()
      expect(saveMediaCall?.[2]?.description).toBeUndefined()
    })

    it('stores route map without description when route alt text generation returns null', async () => {
      await setFitnessGeneralSettings({ generateRouteDescription: true })
      try {
        const { fitnessFileId } = await setupStatusWithOldMap()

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
          await regenerateFitnessMapsJob(database, {
            id: 'job-regen-alt-text-null',
            name: REGENERATE_FITNESS_MAPS_JOB_NAME,
            data: { actorId: actor.id, fitnessFileIds: [fitnessFileId] }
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
        await setFitnessGeneralSettings({ generateRouteDescription: false })
      }
    })
  })
})
