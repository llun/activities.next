/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import {
  BLUESKY_CROSSPOST_CHIP_LABEL,
  BlueskyCrosspostChip
} from './bluesky-crosspost'

describe('BlueskyCrosspostChip', () => {
  afterEach(cleanup)

  it('is a named action button that turns cross-posting off', () => {
    const onTurnOff = vi.fn()
    render(<BlueskyCrosspostChip onTurnOff={onTurnOff} />)

    const chip = screen.getByRole('button', {
      name: 'Also on Bluesky. Turn off for this post'
    })
    expect(chip).toHaveAttribute('type', 'button')
    // It disappears when pressed, so it announces no toggle state.
    expect(chip).not.toHaveAttribute('aria-pressed')
    expect(chip).toHaveAttribute(
      'title',
      'Also on Bluesky. Press to turn off for this post.'
    )
    expect(chip).toHaveTextContent(BLUESKY_CROSSPOST_CHIP_LABEL)

    fireEvent.click(chip)
    expect(onTurnOff).toHaveBeenCalledTimes(1)
  })

  it('keeps its label for assistive technology when the footer is narrow', () => {
    render(<BlueskyCrosspostChip onTurnOff={vi.fn()} />)

    // The cloud alone below a 23.5rem footer: the label is hidden, not removed,
    // and the button is a centred 32px square.
    expect(screen.getByText(BLUESKY_CROSSPOST_CHIP_LABEL)).toHaveClass(
      '@max-[23.5rem]:sr-only'
    )
    expect(screen.getByRole('button')).toHaveClass(
      '@max-[23.5rem]:w-8',
      '@max-[23.5rem]:justify-center',
      '@max-[23.5rem]:px-0'
    )
  })

  it('shows keyboard focus in forced-colors mode, where the ring shadow is dropped', () => {
    render(<BlueskyCrosspostChip onTurnOff={vi.fn()} />)

    expect(screen.getByRole('button')).toHaveClass(
      'forced-colors:focus-visible:[outline-style:solid]',
      'forced-colors:focus-visible:outline-2',
      'forced-colors:focus-visible:outline-[CanvasText]'
    )
  })

  it('does nothing while disabled', () => {
    const onTurnOff = vi.fn()
    render(<BlueskyCrosspostChip onTurnOff={onTurnOff} disabled />)

    fireEvent.click(screen.getByRole('button', { name: /Also on Bluesky/ }))
    expect(onTurnOff).not.toHaveBeenCalled()
  })
})
