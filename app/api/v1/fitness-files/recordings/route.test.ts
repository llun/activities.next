import { addRecordingToStatus } from '@/lib/services/fitness-files/addRecording'
import { QuotaExceededError } from '@/lib/services/fitness-files/errors'
import { ImportLockTimeoutError } from '@/lib/services/fitness-files/importLock'
import { getStatusFitnessFiles } from '@/lib/services/fitness-files/statusFitnessFiles'

import { POST } from './route'

const mockGetServerSession = vi.fn()
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockGetServerSession()
}))

vi.mock('@/lib/database', () => ({
  getDatabase: () => ({ getBillingSubscription: async () => null })
}))

vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: vi.fn().mockResolvedValue({
    id: 'https://llun.test/users/llun',
    username: 'llun',
    domain: 'llun.test',
    followersUrl: 'https://llun.test/users/llun/followers',
    inboxUrl: 'https://llun.test/users/llun/inbox',
    sharedInboxUrl: 'https://llun.test/inbox',
    followingCount: 0,
    followersCount: 0,
    statusCount: 0,
    lastStatusAt: null,
    createdAt: Date.now(),
    updatedAt: Date.now()
  })
}))

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ get: () => undefined })
}))

vi.mock('@/lib/services/fitness-files/addRecording', async () => ({
  ...(await vi.importActual<
    typeof import('@/lib/services/fitness-files/addRecording')
  >('@/lib/services/fitness-files/addRecording')),
  addRecordingToStatus: vi.fn()
}))

vi.mock('@/lib/services/fitness-files/importLock', async () => {
  const actual = await vi.importActual<
    typeof import('@/lib/services/fitness-files/importLock')
  >('@/lib/services/fitness-files/importLock')
  return {
    ...actual,
    withImportLock: vi.fn(
      async (_database: unknown, _key: string, fn: () => Promise<unknown>) =>
        fn()
    )
  }
})

vi.mock('@/lib/services/fitness-files/statusFitnessFiles', () => ({
  getStatusFitnessFiles: vi.fn()
}))

const mockAddRecordingToStatus = vi.mocked(addRecordingToStatus)
const mockGetStatusFitnessFiles = vi.mocked(getStatusFitnessFiles)

const post = (fields: Record<string, string | File>) => {
  const formData = new FormData()
  for (const [key, value] of Object.entries(fields)) {
    formData.append(key, value)
  }
  const request = {
    headers: new Headers(),
    formData: async () => formData
  } as unknown as Parameters<typeof POST>[0]
  return POST(request, { params: Promise.resolve({}) })
}

const fitFile = () =>
  new File([Buffer.from('fit-data')], 'watch.fit', {
    type: 'application/vnd.ant.fit'
  })

describe('POST /api/v1/fitness-files/recordings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetServerSession.mockResolvedValue({
      user: { email: 'llun@activities.local' }
    })
  })

  it('needs a status id and a file', async () => {
    expect((await post({ statusId: 'status-1' })).status).toBe(400)
    expect((await post({ file: fitFile() })).status).toBe(400)
    expect(mockAddRecordingToStatus).not.toHaveBeenCalled()
  })

  it('refuses a file that is not a recording before reading it', async () => {
    const response = await post({
      statusId: 'status-1',
      file: new File(['png'], 'photo.png', { type: 'image/png' })
    })
    expect(response.status).toBe(422)
    expect(await response.json()).toEqual({
      error: "This file couldn't be read",
      error_description:
        'Choose a .fit, .gpx or .tcx file recorded during this activity.'
    })
    expect(mockAddRecordingToStatus).not.toHaveBeenCalled()
  })

  it('refuses a recording over the size limit as too large', async () => {
    const file = fitFile()
    Object.defineProperty(file, 'size', { value: 1024 * 1024 * 1024 })
    const response = await post({ statusId: 'status-1', file })
    expect(response.status).toBe(422)
    expect(await response.json()).toEqual({
      error: 'This file is too large',
      error_description: expect.stringMatching(
        /^Choose a recording of \d+ MB or less\.$/
      )
    })
    expect(mockAddRecordingToStatus).not.toHaveBeenCalled()
  })

  it('answers 404 for a post the owner cannot add to', async () => {
    mockAddRecordingToStatus.mockResolvedValue({ result: 'not_found' })
    expect((await post({ statusId: 'status-1', file: fitFile() })).status).toBe(
      404
    )
  })

  it('answers 422 with the reason when the recording is refused', async () => {
    mockAddRecordingToStatus.mockResolvedValue({
      result: 'refused',
      error: "This recording doesn't match this activity",
      description: 'It overlaps this activity for 40% of the shorter recording.'
    })
    const response = await post({ statusId: 'status-1', file: fitFile() })
    expect(response.status).toBe(422)
    expect(await response.json()).toEqual({
      error: "This recording doesn't match this activity",
      error_description:
        'It overlaps this activity for 40% of the shorter recording.'
    })
  })

  it('answers with the new recording as the post lists it', async () => {
    mockAddRecordingToStatus.mockResolvedValue({
      result: 'added',
      fitnessFileId: 'file-new',
      statusId: 'status-1'
    })
    mockGetStatusFitnessFiles.mockResolvedValue([
      { id: 'file-primary', isPrimary: true },
      { id: 'file-new', isPrimary: false, fileName: 'watch.fit' }
    ] as Awaited<ReturnType<typeof getStatusFitnessFiles>>)

    const response = await post({ statusId: 'status-1', file: fitFile() })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      id: 'file-new',
      isPrimary: false,
      fileName: 'watch.fit'
    })
    expect(mockAddRecordingToStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        statusId: 'status-1',
        actor: expect.objectContaining({ id: 'https://llun.test/users/llun' })
      })
    )
  })

  it('answers 409 while another import holds the lock', async () => {
    mockAddRecordingToStatus.mockRejectedValue(
      new ImportLockTimeoutError('fitness-import:actor')
    )
    const response = await post({ statusId: 'status-1', file: fitFile() })
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({
      error: 'Another import is updating this activity. Try again in a moment.'
    })
  })

  it('answers 413 when the recording does not fit the quota', async () => {
    mockAddRecordingToStatus.mockRejectedValue(
      new QuotaExceededError('over quota', 10, 5)
    )
    expect((await post({ statusId: 'status-1', file: fitFile() })).status).toBe(
      413
    )
  })
})
