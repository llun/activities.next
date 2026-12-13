/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'

import { mute, unmute } from '@/lib/client'
import { createDeferred } from '@/lib/testing/deferred'
import type { Relationship as MastodonRelationship } from '@/lib/types/mastodon/account/relationship'

import { MuteAction } from './mute-action'

const refresh = vi.fn()

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh
  })
}))

vi.mock('@/lib/client', () => ({
  mute: vi.fn(),
  unmute: vi.fn()
}))

const relationship = (
  overrides: Partial<MastodonRelationship> = {}
): MastodonRelationship => ({
  id: 'target',
  following: false,
  showing_reblogs: false,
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
  languages: ['en'],
  note: '',
  ...overrides
})

describe('MuteAction', () => {
  const muteMock = vi.mocked(mute)
  const unmuteMock = vi.mocked(unmute)

  beforeEach(() => {
    muteMock.mockReset()
    unmuteMock.mockReset()
    refresh.mockReset()
  })

  it('renders nothing when not logged in', () => {
    const { container } = render(
      <MuteAction
        targetActorId="https://example.test/users/target"
        isLoggedIn={false}
        initialRelationship={relationship()}
      />
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing when there is no relationship yet', () => {
    const { container } = render(
      <MuteAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={null}
      />
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('mutes with notifications=true by default and switches to Unmute', async () => {
    muteMock.mockResolvedValue(relationship({ muting: true }))

    render(
      <MuteAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={relationship()}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Mute' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Mute this account?'
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mute' }))

    await waitFor(() => {
      expect(muteMock).toHaveBeenCalledWith({
        targetActorId: 'https://example.test/users/target',
        notifications: true
      })
    })
    expect(refresh).toHaveBeenCalled()
    await screen.findByRole('button', { name: 'Unmute' })
  })

  it('sends notifications=false when the checkbox is cleared', async () => {
    muteMock.mockResolvedValue(relationship({ muting: true }))

    render(
      <MuteAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={relationship()}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Mute' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Mute this account?'
    })
    fireEvent.click(
      within(dialog).getByLabelText('Also hide notifications from this account')
    )
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mute' }))

    await waitFor(() => {
      expect(muteMock).toHaveBeenCalledWith({
        targetActorId: 'https://example.test/users/target',
        notifications: false
      })
    })
  })

  it('toggles the option from its label text and resets it when the dialog reopens', async () => {
    render(
      <MuteAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={relationship()}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Mute' }))
    let dialog = await screen.findByRole('dialog', {
      name: 'Mute this account?'
    })
    // The input sits inside its label, so a click on the text reaches it.
    fireEvent.click(
      within(dialog).getByText('Also hide notifications from this account')
    )
    expect(
      within(dialog).getByLabelText('Also hide notifications from this account')
    ).not.toBeChecked()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Mute this account?' })
      ).not.toBeInTheDocument()
    )

    fireEvent.click(screen.getByRole('button', { name: 'Mute' }))
    dialog = await screen.findByRole('dialog', { name: 'Mute this account?' })
    expect(
      within(dialog).getByLabelText('Also hide notifications from this account')
    ).toBeChecked()
  })

  it('unmutes directly without showing a dialog', async () => {
    unmuteMock.mockResolvedValue(relationship({ muting: false }))

    render(
      <MuteAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={relationship({ muting: true })}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Unmute' }))

    await waitFor(() => {
      expect(unmuteMock).toHaveBeenCalledWith({
        targetActorId: 'https://example.test/users/target'
      })
    })
    expect(
      screen.queryByRole('dialog', { name: 'Mute this account?' })
    ).not.toBeInTheDocument()
    await screen.findByRole('button', { name: 'Mute' })
  })

  it('keeps focus on the row: on Unmute after a mute, on Mute after a cancel or an unmute', async () => {
    muteMock.mockResolvedValue(relationship({ muting: true }))
    unmuteMock.mockResolvedValue(relationship({ muting: false }))

    render(
      <MuteAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={relationship()}
      />
    )

    const muteButton = screen.getByRole('button', { name: 'Mute' })
    muteButton.focus()
    fireEvent.click(muteButton)
    let dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(muteButton).toHaveFocus())

    fireEvent.click(muteButton)
    dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mute' }))
    const unmuteButton = await screen.findByRole('button', { name: 'Unmute' })
    await waitFor(() => expect(unmuteButton).toHaveFocus())

    fireEvent.click(unmuteButton)
    const mutedAgain = await screen.findByRole('button', { name: 'Mute' })
    await waitFor(() => expect(mutedAgain).toHaveFocus())
  })

  it('keeps the dialog open and disables Cancel while a mute is in flight', async () => {
    const deferred = createDeferred<MastodonRelationship | null>()
    muteMock.mockReturnValueOnce(deferred.promise)

    render(
      <MuteAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={relationship()}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Mute' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Mute this account?'
    })
    const dialogMuteButton = within(dialog).getByRole('button', {
      name: 'Mute'
    })
    fireEvent.click(dialogMuteButton)

    const cancelButton = within(dialog).getByRole('button', { name: 'Cancel' })
    await waitFor(() => {
      expect(cancelButton).toBeDisabled()
    })

    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' })
    expect(
      screen.getByRole('dialog', { name: 'Mute this account?' })
    ).toBeInTheDocument()

    await act(async () => {
      deferred.resolve(relationship({ muting: true }))
    })

    await screen.findByRole('button', { name: 'Unmute' })
  })

  it('shows an error message when the mute call returns null', async () => {
    muteMock.mockResolvedValue(null)

    render(
      <MuteAction
        targetActorId="https://example.test/users/target"
        isLoggedIn
        initialRelationship={relationship()}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Mute' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Mute this account?'
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mute' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to mute account. Please try again.'
    )
    expect(refresh).not.toHaveBeenCalled()
  })
})
