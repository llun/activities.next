import type {
  GalleryMapRow,
  GalleryMediaRow
} from '@/lib/database/domains/gallery/types'
import {
  getGalleryGearIdsToResolve,
  toGalleryItemEntity,
  toGalleryMapPoint,
  toPublicPlaceInput
} from '@/lib/services/gallery/galleryProjection'
import { PUBLIC_PLACE_INPUT_KEYS } from '@/lib/services/gallery/publicMediaDetails'
import {
  DEFAULT_GALLERY_SETTINGS,
  EMPTY_MEDIA_DETAILS,
  GalleryHiddenLocation,
  MediaDetailsRecord,
  MediaPlacePrecision
} from '@/lib/types/database/gallery'

const STORED = { latitude: 51.5543, longitude: -0.0231 }
// The `area` cell centre of STORED.
const SNAPPED = { latitude: 51.55, longitude: 0 }

const zoneAroundStored: GalleryHiddenLocation = {
  ...STORED,
  hideRadiusMeters: 200
}
// About 1.6 km from STORED: the stored point is outside, the snapped one in.
const zoneAroundSnappedOnly: GalleryHiddenLocation = {
  ...SNAPPED,
  hideRadiusMeters: 500
}

const mediaRow = (
  details: Partial<MediaDetailsRecord> = {}
): GalleryMediaRow => ({
  media: {
    id: '42',
    actorId: 'https://test.llun.dev/users/owner',
    original: {
      path: 'a.jpg',
      bytes: 1,
      mimeType: 'image/jpeg',
      metaData: { width: 1, height: 1 }
    },
    details: { ...EMPTY_MEDIA_DETAILS, inGallery: true, ...details }
  },
  attachment: {
    id: 'attachment-1',
    actorId: 'https://test.llun.dev/users/owner',
    statusId: 'https://test.llun.dev/users/owner/statuses/1',
    type: 'Document',
    mediaType: 'image/jpeg',
    url: 'https://test.llun.dev/a.jpg',
    name: 'alt',
    createdAt: 1,
    updatedAt: 1
  },
  statusId: 'https://test.llun.dev/users/owner/statuses/1',
  statusPublicId: 'public-status-id'
})

const mapRow = (overrides: Partial<GalleryMapRow> = {}): GalleryMapRow => ({
  id: '42',
  ...STORED,
  placePrecision: 'area',
  placeName: 'Lea Valley',
  placeCountryCode: null,
  placeNameSource: null,
  // A name with no category is not species-like, so the threatened rule does
  // not apply to the default row.
  subjectName: 'Common Kingfisher',
  subjectScientificName: null,
  subjectCategory: null,
  subjectTaxonKey: null,
  subjectIucnCategory: null,
  subjectLookupStatus: null,
  takenAt: Date.UTC(2024, 4, 6),
  thumbnailUrl: 'https://test.llun.dev/a-thumb.jpg',
  file: { path: 'a.jpg', thumbnailPath: 'a-thumb.jpg', mimeType: 'image/jpeg' },
  statusId: 'https://test.llun.dev/users/owner/statuses/1',
  statusPublicId: null,
  ...overrides
})

const settingsWith = (
  overrides: Partial<typeof DEFAULT_GALLERY_SETTINGS> = {}
) => ({ ...DEFAULT_GALLERY_SETTINGS, ...overrides })

