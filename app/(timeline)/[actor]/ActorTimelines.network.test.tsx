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

beforeAll(async () => {
  await import('./ActorMediaGallery')
  await import('./ProfileGalleryTab')
})

const PATH = '/@maya@example.com'

const renderProfile = (
  props: Partial<ComponentProps<typeof ActorTimelines>> = {}
) =>
  render(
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

describe('ActorTimelines on a merged profile', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', PATH)
  })

  it('puts the network menu on the tab row, on the open tab', () => {
    renderProfile()

    const tabs = screen.getByRole('radiogroup', { name: 'Profile sections' })
    const menu = screen.getByTestId('network-menu')
    expect(menu).toHaveTextContent(`${PATH} all posts`)
    expect(tabs.parentElement).toBe(menu.parentElement)
    // Four tabs fit a phone beside the menu's icon button.
    expect(tabs.className).toMatch(/max-sm:\*:px-3/)

    fireEvent.click(screen.getByRole('radio', { name: 'Media' }))
    expect(menu).toHaveTextContent(`${PATH} all media`)
  })

  it('shows the menu alone when the profile has one tab', () => {
    renderProfile({
      attachments: [],
      tabVisibility: {
        replies: false,
        media: false,
        gallery: false,
        fitness: false
      }
    })

    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument()
    expect(screen.getByTestId('network-menu')).toHaveTextContent(
      `${PATH} all posts`
    )
  })

  it.each([
    { name: 'no network', props: { network: undefined } },
    { name: 'no profile path', props: { profilePath: undefined } }
  ])('has no menu and full-width tab padding with $name', ({ props }) => {
    renderProfile(props)

    expect(screen.queryByTestId('network-menu')).not.toBeInTheDocument()
    expect(
      screen.getByRole('radiogroup', { name: 'Profile sections' }).className
    ).not.toMatch(/px-3/)
  })
})

describe('ActorTimelines tab in the address', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', `${PATH}?network=bluesky`)
  })

  it('opens the tab the address names', () => {
    renderProfile({ initialTab: 'media' })

    expect(screen.getByRole('radio', { name: 'Media' })).toBeChecked()
    expect(screen.getByTestId('network-menu')).toHaveTextContent(
      `${PATH} all media`
    )
  })

  it('opens Posts when the address names a tab this profile lacks', () => {
    renderProfile({ initialTab: 'gallery' })

    expect(screen.getByRole('radio', { name: 'Posts' })).toBeChecked()
    expect(screen.getByTestId('network-menu')).toHaveTextContent(
      `${PATH} all posts`
    )
  })

  it('writes the open tab to the address and keeps the other parameters', () => {
    renderProfile({ network: undefined })

    fireEvent.click(screen.getByRole('radio', { name: 'Media' }))
    expect(window.location.search).toBe('?network=bluesky&tab=media')

    fireEvent.click(screen.getByRole('radio', { name: 'Posts' }))
    expect(window.location.search).toBe('?network=bluesky')
  })

  it('keeps the history state the router stored', () => {
    window.history.replaceState({ tree: 'kept' }, '', PATH)
    renderProfile()

    fireEvent.click(screen.getByRole('radio', { name: 'Replies' }))
    expect(window.location.search).toBe('?tab=replies')
    expect(window.history.state).toEqual({ tree: 'kept' })
  })
})
