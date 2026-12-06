import type { Database } from '@/lib/database/types'
import { getEnvDomains } from '@/lib/services/domains/envDomains'

import { TEST_DOMAIN, setPdsOAuthEnv } from './fixtures/testSupport'
import { isPdsOAuthEnabled } from './gate'

vi.mock('@/lib/services/domains/envDomains', () => ({
  getEnvDomains: vi.fn(() => ({ primary: null, trusted: [], wildcards: [] }))
}))

const database = {
  getServedDomain: vi.fn(async () => null)
} as unknown as Database

describe('isPdsOAuthEnabled', () => {
  const originalPds = process.env.ACTIVITIES_BLUESKY_PDS
  const originalKeys = process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS

  beforeEach(() => {
    vi.mocked(getEnvDomains).mockReturnValue({
      primary: TEST_DOMAIN,
      trusted: [],
      wildcards: []
    })
  })

  afterAll(() => {
    for (const [name, value] of [
      ['ACTIVITIES_BLUESKY_PDS', originalPds],
      ['ACTIVITIES_BLUESKY_PDS_SESSION_KEYS', originalKeys]
    ] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })

  it('is on when the PDS, the oauth flag, the switch and the keys are all set', async () => {
    setPdsOAuthEnv()
    await expect(isPdsOAuthEnabled(database, TEST_DOMAIN)).resolves.toBe(true)
  })

  it('is off when the oauth flag is off', async () => {
    setPdsOAuthEnv({ oauth: false })
    await expect(isPdsOAuthEnabled(database, TEST_DOMAIN)).resolves.toBe(false)
  })

  it('is off when the PDS is disabled', async () => {
    setPdsOAuthEnv({ enabled: false })
    await expect(isPdsOAuthEnabled(database, TEST_DOMAIN)).resolves.toBe(false)
  })

  it('is off when the sign-in switch is off', async () => {
    setPdsOAuthEnv({ clientSignIn: false })
    await expect(isPdsOAuthEnabled(database, TEST_DOMAIN)).resolves.toBe(false)
  })

  it('is off when the session keys are missing', async () => {
    setPdsOAuthEnv({ keys: false })
    await expect(isPdsOAuthEnabled(database, TEST_DOMAIN)).resolves.toBe(false)
  })

  it('is off for a domain with no PDS entry', async () => {
    setPdsOAuthEnv()
    await expect(isPdsOAuthEnabled(database, 'other.example')).resolves.toBe(
      false
    )
  })
})
