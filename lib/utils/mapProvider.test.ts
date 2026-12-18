import { describe, expect, it } from 'vitest'

import { GlStyleVariant, buildGlProviderOptions } from '@/lib/utils/mapProvider'
import {
  OPENFREEMAP_DARK_STYLE_URL,
  OPENFREEMAP_HEATMAP_STYLE_URL,
  OPENFREEMAP_STYLE_URL,
  loadMaplibreModule
} from '@/lib/utils/maplibre'

// What MapLibre's own default attribution control credits MapLibre with; the
// OpenFreeMap map builds its control by hand, which drops it unless it is passed.
const MAPLIBRE_CREDIT =
  '<a href="https://maplibre.org/" target="_blank">MapLibre</a>'

describe('buildGlProviderOptions', () => {
  it.each(['outdoors', 'light'] as const)(
    'draws the dark basemap for osm + %s on a dark page',
    (variant) => {
      expect(
        buildGlProviderOptions({ type: 'osm' }, variant, { dark: true })
          .mapOptions.style
      ).toBe(OPENFREEMAP_DARK_STYLE_URL)
    }
  )

  it.each([
    ['outdoors', OPENFREEMAP_STYLE_URL],
    ['light', OPENFREEMAP_HEATMAP_STYLE_URL]
  ] as [GlStyleVariant, string][])(
    'resolves the MapLibre engine and style for osm + %s',
    (variant, expectedStyle) => {
      const options = buildGlProviderOptions({ type: 'osm' }, variant)

      expect(options.loadModule).toBe(loadMaplibreModule)
      expect(options.mapOptions).toEqual({ style: expectedStyle })
      expect(options.label).toBe('OpenFreeMap')
      // MapLibre credits itself.
      expect(options.customAttribution).toBe(MAPLIBRE_CREDIT)
    }
  )
})
