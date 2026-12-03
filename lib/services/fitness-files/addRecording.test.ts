import type { Database } from '@/lib/database/types'
import { importFitnessFiles } from '@/lib/jobs/importFitnessFilesJob'
import {
  deleteFitnessFile,
  saveFitnessFile
} from '@/lib/services/fitness-files'
import {
  DUPLICATE_RECORDING,
  HIDDEN_MOVED_RECORDING,
  MOVED_ACCOUNT_RECORDING,
  UNREADABLE_RECORDING,
  addRecordingToStatus,
  checkRecordingMatchesActivity
} from '@/lib/services/fitness-files/addRecording'
import { QuotaExceededError } from '@/lib/services/fitness-files/errors'
import { parseFitnessFile } from '@/lib/services/fitness-files/parseFitnessFile'
import { checkQuotaAvailable } from '@/lib/services/medias/quota'
import type { FitnessFile } from '@/lib/types/database/fitnessFile'
import type { Actor } from '@/lib/types/domain/actor'

vi.mock('@/lib/jobs/importFitnessFilesJob', () => ({
  importFitnessFiles: vi.fn()
}))

vi.mock('@/lib/services/fitness-files', () => ({
  saveFitnessFile: vi.fn(),
  deleteFitnessFile: vi.fn()
}))

vi.mock('@/lib/services/fitness-files/parseFitnessFile', () => ({
  parseFitnessFile: vi.fn(),
  isParseableFitnessFileType: (fileType: string) =>
    ['fit', 'gpx', 'tcx'].includes(fileType)
}))

vi.mock('@/lib/services/medias/quota', () => ({
  checkQuotaAvailable: vi.fn()
}))

const mockImportFitnessFiles = vi.mocked(importFitnessFiles)
const mockCheckQuotaAvailable = vi.mocked(checkQuotaAvailable)
const mockSaveFitnessFile = vi.mocked(saveFitnessFile)
const mockDeleteFitnessFile = vi.mocked(deleteFitnessFile)
const mockParseFitnessFile = vi.mocked(parseFitnessFile)

const START = Date.parse('2026-11-01T07:00:00.000Z')
const MINUTE = 60 * 1000

const activityFile = (overrides: Partial<FitnessFile> = {}) =>
  ({
    id: 'file-primary',
    actorId: 'actor-1',
    statusId: 'status-1',
    path: 'fitness/ride.fit',
    fileName: 'ride.fit',
    fileType: 'fit',
    mimeType: 'application/vnd.ant.fit',
    bytes: 1024,
    activityStartTime: START,
    totalDurationSeconds: 3_600,
    deviceManufacturer: 'garmin',
    deviceName: 'Edge 1050',
    createdAt: START,
    updatedAt: START,
    ...overrides
  }) as FitnessFile

