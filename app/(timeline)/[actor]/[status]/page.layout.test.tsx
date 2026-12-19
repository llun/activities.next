/**
 * @vitest-environment jsdom
 * @vitest-size medium
 */
import '@testing-library/jest-dom'
import { render, screen, within } from '@testing-library/react'

import { MobileNavigationProvider } from '@/lib/components/layout/mobile-navigation-context'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { Actor } from '@/lib/types/domain/actor'
import { Attachment } from '@/lib/types/domain/attachment'
import { Status, StatusNote, StatusPoll } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

import Page from './page'
import { resolveStatusFromPath } from './resolveStatusFromPath'

// The page reads the sign-ups of the domain it is visited on, which needs a
// request; these tests render the page directly, so answer for the primary.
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

// The page reads the per-request CSP nonce for its JSON-LD blocks; these tests
// render it directly, so answer with an empty header set.
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers())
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
const mockGetFitnessSettings = vi.fn(async (): Promise<unknown> => null)

vi.mock('@/lib/database', async () => ({
  getDatabase: vi.fn(() => ({
    getStatus: mockGetStatus,
    getStatusReplies: mockGetStatusReplies,
    getStatusReplyRefs: mockGetStatusReplyRefs,
    getActorDomainBlocks: mockGetActorDomainBlocks,
    // No grouped Bluesky pair: the thread is the post's own.
    getBlueskyPostPairs: vi.fn(async () => []),
    getAcceptedOrRequestedFollow: mockGetAcceptedOrRequestedFollow,
    getFitnessSettings: mockGetFitnessSettings,
    // Read by the real resolver (the off-site Back test) and by the page's
    // path-actor check for a stored row with no hydrated actor.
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
    getAllServerSettings: vi.fn(async () => [])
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

vi.mock('./StatusBox', async () => ({
  StatusBox: ({
    status,
    trainingZones
  }: {
    status: { id: string }
    trainingZones?: unknown
  }) => (
    <div
      data-testid={`status-${status.id}`}
      data-training-zones={JSON.stringify(trainingZones ?? null)}
    />
  )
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

const buildAnnounce = (
  originalStatus: StatusNote,
  overrides: Partial<StatusNote> = {}
): Status =>
  ({
    ...buildNote({ id: 'boost', ...overrides }),
    type: 'Announce',
    originalStatus
  }) as unknown as Status

// `isFitnessDashboard` keys off any fitness file, and that branch is a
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

const renderPage = async () => {
  const element = await Page({
    params: Promise.resolve({
      actor: '@anna@activities.local',
      status: 'hash'
    })
  })
  const { container } = render(element)
  return container.firstElementChild as HTMLElement
}

// Collects every clip between the card and a post, inclusive of both. The
// panel opens upward *out of the post*, so a clip anywhere on that path cuts
// it off — checking only the card left "move the class down one level" as a
// green mutation. Matches on the prefix rather than `overflow-hidden` alone
// because `overflow-x-hidden` forces the computed `overflow-y` to `auto`,
// which re-clips the panel vertically. `overflow-visible`/`overflow-x-clip`
// would be rejected too; neither is needed here, so allowing none is the
// simplest honest guard.
// Shared by both cards: each wraps posts, and neither may clip them.
const clipsBetween = (card: HTMLElement, statusId: string) => {
  const found: string[] = []
  let node: HTMLElement | null = screen.getByTestId(`status-${statusId}`)
  while (node && node !== card.parentElement) {
    found.push(
      ...Array.from(node.classList).filter((name) =>
        name.startsWith('overflow-')
      )
    )
    node = node.parentElement
  }
  return found
}

// `StatusBox` is mocked to a bare testid div, so the row that carries a post's
// radius is its parent. Anchoring on the status rather than a child index keeps
// the assertion meaningful if a card gains another child.
const rowFor = (statusId: string) =>
  screen.getByTestId(`status-${statusId}`).parentElement

describe('Mobile chrome', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetStatus.mockReset()
    mockGetServerAuthSession.mockResolvedValue({
      user: { email: 'viewer@activities.local' }
    } as never)
    mockGetActorFromSession.mockResolvedValue(buildViewer())
    mockGetStatusReplies.mockResolvedValue([])
  })

  it.each([
    { note: buildNote({ id: 'focused' }), title: 'Post' },
    { note: buildFitnessNote(), title: 'Activity' }
  ])(
    'renders the compact bar titled $title above the card, and points Back at the author',
    async ({ note, title }) => {
      mockResolveStatusFromPath.mockResolvedValue({
        pathActor: PATH_ACTOR,
        status: note,
        statusId: note.id,
        fullStatusId: note.url,
        isStatusHash: true
      })
      const element = await Page({
        params: Promise.resolve({
          actor: '%40anna%40activities.local',
          status: 'hash'
        })
      })
      const { container } = render(
        <MobileNavigationProvider>{element}</MobileNavigationProvider>
      )

      const bar = container.firstElementChild as HTMLElement
      expect(bar).toHaveAttribute('data-mobile-compact-header')
      expect(
        within(bar).getByRole('heading', { level: 1, name: title })
      ).toBeInTheDocument()
      // One menu button per screen: the bar's. The card's Back row must not
      // bring its own.
      const triggers = screen.getAllByRole('button', {
        name: 'Open navigation'
      })
      expect(triggers).toHaveLength(1)
      expect(bar).toContainElement(triggers[0])
      // Direct entry: no in-app page precedes this one in the test, so the
      // Back is the decoded author profile link, named by the handle when the
      // status carries no author profile.
      const back = screen.getByRole('link', {
        name: 'Back to profile, @anna@activities.local'
      })
      expect(back).toHaveAttribute('href', '/@anna@activities.local')
      expect(back).toHaveTextContent(/^Back to profile$/)
    }
  )

  // The fallback's accessible name carries the author's display name when the
  // status is theirs; a status by someone else (a mismatched path) names the
  // handle from the path instead.
  it.each([
    {
      description: 'the author',
      author: { username: 'Anna', domain: 'activities.local' },
      accessibleName: 'Back to profile, Anna Nowak'
    },
    {
      description: 'the author (domain in other case)',
      author: { username: 'Anna', domain: 'Activities.Local' },
      accessibleName: 'Back to profile, Anna Nowak'
    },
    // A boost renders under the boosted author's path, but the announcer is
    // someone else, so the Back fallback names the handle from the path.
    {
      description: 'someone else (handle from the path)',
      boostAuthor: { username: 'someone', domain: 'elsewhere.example' },
      accessibleName: 'Back to profile, @anna@activities.local'
    },
    // The same username on another server is someone else.
    {
      description: 'the same username on another server',
      boostAuthor: { username: 'anna', domain: 'elsewhere.example' },
      accessibleName: 'Back to profile, @anna@activities.local'
    }
  ])(
    'names the direct-entry Back after $description',
    async ({ author, boostAuthor, accessibleName }) => {
      const original = buildNote({
        id: 'focused',
        actor: {
          username: 'anna',
          domain: 'activities.local',
          name: 'Anna Nowak'
        } as unknown as StatusNote['actor']
      })
      const note = boostAuthor
        ? buildAnnounce(original, {
            actor: {
              ...boostAuthor,
              name: 'Anna Nowak'
            } as unknown as StatusNote['actor']
          })
        : buildNote({
            id: 'focused',
            actor: {
              ...author,
              name: 'Anna Nowak'
            } as unknown as StatusNote['actor']
          })
      mockResolveStatusFromPath.mockResolvedValue({
        pathActor: PATH_ACTOR,
        status: note,
        statusId: note.id,
        fullStatusId: original.url,
        isStatusHash: true
      })
      const element = await Page({
        params: Promise.resolve({
          actor: '%40anna%40activities.local',
          status: 'hash'
        })
      })
      render(<MobileNavigationProvider>{element}</MobileNavigationProvider>)

      const back = screen.getByRole('link', { name: accessibleName })
      expect(back).toHaveAttribute('href', '/@anna@activities.local')
      expect(back).toHaveTextContent(/^Back to profile$/)
    }
  )
})

// The resolver reads only the two parts after the first '@', so a segment that
// decodes to `//x@u@attacker.example` (or `\x@…`) still resolves any public
// status by its full URL. The Back fallback must come from the parsed handle:
// `/${segment}` would be `///x@…`, which next/link treats as off-site.
describe('Back to profile fallback from an untrusted actor segment', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    mockGetStatus.mockReset()
    mockGetServerAuthSession.mockResolvedValue({
      user: { email: 'viewer@activities.local' }
    } as never)
    mockGetActorFromSession.mockResolvedValue(buildViewer())
    mockGetStatusReplies.mockResolvedValue([])
    // The real resolver, so the test proves such a path renders at all.
    const actual = await vi.importActual<
      typeof import('./resolveStatusFromPath')
    >('./resolveStatusFromPath')
    mockResolveStatusFromPath.mockImplementation(actual.resolveStatusFromPath)
  })

  it.each(['%2F%2Fx%40u%40attacker.example', '%5Cx%40u%40attacker.example'])(
    'stays on this site for %s',
    async (actor) => {
      const note = buildNote({
        id: 'focused',
        actor: {
          username: 'u',
          domain: 'attacker.example'
        } as unknown as StatusNote['actor']
      })
      mockGetStatus.mockResolvedValue(note)

      const element = await Page({
        params: Promise.resolve({
          actor,
          status: encodeURIComponent(note.url)
        })
      })
      render(<MobileNavigationProvider>{element}</MobileNavigationProvider>)

      expect(screen.getByTestId('status-focused')).toBeInTheDocument()
      expect(
        screen.getByRole('link', {
          name: 'Back to profile, @u@attacker.example'
        })
      ).toHaveAttribute('href', '/@u@attacker.example')
    }
  )
})

describe('Conversation card chrome', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetStatus.mockReset()
    mockGetServerAuthSession.mockResolvedValue(null)
    mockGetActorFromSession.mockResolvedValue(null)
    mockGetStatusReplies.mockResolvedValue([])

    const focused = buildNote({ id: 'focused' })
    mockResolveStatusFromPath.mockResolvedValue({
      pathActor: PATH_ACTOR,
      status: focused,
      statusId: 'focused',
      fullStatusId: focused.url,
      isStatusHash: true
    })
  })

  // The card wraps posts, and the edit-history panel — which is not portalled
  // — opens upward out of it. `Posts` dropped `overflow-hidden` for the same
  // reason. Clipping here was what a comment on this card wrongly claimed was
  // already gone, so pin it off rather than trusting the comment.
  it('does not clip its children, so post overlays can escape it', async () => {
    // Signed in on purpose: a logged-out viewer gets no action row at all, so
    // there is no overlay to clip and the assertion would be vacuous.
    mockGetActorFromSession.mockResolvedValue(buildViewer())

    const card = await renderPage()

    expect(clipsBetween(card, 'focused')).toEqual([])
  })

  it('leads with the header wrapper for a signed-in viewer', async () => {
    mockGetActorFromSession.mockResolvedValue(buildViewer())

    const card = await renderPage()

    // The wrapper, not the header itself: `Header` is `sticky top-0`, so it
    // has to keep a wrapper of its own.
    expect(card.firstElementChild).toContainElement(
      screen.getByRole('heading', { name: 'Post' })
    )
    expect(card.firstElementChild).not.toContainElement(
      screen.getByTestId('status-focused')
    )
  })

  it('puts the thread first and the sign-in callout last when logged out', async () => {
    const card = await renderPage()

    // The thread is the first card…
    const thread = rowFor('focused')?.parentElement as HTMLElement
    expect(thread.parentElement).toBe(card)
    // …and the sign-in callout is the second.
    const callout = screen
      .getByText('Join the conversation')
      .closest('div.bg-primary\\/5')
    expect(callout?.parentElement).toBe(card)
    expect(card.lastElementChild).toBe(callout)
  })

  it('leads with an sr-only heading when logged out, which has no header', async () => {
    const card = await renderPage()

    // The logged-out branch leads with an `sr-only` heading, which is out of
    // flow and paints nothing — and stays in the accessibility tree at every
    // width: a logged-out visitor has no mobile bar to carry the page's h1.
    expect(card.firstElementChild).toHaveClass('sr-only')
    expect(card.firstElementChild).not.toHaveClass('max-md:hidden')
  })

  it('renders JSON-LD structured data script for public note', async () => {
    const element = await Page({
      params: Promise.resolve({
        actor: '@anna@activities.local',
        status: 'hash'
      })
    })
    const { container } = render(element)
    const script = container.querySelector('script[type="application/ld+json"]')
    expect(script).toBeInTheDocument()
    const jsonLd = JSON.parse(script?.innerHTML ?? '{}')
    expect(jsonLd['@context']).toBe('https://schema.org')
    expect(jsonLd['@type']).toBe('SocialMediaPosting')
    expect(jsonLd.text).toBe('body')
    expect(jsonLd.image).toBeUndefined()
    expect(jsonLd.video).toBeUndefined()
    expect(jsonLd.author).toEqual({
      '@type': 'Person',
      name: '@anna@activities.local',
      url: 'https://activities.local/@anna@activities.local'
    })
  })

  it('populates image and video on media-only posts and omits text', async () => {
    const photoAttachment: Attachment = {
      id: 'att-photo',
      actorId: AUTHOR_ID,
      statusId: 'note-id',
      type: 'Document',
      mediaType: 'image/jpeg',
      url: '/api/v1/files/medias/photo.jpg',
      name: 'Mountain view',
      createdAt: 1,
      updatedAt: 1
    }
    const videoAttachment: Attachment = {
      id: 'att-video',
      actorId: AUTHOR_ID,
      statusId: 'note-id',
      type: 'Document',
      mediaType: 'video/mp4',
      url: '/api/v1/files/medias/clip.mp4',
      thumbnailUrl: '/api/v1/files/medias/clip-thumb.jpg',
      playbackType: 'video',
      name: 'Descent clip',
      createdAt: 2000,
      updatedAt: 2000
    }
    const mediaOnly = buildNote({
      text: '',
      attachments: [photoAttachment, videoAttachment]
    })
    mockResolveStatusFromPath.mockResolvedValueOnce({
      pathActor: PATH_ACTOR,
      status: mediaOnly,
      statusId: mediaOnly.id,
      fullStatusId: mediaOnly.url,
      isStatusHash: true
    })

    const element = await Page({
      params: Promise.resolve({
        actor: '@anna@activities.local',
        status: 'hash'
      })
    })
    const { container } = render(element)
    const script = container.querySelector('script[type="application/ld+json"]')
    expect(script).toBeInTheDocument()
    const jsonLd = JSON.parse(script?.innerHTML ?? '{}')
    expect(jsonLd.text).toBeUndefined()
    expect(jsonLd.image).toBe(
      'https://activities.local/api/v1/files/medias/photo.jpg'
    )
    expect(jsonLd.video).toEqual({
      '@type': 'VideoObject',
      name: 'Descent clip',
      contentUrl: 'https://activities.local/api/v1/files/medias/clip.mp4',
      thumbnailUrl:
        'https://activities.local/api/v1/files/medias/clip-thumb.jpg',
      uploadDate: '1970-01-01T00:00:02.000Z'
    })
  })

  it('uses only the content warning in JSON-LD and suppresses covered media', async () => {
    const warned = buildNote({
      summary: 'Spoiler ahead',
      text: '<p>Hidden spoiler body</p>',
      attachments: [
        {
          id: 'att-photo',
          actorId: AUTHOR_ID,
          statusId: 'note-id',
          type: 'Document',
          mediaType: 'image/jpeg',
          url: 'https://activities.local/api/v1/files/medias/photo.jpg',
          name: 'Secret photo',
          createdAt: 1,
          updatedAt: 1
        }
      ]
    })
    mockResolveStatusFromPath.mockResolvedValueOnce({
      pathActor: PATH_ACTOR,
      status: warned,
      statusId: warned.id,
      fullStatusId: warned.url,
      isStatusHash: true
    })

    const element = await Page({
      params: Promise.resolve({
        actor: '@anna@activities.local',
        status: 'hash'
      })
    })
    const { container } = render(element)
    const script = container.querySelector('script[type="application/ld+json"]')
    expect(script).toBeInTheDocument()
    const jsonLd = JSON.parse(script?.innerHTML ?? '{}')
    expect(jsonLd.text).toBe('Spoiler ahead')
    expect(jsonLd.description).toBe('Spoiler ahead')
    expect(jsonLd.image).toBeUndefined()
    expect(jsonLd.video).toBeUndefined()
  })

  it('omits JSON-LD when a post has neither visible text nor uncovered image or video', async () => {
    const sensitiveMediaOnly = buildNote({
      text: '',
      sensitive: true,
      attachments: [
        {
          id: 'att-sensitive',
          actorId: AUTHOR_ID,
          statusId: 'note-id',
          type: 'Document',
          mediaType: 'image/jpeg',
          url: 'https://activities.local/api/v1/files/medias/photo.jpg',
          name: '',
          createdAt: 1,
          updatedAt: 1
        }
      ]
    })
    mockResolveStatusFromPath.mockResolvedValueOnce({
      pathActor: PATH_ACTOR,
      status: sensitiveMediaOnly,
      statusId: sensitiveMediaOnly.id,
      fullStatusId: sensitiveMediaOnly.url,
      isStatusHash: true
    })

    const element = await Page({
      params: Promise.resolve({
        actor: '@anna@activities.local',
        status: 'hash'
      })
    })
    const { container } = render(element)
    expect(
      container.querySelector('script[type="application/ld+json"]')
    ).not.toBeInTheDocument()
  })

  it('includes poll question and choices in JSON-LD text', async () => {
    const poll: StatusPoll = {
      ...buildNote({ id: 'poll-1', text: 'Favourite climb?' }),
      type: 'Poll',
      choices: [
        {
          statusId: 'poll-1',
          title: 'Alpe d’Huez',
          totalVotes: 3,
          createdAt: 1,
          updatedAt: 1
        },
        {
          statusId: 'poll-1',
          title: 'Stelvio',
          totalVotes: 5,
          createdAt: 1,
          updatedAt: 1
        }
      ],
      endAt: 100_000,
      pollType: 'oneOf'
    }
    mockResolveStatusFromPath.mockResolvedValueOnce({
      pathActor: PATH_ACTOR,
      status: poll,
      statusId: poll.id,
      fullStatusId: poll.url,
      isStatusHash: true
    })

    const element = await Page({
      params: Promise.resolve({
        actor: '@anna@activities.local',
        status: 'hash'
      })
    })
    const { container } = render(element)
    const script = container.querySelector('script[type="application/ld+json"]')
    expect(script).toBeInTheDocument()
    const jsonLd = JSON.parse(script?.innerHTML ?? '{}')
    expect(jsonLd.text).toBe('Favourite climb?\nAlpe d’Huez\nStelvio')
  })

  it('uses actor.id for remote author URL and suppresses JSON-LD on unlisted posts', async () => {
    const unlisted = buildNote({
      id: 'unlisted-note',
      to: [`${AUTHOR_ID}/followers`],
      cc: [ACTIVITY_STREAM_PUBLIC]
    })
    mockResolveStatusFromPath.mockResolvedValueOnce({
      pathActor: PATH_ACTOR,
      status: unlisted,
      statusId: 'unlisted-note',
      fullStatusId: unlisted.url,
      isStatusHash: true
    })

    const unlistedElement = await Page({
      params: Promise.resolve({
        actor: '@anna@activities.local',
        status: 'hash'
      })
    })
    const { container: unlistedContainer } = render(unlistedElement)
    expect(
      unlistedContainer.querySelector('script[type="application/ld+json"]')
    ).not.toBeInTheDocument()

    const remotePublic = buildNote({
      id: 'https://pleroma.example/objects/123',
      url: 'https://pleroma.example/notice/123',
      isLocalActor: false,
      actor: {
        id: 'https://pleroma.example/users/alice',
        username: 'alice',
        domain: 'pleroma.example',
        name: 'Alice',
        followersUrl: 'https://pleroma.example/users/alice/followers',
        inboxUrl: 'https://pleroma.example/users/alice/inbox',
        sharedInboxUrl: 'https://pleroma.example/inbox',
        followingCount: 0,
        followersCount: 0,
        statusCount: 1,
        lastStatusAt: 1,
        createdAt: 1
      }
    })
    mockResolveStatusFromPath.mockResolvedValueOnce({
      pathActor: { username: 'alice', domain: 'pleroma.example' },
      status: remotePublic,
      statusId: remotePublic.id,
      fullStatusId: remotePublic.url,
      isStatusHash: true
    })

    const remoteElement = await Page({
      params: Promise.resolve({
        actor: '@alice@pleroma.example',
        status: 'hash'
      })
    })
    const { container: remoteContainer } = render(remoteElement)
    const remoteScript = remoteContainer.querySelector(
      'script[type="application/ld+json"]'
    )
    expect(remoteScript).toBeInTheDocument()
    const remoteJsonLd = JSON.parse(remoteScript?.innerHTML ?? '{}')
    expect(remoteJsonLd.author.url).toBe('https://pleroma.example/users/alice')
  })
})

