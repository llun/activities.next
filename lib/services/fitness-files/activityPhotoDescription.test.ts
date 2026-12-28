import { getActivityPhotoDescription } from './activityPhotoDescription'

describe('getActivityPhotoDescription', () => {
  it('is the activity’s name when it has one', () => {
    expect(
      getActivityPhotoDescription({
        activityName: ' Evening loop ',
        activityType: 'Ride'
      })
    ).toBe('Evening loop')
  })

  it.each([
    ['Run', 'Photo from a run'],
    ['TrailRun', 'Photo from a run'],
    ['GravelRide', 'Photo from a ride'],
    ['ebike_ride', 'Photo from a ride'],
    ['walk', 'Photo from a walk'],
    ['Hike', 'Photo from a hike'],
    ['Swim', 'Photo from a swim'],
    ['Yoga', 'Photo from an activity'],
    [null, 'Photo from an activity']
  ])('falls back to the sport for %s', (activityType, expected) => {
    expect(
      getActivityPhotoDescription({ activityName: '  ', activityType })
    ).toBe(expected)
  })
})
