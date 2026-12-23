import type { Database } from '@/lib/database/types'
import { PdsAccountDeactivatedError } from '@/lib/services/pds/errors'
import { getHostedSessionPrincipal } from '@/lib/services/pds/principal'
import { consumeHostedBlueskyRateLimit } from '@/lib/services/pds/rateLimit'
import { requireHostingStillAllowed } from '@/lib/services/pds/sessionXrpc'
import type { Actor } from '@/lib/types/domain/actor'

import { resolvePdsOAuthClient } from './clientMetadata'
import { getPdsOAuthConsentRequest, submitPdsOAuthConsent } from './consent'
import { getPdsOAuthIssuer, isPdsOAuthEnabled } from './gate'
import { resolvePdsSpaceAuthorityHandles } from './spaceAuthorities'

vi.mock('./clientMetadata', () => ({ resolvePdsOAuthClient: vi.fn() }))
vi.mock('./gate', () => ({
  isPdsOAuthEnabled: vi.fn(),
  getPdsOAuthIssuer: vi.fn()
}))
vi.mock('../principal', () => ({ getHostedSessionPrincipal: vi.fn() }))
vi.mock('../sessionXrpc', () => ({ requireHostingStillAllowed: vi.fn() }))
vi.mock('./spaceAuthorities', () => ({
  resolvePdsSpaceAuthorityHandles: vi.fn()
}))
vi.mock('../rateLimit', () => ({ consumeHostedBlueskyRateLimit: vi.fn() }))

const DOMAIN = 'social.example'
const ISSUER = 'https://pds.social.example'
const CLIENT_ID = 'https://app.example/client-metadata.json'
const REDIRECT_URI = 'https://app.example/callback'
const REQUEST_URI = 'urn:ietf:params:oauth:request_uri:req-1'

const actor = {
  id: 'actor-a',
  username: 'alice',
  name: 'Alice',
  account: { id: 'account-a' }
} as unknown as Actor

const request = (overrides: Record<string, unknown> = {}) => ({
  id: 'req-1',
  domain: DOMAIN,
  clientId: CLIENT_ID,
  clientAuth: { method: 'none' },
  parameters: {
    redirect_uri: REDIRECT_URI,
    scope: 'atproto transition:generic',
    state: 'state-1'
  },
  dpopJkt: 'jkt',
  did: null,
  codeHash: null,
  codeExpiresAt: null,
  expiresAt: Date.now() + 60_000,
  createdAt: Date.now(),
  ...overrides
})

const repo = (overrides: Record<string, unknown> = {}) => ({
  did: 'did:plc:alice',
  actorId: 'actor-a',
  domain: DOMAIN,
  handle: 'alice.pds.social.example',
  status: 'active',
  ...overrides
})

const createDatabase = (overrides: Partial<Record<string, unknown>> = {}) => {
  const database = {
    getPdsOAuthRequest: vi.fn().mockResolvedValue(request()),
    getActorsForAccount: vi.fn().mockResolvedValue([actor]),
    getPdsRepo: vi.fn().mockResolvedValue(repo()),
    getPdsOAuthAuthorizedClient: vi.fn().mockResolvedValue(null),
    authorizePdsOAuthRequest: vi.fn().mockResolvedValue(true),
    deletePdsOAuthRequest: vi.fn().mockResolvedValue(true),
    upsertPdsOAuthAuthorizedClient: vi.fn().mockResolvedValue(undefined),
    ...overrides
  }
  return database as unknown as Database & typeof database
}

