import {
  SUGGESTION_MISSES_LIMIT,
  type SuggestionOutcomeInput,
  canCompareSpecies,
  classifySuggestionOutcome,
  compareSpecies,
  getBroaderSaveRank,
  isSameSpecies,
  summarizeSuggestionOutcomes,
  toConfidencePercent
} from '@/lib/services/gallery/suggestionAccuracy'
import type {
  MediaSubjectCategory,
  MediaSubjectSuggestions
} from '@/lib/types/database/gallery'

type Candidate = MediaSubjectSuggestions['candidates'][number]

// The loader's classify-then-summarize, over rows already in hand.
const buildSuggestionAccuracyReport = (
  rows: SuggestionOutcomeInput[],
  thresholdPercent: number
) =>
  summarizeSuggestionOutcomes(
    rows.flatMap(
      (row) => classifySuggestionOutcome(row, thresholdPercent) ?? []
    ),
    thresholdPercent
  )

const candidate = (
  name: string,
  scientificName: string | null,
  confidence: number,
  overrides: Partial<Candidate> = {}
): Candidate => ({
  name,
  scientificName,
  category: 'bird',
  confidence,
  taxonKey: null,
  rank: 'SPECIES',
  taxonPath: [],
  ...overrides
})

const suggestions = (candidates: Candidate[]): MediaSubjectSuggestions => ({
  model: 'vision-1',
  generatedAt: '2026-10-08T08:00:00.000Z',
  checkedAgainst: null,
  candidates,
  group: null
})

let nextId = 1
const row = (
  overrides: Partial<SuggestionOutcomeInput> = {}
): SuggestionOutcomeInput => ({
  id: String(nextId++),
  takenAt: Date.UTC(2026, 0, 18),
  createdAt: Date.UTC(2026, 0, 20),
  subjectName: 'Common kingfisher',
  subjectScientificName: 'Alcedo atthis',
  subjectCategory: 'bird',
  subjectTaxonKey: null,
  subjectTaxonRank: null,
  subjectSuggestions: suggestions([
    candidate('Common kingfisher', 'Alcedo atthis', 0.9)
  ]),
  ...overrides
})

const KINGFISHER = candidate('Common kingfisher', 'Alcedo atthis', 0.9)
const PIED = candidate('Pied kingfisher', 'Ceryle rudis', 0.8)
const HERON = candidate('Grey heron', 'Ardea cinerea', 0.7)

describe('toConfidencePercent', () => {
  it.each([
    [0.524, 52],
    [0.525, 53],
    [1.4, 100],
    [-1, 0],
    [Number.NaN, 0]
  ])('reads %s as %s%%', (confidence, percent) => {
    expect(toConfidencePercent(confidence)).toBe(percent)
  })
})

describe('isSameSpecies', () => {
  it('matches by taxon key when both have one, whatever the names', () => {
    expect(
      isSameSpecies(
        { taxonKey: ' 2481839 ', scientificName: 'Something else' },
        { subjectTaxonKey: '2481839', subjectScientificName: 'Alcedo atthis' }
      )
    ).toBeTrue()
    expect(
      isSameSpecies(
        { taxonKey: '1', scientificName: 'Alcedo atthis' },
        { subjectTaxonKey: '2', subjectScientificName: 'Alcedo atthis' }
      )
    ).toBeFalse()
  })

  it('falls back to the scientific name, trimmed and case-insensitive', () => {
    expect(
      isSameSpecies(
        { taxonKey: '2481839', scientificName: '  alcedo   ATTHIS ' },
        { subjectTaxonKey: null, subjectScientificName: 'Alcedo atthis' }
      )
    ).toBeTrue()
  })

  it('never matches on a missing scientific name', () => {
    expect(
      isSameSpecies(
        { taxonKey: null, scientificName: null, rank: null },
        {
          subjectTaxonKey: null,
          subjectScientificName: null,
          subjectTaxonRank: null
        }
      )
    ).toBeFalse()
  })

  it('matches a saved subspecies to its species', () => {
    expect(
      isSameSpecies(
        { taxonKey: '9705453', scientificName: 'Parus major', rank: 'SPECIES' },
        {
          subjectTaxonKey: '6100954',
          subjectScientificName: 'Parus major major',
          subjectTaxonRank: 'SUBSPECIES'
        }
      )
    ).toBeTrue()
    expect(
      isSameSpecies(
        { taxonKey: null, scientificName: 'Parus major', rank: null },
        {
          subjectTaxonKey: null,
          subjectScientificName: 'Parus major major',
          subjectTaxonRank: null
        }
      )
    ).toBeTrue()
  })

  it('keeps a genus apart from a species of it', () => {
    expect(
      isSameSpecies(
        { taxonKey: null, scientificName: 'Rana', rank: 'GENUS' },
        {
          subjectTaxonKey: null,
          subjectScientificName: 'Rana temporaria',
          subjectTaxonRank: null
        }
      )
    ).toBeFalse()
  })
})