describe('toGalleryItemEntity place', () => {
  type Zone = 'none' | 'stored' | 'snapped-only'
  const zones: Record<Zone, GalleryHiddenLocation[]> = {
    none: [],
    stored: [zoneAroundStored],
    'snapped-only': [zoneAroundSnappedOnly]
  }
  const name = 'Lea Valley'

  // [precision, viewer, zone, expected place]
  const cases: Array<
    [MediaPlacePrecision | null, 'owner' | 'public', Zone, unknown]
  > = []
  const precisions: Array<MediaPlacePrecision | null> = [
    'hidden',
    'country',
    'area',
    'exact',
    null
  ]
  for (const precision of precisions) {
    for (const zone of ['none', 'stored', 'snapped-only'] as Zone[]) {
      // The owner always sees the stored place, whatever the zones.
      cases.push([
        precision,
        'owner',
        zone,
        { name, precision, ...STORED, countryCode: null }
      ])

      let expected: unknown
      if (precision === 'hidden' || zone === 'stored') {
        expected = null
      } else if (precision === 'area') {
        expected =
          zone === 'snapped-only'
            ? null
            : { name, precision, ...SNAPPED, countryCode: null }
      } else if (precision === 'exact') {
        expected = { name, precision, ...STORED, countryCode: null }
      } else {
        expected = { name, precision, countryCode: null }
      }
      cases.push([precision, 'public', zone, expected])
    }
  }

  it.each(cases)(
    '%s precision for the %s with zone %s',
    (precision, viewer, zone, expected) => {
      const item = toGalleryItemEntity(
        mediaRow({
          placeName: name,
          placePrecision: precision,
          placeLatitude: STORED.latitude,
          placeLongitude: STORED.longitude
        }),
        {
          viewer,
          settings: settingsWith({ hiddenLocations: zones[zone] }),
          gearNames: {}
        }
      )

      expect(item.place).toEqual(expected)
    }
  )

  it('gives the owner no place when nothing is stored', () => {
    const item = toGalleryItemEntity(mediaRow(), {
      viewer: 'owner',
      settings: settingsWith(),
      gearNames: {}
    })

    expect(item.place).toBeNull()
  })
})

describe('toGalleryItemEntity gallery membership', () => {
  it.each([true, false])(
    'tells the owner whether the photo is in the gallery (%s)',
    (inGallery) => {
      const item = toGalleryItemEntity(mediaRow({ inGallery }), {
        viewer: 'owner',
        settings: settingsWith(),
        gearNames: {}
      })

      expect(item.inGallery).toBe(inGallery)
    }
  )

  it('leaves it out for everyone else', () => {
    const item = toGalleryItemEntity(mediaRow({ inGallery: true }), {
      viewer: 'public',
      settings: settingsWith(),
      gearNames: {}
    })

    expect(item).not.toHaveProperty('inGallery')
  })
})

describe('toGalleryItemEntity postShowsEarlierFile', () => {
  const ctx = (viewer: 'owner' | 'public') => ({
    viewer,
    settings: settingsWith(),
    gearNames: {}
  })

  it('tells the owner a post still shows an earlier file of the photo', () => {
    const row = { ...mediaRow(), postShowsEarlierFile: true }
    expect(toGalleryItemEntity(row, ctx('owner')).postShowsEarlierFile).toBe(
      true
    )
    expect(toGalleryItemEntity(row, ctx('public'))).not.toHaveProperty(
      'postShowsEarlierFile'
    )
  })

  it('leaves it out when the post shows the live file', () => {
    expect(toGalleryItemEntity(mediaRow(), ctx('owner'))).not.toHaveProperty(
      'postShowsEarlierFile'
    )
  })
})

describe('toGalleryItemEntity uploadedAt', () => {
  it('gives the owner an ISO uploadedAt from the row timestamp', () => {
    const row = {
      ...mediaRow(),
      uploadedAt: 1704067200000
    }
    const item = toGalleryItemEntity(row, {
      viewer: 'owner',
      settings: settingsWith(),
      gearNames: {}
    })
    expect(item.uploadedAt).toBe('2024-01-01T00:00:00.000Z')
  })

  it('sets uploadedAt to null for the owner when absent or invalid', () => {
    const rowWithoutTime = { ...mediaRow(), uploadedAt: null }
    const item = toGalleryItemEntity(rowWithoutTime, {
      viewer: 'owner',
      settings: settingsWith(),
      gearNames: {}
    })
    expect(item.uploadedAt).toBeNull()
  })

  it('omits uploadedAt completely for the public viewer', () => {
    const row = {
      ...mediaRow(),
      uploadedAt: 1704067200000
    }
    const item = toGalleryItemEntity(row, {
      viewer: 'public',
      settings: settingsWith(),
      gearNames: {}
    })
    expect('uploadedAt' in item).toBe(false)
  })
})

