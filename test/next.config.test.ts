import fs from 'fs'
import os from 'os'
import path from 'path'

import {
  STATS_CARD_FONT_DIR,
  statsCardFontFiles
} from '@/lib/services/bluesky/statsCardFonts'
import nextConfig from '@/next.config'
import packageJson from '@/package.json'

import { setNodeEnv } from './next.config.testUtils'

const loadNextConfig = async () => {
  vi.resetModules()
  return import('@/next.config')
}

describe('next config runtime isolation', () => {
  const originalCwd = process.cwd()
  const originalEnv = {
    ACTIVITIES_ALLOW_MEDIA_DOMAINS: process.env.ACTIVITIES_ALLOW_MEDIA_DOMAINS,
    ACTIVITIES_ALLOW_REMOTE_MEDIA_DOMAINS:
      process.env.ACTIVITIES_ALLOW_REMOTE_MEDIA_DOMAINS,
    ACTIVITIES_BLUESKY_OAUTH_PRIVATE_KEYS:
      process.env.ACTIVITIES_BLUESKY_OAUTH_PRIVATE_KEYS,
    ACTIVITIES_BLUESKY_PDS: process.env.ACTIVITIES_BLUESKY_PDS,
    ACTIVITIES_EMAIL: process.env.ACTIVITIES_EMAIL,
    ACTIVITIES_EMAIL_TYPE: process.env.ACTIVITIES_EMAIL_TYPE,
    ACTIVITIES_GALLERY_GBIF_ENDPOINT:
      process.env.ACTIVITIES_GALLERY_GBIF_ENDPOINT,
    ACTIVITIES_GALLERY_NOMINATIM_ENDPOINT:
      process.env.ACTIVITIES_GALLERY_NOMINATIM_ENDPOINT,
    ACTIVITIES_GALLERY_SUBJECTS_MODEL:
      process.env.ACTIVITIES_GALLERY_SUBJECTS_MODEL,
    ACTIVITIES_HOST: process.env.ACTIVITIES_HOST,
    ACTIVITIES_PHOTO_MASK_MODEL_BASE_URL:
      process.env.ACTIVITIES_PHOTO_MASK_MODEL_BASE_URL,
    ACTIVITIES_SEARCH_EMBEDDINGS_ALLOW_PRIVATE_ENDPOINT:
      process.env.ACTIVITIES_SEARCH_EMBEDDINGS_ALLOW_PRIVATE_ENDPOINT,
    ACTIVITIES_SEARCH_EMBEDDINGS_API_KEY:
      process.env.ACTIVITIES_SEARCH_EMBEDDINGS_API_KEY,
    ACTIVITIES_SEARCH_EMBEDDINGS_DIMENSIONS:
      process.env.ACTIVITIES_SEARCH_EMBEDDINGS_DIMENSIONS,
    ACTIVITIES_SEARCH_EMBEDDINGS_ENDPOINT:
      process.env.ACTIVITIES_SEARCH_EMBEDDINGS_ENDPOINT,
    ACTIVITIES_SEARCH_EMBEDDINGS_MODEL:
      process.env.ACTIVITIES_SEARCH_EMBEDDINGS_MODEL,
    ACTIVITIES_SEARCH_EMBEDDINGS_PROVIDER:
      process.env.ACTIVITIES_SEARCH_EMBEDDINGS_PROVIDER,
    ACTIVITIES_TRUST_PROXY_IP_HEADER:
      process.env.ACTIVITIES_TRUST_PROXY_IP_HEADER,
    ACTIVITIES_TRUST_PROXY_IP_HEADERS:
      process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS,
    ACTIVITIES_WEB_VITALS_MAX_REPORTS_PER_MINUTE:
      process.env.ACTIVITIES_WEB_VITALS_MAX_REPORTS_PER_MINUTE,
    ACTIVITIES_WEB_VITALS_SAMPLE_RATE:
      process.env.ACTIVITIES_WEB_VITALS_SAMPLE_RATE,
    NODE_ENV: process.env.NODE_ENV
  }

  let tempDirectory: string

  beforeEach(() => {
    tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'activities-next-'))
    process.chdir(tempDirectory)
    process.env.ACTIVITIES_ALLOW_MEDIA_DOMAINS = 'not-json'
    process.env.ACTIVITIES_ALLOW_REMOTE_MEDIA_DOMAINS = 'not-json'
    delete process.env.ACTIVITIES_EMAIL
    delete process.env.ACTIVITIES_EMAIL_TYPE
    // Gallery lookups are server-side only: even invalid values must not reach
    // the next config, its CSP or its image patterns.
    process.env.ACTIVITIES_GALLERY_GBIF_ENDPOINT = 'not a url'
    process.env.ACTIVITIES_GALLERY_NOMINATIM_ENDPOINT = 'http://10.0.0.1'
    process.env.ACTIVITIES_GALLERY_SUBJECTS_MODEL = 'x'
    process.env.ACTIVITIES_HOST = 'build-host-should-not-be-used.example.com'
    // The photo editor's model origins reach the CSP at request time only.
    process.env.ACTIVITIES_PHOTO_MASK_MODEL_BASE_URL =
      'https://build-model-should-not-be-used.example.com/'
    // Semantic search embeddings are server-side runtime config only.
    process.env.ACTIVITIES_SEARCH_EMBEDDINGS_PROVIDER = 'unknown-provider'
    process.env.ACTIVITIES_SEARCH_EMBEDDINGS_ENDPOINT = 'not-a-url'
    process.env.ACTIVITIES_SEARCH_EMBEDDINGS_API_KEY = 'placeholder-key'
    process.env.ACTIVITIES_SEARCH_EMBEDDINGS_MODEL = 'placeholder-model'
    process.env.ACTIVITIES_SEARCH_EMBEDDINGS_DIMENSIONS = 'not-a-number'
    process.env.ACTIVITIES_SEARCH_EMBEDDINGS_ALLOW_PRIVATE_ENDPOINT = 'invalid'
    // Client IP header trust is read per request; an invalid pinned header
    // must not fail the build or reach the next config.
    process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS = 'true'
    process.env.ACTIVITIES_TRUST_PROXY_IP_HEADER = 'not-a-header'
    // Web Vitals sampling is read per request by the layout and the endpoint.
    process.env.ACTIVITIES_WEB_VITALS_SAMPLE_RATE = '0.987654'
    process.env.ACTIVITIES_WEB_VITALS_MAX_REPORTS_PER_MINUTE = '4321'
    setNodeEnv('production')
    fs.writeFileSync(
      path.join(tempDirectory, 'config.json'),
      JSON.stringify({
        host: 'file-host-should-not-be-used.example.com',
        trustedHosts: ['file-edge-should-not-be-used.example.com']
      })
    )
  })

  afterEach(() => {
    process.chdir(originalCwd)
    fs.rmSync(tempDirectory, { force: true, recursive: true })
    vi.resetModules()

    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })

  it('does not read deployment config while loading next config', async () => {
    const { default: loadedNextConfig } = await loadNextConfig()

    expect(loadedNextConfig.env).toEqual({
      NEXT_PUBLIC_BUILD_VERSION: packageJson.version
    })
    expect(loadedNextConfig.allowedDevOrigins).toBeUndefined()
    expect(loadedNextConfig.images?.remotePatterns).toEqual([
      {
        protocol: 'https',
        hostname: '**'
      }
    ])
  })

  it.each([
    ['missing', undefined],
    ['invalid', 'http://not-https.example.com/models'],
    ['set to a custom origin', 'https://build-model.example.com/models/']
  ])(
    'does not consume the photo editor model config when it is %s',
    async (_, value) => {
      if (value === undefined) {
        delete process.env.ACTIVITIES_PHOTO_MASK_MODEL_BASE_URL
      } else {
        process.env.ACTIVITIES_PHOTO_MASK_MODEL_BASE_URL = value
      }

      const { default: loadedNextConfig } = await loadNextConfig()
      const staticHeaders = JSON.stringify(
        (await loadedNextConfig.headers?.()) ?? []
      )

      expect(loadedNextConfig.env).toEqual({
        NEXT_PUBLIC_BUILD_VERSION: packageJson.version
      })
      expect(staticHeaders).not.toContain('Content-Security-Policy')
      expect(staticHeaders).not.toContain('wasm-unsafe-eval')
      expect(staticHeaders).not.toContain('hf.co')
      expect(staticHeaders).not.toContain('build-model')
    }
  )

  it.each([
    ['set', 'build-billing-value'],
    ['blank', '  '],
    ['missing', undefined]
  ])(
    'does not consume the billing and content check values when they are %s',
    async (_, value) => {
      vi.stubEnv('ACTIVITIES_BILLING_STRIPE_SECRET_KEY', value)
      vi.stubEnv('ACTIVITIES_BILLING_STRIPE_WEBHOOK_SECRET', value)
      vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_SHARED_MONTH', value)
      vi.stubEnv('ACTIVITIES_BILLING_STRIPE_PRICE_STORAGE_MONTH', value)
      vi.stubEnv('ACTIVITIES_CONTENT_CHECK_TEXT_API_KEY', value)
      vi.stubEnv('ACTIVITIES_CONTENT_CHECK_IMAGE_ENDPOINT', value)
      vi.stubEnv('ACTIVITIES_CONTENT_CHECK_HASH_ENDPOINT', value)
      try {
        const { default: loadedNextConfig } = await loadNextConfig()
        expect(loadedNextConfig.env).toEqual({
          NEXT_PUBLIC_BUILD_VERSION: packageJson.version
        })
        expect(
          JSON.stringify({
            ...loadedNextConfig,
            headers: await loadedNextConfig.headers?.()
          })
        ).not.toContain('build-billing-value')
      } finally {
        vi.unstubAllEnvs()
      }
    }
  )

  it.each([
    ['set', '{"kid":"build-key-kid","kty":"EC","d":"secret-d"}'],
    ['invalid', 'not-json'],
    ['missing', undefined]
  ])(
    'does not consume the Bluesky OAuth keys when they are %s',
    async (_, value) => {
      if (value === undefined) {
        delete process.env.ACTIVITIES_BLUESKY_OAUTH_PRIVATE_KEYS
      } else {
        process.env.ACTIVITIES_BLUESKY_OAUTH_PRIVATE_KEYS = value
      }

      const { default: loadedNextConfig } = await loadNextConfig()
      const serialized = JSON.stringify({
        ...loadedNextConfig,
        headers: await loadedNextConfig.headers?.(),
        rewrites: await loadedNextConfig.rewrites?.(),
        redirects: await loadedNextConfig.redirects?.()
      })

      expect(loadedNextConfig.env).toEqual({
        NEXT_PUBLIC_BUILD_VERSION: packageJson.version
      })
      expect(serialized).not.toContain('build-key-kid')
      expect(serialized).not.toContain('secret-d')
    }
  )

  it.each([
    [
      'set',
      JSON.stringify({
        'build-domain.example.com': {
          enabled: true,
          hostname: 'pds.build-domain.example.com',
          allowEmails: ['alice@example.com'],
          allowActors: ['alice@build-domain.example.com'],
          oauth: true,
          spaces: { enabled: true, allowDids: ['did:plc:buildspaces'] }
        }
      })
    ],
    [
      'set with an invalid spaces value',
      JSON.stringify({
        'build-domain.example.com': {
          enabled: true,
          hostname: 'pds.build-domain.example.com',
          spaces: 'did:plc:buildspaces'
        }
      })
    ],
    ['invalid', 'not-json'],
    ['missing', undefined]
  ])(
    'does not consume the Bluesky PDS config when it is %s',
    async (_, value) => {
      if (value === undefined) {
        delete process.env.ACTIVITIES_BLUESKY_PDS
      } else {
        process.env.ACTIVITIES_BLUESKY_PDS = value
      }

      const { default: loadedNextConfig } = await loadNextConfig()
      const serialized = JSON.stringify({
        ...loadedNextConfig,
        headers: await loadedNextConfig.headers?.(),
        rewrites: await loadedNextConfig.rewrites?.(),
        redirects: await loadedNextConfig.redirects?.()
      })

      expect(loadedNextConfig.env).toEqual({
        NEXT_PUBLIC_BUILD_VERSION: packageJson.version
      })
      expect(serialized).not.toContain('pds.build-domain.example.com')
      expect(serialized).not.toContain('did:plc:buildspaces')
    }
  )

  it.each([
    ['set', '0.5'],
    ['invalid', 'not-a-number'],
    ['missing', undefined]
  ])(
    'does not consume the Web Vitals sample rate when it is %s',
    async (_, value) => {
      if (value === undefined) {
        delete process.env.ACTIVITIES_WEB_VITALS_SAMPLE_RATE
      } else {
        process.env.ACTIVITIES_WEB_VITALS_SAMPLE_RATE = value
      }

      const { default: loadedNextConfig } = await loadNextConfig()
      const serialized = JSON.stringify({
        ...loadedNextConfig,
        headers: await loadedNextConfig.headers?.(),
        rewrites: await loadedNextConfig.rewrites?.(),
        redirects: await loadedNextConfig.redirects?.()
      })

      expect(loadedNextConfig.env).toEqual({
        NEXT_PUBLIC_BUILD_VERSION: packageJson.version
      })
      expect(serialized).not.toContain('0.987654')
      expect(serialized).not.toContain('4321')
      expect(serialized).not.toMatch(/web-?vitals/i)
    }
  )

  it('lets proxy handle trailing slashes per route', async () => {
    const { default: loadedNextConfig } = await loadNextConfig()

    expect(loadedNextConfig.skipTrailingSlashRedirect).toBe(true)
  })

  it.each([
    {
      description: 'email variables are absent',
      email: undefined,
      type: undefined
    },
    {
      description: 'email JSON is malformed',
      email: 'not-json',
      type: undefined
    },
    {
      description: 'the removed Lambda provider is selected through JSON',
      email: JSON.stringify({ type: 'lambda' }),
      type: undefined
    },
    {
      description: 'the removed Lambda provider is selected through variables',
      email: undefined,
      type: 'lambda'
    }
  ])(
    'does not consume runtime email config when $description',
    async ({ email, type }) => {
      if (email === undefined) {
        delete process.env.ACTIVITIES_EMAIL
      } else {
        process.env.ACTIVITIES_EMAIL = email
      }
      if (type === undefined) {
        delete process.env.ACTIVITIES_EMAIL_TYPE
      } else {
        process.env.ACTIVITIES_EMAIL_TYPE = type
      }

      const { default: loadedNextConfig } = await loadNextConfig()

      expect(loadedNextConfig.env).toEqual({
        NEXT_PUBLIC_BUILD_VERSION: packageJson.version
      })
      expect(loadedNextConfig.images?.remotePatterns).toEqual([
        {
          protocol: 'https',
          hostname: '**'
        }
      ])
    }
  )

  it('includes required standalone packages in outputFileTracingIncludes', async () => {
    const { default: loadedNextConfig } = await loadNextConfig()

    expect(
      loadedNextConfig.outputFileTracingIncludes?.['/api/v1/instance/route']
    ).toEqual(
      expect.arrayContaining([
        './node_modules/sharp/**/*',
        './node_modules/@img/**/*',
        './node_modules/@google-cloud/tasks/**/*'
      ])
    )
  })

  // The includes hang off one route (the standalone copy is the union of all
  // traces), so that route must exist, and no wider key may come back: a key
  // matching every route puts the included files in ~500 traces again.
  it('attaches the standalone includes to one existing route', async () => {
    const { default: loadedNextConfig } = await loadNextConfig()

    expect(
      Object.keys(loadedNextConfig.outputFileTracingIncludes ?? {})
    ).toEqual(['/api/v1/instance/route'])
    expect(
      fs.existsSync(path.join(originalCwd, 'app/api/v1/instance/route.ts'))
    ).toBe(true)
  })

  // The server never runs a migration (`yarn migrate` does, before the build),
  // so the migrations and their baseline SQL stay out of the standalone output.
  it('excludes the migrations from the standalone trace', async () => {
    const { default: loadedNextConfig } = await loadNextConfig()

    expect(loadedNextConfig.outputFileTracingExcludes?.['/**/*']).toEqual([
      './migrations/**/*'
    ])
  })

  // The database connection loads `pg` through dynamicImport, which the
  // standalone tracer cannot follow, so pg and everything it requires have to
  // be listed: its dependencies and the optional ones that are installed
  // (pg-cloudflare).
  it('includes pg and every package pg depends on', async () => {
    const { default: loadedNextConfig } = await loadNextConfig()
    const includes =
      loadedNextConfig.outputFileTracingIncludes?.['/api/v1/instance/route']

    const required = new Set<string>()
    const visit = (name: string) => {
      if (required.has(name)) return
      required.add(name)
      const manifest = JSON.parse(
        fs.readFileSync(
          path.join(originalCwd, 'node_modules', name, 'package.json'),
          'utf-8'
        )
      ) as {
        dependencies?: Record<string, string>
        optionalDependencies?: Record<string, string>
      }
      Object.keys(manifest.dependencies ?? {}).forEach(visit)
      Object.keys(manifest.optionalDependencies ?? {})
        .filter((optional) =>
          fs.existsSync(path.join(originalCwd, 'node_modules', optional))
        )
        .forEach(visit)
    }
    visit('pg')
    expect(required).toContain('pg-cloudflare')

    expect(required.size).toBeGreaterThan(5)
    expect(includes).toEqual(
      expect.arrayContaining(
        [...required].map((name) => `./node_modules/${name}/**/*`)
      )
    )
  })

  // The stats card reads its font files by a path the tracer cannot follow.
  it('includes every font file the Bluesky stats card reads', async () => {
    const { default: loadedNextConfig } = await loadNextConfig()
    const includes =
      loadedNextConfig.outputFileTracingIncludes?.['/api/v1/instance/route']

    const files = statsCardFontFiles()
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const include = `./${STATS_CARD_FONT_DIR}/${file}`
      expect(includes).toContain(include)
      expect(fs.existsSync(path.join(originalCwd, include))).toBe(true)
    }
    // The SIL Open Font License travels with the font.
    expect(includes).toContain('./node_modules/@fontsource/inter/LICENSE')
  })

  it('does not reference ACTIVITIES runtime variables in next config source', () => {
    expect(
      fs.readFileSync(path.join(originalCwd, 'next.config.ts'), 'utf-8')
    ).not.toContain('ACTIVITIES_')
  })

  it('documents the runtime media CSP allowlist in env example', () => {
    const envExample = fs.readFileSync(
      path.join(originalCwd, '.env.example'),
      'utf-8'
    )

    expect(envExample).toContain('ACTIVITIES_ALLOW_MEDIA_DOMAINS')
    expect(envExample).toContain(
      'ACTIVITIES_ALLOW_MEDIA_DOMAINS=["media.example.com","cdn.example.org"]'
    )
    expect(envExample).toContain('ACTIVITIES_ALLOW_REMOTE_MEDIA_DOMAINS')
    expect(envExample).toContain(
      'ACTIVITIES_ALLOW_REMOTE_MEDIA_DOMAINS=["remote-media.example.com"]'
    )
    expect(envExample).toContain('images, avatars, emoji, video, and audio')
    expect(envExample).toContain('Leave unset or blank')
    expect(envExample).toContain('set [] to block all remote media sources')
  })

  it('keeps utility declarations out of next config source', () => {
    const source = fs.readFileSync(
      path.join(originalCwd, 'next.config.ts'),
      'utf-8'
    )
    const topLevelConstNames = Array.from(
      source.matchAll(/^const\s+([A-Za-z0-9_]+)/gm)
    ).map((match) => match[1])

    expect(topLevelConstNames).toEqual(['nextConfig'])
    expect(source).not.toMatch(/^export\s+const\s+/m)
    expect(source).not.toMatch(/^type\s+/m)
  })
})

