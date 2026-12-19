import {
  MAX_CLOCK_OFFSET_SECONDS,
  PHOTO_PLACEMENT_EDGE_TOLERANCE_MS,
  type PhotoPlacementSample,
  isClockOffsetSeconds,
  placePhotoOnTrack,
  toPhotoPlacementTrack
} from './photoPlacement'

const START = Date.UTC(2026, 11, 12, 9, 44)

// A sample every 10 s heading east, 100 m apart.
const sample = (
  index: number,
  extra: Partial<PhotoPlacementSample> = {}
): PhotoPlacementSample => ({
  lat: 46.5,
  lng: 6.6 + index * 0.001,
  elapsedSeconds: index * 10,
  timestamp: START + index * 10_000,
  distanceMeters: index * 100,
  ...extra
})

const track = (count: number) =>
  toPhotoPlacementTrack(Array.from({ length: count }, (_, i) => sample(i)))

describe('placePhotoOnTrack', () => {
  it('puts a photo between two samples in proportion to its time', () => {
    expect(placePhotoOnTrack(track(10), START + 25_000, 0)).toEqual({
      status: 'placed',
      latitude: 46.5,
      longitude: 6.6025,
      distanceMeters: 250,
      at: START + 25_000,
      isHiddenByPrivacy: false
    })
  })

  it('puts a photo taken on a sample exactly there', () => {
    expect(placePhotoOnTrack(track(10), START + 40_000, 0)).toMatchObject({
      status: 'placed',
      longitude: 6.604,
      distanceMeters: 400
    })
  })

  it('takes a camera running ahead back with a negative offset', () => {
    // The camera is two minutes fast: its 09:45:10 photo was taken at 09:43:10.
    expect(placePhotoOnTrack(track(10), START + 70_000, -120)).toMatchObject({
      status: 'placed',
      longitude: 6.6,
      at: START - 50_000
    })
    expect(placePhotoOnTrack(track(10), START + 70_000, 0)).toMatchObject({
      longitude: 6.607
    })
  })

  it('answers unknown for a photo time that is not a number', () => {
    expect(placePhotoOnTrack(track(10), Number.NaN, 0)).toEqual({
      status: 'unknown'
    })
    expect(placePhotoOnTrack(track(10), undefined, 0)).toEqual({
      status: 'unknown'
    })
  })

  it('takes the earlier sample half way across a long gap', () => {
    // Stopped for 10 minutes between the second and third samples.
    const paused = toPhotoPlacementTrack([
      sample(0),
      sample(1),
      sample(2, { timestamp: START + 10_000 + 600_000 })
    ])
    expect(
      placePhotoOnTrack(paused, START + 10_000 + 300_000, 0)
    ).toMatchObject({ status: 'placed', longitude: 6.601 })
  })

  it('adds the camera clock offset before placing', () => {
    // The camera is a minute behind: its 09:43:30 photo was taken at 09:44:30.
    const placed = placePhotoOnTrack(track(10), START - 30_000, 60)
    expect(placed).toMatchObject({
      status: 'placed',
      longitude: 6.603,
      distanceMeters: 300,
      at: START + 30_000
    })
  })

  it('places a photo just outside the ride at its end, and one further out not at all', () => {
    const ride = track(10)
    const end = START + 90_000
    expect(
      placePhotoOnTrack(ride, START - PHOTO_PLACEMENT_EDGE_TOLERANCE_MS, 0)
    ).toMatchObject({ status: 'placed', longitude: 6.6, distanceMeters: 0 })
    expect(
      placePhotoOnTrack(ride, end + PHOTO_PLACEMENT_EDGE_TOLERANCE_MS, 0)
    ).toMatchObject({ status: 'placed', longitude: 6.609 })
    expect(
      placePhotoOnTrack(ride, START - PHOTO_PLACEMENT_EDGE_TOLERANCE_MS - 1, 0)
    ).toEqual({
      status: 'before',
      at: START - PHOTO_PLACEMENT_EDGE_TOLERANCE_MS - 1
    })
    expect(
      placePhotoOnTrack(ride, end + PHOTO_PLACEMENT_EDGE_TOLERANCE_MS + 1, 0)
    ).toEqual({
      status: 'after',
      at: end + PHOTO_PLACEMENT_EDGE_TOLERANCE_MS + 1
    })
  })

  it('puts a photo taken during a pause at the nearer end of the pause, not between', () => {
    const paused = toPhotoPlacementTrack([
      sample(0),
      sample(1),
      // Ten minutes stopped, then on 5 km further along.
      sample(2, { timestamp: START + 610_000, lng: 6.65, distanceMeters: 5000 })
    ])
    expect(placePhotoOnTrack(paused, START + 60_000, 0)).toMatchObject({
      longitude: 6.601,
      distanceMeters: 100
    })
    expect(placePhotoOnTrack(paused, START + 600_000, 0)).toMatchObject({
      longitude: 6.65,
      distanceMeters: 5000
    })
  })

  it('reads samples in time order and skips samples without a time', () => {
    const shuffled = toPhotoPlacementTrack([
      sample(3),
      sample(1),
      sample(2, { timestamp: undefined }),
      sample(0)
    ])
    expect(shuffled.samples.map((s) => s.timestamp)).toEqual([
      START,
      START + 10_000,
      START + 30_000
    ])
    expect(placePhotoOnTrack(shuffled, START + 20_000, 0)).toMatchObject({
      status: 'placed',
      longitude: 6.602
    })
  })

  it('hides a photo at or next to a sample inside a privacy zone', () => {
    const zoned = toPhotoPlacementTrack([
      sample(0, { isHiddenByPrivacy: true }),
      sample(1, { isHiddenByPrivacy: true }),
      sample(2),
      sample(3)
    ])
    expect(placePhotoOnTrack(zoned, START + 5_000, 0)).toMatchObject({
      isHiddenByPrivacy: true
    })
    expect(placePhotoOnTrack(zoned, START + 15_000, 0)).toMatchObject({
      isHiddenByPrivacy: true
    })
    expect(placePhotoOnTrack(zoned, START + 25_000, 0)).toMatchObject({
      isHiddenByPrivacy: false
    })
  })

  it('answers unknown with no photo time or no timed track', () => {
    expect(placePhotoOnTrack(track(3), null, 0)).toEqual({ status: 'unknown' })
    expect(
      placePhotoOnTrack(
        toPhotoPlacementTrack([sample(0, { timestamp: undefined })]),
        START,
        0
      )
    ).toEqual({ status: 'unknown' })
  })

  it('measures along the track when samples carry no distance', () => {
    const plain = toPhotoPlacementTrack([
      sample(0, { distanceMeters: undefined }),
      sample(1, { distanceMeters: undefined })
    ])
    const placed = placePhotoOnTrack(plain, START + 10_000, 0)
    expect(placed.status).toBe('placed')
    // 0.001 degrees of longitude at 46.5° N is about 76.5 m.
    expect(
      placed.status === 'placed' ? placed.distanceMeters : null
    ).toBeCloseTo(76.5, 0)
  })
})

describe('isClockOffsetSeconds', () => {
  it('accepts whole seconds up to two days either way', () => {
    expect(isClockOffsetSeconds(0)).toBe(true)
    expect(isClockOffsetSeconds(-MAX_CLOCK_OFFSET_SECONDS)).toBe(true)
    expect(isClockOffsetSeconds(MAX_CLOCK_OFFSET_SECONDS)).toBe(true)
    expect(isClockOffsetSeconds(MAX_CLOCK_OFFSET_SECONDS + 1)).toBe(false)
    expect(isClockOffsetSeconds(1.5)).toBe(false)
    expect(isClockOffsetSeconds('60')).toBe(false)
  })
})
