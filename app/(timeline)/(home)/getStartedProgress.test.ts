import type { Account } from '@/lib/types/domain/account'

import { getGetStartedProgress } from './getStartedProgress'

const newMember = { followingCount: 0, statusCount: 0 }
const account = (overrides: Partial<Account> = {}): Account => ({
  id: 'account-1',
  email: 'member@llun.test',
  twoFactorEnabled: false,
  emailVerified: true,
  createdAt: 0,
  updatedAt: 0,
  ...overrides
})

describe('getGetStartedProgress', () => {
  it('starts with every step open', () => {
    expect(
      getGetStartedProgress({ actor: newMember, isEmailConfirmationOn: false })
    ).toEqual({ isFollowing: false, hasProfile: false, hasPosted: false })
  })

  it.each([
    [{ followingCount: 1 }, 'isFollowing'],
    [{ iconUrl: 'https://llun.test/me.png' }, 'hasProfile'],
    [{ summary: 'I ride bikes' }, 'hasProfile'],
    [{ statusCount: 1 }, 'hasPosted']
  ])('ticks from the profile itself: %o', (change, step) => {
    const progress = getGetStartedProgress({
      actor: { ...newMember, ...change },
      isEmailConfirmationOn: false
    })
    expect(progress).toEqual({
      isFollowing: false,
      hasProfile: false,
      hasPosted: false,
      [step]: true
    })
  })

  it('does not count a blank bio', () => {
    expect(
      getGetStartedProgress({
        actor: { ...newMember, summary: ' ' },
        isEmailConfirmationOn: false
      })?.hasProfile
    ).toBe(false)
  })

  it.each([
    ['confirmed', account(), true],
    [
      'still pending',
      account({ emailVerified: false, verificationCode: 'code' }),
      false
    ]
  ])('has the email step where addresses are confirmed: %s', (_n, a, done) => {
    expect(
      getGetStartedProgress({
        actor: { ...newMember, account: a },
        isEmailConfirmationOn: true
      })?.isEmailConfirmed
    ).toBe(done)
    expect(
      getGetStartedProgress({
        actor: { ...newMember, account: a },
        isEmailConfirmationOn: false
      })
    ).not.toHaveProperty('isEmailConfirmed')
  })

  it('is nothing once every step is done, or once hidden', () => {
    expect(
      getGetStartedProgress({
        actor: { followingCount: 1, statusCount: 1, summary: 'Hello' },
        isEmailConfirmationOn: false
      })
    ).toBeNull()
    expect(
      getGetStartedProgress({
        actor: newMember,
        isHidden: true,
        isEmailConfirmationOn: false
      })
    ).toBeNull()
  })
})
