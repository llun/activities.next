'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import {
  SnapEntry,
  getMissingSnapRuns,
  getSnapKey,
  resolveLegs
} from '@/app/(timeline)/fitness/routes/planner/plannerLegs'
import type {
  PlannerPoint,
  PlannerRoute
} from '@/app/(timeline)/fitness/routes/planner/plannerState'
import { getFitnessRouteDirections, isNoRouteError } from '@/lib/client'
import { decodeLeg } from '@/lib/fitness/plannedRoute/geometry'
import type {
  PlannedRoutePoint,
  PlannedRouteSport
} from '@/lib/fitness/plannedRoute/types'

type Run = { points: PlannerPoint[]; keys: string[] }

/**
 * The geometry behind the planner's legs: snapped stretches (by
 * `getSnapKey`) and uploaded file stretches (by id), kept outside the undo
 * history so undo and redo never ask for a stretch again. Missing snapped
 * stretches are asked for in runs of consecutive legs.
 */
export const usePlannerLegs = ({
  route,
  routingEnabled,
  initial
}: {
  route: PlannerRoute
  routingEnabled: boolean
  initial?: {
    snaps: Map<string, SnapEntry>
    files: Map<string, PlannedRoutePoint[]>
  }
}) => {
  // Seeded once; later `initial` values are ignored.
  const [snaps] = useState(() => new Map(initial?.snaps))
  const [files] = useState(() => new Map(initial?.files))
  const inFlight = useRef(new Set<string>())
  const mounted = useRef(true)
  const [version, setVersion] = useState(0)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const bump = useCallback(() => {
    if (mounted.current) setVersion((current) => current + 1)
  }, [])

  const resolved = useMemo(
    () => resolveLegs(route, { snaps, files }),
    // `version` stands for the contents of the two maps.
    [route, snaps, files, version]
  )

  useEffect(() => {
    if (!routingEnabled) return

    const request = async (
      sport: PlannedRouteSport,
      run: Run
    ): Promise<void> => {
      try {
        const legs = await getFitnessRouteDirections({
          sport,
          points: run.points
        })
        if (!mounted.current) return
        run.keys.forEach((key, index) => {
          const points = legs[index] ? decodeLeg(legs[index]) : null
          snaps.set(
            key,
            points
              ? { status: 'ready', points }
              : { status: 'failed', reason: 'unavailable' }
          )
        })
      } catch (error) {
        if (!mounted.current) return
        if (run.keys.length > 1 && isNoRouteError(error)) {
          // One stretch without a road fails the whole run: ask leg by leg so
          // only that stretch is drawn as not snapped.
          for (let index = 0; index < run.keys.length; index += 1) {
            if (!mounted.current) return
            await request(sport, {
              points: [run.points[index], run.points[index + 1]],
              keys: [run.keys[index]]
            })
          }
          return
        }
        const reason = isNoRouteError(error) ? 'no-route' : 'unavailable'
        for (const key of run.keys) snaps.set(key, { status: 'failed', reason })
      } finally {
        for (const key of run.keys) inFlight.current.delete(key)
        bump()
      }
    }

    for (const run of getMissingSnapRuns(
      route,
      { snaps, files },
      inFlight.current
    )) {
      for (const key of run.keys) inFlight.current.add(key)
      void request(route.sport, run)
    }
  }, [route, routingEnabled, snaps, files, version, bump])

  const setSnap = useCallback(
    (key: string, points: PlannedRoutePoint[]) => {
      snaps.set(key, { status: 'ready', points })
      bump()
    },
    [snaps, bump]
  )

  const addFile = useCallback(
    (id: string, points: PlannedRoutePoint[]) => {
      files.set(id, points)
      bump()
    },
    [files, bump]
  )

  const retryFailed = useCallback(() => {
    route.legs.forEach((leg, index) => {
      if (leg.kind !== 'snapped') return
      const key = getSnapKey(
        route.sport,
        route.points[index],
        route.points[index + 1]
      )
      if (snaps.get(key)?.status === 'failed') snaps.delete(key)
    })
    bump()
  }, [route, snaps, bump])

  return {
    resolved,
    isPending: resolved.some((leg) => leg.state === 'pending'),
    failedCount: resolved.filter((leg) => leg.state === 'failed').length,
    setSnap,
    addFile,
    retryFailed
  }
}
