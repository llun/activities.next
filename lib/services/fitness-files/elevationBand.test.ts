import sharp from 'sharp'

import type { FitnessActivityData } from '@/lib/services/fitness-files/activityData'
import {
  addElevationBand,
  getElevationBand,
  getElevationBandHeight,
  getElevationBandLabels,
  getElevationProfile,
  renderElevationBandSvg
} from '@/lib/services/fitness-files/elevationBand'
import { logger } from '@/lib/utils/logger'

const hillyRide = (overrides: Partial<FitnessActivityData> = {}) =>
  ({
    coordinates: [],
    trackPoints: [],
    totalDistanceMeters: 62400,
    totalDurationSeconds: 7500,
    elevationGainMeters: 540,
    activityType: 'ride',
    metricPoints: Array.from({ length: 1000 }, (_, index) => ({
      distanceMeters: (index / 999) * 62400,
      altitude: 380 + 130 * Math.sin((index / 999) * Math.PI * 3)
    })),
    ...overrides
  }) as FitnessActivityData

const blankMap = () =>
  sharp({
    create: {
      width: 800,
      height: 600,
      channels: 3,
      background: { r: 170, g: 200, b: 220 }
    }
  })
    .png()
    .toBuffer()

describe('getElevationProfile', () => {
  it('reads the samples along their distance, at most 300 points', () => {
    const profile = getElevationProfile(hillyRide())
    expect(profile.length).toBeLessThanOrEqual(300)
    expect(profile.length).toBeGreaterThan(200)
    expect(profile[0].distanceMeters).toBeLessThan(250)
    expect(profile[profile.length - 1].distanceMeters).toBeGreaterThan(62000)
  })

  it('spreads samples evenly over the ride when they carry no distance', () => {
    const profile = getElevationProfile(
      hillyRide({
        metricPoints: [{ altitude: 10 }, { altitude: 20 }, { altitude: 15 }]
      })
    )
    expect(profile).toEqual([
      { distanceMeters: 0, altitudeMeters: 10 },
      { distanceMeters: 31200, altitudeMeters: 20 },
      { distanceMeters: 62400, altitudeMeters: 15 }
    ])
  })

  it('falls back to the track points, then to the altitude series', () => {
    expect(
      getElevationProfile(
        hillyRide({
          metricPoints: [],
          trackPoints: [
            { lat: 0, lng: 0, altitudeMeters: 5, distanceMeters: 0 },
            { lat: 0, lng: 0, altitudeMeters: 9, distanceMeters: 100 }
          ]
        })
      )
    ).toEqual([
      { distanceMeters: 0, altitudeMeters: 5 },
      { distanceMeters: 100, altitudeMeters: 9 }
    ])
    expect(
      getElevationProfile(
        hillyRide({ metricPoints: [], altitudeSeries: [1, 2] })
      )
    ).toHaveLength(2)
  })

  it('has no profile without two altitudes', () => {
    expect(
      getElevationProfile(hillyRide({ metricPoints: [{ altitude: 3 }] }))
    ).toEqual([])
  })
})

describe('getElevationBandLabels', () => {
  it('says the distance at each end, the climbing and the highest point', () => {
    const data = hillyRide()
    expect(getElevationBandLabels(data, getElevationProfile(data))).toEqual({
      start: '0 km',
      middle: '↑ 540 m · max 510 m',
      end: '62.4 km'
    })
  })

  it('gives only the highest point when the ride has no climbing', () => {
    const data = hillyRide({ elevationGainMeters: undefined })
    expect(getElevationBandLabels(data, getElevationProfile(data)).middle).toBe(
      'max 510 m'
    )
  })
})

