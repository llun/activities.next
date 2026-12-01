/**
 * Google Encoded Polyline Algorithm Format encoder.
 *
 * Used to compress route geometry into the compact overlays the static map APIs
 * accept — the Mapbox Static Images API `path(...)` overlay and the Apple Maps
 * Snapshots `overlays[].points` value — so many route vertices fit inside each
 * provider's URL-length limit. Precision 5 (1e5) is the default both providers
 * expect for encoded polyline overlays.
 *
 * https://developers.google.com/maps/documentation/utilities/polylinealgorithm
 */

interface LatLng {
  lat: number
  lng: number
}

const encodeSignedNumber = (value: number): string => {
  // Left-shift by one bit, then invert if negative (zig-zag encoding). The
  // values here (coordinate * 1e5) stay well within 32-bit range.
  let shifted = value << 1
  if (value < 0) {
    shifted = ~shifted
  }

  let result = ''
  while (shifted >= 0x20) {
    result += String.fromCharCode((0x20 | (shifted & 0x1f)) + 63)
    shifted >>= 5
  }
  result += String.fromCharCode(shifted + 63)
  return result
}

export const encodePolyline = (points: LatLng[], precision = 5): string => {
  const factor = 10 ** precision
  let previousLat = 0
  let previousLng = 0
  let result = ''

  for (const point of points) {
    const lat = Math.round(point.lat * factor)
    const lng = Math.round(point.lng * factor)
    result += encodeSignedNumber(lat - previousLat)
    result += encodeSignedNumber(lng - previousLng)
    previousLat = lat
    previousLng = lng
  }

  return result
}

/**
 * Inverse of {@link encodePolyline}. Returns null for malformed input (a
 * character outside the polyline alphabet, a truncated number or a latitude
 * without a longitude, a coordinate off the globe, or more than `maxPoints`
 * points). An empty string decodes to no points.
 */
export const decodePolyline = (
  encoded: string,
  precision = 5,
  maxPoints = Infinity
): LatLng[] | null => {
  const factor = 10 ** precision
  const points: LatLng[] = []
  let index = 0
  let lat = 0
  let lng = 0

  const readValue = (): number | null => {
    let shift = 0
    let result = 0
    let byte: number
    do {
      if (index >= encoded.length || shift > 30) return null
      const code = encoded.charCodeAt(index++)
      if (code < 63 || code > 126) return null
      byte = code - 63
      result |= (byte & 0x1f) << shift
      shift += 5
    } while (byte >= 0x20)
    return result & 1 ? ~(result >> 1) : result >> 1
  }

  while (index < encoded.length) {
    const dLat = readValue()
    const dLng = readValue()
    if (dLat === null || dLng === null) return null
    lat += dLat
    lng += dLng
    const point = { lat: lat / factor, lng: lng / factor }
    if (
      point.lat < -90 ||
      point.lat > 90 ||
      point.lng < -180 ||
      point.lng > 180 ||
      points.length >= maxPoints
    ) {
      return null
    }
    points.push(point)
  }

  return points
}

/**
 * How many points an encoded polyline holds, without decoding it: every number
 * ends on a character without the continuation bit, and a point is two
 * numbers. Exact for a line `decodePolyline` accepts.
 */
export const countPolylinePoints = (encoded: string): number => {
  let numbers = 0
  for (let index = 0; index < encoded.length; index += 1) {
    if (encoded.charCodeAt(index) - 63 < 0x20) numbers += 1
  }
  return numbers / 2
}
