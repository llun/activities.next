import { resetHostConfigCacheForTests } from '@/lib/config/host'

import {
  getContentSecurityPolicy,
  getEmbedContentSecurityPolicy,
  resetContentSecurityPolicyCacheForTests
} from './csp'

// getContentSecurityPolicy and getProxyHostConfig each memoize, so a test that
// changes ACTIVITIES_HOST must clear BOTH caches to observe the effect.
const getSourcesFrom = (policy: string, name: string) =>
  policy
    .split(';')
    .map((directive) => directive.trim())
    .find((directive) => directive.startsWith(`${name} `))
    ?.split(/\s+/)
    .slice(1) ?? []

const getDirectiveSources = (name: string) =>
  getSourcesFrom(getContentSecurityPolicy(), name)

const getImageSources = () => getDirectiveSources('img-src')

describe('getContentSecurityPolicy img-src app origin', () => {
  const originalHost = process.env.ACTIVITIES_HOST
  const originalRemoteMedia = process.env.ACTIVITIES_ALLOW_REMOTE_MEDIA_DOMAINS

  beforeEach(() => {
    delete process.env.ACTIVITIES_ALLOW_REMOTE_MEDIA_DOMAINS
    resetHostConfigCacheForTests()
    resetContentSecurityPolicyCacheForTests()
  })

  afterEach(() => {
    if (originalHost === undefined) delete process.env.ACTIVITIES_HOST
    else process.env.ACTIVITIES_HOST = originalHost
    if (originalRemoteMedia === undefined) {
      delete process.env.ACTIVITIES_ALLOW_REMOTE_MEDIA_DOMAINS
    } else {
      process.env.ACTIVITIES_ALLOW_REMOTE_MEDIA_DOMAINS = originalRemoteMedia
    }
    resetHostConfigCacheForTests()
    resetContentSecurityPolicyCacheForTests()
  })

  it('allows the canonical app origin (https-normalized) for the absolute logo URL', () => {
    process.env.ACTIVITIES_HOST = 'app.example.com'
    process.env.ACTIVITIES_ALLOW_REMOTE_MEDIA_DOMAINS =
      '["https://media.example"]'
    resetHostConfigCacheForTests()
    resetContentSecurityPolicyCacheForTests()

    expect(getImageSources()).toContain('https://app.example.com')
  })

  it('does not name the app origin when remote media already lets it load', () => {
    process.env.ACTIVITIES_HOST = 'app.example.com'
    resetHostConfigCacheForTests()
    resetContentSecurityPolicyCacheForTests()

    expect(getImageSources()).toContain('https:')
    expect(getContentSecurityPolicy()).not.toContain('app.example.com')
  })

  it('omits the app origin when ACTIVITIES_HOST is unset', () => {
    delete process.env.ACTIVITIES_HOST
    resetHostConfigCacheForTests()
    resetContentSecurityPolicyCacheForTests()

    const imageSources = getImageSources()
    expect(imageSources).toContain("'self'")
    // The empty host yields no app-origin source (getCspSource('') === null), so
    // the host that the first test injects must not appear here.
    expect(imageSources).not.toContain('https://app.example.com')
  })
})

