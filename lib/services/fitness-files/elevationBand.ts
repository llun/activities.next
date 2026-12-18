import sharp from 'sharp'

import { ROUTE_COLOR } from '@/lib/fitness/routeColor'
import {
  formatCaptionDistance,
  getCaptionClimbingMeters
} from '@/lib/services/fitness-files/activityCaption'
import {
  type FitnessActivityData,
  haversineDistanceMeters
} from '@/lib/services/fitness-files/activityData'
import {
  type FitnessPrivacyLocation,
  getPrivacyVisibleRange
} from '@/lib/services/fitness-files/privacy'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

export interface ElevationProfilePoint {
  distanceMeters: number
  altitudeMeters: number
}

const MAX_PROFILE_POINTS = 300

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

const fromSamples = (
  samples: Array<{ distanceMeters?: number; altitude?: number }>,
  totalDistanceMeters: number
): ElevationProfilePoint[] => {
  const withAltitude = samples.filter((sample) => finite(sample.altitude))
  if (withAltitude.length < 2) return []

  const withDistance = withAltitude.filter((sample) =>
    finite(sample.distanceMeters)
  )
  // A file that records the distance on every sample places each altitude
  // where it was ridden; otherwise the samples are spread evenly, which is
  // right for a steady pace and close enough for a profile.
  if (withDistance.length === withAltitude.length) {
    return withDistance.map((sample) => ({
      distanceMeters: sample.distanceMeters as number,
      altitudeMeters: sample.altitude as number
    }))
  }

  const span = totalDistanceMeters > 0 ? totalDistanceMeters : 1
  return withAltitude.map((sample, index) => ({
    distanceMeters: (index / (withAltitude.length - 1)) * span,
    altitudeMeters: sample.altitude as number
  }))
}

const downsampleProfile = (
  points: ElevationProfilePoint[]
): ElevationProfilePoint[] => {
  if (points.length <= MAX_PROFILE_POINTS) return points
  const start = points[0].distanceMeters
  const end = points[points.length - 1].distanceMeters
  const width = (end - start) / MAX_PROFILE_POINTS
  if (!(width > 0)) return points.slice(0, MAX_PROFILE_POINTS)

  const buckets: Array<{ distance: number; altitude: number; count: number }> =
    []
  for (const point of points) {
    const index = Math.min(
      MAX_PROFILE_POINTS - 1,
      Math.floor((point.distanceMeters - start) / width)
    )
    const bucket = (buckets[index] ??= { distance: 0, altitude: 0, count: 0 })
    bucket.distance += point.distanceMeters
    bucket.altitude += point.altitudeMeters
    bucket.count += 1
  }
  return buckets
    .filter((bucket) => bucket && bucket.count > 0)
    .map((bucket) => ({
      distanceMeters: bucket.distance / bucket.count,
      altitudeMeters: bucket.altitude / bucket.count
    }))
}

type PrivacyLocations = FitnessPrivacyLocation | FitnessPrivacyLocation[] | null

// The visible stretch of a route its privacy zones trim, measured from its own
// first point. Only track points carry a position, so only they can say what
// a zone hides; the samples and series cannot, and are not read.
const getVisibleTrackProfile = (
  data: FitnessActivityData,
  first: number,
  last: number
): ElevationProfilePoint[] => {
  const visible = data.trackPoints.slice(first, last + 1)
  const points: ElevationProfilePoint[] = []
  let distance = 0
  visible.forEach((point, index) => {
    if (index > 0) {
      distance += haversineDistanceMeters(visible[index - 1], point)
    }
    const altitude = point.altitudeMeters ?? point.altitude
    if (finite(altitude)) {
      points.push({ distanceMeters: distance, altitudeMeters: altitude })
    }
  })
  return points
}

