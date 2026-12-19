import type {
  GalleryLifeListEntry,
  GalleryLifeListResponse
} from '@/lib/services/gallery/galleryEntities'

import {
  findLifeListSpecies,
  getGallerySpeciesPath,
  getLifeListSpeciesPaths,
  toSpeciesSlug
} from './gallerySpecies'

const entry = (
  key: string,
  scientificName: string | null,
  identificationLevel: GalleryLifeListEntry['identificationLevel']
): GalleryLifeListEntry => ({
  key,
  name: key,
  scientificName,
  category: 'bird',
  taxonKey: null,
  taxonPath: null,
  countryCodes: [],
  count: 1,
  firstSeenAt: null,
  lastSeenAt: null,
  identificationLevel,
  coverMediaId: key,
  firstPlaceName: null
})

const list = (
  entries: GalleryLifeListEntry[],
  extra: Partial<GalleryLifeListResponse> = {}
): GalleryLifeListResponse => ({
  total: entries.length,
  byCategory: {},
  entries,
  truncated: false,
  counts: { species: 0, groups: 0, unknown: 0 },
  ...extra
})

describe('toSpeciesSlug', () => {
  it('lowercases a scientific name and joins its words with hyphens', () => {
    expect(toSpeciesSlug('Fratercula arctica')).toBe('fratercula-arctica')
    expect(toSpeciesSlug('  Larus  argentatus × fuscus ')).toBe(
      'larus-argentatus-×-fuscus'
    )
    expect(toSpeciesSlug('Fratercula-Arctica')).toBe('fratercula-arctica')
  })

  it('has no slug for a blank name', () => {
    expect(toSpeciesSlug(null)).toBeNull()
    expect(toSpeciesSlug('   ')).toBeNull()
  })
})

describe('getGallerySpeciesPath', () => {
  it('puts the slug under the profile', () => {
    expect(
      getGallerySpeciesPath({
        handle: '@rider@llun.test',
        scientificName: 'Fratercula arctica'
      })
    ).toBe('/@rider@llun.test/species/fratercula-arctica')
  })

  it('escapes what an address cannot hold, and has no path without a name', () => {
    expect(
      getGallerySpeciesPath({
        handle: '@rider@llun.test',
        scientificName: 'Anas sp. #2'
      })
    ).toBe('/@rider@llun.test/species/anas-sp.-%232')
    expect(
      getGallerySpeciesPath({
        handle: '@rider@llun.test',
        scientificName: null
      })
    ).toBeNull()
  })
})

describe('findLifeListSpecies', () => {
  const entries = [
    entry('puffin', 'Fratercula arctica', 'species'),
    entry('gull', 'Larus', 'group'),
    entry('heron', 'Ardea cinerea', 'species'),
    entry('mystery', null, 'unknown')
  ]

  it('numbers confirmed species only, as the life list table does', () => {
    expect(findLifeListSpecies(list(entries), 'ardea-cinerea')).toEqual({
      entry: entries[2],
      liferNumber: 2
    })
    expect(findLifeListSpecies(list(entries), 'fratercula-arctica')).toEqual({
      entry: entries[0],
      liferNumber: 1
    })
  })

  it('finds a row not named to species, without a number', () => {
    expect(findLifeListSpecies(list(entries), 'larus')).toEqual({
      entry: entries[1],
      liferNumber: null
    })
  })

  it('matches the slug whatever its case or spacing', () => {
    expect(findLifeListSpecies(list(entries), 'Ardea Cinerea')?.entry.key).toBe(
      'heron'
    )
  })

  it('has no number on a list cut short, or one without rank counts', () => {
    expect(
      findLifeListSpecies(list(entries, { truncated: true }), 'ardea-cinerea')
        ?.liferNumber
    ).toBeNull()
    expect(
      findLifeListSpecies(list(entries, { counts: undefined }), 'ardea-cinerea')
        ?.liferNumber
    ).toBeNull()
  })

  it('finds nothing for an unknown or blank slug', () => {
    expect(findLifeListSpecies(list(entries), 'pica-pica')).toBeNull()
    expect(findLifeListSpecies(list(entries), ' ')).toBeNull()
  })
})

describe('getLifeListSpeciesPaths', () => {
  it('links each slug from the first row that has it only', () => {
    const entries = [
      entry(
        'sci:capsella bursa-pastoris',
        'Capsella bursa-pastoris',
        'species'
      ),
      entry(
        'sci:capsella bursa pastoris',
        'Capsella bursa pastoris',
        'species'
      ),
      entry('name:mystery', null, 'unknown'),
      entry('sci:ardea cinerea', 'Ardea cinerea', 'species')
    ]
    expect(
      Object.fromEntries(getLifeListSpeciesPaths(entries, '@rider@llun.test'))
    ).toEqual({
      'sci:capsella bursa-pastoris':
        '/@rider@llun.test/species/capsella-bursa-pastoris',
      'sci:ardea cinerea': '/@rider@llun.test/species/ardea-cinerea'
    })
  })
})
