/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import type { ComponentProps } from 'react'

import { MainPageTimeline } from './MainPageTimeline'
import {
  FIXED_CURRENT_TIME,
  installIntersectionObserver,
  profile,
  resetIntersectionObserver
} from './MainPageTimeline.testUtils'

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    refresh: vi.fn()
  })
}))

vi.mock('@/lib/client', () => ({
  getTimeline: vi.fn()
}))

vi.mock('@/lib/components/announcements/useAnnouncements', () => ({
  useAnnouncements: () => ({ hasAnnouncements: false })
}))

vi.mock('@/lib/components/announcements/AnnouncementBanner', async () => {
  const utils = await import('./MainPageTimeline.testUtils')
  return {
    AnnouncementIconButton: utils.MockAnnouncementIcon
  }
})

vi.mock('@/lib/components/page-header', async () => ({
  PageHeader: (await import('./MainPageTimeline.testUtils')).MockPageHeader
}))

vi.mock('@/lib/components/post-box/post-box', () => ({
  PostBox: () => null
}))

vi.mock('@/lib/components/scroll-to-top-button', () => ({
  ScrollToTopButton: () => null
}))

const renderTimeline = (
  props: Partial<ComponentProps<typeof MainPageTimeline>>
) =>
  render(
    <MainPageTimeline
      host="activities.local"
      currentTime={FIXED_CURRENT_TIME}
      profile={profile}
      isMediaUploadEnabled={false}
      statuses={[]}
      initialNextMaxStatusId={null}
      {...props}
    />
  )

describe('MainPageTimeline network menu', () => {
  beforeAll(async () => {
    installIntersectionObserver()
    // The menu is loaded lazily (next/dynamic): resolve it before the tests.
    await import('@/lib/components/network-menu')
  })

  beforeEach(() => {
    resetIntersectionObserver()
  })

  it('has no network choice without a linked Bluesky account', async () => {
    renderTimeline({})
    // The menu is lazy: let a pending chunk settle before calling it absent,
    // and count its placeholder as the menu too.
    await act(async () => {})

    expect(
      screen.getByTestId('header-actions').querySelector('nav, .skeleton')
    ).toBeNull()
    expect(
      screen.getByRole('button', { name: 'Refresh timeline' })
    ).toBeInTheDocument()
  })

  it('offers the three networks in the header actions, before Refresh', async () => {
    renderTimeline({ hasNetworkMenu: true, network: 'bluesky' })

    const actions = screen.getByTestId('header-actions')
    const nav = await within(actions).findByRole('navigation', {
      name: 'Show posts from'
    })
    const trigger = within(nav).getByRole('button')
    expect(trigger).toHaveAccessibleName('Bluesky')
    const refresh = within(actions).getByRole('button', {
      name: 'Refresh timeline'
    })
    expect(
      trigger.compareDocumentPosition(refresh) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()

    // Radix opens on a key press in jsdom (it has no pointer layout).
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    const rows = within(await screen.findByRole('menu')).getAllByRole(
      'menuitem'
    )
    expect(
      rows.map((row) => [row.textContent, row.getAttribute('href')])
    ).toEqual([
      ['All networks', '/'],
      ['Fediverse', '/?network=activitypub'],
      ['Bluesky', '/?network=bluesky']
    ])
    expect(rows[2]).toHaveAttribute('aria-current', 'page')
  })

  it('shows All networks on the mixed Home', async () => {
    renderTimeline({ hasNetworkMenu: true })

    const nav = await screen.findByRole('navigation', {
      name: 'Show posts from'
    })
    expect(within(nav).getByRole('button')).toHaveAccessibleName('All networks')
  })
})
