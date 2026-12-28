/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'

import { getActorStatuses } from '@/lib/client'

import { ActorTimelines } from './ActorTimelines'
import {
  FIXED_CURRENT_TIME,
  createAnnounceStatus,
  createFitnessStatus,
  createReplyStatus,
  createStatus,
  currentActorProfile,
  sampleAttachment,
  seenOnPostDeleted
} from './ActorTimelines.testUtils'

vi.mock('@/lib/client', () => ({
  getActorStatuses: vi.fn()
}))

vi.mock('@/lib/components/posts/posts', async () => ({
  Posts: (await import('./ActorTimelines.testUtils')).MockPosts
}))

// A local profile's Posts and Replies tabs render through the home feed; the
// same stand-in shows which statuses each tab hands it.
vi.mock('@/lib/components/posts/timeline-feed', async () => ({
  TimelineFeed: (await import('./ActorTimelines.testUtils')).MockPosts
}))

vi.mock('./ProfileGalleryTab', async () => ({
  ProfileGalleryTab: (await import('./ActorTimelines.testUtils'))
    .MockProfileGalleryTab
}))

vi.mock('./ActorMediaGallery', async () => ({
  ActorMediaGallery: (await import('./ActorTimelines.testUtils'))
    .MockActorMediaGallery
}))

vi.mock('@/lib/components/ui/button', async () => ({
  Button: (await import('./ActorTimelines.testUtils')).MockButton
}))

// The gallery panels are loaded lazily (next/dynamic); resolve them before the tests.
beforeAll(async () => {
  await import('./ActorMediaGallery')
  await import('./ProfileGalleryTab')
})

// The feed opens the tab the address names, and jsdom keeps one address for
// the whole file: start every test from the bare one.
beforeEach(() => {
  window.history.replaceState(null, '', '/')
})