describe('next config nodeinfo rewrites', () => {
  const getRewrites = async () => {
    const rules = await nextConfig.rewrites?.()
    if (!rules || Array.isArray(rules)) return rules ?? []
    return rules.afterFiles ?? []
  }

  const indexOfSource = (rules: { source: string }[], source: string): number =>
    rules.findIndex((rule) => rule.source === source)

  it('routes the standard .well-known/nodeinfo paths to /api/nodeinfo', async () => {
    const rules = await getRewrites()

    expect(rules).toContainEqual({
      source: '/.well-known/nodeinfo/:path*',
      destination: '/api/nodeinfo/:path*'
    })
    expect(rules).toContainEqual({
      source: '/.wellknown/nodeinfo/:path*',
      destination: '/api/nodeinfo/:path*'
    })
    expect(rules).toContainEqual({
      source: '/nodeinfo/:path*',
      destination: '/api/nodeinfo/:path*'
    })
  })

  it('orders the nodeinfo rules before the generic .well-known catch-all', async () => {
    const rules = await getRewrites()

    const nodeInfoIndex = indexOfSource(rules, '/.well-known/nodeinfo/:path*')
    const catchAllIndex = indexOfSource(rules, '/.well-known/:path*')

    expect(nodeInfoIndex).toBeGreaterThanOrEqual(0)
    expect(catchAllIndex).toBeGreaterThanOrEqual(0)
    expect(nodeInfoIndex).toBeLessThan(catchAllIndex)
  })
})

describe('next config trailing slash redirects', () => {
  it('removes one trailing slash before filesystem routing except the Wahoo callback', async () => {
    const redirects = await nextConfig.redirects?.()

    expect(redirects).toEqual([
      {
        source: '/:path((?!api/v1/webhooks/wahoo/$).*)/',
        destination: '/:path',
        permanent: true
      }
    ])
  })
})
