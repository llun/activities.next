import { buildUpdateNoteActivity } from '@/lib/activities'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { Database } from '@/lib/database/types'
import {
  RECHECK_STRAVA_ACTIVITY_PHOTOS_JOB_NAME,
  SEND_UPDATE_NOTE_JOB_NAME
} from '@/lib/jobs/names'
import { recheckStravaActivityPhotosJob } from '@/lib/jobs/recheckStravaActivityPhotosJob'
import { saveMedia } from '@/lib/services/medias/index'
import { JobMessage } from '@/lib/services/queue/type'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID } from '@/lib/stub/seed/actor1'
import { Status, StatusNote } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

import {
  createMockStravaDatabase,
  mockGetQueue,
  mockGetStravaActivity,
  mockGetStravaActivityPhotos,
  mockGetValidStravaAccessToken,
  mockSaveMedia,
  resetStravaImportMocks
} from './importStravaActivityJob.testUtils'

// resetStravaImportMocks seeds these, so they are mocked here too.
vi.mock('@/lib/services/fitness-files', async () => ({
  saveFitnessFile: vi.fn()
}))

vi.mock('@/lib/jobs/importFitnessFilesJob', async () => ({
  importFitnessFiles: vi.fn()
}))

vi.mock('@/lib/services/timelines', async () => ({
  addStatusToTimelines: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('@/lib/services/medias/index', async () => ({
  saveMedia: vi.fn()
}))

vi.mock('@/lib/services/strava/activity', async () => {
  const actual = await vi.importActual('@/lib/services/strava/activity')
  return {
    ...actual,
    buildGpxFromStravaStreams: vi.fn(),
    buildTcxFromStravaStreams: vi.fn(),
    getStravaActivity: vi.fn(),
    getStravaActivityPhotos: vi.fn(),
    getStravaActivityStreams: vi.fn(),
    getStravaAthleteId: vi.fn(),
    getValidStravaAccessToken: vi.fn()
  }
})

vi.mock('@/lib/services/queue', async () => ({
  getQueue: vi.fn().mockReturnValue({
    publish: vi.fn().mockResolvedValue(undefined)
  })
}))

vi.mock('@/lib/utils/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))

const photo = (id: string) => ({
  id,
  url: `https://images.example.com/${id}.jpg`
})

const publishedMessages = (name: string): JobMessage[] =>
  (mockGetQueue().publish as jest.Mock).mock.calls
    .map(([message]) => message as JobMessage)
    .filter((message) => message.name === name)

describe('recheckStravaActivityPhotosJob', () => {
  const database = createMockStravaDatabase()
  let fetchSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    resetStravaImportMocks(database)
    database.getStatus.mockResolvedValue({
      id: 'status-1',
      actorId: 'actor-1',
      type: 'Note',
      text: 'Ride'
    } as never)
    database.getFitnessFilesByStatus.mockResolvedValue([
      { id: 'new-file', isPrimary: true, processingStatus: 'completed' }
    ] as never)
    fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(() =>
      Promise.resolve(
        new Response(Buffer.from('jpg'), {
          headers: { 'content-type': 'image/jpeg', 'content-length': '3' }
        })
      )
    )
  })

  afterEach(() => {
    fetchSpy.mockRestore()
  })

  const runRecheck = (data: Record<string, unknown> = {}) =>
    recheckStravaActivityPhotosJob(database as unknown as Database, {
      id: 'recheck-job',
      name: RECHECK_STRAVA_ACTIVITY_PHOTOS_JOB_NAME,
      data: {
        actorId: 'actor-1',
        statusId: 'status-1',
        stravaActivityId: '123',
        seenPhotoIds: [],
        publishSendNote: true,
        attempt: 0,
        ...data
      }
    })

  it('attaches late photos, sends an Update and queues the next check', async () => {
    mockGetStravaActivityPhotos.mockResolvedValueOnce([
      photo('p1'),
      photo('p2')
    ] as never)

    await runRecheck({ seenPhotoIds: ['p1'] })

    // p1 was on the status once and is gone now: the owner removed it.
    expect(database.createAttachment).toHaveBeenCalledTimes(1)
    expect(database.createAttachment).toHaveBeenCalledWith(
      expect.objectContaining({
        statusId: 'status-1',
        name: 'Morning Run'
      })
    )
    expect(mockSaveMedia.mock.calls[0][2].file.name).toBe('strava-123-p2.jpg')
    expect(publishedMessages(SEND_UPDATE_NOTE_JOB_NAME)).toEqual([
      expect.objectContaining({
        data: { actorId: 'actor-1', statusId: 'status-1' }
      })
    ])
    const next = publishedMessages(RECHECK_STRAVA_ACTIVITY_PHOTOS_JOB_NAME)
    expect(next).toHaveLength(1)
    expect(next[0].delaySeconds).toBe(3000)
    expect(next[0].data).toMatchObject({
      attempt: 1,
      seenPhotoIds: ['p1', 'p2']
    })
  })

  it('keeps the Strava photos on a post to four, counting removed ones', async () => {
    mockGetStravaActivityPhotos.mockResolvedValueOnce(
      ['p4', 'p5', 'p6'].map(photo) as never
    )

    await runRecheck({ seenPhotoIds: ['p1', 'p2', 'p3'] })

    expect(database.createAttachment).toHaveBeenCalledTimes(1)
    expect(database.createAttachment).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Morning Run' })
    )
    expect(mockSaveMedia.mock.calls[0][2].file.name).toBe('strava-123-p4.jpg')
    // The cap is spent, so there is nothing left to look for.
    expect(
      publishedMessages(RECHECK_STRAVA_ACTIVITY_PHOTOS_JOB_NAME)
    ).toHaveLength(0)
  })

  it('adds nothing once the account is read-only', async () => {
    database.getActorFromId.mockResolvedValue({
      id: 'actor-1',
      username: 'testuser',
      domain: 'llun.test',
      account: { id: 'account-1' }
    } as never)
    Object.assign(database, {
      getBillingSubscription: vi.fn().mockResolvedValue({
        plan: 'shared',
        status: 'canceled',
        lapsedAt: Date.now() - 20 * 24 * 60 * 60 * 1000
      })
    })

    await runRecheck()

    expect(mockGetStravaActivityPhotos).not.toHaveBeenCalled()
    expect(database.createAttachment).not.toHaveBeenCalled()
  })

  it('skips photos Strava gives no id', async () => {
    mockGetStravaActivityPhotos.mockResolvedValueOnce([
      { id: undefined, url: 'https://images.example.com/anonymous.jpg' }
    ] as never)

    await runRecheck()

    expect(database.createAttachment).not.toHaveBeenCalled()
  })

  it.each([
    {
      description: 'nothing was attached',
      photos: [],
      data: {},
      setup: (): void => {}
    },
    {
      description: 'the import withheld it',
      photos: [photo('p2')],
      data: { publishSendNote: false },
      setup: (): void => {}
    },
    {
      description: 'the account moved since the import',
      photos: [photo('p2')],
      data: {},
      setup: (): void => {
        database.getActorFromId.mockResolvedValue({
          id: 'actor-1',
          username: 'testuser',
          domain: 'llun.test',
          movedTo: 'https://other.test/users/testuser'
        } as never)
      }
    },
    {
      description: 'the primary file has not finished processing',
      photos: [photo('p2')],
      data: {},
      setup: (): void => {
        database.getFitnessFilesByStatus.mockResolvedValue([
          { id: 'new-file', isPrimary: true, processingStatus: 'failed' },
          { id: 'other-file', isPrimary: false, processingStatus: 'completed' }
        ] as never)
      }
    }
  ])('sends no Update when $description', async ({ photos, data, setup }) => {
    setup()
    mockGetStravaActivityPhotos.mockResolvedValueOnce(photos as never)

    await runRecheck(data)

    expect(database.createAttachment).toHaveBeenCalledTimes(photos.length)
    expect(publishedMessages(SEND_UPDATE_NOTE_JOB_NAME)).toHaveLength(0)
  })

  it('stops after the last scheduled check', async () => {
    mockGetStravaActivityPhotos.mockResolvedValueOnce([])

    await runRecheck({ attempt: 1 })

    expect(
      publishedMessages(RECHECK_STRAVA_ACTIVITY_PHOTOS_JOB_NAME)
    ).toHaveLength(0)
  })

  it('still queues the next check when Strava fails', async () => {
    mockGetStravaActivity.mockRejectedValueOnce(new Error('Strava 500'))

    await runRecheck()

    expect(database.createAttachment).not.toHaveBeenCalled()
    expect(
      publishedMessages(RECHECK_STRAVA_ACTIVITY_PHOTOS_JOB_NAME)
    ).toHaveLength(1)
  })

  it.each([
    {
      description: 'the status was deleted',
      setup: (): void => {
        database.getStatus.mockResolvedValue(null)
      }
    },
    {
      description: 'the status belongs to another actor',
      setup: (): void => {
        database.getStatus.mockResolvedValue({
          id: 'status-1',
          actorId: 'actor-2',
          type: 'Note',
          text: ''
        } as never)
      }
    },
    {
      description: 'Strava was disconnected',
      setup: (): void => {
        database.getFitnessSettings.mockResolvedValue(null)
      }
    },
    {
      description: 'the Strava token is gone',
      setup: (): void => {
        mockGetValidStravaAccessToken.mockResolvedValue(null)
      }
    }
  ])('skips quietly when $description', async ({ setup }) => {
    setup()

    await runRecheck()

    expect(mockGetStravaActivity).not.toHaveBeenCalled()
    expect(database.createAttachment).not.toHaveBeenCalled()
    expect(mockGetQueue().publish).not.toHaveBeenCalled()
  })
})

describe('recheckStravaActivityPhotosJob on a stored post', () => {
  const { database, prepare } = createTestDatabase()
  let fetchSpy: ReturnType<typeof vi.spyOn>
  let postCount = 0

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    await database.createFitnessSettings({
      actorId: ACTOR1_ID,
      serviceType: 'strava',
      accessToken: 'access-token'
    })
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(() => {
    resetStravaImportMocks(createMockStravaDatabase())
    let mediaId = 9300
    vi.mocked(saveMedia).mockImplementation(async () => {
      mediaId += 1
      return {
        // Numeric: attachments.mediaId is an integer column on PostgreSQL.
        id: String(mediaId),
        mime_type: 'image/jpeg',
        url: `https://llun.test/api/v1/files/medias/late-${mediaId}.jpg`,
        meta: { original: { width: 640, height: 480 } }
      } as never
    })
    fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(() =>
      Promise.resolve(
        new Response(Buffer.from('jpg'), {
          headers: { 'content-type': 'image/jpeg', 'content-length': '3' }
        })
      )
    )
  })

  afterEach(() => {
    fetchSpy.mockRestore()
  })

  const setupRide = async (processingStatus: 'completed' | 'processing') => {
    postCount += 1
    const statusId = `${ACTOR1_ID}/statuses/late-photos-${postCount}`
    await database.createNote({
      id: statusId,
      url: statusId,
      actorId: ACTOR1_ID,
      text: 'Ride',
      summary: null,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [`${ACTOR1_ID}/followers`],
      reply: ''
    })
    await database.createAttachment({
      actorId: ACTOR1_ID,
      statusId,
      mediaType: 'image/jpeg',
      url: 'https://llun.test/api/v1/files/medias/map.jpg',
      name: 'Activity route map',
      isRouteMap: true
    })
    const file = await database.createFitnessFile({
      actorId: ACTOR1_ID,
      statusId,
      path: `fitness/late-${postCount}.fit`,
      fileName: `late-${postCount}.fit`,
      fileType: 'fit',
      mimeType: 'application/vnd.ant.fit',
      bytes: 1
    })
    await database.updateFitnessFileProcessingStatus(file!.id, processingStatus)
    return statusId
  }

  const runRecheck = (statusId: string) =>
    recheckStravaActivityPhotosJob(database, {
      id: `recheck-${statusId}`,
      name: RECHECK_STRAVA_ACTIVITY_PHOTOS_JOB_NAME,
      data: {
        actorId: ACTOR1_ID,
        statusId,
        stravaActivityId: '123',
        seenPhotoIds: [],
        publishSendNote: true,
        attempt: 0
      }
    })

  const readNote = async (statusId: string) =>
    (await database.getStatus({ statusId, withReplies: false })) as StatusNote
  const getUpdated = (status: Status) =>
    (buildUpdateNoteActivity({ status })?.object as { updated: string }).updated

  it('sends late photos as a newer edit, and a later check changes nothing', async () => {
    const statusId = await setupRide('completed')
    const before = await readNote(statusId)
    mockGetStravaActivityPhotos.mockResolvedValue([
      photo('p1'),
      photo('p2')
    ] as never)
    // NoQueue builds the Update as it is queued.
    let queuedUpdated = ''
    vi.mocked(mockGetQueue().publish).mockImplementationOnce(async () => {
      queuedUpdated = getUpdated(await readNote(statusId))
    })

    await runRecheck(statusId)

    const after = await readNote(statusId)
    expect(after.attachments).toHaveLength(3)
    expect(queuedUpdated).toBe(getUpdated(after))
    expect(getUpdated(after) > getUpdated(before)).toBe(true)
    expect(publishedMessages(SEND_UPDATE_NOTE_JOB_NAME)).toHaveLength(1)
    const history = await database.getStatusEditHistory({ statusId })
    expect(history).toHaveLength(1)
    expect(history[0]).toMatchObject({
      text: 'Ride',
      // The route map, the only earlier media, stays out of the history.
      attachments: [],
      supersededAt: after.updatedAt
    })

    await runRecheck(statusId)

    expect(await database.getStatusEditHistory({ statusId })).toHaveLength(1)
    expect((await readNote(statusId)).updatedAt).toBe(after.updatedAt)
  })

  it.each([
    {
      description: 'nothing was attached',
      processingStatus: 'completed' as const,
      photos: []
    },
    {
      description: 'the Create is still to come',
      processingStatus: 'processing' as const,
      photos: [photo('p1')]
    }
  ])(
    'records no edit when $description',
    async ({ processingStatus, photos }) => {
      const statusId = await setupRide(processingStatus)
      const before = await readNote(statusId)
      mockGetStravaActivityPhotos.mockResolvedValue(photos as never)

      await runRecheck(statusId)

      const after = await readNote(statusId)
      expect(after.attachments).toHaveLength(1 + photos.length)
      expect(after.updatedAt).toBe(before.updatedAt)
      expect(await database.getStatusEditHistory({ statusId })).toEqual([])
    }
  )

  it('records what another job attached while the photos downloaded', async () => {
    const statusId = await setupRide('completed')
    mockGetStravaActivityPhotos.mockResolvedValue([photo('p1')] as never)
    fetchSpy.mockImplementationOnce(async () => {
      await database.createAttachment({
        actorId: ACTOR1_ID,
        statusId,
        mediaType: 'image/jpeg',
        url: 'https://llun.test/api/v1/files/medias/meanwhile.jpg',
        name: 'Attached meanwhile'
      })
      return new Response(Buffer.from('jpg'), {
        headers: { 'content-type': 'image/jpeg', 'content-length': '3' }
      })
    })

    await runRecheck(statusId)

    const [revision] = await database.getStatusEditHistory({ statusId })
    expect(revision.attachments?.map(({ name }) => name)).toEqual([
      'Attached meanwhile'
    ])
  })

  it('keeps the photos and sends the Update when the edit cannot be recorded', async () => {
    const statusId = await setupRide('completed')
    mockGetStravaActivityPhotos.mockResolvedValue([photo('p1')] as never)
    const append = vi
      .spyOn(database, 'appendStatusHistory')
      .mockRejectedValueOnce(new Error('database is locked'))

    await runRecheck(statusId)

    append.mockRestore()
    expect((await readNote(statusId)).attachments).toHaveLength(2)
    expect(publishedMessages(SEND_UPDATE_NOTE_JOB_NAME)).toHaveLength(1)
  })
})
