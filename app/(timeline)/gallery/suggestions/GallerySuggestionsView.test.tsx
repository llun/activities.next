/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { render as baseRender, screen, within } from '@testing-library/react'
import { ReactElement } from 'react'

import { PageHeaderSectionProvider } from '@/lib/components/page-header'
import type { SuggestionAccuracyReport } from '@/lib/services/gallery/suggestionAccuracy'

import { GallerySuggestionsView } from './GallerySuggestionsView'

const render = (ui: ReactElement) =>
  baseRender(<PageHeaderSectionProvider>{ui}</PageHeaderSectionProvider>)

const REPORT: SuggestionAccuracyReport = {
  checked: 48,
  noSuggestion: 5,
  uncomparable: 0,
  scored: 43,
  topRight: 31,
  top3Right: 37,
  thresholdPercent: 60,
  groups: [
    { category: 'bird', photos: 31, topRight: 22, top3Right: 28 },
    { category: 'mammal', photos: 8, topRight: 5, top3Right: 7 },
    { category: 'plant', photos: 4, topRight: 2, top3Right: 4 }
  ],
  misses: [
    {
      mediaId: '3',
      takenAt: Date.UTC(2026, 8, 27, 23, 30),
      suggested: { name: 'Common kingfisher', confidencePercent: 52 },
      saved: { name: 'Common kingfisher', broaderRank: null },
      reason: 'below-floor'
    },
    {
      mediaId: '2',
      takenAt: Date.UTC(2026, 3, 5),
      suggested: { name: 'Common frog', confidencePercent: 88 },
      saved: { name: 'Brown frogs', broaderRank: 'genus' },
      reason: 'broader'
    },
    {
      mediaId: '1',
      takenAt: Date.UTC(2026, 0, 18),
      suggested: { name: 'Viceroy', confidencePercent: 90 },
      saved: { name: 'Monarch butterfly', broaderRank: null },
      reason: 'different-species'
    }
  ]
}

const EMPTY: SuggestionAccuracyReport = {
  checked: 0,
  noSuggestion: 0,
  uncomparable: 0,
  scored: 0,
  topRight: 0,
  top3Right: 0,
  thresholdPercent: 70,
  groups: [],
  misses: []
}

const cellTexts = (row: HTMLElement) =>
  within(row)
    .getAllByRole('cell')
    .map((cell) => cell.textContent)

describe('GallerySuggestionsView', () => {
  it('titles the page and says it is owner-only', () => {
    render(<GallerySuggestionsView data={REPORT} />)

    expect(
      screen.getByRole('heading', { name: 'Suggestions' })
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'How often the species suggestions matched what you saved. Only you can see this.'
      )
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Counts photos you asked for suggestions on and saved a subject. The percentages leave out photos with no suggestion.'
      )
    ).toBeInTheDocument()
  })

  it('shows the four tiles, the shares over the scored photos', () => {
    const { container } = render(<GallerySuggestionsView data={REPORT} />)

    const value = (label: string) =>
      Array.from(container.querySelectorAll('dt'))
        .find((term) => term.textContent === label)
        ?.closest('dl')
        ?.querySelector('dd')?.textContent

    // 31 / 43 and 37 / 43, not over the 48 checked.
    expect(value('Top suggestion right')).toBe('72%')
    expect(value('Right in top 3')).toBe('86%')
    expect(value('Photos checked')).toBe('48')
    expect(value('No suggestion')).toBe('5')
  })

  it('shows a dash for the shares when no photo had a suggestion', () => {
    render(
      <GallerySuggestionsView
        data={{ ...EMPTY, checked: 2, noSuggestion: 2 }}
      />
    )

    expect(screen.getAllByText('Unavailable')).toHaveLength(2)
    expect(
      screen.queryByRole('heading', { name: 'By group' })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('heading', { name: 'Recent misses' })
    ).not.toBeInTheDocument()
  })

  it('lists each group with its photos and both shares', () => {
    render(<GallerySuggestionsView data={REPORT} />)

    const table = screen.getByRole('table', { name: 'By group' })
    const rows = within(table).getAllByTestId('suggestion-group-row')
    expect(
      rows.map((row) => [
        within(row).getByRole('rowheader').textContent,
        ...cellTexts(row)
      ])
    ).toEqual([
      ['Birds', '31', '71%', '90%'],
      ['Mammals', '8', '63%', '88%'],
      ['Plants', '4', '50%', '100%']
    ])
  })

  it('lists the misses with their reasons', () => {
    render(<GallerySuggestionsView data={REPORT} />)

    const table = screen.getByRole('table', { name: 'Recent misses' })
    const rows = within(table).getAllByTestId('suggestion-miss-row')
    expect(rows).toHaveLength(3)

    const [belowFloor, broader, different] = rows
    // Taken, suggested (with the phone's date and reason line), saved, reason.
    expect(cellTexts(belowFloor)).toEqual([
      '27 Sep 2026',
      'Common kingfisher, 52%27 Sep 2026 · Right, below your 60% floor',
      'Common kingfisher',
      'Right, below your 60% floor'
    ])
    expect(cellTexts(broader)[2]).toBe('Brown frogs (genus)')
    expect(cellTexts(broader)[3]).toBe('Saved a broader group')
    expect(cellTexts(broader)[1]).toMatch(/^Common frog5 Apr 2026/)
    expect(cellTexts(different)[0]).toBe('18 Jan 2026')
    expect(cellTexts(different)[3]).toBe('Saved a different species')
  })

  it('shows no level for a broader save whose rank is not known, and a dash for an unreadable date', () => {
    const [first] = REPORT.misses
    render(
      <GallerySuggestionsView
        data={{
          ...REPORT,
          misses: [
            {
              ...first,
              takenAt: Number.NaN,
              reason: 'broader',
              saved: { name: 'Muscicapidae', broaderRank: 'broader' }
            }
          ]
        }}
      />
    )

    const [row] = screen.getAllByTestId('suggestion-miss-row')
    expect(cellTexts(row)[0]).toBe('—')
    expect(cellTexts(row)[2]).toBe('Muscicapidae')
    expect(cellTexts(row)[3]).toBe('Saved a broader group')
  })

  it('says how many photos could not be compared', () => {
    const { rerender } = render(
      <GallerySuggestionsView data={{ ...REPORT, uncomparable: 3 }} />
    )
    expect(
      screen.getByText(/3 photos aren't in the percentages/)
    ).toBeInTheDocument()

    rerender(
      <PageHeaderSectionProvider>
        <GallerySuggestionsView data={REPORT} />
      </PageHeaderSectionProvider>
    )
    expect(screen.queryByText(/only a common name/)).not.toBeInTheDocument()

    rerender(
      <PageHeaderSectionProvider>
        <GallerySuggestionsView data={{ ...REPORT, uncomparable: 1 }} />
      </PageHeaderSectionProvider>
    )
    expect(
      screen.getByText(/1 photo isn't in the percentages: its first/)
    ).toBeInTheDocument()
  })

  it('says so when no top suggestion missed', () => {
    render(<GallerySuggestionsView data={{ ...REPORT, misses: [] }} />)

    expect(
      screen.queryByRole('table', { name: 'Recent misses' })
    ).not.toBeInTheDocument()
    expect(screen.getByText('No misses')).toBeInTheDocument()
  })

  it('shows the empty state when nothing qualifies', () => {
    render(<GallerySuggestionsView data={EMPTY} />)

    expect(screen.getByText('Nothing to compare yet')).toBeInTheDocument()
    expect(screen.queryByText('Photos checked')).not.toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })
})
