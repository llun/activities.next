import { getPlannedRouteSpeeds } from './speeds'

describe('getPlannedRouteSpeeds', () => {
  it('averages the last four weeks of activities per sport', async () => {
    const getFitnessActivitySummary = vi.fn().mockResolvedValue([
      {
        activityType: 'Ride',
        totalDistanceMeters: 36_000,
        totalDurationSeconds: 3600
      }
    ])
    const currentTime = Date.UTC(2026, 10, 30)

    const speeds = await getPlannedRouteSpeeds(
      { getFitnessActivitySummary },
      'https://llun.test/users/alice',
      currentTime
    )

    expect(getFitnessActivitySummary).toHaveBeenCalledWith({
      actorId: 'https://llun.test/users/alice',
      startDate: currentTime - 28 * 24 * 60 * 60 * 1000,
      endDate: currentTime
    })
    expect(speeds).toEqual({ ride: 10 })
  })

  it('returns no speeds when the actor has no recent activity', async () => {
    const speeds = await getPlannedRouteSpeeds(
      { getFitnessActivitySummary: vi.fn().mockResolvedValue([]) },
      'https://llun.test/users/alice',
      Date.UTC(2026, 10, 30)
    )

    expect(speeds).toEqual({})
  })
})
