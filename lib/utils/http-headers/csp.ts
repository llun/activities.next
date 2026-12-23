import { getProxyHostConfig } from '@/lib/config/host'
import { getPublicMapProvider } from '@/lib/config/mapProvider'
import { getSecurityHeaderConfig } from '@/lib/config/securityHeaders'
import {
  BLUESKY_VIDEO_CDN_ORIGIN,
  BLUESKY_VIDEO_ORIGIN
} from '@/lib/types/domain/attachmentHelpers'

import { type SecurityHeader, getStaticSecurityHeaders } from './static'

// Apple MapKit JS: the loader script and its stylesheet are served from Apple's
// CDN, while the tiles, glyphs, and service endpoints live on the wildcard
// `*.apple-mapkit.com` origins. MapKit renders through a WebAssembly module in a
// blob worker, so script-src needs `'wasm-unsafe-eval'` and worker-src needs the
// Apple origin alongside `blob:`.
const APPLE_MAPKIT_CDN_CSP_SOURCES = ['https://cdn.apple-mapkit.com']
const APPLE_MAPKIT_CSP_SOURCES = ['https://*.apple-mapkit.com']

// Free, keyless map provider for the GL maps when Apple Maps is not
// configured: MapLibre GL JS is loaded from jsDelivr and renders OpenFreeMap's
// public vector tiles (see lib/utils/maplibre.ts). The script/style come from the
// CDN; the style JSON, vector tiles, glyphs, and sprite are fetched from (and the
// sprite image is loaded from) the OpenFreeMap origin.
const MAPLIBRE_CDN_CSP_SOURCES = ['https://cdn.jsdelivr.net']
const OPENFREEMAP_CSP_SOURCES = ['https://tiles.openfreemap.org']

// The click-to-play YouTube player in a link preview card. Both URLs are
// derived in the browser from the card's own url — the redirect-resolved one
// this server fetched — never from remote metadata, so these two fixed hosts
// are the feature's entire third-party surface: the player is framed from the
// cookie-light host, and the facade's poster is served from YouTube's image
// host. `child-src` is deliberately not added alongside `frame-src`: it is the
// obsolete fallback, workers keep `worker-src`, and everything not named here
// still falls back to `default-src 'none'`.
const YOUTUBE_EMBED_CSP_SOURCES = ['https://www.youtube-nocookie.com']
const YOUTUBE_POSTER_CSP_SOURCES = ['https://i.ytimg.com']

const isDevelopment = () => process.env.NODE_ENV !== 'production'
const isSafeLocalHostname = (hostname: string) =>
  ['localhost', '127.0.0.1', '[::1]'].includes(hostname.toLowerCase())

const getCspSource = (rawSource: string | undefined) => {
  if (!rawSource?.trim()) return null

  try {
    const url = new URL(
      rawSource.includes('://') ? rawSource : `https://${rawSource}`
    )
    const isLocal = isSafeLocalHostname(url.hostname)
    if (url.protocol !== 'https:' && !(isLocal && isDevelopment())) {
      return null
    }
    if (!isLocal && !url.hostname.includes('.')) return null

    return `${url.protocol}//${url.hostname.toLowerCase()}${url.port ? `:${url.port}` : ''}`
  } catch {
    return null
  }
}

type S3CompatibleStorage = {
  type: string
  bucket: string
  region: string
  hostname?: string
  endpoint?: string
}

const isS3CompatibleStorage = (
  storage: unknown
): storage is S3CompatibleStorage => {
  if (!storage || typeof storage !== 'object') return false

  return (
    'type' in storage &&
    'bucket' in storage &&
    'region' in storage &&
    typeof storage.type === 'string' &&
    typeof storage.bucket === 'string' &&
    typeof storage.region === 'string'
  )
}

const getStorageHostname = (storage: { hostname?: string }) => storage.hostname
const getStorageEndpoint = (storage: { endpoint?: string }) => storage.endpoint

const getDefaultS3CspSources = (storage: unknown) => {
  if (!isS3CompatibleStorage(storage)) return []

  const hasCustomEndpoint = Boolean(storage.endpoint?.trim())
  const allowsDefaultS3Sources =
    ['s3', 'object'].includes(storage.type) && !hasCustomEndpoint

  if (!allowsDefaultS3Sources) {
    return []
  }

  const bucket = storage.bucket.trim()
  const region = storage.region.trim()
  if (!bucket || !region || region.toLowerCase() === 'auto') return []

  return [
    `https://${bucket}.s3.${region}.amazonaws.com`,
    `https://s3.${region}.amazonaws.com`
  ]
}

