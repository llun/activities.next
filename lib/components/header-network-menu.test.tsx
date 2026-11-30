/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen, within } from '@testing-library/react'

import { HeaderNetworkMenu } from '@/lib/components/header-network-menu'

// The menu is loaded lazily (next/dynamic): resolve it before the tests.
beforeAll(async () => {
  await import('@/lib/components/network-menu')
})

describe('HeaderNetworkMenu', () => {
  it('shows the network menu at the size of the header action buttons', async () => {
    render(
      <HeaderNetworkMenu
        label="Show posts from"
        active="bluesky"
        links={[
          { id: 'all', href: '/' },
          { id: 'bluesky', href: '/?network=bluesky' }
        ]}
      />
    )

    const trigger = within(
      await screen.findByRole('navigation', { name: 'Show posts from' })
    ).getByRole('button')
    expect(trigger).toHaveAccessibleName('Bluesky')
    // Refresh beside it is 36px; the compact form is the padded icon pair.
    expect(trigger.className).toMatch(/\bh-9\b/)
    expect(trigger.className).toMatch(/max-sm:w-14/)
    expect(trigger.className).not.toMatch(/max-sm:size-11/)
  })
})
