'use client'

import { RefObject, useEffect, useRef } from 'react'

import {
  type MapKitMapSurface,
  mapkitColorScheme
} from '@/lib/components/fitness/mapkitSurface'
import { useIsDarkTheme } from '@/lib/components/theme/useIsDarkTheme'

/**
 * The colour scheme an Apple map draws in, following the page's theme. Pass the
 * returned ref's value as `colorScheme` when the map is created; a theme change
 * later sets it on the live map, so the map keeps its view and overlays.
 * Call it before the effect that creates the map, so the ref is current there.
 */
export const useMapKitColorScheme = (
  mapRef: RefObject<MapKitMapSurface | null>
) => {
  const isDark = useIsDarkTheme()
  const schemeRef = useRef(mapkitColorScheme(isDark))
  useEffect(() => {
    schemeRef.current = mapkitColorScheme(isDark)
    if (mapRef.current) mapRef.current.colorScheme = schemeRef.current
  }, [isDark, mapRef])
  return schemeRef
}
