/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'

import { ClientFilter } from '@/lib/client'

import { FilterRow } from './FilterRow'

const filterFor = (
  context: string[],
  filterAction = 'warn',
  expiresAt: string | null = null
) =>
  ({
    id: 'f-1',
    title: 'Spoilers',
    context,
    filter_action: filterAction,
    expires_at: expiresAt,
    keywords: []
  }) as unknown as ClientFilter

const renderRow = (filter: ClientFilter, currentTime = 0) =>
  render(
    <FilterRow
      filter={filter}
      currentTime={currentTime}
      onEdit={() => {}}
      onDelete={() => {}}
    />
  )

describe('FilterRow', () => {
  it('lists a chip for each context the filter applies to', () => {
    renderRow(filterFor(['home', 'public']))

    expect(screen.getByText('Timeline')).toBeInTheDocument()
    expect(screen.getByText('Public')).toBeInTheDocument()
    expect(screen.queryByText('Everywhere')).not.toBeInTheDocument()
  })

  // A 390px phone: the whole title on its own line (no truncation), the
  // separators and the icon tile only from `sm` up, a 40px delete under touch.
  it('stacks the row below sm without cutting the title', () => {
    const { container } = renderRow(filterFor(['home', 'public']))

    const title = screen.getByText('Spoilers')
    expect(title).toHaveClass('w-full', 'break-words', 'sm:truncate')
    expect(title).not.toHaveClass('truncate')
    for (const dot of screen.getAllByText('·')) {
      expect(dot).toHaveClass('hidden', 'sm:inline')
    }
    expect(container.querySelector('svg')?.parentElement).toHaveClass(
      'hidden',
      'sm:flex'
    )
    expect(
      screen.getByRole('button', { name: 'Delete filter Spoilers' })
    ).toHaveClass('size-8', 'pointer-coarse:size-10')
  })

  it('collapses every context into a single Everywhere chip', () => {
    renderRow(
      filterFor(['home', 'notifications', 'public', 'thread', 'account'])
    )

    expect(screen.getByText('Everywhere')).toBeInTheDocument()
    expect(screen.queryByText('Timeline')).not.toBeInTheDocument()
  })

  // The row only chooses the tone; the Badge's own fills are pinned in
  // badge.test.tsx.
  it.each([
    {
      description: 'hide completely in the destructive tone',
      action: 'hide',
      label: 'Hide completely',
      token: 'text-destructive-text'
    },
    {
      description: 'hide with warning in the primary tone',
      action: 'warn',
      label: 'Hide with a warning',
      token: 'text-primary-text'
    },
    {
      description: 'blur in the primary tone',
      action: 'blur',
      label: 'Blur',
      token: 'text-primary-text'
    }
  ])('draws $description', ({ action, label, token }) => {
    renderRow(filterFor(['home'], action))

    expect(screen.getByText(label)).toHaveClass(token)
  })

  // The meta line reads "Expired <date>", so an exact-text query for
  // "Expired" can only match the pill.
  it('shows the Expired pill once the expiry has passed', () => {
    renderRow(
      filterFor(['home'], 'warn', '2026-01-01T00:00:00.000Z'),
      Date.parse('2026-06-01T00:00:00.000Z')
    )

    expect(screen.getByText('Expired')).toBeInTheDocument()
  })

  it.each([
    { description: 'never expires', expiresAt: null },
    { description: 'expires later', expiresAt: '2026-12-01T00:00:00.000Z' }
  ])(
    'omits the Expired pill for a filter that $description',
    ({ expiresAt }) => {
      renderRow(
        filterFor(['home'], 'warn', expiresAt),
        Date.parse('2026-06-01T00:00:00.000Z')
      )

      expect(screen.queryByText('Expired')).not.toBeInTheDocument()
    }
  )
})
