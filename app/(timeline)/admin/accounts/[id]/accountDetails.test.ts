import { formatAccountRole } from './accountDetails'

describe('formatAccountRole', () => {
  it('capitalises the stored role', () => {
    expect(formatAccountRole('admin')).toBe('Admin')
    expect(formatAccountRole('user')).toBe('User')
  })

  it('falls back to User when there is no role', () => {
    expect(formatAccountRole(undefined)).toBe('User')
    expect(formatAccountRole(null)).toBe('User')
    expect(formatAccountRole('')).toBe('User')
  })
})