describe('ActorTimelines', () => {
  const getActorStatusesMock = getActorStatuses as jest.Mock

  beforeEach(() => {
    getActorStatusesMock.mockReset()
  })

  it('renders posts using the currentTime prop, not a freshly computed Date.now()', () => {
    // Regression test for React hydration mismatch (error #418): the relative
    // timestamps in Posts must derive from the server-provided currentTime prop
    // so the SSR and client-hydration output match. Computing Date.now() inside
    // this client component produces a different value on the client and breaks
    // hydration.
    const dateNowSpy = vi
      .spyOn(Date, 'now')
      .mockReturnValue(FIXED_CURRENT_TIME + 5 * 60 * 1000)

    try {
      render(
        <ActorTimelines
          host="localhost:3000"
          actorId="https://remote.example/users/actor"
          statuses={[createStatus('https://remote.example/statuses/newer')]}
          attachments={[]}
          currentTime={FIXED_CURRENT_TIME}
          statusPagination={{
            nextPageUrl: null,
            prevPageUrl: null
          }}
        />
      )

      const renderedTimes = screen.getAllByTestId('posts-current-time')
      expect(renderedTimes.length).toBeGreaterThan(0)
      for (const node of renderedTimes) {
        expect(node).toHaveTextContent(String(FIXED_CURRENT_TIME))
      }
    } finally {
      dateNowSpy.mockRestore()
    }
  })

  it('enables interactive post actions when a current actor is provided', () => {
    render(
      <ActorTimelines
        host="localhost:3000"
        actorId="https://remote.example/users/actor"
        statuses={[createStatus('https://remote.example/statuses/post')]}
        attachments={[]}
        currentTime={FIXED_CURRENT_TIME}
        currentActor={currentActorProfile}
        statusPagination={{ nextPageUrl: null, prevPageUrl: null }}
      />
    )

    for (const node of screen.getAllByTestId('posts-show-actions')) {
      expect(node).toHaveTextContent('true')
    }
    for (const node of screen.getAllByTestId('posts-read-only-stats')) {
      expect(node).toHaveTextContent('false')
    }
  })

  it('renders read-only engagement stats for logged-out viewers', () => {
    render(
      <ActorTimelines
        host="localhost:3000"
        actorId="https://remote.example/users/actor"
        statuses={[createStatus('https://remote.example/statuses/post')]}
        attachments={[]}
        currentTime={FIXED_CURRENT_TIME}
        statusPagination={{ nextPageUrl: null, prevPageUrl: null }}
      />
    )

    for (const node of screen.getAllByTestId('posts-show-actions')) {
      expect(node).toHaveTextContent('false')
    }
    for (const node of screen.getAllByTestId('posts-read-only-stats')) {
      expect(node).toHaveTextContent('true')
    }
  })

  it('separates replies from posts across the Posts and Replies tabs', () => {
    render(
      <ActorTimelines
        host="localhost:3000"
        actorId="https://remote.example/users/actor"
        statuses={[
          createStatus('https://remote.example/statuses/post'),
          createReplyStatus('https://remote.example/statuses/reply')
        ]}
        attachments={[]}
        currentTime={FIXED_CURRENT_TIME}
        statusPagination={{ nextPageUrl: null, prevPageUrl: null }}
      />
    )

    // Posts is the tab it opens on: the post is there, the reply is not.
    expect(screen.getByRole('radio', { name: 'Posts' })).toBeChecked()
    expect(
      screen.getByText('https://remote.example/statuses/post')
    ).toBeInTheDocument()
    expect(
      screen.queryByText('https://remote.example/statuses/reply')
    ).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: 'Replies' }))

    expect(screen.getByRole('radio', { name: 'Replies' })).toBeChecked()
    expect(
      screen.getByText('https://remote.example/statuses/reply')
    ).toBeInTheDocument()
    expect(
      screen.queryByText('https://remote.example/statuses/post')
    ).not.toBeInTheDocument()
  })

  it('moves between tabs with the arrow keys', () => {
    render(
      <ActorTimelines
        host="localhost:3000"
        actorId="https://remote.example/users/actor"
        statuses={[createStatus('https://remote.example/statuses/post')]}
        attachments={[]}
        currentTime={FIXED_CURRENT_TIME}
        statusPagination={{ nextPageUrl: null, prevPageUrl: null }}
      />
    )

    const posts = screen.getByRole('radio', { name: 'Posts' })
    posts.focus()
    fireEvent.keyDown(posts, { key: 'ArrowRight' })

    expect(screen.getByRole('radio', { name: 'Replies' })).toBeChecked()
  })

  it('says so when the Replies tab has nothing to show', () => {
    render(
      <ActorTimelines
        host="localhost:3000"
        actorId="https://remote.example/users/actor"
        statuses={[createStatus('https://remote.example/statuses/post')]}
        attachments={[]}
        currentTime={FIXED_CURRENT_TIME}
        statusPagination={{ nextPageUrl: null, prevPageUrl: null }}
      />
    )

    fireEvent.click(screen.getByRole('radio', { name: 'Replies' }))

    expect(screen.getByText('No replies yet')).toBeInTheDocument()
  })

  it('omits the Fitness tab when the actor has no fitness data', () => {
    render(
      <ActorTimelines
        host="localhost:3000"
        actorId="https://remote.example/users/actor"
        statuses={[createStatus('https://remote.example/statuses/post')]}
        attachments={[]}
        currentTime={FIXED_CURRENT_TIME}
        statusPagination={{ nextPageUrl: null, prevPageUrl: null }}
      />
    )

    expect(
      screen.queryByRole('radio', { name: 'Fitness' })
    ).not.toBeInTheDocument()
  })

  it('shows fitness posts under the Fitness tab when the actor has fitness data', () => {
    render(
      <ActorTimelines
        host="localhost:3000"
        actorId="https://remote.example/users/actor"
        statuses={[
          createStatus('https://remote.example/statuses/post'),
          createFitnessStatus('https://remote.example/statuses/run')
        ]}
        attachments={[]}
        currentTime={FIXED_CURRENT_TIME}
        hasFitnessData
        statusPagination={{ nextPageUrl: null, prevPageUrl: null }}
      />
    )

    fireEvent.click(screen.getByRole('radio', { name: 'Fitness' }))

    expect(screen.getByRole('radio', { name: 'Fitness' })).toBeChecked()
    // Only the Fitness panel is mounted now, so the activity shows once and
    // the plain post (a Posts-tab item) is gone.
    expect(
      screen.getAllByText('https://remote.example/statuses/run')
    ).toHaveLength(1)
    expect(
      screen.queryByText('https://remote.example/statuses/post')
    ).not.toBeInTheDocument()
  })

  it.each([
    { description: 'links the fitness feed when it is public', feed: true },
    { description: 'has no feed link when the feed is not public', feed: false }
  ])('on the Fitness tab $description', ({ feed }) => {
    render(
      <ActorTimelines
        host="localhost:3000"
        actorId="https://local.example/users/me"
        statuses={[createFitnessStatus('https://local.example/statuses/run')]}
        attachments={[]}
        currentTime={FIXED_CURRENT_TIME}
        hasFitnessData
        fitnessFeedUrl={feed ? 'https://local.example/@me/fitness.rss' : null}
        statusPagination={{ nextPageUrl: null, prevPageUrl: null }}
      />
    )
    const getLink = () =>
      screen.queryByRole('link', { name: 'Fitness RSS feed' })
    expect(getLink()).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: 'Fitness' }))

    if (feed) {
      expect(getLink()).toHaveAttribute(
        'href',
        'https://local.example/@me/fitness.rss'
      )
    } else {
      expect(getLink()).not.toBeInTheDocument()
    }
  })

  describe('Gallery tab', () => {
    const renderTimelines = (
      props: Partial<React.ComponentProps<typeof ActorTimelines>> = {}
    ) =>
      render(
        <ActorTimelines
          host="localhost:3000"
          actorId="https://local.example/users/me"
          statuses={[createStatus('https://local.example/statuses/post')]}
          attachments={[sampleAttachment]}
          currentTime={FIXED_CURRENT_TIME}
          statusPagination={{ nextPageUrl: null, prevPageUrl: null }}
          {...props}
        />
      )

    it('is offered after Media and before Fitness when the viewer may see gallery photos', async () => {
      renderTimelines({
        hasFitnessData: true,
        gallerySubviews: ['subjects', 'recent']
      })

      const names = screen
        .getAllByRole('radio')
        .map((radio) => radio.textContent)
      expect(names).toEqual(['Posts', 'Replies', 'Media', 'Gallery', 'Fitness'])

      fireEvent.click(screen.getByRole('radio', { name: 'Gallery' }))
      expect(await screen.findByTestId('mock-gallery-tab')).toHaveTextContent(
        'subjects,recent:false'
      )
    })

    it('is offered when only albums are available and clicking it opens the gallery tab with albums', async () => {
      renderTimelines({
        handle: 'me',
        gallerySubviews: ['albums']
      })

      expect(screen.getByRole('radio', { name: 'Gallery' })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('radio', { name: 'Gallery' }))
      expect(await screen.findByTestId('mock-gallery-tab')).toHaveTextContent(
        'albums:false'
      )
    })

    it('is left out when only albums are available and there is no handle', () => {
      renderTimelines({ gallerySubviews: ['albums'] })
      expect(
        screen.queryByRole('radio', { name: 'Gallery' })
      ).not.toBeInTheDocument()
    })

    it('is left out without gallery photos', () => {
      renderTimelines({ gallerySubviews: [] })
      expect(
        screen.queryByRole('radio', { name: 'Gallery' })
      ).not.toBeInTheDocument()
      expect(screen.queryByTestId('mock-gallery-tab')).not.toBeInTheDocument()
    })
  })

  it('surfaces a newly created reply on the viewer’s own profile', () => {
    render(
      <ActorTimelines
        host="localhost:3000"
        actorId="https://local.example/users/me"
        statuses={[createStatus('https://local.example/statuses/post')]}
        attachments={[]}
        currentTime={FIXED_CURRENT_TIME}
        currentActor={currentActorProfile}
        isCurrentUser
        statusPagination={{ nextPageUrl: null, prevPageUrl: null }}
      />
    )

    expect(
      screen.queryByText('https://local.example/statuses/new-reply')
    ).not.toBeInTheDocument()

    fireEvent.click(screen.getAllByTestId('trigger-reply-created')[0])

    // The new reply is a reply, so it lands under the Replies tab feed.
    fireEvent.click(screen.getByRole('radio', { name: 'Replies' }))
    expect(
      screen.getByText('https://local.example/statuses/new-reply')
    ).toBeInTheDocument()
  })

  it.each([
    {
      description: 'a reply to an unloaded parent',
      loaded: [createStatus('https://remote.example/statuses/post')],
      tab: 'Replies'
    },
    {
      description: 'a reply to an own top-level post',
      loaded: [createStatus('https://remote.example/statuses/parent')],
      tab: 'Posts'
    },
    {
      description: 'a reply under an own Replies thread',
      loaded: [createReplyStatus('https://remote.example/statuses/parent')],
      repliesTab: ['https://remote.example/statuses/parent'],
      tab: 'Replies'
    }
  ])(
    'puts $description written on a local profile on $tab',
    ({ loaded, repliesTab = [], tab }) => {
      render(
        <ActorTimelines
          host="[REDACTED]"
          actorId="https://remote.example/users/actor"
          statuses={loaded}
          repliesTabStatusIds={repliesTab}
          attachments={[]}
          currentTime={FIXED_CURRENT_TIME}
          currentActor={currentActorProfile}
          isCurrentUser
          statusPagination={{ nextPageUrl: null, prevPageUrl: null }}
        />
      )

      // Written from whichever tab shows the loaded post.
      if (repliesTab.length > 0) {
        fireEvent.click(screen.getByRole('radio', { name: 'Replies' }))
      }
      fireEvent.click(screen.getAllByTestId('trigger-reply-created')[0])

      // It lands on the tab the server would put it on, and only there.
      const otherTab = tab === 'Posts' ? 'Replies' : 'Posts'
      fireEvent.click(screen.getByRole('radio', { name: tab }))
      expect(
        screen.getByText('https://local.example/statuses/new-reply')
      ).toBeInTheDocument()
      fireEvent.click(screen.getByRole('radio', { name: otherTab }))
      expect(
        screen.queryByText('https://local.example/statuses/new-reply')
      ).not.toBeInTheDocument()
    }
  )

  it('does not inject a reply into another actor’s profile feed', () => {
    render(
      <ActorTimelines
        host="localhost:3000"
        actorId="https://remote.example/users/actor"
        statuses={[createStatus('https://remote.example/statuses/post')]}
        attachments={[]}
        currentTime={FIXED_CURRENT_TIME}
        currentActor={currentActorProfile}
        statusPagination={{ nextPageUrl: null, prevPageUrl: null }}
      />
    )

    fireEvent.click(screen.getAllByTestId('trigger-reply-created')[0])

    expect(
      screen.queryByText('https://local.example/statuses/new-reply')
    ).not.toBeInTheDocument()
  })

  it('replaces an edited post in place across the feed', () => {
    const postId = 'https://remote.example/statuses/editable'
    render(
      <ActorTimelines
        host="localhost:3000"
        actorId="https://remote.example/users/actor"
        statuses={[createStatus(postId)]}
        attachments={[]}
        currentTime={FIXED_CURRENT_TIME}
        currentActor={currentActorProfile}
        statusPagination={{ nextPageUrl: null, prevPageUrl: null }}
      />
    )

    expect(screen.getByTestId(`like-flag-${postId}`)).toHaveTextContent(
      'false:0'
    )

    fireEvent.click(screen.getByTestId(`trigger-update-${postId}`))

    expect(screen.getByTestId(`like-flag-${postId}`)).toHaveTextContent(
      'false:99'
    )
  })

  it('keeps the post-deleted callback stable across status updates', () => {
    // Memoized post rows re-render when a callback changes identity, so a like
    // or an edit must not hand Posts a new onPostDeleted.
    const postId = 'https://remote.example/statuses/stable-callback'
    seenOnPostDeleted.length = 0
    render(
      <ActorTimelines
        host="localhost:3000"
        actorId="https://remote.example/users/actor"
        statuses={[
          createStatus(postId),
          createStatus('https://remote.example/statuses/other')
        ]}
        attachments={[]}
        currentTime={FIXED_CURRENT_TIME}
        currentActor={currentActorProfile}
        statusPagination={{ nextPageUrl: null, prevPageUrl: null }}
      />
    )

    fireEvent.click(screen.getByTestId(`trigger-like-${postId}`))
    fireEvent.click(screen.getByTestId(`trigger-update-${postId}`))

    expect(seenOnPostDeleted.length).toBeGreaterThan(2)
    expect(new Set(seenOnPostDeleted).size).toBe(1)
  })

  it('keeps like state in sync across the feed when a post is liked', () => {
    const postId = 'https://remote.example/statuses/likeable'
    render(
      <ActorTimelines
        host="localhost:3000"
        actorId="https://remote.example/users/actor"
        statuses={[createStatus(postId)]}
        attachments={[]}
        currentTime={FIXED_CURRENT_TIME}
        currentActor={currentActorProfile}
        statusPagination={{ nextPageUrl: null, prevPageUrl: null }}
      />
    )

    expect(screen.getByTestId(`like-flag-${postId}`)).toHaveTextContent(
      'false:0'
    )

    fireEvent.click(screen.getByTestId(`trigger-like-${postId}`))

    expect(screen.getByTestId(`like-flag-${postId}`)).toHaveTextContent(
      'true:1'
    )
  })

  it('keeps bookmark state in sync across the feed when a post is bookmarked', () => {
    const postId = 'https://remote.example/statuses/bookmarkable'
    render(
      <ActorTimelines
        host="localhost:3000"
        actorId="https://remote.example/users/actor"
        statuses={[createStatus(postId)]}
        attachments={[]}
        currentTime={FIXED_CURRENT_TIME}
        currentActor={currentActorProfile}
        statusPagination={{ nextPageUrl: null, prevPageUrl: null }}
      />
    )

    expect(screen.getByTestId(`bookmark-flag-${postId}`)).toHaveTextContent(
      'false'
    )

    fireEvent.click(screen.getByTestId(`trigger-bookmark-${postId}`))

    expect(screen.getByTestId(`bookmark-flag-${postId}`)).toHaveTextContent(
      'true'
    )
  })

  it('removes a boost of a post when that post is deleted', () => {
    const originalId = 'https://local.example/statuses/original'
    const boostId = 'https://local.example/statuses/boost'
    const original = createStatus(originalId)
    render(
      <ActorTimelines
        host="localhost:3000"
        actorId="https://local.example/users/me"
        statuses={[createAnnounceStatus(boostId, original), original]}
        attachments={[]}
        currentTime={FIXED_CURRENT_TIME}
        currentActor={currentActorProfile}
        isCurrentUser
        statusPagination={{ nextPageUrl: null, prevPageUrl: null }}
      />
    )

    expect(screen.getByText(boostId)).toBeInTheDocument()
    expect(screen.getByText(originalId)).toBeInTheDocument()

    fireEvent.click(screen.getAllByTestId(`trigger-delete-${originalId}`)[0])

    expect(screen.queryByText(boostId)).not.toBeInTheDocument()
    expect(screen.queryByText(originalId)).not.toBeInTheDocument()
  })

  it('updates a boost of a post when that post is updated', () => {
    const originalId = 'https://local.example/statuses/original'
    const boostId = 'https://local.example/statuses/boost'
    const original = createStatus(originalId)
    render(
      <ActorTimelines
        host="localhost:3000"
        actorId="https://local.example/users/me"
        statuses={[createAnnounceStatus(boostId, original)]}
        attachments={[]}
        currentTime={FIXED_CURRENT_TIME}
        currentActor={currentActorProfile}
        isCurrentUser
        statusPagination={{ nextPageUrl: null, prevPageUrl: null }}
      />
    )

    expect(screen.getByTestId(`like-flag-${originalId}`)).toHaveTextContent(
      'false:0'
    )

    fireEvent.click(screen.getByTestId(`trigger-update-${originalId}`))

    expect(screen.getByTestId(`like-flag-${originalId}`)).toHaveTextContent(
      'false:99'
    )
  })
})
