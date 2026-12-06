import { notFound, redirect } from 'next/navigation'

import { resolveStatusFromPath } from '@/app/(timeline)/[actor]/[status]/resolveStatusFromPath'
import { statusMatchesPathActor } from '@/app/(timeline)/[actor]/[status]/statusPathActor'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import {
  type ComparePageData,
  getComparePageData
} from '@/lib/services/fitness-files/compareFiles'
import { StatusType } from '@/lib/types/domain/status'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import { CompareView } from './CompareView'
import Page from './page'

vi.mock('next/navigation', () => ({
  notFound: vi.fn(),
  redirect: vi.fn()
}))
vi.mock('@/lib/database', () => ({ getDatabase: vi.fn() }))
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: vi.fn()
}))
vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: vi.fn()
}))
vi.mock('@/app/(timeline)/[actor]/[status]/resolveStatusFromPath', () => ({
  resolveStatusFromPath: vi.fn()
}))
vi.mock('@/app/(timeline)/[actor]/[status]/statusPathActor', () => ({
  statusMatchesPathActor: vi.fn()
}))
vi.mock('@/lib/utils/getStatusDetailPath', () => ({
  getStatusDetailPath: vi.fn(() => '/@rider@llun.test/ride1')
}))
vi.mock('@/lib/services/fitness-files/compareFiles', async (importActual) => ({
  ...(await importActual<
    typeof import('@/lib/services/fitness-files/compareFiles')
  >()),
  getComparePageData: vi.fn()
}))
vi.mock('./CompareView', () => ({ CompareView: vi.fn(() => null) }))

const OWNER = { id: 'https://llun.test/users/rider', account: { id: 'a1' } }
const STATUS = {
  id: 'https://llun.test/users/rider/statuses/ride1',
  type: StatusType.enum.Note,
  actorId: OWNER.id,
  isLocalActor: true
}
const DATA = {
  activityTitle: 'Morning trainer ride',
  files: [],
  unavailableCount: 0,
  candidates: [],
  recordingCount: 2,
  trainingZones: null
} as unknown as ComparePageData

const render = (files?: string) =>
  Page({
    params: Promise.resolve({ actor: '@rider', status: 'ride1' }),
    searchParams: Promise.resolve(files ? { files } : {})
  })

describe('activity compare page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getDatabase).mockReturnValue({} as never)
    vi.mocked(getServerAuthSession).mockResolvedValue({} as never)
    vi.mocked(getActorFromSession).mockResolvedValue(OWNER as never)
    vi.mocked(resolveStatusFromPath).mockResolvedValue({
      status: STATUS,
      pathActor: {}
    } as never)
    vi.mocked(statusMatchesPathActor).mockResolvedValue(true)
    vi.mocked(getComparePageData).mockResolvedValue(DATA)
  })

  it('sends a signed-out visitor to sign in before looking anything up', async () => {
    vi.mocked(getActorFromSession).mockResolvedValue(null)

    await render()

    expect(redirect).toHaveBeenCalledWith(
      `/auth/signin?redirectBack=${encodeURIComponent('/@rider/ride1/compare')}`
    )
    expect(resolveStatusFromPath).not.toHaveBeenCalled()
  })

  it('keeps the asked-for recordings when sending a visitor to sign in', async () => {
    vi.mocked(getActorFromSession).mockResolvedValue(null)

    await render('b,a,<x>')

    expect(redirect).toHaveBeenCalledWith(
      `/auth/signin?redirectBack=${encodeURIComponent('/@rider/ride1/compare?files=b,a')}`
    )
  })

  it('is not found for anyone but the activity owner', async () => {
    vi.mocked(getActorFromSession).mockResolvedValue({
      id: 'https://llun.test/users/other',
      account: { id: 'a2' }
    } as never)

    await render()

    expect(notFound).toHaveBeenCalled()
    expect(getComparePageData).not.toHaveBeenCalled()
  })

  it('is not found when the path names another actor', async () => {
    vi.mocked(statusMatchesPathActor).mockResolvedValue(false)

    await render()

    expect(notFound).toHaveBeenCalled()
    expect(getComparePageData).not.toHaveBeenCalled()
  })

  it('is not found for a missing status', async () => {
    vi.mocked(resolveStatusFromPath).mockResolvedValue(null as never)

    await render()

    expect(notFound).toHaveBeenCalled()
  })

  it('sends the owner back to an activity with fewer than two recordings', async () => {
    vi.mocked(getComparePageData).mockResolvedValue({
      ...DATA,
      recordingCount: 1
    })

    const page = await render()

    expect(redirect).toHaveBeenCalledWith('/@rider@llun.test/ride1')
    expect(page).toBeUndefined()
  })

  it('shows the asked-for recordings of the activity to its owner', async () => {
    const page = await render('b,a')

    expect(getComparePageData).toHaveBeenCalledWith(
      {},
      { actor: OWNER, status: STATUS, fileIds: ['b', 'a'] }
    )
    expect(notFound).not.toHaveBeenCalled()
    expect(redirect).not.toHaveBeenCalled()
    expect(page).toMatchObject({
      type: CompareView,
      props: { ...DATA, statusPath: '/@rider@llun.test/ride1' }
    })
  })
})
