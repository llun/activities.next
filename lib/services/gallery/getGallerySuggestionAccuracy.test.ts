import type { SavedSubjectSuggestionRow } from '@/lib/database/domains/media/types'
import {
  databaseBeforeAll,
  getTestDatabaseTable
} from '@/lib/database/testUtils'
import type { Database } from '@/lib/database/types'
import {
  SUGGESTION_ACCURACY_BATCH,
  getGallerySuggestionAccuracy
} from '@/lib/services/gallery/getGallerySuggestionAccuracy'
import { seedDatabase } from '@/lib/stub/database'
import { DatabaseSeed } from '@/lib/stub/scenarios/database'
import {
  DEFAULT_GALLERY_SETTINGS,
  type MediaSubjectSuggestions
} from '@/lib/types/database/gallery'

const suggestions = (
  scientificName: string,
  confidence: number
): MediaSubjectSuggestions => ({
  model: 'vision-1',
  generatedAt: '2026-10-08T08:00:00.000Z',
  checkedAgainst: null,
  candidates: [
    {
      name: scientificName,
      scientificName,
      category: 'bird',
      confidence,
      taxonKey: null,
      rank: 'SPECIES',
      taxonPath: []
    }
  ],
  group: 'bird'
})

describe('getGallerySuggestionAccuracy', () => {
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

    const addPhoto = async (
      actorId: string,
      name: string,
      saved: string,
      suggested: MediaSubjectSuggestions
    ) => {
      const media = await database.createMedia({
        actorId,
        original: {
          path: `/test/accuracy-${name}.jpg`,
          bytes: 1000,
          mimeType: 'image/jpeg',
          metaData: { width: 100, height: 100 }
        },
        details: {
          subjectName: saved,
          subjectScientificName: saved,
          subjectCategory: 'bird'
        }
      })
      await database.setMediaSubjectSuggestions({
        mediaId: media!.id,
        suggestions: suggested
      })
      return media!.id
    }

    it("scores only the owner's photos against the owner's floor", async () => {
      await addPhoto(
        actors.primary.id,
        'right',
        'Alcedo atthis',
        suggestions('Alcedo atthis', 0.9)
      )
      const below = await addPhoto(
        actors.primary.id,
        'below-floor',
        'Ardea cinerea',
        suggestions('Ardea cinerea', 0.62)
      )
      // Another actor's photos, all misses, must never reach the owner's page.
      await addPhoto(
        actors.extra.id,
        'other-1',
        'Ceryle rudis',
        suggestions('Alcedo atthis', 0.9)
      )
      await addPhoto(
        actors.extra.id,
        'other-2',
        'Ceryle rudis',
        suggestions('Alcedo atthis', 0.9)
      )
      await database.updateGallerySettings({
        actorId: actors.primary.id,
        subjectConfidenceThreshold: 65
      })

      const report = await getGallerySuggestionAccuracy({
        database,
        owner: { id: actors.primary.id }
      })

      expect(report).toMatchObject({
        checked: 2,
        noSuggestion: 0,
        uncomparable: 0,
        scored: 2,
        topRight: 2,
        top3Right: 2,
        thresholdPercent: 65,
        groups: [{ category: 'bird', photos: 2, topRight: 2, top3Right: 2 }]
      })
      expect(report.misses).toEqual([
        expect.objectContaining({
          mediaId: below,
          reason: 'below-floor',
          suggested: { name: 'Ardea cinerea', confidencePercent: 62 }
        })
      ])

      const other = await getGallerySuggestionAccuracy({
        database,
        owner: { id: actors.extra.id }
      })
      expect(other).toMatchObject({
        checked: 2,
        topRight: 0,
        thresholdPercent: DEFAULT_GALLERY_SETTINGS.subjectConfidenceThreshold
      })
      expect(other.misses.map((miss) => miss.reason)).toEqual([
        'different-species',
        'different-species'
      ])
    })
  })
})

describe('getGallerySuggestionAccuracy paging', () => {
  const row = (id: number): SavedSubjectSuggestionRow => ({
    id: String(id),
    takenAt: null,
    createdAt: id,
    subjectName: 'Alcedo atthis',
    subjectScientificName: 'Alcedo atthis',
    subjectCategory: 'bird',
    subjectTaxonKey: null,
    subjectTaxonRank: null,
    subjectSuggestions: suggestions('Alcedo atthis', 0.9)
  })

  it('reads every batch, keyed by the last id, until a short one', async () => {
    const total = SUGGESTION_ACCURACY_BATCH + 2
    const getSavedSubjectSuggestions = vi.fn(
      async ({
        afterId,
        limit
      }: {
        afterId?: string | null
        limit: number
      }) => {
        const start = afterId ? Number(afterId) + 1 : 1
        return Array.from(
          { length: Math.max(0, Math.min(limit, total - start + 1)) },
          (_, index) => row(start + index)
        )
      }
    )
    const database = {
      getGallerySettings: vi.fn(async () => DEFAULT_GALLERY_SETTINGS),
      getSavedSubjectSuggestions
    } as unknown as Database

    const report = await getGallerySuggestionAccuracy({
      database,
      owner: { id: 'owner' }
    })

    expect(report.checked).toBe(total)
    expect(getSavedSubjectSuggestions).toHaveBeenCalledTimes(2)
    expect(getSavedSubjectSuggestions).toHaveBeenNthCalledWith(2, {
      actorId: 'owner',
      afterId: String(SUGGESTION_ACCURACY_BATCH),
      limit: SUGGESTION_ACCURACY_BATCH
    })
    expect(getSavedSubjectSuggestions).toHaveBeenNthCalledWith(1, {
      actorId: 'owner',
      afterId: null,
      limit: SUGGESTION_ACCURACY_BATCH
    })
  })
})
