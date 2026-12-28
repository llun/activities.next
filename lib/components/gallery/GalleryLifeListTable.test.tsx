/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, within } from '@testing-library/react'

import { buildLifeListEntry } from '@/lib/components/gallery/__fixtures__/galleryItems'
import type { GalleryLifeListResponse } from '@/lib/services/gallery/galleryEntities'

import { GalleryLifeListTable } from './GalleryLifeListTable'

const data: GalleryLifeListResponse = {
  total: 3,
  counts: { species: 2, groups: 0, unknown: 1 },
  countsByCategory: {
    bird: { species: 1, groups: 0, unknown: 1 },
    mammal: { species: 1, groups: 0, unknown: 0 }
  },
  byCategory: { bird: 2, mammal: 1 },
  entries: [
    buildLifeListEntry('sci:alcedo atthis', {
      name: 'Common Kingfisher',
      taxonRank: 'SPECIES',
      identificationLevel: 'species',
      scientificName: 'Alcedo atthis',
      count: 1,
      firstSeenAt: '2025-03-14T09:30:00.000Z',
      firstPlaceName: 'Khao Yai, Thailand'
    }),
    buildLifeListEntry('sci:vulpes vulpes', {
      name: 'Red Fox',
      taxonRank: 'SPECIES',
      identificationLevel: 'species',
      scientificName: 'Vulpes vulpes',
      category: 'mammal',
      count: 9,
      firstSeenAt: '2025-06-02T09:30:00.000Z'
    }),
    buildLifeListEntry('name:mystery bird', {
      name: 'Mystery bird',
      scientificName: null,
      count: 2,
      firstSeenAt: null
    })
  ],
  truncated: false
}

