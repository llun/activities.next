/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import { HeaderNetworkMenu } from '@/lib/components/header-network-menu'

// The App Router's `next/dynamic` (React.lazy based), which rethrows a failed
// import as a render error; vitest otherwise resolves the Pages Router one.
vi.mock('next/dynamic', async () => ({
  default: (await import('next/dist/shared/lib/app-dynamic')).default
}))

vi.mock('@/lib/components/network-menu', () => ({
  get NetworkMenu(): never {
    throw new Error('Loading chunk failed')
  }
}))

describe('HeaderNetworkMenu when its chunk fails to load', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('says so in a bubble hung under the header, outside the action row', async () => {
    render(
      <HeaderNetworkMenu
        label="Show posts from"
        active="all"
        links={[{ id: 'all', href: '/' }]}
      />
    )

    const bubble = (await screen.findByText("Couldn't load")).closest(
      '[data-slot="alert"]'
    )
    // Out of flow, so a 36px action row or the 56px bar keeps its height.
    expect(bubble).toHaveClass('absolute', 'right-0', 'top-full')
    expect(bubble?.parentElement).toHaveClass('relative', 'self-center')
  })
})
