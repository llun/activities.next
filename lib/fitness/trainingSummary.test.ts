import {
  FITNESS_TRAINING_RANGE_DAYS,
  trainingFormBand
} from '@/lib/fitness/trainingSummary'

describe('trainingFormBand', () => {
  it.each([
    [5.1, 'fresh'],
    [5, 'neutral'],
    [-10, 'neutral'],
    [-10.1, 'productive'],
    [-30, 'productive'],
    [-30.1, 'overreaching']
  ])('puts form %d in %s', (form, band) => {
    expect(trainingFormBand(form)).toBe(band)
  })
})

describe('FITNESS_TRAINING_RANGE_DAYS', () => {
  it('shows whole weeks: 13, 26 and 52', () => {
    expect(FITNESS_TRAINING_RANGE_DAYS).toEqual({
      '90d': 91,
      '6m': 182,
      '1y': 364
    })
  })
})
