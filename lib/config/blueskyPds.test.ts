vi.unmock('@/lib/config')

vi.mock('@/lib/utils/logger', () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn()
  }
}))

describe('Bluesky PDS config', () => {
  const originalEnv = process.env

  const setRequiredEnv = () => {
    process.env.ACTIVITIES_HOST = 'example.com'
    process.env.ACTIVITIES_SECRET_PHASE = 'test-secret-phase'
    process.env.ACTIVITIES_ALLOW_EMAILS = '[]'
    process.env.ACTIVITIES_DATABASE_CLIENT = 'better-sqlite3'
    process.env.ACTIVITIES_DATABASE_SQLITE_FILENAME = ':memory:'
  }

  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    process.env = { ...originalEnv }
    setRequiredEnv()
    delete process.env.ACTIVITIES_BLUESKY_PDS
  })

  afterAll(() => {
    process.env = originalEnv
  })

  it('returns null when ACTIVITIES_BLUESKY_PDS is unset or blank', async () => {
    const { logger } = await import('@/lib/utils/logger')
    const { getPdsConfig, getPdsDomainForHostname, isPdsAllowed } =
      await import('./blueskyPds')

    expect(getPdsConfig()).toBeNull()
    expect(getPdsDomainForHostname('pds.example.com')).toBeNull()
    expect(
      isPdsAllowed({
        email: 'alice@example.com',
        actorUsernameAtDomain: 'alice@example.com',
        domain: 'example.com'
      })
    ).toBe(false)
    expect(logger.warn).not.toHaveBeenCalled()

    vi.resetModules()
    process.env.ACTIVITIES_BLUESKY_PDS = '   '
    const mod2 = await import('./blueskyPds')
    expect(mod2.getPdsConfig()).toBeNull()
  })

  it('parses valid config, normalizes hosts/emails/actors, and defaults enabled to false', async () => {
    process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
      'Example.COM.': {
        enabled: true,
        hostname: 'https://PDS.Example.COM:443',
        allowEmails: ['  Alice@Example.COM  ', 'alice@example.com'],
        allowActors: ['  @Alice@Example.COM ', 'Bob@Example.COM']
      },
      'disabled.example.com': {
        hostname: 'pds.disabled.example.com',
        allowEmails: ['carol@example.com']
      }
    })

    const { logger } = await import('@/lib/utils/logger')
    const { getConfig } = await import('./index')
    const { getPdsConfig, getPdsDomainForHostname, isPdsAllowed } =
      await import('./blueskyPds')

    const pds = getPdsConfig()
    expect(pds).toEqual(getConfig().blueskyPds)
    expect(pds).toEqual({
      'example.com': {
        domain: 'example.com',
        enabled: true,
        hostname: 'pds.example.com',
        did: 'did:web:pds.example.com',
        allowEmails: ['alice@example.com'],
        allowActors: ['alice@example.com', 'bob@example.com'],
        relays: ['https://bsky.network'],
        clientSignIn: false,
        oauth: false,
        spaces: { enabled: false, allowDids: [] }
      },
      'disabled.example.com': {
        domain: 'disabled.example.com',
        enabled: false,
        hostname: 'pds.disabled.example.com',
        did: 'did:web:pds.disabled.example.com',
        allowEmails: ['carol@example.com'],
        allowActors: [],
        relays: ['https://bsky.network'],
        clientSignIn: false,
        oauth: false,
        spaces: { enabled: false, allowDids: [] }
      }
    })

    expect(getPdsDomainForHostname('PDS.Example.COM.')).toEqual(
      pds?.['example.com']
    )
    expect(getPdsDomainForHostname('pds.disabled.example.com')).toBeNull()
    expect(getPdsDomainForHostname('other.example.com')).toBeNull()
    expect(getPdsDomainForHostname('')).toBeNull()

    expect(
      isPdsAllowed({
        email: 'ALICE@example.com',
        actorUsernameAtDomain: 'someone@example.com',
        domain: 'EXAMPLE.COM'
      })
    ).toBe(true)
    expect(
      isPdsAllowed({
        email: 'other@example.com',
        actorUsernameAtDomain: 'BOB@example.com',
        domain: 'example.com'
      })
    ).toBe(true)
    expect(
      isPdsAllowed({
        email: 'other@example.com',
        actorUsernameAtDomain: 'other@example.com',
        domain: 'example.com'
      })
    ).toBe(false)
    expect(
      isPdsAllowed({
        email: 'carol@example.com',
        domain: 'disabled.example.com'
      })
    ).toBe(false)

    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('fails closed with a warning on malformed JSON or invalid schema', async () => {
    const invalidValues = [
      'not json',
      '[]',
      'null',
      '"string"',
      JSON.stringify({ 'example.com': { enabled: true } }),
      JSON.stringify({
        'example.com': { enabled: 'yes', hostname: 'pds.example.com' }
      }),
      JSON.stringify({
        'example.com': {
          enabled: true,
          hostname: 'pds.example.com',
          clientSignIn: 'true'
        }
      }),
      JSON.stringify({
        'example.com': { enabled: true, hostname: '*.example.com' }
      }),
      JSON.stringify({
        'example.com': { enabled: true, hostname: 'pds.example.com/path' }
      }),
      JSON.stringify({
        '*.example.com': { enabled: true, hostname: 'pds.example.com' }
      }),
      JSON.stringify({
        'Example.com': { enabled: true, hostname: 'pds1.example.com' },
        'example.com': { enabled: true, hostname: 'pds2.example.com' }
      })
    ]

    for (const value of invalidValues) {
      vi.resetModules()
      vi.clearAllMocks()
      process.env.ACTIVITIES_BLUESKY_PDS = value

      const { logger } = await import('@/lib/utils/logger')
      const { getConfig } = await import('./index')
      const { getPdsConfig } = await import('./blueskyPds')

      expect(() => getConfig()).not.toThrow()
      expect(getPdsConfig()).toBeNull()
      expect(logger.warn).toHaveBeenCalled()
    }
  })

  it('warns and drops domains whose hostname collides with any served domain key', async () => {
    process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
      'self.example.com': {
        enabled: true,
        hostname: 'self.example.com',
        allowEmails: ['a@example.com']
      },
      'cross.example.com': {
        enabled: true,
        hostname: 'ok.example.com',
        allowEmails: ['b@example.com']
      },
      'ok.example.com': {
        enabled: true,
        hostname: 'pds.ok.example.com',
        allowEmails: ['c@example.com']
      }
    })

    const { logger } = await import('@/lib/utils/logger')
    const { getPdsConfig, getPdsDomainForHostname } =
      await import('./blueskyPds')

    const pds = getPdsConfig()
    expect(pds).toEqual({
      'ok.example.com': {
        domain: 'ok.example.com',
        enabled: true,
        hostname: 'pds.ok.example.com',
        did: 'did:web:pds.ok.example.com',
        allowEmails: ['c@example.com'],
        allowActors: [],
        relays: ['https://bsky.network'],
        clientSignIn: false,
        oauth: false,
        spaces: { enabled: false, allowDids: [] }
      }
    })
    expect(getPdsDomainForHostname('self.example.com')).toBeNull()
    expect(getPdsDomainForHostname('ok.example.com')).toBeNull()
    expect(getPdsDomainForHostname('pds.ok.example.com')?.domain).toBe(
      'ok.example.com'
    )
    expect(logger.warn).toHaveBeenCalledTimes(2)
  })

  it('warns and drops domains sharing a duplicate PDS hostname', async () => {
    process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
      'a.example.com': {
        enabled: true,
        hostname: 'pds.shared.example.com',
        allowEmails: ['a@example.com']
      },
      'b.example.com': {
        enabled: true,
        hostname: 'PDS.SHARED.EXAMPLE.COM',
        allowEmails: ['b@example.com']
      },
      'c.example.com': {
        enabled: true,
        hostname: 'pds.c.example.com',
        allowEmails: ['c@example.com']
      }
    })

    const { logger } = await import('@/lib/utils/logger')
    const { getPdsConfig, getPdsDomainForHostname } =
      await import('./blueskyPds')

    const pds = getPdsConfig()
    expect(Object.keys(pds ?? {})).toEqual(['c.example.com'])
    expect(getPdsDomainForHostname('pds.shared.example.com')).toBeNull()
    expect(getPdsDomainForHostname('pds.c.example.com')?.domain).toBe(
      'c.example.com'
    )
    expect(logger.warn).toHaveBeenCalledTimes(2)
  })

  it('returns null when every domain is dropped', async () => {
    process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
      'a.example.com': {
        enabled: true,
        hostname: 'a.example.com'
      }
    })

    const { getPdsConfig } = await import('./blueskyPds')
    expect(getPdsConfig()).toBeNull()
  })

  it('allows nobody when allowEmails and allowActors are empty', async () => {
    process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
      'example.com': {
        enabled: true,
        hostname: 'pds.example.com',
        allowEmails: [],
        allowActors: []
      }
    })

    const { getPdsDomainForHostname, isPdsAllowed } =
      await import('./blueskyPds')

    expect(getPdsDomainForHostname('pds.example.com')?.enabled).toBe(true)
    expect(
      isPdsAllowed({
        email: 'alice@example.com',
        actorUsernameAtDomain: 'alice@example.com',
        domain: 'example.com'
      })
    ).toBe(false)
    expect(isPdsAllowed({ domain: 'example.com' })).toBe(false)
  })

  it('normalizes and deduplicates per-domain relays and allows an empty list', async () => {
    process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
      'custom.example.com': {
        enabled: true,
        hostname: 'pds.custom.example.com',
        relays: [
          '  https://Relay.Example.COM/ ',
          'https://relay.example.com:443',
          'https://relay2.example.com:8443/'
        ]
      },
      'none.example.com': {
        enabled: true,
        hostname: 'pds.none.example.com',
        relays: []
      }
    })

    const { logger } = await import('@/lib/utils/logger')
    const { getPdsConfig } = await import('./blueskyPds')

    const pds = getPdsConfig()
    expect(pds?.['custom.example.com']?.relays).toEqual([
      'https://relay.example.com',
      'https://relay2.example.com:8443'
    ])
    expect(pds?.['none.example.com']?.relays).toEqual([])
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('defaults clientSignIn to false and parses an explicit true', async () => {
    process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
      'example.com': {
        enabled: true,
        hostname: 'pds.example.com'
      },
      'signin.example.com': {
        enabled: true,
        hostname: 'pds.signin.example.com',
        clientSignIn: true
      }
    })

    const { getPdsConfig } = await import('./blueskyPds')

    const pds = getPdsConfig()
    expect(pds?.['example.com']?.clientSignIn).toBe(false)
    expect(pds?.['signin.example.com']?.clientSignIn).toBe(true)
  })

  describe('spaces', () => {
    it('are off with the PDS of their domain', async () => {
      const did = 'did:plc:abcdefghijklmnopqrstuvwx'
      const { isPdsSpacesAllowedOnDomain } = await import('./blueskyPds')
      for (const enabled of [true, false]) {
        process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
          'example.com': {
            enabled,
            hostname: 'pds.example.com',
            oauth: true,
            spaces: { enabled: true, allowDids: [did] }
          }
        })
        expect(isPdsSpacesAllowedOnDomain('example.com', did)).toBe(enabled)
      }
    })

    const entry = (spaces?: unknown) => ({
      enabled: true,
      hostname: 'pds.example.com',
      clientSignIn: true,
      oauth: true,
      ...(spaces === undefined ? {} : { spaces })
    })

    it('is off for nobody by default', async () => {
      process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
        'example.com': entry(),
        'on.example.com': {
          ...entry({ enabled: true }),
          hostname: 'pds.on.example.com'
        }
      })
      const { logger } = await import('@/lib/utils/logger')
      const { getPdsConfig, isPdsSpacesAllowedDid } =
        await import('./blueskyPds')

      const pds = getPdsConfig()!
      expect(pds['example.com'].spaces).toEqual({
        enabled: false,
        allowDids: []
      })
      // On with no allowDids: nobody.
      expect(pds['on.example.com'].spaces).toEqual({
        enabled: true,
        allowDids: []
      })
      expect(isPdsSpacesAllowedDid(pds['on.example.com'], 'did:plc:abc')).toBe(
        false
      )
      expect(logger.warn).not.toHaveBeenCalled()
    })

    it('allows only the listed DIDs, exactly, while enabled', async () => {
      process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
        'example.com': entry({
          enabled: true,
          allowDids: ['did:plc:abc', 'did:plc:abc', 'did:web:owner.example']
        }),
        'off.example.com': {
          ...entry({ enabled: false, allowDids: ['did:plc:abc'] }),
          hostname: 'pds.off.example.com'
        }
      })
      const { getPdsConfig, isPdsSpacesAllowedDid } =
        await import('./blueskyPds')

      const pds = getPdsConfig()!
      const on = pds['example.com']
      expect(on.spaces.allowDids).toEqual([
        'did:plc:abc',
        'did:web:owner.example'
      ])
      expect(isPdsSpacesAllowedDid(on, 'did:plc:abc')).toBe(true)
      expect(isPdsSpacesAllowedDid(on, 'did:plc:ABC')).toBe(false)
      expect(isPdsSpacesAllowedDid(on, 'did:plc:ab')).toBe(false)
      expect(isPdsSpacesAllowedDid(on, 'did:plc:abcd')).toBe(false)
      expect(isPdsSpacesAllowedDid(pds['off.example.com'], 'did:plc:abc')).toBe(
        false
      )
    })

    it('drops a value that is not a DID with a warning that does not name it', async () => {
      process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
        'example.com': entry({
          enabled: true,
          allowDids: [
            'did:plc:abc',
            'alice@example.com',
            ' did:plc:padded',
            42,
            'did:plc:'
          ]
        })
      })
      const { logger } = await import('@/lib/utils/logger')
      const { getPdsConfig } = await import('./blueskyPds')

      expect(getPdsConfig()!['example.com'].spaces).toEqual({
        enabled: true,
        allowDids: ['did:plc:abc']
      })
      expect(logger.warn).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain(
        'alice@example.com'
      )
    })

    it.each([
      ['a string', 'yes'],
      ['null', null],
      ['an array', [true]],
      ['a non-boolean enabled', { enabled: 'true' }],
      ['a non-array allowDids', { enabled: true, allowDids: 'did:plc:abc' }]
    ])(
      'turns Spaces off and keeps the rest of the entry for %s',
      async (_label, spaces) => {
        process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
          'example.com': entry(spaces)
        })
        const { logger } = await import('@/lib/utils/logger')
        const { getPdsConfig, getPdsDomainForHostname } =
          await import('./blueskyPds')

        const pds = getPdsConfig()
        expect(pds?.['example.com']).toMatchObject({
          enabled: true,
          hostname: 'pds.example.com',
          clientSignIn: true,
          oauth: true,
          spaces: { enabled: false, allowDids: [] }
        })
        expect(getPdsDomainForHostname('pds.example.com')?.domain).toBe(
          'example.com'
        )
        expect(logger.warn).toHaveBeenCalledTimes(1)
      }
    )
  })

  it('warns and disables the whole config when any relay URL is invalid', async () => {
    const invalidRelayConfigs = [
      ['http://bsky.network'],
      ['https://bsky.network/xrpc'],
      ['https://bsky.network//'],
      ['https://bsky.network?foo=1'],
      ['https://bsky.network/#frag'],
      ['https://user:pass@bsky.network'],
      ['https://user@bsky.network'],
      ['https://@bsky.network'],
      ['bsky.network'],
      [''],
      'https://bsky.network'
    ]

    for (const relays of invalidRelayConfigs) {
      vi.resetModules()
      vi.clearAllMocks()
      process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
        'example.com': {
          enabled: true,
          hostname: 'pds.example.com',
          relays
        },
        'other.example.com': {
          enabled: true,
          hostname: 'pds.other.example.com'
        }
      })

      const { logger } = await import('@/lib/utils/logger')
      const { getPdsConfig } = await import('./blueskyPds')

      expect(getPdsConfig()).toBeNull()
      expect(logger.warn).toHaveBeenCalled()
    }
  })

  it('returns null for an unset or blank rotation key without warning', async () => {
    const { logger } = await import('@/lib/utils/logger')
    const { getPdsRotationKeyHex } = await import('./blueskyPds')

    expect(getPdsRotationKeyHex()).toBeNull()

    vi.resetModules()
    vi.clearAllMocks()
    process.env.ACTIVITIES_BLUESKY_PDS_ROTATION_KEY = '   '
    const mod2 = await import('./blueskyPds')
    expect(mod2.getPdsRotationKeyHex()).toBeNull()
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('returns a valid rotation key lowercased without warning', async () => {
    process.env.ACTIVITIES_BLUESKY_PDS_ROTATION_KEY =
      ' 0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF '

    const { logger } = await import('@/lib/utils/logger')
    const { getPdsRotationKeyHex } = await import('./blueskyPds')

    expect(getPdsRotationKeyHex()).toBe(
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
    )
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('warns once and returns null for an invalid rotation key without logging the value', async () => {
    const invalidValues = [
      'secret-rotation-key-value-that-must-not-leak',
      'a'.repeat(63),
      'a'.repeat(65),
      'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz'
    ]

    for (const value of invalidValues) {
      vi.resetModules()
      vi.clearAllMocks()
      process.env.ACTIVITIES_BLUESKY_PDS_ROTATION_KEY = value

      const { logger } = await import('@/lib/utils/logger')
      const { getPdsRotationKeyHex } = await import('./blueskyPds')

      expect(getPdsRotationKeyHex()).toBeNull()
      // A second call with the same value does not warn again.
      expect(getPdsRotationKeyHex()).toBeNull()
      expect(logger.warn).toHaveBeenCalledTimes(1)

      const logged = JSON.stringify(vi.mocked(logger.warn).mock.calls)
      expect(logged).not.toContain(value)
    }
  })

  it('leaves the PDS gateway unconfigured only when ACTIVITIES_PDS_GATEWAY_SECRET is unset', async () => {
    const { logger } = await import('@/lib/utils/logger')
    const { getPdsGatewaySecret, isPdsGatewayConfigured } =
      await import('./blueskyPds')

    delete process.env.ACTIVITIES_PDS_GATEWAY_SECRET
    expect(getPdsGatewaySecret()).toBeNull()
    expect(isPdsGatewayConfigured()).toBe(false)

    expect(logger.warn).not.toHaveBeenCalled()

    // Set but blank counts as configured, so forwarded requests are refused,
    // and it is reported once, naming the variable only.
    process.env.ACTIVITIES_PDS_GATEWAY_SECRET = '   '
    expect(getPdsGatewaySecret()).toBeNull()
    expect(isPdsGatewayConfigured()).toBe(true)
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })

  it('returns a gateway secret of at least 32 characters, trimmed, without warning', async () => {
    const secret = 'g'.repeat(32)
    process.env.ACTIVITIES_PDS_GATEWAY_SECRET = `  ${secret}  `

    const { logger } = await import('@/lib/utils/logger')
    const { getPdsGatewaySecret, isPdsGatewayConfigured } =
      await import('./blueskyPds')

    expect(getPdsGatewaySecret()).toBe(secret)
    expect(isPdsGatewayConfigured()).toBe(true)
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('warns once, naming only the variable, for a gateway secret shorter than 32 characters and keeps the gateway configured', async () => {
    const value = 'short-secret-must-not-leak'
    expect(value.length).toBeLessThan(32)
    process.env.ACTIVITIES_PDS_GATEWAY_SECRET = value

    const { logger } = await import('@/lib/utils/logger')
    const { getPdsGatewaySecret, isPdsGatewayConfigured } =
      await import('./blueskyPds')

    expect(getPdsGatewaySecret()).toBeNull()
    expect(getPdsGatewaySecret()).toBeNull()
    // Set but invalid still counts as configured: forwarded hosts are refused.
    expect(isPdsGatewayConfigured()).toBe(true)
    expect(logger.warn).toHaveBeenCalledTimes(1)
    const logged = JSON.stringify(vi.mocked(logger.warn).mock.calls)
    expect(logged).toContain('ACTIVITIES_PDS_GATEWAY_SECRET')
    expect(logged).not.toContain(value)
  })

  it('defaults the PLC directory URL and normalizes a valid https origin', async () => {
    const { logger } = await import('@/lib/utils/logger')
    const { DEFAULT_PLC_DIRECTORY_URL, getPlcDirectoryUrl } =
      await import('./blueskyPds')

    expect(getPlcDirectoryUrl()).toBe(DEFAULT_PLC_DIRECTORY_URL)
    expect(DEFAULT_PLC_DIRECTORY_URL).toBe('https://plc.directory')

    vi.resetModules()
    vi.clearAllMocks()
    process.env.ACTIVITIES_BLUESKY_PLC_DIRECTORY_URL =
      '  https://PLC.Example.COM:443/  '
    const mod2 = await import('./blueskyPds')
    expect(mod2.getPlcDirectoryUrl()).toBe('https://plc.example.com')
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('warns and falls back to the default for an invalid PLC directory URL', async () => {
    const invalidValues = [
      'http://plc.directory',
      'https://plc.directory/path',
      'https://plc.directory?foo=1',
      'https://plc.directory/#frag',
      'https://user:pass@plc.directory',
      'https://user@plc.directory',
      'plc.directory',
      'not a url'
    ]

    for (const value of invalidValues) {
      vi.resetModules()
      vi.clearAllMocks()
      process.env.ACTIVITIES_BLUESKY_PLC_DIRECTORY_URL = value

      const { logger } = await import('@/lib/utils/logger')
      const { DEFAULT_PLC_DIRECTORY_URL, getPlcDirectoryUrl } =
        await import('./blueskyPds')

      expect(getPlcDirectoryUrl()).toBe(DEFAULT_PLC_DIRECTORY_URL)
      expect(logger.warn).toHaveBeenCalledTimes(1)
    }
  })
  it('defaults the AppView URL and DID to Bluesky’s and accepts overrides', async () => {
    delete process.env.ACTIVITIES_BLUESKY_APPVIEW_URL
    delete process.env.ACTIVITIES_BLUESKY_APPVIEW_DID
    const { logger } = await import('@/lib/utils/logger')
    const config = await import('./blueskyPds')
    expect(config.getBlueskyAppViewUrl()).toBe('https://api.bsky.app')
    expect(config.getBlueskyAppViewDid()).toBe(
      'did:web:api.bsky.app#bsky_appview'
    )

    process.env.ACTIVITIES_BLUESKY_APPVIEW_URL = ' https://AppView.Example/ '
    process.env.ACTIVITIES_BLUESKY_APPVIEW_DID =
      'did:web:appview.example#bsky_appview'
    expect(config.getBlueskyAppViewUrl()).toBe('https://appview.example')
    expect(config.getBlueskyAppViewDid()).toBe(
      'did:web:appview.example#bsky_appview'
    )
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('warns once when the AppView URL is overridden without its DID', async () => {
    delete process.env.ACTIVITIES_BLUESKY_APPVIEW_DID
    process.env.ACTIVITIES_BLUESKY_APPVIEW_URL = 'https://appview.example'
    const { logger } = await import('@/lib/utils/logger')
    const config = await import('./blueskyPds')

    expect(config.getBlueskyAppViewDid()).toBe(
      config.DEFAULT_BLUESKY_APPVIEW_DID
    )
    expect(config.getBlueskyAppViewDid()).toBe(
      config.DEFAULT_BLUESKY_APPVIEW_DID
    )
    expect(logger.warn).toHaveBeenCalledTimes(1)
    expect(vi.mocked(logger.warn).mock.calls[0][0]).toMatchObject({
      message: expect.stringContaining('Set both together')
    })

    process.env.ACTIVITIES_BLUESKY_APPVIEW_DID =
      'did:web:appview.example#bsky_appview'
    expect(config.getBlueskyAppViewDid()).toBe(
      'did:web:appview.example#bsky_appview'
    )
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })

  it('defaults the chat, moderation and video services to Bluesky’s and accepts overrides', async () => {
    for (const name of [
      'ACTIVITIES_BLUESKY_CHAT_URL',
      'ACTIVITIES_BLUESKY_CHAT_DID',
      'ACTIVITIES_BLUESKY_MODERATION_URL',
      'ACTIVITIES_BLUESKY_MODERATION_DID',
      'ACTIVITIES_BLUESKY_VIDEO_DID'
    ]) {
      delete process.env[name]
    }
    const { logger } = await import('@/lib/utils/logger')
    const config = await import('./blueskyPds')
    expect(config.getBlueskyChatUrl()).toBe('https://api.bsky.chat')
    expect(config.getBlueskyChatDid()).toBe('did:web:api.bsky.chat#bsky_chat')
    expect(config.getBlueskyModerationUrl()).toBe('https://mod.bsky.app')
    expect(config.getBlueskyModerationDid()).toBe(
      'did:plc:ar7c4by46qjdydhdevvrndac#atproto_labeler'
    )
    expect(config.getBlueskyVideoDid()).toBe('did:web:video.bsky.app')

    process.env.ACTIVITIES_BLUESKY_CHAT_URL = 'https://Chat.Example/'
    process.env.ACTIVITIES_BLUESKY_CHAT_DID = 'did:web:chat.example#bsky_chat'
    process.env.ACTIVITIES_BLUESKY_MODERATION_URL = 'https://mod.example'
    process.env.ACTIVITIES_BLUESKY_MODERATION_DID =
      'did:plc:moderation#atproto_labeler'
    process.env.ACTIVITIES_BLUESKY_VIDEO_DID = 'did:web:video.example'
    expect(config.getBlueskyChatUrl()).toBe('https://chat.example')
    expect(config.getBlueskyChatDid()).toBe('did:web:chat.example#bsky_chat')
    expect(config.getBlueskyModerationUrl()).toBe('https://mod.example')
    expect(config.getBlueskyModerationDid()).toBe(
      'did:plc:moderation#atproto_labeler'
    )
    expect(config.getBlueskyVideoDid()).toBe('did:web:video.example')
    expect(logger.warn).not.toHaveBeenCalled()

    // Invalid values warn once each and fall back.
    process.env.ACTIVITIES_BLUESKY_CHAT_URL = 'http://chat.example'
    process.env.ACTIVITIES_BLUESKY_MODERATION_URL = 'https://mod.example/path'
    process.env.ACTIVITIES_BLUESKY_VIDEO_DID = 'video.example'
    for (let i = 0; i < 2; i += 1) {
      expect(config.getBlueskyChatUrl()).toBe(config.DEFAULT_BLUESKY_CHAT_URL)
      expect(config.getBlueskyModerationUrl()).toBe(
        config.DEFAULT_BLUESKY_MODERATION_URL
      )
      expect(config.getBlueskyVideoDid()).toBe(config.DEFAULT_BLUESKY_VIDEO_DID)
    }
    expect(logger.warn).toHaveBeenCalledTimes(3)
  })

  it('warns once when the chat or moderation URL is overridden without its DID', async () => {
    const { logger } = await import('@/lib/utils/logger')
    const config = await import('./blueskyPds')
    for (const [url, did, get] of [
      [
        'ACTIVITIES_BLUESKY_CHAT_URL',
        'ACTIVITIES_BLUESKY_CHAT_DID',
        () => config.getBlueskyChatDid()
      ],
      [
        'ACTIVITIES_BLUESKY_MODERATION_URL',
        'ACTIVITIES_BLUESKY_MODERATION_DID',
        () => config.getBlueskyModerationDid()
      ]
    ] as const) {
      vi.mocked(logger.warn).mockClear()
      delete process.env[did]
      process.env[url] = 'https://service.example'
      get()
      get()
      expect(logger.warn).toHaveBeenCalledTimes(1)
      expect(vi.mocked(logger.warn).mock.calls[0][0]).toMatchObject({
        message: expect.stringContaining(`${url} is set but ${did} is not`)
      })
      expect(vi.mocked(logger.warn).mock.calls[0][0]).toMatchObject({
        message: expect.stringContaining('Set both together')
      })
    }
  })

  it('warns once and uses the defaults for an invalid AppView URL or DID', async () => {
    const { logger } = await import('@/lib/utils/logger')
    const config = await import('./blueskyPds')
    for (const value of [
      'http://api.bsky.app',
      'https://api.bsky.app/xrpc',
      'https://user@api.bsky.app',
      'not a url'
    ]) {
      process.env.ACTIVITIES_BLUESKY_APPVIEW_URL = value
      expect(config.getBlueskyAppViewUrl()).toBe(
        config.DEFAULT_BLUESKY_APPVIEW_URL
      )
    }
    for (const value of ['api.bsky.app', 'did:web:', 'did:web:x#a#b']) {
      process.env.ACTIVITIES_BLUESKY_APPVIEW_DID = value
      expect(config.getBlueskyAppViewDid()).toBe(
        config.DEFAULT_BLUESKY_APPVIEW_DID
      )
    }
    expect(logger.warn).toHaveBeenCalledTimes(2)
  })

  describe('getPdsSessionKeys', () => {
    const secret = (byte: number, length = 32) =>
      Buffer.alloc(length, byte).toString('base64')

    beforeEach(() => {
      delete process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS
    })

    it('returns null without warning when unset or blank', async () => {
      const { logger } = await import('@/lib/utils/logger')
      const { getPdsSessionKeys } = await import('./blueskyPds')
      expect(getPdsSessionKeys()).toBeNull()
      process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS = '  '
      expect(getPdsSessionKeys()).toBeNull()
      expect(logger.warn).not.toHaveBeenCalled()
    })

    it('returns the first key as current and keeps the rest for verification', async () => {
      process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS = JSON.stringify([
        { kid: 'k2', secret: secret(2) },
        { kid: 'k1_old-A', secret: secret(1, 48) }
      ])
      const { logger } = await import('@/lib/utils/logger')
      const { getPdsSessionKeys } = await import('./blueskyPds')
      const keys = getPdsSessionKeys()
      expect(keys?.current.kid).toBe('k2')
      expect(keys?.current.key).toEqual(Buffer.alloc(32, 2))
      expect([...(keys?.all.keys() ?? [])]).toEqual(['k2', 'k1_old-A'])
      expect(keys?.all.get('k1_old-A')).toEqual(Buffer.alloc(48, 1))
      expect(logger.warn).not.toHaveBeenCalled()
    })

    it('warns once naming only the variable and returns null for invalid values', async () => {
      const leaked = secret(9, 31)
      const invalidValues = [
        'not json',
        JSON.stringify({ kid: 'k1', secret: secret(1) }),
        JSON.stringify([]),
        JSON.stringify([{ kid: 'k1', secret: leaked }]),
        JSON.stringify([{ kid: 'bad kid', secret: secret(1) }]),
        JSON.stringify([{ kid: 'k'.repeat(33), secret: secret(1) }]),
        JSON.stringify([{ kid: 'k1', secret: 'not base64!' }]),
        JSON.stringify([
          { kid: 'k1', secret: secret(1) },
          { kid: 'k1', secret: secret(2) }
        ])
      ]
      for (const value of invalidValues) {
        vi.resetModules()
        vi.clearAllMocks()
        process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS = value
        const { logger } = await import('@/lib/utils/logger')
        const { getPdsSessionKeys } = await import('./blueskyPds')
        expect(getPdsSessionKeys()).toBeNull()
        expect(getPdsSessionKeys()).toBeNull()
        expect(logger.warn).toHaveBeenCalledTimes(1)
        const logged = JSON.stringify(vi.mocked(logger.warn).mock.calls)
        expect(logged).toContain('ACTIVITIES_BLUESKY_PDS_SESSION_KEYS')
        expect(logged).not.toContain(leaked)
      }
    })
  })
})
