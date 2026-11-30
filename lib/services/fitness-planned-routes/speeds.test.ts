import type { Database } from '@/lib/database/types'
import { getPlannedRouteSpeeds } from '@/lib/services/fitness-planned-routes/speeds'

describe('getPlannedRouteSpeeds', () => {
  it('averages the last four weeks of the actor’s activities by sport', async () => {
    const getFitnessActivitySummary = vi.fn().mockResolvedValue([
      {
        activityType: 'cycling',
        count: 2,
        totalDistanceMeters: 36_000,
        totalDurationSeconds: 3600,
        totalElevationGainMeters: 100
      }
    ])
    const database = { getFitnessActivitySummary } as unknown as Database
    const currentTime = Date.UTC(2026, 10, 30)

    const speeds = await getPlannedRouteSpeeds(database, 'actor-1', currentTime)

    expect(getFitnessActivitySummary).toHaveBeenCalledWith({
      actorId: 'actor-1',
      startDate: Date.UTC(2026, 10, 2),
      endDate: currentTime
    })
    expect(speeds).toEqual({ ride: 10 })
  })
})
