/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'

import { unmute, updateFollowPreferences } from '@/lib/client'
import type { Relationship as MastodonRelationship } from '@/lib/types/mastodon/account/relationship'

import { ProfileMoreMenu } from './ProfileMoreMenu'

const refresh = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh })
}))

vi.mock('@/lib/client', () => ({
  unmute: vi.fn(),
  updateFollowPreferences: vi.fn()
}))

// The dialogs have their own tests; here they only say they opened.
vi.mock('@/lib/components/posts/actions/post-menu-dialogs', () => ({
  MuteDialog: ({ open, actorName }: { open: boolean; actorName: string }) =>
    open ? <div role="dialog">Mute {actorName}?</div> : null,
  BlockDialog: ({ open, actorName }: { open: boolean; actorName: string }) =>
    open ? <div role="dialog">Block {actorName}?</div> : null
}))

vi.mock('@/lib/components/posts/actions/report-dialog', () => ({
  ReportDialog: ({
    open,
    actorName,
    forwardDomain
  }: {
    open: boolean
    actorName?: string
    forwardDomain?: string
  }) =>
    open ? (
      <div role="dialog" data-forward-domain={forwardDomain}>
        Report {actorName}?
      </div>
    ) : null
}))

vi.mock('./AddToFeedDialog', () => ({
  AddToFeedDialog: ({
    open,
    actorName,
    accountId,
    followState
  }: {
    open: boolean
    actorName: string
    accountId: string
    followState: string
  }) =>
    open ? (
      <div role="dialog">
        Feeds for {actorName}: {accountId}, {followState}
      </div>
    ) : null
}))

const targetActorId = 'https://remote.example/users/mira'

const relationship = (
  overrides: Partial<MastodonRelationship> = {}
): MastodonRelationship => ({
  id: 'mira',
  following: true,
  showing_reblogs: true,
  notifying: false,
  followed_by: false,
  blocking: false,
  blocked_by: false,
  muting: false,
  muting_notifications: false,
  muting_expires_at: null,
  requested: false,
  requested_by: false,
  domain_blocking: false,
  endorsed: false,
  languages: null,
  note: '',
  ...overrides
})

const renderMenu = (
  props: Partial<Parameters<typeof ProfileMoreMenu>[0]> = {}
) => {
  const onChange = vi.fn()
  const onError = vi.fn()
  const onReported = vi.fn()
  const onFeedsSaved = vi.fn()
  render(
    <ProfileMoreMenu
      targetActorId={targetActorId}
      targetName="Mira Okafor"
      relationship={relationship()}
      feedUrl="https://remote.example/@mira.rss"
      canHideReposts
      canAddToFeed
      onChange={onChange}
      onError={onError}
      onReported={onReported}
      onFeedsSaved={onFeedsSaved}
      {...props}
    />
  )
  return { onChange, onError, onReported }
}

// Radix opens its menu via pointer events that jsdom can't lay out; drive it
// from the keyboard.
const openMenu = async () => {
  fireEvent.keyDown(
    screen.getByRole('button', { name: 'More options for Mira Okafor' }),
    { key: 'ArrowDown' }
  )
  return screen.findByRole('menu')
}

const itemNames = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole('menuitem')
    .map((item) => item.textContent)

