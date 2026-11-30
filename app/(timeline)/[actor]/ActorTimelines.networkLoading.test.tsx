/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, render, screen } from '@testing-library/react'

import { ActorTimelines } from './ActorTimelines'
import {
  FIXED_CURRENT_TIME,
  currentActorProfile,
  sampleAttachment
} from './ActorTimelines.testUtils'

// The App Router's `next/dynamic` (React.lazy based), as in production;
// vitest otherwise resolves the Pages Router one.
vi.mock('next/dynamic', async () => ({
  default: (await import('next/dist/shared/lib/app-dynamic')).default
}))

vi.mock('@/lib/client', () => ({
  getActorStatuses: vi.fn()
}))

vi.mock('@/lib/components/posts/posts', async () => ({
  Posts: (await import('./ActorTimelines.testUtils')).MockPosts
}))

// The menu's chunk arrives when the test says so.
const chunk = vi.hoisted(() => {
  let arrive: () => void = () => undefined
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve
  })
  return { arrive, arrived }
})
vi.mock('./ProfileNetworkMenu', async () => {
  await chunk.arrived
  return {
    ProfileNetworkMenu: () => <div data-testid="network-menu" />
  }
})

describe('ActorTimelines while the network menu chunk loads', () => {
  it('holds the trigger’s box at the end of the tab row, then shows the menu', async () => {
    const { container } = render(
      <ActorTimelines
        host="example.com"
        actorId="https://example.com/users/maya"
        statuses={[]}
        attachments={[sampleAttachment]}
        currentTime={FIXED_CURRENT_TIME}
        currentActor={currentActorProfile}
        statusPagination={{ nextPageUrl: null, prevPageUrl: null }}
        network="all"
        profilePath="/@maya@example.com"
      />
    )

    const tabs = screen.getByRole('radiogroup', { name: 'Profile sections' })
    const placeholder = container.querySelector('.skeleton')
    // The trigger's box: 176 by 40, a 44px square below `sm`, at the row's end.
    expect(placeholder).toHaveClass('ml-auto', 'h-10', 'w-44', 'max-sm:size-11')
    expect(placeholder).toHaveAttribute('aria-hidden', 'true')
    expect(tabs.nextElementSibling).toBe(placeholder)
    expect(screen.queryByTestId('network-menu')).not.toBeInTheDocument()

    await act(async () => {
      chunk.arrive()
      await chunk.arrived
    })

    expect(await screen.findByTestId('network-menu')).toBeInTheDocument()
    expect(container.querySelector('.skeleton')).not.toBeInTheDocument()
  })
})
