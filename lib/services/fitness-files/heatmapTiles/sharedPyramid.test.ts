import { getSharedHeatmapPyramid } from './sharedPyramid'

describe('getSharedHeatmapPyramid', () => {
  const actorId = 'https://llun.test/users/null'
  const pyramid = { id: 'pyramid-1', variantKey: '' }

  const database = () => ({
    getFitnessRouteHeatmapPyramid: vi.fn().mockResolvedValue(pyramid)
  })

  it("reads the actor's full map for the full-map row", async () => {
    const db = database()
    await expect(
      getSharedHeatmapPyramid(db as never, {
        actorId,
        activityType: null,
        periodType: 'all_time'
      })
    ).resolves.toBe(pyramid)
    expect(db.getFitnessRouteHeatmapPyramid).toHaveBeenCalledWith({
      actorId,
      variantKey: ''
    })
  })

  it.each([
    { description: 'a sport', activityType: 'Running', periodType: 'all_time' },
    { description: 'a year', activityType: null, periodType: 'yearly' },
    { description: 'a month', activityType: null, periodType: 'monthly' },
    { description: 'a blank sport', activityType: '', periodType: 'all_time' }
  ])(
    'reads nothing for a row filtered to $description',
    async ({ activityType, periodType }) => {
      const db = database()
      await expect(
        getSharedHeatmapPyramid(db as never, {
          actorId,
          activityType,
          periodType
        })
      ).resolves.toBeNull()
      expect(db.getFitnessRouteHeatmapPyramid).not.toHaveBeenCalled()
    }
  )
})