describe('compareSpecies', () => {
  const name = (scientificName: string) => ({
    taxonKey: null,
    scientificName,
    rank: null
  })
  const save = (subjectScientificName: string) => ({
    subjectTaxonKey: null,
    subjectScientificName,
    subjectTaxonRank: null
  })

  it('reads one hybrid however its sign is written', () => {
    expect(
      compareSpecies(name('Mentha x piperita'), save('Mentha × piperita'))
    ).toBe('same')
    expect(
      compareSpecies(name('Mentha ×piperita'), save('Mentha piperita'))
    ).toBe('same')
  })

  it('keeps a cross apart from either parent, and ignores trailing punctuation', () => {
    expect(
      compareSpecies(
        name('Passer domesticus'),
        save('Passer domesticus x montanus')
      )
    ).toBe('different')
    expect(compareSpecies(name('Turdus merula.'), save('Turdus merula'))).toBe(
      'same'
    )
  })

  it('keeps hybrids and uncertain names whole', () => {
    expect(
      compareSpecies(name('Mentha x piperita'), save('Mentha x villosa'))
    ).toBe('different')
    expect(
      compareSpecies(name('Mentha × piperita'), save('Mentha × piperita'))
    ).toBe('same')
    expect(
      compareSpecies(name('Turdus cf. merula'), save('Turdus cf. philomelos'))
    ).toBe('different')
    expect(
      compareSpecies(name('Turdus cf. merula'), save('Turdus merula'))
    ).toBe('different')
  })

  it('leaves a bracketed subgenus out', () => {
    expect(
      compareSpecies(
        name('Aedes (Stegomyia) aegypti'),
        save('Aedes (Stegomyia) albopictus')
      )
    ).toBe('different')
    expect(
      compareSpecies(name('Aedes (Stegomyia) aegypti'), save('Aedes aegypti'))
    ).toBe('same')
  })

  it('compares a name with its author as its species', () => {
    expect(
      compareSpecies(
        name('Alcedo atthis (Linnaeus, 1758)'),
        save('Alcedo atthis')
      )
    ).toBe('same')
  })

  it('cannot decide a subspecies key with no name to compare', () => {
    expect(
      compareSpecies(
        {
          taxonKey: '5231198',
          scientificName: 'Motacilla alba',
          rank: 'SPECIES'
        },
        {
          subjectTaxonKey: '6093089',
          subjectScientificName: null,
          subjectTaxonRank: 'SUBSPECIES'
        }
      )
    ).toBe('unknown')
  })
})

describe('canCompareSpecies', () => {
  it('needs a key on both sides or a scientific name on both sides', () => {
    expect(
      canCompareSpecies(
        { taxonKey: '1', scientificName: null },
        { subjectTaxonKey: '2', subjectScientificName: null }
      )
    ).toBeTrue()
    expect(
      canCompareSpecies(
        { taxonKey: null, scientificName: 'Alcedo atthis' },
        { subjectTaxonKey: null, subjectScientificName: 'Alcedo atthis' }
      )
    ).toBeTrue()
    expect(
      canCompareSpecies(
        { taxonKey: null, scientificName: null },
        { subjectTaxonKey: '2475532', subjectScientificName: 'Alcedo atthis' }
      )
    ).toBeFalse()
    expect(
      canCompareSpecies(
        { taxonKey: '2475532', scientificName: 'Alcedo atthis' },
        { subjectTaxonKey: null, subjectScientificName: null }
      )
    ).toBeFalse()
  })
})