describe('toGalleryItemEntity posted state', () => {
  const unposted = (): GalleryMediaRow => ({
    ...mediaRow({ inGallery: true }),
    media: {
      ...mediaRow({ inGallery: true }).media,
      id: '43',
      description: 'Alt from the media row',
      blurhash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj',
      focus: { x: 0.25, y: -0.5 },
      original: {
        path: 'medias/43.webp',
        bytes: 1,
        mimeType: 'image/webp',
        metaData: { width: 640, height: 480 }
      },
      thumbnail: {
        path: 'medias/43-thumb.webp',
        bytes: 1,
        mimeType: 'image/webp',
        metaData: { width: 100, height: 75 }
      }
    },
    attachment: null,
    statusId: null,
    statusPublicId: null
  })
  const context = {
    settings: settingsWith(),
    gearNames: {}
  }

  it('tells the owner a posted photo is posted', () => {
    const item = toGalleryItemEntity(mediaRow(), {
      ...context,
      viewer: 'owner'
    })

    expect(item.posted).toBe(true)
  })

  it('gives the owner an unposted photo with no status and an attachment built from the media', () => {
    const item = toGalleryItemEntity(unposted(), {
      ...context,
      viewer: 'owner'
    })

    expect(item).toMatchObject({
      mediaId: '43',
      statusId: null,
      posted: false,
      inGallery: true,
      attachment: {
        mediaId: '43',
        mediaType: 'image/webp',
        url: expect.stringMatching(
          /^https?:\/\/.+\/api\/v1\/files\/medias\/43\.webp$/
        ),
        thumbnailUrl: expect.stringMatching(
          /\/api\/v1\/files\/medias\/43-thumb\.webp$/
        ),
        width: 640,
        height: 480,
        name: 'Alt from the media row',
        blurhash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj',
        focus: { x: 0.25, y: -0.5 }
      }
    })
  })

  it('leaves the posted flag out for everyone else', () => {
    const item = toGalleryItemEntity(mediaRow(), {
      ...context,
      viewer: 'public'
    })

    expect(item).not.toHaveProperty('posted')
  })
})

describe('toGalleryItemEntity gear and identity', () => {
  const row = mediaRow({
    subjectName: 'Common Kingfisher',
    subjectScientificName: 'Alcedo atthis',
    subjectCategory: 'bird',
    takenAt: Date.UTC(2024, 4, 6, 7, 8, 9),
    cameraGearId: 'gear-camera-1',
    lensGearId: 'gear-lens-1',
    exposure: { iso: 800 }
  })
  const gearNames = {
    'gear-camera-1': 'Canon EOS R5',
    'gear-lens-1': 'RF100-500mm'
  }

  it('gives the owner gear with ids and exposure even when gear is hidden', () => {
    const item = toGalleryItemEntity(row, {
      viewer: 'owner',
      settings: settingsWith({ showGear: false }),
      gearNames
    })

    expect(item.camera).toEqual({ id: 'gear-camera-1', name: 'Canon EOS R5' })
    expect(item.lens).toEqual({ id: 'gear-lens-1', name: 'RF100-500mm' })
    expect(item.exposure).toMatchObject({ iso: 800 })
  })

  it('gives the public gear names without ids when gear is shown', () => {
    const item = toGalleryItemEntity(row, {
      viewer: 'public',
      settings: settingsWith({ showGear: true }),
      gearNames
    })

    expect(item.camera).toEqual({ name: 'Canon EOS R5' })
    expect(item.lens).toEqual({ name: 'RF100-500mm' })
    expect(item.exposure).toMatchObject({ iso: 800 })
    expect(JSON.stringify(item)).not.toContain('gear-camera-1')
    expect(JSON.stringify(item)).not.toContain('gear-lens-1')
  })

  it('gives the public no gear and no exposure when gear is hidden', () => {
    const item = toGalleryItemEntity(row, {
      viewer: 'public',
      settings: settingsWith({ showGear: false }),
      gearNames
    })

    expect(item.camera).toBeNull()
    expect(item.lens).toBeNull()
    expect(item.exposure).toBeNull()
  })

  it('carries the client status id, attachment, subject and date', () => {
    const item = toGalleryItemEntity(row, {
      viewer: 'public',
      settings: settingsWith(),
      gearNames
    })

    expect(item).toMatchObject({
      mediaId: '42',
      statusId: 'public-status-id',
      attachment: { id: 'attachment-1' },
      subject: {
        name: 'Common Kingfisher',
        scientificName: 'Alcedo atthis',
        category: 'bird'
      },
      takenAt: '2024-05-06T07:08:09.000Z'
    })
  })

  it('needs no gear names for the public when gear is hidden', () => {
    expect(
      getGalleryGearIdsToResolve([row], {
        viewer: 'public',
        settings: settingsWith({ showGear: false })
      })
    ).toEqual([])
    expect(
      getGalleryGearIdsToResolve([row], {
        viewer: 'owner',
        settings: settingsWith({ showGear: false })
      }).sort()
    ).toEqual(['gear-camera-1', 'gear-lens-1'])
  })
})

