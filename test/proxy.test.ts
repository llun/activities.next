import fs from 'fs'
import { getPagesPageStaticInfo } from 'next/dist/build/analysis/get-page-static-info'
import { loadBindings } from 'next/dist/build/swc'
import { getMiddlewareRouteMatcher } from 'next/dist/shared/lib/router/utils/middleware-route-matcher'
import { NextRequest } from 'next/server'
import os from 'os'
import path from 'path'

import { resetHostConfigCacheForTests } from '@/lib/config/host'
import { resetTrustProxyIpHeadersConfigCacheForTests } from '@/lib/config/trustProxyIpHeaders'
import {
  SIGNED_OUT_PAGE_LIMIT,
  resetSignedOutPageLimitForTests
} from '@/lib/services/pageRateLimit/signedOutPageLimit'
import { resetContentSecurityPolicyCacheForTests } from '@/lib/utils/http-headers/csp'
import { proxy, config as proxyConfig } from '@/proxy'

const STATIC_IMPORT_PATTERN =
  /(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g
const FILESYSTEM_MODULES = new Set(['fs', 'node:fs', 'path', 'node:path'])
// Node-only modules that are not filesystem APIs but must stay out of the
// middleware bundle all the same. `lib/utils/logger` calls `pino({…})` at
// module top level and package.json declares no `sideEffects`, so it cannot be
// tree-shaken away: one import anywhere in this graph drags pino, its
// serializers and sonic-boom into middleware.js. This has already happened
// once, from a storage helper parked in lib/config/utils (which proxy.ts
// reaches via lib/config/host), with a green build and no warning — the only
// visible trace was 264 extra files in middleware.js.nft.json.
//
// lib/config/storageValue.ts states this constraint in prose as its reason for
// existing; this is what enforces it.
// Node's `crypto` module is not in the Edge runtime either (Web Crypto is
// `globalThis.crypto`); lib/services/federation/domainRules imports it, so
// lib/utils/host must not.
const NODE_ONLY_MODULES = new Set([
  'pino',
  '@/lib/utils/logger',
  'crypto',
  'node:crypto'
])
const SOURCE_EXTENSIONS = ['', '.ts', '.tsx', '.js', '.mjs']

const resolveSourcePath = (rawPath: string): string | null => {
  for (const extension of SOURCE_EXTENSIONS) {
    const candidate = `${rawPath}${extension}`
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate
    }
  }

  for (const extension of SOURCE_EXTENSIONS.slice(1)) {
    const candidate = path.join(rawPath, `index${extension}`)
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate
    }
  }

  return null
}

const resolveLocalImport = (
  rootDirectory: string,
  fromFile: string,
  specifier: string
) => {
  if (specifier.startsWith('@/')) {
    return resolveSourcePath(path.join(rootDirectory, specifier.slice(2)))
  }

  if (specifier.startsWith('.')) {
    return resolveSourcePath(path.resolve(path.dirname(fromFile), specifier))
  }

  return null
}

const getStaticImportSpecifiers = (source: string) =>
  Array.from(source.matchAll(STATIC_IMPORT_PATTERN)).map((match) => match[1])

const getCspDirectiveSources = (
  csp: string | null,
  directiveName: string
): string[] => {
  const directive = csp
    ?.split('; ')
    .find((value) => value.startsWith(`${directiveName} `))

  return directive?.split(/\s+/).slice(1) ?? []
}