describe('getElevationBand', () => {
  it('names the recorded summit, not the thinned profile’s', () => {
    // One sample at 400 m among 3000 at 100 m: thinning averages it away.
    const data = hillyRide({
      elevationGainMeters: 300,
      metricPoints: Array.from({ length: 3000 }, (_, index) => ({
        distanceMeters: index * 20,
        altitude: index === 1500 ? 400 : 100
      }))
    })
    const band = getElevationBand(data)
    expect(
      Math.max(...(band?.profile ?? []).map((p) => p.altitudeMeters))
    ).toBeLessThan(400)
    expect(band?.labels.middle).toBe('↑ 300 m · max 400 m')
  })

  it('reads a recording with more samples than one call takes arguments', () => {
    const data = hillyRide({
      elevationGainMeters: 2000,
      metricPoints: Array.from({ length: 1_000_000 }, (_, index) => ({
        distanceMeters: index,
        altitude: index === 750_000 ? 1800 : 300
      }))
    })
    expect(getElevationBand(data)?.labels.middle).toBe('↑ 2000 m · max 1800 m')
  })

  it('keeps the sign of a highest point below sea level', () => {
    const data = hillyRide({
      elevationGainMeters: undefined,
      metricPoints: [
        { distanceMeters: 0, altitude: -6 },
        { distanceMeters: 1000, altitude: -3.4 }
      ]
    })
    expect(getElevationBand(data)?.labels.middle).toBe('max -3 m')
  })

  describe('with a privacy zone at home', () => {
    // 100 track points heading north from home, about 111 m apart. Home sits
    // on a 600 m hill; the ride drops to 300 m within a kilometre and then
    // rolls between 300 and 350 m.
    const fromHome = hillyRide({
      trackPoints: Array.from({ length: 100 }, (_, index) => ({
        lat: 46 + index * 0.001,
        lng: 14,
        altitudeMeters:
          index <= 10 ? 600 - index * 30 : 300 + 50 * Math.abs(Math.sin(index))
      }))
    })
    const home = { lat: 46, lng: 14, radiusMeters: 1000 as const }

    it('draws only the stretch the map shows, from its own start', () => {
      const band = getElevationBand(fromHome, [home])
      expect(band?.labels.middle).toMatch(/^↑ 540 m · max 3[0-5]\d m$/)
      // No distance labels: the visible length beside the caption's total
      // would tell how much the zones hide.
      expect(band?.labels.start).toBe('')
      expect(band?.labels.end).toBe('')
      expect(band?.profile[0].distanceMeters).toBe(0)
      expect(
        Math.max(...(band?.profile ?? []).map((p) => p.altitudeMeters))
      ).toBeLessThan(400)
    })

    it('reads the whole recording when no zone touches the route', () => {
      const far = { lat: 10, lng: 10, radiusMeters: 1000 as const }
      expect(getElevationBand(fromHome, [far])?.labels).toEqual(
        getElevationBand(fromHome)?.labels
      )
    })

    it('draws nothing when the zones hide the whole route', () => {
      const nearHome = {
        ...fromHome,
        trackPoints: fromHome.trackPoints.slice(0, 5)
      }
      expect(getElevationBand(nearHome, [home])).toBeNull()
    })

    it('draws the trimmed band onto the map, and none when all is hidden', async () => {
      const map = await blankMap()
      const withZone = await addElevationBand(map, fromHome, [home])
      expect((await sharp(withZone).metadata()).height).toBe(
        600 + getElevationBandHeight(800)
      )
      expect(withZone.equals(await addElevationBand(map, fromHome, null))).toBe(
        false
      )
      const nearHome = {
        ...fromHome,
        trackPoints: fromHome.trackPoints.slice(0, 5)
      }
      expect(await addElevationBand(map, nearHome, [home])).toBe(map)
    })
  })

  it('has nothing to draw for a ride with no altitude', () => {
    expect(getElevationBand(hillyRide({ metricPoints: [] }))).toBeNull()
  })
})

describe('renderElevationBandSvg', () => {
  it('draws the labels as paths, with no text element or font', () => {
    const data = hillyRide()
    const profile = getElevationProfile(data)
    const svg = renderElevationBandSvg({
      width: 800,
      height: 128,
      profile,
      labels: getElevationBandLabels(data, profile)
    })
    expect(svg).not.toContain('<text')
    expect(svg).not.toContain('font')
    expect(svg).toContain('stroke="#E55F06"')
  })

  it('draws a minus sign', () => {
    const strokes = (middle: string) =>
      renderElevationBandSvg({
        width: 800,
        height: 128,
        profile: getElevationProfile(hillyRide()),
        labels: { start: '', middle, end: '' }
      }).split('M').length
    expect(strokes('max -3 m')).toBe(strokes('max 3 m') + 1)
  })
})

describe('addElevationBand', () => {
  it('adds the band under the map without covering it', async () => {
    const output = await addElevationBand(await blankMap(), hillyRide(), null)
    const { width, height } = await sharp(output).metadata()
    expect(width).toBe(800)
    expect(height).toBe(600 + getElevationBandHeight(800))

    const { data, info } = await sharp(output)
      .raw()
      .toBuffer({ resolveWithObject: true })
    const pixel = (x: number, y: number) => {
      const offset = (y * info.width + x) * info.channels
      return [data[offset], data[offset + 1], data[offset + 2]]
    }
    // The map itself is untouched.
    expect(pixel(400, 300)).toEqual([170, 200, 220])
    expect(pixel(400, 599)).toEqual([170, 200, 220])

    // The band holds the route colour (the profile) and dark label strokes.
    let routeColoured = 0
    let labelInk = 0
    for (let y = 600; y < info.height; y += 1) {
      for (let x = 0; x < info.width; x += 1) {
        const [r, g, b] = pixel(x, y)
        if (r > 200 && g > 70 && g < 120 && b < 40) routeColoured += 1
        if (r < 120 && g < 120 && b < 130) labelInk += 1
      }
    }
    expect(routeColoured).toBeGreaterThan(500)
    expect(labelInk).toBeGreaterThan(100)
  })

  it('returns the map unchanged when the band cannot be drawn', async () => {
    const errorLog = vi.spyOn(logger, 'error').mockImplementation(() => {})
    try {
      const notAnImage = Buffer.from('not an image')
      expect(await addElevationBand(notAnImage, hillyRide(), null)).toBe(
        notAnImage
      )
      expect(errorLog).toHaveBeenCalledWith(
        expect.objectContaining({ err: expect.anything() })
      )
    } finally {
      errorLog.mockRestore()
    }
  })

  it('returns the map unchanged when the ride has no altitude', async () => {
    const map = await blankMap()
    expect(
      await addElevationBand(map, hillyRide({ metricPoints: [] }), null)
    ).toBe(map)
  })
})
