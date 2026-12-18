import type { PublicMapProvider } from '@/lib/utils/mapProvider'

// Re-exported so consumers can import the public descriptor type alongside the
// config getters without reaching into the browser GL loader module. The import
// above is type-only and erased at compile time, keeping this module safe for
// the Edge/CSP bundle.
export type { PublicMapProvider }

/**
 * Fully resolved, server-side map provider configuration. Unlike
 * {@link PublicMapProvider} this carries the secret credentials (Apple Maps
 * signing key) and must never be sent to the browser.
 */
export type MapProviderConfig =
  | { type: 'apple'; teamId: string; keyId: string; privateKey: string }
  | { type: 'osm' }

const readTrimmed = (key: string): string => (process.env[key] ?? '').trim()

/**
 * Resolve the active fitness map provider from the environment.
 *
 * `ACTIVITIES_FITNESS_MAP_PROVIDER` selects the backend explicitly (`apple` or
 * `osm`). When Apple Maps is missing its required credentials the resolver falls
 * back to keyless OpenStreetMap so the app keeps rendering maps. An unset or
 * unknown value (including the removed `mapbox`, whose token variable is now
 * ignored) also resolves to OSM.
 */
export const getMapProviderConfig = (): MapProviderConfig => {
  const provider = readTrimmed('ACTIVITIES_FITNESS_MAP_PROVIDER')

  if (provider === 'apple') {
    const teamId = readTrimmed('ACTIVITIES_FITNESS_APPLE_MAPS_TEAM_ID')
    const keyId = readTrimmed('ACTIVITIES_FITNESS_APPLE_MAPS_KEY_ID')
    const privateKey = readTrimmed('ACTIVITIES_FITNESS_APPLE_MAPS_PRIVATE_KEY')
    if (teamId && keyId && privateKey) {
      return {
        type: 'apple',
        teamId,
        keyId,
        // Accept a single-line, `\n`-escaped PEM from the environment and expand
        // it back into a real multi-line key.
        privateKey: privateKey.replace(/\\n/g, '\n')
      }
    }
    return { type: 'osm' }
  }

  // `osm`, unset or unknown (including the removed `mapbox`).
  return { type: 'osm' }
}

/**
 * Derive the client-safe map descriptor from {@link getMapProviderConfig}.
 * Apple resolves to the credential-free `{ type: 'apple' }` marker.
 */
export const getPublicMapProvider = (): PublicMapProvider =>
  getMapProviderConfig().type === 'apple' ? { type: 'apple' } : { type: 'osm' }
