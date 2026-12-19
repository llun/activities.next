import type {
  GalleryDayActivityRow,
  GalleryDayPlaceRow,
  GalleryDayStatsRows,
  GalleryIndexRow,
  GalleryMapRow,
  GalleryMediaCount,
  GalleryMediaCursor,
  GalleryMediaRow
} from '@/lib/database/domains/gallery/types'
import {
  databaseBeforeAll,
  getTestDatabaseTable
} from '@/lib/database/testUtils'
import {
  GalleryAudience,
  OWNER_GALLERY_AUDIENCE,
  PUBLIC_GALLERY_AUDIENCE
} from '@/lib/services/gallery/galleryAudience'
import {
  GALLERY_AGGREGATE_ROW_CEILING,
  GALLERY_INDEX_BATCH,
  GALLERY_MAP_POINT_CAP,
  getGalleryLifeList,
  getGalleryLifers,
  getGalleryMapPoints,
  getGalleryMediaIds,
  getGalleryMediaPage,
  getGallerySubjects,
  reduceGalleryDayStats
} from '@/lib/services/gallery/galleryQueries'
import { seedDatabase } from '@/lib/stub/database'
import { DatabaseSeed } from '@/lib/stub/scenarios/database'
import {
  DEFAULT_GALLERY_SETTINGS,
  GALLERY_FILTER_NONE,
  MediaDetailsRecord
} from '@/lib/types/database/gallery'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