describe('getBroaderSaveRank', () => {
  const saved = (
    overrides: Partial<SuggestionOutcomeInput> = {}
  ): SuggestionOutcomeInput => row(overrides)

  it('is null for a species', () => {
    expect(getBroaderSaveRank(saved())).toBeNull()
    expect(
      getBroaderSaveRank(saved({ subjectTaxonRank: 'SUBSPECIES' }))
    ).toBeNull()
  })

  it('reads the resolved rank first', () => {
    expect(getBroaderSaveRank(saved({ subjectTaxonRank: 'GENUS' }))).toBe(
      'genus'
    )
    expect(getBroaderSaveRank(saved({ subjectTaxonRank: 'FAMILY' }))).toBe(
      'family'
    )
  })

  it('reads a one-word scientific name with no rank yet as broader', () => {
    expect(
      getBroaderSaveRank(
        saved({ subjectName: 'Brown frogs', subjectScientificName: ' Rana ' })
      )
    ).toBe('broader')
    expect(
      getBroaderSaveRank(
        saved({
          subjectName: 'Muscicapidae',
          subjectScientificName: 'Muscicapidae'
        })
      )
    ).toBe('broader')
  })

  it('reads an open name such as "Turdus sp." as broader', () => {
    expect(
      getBroaderSaveRank(
        saved({ subjectName: 'Thrushes', subjectScientificName: 'Turdus sp.' })
      )
    ).toBe('broader')
    expect(
      getBroaderSaveRank(
        saved({ subjectName: 'Thrushes', subjectScientificName: 'Turdus spp' })
      )
    ).toBe('broader')
  })

  it('reads a genus written another way as broader, but not an uncertain species', () => {
    for (const scientificName of [
      'Turdus spec.',
      'Turdus indet.',
      'Turdus L.'
    ]) {
      expect(
        getBroaderSaveRank(
          saved({
            subjectName: 'Thrushes',
            subjectScientificName: scientificName
          })
        )
      ).toBe('broader')
    }
    expect(
      getBroaderSaveRank(
        saved({
          subjectName: 'Thrushes',
          subjectScientificName: 'Turdus Linnaeus, 1758'
        })
      )
    ).toBe('broader')
    for (const scientificName of [
      'Turdus cf. merula',
      'Turdus merula.',
      'Turdus merula?',
      'Coccinella 7-punctata',
      'Passer domesticus x montanus'
    ]) {
      expect(
        getBroaderSaveRank(
          saved({
            subjectName: 'A species',
            subjectScientificName: scientificName
          })
        )
      ).toBeNull()
    }
  })

  it('reads a bare group pick as a group', () => {
    expect(
      getBroaderSaveRank(
        saved({ subjectName: 'Bird', subjectScientificName: null })
      )
    ).toBe('group')
  })

  it('leaves a common name alone', () => {
    expect(
      getBroaderSaveRank(
        saved({ subjectName: 'Robin', subjectScientificName: null })
      )
    ).toBeNull()
  })
})

