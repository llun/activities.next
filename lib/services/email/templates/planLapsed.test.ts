import type { LapseNotice } from '@/lib/database/domains/billing/types'

import { buildPlanLapsedEmail } from './planLapsed'

const build = (notice: LapseNotice) =>
  buildPlanLapsedEmail({
    recipientEmail: 'anna@example.com',
    notice,
    readOnlyAt: Date.UTC(2027, 1, 15),
    deleteAt: Date.UTC(2027, 4, 2),
    brand: { name: 'Pay', domain: 'pay.example' }
  })

describe('buildPlanLapsedEmail', () => {
  it('names the day posting stops, then the day the account is deleted', () => {
    expect(build('stopped').text).toContain('15 February 2027')
    for (const notice of ['delete_soon', 'delete_final'] as const) {
      expect(build(notice).subject).toContain('2 May 2027')
    }
  })

  it.each(['stopped', 'read_only', 'frozen'] as const)(
    'says in the %s email when the account is deleted, and that more emails come',
    (notice) => {
      expect(build(notice).text).toContain('deleted on 2 May 2027')
      expect(build(notice).text).toContain('We email you twice before that.')
    }
  )

  it.each(['read_only', 'frozen', 'delete_soon', 'delete_final'] as const)(
    'says in the %s email that leaving is still possible',
    (notice) => {
      expect(build(notice).text).toContain(
        'You can still sign in, export your data and move to another server.'
      )
    }
  )

  it('links to the billing page of the account’s own domain', () => {
    expect(build('stopped').html).toContain(
      'https://pay.example/settings/billing'
    )
  })
})