const getConfiguredCspSources = (sources: string[]) =>
  sources.flatMap((source) => {
    const cspSource = getCspSource(source)
    return cspSource ? [cspSource] : []
  })

const getRemoteMediaCspSources = (
  allowRemoteMediaDomains: ReturnType<
    typeof getSecurityHeaderConfig
  >['allowRemoteMediaDomains']
) => {
  if (allowRemoteMediaDomains === null) return ['https:']
  if (allowRemoteMediaDomains.length === 0) return []

  const remoteMediaSources = getConfiguredCspSources(allowRemoteMediaDomains)
  return remoteMediaSources.length > 0 ? remoteMediaSources : ['https:']
}

// Whether remote media sources (as `getRemoteMediaCspSources` returns them)
// already let the page load from an https origin: `https:`, the origin itself,
// or a `https://*.parent` wildcard over it.
const remoteMediaSourcesAllow = (sources: string[], origin: string) => {
  const hostname = new URL(origin).hostname
  return sources.some((source) => {
    if (source === origin) return true
    if (source === 'https:') return origin.startsWith('https://')
    const wildcard = /^https:\/\/\*\.([^/:]+)$/.exec(source)
    return Boolean(wildcard && hostname.endsWith(`.${wildcard[1]}`))
  })
}

let cachedContentSecurityPolicy: string | null = null
let cachedEmbedContentSecurityPolicy: string | null = null

export const resetContentSecurityPolicyCacheForTests = () => {
  if (!process.env.VITEST) {
    throw new Error('resetContentSecurityPolicyCacheForTests is test-only')
  }

  cachedContentSecurityPolicy = null
  cachedEmbedContentSecurityPolicy = null
}