describe('classifySuggestionOutcome', () => {
  it('leaves out landscapes and suggestions that no longer parse', () => {
    expect(
      classifySuggestionOutcome(row({ subjectCategory: 'landscape' }), 70)
    ).toBeNull()
    expect(
      classifySuggestionOutcome(row({ subjectSuggestions: null }), 70)
    ).toBeNull()
  })

  it('counts a top suggestion at or above the floor as right, with no miss', () => {
    const outcome = classifySuggestionOutcome(
      row({
        subjectSuggestions: suggestions([
          candidate('Common kingfisher', 'Alcedo atthis', 0.7)
        ])
      }),
      70
    )
    expect(outcome).toMatchObject({
      suggested: true,
      topRight: true,
      top3Right: true,
      miss: null
    })
  })

  it('counts the right species second as right in the top 3 only', () => {
    const outcome = classifySuggestionOutcome(
      row({ subjectSuggestions: suggestions([PIED, KINGFISHER, HERON]) }),
      70
    )
    expect(outcome).toMatchObject({
      topRight: false,
      top3Right: true,
      miss: {
        reason: 'different-species',
        suggested: { name: 'Pied kingfisher', confidencePercent: 80 },
        saved: { name: 'Common kingfisher', broaderRank: null }
      }
    })
  })

  it('counts the right species third as right in the top 3', () => {
    expect(
      classifySuggestionOutcome(
        row({ subjectSuggestions: suggestions([PIED, HERON, KINGFISHER]) }),
        70
      )
    ).toMatchObject({
      topRight: false,
      top3Right: true,
      miss: { reason: 'different-species' }
    })
  })

  it('does not look past the third candidate', () => {
    const outcome = classifySuggestionOutcome(
      row({
        subjectSuggestions: suggestions([PIED, HERON, HERON, KINGFISHER])
      }),
      70
    )
    expect(outcome).toMatchObject({ topRight: false, top3Right: false })
  })

  it('never counts a genus save as right and labels it broader', () => {
    const outcome = classifySuggestionOutcome(
      row({
        subjectName: 'Brown frogs',
        subjectScientificName: 'Rana',
        subjectCategory: 'amphibian',
        subjectSuggestions: suggestions([
          candidate('Common frog', 'Rana temporaria', 0.9, {
            category: 'amphibian'
          }),
          candidate('Rana', 'Rana', 0.5, { category: 'amphibian' })
        ])
      }),
      70
    )
    expect(outcome).toMatchObject({
      category: 'amphibian',
      topRight: false,
      top3Right: false,
      miss: {
        reason: 'broader',
        suggested: { name: 'Common frog' },
        saved: { name: 'Brown frogs', broaderRank: 'broader' }
      }
    })
    expect(
      classifySuggestionOutcome(
        row({
          subjectName: 'Brown frogs',
          subjectScientificName: 'Rana',
          subjectTaxonRank: 'GENUS',
          subjectSuggestions: suggestions([PIED])
        }),
        70
      )?.miss?.saved.broaderRank
    ).toBe('genus')
  })

  it('counts a photo apart when only a common name can compare it', () => {
    const tapped = classifySuggestionOutcome(
      row({
        subjectName: 'Japanese white-eye',
        subjectScientificName: null,
        subjectSuggestions: suggestions([
          candidate('Japanese white-eye', null, 0.9)
        ])
      }),
      70
    )
    expect(tapped).toMatchObject({
      suggested: true,
      comparable: false,
      topRight: false,
      top3Right: false,
      miss: null
    })
    const commonNameSave = classifySuggestionOutcome(
      row({
        subjectName: 'Robin',
        subjectScientificName: null,
        subjectTaxonKey: null,
        subjectSuggestions: suggestions([KINGFISHER])
      }),
      70
    )
    expect(commonNameSave).toMatchObject({ comparable: false, miss: null })
  })

  it('counts a subspecies saved by common name apart', () => {
    expect(
      classifySuggestionOutcome(
        row({
          subjectName: 'Pied wagtail',
          subjectScientificName: null,
          subjectTaxonKey: '6093089',
          subjectTaxonRank: 'SUBSPECIES',
          subjectSuggestions: suggestions([
            candidate('White wagtail', 'Motacilla alba', 0.9, {
              taxonKey: '5231198'
            })
          ])
        }),
        70
      )
    ).toMatchObject({ comparable: false, miss: null })
  })

  it('never counts an open-name save as right', () => {
    expect(
      classifySuggestionOutcome(
        row({
          subjectName: 'Thrushes',
          subjectScientificName: 'Turdus sp.',
          subjectSuggestions: suggestions([
            candidate('Thrushes', 'Turdus sp.', 0.9)
          ])
        }),
        70
      )
    ).toMatchObject({
      topRight: false,
      miss: { reason: 'broader', saved: { broaderRank: 'broader' } }
    })
  })

  it('still lists a broader save when the suggestion has only a common name', () => {
    expect(
      classifySuggestionOutcome(
        row({
          subjectName: 'Bird',
          subjectScientificName: null,
          subjectSuggestions: suggestions([candidate('Robin', null, 0.9)])
        }),
        70
      )
    ).toMatchObject({
      comparable: true,
      miss: { reason: 'broader', saved: { broaderRank: 'group' } }
    })
  })

  it('counts a right top suggestion under the floor as right, and lists it', () => {
    const outcome = classifySuggestionOutcome(
      row({
        subjectSuggestions: suggestions([
          candidate('Common kingfisher', 'Alcedo atthis', 0.52)
        ])
      }),
      60
    )
    expect(outcome).toMatchObject({
      topRight: true,
      top3Right: true,
      miss: {
        reason: 'below-floor',
        suggested: { name: 'Common kingfisher', confidencePercent: 52 }
      }
    })
  })

  it('marks stored suggestions with no candidate as no suggestion', () => {
    expect(
      classifySuggestionOutcome(
        row({ subjectSuggestions: suggestions([]) }),
        70
      )
    ).toMatchObject({ suggested: false, miss: null })
  })

  it('dates a photo with no taken time by its upload', () => {
    const outcome = classifySuggestionOutcome(
      row({ takenAt: null, subjectSuggestions: suggestions([PIED]) }),
      70
    )
    expect(outcome?.miss?.takenAt).toBe(Date.UTC(2026, 0, 20))
  })
})

