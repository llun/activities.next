import { NextRequest } from 'next/server'

import { Database } from '@/lib/database/types'
import { ACTOR1_ID, seedActor1 } from '@/lib/stub/seed/actor1'

import { DELETE, GET } from './route'

const mockGetServerSession = vi.fn()
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockGetServerSession()
}))

const mockGetActorFromSession = vi.fn()
vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: (...args: unknown[]) => mockGetActorFromSession(...args)
}))

type MockDatabase = Pick<
  Database,
  | 'deleteFitnessRouteHeatmapPyramidAndTilesForActor'
  | 'deleteFitnessRouteHeatmapsForActor'
  | 'getFitnessRouteHeatmapSummariesForActor'
>

let mockDatabase: MockDatabase | null = null
vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

describe('GET /api/v1/accounts/[id]/fitness-route-heatmaps', () => {
  const mockDb: jest.Mocked<MockDatabase> = {
    deleteFitnessRouteHeatmapPyramidAndTilesForActor: vi.fn(),
    deleteFitnessRouteHeatmapsForActor: vi.fn(),
    getFitnessRouteHeatmapSummariesForActor: vi.fn()
  }

  const encodedId = ACTOR1_ID.replace('https://', '').replaceAll('/', ':')
  const baseUrl = `http://llun.test/api/v1/accounts/${encodedId}/fitness-route-heatmaps`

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
    mockDb.getFitnessRouteHeatmapSummariesForActor.mockResolvedValue([])
    mockDb.deleteFitnessRouteHeatmapsForActor.mockResolvedValue(0)
    mockDb.deleteFitnessRouteHeatmapPyramidAndTilesForActor.mockResolvedValue(0)
  })

  it('returns owner route heatmap history', async () => {
    const createdTime = Date.now()
    const updatedTime = createdTime + 1000

    mockDb.getFitnessRouteHeatmapSummariesForActor.mockResolvedValue([
      {
        id: 'route-heatmap-1',
        actorId: ACTOR1_ID,
        activityType: 'running',
        periodType: 'yearly',
        periodKey: '2026',
        region: '',
        status: 'completed',
        activityCount: 1,
        pointCount: 2,
        totalCount: 5,
        cursorOffset: 0,
        isPartial: false,
        shareToken: 'share-token-1',
        createdAt: createdTime,
        updatedAt: updatedTime
      },
      {
        id: 'route-heatmap-2',
        actorId: ACTOR1_ID,
        periodType: 'monthly',
        periodKey: '2026-04',
        region: 'netherlands',
        status: 'failed',
        activityCount: 0,
        pointCount: 0,
        totalCount: 400,
        cursorOffset: 250,
        isPartial: false,
        error: 'parse failed',
        createdAt: createdTime,
        updatedAt: updatedTime
      }
    ])

    const request = new NextRequest(baseUrl)
    const response = await GET(request, {
      params: Promise.resolve({ id: encodedId })
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      heatmaps: [
        {
          id: 'route-heatmap-1',
          activityType: 'running',
          periodType: 'yearly',
          periodKey: '2026',
          region: '',
          status: 'completed',
          activityCount: 1,
          pointCount: 2,
          totalCount: 5,
          cursorOffset: 0,
          isPartial: false,
          error: null,
          shareToken: 'share-token-1',
          createdAt: createdTime,
          updatedAt: updatedTime
        },
        {
          id: 'route-heatmap-2',
          periodType: 'monthly',
          periodKey: '2026-04',
          region: 'netherlands',
          status: 'failed',
          activityCount: 0,
          pointCount: 0,
          totalCount: 400,
          cursorOffset: 250,
          isPartial: false,
          error: 'parse failed',
          shareToken: null,
          createdAt: createdTime,
          updatedAt: updatedTime
        }
      ]
    })
  })

  it.each([
    { description: 'a suspended actor', actor: { suspendedAt: 1 } },
    {
      description: 'an actor whose account is disabled',
      actor: { suspendedAt: null, account: { disabledAt: 1 } }
    }
  ])('returns 403 for $description', async ({ actor }) => {
    mockGetActorFromSession.mockResolvedValue({
      ...seedActor1,
      id: ACTOR1_ID,
      ...actor
    })

    const getResponse = await GET(new NextRequest(baseUrl), {
      params: Promise.resolve({ id: encodedId })
    })
    expect(getResponse.status).toBe(403)

    const deleteResponse = await DELETE(
      new NextRequest(baseUrl, {
        method: 'DELETE',
        headers: { Origin: 'https://test.llun.dev' }
      }),
      { params: Promise.resolve({ id: encodedId }) }
    )
    expect(deleteResponse.status).toBe(403)
    expect(mockDb.deleteFitnessRouteHeatmapsForActor).not.toHaveBeenCalled()
  })

  it('returns 403 for another actor', async () => {
    mockGetActorFromSession.mockResolvedValue({
      ...seedActor1,
      id: 'https://llun.test/users/other'
    })

    const request = new NextRequest(baseUrl)
    const response = await GET(request, {
      params: Promise.resolve({ id: encodedId })
    })

    expect(response.status).toBe(403)
  })

  it('clears owner route heatmap history', async () => {
    mockDb.deleteFitnessRouteHeatmapsForActor.mockResolvedValue(3)

    const request = new NextRequest(baseUrl, {
      method: 'DELETE',
      headers: { Origin: 'https://test.llun.dev' }
    })
    const response = await DELETE(request, {
      params: Promise.resolve({ id: encodedId })
    })

    expect(response.status).toBe(200)
    expect(mockDb.deleteFitnessRouteHeatmapsForActor).toHaveBeenCalledWith({
      actorId: ACTOR1_ID
    })
    await expect(response.json()).resolves.toEqual({ deleted: 3 })
  })

  it('clears the tile pyramid alongside the region rows', async () => {
    // The pyramid holds the same geometry in a different shape, so clearing
    // one and not the other would leave the owner's routes behind. Its counts
    // stay out of `deleted`, which reports the region rows the caller asked
    // about.
    mockDb.deleteFitnessRouteHeatmapsForActor.mockResolvedValue(2)
    mockDb.deleteFitnessRouteHeatmapPyramidAndTilesForActor.mockResolvedValue(
      1_400
    )

    const request = new NextRequest(baseUrl, {
      method: 'DELETE',
      headers: { Origin: 'https://test.llun.dev' }
    })
    const response = await DELETE(request, {
      params: Promise.resolve({ id: encodedId })
    })

    expect(response.status).toBe(200)
    expect(
      mockDb.deleteFitnessRouteHeatmapPyramidAndTilesForActor
    ).toHaveBeenCalledWith({ actorId: ACTOR1_ID })
    await expect(response.json()).resolves.toEqual({ deleted: 2 })
  })

  it('does not clear route heatmap history for another actor', async () => {
    mockGetActorFromSession.mockResolvedValue({
      ...seedActor1,
      id: 'https://llun.test/users/other'
    })

    const request = new NextRequest(baseUrl, {
      method: 'DELETE',
      headers: { Origin: 'https://test.llun.dev' }
    })
    const response = await DELETE(request, {
      params: Promise.resolve({ id: encodedId })
    })

    expect(response.status).toBe(403)
    expect(mockDb.deleteFitnessRouteHeatmapsForActor).not.toHaveBeenCalled()
    expect(
      mockDb.deleteFitnessRouteHeatmapPyramidAndTilesForActor
    ).not.toHaveBeenCalled()
  })
})
