import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { DUPLICATE_RECORDING_IMPORT_ERROR } from '@/lib/jobs/fitnessImportOverlap'
import {
  importFitnessFiles,
  importFitnessFilesJob
} from '@/lib/jobs/importFitnessFilesJob'
import { IMPORT_FITNESS_FILES_JOB_NAME } from '@/lib/jobs/names'
import { getFitnessFileBuffer } from '@/lib/services/fitness-files'
import { withImportLock } from '@/lib/services/fitness-files/importLock'
import type { FitnessActivityData } from '@/lib/services/fitness-files/parseFitnessFile'
import { parseFitnessFile } from '@/lib/services/fitness-files/parseFitnessFile'
import { deleteMediaFile } from '@/lib/services/medias'
import { seedDatabase } from '@/lib/stub/database'
import { seedActor1 } from '@/lib/stub/seed/actor1'
import { Actor } from '@/lib/types/domain/actor'

import { createImportFileHelpers } from './importFitnessFilesJob.testUtils'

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

vi.mock('@/lib/services/fitness-files/importLock', async () => {
  const actual = await vi.importActual<
    typeof import('@/lib/services/fitness-files/importLock')
  >('@/lib/services/fitness-files/importLock')
  return { ...actual, withImportLock: vi.fn(actual.withImportLock) }
})

vi.mock('@/lib/services/medias', () => ({
  deleteMediaFile: vi.fn()
}))

const mockGetFitnessFileBuffer = getFitnessFileBuffer as jest.MockedFunction<
  typeof getFitnessFileBuffer
>
const mockParseFitnessFile = parseFitnessFile as jest.MockedFunction<
  typeof parseFitnessFile
>
const mockDeleteMediaFile = deleteMediaFile as jest.MockedFunction<
  typeof deleteMediaFile
>

const route = [
  { lat: 13.7563, lng: 100.5018 },
  { lat: 13.76, lng: 100.505 }
]
const ride = (startTime: string, totalDurationSeconds = 3_600) =>
  ({
    coordinates: route,
    trackPoints: [],
    totalDistanceMeters: 30_000,
    totalDurationSeconds,
    startTime: new Date(startTime),
    deviceManufacturer: 'garmin',
    deviceName: 'Edge 1050'
  }) satisfies FitnessActivityData

