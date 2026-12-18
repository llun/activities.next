import {
  MapProviderConfig,
  getMapProviderConfig,
  getPublicMapProvider
} from './mapProvider'

const APPLE_ENV = {
  ACTIVITIES_FITNESS_MAP_PROVIDER: 'apple',
  ACTIVITIES_FITNESS_APPLE_MAPS_TEAM_ID: 'TEAM123',
  ACTIVITIES_FITNESS_APPLE_MAPS_KEY_ID: 'KEY456',
  ACTIVITIES_FITNESS_APPLE_MAPS_PRIVATE_KEY: 'the-key'
}

describe('MapProvider config', () => {
  const originalEnv = process.env

  beforeEach(() => {
    process.env = { ...originalEnv }
    delete process.env.ACTIVITIES_FITNESS_MAP_PROVIDER
    delete process.env.ACTIVITIES_FITNESS_MAPBOX_ACCESS_TOKEN
    delete process.env.ACTIVITIES_FITNESS_APPLE_MAPS_TEAM_ID
    delete process.env.ACTIVITIES_FITNESS_APPLE_MAPS_KEY_ID
    delete process.env.ACTIVITIES_FITNESS_APPLE_MAPS_PRIVATE_KEY
  })

  afterEach(() => {
    process.env = originalEnv
  })

  describe('getMapProviderConfig', () => {
    it('resolves apple when the provider and all three credentials are set', () => {
      process.env.ACTIVITIES_FITNESS_MAP_PROVIDER = 'apple'
      process.env.ACTIVITIES_FITNESS_APPLE_MAPS_TEAM_ID = 'TEAM123'
      process.env.ACTIVITIES_FITNESS_APPLE_MAPS_KEY_ID = 'KEY456'
      process.env.ACTIVITIES_FITNESS_APPLE_MAPS_PRIVATE_KEY = 'apple-key'

      expect(getMapProviderConfig()).toEqual({
        type: 'apple',
        teamId: 'TEAM123',
        keyId: 'KEY456',
        privateKey: 'apple-key'
      })
    })

    it.each([
      ['team id', 'ACTIVITIES_FITNESS_APPLE_MAPS_TEAM_ID'],
      ['key id', 'ACTIVITIES_FITNESS_APPLE_MAPS_KEY_ID'],
      ['private key', 'ACTIVITIES_FITNESS_APPLE_MAPS_PRIVATE_KEY']
    ])(
      'falls back to osm when apple is missing its %s',
      (_label, missingKey) => {
        process.env.ACTIVITIES_FITNESS_MAP_PROVIDER = 'apple'
        process.env.ACTIVITIES_FITNESS_APPLE_MAPS_TEAM_ID = 'TEAM123'
        process.env.ACTIVITIES_FITNESS_APPLE_MAPS_KEY_ID = 'KEY456'
        process.env.ACTIVITIES_FITNESS_APPLE_MAPS_PRIVATE_KEY = 'apple-key'
        delete process.env[missingKey]

        expect(getMapProviderConfig()).toEqual({ type: 'osm' })
      }
    )

    it('treats whitespace-only apple credentials as unset', () => {
      process.env.ACTIVITIES_FITNESS_MAP_PROVIDER = 'apple'
      process.env.ACTIVITIES_FITNESS_APPLE_MAPS_TEAM_ID = 'TEAM123'
      process.env.ACTIVITIES_FITNESS_APPLE_MAPS_KEY_ID = '   '
      process.env.ACTIVITIES_FITNESS_APPLE_MAPS_PRIVATE_KEY = 'apple-key'

      expect(getMapProviderConfig()).toEqual({ type: 'osm' })
    })

    it('normalizes a single-line escaped PEM into a multi-line key', () => {
      process.env.ACTIVITIES_FITNESS_MAP_PROVIDER = 'apple'
      process.env.ACTIVITIES_FITNESS_APPLE_MAPS_TEAM_ID = 'TEAM123'
      process.env.ACTIVITIES_FITNESS_APPLE_MAPS_KEY_ID = 'KEY456'
      process.env.ACTIVITIES_FITNESS_APPLE_MAPS_PRIVATE_KEY =
        '-----BEGIN PRIVATE KEY-----\\nabc\\ndef\\n-----END PRIVATE KEY-----'

      const config = getMapProviderConfig()
      expect(config).toEqual({
        type: 'apple',
        teamId: 'TEAM123',
        keyId: 'KEY456',
        privateKey:
          '-----BEGIN PRIVATE KEY-----\nabc\ndef\n-----END PRIVATE KEY-----'
      })
    })

    it.each([
      ['the removed mapbox provider with a token', 'mapbox', 'pk.public-token'],
      ['the removed mapbox provider without a token', 'mapbox', undefined],
      ['a stray token and an unset provider', undefined, 'pk.public-token'],
      ['a stray token and an unknown provider', 'martian-maps', 'sk.secret'],
      ['an osm provider and a stray token', 'osm', 'pk.public-token'],
      ['an unset provider', undefined, undefined],
      ['an unknown provider', 'martian-maps', undefined]
    ])('falls back to osm with %s', (_label, providerValue, token) => {
      if (providerValue !== undefined) {
        process.env.ACTIVITIES_FITNESS_MAP_PROVIDER = providerValue
      }
      if (token !== undefined) {
        process.env.ACTIVITIES_FITNESS_MAPBOX_ACCESS_TOKEN = token
      }

      expect(getMapProviderConfig()).toEqual({ type: 'osm' })
      expect(getPublicMapProvider()).toEqual({ type: 'osm' })
    })
  })

  describe('getPublicMapProvider', () => {
    it('derives an apple public descriptor without credentials', () => {
      Object.assign(process.env, APPLE_ENV)

      expect(getPublicMapProvider()).toEqual({ type: 'apple' })
    })

    it('returns osm for the osm provider', () => {
      process.env.ACTIVITIES_FITNESS_MAP_PROVIDER = 'osm'

      expect(getPublicMapProvider()).toEqual({ type: 'osm' })
    })
  })
})

// Type-level assertion that the union is exported and usable by consumers.
const _typeCheck: MapProviderConfig = { type: 'osm' }
void _typeCheck