describe('proxy', () => {
  const originalCwd = process.cwd()
  const previousActivitiesHost = process.env.ACTIVITIES_HOST
  const previousAllowActorDomains = process.env.ACTIVITIES_ALLOW_ACTOR_DOMAINS
  const previousMediaStorageBucket = process.env.ACTIVITIES_MEDIA_STORAGE_BUCKET
  const previousMediaStorageEndpoint =
    process.env.ACTIVITIES_MEDIA_STORAGE_ENDPOINT
  const previousMediaStorageHostname =
    process.env.ACTIVITIES_MEDIA_STORAGE_HOSTNAME
  const previousMediaStorageRegion = process.env.ACTIVITIES_MEDIA_STORAGE_REGION
  const previousMediaStorageType = process.env.ACTIVITIES_MEDIA_STORAGE_TYPE
  const previousTrustedHosts = process.env.ACTIVITIES_TRUSTED_HOSTS
  let tempDirectory: string

  beforeEach(() => {
    tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'activities-next-'))
    process.chdir(tempDirectory)
    resetHostConfigCacheForTests()
    resetContentSecurityPolicyCacheForTests()
    process.env.ACTIVITIES_HOST = 'public.example.com'
    delete process.env.ACTIVITIES_ALLOW_ACTOR_DOMAINS
    delete process.env.ACTIVITIES_MEDIA_STORAGE_BUCKET
    delete process.env.ACTIVITIES_MEDIA_STORAGE_ENDPOINT
    delete process.env.ACTIVITIES_MEDIA_STORAGE_HOSTNAME
    delete process.env.ACTIVITIES_MEDIA_STORAGE_REGION
    delete process.env.ACTIVITIES_MEDIA_STORAGE_TYPE
    delete process.env.ACTIVITIES_TRUSTED_HOSTS
  })

  afterEach(() => {
    process.chdir(originalCwd)
    fs.rmSync(tempDirectory, { force: true, recursive: true })
    resetHostConfigCacheForTests()
    resetContentSecurityPolicyCacheForTests()
  })

  afterAll(() => {
    if (previousActivitiesHost === undefined) {
      delete process.env.ACTIVITIES_HOST
    } else {
      process.env.ACTIVITIES_HOST = previousActivitiesHost
    }

    if (previousAllowActorDomains === undefined) {
      delete process.env.ACTIVITIES_ALLOW_ACTOR_DOMAINS
    } else {
      process.env.ACTIVITIES_ALLOW_ACTOR_DOMAINS = previousAllowActorDomains
    }

    if (previousMediaStorageBucket === undefined) {
      delete process.env.ACTIVITIES_MEDIA_STORAGE_BUCKET
    } else {
      process.env.ACTIVITIES_MEDIA_STORAGE_BUCKET = previousMediaStorageBucket
    }

    if (previousMediaStorageEndpoint === undefined) {
      delete process.env.ACTIVITIES_MEDIA_STORAGE_ENDPOINT
    } else {
      process.env.ACTIVITIES_MEDIA_STORAGE_ENDPOINT =
        previousMediaStorageEndpoint
    }

    if (previousMediaStorageHostname === undefined) {
      delete process.env.ACTIVITIES_MEDIA_STORAGE_HOSTNAME
    } else {
      process.env.ACTIVITIES_MEDIA_STORAGE_HOSTNAME =
        previousMediaStorageHostname
    }

    if (previousMediaStorageRegion === undefined) {
      delete process.env.ACTIVITIES_MEDIA_STORAGE_REGION
    } else {
      process.env.ACTIVITIES_MEDIA_STORAGE_REGION = previousMediaStorageRegion
    }

    if (previousMediaStorageType === undefined) {
      delete process.env.ACTIVITIES_MEDIA_STORAGE_TYPE
    } else {
      process.env.ACTIVITIES_MEDIA_STORAGE_TYPE = previousMediaStorageType
    }

    if (previousTrustedHosts === undefined) {
      delete process.env.ACTIVITIES_TRUSTED_HOSTS
    } else {
      process.env.ACTIVITIES_TRUSTED_HOSTS = previousTrustedHosts
    }
  })

  // The proxy cannot read Admin › Served domains, so a bare handle on a host the env
  // does not list goes to the app, which redirects onto the visited domain
  // when it is an active row and onto the primary host otherwise
  // (app/api/handle-redirect). The untrusted host is never put in the path.
  it('hands a bare handle on an untrusted X-Forwarded-Host to the app instead of echoing it', async () => {
    const request = new NextRequest('https://internal.example.com/@alice', {
      method: 'GET',
      headers: {
        host: 'internal.example.com',
        'x-forwarded-host': 'evil.example.com'
      }
    })

    const response = await proxy(request)

    expect(response?.headers.get('x-middleware-rewrite')).toBe(
      'https://internal.example.com/api/handle-redirect?path=%2F%40alice&query='
    )
    expect(response?.headers.get('x-middleware-rewrite')).not.toContain(
      'evil.example.com'
    )
  })

  it('passes the rest of the path and the query to the app redirect', async () => {
    const request = new NextRequest(
      'https://internal.example.com/@alice/123?tab=replies',
      { method: 'GET', headers: { host: 'run.example.com' } }
    )

    const response = await proxy(request)

    const rewrite = new URL(
      response?.headers.get('x-middleware-rewrite') ?? 'https://invalid'
    )
    expect(rewrite.pathname).toBe('/api/handle-redirect')
    expect(rewrite.searchParams.get('path')).toBe('/@alice/123')
    expect(rewrite.searchParams.get('query')).toBe('?tab=replies')
  })

  // Next clones and buffers the body of every non-GET request the proxy runs
  // on, capped at 10 MB; past that the route handler gets a truncated body. So
  // a multipart /api/* upload must not match the proxy at all. This compiles the
  // exported config with Next's own static analysis and evaluates it with Next's
  // own runtime matcher, so the `missing` header condition is tested exactly as
  // Next applies it — and the config is proven to stay statically analysable.
  describe('matcher', () => {
    const MULTIPART = 'multipart/form-data; boundary=----upload'
    let matches: (pathname: string, headers?: Record<string, string>) => boolean

    beforeAll(async () => {
      await loadBindings()
      const info = await getPagesPageStaticInfo({
        pageFilePath: path.join(process.cwd(), 'proxy.ts'),
        nextConfig: {},
        isDev: false,
        page: '/proxy',
        pageType: 'root' as Parameters<
          typeof getPagesPageStaticInfo
        >[0]['pageType']
      })
      const routeMatcher = getMiddlewareRouteMatcher(
        info.middleware?.matchers ?? []
      )
      matches = (pathname, headers = {}) =>
        routeMatcher(
          pathname,
          { headers } as unknown as Parameters<typeof routeMatcher>[1],
          {}
        )
    }, 30_000)

    it.each([
      '/api/v1/media',
      '/api/v2/media',
      '/api/v1/media/123',
      '/api/v1/fitness-files',
      '/api/v1/fitness/import',
      '/api/v1/fitness/strava/archive',
      '/api/v1/accounts/update_credentials',
      '/api/v1/admin/custom_emojis'
    ])('skips the proxy for a multipart upload to %s', (pathname) => {
      expect(matches(pathname, { 'content-type': MULTIPART })).toBe(false)
    })

    it.each([
      'multipart/form-data',
      'multipart/form-data; boundary=x',
      'Multipart/Form-Data; boundary=x',
      'MULTIPART/FORM-DATA; boundary=x',
      'mUlTiPaRt/fOrM-dAtA; boundary=x'
    ])(
      'skips the proxy when the multipart Content-Type is written as %s',
      (value) => {
        expect(matches('/api/v1/media', { 'content-type': value })).toBe(false)
      }
    )

    // Entry 1 of the matcher excludes every `api/.` path, so entry 2 is the
    // only thing keeping a non-multipart request to any other /api/* route
    // behind the proxy and its CSP; narrowing it to /api/v1 must fail here.
    it.each([
      '/api/oauth/token',
      '/api/auth/session',
      '/api/v2/search',
      '/api/inbox',
      '/api/users/alice/inbox',
      '/api/well-known/webfinger'
    ])(
      'still runs the proxy for non-multipart requests outside /api/v1: %s',
      (pathname) => {
        expect(matches(pathname)).toBe(true)
        expect(matches(pathname, { 'content-type': 'application/json' })).toBe(
          true
        )
      }
    )

    it('still runs the proxy for non-multipart /api requests', () => {
      expect(matches('/api')).toBe(true)
      expect(matches('/api/v1/media')).toBe(true)
      expect(
        matches('/api/v1/statuses', { 'content-type': 'application/json' })
      ).toBe(true)
      expect(
        matches('/api/v1/statuses', {
          'content-type': 'application/x-www-form-urlencoded'
        })
      ).toBe(true)
    })

    it('still runs the proxy, and so the CSP, for stored file downloads', () => {
      expect(matches('/api/v1/files/medias/abc.svg')).toBe(true)
      expect(matches('/api/v1/files/medias/abc.svg', { accept: '*/*' })).toBe(
        true
      )
    })

    // The matcher ignores the method, so a GET carrying a multipart
    // Content-Type must not strip the CSP from a year-cacheable file response.
    it('runs the proxy for stored file downloads sent with a multipart Content-Type', () => {
      expect(
        matches('/api/v1/files/medias/abc.jpg', { 'content-type': MULTIPART })
      ).toBe(true)
      expect(matches('/api/v1/files', { 'content-type': MULTIPART })).toBe(true)
    })

    it('runs the proxy for a multipart request to bare /api', () => {
      expect(matches('/api', { 'content-type': MULTIPART })).toBe(true)
    })

    it('still runs the proxy for multipart posts outside /api', () => {
      expect(matches('/settings', { 'content-type': MULTIPART })).toBe(true)
      expect(matches('/admin', { 'content-type': MULTIPART })).toBe(true)
      expect(matches('/inbox', { 'content-type': MULTIPART })).toBe(true)
      expect(matches('/apis', { 'content-type': MULTIPART })).toBe(true)
    })

    // The share target fallback never reads its body, so a multipart share
    // must not be buffered by the proxy; anything else still gets its CSP.
    it('skips the proxy for a multipart share to the share target', () => {
      expect(matches('/_share-target', { 'content-type': MULTIPART })).toBe(
        false
      )
      expect(matches('/_share-target')).toBe(true)
      expect(
        matches('/_share-target', {
          'content-type': 'application/x-www-form-urlencoded'
        })
      ).toBe(true)
      expect(matches('/_share-target-x', { 'content-type': MULTIPART })).toBe(
        true
      )
      expect(matches('/_share-target/x', { 'content-type': MULTIPART })).toBe(
        true
      )
    })

    it('never runs the proxy on static assets', () => {
      expect(matches('/_next/static/chunk.js')).toBe(false)
      expect(matches('/_next/image/x')).toBe(false)
      expect(matches('/activities/_next/static/chunk.js')).toBe(false)
      // Next.js config.matcher evaluates against the URL pathname, excluding query
      // strings. So favicon\.ico$ correctly excludes /favicon.ico?v=1.192.17
      expect(matches('/favicon.ico')).toBe(false)
    })

    // XRPC procedures such as uploadBlob send raw binary bodies up to 50 MB
    // (not multipart), and getBlob sets its own sandboxed CSP. Excluding
    // `/xrpc/*` ensures Next never buffers/truncates large POST bodies at the
    // 10 MB proxyClientMaxBodySize cap and never overwrites getBlob's CSP.
    it.each([
      '/xrpc/com.atproto.server.describeServer',
      '/xrpc/com.atproto.repo.createRecord',
      '/xrpc/com.atproto.repo.uploadBlob',
      '/xrpc/com.atproto.sync.getBlob'
    ])('skips the proxy for %s regardless of Content-Type', (pathname) => {
      expect(matches(pathname)).toBe(false)
      expect(matches(pathname, { 'content-type': 'application/json' })).toBe(
        false
      )
      expect(
        matches(pathname, { 'content-type': 'application/octet-stream' })
      ).toBe(false)
      expect(matches(pathname, { 'content-type': 'image/png' })).toBe(false)
    })

    it('keeps bare /xrpc, multi-segment /xrpc/*/*, trailing slash, and sibling prefixes behind the proxy', () => {
      expect(matches('/xrpc')).toBe(true)
      expect(matches('/xrpc', { 'content-type': 'application/json' })).toBe(
        true
      )
      expect(matches('/xrpc/')).toBe(true)
      expect(matches('/xrpc/a/b')).toBe(true)
      expect(matches('/xrpc/com.atproto.server.describeServer/extra')).toBe(
        true
      )
      expect(matches('/xrpc/com.atproto.server.describeServer/')).toBe(true)
      expect(matches('/xrpc/a/b', { 'content-type': 'application/json' })).toBe(
        true
      )
      expect(matches('/xrpc-other')).toBe(true)
    })
  })

  it('preserves the registered trailing slash on Wahoo webhook POSTs', async () => {
    const request = new NextRequest(
      'https://public.example.com/api/v1/webhooks/wahoo/',
      { method: 'POST' }
    )

    const response = await proxy(request)

    expect(response?.status).toBe(200)
    expect(response?.headers.get('location')).toBeNull()
  })

  it('matches static asset paths with path segment boundaries', () => {
    const matcher = new RegExp(`^${proxyConfig.matcher[0]}$`)

    for (const pathname of [
      '/activities/_next',
      '/activities/_next/',
      '/activities/_next/static/chunk.js',
      '/_next/static/chunk.js',
      '/_next/image/',
      '/favicon.ico'
    ]) {
      expect(matcher.test(pathname)).toBe(false)
    }

    for (const pathname of [
      '/activities',
      '/activities/',
      '/activities/_nextish',
      '/@alice'
    ]) {
      expect(matcher.test(pathname)).toBe(true)
    }
  })

  it('uses trusted forwarded host from environment config', async () => {
    process.env.ACTIVITIES_TRUSTED_HOSTS = JSON.stringify([
      'edge-public.example.com'
    ])

    const request = new NextRequest('https://internal.example.com/@alice', {
      method: 'GET',
      headers: {
        host: 'internal.example.com',
        'x-forwarded-host': 'edge-public.example.com'
      }
    })

    const response = await proxy(request)

    expect(response?.headers.get('x-middleware-rewrite')).toBe(
      'https://internal.example.com/@alice@edge-public.example.com'
    )
  })

  it('uses trusted forwarded host when the proxy includes a port', async () => {
    process.env.ACTIVITIES_TRUSTED_HOSTS = JSON.stringify([
      'edge-public.example.com:443'
    ])

    const request = new NextRequest('https://internal.example.com/@alice', {
      method: 'GET',
      headers: {
        host: 'internal.example.com',
        'x-forwarded-host': 'edge-public.example.com:443'
      }
    })

    const response = await proxy(request)

    expect(response?.headers.get('x-middleware-rewrite')).toBe(
      'https://internal.example.com/@alice@edge-public.example.com:443'
    )
  })

  it('uses runtime host config instead of runtime config file host config', async () => {
    fs.writeFileSync(
      path.join(tempDirectory, 'config.json'),
      JSON.stringify({
        host: 'file-public.example.com',
        trustedHosts: ['file-edge.example.com']
      })
    )
    process.env.ACTIVITIES_HOST = 'runtime-public.example.com'
    process.env.ACTIVITIES_TRUSTED_HOSTS = JSON.stringify([
      'runtime-edge.example.com'
    ])

    const request = new NextRequest('https://internal.example.com/@alice', {
      method: 'GET',
      headers: {
        host: 'internal.example.com',
        'x-forwarded-host': 'runtime-edge.example.com'
      }
    })

    const response = await proxy(request)

    expect(response?.headers.get('x-middleware-rewrite')).toBe(
      'https://internal.example.com/@alice@runtime-edge.example.com'
    )
  })

  it('hands a bare handle to the app when the forwarded host is not trusted', async () => {
    process.env.ACTIVITIES_HOST = 'runtime-public.example.com'
    process.env.ACTIVITIES_TRUSTED_HOSTS = JSON.stringify([
      'runtime-edge.example.com'
    ])

    const request = new NextRequest('https://internal.example.com/@alice', {
      method: 'GET',
      headers: {
        host: 'internal.example.com',
        'x-forwarded-host': 'untrusted-edge.example.com'
      }
    })

    const response = await proxy(request)

    expect(response?.headers.get('x-middleware-rewrite')).toBe(
      'https://internal.example.com/api/handle-redirect?path=%2F%40alice&query='
    )
  })

  // HTTP/1.1 allows one Host, and Next.js would read a comma Host's first
  // entry in its own Server Action origin check.
  it('refuses a request whose Host holds a comma', async () => {
    const request = new NextRequest('https://internal.example.com/@alice', {
      method: 'GET',
      headers: { host: 'runtime-public.example.com, evil.example.com' }
    })

    const response = await proxy(request)

    expect(response?.status).toBe(400)
  })

  // Only X-Forwarded-Host is a list; a comma in our own header is no host.
  it('does not read the first entry of a comma X-Activity-Next-Host', async () => {
    process.env.ACTIVITIES_HOST = 'runtime-public.example.com'
    process.env.ACTIVITIES_TRUSTED_HOSTS = JSON.stringify([
      'runtime-edge.example.com'
    ])

    const request = new NextRequest('https://internal.example.com/@alice', {
      method: 'GET',
      headers: {
        host: 'internal.example.com',
        'x-activity-next-host': 'runtime-edge.example.com, evil.example.com'
      }
    })

    const response = await proxy(request)

    expect(response?.headers.get('x-middleware-rewrite')).toBe(
      'https://internal.example.com/api/handle-redirect?path=%2F%40alice&query='
    )
  })

  it('ignores runtime config file host config when runtime environment is absent', async () => {
    delete process.env.ACTIVITIES_HOST
    fs.writeFileSync(
      path.join(tempDirectory, 'config.json'),
      JSON.stringify({
        host: 'file-public.example.com',
        trustedHosts: ['file-edge.example.com']
      })
    )

    const request = new NextRequest('https://internal.example.com/@alice', {
      method: 'GET',
      headers: {
        host: 'internal.example.com',
        'x-forwarded-host': 'file-edge.example.com'
      }
    })

    const response = await proxy(request)

    // file-edge.example.com is only in the ignored config file, so it is not
    // trusted: the app decides.
    expect(response?.headers.get('x-middleware-rewrite')).toBe(
      'https://internal.example.com/api/handle-redirect?path=%2F%40alice&query='
    )
  })

  it('sets CSP from runtime media storage environment on ordinary app requests', async () => {
    process.env.ACTIVITIES_MEDIA_STORAGE_TYPE = 's3'
    process.env.ACTIVITIES_MEDIA_STORAGE_BUCKET = 'static.llun.social'
    process.env.ACTIVITIES_MEDIA_STORAGE_REGION = 'eu-central-1'

    const request = new NextRequest('https://llun.social/', {
      method: 'GET'
    })

    const response = await proxy(request)
    const connectSources = getCspDirectiveSources(
      response?.headers.get('Content-Security-Policy') ?? null,
      'connect-src'
    )

    expect(connectSources).toEqual(
      expect.arrayContaining([
        "'self'",
        'https://static.llun.social.s3.eu-central-1.amazonaws.com',
        'https://s3.eu-central-1.amazonaws.com'
      ])
    )
    expect(response?.headers.get('X-Content-Type-Options')).toBeNull()
  })

  // Regression (F030): the files route serves stored upload bytes from this
  // origin. Next keeps the middleware's CSP over a route's own, so the app
  // policy — which allows inline script — used to reach a stored HTML object.
  it.each([
    '/api/v1/files/medias/2026-07-30/a1b2c3d4e5f60718.png',
    '/api/v1/%66iles/medias/a.png',
    '/api/v1//files/medias/a.png',
    // Re-encoded upload bytes, served by the status link-preview image route.
    '/api/v1/statuses/01955555-5555-7555-8555-000000000000/preview-image/abc',
    '/api/v1//statuses/01955555-5555-7555-8555-000000000000/preview-image/abc'
  ])('sets the sandboxed media CSP on %s', async (pathname: string) => {
    const request = new NextRequest(`https://llun.social${pathname}`, {
      method: 'GET'
    })

    const response = await proxy(request)
    const csp = response?.headers.get('Content-Security-Policy') ?? ''

    expect(csp.split('; ')).toContain('sandbox')
    expect(getCspDirectiveSources(csp, 'script-src')).toEqual([])
  })

  it('keeps the app CSP on other API routes', async () => {
    const request = new NextRequest('https://llun.social/api/v1/filesystem', {
      method: 'GET'
    })

    const response = await proxy(request)
    const csp = response?.headers.get('Content-Security-Policy') ?? ''

    expect(csp.split('; ')).not.toContain('sandbox')
  })

  // Next reads the nonce from the request's CSP header and tags its own scripts
  // with it; the app reads the same value from `x-nonce`. Both must match the
  // nonce in the response header, or the page's inline scripts are blocked.
  it('puts the same nonce on the response CSP and the forwarded request', async () => {
    const request = new NextRequest('https://llun.social/', { method: 'GET' })

    const response = await proxy(request)
    const csp = response?.headers.get('Content-Security-Policy') ?? ''
    const nonce = csp.match(/'nonce-([^']+)'/)?.[1]

    expect(nonce).toBeTruthy()
    expect(csp).toContain("'strict-dynamic'")
    expect(getCspDirectiveSources(csp, 'script-src')).not.toContain(
      "'unsafe-inline'"
    )
    expect(response?.headers.get('x-middleware-request-x-nonce')).toBe(nonce)
    expect(
      response?.headers.get('x-middleware-request-content-security-policy')
    ).toBe(csp)
  })

  it('generates a fresh nonce for each document request', async () => {
    const first = await proxy(
      new NextRequest('https://llun.social/', { method: 'GET' })
    )
    const second = await proxy(
      new NextRequest('https://llun.social/', { method: 'GET' })
    )

    const firstNonce = first?.headers.get('x-middleware-request-x-nonce')
    const secondNonce = second?.headers.get('x-middleware-request-x-nonce')

    expect(firstNonce).toBeTruthy()
    expect(secondNonce).toBeTruthy()
    expect(firstNonce).not.toBe(secondNonce)
  })

  it('carries the nonce into the embed policy', async () => {
    const request = new NextRequest('https://llun.social/embed/heatmap', {
      method: 'GET'
    })

    const response = await proxy(request)
    const csp = response?.headers.get('Content-Security-Policy') ?? ''
    const nonce = csp.match(/'nonce-([^']+)'/)?.[1]

    expect(csp).toContain('frame-ancestors *')
    expect(nonce).toBeTruthy()
    expect(response?.headers.get('x-middleware-request-x-nonce')).toBe(nonce)
  })

  it('gives a post embed card a short private cache and a framable policy', async () => {
    for (const path of ['/embed/@llun/post-1', '/embed/%40llun/post-1']) {
      const response = await proxy(
        new NextRequest(`https://llun.social${path}`, { method: 'GET' })
      )

      // Never `public`: the proxy cannot tell the card's 200 from its 404.
      expect(response?.headers.get('Cache-Control')).toBe('private, max-age=60')
      expect(response?.headers.get('Content-Security-Policy')).toContain(
        'frame-ancestors *'
      )
    }

    for (const path of ['/embed/heatmap/tok123', '/EMBED/@llun/post-1']) {
      const other = await proxy(
        new NextRequest(`https://llun.social${path}`, { method: 'GET' })
      )
      expect(other?.headers.get('Cache-Control')).toBeNull()
    }
  })

  it('does not put a nonce on a non-document response', async () => {
    const request = new NextRequest('https://llun.social/api/v1/statuses', {
      method: 'GET'
    })

    const response = await proxy(request)
    const csp = response?.headers.get('Content-Security-Policy') ?? ''

    expect(csp).not.toContain("'nonce-")
    expect(response?.headers.get('x-middleware-request-x-nonce')).toBeNull()
  })

  it('gives the OAuth consent page a nonce, but not the OAuth JSON endpoints', async () => {
    const page = await proxy(
      new NextRequest(
        'https://llun.social/oauth/authorize?client_id=c&response_type=code',
        { method: 'GET' }
      )
    )
    const pageCsp = page?.headers.get('Content-Security-Policy') ?? ''
    expect(pageCsp).toContain("'nonce-")
    expect(page?.headers.get('x-middleware-request-x-nonce')).toBeTruthy()

    for (const path of ['/oauth/token', '/oauth/revoke', '/oauth/userinfo']) {
      const response = await proxy(
        new NextRequest(`https://llun.social${path}`, { method: 'POST' })
      )
      expect(response?.headers.get('x-middleware-request-x-nonce')).toBeNull()
    }
  })

  it('never forwards a client-supplied nonce or request CSP', async () => {
    for (const url of [
      'https://llun.social/api/v1/statuses',
      'https://llun.social/'
    ]) {
      const response = await proxy(
        new NextRequest(url, {
          method: 'GET',
          headers: {
            'x-nonce': 'attacker',
            'Content-Security-Policy': "script-src 'nonce-attacker'"
          }
        })
      )
      const forwardedNonce = response?.headers.get(
        'x-middleware-request-x-nonce'
      )
      const kept = (
        response?.headers.get('x-middleware-override-headers') ?? ''
      ).split(',')
      expect(forwardedNonce).not.toBe('attacker')
      expect(
        response?.headers.get('x-middleware-request-content-security-policy') ??
          ''
      ).not.toContain('attacker')
      // Forwarding the request untouched would pass the client's headers on,
      // so the proxy must rebuild them; then they are either the proxy's own
      // nonce or gone.
      expect(
        response?.headers.get('x-middleware-override-headers')
      ).not.toBeNull()
      if (!forwardedNonce) {
        expect(kept).not.toContain('x-nonce')
        expect(kept).not.toContain('content-security-policy')
      }
    }
  })

  it('sets CSP on canonical actor handles that do not need rewriting', async () => {
    const request = new NextRequest('https://llun.social/@alice@example.com', {
      method: 'GET'
    })

    const response = await proxy(request)

    expect(response?.headers.get('x-middleware-rewrite')).toBeNull()
    expect(response?.headers.get('Content-Security-Policy')).toContain(
      "default-src 'none'"
    )
  })

  describe('Strict-Transport-Security', () => {
    const HSTS = 'max-age=31536000'

    it('sets the one-year header on HTTPS document responses', async () => {
      const request = new NextRequest('https://llun.social/', {
        method: 'GET'
      })

      const response = await proxy(request)

      expect(response?.headers.get('Strict-Transport-Security')).toBe(HSTS)
    })

    it('sets it on HTTPS API responses', async () => {
      const request = new NextRequest('https://llun.social/api/v1/instance', {
        method: 'GET'
      })

      const response = await proxy(request)

      expect(response?.headers.get('Strict-Transport-Security')).toBe(HSTS)
    })

    it('sets it on the proxy own HTTPS 404 responses', async () => {
      const request = new NextRequest('https://llun.social/auth/callback', {
        method: 'GET'
      })

      const response = await proxy(request)

      expect(response?.status).toBe(404)
      expect(response?.headers.get('Strict-Transport-Security')).toBe(HSTS)
    })

    it('omits it on plain-HTTP responses', async () => {
      const request = new NextRequest('http://llun.social/', {
        method: 'GET'
      })

      const response = await proxy(request)

      expect(response?.headers.get('Strict-Transport-Security')).toBeNull()
    })

    it.each(['http://localhost:3000/', 'https://localhost:3000/'])(
      'omits it on localhost development responses (%s)',
      async (url: string) => {
        const request = new NextRequest(url, { method: 'GET' })

        const response = await proxy(request)

        expect(response?.headers.get('Strict-Transport-Security')).toBeNull()
      }
    )
  })

  it('returns 404 for unknown auth routes', async () => {
    for (const method of ['GET', 'POST']) {
      const request = new NextRequest('https://llun.social/auth/callback', {
        method
      })

      const response = await proxy(request)

      expect(response?.status).toBe(404)
      expect(response?.headers.get('Content-Security-Policy')).toContain(
        "default-src 'none'"
      )
    }

    const rootAuthRequest = new NextRequest('https://llun.social/auth', {
      method: 'GET'
    })
    const rootAuthResponse = await proxy(rootAuthRequest)
    expect(rootAuthResponse?.status).toBe(404)
  })

  it('allows every auth page to pass through', async () => {
    // Read the pages from the app tree, so a new auth page that the proxy's
    // list misses fails here instead of answering 404 in the browser.
    const authDir = path.join(
      import.meta.dirname,
      '..',
      'app',
      '(nosidebar)',
      'auth'
    )
    const authPages = fs
      .readdirSync(authDir, { recursive: true, encoding: 'utf8' })
      .filter((file) => path.basename(file) === 'page.tsx')
      .map((file) => `/auth/${path.dirname(file).split(path.sep).join('/')}`)
    expect(authPages).toEqual(
      expect.arrayContaining([
        '/auth/signin',
        '/auth/signup/check-email',
        '/auth/confirmation/new'
      ])
    )

    for (const validPage of authPages) {
      const request = new NextRequest(`https://llun.social${validPage}`, {
        method: 'GET'
      })

      const response = await proxy(request)

      expect(response?.status).toBe(200)
      expect(response?.headers.get('x-middleware-rewrite')).toBeNull()
    }
  })

  it('rejects mutating methods on actor routes with 405 Method Not Allowed', async () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const request = new NextRequest('https://llun.social/@alice/status-123', {
        method
      })

      const response = await proxy(request)

      expect(response?.status).toBe(405)
      expect(response?.headers.get('allow')).toBe('GET, HEAD')
      expect(response?.headers.get('Content-Security-Policy')).toContain(
        "default-src 'none'"
      )
    }
  })

  it('rejects non-action POST requests to page routes with 404', async () => {
    for (const path of [
      '/',
      '/settings',
      '/explore',
      '/notifications',
      '/inbox-invalid',
      '/inbox/invalid',
      '/users',
      '/administrator',
      '/administrator/callback',
      '/admin-invalid/callback',
      '/admin123'
    ]) {
      const request = new NextRequest(`https://llun.social${path}`, {
        method: 'POST'
      })

      const response = await proxy(request)

      expect(response?.status).toBe(404)
      expect(response?.headers.get('Content-Security-Policy')).toContain(
        "default-src 'none'"
      )
    }
  })

  it.each(['/%C0', '/@test/%E0%A4%A'])(
    'answers 400 for the undecodable address %s',
    async (path) => {
      const response = await proxy(
        new NextRequest(`https://llun.social${path}`)
      )
      expect(response?.status).toBe(400)
    }
  )

  it.each([
    '/%78rpc',
    '/%78rpc/com.atproto.server.describeServer',
    '/xrpc%2fcom.atproto.server.describeServer',
    '/XRPC',
    '/XRPC/x',
    '/xrpc.',
    '//xrpc',
    '/XRPC/%ZZ'
  ])(
    'answers 404 directly (plain, no HTML, no nonce) for non-canonical XRPC path %s',
    async (nonCanonicalPath) => {
      for (const method of ['GET', 'HEAD', 'POST'] as const) {
        const request = new NextRequest(
          `https://llun.social${nonCanonicalPath}`,
          {
            method,
            headers: method === 'POST' ? { 'next-action': 'action-id-123' } : {}
          }
        )

        const response = await proxy(request)

        expect(response?.status).toBe(404)
        expect(response?.body).toBeNull()
        expect(response?.headers.get('x-middleware-rewrite')).toBeNull()
        expect(response?.headers.get('x-middleware-request-x-nonce')).toBeNull()
        expect(
          response?.headers.get('Content-Security-Policy') ?? ''
        ).not.toContain("'nonce-")
      }
    }
  )

  it('leaves normal pages like /xrpcfoo and /@user unaffected by the non-canonical XRPC check', async () => {
    const xrpcFooRes = await proxy(
      new NextRequest('https://public.example.com/xrpcfoo', {
        method: 'GET',
        headers: { host: 'public.example.com' }
      })
    )
    expect(xrpcFooRes?.status).toBe(200)
    expect(xrpcFooRes?.headers.get('x-middleware-request-x-nonce')).toBeTruthy()
    expect(xrpcFooRes?.headers.get('Content-Security-Policy')).toContain(
      "'nonce-"
    )

    const userRes = await proxy(
      new NextRequest('https://public.example.com/@user', {
        method: 'GET',
        headers: { host: 'public.example.com' }
      })
    )
    expect(userRes?.status).toBe(200)
    expect(userRes?.headers.get('x-middleware-rewrite')).toBe(
      'https://public.example.com/@user@public.example.com'
    )
    expect(userRes?.headers.get('x-middleware-request-x-nonce')).toBeTruthy()
  })

  it('allows POST requests to API routes, OAuth endpoints, admin, and Server Actions', async () => {
    const apiRequest = new NextRequest('https://llun.social/api/v1/statuses', {
      method: 'POST'
    })
    const apiResponse = await proxy(apiRequest)
    expect(apiResponse?.status).toBe(200)

    const xrpcRequest = new NextRequest(
      'https://pds.llun.social/xrpc/com.atproto.repo.createRecord',
      { method: 'POST' }
    )
    const xrpcResponse = await proxy(xrpcRequest)
    expect(xrpcResponse?.status).toBe(200)
    expect(xrpcResponse?.headers.get('x-middleware-request-x-nonce')).toBeNull()

    for (const xrpcPath of ['/xrpc', '/xrpc/']) {
      for (const method of ['GET', 'POST', 'OPTIONS'] as const) {
        const res = await proxy(
          new NextRequest(`https://llun.social${xrpcPath}`, { method })
        )
        expect(res?.status).toBe(200)
        expect(res?.headers.get('x-middleware-request-x-nonce')).toBeNull()
        expect(res?.headers.get('Content-Security-Policy') ?? '').not.toContain(
          "'nonce-"
        )
      }

      // POST /xrpc with a Next-Action header must strip next-action so it can
      // never reach Next.js Server Action dispatch.
      const xrpcActionRes = await proxy(
        new NextRequest(`https://llun.social${xrpcPath}`, {
          method: 'POST',
          headers: { 'next-action': 'action-id-123' }
        })
      )
      expect(xrpcActionRes?.status).toBe(200)
      expect(
        xrpcActionRes?.headers.get('x-middleware-request-x-nonce')
      ).toBeNull()
      expect(
        xrpcActionRes?.headers.get('x-middleware-request-next-action')
      ).toBeNull()
      const overridden = (
        xrpcActionRes?.headers.get('x-middleware-override-headers') ?? ''
      )
        .split(',')
        .map((key) => key.trim())
      expect(overridden).not.toContain('next-action')
    }

    const oauthRequest = new NextRequest('https://llun.social/oauth/token', {
      method: 'POST'
    })
    const oauthResponse = await proxy(oauthRequest)
    expect(oauthResponse?.status).toBe(200)

    for (const adminPath of ['/admin', '/admin/queues', '/admin/relays']) {
      const adminRequest = new NextRequest(`https://llun.social${adminPath}`, {
        method: 'POST'
      })
      const adminResponse = await proxy(adminRequest)
      expect(adminResponse?.status).toBe(200)
    }

    const formData = new FormData()
    formData.append('inboxUrl', 'https://relay.example/inbox')
    const adminFormRequest = new NextRequest(
      'https://llun.social/admin/relays',
      {
        method: 'POST',
        body: formData
      }
    )
    const adminFormResponse = await proxy(adminFormRequest)
    expect(adminFormResponse?.status).toBe(200)

    const actionRequest = new NextRequest('https://llun.social/custom-action', {
      method: 'POST',
      headers: {
        'next-action': 'action-id-123'
      }
    })
    const actionResponse = await proxy(actionRequest)
    expect(actionResponse?.status).toBe(200)

    const lookalikeActionRequest = new NextRequest(
      'https://llun.social/administrator/callback',
      {
        method: 'POST',
        headers: {
          'next-action': 'action-id-123'
        }
      }
    )
    const lookalikeActionResponse = await proxy(lookalikeActionRequest)
    expect(lookalikeActionResponse?.status).toBe(200)
  })

  // A non-multipart POST to the Web Share Target fallback still runs the proxy
  // (a multipart one skips it, see the matcher), and must reach the route
  // rather than the page-POST 404.
  it('passes a share target POST to its route', async () => {
    const request = new NextRequest('https://llun.social/_share-target', {
      method: 'POST',
      body: 'title=hi',
      headers: { 'content-type': 'application/x-www-form-urlencoded' }
    })

    const response = await proxy(request)

    expect(response?.status).toBe(200)
    expect(response?.headers.get('Content-Security-Policy')).toBeTruthy()
  })

  it('leaves other methods on the share target path to the app', async () => {
    const request = new NextRequest('https://llun.social/_share-target')

    const response = await proxy(request)

    expect(response?.status).toBe(200)
  })

  it('allows POST requests to rewritten API routes', async () => {
    for (const path of ['/inbox', '/users/alice/inbox']) {
      const request = new NextRequest(`https://llun.social${path}`, {
        method: 'POST'
      })

      const response = await proxy(request)

      expect(response?.status).toBe(200)
    }
  })

  it('allows mutating methods on rewritten routes', async () => {
    for (const method of ['PUT', 'DELETE', 'PATCH']) {
      for (const path of ['/inbox', '/users/alice']) {
        const request = new NextRequest(`https://llun.social${path}`, {
          method
        })

        const response = await proxy(request)

        expect(response?.status).toBe(200)
      }
    }
  })

  it('rewrites actor handles on HEAD requests', async () => {
    const request = new NextRequest('https://public.example.com/@alice', {
      method: 'HEAD',
      headers: {
        host: 'public.example.com'
      }
    })

    const response = await proxy(request)

    expect(response?.headers.get('x-middleware-rewrite')).toBe(
      'https://public.example.com/@alice@public.example.com'
    )
  })

  it.each([
    {
      pathname: '/@alice.name-test',
      expected: 'https://llun.social/api/users/alice.name-test'
    },
    {
      pathname: '/@alice.name-test/123',
      expected: 'https://llun.social/api/users/alice.name-test/statuses/123'
    }
  ])(
    'rewrites local ActivityPub handles with dot and dash: $pathname',
    async ({ pathname, expected }) => {
      const request = new NextRequest(`https://llun.social${pathname}`, {
        headers: { Accept: 'application/activity+json' }
      })

      const response = await proxy(request)

      expect(response?.headers.get('x-middleware-rewrite')).toBe(expected)
    }
  )

  // Legacy usernames minted before normalization may START with `.` or
  // `-`; their content negotiation must keep working.
  it.each([
    {
      pathname: '/@.legacy',
      expected: 'https://llun.social/api/users/.legacy'
    },
    {
      pathname: '/@-legacy',
      expected: 'https://llun.social/api/users/-legacy'
    },
    {
      pathname: '/@.legacy/123',
      expected: 'https://llun.social/api/users/.legacy/statuses/123'
    },
    {
      pathname: '/@-legacy/123',
      expected: 'https://llun.social/api/users/-legacy/statuses/123'
    }
  ])(
    'rewrites legacy handles that start with a dot or dash: $pathname',
    async ({ pathname, expected }) => {
      const request = new NextRequest(`https://llun.social${pathname}`, {
        headers: { Accept: 'application/activity+json' }
      })

      const response = await proxy(request)

      expect(response?.headers.get('x-middleware-rewrite')).toBe(expected)
    }
  )

  it('forwards the original profile path and query to the layout redirect', async () => {
    const pathname = '/@alice/albums/album%2Fone'
    const search = '?tab=photos&cursor=a%2Fb'
    const request = new NextRequest(
      `https://public.example.com${pathname}${search}`,
      { headers: { host: 'public.example.com' } }
    )

    const response = await proxy(request)

    expect(response?.headers.get('x-middleware-rewrite')).toBe(
      'https://public.example.com/@alice@public.example.com/albums/album%2Fone?tab=photos&cursor=a%2Fb'
    )
    expect(
      response?.headers.get(
        'x-middleware-request-x-activities-local-handle-path'
      )
    ).toBe(pathname)
    expect(
      response?.headers.get(
        'x-middleware-request-x-activities-local-handle-search'
      )
    ).toBe(search)
  })

  // The [actor] layout trusts the x-activities-local-handle-* pair to 308 the
  // captured path, so a client-set value must never reach it on a path the
  // proxy does not rewrite. Next applies a middleware request-headers
  // override by DELETING every request header the override list does not
  // name, so the pair being absent from the list is what strips it.
  it('drops client-sent local-handle headers on a path it does not rewrite', async () => {
    const request = new NextRequest('https://public.example.com/about', {
      headers: {
        host: 'public.example.com',
        'x-activities-local-handle-path': '/@bob/../../admin',
        'x-activities-local-handle-search': '?x=evil'
      }
    })

    const response = await proxy(request)

    const overridden =
      response?.headers.get('x-middleware-override-headers') ?? ''
    expect(overridden).not.toBe('')
    expect(overridden.split(',').map((key) => key.trim())).not.toContain(
      'x-activities-local-handle-path'
    )
    expect(overridden.split(',').map((key) => key.trim())).not.toContain(
      'x-activities-local-handle-search'
    )
    expect(
      response?.headers.get(
        'x-middleware-request-x-activities-local-handle-path'
      )
    ).toBeNull()
  })

  // A document request always builds the override now, to carry the nonce; the
  // local-handle pair is still absent from it, so a client-set value is
  // stripped. A non-document request (an API call) still forwards untouched.
  it('builds the request override for a document request to carry the nonce', async () => {
    const request = new NextRequest('https://public.example.com/about', {
      headers: { host: 'public.example.com' }
    })

    const response = await proxy(request)

    const overridden = (
      response?.headers.get('x-middleware-override-headers') ?? ''
    )
      .split(',')
      .map((key) => key.trim())
    expect(overridden).toContain('x-nonce')
    expect(overridden).toContain('content-security-policy')
    expect(overridden).not.toContain('x-activities-local-handle-path')
  })

  it('forwards a non-document request without a request-header override', async () => {
    const request = new NextRequest(
      'https://public.example.com/api/v1/statuses',
      {
        headers: { host: 'public.example.com' }
      }
    )

    const response = await proxy(request)

    expect(response?.headers.get('x-middleware-override-headers')).toBeNull()
  })

  // On the paths the proxy DOES rewrite to the profile, its own values win
  // over whatever the client sent.
  it('overwrites client-sent local-handle headers on the profile rewrite', async () => {
    const request = new NextRequest('https://public.example.com/@alice', {
      headers: {
        host: 'public.example.com',
        'x-activities-local-handle-path': '/@bob/../../admin',
        'x-activities-local-handle-search': '?x=evil'
      }
    })

    const response = await proxy(request)

    expect(
      response?.headers.get(
        'x-middleware-request-x-activities-local-handle-path'
      )
    ).toBe('/@alice')
    expect(
      response?.headers.get(
        'x-middleware-request-x-activities-local-handle-search'
      )
    ).toBe('')
  })

  // Only the dot segments are refused: a rewrite to `/api/users/.` or
  // `/api/users/..` would be collapsed by the URL parser onto `/api`.
  it.each(['/@..', '/@.'])(
    'does not rewrite the dot segment $pathname into the users API',
    async (pathname) => {
      const request = new NextRequest(`https://public.example.com${pathname}`, {
        headers: { Accept: 'application/activity+json' }
      })

      const response = await proxy(request)

      expect(response?.headers.get('x-middleware-rewrite')).toBe(
        `https://public.example.com${pathname}@public.example.com`
      )
    }
  )

  it('hands a bare handle on HEAD to the app when the host is not in the env', async () => {
    const request = new NextRequest('https://internal.example.com/@alice', {
      method: 'HEAD',
      headers: {
        host: 'internal.example.com'
      }
    })

    const response = await proxy(request)

    expect(response?.headers.get('x-middleware-rewrite')).toBe(
      'https://internal.example.com/api/handle-redirect?path=%2F%40alice&query='
    )
  })

  describe('RSS feeds', () => {
    it.each([
      ['/@alice.rss', '/api/rss/users/alice'],
      ['/@alice.name-test.rss', '/api/rss/users/alice.name-test'],
      ['/users/alice.rss', '/api/rss/users/alice'],
      ['/@alice/fitness.rss', '/api/rss/users/alice/fitness'],
      ['/tags/birds.rss', '/api/rss/tags/birds']
    ])('rewrites %s to its feed handler', async (pathname, target) => {
      for (const accept of [
        null,
        'application/rss+xml, */*',
        'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      ]) {
        const request = new NextRequest(
          `https://public.example.com${pathname}?utm=1`,
          {
            headers: {
              host: 'public.example.com',
              ...(accept ? { Accept: accept } : null)
            }
          }
        )

        const response = await proxy(request)

        expect(response?.headers.get('x-middleware-rewrite')).toBe(
          `https://public.example.com${target}`
        )
        // A feed is not an HTML document: no nonce is minted for it.
        expect(response?.headers.get('x-middleware-request-x-nonce')).toBeNull()
      }
    })

    // Neither a fitness feed nor a tag feed address can name an actor or a
    // status, so they stay feeds whatever the Accept header says.
    it.each([
      ['/@alice/fitness.rss', '/api/rss/users/alice/fitness'],
      ['/tags/birds.rss', '/api/rss/tags/birds']
    ])(
      'rewrites %s to its feed handler for a JSON Accept too',
      async (pathname, target) => {
        for (const accept of [
          'application/activity+json',
          'application/ld+json; profile="https://www.w3.org/ns/activitystreams"',
          'application/json'
        ]) {
          const response = await proxy(
            new NextRequest(`https://public.example.com${pathname}`, {
              headers: { host: 'public.example.com', Accept: accept }
            })
          )

          expect(response?.headers.get('x-middleware-rewrite')).toBe(
            `https://public.example.com${target}`
          )
        }
      }
    )

    // `river.rss` is a valid legacy local username, so `/users/river.rss` is
    // its canonical actor id and `/@river.rss` its handle. A remote server
    // dereferencing either asks for ActivityPub and must get the actor, not
    // the feed of `river`.
    it.each([
      'application/activity+json',
      'application/ld+json; profile="https://www.w3.org/ns/activitystreams"',
      'application/json'
    ])(
      'serves the actor river.rss, not a feed, for Accept %s',
      async (accept) => {
        const handle = await proxy(
          new NextRequest('https://public.example.com/@river.rss', {
            headers: { host: 'public.example.com', Accept: accept }
          })
        )
        expect(handle?.headers.get('x-middleware-rewrite')).toBe(
          'https://public.example.com/api/users/river.rss'
        )

        // The canonical id falls through to next.config's `/users/*`
        // rewrite onto the actor route.
        const actorId = await proxy(
          new NextRequest('https://public.example.com/users/river.rss', {
            headers: { host: 'public.example.com', Accept: accept }
          })
        )
        expect(
          actorId?.headers.get('x-middleware-rewrite') ?? ''
        ).not.toContain('/api/rss/')
        expect(actorId?.status).toBe(200)
      }
    )

    // The proxy cannot tell an Admin › Served domains host from an unknown
    // one, but the feed handler resolves the actor on the requested domain
    // itself (headerHost), so a feed is never handed to the handle redirect.
    it('rewrites a feed on a host the env does not list', async () => {
      const request = new NextRequest('https://second.example.com/@alice.rss', {
        headers: { host: 'second.example.com' }
      })

      const response = await proxy(request)

      expect(response?.headers.get('x-middleware-rewrite')).toBe(
        'https://second.example.com/api/rss/users/alice'
      )
    })

    it('keeps ActivityPub negotiation and the profile rewrite for /@user', async () => {
      const activityPub = await proxy(
        new NextRequest('https://public.example.com/@alice', {
          headers: {
            host: 'public.example.com',
            Accept: 'application/activity+json'
          }
        })
      )
      expect(activityPub?.headers.get('x-middleware-rewrite')).toBe(
        'https://public.example.com/api/users/alice'
      )

      const page = await proxy(
        new NextRequest('https://public.example.com/@alice', {
          headers: { host: 'public.example.com' }
        })
      )
      expect(page?.headers.get('x-middleware-rewrite')).toBe(
        'https://public.example.com/@alice@public.example.com'
      )
    })

    it.each(['/@alice.rss@public.example.com', '/@..rss', '/tags/123.rss'])(
      'does not treat %s as a feed',
      async (pathname) => {
        const response = await proxy(
          new NextRequest(`https://public.example.com${pathname}`, {
            headers: { host: 'public.example.com' }
          })
        )

        expect(
          response?.headers.get('x-middleware-rewrite') ?? ''
        ).not.toContain('/api/rss/')
      }
    )

    it('refuses a POST to a feed address', async () => {
      const response = await proxy(
        new NextRequest('https://public.example.com/@alice.rss', {
          method: 'POST',
          headers: { host: 'public.example.com' }
        })
      )

      expect(response?.status).toBe(405)
    })
  })

  describe('album pages', () => {
    it('does not rewrite a JSON request for an album page into the status API', async () => {
      for (const accept of [
        'application/activity+json',
        'application/json',
        'application/ld+json'
      ]) {
        const request = new NextRequest(
          'https://llun.social/@u@d.com/albums/abc',
          { method: 'GET', headers: { Accept: accept } }
        )

        const response = await proxy(request)

        expect(response?.headers.get('x-middleware-rewrite')).toBeNull()
      }
    })

    it('still rewrites a status request, which the album path must not be confused with', async () => {
      const request = new NextRequest('https://llun.social/@u/abc', {
        method: 'GET',
        headers: { Accept: 'application/activity+json' }
      })

      const response = await proxy(request)

      expect(response?.headers.get('x-middleware-rewrite')).toBe(
        'https://llun.social/api/users/u/statuses/abc'
      )
    })

    it('adds the host to a handle with none, keeping the album path', async () => {
      const request = new NextRequest(
        'https://public.example.com/@u/albums/abc',
        {
          method: 'GET',
          headers: { host: 'public.example.com' }
        }
      )

      const response = await proxy(request)

      expect(response?.headers.get('x-middleware-rewrite')).toBe(
        'https://public.example.com/@u@public.example.com/albums/abc'
      )
    })
  })

  describe('signed-out page limit', () => {
    const open = (
      path: string,
      init: ConstructorParameters<typeof NextRequest>[1] = {}
    ) =>
      proxy(
        new NextRequest(`https://llun.social${path}`, {
          ...init,
          headers: {
            host: 'llun.social',
            'x-forwarded-for': '192.0.2.1',
            ...init.headers
          }
        })
      )
    const reachLimit = async () => {
      for (let i = 0; i < SIGNED_OUT_PAGE_LIMIT; i += 1) await open('/explore')
    }

    beforeEach(() => {
      vi.stubEnv('ACTIVITIES_TRUST_PROXY_IP_HEADERS', 'true')
      vi.stubEnv('ACTIVITIES_TRUST_PROXY_IP_HEADER', 'x-forwarded-for')
      resetTrustProxyIpHeadersConfigCacheForTests()
      resetSignedOutPageLimitForTests()
    })

    afterEach(() => {
      vi.unstubAllEnvs()
      resetTrustProxyIpHeadersConfigCacheForTests()
      resetSignedOutPageLimitForTests()
    })

    it('answers the page after the limit with the 429 card', async () => {
      await reachLimit()
      const response = await open('/@ada@example.com?tab=replies')
      const html = (await response?.text()) ?? ''
      const csp = response?.headers.get('Content-Security-Policy') ?? ''
      const nonce = csp.match(/'nonce-([^']+)'/)?.[1]

      expect(response?.status).toBe(429)
      expect(response?.headers.get('Retry-After')).toBe('600')
      expect(response?.headers.get('Cache-Control')).toBe('no-store')
      expect(response?.headers.get('Content-Type')).toContain('text/html')
      expect(response?.headers.get('x-middleware-next')).toBeNull()
      expect(nonce).toBeTruthy()
      expect(html).toContain(`<script nonce="${nonce}">`)
      expect(html).toContain('Too many requests')
      expect(html).toContain(
        '/auth/signin?redirectBack=%2F%40ada%40example.com%3Ftab%3Dreplies'
      )
    })

    it('limits embedded posts, in a card other sites can still frame', async () => {
      await reachLimit()
      const response = await open('/embed/@ada/post-1')

      expect(response?.status).toBe(429)
      expect(response?.headers.get('Cache-Control')).toBe('no-store')
      expect(response?.headers.get('Content-Security-Policy')).toContain(
        'frame-ancestors *'
      )
      expect(await response?.text()).toContain('target="_blank"')
    })

    it('counts a remote handle asked for with an ActivityPub Accept, which renders the page', async () => {
      await reachLimit()
      const response = await open('/@ada@example.com', {
        headers: { Accept: 'application/activity+json' }
      })
      expect(response?.status).toBe(429)
    })

    it.each([
      ['POST', '/tags/birds', { 'next-action': 'made-up' }],
      ['POST', '/%40ada@example.com', { 'next-action': 'made-up' }],
      ['QUERY', '/tags/birds', {}],
      ['HEAD', '/tags/birds', {}]
    ])(
      'counts and refuses a %s to %s, which renders the page too',
      async (method, path, headers) => {
        for (let i = 0; i < SIGNED_OUT_PAGE_LIMIT; i += 1) {
          const response = await open(path, { method, headers })
          expect(response?.status).toBe(200)
        }
        const response = await open(path, { method, headers })
        expect(response?.status).toBe(429)
      }
    )

    it.each([
      ['an RSS feed', '/@ada.rss', {}],
      ['an actor document', '/@ada', { Accept: 'application/activity+json' }],
      [
        'a status document',
        '/@ada/post-1',
        { Accept: 'application/activity+json' }
      ],
      ['an API route', '/api/v1/timelines/public', {}],
      ['the sign-in page', '/auth/signin', {}],
      ['the service worker', '/sw.js', {}]
    ])('still serves %s to a limited address', async (_, path, headers) => {
      await reachLimit()
      await open('/explore')
      const response = await open(path, { headers })
      expect(response?.status).toBe(200)
    })
  })

  it('sets no-cache headers on /sw.js', async () => {
    const request = new NextRequest('https://llun.social/sw.js', {
      method: 'GET'
    })

    const response = await proxy(request)

    expect(response?.headers.get('Cache-Control')).toBe(
      'no-cache, no-store, must-revalidate'
    )
    expect(response?.headers.get('Content-Security-Policy')).toContain(
      "default-src 'none'"
    )
  })

  // Walk proxy.ts's static import graph, reporting every disallowed specifier
  // reached and the files visited on the way. The visited set is returned so a
  // caller can prove the walk got somewhere: if module resolution ever breaks,
  // it collapses to proxy.ts alone and every "no violations" assertion below
  // passes while guarding nothing.
  const walkProxyImportGraph = (disallowed: Set<string>) => {
    const rootDirectory = originalCwd
    const visited = new Set<string>()
    const pending = [path.join(rootDirectory, 'proxy.ts')]
    const violations: string[] = []

    while (pending.length > 0) {
      const currentFile = pending.pop()
      if (!currentFile || visited.has(currentFile)) continue
      visited.add(currentFile)

      const source = fs.readFileSync(currentFile, 'utf-8')
      for (const specifier of getStaticImportSpecifiers(source)) {
        if (disallowed.has(specifier)) {
          violations.push(
            `${path.relative(rootDirectory, currentFile)} imports ${specifier}`
          )
          continue
        }

        const localImport = resolveLocalImport(
          rootDirectory,
          currentFile,
          specifier
        )
        if (localImport) pending.push(localImport)
      }
    }

    return { violations, visited }
  }

  // Both guards exist because the middleware bundle must stay free of Node-only
  // dependencies: filesystem APIs break under the Edge runtime, and the logger
  // drags pino in wholesale (see NODE_ONLY_MODULES).
  it.each([
    { description: 'filesystem modules', disallowed: FILESYSTEM_MODULES },
    { description: 'the logger', disallowed: NODE_ONLY_MODULES }
  ])(
    'keeps the proxy static import graph free of $description',
    ({ disallowed }) => {
      const { violations, visited } = walkProxyImportGraph(disallowed)

      // lib/config/utils.ts is where the logger leaked in from once, reached
      // via lib/config/host. Asserting the walk still gets there is what stops
      // a resolution failure from turning both guards green and inert.
      expect(visited).toContain(path.join(originalCwd, 'lib/config/utils.ts'))
      expect(violations).toEqual([])
    }
  )
})
