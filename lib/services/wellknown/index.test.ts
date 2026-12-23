import { Database } from '@/lib/database/types'
import { AUTH_BASE_PATH } from '@/lib/services/auth/constants'
import { UsableScopes } from '@/lib/types/database/operations'

import {
  getHostMetaXML,
  getNodeInfo20,
  getNodeInfo21,
  getNodeInfoLinks,
  getOAuthAuthorizationServerMetadata,
  getOpenIDConfiguration,
  getWebFingerResponse
} from './index'

vi.mock('@/lib/config', () => ({
  getConfig: vi.fn().mockReturnValue({ host: 'test.example.com' }),
  getBaseURL: vi.fn().mockReturnValue('https://test.example.com')
}))

describe('wellknown services', () => {
  describe('getOAuthAuthorizationServerMetadata', () => {
    it('returns correct OAuth authorization server metadata', () => {
      const metadata = getOAuthAuthorizationServerMetadata()

      expect(metadata).toMatchObject({
        issuer: 'https://test.example.com',
        authorization_endpoint:
          'https://test.example.com/api/auth/oauth2/authorize',
        token_endpoint: 'https://test.example.com/oauth/token',
        revocation_endpoint: 'https://test.example.com/oauth/revoke',
        userinfo_endpoint: 'https://test.example.com/oauth/userinfo',
        jwks_uri: 'https://test.example.com/api/auth/jwks',
        response_types_supported: ['code'],
        response_modes_supported: ['query'],
        grant_types_supported: ['authorization_code', 'client_credentials'],
        token_endpoint_auth_methods_supported: [
          'client_secret_basic',
          'client_secret_post'
        ],
        code_challenge_methods_supported: ['S256'],
        service_documentation: 'https://github.com/llun/activities.next',
        app_registration_endpoint: 'https://test.example.com/api/v1/apps'
      })
      expect(metadata.scopes_supported).toEqual(UsableScopes)
    })

    it('advertises a provided baseURL host instead of the configured host (multi-domain alias)', () => {
      const metadata = getOAuthAuthorizationServerMetadata(
        'https://alias.example.com'
      )

      expect(metadata.issuer).toBe('https://alias.example.com')
      expect(metadata.authorization_endpoint).toBe(
        'https://alias.example.com/api/auth/oauth2/authorize'
      )
      expect(metadata.token_endpoint).toBe(
        'https://alias.example.com/oauth/token'
      )
      expect(metadata.revocation_endpoint).toBe(
        'https://alias.example.com/oauth/revoke'
      )
      expect(metadata.userinfo_endpoint).toBe(
        'https://alias.example.com/oauth/userinfo'
      )
      expect(metadata.jwks_uri).toBe('https://alias.example.com/api/auth/jwks')
      expect(metadata.app_registration_endpoint).toBe(
        'https://alias.example.com/api/v1/apps'
      )
    })
  })

  describe('getOpenIDConfiguration', () => {
    it('returns correct OpenID Connect discovery metadata', () => {
      const config = getOpenIDConfiguration()

      expect(config).toMatchObject({
        // Better Auth signs id_tokens with iss = baseURL + basePath
        // (`/api/auth`), so discovery must advertise that same issuer.
        issuer: 'https://test.example.com/api/auth',
        authorization_endpoint:
          'https://test.example.com/api/auth/oauth2/authorize',
        token_endpoint: 'https://test.example.com/oauth/token',
        userinfo_endpoint: 'https://test.example.com/oauth/userinfo',
        jwks_uri: 'https://test.example.com/api/auth/jwks',
        revocation_endpoint: 'https://test.example.com/oauth/revoke',
        end_session_endpoint:
          'https://test.example.com/api/auth/oauth2/end-session',
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        token_endpoint_auth_methods_supported: [
          'client_secret_basic',
          'client_secret_post'
        ],
        code_challenge_methods_supported: ['S256']
      })
      expect(config.scopes_supported).toEqual(UsableScopes)
    })

    it('advertises the basePath issuer that Better Auth stamps on id_tokens', () => {
      const config = getOpenIDConfiguration()

      // The id_token `iss` is baseURL + basePath; discovery must match it
      // exactly or a strict OIDC relying party rejects the token.
      expect(config.issuer).toBe('https://test.example.com/api/auth')
    })

    it('advertises the RP-initiated logout end_session_endpoint under the issuer', () => {
      // django-lasuite/mozilla-django-oidc reads `end_session_endpoint` from
      // discovery to perform single logout against this instance.
      const config = getOpenIDConfiguration()

      expect(config.end_session_endpoint).toBe(
        'https://test.example.com/api/auth/oauth2/end-session'
      )
    })

    it('builds the issuer and logout endpoint from the shared AUTH_BASE_PATH constant', () => {
      // `auth.ts` passes `AUTH_BASE_PATH` to better-auth as `basePath`, and the
      // discovery doc builds its `issuer`/endpoints from the same constant, so
      // the advertised issuer tracks the basePath the id_token `iss` is signed
      // under (the value the end-session check enforces). This asserts the
      // discovery side of that coupling — that the issuer and end_session_endpoint
      // are derived from AUTH_BASE_PATH, not a divergent hardcoded literal. (It
      // can't observe `auth.ts`'s `basePath` wiring directly; that side is held
      // by both consuming this one exported constant.)
      const config = getOpenIDConfiguration()

      expect(config.issuer).toBe(`https://test.example.com${AUTH_BASE_PATH}`)
      expect(config.end_session_endpoint).toBe(
        `${config.issuer}/oauth2/end-session`
      )
    })

    it('keeps a distinct issuer from the RFC 8414 OAuth metadata (bare origin)', () => {
      // OAuth2 access tokens carry no `iss`, so the authorization-server
      // metadata intentionally keeps the bare origin for Mastodon compatibility.
      // Only the OIDC discovery issuer gains the `/api/auth` basePath.
      const oidc = getOpenIDConfiguration()
      const oauth = getOAuthAuthorizationServerMetadata()

      expect(oauth.issuer).toBe('https://test.example.com')
      expect(oidc.issuer).not.toBe(oauth.issuer)
      expect(oidc.issuer).toBe(`${oauth.issuer}/api/auth`)
    })

    // better-auth mints a refresh token only for the `offline_access` scope,
    // which this server does not offer, so neither discovery document may
    // advertise a grant no client can ever be issued.
    it('advertises only grants the server can fulfil, in both documents', () => {
      const oidc = getOpenIDConfiguration()
      const oauth = getOAuthAuthorizationServerMetadata()

      expect(oidc.grant_types_supported).toEqual([
        'authorization_code',
        'client_credentials'
      ])
      expect(oauth.grant_types_supported).toEqual(oidc.grant_types_supported)
      expect(oidc.grant_types_supported).not.toContain('refresh_token')
      expect(oidc.scopes_supported).not.toContain('offline_access')
      expect(oauth.scopes_supported).not.toContain('offline_access')
    })

    it('includes a literal claims_supported list', () => {
      const config = getOpenIDConfiguration()

      expect(config.claims_supported).toEqual([
        'sub',
        'name',
        'preferred_username',
        'picture',
        'profile',
        'email',
        'email_verified'
      ])
    })

    it('advertises a provided baseURL host (issuer + endpoints) for a served alias domain', () => {
      const config = getOpenIDConfiguration('https://alias.example.com')

      // The issuer must track the per-request host so the id_token `iss`
      // better-auth signs for that host matches what the RP discovered.
      expect(config.issuer).toBe('https://alias.example.com/api/auth')
      expect(config.authorization_endpoint).toBe(
        'https://alias.example.com/api/auth/oauth2/authorize'
      )
      expect(config.token_endpoint).toBe(
        'https://alias.example.com/oauth/token'
      )
      expect(config.userinfo_endpoint).toBe(
        'https://alias.example.com/oauth/userinfo'
      )
      expect(config.jwks_uri).toBe('https://alias.example.com/api/auth/jwks')
      expect(config.end_session_endpoint).toBe(
        'https://alias.example.com/api/auth/oauth2/end-session'
      )
    })
  })

  describe('getHostMetaXML', () => {
    it('returns valid XRD XML', () => {
      const xml = getHostMetaXML()

      expect(xml).toContain(
        '<XRD xmlns="http://docs.oasis-open.org/ns/xri/xrd-1.0">'
      )
      expect(xml).toContain('rel="lrdd"')
    })

    it('points WebFinger at the base URL it is given', () => {
      expect(getHostMetaXML('https://alias.example.com')).toContain(
        'template="https://alias.example.com/.well-known/webfinger?resource={uri}"'
      )
    })

    // The URL parser keeps `"` and `&` in a hostname and a wildcard trusted
    // host matches one, so the request host must not reach the XML raw.
    it('escapes the base URL inside the attribute', () => {
      const xml = getHostMetaXML('https://a"b&c.example.com')

      expect(xml).toContain(
        'template="https://a&quot;b&amp;c.example.com/.well-known/webfinger?resource={uri}"'
      )
    })
  })

  describe('getNodeInfoLinks', () => {
    it('lists the nodeinfo 2.0 schema link first, then 2.1', () => {
      const nodeInfoLinks = getNodeInfoLinks()

      expect(nodeInfoLinks.links).toHaveLength(2)
      expect(nodeInfoLinks.links[0]).toMatchObject({
        rel: 'http://nodeinfo.diaspora.software/ns/schema/2.0',
        href: 'https://test.example.com/nodeinfo/2.0'
      })
      expect(nodeInfoLinks.links[1]).toMatchObject({
        rel: 'http://nodeinfo.diaspora.software/ns/schema/2.1',
        href: 'https://test.example.com/nodeinfo/2.1'
      })
    })

    it('builds the links on the base URL it is given', () => {
      expect(
        getNodeInfoLinks('https://alias.example.com').links.map(
          (link) => link.href
        )
      ).toEqual([
        'https://alias.example.com/nodeinfo/2.0',
        'https://alias.example.com/nodeinfo/2.1'
      ])
    })
  })

  describe('getNodeInfo21', () => {
    const stats = {
      totalUsers: 5,
      activeMonth: 3,
      activeHalfyear: 4,
      localPosts: 42
    }

    it('returns a NodeInfo 2.1 document with the 2.0 payload and repository links', () => {
      const nodeInfo = getNodeInfo21(stats)

      expect(nodeInfo.software.name).toMatch(/^[a-z0-9-]+$/)
      expect(nodeInfo).toMatchObject({
        version: '2.1',
        software: {
          repository: 'https://github.com/llun/activities.next',
          homepage: 'https://github.com/llun/activities.next'
        },
        protocols: ['activitypub'],
        services: { inbound: [], outbound: [] },
        openRegistrations: false,
        usage: {
          users: { total: 5, activeMonth: 3, activeHalfyear: 4 },
          localPosts: 42,
          localComments: 0
        },
        metadata: {
          nodeName: 'test.example.com',
          nodeDescription: ''
        }
      })
    })
  })

  describe('getNodeInfo20', () => {
    const stats = {
      totalUsers: 5,
      activeMonth: 3,
      activeHalfyear: 4,
      localPosts: 42
    }

    it('returns a spec-compliant NodeInfo 2.0 document', () => {
      const nodeInfo = getNodeInfo20(stats)

      // software.name must be schema-safe (^[a-z0-9-]+$).
      expect(nodeInfo.software.name).toMatch(/^[a-z0-9-]+$/)
      expect(nodeInfo.software).toHaveProperty('version')
      // nodeName falls back to the host when serviceName is unset.
      expect(nodeInfo.metadata).toEqual({
        nodeName: 'test.example.com',
        nodeDescription: ''
      })
      expect(nodeInfo).toMatchObject({
        version: '2.0',
        protocols: ['activitypub'],
        services: { inbound: [], outbound: [] },
        openRegistrations: false,
        usage: {
          users: { total: 5, activeMonth: 3, activeHalfyear: 4 },
          localPosts: 42,
          localComments: 0
        }
      })
    })
  })
})