describe('importFitnessFiles with matchExistingPosts', () => {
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
    mockGetFitnessFileBuffer.mockResolvedValue(
      Buffer.from('fitness-file-bytes')
    )
    mockDeleteMediaFile.mockResolvedValue(true)
  })

  const { createFitnessFile } = createImportFileHelpers(database, () => actor)

  const importOne = async ({
    name,
    activity,
    matchExistingPosts
  }: {
    name: string
    activity: FitnessActivityData
    matchExistingPosts?: boolean
  }) => {
    const file = await createFitnessFile('fit', `fitness/${name}.fit`, name)
    mockParseFitnessFile.mockResolvedValueOnce(activity)
    const groups = await importFitnessFiles(database, {
      actorId: actor.id,
      batchId: name,
      fitnessFileIds: [file!.id],
      visibility: 'public',
      matchExistingPosts
    })
    return { fileId: file!.id, statusId: groups[0]?.statusId }
  }

  const fileStatusId = async (fileId: string) =>
    (await database.getFitnessFile({ id: fileId }))?.statusId

  it('adds an overlapping recording to the existing post as a secondary', async () => {
    const existing = await importOne({
      name: 'match-existing-post',
      activity: ride('2026-11-01T07:00:00.000Z')
    })
    const statusBefore = await database.getStatus({
      statusId: existing.statusId!,
      withReplies: false
    })

    // A watch recording of the same ride: 55 minutes inside the hour.
    const joined = await importOne({
      name: 'match-existing-watch',
      activity: {
        ...ride('2026-11-01T07:02:00.000Z', 3_300),
        deviceName: 'Forerunner 965'
      },
      matchExistingPosts: true
    })

    expect(joined.statusId).toBe(existing.statusId)
    expect(await fileStatusId(joined.fileId)).toBe(existing.statusId)
    expect(await database.getFitnessFile({ id: existing.fileId })).toEqual(
      expect.objectContaining({ isPrimary: true })
    )
    expect(await database.getFitnessFile({ id: joined.fileId })).toEqual(
      expect.objectContaining({ isPrimary: false })
    )
    const statusAfter = await database.getStatus({
      statusId: existing.statusId!,
      withReplies: false
    })
    expect(statusAfter).toEqual(
      expect.objectContaining({
        text: (statusBefore as { text?: string }).text,
        createdAt: statusBefore?.createdAt,
        to: statusBefore?.to
      })
    )
  })

  it('makes a new post for the same recording when the option is off', async () => {
    const existing = await importOne({
      name: 'unchecked-existing-post',
      activity: ride('2026-11-02T07:00:00.000Z')
    })
    const separate = await importOne({
      name: 'unchecked-watch',
      activity: {
        ...ride('2026-11-02T07:02:00.000Z', 3_300),
        deviceName: 'Forerunner 965'
      }
    })

    expect(separate.statusId).toBeDefined()
    expect(separate.statusId).not.toBe(existing.statusId)
  })

  it('makes a new post when no post overlaps by the rule', async () => {
    const existing = await importOne({
      name: 'no-match-existing-post',
      activity: ride('2026-11-03T07:00:00.000Z')
    })
    // Starts 40 minutes in: 20 of its 60 minutes overlap, under 80%.
    const later = await importOne({
      name: 'no-match-later-ride',
      activity: ride('2026-11-03T07:40:00.000Z'),
      matchExistingPosts: true
    })

    expect(later.statusId).toBeDefined()
    expect(later.statusId).not.toBe(existing.statusId)
  })

  it('refuses a recording the post already has', async () => {
    const existing = await importOne({
      name: 'duplicate-existing-post',
      activity: ride('2026-11-04T07:00:00.000Z')
    })
    const duplicate = await importOne({
      name: 'duplicate-upload',
      activity: ride('2026-11-04T07:00:00.000Z'),
      matchExistingPosts: true
    })

    expect(duplicate.statusId).toBeUndefined()
    expect(await database.getFitnessFile({ id: duplicate.fileId })).toEqual(
      expect.objectContaining({
        importStatus: 'failed',
        importError: DUPLICATE_RECORDING_IMPORT_ERROR
      })
    )
    expect(
      (
        await database.getFitnessFilesByStatus({
          statusId: existing.statusId!
        })
      ).map((file) => file.id)
    ).toEqual([existing.fileId])
  })

  it("keeps the post's primary when it is outside the new file's window", async () => {
    // A five-hour ride, then a one-hour watch recording near its end added
    // to it, then another one-hour recording of that last hour imported with
    // the option: only the watch file is near it, not the primary.
    const primary = await importOne({
      name: 'long-primary',
      activity: ride('2026-11-05T06:00:00.000Z', 5 * 3_600)
    })
    const watchFile = await createFitnessFile(
      'fit',
      'fitness/long-primary-watch.fit',
      'long-primary-watch'
    )
    mockParseFitnessFile.mockResolvedValueOnce({
      ...ride('2026-11-05T10:00:00.000Z'),
      deviceName: 'Forerunner 965'
    })
    await importFitnessFiles(database, {
      actorId: actor.id,
      batchId: 'long-primary-watch',
      fitnessFileIds: [watchFile!.id],
      overlapFitnessFileIds: [primary.fileId],
      visibility: 'private',
      expectedExistingStatusId: primary.statusId
    })
    expect(await fileStatusId(watchFile!.id)).toBe(primary.statusId)

    const later = await importOne({
      name: 'long-primary-phone',
      activity: { ...ride('2026-11-05T10:00:30.000Z'), deviceName: 'Phone' },
      matchExistingPosts: true
    })

    expect(later.statusId).toBe(primary.statusId)
    const files = await database.getFitnessFilesByStatus({
      statusId: primary.statusId!
    })
    expect(
      files.filter((file) => file.isPrimary).map((file) => file.id)
    ).toEqual([primary.fileId])
  })

  it('adds a recording onto a named post without changing its primary or audience', async () => {
    // What "Add recording" asks of the import: a longer recording than the
    // primary, imported as private, onto a public post.
    const existing = await importOne({
      name: 'add-recording-post',
      activity: ride('2026-11-06T07:00:00.000Z', 3_000)
    })
    const before = await database.getStatus({
      statusId: existing.statusId!,
      withReplies: false
    })
    const added = await createFitnessFile(
      'fit',
      'fitness/add-recording-longer.fit',
      'add-recording-longer'
    )
    mockParseFitnessFile.mockResolvedValueOnce({
      ...ride('2026-11-06T06:58:00.000Z', 3_600),
      deviceName: 'Forerunner 965'
    })
    await importFitnessFiles(database, {
      actorId: actor.id,
      batchId: 'add-recording-longer',
      fitnessFileIds: [added!.id],
      overlapFitnessFileIds: [existing.fileId],
      visibility: 'private',
      expectedExistingStatusId: existing.statusId
    })

    expect(await database.getFitnessFile({ id: added!.id })).toEqual(
      expect.objectContaining({ statusId: existing.statusId, isPrimary: false })
    )
    expect(await database.getFitnessFile({ id: existing.fileId })).toEqual(
      expect.objectContaining({ isPrimary: true })
    )
    const after = await database.getStatus({
      statusId: existing.statusId!,
      withReplies: false
    })
    expect(after).toEqual(
      expect.objectContaining({
        to: before?.to,
        cc: before?.cc,
        createdAt: before?.createdAt
      })
    )
  })

  it("runs under the actor's import lock only when matching posts", async () => {
    const file = await createFitnessFile(
      'fit',
      'fitness/lock-check.fit',
      'lock-check'
    )
    mockParseFitnessFile.mockResolvedValue(ride('2026-11-07T07:00:00.000Z'))

    await importFitnessFilesJob(database, {
      id: 'lock-check-plain',
      name: IMPORT_FITNESS_FILES_JOB_NAME,
      data: {
        actorId: actor.id,
        batchId: 'lock-check',
        fitnessFileIds: [file!.id],
        visibility: 'public'
      }
    })
    expect(withImportLock).not.toHaveBeenCalled()

    await importFitnessFilesJob(database, {
      id: 'lock-check-match',
      name: IMPORT_FITNESS_FILES_JOB_NAME,
      data: {
        actorId: actor.id,
        batchId: 'lock-check',
        fitnessFileIds: [file!.id],
        visibility: 'public',
        matchExistingPosts: true
      }
    })
    expect(withImportLock).toHaveBeenCalledWith(
      database,
      `fitness-import:${actor.id}`,
      expect.any(Function),
      expect.objectContaining({ failOnTimeout: true })
    )
    mockParseFitnessFile.mockReset()
  })
})