describe('GalleryLifeListTable', () => {
  it('lists species in the order given, numbered, with first seen and photos', () => {
    render(<GalleryLifeListTable data={data} />)

    const rows = screen.getAllByRole('row').slice(1)
    expect(rows).toHaveLength(3)
    expect(within(rows[0]).getAllByRole('cell')[0]).toHaveTextContent('1')
    expect(within(rows[0]).getByText('Common Kingfisher')).toBeInTheDocument()
    // In its column, and as a subline under the name on a phone.
    expect(within(rows[0]).getAllByText('Alcedo atthis')).toHaveLength(2)
    // Dates are mono, in the column and in the phone subline alike.
    for (const date of within(rows[0]).getAllByText('14 Mar 2025')) {
      expect(date).toHaveClass('font-mono', 'tabular-nums')
    }
    expect(within(rows[1]).getByText('9')).toBeInTheDocument()
    expect(within(rows[2]).getAllByRole('cell')[0]).toHaveTextContent('–')
    expect(within(rows[2]).getByText('Unconfirmed')).toBeInTheDocument()
  })

  it('shows where each species was first seen, and a dash when no place is shown', () => {
    render(<GalleryLifeListTable data={data} />)

    const rows = screen.getAllByRole('row').slice(1)
    // Once in the Where cell and once under the name on a narrow screen.
    expect(within(rows[0]).getAllByText(/Khao Yai, Thailand/)).toHaveLength(2)
    expect(within(rows[1]).queryByText(/·/)).toBeNull()
    expect(within(rows[1]).getByText('No place')).toBeInTheDocument()
  })

  it('shows the photo of the first sighting, and one placeholder for every row without one', () => {
    const [kingfisher, fox, mystery] = data.entries
    render(
      <GalleryLifeListTable
        data={{
          ...data,
          entries: [
            {
              ...kingfisher,
              firstPhoto: { url: 'https://media.test/k.jpg', alt: 'On a reed' }
            },
            {
              ...fox,
              firstPhoto: { url: 'https://media.test/f.jpg', alt: null }
            },
            { ...mystery, firstPhoto: null }
          ]
        }}
      />
    )

    const image = screen.getByRole('img', { name: 'On a reed' })
    expect(image).toHaveAttribute('src', 'https://media.test/k.jpg')
    expect(image).toHaveAttribute('loading', 'lazy')
    expect(image).toHaveAttribute('width', '44')
    expect(image).toHaveAttribute('height', '44')
    // A photo with no description is named after its row.
    expect(
      screen.getByRole('img', { name: 'Photo of Red Fox' })
    ).toBeInTheDocument()

    const row = screen.getAllByRole('row')[3]
    expect(within(row).queryByRole('img')).toBeNull()
    expect(within(row).queryByText(/sensitive|hidden|private/i)).toBeNull()
  })

  it('labels the columns', () => {
    render(<GalleryLifeListTable data={data} />)
    for (const name of [
      '#',
      'Name',
      'Scientific name',
      'First seen',
      'Where',
      'Photos'
    ]) {
      expect(screen.getByRole('columnheader', { name })).toBeInTheDocument()
    }
  })

  it('totals species and photos and shows the biggest categories', () => {
    render(<GalleryLifeListTable data={data} />)
    const species = screen.getByText('Species').closest('dl')!
    expect(species).toHaveTextContent('2')
    const photos = screen.getByText('Photos', { selector: 'dt' }).closest('dl')!
    expect(photos).toHaveTextContent('12')
    expect(
      screen.getByText('Birds', { selector: 'dt' }).closest('dl')
    ).toHaveTextContent('1')
    expect(
      screen.getByText('Mammals', { selector: 'dt' }).closest('dl')
    ).toHaveTextContent('1')
  })

  it('marks totals as a lower bound and says so when truncated', () => {
    render(<GalleryLifeListTable data={{ ...data, truncated: true }} />)
    expect(screen.getByText('2+')).toBeInTheDocument()
    expect(screen.getByText(/Counts are a lower bound/)).toBeInTheDocument()
  })

  it('links names to subject pages on owner pages', () => {
    render(<GalleryLifeListTable data={data} linkSubjects />)
    expect(screen.getByRole('link', { name: 'Red Fox' })).toHaveAttribute(
      'href',
      '/gallery/subjects/sci%3Avulpes%20vulpes'
    )
  })

  it('makes the whole row the link, with a hover tint and a chevron', () => {
    render(<GalleryLifeListTable data={data} linkSubjects />)
    const row = screen.getAllByTestId('life-list-row')[1]
    expect(row).toHaveClass('relative', 'hover:bg-muted/60')
    // The name's link stretches over the row.
    expect(within(row).getByRole('link', { name: 'Red Fox' })).toHaveClass(
      'after:absolute',
      'after:inset-0'
    )
    expect(row.querySelector('svg.lucide-chevron-right')).not.toBeNull()
  })

  it('draws no chevron when rows lead nowhere', () => {
    render(<GalleryLifeListTable data={data} />)
    const row = screen.getAllByTestId('life-list-row')[0]
    expect(row).not.toHaveClass('relative')
    expect(row.querySelector('svg.lucide-chevron-right')).toBeNull()
  })

  it('filters in place from the profile tab', () => {
    const onSelectSubject = vi.fn()
    render(
      <GalleryLifeListTable data={data} onSelectSubject={onSelectSubject} />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Red Fox' }))
    expect(onSelectSubject).toHaveBeenCalledWith('sci:vulpes vulpes', 'Red Fox')
  })

  it('links rows with a species page there and filters the rest in place', () => {
    const onSelectSubject = vi.fn()
    render(
      <GalleryLifeListTable
        data={data}
        getSpeciesHref={(entry) =>
          entry.scientificName ? `/species/${entry.key}` : null
        }
        onSelectSubject={onSelectSubject}
      />
    )
    const rows = screen.getAllByTestId('life-list-row')
    expect(
      within(rows[0]).getByRole('link', { name: 'Common Kingfisher' })
    ).toHaveAttribute('href', '/species/sci:alcedo atthis')
    expect(rows[0]).toHaveClass('relative', 'hover:bg-muted/60')
    expect(rows[0].querySelector('svg.lucide-chevron-right')).not.toBeNull()

    fireEvent.click(
      within(rows[2]).getByRole('button', { name: 'Mystery bird' })
    )
    expect(onSelectSubject).toHaveBeenCalledWith(
      'name:mystery bird',
      'Mystery bird'
    )
  })

  it('leaves a row with no species page and no other action plain', () => {
    render(
      <GalleryLifeListTable
        data={data}
        getSpeciesHref={(entry) =>
          entry.scientificName ? `/species/${entry.key}` : null
        }
      />
    )
    const row = screen.getAllByTestId('life-list-row')[2]
    expect(row).not.toHaveClass('relative')
    expect(within(row).queryByRole('button')).toBeNull()
    expect(within(row).queryByRole('link')).toBeNull()
    // The column stays, so the rows line up, but this row has no chevron.
    expect(row.querySelectorAll('td')).toHaveLength(7)
    expect(row.querySelector('svg.lucide-chevron-right')).toBeNull()
  })

  it('numbers only species through interleaved groups, with labels beside the name', () => {
    render(
      <GalleryLifeListTable
        data={{
          ...data,
          total: 5,
          counts: { species: 2, groups: 2, unknown: 1 },
          entries: [
            data.entries[0],
            buildLifeListEntry('pongo', {
              name: 'Pongo',
              taxonRank: 'GENUS',
              identificationLevel: 'group'
            }),
            data.entries[1],
            buildLifeListEntry('family', {
              name: 'Corvidae',
              taxonRank: 'FAMILY',
              identificationLevel: 'group'
            }),
            data.entries[2]
          ]
        }}
      />
    )
    const rows = screen.getAllByRole('row').slice(1)
    expect(
      rows.map((row) => within(row).getAllByRole('cell')[0].textContent)
    ).toEqual([
      '1',
      '–Not a confirmed species',
      '2',
      '–Not a confirmed species',
      '–Not a confirmed species'
    ])
    expect(within(rows[1]).getByText('Genus')).toBeInTheDocument()
    expect(within(rows[3]).getByText('Family')).toBeInTheDocument()
    expect(
      screen.getByText('Not to species', { selector: 'dt' }).closest('dl')
    ).toHaveTextContent('2')
    expect(
      screen.getByText('Unconfirmed', { selector: 'dt' }).closest('dl')
    ).toHaveTextContent('1')
  })

  it('treats an older response without counts as all unknown, even with stray classification fields', () => {
    render(
      <GalleryLifeListTable
        data={{ ...data, counts: undefined, countsByCategory: undefined }}
      />
    )
    expect(screen.getByText('Species').closest('dl')).toHaveTextContent('0')
    expect(
      screen.getByText('Unconfirmed', { selector: 'dt' }).closest('dl')
    ).toHaveTextContent('3')
    expect(
      screen.getAllByText('Unconfirmed', { selector: '[data-slot=badge]' })
    ).toHaveLength(3)
    expect(screen.queryByText('Birds', { selector: 'dt' })).toBeNull()
  })
})

describe('GalleryLifeListTable with a year picked', () => {
  const yearData: GalleryLifeListResponse = {
    ...data,
    entries: [
      { ...data.entries[0], isNew: true },
      { ...data.entries[1], isNew: false },
      data.entries[2]
    ],
    filters: {
      year: 2025,
      country: null,
      years: [2025, 2024],
      countries: [],
      newSpecies: 1
    }
  }

  it("counts the year's species and the new ones", () => {
    render(<GalleryLifeListTable data={yearData} />)
    expect(screen.getByText('Species in 2025')).toBeInTheDocument()
    expect(screen.getByText('New in 2025')).toBeInTheDocument()
    expect(screen.queryByText('Not to species')).not.toBeInTheDocument()
  })

  it('tags only the species first seen in that year', () => {
    render(<GalleryLifeListTable data={yearData} />)
    const rows = screen.getAllByRole('row').slice(1)
    expect(within(rows[0]).getByText('New')).toBeInTheDocument()
    expect(within(rows[1]).queryByText('New')).not.toBeInTheDocument()
    expect(within(rows[2]).queryByText('New')).not.toBeInTheDocument()
  })

  it('says New tags are left out of a list past the row ceiling', () => {
    render(<GalleryLifeListTable data={{ ...yearData, truncated: true }} />)
    // No figure rather than a lower bound that was never counted.
    expect(
      screen.getByText('New in 2025').parentElement?.querySelector('dd')
    ).toHaveTextContent(/^—$/)
    expect(
      screen.getByText(/New tags are left out, as the oldest sightings/)
    ).toBeInTheDocument()
  })

  it('keeps the whole-list figures with no year', () => {
    render(
      <GalleryLifeListTable
        data={{
          ...yearData,
          filters: { ...yearData.filters!, year: null, newSpecies: 0 }
        }}
      />
    )
    expect(screen.getByText('Species')).toBeInTheDocument()
    expect(screen.getByText('Not to species')).toBeInTheDocument()
  })
})
