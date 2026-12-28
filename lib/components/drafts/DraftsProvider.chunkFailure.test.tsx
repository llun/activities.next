/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { act, fireEvent, render, screen } from '@testing-library/react'

import { DraftsProvider, useDrafts } from './DraftsProvider'

vi.mock('next/dynamic', async () => ({
  default: (await import('next/dist/shared/lib/app-dynamic')).default
}))
vi.mock('next/navigation', () => ({ usePathname: () => '/' }))
vi.mock('./HeldPostNote', () => ({
  get HeldPostNote(): never {
    throw new Error('Loading chunk failed')
  }
}))
vi.mock('./SavedToDraftsNote', () => ({
  get SavedToDraftsNote(): never {
    throw new Error('Loading chunk failed')
  }
}))

let drafts: NonNullable<ReturnType<typeof useDrafts>>
const Probe = () => {
  drafts = useDrafts()!
  return null
}

describe('DraftsProvider when the code of a note cannot load', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    render(
      <DraftsProvider accountId="account-1" actorId="actor-1">
        <Probe />
      </DraftsProvider>
    )
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('still says that a post was kept, then a later save too', async () => {
    act(() => drafts.notifyHeldPost({ id: 'post-1', state: 'held' }))
    expect(
      await screen.findByText('Your post is in Drafts for now')
    ).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: /Dismiss/ }))
    expect(screen.queryByRole('status')).toBeNull()

    act(() => drafts.notifySavedToDrafts('draft-1', 1))
    expect(await screen.findByText('Saved to Drafts')).toBeVisible()
    act(() => drafts.notifySavedToDrafts('draft-1', 2, { queued: true }))
    expect(
      await screen.findByText("Will send when you're back online")
    ).toBeVisible()
  })
})