// Builds the policy with a caller-supplied `frame-ancestors` value: `'none'` for
// the app at large, `*` for the public `/embed/*` widgets that are meant to be
// embedded on third-party sites.
//
// `nonce` is the per-request value proxy.ts generates for a document request.
// With it, `script-src` carries `'nonce-<value>'` and `'strict-dynamic'` and no
// `'unsafe-inline'`: only scripts Next tags with the nonce (and scripts those
// create) run. The host sources stay as the CSP2 fallback — a browser that does
// not understand `'strict-dynamic'` ignores it and falls back to the allowlist.
// Without a nonce (API responses, the stored-file route, the share-target
// redirect) the policy is the same minus the nonce and `'strict-dynamic'`; it
// never allows `'unsafe-inline'` script.
const buildContentSecurityPolicy = (
  frameAncestors: string,
  nonce?: string
): string => {
  const {
    allowMediaDomains,
    allowRemoteMediaDomains,
    mediaStorage,
    fitnessStorage,
    photoEditorModelOrigins
  } = getSecurityHeaderConfig()
  const mediaStorageSource = getCspSource(getStorageHostname(mediaStorage))
  const fitnessStorageSource = getCspSource(getStorageHostname(fitnessStorage))
  const mediaStorageEndpointSource = getCspSource(
    getStorageEndpoint(mediaStorage)
  )
  const fitnessStorageEndpointSource = getCspSource(
    getStorageEndpoint(fitnessStorage)
  )
  // The browser-facing map provider decides which map origins the page needs.
  // `getPublicMapProvider` already resolves the fallbacks (incomplete Apple
  // credentials degrade to keyless OSM), so the two branches below are mutually
  // exclusive.
  const mapProvider = getPublicMapProvider().type
  const allowAppleMapSources = mapProvider === 'apple'
  // Without a browser-usable Apple provider the maps fall back to the
  // keyless MapLibre + OpenFreeMap stack, so allow those origins instead.
  const allowFreeMapSources = mapProvider === 'osm'
  // The photo editor's subject model (SlimSAM on onnxruntime-web): the
  // browser downloads the model files from these origins and compiles the
  // runtime's WebAssembly, which needs `'wasm-unsafe-eval'` like MapKit. Both
  // are added only while the model is on (ACTIVITIES_PHOTO_MASK_MODEL_BASE_URL
  // is not `off`). The origins come from the validated config, already in CSP
  // source form (the default includes the `*.hf.co` wildcard).
  const allowPhotoEditorModel = photoEditorModelOrigins !== null
  const photoEditorModelSources = photoEditorModelOrigins ?? []
  const serviceMediaSources = getConfiguredCspSources(allowMediaDomains)
  const remoteMediaSources = getRemoteMediaCspSources(allowRemoteMediaDomains)
  // The canonical app origin (ACTIVITIES_HOST). Server-rendered pages load the
  // logo from this absolute origin so it resolves even when the page is served
  // on a CDN alias domain; allow it explicitly so an operator with a strict
  // ACTIVITIES_ALLOW_REMOTE_MEDIA_DOMAINS allowlist doesn't block the logo.
  // Left out when that list already lets it load (its default does), so the
  // header does not name the server's address on a domain that never shows it.
  // Read via the sub-path host config (not the @/lib/config barrel) to keep the
  // proxy's static import graph free of filesystem modules. getCspSource
  // normalizes a bare host to https, matching getBaseURL()'s default scheme; the
  // two only diverge under ACTIVITIES_INSECURE_AUTH=true, which is local-dev-only
  // (served over http from 'self') and must not be paired with a CDN-fronted host.
  const appOriginSource = getCspSource(getProxyHostConfig().host)
  // hls.js fetches a Bluesky video's playlist and segments from the host the
  // web UI plays them from and the CDN it redirects segments to, so both join
  // `connect-src` when remote media may already load from both. An allowlist
  // that leaves either out keeps them out, and the video links to Bluesky.
  // Safari plays the same playlist natively under `media-src`.
  const blueskyVideoOrigins = [BLUESKY_VIDEO_ORIGIN, BLUESKY_VIDEO_CDN_ORIGIN]
  const blueskyVideoSources = blueskyVideoOrigins.every((origin) =>
    remoteMediaSourcesAllow(remoteMediaSources, origin)
  )
    ? blueskyVideoOrigins
    : []
  const connectSources = Array.from(
    new Set([
      "'self'",
      ...(allowFreeMapSources ? OPENFREEMAP_CSP_SOURCES : []),
      ...(allowAppleMapSources ? APPLE_MAPKIT_CSP_SOURCES : []),
      ...(mediaStorageSource ? [mediaStorageSource] : []),
      ...(fitnessStorageSource ? [fitnessStorageSource] : []),
      ...(mediaStorageEndpointSource ? [mediaStorageEndpointSource] : []),
      ...(fitnessStorageEndpointSource ? [fitnessStorageEndpointSource] : []),
      ...getDefaultS3CspSources(mediaStorage),
      ...getDefaultS3CspSources(fitnessStorage),
      ...photoEditorModelSources,
      ...blueskyVideoSources,
      ...(isDevelopment() ? ['ws:', 'wss:'] : [])
    ])
  ).join(' ')
  const imageSources = Array.from(
    new Set([
      "'self'",
      'data:',
      'blob:',
      ...(appOriginSource &&
      !remoteMediaSourcesAllow(remoteMediaSources, appOriginSource)
        ? [appOriginSource]
        : []),
      ...(allowFreeMapSources ? OPENFREEMAP_CSP_SOURCES : []),
      ...(allowAppleMapSources ? APPLE_MAPKIT_CSP_SOURCES : []),
      // Unconditional, unlike everything below it. The YouTube facade's poster
      // is not federated media an operator is choosing to trust — it is a
      // first-party feature of this app pointed at one fixed host — so a
      // narrowed (or emptied) ACTIVITIES_ALLOW_REMOTE_MEDIA_DOMAINS must not
      // silently blank the thumbnail of every video card.
      ...YOUTUBE_POSTER_CSP_SOURCES,
      ...remoteMediaSources,
      ...serviceMediaSources,
      ...(mediaStorageSource ? [mediaStorageSource] : [])
    ])
  ).join(' ')
  const mediaSources = Array.from(
    new Set([
      "'self'",
      ...remoteMediaSources,
      ...serviceMediaSources,
      ...(mediaStorageSource ? [mediaStorageSource] : []),
      'blob:'
    ])
  ).join(' ')
  const scriptSources = Array.from(
    new Set([
      "'self'",
      ...(nonce ? [`'nonce-${nonce}'`, "'strict-dynamic'"] : []),
      ...(isDevelopment() ? ["'unsafe-eval'"] : []),
      ...(allowFreeMapSources ? MAPLIBRE_CDN_CSP_SOURCES : []),
      ...(allowAppleMapSources
        ? [...APPLE_MAPKIT_CDN_CSP_SOURCES, "'wasm-unsafe-eval'"]
        : []),
      ...(allowPhotoEditorModel ? ["'wasm-unsafe-eval'"] : [])
    ])
  ).join(' ')
  const styleSources = [
    "'self'",
    "'unsafe-inline'",
    ...(allowFreeMapSources ? MAPLIBRE_CDN_CSP_SOURCES : []),
    ...(allowAppleMapSources ? APPLE_MAPKIT_CDN_CSP_SOURCES : [])
  ].join(' ')
  const workerSources = [
    "'self'",
    'blob:',
    ...(allowAppleMapSources ? APPLE_MAPKIT_CSP_SOURCES : [])
  ].join(' ')

  const csp = [
    "default-src 'none'",
    "base-uri 'self'",
    "object-src 'none'",
    // The only origin this app ever puts in a frame. Note this is the opposite
    // direction to `frame-ancestors` below: that one says who may frame US.
    `frame-src ${YOUTUBE_EMBED_CSP_SOURCES.join(' ')}`,
    `frame-ancestors ${frameAncestors}`,
    "form-action 'self'",
    // Next tags its own hydration scripts with the request nonce, and the app
    // tags its inline scripts (the theme bootstrap and JSON-LD) with the same
    // value. `'strict-dynamic'` lets those scripts load the map bundles they
    // inject; the host sources below are the CSP2 fallback for browsers that
    // ignore it.
    `script-src ${scriptSources}`,
    `style-src ${styleSources}`,
    // Federated browser media defaults to HTTPS unless an operator narrows it
    // with allowRemoteMediaDomains. Service-owned media domains are additive.
    // next/image optimization is disabled so this does not reintroduce arbitrary
    // server-side media fetches.
    `img-src ${imageSources}`,
    `connect-src ${connectSources}`,
    "font-src 'self' data:",
    "manifest-src 'self'",
    `media-src ${mediaSources}`,
    `worker-src ${workerSources}`
  ].join('; ')

  return csp
}

