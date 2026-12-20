import { NextRequest } from 'next/server'

import { Database } from '@/lib/database/types'
import { GENERATE_FITNESS_ROUTE_HEATMAP_JOB_NAME } from '@/lib/jobs/names'
import { ACTOR1_ID, seedActor1 } from '@/lib/stub/seed/actor1'
import { FULL_MAP_PYRAMID_VARIANT } from '@/lib/types/database/fitnessRouteHeatmapTile'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { logger } from '@/lib/utils/logger'

import { DELETE, GET, POST } from './route'

const mockGetServerSession = vi.fn()
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockGetServerSession()
}))

const mockGetActorFromSession = vi.fn()
vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: (...args: unknown[]) => mockGetActorFromSession(...args)
}))

vi.mock('@/lib/utils/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

const mockPublish = vi.fn()
vi.mock('@/lib/services/queue', () => ({
  getQueue: () => ({ publish: mockPublish })
}))

type MockDatabase = Pick<
  Database,
  | 'getFitnessRouteHeatmapByKey'
  | 'deleteFitnessRouteHeatmap'
  | 'cancelFitnessRouteHeatmapGeneration'
  | 'getFitnessRouteHeatmapPyramid'
  | 'touchFitnessRouteHeatmapPyramidOpened'
  | 'getRouteHeatmapFilterOptions'
>

let mockDatabase: MockDatabase | null = null
vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

describe('/api/v1/accounts/[id]/fitness-route-heatmap', () => {
  const mockDb: jest.Mocked<MockDatabase> = {
    getFitnessRouteHeatmapByKey: vi.fn(),
    deleteFitnessRouteHeatmap: vi.fn(),
    cancelFitnessRouteHeatmapGeneration: vi.fn(),
    getFitnessRouteHeatmapPyramid: vi.fn(),
    touchFitnessRouteHeatmapPyramidOpened: vi.fn(),
    getRouteHeatmapFilterOptions: vi.fn()
  }

  const encodedId = ACTOR1_ID.replace('https://', '').replaceAll('/', ':')
  const baseUrl = `http://llun.test/api/v1/accounts/${encodedId}/fitness-route-heatmap`

  // New region model: a region scope is a sorted, ';'-joined list of `rect:`
  // bounding-box tokens. REGION is a single canonical rectangle; REGION_A/B form
  // a two-rectangle scope whose canonical (sorted) order is `${REGION_B};${REGION_A}`.
  const REGION = 'rect:52.00,5.00,51.00,6.00'
  const REGION_A = 'rect:53.00,3.00,52.00,4.00'
  const REGION_B = 'rect:52.00,5.00,51.00,6.00'
  const REGION_CANONICAL = `${REGION_B};${REGION_A}`

  beforeAll(() => {
    mockDatabase = mockDb
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor1.email }
    })
    mockGetActorFromSession.mockResolvedValue({
      ...seedActor1,
      id: ACTOR1_ID
    })
    mockPublish.mockResolvedValue(undefined)
    mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue(null)
    mockDb.deleteFitnessRouteHeatmap.mockResolvedValue(true)
    mockDb.cancelFitnessRouteHeatmapGeneration.mockResolvedValue(true)
    mockDb.getFitnessRouteHeatmapPyramid.mockResolvedValue(null)
    mockDb.touchFitnessRouteHeatmapPyramidOpened.mockResolvedValue(true)
    mockDb.getRouteHeatmapFilterOptions.mockResolvedValue({
      sports: [],
      years: []
    })
  })

  it('returns route payload for an owner request', async () => {
    const createdTime = Date.now()
    const updatedTime = createdTime + 1000
    mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue({
      id: 'route-heatmap-1',
      actorId: ACTOR1_ID,
      activityType: 'running',
      periodType: 'yearly',
      periodKey: '2026',
      region: '',
      status: 'completed',
      bounds: {
        minLat: 52,
        maxLat: 53,
        minLng: 4,
        maxLng: 5
      },
      segments: [
        {
          points: [
            { lat: 52.1, lng: 4.2 },
            { lat: 52.2, lng: 4.3 }
          ]
        }
      ],
      activityCount: 1,
      pointCount: 2,
      totalCount: 3,
      cursorOffset: 0,
      isPartial: false,
      createdAt: createdTime,
      updatedAt: updatedTime
    })

    const request = new NextRequest(
      `${baseUrl}?period_type=yearly&period_key=2026&activity_type=running`
    )
    const response = await GET(request, {
      params: Promise.resolve({ id: encodedId })
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      heatmap: {
        id: 'route-heatmap-1',
        activityType: 'running',
        periodType: 'yearly',
        periodKey: '2026',
        region: '',
        status: 'completed',
        bounds: {
          minLat: 52,
          maxLat: 53,
          minLng: 4,
          maxLng: 5
        },
        segments: [
          {
            points: [
              { lat: 52.1, lng: 4.2 },
              { lat: 52.2, lng: 4.3 }
            ]
          }
        ],
        activityCount: 1,
        pointCount: 2,
        totalCount: 3,
        cursorOffset: 0,
        isPartial: false,
        shareToken: null,
        error: null,
        tileSource: null,
        tileBuild: null,
        createdAt: createdTime,
        updatedAt: updatedTime
      }
    })
  })

  describe('tile source', () => {
    const allTimeHeatmap = {
      id: 'route-heatmap-all',
      actorId: ACTOR1_ID,
      periodType: 'all_time' as const,
      periodKey: 'all',
      region: '',
      status: 'completed' as const,
      segments: [],
      activityCount: 1,
      pointCount: 2,
      totalCount: 3,
      cursorOffset: 0,
      isPartial: false,
      createdAt: 1,
      updatedAt: 2
    }

    const sportPyramid = {
      variantKey: 'all_time:all:running',
      id: 'pyramid-running',
      actorId: ACTOR1_ID,
      status: 'completed' as const,
      version: 2,
      claimSeq: 1,
      totalCount: 3,
      scannedCount: 3,
      activityCount: 3,
      tileCount: 2,
      pointCount: 8,
      createdAt: 1,
      updatedAt: 2
    }

    it('reports the ladder once the pyramid has completed a build', async () => {
      mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue(allTimeHeatmap)
      mockDb.getFitnessRouteHeatmapPyramid.mockResolvedValue({
        variantKey: FULL_MAP_PYRAMID_VARIANT,
        id: 'pyramid-1',
        actorId: ACTOR1_ID,
        status: 'completed',
        version: 3,
        claimSeq: 1,
        totalCount: 3,
        scannedCount: 3,
        activityCount: 3,
        tileCount: 2,
        pointCount: 8,
        createdAt: 1,
        updatedAt: 2
      })

      const response = await GET(
        new NextRequest(`${baseUrl}?period_type=all_time&period_key=all`),
        { params: Promise.resolve({ id: encodedId }) }
      )

      const { heatmap } = await response.json()
      expect(heatmap.tileSource).toEqual({
        version: 3,
        minZoom: 4,
        maxZoom: 16,
        ladder: [4, 6, 8, 10, 12, 14, 16],
        extent: 256,
        variant: ''
      })
      expect(heatmap.tileBuild).toEqual({
        status: 'completed',
        scannedCount: 3,
        totalCount: 3
      })
      // The full map is never evicted, so opening it records nothing.
      expect(
        mockDb.touchFitnessRouteHeatmapPyramidOpened
      ).not.toHaveBeenCalled()
    })

    it('reports none while the pyramid is still building', async () => {
      mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue(allTimeHeatmap)
      mockDb.getFitnessRouteHeatmapPyramid.mockResolvedValue({
        variantKey: FULL_MAP_PYRAMID_VARIANT,
        id: 'pyramid-1',
        actorId: ACTOR1_ID,
        status: 'generating',
        version: 3,
        claimSeq: 1,
        totalCount: 3,
        scannedCount: 1,
        activityCount: 1,
        tileCount: 1,
        pointCount: 4,
        createdAt: 1,
        updatedAt: 2
      })

      const response = await GET(
        new NextRequest(`${baseUrl}?period_type=all_time&period_key=all`),
        { params: Promise.resolve({ id: encodedId }) }
      )

      const { heatmap } = await response.json()
      expect(heatmap.tileSource).toBeNull()
      // Mirrors the row so the page can say the map is still sharpening.
      expect(heatmap.tileBuild).toEqual({
        status: 'generating',
        scannedCount: 1,
        totalCount: 3
      })
    })

    it('reports a failed build with its error', async () => {
      mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue(allTimeHeatmap)
      mockDb.getFitnessRouteHeatmapPyramid.mockResolvedValue({
        ...sportPyramid,
        variantKey: FULL_MAP_PYRAMID_VARIANT,
        status: 'failed',
        error: 'Memory guard tripped'
      })

      const response = await GET(
        new NextRequest(`${baseUrl}?period_type=all_time&period_key=all`),
        { params: Promise.resolve({ id: encodedId }) }
      )

      const { heatmap } = await response.json()
      expect(heatmap.tileSource).toBeNull()
      // The status, never the raw reason, which can name infrastructure.
      expect(heatmap.tileBuild).toEqual({
        status: 'failed',
        scannedCount: 3,
        totalCount: 3
      })
    })

    it("serves a sport's own pyramid and records that it was opened", async () => {
      mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue({
        ...allTimeHeatmap,
        activityType: 'running'
      })
      mockDb.getFitnessRouteHeatmapPyramid.mockResolvedValue(sportPyramid)

      const response = await GET(
        new NextRequest(
          `${baseUrl}?period_type=all_time&period_key=all&activity_type=running`
        ),
        { params: Promise.resolve({ id: encodedId }) }
      )

      const { heatmap } = await response.json()
      expect(mockDb.getFitnessRouteHeatmapPyramid).toHaveBeenCalledWith({
        actorId: ACTOR1_ID,
        variantKey: 'all_time:all:running'
      })
      expect(heatmap.tileSource).toEqual(
        expect.objectContaining({ version: 2, variant: 'all_time:all:running' })
      )
      expect(mockDb.touchFitnessRouteHeatmapPyramidOpened).toHaveBeenCalledWith(
        {
          actorId: ACTOR1_ID,
          variantKey: 'all_time:all:running',
          openedAt: expect.any(Number)
        }
      )
    })

    it('reads the pyramid of a year for every sport', async () => {
      mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue({
        ...allTimeHeatmap,
        periodType: 'yearly',
        periodKey: '2024'
      })

      await GET(
        new NextRequest(`${baseUrl}?period_type=yearly&period_key=2024`),
        { params: Promise.resolve({ id: encodedId }) }
      )

      expect(mockDb.getFitnessRouteHeatmapPyramid).toHaveBeenCalledWith({
        actorId: ACTOR1_ID,
        variantKey: 'yearly:2024:'
      })
      // Nothing to keep alive: this scope has no pyramid yet.
      expect(
        mockDb.touchFitnessRouteHeatmapPyramidOpened
      ).not.toHaveBeenCalled()
    })

    it('does not record opening a build that never completed', async () => {
      mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue({
        ...allTimeHeatmap,
        activityType: 'running'
      })
      mockDb.getFitnessRouteHeatmapPyramid.mockResolvedValue({
        ...sportPyramid,
        status: 'failed'
      })

      await GET(
        new NextRequest(
          `${baseUrl}?period_type=all_time&period_key=all&activity_type=running`
        ),
        { params: Promise.resolve({ id: encodedId }) }
      )

      expect(
        mockDb.touchFitnessRouteHeatmapPyramidOpened
      ).not.toHaveBeenCalled()
    })

    it('reads a repeated scope parameter the way the tile route does', async () => {
      mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue(null)

      await GET(
        new NextRequest(
          `${baseUrl}?period_type=all_time&period_key=all&activity_type=running&activity_type=cycling`
        ),
        { params: Promise.resolve({ id: encodedId }) }
      )

      expect(mockDb.getFitnessRouteHeatmapByKey).toHaveBeenCalledWith(
        expect.objectContaining({ activityType: 'running' })
      )
    })

    it('still answers when recording the open fails', async () => {
      mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue({
        ...allTimeHeatmap,
        activityType: 'running'
      })
      mockDb.getFitnessRouteHeatmapPyramid.mockResolvedValue(sportPyramid)
      mockDb.touchFitnessRouteHeatmapPyramidOpened.mockRejectedValue(
        new Error('lock timeout')
      )

      const response = await GET(
        new NextRequest(
          `${baseUrl}?period_type=all_time&period_key=all&activity_type=running`
        ),
        { params: Promise.resolve({ id: encodedId }) }
      )

      expect(response.status).toBe(200)
      expect((await response.json()).heatmap.tileSource).not.toBeNull()
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          variantKey: 'all_time:all:running',
          err: expect.objectContaining({ message: 'lock timeout' })
        })
      )
    })

    it('still answers the heatmap when the pyramid read fails', async () => {
      // Tile work must never cost the user the heatmap they can actually see.
      // Both public pages already degrade this read; the owner's must too.
      mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue(allTimeHeatmap)
      mockDb.getFitnessRouteHeatmapPyramid.mockRejectedValue(
        new Error('pyramid table unavailable')
      )

      const response = await GET(
        new NextRequest(`${baseUrl}?period_type=all_time&period_key=all`),
        { params: Promise.resolve({ id: encodedId }) }
      )

      expect(response.status).toBe(200)
      const { heatmap } = await response.json()
      expect(heatmap.id).toBe(allTimeHeatmap.id)
      expect(heatmap.tileSource).toBeNull()
      // Degrading silently would make a pyramid-table outage invisible: the
      // response is indistinguishable from an actor who simply has no build.
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: ACTOR1_ID,
          err: expect.objectContaining({
            message: 'pyramid table unavailable'
          })
        })
      )
    })

    it('does not even look for a pyramid for a month, which never has one', async () => {
      mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue({
        ...allTimeHeatmap,
        periodType: 'monthly',
        periodKey: '2024-05'
      })

      const response = await GET(
        new NextRequest(`${baseUrl}?period_type=monthly&period_key=2024-05`),
        { params: Promise.resolve({ id: encodedId }) }
      )

      const { heatmap } = await response.json()
      expect(heatmap.tileSource).toBeNull()
      expect(heatmap.tileBuild).toBeNull()
      expect(mockDb.getFitnessRouteHeatmapPyramid).not.toHaveBeenCalled()
    })
  })

  it('returns a normal empty payload when the cache is missing', async () => {
    mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue(null)

    const request = new NextRequest(
      `${baseUrl}?period_type=yearly&period_key=2026`
    )
    const response = await GET(request, {
      params: Promise.resolve({ id: encodedId })
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      heatmap: null
    })
  })

  it('normalizes multi-region params for lookup', async () => {
    mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue(null)

    const rawRegion = `${REGION_A};${REGION_B};${REGION_A}`
    const request = new NextRequest(
      `${baseUrl}?period_type=all_time&period_key=all&region=${encodeURIComponent(
        rawRegion
      )}`
    )
    await GET(request, {
      params: Promise.resolve({ id: encodedId })
    })

    expect(mockDb.getFitnessRouteHeatmapByKey).toHaveBeenCalledWith({
      actorId: ACTOR1_ID,
      activityType: null,
      periodType: 'all_time',
      periodKey: 'all',
      region: REGION_CANONICAL
    })
  })

  it('normalizes an empty activity type query value to all activities', async () => {
    mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue(null)

    const request = new NextRequest(
      `${baseUrl}?period_type=yearly&period_key=2026&activity_type=`
    )
    const response = await GET(request, {
      params: Promise.resolve({ id: encodedId })
    })

    expect(response.status).toBe(200)
    expect(mockDb.getFitnessRouteHeatmapByKey).toHaveBeenCalledWith({
      actorId: ACTOR1_ID,
      activityType: null,
      periodType: 'yearly',
      periodKey: '2026',
      region: ''
    })
  })

  it('returns 403 for another actor', async () => {
    mockGetActorFromSession.mockResolvedValue({
      ...seedActor1,
      id: 'https://llun.test/users/other'
    })

    const request = new NextRequest(
      `${baseUrl}?period_type=yearly&period_key=2026`
    )
    const response = await GET(request, {
      params: Promise.resolve({ id: encodedId })
    })

    expect(response.status).toBe(403)
  })

  it.each([
    { description: 'a suspended actor', overrides: { suspendedAt: 1 } },
    {
      description: 'a disabled account',
      overrides: { account: { disabledAt: 1 } }
    }
  ])('returns 403 for $description', async ({ overrides }) => {
    // The route reads the cookie session by hand, so it must apply the same
    // moderation checks AuthenticatedGuard does.
    mockGetActorFromSession.mockResolvedValue({
      ...seedActor1,
      id: ACTOR1_ID,
      ...overrides
    })

    const request = new NextRequest(
      `${baseUrl}?period_type=yearly&period_key=2026`
    )
    const response = await GET(request, {
      params: Promise.resolve({ id: encodedId })
    })

    expect(response.status).toBe(403)
    expect(mockDb.getFitnessRouteHeatmapByKey).not.toHaveBeenCalled()
  })

  it('queues route heatmap generation', async () => {
    const request = new NextRequest(baseUrl, {
      method: 'POST',
      headers: { Origin: 'https://test.llun.dev' },
      body: JSON.stringify({
        activity_type: 'running',
        period_type: 'monthly',
        period_key: '2026-04',
        region: `${REGION_A};${REGION_B}`
      })
    })
    const response = await POST(request, {
      params: Promise.resolve({ id: encodedId })
    })

    expect(response.status).toBe(202)
    expect(mockPublish).toHaveBeenCalledWith(
      expect.objectContaining({
        name: GENERATE_FITNESS_ROUTE_HEATMAP_JOB_NAME,
        data: expect.objectContaining({
          actorId: ACTOR1_ID,
          activityType: 'running',
          periodType: 'monthly',
          periodKey: '2026-04',
          region: REGION_CANONICAL,
          requestedAt: expect.any(Number)
        })
      })
    )
  })

  describe('building a sport or year pyramid', () => {
    const trigger = (body: Record<string, unknown>) =>
      POST(
        new NextRequest(baseUrl, {
          method: 'POST',
          headers: { Origin: 'https://test.llun.dev' },
          body: JSON.stringify(body)
        }),
        { params: Promise.resolve({ id: encodedId }) }
      )
    const publishedData = () => mockPublish.mock.calls[0][0].data

    beforeEach(() => {
      mockDb.getRouteHeatmapFilterOptions.mockResolvedValue({
        sports: [
          { activityType: 'Cycling', years: [2024] },
          { activityType: 'Running', years: [2025, 2023] }
        ],
        years: [2025, 2024, 2023]
      })
    })

    it.each([
      {
        description: 'a sport with routes',
        body: {
          activity_type: 'Running',
          period_type: 'all_time',
          period_key: 'all'
        }
      },
      {
        description: 'a year with routes',
        body: { period_type: 'yearly', period_key: '2024' }
      },
      {
        description: 'a sport in a year it has routes in',
        body: {
          activity_type: 'Running',
          period_type: 'yearly',
          period_key: '2023'
        }
      }
    ])('asks for tiles for $description', async ({ body }) => {
      expect((await trigger(body)).status).toBe(202)
      expect(publishedData()).toEqual(
        expect.objectContaining({ buildTiles: true })
      )
    })

    it.each([
      {
        description: 'a sport with no routes',
        body: {
          activity_type: 'Rowing',
          period_type: 'all_time',
          period_key: 'all'
        }
      },
      {
        description: 'a year with no routes',
        body: { period_type: 'yearly', period_key: '2019' }
      },
      {
        description: 'a sport in a year it has no routes in',
        body: {
          activity_type: 'Running',
          period_type: 'yearly',
          period_key: '2024'
        }
      },
      {
        description: 'a sport differing only in case',
        body: {
          activity_type: 'running',
          period_type: 'all_time',
          period_key: 'all'
        }
      }
    ])('queues without tiles for $description', async ({ body }) => {
      expect((await trigger(body)).status).toBe(202)
      expect(publishedData()).not.toHaveProperty('buildTiles')
    })

    it('never checks the options for the full map or a month', async () => {
      await trigger({ period_type: 'all_time', period_key: 'all' })
      await trigger({ period_type: 'monthly', period_key: '2024-05' })

      expect(mockDb.getRouteHeatmapFilterOptions).not.toHaveBeenCalled()
      expect(mockPublish).toHaveBeenCalledTimes(2)
      for (const [job] of mockPublish.mock.calls) {
        expect(job.data).not.toHaveProperty('buildTiles')
      }
    })

    it('still queues the heatmap, without tiles, when the options cannot be read', async () => {
      mockDb.getRouteHeatmapFilterOptions.mockRejectedValue(
        new Error('statement timeout')
      )

      expect(
        (await trigger({ period_type: 'yearly', period_key: '2024' })).status
      ).toBe(202)
      expect(publishedData()).not.toHaveProperty('buildTiles')
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({
          variantKey: 'yearly:2024:',
          err: expect.objectContaining({ message: 'statement timeout' })
        })
      )
    })

    it('rebuilds an existing pyramid even once its scope has no routes left', async () => {
      // Rebuilding is how a pyramid drops a route its owner deleted; refusing
      // would leave the deleted route on the map until eviction.
      mockDb.getFitnessRouteHeatmapPyramid.mockResolvedValue({
        id: 'pyramid-hiking',
        actorId: ACTOR1_ID,
        variantKey: 'all_time:all:Hiking',
        status: 'completed',
        version: 2,
        claimSeq: 4,
        totalCount: 1,
        scannedCount: 1,
        activityCount: 1,
        tileCount: 1,
        pointCount: 4,
        createdAt: 1,
        updatedAt: 2
      })

      await trigger({
        activity_type: 'Hiking',
        period_type: 'all_time',
        period_key: 'all'
      })

      expect(publishedData()).toEqual(
        expect.objectContaining({ buildTiles: true })
      )
    })

    it('gives a run that asks for tiles its own job id, so an earlier run without them cannot swallow it', async () => {
      await trigger({ period_type: 'yearly', period_key: '2019' })
      await trigger({ period_type: 'yearly', period_key: '2024' })
      const withoutTiles = mockPublish.mock.calls[0][0].id
      const withTiles = mockPublish.mock.calls[1][0].id
      const plainId = (periodKey: string) =>
        getHashFromString(`${ACTOR1_ID}:route-heatmap:all:yearly:${periodKey}:`)

      expect(withoutTiles).toBe(plainId('2019'))
      expect(withTiles).not.toBe(plainId('2024'))
    })

    it('asks again for tiles once the pyramid has moved on', async () => {
      const pyramid = {
        id: 'pyramid-2024',
        actorId: ACTOR1_ID,
        variantKey: 'yearly:2024:',
        status: 'completed' as const,
        version: 1,
        claimSeq: 2,
        totalCount: 1,
        scannedCount: 0,
        activityCount: 0,
        tileCount: 0,
        pointCount: 0,
        createdAt: 1,
        updatedAt: 2
      }
      mockDb.getFitnessRouteHeatmapPyramid.mockResolvedValueOnce(pyramid)
      await trigger({ period_type: 'yearly', period_key: '2024' })
      mockDb.getFitnessRouteHeatmapPyramid.mockResolvedValueOnce(pyramid)
      await trigger({ period_type: 'yearly', period_key: '2024' })
      mockDb.getFitnessRouteHeatmapPyramid.mockResolvedValueOnce({
        ...pyramid,
        claimSeq: 3
      })
      await trigger({ period_type: 'yearly', period_key: '2024' })

      const ids = mockPublish.mock.calls.map(([job]) => job.id)
      expect(ids[0]).toBe(ids[1])
      expect(ids[2]).not.toBe(ids[1])
    })

    it('lets a stuck or missing pyramid be asked for again each hour', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        vi.setSystemTime(new Date('2026-12-20T10:10:00Z'))
        await trigger({ period_type: 'yearly', period_key: '2024' })
        vi.setSystemTime(new Date('2026-12-20T10:50:00Z'))
        await trigger({ period_type: 'yearly', period_key: '2024' })
        vi.setSystemTime(new Date('2026-12-20T11:05:00Z'))
        await trigger({ period_type: 'yearly', period_key: '2024' })
      } finally {
        vi.useRealTimers()
      }

      const ids = mockPublish.mock.calls.map(([job]) => job.id)
      expect(ids[0]).toBe(ids[1])
      expect(ids[2]).not.toBe(ids[1])
    })

    it('lets a failed pyramid be asked for again each hour', async () => {
      mockDb.getFitnessRouteHeatmapPyramid.mockResolvedValue({
        id: 'pyramid-2024',
        actorId: ACTOR1_ID,
        variantKey: 'yearly:2024:',
        status: 'failed',
        version: 1,
        claimSeq: 2,
        totalCount: 1,
        scannedCount: 0,
        activityCount: 0,
        tileCount: 0,
        pointCount: 0,
        createdAt: 1,
        updatedAt: 2
      })
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        vi.setSystemTime(new Date('2026-12-20T10:50:00Z'))
        await trigger({ period_type: 'yearly', period_key: '2024' })
        vi.setSystemTime(new Date('2026-12-20T10:55:00Z'))
        await trigger({ period_type: 'yearly', period_key: '2024' })
        vi.setSystemTime(new Date('2026-12-20T11:05:00Z'))
        await trigger({ period_type: 'yearly', period_key: '2024' })
      } finally {
        vi.useRealTimers()
      }

      const ids = mockPublish.mock.calls.map(([job]) => job.id)
      expect(ids[0]).toBe(ids[1])
      expect(ids[2]).not.toBe(ids[1])
    })

    describe('the full map', () => {
      const fullMap = { period_type: 'all_time', period_key: 'all' }
      const baseId = getHashFromString(
        `${ACTOR1_ID}:route-heatmap:all:all_time:all:`
      )
      const fullPyramid = (status: 'completed' | 'failed' | 'generating') => ({
        id: 'pyramid-full',
        actorId: ACTOR1_ID,
        variantKey: '',
        status,
        version: 1,
        claimSeq: 3,
        totalCount: 4,
        scannedCount: 1,
        activityCount: 0,
        tileCount: 0,
        pointCount: 0,
        createdAt: 1,
        updatedAt: 2
      })

      it('keeps its plain job id when its pyramid finished or never started', async () => {
        await trigger(fullMap)
        mockDb.getFitnessRouteHeatmapPyramid.mockResolvedValue(
          fullPyramid('completed')
        )
        await trigger(fullMap)

        expect(mockPublish.mock.calls.map(([job]) => job.id)).toEqual([
          baseId,
          baseId
        ])
        expect(mockDb.getFitnessRouteHeatmapPyramid).toHaveBeenCalledWith({
          actorId: ACTOR1_ID,
          variantKey: ''
        })
      })

      it('lets a failed pyramid be asked for again, then once an hour', async () => {
        mockDb.getFitnessRouteHeatmapPyramid.mockResolvedValue(
          fullPyramid('failed')
        )
        vi.useFakeTimers({ toFake: ['Date'] })
        try {
          vi.setSystemTime(new Date('2026-12-20T10:50:00Z'))
          await trigger(fullMap)
          vi.setSystemTime(new Date('2026-12-20T10:55:00Z'))
          await trigger(fullMap)
          vi.setSystemTime(new Date('2026-12-20T11:05:00Z'))
          await trigger(fullMap)
        } finally {
          vi.useRealTimers()
        }

        const ids = mockPublish.mock.calls.map(([job]) => job.id)
        expect(ids[0]).not.toBe(baseId)
        expect(ids[0]).toBe(ids[1])
        expect(ids[2]).not.toBe(ids[1])
        for (const [job] of mockPublish.mock.calls) {
          expect(job.data).not.toHaveProperty('buildTiles')
        }
      })

      it('answers as queued, without a second job, while its row is generating', async () => {
        mockDb.getFitnessRouteHeatmapPyramid.mockResolvedValue(
          fullPyramid('generating')
        )
        mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue({
          id: 'route-heatmap-full',
          actorId: ACTOR1_ID,
          periodType: 'all_time',
          periodKey: 'all',
          region: '',
          status: 'generating',
          segments: [],
          activityCount: 0,
          pointCount: 0,
          totalCount: 5,
          cursorOffset: 0,
          isPartial: false,
          createdAt: 1,
          updatedAt: 2
        })

        const response = await trigger(fullMap)

        expect(response.status).toBe(202)
        expect(mockPublish).not.toHaveBeenCalled()
      })

      it('still queues with its plain id when the pyramid cannot be read', async () => {
        mockDb.getFitnessRouteHeatmapPyramid.mockRejectedValue(
          new Error('statement timeout')
        )

        expect((await trigger(fullMap)).status).toBe(202)
        expect(mockPublish.mock.calls[0][0].id).toBe(baseId)
      })
    })

    it.each([
      {
        description: 'the full map',
        body: { period_type: 'all_time', period_key: 'all' }
      },
      {
        description: 'a month',
        body: { period_type: 'monthly', period_key: '2024-05' }
      },
      {
        description: 'a sport with no routes and no pyramid',
        body: {
          activity_type: 'Rowing',
          period_type: 'all_time',
          period_key: 'all'
        }
      }
    ])(
      'still queues $description while its row is generating, as before',
      async ({ body }) => {
        mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue({
          id: 'route-heatmap-generating',
          actorId: ACTOR1_ID,
          periodType: body.period_type as 'all_time' | 'monthly',
          periodKey: body.period_key,
          region: '',
          status: 'generating',
          segments: [],
          activityCount: 0,
          pointCount: 0,
          totalCount: 5,
          cursorOffset: 0,
          isPartial: false,
          createdAt: 1,
          updatedAt: 2
        })

        expect((await trigger(body)).status).toBe(202)
        expect(mockPublish).toHaveBeenCalledTimes(1)
      }
    )

    it('answers a second trigger as queued while its run is generating, without a second job', async () => {
      mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue({
        id: 'route-heatmap-2024',
        actorId: ACTOR1_ID,
        periodType: 'yearly',
        periodKey: '2024',
        region: '',
        status: 'generating',
        segments: [],
        activityCount: 0,
        pointCount: 0,
        totalCount: 5,
        cursorOffset: 0,
        isPartial: false,
        createdAt: 1,
        updatedAt: 2
      })

      const response = await trigger({
        period_type: 'yearly',
        period_key: '2024'
      })

      expect(response.status).toBe(202)
      expect(await response.json()).toEqual({ queued: true })
      expect(mockPublish).not.toHaveBeenCalled()
    })

    it('still restarts a generating run on retry', async () => {
      mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue({
        id: 'route-heatmap-2024',
        actorId: ACTOR1_ID,
        periodType: 'yearly',
        periodKey: '2024',
        region: '',
        status: 'generating',
        segments: [],
        activityCount: 0,
        pointCount: 0,
        totalCount: 5,
        cursorOffset: 0,
        isPartial: false,
        createdAt: 1,
        updatedAt: 2
      })

      await trigger({ period_type: 'yearly', period_key: '2024', retry: true })

      expect(publishedData()).toEqual(
        expect.objectContaining({ buildTiles: true })
      )
    })

    it('keeps asking for tiles when resuming a failed run', async () => {
      mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue({
        id: 'route-heatmap-2024',
        actorId: ACTOR1_ID,
        periodType: 'yearly',
        periodKey: '2024',
        region: '',
        status: 'failed',
        segments: [],
        activityCount: 1,
        pointCount: 2,
        totalCount: 5,
        cursorOffset: 2,
        isPartial: false,
        createdAt: 1,
        updatedAt: 2
      })

      await trigger({ period_type: 'yearly', period_key: '2024' })

      expect(publishedData()).toEqual(
        expect.objectContaining({
          buildTiles: true,
          resume: true,
          cursorOffset: 2
        })
      )
    })
  })

  it('versions the job id when restoring a cleared route heatmap cache', async () => {
    const deletedAt = Date.now() - 1000
    mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue({
      id: 'route-heatmap-deleted',
      actorId: ACTOR1_ID,
      activityType: 'running',
      periodType: 'monthly',
      periodKey: '2026-04',
      region: REGION,
      status: 'completed',
      segments: [],
      activityCount: 8,
      pointCount: 200,
      totalCount: 8,
      cursorOffset: 0,
      isPartial: false,
      createdAt: deletedAt - 1000,
      updatedAt: deletedAt,
      deletedAt
    })

    const request = new NextRequest(baseUrl, {
      method: 'POST',
      headers: { Origin: 'https://test.llun.dev' },
      body: JSON.stringify({
        activity_type: 'running',
        period_type: 'monthly',
        period_key: '2026-04',
        region: REGION
      })
    })
    const response = await POST(request, {
      params: Promise.resolve({ id: encodedId })
    })

    expect(response.status).toBe(202)
    expect(mockDb.getFitnessRouteHeatmapByKey).toHaveBeenCalledWith({
      actorId: ACTOR1_ID,
      activityType: 'running',
      periodType: 'monthly',
      periodKey: '2026-04',
      region: REGION,
      includeDeleted: true
    })
    expect(mockPublish).toHaveBeenCalledWith(
      expect.objectContaining({
        id: getHashFromString(
          `${ACTOR1_ID}:route-heatmap:running:monthly:2026-04:${REGION}:restore:route-heatmap-deleted:${deletedAt}`
        ),
        name: GENERATE_FITNESS_ROUTE_HEATMAP_JOB_NAME,
        data: expect.objectContaining({
          actorId: ACTOR1_ID,
          activityType: 'running',
          periodType: 'monthly',
          periodKey: '2026-04',
          region: REGION,
          requestedAt: expect.any(Number)
        })
      })
    )
  })

  it('uses a unique retry job id for existing non-resumable caches', async () => {
    const retryNonce = '00000000-0000-4000-8000-000000000000'
    const randomUUIDSpy = vi
      .spyOn(crypto, 'randomUUID')
      .mockReturnValue(retryNonce)
    const updatedTime = Date.now()
    mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue({
      id: 'route-heatmap-failed-zero',
      actorId: ACTOR1_ID,
      activityType: 'running',
      periodType: 'monthly',
      periodKey: '2026-04',
      region: REGION,
      status: 'failed',
      segments: [],
      activityCount: 0,
      pointCount: 0,
      totalCount: 0,
      cursorOffset: 0,
      isPartial: false,
      error: 'failed before checkpoint',
      createdAt: updatedTime - 1000,
      updatedAt: updatedTime
    })

    try {
      const request = new NextRequest(baseUrl, {
        method: 'POST',
        headers: { Origin: 'https://test.llun.dev' },
        body: JSON.stringify({
          activity_type: 'running',
          period_type: 'monthly',
          period_key: '2026-04',
          region: REGION,
          retry: true
        })
      })
      const response = await POST(request, {
        params: Promise.resolve({ id: encodedId })
      })

      expect(response.status).toBe(202)
      expect(mockPublish).toHaveBeenCalledWith(
        expect.objectContaining({
          id: getHashFromString(
            `${ACTOR1_ID}:route-heatmap:running:monthly:2026-04:${REGION}:retry:route-heatmap-failed-zero:${retryNonce}`
          ),
          name: GENERATE_FITNESS_ROUTE_HEATMAP_JOB_NAME,
          data: expect.objectContaining({
            actorId: ACTOR1_ID,
            activityType: 'running',
            periodType: 'monthly',
            periodKey: '2026-04',
            region: REGION,
            requestedAt: expect.any(Number)
          })
        })
      )
    } finally {
      randomUUIDSpy.mockRestore()
    }
  })

  it('keeps the deterministic job id for non-retry refreshes of existing caches', async () => {
    const randomUUIDSpy = vi.spyOn(crypto, 'randomUUID')
    const updatedTime = Date.now()
    mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue({
      id: 'route-heatmap-completed',
      actorId: ACTOR1_ID,
      activityType: 'running',
      periodType: 'monthly',
      periodKey: '2026-04',
      region: REGION,
      status: 'completed',
      segments: [],
      activityCount: 8,
      pointCount: 200,
      totalCount: 8,
      cursorOffset: 0,
      isPartial: false,
      createdAt: updatedTime - 1000,
      updatedAt: updatedTime
    })

    try {
      const request = new NextRequest(baseUrl, {
        method: 'POST',
        headers: { Origin: 'https://test.llun.dev' },
        body: JSON.stringify({
          activity_type: 'running',
          period_type: 'monthly',
          period_key: '2026-04',
          region: REGION
        })
      })
      const response = await POST(request, {
        params: Promise.resolve({ id: encodedId })
      })

      expect(response.status).toBe(202)
      expect(randomUUIDSpy).not.toHaveBeenCalled()
      expect(mockPublish).toHaveBeenCalledWith(
        expect.objectContaining({
          id: getHashFromString(
            `${ACTOR1_ID}:route-heatmap:running:monthly:2026-04:${REGION}`
          ),
          name: GENERATE_FITNESS_ROUTE_HEATMAP_JOB_NAME,
          data: expect.objectContaining({
            actorId: ACTOR1_ID,
            activityType: 'running',
            periodType: 'monthly',
            periodKey: '2026-04',
            region: REGION,
            requestedAt: expect.any(Number)
          })
        })
      )
    } finally {
      randomUUIDSpy.mockRestore()
    }
  })

  it('resumes failed route heatmap generation from a persisted cursor', async () => {
    const updatedTime = Date.now()
    mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue({
      id: 'route-heatmap-failed',
      actorId: ACTOR1_ID,
      activityType: 'running',
      periodType: 'monthly',
      periodKey: '2026-04',
      region: REGION,
      status: 'failed',
      segments: [],
      activityCount: 20,
      pointCount: 100,
      totalCount: 20,
      cursorOffset: 500,
      isPartial: false,
      error: 'temporary queue failure',
      createdAt: updatedTime - 1000,
      updatedAt: updatedTime
    })

    const request = new NextRequest(baseUrl, {
      method: 'POST',
      headers: { Origin: 'https://test.llun.dev' },
      body: JSON.stringify({
        activity_type: 'running',
        period_type: 'monthly',
        period_key: '2026-04',
        region: REGION
      })
    })
    const response = await POST(request, {
      params: Promise.resolve({ id: encodedId })
    })

    expect(response.status).toBe(202)
    expect(mockPublish).toHaveBeenCalledWith(
      expect.objectContaining({
        id: getHashFromString(
          `${ACTOR1_ID}:route-heatmap:running:monthly:2026-04:${REGION}:resume:route-heatmap-failed:500`
        ),
        name: GENERATE_FITNESS_ROUTE_HEATMAP_JOB_NAME,
        data: expect.objectContaining({
          actorId: ACTOR1_ID,
          activityType: 'running',
          periodType: 'monthly',
          periodKey: '2026-04',
          region: REGION,
          resume: true,
          cursorOffset: 500,
          requestedAt: expect.any(Number)
        })
      })
    )
  })

  it('resumes partial completed route heatmap generation from the capped cursor', async () => {
    const updatedTime = Date.now()
    mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue({
      id: 'route-heatmap-partial',
      actorId: ACTOR1_ID,
      activityType: 'running',
      periodType: 'monthly',
      periodKey: '2026-04',
      region: REGION,
      status: 'completed',
      segments: [],
      activityCount: 20,
      pointCount: 100,
      totalCount: 20,
      cursorOffset: 1_000_000,
      isPartial: true,
      createdAt: updatedTime - 1000,
      updatedAt: updatedTime
    })

    const request = new NextRequest(baseUrl, {
      method: 'POST',
      headers: { Origin: 'https://test.llun.dev' },
      body: JSON.stringify({
        activity_type: 'running',
        period_type: 'monthly',
        period_key: '2026-04',
        region: REGION
      })
    })
    const response = await POST(request, {
      params: Promise.resolve({ id: encodedId })
    })

    expect(response.status).toBe(202)
    expect(mockPublish).toHaveBeenCalledWith(
      expect.objectContaining({
        id: getHashFromString(
          `${ACTOR1_ID}:route-heatmap:running:monthly:2026-04:${REGION}:resume:route-heatmap-partial:1000000`
        ),
        name: GENERATE_FITNESS_ROUTE_HEATMAP_JOB_NAME,
        data: expect.objectContaining({
          actorId: ACTOR1_ID,
          activityType: 'running',
          periodType: 'monthly',
          periodKey: '2026-04',
          region: REGION,
          resume: true,
          cursorOffset: 1_000_000,
          requestedAt: expect.any(Number)
        })
      })
    )
  })

  it('normalizes an empty activity type trigger value to all activities', async () => {
    const request = new NextRequest(baseUrl, {
      method: 'POST',
      headers: { Origin: 'https://test.llun.dev' },
      body: JSON.stringify({
        activity_type: '',
        period_type: 'monthly',
        period_key: '2026-04'
      })
    })
    const response = await POST(request, {
      params: Promise.resolve({ id: encodedId })
    })

    expect(response.status).toBe(202)
    expect(mockPublish).toHaveBeenCalledWith(
      expect.objectContaining({
        name: GENERATE_FITNESS_ROUTE_HEATMAP_JOB_NAME,
        data: expect.objectContaining({
          actorId: ACTOR1_ID,
          activityType: null,
          periodType: 'monthly',
          periodKey: '2026-04',
          region: '',
          requestedAt: expect.any(Number)
        })
      })
    )
  })

  it('cancels an in-flight generation when cancel is set', async () => {
    const updatedTime = Date.now()
    mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue({
      id: 'route-heatmap-generating',
      actorId: ACTOR1_ID,
      activityType: 'running',
      periodType: 'monthly',
      periodKey: '2026-04',
      region: REGION,
      status: 'generating',
      segments: [],
      activityCount: 0,
      pointCount: 0,
      totalCount: 20,
      cursorOffset: 5,
      isPartial: false,
      createdAt: updatedTime - 1000,
      updatedAt: updatedTime
    })

    const request = new NextRequest(baseUrl, {
      method: 'POST',
      headers: { Origin: 'https://test.llun.dev' },
      body: JSON.stringify({
        activity_type: 'running',
        period_type: 'monthly',
        period_key: '2026-04',
        region: REGION,
        cancel: true
      })
    })
    const response = await POST(request, {
      params: Promise.resolve({ id: encodedId })
    })

    expect(response.status).toBe(200)
    const json = await response.json()
    expect(json.cancelled).toBe(true)
    expect(mockDb.cancelFitnessRouteHeatmapGeneration).toHaveBeenCalledWith({
      actorId: ACTOR1_ID,
      id: 'route-heatmap-generating'
    })
    expect(mockPublish).not.toHaveBeenCalled()
  })

  it('reports cancelled=false when there is no in-flight run to cancel', async () => {
    mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue(null)

    const request = new NextRequest(baseUrl, {
      method: 'POST',
      headers: { Origin: 'https://test.llun.dev' },
      body: JSON.stringify({
        activity_type: 'running',
        period_type: 'monthly',
        period_key: '2026-04',
        region: REGION,
        cancel: true
      })
    })
    const response = await POST(request, {
      params: Promise.resolve({ id: encodedId })
    })

    expect(response.status).toBe(200)
    const json = await response.json()
    expect(json.cancelled).toBe(false)
    expect(mockDb.cancelFitnessRouteHeatmapGeneration).not.toHaveBeenCalled()
    expect(mockPublish).not.toHaveBeenCalled()
  })

  it('does not cancel a soft-deleted row', async () => {
    const deletedAt = Date.now() - 1000
    mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue({
      id: 'route-heatmap-deleted-cancel',
      actorId: ACTOR1_ID,
      activityType: 'running',
      periodType: 'monthly',
      periodKey: '2026-04',
      region: REGION,
      status: 'generating',
      segments: [],
      activityCount: 0,
      pointCount: 0,
      totalCount: 0,
      cursorOffset: 3,
      isPartial: false,
      createdAt: deletedAt - 1000,
      updatedAt: deletedAt,
      deletedAt
    })

    const request = new NextRequest(baseUrl, {
      method: 'POST',
      headers: { Origin: 'https://test.llun.dev' },
      body: JSON.stringify({
        activity_type: 'running',
        period_type: 'monthly',
        period_key: '2026-04',
        region: REGION,
        cancel: true
      })
    })
    const response = await POST(request, {
      params: Promise.resolve({ id: encodedId })
    })

    expect(response.status).toBe(200)
    const json = await response.json()
    expect(json.cancelled).toBe(false)
    expect(mockDb.cancelFitnessRouteHeatmapGeneration).not.toHaveBeenCalled()
    expect(mockPublish).not.toHaveBeenCalled()
  })

  it('uses a unique retry job id for a cancelled cache', async () => {
    const retryNonce = '00000000-0000-4000-8000-000000000000'
    const randomUUIDSpy = vi
      .spyOn(crypto, 'randomUUID')
      .mockReturnValue(retryNonce)
    const updatedTime = Date.now()
    mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue({
      id: 'route-heatmap-cancelled',
      actorId: ACTOR1_ID,
      activityType: 'running',
      periodType: 'monthly',
      periodKey: '2026-04',
      region: REGION,
      status: 'cancelled',
      segments: [],
      activityCount: 0,
      pointCount: 0,
      totalCount: 0,
      cursorOffset: 0,
      isPartial: false,
      error: undefined,
      createdAt: updatedTime - 1000,
      updatedAt: updatedTime
    })

    try {
      const request = new NextRequest(baseUrl, {
        method: 'POST',
        headers: { Origin: 'https://test.llun.dev' },
        body: JSON.stringify({
          activity_type: 'running',
          period_type: 'monthly',
          period_key: '2026-04',
          region: REGION,
          retry: true
        })
      })
      const response = await POST(request, {
        params: Promise.resolve({ id: encodedId })
      })

      expect(response.status).toBe(202)
      expect(mockPublish).toHaveBeenCalledWith(
        expect.objectContaining({
          id: getHashFromString(
            `${ACTOR1_ID}:route-heatmap:running:monthly:2026-04:${REGION}:retry:route-heatmap-cancelled:${retryNonce}`
          )
        })
      )
    } finally {
      randomUUIDSpy.mockRestore()
    }
  })

  describe('period_key validation', () => {
    it.each([
      ['all_time', 'some-junk-key-1'],
      ['all_time', '2026'],
      ['yearly', 'NaN'],
      ['yearly', '2026-04'],
      ['yearly', '1800'],
      ['monthly', '2026'],
      ['monthly', '2026-13'],
      ['monthly', '2026-00'],
      ['monthly', 'x'.repeat(40)]
    ])(
      'rejects %s with period_key %s and queues nothing',
      async (type, key) => {
        const response = await POST(
          new NextRequest(baseUrl, {
            method: 'POST',
            headers: { Origin: 'https://test.llun.dev' },
            body: JSON.stringify({ period_type: type, period_key: key })
          }),
          { params: Promise.resolve({ id: encodedId }) }
        )

        expect(response.status).toBe(400)
        expect(mockPublish).not.toHaveBeenCalled()
        expect(mockDb.getFitnessRouteHeatmapByKey).not.toHaveBeenCalled()
      }
    )

    it('rejects an invalid period_key on GET too', async () => {
      const response = await GET(
        new NextRequest(`${baseUrl}?period_type=all_time&period_key=junk`),
        { params: Promise.resolve({ id: encodedId }) }
      )

      expect(response.status).toBe(400)
    })
  })

  describe('DELETE', () => {
    it('removes a single heatmap for the owner', async () => {
      mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue({
        id: 'route-heatmap-remove',
        actorId: ACTOR1_ID,
        activityType: 'running',
        periodType: 'yearly',
        periodKey: '2026',
        region: '',
        status: 'failed',
        segments: [],
        activityCount: 0,
        pointCount: 0,
        totalCount: 0,
        cursorOffset: 0,
        isPartial: false,
        createdAt: Date.now() - 1000,
        updatedAt: Date.now()
      })

      const request = new NextRequest(
        `${baseUrl}?period_type=yearly&period_key=2026&activity_type=running`,
        { method: 'DELETE', headers: { Origin: 'https://test.llun.dev' } }
      )
      const response = await DELETE(request, {
        params: Promise.resolve({ id: encodedId })
      })

      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toEqual({ deleted: true })
      expect(mockDb.deleteFitnessRouteHeatmap).toHaveBeenCalledWith({
        actorId: ACTOR1_ID,
        id: 'route-heatmap-remove'
      })
    })

    it('reads a repeated scope parameter first-value-first, like GET', async () => {
      mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue(null)

      await DELETE(
        new NextRequest(
          `${baseUrl}?period_type=yearly&period_key=2026&period_key=2025`,
          { method: 'DELETE', headers: { Origin: 'https://test.llun.dev' } }
        ),
        { params: Promise.resolve({ id: encodedId }) }
      )

      expect(mockDb.getFitnessRouteHeatmapByKey).toHaveBeenCalledWith(
        expect.objectContaining({ periodKey: '2026' })
      )
    })

    it('returns deleted=false without deleting when the heatmap is missing', async () => {
      mockDb.getFitnessRouteHeatmapByKey.mockResolvedValue(null)

      const request = new NextRequest(
        `${baseUrl}?period_type=yearly&period_key=2026`,
        { method: 'DELETE', headers: { Origin: 'https://test.llun.dev' } }
      )
      const response = await DELETE(request, {
        params: Promise.resolve({ id: encodedId })
      })

      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toEqual({ deleted: false })
      expect(mockDb.deleteFitnessRouteHeatmap).not.toHaveBeenCalled()
    })

    it('rejects a cross-site request without same-origin proof', async () => {
      const request = new NextRequest(
        `${baseUrl}?period_type=yearly&period_key=2026`,
        { method: 'DELETE' }
      )
      const response = await DELETE(request, {
        params: Promise.resolve({ id: encodedId })
      })

      expect(response.status).toBe(403)
      expect(mockDb.deleteFitnessRouteHeatmap).not.toHaveBeenCalled()
    })

    it('returns 403 for another actor', async () => {
      mockGetActorFromSession.mockResolvedValue({
        ...seedActor1,
        id: 'https://llun.test/users/other'
      })

      const request = new NextRequest(
        `${baseUrl}?period_type=yearly&period_key=2026`,
        { method: 'DELETE', headers: { Origin: 'https://test.llun.dev' } }
      )
      const response = await DELETE(request, {
        params: Promise.resolve({ id: encodedId })
      })

      expect(response.status).toBe(403)
      expect(mockDb.deleteFitnessRouteHeatmap).not.toHaveBeenCalled()
    })

    it('returns 401 without a session', async () => {
      mockGetServerSession.mockResolvedValue(null)

      const request = new NextRequest(
        `${baseUrl}?period_type=yearly&period_key=2026`,
        { method: 'DELETE', headers: { Origin: 'https://test.llun.dev' } }
      )
      const response = await DELETE(request, {
        params: Promise.resolve({ id: encodedId })
      })

      expect(response.status).toBe(401)
    })

    it.each([
      { description: 'a suspended actor', overrides: { suspendedAt: 1 } },
      {
        description: 'a disabled account',
        overrides: { account: { disabledAt: 1 } }
      }
    ])('returns 403 for $description', async ({ overrides }) => {
      mockGetActorFromSession.mockResolvedValue({
        ...seedActor1,
        id: ACTOR1_ID,
        ...overrides
      })

      const request = new NextRequest(
        `${baseUrl}?period_type=yearly&period_key=2026`,
        { method: 'DELETE', headers: { Origin: 'https://test.llun.dev' } }
      )
      const response = await DELETE(request, {
        params: Promise.resolve({ id: encodedId })
      })

      expect(response.status).toBe(403)
      expect(mockDb.deleteFitnessRouteHeatmap).not.toHaveBeenCalled()
    })
  })

  // PostgreSQL rejects a NUL byte in a bound text parameter (22021), so one
  // reaching the cache-key lookup was a 500 there and an empty 200 on SQLite.
  // activity_type and period_key are both bound as part of the cache key.
  describe.each([
    {
      field: 'activity_type',
      query: 'period_type=yearly&period_key=2026&activity_type=%00',
      body: {
        activity_type: 'run\u0000ning',
        period_type: 'monthly',
        period_key: '2026-04'
      }
    },
    {
      field: 'period_key',
      query: 'period_type=yearly&period_key=%00',
      body: { period_type: 'monthly', period_key: '2026\u0000-04' }
    }
  ])('a $field carrying a NUL byte', ({ query, body }) => {
    const ORIGIN = 'https://test.llun.dev'

    const expectBadRequest = async (response: Response) => {
      expect(response.status).toBe(400)
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN)
      await expect(response.json()).resolves.toEqual({ error: 'Bad Request' })
      expect(mockDb.getFitnessRouteHeatmapByKey).not.toHaveBeenCalled()
    }

    it('rejects a GET before the lookup', async () => {
      const request = new NextRequest(`${baseUrl}?${query}`, {
        headers: { Origin: ORIGIN }
      })
      await expectBadRequest(
        await GET(request, { params: Promise.resolve({ id: encodedId }) })
      )
    })

    it('rejects a POST before anything is queued', async () => {
      const request = new NextRequest(baseUrl, {
        method: 'POST',
        headers: { Origin: ORIGIN },
        body: JSON.stringify(body)
      })
      await expectBadRequest(
        await POST(request, { params: Promise.resolve({ id: encodedId }) })
      )
      expect(mockPublish).not.toHaveBeenCalled()
    })

    it('rejects a DELETE before the lookup', async () => {
      const request = new NextRequest(`${baseUrl}?${query}`, {
        method: 'DELETE',
        headers: { Origin: ORIGIN }
      })
      await expectBadRequest(
        await DELETE(request, { params: Promise.resolve({ id: encodedId }) })
      )
      expect(mockDb.deleteFitnessRouteHeatmap).not.toHaveBeenCalled()
    })
  })
})