describe('atproto OAuth consent', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(isPdsOAuthEnabled).mockResolvedValue(true)
    vi.mocked(getPdsOAuthIssuer).mockReturnValue(ISSUER)
    vi.mocked(requireHostingStillAllowed).mockResolvedValue(undefined)
    vi.mocked(getHostedSessionPrincipal).mockResolvedValue({
      repo: repo(),
      status: 'active'
    } as never)
    vi.mocked(consumeHostedBlueskyRateLimit).mockResolvedValue(undefined)
    vi.mocked(resolvePdsSpaceAuthorityHandles).mockResolvedValue({})
    vi.mocked(resolvePdsOAuthClient).mockResolvedValue({
      clientId: CLIENT_ID,
      metadata: {
        client_id: CLIENT_ID,
        client_name: 'Example App',
        logo_uri: 'https://app.example/logo.png',
        client_uri: 'https://app.example'
      }
    } as never)
  })

  describe('getPdsOAuthConsentRequest', () => {
    it('answers the client, scopes and the account’s hosted accounts', async () => {
      const database = createDatabase()
      const view = await getPdsOAuthConsentRequest({
        database,
        actor,
        requestUri: REQUEST_URI,
        servedDomain: DOMAIN
      })
      expect(view).toEqual({
        client: {
          name: 'Example App',
          clientId: CLIENT_ID,
          host: 'app.example',
          logoUri: 'https://app.example/logo.png',
          clientUri: 'https://app.example'
        },
        scopes: ['atproto', 'transition:generic'],
        grantedScopes: ['atproto', 'transition:generic'],
        spaceTitles: {},
        spaceAuthorities: {},
        accounts: [
          {
            did: 'did:plc:alice',
            handle: 'alice.pds.social.example',
            name: 'Alice'
          }
        ],
        autoApprove: false
      })
    })

    // PAR expanded the set into granted_scope; the screen never reads it again.
    const includeRequest = request({
      parameters: {
        redirect_uri: REDIRECT_URI,
        scope: 'atproto include:app.example.authBasic',
        granted_scope: 'atproto repo:app.example.post?action=create',
        state: 'state-1'
      }
    })

    it('describes a permission set by what PAR granted for it', async () => {
      const database = createDatabase({
        getPdsOAuthRequest: vi.fn().mockResolvedValue(includeRequest)
      })
      const view = await getPdsOAuthConsentRequest({
        database,
        actor,
        requestUri: REQUEST_URI,
        servedDomain: DOMAIN
      })
      expect(view.scopes).toEqual(['atproto', 'include:app.example.authBasic'])
      expect(view.grantedScopes).toEqual([
        'atproto',
        'repo:app.example.post?action=create'
      ])
    })

    it('asks again when a permission set grants more than was approved', async () => {
      const approved = (scope: string) =>
        getPdsOAuthConsentRequest({
          database: createDatabase({
            getPdsOAuthRequest: vi.fn().mockResolvedValue(includeRequest),
            getPdsOAuthAuthorizedClient: vi.fn().mockResolvedValue({ scope })
          }),
          actor,
          requestUri: REQUEST_URI,
          servedDomain: DOMAIN
        })
      // The set's name alone never stands for what it grants today.
      await expect(
        approved('atproto include:app.example.authBasic')
      ).resolves.toMatchObject({ autoApprove: false })
      await expect(
        approved('atproto repo:app.example.post?action=create')
      ).resolves.toMatchObject({ autoApprove: true })
    })

    it('records the permissions granted, not the set, as the approval', async () => {
      const database = createDatabase({
        getPdsOAuthRequest: vi.fn().mockResolvedValue(includeRequest)
      })
      await submitPdsOAuthConsent({
        database,
        actor,
        requestUri: REQUEST_URI,
        servedDomain: DOMAIN,
        did: 'did:plc:alice',
        decision: 'allow'
      })
      expect(database.upsertPdsOAuthAuthorizedClient).toHaveBeenCalledWith({
        did: 'did:plc:alice',
        clientId: CLIENT_ID,
        scope: 'atproto repo:app.example.post?action=create'
      })
    })

    it('auto-approves only when the client already holds every scope', async () => {
      const database = createDatabase({
        getPdsOAuthAuthorizedClient: vi
          .fn()
          .mockResolvedValue({ scope: 'atproto transition:generic' })
      })
      const view = await getPdsOAuthConsentRequest({
        database,
        actor,
        requestUri: REQUEST_URI,
        servedDomain: DOMAIN
      })
      expect(view.autoApprove).toBe(true)

      const narrower = createDatabase({
        getPdsOAuthAuthorizedClient: vi
          .fn()
          .mockResolvedValue({ scope: 'atproto' })
      })
      const next = await getPdsOAuthConsentRequest({
        database: narrower,
        actor,
        requestUri: REQUEST_URI,
        servedDomain: DOMAIN
      })
      expect(next.autoApprove).toBe(false)
    })

    it('leaves out an inactive hosted repo', async () => {
      vi.mocked(getHostedSessionPrincipal).mockResolvedValue({
        repo: repo(),
        status: 'deactivated'
      } as never)
      const database = createDatabase()
      const view = await getPdsOAuthConsentRequest({
        database,
        actor,
        requestUri: REQUEST_URI,
        servedDomain: DOMAIN
      })
      expect(view.accounts).toEqual([])
    })

    it('leaves out a repo the hosting policy no longer allows', async () => {
      vi.mocked(requireHostingStillAllowed).mockRejectedValue(
        new PdsAccountDeactivatedError('did:plc:alice')
      )
      const database = createDatabase()
      const view = await getPdsOAuthConsentRequest({
        database,
        actor,
        requestUri: REQUEST_URI,
        servedDomain: DOMAIN
      })
      expect(view.accounts).toEqual([])
    })

    it('never auto-approves a loopback client', async () => {
      const clientId =
        'http://localhost?redirect_uri=http://127.0.0.1/callback&scope=atproto'
      vi.mocked(resolvePdsOAuthClient).mockResolvedValue({
        clientId,
        metadata: {
          client_id: clientId,
          application_type: 'native',
          token_endpoint_auth_method: 'none'
        }
      } as never)
      const database = createDatabase({
        getPdsOAuthRequest: vi.fn().mockResolvedValue(request({ clientId })),
        getPdsOAuthAuthorizedClient: vi
          .fn()
          .mockResolvedValue({ scope: 'atproto transition:generic' })
      })
      const view = await getPdsOAuthConsentRequest({
        database,
        actor,
        requestUri: REQUEST_URI,
        servedDomain: DOMAIN
      })
      expect(view.autoApprove).toBe(false)
    })

    it('answers a database failure while listing accounts with the error, not an empty list', async () => {
      vi.mocked(getHostedSessionPrincipal).mockRejectedValue(
        new Error('database unavailable')
      )
      const database = createDatabase()
      await expect(
        getPdsOAuthConsentRequest({
          database,
          actor,
          requestUri: REQUEST_URI,
          servedDomain: DOMAIN
        })
      ).rejects.toThrow('database unavailable')
    })

    it('never auto-approves a public native client that is not loopback', async () => {
      const clientId = 'https://app.example/native-client.json'
      vi.mocked(resolvePdsOAuthClient).mockResolvedValue({
        clientId,
        metadata: {
          client_id: clientId,
          application_type: 'native',
          token_endpoint_auth_method: 'none'
        }
      } as never)
      const database = createDatabase({
        getPdsOAuthRequest: vi.fn().mockResolvedValue(request({ clientId })),
        getPdsOAuthAuthorizedClient: vi
          .fn()
          .mockResolvedValue({ scope: 'atproto transition:generic' })
      })
      const view = await getPdsOAuthConsentRequest({
        database,
        actor,
        requestUri: REQUEST_URI,
        servedDomain: DOMAIN
      })
      expect(view.autoApprove).toBe(false)
    })

    it.each([
      'consent',
      'login',
      'select_account',
      'none consent',
      'login  none'
    ])(
      'never auto-approves when the request asks for prompt=%s',
      async (prompt) => {
        const database = createDatabase({
          getPdsOAuthRequest: vi.fn().mockResolvedValue(
            request({
              parameters: {
                redirect_uri: REDIRECT_URI,
                scope: 'atproto transition:generic',
                state: 'state-1',
                prompt
              }
            })
          ),
          getPdsOAuthAuthorizedClient: vi
            .fn()
            .mockResolvedValue({ scope: 'atproto transition:generic' })
        })
        const view = await getPdsOAuthConsentRequest({
          database,
          actor,
          requestUri: REQUEST_URI,
          servedDomain: DOMAIN
        })
        expect(view.autoApprove).toBe(false)
      }
    )

    it('refuses a request opened on another served domain', async () => {
      const database = createDatabase()
      await expect(
        getPdsOAuthConsentRequest({
          database,
          actor,
          requestUri: REQUEST_URI,
          servedDomain: 'other.example'
        })
      ).rejects.toMatchObject({ statusCode: 404 })
      await expect(
        submitPdsOAuthConsent({
          database,
          actor,
          requestUri: REQUEST_URI,
          servedDomain: 'other.example',
          did: 'did:plc:alice',
          decision: 'allow'
        })
      ).rejects.toMatchObject({ statusCode: 404 })
      expect(database.authorizePdsOAuthRequest).not.toHaveBeenCalled()
      expect(database.upsertPdsOAuthAuthorizedClient).not.toHaveBeenCalled()
    })

    it('matches the served domain whatever its case', async () => {
      const view = await getPdsOAuthConsentRequest({
        database: createDatabase(),
        actor,
        requestUri: REQUEST_URI,
        servedDomain: 'Social.Example'
      })
      expect(view.accounts).toHaveLength(1)
    })

    it('shows a hidden-character or blank client_name safely', async () => {
      vi.mocked(resolvePdsOAuthClient).mockResolvedValue({
        clientId: CLIENT_ID,
        metadata: { client_id: CLIENT_ID, client_name: '\u202e\u200b ' }
      } as never)
      const view = await getPdsOAuthConsentRequest({
        database: createDatabase(),
        actor,
        requestUri: REQUEST_URI,
        servedDomain: DOMAIN
      })
      expect(view.client.name).toBe('app.example')
    })

    it('restricts the accounts to a matching login_hint', async () => {
      const database = createDatabase({
        getPdsOAuthRequest: vi.fn().mockResolvedValue(
          request({
            parameters: {
              redirect_uri: REDIRECT_URI,
              scope: 'atproto',
              state: 'state-1',
              login_hint: 'alice.pds.social.example'
            }
          })
        )
      })
      const view = await getPdsOAuthConsentRequest({
        database,
        actor,
        requestUri: REQUEST_URI,
        servedDomain: DOMAIN
      })
      expect(view.accounts.map((account) => account.did)).toEqual([
        'did:plc:alice'
      ])
    })

    it('refuses an expired request', async () => {
      const database = createDatabase({
        getPdsOAuthRequest: vi
          .fn()
          .mockResolvedValue(request({ expiresAt: Date.now() - 1 }))
      })
      await expect(
        getPdsOAuthConsentRequest({
          database,
          actor,
          requestUri: REQUEST_URI,
          servedDomain: DOMAIN
        })
      ).rejects.toMatchObject({ statusCode: 404 })
    })

    it('refuses a request that was already consented', async () => {
      const database = createDatabase({
        getPdsOAuthRequest: vi
          .fn()
          .mockResolvedValue(request({ did: 'did:plc:alice' }))
      })
      await expect(
        getPdsOAuthConsentRequest({
          database,
          actor,
          requestUri: REQUEST_URI,
          servedDomain: DOMAIN
        })
      ).rejects.toMatchObject({ statusCode: 409 })
    })

    it('refuses when the gate is off', async () => {
      vi.mocked(isPdsOAuthEnabled).mockResolvedValue(false)
      const database = createDatabase()
      await expect(
        getPdsOAuthConsentRequest({
          database,
          actor,
          requestUri: REQUEST_URI,
          servedDomain: DOMAIN
        })
      ).rejects.toMatchObject({ statusCode: 403 })
    })
  })

  describe('space: permissions', () => {
    const GRANTED =
      'atproto space:com.example.bookmarks?collection=com.example.bookmark'
    const WORDING = 'approved-space-wording:services'
    const spaceRequest = request({
      parameters: {
        redirect_uri: REDIRECT_URI,
        scope: 'atproto space:com.example.bookmarks',
        granted_scope: GRANTED,
        space_titles: { 'com.example.bookmarks': 'Bookmarks' },
        state: 'state-1'
      }
    })
    const original = process.env.ACTIVITIES_BLUESKY_PDS
    const setSpaces = (allowDids: string[]) => {
      process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
        [DOMAIN]: {
          enabled: true,
          hostname: 'pds.social.example',
          clientSignIn: true,
          oauth: true,
          spaces: { enabled: true, allowDids }
        }
      })
    }

    afterEach(() => {
      if (original === undefined) delete process.env.ACTIVITIES_BLUESKY_PDS
      else process.env.ACTIVITIES_BLUESKY_PDS = original
    })

    const view = (database: Database) =>
      getPdsOAuthConsentRequest({
        database,
        actor,
        requestUri: REQUEST_URI,
        servedDomain: DOMAIN
      })
    const allow = (database: Database) =>
      submitPdsOAuthConsent({
        database,
        actor,
        requestUri: REQUEST_URI,
        servedDomain: DOMAIN,
        did: 'did:plc:alice',
        decision: 'allow'
      })

    it('shows and records space: for an allowed account', async () => {
      setSpaces(['did:plc:alice'])
      const database = createDatabase({
        getPdsOAuthRequest: vi.fn().mockResolvedValue(spaceRequest)
      })
      await expect(view(database)).resolves.toMatchObject({
        grantedScopes: GRANTED.split(' '),
        spaceTitles: { 'com.example.bookmarks': 'Bookmarks' }
      })
      await allow(database)
      expect(database.upsertPdsOAuthAuthorizedClient).toHaveBeenCalledWith({
        did: 'did:plc:alice',
        clientId: CLIENT_ID,
        scope: `${GRANTED} ${WORDING}`
      })
    })

    it('asks again for what was approved under the screen’s older words', async () => {
      setSpaces(['did:plc:alice'])
      const held = (scope: string) =>
        createDatabase({
          getPdsOAuthRequest: vi.fn().mockResolvedValue(spaceRequest),
          getPdsOAuthAuthorizedClient: vi.fn().mockResolvedValue({ scope })
        })
      const older = held(`${GRANTED} space:com.example.old`)
      for (const approval of [
        older,
        held(`${GRANTED} approved-space-wording:members`)
      ]) {
        await expect(view(approval)).resolves.toMatchObject({
          autoApprove: false
        })
      }
      await expect(view(held(`${GRANTED} ${WORDING}`))).resolves.toMatchObject({
        autoApprove: true
      })
      // Allowing it again keeps nothing else approved under the old words.
      await allow(older)
      expect(older.upsertPdsOAuthAuthorizedClient).toHaveBeenCalledWith({
        did: 'did:plc:alice',
        clientId: CLIENT_ID,
        scope: `${GRANTED} ${WORDING}`
      })
    })

    // A grant for the spaces of another authority, and an approval that holds
    // the permission `held` instead.
    const OTHERS = 'space:com.example.bookmarks?authority=did:plc:club'
    const othersView = (held: string | null, granted = OTHERS) =>
      view(
        createDatabase({
          getPdsOAuthRequest: vi.fn().mockResolvedValue(
            request({
              parameters: {
                ...spaceRequest.parameters,
                granted_scope: `atproto ${granted}`
              }
            })
          ),
          getPdsOAuthAuthorizedClient: vi
            .fn()
            .mockResolvedValue(
              held ? { scope: `atproto ${held} ${WORDING}` } : null
            )
        })
      )

    it('names the authorities asked for, looked up for the account that signs in', async () => {
      setSpaces(['did:plc:alice'])
      vi.mocked(resolvePdsSpaceAuthorityHandles).mockResolvedValue({
        'did:plc:club': 'club.example'
      })
      await expect(othersView(null)).resolves.toMatchObject({
        spaceAuthorities: { 'did:plc:club': 'club.example' },
        autoApprove: false
      })
      expect(resolvePdsSpaceAuthorityHandles).toHaveBeenCalledWith(
        expect.anything(),
        { account: 'did:plc:alice', authorities: ['did:plc:club'] }
      )
    })

    it('looks no authority up for a request that skips the screen, or an account without Spaces', async () => {
      setSpaces(['did:plc:alice'])
      await expect(othersView(OTHERS)).resolves.toMatchObject({
        spaceAuthorities: {},
        autoApprove: true
      })
      expect(resolvePdsSpaceAuthorityHandles).not.toHaveBeenCalled()

      setSpaces([])
      await othersView(null)
      expect(resolvePdsSpaceAuthorityHandles).toHaveBeenCalledWith(
        expect.anything(),
        { account: 'did:plc:alice', authorities: [] }
      )
    })

    it('shows the screen again for another authority or action than was approved', async () => {
      setSpaces(['did:plc:alice'])
      const type = 'space:com.example.bookmarks'
      for (const [held, granted] of [
        [type, OTHERS],
        [type, `${type}?authority=*`],
        [OTHERS, `${type}?authority=*`],
        [OTHERS, `${type}?authority=did:plc:other`],
        [
          `${type}?authority=*&action=read_self`,
          `${type}?authority=*&action=read`
        ]
      ]) {
        await expect(othersView(held, granted), granted).resolves.toMatchObject(
          { autoApprove: false }
        )
      }
    })

    it('neither shows nor records space: for an account Spaces do not allow', async () => {
      setSpaces(['did:plc:someoneelse'])
      const database = createDatabase({
        getPdsOAuthRequest: vi.fn().mockResolvedValue(spaceRequest)
      })
      await expect(view(database)).resolves.toMatchObject({
        grantedScopes: ['atproto']
      })
      await allow(database)
      expect(database.upsertPdsOAuthAuthorizedClient).toHaveBeenCalledWith({
        did: 'did:plc:alice',
        clientId: CLIENT_ID,
        scope: 'atproto'
      })
    })

    it('neither shows nor records the query spelling of space: for an account Spaces do not allow', async () => {
      setSpaces(['did:plc:someoneelse'])
      const database = createDatabase({
        getPdsOAuthRequest: vi.fn().mockResolvedValue(
          request({
            parameters: {
              redirect_uri: REDIRECT_URI,
              scope: 'atproto space?spaceType=com.example.bookmarks',
              granted_scope:
                'atproto space?spaceType=com.example.bookmarks&collection=com.example.bookmark',
              state: 'state-1'
            }
          })
        )
      })
      await expect(view(database)).resolves.toMatchObject({
        grantedScopes: ['atproto']
      })
      await allow(database)
      expect(database.upsertPdsOAuthAuthorizedClient).toHaveBeenCalledWith({
        did: 'did:plc:alice',
        clientId: CLIENT_ID,
        scope: 'atproto'
      })
    })

    it('asks again once the account is allowed', async () => {
      setSpaces(['did:plc:alice'])
      const database = createDatabase({
        getPdsOAuthRequest: vi.fn().mockResolvedValue(spaceRequest),
        // Approved while the account was not allowed: no space: in it.
        getPdsOAuthAuthorizedClient: vi
          .fn()
          .mockResolvedValue({ scope: 'atproto' })
      })
      await expect(view(database)).resolves.toMatchObject({
        autoApprove: false
      })
    })
  })

  describe('submitPdsOAuthConsent', () => {
    it('issues a code and records the client’s scopes on allow', async () => {
      const database = createDatabase()
      const result = await submitPdsOAuthConsent({
        database,
        actor,
        requestUri: REQUEST_URI,
        servedDomain: DOMAIN,
        did: 'did:plc:alice',
        decision: 'allow'
      })
      const url = new URL(result.redirect)
      expect(url.origin + url.pathname).toBe(REDIRECT_URI)
      expect(url.searchParams.get('code')).toMatch(/^req-1\./)
      expect(url.searchParams.get('state')).toBe('state-1')
      expect(url.searchParams.get('iss')).toBe(ISSUER)
      expect(database.authorizePdsOAuthRequest).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'req-1', did: 'did:plc:alice' })
      )
      expect(database.upsertPdsOAuthAuthorizedClient).toHaveBeenCalledWith({
        did: 'did:plc:alice',
        clientId: CLIENT_ID,
        scope: 'atproto transition:generic'
      })
    })

    it('merges the scopes the client already holds', async () => {
      const database = createDatabase({
        getPdsOAuthAuthorizedClient: vi
          .fn()
          .mockResolvedValue({ scope: 'atproto transition:email' })
      })
      await submitPdsOAuthConsent({
        database,
        actor,
        requestUri: REQUEST_URI,
        servedDomain: DOMAIN,
        did: 'did:plc:alice',
        decision: 'allow'
      })
      expect(database.upsertPdsOAuthAuthorizedClient).toHaveBeenCalledWith({
        did: 'did:plc:alice',
        clientId: CLIENT_ID,
        scope: 'atproto transition:email transition:generic'
      })
    })

    it('answers access_denied on deny without issuing a code', async () => {
      const database = createDatabase()
      const result = await submitPdsOAuthConsent({
        database,
        actor,
        requestUri: REQUEST_URI,
        servedDomain: DOMAIN,
        did: 'did:plc:alice',
        decision: 'deny'
      })
      const url = new URL(result.redirect)
      expect(url.searchParams.get('error')).toBe('access_denied')
      expect(url.searchParams.get('code')).toBeNull()
      expect(url.searchParams.get('state')).toBe('state-1')
      expect(url.searchParams.get('iss')).toBe(ISSUER)
      expect(database.authorizePdsOAuthRequest).not.toHaveBeenCalled()
      // A denied request is gone, so it cannot be approved later.
      expect(database.deletePdsOAuthRequest).toHaveBeenCalledWith({
        id: 'req-1'
      })
    })

    it('lets an actor with no hosted account deny with no DID', async () => {
      vi.mocked(getHostedSessionPrincipal).mockResolvedValue(null as never)
      const database = createDatabase({
        getPdsRepo: vi.fn().mockResolvedValue(null)
      })
      const result = await submitPdsOAuthConsent({
        database,
        actor,
        requestUri: REQUEST_URI,
        servedDomain: DOMAIN,
        did: null,
        decision: 'deny'
      })
      const url = new URL(result.redirect)
      expect(url.searchParams.get('error')).toBe('access_denied')
      expect(url.searchParams.get('code')).toBeNull()
      expect(database.deletePdsOAuthRequest).toHaveBeenCalledWith({
        id: 'req-1'
      })
      expect(database.authorizePdsOAuthRequest).not.toHaveBeenCalled()
    })

    it('refuses an allow with no DID', async () => {
      const database = createDatabase()
      await expect(
        submitPdsOAuthConsent({
          database,
          actor,
          requestUri: REQUEST_URI,
          servedDomain: DOMAIN,
          did: null,
          decision: 'allow'
        })
      ).rejects.toMatchObject({ statusCode: 403 })
      expect(database.authorizePdsOAuthRequest).not.toHaveBeenCalled()
      expect(database.upsertPdsOAuthAuthorizedClient).not.toHaveBeenCalled()
    })

    it('puts the answer in the fragment for response_mode=fragment', async () => {
      const database = createDatabase({
        getPdsOAuthRequest: vi.fn().mockResolvedValue(
          request({
            parameters: {
              redirect_uri: REDIRECT_URI,
              scope: 'atproto',
              state: 'state-1',
              response_mode: 'fragment'
            }
          })
        )
      })
      const result = await submitPdsOAuthConsent({
        database,
        actor,
        requestUri: REQUEST_URI,
        servedDomain: DOMAIN,
        did: 'did:plc:alice',
        decision: 'allow'
      })
      const url = new URL(result.redirect)
      expect(url.search).toBe('')
      expect(new URLSearchParams(url.hash.slice(1)).get('code')).toMatch(
        /^req-1\./
      )
    })

    it('refuses another account’s DID', async () => {
      const database = createDatabase()
      await expect(
        submitPdsOAuthConsent({
          database,
          actor,
          requestUri: REQUEST_URI,
          servedDomain: DOMAIN,
          did: 'did:plc:mallory',
          decision: 'allow'
        })
      ).rejects.toMatchObject({ statusCode: 403 })
      expect(database.authorizePdsOAuthRequest).not.toHaveBeenCalled()
    })

    it('refuses a DID whose hosted repo is inactive', async () => {
      vi.mocked(getHostedSessionPrincipal).mockResolvedValue({
        repo: repo(),
        status: 'deactivated'
      } as never)
      const database = createDatabase()
      await expect(
        submitPdsOAuthConsent({
          database,
          actor,
          requestUri: REQUEST_URI,
          servedDomain: DOMAIN,
          did: 'did:plc:alice',
          decision: 'allow'
        })
      ).rejects.toMatchObject({ statusCode: 403 })
    })

    it('refuses a request that was already consented', async () => {
      const database = createDatabase({
        getPdsOAuthRequest: vi
          .fn()
          .mockResolvedValue(request({ did: 'did:plc:alice' }))
      })
      await expect(
        submitPdsOAuthConsent({
          database,
          actor,
          requestUri: REQUEST_URI,
          servedDomain: DOMAIN,
          did: 'did:plc:alice',
          decision: 'allow'
        })
      ).rejects.toMatchObject({ statusCode: 409 })
    })

    it('refuses when the gate is off', async () => {
      vi.mocked(isPdsOAuthEnabled).mockResolvedValue(false)
      const database = createDatabase()
      await expect(
        submitPdsOAuthConsent({
          database,
          actor,
          requestUri: REQUEST_URI,
          servedDomain: DOMAIN,
          did: 'did:plc:alice',
          decision: 'allow'
        })
      ).rejects.toMatchObject({ statusCode: 403 })
    })
  })
})