// Every recorded point of the profile, in distance order, before it is
// thinned for drawing. With privacy zones that trim the route, only the
// stretch the map shows: the band must not draw the climb out of a hidden
// home, or name its altitude as the highest point.
const getRecordedProfile = (
  data: FitnessActivityData,
  privacyLocations: PrivacyLocations = null
): { points: ElevationProfilePoint[]; trimmed: boolean } => {
  const range = getPrivacyVisibleRange(data.trackPoints, privacyLocations)
  const trimmed =
    data.trackPoints.length > 0 &&
    (!range ||
      range.firstVisibleIndex > 0 ||
      range.lastVisibleIndex < data.trackPoints.length - 1)
  if (trimmed) {
    const points = range
      ? getVisibleTrackProfile(
          data,
          range.firstVisibleIndex,
          range.lastVisibleIndex
        )
      : []
    return {
      points:
        points.length >= 2 &&
        points[points.length - 1].distanceMeters > points[0].distanceMeters
          ? points
          : [],
      trimmed
    }
  }
  return { points: getFullProfile(data), trimmed }
}

const getFullProfile = (data: FitnessActivityData): ElevationProfilePoint[] => {
  let points = fromSamples(data.metricPoints ?? [], data.totalDistanceMeters)
  if (points.length < 2) {
    points = fromSamples(
      data.trackPoints.map((point) => ({
        distanceMeters: point.distanceMeters,
        altitude: point.altitudeMeters ?? point.altitude
      })),
      data.totalDistanceMeters
    )
  }
  if (points.length < 2) {
    points = fromSamples(
      (data.altitudeSeries ?? data.elevationSeries ?? []).map((altitude) => ({
        altitude
      })),
      data.totalDistanceMeters
    )
  }

  const sorted = [...points].sort((a, b) => a.distanceMeters - b.distanceMeters)
  if (
    sorted.length < 2 ||
    !(sorted[sorted.length - 1].distanceMeters > sorted[0].distanceMeters)
  ) {
    return []
  }
  return sorted
}

/**
 * The ride's altitude along its distance, from the recorded samples: every
 * sample with an altitude (GPS or not), then the track points, then the stored
 * altitude series. Fewer than two points, or a distance that never moves,
 * means there is no profile to draw.
 */
export const getElevationProfile = (
  data: FitnessActivityData
): ElevationProfilePoint[] => downsampleProfile(getFullProfile(data))

// A stroke font for the band's labels, drawn as paths so the image needs no
// font on the server (the container image ships none). Each glyph sits in a
// box 4 units wide and 6 tall, baseline at y = 6; lowercase letters start at
// y = 2. Only the characters the labels use are defined.
const GLYPHS: Record<string, number[][]> = {
  '0': [[1, 0, 3, 0, 4, 1, 4, 5, 3, 6, 1, 6, 0, 5, 0, 1, 1, 0]],
  '1': [
    [1, 1, 2, 0, 2, 6],
    [1, 6, 3, 6]
  ],
  '2': [[0, 1, 1, 0, 3, 0, 4, 1, 4, 2, 0, 6, 4, 6]],
  '3': [[0, 0, 4, 0, 2, 2.5, 3, 2.5, 4, 3.5, 4, 5, 3, 6, 1, 6, 0, 5]],
  '4': [[3, 6, 3, 0, 0, 4, 4, 4]],
  '5': [[4, 0, 0, 0, 0, 2.5, 3, 2.5, 4, 3.5, 4, 5, 3, 6, 0, 6]],
  '6': [[3, 0, 1, 0, 0, 1, 0, 5, 1, 6, 3, 6, 4, 5, 4, 3.5, 3, 2.5, 0, 2.5]],
  '7': [[0, 0, 4, 0, 1.5, 6]],
  '8': [
    [1, 3, 0, 2, 0, 1, 1, 0, 3, 0, 4, 1, 4, 2, 3, 3, 1, 3],
    [1, 3, 0, 4, 0, 5, 1, 6, 3, 6, 4, 5, 4, 4, 3, 3]
  ],
  '9': [[1, 6, 3, 6, 4, 5, 4, 1, 3, 0, 1, 0, 0, 1, 0, 2.5, 1, 3.5, 4, 3.5]],
  k: [
    [0, 0, 0, 6],
    [4, 2, 0, 4.5],
    [1.5, 3.5, 4, 6]
  ],
  m: [
    [0, 6, 0, 2],
    [0, 3, 1, 2, 2, 3, 2, 6],
    [2, 3, 3, 2, 4, 3, 4, 6]
  ],
  a: [
    [0.5, 2, 3, 2, 4, 3, 4, 6],
    [4, 4, 1, 4, 0, 4.8, 0, 5.2, 1, 6, 3, 6, 4, 5]
  ],
  x: [
    [0, 2, 4, 6],
    [4, 2, 0, 6]
  ],
  '-': [[0.5, 3, 3.5, 3]],
  '.': [[0.5, 5.8, 0.5, 6]],
  '·': [[1, 3.9, 1, 4.1]],
  '↑': [
    [2, 6, 2, 0],
    [0, 2, 2, 0, 4, 2]
  ]
}