describe('gallery queries', () => {
  const { actors } = DatabaseSeed
  const table = getTestDatabaseTable()

  beforeAll(async () => {
    await databaseBeforeAll(table)
  })

  describe.each(table)('%s', (_, database) => {
    const owner = { id: actors.empty.id }
    const followersUrl = `${owner.id}/followers`
    const follower: GalleryAudience = {
      kind: 'viewer',
      publicOnly: false,
      visibleToActorId: actors.extra.id,
      includeFollowersOnly: true,
      followersAudience: followersUrl
    }
    const ids: Record<string, string> = {}

    const createPostedMedia = async (
      name: string,
      statusId: string,
      details: Partial<MediaDetailsRecord>
    ) => {
      const media = await database.createMedia({
        actorId: owner.id,
        original: {
          path: `/test/queries-${name}.jpg`,
          bytes: 1000,
          mimeType: 'image/jpeg',
          metaData: { width: 100, height: 100 }
        },
        details: { inGallery: true, ...details }
      })
      ids[name] = media!.id
      await database.createAttachment({
        actorId: owner.id,
        statusId,
        mediaType: 'image/jpeg',
        url: `https://media.test/${name}.jpg`,
        width: 100,
        height: 100,
        mediaId: media!.id
      })
    }

    beforeAll(async () => {
      await seedDatabase(database)

      const publicStatus = `${owner.id}/statuses/queries-public`
      const followersStatus = `${owner.id}/statuses/queries-followers`
      await database.createNote({
        id: publicStatus,
        url: publicStatus,
        actorId: owner.id,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'public'
      })
      await database.createNote({
        id: followersStatus,
        url: followersStatus,
        actorId: owner.id,
        to: [followersUrl],
        cc: [],
        text: 'followers'
      })

      // Oldest first, so ids ascend in this order.
      await createPostedMedia('kingfisher-1', publicStatus, {
        subjectName: 'Kingfisher',
        subjectScientificName: 'Alcedo atthis',
        subjectCategory: 'bird',
        takenAt: Date.UTC(2024, 2, 1),
        placeName: 'River',
        placeLatitude: 51.5543,
        placeLongitude: -0.0231,
        placePrecision: 'area'
      })
      await createPostedMedia('fox', publicStatus, {
        subjectName: 'Red Fox',
        subjectCategory: 'mammal',
        takenAt: Date.UTC(2023, 5, 1),
        placeLatitude: 40.7,
        placeLongitude: -74,
        placePrecision: 'exact'
      })
      await createPostedMedia('lakes', publicStatus, {
        subjectName: 'Lakes',
        subjectCategory: 'landscape',
        takenAt: Date.UTC(2022, 0, 1)
      })
      await createPostedMedia('unidentified', publicStatus, {})
      await createPostedMedia('mystery', publicStatus, {
        subjectName: 'Mystery'
      })
      await createPostedMedia('heron', followersStatus, {
        subjectName: 'Grey Heron',
        subjectScientificName: 'Ardea cinerea',
        subjectCategory: 'bird',
        takenAt: Date.UTC(2024, 4, 1),
        placeLatitude: 20,
        placeLongitude: 20,
        placePrecision: 'exact'
      })
      // Spelled differently, the same species by its scientific name.
      await createPostedMedia('kingfisher-2', publicStatus, {
        subjectName: 'Common Kingfisher',
        subjectScientificName: '  alcedo   ATTHIS ',
        subjectCategory: 'bird',
        takenAt: Date.UTC(2024, 0, 1)
      })
      // Posted, but with Show in my gallery switched off: only the owner's
      // All media list can reach it.
      await createPostedMedia('hidden-bird', publicStatus, {
        inGallery: false,
        subjectName: 'Hidden Bird',
        subjectCategory: 'bird'
      })

      // What the subject job would write: every species above is Least
      // Concern, so the threatened-species rule (on by default) lets their
      // places through and the place tests below see only the other rules.
      for (const name of ['kingfisher-1', 'kingfisher-2', 'fox', 'heron']) {
        const media = await database.getMediaByIdForAccount({
          mediaId: ids[name],
          accountId: (await database.getActorFromId({ id: owner.id }))!.account!
            .id
        })
        await database.setMediaSubjectLookup({
          mediaId: ids[name],
          expect: {
            subjectName: media!.details!.subjectName,
            subjectScientificName: media!.details!.subjectScientificName,
            subjectTaxonKey: media!.details!.subjectTaxonKey
          },
          patch: { subjectLookupStatus: 'resolved', subjectIucnCategory: 'LC' }
        })
      }

      await database.updateGallerySettings({
        actorId: owner.id,
        showGear: false,
        // Around the fox's exact point.
        hiddenLocations: [
          { latitude: 40.7, longitude: -74, hideRadiusMeters: 100 }
        ]
      })
    })

    afterAll(async () => {
      await database.destroy()
    })

    describe('getGallerySubjects', () => {
      it('groups by subject key and category for the owner', async () => {
        const result = await getGallerySubjects({
          database,
          owner,
          audience: OWNER_GALLERY_AUDIENCE
        })

        expect(
          result.groups.map((group) => ({
            category: group.category,
            subjects: group.subjects.map((subject) => [
              subject.key,
              subject.count
            ])
          }))
        ).toEqual([
          {
            category: 'bird',
            subjects: [
              ['sci:alcedo atthis', 2],
              ['sci:ardea cinerea', 1]
            ]
          },
          { category: 'mammal', subjects: [['name:red fox', 1]] },
          { category: 'landscape', subjects: [['name:lakes', 1]] },
          { category: 'unidentified', subjects: [['name:mystery', 1]] }
        ])
        expect(result.unidentifiedCount).toBe(1)
        expect(result.truncated).toBeFalse()
        // The life list's own fields stay off the Subjects entries.
        for (const subject of result.groups.flatMap(
          (group) => group.subjects
        )) {
          expect(subject).not.toHaveProperty('firstCountryCode')
          expect(subject).not.toHaveProperty('firstPlaceName')
          expect(subject).not.toHaveProperty('isNew')
          expect(subject).not.toHaveProperty('firstMediaId')
        }
      })

      it('names a subject after its newest photo and spans its seen dates', async () => {
        const result = await getGallerySubjects({
          database,
          owner,
          audience: OWNER_GALLERY_AUDIENCE
        })
        const kingfisher = result.groups[0].subjects[0]

        expect(kingfisher).toMatchObject({
          name: 'Common Kingfisher',
          scientificName: '  alcedo   ATTHIS ',
          category: 'bird',
          firstSeenAt: '2024-01-01T00:00:00.000Z',
          lastSeenAt: '2024-03-01T00:00:00.000Z'
        })
        expect(kingfisher.cover.mediaId).toBe(ids['kingfisher-2'])
      })

      it('builds subjects for a logged-out viewer from public posts only', async () => {
        const result = await getGallerySubjects({
          database,
          owner,
          audience: PUBLIC_GALLERY_AUDIENCE
        })
        const keys = result.groups.flatMap((group) =>
          group.subjects.map((subject) => subject.key)
        )

        expect(keys).not.toContain('sci:ardea cinerea')
        expect(keys).toContain('sci:alcedo atthis')
        // Gear and exact places are not the public's.
        const cover = result.groups[0].subjects[0].cover
        expect(cover.camera).toBeNull()
        expect(cover.exposure).toBeNull()
      })
    })

    describe('getGalleryLifeList', () => {
      it('lists species oldest first and leaves landscapes out', async () => {
        const result = await getGalleryLifeList({
          database,
          owner,
          audience: OWNER_GALLERY_AUDIENCE
        })

        expect(result.entries.map((entry) => entry.key)).toEqual([
          'name:red fox',
          'sci:alcedo atthis',
          'sci:ardea cinerea',
          // No capture date: seen at upload, which is now.
          'name:mystery'
        ])
        expect(result.total).toBe(4)
        expect(result.byCategory).toEqual({ bird: 2, mammal: 1 })
        expect(result.entries[1].coverMediaId).toBe(ids['kingfisher-2'])
        expect(result.entries[1]).not.toHaveProperty('cover')
        expect(result.truncated).toBeFalse()
      })

      it('scopes the life list to what the viewer may read', async () => {
        const [publicList, followerList] = await Promise.all([
          getGalleryLifeList({
            database,
            owner,
            audience: PUBLIC_GALLERY_AUDIENCE
          }),
          getGalleryLifeList({ database, owner, audience: follower })
        ])

        expect(publicList.total).toBe(3)
        expect(publicList.byCategory).toEqual({ bird: 1, mammal: 1 })
        expect(followerList.total).toBe(4)
      })
    })

    // The owner's Life list page: a Year and Country pick.
    describe('getGalleryLifeList with a filter', () => {
      const lister = { id: actors.pollAuthor.id }

      beforeAll(async () => {
        const statusId = `${lister.id}/statuses/queries-life-list`
        await database.createNote({
          id: statusId,
          url: statusId,
          actorId: lister.id,
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: [],
          text: 'life list'
        })
        const create = async (
          name: string,
          details: Partial<MediaDetailsRecord>,
          { rank, country }: { rank?: string; country?: string }
        ) => {
          const media = await database.createMedia({
            actorId: lister.id,
            original: {
              path: `/test/life-list-${name}.jpg`,
              bytes: 1000,
              mimeType: 'image/jpeg',
              metaData: { width: 100, height: 100 }
            },
            details: { inGallery: true, ...details }
          })
          await database.createAttachment({
            actorId: lister.id,
            statusId,
            mediaType: 'image/jpeg',
            url: `https://media.test/life-list-${name}.jpg`,
            width: 100,
            height: 100,
            mediaId: media!.id
          })
          if (rank) {
            expect(
              await database.setMediaSubjectLookup({
                mediaId: media!.id,
                expect: {
                  subjectName: details.subjectName ?? null,
                  subjectScientificName: details.subjectScientificName ?? null,
                  subjectTaxonKey: null
                },
                patch: {
                  subjectLookupStatus: 'resolved',
                  subjectIucnCategory: 'LC',
                  subjectTaxonRank: rank
                }
              })
            ).toBeTrue()
          }
          if (country) {
            expect(
              await database.setMediaPlaceLookup({
                mediaId: media!.id,
                expect: {
                  placeLatitude: details.placeLatitude ?? null,
                  placeLongitude: details.placeLongitude ?? null
                },
                patch: {
                  placeLookupStatus: 'resolved',
                  placeCountryCode: country
                }
              })
            ).toBeTrue()
          }
        }
        const place = (latitude: number, placeName?: string) => ({
          placeLatitude: latitude,
          placeLongitude: -4,
          placePrecision: 'exact' as const,
          ...(placeName ? { placeName } : null)
        })
        const puffin = {
          subjectName: 'Atlantic Puffin',
          subjectScientificName: 'Fratercula arctica',
          subjectCategory: 'bird' as const
        }
        // Oldest first.
        await create(
          'lakes',
          {
            subjectName: 'Lakes',
            subjectCategory: 'landscape',
            takenAt: Date.UTC(2023, 4, 1),
            ...place(64)
          },
          { country: 'IS' }
        )
        await create(
          'puffin-2025',
          { ...puffin, takenAt: Date.UTC(2025, 5, 1), ...place(51.7) },
          { rank: 'SPECIES', country: 'GB' }
        )
        await create(
          'moose',
          {
            subjectName: 'Moose',
            subjectScientificName: 'Alces alces',
            subjectCategory: 'mammal',
            takenAt: Date.UTC(2025, 6, 1),
            ...place(61)
          },
          { rank: 'SPECIES', country: 'NO' }
        )
        await create(
          'puffin-2026',
          {
            ...puffin,
            takenAt: Date.UTC(2026, 5, 14),
            ...place(51.73, 'Skomer Island')
          },
          { rank: 'SPECIES', country: 'GB' }
        )
        await create(
          'fox',
          {
            subjectName: 'Red Fox',
            subjectScientificName: 'Vulpes vulpes',
            subjectCategory: 'mammal',
            takenAt: Date.UTC(2026, 7, 30),
            ...place(51.44, 'Richmond Park')
          },
          { rank: 'SPECIES', country: 'GB' }
        )
        await create(
          'frogs',
          {
            subjectName: 'Brown frogs',
            subjectScientificName: 'Rana',
            subjectCategory: 'amphibian',
            takenAt: Date.UTC(2026, 3, 5),
            ...place(52.3)
          },
          { rank: 'GENUS', country: 'GB' }
        )
      })

      const lifeList = (year: number | null, country: string | null) =>
        getGalleryLifeList({
          database,
          owner: lister,
          audience: OWNER_GALLERY_AUDIENCE,
          filter: { year, country }
        })

      it('lists the years and countries with sightings, landscapes left out', async () => {
        const { filters, entries } = await lifeList(null, null)
        expect(filters).toEqual({
          year: null,
          country: null,
          years: [2026, 2025],
          countries: ['GB', 'NO'],
          newSpecies: 0
        })
        expect(entries.map((entry) => entry.name)).toEqual([
          'Atlantic Puffin',
          'Moose',
          'Brown frogs',
          'Red Fox'
        ])
        // No New tag without a year.
        expect(entries.some((entry) => 'isNew' in entry)).toBeFalse()
      })

      it('narrows to a year and tags species first seen in it', async () => {
        const { entries, counts, filters } = await lifeList(2026, null)
        expect(
          entries.map((entry) => [entry.name, entry.isNew, entry.count])
        ).toEqual([
          ['Brown frogs', false, 1],
          // Seen in 2025 first, so not new in 2026.
          ['Atlantic Puffin', false, 1],
          ['Red Fox', true, 1]
        ])
        // First seen and place follow the pick, not the whole list.
        expect(entries[1].firstSeenAt).toBe(
          new Date(Date.UTC(2026, 5, 14)).toISOString()
        )
        expect(entries[1].firstPlaceName).toBe('Skomer Island')
        expect(entries[1].firstCountryCode).toBe('GB')
        expect(counts).toEqual({ species: 2, groups: 1, unknown: 0 })
        // The menus still list every year and country.
        expect(filters).toMatchObject({
          year: 2026,
          years: [2026, 2025],
          countries: ['GB', 'NO'],
          newSpecies: 1
        })
      })

      it('counts a species new in its first year whatever the country', async () => {
        const { entries, filters } = await lifeList(2025, 'NO')
        expect(entries.map((entry) => [entry.name, entry.isNew])).toEqual([
          ['Moose', true]
        ])
        expect(filters?.newSpecies).toBe(1)

        const inBritain = await lifeList(2025, 'GB')
        expect(
          inBritain.entries.map((entry) => [entry.name, entry.isNew])
        ).toEqual([['Atlantic Puffin', true]])
      })

      it('narrows to a country across every year', async () => {
        const { entries } = await lifeList(null, 'GB')
        expect(entries.map((entry) => [entry.name, entry.count])).toEqual([
          ['Atlantic Puffin', 2],
          ['Brown frogs', 1],
          ['Red Fox', 1]
        ])
      })

      it('returns an empty list for a pick with no sightings', async () => {
        const { entries, total, filters } = await lifeList(2024, null)
        expect(entries).toEqual([])
        expect(total).toBe(0)
        expect(filters?.years).toEqual([2026, 2025])
      })

      it('keeps the plain list without filters or first country', async () => {
        const plain = await getGalleryLifeList({
          database,
          owner: lister,
          audience: OWNER_GALLERY_AUDIENCE
        })
        expect(plain).not.toHaveProperty('filters')
        expect(plain.entries).toHaveLength(4)
        for (const entry of plain.entries) {
          expect(entry).not.toHaveProperty('firstCountryCode')
          expect(entry).not.toHaveProperty('isNew')
          // Which photo was the first sighting stays on the server.
          expect(entry).not.toHaveProperty('firstMediaId')
        }
      })
    })

    describe('getGalleryMediaPage', () => {
      it('pages a subject filter by nextMaxId', async () => {
        const first = await getGalleryMediaPage({
          database,
          owner,
          audience: OWNER_GALLERY_AUDIENCE,
          limit: 1,
          subjectKey: 'sci:alcedo atthis'
        })
        const second = await getGalleryMediaPage({
          database,
          owner,
          audience: OWNER_GALLERY_AUDIENCE,
          limit: 1,
          subjectKey: 'sci:alcedo atthis',
          maxId: first.nextMaxId!
        })

        expect(first.items.map((item) => item.mediaId)).toEqual([
          ids['kingfisher-2']
        ])
        expect(first.nextMaxId).toBe(ids['kingfisher-2'])
        expect(second.items.map((item) => item.mediaId)).toEqual([
          ids['kingfisher-1']
        ])
        expect(second.nextMaxId).toBeNull()
      })

      it('filters by category within the viewer scope', async () => {
        const result = await getGalleryMediaPage({
          database,
          owner,
          audience: PUBLIC_GALLERY_AUDIENCE,
          limit: 30,
          category: 'bird'
        })

        expect(result.items.map((item) => item.mediaId)).toEqual([
          ids['kingfisher-2'],
          ids['kingfisher-1']
        ])
      })

      it('pages the recent grid newest first', async () => {
        const first = await getGalleryMediaPage({
          database,
          owner,
          audience: PUBLIC_GALLERY_AUDIENCE,
          limit: 4
        })
        const second = await getGalleryMediaPage({
          database,
          owner,
          audience: PUBLIC_GALLERY_AUDIENCE,
          limit: 4,
          maxId: first.nextMaxId!
        })

        expect(first.items).toHaveLength(4)
        expect(first.nextMaxId).toBe(first.items[3].mediaId)
        expect(first.items.map((item) => item.mediaId)).toEqual([
          ids['kingfisher-2'],
          ids.mystery,
          ids.unidentified,
          ids.lakes
        ])
        expect(second.items.map((item) => item.mediaId)).toEqual([
          ids.fox,
          ids['kingfisher-1']
        ])
        expect(second.nextMaxId).toBeNull()
      })

      it('withholds a place inside a hidden location from the public only', async () => {
        const [publicPage, ownerPage] = await Promise.all([
          getGalleryMediaPage({
            database,
            owner,
            audience: PUBLIC_GALLERY_AUDIENCE,
            limit: 30
          }),
          getGalleryMediaPage({
            database,
            owner,
            audience: OWNER_GALLERY_AUDIENCE,
            limit: 30
          })
        ])

        expect(
          publicPage.items.find((item) => item.mediaId === ids.fox)?.place
        ).toBeNull()
        expect(
          ownerPage.items.find((item) => item.mediaId === ids.fox)?.place
        ).toEqual({
          name: null,
          precision: 'exact',
          latitude: 40.7,
          longitude: -74,
          countryCode: null
        })
      })

      describe('show', () => {
        const idsOf = (page: { items: { mediaId: string }[] }) =>
          page.items.map((item) => item.mediaId)

        it.each([
          { show: 'all' as const, first: 'hidden-bird', count: 8 },
          { show: 'in_gallery' as const, first: 'kingfisher-2', count: 7 },
          { show: 'hidden' as const, first: 'hidden-bird', count: 1 }
        ])('gives the owner the $show list', async ({ show, first, count }) => {
          const page = await getGalleryMediaPage({
            database,
            owner,
            audience: OWNER_GALLERY_AUDIENCE,
            limit: 30,
            show
          })

          expect(page.items).toHaveLength(count)
          expect(page.items[0].mediaId).toBe(ids[first])
        })

        it('defaults to the gallery', async () => {
          const page = await getGalleryMediaPage({
            database,
            owner,
            audience: OWNER_GALLERY_AUDIENCE,
            limit: 30
          })

          expect(idsOf(page)).not.toContain(ids['hidden-bird'])
        })

        it('tells the owner which tiles are in the gallery, and nobody else', async () => {
          const ownerPage = await getGalleryMediaPage({
            database,
            owner,
            audience: OWNER_GALLERY_AUDIENCE,
            limit: 30,
            show: 'all'
          })
          const publicPage = await getGalleryMediaPage({
            database,
            owner,
            audience: PUBLIC_GALLERY_AUDIENCE,
            limit: 30
          })

          const hidden = ownerPage.items.find(
            (item) => item.mediaId === ids['hidden-bird']
          )
          expect(hidden?.inGallery).toBe(false)
          expect(
            ownerPage.items.find((item) => item.mediaId === ids.fox)?.inGallery
          ).toBe(true)
          for (const item of publicPage.items) {
            expect(item).not.toHaveProperty('inGallery')
          }
        })

        it('applies to a category filter, which reads the index', async () => {
          const all = await getGalleryMediaPage({
            database,
            owner,
            audience: OWNER_GALLERY_AUDIENCE,
            limit: 30,
            category: 'bird',
            show: 'all'
          })
          const hidden = await getGalleryMediaPage({
            database,
            owner,
            audience: OWNER_GALLERY_AUDIENCE,
            limit: 30,
            category: 'bird',
            show: 'hidden'
          })
          const inGallery = await getGalleryMediaPage({
            database,
            owner,
            audience: OWNER_GALLERY_AUDIENCE,
            limit: 30,
            category: 'bird'
          })

          expect(idsOf(all)).toEqual([
            ids['hidden-bird'],
            ids['kingfisher-2'],
            ids.heron,
            ids['kingfisher-1']
          ])
          expect(idsOf(hidden)).toEqual([ids['hidden-bird']])
          expect(idsOf(inGallery)).toEqual([
            ids['kingfisher-2'],
            ids.heron,
            ids['kingfisher-1']
          ])
        })

        it.each([
          { description: 'logged out', audience: PUBLIC_GALLERY_AUDIENCE },
          { description: 'a follower', audience: follower }
        ])('is ignored for $description', async ({ audience }) => {
          const baseline = await getGalleryMediaPage({
            database,
            owner,
            audience,
            limit: 30
          })
          for (const show of ['all', 'hidden', 'in_gallery'] as const) {
            const page = await getGalleryMediaPage({
              database,
              owner,
              audience,
              limit: 30,
              show
            })
            expect(page).toEqual(baseline)
            expect(idsOf(page)).not.toContain(ids['hidden-bird'])
          }
        })
      })

      it('answers a non-owner gear filter with an empty page', async () => {
        expect(
          await getGalleryMediaPage({
            database,
            owner,
            audience: follower,
            limit: 30,
            gearId: 'anything'
          })
        ).toEqual({ items: [], nextMaxId: null })
      })

      it('answers an invalid maxId on a filtered page with an empty page', async () => {
        expect(
          await getGalleryMediaPage({
            database,
            owner,
            audience: OWNER_GALLERY_AUDIENCE,
            limit: 30,
            category: 'bird',
            maxId: 'abc'
          })
        ).toEqual({ items: [], nextMaxId: null })
      })

      describe('albumCount', () => {
        beforeAll(async () => {
          await database.createGalleryAlbumWithinLimit({
            actorId: owner.id,
            title: 'Album 1',
            mediaIds: [ids['kingfisher-1']],
            limit: 100,
            itemLimit: 100
          })
          await database.createGalleryAlbumWithinLimit({
            actorId: owner.id,
            title: 'Album 2',
            mediaIds: [ids['kingfisher-1']],
            limit: 100,
            itemLimit: 100
          })
        })

        it('includes albumCount for owner (2 for photo in two albums, 0 otherwise)', async () => {
          const page = await getGalleryMediaPage({
            database,
            owner,
            audience: OWNER_GALLERY_AUDIENCE,
            limit: 30
          })

          const inTwo = page.items.find(
            (item) => item.mediaId === ids['kingfisher-1']
          )
          expect(inTwo?.albumCount).toBe(2)

          const inNone = page.items.find((item) => item.mediaId === ids.fox)
          expect(inNone?.albumCount).toBe(0)
        })

        it('has no albumCount key on logged-out page', async () => {
          const page = await getGalleryMediaPage({
            database,
            owner,
            audience: PUBLIC_GALLERY_AUDIENCE,
            limit: 30
          })

          expect(page.items.length).toBeGreaterThan(0)
          for (const item of page.items) {
            expect(item).not.toHaveProperty('albumCount')
          }
        })

        it('makes one getGalleryAlbumItemSets call per page', async () => {
          const spy = vi.spyOn(database, 'getGalleryAlbumItemSets')
          try {
            await getGalleryMediaPage({
              database,
              owner,
              audience: OWNER_GALLERY_AUDIENCE,
              limit: 30
            })
            expect(spy).toHaveBeenCalledTimes(1)

            spy.mockClear()
            await getGalleryMediaPage({
              database,
              owner,
              audience: PUBLIC_GALLERY_AUDIENCE,
              limit: 30
            })
            expect(spy).not.toHaveBeenCalled()
          } finally {
            spy.mockRestore()
          }
        })
      })
    })

    describe('getGalleryMapPoints', () => {
      it('serves the public preview exactly as a logged-out viewer sees it', async () => {
        // The route runs the owner's `preview=public` with the public
        // audience; it must equal a logged-out call, not owner rows
        // re-projected.
        const loggedOut = await getGalleryMapPoints({
          database,
          owner,
          audience: PUBLIC_GALLERY_AUDIENCE
        })
        const preview = await getGalleryMapPoints({
          database,
          owner,
          audience: { ...PUBLIC_GALLERY_AUDIENCE }
        })

        expect(preview).toEqual(loggedOut)
        // The fox is in a hidden location and the heron is followers-only.
        expect(loggedOut.points).toEqual([
          expect.objectContaining({
            mediaId: ids['kingfisher-1'],
            latitude: 51.55,
            longitude: 0,
            precision: 'area'
          })
        ])
        expect(loggedOut.points[0]).not.toHaveProperty('publicState')
        expect(loggedOut.truncated).toBeFalse()
      })

      it('gives the owner every stored point marked with its public state', async () => {
        const result = await getGalleryMapPoints({
          database,
          owner,
          audience: OWNER_GALLERY_AUDIENCE
        })

        expect(
          result.points.map((point) => [
            point.mediaId,
            point.latitude,
            point.longitude,
            point.publicState
          ])
        ).toEqual([
          // Followers-only: never on the public map.
          [ids.heron, 20, 20, 'not-public-post'],
          [ids.fox, 40.7, -74, 'in-hidden-location'],
          [ids['kingfisher-1'], 51.5543, -0.0231, 'shown-area']
        ])
      })
    })

    describe('threatened species and countries', () => {
      const other = { id: actors.followRequester.id }
      const otherIds: Record<string, string> = {}

      const createOtherMedia = async (
        name: string,
        details: Parameters<typeof database.createMedia>[0]['details'],
        lookups: {
          subject?: 'LC' | 'VU' | 'pending'
          countryCode?: string
        }
      ) => {
        const statusId = `${other.id}/statuses/threat-${name}`
        await database.createNote({
          id: statusId,
          url: statusId,
          actorId: other.id,
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: [],
          text: name
        })
        const media = await database.createMedia({
          actorId: other.id,
          original: {
            path: `/test/threat-${name}.jpg`,
            bytes: 1000,
            mimeType: 'image/jpeg',
            metaData: { width: 100, height: 100 }
          },
          details: { inGallery: true, ...details }
        })
        otherIds[name] = media!.id
        await database.createAttachment({
          actorId: other.id,
          statusId,
          mediaType: 'image/jpeg',
          url: `https://media.test/threat-${name}.jpg`,
          width: 100,
          height: 100,
          mediaId: media!.id
        })
        if (lookups.subject && lookups.subject !== 'pending') {
          expect(
            await database.setMediaSubjectLookup({
              mediaId: media!.id,
              expect: {
                subjectName: details?.subjectName ?? null,
                subjectScientificName: details?.subjectScientificName ?? null,
                subjectTaxonKey: null
              },
              patch: {
                subjectLookupStatus: 'resolved',
                subjectIucnCategory: lookups.subject
              }
            })
          ).toBeTrue()
        }
        if (lookups.countryCode) {
          expect(
            await database.setMediaPlaceLookup({
              mediaId: media!.id,
              expect: {
                placeLatitude: details?.placeLatitude ?? null,
                placeLongitude: details?.placeLongitude ?? null
              },
              patch: {
                placeLookupStatus: 'resolved',
                placeCountryCode: lookups.countryCode
              }
            })
          ).toBeTrue()
        }
      }

      beforeAll(async () => {
        // Oldest first.
        await createOtherMedia(
          'hornbill',
          {
            subjectName: 'Great Hornbill',
            subjectScientificName: 'Buceros bicornis',
            subjectCategory: 'bird',
            takenAt: Date.UTC(2022, 0, 1),
            placeName: 'Khao Yai',
            placeLatitude: 14.4389,
            placeLongitude: 101.3722,
            placePrecision: 'exact'
          },
          { subject: 'VU', countryCode: 'TH' }
        )
        await createOtherMedia(
          'tiger',
          {
            subjectName: 'Bengal Tiger',
            subjectScientificName: 'Panthera tigris',
            subjectCategory: 'mammal',
            takenAt: Date.UTC(2022, 6, 1),
            placeName: 'Ranthambore',
            placeLatitude: 26.0173,
            placeLongitude: 76.5026,
            placePrecision: 'area'
          },
          // The lookup has not run: unchecked, so withheld.
          { subject: 'pending', countryCode: 'IN' }
        )
        await createOtherMedia(
          'robin-fr',
          {
            subjectName: 'European Robin',
            subjectScientificName: 'Erithacus rubecula',
            subjectCategory: 'bird',
            takenAt: Date.UTC(2023, 0, 1),
            placeName: 'Paris, France',
            placeLatitude: 48.8566,
            placeLongitude: 2.3522,
            placePrecision: 'country'
          },
          { subject: 'LC', countryCode: 'FR' }
        )
        await createOtherMedia(
          'robin-gb',
          {
            subjectName: 'European Robin',
            subjectScientificName: 'Erithacus rubecula',
            subjectCategory: 'bird',
            takenAt: Date.UTC(2024, 0, 1),
            placeName: 'Lea Valley',
            placeLatitude: 51.5543,
            placeLongitude: -0.0231,
            placePrecision: 'area'
          },
          { subject: 'LC', countryCode: 'GB' }
        )
        await createOtherMedia(
          'lake',
          {
            subjectName: 'Lake Geneva',
            subjectCategory: 'landscape',
            takenAt: Date.UTC(2024, 6, 1),
            placeName: 'Geneva',
            placeLatitude: 46.2044,
            placeLongitude: 6.1432,
            placePrecision: 'exact'
          },
          { countryCode: 'CH' }
        )
        await createOtherMedia(
          'hidden-robin',
          {
            subjectName: 'European Robin',
            subjectScientificName: 'Erithacus rubecula',
            subjectCategory: 'bird',
            takenAt: Date.UTC(2024, 8, 1),
            placeName: 'Berlin',
            placeLatitude: 52.52,
            placeLongitude: 13.405,
            placePrecision: 'hidden'
          },
          { subject: 'LC', countryCode: 'DE' }
        )
        // A name with no precision: the geocoded code is the owner's alone.
        await createOtherMedia(
          'home-robin',
          {
            subjectName: 'European Robin',
            subjectScientificName: 'Erithacus rubecula',
            subjectCategory: 'bird',
            takenAt: Date.UTC(2024, 9, 1),
            placeName: 'Home',
            placeLatitude: 40.4168,
            placeLongitude: -3.7038,
            placePrecision: null
          },
          { subject: 'LC', countryCode: 'ES' }
        )
      })

      it('counts only the countries of places the public is shown', async () => {
        const [publicSubjects, ownerSubjects] = await Promise.all([
          getGallerySubjects({
            database,
            owner: other,
            audience: PUBLIC_GALLERY_AUDIENCE
          }),
          getGallerySubjects({
            database,
            owner: other,
            audience: OWNER_GALLERY_AUDIENCE
          })
        ])

        // TH (threatened), IN (unchecked), DE (hidden precision) and ES (no
        // precision, so no code) are withheld, and each was the only photo in
        // its country.
        expect(publicSubjects.countryCount).toBe(3)
        expect(ownerSubjects.countryCount).toBe(7)

        const entries = (result: typeof publicSubjects) =>
          Object.fromEntries(
            result.groups
              .flatMap((group) => group.subjects)
              .map((subject) => [subject.key, subject.countryCodes])
          )
        expect(entries(publicSubjects)).toEqual({
          'sci:buceros bicornis': [],
          'sci:panthera tigris': [],
          'sci:erithacus rubecula': ['FR', 'GB'],
          'name:lake geneva': ['CH']
        })
        expect(entries(ownerSubjects)['sci:erithacus rubecula']).toEqual([
          'DE',
          'ES',
          'FR',
          'GB'
        ])
        expect(entries(ownerSubjects)['sci:buceros bicornis']).toEqual(['TH'])
      })

      it('never sends the IUCN verdict or the hidden places in subjects', async () => {
        const json = JSON.stringify(
          await getGallerySubjects({
            database,
            owner: other,
            audience: PUBLIC_GALLERY_AUDIENCE
          })
        )

        for (const leak of [
          'Khao Yai',
          'Ranthambore',
          'Berlin',
          '14.4389',
          '26.0173',
          '"TH"',
          '"IN"',
          '"DE"',
          '"VU"',
          'resolved',
          'pending'
        ]) {
          expect(json).not.toContain(leak)
        }
      })

      it('names the first place of a life-list entry from the projection', async () => {
        const [publicList, ownerList] = await Promise.all([
          getGalleryLifeList({
            database,
            owner: other,
            audience: PUBLIC_GALLERY_AUDIENCE
          }),
          getGalleryLifeList({
            database,
            owner: other,
            audience: OWNER_GALLERY_AUDIENCE
          })
        ])
        const where = (list: typeof publicList) =>
          Object.fromEntries(
            list.entries.map((entry) => [entry.key, entry.firstPlaceName])
          )

        // The earliest robin is the French one at country precision, named
        // by its country code rather than the stored locality.
        expect(where(publicList)).toEqual({
          'sci:buceros bicornis': null,
          'sci:panthera tigris': null,
          'sci:erithacus rubecula': 'France'
        })
        expect(where(ownerList)).toEqual({
          'sci:buceros bicornis': 'Khao Yai',
          'sci:panthera tigris': 'Ranthambore',
          'sci:erithacus rubecula': 'Paris, France'
        })
      })

      it('keeps threatened and unchecked species off the public map', async () => {
        const [loggedOut, preview, ownerMap] = await Promise.all([
          getGalleryMapPoints({
            database,
            owner: other,
            audience: PUBLIC_GALLERY_AUDIENCE
          }),
          getGalleryMapPoints({
            database,
            owner: other,
            audience: { ...PUBLIC_GALLERY_AUDIENCE }
          }),
          getGalleryMapPoints({
            database,
            owner: other,
            audience: OWNER_GALLERY_AUDIENCE
          })
        ])

        expect(preview).toEqual(loggedOut)
        expect(loggedOut.points.map((point) => point.mediaId)).toEqual([
          otherIds.lake,
          otherIds['robin-gb']
        ])
        expect(loggedOut.points.map((point) => point.countryCode)).toEqual([
          'CH',
          'GB'
        ])
        expect(loggedOut.countryCount).toBe(2)

        expect(
          Object.fromEntries(
            ownerMap.points.map((point) => [point.mediaId, point.publicState])
          )
        ).toEqual({
          [otherIds['hidden-robin']]: 'not-shown',
          [otherIds.lake]: 'shown-exact',
          [otherIds['robin-gb']]: 'shown-area',
          [otherIds['robin-fr']]: 'not-shown',
          [otherIds.tiger]: 'threatened-species',
          [otherIds.hornbill]: 'threatened-species',
          [otherIds['home-robin']]: 'not-shown'
        })
        expect(ownerMap.countryCount).toBe(7)
      })

      it('withholds a threatened item place in the grid, and the owner keeps it', async () => {
        const [publicPage, ownerPage] = await Promise.all([
          getGalleryMediaPage({
            database,
            owner: other,
            audience: PUBLIC_GALLERY_AUDIENCE,
            limit: 30
          }),
          getGalleryMediaPage({
            database,
            owner: other,
            audience: OWNER_GALLERY_AUDIENCE,
            limit: 30
          })
        ])
        const placeOf = (page: typeof publicPage, name: string) =>
          page.items.find((item) => item.mediaId === otherIds[name])?.place

        expect(placeOf(publicPage, 'hornbill')).toBeNull()
        expect(placeOf(publicPage, 'tiger')).toBeNull()
        expect(placeOf(publicPage, 'robin-fr')).toEqual({
          name: 'France',
          precision: 'country',
          countryCode: 'FR'
        })
        expect(placeOf(ownerPage, 'hornbill')).toEqual({
          name: 'Khao Yai',
          precision: 'exact',
          latitude: 14.4389,
          longitude: 101.3722,
          countryCode: 'TH'
        })
      })

      it('shows every place once the owner turns the rule off', async () => {
        await database.updateGallerySettings({
          actorId: other.id,
          hideThreatenedPlaces: false
        })
        try {
          const result = await getGallerySubjects({
            database,
            owner: other,
            audience: PUBLIC_GALLERY_AUDIENCE
          })
          // TH and IN come back; DE stays hidden by its precision.
          expect(result.countryCount).toBe(5)
        } finally {
          await database.updateGallerySettings({
            actorId: other.id,
            hideThreatenedPlaces: true
          })
        }
      })
    })

    // What the owner keeps in Gallery without a post is the owner's alone.
    describe('Gallery additions', () => {
      const adder = { id: actors.primary.id }
      const addedIds: Record<string, string> = {}

      beforeAll(async () => {
        const statusId = `${adder.id}/statuses/queries-adder-public`
        await database.createNote({
          id: statusId,
          url: statusId,
          actorId: adder.id,
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: [],
          text: 'public'
        })
        const create = async (
          name: string,
          details: Partial<MediaDetailsRecord>
        ) => {
          const media = await database.createMedia({
            actorId: adder.id,
            original: {
              path: `medias/queries-adder-${name}.webp`,
              bytes: 1000,
              mimeType: 'image/webp',
              metaData: { width: 640, height: 480 }
            },
            thumbnail: {
              path: `medias/queries-adder-${name}-thumb.webp`,
              bytes: 100,
              mimeType: 'image/webp',
              metaData: { width: 100, height: 75 }
            },
            description: `${name} alt`,
            details: { inGallery: true, ...details }
          })
          addedIds[name] = media!.id
          return media!.id
        }
        const posted = await create('posted', {
          subjectName: 'Posted Otter',
          subjectCategory: 'mammal'
        })
        await create('added', {
          subjectName: 'Added Otter',
          subjectCategory: 'mammal',
          placeLatitude: 13.7,
          placeLongitude: 100.5,
          placePrecision: 'exact'
        })
        await database.createAttachment({
          actorId: adder.id,
          statusId,
          mediaType: 'image/webp',
          url: 'https://media.test/queries-adder-posted.webp',
          width: 640,
          height: 480,
          mediaId: posted
        })
        await database.addMediaToGallery({
          actorId: adder.id,
          mediaIds: [addedIds.added]
        })
      })

      const idsOf = (page: { items: { mediaId: string }[] }) =>
        page.items.map((item) => item.mediaId)

      it('lists an addition for the owner with no status, marked unposted', async () => {
        const page = await getGalleryMediaPage({
          database,
          owner: adder,
          audience: OWNER_GALLERY_AUDIENCE,
          limit: 30,
          show: 'all'
        })

        expect(idsOf(page)).toEqual([addedIds.added, addedIds.posted])
        expect(page.items[0]).toMatchObject({
          statusId: null,
          posted: false,
          inGallery: true,
          attachment: {
            mediaId: addedIds.added,
            name: 'added alt',
            url: expect.stringContaining('/api/v1/files/medias/'),
            thumbnailUrl: expect.stringContaining('-thumb.webp')
          }
        })
        expect(page.items[1]).toMatchObject({
          posted: true,
          statusId: expect.any(String)
        })
      })

      it('lists only the additions under Not posted', async () => {
        const page = await getGalleryMediaPage({
          database,
          owner: adder,
          audience: OWNER_GALLERY_AUDIENCE,
          limit: 30,
          show: 'not_posted'
        })

        expect(idsOf(page)).toEqual([addedIds.added])
      })

      it('keeps the default list to the gallery, additions included', async () => {
        const page = await getGalleryMediaPage({
          database,
          owner: adder,
          audience: OWNER_GALLERY_AUDIENCE,
          limit: 30
        })

        expect(idsOf(page)).toEqual([addedIds.added, addedIds.posted])
      })

      it.each(['all', 'not_posted', 'in_gallery'] as const)(
        'shows the public only the posted photo, whatever show=%s asks',
        async (show) => {
          const page = await getGalleryMediaPage({
            database,
            owner: adder,
            audience: PUBLIC_GALLERY_AUDIENCE,
            limit: 30,
            show
          })

          expect(idsOf(page)).toEqual([addedIds.posted])
          expect(page.items[0]).not.toHaveProperty('posted')
        }
      )

      it('counts an addition in the owner subjects and not in the public ones', async () => {
        const subjectNames = async (audience: GalleryAudience) =>
          (
            await getGallerySubjects({ database, owner: adder, audience })
          ).groups.flatMap((group) =>
            group.subjects.map((subject) => subject.name)
          )

        expect(await subjectNames(OWNER_GALLERY_AUDIENCE)).toEqual(
          expect.arrayContaining(['Added Otter', 'Posted Otter'])
        )
        expect(await subjectNames(PUBLIC_GALLERY_AUDIENCE)).toEqual([
          'Posted Otter'
        ])
      })

      it('puts an addition on the owner map without a status, and not on the public one', async () => {
        const ownerMap = await getGalleryMapPoints({
          database,
          owner: adder,
          audience: OWNER_GALLERY_AUDIENCE
        })
        const publicMap = await getGalleryMapPoints({
          database,
          owner: adder,
          audience: PUBLIC_GALLERY_AUDIENCE
        })

        expect(ownerMap.points).toEqual([
          expect.objectContaining({
            mediaId: addedIds.added,
            statusId: null,
            publicState: 'not-public-post',
            thumbnailUrl: expect.stringContaining('-thumb.webp')
          })
        ])
        expect(publicMap.points).toEqual([])
      })

      it('puts an addition in the owner life list only', async () => {
        const names = async (audience: GalleryAudience) =>
          (
            await getGalleryLifeList({ database, owner: adder, audience })
          ).entries.map((entry) => entry.name)

        expect(await names(OWNER_GALLERY_AUDIENCE)).toEqual(
          expect.arrayContaining(['Added Otter'])
        )
        expect(await names(PUBLIC_GALLERY_AUDIENCE)).not.toContain(
          'Added Otter'
        )
      })
    })

    describe('days and day ids', () => {
      // Photos of the owner's own, on days nothing else uses, so the day
      // stats below see only what this describe seeds.
      const dayStatusId = `${owner.id}/statuses/queries-days-public`
      const activityFileIds: Record<string, string> = {}

      beforeAll(async () => {
        await database.createNote({
          id: dayStatusId,
          url: dayStatusId,
          actorId: owner.id,
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: [],
          text: 'days'
        })

        // Two spellings of one place (one used twice) and another place.
        await createPostedMedia('days-box-hill-a', dayStatusId, {
          takenAt: Date.UTC(2025, 6, 1, 9, 0, 0),
          placeName: 'Box Hill, Surrey'
        })
        await createPostedMedia('days-box-hill-b', dayStatusId, {
          takenAt: Date.UTC(2025, 6, 1, 10, 0, 0),
          placeName: 'Box Hill, Surrey'
        })
        await createPostedMedia('days-box-lower', dayStatusId, {
          takenAt: Date.UTC(2025, 6, 1, 11, 0, 0),
          placeName: 'box hill, surrey'
        })
        await createPostedMedia('days-wimbledon', dayStatusId, {
          takenAt: Date.UTC(2025, 6, 1, 12, 0, 0),
          placeName: 'Wimbledon Common'
        })

        // One photo per activity, equal counts: the earliest start wins.
        const seedActivity = async (
          name: string,
          day: number,
          hour: number,
          activityType: string,
          photos: number
        ) => {
          const statusId = `${owner.id}/statuses/queries-days-${name}`
          await database.createNote({
            id: statusId,
            url: statusId,
            actorId: owner.id,
            to: [ACTIVITY_STREAM_PUBLIC],
            cc: [],
            text: name
          })
          const file = await database.createFitnessFile({
            actorId: owner.id,
            statusId,
            path: `fitness/queries-days-${name}.fit`,
            fileName: `queries-days-${name}.fit`,
            fileType: 'fit',
            mimeType: 'application/vnd.ant.fit',
            bytes: 1024
          })
          await database.updateFitnessFileProcessingStatus(
            file!.id,
            'completed'
          )
          await database.updateFitnessFileActivityData(file!.id, {
            activityType,
            activityStartTime: new Date(Date.UTC(2025, 6, day, hour, 0, 0)),
            totalDistanceMeters: activityType === 'Ride' ? 64200 : null
          })
          activityFileIds[name] = file!.id
          for (let index = 0; index < photos; index += 1) {
            await createPostedMedia(`days-${name}-${index}`, statusId, {
              takenAt: Date.UTC(2025, 6, day, 8, index, 0)
            })
          }
        }
        await seedActivity('ride', 2, 8, 'Ride', 1)
        await seedActivity('run', 2, 10, 'Run', 1)
        await seedActivity('walk', 3, 9, 'Walk', 2)
        await seedActivity('hike', 3, 9, 'Hike', 1)
      })

      it('adds days only for the owner who asks for them', async () => {
        const base = {
          database,
          owner,
          limit: 30
        }
        const ownerPage = await getGalleryMediaPage({
          ...base,
          audience: OWNER_GALLERY_AUDIENCE,
          sort: 'taken_desc'
        })
        expect(ownerPage).not.toHaveProperty('days')

        const withDays = await getGalleryMediaPage({
          ...base,
          audience: OWNER_GALLERY_AUDIENCE,
          sort: 'taken_desc',
          includeDays: true
        })
        expect(withDays.days).toBeDefined()

        for (const audience of [PUBLIC_GALLERY_AUDIENCE, follower]) {
          const page = await getGalleryMediaPage({
            ...base,
            audience,
            includeDays: true
          })
          expect(page).not.toHaveProperty('days')
        }
      })

      it('keys dated and dateless days under a date sort', async () => {
        const page = await getGalleryMediaPage({
          database,
          owner,
          audience: OWNER_GALLERY_AUDIENCE,
          limit: 30,
          sort: 'taken_desc',
          includeDays: true
        })
        const days = page.days!

        expect(
          Object.keys(days)
            .filter((key) => !key.startsWith('uploaded:'))
            .sort()
        ).toEqual([
          '2022-01-01',
          '2023-06-01',
          '2024-01-01',
          '2024-03-01',
          '2024-05-01',
          '2025-07-01',
          '2025-07-02',
          '2025-07-03'
        ])
        // The dateless photos share the day of their upload.
        const uploadedKeys = Object.keys(days).filter((key) =>
          key.startsWith('uploaded:')
        )
        expect(uploadedKeys).toHaveLength(1)
        expect(days[uploadedKeys[0]].count).toBe(2)
        expect(days['2024-03-01']).toEqual({
          count: 1,
          placeName: 'River',
          activity: null
        })
      })

      it('keys every day uploaded under sort=uploaded', async () => {
        const page = await getGalleryMediaPage({
          database,
          owner,
          audience: OWNER_GALLERY_AUDIENCE,
          limit: 30,
          sort: 'uploaded',
          includeDays: true
        })
        const days = page.days!

        expect(Object.keys(days).length).toBeGreaterThan(0)
        for (const key of Object.keys(days)) {
          expect(key.startsWith('uploaded:')).toBe(true)
        }
        const total = Object.values(days).reduce(
          (sum, day) => sum + day.count,
          0
        )
        expect(total).toBe(page.items.length)
      })

      it('sums inAlbum only with albumId', async () => {
        const album = await database.createGalleryAlbumWithinLimit({
          actorId: owner.id,
          title: 'Days album',
          mediaIds: [ids['kingfisher-1']],
          limit: 100,
          itemLimit: 100
        })
        expect(album.status).toBe('created')

        const page = await getGalleryMediaPage({
          database,
          owner,
          audience: OWNER_GALLERY_AUDIENCE,
          limit: 30,
          sort: 'taken_desc',
          includeDays: true,
          albumId: album.status === 'created' ? album.album.id : 'missing'
        })
        expect(page.days!['2024-03-01'].inAlbum).toBe(1)
        expect(page.days!['2022-01-01'].inAlbum).toBe(0)

        const plain = await getGalleryMediaPage({
          database,
          owner,
          audience: OWNER_GALLERY_AUDIENCE,
          limit: 30,
          sort: 'taken_desc',
          includeDays: true
        })
        expect(plain.days!['2024-03-01']).not.toHaveProperty('inAlbum')
      })

      it('picks the busiest place by its most-used spelling', async () => {
        const page = await getGalleryMediaPage({
          database,
          owner,
          audience: OWNER_GALLERY_AUDIENCE,
          limit: 30,
          sort: 'taken_desc',
          includeDays: true
        })

        expect(page.days!['2025-07-01']).toEqual({
          count: 4,
          placeName: 'Box Hill, Surrey',
          activity: null
        })
      })

      it('picks the activity with the most photos, the earliest start breaking ties', async () => {
        const page = await getGalleryMediaPage({
          database,
          owner,
          audience: OWNER_GALLERY_AUDIENCE,
          limit: 30,
          sort: 'taken_desc',
          includeDays: true
        })

        // One photo each: the earlier start wins.
        expect(page.days!['2025-07-02'].activity).toEqual({
          id: activityFileIds.ride,
          activityType: 'Ride',
          distanceMeters: 64200
        })
        // Two photos against one: the count wins.
        expect(page.days!['2025-07-03'].activity).toEqual({
          id: activityFileIds.walk,
          activityType: 'Walk',
          distanceMeters: null
        })
      })

      it('answers the day ids for the owner and an empty list for anyone else', async () => {
        const params = {
          database,
          owner,
          audience: OWNER_GALLERY_AUDIENCE,
          limit: 2000,
          dayKey: '2024-03-01',
          sort: 'taken_desc' as const
        }
        expect(await getGalleryMediaIds(params)).toEqual({
          mediaIds: [ids['kingfisher-1']]
        })

        for (const audience of [PUBLIC_GALLERY_AUDIENCE, follower]) {
          expect(await getGalleryMediaIds({ ...params, audience })).toEqual({
            mediaIds: []
          })
        }
      })
    })
  })
})

