/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import { updateFollowPreferences } from '@/lib/client'
import type { Relationship as MastodonRelationship } from '@/lib/types/mastodon/account/relationship'

import { ProfilePostAlertsButton } from './ProfilePostAlertsButton'

vi.mock('@/lib/client', () => ({
  updateFollowPreferences: vi.fn()
}))

const targetActorId = 'https://remote.example/users/mira'

const renderBell = (notifying: boolean) => {
  const onChange = vi.fn()
  const onError = vi.fn()
  render(
    <ProfilePostAlertsButton
      targetActorId={targetActorId}
      targetName="Mira Okafor"
      notifying={notifying}
      onChange={onChange}
      onError={onError}
    />
  )
  return { onChange, onError }
}

describe('ProfilePostAlertsButton', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('offers to turn post alerts on, unpressed', () => {
    renderBell(false)
    const bell = screen.getByRole('button', {
      name: 'Notify me when Mira Okafor posts'
    })
    expect(bell).toHaveAttribute('aria-pressed', 'false')
  })

  it('shows it is on, pressed and in the primary colour', () => {
    renderBell(true)
    const bell = screen.getByRole('button', {
      name: 'Stop notifying me when Mira Okafor posts'
    })
    expect(bell).toHaveAttribute('aria-pressed', 'true')
    expect(bell).toHaveClass('text-primary-text')
  })

  it('turns alerts on through the follow and hands back the relationship', async () => {
    const next = { notifying: true } as MastodonRelationship
    vi.mocked(updateFollowPreferences).mockResolvedValue(next)
    const { onChange } = renderBell(false)
    fireEvent.click(screen.getByRole('button'))
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(next))
    expect(updateFollowPreferences).toHaveBeenCalledWith({
      targetActorId,
      notify: true
    })
  })

  it('turns alerts off, and says so when that fails', async () => {
    vi.mocked(updateFollowPreferences).mockRejectedValue(new Error('no'))
    const { onError, onChange } = renderBell(true)
    fireEvent.click(screen.getByRole('button'))
    await waitFor(() =>
      expect(onError).toHaveBeenCalledWith(
        'Could not turn off post alerts. Please try again.'
      )
    )
    expect(updateFollowPreferences).toHaveBeenCalledWith({
      targetActorId,
      notify: false
    })
    expect(onChange).not.toHaveBeenCalled()
  })
})