describe('checkRecordingMatchesActivity', () => {
  const activityFiles = [activityFile()]

  it('accepts a recording overlapping by 80% of the shorter one', () => {
    expect(
      checkRecordingMatchesActivity({
        candidate: {
          startTimeMs: START + 12 * MINUTE,
          durationSeconds: 3_600
        },
        activityFiles
      })
    ).toBeNull()
  })

  it('refuses a recording under the rule and floors the overlap it names', () => {
    // 47 of 60 minutes overlap: 78.3%.
    const refusal = checkRecordingMatchesActivity({
      candidate: {
        startTimeMs: START + 13 * MINUTE,
        durationSeconds: 3_600
      },
      activityFiles
    })
    expect(refusal?.error).toBe("This recording doesn't match this activity")
    expect(refusal?.description).toBe(
      'It overlaps this activity for 78% of the shorter recording. A recording joins an activity only when they overlap for at least 80% of the shorter one.'
    )
  })

  it('says so when the recording does not overlap at all', () => {
    expect(
      checkRecordingMatchesActivity({
        candidate: {
          startTimeMs: START + 2 * 60 * MINUTE,
          durationSeconds: 3_600
        },
        activityFiles
      })?.description
    ).toMatch(/^It doesn't overlap this activity's time at all\./)
  })

  it('refuses a recording the activity already has', () => {
    expect(
      checkRecordingMatchesActivity({
        candidate: {
          startTimeMs: START + 500,
          durationSeconds: 3_600,
          deviceManufacturer: 'Garmin',
          deviceName: 'Edge 1050 '
        },
        activityFiles
      })
    ).toBe(DUPLICATE_RECORDING)
  })

  it('accepts the same times from another device', () => {
    expect(
      checkRecordingMatchesActivity({
        candidate: {
          startTimeMs: START,
          durationSeconds: 3_600,
          deviceManufacturer: 'garmin',
          deviceName: 'Forerunner 965'
        },
        activityFiles
      })
    ).toBeNull()
  })

  it('refuses a recording with no start time', () => {
    expect(
      checkRecordingMatchesActivity({ candidate: null, activityFiles })
        ?.description
    ).toMatch(/^The file has no start time or length/)
  })

  it("refuses when the activity's recordings have no start time", () => {
    expect(
      checkRecordingMatchesActivity({
        candidate: { startTimeMs: START, durationSeconds: 3_600 },
        activityFiles: [activityFile({ activityStartTime: undefined })]
      })?.description
    ).toMatch(/^This activity's recordings have no start time/)
  })
})

describe('addRecordingToStatus', () => {
  const actor = { id: 'actor-1' } as Actor
  const file = new File(['fit-bytes'], 'watch.fit', {
    type: 'application/octet-stream'
  })

  const createDatabase = ({
    status = {
      id: 'status-1',
      actorId: 'actor-1',
      to: ['https://www.w3.org/ns/activitystreams#Public'],
      cc: []
    },
    files = [activityFile()],
    storedStatusId = 'status-1'
  }: {
    status?: {
      id: string
      actorId: string
      to: string[]
      cc: string[]
      createdWhileMoved?: boolean
    } | null
    files?: FitnessFile[]
    storedStatusId?: string | null
  } = {}) =>
    ({
      getStatus: vi.fn().mockResolvedValue(status),
      getFitnessFilesByStatus: vi.fn().mockResolvedValue(files),
      getFitnessFile: vi
        .fn()
        .mockResolvedValue({ id: 'file-new', statusId: storedStatusId })
    }) as unknown as Database

  beforeEach(() => {
    vi.clearAllMocks()
    mockSaveFitnessFile.mockResolvedValue({
      id: 'file-new'
    } as Awaited<ReturnType<typeof saveFitnessFile>>)
    mockDeleteFitnessFile.mockResolvedValue(true)
    mockImportFitnessFiles.mockResolvedValue([])
    mockCheckQuotaAvailable.mockResolvedValue({
      available: true,
      used: 0,
      limit: 1_000_000
    })
    mockParseFitnessFile.mockResolvedValue({
      coordinates: [],
      trackPoints: [],
      totalDistanceMeters: 30_000,
      totalDurationSeconds: 3_300,
      startTime: new Date(START + 2 * MINUTE),
      deviceManufacturer: 'garmin',
      deviceName: 'Forerunner 965'
    })
  })

  it("answers not found for someone else's post", async () => {
    const database = createDatabase({
      status: { id: 'status-1', actorId: 'actor-2', to: [], cc: [] }
    })
    await expect(
      addRecordingToStatus({ database, actor, statusId: 'status-1', file })
    ).resolves.toEqual({ result: 'not_found' })
    expect(mockSaveFitnessFile).not.toHaveBeenCalled()
  })

  it('answers not found for a post with no recording', async () => {
    const database = createDatabase({ files: [] })
    await expect(
      addRecordingToStatus({ database, actor, statusId: 'status-1', file })
    ).resolves.toEqual({ result: 'not_found' })
  })

  it('refuses a file it cannot read, before storing it', async () => {
    const database = createDatabase()
    await expect(
      addRecordingToStatus({
        database,
        actor,
        statusId: 'status-1',
        file: new File(['zip'], 'rides.zip', { type: 'application/zip' })
      })
    ).resolves.toEqual({ result: 'refused', ...UNREADABLE_RECORDING })

    mockParseFitnessFile.mockRejectedValueOnce(new Error('bad header'))
    await expect(
      addRecordingToStatus({ database, actor, statusId: 'status-1', file })
    ).resolves.toEqual({ result: 'refused', ...UNREADABLE_RECORDING })
    expect(mockSaveFitnessFile).not.toHaveBeenCalled()
  })

  it('refuses a recording that does not match, before storing it', async () => {
    mockParseFitnessFile.mockResolvedValueOnce({
      coordinates: [],
      trackPoints: [],
      totalDistanceMeters: 30_000,
      totalDurationSeconds: 3_600,
      startTime: new Date(START + 30 * MINUTE)
    })
    const outcome = await addRecordingToStatus({
      database: createDatabase(),
      actor,
      statusId: 'status-1',
      file
    })
    expect(outcome).toEqual(
      expect.objectContaining({
        result: 'refused',
        error: "This recording doesn't match this activity"
      })
    )
    expect(mockSaveFitnessFile).not.toHaveBeenCalled()
    expect(mockImportFitnessFiles).not.toHaveBeenCalled()
  })

  it('stores a matching recording and imports it onto this post only', async () => {
    const database = createDatabase()
    await expect(
      addRecordingToStatus({ database, actor, statusId: 'status-1', file })
    ).resolves.toEqual({
      result: 'added',
      fitnessFileId: 'file-new',
      statusId: 'status-1'
    })
    expect(mockImportFitnessFiles).toHaveBeenCalledWith(
      database,
      expect.objectContaining({
        actorId: 'actor-1',
        fitnessFileIds: ['file-new'],
        overlapFitnessFileIds: ['file-primary'],
        expectedExistingStatusId: 'status-1'
      })
    )
    expect(mockDeleteFitnessFile).not.toHaveBeenCalled()
  })

  it('deletes the stored file when it did not land on the post', async () => {
    const database = createDatabase({ storedStatusId: null })
    await expect(
      addRecordingToStatus({ database, actor, statusId: 'status-1', file })
    ).rejects.toThrow('The recording did not join the activity')
    expect(mockDeleteFitnessFile).toHaveBeenCalledWith(database, 'file-new')
  })

  it('deletes the stored file when the import throws', async () => {
    mockImportFitnessFiles.mockRejectedValueOnce(new Error('lost the post'))
    const database = createDatabase()
    await expect(
      addRecordingToStatus({ database, actor, statusId: 'status-1', file })
    ).rejects.toThrow('lost the post')
    expect(mockDeleteFitnessFile).toHaveBeenCalledWith(database, 'file-new')
  })

  it('refuses a post from before the move while the account is moved', async () => {
    await expect(
      addRecordingToStatus({
        database: createDatabase(),
        actor: {
          id: 'actor-1',
          movedTo: 'https://new.example/users/a'
        } as Actor,
        statusId: 'status-1',
        file
      })
    ).resolves.toEqual({ result: 'refused', ...MOVED_ACCOUNT_RECORDING })
    expect(mockParseFitnessFile).not.toHaveBeenCalled()
    expect(mockSaveFitnessFile).not.toHaveBeenCalled()
  })

  it('refuses a post still hidden from a move', async () => {
    const database = createDatabase({
      status: {
        id: 'status-1',
        actorId: 'actor-1',
        to: [],
        cc: [],
        createdWhileMoved: true
      }
    })
    await expect(
      addRecordingToStatus({ database, actor, statusId: 'status-1', file })
    ).resolves.toEqual({ result: 'refused', ...HIDDEN_MOVED_RECORDING })
  })

  it('answers over quota before reading the file', async () => {
    mockCheckQuotaAvailable.mockResolvedValueOnce({
      available: false,
      used: 10,
      limit: 10
    })
    await expect(
      addRecordingToStatus({
        database: createDatabase(),
        actor,
        statusId: 'status-1',
        file
      })
    ).rejects.toBeInstanceOf(QuotaExceededError)
    expect(mockParseFitnessFile).not.toHaveBeenCalled()
  })
})
