import { describePlanProfiles, getPlanIncluded } from './planIncluded'

describe('getPlanIncluded', () => {
  it('says that posts are checked on the shared plan only', () => {
    const storageBytes = 5 * 1024 ** 3
    expect(getPlanIncluded({ plan: 'shared', storageBytes })).toEqual([
      'Photos and videos up to 5 GB',
      'Public posts are checked before they go out',
      'Cancel any time'
    ])
    expect(getPlanIncluded({ plan: 'domain', storageBytes })).toEqual([
      'Photos and videos up to 5 GB',
      'Cancel any time'
    ])
  })

  it('promises no size while none is set', () => {
    expect(getPlanIncluded({ plan: 'domain', storageBytes: null })).toEqual([
      'Cancel any time'
    ])
  })
})

describe('describePlanProfiles', () => {
  it('counts', () => {
    expect(describePlanProfiles('shared')).toBe('1 profile')
    expect(describePlanProfiles('domain')).toBe('3 profiles')
  })
})
