/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, within } from '@testing-library/react'

import type { ProfileNetwork } from '@/lib/services/profiles/profileNetwork'
import type { ProfileTab } from '@/lib/types/domain/profileTabs'

import { ProfileNetworkMenu } from './ProfileNetworkMenu'

const renderMenu = (active: ProfileNetwork, tab: ProfileTab) =>
  render(
    <ProfileNetworkMenu path="/@maya@example.com" active={active} tab={tab} />
  )

const trigger = () =>
  within(
    screen.getByRole('navigation', { name: 'Show this profile on' })
  ).getByRole('button')

// Radix opens on a key press in jsdom (it has no pointer layout).
const openMenu = async () => {
  fireEvent.keyDown(trigger(), { key: 'ArrowDown' })
  return screen.findByRole('menu')
}

describe('ProfileNetworkMenu', () => {
  it('names the network on screen in the trigger', () => {
    renderMenu('bluesky', 'posts')
    expect(trigger()).toHaveAccessibleName('Bluesky')
  })

  it('sits at the end of the tab row, at the tab track height', () => {
    renderMenu('all', 'posts')
    expect(
      screen.getByRole('navigation', { name: 'Show this profile on' })
    ).toHaveClass('ml-auto')
    expect(trigger().className).toMatch(/\bh-10\b/)
    expect(trigger().className).toMatch(/max-sm:size-11/)
  })

  it('links every network, All networks and Posts without a query', async () => {
    renderMenu('all', 'posts')
    const rows = within(await openMenu()).getAllByRole('menuitem')
    expect(rows.map((row) => row.textContent)).toEqual([
      'All networks',
      'Fediverse',
      'Bluesky'
    ])
    expect(rows.map((row) => row.getAttribute('href'))).toEqual([
      '/@maya@example.com',
      '/@maya@example.com?network=activitypub',
      '/@maya@example.com?network=bluesky'
    ])
    expect(rows[0]).toHaveAttribute('aria-current', 'page')
  })

  it('keeps the open tab on every link', async () => {
    renderMenu('activitypub', 'media')
    const rows = within(await openMenu()).getAllByRole('menuitem')
    expect(rows.map((row) => row.getAttribute('href'))).toEqual([
      '/@maya@example.com?tab=media',
      '/@maya@example.com?network=activitypub&tab=media',
      '/@maya@example.com?network=bluesky&tab=media'
    ])
    expect(rows[1]).toHaveAttribute('aria-current', 'page')
  })
})