describe('getContentSecurityPolicy map providers', () => {
  const MAP_PROVIDER_ENV_KEYS = [
    'ACTIVITIES_FITNESS_MAP_PROVIDER',
    'ACTIVITIES_FITNESS_MAPBOX_ACCESS_TOKEN',
    'ACTIVITIES_FITNESS_APPLE_MAPS_TEAM_ID',
    'ACTIVITIES_FITNESS_APPLE_MAPS_KEY_ID',
    'ACTIVITIES_FITNESS_APPLE_MAPS_PRIVATE_KEY'
  ] as const
  const originalEnv = Object.fromEntries(
    MAP_PROVIDER_ENV_KEYS.map((key) => [key, process.env[key]])
  )

  const clearMapProviderEnv = () => {
    for (const key of MAP_PROVIDER_ENV_KEYS) delete process.env[key]
  }

  beforeEach(() => {
    clearMapProviderEnv()
    resetContentSecurityPolicyCacheForTests()
  })

  afterEach(() => {
    clearMapProviderEnv()
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value !== undefined) process.env[key] = value
    }
    resetContentSecurityPolicyCacheForTests()
  })

  const getEmbedDirectiveSources = (name: string) =>
    getSourcesFrom(getEmbedContentSecurityPolicy(), name)

  it('allows the keyless MapLibre + OpenFreeMap sources when Apple Maps is not configured', () => {
    resetContentSecurityPolicyCacheForTests()

    expect(getDirectiveSources('script-src')).toContain(
      'https://cdn.jsdelivr.net'
    )
    expect(getDirectiveSources('style-src')).toContain(
      'https://cdn.jsdelivr.net'
    )
    expect(getDirectiveSources('connect-src')).toContain(
      'https://tiles.openfreemap.org'
    )
    expect(getDirectiveSources('img-src')).toContain(
      'https://tiles.openfreemap.org'
    )
    expect(getContentSecurityPolicy()).not.toContain('mapbox.com')
  })

  it.each([
    [
      'a leftover Mapbox token',
      { ACTIVITIES_FITNESS_MAPBOX_ACCESS_TOKEN: 'pk.test-token' }
    ],
    [
      'the removed mapbox provider',
      {
        ACTIVITIES_FITNESS_MAP_PROVIDER: 'mapbox',
        ACTIVITIES_FITNESS_MAPBOX_ACCESS_TOKEN: 'sk.secret-token'
      }
    ]
  ])('falls back to the keyless free-map sources with %s', (_label, env) => {
    Object.assign(process.env, env)
    resetContentSecurityPolicyCacheForTests()

    expect(getDirectiveSources('script-src')).toContain(
      'https://cdn.jsdelivr.net'
    )
    expect(getDirectiveSources('connect-src')).toContain(
      'https://tiles.openfreemap.org'
    )
    expect(getContentSecurityPolicy()).not.toContain('mapbox.com')
  })

  it('allows the Apple MapKit JS sources in both the app and embed policies when Apple is configured', () => {
    process.env.ACTIVITIES_FITNESS_MAP_PROVIDER = 'apple'
    process.env.ACTIVITIES_FITNESS_APPLE_MAPS_TEAM_ID = 'TEAM123456'
    process.env.ACTIVITIES_FITNESS_APPLE_MAPS_KEY_ID = 'KEY1234567'
    process.env.ACTIVITIES_FITNESS_APPLE_MAPS_PRIVATE_KEY =
      '-----BEGIN PRIVATE KEY-----\\nkey\\n-----END PRIVATE KEY-----'
    resetContentSecurityPolicyCacheForTests()

    for (const getSources of [getDirectiveSources, getEmbedDirectiveSources]) {
      expect(getSources('script-src')).toEqual(
        expect.arrayContaining([
          'https://cdn.apple-mapkit.com',
          "'wasm-unsafe-eval'"
        ])
      )
      expect(getSources('style-src')).toContain('https://cdn.apple-mapkit.com')
      expect(getSources('connect-src')).toContain('https://*.apple-mapkit.com')
      expect(getSources('img-src')).toContain('https://*.apple-mapkit.com')
      expect(getSources('worker-src')).toEqual([
        "'self'",
        'blob:',
        'https://*.apple-mapkit.com'
      ])
      // The other providers' origins stay out of the policy.
      expect(getSources('script-src')).not.toContain('https://cdn.jsdelivr.net')
    }

    // No map provider adds a framing source: the only origin this app frames
    // is the fixed YouTube player host, and workers stay on worker-src.
    expect(getDirectiveSources('frame-src')).toEqual([
      'https://www.youtube-nocookie.com'
    ])
    expect(getContentSecurityPolicy()).not.toContain('child-src')
  })
})

describe('getContentSecurityPolicy frame-src', () => {
  beforeEach(() => {
    resetContentSecurityPolicyCacheForTests()
  })

  afterEach(() => {
    resetContentSecurityPolicyCacheForTests()
  })

  const getFrameSources = (policy: string) =>
    getSourcesFrom(policy, 'frame-src')

  // The click-to-play player in a link preview card is the only frame this app
  // renders, and it is always built on the cookie-light host — so that one
  // origin is the whole directive. `'self'` is deliberately absent: nothing in
  // the app frames itself.
  it('allows only the YouTube player host', () => {
    expect(getFrameSources(getContentSecurityPolicy())).toEqual([
      'https://www.youtube-nocookie.com'
    ])
  })

  it('allows the same single host for the embed policy', () => {
    expect(getFrameSources(getEmbedContentSecurityPolicy())).toEqual([
      'https://www.youtube-nocookie.com'
    ])
  })

  // frame-src is the directive that governs frames; child-src is its obsolete
  // fallback and adding it would only widen what worker-src already answers.
  it('does not fall back to child-src', () => {
    expect(getContentSecurityPolicy()).not.toContain('child-src')
    expect(getEmbedContentSecurityPolicy()).not.toContain('child-src')
  })
})

