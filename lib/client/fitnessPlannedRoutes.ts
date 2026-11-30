import type {
  PlannedRouteDocument,
  PlannedRouteLeg,
  PlannedRouteSport
} from '@/lib/fitness/plannedRoute/types'
import type { PlannedRouteEntity } from '@/lib/services/fitness-planned-routes/entities'

import { ApiRequestError, throwApiError } from './http'

export interface CreateFitnessPlannedRouteInput {
  name: string
  description?: string | null
  sport: PlannedRouteSport
  route: PlannedRouteDocument
}

// Presence semantics, as on the PATCH route: an omitted field is left alone.
export type UpdateFitnessPlannedRouteInput =
  Partial<CreateFitnessPlannedRouteInput>

const routeUrl = (id: string) =>
  `/api/v1/fitness/routes/${encodeURIComponent(id)}`

const sendJson = (url: string, method: string, body?: unknown) =>
  fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  })

export const createFitnessPlannedRoute = async (
  input: CreateFitnessPlannedRouteInput
): Promise<PlannedRouteEntity> => {
  const response = await sendJson('/api/v1/fitness/routes', 'POST', input)
  if (!response.ok) await throwApiError(response, 'Failed to save the route.')
  return ((await response.json()) as { route: PlannedRouteEntity }).route
}

export const updateFitnessPlannedRoute = async (
  id: string,
  input: UpdateFitnessPlannedRouteInput
): Promise<PlannedRouteEntity> => {
  const response = await sendJson(routeUrl(id), 'PATCH', input)
  if (!response.ok) await throwApiError(response, 'Failed to save the route.')
  return ((await response.json()) as { route: PlannedRouteEntity }).route
}

export const deleteFitnessPlannedRoute = async (id: string): Promise<void> => {
  const response = await sendJson(routeUrl(id), 'DELETE')
  if (!response.ok) {
    await throwApiError(response, 'Failed to delete the route.')
  }
}

export const shareFitnessPlannedRoute = async (id: string): Promise<string> => {
  const response = await sendJson(`${routeUrl(id)}/share`, 'POST')
  if (!response.ok) await throwApiError(response, 'Failed to share the route.')
  return ((await response.json()) as { shareToken: string }).shareToken
}

export const unshareFitnessPlannedRoute = async (id: string): Promise<void> => {
  const response = await sendJson(`${routeUrl(id)}/share`, 'DELETE')
  if (!response.ok) {
    await throwApiError(response, 'Failed to stop sharing the route.')
  }
}

export const getFitnessRouteDirections = async ({
  sport,
  points
}: {
  sport: PlannedRouteSport
  points: { lat: number; lng: number }[]
}): Promise<PlannedRouteLeg[]> => {
  const response = await sendJson('/api/v1/fitness/routes/directions', 'POST', {
    sport,
    points
  })
  if (!response.ok) await throwApiError(response, 'Failed to snap the route.')
  return ((await response.json()) as { legs: PlannedRouteLeg[] }).legs
}

/** The directions route answers 422 when no road joins the points. */
export const isNoRouteError = (error: unknown): boolean =>
  error instanceof ApiRequestError && error.status === 422
