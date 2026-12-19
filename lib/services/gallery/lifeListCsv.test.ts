import { buildLifeListEntry } from '@/lib/components/gallery/__fixtures__/galleryItems'
import { toLifeListCsv } from '@/lib/services/gallery/lifeListCsv'

describe('toLifeListCsv', () => {
  it('writes one row per list row, numbering species only', () => {
    const csv = toLifeListCsv({
      total: 3,
      byCategory: { bird: 2, amphibian: 1 },
      counts: { species: 2, groups: 1, unknown: 0 },
      truncated: false,
      entries: [
        buildLifeListEntry('sci:fratercula arctica', {
          name: 'Atlantic puffin',
          scientificName: 'Fratercula arctica',
          category: 'bird',
          identificationLevel: 'species',
          firstSeenAt: '2026-06-14T00:00:00.000Z',
          firstCountryCode: 'GB',
          firstPlaceName: 'Skomer Island, Wales',
          count: 2
        }),
        buildLifeListEntry('sci:rana', {
          name: 'Brown frogs',
          scientificName: 'Rana',
          category: 'amphibian',
          identificationLevel: 'group',
          firstSeenAt: '2026-04-05T00:00:00.000Z',
          firstCountryCode: null,
          firstPlaceName: null,
          count: 1
        }),
        buildLifeListEntry('sci:alcedo atthis', {
          name: 'Common "river" kingfisher',
          scientificName: 'Alcedo atthis',
          category: 'bird',
          identificationLevel: 'species',
          firstSeenAt: null,
          firstCountryCode: 'ZZ',
          firstPlaceName: 'River Test',
          count: 3
        })
      ]
    })
    expect(csv.split('\n')).toEqual([
      'Number,Name,Scientific name,Group,First seen,Country,Place,Photos',
      '1,Atlantic puffin,Fratercula arctica,Birds,2026-06-14,United Kingdom,"Skomer Island, Wales",2',
      ',Brown frogs,Rana,Amphibians,2026-04-05,,,1',
      // A code with no English name stays a code.
      '2,"Common ""river"" kingfisher",Alcedo atthis,Birds,,ZZ,River Test,3',
      ''
    ])
  })

  it.each(['=', '+', '-', '@', '\t', '\r'])(
    'quotes a name, scientific name and place starting with %j',
    (start) => {
      const csv = toLifeListCsv({
        total: 1,
        byCategory: {},
        truncated: false,
        entries: [
          buildLifeListEntry('name:x', {
            name: `${start}name`,
            scientificName: `${start}sci`,
            category: null,
            firstSeenAt: null,
            firstPlaceName: `${start}place`,
            count: 1
          })
        ]
      })
      const row = csv.slice(csv.indexOf('\n') + 1)
      for (const value of ['name', 'sci', 'place']) {
        expect(row).toContain(`'${start}${value}`)
      }
    }
  )

  it('keeps a cell a spreadsheet would run as a formula plain text', () => {
    const csv = toLifeListCsv({
      total: 1,
      byCategory: {},
      truncated: false,
      entries: [
        buildLifeListEntry('name:x', {
          name: '=HYPERLINK("https://evil.test")',
          scientificName: null,
          category: null,
          firstSeenAt: null,
          firstPlaceName: '@home',
          count: 1
        })
      ]
    })
    expect(csv.split('\n')[1]).toBe(
      `,"'=HYPERLINK(""https://evil.test"")",,,,,'@home,1`
    )
  })
})
