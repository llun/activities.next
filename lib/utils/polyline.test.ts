import { countPolylinePoints, decodePolyline, encodePolyline } from './polyline'

describe('encodePolyline', () => {
  it('matches the canonical Google polyline example', () => {
    // The reference example from the Encoded Polyline Algorithm Format docs.
    const encoded = encodePolyline([
      { lat: 38.5, lng: -120.2 },
      { lat: 40.7, lng: -120.95 },
      { lat: 43.252, lng: -126.453 }
    ])

    expect(encoded).toBe('_p~iF~ps|U_ulLnnqC_mqNvxq`@')
  })

  it('returns an empty string for no points', () => {
    expect(encodePolyline([])).toBe('')
  })

  it('round-trips through decoding back to the original points', () => {
    const points = [
      { lat: 52.379189, lng: 4.899431 },
      { lat: 52.37, lng: 4.9 },
      { lat: 52.36, lng: 4.91 }
    ]
    const decoded = decodePolyline(encodePolyline(points)) ?? []

    expect(decoded).toHaveLength(points.length)
    decoded.forEach((point, index) => {
      expect(point.lat).toBeCloseTo(points[index].lat, 5)
      expect(point.lng).toBeCloseTo(points[index].lng, 5)
    })
  })
})

describe('decodePolyline', () => {
  it.each([5, 6])('round-trips at precision %i', (precision) => {
    const points = [
      { lat: -33.868819, lng: 151.209296 },
      { lat: 40.7128, lng: -74.006 },
      { lat: -0.000001, lng: -179.999999 },
      { lat: 90, lng: 180 }
    ]
    const decoded = decodePolyline(encodePolyline(points, precision), precision)

    expect(decoded).toHaveLength(points.length)
    decoded?.forEach((point, index) => {
      expect(point.lat).toBeCloseTo(points[index].lat, precision)
      expect(point.lng).toBeCloseTo(points[index].lng, precision)
    })
  })

  it('decodes an empty string to no points', () => {
    expect(decodePolyline('')).toEqual([])
  })

  it.each([
    { description: 'a character below the alphabet', input: '_p~iF ~ps|U' },
    { description: 'a character above the alphabet', input: '_p~iF\u007fps' },
    { description: 'a string ending mid-number', input: '_p~iF~ps|' },
    { description: 'a latitude without a longitude', input: '_p~iF' },
    {
      description: 'a latitude off the globe',
      input: encodePolyline([{ lat: 91, lng: 0 }])
    },
    {
      description: 'a longitude off the globe',
      input: encodePolyline([{ lat: 0, lng: 181 }])
    }
  ])('returns null for $description', ({ input }) => {
    expect(decodePolyline(input)).toBeNull()
  })

  it('returns null for a number padded past seven characters', () => {
    // Seven characters with the continuation bit, then the one that ends it.
    expect(decodePolyline('_______??')).toBeNull()
    expect(decodePolyline('______??')).toEqual([{ lat: 0, lng: 0 }])
  })

  it('returns null when there are more points than maxPoints', () => {
    const encoded = encodePolyline([
      { lat: 1, lng: 1 },
      { lat: 2, lng: 2 },
      { lat: 3, lng: 3 }
    ])
    expect(decodePolyline(encoded, 5, 3)).toHaveLength(3)
    expect(decodePolyline(encoded, 5, 2)).toBeNull()
  })
})

describe('countPolylinePoints', () => {
  it.each([5, 6])(
    'counts the points of a line at precision %i',
    (precision) => {
      const points = [
        { lat: -33.868819, lng: 151.209296 },
        { lat: 40.7128, lng: -74.006 },
        { lat: 0, lng: 0 },
        { lat: 90, lng: 180 }
      ]

      expect(countPolylinePoints(encodePolyline(points, precision))).toBe(4)
    }
  )

  it('counts none in an empty line', () => {
    expect(countPolylinePoints('')).toBe(0)
  })
})
