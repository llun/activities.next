/**
 * @vitest-environment jsdom
 * @vitest-size medium
 */
import '@testing-library/jest-dom'
import { cleanup, render, screen } from '@testing-library/react'

import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getStatusFitnessFiles } from '@/lib/services/fitness-files/statusFitnessFiles'
import { Actor } from '@/lib/types/domain/actor'
import { StatusNote } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import Page from './page'
import { resolveStatusFromPath } from './resolveStatusFromPath'

// The page reads the sign-ups of the domain it is visited on, which needs a
// request; these tests render the page directly, so answer for the primary.
// The page reads the per-request CSP nonce for its JSON-LD blocks; these tests
// render it directly, so answer with an empty header set.
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers())
}))

vi.mock('@/lib/services/domains/visitedSignUpDomain', () => ({
  getVisitedSignUpDomain: vi.fn(async () => ({
    domain: 'test.llun.dev',
    displayName: 'Activities',
    source: 'primary',
    open: true,
    allowEmails: []
  }))
}))

vi.mock('next/navigation', async () => ({
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  }),
  useRouter: vi.fn(() => ({ back: vi.fn(), push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/@alice@example.com/status-1')
}))

vi.mock('@/lib/config', async () => ({
  getBaseURL: vi.fn(() => 'https://activities.local'),
  getConfig: vi.fn(() => ({
    host: 'activities.local',
    fitnessStorage: undefined,
    mediaStorage: undefined
  }))
}))

const mockGetStatus = vi.fn()
const mockGetStatusReplies = vi.fn()
const mockGetActorDomainBlocks = vi.fn(async () => [])
// getStatusContext walks the reply tree through getStatusReplyRefs; derive the
// tree from whatever getStatusReplies is set to return.
const mockGetStatusReplyRefs = vi.fn(
  async ({ statusId, url }: { statusId: string; url?: string }) => {
    const rows = ((await mockGetStatusReplies.getMockImplementation()?.({
      statusId,
      url
    })) ?? []) as Array<{
      id: string
      url?: string
      reply?: string
      createdAt: unknown
    }>
    return rows
      .filter(
        (row) => row.reply === statusId || (Boolean(url) && row.reply === url)
      )
      .map((row) => ({
        id: row.id,
        url: row.url ?? null,
        createdAt: row.createdAt
      }))
  }
)
const mockGetAcceptedOrRequestedFollow = vi.fn()

vi.mock('@/lib/database', async () => ({
  getDatabase: vi.fn(() => ({
    getStatus: mockGetStatus,
    getStatusReplies: mockGetStatusReplies,
    getStatusReplyRefs: mockGetStatusReplyRefs,
    getActorDomainBlocks: mockGetActorDomainBlocks,
    // No grouped Bluesky pair: the thread is the post's own.
    getBlueskyPostPairs: vi.fn(async () => []),
    getAcceptedOrRequestedFollow: mockGetAcceptedOrRequestedFollow,
    // Read only by the real resolver, which the off-site Back test runs.
    getActorFromUsername: vi.fn(
      async ({ username, domain }: { username: string; domain: string }) =>
        username === 'anna' && domain === 'activities.local'
          ? { id: 'https://activities.local/users/anna' }
          : null
    ),
    getStatusFromUrlHash: vi.fn(async () => null),
    getStatusFromPublicId: vi.fn(async () => null),
    // Without this the page's settings read throws and every test logs an
    // error while quietly exercising the env/default fallback path.
    getAllServerSettings: vi.fn(async () => []),
    // The owner's training zones (none here); read beside the PR durations.
    getFitnessSettings: vi.fn(async () => null)
  }))
}))

vi.mock('@/lib/services/auth/getSession', async () => ({
  getServerAuthSession: vi.fn()
}))

vi.mock('@/lib/services/queue', async () => ({
  getQueue: vi.fn()
}))

vi.mock('@/lib/utils/getActorFromSession', async () => ({
  getActorFromSession: vi.fn()
}))

vi.mock('@/lib/config/mapProvider', async () => ({
  getMapProviderConfig: vi.fn(() => ({ type: 'osm' })),
  getPublicMapProvider: vi.fn(() => ({ type: 'osm' }))
}))

vi.mock('./resolveStatusFromPath', async () => ({
  ...(await vi.importActual('./resolveStatusFromPath')),
  resolveStatusFromPath: vi.fn()
}))

vi.mock('./RemoteStatusLoading', async () => ({
  RemoteStatusLoading: () => null
}))

const mockStatusBox = vi.fn()
vi.mock('./StatusBox', async () => ({
  StatusBox: (props: { status: { id: string } }) => {
    mockStatusBox(props)
    return <div data-testid={`status-${props.status.id}`} />
  }
}))

const mockGetPersonalRecordDurations = vi.fn()
vi.mock('@/lib/services/fitness-files/personalRecords', () => ({
  getPersonalRecordDurations: (...args: unknown[]) =>
    mockGetPersonalRecordDurations(...args)
}))

const mockLoadInitialRouteData = vi.fn()
vi.mock('@/lib/services/fitness-files/initialRouteData', () => ({
  loadInitialRouteData: (...args: unknown[]) =>
    mockLoadInitialRouteData(...args)
}))

const mockLoadRidePhotoPins = vi.fn(
  async (..._args: unknown[]): Promise<unknown> => []
)
vi.mock('@/lib/services/fitness-files/ridePhotoPins', () => ({
  loadRidePhotoPins: (...args: unknown[]) => mockLoadRidePhotoPins(...args)
}))

vi.mock('@/lib/services/fitness-files/statusFitnessFiles', () => ({
  getStatusFitnessFiles: vi.fn(async () => [{ id: 'fit-1' }, { id: 'fit-2' }])
}))

vi.mock('./StatusLikes', async () => ({
  StatusLikes: () => null
}))

const mockResolveStatusFromPath = vi.mocked(resolveStatusFromPath)
// The handle the mocked resolver reports for the `actor` segment.
const PATH_ACTOR = { username: 'anna', domain: 'activities.local' }
const mockGetServerAuthSession = vi.mocked(getServerAuthSession)
const mockGetActorFromSession = vi.mocked(getActorFromSession)

const AUTHOR_ID = 'https://activities.local/users/anna'
const VIEWER_ID = 'https://activities.local/users/viewer'

const buildNote = (overrides: Partial<StatusNote> = {}): StatusNote => ({
  id: 'note-id',
  type: 'Note',
  actorId: AUTHOR_ID,
  actor: null,
  url: `${AUTHOR_ID}/statuses/note-id`,
  text: 'body',
  reply: '',
  replies: [],
  to: [ACTIVITY_STREAM_PUBLIC],
  cc: [],
  edits: [],
  isLocalActor: true,
  isActorLiked: false,
  isActorBookmarked: false,
  actorAnnounceStatusId: null,
  totalLikes: 0,
  totalShares: 0,
  attachments: [],
  tags: [],
  createdAt: 1,
  updatedAt: 1,
  ...overrides
})

// `isFitnessDashboard` keys off a completed fitness file, and that branch is a
// separate card from the conversation one below — same defect, its own chrome.
const buildFitnessNote = (): StatusNote =>
  buildNote({
    id: 'ride-1',
    url: `${AUTHOR_ID}/statuses/ride-1`,
    fitness: {
      id: 'fit-1',
      fileName: 'ride.fit',
      fileType: 'fit',
      mimeType: 'application/octet-stream',
      bytes: 1000,
      url: 'https://activities.local/files/fit-1',
      processingStatus: 'completed',
      activityType: 'ride',
      hasMapData: false
    }
  })

const buildViewer = (): Actor => ({
  id: VIEWER_ID,
  type: 'Person',
  username: 'viewer',
  domain: 'activities.local',
  followersUrl: `${VIEWER_ID}/followers`,
  inboxUrl: `${VIEWER_ID}/inbox`,
  sharedInboxUrl: 'https://activities.local/inbox',
  publicKey: 'public-key',
  followingCount: 0,
  followersCount: 0,
  statusCount: 0,
  lastStatusAt: null,
  createdAt: 1,
  updatedAt: 1
})

const buildAuthor = (): Actor => ({
  ...buildViewer(),
  id: AUTHOR_ID,
  username: 'anna',
  followersUrl: `${AUTHOR_ID}/followers`,
  inboxUrl: `${AUTHOR_ID}/inbox`
})

const renderActivityPage = async (note: StatusNote = buildFitnessNote()) => {
  mockResolveStatusFromPath.mockResolvedValue({
    pathActor: PATH_ACTOR,
    status: note,
    statusId: note.id,
    fullStatusId: note.url,
    isStatusHash: true
  })
  const element = await Page({
    params: Promise.resolve({
      actor: '@anna@activities.local',
      status: 'hash'
    })
  })
  render(element)
  expect(screen.getByTestId(`status-${note.id}`)).toBeInTheDocument()
  return mockStatusBox.mock.calls.at(-1)?.[0] as {
    personalRecordDurations?: Record<string, number[]>
    initialRouteData?: unknown
    photoPins?: unknown
  }
}

describe('activity page personal records', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetStatus.mockReset()
    mockGetServerAuthSession.mockResolvedValue({
      user: { email: 'viewer@activities.local' }
    } as never)
    mockGetStatusReplies.mockResolvedValue([])
    mockGetPersonalRecordDurations.mockResolvedValue({ 'fit-1': [5, 60] })
  })

  it('reads the owner’s PR durations for every recording and passes them on', async () => {
    mockGetActorFromSession.mockResolvedValue(buildAuthor())

    const props = await renderActivityPage()

    expect(mockGetPersonalRecordDurations).toHaveBeenCalledTimes(1)
    expect(mockGetPersonalRecordDurations).toHaveBeenCalledWith(
      expect.anything(),
      { actorId: AUTHOR_ID, fitnessFileIds: ['fit-1', 'fit-2'] }
    )
    expect(props.personalRecordDurations).toEqual({ 'fit-1': [5, 60] })
  })

  it('reads nothing for another signed-in actor', async () => {
    mockGetActorFromSession.mockResolvedValue(buildViewer())

    const props = await renderActivityPage()

    expect(mockGetPersonalRecordDurations).not.toHaveBeenCalled()
    expect(props.personalRecordDurations).toBeUndefined()
  })

  it('reads nothing for a signed-out visitor', async () => {
    mockGetActorFromSession.mockResolvedValue(null)

    const props = await renderActivityPage()

    expect(mockGetPersonalRecordDurations).not.toHaveBeenCalled()
    expect(props.personalRecordDurations).toBeUndefined()
  })

  it('reads nothing for a remote post, even one claiming the viewer’s id', async () => {
    mockGetActorFromSession.mockResolvedValue(buildAuthor())

    const props = await renderActivityPage({
      ...buildFitnessNote(),
      isLocalActor: false
    })

    expect(mockGetPersonalRecordDurations).not.toHaveBeenCalled()
    expect(props.personalRecordDurations).toBeUndefined()
  })

  it('still renders the activity when the read fails', async () => {
    mockGetActorFromSession.mockResolvedValue(buildAuthor())
    mockGetPersonalRecordDurations.mockRejectedValue(new Error('db down'))

    const props = await renderActivityPage()

    expect(mockGetPersonalRecordDurations).toHaveBeenCalledTimes(1)
    expect(props.personalRecordDurations).toBeUndefined()
  })
})

