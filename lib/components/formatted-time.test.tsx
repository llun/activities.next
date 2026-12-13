/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import { FormattedTime } from '@/lib/components/formatted-time'

const VALUE = Date.UTC(2026, 11, 12, 9, 22)

describe('FormattedTime', () => {
  it('renders a <time> with an ISO dateTime in mono figures', () => {
    render(<FormattedTime value={VALUE} timeZone="UTC" />)

    const time = screen.getByText('12 Dec 2026')
    expect(time.tagName).toBe('TIME')
    expect(time).toHaveAttribute('datetime', '2026-12-12T09:22:00.000Z')
    expect(time).toHaveClass('font-mono', 'tabular-nums')
    expect(time).not.toHaveAttribute('title')
  })

  it('prints the format it is given', () => {
    render(<FormattedTime value={VALUE} format="dateTime" timeZone="UTC" />)

    expect(screen.getByText('12 Dec 2026, 09:22')).toBeInTheDocument()
  })

  it('puts the formatted date in the title when it shows children', () => {
    render(
      <FormattedTime value={VALUE} format="dateTime" timeZone="UTC">
        2h
      </FormattedTime>
    )

    expect(screen.getByText('2h')).toHaveAttribute(
      'title',
      '12 Dec 2026, 09:22'
    )
  })

  it('reads a named zone', () => {
    render(
      <FormattedTime value={VALUE} format="dateTime" timeZone="Asia/Tokyo" />
    )

    expect(screen.getByText('12 Dec 2026, 18:22')).toBeInTheDocument()
  })

  it('leaves out dateTime for an unreadable value', () => {
    render(<FormattedTime value="not a date" timeZone="UTC" />)

    const time = screen.getByText('—')
    expect(time.tagName).toBe('TIME')
    expect(time).not.toHaveAttribute('datetime')
  })
})
