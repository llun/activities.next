import { type TrustSignals, getTrustLevel } from './trustLevel'

const NOW = Date.UTC(2027, 5, 1)
const daysAgo = (days: number) => NOW - days * 24 * 60 * 60 * 1000

const established: TrustSignals = {
  accountCreatedAt: daysAgo(30),
  emailVerified: true,
  postCount: 5,
  paidPeriods: 2,
  sanctionedAt: null
}

describe('getTrustLevel', () => {
  it.each<[string, Partial<TrustSignals>, number]>([
    ['30 days old and paid twice', {}, 2],
    ['paid once', { paidPeriods: 1 }, 1],
    ['not yet 30 days old', { accountCreatedAt: daysAgo(29.9) }, 1],
    ['exactly 7 days old', { accountCreatedAt: daysAgo(7) }, 1],
    ['not yet 7 days old', { accountCreatedAt: daysAgo(6.9) }, 0],
    ['with fewer than 5 posts', { postCount: 4 }, 0],
    ['with an unconfirmed email', { emailVerified: false }, 0],
    ['sanctioned lately', { sanctionedAt: daysAgo(29.9) }, 1],
    ['sanctioned 30 days ago', { sanctionedAt: daysAgo(30) }, 2],
    [
      'paid once and sanctioned',
      { paidPeriods: 1, sanctionedAt: daysAgo(1) },
      0
    ],
    ['new and sanctioned', { postCount: 0, sanctionedAt: daysAgo(1) }, 0]
  ])('%s', (_, signals, level) => {
    expect(getTrustLevel({ ...established, ...signals }, NOW)).toBe(level)
  })
})