describe('getContentSecurityPolicy img-src youtube poster', () => {
  const originalRemoteMediaDomains =
    process.env.ACTIVITIES_ALLOW_REMOTE_MEDIA_DOMAINS

  beforeEach(() => {
    resetContentSecurityPolicyCacheForTests()
  })

  afterEach(() => {
    if (originalRemoteMediaDomains === undefined) {
      delete process.env.ACTIVITIES_ALLOW_REMOTE_MEDIA_DOMAINS
    } else {
      process.env.ACTIVITIES_ALLOW_REMOTE_MEDIA_DOMAINS =
        originalRemoteMediaDomains
    }
    resetContentSecurityPolicyCacheForTests()
  })

  it('allows the poster host by default', () => {
    expect(getImageSources()).toContain('https://i.ytimg.com')
  })

  // The poster is not federated media an operator is choosing to trust — it is
  // a fixed host belonging to a first-party feature — so narrowing the remote
  // media allowlist must not blank the thumbnail of every video card.
  it.each([
    {
      description: 'keeps the poster host when remote media is fully blocked',
      allowRemoteMediaDomains: '[]'
    },
    {
      description: 'keeps the poster host when remote media is narrowed',
      allowRemoteMediaDomains: JSON.stringify(['remote-cdn.example.com'])
    }
  ])('$description', ({ allowRemoteMediaDomains }) => {
    process.env.ACTIVITIES_ALLOW_REMOTE_MEDIA_DOMAINS = allowRemoteMediaDomains
    resetContentSecurityPolicyCacheForTests()

    const imageSources = getImageSources()
    expect(imageSources).toContain('https://i.ytimg.com')
    expect(imageSources).not.toContain('https:')
  })
})

const BLUESKY_VIDEO_SOURCES = [
  'https://video.bsky.app',
  'https://video.cdn.bsky.app'
]

describe('getContentSecurityPolicy connect-src Bluesky video', () => {
  const originalRemoteMediaDomains =
    process.env.ACTIVITIES_ALLOW_REMOTE_MEDIA_DOMAINS

  const getConnectSources = () => getDirectiveSources('connect-src')

  beforeEach(() => {
    resetContentSecurityPolicyCacheForTests()
  })

  afterEach(() => {
    if (originalRemoteMediaDomains === undefined) {
      delete process.env.ACTIVITIES_ALLOW_REMOTE_MEDIA_DOMAINS
    } else {
      process.env.ACTIVITIES_ALLOW_REMOTE_MEDIA_DOMAINS =
        originalRemoteMediaDomains
    }
    resetContentSecurityPolicyCacheForTests()
  })

  // hls.js fetches the playlist and its segments; the web UI plays nothing
  // from any other host, so connect-src gains that host and its CDN, never
  // https:.
  it('lets the page fetch the Bluesky video host and its CDN, and only them, by default', () => {
    delete process.env.ACTIVITIES_ALLOW_REMOTE_MEDIA_DOMAINS
    resetContentSecurityPolicyCacheForTests()

    const sources = getConnectSources()
    expect(sources).toContain('https://video.bsky.app')
    expect(sources).toContain('https://video.cdn.bsky.app')
    expect(sources).not.toContain('https:')
  })

  it.each([
    {
      description: 'leaves both out when remote media is fully blocked',
      allowRemoteMediaDomains: '[]',
      allowed: false
    },
    {
      description:
        'leaves both out when remote media is narrowed to other hosts',
      allowRemoteMediaDomains: JSON.stringify(['remote-cdn.example.com']),
      allowed: false
    },
    {
      description:
        'keeps both when remote media is narrowed by a wildcard over them',
      allowRemoteMediaDomains: JSON.stringify(['*.bsky.app']),
      allowed: true
    },
    {
      description: 'leaves both out for a wildcard over another domain',
      allowRemoteMediaDomains: JSON.stringify(['*.notbsky.app']),
      allowed: false
    },
    {
      description:
        'keeps both when only invalid entries fall back to any https: media',
      allowRemoteMediaDomains: JSON.stringify(['not a host']),
      allowed: true
    },
    {
      description:
        'leaves both out when remote media names the video host but not its CDN',
      allowRemoteMediaDomains: JSON.stringify([
        'remote-cdn.example.com',
        'video.bsky.app'
      ]),
      allowed: false
    },
    {
      description: 'keeps both when remote media names the host and its CDN',
      allowRemoteMediaDomains: JSON.stringify([
        'remote-cdn.example.com',
        'video.bsky.app',
        'video.cdn.bsky.app'
      ]),
      allowed: true
    }
  ])('$description', ({ allowRemoteMediaDomains, allowed }) => {
    process.env.ACTIVITIES_ALLOW_REMOTE_MEDIA_DOMAINS = allowRemoteMediaDomains
    resetContentSecurityPolicyCacheForTests()

    const videoSources = getConnectSources().filter((source) =>
      BLUESKY_VIDEO_SOURCES.includes(source)
    )
    expect(videoSources).toEqual(allowed ? BLUESKY_VIDEO_SOURCES : [])
  })

  // media-src stays exactly the remote media allowlist: naming the video host
  // does not also open its CDN there.
  it('never widens media-src past the allowlist', () => {
    process.env.ACTIVITIES_ALLOW_REMOTE_MEDIA_DOMAINS = JSON.stringify([
      'video.bsky.app'
    ])
    resetContentSecurityPolicyCacheForTests()

    const mediaSources = getDirectiveSources('media-src')
    expect(mediaSources).toContain('https://video.bsky.app')
    expect(mediaSources).not.toContain('https://video.cdn.bsky.app')
  })
})

