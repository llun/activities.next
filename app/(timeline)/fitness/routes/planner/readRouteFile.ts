import type {
  PlannerLeg,
  PlannerRoute
} from '@/app/(timeline)/fitness/routes/planner/plannerState'
import { haversineMeters } from '@/lib/fitness/cumulativeDistance'
import { getPointsDistanceMeters } from '@/lib/fitness/plannedRoute/geometry'
import {
  PLANNED_ROUTE_LIMITS,
  PlannedRoutePoint,
  PlannedRouteSport
} from '@/lib/fitness/plannedRoute/types'
import { simplifyPoints } from '@/lib/services/fitness-files/simplifyRoute'

export const ROUTE_FILE_MAX_BYTES = 20 * 1024 * 1024

export type RouteFileError =
  'too-large' | 'unsupported' | 'unreadable' | 'no-track' | 'too-long'

export type RouteFileResult =
  | { ok: true; name: string | null; points: PlannedRoutePoint[] }
  | { ok: false; error: RouteFileError }

const MAX_NAME_LENGTH = 255
const MIN_WAYPOINT_SPACING_METERS = 2000
const TARGET_LEG_COUNT = 20

const byName = (root: Element | Document, name: string) =>
  Array.from(root.getElementsByTagNameNS('*', name))

const childByName = (element: Element, name: string) =>
  Array.from(element.children).find((child) => child.localName === name)

const descendantText = (element: Element, name: string) =>
  byName(element, name)[0]?.textContent ?? null

const numberOrNaN = (value: string | null | undefined) =>
  value === null || value === undefined || value.trim() === ''
    ? NaN
    : Number(value)

const cleanName = (value: string | null | undefined) => {
  const name = value?.trim().slice(0, MAX_NAME_LENGTH).trim()
  return name ? name : null
}

type RawPoint = { lat: number; lng: number; elevation: number }

const readGpx = (doc: Document) => {
  const toRaw = (element: Element): RawPoint => ({
    lat: numberOrNaN(element.getAttribute('lat')),
    lng: numberOrNaN(element.getAttribute('lon')),
    elevation: numberOrNaN(descendantText(element, 'ele'))
  })
  const trackPoints = byName(doc, 'trkpt')
  const raw = (trackPoints.length > 0 ? trackPoints : byName(doc, 'rtept')).map(
    toRaw
  )
  const name =
    byName(doc, 'trk')
      .map((trk) => childByName(trk, 'name')?.textContent)
      .find(Boolean) ??
    byName(doc, 'metadata')
      .map((metadata) => childByName(metadata, 'name')?.textContent)
      .find(Boolean) ??
    byName(doc, 'rte')
      .map((rte) => childByName(rte, 'name')?.textContent)
      .find(Boolean)
  return { raw, name }
}

const readTcx = (doc: Document) => {
  const raw: RawPoint[] = []
  for (const trackpoint of byName(doc, 'Trackpoint')) {
    const position = byName(trackpoint, 'Position')[0]
    if (!position) continue
    const lat = descendantText(position, 'LatitudeDegrees')
    const lng = descendantText(position, 'LongitudeDegrees')
    if (lat === null || lng === null) continue
    raw.push({
      lat: numberOrNaN(lat),
      lng: numberOrNaN(lng),
      elevation: numberOrNaN(descendantText(trackpoint, 'AltitudeMeters'))
    })
  }
  const name = byName(doc, 'Course')
    .map((course) => childByName(course, 'Name')?.textContent)
    .find(Boolean)
  return { raw, name }
}

const cleanPoints = (raw: RawPoint[]): PlannedRoutePoint[] => {
  const points: PlannedRoutePoint[] = []
  for (const { lat, lng, elevation } of raw) {
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      Math.abs(lat) > 90 ||
      Math.abs(lng) > 180
    ) {
      continue
    }
    const previous = points[points.length - 1]
    if (previous && previous.lat === lat && previous.lng === lng) continue
    points.push({
      lat,
      lng,
      elevation:
        Number.isFinite(elevation) &&
        elevation >= PLANNED_ROUTE_LIMITS.minElevationMeters &&
        elevation <= PLANNED_ROUTE_LIMITS.maxElevationMeters
          ? elevation
          : null
    })
  }
  return points
}