// The day stats merge is pure, so its tie-breaking is tested against the row
// lists directly: SQLite and PostgreSQL hand the same grouped rows back in
// different orders, and the merge must not care.
describe('reduceGalleryDayStats tie-breaking', () => {
  const placeRow = (placeName: string, count: number): GalleryDayPlaceRow => ({
    day: '2025-08-01',
    dateless: false,
    placeName,
    count,
    inAlbum: null
  })

  const activityRow = (
    fitnessFileId: string,
    count: number
  ): GalleryDayActivityRow => ({
    day: '2025-08-01',
    dateless: false,
    fitnessFileId,
    activityType: 'Ride',
    totalDistanceMeters: null,
    activityStartTime: Date.UTC(2025, 7, 1, 9, 0, 0),
    count
  })

  it('breaks place ties by the normalised key, and spelling ties by its text, whatever the row order', () => {
    // 'Wimbledon Common' and 'Box Hill, Surrey' tie on total; the Box Hill
    // key is the code-unit-first one, and its two spellings tie on count.
    const first: GalleryDayStatsRows = {
      places: [
        placeRow('Wimbledon Common', 2),
        placeRow('Box Hill, Surrey', 1),
        placeRow('box hill, surrey', 1)
      ],
      activities: []
    }
    const second: GalleryDayStatsRows = {
      places: [...first.places].reverse(),
      activities: []
    }

    const fromFirst = reduceGalleryDayStats(first, 'taken_desc', false)
    const fromSecond = reduceGalleryDayStats(second, 'taken_desc', false)

    expect(fromSecond).toEqual(fromFirst)
    expect(fromFirst['2025-08-01'].placeName).toBe('Box Hill, Surrey')
  })

  it('breaks activity ties on the id, whatever the row order', () => {
    const first: GalleryDayStatsRows = {
      places: [],
      activities: [activityRow('b-file', 1), activityRow('a-file', 1)]
    }
    const second: GalleryDayStatsRows = {
      places: [],
      activities: [activityRow('a-file', 1), activityRow('b-file', 1)]
    }

    const fromFirst = reduceGalleryDayStats(first, 'taken_desc', false)
    const fromSecond = reduceGalleryDayStats(second, 'taken_desc', false)

    expect(fromSecond).toEqual(fromFirst)
    expect(fromFirst['2025-08-01'].activity).toEqual({
      id: 'a-file',
      activityType: 'Ride',
      distanceMeters: null
    })
  })
})