describe('activity page route data', () => {
  const pageRouteData = {
    fitnessFileId: 'fit-1',
    data: { samples: [], segments: [], totalDurationSeconds: 600 }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockGetStatus.mockReset()
    mockGetServerAuthSession.mockResolvedValue({
      user: { email: 'viewer@activities.local' }
    } as never)
    mockGetStatusReplies.mockResolvedValue([])
    mockGetPersonalRecordDurations.mockResolvedValue(undefined)
    mockLoadInitialRouteData.mockResolvedValue(pageRouteData)
  })

  it("reads the first recording's route data for the viewer's account and passes it on", async () => {
    mockGetActorFromSession.mockResolvedValue({
      ...buildAuthor(),
      account: { id: 'account-anna' }
    } as Actor)

    const props = await renderActivityPage()

    expect(mockLoadInitialRouteData).toHaveBeenCalledTimes(1)
    expect(mockLoadInitialRouteData).toHaveBeenCalledWith(expect.anything(), {
      fitnessFileId: 'fit-1',
      statusId: 'ride-1',
      viewerAccountId: 'account-anna'
    })
    expect(props.initialRouteData).toEqual(pageRouteData)
  })

  it('reads it with no account for a signed-out visitor', async () => {
    mockGetActorFromSession.mockResolvedValue(null)

    await renderActivityPage()

    expect(mockLoadInitialRouteData).toHaveBeenCalledWith(expect.anything(), {
      fitnessFileId: 'fit-1',
      statusId: 'ride-1',
      viewerAccountId: undefined
    })
  })

  it('reads the primary recording, the one the page shows first', async () => {
    mockGetActorFromSession.mockResolvedValue(null)
    vi.mocked(getStatusFitnessFiles).mockResolvedValueOnce([
      { id: 'fit-1', fileName: 'a.fit', isPrimary: false },
      { id: 'fit-2', fileName: 'b.fit', isPrimary: true }
    ] as never)

    await renderActivityPage()

    expect(mockLoadInitialRouteData).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ fitnessFileId: 'fit-2' })
    )
  })
})