export const parseRouteFile = (
  text: string,
  fileName: string
): RouteFileResult => {
  const extension = fileName.includes('.')
    ? fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase()
    : undefined
  if (extension !== 'gpx' && extension !== 'tcx') {
    return { ok: false, error: 'unsupported' }
  }

  let doc: Document
  try {
    doc = new DOMParser().parseFromString(text, 'application/xml')
  } catch {
    return { ok: false, error: 'unreadable' }
  }
  if (byName(doc, 'parsererror').length > 0) {
    return { ok: false, error: 'unreadable' }
  }

  const { raw, name } = extension === 'gpx' ? readGpx(doc) : readTcx(doc)
  let points = cleanPoints(raw)
  if (points.length < 2) return { ok: false, error: 'no-track' }

  // Each stretch repeats the point it shares with the next one, so leave room
  // for one repeat per inner waypoint (`buildRouteFromFile`).
  const maxPoints =
    PLANNED_ROUTE_LIMITS.maxRoutePoints -
    (PLANNED_ROUTE_LIMITS.maxWaypoints - 2)
  let tolerance = 2
  while (points.length > maxPoints) {
    points = simplifyPoints(points, tolerance)
    tolerance *= 2
  }
  if (
    getPointsDistanceMeters(points) > PLANNED_ROUTE_LIMITS.maxDistanceMeters
  ) {
    return { ok: false, error: 'too-long' }
  }
  return { ok: true, name: cleanName(name), points }
}

export const readRouteFile = async (file: File): Promise<RouteFileResult> => {
  if (file.size > ROUTE_FILE_MAX_BYTES) return { ok: false, error: 'too-large' }
  let text: string
  try {
    text = await file.text()
  } catch {
    return { ok: false, error: 'unreadable' }
  }
  return parseRouteFile(text, file.name)
}

export const buildRouteFromFile = (
  points: PlannedRoutePoint[],
  sport: PlannedRouteSport,
  idPrefix: string
): { route: PlannerRoute; files: Map<string, PlannedRoutePoint[]> } => {
  const last = points.length - 1
  const cumulative = [0]
  for (let index = 1; index <= last; index += 1) {
    cumulative.push(
      cumulative[index - 1] + haversineMeters(points[index - 1], points[index])
    )
  }
  const total = cumulative[last]
  const spacing = Math.max(
    MIN_WAYPOINT_SPACING_METERS,
    total / TARGET_LEG_COUNT
  )

  const waypointIndexes = [0]
  for (let index = 1; index < last; index += 1) {
    const start = waypointIndexes[waypointIndexes.length - 1]
    const farEnough =
      cumulative[index] - cumulative[start] >= spacing &&
      total - cumulative[index] >= spacing / 2
    const full = index - start + 1 >= PLANNED_ROUTE_LIMITS.maxLegPoints
    if (farEnough || full) waypointIndexes.push(index)
  }
  waypointIndexes.push(last)

  const files = new Map<string, PlannedRoutePoint[]>()
  const legs: PlannerLeg[] = []
  for (let leg = 0; leg < waypointIndexes.length - 1; leg += 1) {
    const id = `${idPrefix}-${leg}`
    files.set(
      id,
      points.slice(waypointIndexes[leg], waypointIndexes[leg + 1] + 1)
    )
    legs.push({ kind: 'file', id, reversed: false })
  }
  return {
    route: {
      sport,
      points: waypointIndexes.map((index) => ({
        lat: points[index].lat,
        lng: points[index].lng
      })),
      legs
    },
    files
  }
}

export const getRouteFileErrorMessage = (error: RouteFileError): string => {
  switch (error) {
    case 'too-large':
      return `This file is larger than ${ROUTE_FILE_MAX_BYTES / 1024 / 1024} MB.`
    case 'unsupported':
      return 'Only GPX and TCX files can be uploaded.'
    case 'unreadable':
      return 'This file could not be read.'
    case 'no-track':
      return 'This file has no route in it.'
    case 'too-long':
      return `This route is longer than ${(PLANNED_ROUTE_LIMITS.maxDistanceMeters / 1000).toLocaleString('en-US')} km.`
  }
}