describe('toGalleryMapPoint', () => {
  type Zone = 'none' | 'stored' | 'snapped-only'
  const zones: Record<Zone, GalleryHiddenLocation[]> = {
    none: [],
    stored: [zoneAroundStored],
    'snapped-only': [zoneAroundSnappedOnly]
  }

  it.each([
    ['hidden', 'none', null],
    ['country', 'none', null],
    [null, 'none', null],
    ['area', 'none', SNAPPED],
    ['area', 'stored', null],
    ['area', 'snapped-only', null],
    ['exact', 'none', STORED],
    ['exact', 'stored', null],
    ['exact', 'snapped-only', STORED]
  ] as const)(
    'public point for %s precision with zone %s',
    (precision, zone, expected) => {
      const point = toGalleryMapPoint(mapRow({ placePrecision: precision }), {
        viewer: 'public',
        settings: { hiddenLocations: zones[zone], hideThreatenedPlaces: true }
      })

      if (expected === null) {
        expect(point).toBeNull()
      } else {
        expect(point).toMatchObject({ ...expected, precision })
        expect(point).not.toHaveProperty('publicState')
      }
    }
  )

  it.each([
    ['hidden', 'none', 'not-shown'],
    ['country', 'none', 'not-shown'],
    [null, 'none', 'not-shown'],
    ['area', 'none', 'shown-area'],
    ['area', 'stored', 'in-hidden-location'],
    ['area', 'snapped-only', 'in-hidden-location'],
    ['exact', 'none', 'shown-exact'],
    ['exact', 'stored', 'in-hidden-location'],
    ['exact', 'snapped-only', 'shown-exact']
  ] as const)(
    'owner point for %s precision with zone %s is %s at the stored point',
    (precision, zone, publicState) => {
      const point = toGalleryMapPoint(mapRow({ placePrecision: precision }), {
        viewer: 'owner',
        settings: { hiddenLocations: zones[zone], hideThreatenedPlaces: true }
      })

      expect(point).toMatchObject({
        ...STORED,
        precision,
        publicState,
        placeName: 'Lea Valley'
      })
    }
  )

  it.each([
    ['exact', 'none', 'not-public-post'],
    ['area', 'stored', 'not-public-post'],
    ['hidden', 'none', 'not-shown']
  ] as const)(
    'marks a %s owner point with zone %s as %s when no public post uses it',
    (precision, zone, publicState) => {
      const point = toGalleryMapPoint(mapRow({ placePrecision: precision }), {
        viewer: 'owner',
        settings: { hiddenLocations: zones[zone], hideThreatenedPlaces: true },
        publicMediaIds: new Set()
      })

      expect(point?.publicState).toBe(publicState)
    }
  )

  it('keeps the public state of an owner point a public post uses', () => {
    const row = mapRow({ placePrecision: 'exact' })
    const point = toGalleryMapPoint(row, {
      viewer: 'owner',
      settings: { hiddenLocations: [], hideThreatenedPlaces: true },
      publicMediaIds: new Set([row.id])
    })

    expect(point?.publicState).toBe('shown-exact')
  })

  it('emits the client status id', () => {
    const point = toGalleryMapPoint(
      mapRow({ placePrecision: 'exact', statusPublicId: 'public-id' }),
      {
        viewer: 'public',
        settings: { hiddenLocations: [], hideThreatenedPlaces: true }
      }
    )

    expect(point?.statusId).toBe('public-id')
    expect(point?.takenAt).toBe('2024-05-06T00:00:00.000Z')
  })
})