describe('getContentSecurityPolicy frame-ancestors', () => {
  beforeEach(() => {
    resetContentSecurityPolicyCacheForTests()
  })

  afterEach(() => {
    resetContentSecurityPolicyCacheForTests()
  })

  const getFrameAncestors = (policy: string) =>
    policy
      .split(';')
      .map((directive) => directive.trim())
      .find((directive) => directive.startsWith('frame-ancestors '))
      ?.split(/\s+/)
      .slice(1) ?? []

  it("denies framing for the app policy (frame-ancestors 'none')", () => {
    expect(getFrameAncestors(getContentSecurityPolicy())).toEqual(["'none'"])
  })

  it('allows any embedder for the embed policy (frame-ancestors *)', () => {
    expect(getFrameAncestors(getEmbedContentSecurityPolicy())).toEqual(['*'])
  })

  it('only differs from the app policy in frame-ancestors', () => {
    const app = getContentSecurityPolicy().replace(
      "frame-ancestors 'none'",
      'frame-ancestors *'
    )
    expect(getEmbedContentSecurityPolicy()).toBe(app)
  })
})

describe('getContentSecurityPolicy nonce', () => {
  beforeEach(() => {
    resetContentSecurityPolicyCacheForTests()
  })

  afterEach(() => {
    resetContentSecurityPolicyCacheForTests()
  })

  it('puts the nonce and strict-dynamic in script-src and drops unsafe-inline', () => {
    const scriptSources = getSourcesFrom(
      getContentSecurityPolicy('test-nonce-value'),
      'script-src'
    )

    expect(scriptSources).toContain("'nonce-test-nonce-value'")
    expect(scriptSources).toContain("'strict-dynamic'")
    expect(scriptSources).not.toContain("'unsafe-inline'")
  })

  it('never allows unsafe-inline script, with or without a nonce', () => {
    expect(
      getSourcesFrom(getContentSecurityPolicy(), 'script-src')
    ).not.toContain("'unsafe-inline'")
    expect(
      getSourcesFrom(getContentSecurityPolicy('another-nonce'), 'script-src')
    ).not.toContain("'unsafe-inline'")
  })

  it('builds a different policy for each nonce', () => {
    const first = getContentSecurityPolicy('first-nonce')
    const second = getContentSecurityPolicy('second-nonce')

    expect(first).not.toBe(second)
    expect(first).toContain("'nonce-first-nonce'")
    expect(second).toContain("'nonce-second-nonce'")
    expect(first).not.toContain('second-nonce')
  })

  it('carries the nonce into the embed policy too', () => {
    const scriptSources = getSourcesFrom(
      getEmbedContentSecurityPolicy('embed-nonce'),
      'script-src'
    )

    expect(scriptSources).toContain("'nonce-embed-nonce'")
    expect(scriptSources).toContain("'strict-dynamic'")
    expect(scriptSources).not.toContain("'unsafe-inline'")
  })

  it('keeps unsafe-inline for styles, which the nonce does not cover', () => {
    expect(
      getSourcesFrom(getContentSecurityPolicy('style-nonce'), 'style-src')
    ).toContain("'unsafe-inline'")
  })
})
