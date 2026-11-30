/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'

import { ActorTimelines } from './ActorTimelines'
import {
  FIXED_CURRENT_TIME,
  currentActorProfile,
  sampleAttachment
} from './ActorTimelines.testUtils'

vi.mock('@/lib/client', () => ({
  getActorStatuses: vi.fn()
}))

vi.mock('@/lib/components/posts/posts', async () => ({
  Posts: (await import('./ActorTimelines.testUtils')).MockPosts
}))

vi.mock('./ProfileGalleryTab', async () => ({
  ProfileGalleryTab: (await import('./ActorTimelines.testUtils'))
    .MockProfileGalleryTab
}))

vi.mock('./ActorMediaGallery', async () => ({
  ActorMediaGallery: (await import('./ActorTimelines.testUtils'))
    .MockActorMediaGallery
}))

// What `useSearchParams` hands the feed: a new object whenever the router's
// address changes. Null without a router, as in every other test of the feed.
const addressSearch = vi.hoisted(() => ({
  current: null as URLSearchParams | null
}))
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useSearchParams: () => addressSearch.current
}))

// The menu itself is covered by ProfileNetworkMenu.test.tsx; here it shows
// what the feed hands it.
vi.mock('./ProfileNetworkMenu', () => ({
  ProfileNetworkMenu: ({
    path,
    active,
    tab
  }: {
    path: string
    active: string
    tab: string
  }) => <div data-testid="network-menu">{`${path} ${active} ${tab}`}</div>
}))

// The gallery panels and the menu are loaded lazily (next/dynamic): resolve
// them before the tests.
beforeAll(async () => {
  await import('./ActorMediaGallery')
  await import('./ProfileGalleryTab')
  await import('./ProfileNetworkMenu')
})

const PATH = '/@maya@example.com'

type Props = Partial<ComponentProps<typeof ActorTimelines>>

const profile = (props: Props = {}) => (
  <ActorTimelines
    host="example.com"
    actorId="https://example.com/users/maya"
    statuses={[]}
    attachments={[sampleAttachment]}
    currentTime={FIXED_CURRENT_TIME}
    currentActor={currentActorProfile}
    statusPagination={{ nextPageUrl: null, prevPageUrl: null }}
    network="all"
    profilePath={PATH}
    {...props}
  />
)

const renderProfile = (props: Props = {}) => render(profile(props))

const ONE_TAB = {
  attachments: [],
  tabVisibility: {
    replies: false,
    media: false,
    gallery: false,
    fitness: false
  }
}

beforeEach(() => {
  addressSearch.current = null
})

describe('ActorTimelines on a merged profile', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', PATH)
  })

  it('puts the network menu on the tab row, on the open tab', async () => {
    renderProfile()

    const tabs = screen.getByRole('radiogroup', { name: 'Profile sections' })
    const menu = await screen.findByTestId('network-menu')
    expect(menu).toHaveTextContent(`${PATH} all posts`)
    // One row, the menu after the tabs.
    expect(tabs.nextElementSibling).toBe(menu)
    expect(tabs.parentElement).toHaveClass('flex', 'items-center')
    expect(tabs.parentElement?.className).not.toMatch(/flex-col|flex-wrap/)
    // Four tabs fit a phone beside the menu's icon button.
    expect(tabs.className).toMatch(/max-sm:\*:px-3/)

    fireEvent.click(screen.getByRole('radio', { name: 'Media' }))
    expect(menu).toHaveTextContent(`${PATH} all media`)
  })

  it('shows the menu alone when the profile has one tab', async () => {
    renderProfile(ONE_TAB)

    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument()
    expect(await screen.findByTestId('network-menu')).toHaveTextContent(
      `${PATH} all posts`
    )
  })

  it.each([
    { name: 'no network', props: { network: undefined } },
    { name: 'no profile path', props: { profilePath: undefined } }
  ])('has no menu and full-width tab padding with $name', ({ props }) => {
    const { container } = renderProfile(props)

    // Neither the menu nor the placeholder its lazy chunk shows while loading.
    expect(screen.queryByTestId('network-menu')).not.toBeInTheDocument()
    expect(container.querySelector('.skeleton')).not.toBeInTheDocument()
    expect(
      screen.getByRole('radiogroup', { name: 'Profile sections' }).className
    ).not.toMatch(/px-3/)
  })
})

