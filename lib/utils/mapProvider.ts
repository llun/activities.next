import {
  OPENFREEMAP_DARK_STYLE_URL,
  OPENFREEMAP_HEATMAP_STYLE_URL,
  OPENFREEMAP_STYLE_URL,
  loadMaplibreModule
} from '@/lib/utils/maplibre'

/**
 * The set of fitness map providers the app can render with. Owned here so the
 * map-provider config module can import the type without pulling in the browser
 * GL loaders. Apple Maps is a distinct, non-GL provider; OpenFreeMap (OSM)
 * renders through the MapLibre GL surface.
 */
export type PublicMapProvider = { type: 'apple' } | { type: 'osm' }

/**
 * Which basemap flavour a GL map should render. `outdoors` is the colourful
 * terrain style used by the region picker; `light` is the low-saturation basemap
 * used by the route heatmap result map so the coloured overlay stays legible.
 */
export type GlStyleVariant = 'outdoors' | 'light'

// The credit MapLibre GL's own attribution control adds ahead of the style's
// sources. A control built by hand (`new AttributionControl(...)`) only gets it
// as `customAttribution`.
const MAPLIBRE_CUSTOM_ATTRIBUTION =
  '<a href="https://maplibre.org/" target="_blank">MapLibre</a>'

export interface GlProviderOptions {
  loadModule: () => Promise<unknown>
  mapOptions: Record<string, unknown>
  label: 'OpenFreeMap'
  /**
   * The library's own credit, for a map that builds its attribution control by
   * hand: MapLibre's default control adds it, a control constructed directly
   * does not.
   */
  customAttribution?: string
}

/**
 * Resolve the GL engine + Map constructor options for a non-Apple provider. The
 * caller spreads the remaining Map constructor options (container/center/zoom/…)
 * around `mapOptions` itself, so only the style is set here.
 */
export const buildGlProviderOptions = (
  provider: Exclude<PublicMapProvider, { type: 'apple' }>,
  variant: GlStyleVariant,
  // The page is dark: every variant draws the provider's dark basemap.
  { dark = false }: { dark?: boolean } = {}
): GlProviderOptions => {
  return {
    loadModule: loadMaplibreModule,
    // MapLibre renders a flat mercator map by default; the light "positron"
    // style keeps the route overlay legible, while "bright" is used elsewhere.
    mapOptions: {
      style: dark
        ? OPENFREEMAP_DARK_STYLE_URL
        : variant === 'light'
          ? OPENFREEMAP_HEATMAP_STYLE_URL
          : OPENFREEMAP_STYLE_URL
    },
    label: 'OpenFreeMap',
    customAttribution: MAPLIBRE_CUSTOM_ATTRIBUTION
  }
}