export const getContentSecurityPolicy = (nonce?: string) => {
  // A nonce makes the policy unique to the request, so it is never cached.
  if (nonce) return buildContentSecurityPolicy("'none'", nonce)
  if (cachedContentSecurityPolicy) return cachedContentSecurityPolicy

  cachedContentSecurityPolicy = buildContentSecurityPolicy("'none'")
  return cachedContentSecurityPolicy
}

// CSP for the public `/embed/*` widgets: identical to the app policy but with
// `frame-ancestors *` so any site can embed the heatmap iframe. Operators who
// want to restrict embedding can front the app with their own header rules.
export const getEmbedContentSecurityPolicy = (nonce?: string) => {
  if (nonce) return buildContentSecurityPolicy('*', nonce)
  if (cachedEmbedContentSecurityPolicy) return cachedEmbedContentSecurityPolicy

  cachedEmbedContentSecurityPolicy = buildContentSecurityPolicy('*')
  return cachedEmbedContentSecurityPolicy
}

export const getContentSecurityPolicyHeader = (
  nonce?: string
): SecurityHeader => ({
  key: 'Content-Security-Policy',
  value: getContentSecurityPolicy(nonce)
})

export const getEmbedContentSecurityPolicyHeader = (
  nonce?: string
): SecurityHeader => ({
  key: 'Content-Security-Policy',
  value: getEmbedContentSecurityPolicy(nonce)
})

// The policy for `GET /api/v1/files/...`, which serves stored upload bytes from
// the app's own origin. The app policy allows script only through a per-request
// nonce, so a stored object that a browser renders as a document — an HTML or
// SVG body, whatever its declared type — could not run script as this origin
// anyway; `sandbox` makes that explicit by giving such a document an opaque
// origin with scripts disabled, and `default-src 'none'` stops it loading
// anything. Neither affects an `<img>` or `<video>` embedding the file
// elsewhere: a subresource's own CSP only applies when it is navigated to as a
// document. Same shape GitHub serves raw user content with.
export const MEDIA_FILE_CONTENT_SECURITY_POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; sandbox"

export const getMediaFileContentSecurityPolicyHeader = (): SecurityHeader => ({
  key: 'Content-Security-Policy',
  value: MEDIA_FILE_CONTENT_SECURITY_POLICY
})

export const getSecurityHeaders = ({
  includeContentSecurityPolicy = true,
  includeStaticSecurityHeaders = true
} = {}): SecurityHeader[] => [
  ...(includeContentSecurityPolicy ? [getContentSecurityPolicyHeader()] : []),
  ...(includeStaticSecurityHeaders ? getStaticSecurityHeaders() : [])
]
