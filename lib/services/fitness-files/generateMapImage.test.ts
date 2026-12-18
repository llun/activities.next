import crypto from 'node:crypto'
import sharp from 'sharp'

import { getMapProviderConfig } from '@/lib/config/mapProvider'
import { ROUTE_COLOR } from '@/lib/fitness/routeColor'

import { generateMapImage } from './generateMapImage'

vi.mock('@/lib/config/mapProvider', () => ({
  getMapProviderConfig: vi.fn(),
  getPublicMapProvider: vi.fn()
}))

const mockGetMapProviderConfig = getMapProviderConfig as jest.MockedFunction<
  typeof getMapProviderConfig
>

const applePrivateKey = crypto
  .generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  .privateKey.export({ type: 'pkcs8', format: 'pem' })
  .toString()

const appleProvider = {
  type: 'apple' as const,
  teamId: 'TEAM123',
  keyId: 'KEY456',
  privateKey: applePrivateKey
}

const coordinates = [
  { lat: 37.78, lng: -122.42 },
  { lat: 37.79, lng: -122.41 }
]

const pngTile = async () =>
  sharp({
    create: { width: 256, height: 256, channels: 4, background: '#94a3b8' }
  })
    .png()
    .toBuffer()

// Match on the parsed hostname rather than a substring of the whole URL: an
// `includes('mapbox.com')` style check also matches `evil.com/?x=mapbox.com`,
// which trips CodeQL's js/incomplete-url-substring-sanitization rule.
const hostnameOf = (url: unknown) => new URL(String(url)).hostname

describe('generateMapImage', () => {
  const originalFetch = global.fetch

  afterEach(() => {
    global.fetch = originalFetch
    vi.clearAllMocks()
  })

  it('returns null for empty coordinates', async () => {
    mockGetMapProviderConfig.mockReturnValue({ type: 'osm' })

    const result = await generateMapImage({ coordinates: [] })

    expect(result).toBeNull()
  })

  it('uses the Apple Maps snapshot when the Apple provider is selected', async () => {
    const snapshotBuffer = Buffer.from('apple-snapshot-binary')
    mockGetMapProviderConfig.mockReturnValue(appleProvider)

    global.fetch = vi.fn().mockResolvedValue(
      new Response(snapshotBuffer, {
        status: 200,
        headers: { 'Content-Type': 'image/png' }
      })
    ) as unknown as typeof fetch

    const result = await generateMapImage({ coordinates })

    expect(result).toEqual(snapshotBuffer)
    expect(global.fetch).toHaveBeenCalledTimes(1)
    const requestedUrl = String((global.fetch as jest.Mock).mock.calls[0][0])
    expect(requestedUrl).toContain('snapshot.apple-mapkit.com')
    expect(requestedUrl).toContain('&signature=')
    // Apple clamps each dimension to 640; the 800x600 default is not requested.
    expect(requestedUrl).toContain('size=640x480')
  })

  it('falls back to OSM tiles when the Apple Maps snapshot fails', async () => {
    mockGetMapProviderConfig.mockReturnValue(appleProvider)

    const tileBuffer = await pngTile()
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (hostnameOf(url) === 'snapshot.apple-mapkit.com') {
        return new Response('too long', { status: 413 })
      }
      return new Response(Buffer.from(tileBuffer), {
        status: 200,
        headers: { 'Content-Type': 'image/png' }
      })
    }) as unknown as typeof fetch

    const result = await generateMapImage({ coordinates })

    expect(result?.length).toBeGreaterThan(0)
    const requestedUrls = (global.fetch as jest.Mock).mock.calls.map((call) =>
      String(call[0])
    )
    expect(requestedUrls[0]).toContain('snapshot.apple-mapkit.com')
    expect(requestedUrls.length).toBeGreaterThan(1)
  })

  it('renders OSM map tiles for the keyless OpenStreetMap provider', async () => {
    mockGetMapProviderConfig.mockReturnValue({ type: 'osm' })

    const tileBuffer = await pngTile()
    global.fetch = vi.fn().mockImplementation(async () => {
      return new Response(Buffer.from(tileBuffer), {
        status: 200,
        headers: { 'Content-Type': 'image/png' }
      })
    }) as unknown as typeof fetch

    const result = await generateMapImage({ coordinates })

    expect(result).toBeDefined()
    expect(result?.length).toBeGreaterThan(0)
    expect(global.fetch).toHaveBeenCalled()

    // The route polyline is composited over the tiles. Its 4px stroke is fully
    // opaque at the centre, so the exact route colour is present.
    const { data, info } = await sharp(result!)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    const [red, green, blue] = Buffer.from(ROUTE_COLOR.slice(1), 'hex')
    let hasRoutePixel = false
    for (let offset = 0; offset < data.length; offset += info.channels) {
      if (
        data[offset] === red &&
        data[offset + 1] === green &&
        data[offset + 2] === blue
      ) {
        hasRoutePixel = true
        break
      }
    }
    expect(hasRoutePixel).toBe(true)

    const requestedUrls = (global.fetch as jest.Mock).mock.calls.map((call) =>
      String(call[0])
    )
    expect(
      requestedUrls.every((url) => hostnameOf(url) !== 'api.mapbox.com')
    ).toBe(true)
  })
})