describe('ProfileMoreMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('lists Hide reposts, RSS feed, Mute, Block and Report in order', async () => {
    renderMenu()
    const menu = await openMenu()
    expect(itemNames(menu)).toEqual([
      'Hide reposts from Mira OkaforPosts Mira Okafor writes still show in Timeline',
      'Add to custom feed',
      'RSS feed',
      'Mute Mira Okafor',
      'Block Mira Okafor',
      'Report Mira Okafor'
    ])
    expect(within(menu).getAllByRole('separator')).toHaveLength(2)
    expect(
      within(menu).getByRole('menuitem', { name: /Hide reposts/ })
    ).toHaveAccessibleDescription(
      'Posts Mira Okafor writes still show in Timeline'
    )
    expect(
      within(menu).getByRole('menuitem', { name: 'RSS feed' })
    ).toHaveAttribute('href', 'https://remote.example/@mira.rss')
  })

  it('lists the fitness feed under the RSS feed', async () => {
    const fitnessFeedUrl = 'https://remote.example/@mira/fitness.rss'
    renderMenu({ fitnessFeedUrl })
    const menu = await openMenu()
    expect(itemNames(menu).slice(2, 4)).toEqual([
      'RSS feed',
      'Fitness RSS feed'
    ])
    expect(
      within(menu).getByRole('menuitem', { name: 'Fitness RSS feed' })
    ).toHaveAttribute('href', fitnessFeedUrl)
  })

  it('offers Hide reposts only while following', async () => {
    renderMenu({ relationship: relationship({ following: false }) })
    const menu = await openMenu()
    expect(
      within(menu).queryByRole('menuitem', { name: /reposts/ })
    ).not.toBeInTheDocument()
  })

  it('hides reposts through the follow, and refreshes Home', async () => {
    const next = relationship({ showing_reblogs: false })
    vi.mocked(updateFollowPreferences).mockResolvedValue(next)
    const { onChange } = renderMenu()
    const menu = await openMenu()
    fireEvent.click(
      within(menu).getByRole('menuitem', {
        name: /Hide reposts from Mira Okafor/
      })
    )
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(next))
    expect(updateFollowPreferences).toHaveBeenCalledWith({
      targetActorId,
      reblogs: false
    })
    expect(refresh).toHaveBeenCalled()
  })

  it('shows reposts again once they are hidden', async () => {
    vi.mocked(updateFollowPreferences).mockResolvedValue(relationship())
    renderMenu({ relationship: relationship({ showing_reblogs: false }) })
    const menu = await openMenu()
    fireEvent.click(
      within(menu).getByRole('menuitem', {
        name: 'Show reposts from Mira Okafor'
      })
    )
    await waitFor(() =>
      expect(updateFollowPreferences).toHaveBeenCalledWith({
        targetActorId,
        reblogs: true
      })
    )
  })

  it('reports a refused change to the row', async () => {
    vi.mocked(updateFollowPreferences).mockRejectedValue(new Error('no'))
    const { onError } = renderMenu()
    const menu = await openMenu()
    fireEvent.click(
      within(menu).getByRole('menuitem', { name: /Hide reposts/ })
    )
    await waitFor(() =>
      expect(onError).toHaveBeenCalledWith(
        'Could not hide reposts. Please try again.'
      )
    )
  })

  it('opens the Mute, Block and Report dialogs', async () => {
    renderMenu({ reportForwardDomain: 'remote.example' })
    for (const name of ['Mute', 'Block', 'Report']) {
      const menu = await openMenu()
      fireEvent.click(
        within(menu).getByRole('menuitem', { name: `${name} Mira Okafor` })
      )
      expect(await screen.findByRole('dialog')).toHaveTextContent(
        `${name} Mira Okafor?`
      )
    }
    expect(screen.getByRole('dialog')).toHaveAttribute(
      'data-forward-domain',
      'remote.example'
    )
  })

  it.each([
    { state: 'following', overrides: {} },
    { state: 'requested', overrides: { following: false, requested: true } },
    { state: 'none', overrides: { following: false } }
  ])(
    'opens Add to custom feed for the account, follow state $state',
    async ({ state, overrides }) => {
      renderMenu({ relationship: relationship(overrides) })
      const menu = await openMenu()
      fireEvent.click(
        within(menu).getByRole('menuitem', { name: 'Add to custom feed' })
      )
      expect(await screen.findByRole('dialog')).toHaveTextContent(
        `Feeds for Mira Okafor: mira, ${state}`
      )
    }
  )

  it('unmutes straight from the menu, and puts a refusal under the row', async () => {
    vi.mocked(unmute).mockRejectedValue(new Error('network'))
    const { onError } = renderMenu({
      relationship: relationship({ muting: true })
    })
    const menu = await openMenu()
    fireEvent.click(
      within(menu).getByRole('menuitem', { name: 'Unmute Mira Okafor' })
    )
    await waitFor(() =>
      expect(onError).toHaveBeenCalledWith(
        'Failed to unmute account. Please try again.'
      )
    )
  })

  it('keeps only the feed and Report while blocked', async () => {
    renderMenu({ relationship: relationship({ blocking: true }) })
    const menu = await openMenu()
    expect(itemNames(menu)).toEqual(['RSS feed', 'Report Mira Okafor'])
  })

  it('offers Report but no repost setting or custom feed when told not to (Bluesky)', async () => {
    renderMenu({ canHideReposts: false, canAddToFeed: false, feedUrl: null })
    const menu = await openMenu()
    expect(itemNames(menu)).toEqual([
      'Mute Mira Okafor',
      'Block Mira Okafor',
      'Report Mira Okafor'
    ])
  })
})
