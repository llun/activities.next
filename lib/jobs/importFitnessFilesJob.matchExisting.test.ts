import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import {
  DUPLICATE_RECORDING_IMPORT_ERROR,
  importFitnessFiles
} from '@/lib/jobs/importFitnessFilesJob'
import { getFitnessFileBuffer } from '@/lib/services/fitness-files'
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
})