describe('activity page photo pins', () => {
  const pins = [{ attachmentId: 'photo-1', latitude: 46.5, longitude: 6.6 }]

  beforeEach(() => {
    vi.clearAllMocks()
    mockGetStatus.mockReset()
    mockGetServerAuthSession.mockResolvedValue({
      user: { email: 'viewer@activities.local' }
    } as never)
    mockGetStatusReplies.mockResolvedValue([])
    mockGetPersonalRecordDurations.mockResolvedValue(undefined)
    mockLoadInitialRouteData.mockResolvedValue(null)
    mockLoadRidePhotoPins.mockResolvedValue(pins)
  })

  it('reads the owner’s view of the pins and passes them on', async () => {
    mockGetActorFromSession.mockResolvedValue(buildAuthor())

    const props = await renderActivityPage()

    expect(mockLoadRidePhotoPins).toHaveBeenCalledWith(expect.anything(), {
      statusId: 'ride-1',
      ownerActorId: AUTHOR_ID,
      isOwner: true
    })
    expect(props.photoPins).toEqual(pins)
  })

  it('reads anyone else’s view for another actor and a signed-out visitor', async () => {
    for (const viewer of [buildViewer(), null]) {
      mockGetActorFromSession.mockResolvedValue(viewer)
      await renderActivityPage()
      expect(mockLoadRidePhotoPins).toHaveBeenLastCalledWith(
        expect.anything(),
        { statusId: 'ride-1', ownerActorId: AUTHOR_ID, isOwner: false }
      )
      cleanup()
    }
  })

  it('reads none for a remote post, even one claiming the viewer’s id', async () => {
    mockGetActorFromSession.mockResolvedValue(buildAuthor())

    const props = await renderActivityPage({
      ...buildFitnessNote(),
      isLocalActor: false
    })

    expect(mockLoadRidePhotoPins).not.toHaveBeenCalled()
    expect(props.photoPins).toEqual([])
  })

  it('still renders the activity when the read fails', async () => {
    mockGetActorFromSession.mockResolvedValue(buildAuthor())
    mockLoadRidePhotoPins.mockRejectedValue(new Error('db down'))

    const props = await renderActivityPage()

    expect(props.photoPins).toEqual([])
  })
})
