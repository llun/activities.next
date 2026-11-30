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

  it('is a muted outline when off and a filled butterfly on the orange tint when on', () => {
    const { rerender } = render(
      <BlueskyCrosspostToggle checked={false} onToggle={vi.fn()} />
    )
    const icon = () => toggle().querySelector('.lucide-bluesky')
    expect(icon()).toBeInTheDocument()
    expect(icon()).not.toHaveClass('fill-current')
    expect(toggle()).toHaveClass('text-muted-foreground')
    expect(toggle()).not.toHaveClass('bg-primary/10')
    expect(toggle()).not.toHaveClass('opacity-50')

    rerender(<BlueskyCrosspostToggle checked onToggle={vi.fn()} />)
    // Filled as well as tinted, so the state is not colour alone.
    expect(icon()).toHaveClass('fill-current')
    expect(toggle()).toHaveClass('bg-primary/10', 'text-primary')
    expect(toggle()).not.toHaveClass('text-muted-foreground')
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
    // Greyed out: the off look, dimmed, and not offered as pressable.
    expect(toggle()).toHaveClass(
      'text-muted-foreground',
      'opacity-50',
      'cursor-not-allowed'
    )
    expect(toggle()).not.toHaveClass('bg-primary/10')
    // The description is hidden text of its own, linked by id: `title` alone
    // would also satisfy toHaveAccessibleDescription, and a screen reader does
    // not reliably read it.
    const description = screen.getByText(REASON)
    expect(description).toHaveClass('sr-only')
    expect(toggle()).toHaveAttribute('aria-describedby', description.id)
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