describe('toGalleryMapPoint for an unposted photo', () => {
  const unposted = (file: GalleryMapRow['file']) =>
    mapRow({
      placePrecision: 'exact',
      statusId: null,
      statusPublicId: null,
      thumbnailUrl: null,
      file
    })
  const ctx = {
    viewer: 'owner' as const,
    settings: { hiddenLocations: [], hideThreatenedPlaces: true }
  }

  it('has no status and shows the stored thumbnail', () => {
    const point = toGalleryMapPoint(
      unposted({
        path: 'medias/7.webp',
        thumbnailPath: 'medias/7-thumb.webp',
        mimeType: 'image/webp'
      }),
      ctx
    )

    expect(point?.statusId).toBeNull()
    expect(point?.thumbnailUrl).toMatch(
      /\/api\/v1\/files\/medias\/7-thumb\.webp$/
    )
  })

  it('falls back to the original for an image with no thumbnail, and to nothing for a video', () => {
    expect(
      toGalleryMapPoint(
        unposted({
          path: 'medias/7.webp',
          thumbnailPath: null,
          mimeType: 'image/webp'
        }),
        ctx
      )?.thumbnailUrl
    ).toMatch(/\/api\/v1\/files\/medias\/7\.webp$/)
    expect(
      toGalleryMapPoint(
        unposted({
          path: 'medias/7.mp4',
          thumbnailPath: null,
          mimeType: 'video/mp4'
        }),
        ctx
      )?.thumbnailUrl
    ).toBeNull()
  })

  it('is never a public point', () => {
    expect(
      toGalleryMapPoint(
        unposted({ path: 'a', thumbnailPath: null, mimeType: 'image/jpeg' }),
        { ...ctx, viewer: 'owner', publicMediaIds: new Set() }
      )?.publicState
    ).toBe('not-public-post')
  })
})