describe('getWebFingerResponse', () => {
  // Mock database for webfinger tests
  const mockDatabase = {
    getPaidDomainNames: async () => [],
    getActorFromUsername: vi.fn(),
    getActorFromId: vi.fn()
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('returns null when resource format is invalid', async () => {
    const result = await getWebFingerResponse({
      database: mockDatabase as unknown as Database,
      resource: 'invalidformat'
    })

    expect(result).toBeNull()
  })

  it('returns null when account resource contains multiple at signs', async () => {
    const result = await getWebFingerResponse({
      database: mockDatabase as unknown as Database,
      resource: 'acct:user@example.com@elsewhere.test'
    })

    expect(result).toBeNull()
    expect(mockDatabase.getActorFromUsername).not.toHaveBeenCalled()
  })

  it('returns null when actor not found', async () => {
    mockDatabase.getActorFromUsername.mockResolvedValue(null)

    const result = await getWebFingerResponse({
      database: mockDatabase as unknown as Database,
      resource: 'acct:user@example.com'
    })

    expect(result).toBeNull()
  })

  it('returns null for non-local actors (no privateKey)', async () => {
    mockDatabase.getActorFromUsername.mockResolvedValue({
      id: 'https://example.com/users/test',
      username: 'test',
      domain: 'example.com',
      privateKey: null
    })

    const result = await getWebFingerResponse({
      database: mockDatabase as unknown as Database,
      resource: 'acct:test@example.com'
    })

    expect(result).toBeNull()
  })

  it('returns valid webfinger response for local actor', async () => {
    mockDatabase.getActorFromUsername.mockResolvedValue({
      id: 'https://example.com/users/test',
      username: 'test',
      domain: 'example.com',
      privateKey: 'some-private-key'
    })

    const result = await getWebFingerResponse({
      database: mockDatabase as unknown as Database,
      resource: 'acct:test@example.com'
    })

    expect(result).toMatchObject({
      subject: 'acct:test@example.com',
      aliases: ['https://example.com/@test', 'https://example.com/users/test'],
      links: expect.arrayContaining([
        expect.objectContaining({
          rel: 'http://webfinger.net/rel/profile-page',
          type: 'text/html',
          href: 'https://example.com/@test'
        }),
        expect.objectContaining({
          rel: 'self',
          type: 'application/activity+json',
          href: 'https://example.com/users/test'
        }),
        expect.objectContaining({
          rel: 'http://ostatus.org/schema/1.0/subscribe',
          template: 'https://test.example.com/authorize_interaction?uri={uri}'
        })
      ])
    })
  })

  // Folding happens one layer down, in `getActorFromUsername`. What WebFinger
  // itself owns is the answer: `subject` and the profile-page alias are built
  // from the actor's STORED username, so a client that echoes the subject back
  // gets the canonical handle rather than whatever casing it happened to ask
  // with. Passing the resource's casing straight through here would let two
  // spellings of one account circulate as two handles.
  it('answers with the stored casing, not the requested casing', async () => {
    mockDatabase.getActorFromUsername.mockResolvedValue({
      id: 'https://example.com/users/MixedCase',
      username: 'MixedCase',
      domain: 'example.com',
      privateKey: 'some-private-key'
    })

    const result = await getWebFingerResponse({
      database: mockDatabase as unknown as Database,
      resource: 'acct:MIXEDCASE@example.com'
    })

    expect(mockDatabase.getActorFromUsername).toHaveBeenCalledWith({
      username: 'MIXEDCASE',
      domain: 'example.com'
    })
    expect(result).toMatchObject({
      subject: 'acct:MixedCase@example.com',
      aliases: [
        'https://example.com/@MixedCase',
        'https://example.com/users/MixedCase'
      ]
    })
  })

  it('advertises the remote follow template from the instance base url', async () => {
    mockDatabase.getActorFromUsername.mockResolvedValue({
      id: 'https://example.com/users/test',
      username: 'test',
      domain: 'example.com',
      privateKey: 'private-key'
    })

    const result = await getWebFingerResponse({
      database: mockDatabase as unknown as Database,
      resource: 'acct:test@example.com'
    })

    const subscribeLink = result?.links.find(
      (link) => link.rel === 'http://ostatus.org/schema/1.0/subscribe'
    )
    // The placeholder must stay literal: consumers substitute it with a plain
    // string replace, so a percent-encoded `%7Buri%7D` would never match.
    expect(subscribeLink?.template).toEqual(
      'https://test.example.com/authorize_interaction?uri={uri}'
    )
    expect(subscribeLink?.template).toContain('{uri}')
  })

  it('advertises the FEP-3b86 Object intent, with a literal {object}', async () => {
    mockDatabase.getActorFromUsername.mockResolvedValue({
      id: 'https://example.com/users/test',
      username: 'test',
      domain: 'example.com',
      privateKey: 'private-key'
    })

    const result = await getWebFingerResponse({
      database: mockDatabase as unknown as Database,
      resource: 'acct:test@example.com'
    })

    expect(
      result?.links.find(
        (link) => link.rel === 'https://w3id.org/fep/3b86/Object'
      )?.template
    ).toEqual('https://test.example.com/authorize_interaction?uri={object}')
    // No compose page takes given text, so no Create intent is offered.
    expect(
      result?.links.some(
        (link) => link.rel === 'https://w3id.org/fep/3b86/Create'
      )
    ).toBe(false)
  })

  it('advertises the remote follow template for the service instance actor', async () => {
    mockDatabase.getActorFromUsername.mockResolvedValue({
      id: 'https://example.com/users/instance',
      username: 'instance',
      domain: 'example.com',
      privateKey: 'private-key',
      type: 'Service'
    })

    const result = await getWebFingerResponse({
      database: mockDatabase as unknown as Database,
      resource: 'acct:instance@example.com'
    })

    expect(result?.links).toContainEqual(
      expect.objectContaining({
        rel: 'http://ostatus.org/schema/1.0/subscribe',
        template: 'https://test.example.com/authorize_interaction?uri={uri}'
      })
    )
  })

  it('handles acct: prefix correctly', async () => {
    mockDatabase.getActorFromUsername.mockResolvedValue({
      id: 'https://example.com/users/user',
      username: 'user',
      domain: 'example.com',
      privateKey: 'key'
    })

    await getWebFingerResponse({
      database: mockDatabase as unknown as Database,
      resource: 'acct:user@example.com'
    })

    expect(mockDatabase.getActorFromUsername).toHaveBeenCalledWith({
      username: 'user',
      domain: 'example.com'
    })
  })

  it('uses the requested domain casing before falling back to normalized domain casing', async () => {
    mockDatabase.getActorFromUsername
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'https://example.com/users/user',
        username: 'user',
        domain: 'example.com',
        privateKey: 'key'
      })

    await getWebFingerResponse({
      database: mockDatabase as unknown as Database,
      resource: 'ACCT:user@EXAMPLE.COM'
    })

    expect(mockDatabase.getActorFromUsername).toHaveBeenNthCalledWith(1, {
      username: 'user',
      domain: 'EXAMPLE.COM'
    })
    expect(mockDatabase.getActorFromUsername).toHaveBeenNthCalledWith(2, {
      username: 'user',
      domain: 'example.com'
    })
  })

  it('preserves stored domain casing when the exact lookup matches', async () => {
    mockDatabase.getActorFromUsername.mockResolvedValue({
      id: 'https://Example.COM/users/user',
      username: 'user',
      domain: 'Example.COM',
      privateKey: 'key'
    })

    const result = await getWebFingerResponse({
      database: mockDatabase as unknown as Database,
      resource: 'ACCT:user@Example.COM'
    })

    expect(mockDatabase.getActorFromUsername).toHaveBeenCalledTimes(1)
    expect(mockDatabase.getActorFromUsername).toHaveBeenCalledWith({
      username: 'user',
      domain: 'Example.COM'
    })
    expect(result?.subject).toBe('acct:user@Example.COM')
    expect(result?.aliases).toEqual([
      'https://Example.COM/@user',
      'https://Example.COM/users/user'
    ])
  })

  it('handles resource without acct: prefix', async () => {
    mockDatabase.getActorFromUsername.mockResolvedValue({
      id: 'https://example.com/users/user',
      username: 'user',
      domain: 'example.com',
      privateKey: 'key'
    })

    await getWebFingerResponse({
      database: mockDatabase as unknown as Database,
      resource: 'user@example.com'
    })

    expect(mockDatabase.getActorFromUsername).toHaveBeenCalledWith({
      username: 'user',
      domain: 'example.com'
    })
  })

  it('returns aliases and self links from the canonical actor id', async () => {
    mockDatabase.getActorFromUsername.mockResolvedValue({
      id: 'https://fitness.example/users/runner',
      username: 'runner',
      domain: 'fitness.example',
      privateKey: 'key'
    })

    const result = await getWebFingerResponse({
      database: mockDatabase as unknown as Database,
      resource: 'acct:runner@fitness.example'
    })

    expect(result).toMatchObject({
      subject: 'acct:runner@fitness.example',
      aliases: [
        'https://fitness.example/@runner',
        'https://fitness.example/users/runner'
      ],
      links: expect.arrayContaining([
        expect.objectContaining({
          rel: 'self',
          type: 'application/activity+json',
          href: 'https://fitness.example/users/runner'
        }),
        expect.objectContaining({
          rel: 'self',
          type: 'application/ld+json; profile="https://www.w3.org/ns/activitystreams"',
          href: 'https://fitness.example/users/runner'
        })
      ])
    })
  })

  it('resolves actor from ActivityPub actor URL resource', async () => {
    mockDatabase.getActorFromUsername.mockResolvedValue({
      id: 'https://llun.dev/users/null',
      username: 'null',
      domain: 'llun.dev',
      privateKey: 'key'
    })

    const result = await getWebFingerResponse({
      database: mockDatabase as unknown as Database,
      resource: 'https://llun.dev/users/null'
    })

    expect(mockDatabase.getActorFromUsername).toHaveBeenCalledWith({
      username: 'null',
      domain: 'llun.dev'
    })
    expect(result).toMatchObject({
      subject: 'acct:null@llun.dev',
      aliases: ['https://llun.dev/@null', 'https://llun.dev/users/null']
    })
  })

  it('resolves actor from profile URL resource', async () => {
    mockDatabase.getActorFromUsername.mockResolvedValue({
      id: 'https://llun.dev/users/null',
      username: 'null',
      domain: 'llun.dev',
      privateKey: 'key'
    })

    const result = await getWebFingerResponse({
      database: mockDatabase as unknown as Database,
      resource: 'https://llun.dev/@null'
    })

    expect(mockDatabase.getActorFromUsername).toHaveBeenCalledWith({
      username: 'null',
      domain: 'llun.dev'
    })
    expect(result).toMatchObject({
      subject: 'acct:null@llun.dev',
      aliases: ['https://llun.dev/@null', 'https://llun.dev/users/null']
    })
  })

  it('uses fallbackDomain for bare acct or username resource', async () => {
    mockDatabase.getActorFromUsername.mockResolvedValue({
      id: 'https://llun.dev/users/null',
      username: 'null',
      domain: 'llun.dev',
      privateKey: 'key'
    })

    const result = await getWebFingerResponse({
      database: mockDatabase as unknown as Database,
      resource: 'acct:null',
      fallbackDomain: 'llun.dev'
    })

    expect(mockDatabase.getActorFromUsername).toHaveBeenCalledWith({
      username: 'null',
      domain: 'llun.dev'
    })
    expect(result).toMatchObject({
      subject: 'acct:null@llun.dev'
    })
  })

  it('falls back to getActorFromId for custom actor URL even when fallbackDomain is set', async () => {
    mockDatabase.getActorFromId.mockResolvedValue({
      id: 'https://example.com/custom/path/actor',
      username: 'custom',
      domain: 'example.com',
      privateKey: 'key'
    })

    const result = await getWebFingerResponse({
      database: mockDatabase as unknown as Database,
      resource: 'https://example.com/custom/path/actor',
      fallbackDomain: 'example.com'
    })

    expect(mockDatabase.getActorFromUsername).not.toHaveBeenCalled()
    expect(mockDatabase.getActorFromId).toHaveBeenCalledWith({
      id: 'https://example.com/custom/path/actor'
    })
    expect(result).toMatchObject({
      subject: 'acct:custom@example.com'
    })
  })
})
