import {
  databaseBeforeAll,
  getTestDatabaseTable
} from '@/lib/database/testUtils'
import { seedDatabase } from '@/lib/stub/database'
import { DatabaseSeed } from '@/lib/stub/scenarios/database'
import type { MediaSubjectSuggestions } from '@/lib/types/database/gallery'

const SUGGESTIONS: MediaSubjectSuggestions = {
  model: 'vision-1',
  generatedAt: '2026-10-08T08:00:00.000Z',
  checkedAgainst: null,
  candidates: [
    {
      name: 'Common kingfisher',
      scientificName: 'Alcedo atthis',
      category: 'bird',
      confidence: 0.82,
      taxonKey: '2475493',
      rank: 'SPECIES',
      taxonPath: ['Animalia', 'Chordata', 'Aves']
    }
  ],
  group: 'bird'
}

describe('MediaDatabase getSavedSubjectSuggestions', () => {
  const { actors } = DatabaseSeed
  const table = getTestDatabaseTable()

  beforeAll(async () => {
    await databaseBeforeAll(table)
  })

  describe.each(table)('%s', (_, database) => {
    beforeAll(async () => {
      await seedDatabase(database)
    })

    afterAll(async () => {
      await database.destroy()
    })

    const createMedia = async (
      actorId: string,
      name: string,
      details: Parameters<typeof database.createMedia>[0]['details'],
      suggestions: MediaSubjectSuggestions | null
    ) => {
      const media = await database.createMedia({
        actorId,
        original: {
          path: `/test/suggestions-${name}.jpg`,
          bytes: 1000,
          mimeType: 'image/jpeg',
          metaData: { width: 100, height: 100 }
        },
        details
      })
      if (suggestions) {
        expect(
          await database.setMediaSubjectSuggestions({
            mediaId: media!.id,
            suggestions
          })
        ).toBeTrue()
      }
      return media!.id
    }

    const takenAt = Date.UTC(2026, 0, 18, 7, 30)
    const ids: Record<string, string> = {}

    beforeAll(async () => {
      ids.saved = await createMedia(
        actors.primary.id,
        'saved',
        {
          subjectName: 'Common kingfisher',
          subjectScientificName: 'Alcedo atthis',
          subjectCategory: 'bird',
          subjectTaxonKey: '2475493',
          takenAt
        },
        SUGGESTIONS
      )
      ids.scientificOnly = await createMedia(
        actors.primary.id,
        'scientific-only',
        { subjectScientificName: 'Rana', subjectCategory: 'amphibian' },
        { ...SUGGESTIONS, candidates: [] }
      )
      ids.noSubject = await createMedia(
        actors.primary.id,
        'no-subject',
        {},
        SUGGESTIONS
      )
      ids.emptySubject = await createMedia(
        actors.primary.id,
        'empty-subject',
        { subjectName: '', subjectScientificName: '' },
        SUGGESTIONS
      )
      ids.noSuggestions = await createMedia(
        actors.primary.id,
        'no-suggestions',
        { subjectName: 'Grey heron', subjectCategory: 'bird' },
        null
      )
      ids.otherActor = await createMedia(
        actors.extra.id,
        'other-actor',
        {
          subjectName: 'Common kingfisher',
          subjectScientificName: 'Alcedo atthis',
          subjectCategory: 'bird'
        },
        SUGGESTIONS
      )
    })

    it("returns only the owner's photos with suggestions and a saved subject", async () => {
      const rows = await database.getSavedSubjectSuggestions({
        actorId: actors.primary.id,
        limit: 50
      })

      expect(rows.map((row) => row.id)).toEqual([ids.saved, ids.scientificOnly])
      expect(rows[0]).toEqual({
        id: ids.saved,
        takenAt,
        createdAt: expect.any(Number),
        subjectName: 'Common kingfisher',
        subjectScientificName: 'Alcedo atthis',
        subjectCategory: 'bird',
        subjectTaxonKey: '2475493',
        subjectTaxonRank: null,
        subjectSuggestions: SUGGESTIONS
      })
      expect(rows[0].createdAt).toBeGreaterThan(0)
      expect(rows[1]).toMatchObject({
        takenAt: null,
        subjectName: null,
        subjectScientificName: 'Rana',
        subjectCategory: 'amphibian',
        subjectSuggestions: { candidates: [] }
      })
    })

    it("never returns another actor's photos", async () => {
      const rows = await database.getSavedSubjectSuggestions({
        actorId: actors.extra.id,
        limit: 50
      })

      expect(rows.map((row) => row.id)).toEqual([ids.otherActor])
    })

    it('pages by media id', async () => {
      const first = await database.getSavedSubjectSuggestions({
        actorId: actors.primary.id,
        limit: 1
      })
      const second = await database.getSavedSubjectSuggestions({
        actorId: actors.primary.id,
        afterId: first[0].id,
        limit: 1
      })
      const third = await database.getSavedSubjectSuggestions({
        actorId: actors.primary.id,
        afterId: second[0].id,
        limit: 1
      })

      expect(first.map((row) => row.id)).toEqual([ids.saved])
      expect(second.map((row) => row.id)).toEqual([ids.scientificOnly])
      expect(third).toEqual([])
    })

    it.each(['abc', '', '2147483648'])(
      'answers nothing for the cursor %j',
      async (afterId) => {
        expect(
          await database.getSavedSubjectSuggestions({
            actorId: actors.primary.id,
            afterId,
            limit: 50
          })
        ).toEqual([])
      }
    )

    it('answers nothing for an unknown actor or a zero limit', async () => {
      expect(
        await database.getSavedSubjectSuggestions({
          actorId: 'https://example.com/users/nobody',
          limit: 50
        })
      ).toEqual([])
      expect(
        await database.getSavedSubjectSuggestions({
          actorId: actors.primary.id,
          limit: 0
        })
      ).toEqual([])
    })
  })
})
