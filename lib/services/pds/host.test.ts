import { getPdsConfig } from '@/lib/config/blueskyPds'
import type { Database } from '@/lib/database/types'
import {
  SERVED_DOMAIN_MAX_STALE_MS,
  refreshServedDomains,
  resetServedDomainsForTests,
  setServedDomainsForTests
} from '@/lib/services/domains/servedDomainSnapshot'
import { logger } from '@/lib/utils/logger'

import {
  getPdsDomainForRequest,
  getPdsRequestHost,
  isAtOrBelowPdsHostname,
  parsePdsSubdomainHandle,
  resetPdsHostCollisionWarningsForTests
} from './host'

const PDS_CONFIG_JSON = JSON.stringify({
  'social.example': {
    enabled: true,
    hostname: 'pds.social.example',
    allowEmails: [],
    allowActors: []
  },
  'disabled.example': {
    enabled: false,
    hostname: 'pds.disabled.example',
    allowEmails: [],
    allowActors: []
  },
  'port.example': {
    enabled: true,
    hostname: 'pds.port.example:8443',
    allowEmails: [],
    allowActors: []
  }
})

describe('PDS host routing', () => {
  const originalPdsEnv = process.env.ACTIVITIES_BLUESKY_PDS

  beforeEach(() => {
    process.env.ACTIVITIES_BLUESKY_PDS = PDS_CONFIG_JSON
    resetServedDomainsForTests()
    setServedDomainsForTests([])
    resetPdsHostCollisionWarningsForTests()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  afterAll(() => {
    resetServedDomainsForTests()
    resetPdsHostCollisionWarningsForTests()
    if (originalPdsEnv === undefined) {
      delete process.env.ACTIVITIES_BLUESKY_PDS
    } else {
      process.env.ACTIVITIES_BLUESKY_PDS = originalPdsEnv
    }
  })

  it('uses header precedence x-activity-next-host > x-forwarded-host > host', () => {
    expect(
      getPdsRequestHost(
        new Headers({
          host: 'host.example',
          'x-forwarded-host': 'forwarded.example',
          'x-activity-next-host': 'override.example'
        })
      )
    ).toBe('override.example')

    expect(
      getPdsRequestHost(
        new Headers({
          host: 'host.example',
          'x-forwarded-host': 'first.example, second.example'
        })
      )
    ).toBeNull()

    expect(getPdsRequestHost(new Headers({ host: 'Host.Example:443' }))).toBe(
      'host.example'
    )
  })

  it('rejects comma-separated Host or malformed host values without falling back to primary host', () => {
    expect(
      getPdsRequestHost(
        new Headers({ host: 'pds.social.example, evil.example' })
      )
    ).toBeNull()
    expect(
      getPdsRequestHost(new Headers({ host: 'evil@pds.social.example' }))
    ).toBeNull()
    expect(
      getPdsRequestHost(new Headers({ host: 'pds.social.example/path' }))
    ).toBeNull()
    expect(getPdsRequestHost(new Headers())).toBeNull()
  })

  it('refuses an X-Forwarded-Host list instead of trusting its client-sent first entry', () => {
    expect(
      getPdsRequestHost(
        new Headers({
          'x-forwarded-host': 'pds.social.example, social.example',
          host: 'social.example'
        })
      )
    ).toBeNull()
  })

  it('matches an enabled PDS hostname exactly (case/trailing-dot/default-port normalized)', () => {
    const match = getPdsDomainForRequest(
      new Headers({ host: 'PDS.Social.Example.:443' })
    )
    expect(match).toEqual({
      domain: 'social.example',
      enabled: true,
      hostname: 'pds.social.example',
      did: 'did:web:pds.social.example',
      allowEmails: [],
      allowActors: [],
      relays: ['https://bsky.network'],
      clientSignIn: false,
      oauth: false,
      spaces: { enabled: false, allowDids: [] }
    })

    const withPort = getPdsDomainForRequest(
      new Headers({ 'x-forwarded-host': 'pds.port.example:8443' })
    )
    expect(withPort?.did).toBe('did:web:pds.port.example%3A8443')
  })

  it('returns null for primary domain, disabled domain, unknown host, or unset config', () => {
    expect(
      getPdsDomainForRequest(new Headers({ host: 'social.example' }))
    ).toBeNull()
    expect(
      getPdsDomainForRequest(new Headers({ host: 'pds.disabled.example' }))
    ).toBeNull()
    expect(
      getPdsDomainForRequest(new Headers({ host: 'unknown.example' }))
    ).toBeNull()
    expect(
      getPdsDomainForRequest(new Headers({ host: 'pds.port.example' }))
    ).toBeNull()

    delete process.env.ACTIVITIES_BLUESKY_PDS
    expect(
      getPdsDomainForRequest(new Headers({ host: 'pds.social.example' }))
    ).toBeNull()
  })

  it('refuses a PDS hostname that collides with ACTIVITIES_HOST, a concrete trusted host, or an active served domain and logs a warning once', () => {
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    try {
      // 1. Collides with ACTIVITIES_HOST
      expect(
        getPdsDomainForRequest(
          new Headers({ host: 'pds.social.example' }),
          undefined,
          {
            host: 'pds.social.example',
            trustedHosts: [],
            servedDomains: []
          }
        )
      ).toBeNull()
      // Repeat call for same collision does not warn a second time.
      expect(
        getPdsDomainForRequest(
          new Headers({ host: 'pds.social.example' }),
          undefined,
          {
            host: 'pds.social.example',
            trustedHosts: [],
            servedDomains: []
          }
        )
      ).toBeNull()
      expect(warnSpy).toHaveBeenCalledTimes(1)

      // 2. Collides with a concrete ACTIVITIES_TRUSTED_HOSTS entry
      resetPdsHostCollisionWarningsForTests()
      warnSpy.mockClear()
      expect(
        getPdsDomainForRequest(
          new Headers({ host: 'pds.social.example' }),
          undefined,
          {
            host: 'social.example',
            trustedHosts: ['pds.social.example'],
            servedDomains: []
          }
        )
      ).toBeNull()
      expect(warnSpy).toHaveBeenCalledTimes(1)

      // 3. Collides with an active served domain in the snapshot
      resetPdsHostCollisionWarningsForTests()
      warnSpy.mockClear()
      setServedDomainsForTests(['pds.social.example'])
      expect(
        getPdsDomainForRequest(new Headers({ host: 'pds.social.example' }))
      ).toBeNull()
      expect(warnSpy).toHaveBeenCalledTimes(1)

      // 4. Wildcard trusted host (*.social.example) is NOT a concrete served domain
      //    and must not falsely block a dedicated PDS subdomain.
      resetServedDomainsForTests()
      resetPdsHostCollisionWarningsForTests()
      warnSpy.mockClear()
      const allowed = getPdsDomainForRequest(
        new Headers({ host: 'pds.social.example' }),
        undefined,
        {
          host: 'social.example',
          trustedHosts: ['*.social.example'],
          servedDomains: []
        }
      )
      expect(allowed?.hostname).toBe('pds.social.example')
      expect(warnSpy).not.toHaveBeenCalled()
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('refuses a PDS hostname from X-Forwarded-Host or X-Activity-Next-Host when raw Host is a different served domain of the instance', () => {
    // 1. Raw Host matches ACTIVITIES_HOST -> refuse spoofed X-Forwarded-Host.
    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'social.example',
          'x-forwarded-host': 'pds.social.example'
        }),
        undefined,
        {
          host: 'social.example',
          trustedHosts: [],
          servedDomains: []
        }
      )
    ).toBeNull()

    // 2. Raw Host matches a concrete ACTIVITIES_TRUSTED_HOSTS entry -> refuse.
    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'Alias.Example.:443',
          'x-forwarded-host': 'pds.social.example'
        }),
        undefined,
        {
          host: 'social.example',
          trustedHosts: ['alias.example'],
          servedDomains: []
        }
      )
    ).toBeNull()

    // 3. Raw Host matches an active served domain in the snapshot -> refuse
    //    (including when X-Activity-Next-Host resolved the PDS hostname).
    setServedDomainsForTests(['community.example'])
    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'community.example',
          'x-activity-next-host': 'pds.social.example'
        })
      )
    ).toBeNull()

    // 4. Comma-separated raw Host alongside X-Forwarded-Host -> refuse.
    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'social.example, evil.example',
          'x-forwarded-host': 'pds.social.example'
        }),
        undefined,
        {
          host: 'social.example',
          trustedHosts: [],
          servedDomains: []
        }
      )
    ).toBeNull()

    // 5. Internal/non-served backend Host behind a reverse proxy setting
    //    X-Forwarded-Host -> allowed.
    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'internal-app:3000',
          'x-forwarded-host': 'pds.social.example'
        }),
        undefined,
        {
          host: 'social.example',
          trustedHosts: ['alias.example'],
          servedDomains: ['community.example']
        }
      )?.hostname
    ).toBe('pds.social.example')

    // 6. Raw Host matches the resolved PDS hostname (modulo case/trailing dot/
    //    default port) -> allowed.
    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'PDS.Social.Example.:443',
          'x-forwarded-host': 'pds.social.example'
        }),
        undefined,
        {
          host: 'social.example',
          trustedHosts: [],
          servedDomains: []
        }
      )?.hostname
    ).toBe('pds.social.example')
  })

  it('fails closed when raw Host is present but cannot be normalised', () => {
    const servedHosts = {
      host: 'social.example',
      trustedHosts: [],
      servedDomains: []
    }

    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'evil@pds.social.example',
          'x-forwarded-host': 'pds.social.example'
        }),
        undefined,
        servedHosts
      )
    ).toBeNull()

    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'bad host',
          'x-forwarded-host': 'pds.social.example'
        }),
        undefined,
        servedHosts
      )
    ).toBeNull()

    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'pds.social.example/path',
          'x-activity-next-host': 'pds.social.example'
        }),
        undefined,
        servedHosts
      )
    ).toBeNull()
  })

  it('refuses when raw Host is a different configured PDS hostname', () => {
    const servedHosts = {
      host: 'social.example',
      trustedHosts: [],
      servedDomains: []
    }

    // Raw Host names another enabled PDS hostname (different case/trailing dot).
    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'PDS.Port.Example.:8443',
          'x-forwarded-host': 'pds.social.example'
        }),
        undefined,
        servedHosts
      )
    ).toBeNull()

    // Reverse direction: raw Host is pds.social.example with default port,
    // X-Forwarded-Host tries to route to pds.port.example:8443.
    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'PDS.Social.Example.:443',
          'x-forwarded-host': 'pds.port.example:8443'
        }),
        undefined,
        servedHosts
      )
    ).toBeNull()

    // Raw Host names a disabled configured PDS hostname.
    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'PDS.Disabled.Example.:443',
          'x-forwarded-host': 'pds.social.example'
        }),
        undefined,
        servedHosts
      )
    ).toBeNull()

    // Same mismatch when resolved via X-Activity-Next-Host.
    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'pds.port.example:8443',
          'x-activity-next-host': 'pds.social.example'
        }),
        undefined,
        servedHosts
      )
    ).toBeNull()
  })

  it('refuses port-varied raw Host naming a served domain or another configured PDS hostname, while allowing exact host:port matches', () => {
    const servedHosts = {
      host: 'app.example',
      trustedHosts: ['alias.example:8080', '[::1]:3000'],
      servedDomains: []
    }

    // Bypass 1: raw Host names another PDS hostname with an arbitrary port
    // alongside X-Activity-Next-Host.
    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'pds.social.example:1',
          'x-activity-next-host': 'pds.port.example:8443'
        }),
        undefined,
        servedHosts
      )
    ).toBeNull()

    // Also when the configured PDS hostname itself carries a port (:8443) and
    // raw Host uses a different port or omits the port.
    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'pds.port.example:1',
          'x-activity-next-host': 'pds.social.example'
        }),
        undefined,
        servedHosts
      )
    ).toBeNull()

    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'pds.port.example',
          'x-forwarded-host': 'pds.social.example'
        }),
        undefined,
        servedHosts
      )
    ).toBeNull()

    // Bypass 2: raw Host names a served domain with a non-default port
    // alongside X-Forwarded-Host.
    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'app.example:1',
          'x-forwarded-host': 'pds.social.example'
        }),
        undefined,
        servedHosts
      )
    ).toBeNull()

    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'app.example:8080',
          'x-forwarded-host': 'pds.social.example'
        }),
        undefined,
        servedHosts
      )
    ).toBeNull()

    // Served domain configured with a port and bracketed IPv6 literal.
    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'alias.example:1',
          'x-forwarded-host': 'pds.social.example'
        }),
        undefined,
        servedHosts
      )
    ).toBeNull()

    expect(
      getPdsDomainForRequest(
        new Headers({
          host: '[::1]:9999',
          'x-forwarded-host': 'pds.social.example'
        }),
        undefined,
        servedHosts
      )
    ).toBeNull()

    // Raw Host on the same PDS hostname with a mismatched port is refused.
    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'pds.port.example:9999',
          'x-forwarded-host': 'pds.port.example:8443'
        }),
        undefined,
        servedHosts
      )
    ).toBeNull()

    // Raw Host equal to the resolved PDS hostname including its port -> allowed.
    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'pds.port.example:8443',
          'x-forwarded-host': 'pds.port.example:8443'
        }),
        undefined,
        servedHosts
      )?.hostname
    ).toBe('pds.port.example:8443')

    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'pds.port.example:8443',
          'x-activity-next-host': 'pds.port.example:8443'
        }),
        undefined,
        servedHosts
      )?.hostname
    ).toBe('pds.port.example:8443')
  })

  it('requires X-Forwarded-Host to match when resolved from X-Activity-Next-Host', () => {
    const servedHosts = {
      host: 'social.example',
      trustedHosts: [],
      servedDomains: []
    }

    // Mismatched X-Forwarded-Host -> refused even with internal raw Host.
    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'internal-app:3000',
          'x-activity-next-host': 'pds.social.example',
          'x-forwarded-host': 'social.example'
        }),
        undefined,
        servedHosts
      )
    ).toBeNull()

    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'internal-app:3000',
          'x-activity-next-host': 'pds.social.example',
          'x-forwarded-host': 'other.example'
        }),
        undefined,
        servedHosts
      )
    ).toBeNull()

    // Next fills a missing X-Forwarded-Host with the raw Host before route
    // handlers run; a proxy that sets only X-Activity-Next-Host still resolves.
    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'internal-app:3000',
          'x-activity-next-host': 'pds.social.example',
          'x-forwarded-host': 'internal-app:3000'
        }),
        undefined,
        servedHosts
      )?.hostname
    ).toBe('pds.social.example')

    // Comma-separated list or malformed X-Forwarded-Host -> refused.
    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'internal-app:3000',
          'x-activity-next-host': 'pds.social.example',
          'x-forwarded-host': 'pds.social.example, evil.example'
        }),
        undefined,
        servedHosts
      )
    ).toBeNull()

    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'internal-app:3000',
          'x-activity-next-host': 'pds.social.example',
          'x-forwarded-host': 'pds.social.example/path'
        }),
        undefined,
        servedHosts
      )
    ).toBeNull()

    // Matching X-Forwarded-Host (modulo case/trailing dot/default port) -> allowed.
    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'internal-app:3000',
          'x-activity-next-host': 'pds.social.example',
          'x-forwarded-host': 'PDS.Social.Example.:443'
        }),
        undefined,
        servedHosts
      )?.hostname
    ).toBe('pds.social.example')

    // Absent X-Forwarded-Host with internal raw Host -> allowed.
    expect(
      getPdsDomainForRequest(
        new Headers({
          host: 'internal-app:3000',
          'x-activity-next-host': 'pds.social.example'
        }),
        undefined,
        servedHosts
      )?.hostname
    ).toBe('pds.social.example')
  })

  it('fails closed (returns null) when the served-domain snapshot is unloaded, stale, or errored', async () => {
    vi.useFakeTimers()
    const errorSpy = vi
      .spyOn(logger, 'error')
      .mockImplementation(() => undefined)
    try {
      // 1. Never loaded -> fail closed.
      resetServedDomainsForTests()
      expect(
        getPdsDomainForRequest(new Headers({ host: 'pds.social.example' }))
      ).toBeNull()

      // 2. Loaded and fresh -> matches.
      const getActiveServedDomains = vi
        .fn()
        .mockResolvedValueOnce([])
        .mockRejectedValueOnce(new Error('database offline'))
        .mockResolvedValueOnce([])
      const mockDb = { getActiveServedDomains } as unknown as Database
      await refreshServedDomains(mockDb)
      expect(
        getPdsDomainForRequest(new Headers({ host: 'pds.social.example' }))
          ?.hostname
      ).toBe('pds.social.example')

      // 3. Stale past SERVED_DOMAIN_MAX_STALE_MS -> fail closed.
      vi.advanceTimersByTime(SERVED_DOMAIN_MAX_STALE_MS + 1)
      expect(
        getPdsDomainForRequest(new Headers({ host: 'pds.social.example' }))
      ).toBeNull()
      // Wait for any background refresh triggered by getServedHostConfig to settle.
      await vi.advanceTimersByTimeAsync(0)

      // 4. Last refresh failed -> fail closed even if a prior snapshot existed.
      resetServedDomainsForTests()
      const failingRefresh = vi
        .fn()
        .mockResolvedValueOnce([])
        .mockRejectedValueOnce(new Error('db unreachable'))
        .mockResolvedValueOnce([])
      const db2 = {
        getActiveServedDomains: failingRefresh
      } as unknown as Database
      await refreshServedDomains(db2)
      expect(
        getPdsDomainForRequest(new Headers({ host: 'pds.social.example' }))
          ?.hostname
      ).toBe('pds.social.example')

      await refreshServedDomains(db2)
      expect(
        getPdsDomainForRequest(new Headers({ host: 'pds.social.example' }))
      ).toBeNull()

      // 5. Recovers once a subsequent refresh succeeds.
      await refreshServedDomains(db2)
      expect(
        getPdsDomainForRequest(new Headers({ host: 'pds.social.example' }))
          ?.hostname
      ).toBe('pds.social.example')
    } finally {
      errorSpy.mockRestore()
    }
  })

  describe('with ACTIVITIES_PDS_GATEWAY_SECRET set', () => {
    const SECRET = 'test-gateway-secret-0123456789abcdef'
    const originalSecret = process.env.ACTIVITIES_PDS_GATEWAY_SECRET
    const servedHosts = {
      host: 'social.example',
      trustedHosts: [] as string[],
      servedDomains: [] as string[]
    }
    const resolve = (headers: Record<string, string>) =>
      getPdsDomainForRequest(new Headers(headers), undefined, servedHosts)
        ?.hostname ?? null

    beforeEach(() => {
      process.env.ACTIVITIES_PDS_GATEWAY_SECRET = SECRET
    })

    afterAll(() => {
      if (originalSecret === undefined) {
        delete process.env.ACTIVITIES_PDS_GATEWAY_SECRET
      } else {
        process.env.ACTIVITIES_PDS_GATEWAY_SECRET = originalSecret
      }
    })

    it('handles a forwarded PDS host only with a valid gateway proof', () => {
      const forwarded = {
        host: 'app-abc.a.run.app',
        'x-activity-next-host': 'pds.social.example',
        'x-forwarded-host': 'pds.social.example'
      }
      expect(resolve(forwarded)).toBeNull()
      expect(
        resolve({ ...forwarded, 'x-activity-next-gateway': 'wrong' })
      ).toBeNull()
      expect(resolve({ ...forwarded, 'x-activity-next-gateway': SECRET })).toBe(
        'pds.social.example'
      )

      // A PDS host from X-Forwarded-Host alone needs the proof too.
      const viaForwardedHost = {
        host: 'app-abc.a.run.app',
        'x-forwarded-host': 'pds.social.example'
      }
      expect(resolve(viaForwardedHost)).toBeNull()
      expect(
        resolve({ ...viaForwardedHost, 'x-activity-next-gateway': SECRET })
      ).toBe('pds.social.example')
    })

    it('refuses even a raw Host that is itself the PDS hostname, or no Host at all, without a proof', () => {
      expect(resolve({ host: 'pds.social.example' })).toBeNull()
      expect(resolve({ host: 'pds.port.example:8443' })).toBeNull()
      expect(
        resolve({ 'x-activity-next-host': 'pds.social.example' })
      ).toBeNull()
      expect(
        resolve({
          host: 'pds.social.example',
          'x-activity-next-gateway': SECRET
        })
      ).toBe('pds.social.example')
    })

    it('refuses forwarded hosts when the secret is set but invalid', () => {
      process.env.ACTIVITIES_PDS_GATEWAY_SECRET = 'too-short'
      expect(
        resolve({
          host: 'app-abc.a.run.app',
          'x-activity-next-host': 'pds.social.example',
          'x-activity-next-gateway': 'too-short'
        })
      ).toBeNull()
      expect(resolve({ host: 'pds.social.example' })).toBeNull()
    })

    it('keeps the collision, comma-list and X-Forwarded-Host conflict refusals with a valid proof', () => {
      const proof = { 'x-activity-next-gateway': SECRET }
      // Raw Host is a served domain of this instance.
      expect(
        resolve({
          ...proof,
          host: 'social.example',
          'x-activity-next-host': 'pds.social.example'
        })
      ).toBeNull()
      // The PDS hostname itself collides with a served domain.
      expect(
        getPdsDomainForRequest(
          new Headers({
            ...proof,
            host: 'app-abc.a.run.app',
            'x-activity-next-host': 'pds.social.example'
          }),
          undefined,
          { ...servedHosts, servedDomains: ['pds.social.example'] }
        )
      ).toBeNull()
      // Comma lists.
      expect(
        resolve({
          ...proof,
          host: 'app-abc.a.run.app',
          'x-forwarded-host': 'pds.social.example, social.example'
        })
      ).toBeNull()
      expect(
        resolve({
          ...proof,
          host: 'app-abc.a.run.app',
          'x-activity-next-host': 'pds.social.example, social.example'
        })
      ).toBeNull()
      // X-Forwarded-Host names a third host.
      expect(
        resolve({
          ...proof,
          host: 'app-abc.a.run.app',
          'x-activity-next-host': 'pds.social.example',
          'x-forwarded-host': 'other.example'
        })
      ).toBeNull()
    })
  })

  describe('parsePdsSubdomainHandle', () => {
    const servedHosts = {
      host: 'social.example',
      trustedHosts: [] as string[],
      servedDomains: [] as string[]
    }
    const subdomain = (host: string, served = servedHosts) =>
      parsePdsSubdomainHandle(host, getPdsConfig()!, served)

    it('answers <username>.<PDS host> with its username and domain', () => {
      expect(subdomain('alice.pds.social.example')).toEqual({
        username: 'alice',
        domain: 'social.example',
        handle: 'alice.pds.social.example'
      })
    })

    it('answers a mixed-case name as its lower-case form', () => {
      expect(subdomain('Alice.PDS.social.example')).toEqual({
        username: 'alice',
        domain: 'social.example',
        handle: 'alice.pds.social.example'
      })
    })

    it('does not answer a handle that names a served domain', () => {
      expect(
        subdomain('alice.pds.social.example', {
          ...servedHosts,
          servedDomains: ['alice.pds.social.example']
        })
      ).toBeNull()
    })

    it('does not answer a handle that names another configured PDS hostname', () => {
      process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
        'social.example': {
          enabled: true,
          hostname: 'pds.social.example',
          allowEmails: [],
          allowActors: []
        },
        'other.example': {
          enabled: true,
          hostname: 'alice.pds.social.example',
          allowEmails: [],
          allowActors: []
        }
      })
      expect(subdomain('bob.pds.social.example')?.username).toBe('bob')
      expect(subdomain('alice.pds.social.example')).toBeNull()
    })

    it('fails closed until the served-domain snapshot is fresh', () => {
      resetServedDomainsForTests()
      expect(
        parsePdsSubdomainHandle('alice.pds.social.example', getPdsConfig()!)
      ).toBeNull()
    })
  })

  describe('isAtOrBelowPdsHostname', () => {
    it('matches a PDS hostname and the names below it in any case, port stripped', () => {
      const config = getPdsConfig()!
      for (const name of [
        'pds.social.example',
        'Nobody.PDS.Social.Example',
        'a.b.pds.disabled.example',
        'x.pds.port.example:8443'
      ]) {
        expect(isAtOrBelowPdsHostname(name, config), name).toBe(true)
      }
      for (const name of ['social.example', 'notpds.social.example']) {
        expect(isAtOrBelowPdsHostname(name, config), name).toBe(false)
      }
    })
  })
})