const GLYPH_ADVANCE = 5.5
const SPACE_ADVANCE = 4
// The dots are narrow, so "62.4" does not read as "62 . 4".
const NARROW_ADVANCE: Record<string, number> = { '.': 2.5, '·': 3.5 }

const advanceOf = (char: string) =>
  char === ' ' ? SPACE_ADVANCE : (NARROW_ADVANCE[char] ?? GLYPH_ADVANCE)

const textWidthUnits = (text: string) =>
  [...text].reduce((sum, char) => sum + advanceOf(char), 0) -
  (text.length > 0 ? 1.5 : 0)

const round = (value: number) => Math.round(value * 100) / 100

/** The label as one SVG path `d`, its top-left corner at (x, y). */
const textPathData = (text: string, x: number, y: number, unit: number) => {
  let cursor = 0
  const commands: string[] = []
  for (const char of text) {
    for (const stroke of GLYPHS[char] ?? []) {
      const points: string[] = []
      for (let index = 0; index < stroke.length; index += 2) {
        points.push(
          `${round(x + (cursor + stroke[index]) * unit)} ${round(y + stroke[index + 1] * unit)}`
        )
      }
      commands.push(`M${points.join('L')}`)
    }
    cursor += advanceOf(char)
  }
  return commands.join('')
}

const LABEL_COLOR = '#52525B'
const BAND_BACKGROUND = '#FFFFFF'
const BAND_RULE = '#E4E4E7'

export interface ElevationBandLabels {
  start: string
  middle: string
  end: string
}

export const getElevationBandLabels = (
  data: FitnessActivityData,
  profile: ElevationProfilePoint[],
  highestMeters = Math.max(...profile.map((point) => point.altitudeMeters)),
  { trimmed = false }: { trimmed?: boolean } = {}
): ElevationBandLabels => {
  const highest = Math.round(highestMeters)
  const climbing = getCaptionClimbingMeters(data)
  const middle =
    climbing !== null
      ? `↑ ${climbing} m · max ${highest} m`
      : `max ${highest} m`
  // A route the privacy zones trim gets no distance labels: the visible
  // stretch's length beside the caption's total would tell how much the zones
  // hide, and so roughly how wide they are.
  if (trimmed) return { start: '', middle, end: '' }
  const end =
    data.totalDistanceMeters > 0
      ? data.totalDistanceMeters
      : profile[profile.length - 1].distanceMeters
  return { start: '0 km', middle, end: formatCaptionDistance(end) }
}

