/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { BlueskyCrosspostToggle } from './bluesky-crosspost'

const REASON = 'Only public posts go to Bluesky.'

const toggle = () =>
  screen.getByRole('button', { name: 'Also post to Bluesky' })

describe('BlueskyCrosspostToggle', () => {
  afterEach(cleanup)

  it.each([
    { description: 'off', checked: false, pressed: 'false' },
    { description: 'on', checked: true, pressed: 'true' }
  ])('says it is $description through its pressed state', (row) => {
    render(<BlueskyCrosspostToggle checked={row.checked} onToggle={vi.fn()} />)

    expect(toggle()).toHaveAttribute('aria-pressed', row.pressed)
    // A press must never submit the composer's form.
    expect(toggle()).toHaveAttribute('type', 'button')
  })

  it('fills the butterfly only while on, so the state is not colour alone', () => {
    const { rerender } = render(
      <BlueskyCrosspostToggle checked={false} onToggle={vi.fn()} />
    )
    const icon = () => toggle().querySelector('.lucide-bluesky')
    expect(icon()).toBeInTheDocument()
    expect(icon()).not.toHaveClass('fill-current')

    rerender(<BlueskyCrosspostToggle checked onToggle={vi.fn()} />)
    expect(icon()).toHaveClass('fill-current')
  })

  it('asks to be toggled once per press', () => {
    const onToggle = vi.fn()
    render(<BlueskyCrosspostToggle checked onToggle={onToggle} />)

    fireEvent.click(toggle())
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  it('stays reachable and gives the reason when the post cannot be cross-posted', () => {
    const onToggle = vi.fn()
    render(
      <BlueskyCrosspostToggle
        checked
        disabledReason={REASON}
        onToggle={onToggle}
      />
    )

    // Not `disabled`: hover and focus must still reach it to give the reason.
    expect(toggle()).toBeEnabled()
    expect(toggle()).toHaveAttribute('aria-disabled', 'true')
    // On for the account, but this post will not go there: never shown as on.
    expect(toggle()).toHaveAttribute('aria-pressed', 'false')
    expect(toggle().querySelector('.lucide-bluesky')).not.toHaveClass(
      'fill-current'
    )
    expect(toggle()).toHaveAccessibleDescription(REASON)
    expect(toggle()).toHaveAttribute('title', REASON)

    fireEvent.click(toggle())
    expect(onToggle).not.toHaveBeenCalled()
  })

  it('cannot be pressed while disabled', () => {
    const onToggle = vi.fn()
    render(<BlueskyCrosspostToggle checked disabled onToggle={onToggle} />)

    expect(toggle()).toBeDisabled()
    fireEvent.click(toggle())
    expect(onToggle).not.toHaveBeenCalled()
  })
})
