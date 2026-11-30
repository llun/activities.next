import { getRoutePoints } from '@/lib/fitness/plannedRoute/geometry'
import { PlannedRouteDocument } from '@/lib/fitness/plannedRoute/types'

const isLegalXmlChar = (char: string): boolean => {
  const code = char.charCodeAt(0)
  return code >= 0x20
    ? code !== 0xfffe && code !== 0xffff
    : code === 0x09 || code === 0x0a || code === 0x0d
}

const xmlText = (value: string): string =>
  Array.from(value)
    .filter(isLegalXmlChar)
    .join('')

    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')

export const buildPlannedRouteGpx = ({
  name,
  description,
  sport,
  doc
}: {
  name: string
  description?: string | null
  sport?: string | null
  doc: PlannedRouteDocument
}): string => {
  const points = getRoutePoints(doc)
    .map(({ lat, lng, elevation }) => {
      const ele =
        elevation === null || !Number.isFinite(elevation)
          ? ''
          : `<ele>${elevation.toFixed(1)}</ele>`
      return `<trkpt lat="${lat.toFixed(6)}" lon="${lng.toFixed(6)}">${ele}</trkpt>`
    })
    .join('')
  const metadata = description
    ? `<metadata><name>${xmlText(name)}</name><desc>${xmlText(description)}</desc></metadata>`
    : ''
  const type = sport ? `<type>${xmlText(sport)}</type>` : ''
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<gpx version="1.1" creator="activities.next" xmlns="http://www.topografix.com/GPX/1/1">' +
    `${metadata}<trk><name>${xmlText(name)}</name>${type}<trkseg>${points}</trkseg></trk></gpx>\n`
  )
}

export const getPlannedRouteGpxFileName = (name: string): string => {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '')
  return `${slug || 'route'}.gpx`
}
