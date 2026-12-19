/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'

import { buildLifeListEntry } from '@/lib/components/gallery/__fixtures__/galleryItems'
import type {
  GalleryLifeListFilters,
  GalleryLifeListResponse
} from '@/lib/services/gallery/galleryEntities'

import { GalleryLifeListView } from './GalleryLifeListView'

const mockPush = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush })
}))

const filters = (
  overrides: Partial<GalleryLifeListFilters> = {}
): GalleryLifeListFilters => ({
  year: null,
  country: null,
  years: [2026, 2025],
  countries: ['NO', 'GB'],
  newSpecies: 0,
  ...overrides
})

const withEntry = (
  overrides: Partial<GalleryLifeListResponse> = {}
): GalleryLifeListResponse => ({
  total: 1,
  byCategory: { bird: 1 },
  entries: [buildLifeListEntry('sci:alcedo atthis')],
  truncated: false,
  ...overrides
})

describe('GalleryLifeListView', () => {
  beforeEach(() => {
    mockPush.mockClear()
  })

  it('shows the table with links to subject pages', () => {
    render(<GalleryLifeListView data={withEntry()} />)
    expect(
      screen.getByText('Every identified subject, first sighting first.')
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Keel-billed Toucan' })
    ).toHaveAttribute('href', '/gallery/subjects/sci%3Aalcedo%20atthis')
    // No filters asked for: no menus.
    expect(screen.queryByLabelText('Year')).not.toBeInTheDocument()
  })

  it('explains an empty life list', () => {
    render(
      <GalleryLifeListView
        data={{
          total: 0,
          byCategory: {},
          entries: [],
          truncated: false,
          filters: filters({ years: [], countries: [] })
        }}
      />
    )
    expect(screen.getByText('No subjects yet')).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Year')).not.toBeInTheDocument()
  })

  it('lists only the years and countries with sightings, countries by name', () => {
    render(<GalleryLifeListView data={withEntry({ filters: filters() })} />)
    const year = screen.getByLabelText('Year')
    expect(
      [...year.querySelectorAll('option')].map((option) => option.textContent)
    ).toEqual(['All years', '2026', '2025'])
    const country = screen.getByLabelText('Country')
    expect(
      [...country.querySelectorAll('option')].map(
        (option) => option.textContent
      )
    ).toEqual(['All countries', 'Norway', 'United Kingdom'])
    expect(
      screen.getByText(
        'Years and countries list only those you have sightings in.'
      )
    ).toBeInTheDocument()
  })

  it('opens the page for a picked year, keeping the country', () => {
    render(
      <GalleryLifeListView
        data={withEntry({ filters: filters({ country: 'GB' }) })}
      />
    )
    fireEvent.change(screen.getByLabelText('Year'), {
      target: { value: '2025' }
    })
    expect(mockPush).toHaveBeenCalledWith(
      '/gallery/life-list?year=2025&country=GB'
    )
    fireEvent.change(screen.getByLabelText('Country'), {
      target: { value: 'all' }
    })
    // Built on the year just picked, not the page still on screen.
    expect(mockPush).toHaveBeenLastCalledWith('/gallery/life-list?year=2025')
  })

  it('builds a second pick on the first while the page loads', () => {
    render(<GalleryLifeListView data={withEntry({ filters: filters() })} />)
    fireEvent.change(screen.getByLabelText('Year'), {
      target: { value: '2025' }
    })
    // The page has not arrived yet: the menu shows the pick, not the old page.
    expect(screen.getByLabelText('Year')).toHaveValue('2025')
    fireEvent.change(screen.getByLabelText('Country'), {
      target: { value: 'GB' }
    })
    expect(mockPush).toHaveBeenLastCalledWith(
      '/gallery/life-list?year=2025&country=GB'
    )
  })

  it('takes the pick of the page that arrives', () => {
    const { rerender } = render(
      <GalleryLifeListView data={withEntry({ filters: filters() })} />
    )
    fireEvent.change(screen.getByLabelText('Year'), {
      target: { value: '2025' }
    })
    rerender(
      <GalleryLifeListView
        data={withEntry({ filters: filters({ country: 'NO' }) })}
      />
    )
    expect(screen.getByLabelText('Year')).toHaveValue('all')
    expect(screen.getByLabelText('Country')).toHaveValue('NO')
  })

  it('takes the page that arrives even when its pick is the same, such as a redirect back', () => {
    const { rerender } = render(
      <GalleryLifeListView data={withEntry({ filters: filters() })} />
    )
    fireEvent.change(screen.getByLabelText('Year'), {
      target: { value: '2025' }
    })
    // 2025 had no sightings any more: the server sent the whole list again.
    rerender(<GalleryLifeListView data={withEntry({ filters: filters() })} />)
    expect(screen.getByLabelText('Year')).toHaveValue('all')
    expect(screen.getByRole('link', { name: 'Export CSV' })).toHaveAttribute(
      'href',
      '/api/v1/gallery/life-list/export'
    )
  })

  it('shows a picked country while the page loads', () => {
    render(<GalleryLifeListView data={withEntry({ filters: filters() })} />)
    fireEvent.change(screen.getByLabelText('Country'), {
      target: { value: 'GB' }
    })
    expect(screen.getByLabelText('Country')).toHaveValue('GB')
  })

  it('lists a picked year and country once', () => {
    render(
      <GalleryLifeListView
        data={withEntry({ filters: filters({ year: 2025, country: 'GB' }) })}
      />
    )
    expect(
      screen.getAllByRole('option', { name: 'United Kingdom' })
    ).toHaveLength(1)
    expect(screen.getAllByRole('option', { name: '2025' })).toHaveLength(1)
  })

  it('leaves the New sentence out of the footnote past the row ceiling', () => {
    render(
      <GalleryLifeListView
        data={withEntry({ truncated: true, filters: filters({ year: 2026 }) })}
      />
    )
    expect(
      screen.queryByText(/A species counts as new in 2026/)
    ).not.toBeInTheDocument()
  })

  it('shows a kept pick that is not in the lists', () => {
    render(
      <GalleryLifeListView
        data={withEntry({
          truncated: true,
          filters: filters({ year: 2009, country: 'FR' })
        })}
      />
    )
    expect(screen.getByLabelText('Year')).toHaveValue('2009')
    expect(screen.getByLabelText('Country')).toHaveValue('FR')
  })

  it('exports the list as picked', () => {
    render(
      <GalleryLifeListView
        data={withEntry({ filters: filters({ year: 2026, country: 'NO' }) })}
      />
    )
    const link = screen.getByRole('link', { name: 'Export CSV' })
    expect(link).toHaveAttribute(
      'href',
      '/api/v1/gallery/life-list/export?year=2026&country=NO'
    )
    expect(link).toHaveAttribute('download', 'life-list-2026-NO.csv')
    expect(
      screen.getByText(
        'Years and countries list only those you have sightings in. First seen and Where show the earliest sighting and the earliest named place in your pick. A species counts as new in 2026 when its first sighting ever is in that year.'
      )
    ).toBeInTheDocument()
  })

  it('says when a pick has no sightings and links back to the whole list', () => {
    render(
      <GalleryLifeListView
        data={{
          total: 0,
          byCategory: {},
          entries: [],
          truncated: false,
          filters: filters({ year: 2025, country: 'NO' })
        }}
      />
    )
    expect(screen.getByText('No sightings for this pick')).toBeInTheDocument()
    expect(
      screen.getByText('Nothing on your life list matches 2025, Norway.')
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Show all years and countries' })
    ).toHaveAttribute('href', '/gallery/life-list')
    // The menus stay so another pick is one step away.
    expect(screen.getByLabelText('Year')).toBeInTheDocument()
  })
})
