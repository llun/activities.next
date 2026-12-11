'use client'

import { FC, useMemo, useState } from 'react'

import { PlannedRouteMap } from '@/lib/components/fitness/PlannedRouteMap'
import { PlannedRouteMapKit } from '@/lib/components/fitness/PlannedRouteMapKit'
import type { PlannedRouteMapProps } from '@/lib/components/fitness/plannedRouteMapTypes'
import { Alert } from '@/lib/components/surface/Alert'
import { useIsDarkTheme } from '@/lib/components/theme/useIsDarkTheme'
import {
  type PublicMapProvider,
  buildGlProviderOptions
} from '@/lib/utils/mapProvider'

/**
 * The planned route map on the server's own provider: Apple MapKit or GL. A map
 * that cannot load is replaced by a warning with Retry, which remounts it. There
 * is no fallback to another provider: the Content-Security-Policy allows only
 * the configured one.
 */
export const PlannedRouteMapView: FC<
  PlannedRouteMapProps & { mapProvider: PublicMapProvider }
> = ({ mapProvider, onUnavailable, ...props }) => {
  const [isUnavailable, setIsUnavailable] = useState(false)

  // Keyed on the descriptor's fields, not its identity, so an inline prop
  // literal does not hand the GL map a new provider every render.
  // A theme change redraws the map on the matching basemap.
  const isDark = useIsDarkTheme()
  const providerType = mapProvider.type
  const accessToken =
    mapProvider.type === 'mapbox' ? mapProvider.accessToken : undefined
  const glProvider = useMemo(
    () =>
      mapProvider.type === 'apple'
        ? null
        : buildGlProviderOptions(mapProvider, 'outdoors', {
            dark: isDark
          }),
    [providerType, accessToken, isDark]
  )

  if (isUnavailable) {
    return (
      <Alert
        tone="warning"
        title="The map could not be loaded"
        className={props.className}
        // The alert replaced the map, so this mounts a fresh one.
        onRetry={() => setIsUnavailable(false)}
      />
    )
  }

  const handleUnavailable = () => {
    setIsUnavailable(true)
    onUnavailable?.()
  }

  return glProvider ? (
    <PlannedRouteMap
      // The map reads its provider once, when it is built: a theme change
      // (also the one hydration brings on a dark page) builds it again on
      // the new style, framed as on first load.
      key={isDark ? 'dark' : 'light'}
      {...props}
      glProvider={glProvider}
      onUnavailable={handleUnavailable}
    />
  ) : (
    <PlannedRouteMapKit {...props} onUnavailable={handleUnavailable} />
  )
}