describe('threatened species in the projection', () => {
  const PLACE_SETTINGS = { hiddenLocations: [], hideThreatenedPlaces: true }
  const threatenedSubject = {
    subjectName: 'Great Hornbill',
    subjectScientificName: 'Buceros bicornis',
    subjectCategory: 'bird' as const,
    subjectTaxonKey: '2481839',
    subjectIucnCategory: 'VU' as const,
    subjectLookupStatus: 'resolved' as const
  }

  describe('toPublicPlaceInput', () => {
    it('copies every field the public place rule reads', () => {
      // Distinct sentinel values per field, so a dropped or swapped field
      // shows up as a mismatch rather than a coincidental match.
      const row = mapRow({
        latitude: 1.25,
        longitude: 2.5,
        placePrecision: 'exact',
        placeName: 'sentinel-place-name',
        placeCountryCode: 'TH',
        placeNameSource: 'geocoder',
        subjectName: 'sentinel-subject-name',
        subjectScientificName: 'sentinel-scientific-name',
        subjectCategory: 'bird',
        subjectTaxonKey: '123',
        subjectIucnCategory: 'EN',
        subjectLookupStatus: 'resolved'
      })
      const input = toPublicPlaceInput(row)

      for (const key of PUBLIC_PLACE_INPUT_KEYS) {
        expect(input).toHaveProperty(key)
        expect(input[key]).not.toBeNull()
        expect(input[key]).not.toBeUndefined()
      }
      expect(Object.keys(input).sort()).toEqual(
        [...PUBLIC_PLACE_INPUT_KEYS].sort()
      )
      expect(input).toEqual({
        placeName: 'sentinel-place-name',
        placePrecision: 'exact',
        placeLatitude: 1.25,
        placeLongitude: 2.5,
        placeCountryCode: 'TH',
        placeNameSource: 'geocoder',
        subjectName: 'sentinel-subject-name',
        subjectScientificName: 'sentinel-scientific-name',
        subjectCategory: 'bird',
        subjectTaxonKey: '123',
        subjectIucnCategory: 'EN',
        subjectLookupStatus: 'resolved'
      })
    })
  })

  it.each(['exact', 'area'] as const)(
    'gives the public no %s map point for a threatened species',
    (precision) => {
      expect(
        toGalleryMapPoint(
          mapRow({ placePrecision: precision, ...threatenedSubject }),
          {
            viewer: 'public',
            settings: PLACE_SETTINGS
          }
        )
      ).toBeNull()
    }
  )

  it.each([
    [
      'pending',
      { subjectLookupStatus: 'pending' as const, subjectIucnCategory: null }
    ],
    [
      'failed',
      { subjectLookupStatus: 'failed' as const, subjectIucnCategory: null }
    ],
    [
      'never looked up',
      { subjectLookupStatus: null, subjectIucnCategory: null }
    ]
  ])('gives the public no point for an unchecked (%s) species', (_, lookup) => {
    expect(
      toGalleryMapPoint(
        mapRow({ placePrecision: 'exact', ...threatenedSubject, ...lookup }),
        { viewer: 'public', settings: PLACE_SETTINGS }
      )
    ).toBeNull()
  })

  it('gives the public a point once the species is cleared, with its country', () => {
    const point = toGalleryMapPoint(
      mapRow({
        placePrecision: 'exact',
        placeCountryCode: 'TH',
        ...threatenedSubject,
        subjectIucnCategory: 'LC'
      }),
      { viewer: 'public', settings: PLACE_SETTINGS }
    )

    expect(point).toMatchObject({ ...STORED, countryCode: 'TH' })
    expect(JSON.stringify(point)).not.toContain('LC')
  })

  it('marks the owner point threatened-species, before in-hidden-location', () => {
    const point = toGalleryMapPoint(
      mapRow({ placePrecision: 'exact', ...threatenedSubject }),
      {
        viewer: 'owner',
        settings: {
          hiddenLocations: [zoneAroundStored],
          hideThreatenedPlaces: true
        }
      }
    )

    expect(point).toMatchObject({
      ...STORED,
      publicState: 'threatened-species'
    })
  })

  it('keeps not-public-post and not-shown ahead of threatened-species', () => {
    expect(
      toGalleryMapPoint(
        mapRow({ placePrecision: 'exact', ...threatenedSubject }),
        {
          viewer: 'owner',
          settings: PLACE_SETTINGS,
          publicMediaIds: new Set()
        }
      )?.publicState
    ).toBe('not-public-post')
    expect(
      toGalleryMapPoint(
        mapRow({ placePrecision: 'hidden', ...threatenedSubject }),
        {
          viewer: 'owner',
          settings: PLACE_SETTINGS
        }
      )?.publicState
    ).toBe('not-shown')
  })

  it('shows the point when the owner turns the rule off', () => {
    const settings = { hiddenLocations: [], hideThreatenedPlaces: false }
    expect(
      toGalleryMapPoint(
        mapRow({ placePrecision: 'exact', ...threatenedSubject }),
        {
          viewer: 'public',
          settings
        }
      )
    ).toMatchObject(STORED)
    expect(
      toGalleryMapPoint(
        mapRow({ placePrecision: 'exact', ...threatenedSubject }),
        {
          viewer: 'owner',
          settings
        }
      )?.publicState
    ).toBe('shown-exact')
  })

  it('gives a threatened gallery item no public place, and the owner the stored one', () => {
    const row = mediaRow({
      ...threatenedSubject,
      subjectTaxonPath: ['Animalia', 'Chordata', 'Aves'],
      subjectSuggestions: {
        model: 'vision-1',
        generatedAt: '2026-10-01T00:00:00.000Z',
        checkedAgainst: 'gbif',
        candidates: [],
        group: 'bird'
      },
      placeName: 'Khao Yai',
      placePrecision: 'exact',
      placeLatitude: STORED.latitude,
      placeLongitude: STORED.longitude,
      placeCountryCode: 'TH'
    })

    const publicItem = toGalleryItemEntity(row, {
      viewer: 'public',
      settings: settingsWith(),
      gearNames: {}
    })
    expect(publicItem.place).toBeNull()
    expect(publicItem.subject).toEqual({
      name: 'Great Hornbill',
      scientificName: 'Buceros bicornis',
      category: 'bird',
      taxonKey: '2481839',
      taxonRank: null,
      taxonPath: ['Animalia', 'Chordata', 'Aves']
    })
    const json = JSON.stringify(publicItem)
    for (const leak of ['VU', 'resolved', 'vision-1', 'Khao Yai', 'TH"']) {
      expect(json).not.toContain(leak)
    }

    const ownerItem = toGalleryItemEntity(row, {
      viewer: 'owner',
      settings: settingsWith(),
      gearNames: {}
    })
    expect(ownerItem.place).toEqual({
      name: 'Khao Yai',
      precision: 'exact',
      ...STORED,
      countryCode: 'TH'
    })
  })

  it('defaults to hiding: the default settings withhold an unchecked species', () => {
    expect(DEFAULT_GALLERY_SETTINGS.hideThreatenedPlaces).toBeTrue()
    const item = toGalleryItemEntity(
      mediaRow({
        subjectScientificName: 'Buceros bicornis',
        placeName: 'Khao Yai',
        placePrecision: 'exact',
        placeLatitude: STORED.latitude,
        placeLongitude: STORED.longitude
      }),
      { viewer: 'public', settings: settingsWith(), gearNames: {} }
    )
    expect(item.place).toBeNull()
  })
})
