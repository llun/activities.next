/**
 * @vitest-environment jsdom
 * @vitest-size medium
 */
import '@testing-library/jest-dom'
import { render } from '@testing-library/react'

import { getNote } from '@/lib/activities'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import {
  canFederateWithDomain,
  isLocalFederationDomain
} from '@/lib/services/federation/domainPolicy'
import { enrichStatusAttachments } from '@/lib/services/medias/animationMetadata'
import { getQueue } from '@/lib/services/queue'
import { getStatusContext } from '@/lib/services/statuses/getStatusContext'
import { Actor } from '@/lib/types/domain/actor'
import { StatusNote } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'
import { logger } from '@/lib/utils/logger'

import { PagedStatusThread } from './PagedStatusThread'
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
    open: false,
    allowEmails: []
  }))
}))

vi.mock('next/navigation', async () => ({
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  }),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`)
  }),
  useRouter: vi.fn(() => ({
    back: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    prefetch: vi.fn()
  }))
}))

vi.mock('@/lib/config', async () => ({
  getBaseURL: vi.fn(() => 'https://activities.local'),
  getConfig: vi.fn(() => ({
    host: 'activities.local',
    fitnessStorage: undefined,
    mediaStorage: undefined,
    registrationOpen: false
  }))
}))

const mockGetStatus = vi.fn()
const mockGetStatusReplies = vi.fn()
const mockGetActorDomainBlocks = vi.fn(async () => [])
const mockGetFederationSigningActor = vi.fn()
const mockGetActorFromId = vi.fn()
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

vi.mock('@/lib/database', async () => ({
  getDatabase: vi.fn(() => ({
    getStatus: mockGetStatus,
    getStatusReplies: mockGetStatusReplies,
    getStatusReplyRefs: mockGetStatusReplyRefs,
    getActorDomainBlocks: mockGetActorDomainBlocks,
    // No grouped Bluesky pair: the thread is the post's own.
    getBlueskyPostPairs: vi.fn(async () => []),
    getFederationSigningActor: mockGetFederationSigningActor,
    getActorFromId: mockGetActorFromId,
    getActorFromUsername: vi.fn(async () => ({
      id: 'https://social.amsterdam.nl/users/gemeenteamsterdam'
    }))
  }))
}))

vi.mock('@/lib/activities', async () => ({
  getNote: vi.fn()
}))

vi.mock('@/lib/services/federation/domainPolicy', async () => ({
  isLocalFederationDomain: vi.fn(),
  canFederateWithDomain: vi.fn()
}))

vi.mock('@/lib/services/actors/refreshRemoteActor', async () => ({
  recordRemoteActorBestEffort: vi.fn(async () => null)
}))

vi.mock('@/lib/services/medias/animationMetadata', async () => ({
  enrichStatusAttachments: vi.fn(async (status: unknown) => status)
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

vi.mock('@/lib/utils/logger', async () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn()
  }
}))

vi.mock('./resolveStatusFromPath', async () => ({
  ...(await vi.importActual('./resolveStatusFromPath')),
  resolveStatusFromPath: vi.fn()
}))

vi.mock('./Header', async () => ({ Header: () => null }))
vi.mock('./RemoteStatusLoading', async () => ({
  RemoteStatusLoading: () => null
}))
vi.mock('./SignInCallout', async () => ({ SignInCallout: () => null }))
vi.mock('./StatusBox', async () => ({ StatusBox: () => null }))
vi.mock('./StatusLikes', async () => ({ StatusLikes: () => null }))
vi.mock('./PagedStatusThread', async () => ({
  PagedStatusThread: vi.fn(() => null)
}))
vi.mock('@/lib/services/statuses/getStatusContext', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('@/lib/services/statuses/getStatusContext')
    >()
  return { ...actual, getStatusContext: vi.fn(actual.getStatusContext) }
})

const mockResolveStatusFromPath = vi.mocked(resolveStatusFromPath)
// The handle the mocked resolver reports for the `actor` segment.
const PATH_ACTOR = {
  username: 'gemeenteamsterdam',
  domain: 'social.amsterdam.nl'
}
const mockGetNote = vi.mocked(getNote)
const mockIsLocalFederationDomain = vi.mocked(isLocalFederationDomain)
const mockCanFederateWithDomain = vi.mocked(canFederateWithDomain)
const mockGetServerAuthSession = vi.mocked(getServerAuthSession)
const mockGetActorFromSession = vi.mocked(getActorFromSession)
const mockGetQueue = vi.mocked(getQueue)

const REMOTE_STATUS_URL =
  'https://social.amsterdam.nl/users/gemeenteamsterdam/statuses/123'
const REMOTE_ACTOR_ID = 'https://social.amsterdam.nl/users/gemeenteamsterdam'

const REMOTE_AUTHOR = {
  id: REMOTE_ACTOR_ID,
  username: 'gemeenteamsterdam',
  domain: 'social.amsterdam.nl',
  name: 'Gemeente Amsterdam',
  followersUrl: `${REMOTE_ACTOR_ID}/followers`,
  inboxUrl: `${REMOTE_ACTOR_ID}/inbox`,
  sharedInboxUrl: 'https://social.amsterdam.nl/inbox',
  followingCount: 0,
  followersCount: 0,
  statusCount: 0,
  lastStatusAt: null,
  createdAt: 1,
  updatedAt: 1,
  publicKey: 'remote-public-key'
} as unknown as Actor

const buildRemoteActivityPubNote = () => ({
  id: REMOTE_STATUS_URL,
  type: 'Note',
  attributedTo: REMOTE_ACTOR_ID,
  content: '<p>body</p>',
  published: '2026-01-01T00:00:00Z',
  to: [ACTIVITY_STREAM_PUBLIC],
  cc: []
})

// The dedicated headless instance actor used to sign server-to-server
// federation fetches — never the viewer's user actor.
const instanceActor = {
  id: 'https://activities.local/users/__instance__',
  type: 'Service',
  username: '__instance__',
  domain: 'activities.local',
  privateKey: 'instance-private-key'
} as unknown as Actor

// A logged-in viewer that resolves to a usable local actor. It must NOT be the
// signer for federation fetches even when present.
const buildViewer = (): Actor =>
  ({
    id: 'https://activities.local/users/viewer',
    type: 'Person',
    username: 'viewer',
    domain: 'activities.local',
    followersUrl: 'https://activities.local/users/viewer/followers',
    inboxUrl: 'https://activities.local/users/viewer/inbox',
    sharedInboxUrl: 'https://activities.local/inbox',
    publicKey: 'public-key',
    followingCount: 0,
    followersCount: 0,
    statusCount: 0,
    lastStatusAt: null,
    createdAt: 1,
    updatedAt: 1
  }) as unknown as Actor

const buildRemoteNote = (): StatusNote =>
  ({
    id: REMOTE_STATUS_URL,
    type: 'Note',
    actorId: 'https://social.amsterdam.nl/users/gemeenteamsterdam',
    actor: null,
    url: REMOTE_STATUS_URL,
    text: 'body',
    reply: '',
    replies: [],
    to: [ACTIVITY_STREAM_PUBLIC],
    cc: [],
    edits: [],
    isLocalActor: false,
    isActorLiked: false,
    isActorBookmarked: false,
    actorAnnounceStatusId: null,
    totalLikes: 0,
    totalShares: 0,
    attachments: [],
    tags: [],
    createdAt: 1,
    updatedAt: 1
  }) as unknown as StatusNote

const renderRemoteStatusPage = async () => {
  const element = await Page({
    params: Promise.resolve({
      actor: '@gemeenteamsterdam@social.amsterdam.nl',
      status: '123'
    })
  })
  render(element)
}

describe('Page remote-status fetch signing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetStatus.mockReset()
    // A logged-in viewer with a usable local actor is present; the federation
    // fetch must still be signed by the instance actor, not this viewer.
    mockGetServerAuthSession.mockResolvedValue({
      user: { email: 'viewer@activities.local' }
    } as never)
    mockGetActorFromSession.mockResolvedValue(buildViewer())
    mockGetStatusReplies.mockResolvedValue([])
    mockGetQueue.mockReturnValue({
      publish: vi.fn().mockResolvedValue(undefined),
      runsInline: false
    } as never)
    // The status is not in our database, so the page live-fetches it.
    mockResolveStatusFromPath.mockResolvedValue({
      pathActor: PATH_ACTOR,
      status: null,
      statusId: '',
      fullStatusId: REMOTE_STATUS_URL,
      isStatusHash: false
    })
    mockIsLocalFederationDomain.mockResolvedValue(false)
    mockCanFederateWithDomain.mockResolvedValue(true)
    mockGetActorFromId.mockResolvedValue(REMOTE_AUTHOR)
    mockGetNote.mockResolvedValue(buildRemoteActivityPubNote() as never)
  })

  it('signs the remote status fetch with the instance actor, not the viewer', async () => {
    // Posts hosted on authorized-fetch ("secure mode") instances reject
    // unsigned/unverifiable fetches, so the live fetch must be signed by the
    // headless instance actor — never the viewer's user actor, which may be
    // absent or unservable. Otherwise the post 404s.
    mockGetFederationSigningActor.mockResolvedValue(instanceActor)

    await renderRemoteStatusPage()

    expect(mockGetFederationSigningActor).toHaveBeenCalled()
    expect(mockGetNote).toHaveBeenCalledWith({
      statusId: REMOTE_STATUS_URL,
      signingActor: instanceActor
    })
  })

  it('falls back to an unsigned fetch when the signer resolution rejects', async () => {
    // A transient instance-actor failure must not crash the render: the signer
    // resolves best-effort, so a rejection degrades to an unsigned fetch
    // instead of a 500.
    mockGetFederationSigningActor.mockRejectedValue(
      new Error('signer unavailable')
    )

    await renderRemoteStatusPage()

    const call = mockGetNote.mock.calls[0][0]
    expect(call.statusId).toBe(REMOTE_STATUS_URL)
    expect(call.signingActor).toBeUndefined()
    // The failure is surfaced (not silently swallowed) so a persistently broken
    // signer stays diagnosable.
    expect(logger.warn).toHaveBeenCalled()
  })

  it('falls back to an unsigned fetch when no instance actor is available', async () => {
    // getFederationSigningActor returns undefined when the instance actor could
    // not be resolved/provisioned; the fetch then degrades to an unsigned
    // request rather than signing as the viewer.
    mockGetFederationSigningActor.mockResolvedValue(undefined)

    await renderRemoteStatusPage()

    const call = mockGetNote.mock.calls[0][0]
    expect(call.statusId).toBe(REMOTE_STATUS_URL)
    expect(call.signingActor).toBeUndefined()
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('never lets a live-fetched status write attachment metadata', async () => {
    // A live-fetched note's attachment ids are whatever the remote document
    // says, so enriching it must not be handed a database to persist into.
    mockGetFederationSigningActor.mockResolvedValue(instanceActor)

    await renderRemoteStatusPage()

    expect(enrichStatusAttachments).toHaveBeenCalledTimes(1)
    expect(vi.mocked(enrichStatusAttachments).mock.calls[0][1]).toBeUndefined()
  })

  it('persists attachment metadata for a status read from the database', async () => {
    mockResolveStatusFromPath.mockResolvedValue({
      pathActor: PATH_ACTOR,
      status: buildRemoteNote(),
      statusId: REMOTE_STATUS_URL,
      fullStatusId: REMOTE_STATUS_URL,
      isStatusHash: false
    })

    await renderRemoteStatusPage()

    expect(mockGetNote).not.toHaveBeenCalled()
    expect(vi.mocked(enrichStatusAttachments).mock.calls[0][1]).toBeDefined()
  })

  it('offers no "Load more" for a status that is not stored yet', async () => {
    // The thread route only answers for a stored status, so a "Load more" on
    // a live-fetched one could only fail.
    mockGetFederationSigningActor.mockResolvedValue(instanceActor)
    vi.mocked(getStatusContext).mockResolvedValueOnce({
      status: buildRemoteNote(),
      ancestors: [],
      descendants: [],
      hasMoreAncestors: true,
      hasMoreDescendants: true,
      missingParentId: ''
    })

    await renderRemoteStatusPage()

    expect(getStatusContext).toHaveBeenCalled()
    expect(vi.mocked(PagedStatusThread).mock.calls[0][0]).toMatchObject({
      hasMoreAncestors: false,
      hasMoreDescendants: false
    })
  })

  it('renders the loading state when queueing the remote status fetch fails', async () => {
    // The status is not stored and the live fetch found nothing, so the page
    // queues the fetch job. A queue failure must not 500 the page: the loading
    // state is still the right answer.
    mockGetNote.mockResolvedValue(null)
    mockGetQueue.mockReturnValue({
      publish: vi.fn().mockRejectedValue(new Error('queue down')),
      runsInline: false
    } as never)

    await expect(renderRemoteStatusPage()).resolves.toBeUndefined()

    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Failed to queue a remote status fetch'
      })
    )
  })

  it('hands the focused status getStatusContext marked to the thread', async () => {
    mockResolveStatusFromPath.mockResolvedValue({
      pathActor: PATH_ACTOR,
      status: buildRemoteNote(),
      statusId: REMOTE_STATUS_URL,
      fullStatusId: REMOTE_STATUS_URL,
      isStatusHash: false
    })
    vi.mocked(getStatusContext).mockResolvedValueOnce({
      status: { ...buildRemoteNote(), blueskyReplyDisabled: true },
      ancestors: [],
      descendants: [],
      hasMoreAncestors: false,
      hasMoreDescendants: false,
      missingParentId: ''
    })

    await renderRemoteStatusPage()

    expect(vi.mocked(PagedStatusThread).mock.calls[0][0].status).toMatchObject({
      id: REMOTE_STATUS_URL,
      blueskyReplyDisabled: true
    })
  })

  it('keeps "Load more" for a stored status with more to load', async () => {
    mockResolveStatusFromPath.mockResolvedValue({
      pathActor: PATH_ACTOR,
      status: buildRemoteNote(),
      statusId: REMOTE_STATUS_URL,
      fullStatusId: REMOTE_STATUS_URL,
      isStatusHash: false
    })
    vi.mocked(getStatusContext).mockResolvedValueOnce({
      status: buildRemoteNote(),
      ancestors: [],
      descendants: [],
      hasMoreAncestors: true,
      hasMoreDescendants: true,
      missingParentId: ''
    })

    await renderRemoteStatusPage()

    expect(vi.mocked(PagedStatusThread).mock.calls[0][0]).toMatchObject({
      hasMoreAncestors: true,
      hasMoreDescendants: true
    })
  })
})