// The other card `page.tsx` can return: a completed fitness file takes the
// `isFitnessDashboard` branch instead of the conversation one above. It has the
// same reason to stop clipping — `FitnessStatusDetail` ends its own header card
// with the shared `<Actions>` row, whose error tooltips and edit-history panel
// do not portal — and unclipping only that inner card was not enough, because
// the like button's tooltip starts left of this card as well as below it.
describe('Fitness activity card chrome', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetStatus.mockReset()
    mockGetServerAuthSession.mockResolvedValue(null)
    mockGetActorFromSession.mockResolvedValue(null)
    mockGetStatusReplies.mockResolvedValue([])

    const focused = buildFitnessNote()
    mockResolveStatusFromPath.mockResolvedValue({
      pathActor: PATH_ACTOR,
      status: focused,
      statusId: 'ride-1',
      fullStatusId: focused.url,
      isStatusHash: true
    })
  })

  it('does not clip its children, so post overlays can escape it', async () => {
    // Signed in on purpose: a logged-out viewer gets no action row at all, so
    // there is no overlay to clip and the assertion would be vacuous.
    mockGetServerAuthSession.mockResolvedValue({
      user: { email: 'viewer@activities.local' }
    } as never)
    mockGetActorFromSession.mockResolvedValue(buildViewer())

    const card = await renderPage()

    expect(clipsBetween(card, 'ride-1')).toEqual([])
  })

  it('hands the activity the author’s zone inputs and nothing else of their settings', async () => {
    mockGetServerAuthSession.mockResolvedValue({
      user: { email: 'viewer@activities.local' }
    } as never)
    mockGetActorFromSession.mockResolvedValue({
      ...buildViewer(),
      id: AUTHOR_ID
    })
    mockGetFitnessSettings.mockResolvedValueOnce({
      id: 'general-id',
      actorId: AUTHOR_ID,
      serviceType: 'general',
      privacyLocations: [
        { latitude: 13.7, longitude: 100.5, hideRadiusMeters: 200 }
      ],
      maxHeartRate: 186,
      functionalThresholdPower: 260,
      createdAt: 1,
      updatedAt: 1
    })

    await renderPage()

    expect(mockGetFitnessSettings).toHaveBeenCalledWith({
      actorId: AUTHOR_ID,
      serviceType: 'general'
    })
    expect(
      JSON.parse(
        screen
          .getByTestId('status-ride-1')
          .getAttribute('data-training-zones') ?? ''
      )
    ).toEqual({
      maxHeartRate: 186,
      restingHeartRate: null,
      functionalThresholdPower: 260
    })
  })

  it('gives anyone but the author no zone inputs, so their numbers stay on the server', async () => {
    mockGetServerAuthSession.mockResolvedValue({
      user: { email: 'viewer@activities.local' }
    } as never)
    mockGetActorFromSession.mockResolvedValue(buildViewer())

    await renderPage()

    expect(mockGetFitnessSettings).not.toHaveBeenCalledWith(
      expect.objectContaining({ serviceType: 'general' })
    )
    expect(
      screen.getByTestId('status-ride-1').getAttribute('data-training-zones')
    ).toBe('null')
  })

  // Every child here paints a background, so with the clip gone each corner a
  // child reaches has to be rounded by that child. That is only right while the
  // header wrapper stays first and the post block stays last: append another
  // painted block and a rounded row is notched into the middle of the card.
  it('keeps the header wrapper first and the post block last for a signed-in viewer', async () => {
    mockGetServerAuthSession.mockResolvedValue({
      user: { email: 'viewer@activities.local' }
    } as never)
    mockGetActorFromSession.mockResolvedValue(buildViewer())

    const card = await renderPage()

    expect(card.firstElementChild).toContainElement(
      screen.getByRole('heading', { name: 'Activity' })
    )
    expect(card.lastElementChild).toBe(rowFor('ride-1'))
  })

  it('puts the activity first and the sign-in callout last when logged out', async () => {
    const card = await renderPage()

    // Anchored on the callout's own text rather than a child index, so this
    // keeps meaning the right element if the card gains another block.
    const activity = rowFor('ride-1') as HTMLElement
    expect(activity.parentElement).toBe(card)
    const callout = screen
      .getByText('Join the conversation')
      .closest('div.bg-primary\\/5')
    expect(callout?.parentElement).toBe(card)
    expect(card.lastElementChild).toBe(callout)
  })

  it('leads with an sr-only heading when logged out, which has no header', async () => {
    const card = await renderPage()

    // The logged-out branch leads with an `sr-only` heading, which is out of
    // flow and paints nothing — and stays in the accessibility tree at every
    // width: a logged-out visitor has no mobile bar to carry the page's h1.
    expect(card.firstElementChild).toHaveClass('sr-only')
    expect(card.firstElementChild).not.toHaveClass('max-md:hidden')
  })

  it.each(['pending', 'processing', 'failed'] as const)(
    'keeps the activity layout while the file is %s, with no figures in its structured data',
    async (processingStatus) => {
      const unfinished = buildNote({
        ...buildFitnessNote(),
        fitness: {
          ...buildFitnessNote().fitness!,
          processingStatus,
          totalDistanceMeters: 25400
        }
      })
      mockResolveStatusFromPath.mockResolvedValueOnce({
        pathActor: PATH_ACTOR,
        status: unfinished,
        statusId: 'ride-1',
        fullStatusId: unfinished.url,
        isStatusHash: true
      })

      const element = await Page({
        params: Promise.resolve({
          actor: '@anna@activities.local',
          status: 'hash'
        })
      })
      const { container } = render(element)

      expect(
        screen.getByRole('heading', { level: 1, name: 'Activity' })
      ).toBeInTheDocument()
      const script = container.querySelector(
        'script[type="application/ld+json"]'
      )
      const jsonLd = JSON.parse(script?.innerHTML ?? '{}')
      expect(jsonLd['@type']).toBe('SocialMediaPosting')
      expect(jsonLd.about).toBeUndefined()
    }
  )

  it('renders JSON-LD SocialMediaPosting with ExerciseAction about for public fitness activity', async () => {
    const fitnessNoteWithDistance = buildNote({
      ...buildFitnessNote(),
      text: '',
      fitness: {
        ...buildFitnessNote().fitness!,
        totalDistanceMeters: 25400,
        totalDurationSeconds: 3600
      }
    })
    mockResolveStatusFromPath.mockResolvedValueOnce({
      pathActor: PATH_ACTOR,
      status: fitnessNoteWithDistance,
      statusId: 'ride-1',
      fullStatusId: fitnessNoteWithDistance.url,
      isStatusHash: true
    })

    const element = await Page({
      params: Promise.resolve({
        actor: '@anna@activities.local',
        status: 'hash'
      })
    })
    const { container } = render(element)
    const script = container.querySelector('script[type="application/ld+json"]')
    expect(script).toBeInTheDocument()
    const jsonLd = JSON.parse(script?.innerHTML ?? '{}')
    expect(jsonLd['@context']).toBe('https://schema.org')
    expect(jsonLd['@type']).toBe('SocialMediaPosting')
    expect(jsonLd.text).toBe('Cycling · 25.4 km · 1:00:00')
    expect(jsonLd.about).toEqual({
      '@type': 'ExerciseAction',
      exerciseType: 'ride',
      distance: {
        '@type': 'Distance',
        name: '25.40 km'
      }
    })
    expect(jsonLd.author).toEqual({
      '@type': 'Person',
      name: '@anna@activities.local',
      url: 'https://activities.local/@anna@activities.local'
    })
  })
})