describe('summarizeSuggestionOutcomes', () => {
  it('adds up the figures and leaves no-suggestion photos out of the shares', () => {
    const report = buildSuggestionAccuracyReport(
      [
        row(),
        row(),
        row({ subjectSuggestions: suggestions([PIED, KINGFISHER]) }),
        row({ subjectSuggestions: suggestions([PIED]) }),
        row({ subjectSuggestions: suggestions([]) }),
        row({
          subjectSuggestions: suggestions([candidate('Robin', null, 0.9)])
        }),
        row({ subjectCategory: 'landscape' }),
        row({
          subjectName: 'Red fox',
          subjectScientificName: 'Vulpes vulpes',
          subjectCategory: 'mammal',
          subjectSuggestions: suggestions([
            candidate('Red fox', 'Vulpes vulpes', 0.95, { category: 'mammal' })
          ])
        })
      ],
      70
    )

    expect(report).toMatchObject({
      checked: 7,
      noSuggestion: 1,
      uncomparable: 1,
      scored: 5,
      topRight: 3,
      top3Right: 4,
      thresholdPercent: 70
    })
  })

  it('lists groups with scored photos in category order', () => {
    const inGroup = (category: MediaSubjectCategory) =>
      row({
        subjectCategory: category,
        subjectSuggestions: suggestions([PIED])
      })
    const report = buildSuggestionAccuracyReport(
      [
        inGroup('plant'),
        inGroup('bird'),
        inGroup('insect'),
        inGroup('bird'),
        row({ subjectCategory: 'fish', subjectSuggestions: suggestions([]) }),
        row({ subjectCategory: null, subjectSuggestions: suggestions([PIED]) })
      ],
      70
    )

    expect(
      report.groups.map((group) => [group.category, group.photos])
    ).toEqual([
      ['bird', 2],
      ['insect', 1],
      ['plant', 1],
      ['other', 1]
    ])
  })

  it('keeps the newest misses first, at most ten', () => {
    const rows = Array.from({ length: SUGGESTION_MISSES_LIMIT + 3 }, (_, i) =>
      row({
        takenAt: Date.UTC(2026, 0, 1 + i),
        subjectSuggestions: suggestions([PIED])
      })
    )
    const report = buildSuggestionAccuracyReport(rows, 70)

    expect(report.misses).toHaveLength(SUGGESTION_MISSES_LIMIT)
    expect(report.misses[0].takenAt).toBe(
      Date.UTC(2026, 0, SUGGESTION_MISSES_LIMIT + 3)
    )
    expect(report.misses.at(-1)?.takenAt).toBe(Date.UTC(2026, 0, 4))
  })

  it('orders misses taken at the same time by the newest media id', () => {
    const takenAt = Date.UTC(2026, 0, 5)
    const report = buildSuggestionAccuracyReport(
      [
        row({ id: '2', takenAt, subjectSuggestions: suggestions([PIED]) }),
        row({ id: '10', takenAt, subjectSuggestions: suggestions([PIED]) })
      ],
      70
    )
    expect(report.misses.map((miss) => miss.mediaId)).toEqual(['10', '2'])
  })

  it('is empty when nothing qualifies', () => {
    expect(buildSuggestionAccuracyReport([], 70)).toEqual({
      checked: 0,
      noSuggestion: 0,
      uncomparable: 0,
      scored: 0,
      topRight: 0,
      top3Right: 0,
      thresholdPercent: 70,
      groups: [],
      misses: []
    })
  })
})