describe('gallery queries at the row ceiling and caps', () => {
  const indexRows = (count: number): GalleryIndexRow[] =>
    Array.from({ length: count }, (_, index) => ({
      id: String(count - index),
      subjectName: index % 2 === 0 ? 'Robin' : null,
      subjectScientificName: null,
      subjectCategory: index % 2 === 0 ? 'bird' : null,
      subjectTaxonKey: null,
      subjectTaxonRank: null,
      subjectTaxonPath: null,
      subjectIucnCategory: null,
      subjectLookupStatus: null,
      placeName: null,
      placePrecision: null,
      placeLatitude: null,
      placeLongitude: null,
      placeCountryCode: null,
      placeNameSource: null,
      takenAt: null,
      createdAt: 1_700_000_000_000
    }))

  const fakeDatabase = (rows: GalleryIndexRow[]) => ({
    getGallerySettings: vi.fn(async () => ({ ...DEFAULT_GALLERY_SETTINGS })),
    getGalleryGearNamesByIds: vi.fn(async () => ({})),
    getGalleryMedia: vi.fn(async () => []),
    getGalleryMediaByIds: vi.fn(async () => []),
    getGalleryAlbumItemSets: vi.fn(async () => []),
    getGalleryMediaIndex: vi.fn(
      async ({ limit, maxId }: { limit: number; maxId?: string }) =>
        rows
          .filter(
            (row) => maxId === undefined || Number(row.id) < Number(maxId)
          )
          .slice(0, limit)
    ),
    getGalleryMapRows: vi.fn(async () => []),
    countGalleryMedia: vi.fn(async (): Promise<GalleryMediaCount> => ({
      total: 0,
      inAlbum: null
    })),
    getGalleryDayStats: vi.fn(async () => ({ places: [], activities: [] })),
    getGalleryMediaIds: vi.fn(async () => [])
  })

  describe('a filtered life list', () => {
    // Newest first, as the index returns them; ids descend.
    const rows = (...partial: Partial<GalleryIndexRow>[]): GalleryIndexRow[] =>
      partial.map((row, index) => ({
        ...indexRows(1)[0],
        subjectTaxonRank: 'SPECIES',
        subjectLookupStatus: 'resolved',
        ...row,
        id: String(partial.length - index)
      }))
    const lifeList = (
      database: ReturnType<typeof fakeDatabase>,
      year: number | null,
      country: string | null = null
    ) =>
      getGalleryLifeList({
        database,
        owner: { id: 'owner' },
        audience: OWNER_GALLERY_AUDIENCE,
        filter: { year, country }
      })

    it('takes a row’s group from every photo, so a pick stays inside the whole list', async () => {
      const database = fakeDatabase(
        rows(
          {
            subjectName: 'Mount Rainier',
            subjectCategory: null,
            takenAt: Date.UTC(2026, 0, 1)
          },
          {
            subjectName: 'Mount Rainier',
            subjectCategory: 'landscape',
            takenAt: Date.UTC(2024, 0, 1)
          },
          {
            subjectName: 'Robin',
            subjectCategory: 'bird',
            takenAt: Date.UTC(2026, 1, 1)
          },
          {
            subjectName: 'Robin',
            subjectCategory: 'landscape',
            takenAt: Date.UTC(2023, 0, 1)
          }
        )
      )
      const in2026 = await lifeList(database, 2026)
      expect(in2026.entries.map((entry) => entry.name)).toEqual(['Robin'])
      // The Robin's 2023 photo was filed as a landscape, but the Robin is a
      // bird: 2023 is a year with a sighting and picking it shows the bird.
      expect(in2026.filters?.years).toEqual([2026, 2023])
      const in2023 = await lifeList(database, 2023)
      expect(
        in2023.entries.map((entry) => [entry.name, entry.category])
      ).toEqual([['Robin', 'bird']])
      expect(in2023.byCategory).toEqual({ bird: 1 })
    })

    it('drops a subject filed newest as a landscape from every pick', async () => {
      const database = fakeDatabase(
        rows(
          {
            subjectName: 'Glacier',
            subjectCategory: 'landscape',
            takenAt: Date.UTC(2026, 0, 1)
          },
          {
            subjectName: 'Glacier',
            subjectCategory: 'bird',
            takenAt: Date.UTC(2025, 0, 1)
          }
        )
      )
      const in2025 = await lifeList(database, 2025)
      expect(in2025.entries).toEqual([])
      expect(in2025.filters?.years).toEqual([])
    })

    it('names the country of the photo the place name came from', async () => {
      const database = fakeDatabase(
        rows(
          {
            subjectName: 'Puffin',
            placeCountryCode: 'NO',
            takenAt: Date.UTC(2026, 6, 1)
          },
          {
            subjectName: 'Puffin',
            placeName: 'Lundy',
            takenAt: Date.UTC(2026, 5, 1)
          },
          {
            subjectName: 'Moose',
            placeCountryCode: 'SE',
            takenAt: Date.UTC(2026, 4, 1)
          }
        )
      )
      const { entries } = await lifeList(database, null)
      expect(
        entries.map((entry) => [
          entry.name,
          entry.firstPlaceName,
          entry.firstCountryCode
        ])
      ).toEqual([
        ['Moose', null, 'SE'],
        // Not Norway: the Lundy photo has no country.
        ['Puffin', 'Lundy', null]
      ])
    })

    it('names the earliest country when no photo has a place name', async () => {
      const database = fakeDatabase(
        rows(
          {
            subjectName: 'Moose',
            placeCountryCode: 'NO',
            takenAt: Date.UTC(2026, 4, 1)
          },
          {
            subjectName: 'Moose',
            placeCountryCode: 'SE',
            takenAt: Date.UTC(2025, 4, 1)
          },
          {
            subjectName: 'Moose',
            placeCountryCode: 'FI',
            takenAt: Date.UTC(2026, 1, 1)
          }
        )
      )
      const all = await lifeList(database, null)
      expect(all.entries[0].firstCountryCode).toBe('SE')
      // In 2026 the earliest is the February photo in Finland.
      const in2026 = await lifeList(database, 2026)
      expect(in2026.entries[0].firstCountryCode).toBe('FI')
    })

    it('leaves New tags out past the row ceiling', async () => {
      const make = (count: number) =>
        fakeDatabase(
          indexRows(count).map((row) => ({
            ...row,
            subjectTaxonRank: row.subjectName ? 'SPECIES' : null,
            subjectLookupStatus: row.subjectName ? 'resolved' : null
          }))
        )
      const year = new Date(1_700_000_000_000).getUTCFullYear()
      const complete = await lifeList(make(GALLERY_AGGREGATE_ROW_CEILING), year)
      expect(complete.entries[0].isNew).toBeTrue()
      expect(complete.filters?.newSpecies).toBe(1)

      const truncated = await lifeList(
        make(GALLERY_AGGREGATE_ROW_CEILING + 10),
        year
      )
      expect(truncated.truncated).toBeTrue()
      expect(truncated.entries[0].isNew).toBeFalse()
      expect(truncated.filters?.newSpecies).toBe(0)
    })
  })

  describe('getGalleryLifers', () => {
    // Newest first, as the index returns them; ids descend.
    const rows = (...partial: Partial<GalleryIndexRow>[]): GalleryIndexRow[] =>
      partial.map((row, index) => ({
        ...indexRows(1)[0],
        subjectTaxonRank: 'SPECIES',
        subjectLookupStatus: 'resolved',
        ...row,
        id: String(partial.length - index)
      }))
    const owner = { id: 'owner', username: 'rider', domain: 'llun.test' }
    // The index rows, also answered by id as the asked photos are read.
    const liferDatabase = (indexRows: GalleryIndexRow[]) => {
      const database = fakeDatabase(indexRows)
      database.getGalleryMediaByIds.mockImplementation((async ({
        mediaIds
      }: {
        mediaIds: string[]
      }) =>
        indexRows
          .filter((row) => mediaIds.includes(row.id))
          .map((row) => ({
            media: {
              id: row.id,
              details: {
                subjectName: row.subjectName,
                subjectScientificName: row.subjectScientificName
              }
            },
            attachment: null,
            statusId: null,
            statusPublicId: null
          }))) as never)
      return database
    }
    const lifers = (
      database: ReturnType<typeof fakeDatabase>,
      mediaIds: string[]
    ) =>
      getGalleryLifers({
        database,
        owner,
        audience: OWNER_GALLERY_AUDIENCE,
        mediaIds
      })

    it('tags the photo of each species’ first sighting, numbered as the list', async () => {
      const database = liferDatabase(
        rows(
          // ids 4..1, newest first.
          {
            subjectName: 'Puffin',
            subjectScientificName: 'Fratercula arctica',
            takenAt: Date.UTC(2026, 5, 1)
          },
          {
            subjectName: 'Robin',
            subjectScientificName: 'Erithacus rubecula',
            takenAt: Date.UTC(2026, 3, 1)
          },
          {
            subjectName: 'Puffin',
            subjectScientificName: 'Fratercula arctica',
            takenAt: Date.UTC(2026, 1, 1)
          },
          {
            subjectName: 'Gull',
            subjectScientificName: 'Larus',
            subjectTaxonRank: 'GENUS',
            takenAt: Date.UTC(2026, 0, 1)
          }
        )
      )
      expect(await lifers(database, ['1', '2', '3', '4'])).toEqual([
        {
          mediaId: '2',
          number: 1,
          key: 'sci:fratercula arctica',
          name: 'Puffin',
          scientificName: 'Fratercula arctica',
          path: '/@rider@llun.test/species/fratercula-arctica'
        },
        {
          mediaId: '3',
          number: 2,
          key: 'sci:erithacus rubecula',
          name: 'Robin',
          scientificName: 'Erithacus rubecula',
          path: '/@rider@llun.test/species/erithacus-rubecula'
        }
      ])
      // A later photo of a species, and a genus, are not Lifers.
      expect(await lifers(database, ['4', '1'])).toEqual([])
      expect(await lifers(database, [])).toEqual([])
    })

    it('gives two photos of the same moment’s first sighting to the older one', async () => {
      const at = Date.UTC(2026, 1, 1)
      const database = liferDatabase(
        rows(
          {
            subjectName: 'Puffin',
            subjectScientificName: 'Fratercula arctica',
            takenAt: at
          },
          {
            subjectName: 'Puffin',
            subjectScientificName: 'Fratercula arctica',
            takenAt: at
          }
        )
      )
      expect(
        (await lifers(database, ['1', '2'])).map((lifer) => lifer.mediaId)
      ).toEqual(['1'])
    })

    it('links only the first of two rows that share an address', async () => {
      const database = liferDatabase(
        rows(
          {
            subjectName: null,
            subjectScientificName: 'Capsella Bursa pastoris',
            takenAt: Date.UTC(2026, 2, 1)
          },
          {
            subjectName: null,
            subjectScientificName: 'Capsella bursa-pastoris',
            takenAt: Date.UTC(2026, 1, 1)
          }
        )
      )
      expect(
        (await lifers(database, ['1', '2'])).map(({ mediaId, path }) => ({
          mediaId,
          path
        }))
      ).toEqual([
        {
          mediaId: '1',
          path: '/@rider@llun.test/species/capsella-bursa-pastoris'
        },
        { mediaId: '2', path: null }
      ])
    })

    it('tags nothing past the row ceiling, where the numbers are unknown', async () => {
      const database = liferDatabase(
        indexRows(GALLERY_AGGREGATE_ROW_CEILING + 10).map((row) => ({
          ...row,
          subjectScientificName: row.subjectName ? 'Erithacus rubecula' : null,
          subjectTaxonRank: 'SPECIES',
          subjectLookupStatus: 'resolved'
        }))
      )
      expect(await lifers(database, ['1', '2', '3'])).toEqual([])
      expect(database.getGalleryMediaIndex).toHaveBeenCalled()
    })

    it('does not scan the gallery when no asked photo names a subject', async () => {
      const database = liferDatabase(
        rows(
          { subjectName: null, subjectScientificName: null },
          {
            subjectName: 'Puffin',
            subjectScientificName: 'Fratercula arctica',
            takenAt: Date.UTC(2026, 1, 1)
          }
        )
      )
      // Photo 2 names nothing; photo 3 is not the owner's or not visible.
      expect(await lifers(database, ['2', '3'])).toEqual([])
      expect(database.getGalleryMediaIndex).not.toHaveBeenCalled()
      expect(database.getGalleryMediaByIds).toHaveBeenCalledWith({
        actorId: 'owner',
        audience: OWNER_GALLERY_AUDIENCE,
        mediaIds: ['2', '3']
      })
      expect(await lifers(database, ['1', '2'])).toEqual([
        expect.objectContaining({ mediaId: '1', number: 1 })
      ])
      expect(database.getGalleryMediaIndex).toHaveBeenCalled()
    })
  })

  it.each([
    {
      description: 'at the cap',
      count: GALLERY_AGGREGATE_ROW_CEILING,
      truncated: false
    },
    {
      description: 'past the cap',
      count: GALLERY_AGGREGATE_ROW_CEILING + 10,
      truncated: true
    }
  ])(
    'reports truncated $truncated $description',
    async ({ count, truncated }) => {
      const database = fakeDatabase(indexRows(count))

      const lifeList = await getGalleryLifeList({
        database,
        owner: { id: 'owner' },
        audience: OWNER_GALLERY_AUDIENCE
      })
      const subjects = await getGallerySubjects({
        database,
        owner: { id: 'owner' },
        audience: OWNER_GALLERY_AUDIENCE
      })

      expect(lifeList.truncated).toBe(truncated)
      expect(subjects.truncated).toBe(truncated)
      expect(subjects.unidentifiedCount).toBe(GALLERY_AGGREGATE_ROW_CEILING / 2)
      expect(lifeList.entries[0].count).toBe(GALLERY_AGGREGATE_ROW_CEILING / 2)
    }
  )

  describe('a gallery larger than one index batch', () => {
    // Past the old 5,000-row single read, ending on a short batch.
    const total = GALLERY_INDEX_BATCH * 6 + GALLERY_INDEX_BATCH / 2
    const blank: Omit<GalleryIndexRow, 'id'> = {
      subjectName: null,
      subjectScientificName: null,
      subjectCategory: null,
      subjectTaxonKey: null,
      subjectTaxonRank: null,
      subjectTaxonPath: null,
      subjectIucnCategory: null,
      subjectLookupStatus: null,
      placeName: null,
      placePrecision: null,
      placeLatitude: null,
      placeLongitude: null,
      placeCountryCode: null,
      placeNameSource: null,
      takenAt: null,
      createdAt: 1_700_000_000_000
    }
    // Newest (highest id) first; every row not listed is unidentified.
    const galleryRows = (overrides: Record<number, Partial<GalleryIndexRow>>) =>
      Array.from({ length: total }, (_, index): GalleryIndexRow => {
        const id = total - index
        return { ...blank, ...overrides[id], id: String(id) }
      })
    const newest = total
    const middle = GALLERY_INDEX_BATCH * 3 + 200
    const rows = galleryRows({
      [newest]: {
        subjectName: 'Robin',
        placeName: 'Park',
        placeCountryCode: 'GB',
        takenAt: Date.UTC(2025, 0, 1)
      },
      [middle]: {
        subjectName: 'robin',
        subjectCategory: 'bird',
        placeName: 'Lyon',
        placeCountryCode: 'FR',
        takenAt: Date.UTC(2020, 0, 1)
      },
      100: {
        subjectName: ' ROBIN ',
        subjectCategory: 'mammal',
        subjectTaxonKey: 'taxon-robin',
        placeName: 'Paris',
        placeCountryCode: 'FR',
        takenAt: Date.UTC(2010, 0, 1)
      },
      50: {
        subjectName: 'Old Owl',
        subjectCategory: 'bird',
        placeCountryCode: 'JP',
        takenAt: Date.UTC(2005, 0, 1)
      },
      10: { placeCountryCode: 'US' }
    })
    const expectedMaxIds = Array.from({ length: 7 }, (_, read) =>
      read === 0 ? undefined : String(total - read * GALLERY_INDEX_BATCH + 1)
    )

    it('folds subjects from every batch into the life list', async () => {
      const database = fakeDatabase(rows)

      const lifeList = await getGalleryLifeList({
        database,
        owner: { id: 'owner' },
        audience: OWNER_GALLERY_AUDIENCE
      })

      expect(lifeList.truncated).toBe(false)
      expect(lifeList.entries).toEqual([
        {
          key: 'name:old owl',
          name: 'Old Owl',
          scientificName: null,
          category: 'bird',
          taxonKey: null,
          taxonRank: null,
          identificationLevel: 'unknown',
          taxonPath: null,
          countryCodes: ['JP'],
          count: 1,
          firstSeenAt: new Date(Date.UTC(2005, 0, 1)).toISOString(),
          lastSeenAt: new Date(Date.UTC(2005, 0, 1)).toISOString(),
          coverMediaId: '50',
          firstPlaceName: null
        },
        {
          key: 'name:robin',
          // The newest spelling wins; older rows fill the gaps.
          name: 'Robin',
          scientificName: null,
          category: 'bird',
          taxonKey: 'taxon-robin',
          taxonRank: null,
          identificationLevel: 'unknown',
          taxonPath: null,
          countryCodes: ['FR', 'GB'],
          count: 3,
          firstSeenAt: new Date(Date.UTC(2010, 0, 1)).toISOString(),
          lastSeenAt: new Date(Date.UTC(2025, 0, 1)).toISOString(),
          coverMediaId: String(newest),
          firstPlaceName: 'Paris'
        }
      ])
    })

    it('lets the older photo name the first place when two share a time', async () => {
      const takenAt = Date.UTC(2015, 5, 1)
      const database = fakeDatabase(
        galleryRows({
          [newest]: { subjectName: 'Heron', placeName: 'Newer', takenAt },
          100: { subjectName: 'Heron', placeName: 'Older', takenAt }
        })
      )

      const lifeList = await getGalleryLifeList({
        database,
        owner: { id: 'owner' },
        audience: OWNER_GALLERY_AUDIENCE
      })

      expect(lifeList.entries).toMatchObject([
        { key: 'name:heron', count: 2, firstPlaceName: 'Older' }
      ])
    })

    it('reads each batch below the last id of the one before and stops on a short batch', async () => {
      const database = fakeDatabase(rows)

      await getGalleryLifeList({
        database,
        owner: { id: 'owner' },
        audience: OWNER_GALLERY_AUDIENCE
      })

      const calls = database.getGalleryMediaIndex.mock.calls.map(
        ([params]) => params
      )
      expect(calls.map((params) => params.maxId)).toEqual(expectedMaxIds)
      expect(calls.map((params) => params.limit)).toEqual(
        expectedMaxIds.map(() => GALLERY_INDEX_BATCH)
      )
    })

    it('counts unidentified photos and countries across batches for Subjects', async () => {
      const database = fakeDatabase(rows)

      const subjects = await getGallerySubjects({
        database,
        owner: { id: 'owner' },
        audience: OWNER_GALLERY_AUDIENCE
      })

      expect(subjects.truncated).toBe(false)
      expect(subjects.unidentifiedCount).toBe(total - 4)
      // GB, FR and JP from subjects, US from an unidentified photo.
      expect(subjects.countryCount).toBe(4)
      expect(
        database.getGalleryMediaIndex.mock.calls.map(([params]) => params.maxId)
      ).toEqual(expectedMaxIds)
      // Each subject's cover is its newest photo, the old one included.
      expect(database.getGalleryMediaByIds).toHaveBeenCalledWith(
        expect.objectContaining({ mediaIds: [String(newest), '50'] })
      )
    })

    it('gives a visitor public places, so a hidden location in a later batch adds nothing', async () => {
      const hidden = { latitude: 35.68, longitude: 139.76 }
      const database = {
        ...fakeDatabase(
          galleryRows({
            [newest]: {
              subjectName: 'Heron',
              placeName: 'Secret Pond',
              placePrecision: 'exact',
              placeLatitude: hidden.latitude,
              placeLongitude: hidden.longitude,
              placeCountryCode: 'JP',
              takenAt: Date.UTC(2025, 0, 1)
            },
            100: {
              subjectName: 'Heron',
              placeName: 'Hidden Marsh',
              placePrecision: 'exact',
              placeLatitude: hidden.latitude,
              placeLongitude: hidden.longitude,
              placeCountryCode: 'JP',
              takenAt: Date.UTC(2010, 0, 1)
            },
            50: {
              subjectName: 'Heron',
              placeName: 'Harbour',
              placePrecision: 'area',
              placeLatitude: -41.29,
              placeLongitude: 174.78,
              placeCountryCode: 'NZ',
              takenAt: Date.UTC(2015, 0, 1)
            }
          })
        ),
        getGallerySettings: vi.fn(async () => ({
          ...DEFAULT_GALLERY_SETTINGS,
          hiddenLocations: [{ ...hidden, hideRadiusMeters: 1000 as const }]
        }))
      }

      const lifeList = await getGalleryLifeList({
        database,
        owner: { id: 'owner' },
        audience: PUBLIC_GALLERY_AUDIENCE
      })
      const subjects = await getGallerySubjects({
        database,
        owner: { id: 'owner' },
        audience: PUBLIC_GALLERY_AUDIENCE
      })

      expect(lifeList.entries).toHaveLength(1)
      expect(lifeList.entries[0]).toMatchObject({
        count: 3,
        countryCodes: ['NZ'],
        firstSeenAt: new Date(Date.UTC(2010, 0, 1)).toISOString(),
        // The oldest photo sits in the hidden location, so the oldest place a
        // visitor is shown wins.
        firstPlaceName: 'Harbour'
      })
      expect(subjects.countryCount).toBe(1)
    })
  })

  const mapRows = (count: number): GalleryMapRow[] =>
    Array.from({ length: count }, (_, index) => ({
      id: String(count - index),
      latitude: 13.7,
      longitude: 100.5,
      placePrecision: 'exact',
      placeName: null,
      placeCountryCode: null,
      placeNameSource: null,
      subjectName: null,
      subjectScientificName: null,
      subjectCategory: null,
      subjectTaxonKey: null,
      subjectIucnCategory: null,
      subjectLookupStatus: null,
      takenAt: null,
      thumbnailUrl: null,
      file: { path: 'a.jpg', thumbnailPath: null, mimeType: 'image/jpeg' },
      statusId: `status-${index}`,
      statusPublicId: null
    }))

  it.each([
    {
      description: 'at the cap',
      count: GALLERY_MAP_POINT_CAP,
      truncated: false
    },
    {
      description: 'past the cap',
      count: GALLERY_MAP_POINT_CAP + 10,
      truncated: true
    }
  ])(
    'caps the map points and reports truncated $truncated $description',
    async ({ count, truncated }) => {
      const database = {
        ...fakeDatabase([]),
        getGalleryMapRows: vi.fn(async ({ limit }: { limit: number }) =>
          mapRows(count).slice(0, limit)
        )
      }

      const result = await getGalleryMapPoints({
        database,
        owner: { id: 'owner' },
        audience: OWNER_GALLERY_AUDIENCE
      })

      expect(database.getGalleryMapRows).toHaveBeenCalledWith(
        expect.objectContaining({ limit: GALLERY_MAP_POINT_CAP + 1 })
      )
      expect(result.points).toHaveLength(GALLERY_MAP_POINT_CAP)
      expect(result.truncated).toBe(truncated)
    }
  )

  it('fills a full page for a subject from deep in the library', async () => {
    const database = fakeDatabase([])
    const mockRows = [
      { media: { id: '100' } },
      { media: { id: '50' } },
      { media: { id: '10' } }
    ]
    database.getGalleryMedia.mockImplementation((async ({
      limit
    }: {
      limit: number
    }) => mockRows.slice(0, limit)) as never)

    const page = await getGalleryMediaPage({
      database,
      owner: { id: 'owner' },
      audience: OWNER_GALLERY_AUDIENCE,
      limit: 2,
      subjectKey: 'sci:alcedo atthis'
    })

    expect(database.getGalleryMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'owner',
        audience: OWNER_GALLERY_AUDIENCE,
        sort: 'uploaded',
        filters: expect.objectContaining({
          subjectKey: 'sci:alcedo atthis'
        })
      })
    )
    expect(page.items.map((item) => item.mediaId)).toEqual(['100', '50'])
    expect(page.nextMaxId).toBe('50')
  })

  it.each(['taken_desc', 'taken_asc'] as const)(
    'round-trips nextCursor with sort: %s',
    async (sort) => {
      const database = fakeDatabase([])
      const rows = (sort === 'taken_desc'
        ? [
            { media: { id: '10' }, sortAt: 2000 },
            { media: { id: '9' }, sortAt: 1900 },
            { media: { id: '8' }, sortAt: 1800 }
          ]
        : [
            { media: { id: '8' }, sortAt: 1800 },
            { media: { id: '9' }, sortAt: 1900 },
            { media: { id: '10' }, sortAt: 2000 }
          ]) as unknown as GalleryMediaRow[]
      database.getGalleryMedia.mockImplementation((async ({
        cursor,
        limit
      }: {
        cursor?: GalleryMediaCursor
        limit: number
      }) => {
        let filtered = rows
        if (cursor) {
          filtered = rows.filter((r) =>
            sort === 'taken_desc'
              ? (r.sortAt ?? 0) < cursor.key ||
                ((r.sortAt ?? 0) === cursor.key &&
                  Number(r.media.id) < cursor.mediaId)
              : (r.sortAt ?? 0) > cursor.key ||
                ((r.sortAt ?? 0) === cursor.key &&
                  Number(r.media.id) > cursor.mediaId)
          )
        }
        return filtered.slice(0, limit)
      }) as never)

      const page1 = await getGalleryMediaPage({
        database,
        owner: { id: 'owner' },
        audience: OWNER_GALLERY_AUDIENCE,
        limit: 2,
        sort
      })

      const expectedPage1Ids = sort === 'taken_desc' ? ['10', '9'] : ['8', '9']
      expect(page1.items.map((i) => i.mediaId)).toEqual(expectedPage1Ids)
      expect(page1.nextMaxId).toBeNull()
      expect(page1.nextCursor).toBe('1900:9')

      const page2 = await getGalleryMediaPage({
        database,
        owner: { id: 'owner' },
        audience: OWNER_GALLERY_AUDIENCE,
        limit: 2,
        sort,
        cursor: page1.nextCursor!
      })

      expect(database.getGalleryMedia).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          sort,
          cursor: { key: 1900, mediaId: 9 }
        })
      )
      const expectedPage2Ids = sort === 'taken_desc' ? ['8'] : ['10']
      expect(page2.items.map((i) => i.mediaId)).toEqual(expectedPage2Ids)
      expect(page2.nextMaxId).toBeNull()
      expect(page2.nextCursor).toBeNull()
    }
  )

  it('includes total and inAlbumTotal only on the first owner page with includeTotal', async () => {
    const database = fakeDatabase([])
    database.countGalleryMedia.mockResolvedValueOnce({
      total: 42,
      inAlbum: 5
    })

    const pageWithTotal = await getGalleryMediaPage({
      database,
      owner: { id: 'owner' },
      audience: OWNER_GALLERY_AUDIENCE,
      limit: 2,
      includeTotal: true,
      albumId: 'album-1'
    })

    expect(database.countGalleryMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'owner',
        audience: OWNER_GALLERY_AUDIENCE,
        albumId: 'album-1'
      })
    )
    expect(pageWithTotal.total).toBe(42)
    expect(pageWithTotal.inAlbumTotal).toBe(5)

    database.countGalleryMedia.mockClear()
    const pageWithoutTotal = await getGalleryMediaPage({
      database,
      owner: { id: 'owner' },
      audience: OWNER_GALLERY_AUDIENCE,
      limit: 2,
      albumId: 'album-1'
    })

    expect(database.countGalleryMedia).not.toHaveBeenCalled()
    expect(pageWithoutTotal).not.toHaveProperty('total')
    expect(pageWithoutTotal).not.toHaveProperty('inAlbumTotal')
  })

  it('passes the day key into the count so the totals cover the day the list is bound to', async () => {
    const database = fakeDatabase([])
    database.countGalleryMedia.mockResolvedValueOnce({ total: 2, inAlbum: 1 })

    const page = await getGalleryMediaPage({
      database,
      owner: { id: 'owner' },
      audience: OWNER_GALLERY_AUDIENCE,
      limit: 2,
      sort: 'taken_desc',
      dayKey: '2025-10-04',
      albumId: 'album-1',
      includeTotal: true
    })

    expect(database.countGalleryMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'owner',
        albumId: 'album-1',
        sort: 'taken_desc',
        dayKey: '2025-10-04'
      })
    )
    expect(page.total).toBe(2)
    expect(page.inAlbumTotal).toBe(1)
  })

  it('never gives non-owner total, inAlbumTotal, nextCursor, or owner filters', async () => {
    const database = fakeDatabase([])
    const mockRows = [
      { media: { id: '1' }, sortAt: 1000 }
    ] as unknown as GalleryMediaRow[]
    database.getGalleryMedia.mockResolvedValue(mockRows as never)

    const withOwnerParams = await getGalleryMediaPage({
      database,
      owner: { id: 'owner' },
      audience: PUBLIC_GALLERY_AUDIENCE,
      limit: 2,
      sort: 'taken_desc',
      cursor: '1000:1',
      place: 'Paris',
      takenFrom: '2024-01-01',
      takenTo: '2024-12-31',
      activityId: 'activity-1',
      albumId: 'album-1',
      includeTotal: true
    })

    expect(database.countGalleryMedia).not.toHaveBeenCalled()
    expect(database.getGalleryMedia).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sort: 'uploaded',
        cursor: undefined,
        filters: {}
      })
    )
    expect(withOwnerParams).not.toHaveProperty('total')
    expect(withOwnerParams).not.toHaveProperty('inAlbumTotal')
    expect(withOwnerParams).not.toHaveProperty('nextCursor')

    database.getGalleryMedia.mockClear()
    const withoutOwnerParams = await getGalleryMediaPage({
      database,
      owner: { id: 'owner' },
      audience: PUBLIC_GALLERY_AUDIENCE,
      limit: 2
    })

    expect(withOwnerParams).toEqual(withoutOwnerParams)
  })

  it('maps owner filters place and activityId including GALLERY_FILTER_NONE', async () => {
    const database = fakeDatabase([])

    await getGalleryMediaPage({
      database,
      owner: { id: 'owner' },
      audience: OWNER_GALLERY_AUDIENCE,
      limit: 2,
      place: GALLERY_FILTER_NONE,
      activityId: GALLERY_FILTER_NONE,
      takenFrom: '2024-01-01',
      takenTo: '2024-12-31'
    })

    expect(database.getGalleryMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        filters: {
          placeKey: '',
          activityId: null,
          takenFrom: '2024-01-01',
          takenTo: '2024-12-31'
        }
      })
    )

    await getGalleryMediaPage({
      database,
      owner: { id: 'owner' },
      audience: OWNER_GALLERY_AUDIENCE,
      limit: 2,
      place: 'Central Park',
      activityId: 'activity-99'
    })

    expect(database.getGalleryMedia).toHaveBeenLastCalledWith(
      expect.objectContaining({
        filters: {
          placeKey: 'central park',
          activityId: 'activity-99'
        }
      })
    )
  })

  it('keeps reading the recent grid when a row is dropped after the SQL limit', async () => {
    const database = fakeDatabase([])
    const all = ['9', '8', '7', '6', '5', '4']
    database.getGalleryMedia.mockImplementation((async ({
      maxId,
      limit
    }: {
      maxId?: string
      limit: number
    }) =>
      all
        .filter((id) => maxId === undefined || Number(id) < Number(maxId))
        .slice(0, limit)
        // The read drops id 8 after the limit was applied.
        .filter((id) => id !== '8')
        .map((id) => ({ media: { id } }))) as never)

    const page = await getGalleryMediaPage({
      database,
      owner: { id: 'owner' },
      audience: OWNER_GALLERY_AUDIENCE,
      limit: 2
    })

    expect(page.items.map((item) => item.mediaId)).toEqual(['9', '7'])
    expect(page.nextMaxId).toBe('7')
  })
})