/** The band as an SVG document, `width` by `height` pixels. */
export const renderElevationBandSvg = ({
  width,
  height,
  profile,
  labels
}: {
  width: number
  height: number
  profile: ElevationProfilePoint[]
  labels: ElevationBandLabels
}) => {
  const unit = (height * 0.13) / 6
  const labelHeight = unit * 6
  const padX = Math.max(8, Math.round(width * 0.02))
  const labelTop = height - Math.round(height * 0.08) - labelHeight
  const chartTop = Math.round(height * 0.1)
  const chartBottom = labelTop - Math.round(height * 0.08)

  const first = profile[0].distanceMeters
  const span = profile[profile.length - 1].distanceMeters - first
  const altitudes = profile.map((point) => point.altitudeMeters)
  const low = Math.min(...altitudes)
  const high = Math.max(...altitudes)
  // A flat ride is drawn as a line through the middle, not stretched to fill.
  const range = Math.max(high - low, 20)
  const middle = (high + low) / 2

  const xAt = (distance: number) => round(((distance - first) / span) * width)
  const yAt = (altitude: number) =>
    round(
      chartBottom -
        ((altitude - (middle - range / 2)) / range) * (chartBottom - chartTop)
    )

  const line = profile
    .map(
      (point, index) =>
        `${index === 0 ? 'M' : 'L'}${xAt(point.distanceMeters)} ${yAt(point.altitudeMeters)}`
    )
    .join('')
  const area = `${line}L${width} ${chartBottom}L0 ${chartBottom}Z`

  const strokeWidth = round(Math.max(2, width / 400))
  const labelStroke = round(Math.max(1.5, unit * 0.75))
  const middleWidth = textWidthUnits(labels.middle) * unit
  const endWidth = textWidthUnits(labels.end) * unit

  const labelPath = [
    textPathData(labels.start, padX, labelTop, unit),
    textPathData(labels.middle, (width - middleWidth) / 2, labelTop, unit),
    textPathData(labels.end, width - padX - endWidth, labelTop, unit)
  ].join('')

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="${width}" height="${height}" fill="${BAND_BACKGROUND}"/>`,
    `<path d="${area}" fill="${ROUTE_COLOR}" fill-opacity="0.18"/>`,
    `<path d="${line}" fill="none" stroke="${ROUTE_COLOR}" stroke-width="${strokeWidth}" stroke-linejoin="round" stroke-linecap="round"/>`,
    `<rect width="${width}" height="1" fill="${BAND_RULE}"/>`,
    `<path d="${labelPath}" fill="none" stroke="${LABEL_COLOR}" stroke-width="${labelStroke}" stroke-linejoin="round" stroke-linecap="round"/>`,
    '</svg>'
  ].join('')
}

/** The band's height for a map of this width. */
export const getElevationBandHeight = (width: number) =>
  Math.max(60, Math.round(width * 0.16))

/**
 * The route map with an elevation band under it: the profile, the distance at
 * each end, the climbing and the highest point. The band is part of the image
 * file, so every app that shows the post shows it. A ride with no altitude
 * profile gets the map back unchanged, and so does one whose band cannot be
 * drawn: the band only adds to the map, so it never costs the post its map.
 */
export const addElevationBand = async (
  mapImage: Buffer,
  data: FitnessActivityData,
  privacyLocations: PrivacyLocations
): Promise<Buffer> => {
  try {
    return await drawElevationBand(mapImage, data, privacyLocations)
  } catch (error) {
    logger.error({
      message: 'Failed to draw the elevation band; keeping the plain map',
      err: toLoggableError(error)
    })
    return mapImage
  }
}

/**
 * What the band draws: the thinned profile and its labels, or null when the
 * ride has no altitude profile.
 */
export const getElevationBand = (
  data: FitnessActivityData,
  privacyLocations: PrivacyLocations = null
): { profile: ElevationProfilePoint[]; labels: ElevationBandLabels } | null => {
  const { points: recorded, trimmed } = getRecordedProfile(
    data,
    privacyLocations
  )
  const profile = downsampleProfile(recorded)
  if (profile.length < 2) return null
  return {
    profile,
    // The highest point is read before thinning, which averages each stretch
    // and would shave the summit.
    labels: getElevationBandLabels(
      data,
      profile,
      // A loop, not a spread: a long recording can hold more samples
      // than a function call takes arguments.
      recorded.reduce(
        (highest, point) => Math.max(highest, point.altitudeMeters),
        -Infinity
      ),
      { trimmed }
    )
  }
}

const drawElevationBand = async (
  mapImage: Buffer,
  data: FitnessActivityData,
  privacyLocations: PrivacyLocations
): Promise<Buffer> => {
  const band = getElevationBand(data, privacyLocations)
  if (!band) return mapImage

  const { width, height } = await sharp(mapImage).metadata()
  if (!width || !height) return mapImage

  const bandHeight = getElevationBandHeight(width)
  const svg = renderElevationBandSvg({
    width,
    height: bandHeight,
    profile: band.profile,
    labels: band.labels
  })

  return sharp(mapImage)
    .extend({ bottom: bandHeight, background: BAND_BACKGROUND })
    .composite([{ input: Buffer.from(svg), top: height, left: 0 }])
    .png()
    .toBuffer()
}
