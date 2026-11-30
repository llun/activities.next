import { decodePreviewPolyline } from '@/lib/fitness/plannedRoute/geometry'

const WIDTH = 72
const HEIGHT = 52
const PADDING = 6

// Longitude is shrunk by the cosine of the middle latitude, so the outline keeps
// the route's real proportions; one scale for both axes, centred in the box.
const buildOutlinePath = (points: { lat: number; lng: number }[]) => {
  const lats = points.map((point) => point.lat)
  const lngs = points.map((point) => point.lng)
  const minLat = Math.min(...lats)
  const maxLat = Math.max(...lats)
  const minLng = Math.min(...lngs)
  const cos = Math.cos((((minLat + maxLat) / 2) * Math.PI) / 180)
  const width = (Math.max(...lngs) - minLng) * cos
  const height = maxLat - minLat
  const fit = Math.min(
    width > 0 ? (WIDTH - PADDING * 2) / width : Infinity,
    height > 0 ? (HEIGHT - PADDING * 2) / height : Infinity
  )
  // Every point in one place: draw it as a dot in the middle.
  const scale = Number.isFinite(fit) ? fit : 0
  const offsetX = (WIDTH - width * scale) / 2
  const offsetY = (HEIGHT - height * scale) / 2
  return points
    .map((point, index) => {
      const x = (point.lng - minLng) * cos * scale + offsetX
      const y = (maxLat - point.lat) * scale + offsetY
      return `${index === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`
    })
    .join('')
}

/** A saved route's shape, drawn from its preview polyline, for a list row. */
export const RouteOutline = ({
  polyline,
  className
}: {
  polyline: string
  className?: string
}) => {
  const points = decodePreviewPolyline(polyline)
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      className={className}
    >
      {points.length >= 2 ? (
        <path
          d={buildOutlinePath(points)}
          fill="none"
          strokeWidth="2"
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
          className="stroke-primary"
        />
      ) : null}
    </svg>
  )
}
