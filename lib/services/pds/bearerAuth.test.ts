import {
  resetServedDomainsForTests,
  setServedDomainsForTests
} from '@/lib/services/domains/servedDomainSnapshot'
import {
  TEST_DOMAIN,
  TEST_PDS_HOSTNAME,
  currentDpopNonce,
  setPdsOAuthEnv
} from '@/lib/services/pds/oauth/fixtures/testSupport'

import { withPdsDpopNonce } from './bearerAuth'

describe('withPdsDpopNonce', () => {
  const saved = {
    pds: process.env.ACTIVITIES_BLUESKY_PDS,
    keys: process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS
  }

  beforeEach(() => {
    setPdsOAuthEnv()
    setServedDomainsForTests([TEST_DOMAIN])
  })

  afterEach(() => {
    resetServedDomainsForTests()
    for (const [name, value] of [
      ['ACTIVITIES_BLUESKY_PDS', saved.pds],
      ['ACTIVITIES_BLUESKY_PDS_SESSION_KEYS', saved.keys]
    ] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })

  const answer = (authorization: string, host = TEST_PDS_HOSTNAME) =>
    withPdsDpopNonce(
      new Response('{}', { status: 200 }),
      new Request(`https://${host}/xrpc/com.atproto.server.getSession`, {
        headers: { host, authorization }
      })
    )

  it('sets the current nonce on an answer to a DPoP request', () => {
    expect(answer('DPoP the-token').headers.get('dpop-nonce')).toBe(
      currentDpopNonce()
    )
  })

  it('sets no nonce on an answer to a Bearer request', () => {
    expect(answer('Bearer the-token').headers.has('dpop-nonce')).toBe(false)
  })

  it('sets no nonce while OAuth is off for the PDS', () => {
    setPdsOAuthEnv({ oauth: false })
    expect(answer('DPoP the-token').headers.has('dpop-nonce')).toBe(false)
  })

  it('sets no nonce on a host that is not a PDS hostname', () => {
    expect(
      answer('DPoP the-token', TEST_DOMAIN).headers.has('dpop-nonce')
    ).toBe(false)
  })
})
