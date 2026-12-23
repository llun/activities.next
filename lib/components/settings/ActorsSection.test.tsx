/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'

import { cancelActorDeletion, setDefaultActor, switchActor } from '@/lib/client'
import { setActiveOfflineSession } from '@/lib/client/offline/offlineDb'
import { InstanceLimitsProvider } from '@/lib/components/instance-limits'

import { ActorsSection } from './ActorsSection'

const mockRefresh = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: vi.fn(() => ({
    refresh: mockRefresh
  }))
}))

vi.mock('@/lib/components/actor-switcher', () => ({
  AddActorDialog: () => null
}))

vi.mock('@/lib/client', () => ({
  cancelActorDeletion: vi.fn(),
  setDefaultActor: vi.fn(),
  switchActor: vi.fn()
}))

vi.mock('@/lib/client/offline/offlineDb', () => ({
  setActiveOfflineSession: vi.fn().mockResolvedValue(undefined)
}))

describe('ActorsSection', () => {
  const originalLocation = window.location

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(switchActor).mockReset()
    vi.mocked(setDefaultActor).mockReset()
    vi.mocked(cancelActorDeletion).mockReset()
    vi.mocked(setActiveOfflineSession).mockReset()
    mockRefresh.mockReset()

    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, reload: vi.fn() }
    })
  })

  afterEach(() => {
    cleanup()
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation
    })
  })

  const actors = [
    {
      id: 'actor-1',
      username: 'alice',
      domain: 'activities.local',
      name: 'Alice'
    },
    {
      id: 'actor-2',
      username: 'bob',
      domain: 'activities.local',
      name: 'Bob'
    }
  ]

  const scheduledActor = {
    id: 'actor-3',
    username: 'charlie',
    domain: 'activities.local',
    name: 'Charlie',
    deletionStatus: 'scheduled' as const
  }

  const deletingActor = {
    id: 'actor-4',
    username: 'dave',
    domain: 'activities.local',
    name: 'Dave',
    deletionStatus: 'deleting' as const
  }

  const row = (name: string) => {
    const item = screen
      .getAllByRole('listitem')
      .find((li) => within(li).queryByText(name))
    if (!item) throw new Error(`No row for ${name}`)
    return item
  }

  it('lists every profile, marking the current one and the default', () => {
    render(
      <ActorsSection
        currentActor={actors[1]}
        actors={actors}
        currentDefault="actor-1"
      />
    )
    expect(screen.getByRole('list', { name: 'Profiles' })).toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
    expect(within(row('Alice')).getByText('Default')).toBeInTheDocument()
    expect(within(row('Alice')).queryByText('Current')).not.toBeInTheDocument()
    expect(within(row('Bob')).getByText('Current')).toBeInTheDocument()
    expect(
      within(row('Bob')).getByText('@bob@activities.local')
    ).toBeInTheDocument()
    // The current profile cannot be switched to; the default not made default.
    expect(
      within(row('Bob')).queryByRole('button', { name: 'Switch' })
    ).not.toBeInTheDocument()
    expect(
      within(row('Alice')).queryByRole('button', { name: 'Set as default' })
    ).not.toBeInTheDocument()
  })

  it('shows one profile as a read-only row marked default', () => {
    render(
      <ActorsSection
        currentActor={actors[0]}
        actors={[actors[0]]}
        currentDefault={null}
      />
    )
    const only = row('Alice')
    expect(within(only).getByText('Default')).toBeInTheDocument()
    expect(within(only).getByText('Current')).toBeInTheDocument()
    expect(within(only).queryByRole('button')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add profile' })).toBeEnabled()
  })

  it('names each row action by its profile', () => {
    render(
      <ActorsSection
        currentActor={actors[0]}
        actors={actors}
        currentDefault="actor-1"
      />
    )
    const switchButton = within(row('Bob')).getByRole('button', {
      name: 'Switch'
    })
    expect(switchButton).toHaveAccessibleDescription('Bob')
    expect(switchButton).toHaveAttribute('type', 'button')
    expect(
      within(row('Bob')).getByRole('button', { name: 'Set as default' })
    ).toHaveAttribute('type', 'button')
    expect(screen.getByRole('button', { name: 'Add profile' })).toHaveAttribute(
      'type',
      'button'
    )
  })

  it('offers to cancel a scheduled deletion, and never a switch', async () => {
    vi.mocked(cancelActorDeletion).mockResolvedValue({
      actorId: 'actor-3',
      status: 'cancelled'
    })
    render(
      <ActorsSection
        currentActor={actors[0]}
        actors={[...actors, scheduledActor]}
        currentDefault="actor-1"
      />
    )
    const charlie = row('Charlie')
    expect(within(charlie).getByText('Pending deletion')).toBeInTheDocument()
    expect(
      within(charlie).queryByRole('button', { name: 'Switch' })
    ).not.toBeInTheDocument()
    const cancel = within(charlie).getByRole('button', {
      name: 'Cancel deletion'
    })
    expect(cancel).toHaveAttribute('type', 'button')
    fireEvent.click(cancel)
    await waitFor(() =>
      expect(cancelActorDeletion).toHaveBeenCalledWith({ actorId: 'actor-3' })
    )
    expect(mockRefresh).toHaveBeenCalled()
  })

  it('prevents duplicate cancel requests until refreshed state arrives', async () => {
    vi.mocked(cancelActorDeletion).mockResolvedValue({
      actorId: 'actor-3',
      status: 'cancelled'
    })
    const { rerender } = render(
      <ActorsSection
        currentActor={actors[0]}
        actors={[...actors, scheduledActor]}
        currentDefault="actor-1"
      />
    )
    const cancel = within(row('Charlie')).getByRole('button', {
      name: 'Cancel deletion'
    })
    fireEvent.click(cancel)
    fireEvent.click(cancel)
    await waitFor(() => expect(cancelActorDeletion).toHaveBeenCalledTimes(1))
    expect(
      within(row('Charlie')).getByRole('button', { name: 'Cancelling…' })
    ).toBeDisabled()

    rerender(
      <ActorsSection
        currentActor={actors[0]}
        actors={actors}
        currentDefault="actor-1"
      />
    )
    expect(screen.queryByText('Charlie')).not.toBeInTheDocument()
    expect(
      within(row('Bob')).getByRole('button', { name: 'Switch' })
    ).toBeEnabled()
  })

  it("moves focus to the restored row's first action after Cancel deletion", async () => {
    vi.mocked(cancelActorDeletion).mockResolvedValue({
      actorId: 'actor-3',
      status: 'cancelled'
    })
    const { rerender } = render(
      <ActorsSection
        currentActor={actors[0]}
        actors={[...actors, scheduledActor]}
        currentDefault="actor-1"
      />
    )
    const cancel = within(row('Charlie')).getByRole('button', {
      name: 'Cancel deletion'
    })
    cancel.focus()
    fireEvent.click(cancel)
    await waitFor(() => expect(cancelActorDeletion).toHaveBeenCalledTimes(1))
    // Chrome drops focus to body once the focused button goes disabled.
    cancel.blur()

    // The refreshed list: Charlie is no longer scheduled for deletion.
    rerender(
      <ActorsSection
        currentActor={actors[0]}
        actors={[...actors, { ...scheduledActor, deletionStatus: undefined }]}
        currentDefault="actor-1"
      />
    )
    await waitFor(() =>
      expect(
        within(row('Charlie')).getByRole('button', { name: 'Set as default' })
      ).toHaveFocus()
    )
  })

  it('surfaces error message when cancelActorDeletion fails', async () => {
    vi.mocked(cancelActorDeletion).mockRejectedValue(
      new Error('Cancellation failed')
    )
    render(
      <ActorsSection
        currentActor={actors[0]}
        actors={[...actors, scheduledActor]}
        currentDefault="actor-1"
      />
    )
    fireEvent.click(
      within(row('Charlie')).getByRole('button', { name: 'Cancel deletion' })
    )
    expect(await screen.findByText('Cancellation failed')).toBeInTheDocument()
    expect(
      within(row('Charlie')).getByRole('button', { name: 'Cancel deletion' })
    ).toBeEnabled()
  })

  it('shows a deleting profile with no actions', () => {
    render(
      <ActorsSection
        currentActor={actors[0]}
        actors={[...actors, deletingActor]}
        currentDefault="actor-1"
      />
    )
    const dave = row('Dave')
    expect(within(dave).getByText('Deleting…')).toBeInTheDocument()
    expect(within(dave).queryByRole('button')).not.toBeInTheDocument()
  })

  it('updates default actor via setDefaultActor and refreshes', async () => {
    vi.mocked(setDefaultActor).mockResolvedValue({
      defaultActorId: 'actor-2',
      id: 'actor-2',
      username: 'bob',
      domain: 'activities.local'
    })
    render(
      <ActorsSection
        currentActor={actors[0]}
        actors={actors}
        currentDefault="actor-1"
      />
    )
    fireEvent.click(
      within(row('Bob')).getByRole('button', { name: 'Set as default' })
    )
    await waitFor(() =>
      expect(setDefaultActor).toHaveBeenCalledWith({ actorId: 'actor-2' })
    )
    expect(
      await screen.findByText('Default profile updated')
    ).toBeInTheDocument()
    expect(mockRefresh).toHaveBeenCalled()
  })

  it('keeps focus in the row once its Set as default button goes', async () => {
    vi.mocked(setDefaultActor).mockResolvedValue(undefined as never)
    const { rerender } = render(
      <ActorsSection
        currentActor={actors[0]}
        actors={actors}
        currentDefault="actor-1"
      />
    )
    const button = within(row('Bob')).getByRole('button', {
      name: 'Set as default'
    })
    button.focus()
    fireEvent.click(button)
    // Chrome drops focus to body once the focused button goes disabled.
    await waitFor(() => expect(button).toBeDisabled())
    button.blur()
    await screen.findByText('Default profile updated')
    // The refresh has not landed: the old button is back, but focus waits.
    expect(button).not.toHaveFocus()

    // The refreshed page makes Bob the default, which removes the button.
    rerender(
      <ActorsSection
        currentActor={actors[0]}
        actors={actors}
        currentDefault="actor-2"
      />
    )
    expect(
      within(row('Bob')).getByRole('button', { name: 'Switch' })
    ).toHaveFocus()
  })

  it('displays error message when setDefaultActor fails', async () => {
    vi.mocked(setDefaultActor).mockRejectedValue(new Error('nope'))
    render(
      <ActorsSection
        currentActor={actors[0]}
        actors={actors}
        currentDefault="actor-1"
      />
    )
    fireEvent.click(
      within(row('Bob')).getByRole('button', { name: 'Set as default' })
    )
    expect(
      await screen.findByText('Failed to update default profile')
    ).toBeInTheDocument()
  })

  it('switches to the profile, sets the active offline session, and reloads', async () => {
    vi.mocked(switchActor).mockResolvedValue(true)
    render(
      <ActorsSection
        currentActor={actors[0]}
        actors={actors}
        currentDefault="actor-1"
      />
    )
    fireEvent.click(within(row('Bob')).getByRole('button', { name: 'Switch' }))
    await waitFor(() =>
      expect(switchActor).toHaveBeenCalledWith({ actorId: 'actor-2' })
    )
    await waitFor(() =>
      expect(setActiveOfflineSession).toHaveBeenCalledWith({
        actorId: 'actor-2'
      })
    )
    expect(window.location.reload).toHaveBeenCalled()
  })

  it('reloads even if setActiveOfflineSession fails during actor switch', async () => {
    vi.mocked(switchActor).mockResolvedValue(true)
    vi.mocked(setActiveOfflineSession).mockRejectedValue(new Error('idb'))
    render(
      <ActorsSection
        currentActor={actors[0]}
        actors={actors}
        currentDefault="actor-1"
      />
    )
    fireEvent.click(within(row('Bob')).getByRole('button', { name: 'Switch' }))
    await waitFor(() => expect(window.location.reload).toHaveBeenCalled())
  })

  it('says so when the switch is refused', async () => {
    vi.mocked(switchActor).mockResolvedValue(false)
    render(
      <ActorsSection
        currentActor={actors[0]}
        actors={actors}
        currentDefault="actor-1"
      />
    )
    fireEvent.click(within(row('Bob')).getByRole('button', { name: 'Switch' }))
    expect(
      await screen.findByText('Failed to switch profile')
    ).toBeInTheDocument()
    expect(window.location.reload).not.toHaveBeenCalled()
  })

  it.each([
    [null, true],
    [3, true],
    [2, false]
  ])(
    'with a plan of %s profiles, offers another next to two: %s',
    (maxProfiles, isOffered) => {
      render(
        <InstanceLimitsProvider maxProfiles={maxProfiles}>
          <ActorsSection
            currentActor={actors[0]}
            actors={actors}
            currentDefault="actor-1"
          />
        </InstanceLimitsProvider>
      )
      expect(
        screen.queryAllByRole('button', { name: 'Add profile' })
      ).toHaveLength(isOffered ? 1 : 0)
    }
  )
})