describe('ActorTimelines tab in the address', () => {
  const openAt = (search: string) =>
    window.history.replaceState(null, '', `${PATH}${search}`)
  const checkedTab = () => screen.getByRole('radio', { checked: true })

  beforeEach(() => openAt(''))
  afterEach(() => vi.restoreAllMocks())

  it('opens the tab the address names', async () => {
    openAt('?network=bluesky&tab=media')
    renderProfile({ initialTab: 'media' })

    expect(checkedTab()).toHaveAccessibleName('Media')
    expect(await screen.findByTestId('network-menu')).toHaveTextContent(
      `${PATH} all media`
    )
    expect(window.location.search).toBe('?network=bluesky&tab=media')
  })

  it('opens Posts and drops a tab this profile lacks from the address', async () => {
    openAt('?network=bluesky&tab=gallery')
    renderProfile({ initialTab: 'gallery' })

    expect(checkedTab()).toHaveAccessibleName('Posts')
    expect(await screen.findByTestId('network-menu')).toHaveTextContent(
      `${PATH} all posts`
    )
    expect(window.location.search).toBe('?network=bluesky')
  })

  it('does not jump to a tab that turns up after the page opened without it', () => {
    openAt('?tab=media')
    const { rerender } = renderProfile({ initialTab: 'media', attachments: [] })
    expect(checkedTab()).toHaveAccessibleName('Posts')
    expect(window.location.search).toBe('')

    rerender(profile({ initialTab: 'media' }))
    expect(screen.getByRole('radio', { name: 'Media' })).toBeInTheDocument()
    expect(checkedTab()).toHaveAccessibleName('Posts')
  })

  it('opens Posts and clears the address when the open tab goes away', () => {
    openAt('?tab=media')
    const { rerender } = renderProfile({ initialTab: 'media' })
    expect(checkedTab()).toHaveAccessibleName('Media')

    // The last photo is gone: the profile has no Media tab any more.
    rerender(profile({ initialTab: 'media', attachments: [] }))
    expect(
      screen.queryByRole('radio', { name: 'Media' })
    ).not.toBeInTheDocument()
    expect(checkedTab()).toHaveAccessibleName('Posts')
    expect(window.location.search).toBe('')
  })

  it('opens the tab of the address on a page the router kept from before it', () => {
    openAt('?tab=media')
    renderProfile({ initialTab: undefined })

    expect(checkedTab()).toHaveAccessibleName('Media')
  })

  it('follows the address when a navigation changes it under the feed', () => {
    addressSearch.current = new URLSearchParams()
    const { rerender } = renderProfile()
    expect(checkedTab()).toHaveAccessibleName('Posts')
    fireEvent.click(screen.getByRole('radio', { name: 'Media' }))
    expect(window.location.search).toBe('?tab=media')

    // The sidebar's Profile link: the same page, without the tab.
    openAt('')
    addressSearch.current = new URLSearchParams()
    rerender(profile())

    expect(checkedTab()).toHaveAccessibleName('Posts')
    expect(window.location.search).toBe('')
  })

  it('drops the tab from the address of a profile with no tab strip', () => {
    openAt('?network=bluesky&tab=media')
    renderProfile({ ...ONE_TAB, initialTab: 'media' })

    expect(window.location.search).toBe('?network=bluesky')
  })

  it('writes the open tab to the address and keeps the other parameters', () => {
    openAt('?network=bluesky')
    renderProfile({ network: undefined })

    fireEvent.click(screen.getByRole('radio', { name: 'Media' }))
    expect(window.location.search).toBe('?network=bluesky&tab=media')

    fireEvent.click(screen.getByRole('radio', { name: 'Posts' }))
    expect(window.location.search).toBe('?network=bluesky')
  })

  it('replaces the address with a null state and adds no history entry', () => {
    // The state the router stores on every entry, with its marker.
    window.history.replaceState({ __NA: true }, '', PATH)
    renderProfile()
    const replaceState = vi.spyOn(window.history, 'replaceState')
    const pushState = vi.spyOn(window.history, 'pushState')
    const entries = window.history.length

    fireEvent.click(screen.getByRole('radio', { name: 'Replies' }))

    expect(window.location.search).toBe('?tab=replies')
    // Null, never the stored state: Next takes a state carrying its marker
    // for its own write and leaves the router on the old address.
    expect(replaceState).toHaveBeenCalledTimes(1)
    expect(replaceState).toHaveBeenCalledWith(null, '', expect.any(URL))
    expect(pushState).not.toHaveBeenCalled()
    expect(window.history.length).toBe(entries)
  })
})
