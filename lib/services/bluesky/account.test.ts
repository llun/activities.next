import {
  JoseKey,
  type Jwk,
  OAuthResponseError
} from '@atproto/oauth-client-node'
import { resolveTxt } from 'node:dns/promises'

import { getConfig } from '@/lib/config'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import {
  BlueskyLinkError,
  checkBlueskyHandle,
  completeBlueskyOAuth,
  getBlueskyAccountState,
  linkBlueskyAppPassword,
  setBlueskyInstanceHandle,
  startBlueskyOAuth,
  unlinkBluesky,
  updateBlueskyCrosspostDefault
} from '@/lib/services/bluesky/account'
import {
  BLUESKY_LEGACY_OAUTH_SCOPE,
  BLUESKY_OAUTH_SCOPE,
  BLUESKY_OAUTH_SCOPE_WITHOUT_MODERATION,
  BLUESKY_OAUTH_SCOPE_WITHOUT_UPDATE,
  getBlueskyOAuthClient,
  readStoredBlueskySession,
  writeStoredBlueskySession
} from '@/lib/services/bluesky/client'
import { createBlueskyIdentityResolver } from '@/lib/services/bluesky/identityResolver'
import { getQueue } from '@/lib/services/queue'
import type { Actor } from '@/lib/types/domain/actor'
import { encrypt } from '@/lib/utils/crypto'
import { logger } from '@/lib/utils/logger'
import { safeRemoteFetch } from '@/lib/utils/safeRemoteFetch'

vi.mock('node:dns/promises', () => ({ resolveTxt: vi.fn() }))
vi.mock('@/lib/config', () => ({ getConfig: vi.fn() }))
vi.mock('@/lib/utils/safeRemoteFetch', () => ({ safeRemoteFetch: vi.fn() }))
vi.mock('@/lib/utils/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))
vi.mock('@/lib/services/queue', () => ({ getQueue: vi.fn() }))
vi.mock('@/lib/services/bluesky/client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getBlueskyOAuthClient: vi.fn(),
  readStoredBlueskySession: vi.fn(),
  writeStoredBlueskySession: vi.fn()
}))
vi.mock('@/lib/services/bluesky/identityResolver', () => ({
  createBlueskyIdentityResolver: vi.fn()
}))

const DID = 'did:plc:abc123'
const PDS = 'https://pds.example.net/'

const actor = (id: string, role?: 'admin', domain = 'social.example') =>
  ({ id, domain, account: { id: `${id}-account`, role } }) as unknown as Actor

// A PDS access token carrying `scope`; only the payload is read.
const jwt = (scope: string) =>
  `e30.${Buffer.from(JSON.stringify({ scope })).toString('base64url')}.sig`
const APP_PASSWORD_JWT = jwt('com.atproto.appPass')

const respond = (statusCode: number, body: unknown) => ({
  statusCode,
  body: JSON.stringify(body),
  bodyTruncated: false,
  headers: {},
  url: ''
})

describe('Bluesky account service', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  const resolve = vi.fn()
  const publish = vi.fn()

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    // actor-a and actor-b are admins' actors: a domain claim needs one.
    for (const id of ['a', 'b']) {
      await testDb.db
        .insertInto('accounts')
        .values({ id: `account-${id}`, role: 'admin' })
        .execute()
      await testDb.db
        .insertInto('actors')
        .values({
          id: `actor-${id}`,
          accountId: `account-${id}`,
          username: id,
          domain: id === 'a' ? 'social.example' : 'other.example'
        })
        .execute()
    }
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(() => {
    // Factory mocks keep their implementation across clearAllMocks.
    vi.mocked(getBlueskyOAuthClient).mockReset()
    publish.mockResolvedValue(undefined)
    vi.mocked(getQueue).mockReturnValue({ publish } as never)
    vi.mocked(readStoredBlueskySession).mockReset().mockResolvedValue(null)
    vi.mocked(getConfig).mockReturnValue({
      host: 'social.example',
      bluesky: { oauthPrivateKeys: [] }
    } as never)
    vi.mocked(createBlueskyIdentityResolver).mockReturnValue({
      resolve
    } as never)
    resolve.mockResolvedValue({
      did: DID,
      handle: 'alice.example.com',
      didDoc: {
        id: DID,
        service: [
          {
            id: '#atproto_pds',
            type: 'AtprotoPersonalDataServer',
            serviceEndpoint: PDS
          }
        ]
      }
    })
    vi.mocked(safeRemoteFetch).mockImplementation(async ({ url }) =>
      url.endsWith('describeServer')
        ? respond(200, { availableUserDomains: ['.pds.example.net'] })
        : respond(200, {
            did: DID,
            handle: 'alice.example.com',
            accessJwt: APP_PASSWORD_JWT,
            refreshJwt: 'refresh'
          })
    )
  })

  afterEach(async () => {
    vi.clearAllMocks()
    for (const id of ['actor-a', 'actor-b']) {
      await database.deleteBlueskyAccount({ actorId: id })
    }
    // Each test starts with a fresh per-actor window.
    await database.deleteRateLimits({ keyPrefix: 'app:bluesky:' })
    // Sessions a test stored without a link.
    for (const did of [DID, 'did:plc:other']) {
      await database.deleteBlueskySession({ did })
    }
  })

  describe('linkBlueskyAppPassword', () => {
    it('refuses a new link when federation policy disallows Bluesky', async () => {
      const block = await database.createDomainBlock({
        domain: 'bsky.app',
        severity: 'suspend'
      })
      try {
        await expect(
          linkBlueskyAppPassword(database, actor('actor-a'), {
            identifier: 'alice.example.com',
            password: 'abcd-efgh-ijkl-mnop'
          })
        ).rejects.toMatchObject({
          status: 422,
          message: 'This server does not allow Bluesky.'
        })
        expect(resolve).not.toHaveBeenCalled()
        expect(safeRemoteFetch).not.toHaveBeenCalled()
        expect(
          await database.getBlueskyAccount({ actorId: 'actor-a' })
        ).toBeNull()
      } finally {
        await database.deleteDomainBlock(block.id)
      }
    })

    it('refuses linking while the profile has a hosted Bluesky account', async () => {
      const getPdsRepo = vi
        .spyOn(database, 'getPdsRepo')
        .mockResolvedValue({ did: 'did:plc:hosted' } as Awaited<
          ReturnType<typeof database.getPdsRepo>
        >)
      try {
        await expect(
          linkBlueskyAppPassword(database, actor('actor-a'), {
            identifier: 'alice.example.com',
            password: 'abcd-efgh-ijkl-mnop'
          })
        ).rejects.toMatchObject({
          message:
            'Your Bluesky account is hosted on this server. Delete it there before linking another one.'
        })
        await expect(
          startBlueskyOAuth(database, actor('actor-a'), 'alice.example.com')
        ).rejects.toMatchObject({
          message:
            'Your Bluesky account is hosted on this server. Delete it there before linking another one.'
        })
        expect(resolve).not.toHaveBeenCalled()
        expect(safeRemoteFetch).not.toHaveBeenCalled()
      } finally {
        getPdsRepo.mockRestore()
      }
    })

    it('refuses anything but the app-password shape before any request', async () => {
      await expect(
        linkBlueskyAppPassword(database, actor('actor-a'), {
          identifier: 'alice.example.com',
          password: 'my main password'
        })
      ).rejects.toThrow('app password')
      expect(resolve).not.toHaveBeenCalled()
      expect(safeRemoteFetch).not.toHaveBeenCalled()
    })

    it('refuses a URL instead of a handle', async () => {
      await expect(
        linkBlueskyAppPassword(database, actor('actor-a'), {
          identifier: 'https://10.0.0.1/xrpc',
          password: 'abcd-efgh-ijkl-mnop'
        })
      ).rejects.toBeInstanceOf(BlueskyLinkError)
      expect(resolve).not.toHaveBeenCalled()
    })

    it('signs in on the account’s own PDS and stores the link and session', async () => {
      await linkBlueskyAppPassword(database, actor('actor-a'), {
        identifier: '@Alice.Example.com',
        password: 'abcd-efgh-ijkl-mnop'
      })

      expect(resolve).toHaveBeenCalledWith('alice.example.com', {
        noCache: false
      })
      expect(safeRemoteFetch).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://pds.example.net/xrpc/com.atproto.server.createSession',
          method: 'POST',
          maxRedirects: 0,
          body: JSON.stringify({
            identifier: DID,
            password: 'abcd-efgh-ijkl-mnop'
          })
        })
      )
      expect(
        await database.getBlueskyAccount({ actorId: 'actor-a' })
      ).toMatchObject({
        did: DID,
        handle: 'alice.example.com',
        pdsUrl: PDS,
        authType: 'app_password',
        domainHandle: true
      })
      expect(writeStoredBlueskySession).toHaveBeenCalledWith(database, DID, {
        type: 'app_password',
        accessJwt: APP_PASSWORD_JWT,
        refreshJwt: 'refresh'
      })
      expect(publish).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'SyncBlueskyHomeJob',
          data: { actorId: 'actor-a' }
        })
      )
    })

    it('keeps the link when the first Home sync cannot be queued', async () => {
      publish.mockRejectedValue(new Error('queue down'))
      await linkBlueskyAppPassword(database, actor('actor-a'), {
        identifier: 'alice.example.com',
        password: 'abcd-efgh-ijkl-mnop'
      })
      expect(
        await database.getBlueskyAccount({ actorId: 'actor-a' })
      ).toMatchObject({ did: DID })
    })

    it('marks a handle under the PDS’s own domain as not a domain handle', async () => {
      resolve.mockResolvedValueOnce({
        ...(await resolve()),
        handle: 'alice.pds.example.net'
      })
      await linkBlueskyAppPassword(database, actor('actor-a'), {
        identifier: 'alice.pds.example.net',
        password: 'abcd-efgh-ijkl-mnop'
      })
      expect(
        (await database.getBlueskyAccount({ actorId: 'actor-a' }))?.domainHandle
      ).toBe(false)
    })

    it('refuses a main password that happens to look like an app password', async () => {
      vi.mocked(safeRemoteFetch).mockImplementation(async ({ url }) =>
        url.endsWith('describeServer')
          ? respond(200, { availableUserDomains: [] })
          : respond(200, {
              did: DID,
              accessJwt: jwt('com.atproto.access'),
              refreshJwt: 'refresh'
            })
      )
      await expect(
        linkBlueskyAppPassword(database, actor('actor-a'), {
          identifier: 'alice.example.com',
          password: 'abcd-efgh-ijkl-mnop'
        })
      ).rejects.toThrow('app password')
      expect(
        await database.getBlueskyAccount({ actorId: 'actor-a' })
      ).toBeNull()
      expect(writeStoredBlueskySession).not.toHaveBeenCalled()
    })

    it('says the password is wrong on a 401', async () => {
      vi.mocked(safeRemoteFetch).mockResolvedValue(
        respond(401, { error: 'AuthenticationRequired' })
      )
      await expect(
        linkBlueskyAppPassword(database, actor('actor-a'), {
          identifier: 'alice.example.com',
          password: 'abcd-efgh-ijkl-mnop'
        })
      ).rejects.toThrow('wrong')
      expect(
        await database.getBlueskyAccount({ actorId: 'actor-a' })
      ).toBeNull()
    })

    it('refuses a session for another DID than the handle resolved to', async () => {
      vi.mocked(safeRemoteFetch).mockResolvedValue(
        respond(200, {
          did: 'did:plc:someoneelse',
          accessJwt: 'a',
          refreshJwt: 'r'
        })
      )
      await expect(
        linkBlueskyAppPassword(database, actor('actor-a'), {
          identifier: 'alice.example.com',
          password: 'abcd-efgh-ijkl-mnop'
        })
      ).rejects.toThrow('unexpected')
      expect(
        await database.getBlueskyAccount({ actorId: 'actor-a' })
      ).toBeNull()
      expect(writeStoredBlueskySession).not.toHaveBeenCalled()
    })

    it('refuses a DID another actor already linked', async () => {
      const input = {
        identifier: 'alice.example.com',
        password: 'abcd-efgh-ijkl-mnop'
      }
      await linkBlueskyAppPassword(database, actor('actor-a'), input)
      await expect(
        linkBlueskyAppPassword(database, actor('actor-b'), input)
      ).rejects.toMatchObject({ status: 409 })
      expect(writeStoredBlueskySession).toHaveBeenCalledTimes(1)
    })

    it('revokes the previous account’s grant when linking another DID', async () => {
      await database.saveBlueskyAccount({
        actorId: 'actor-a',
        did: 'did:plc:old',
        handle: 'old.example.com',
        pdsUrl: PDS,
        authType: 'oauth',
        domainHandle: true
      })
      const request = vi.fn().mockResolvedValue(undefined)
      vi.mocked(getBlueskyOAuthClient).mockReturnValue(
        Promise.resolve({
          serverFactory: {
            fromIssuer: vi.fn().mockResolvedValue({ request })
          }
        }) as never
      )
      vi.mocked(readStoredBlueskySession).mockResolvedValue({
        type: 'oauth',
        session: {
          dpopJwk: (await JoseKey.generate(['ES256'])).privateJwk,
          authMethod: { method: 'private_key_jwt', kid: 'k1' },
          tokenSet: {
            iss: 'https://bsky.social',
            sub: 'did:plc:old',
            aud: PDS,
            scope: BLUESKY_OAUTH_SCOPE,
            token_type: 'DPoP',
            access_token: 'old-access',
            refresh_token: 'old-refresh'
          }
        }
      } as never)

      await linkBlueskyAppPassword(database, actor('actor-a'), {
        identifier: 'alice.example.com',
        password: 'abcd-efgh-ijkl-mnop'
      })

      expect(request).toHaveBeenCalledWith('revocation', {
        token: 'old-refresh',
        token_type_hint: 'refresh_token'
      })
    })

    it('ends the earlier session when the same account links again', async () => {
      await database.saveBlueskyAccount({
        actorId: 'actor-a',
        did: DID,
        handle: 'alice.example.com',
        pdsUrl: PDS,
        authType: 'app_password',
        domainHandle: true
      })
      vi.mocked(readStoredBlueskySession).mockResolvedValueOnce({
        type: 'app_password',
        accessJwt: 'old-access',
        refreshJwt: 'old-refresh'
      } as never)

      await linkBlueskyAppPassword(database, actor('actor-a'), {
        identifier: 'alice.example.com',
        password: 'abcd-efgh-ijkl-mnop'
      })

      expect(safeRemoteFetch).toHaveBeenCalledWith(
        expect.objectContaining({
          url: `${PDS}xrpc/com.atproto.server.deleteSession`,
          headers: { Authorization: 'Bearer old-refresh' }
        })
      )
    })
  })

  describe('OAuth', () => {
    let dpopJwk: Jwk

    beforeAll(async () => {
      dpopJwk = (await JoseKey.generate(['ES256'])).privateJwk!
    })

    // What the callback stores for the DID, with the narrow grant.
    const storedOAuthSession = (
      refreshToken = 'new-refresh',
      scope = BLUESKY_OAUTH_SCOPE
    ) => ({
      type: 'oauth' as const,
      session: {
        dpopJwk,
        authMethod: { method: 'private_key_jwt' as const, kid: 'k1' },
        tokenSet: {
          iss: 'https://bsky.social',
          sub: DID,
          aud: PDS,
          scope,
          token_type: 'DPoP' as const,
          access_token: 'new-access',
          refresh_token: refreshToken
        }
      }
    })

    const isRecentDate = (value: unknown) =>
      typeof value === 'string' &&
      Math.abs(Date.parse(value) - Date.now()) < 60_000

    // A grant its server gave without the moderation scopes.
    const refusedSession = (refreshToken = 'new-refresh') =>
      storedOAuthSession(refreshToken, BLUESKY_OAUTH_SCOPE_WITHOUT_MODERATION)

    const mockOAuthClient = (
      callback: ReturnType<typeof vi.fn>,
      request = vi.fn().mockResolvedValue(undefined)
    ) =>
      vi.mocked(getBlueskyOAuthClient).mockReturnValue(
        Promise.resolve({
          callback,
          runtime: { usingLock },
          serverFactory: {
            fromIssuer: vi.fn().mockResolvedValue({ request })
          }
        }) as never
      )
    const usingLock = vi.fn(
      async (_name: string, fn: () => Promise<unknown>) => await fn()
    )

    it('refuses starting or finishing sign-in when federation policy disallows Bluesky', async () => {
      const authorize = vi.fn()
      const callback = vi.fn()
      vi.mocked(getBlueskyOAuthClient).mockReturnValue(
        Promise.resolve({ authorize, callback }) as never
      )
      const block = await database.createDomainBlock({
        domain: 'bsky.app',
        severity: 'suspend'
      })
      try {
        await expect(
          startBlueskyOAuth(database, actor('actor-a'), 'alice.example.com')
        ).rejects.toMatchObject({
          status: 422,
          message: 'This server does not allow Bluesky.'
        })
        expect(resolve).not.toHaveBeenCalled()
        expect(authorize).not.toHaveBeenCalled()

        expect(
          await completeBlueskyOAuth(
            database,
            actor('actor-a'),
            new URLSearchParams('code=c&state=s')
          )
        ).toBe('failed')
        expect(callback).not.toHaveBeenCalled()
        expect(
          await database.getBlueskyAccount({ actorId: 'actor-a' })
        ).toBeNull()
      } finally {
        await database.deleteDomainBlock(block.id)
      }
    })

    it('starts sign-in with the actor as state', async () => {
      const authorize = vi
        .fn()
        .mockResolvedValue(new URL('https://auth.example.net/authorize?x=1'))
      vi.mocked(getBlueskyOAuthClient).mockReturnValue(
        Promise.resolve({ authorize }) as never
      )
      expect(
        await startBlueskyOAuth(database, actor('actor-a'), 'alice.example.com')
      ).toBe('https://auth.example.net/authorize?x=1')
      // Resolved first, so the sign-in is bound to that DID.
      expect(authorize).toHaveBeenCalledWith(DID, {
        scope: BLUESKY_OAUTH_SCOPE,
        state: 'actor-a'
      })
      // New sign-ins use the narrow client document.
      expect(getBlueskyOAuthClient).toHaveBeenCalledWith(
        database,
        'social.example',
        'scoped'
      )
    })

    it.each(['invalid_scope', 'invalid_client_metadata'])(
      'asks for full access once through the legacy client when the server answers %s',
      async (error) => {
        const scopedAuthorize = vi.fn().mockRejectedValue(
          new OAuthResponseError(new Response(null, { status: 400 }), {
            error
          })
        )
        const legacyAuthorize = vi
          .fn()
          .mockResolvedValue(new URL('https://auth.example.net/authorize?x=1'))
        vi.mocked(getBlueskyOAuthClient).mockImplementation(((
          _database: unknown,
          _domain: string,
          kind?: string
        ) =>
          Promise.resolve({
            authorize: kind === 'scoped' ? scopedAuthorize : legacyAuthorize
          })) as never)
        expect(
          await startBlueskyOAuth(
            database,
            actor('actor-a'),
            'alice.example.com'
          )
        ).toBe('https://auth.example.net/authorize?x=1')
        expect(scopedAuthorize).toHaveBeenCalledWith(DID, {
          scope: BLUESKY_OAUTH_SCOPE,
          state: 'actor-a'
        })
        expect(legacyAuthorize).toHaveBeenCalledWith(DID, {
          scope: BLUESKY_LEGACY_OAUTH_SCOPE,
          state: 'actor-a'
        })
        // A refused scope is first asked again without the moderation
        // scopes, then without the update scope too.
        if (error === 'invalid_scope') {
          expect(scopedAuthorize).toHaveBeenNthCalledWith(2, DID, {
            scope: BLUESKY_OAUTH_SCOPE_WITHOUT_MODERATION,
            state: 'actor-a'
          })
          expect(scopedAuthorize).toHaveBeenLastCalledWith(DID, {
            scope: BLUESKY_OAUTH_SCOPE_WITHOUT_UPDATE,
            state: 'actor-a'
          })
        }
        expect(scopedAuthorize).toHaveBeenCalledTimes(
          error === 'invalid_scope' ? 3 : 1
        )
        expect(legacyAuthorize).toHaveBeenCalledTimes(1)
        // A refused client document may be ours failing to load: a warning.
        expect(
          logger[error === 'invalid_client_metadata' ? 'warn' : 'info']
        ).toHaveBeenCalledWith(
          expect.objectContaining({
            message: expect.stringContaining('full access')
          })
        )
      }
    )

    it('stays narrow, with edits, when only the moderation scopes are refused', async () => {
      const scopedAuthorize = vi
        .fn()
        .mockRejectedValueOnce(
          new OAuthResponseError(new Response(null, { status: 400 }), {
            error: 'invalid_scope'
          })
        )
        .mockResolvedValue(new URL('https://auth.example.net/authorize?m=1'))
      const legacyAuthorize = vi.fn()
      vi.mocked(getBlueskyOAuthClient).mockImplementation(((
        _database: unknown,
        _domain: string,
        kind?: string
      ) =>
        Promise.resolve({
          authorize: kind === 'scoped' ? scopedAuthorize : legacyAuthorize
        })) as never)
      expect(
        await startBlueskyOAuth(database, actor('actor-a'), 'alice.example.com')
      ).toBe('https://auth.example.net/authorize?m=1')
      expect(scopedAuthorize).toHaveBeenCalledTimes(2)
      expect(scopedAuthorize).toHaveBeenLastCalledWith(DID, {
        scope: BLUESKY_OAUTH_SCOPE_WITHOUT_MODERATION,
        state: 'actor-a'
      })
      expect(BLUESKY_OAUTH_SCOPE_WITHOUT_MODERATION).toContain(
        'repo:app.bsky.feed.post?action=update'
      )
      expect(BLUESKY_OAUTH_SCOPE_WITHOUT_MODERATION).not.toContain('postgate')
      expect(legacyAuthorize).not.toHaveBeenCalled()
    })

    it('stays narrow, without edits, when the update scope is refused too', async () => {
      const refused = () =>
        new OAuthResponseError(new Response(null, { status: 400 }), {
          error: 'invalid_scope'
        })
      const scopedAuthorize = vi
        .fn()
        .mockRejectedValueOnce(refused())
        .mockRejectedValueOnce(refused())
        .mockResolvedValue(new URL('https://auth.example.net/authorize?n=1'))
      const legacyAuthorize = vi.fn()
      vi.mocked(getBlueskyOAuthClient).mockImplementation(((
        _database: unknown,
        _domain: string,
        kind?: string
      ) =>
        Promise.resolve({
          authorize: kind === 'scoped' ? scopedAuthorize : legacyAuthorize
        })) as never)
      expect(
        await startBlueskyOAuth(database, actor('actor-a'), 'alice.example.com')
      ).toBe('https://auth.example.net/authorize?n=1')
      expect(scopedAuthorize).toHaveBeenLastCalledWith(DID, {
        scope: BLUESKY_OAUTH_SCOPE_WITHOUT_UPDATE,
        state: 'actor-a'
      })
      expect(BLUESKY_OAUTH_SCOPE_WITHOUT_UPDATE).not.toContain('action=update')
      expect(legacyAuthorize).not.toHaveBeenCalled()
    })

    it('asks for full access when the narrow retry is refused as a client', async () => {
      const refusal = (error: string) =>
        new OAuthResponseError(new Response(null, { status: 400 }), { error })
      const scopedAuthorize = vi
        .fn()
        .mockRejectedValueOnce(refusal('invalid_scope'))
        .mockRejectedValueOnce(refusal('invalid_scope'))
        .mockRejectedValueOnce(refusal('invalid_client_metadata'))
      const legacyAuthorize = vi
        .fn()
        .mockResolvedValue(new URL('https://auth.example.net/authorize?l=1'))
      vi.mocked(getBlueskyOAuthClient).mockImplementation(((
        _database: unknown,
        _domain: string,
        kind?: string
      ) =>
        Promise.resolve({
          authorize: kind === 'scoped' ? scopedAuthorize : legacyAuthorize
        })) as never)
      expect(
        await startBlueskyOAuth(database, actor('actor-a'), 'alice.example.com')
      ).toBe('https://auth.example.net/authorize?l=1')
      expect(scopedAuthorize).toHaveBeenCalledTimes(3)
      expect(legacyAuthorize).toHaveBeenCalledWith(DID, {
        scope: BLUESKY_LEGACY_OAUTH_SCOPE,
        state: 'actor-a'
      })
    })

    it('does not fall back when the narrow retry fails otherwise', async () => {
      const scopedAuthorize = vi
        .fn()
        .mockRejectedValueOnce(
          new OAuthResponseError(new Response(null, { status: 400 }), {
            error: 'invalid_scope'
          })
        )
        .mockRejectedValueOnce(new Error('network down'))
      const legacyAuthorize = vi.fn()
      vi.mocked(getBlueskyOAuthClient).mockImplementation(((
        _database: unknown,
        _domain: string,
        kind?: string
      ) =>
        Promise.resolve({
          authorize: kind === 'scoped' ? scopedAuthorize : legacyAuthorize
        })) as never)
      await expect(
        startBlueskyOAuth(database, actor('actor-a'), 'alice.example.com')
      ).rejects.toMatchObject({ status: 502 })
      expect(legacyAuthorize).not.toHaveBeenCalled()
    })

    it('does not retry another sign-in error', async () => {
      const authorize = vi.fn().mockRejectedValue(
        new OAuthResponseError(new Response(null, { status: 400 }), {
          error: 'invalid_client'
        })
      )
      vi.mocked(getBlueskyOAuthClient).mockReturnValue(
        Promise.resolve({ authorize }) as never
      )
      await expect(
        startBlueskyOAuth(database, actor('actor-a'), 'alice.example.com')
      ).rejects.toMatchObject({ status: 502 })
      expect(authorize).toHaveBeenCalledTimes(1)
    })

    it('refuses a DID another actor holds before the authorization server sees it', async () => {
      await database.saveBlueskyAccount({
        actorId: 'actor-b',
        did: DID,
        handle: 'alice.example.com',
        pdsUrl: PDS,
        authType: 'app_password',
        domainHandle: true
      })
      const authorize = vi.fn()
      vi.mocked(getBlueskyOAuthClient).mockReturnValue(
        Promise.resolve({ authorize }) as never
      )
      await expect(
        startBlueskyOAuth(database, actor('actor-a'), 'alice.example.com')
      ).rejects.toMatchObject({ status: 409 })
      expect(authorize).not.toHaveBeenCalled()
    })

    it('starts sign-in from the actor’s own domain', async () => {
      const authorize = vi
        .fn()
        .mockResolvedValue(new URL('https://auth.example.net/authorize'))
      vi.mocked(getBlueskyOAuthClient).mockReturnValue(
        Promise.resolve({ authorize }) as never
      )
      await startBlueskyOAuth(
        database,
        actor('actor-a', undefined, 'Social.Example'),
        'alice.example.com',
        'social.example'
      )
      expect(authorize).toHaveBeenCalled()
    })

    it('uses the canonical domain’s client to start and to finish sign-in', async () => {
      const legacy = actor('actor-a', undefined, 'Social.Example:443')
      vi.mocked(getBlueskyOAuthClient).mockReturnValue(
        Promise.resolve({
          authorize: vi
            .fn()
            .mockResolvedValue(new URL('https://auth.example.net/authorize')),
          callback: vi.fn().mockRejectedValue(new Error('denied'))
        }) as never
      )
      await startBlueskyOAuth(
        database,
        legacy,
        'alice.example.com',
        'social.example'
      )
      await completeBlueskyOAuth(
        database,
        legacy,
        new URLSearchParams('error=access_denied')
      )
      expect(vi.mocked(getBlueskyOAuthClient).mock.calls).toEqual([
        [database, 'social.example', 'scoped'],
        [database, 'social.example', 'legacy']
      ])
    })

    it('starts sign-in only on the domain the actor lives on', async () => {
      const authorize = vi.fn()
      vi.mocked(getBlueskyOAuthClient).mockReturnValue(
        Promise.resolve({ authorize }) as never
      )
      await expect(
        startBlueskyOAuth(
          database,
          actor('actor-a'),
          'alice.example.com',
          'primary.example'
        )
      ).rejects.toThrow('Open Settings on social.example')
      expect(authorize).not.toHaveBeenCalled()
    })

    it('reports a key that will not load as a server error', async () => {
      const keyError = new Error('Invalid key')
      const rejected = Promise.reject(keyError)
      rejected.catch(() => undefined)
      vi.mocked(getBlueskyOAuthClient).mockReturnValue(rejected as never)
      await expect(
        startBlueskyOAuth(database, actor('actor-a'), 'alice.example.com')
      ).rejects.toBe(keyError)
    })

    it('offers app passwords when the account’s servers refuse sign-in', async () => {
      vi.mocked(getBlueskyOAuthClient).mockReturnValue(
        Promise.resolve({
          authorize: vi.fn().mockRejectedValue(new Error('invalid_client'))
        }) as never
      )
      await expect(
        startBlueskyOAuth(database, actor('actor-a'), 'alice.example.com')
      ).rejects.toMatchObject({
        status: 502,
        message: expect.stringContaining('app password')
      })
    })

    it('never sends the browser to a sign-in page that is not HTTPS', async () => {
      vi.mocked(getBlueskyOAuthClient).mockReturnValue(
        Promise.resolve({
          authorize: vi
            .fn()
            .mockResolvedValue(new URL('http://127.0.0.1:8080/authorize'))
        }) as never
      )
      await expect(
        startBlueskyOAuth(database, actor('actor-a'), 'alice.example.com')
      ).rejects.toThrow('not secure')
    })

    it('uses the OAuth client of the domain the actor lives on', async () => {
      vi.mocked(getBlueskyOAuthClient).mockReturnValue(null)
      await startBlueskyOAuth(
        database,
        actor('actor-a', undefined, 'other.example'),
        'alice.example.com'
      ).catch(() => undefined)
      expect(getBlueskyOAuthClient).toHaveBeenCalledWith(
        database,
        'other.example',
        'scoped'
      )
    })

    it('says so when the server has no OAuth keys', async () => {
      vi.mocked(getBlueskyOAuthClient).mockReturnValue(null)
      await expect(
        startBlueskyOAuth(database, actor('actor-a'), 'alice.example.com')
      ).rejects.toThrow('not set up')
    })

    it('links the account in the callback', async () => {
      mockOAuthClient(
        vi.fn().mockResolvedValue({ session: { did: DID }, state: 'actor-a' })
      )
      vi.mocked(readStoredBlueskySession).mockResolvedValue(
        storedOAuthSession() as never
      )
      expect(
        await completeBlueskyOAuth(
          database,
          actor('actor-a'),
          new URLSearchParams('code=c&state=s')
        )
      ).toBe('linked')
      expect(resolve).toHaveBeenCalledWith(DID, { noCache: true })
      expect(
        await database.getBlueskyAccount({ actorId: 'actor-a' })
      ).toMatchObject({ did: DID, authType: 'oauth' })
      // The grant holds every scope asked for: nothing to mark.
      expect(writeStoredBlueskySession).not.toHaveBeenCalled()
      // The client of the domain the sign-in started on (the session is tied
      // to its client_id); no state row means the legacy client.
      expect(getBlueskyOAuthClient).toHaveBeenCalledWith(
        database,
        'social.example',
        'legacy'
      )
      expect(publish).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'SyncBlueskyHomeJob',
          data: { actorId: 'actor-a' }
        })
      )
    })

    it('marks the session a refresh rotated meanwhile, not the copy read before linking', async () => {
      mockOAuthClient(
        vi.fn().mockResolvedValue({ session: { did: DID }, state: 'actor-a' })
      )
      const rotated = refusedSession('rotated-refresh')
      vi.mocked(readStoredBlueskySession)
        .mockResolvedValueOnce(refusedSession() as never)
        .mockResolvedValue(rotated as never)
      expect(
        await completeBlueskyOAuth(
          database,
          actor('actor-a'),
          new URLSearchParams('code=c&state=s')
        )
      ).toBe('linked')
      // Its server refused the moderation scopes: the link is not asked
      // again for a while. The mark is written on a fresh read under the
      // library's refresh lock.
      expect(usingLock).toHaveBeenCalledWith(
        `@atproto-oauth-client-${DID}`,
        expect.any(Function)
      )
      expect(writeStoredBlueskySession).toHaveBeenCalledWith(database, DID, {
        ...rotated,
        moderationAskedAt: expect.toSatisfy(isRecentDate)
      })
      expect(writeStoredBlueskySession).not.toHaveBeenCalledWith(
        database,
        DID,
        expect.objectContaining({
          session: expect.objectContaining({
            tokenSet: expect.objectContaining({ refresh_token: 'new-refresh' })
          })
        })
      )
    })

    it('reads the session to mark inside the refresh lock, and marks it once', async () => {
      mockOAuthClient(
        vi.fn().mockResolvedValue({ session: { did: DID }, state: 'actor-a' })
      )
      let locked = false
      usingLock.mockImplementationOnce(
        async (_name: string, fn: () => Promise<unknown>) => {
          locked = true
          try {
            return await fn()
          } finally {
            locked = false
          }
        }
      )
      const readsInLock: boolean[] = []
      vi.mocked(readStoredBlueskySession).mockImplementation(async () => {
        readsInLock.push(locked)
        return refusedSession() as never
      })
      await completeBlueskyOAuth(
        database,
        actor('actor-a'),
        new URLSearchParams('code=c&state=s')
      )
      expect(readsInLock.at(-1)).toBe(true)
      expect(writeStoredBlueskySession).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['holding every scope', { session: storedOAuthSession().session }],
      ['of the other client', { client: 'scoped' }]
    ])('leaves a session %s unmarked', async (_name, extra) => {
      mockOAuthClient(
        vi.fn().mockResolvedValue({ session: { did: DID }, state: 'actor-a' })
      )
      vi.mocked(readStoredBlueskySession).mockResolvedValue({
        ...refusedSession(),
        ...extra
      } as never)
      expect(
        await completeBlueskyOAuth(
          database,
          actor('actor-a'),
          new URLSearchParams('code=c&state=s')
        )
      ).toBe('linked')
      // The mark step ran and chose not to write.
      expect(usingLock).toHaveBeenCalledTimes(1)
      expect(writeStoredBlueskySession).not.toHaveBeenCalled()
    })

    it('still links when the sign-in mark cannot be written', async () => {
      mockOAuthClient(
        vi.fn().mockResolvedValue({ session: { did: DID }, state: 'actor-a' })
      )
      vi.mocked(readStoredBlueskySession).mockResolvedValue(
        refusedSession() as never
      )
      vi.mocked(writeStoredBlueskySession).mockRejectedValueOnce(
        new Error('db down')
      )
      expect(
        await completeBlueskyOAuth(
          database,
          actor('actor-a'),
          new URLSearchParams('code=c&state=s')
        )
      ).toBe('linked')
      expect(
        await database.getBlueskyAccount({ actorId: 'actor-a' })
      ).toMatchObject({ did: DID, authType: 'oauth' })
    })

    it('finishes sign-in with the client the state names', async () => {
      const scopedCallback = vi
        .fn()
        .mockResolvedValue({ session: { did: DID }, state: 'actor-a' })
      const legacyCallback = vi.fn()
      vi.mocked(getBlueskyOAuthClient).mockImplementation(((
        _database: unknown,
        _domain: string,
        kind?: string
      ) =>
        Promise.resolve({
          callback: kind === 'scoped' ? scopedCallback : legacyCallback
        })) as never)
      vi.mocked(readStoredBlueskySession).mockResolvedValue(
        storedOAuthSession() as never
      )
      vi.mocked(getConfig).mockReturnValue({
        host: 'social.example',
        secretPhase: 'test-secret-phase',
        bluesky: { oauthPrivateKeys: [] }
      } as never)
      await database.setBlueskyOAuthState({
        key: 'state-scoped',
        state: encrypt(JSON.stringify({ client: 'scoped' })),
        expiresAt: Date.now() + 60_000
      })

      expect(
        await completeBlueskyOAuth(
          database,
          actor('actor-a'),
          new URLSearchParams('code=c&state=state-scoped')
        )
      ).toBe('linked')
      expect(scopedCallback).toHaveBeenCalled()
      expect(legacyCallback).not.toHaveBeenCalled()
      expect(getBlueskyOAuthClient).toHaveBeenCalledWith(
        database,
        'social.example',
        'scoped'
      )
    })

    it('drops the session when the link loses a race for the DID', async () => {
      await database.saveBlueskyAccount({
        actorId: 'actor-b',
        did: 'did:plc:other',
        handle: 'bob.example.com',
        pdsUrl: PDS,
        authType: 'oauth',
        domainHandle: true
      })
      // actor-a re-links its own DID in another tab: did_taken from the
      // primary key race is simulated by holding the DID it resolves to.
      resolve.mockResolvedValueOnce({
        ...(await resolve()),
        did: 'did:plc:other'
      })
      mockOAuthClient(
        vi.fn().mockResolvedValue({
          session: { did: 'did:plc:unlinked' },
          state: 'actor-a'
        })
      )
      vi.mocked(readStoredBlueskySession).mockResolvedValue(
        storedOAuthSession() as never
      )
      await database.setBlueskySession({
        did: 'did:plc:unlinked',
        session: 'stored'
      })
      expect(
        await completeBlueskyOAuth(
          database,
          actor('actor-a'),
          new URLSearchParams('code=c&state=s')
        )
      ).toBe('did_taken')
      expect(
        await database.getBlueskySession({ did: 'did:plc:unlinked' })
      ).toBeNull()
      expect(publish).not.toHaveBeenCalled()
    })

    it('refuses a callback started by another actor and drops its session', async () => {
      await database.setBlueskySession({ did: DID, session: 'stored' })
      vi.mocked(getBlueskyOAuthClient).mockReturnValue(
        Promise.resolve({
          callback: vi
            .fn()
            .mockResolvedValue({ session: { did: DID }, state: 'actor-b' })
        }) as never
      )
      expect(
        await completeBlueskyOAuth(
          database,
          actor('actor-a'),
          new URLSearchParams('code=c&state=s')
        )
      ).toBe('failed')
      expect(
        await database.getBlueskyAccount({ actorId: 'actor-a' })
      ).toBeNull()
      expect(await database.getBlueskySession({ did: DID })).toBeNull()
    })

    it('drops the stored session when the link cannot be saved', async () => {
      await database.setBlueskySession({ did: DID, session: 'stored' })
      mockOAuthClient(
        vi.fn().mockResolvedValue({ session: { did: DID }, state: 'actor-a' })
      )
      vi.mocked(readStoredBlueskySession).mockResolvedValue(
        storedOAuthSession() as never
      )
      resolve.mockRejectedValueOnce(new Error('plc.directory timed out'))
      expect(
        await completeBlueskyOAuth(
          database,
          actor('actor-a'),
          new URLSearchParams('code=c&state=s')
        )
      ).toBe('failed')
      expect(await database.getBlueskySession({ did: DID })).toBeNull()
      expect(writeStoredBlueskySession).not.toHaveBeenCalled()
    })

    it('keeps the new grant when signing in again cannot save the link', async () => {
      await database.saveBlueskyAccount({
        actorId: 'actor-a',
        did: DID,
        handle: 'alice.example.com',
        pdsUrl: PDS,
        authType: 'oauth',
        domainHandle: true
      })
      // What the callback wrote over the link's session.
      await database.setBlueskySession({ did: DID, session: 'new' })
      const request = vi.fn().mockResolvedValue(undefined)
      mockOAuthClient(
        vi.fn().mockResolvedValue({ session: { did: DID }, state: 'actor-a' }),
        request
      )
      vi.mocked(readStoredBlueskySession)
        .mockResolvedValueOnce(storedOAuthSession('old-refresh') as never)
        .mockResolvedValue(refusedSession('new-refresh') as never)
      resolve.mockRejectedValueOnce(new Error('plc.directory timed out'))
      expect(
        await completeBlueskyOAuth(
          database,
          actor('actor-a'),
          new URLSearchParams('code=c&state=s')
        )
      ).toBe('failed')
      // The library already revoked the old grant: the new one is the link's.
      expect(await database.getBlueskySession({ did: DID })).toBe('new')
      expect(request).not.toHaveBeenCalled()
      // The kept grant was refused the moderation scopes: marked, so the
      // re-link card does not loop.
      expect(writeStoredBlueskySession).toHaveBeenCalledWith(database, DID, {
        ...refusedSession('new-refresh'),
        moderationAskedAt: expect.toSatisfy(isRecentDate)
      })
    })

    it('reports a failed exchange', async () => {
      vi.mocked(getBlueskyOAuthClient).mockReturnValue(
        Promise.resolve({
          callback: vi.fn().mockRejectedValue(new Error('invalid_grant'))
        }) as never
      )
      expect(
        await completeBlueskyOAuth(
          database,
          actor('actor-a'),
          new URLSearchParams('error=access_denied')
        )
      ).toBe('failed')
    })

    it('refuses a grant that covers neither set and revokes it', async () => {
      const request = vi.fn().mockResolvedValue(undefined)
      mockOAuthClient(
        vi.fn().mockResolvedValue({ session: { did: DID }, state: 'actor-a' }),
        request
      )
      vi.mocked(readStoredBlueskySession).mockResolvedValue(
        storedOAuthSession('new-refresh', 'atproto') as never
      )
      expect(
        await completeBlueskyOAuth(
          database,
          actor('actor-a'),
          new URLSearchParams('code=c&state=s')
        )
      ).toBe('insufficient_scope')
      expect(
        await database.getBlueskyAccount({ actorId: 'actor-a' })
      ).toBeNull()
      expect(await database.getBlueskySession({ did: DID })).toBeNull()
      expect(request).toHaveBeenCalledWith('revocation', {
        token: 'new-refresh',
        token_type_hint: 'refresh_token'
      })
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringContaining('does not cover')
        })
      )
    })

    it('drops and revokes a refused grant when signing in again to a linked account', async () => {
      await database.saveBlueskyAccount({
        actorId: 'actor-a',
        did: DID,
        handle: 'alice.example.com',
        pdsUrl: PDS,
        authType: 'oauth',
        domainHandle: true
      })
      // What the callback wrote over the link's session.
      await database.setBlueskySession({ did: DID, session: 'refused' })
      const request = vi.fn().mockResolvedValue(undefined)
      mockOAuthClient(
        vi.fn().mockResolvedValue({ session: { did: DID }, state: 'actor-a' }),
        request
      )
      vi.mocked(readStoredBlueskySession)
        .mockResolvedValueOnce(storedOAuthSession('old-refresh') as never)
        .mockResolvedValue(
          storedOAuthSession('new-refresh', 'atproto') as never
        )
      expect(
        await completeBlueskyOAuth(
          database,
          actor('actor-a'),
          new URLSearchParams('code=c&state=s')
        )
      ).toBe('insufficient_scope')
      expect(await database.getBlueskySession({ did: DID })).toBeNull()
      expect(request).toHaveBeenCalledWith('revocation', {
        token: 'new-refresh',
        token_type_hint: 'refresh_token'
      })
      expect(request).not.toHaveBeenCalledWith(
        'revocation',
        expect.objectContaining({ token: 'old-refresh' })
      )
    })

    it('puts back the other client’s session when signing in again is refused', async () => {
      await database.saveBlueskyAccount({
        actorId: 'actor-a',
        did: DID,
        handle: 'alice.example.com',
        pdsUrl: PDS,
        authType: 'oauth',
        domainHandle: true
      })
      // A link made through the legacy client; the library's scoped client
      // never sees it, so it is still alive at Bluesky.
      const previous = storedOAuthSession(
        'old-refresh',
        'atproto transition:generic'
      )
      const request = vi.fn().mockResolvedValue(undefined)
      mockOAuthClient(
        vi.fn().mockResolvedValue({ session: { did: DID }, state: 'actor-a' }),
        request
      )
      vi.mocked(getConfig).mockReturnValue({
        host: 'social.example',
        secretPhase: 'test-secret-phase',
        bluesky: { oauthPrivateKeys: [] }
      } as never)
      await database.setBlueskyOAuthState({
        key: 'state-refused',
        state: encrypt(JSON.stringify({ client: 'scoped' })),
        expiresAt: Date.now() + 60_000
      })
      vi.mocked(readStoredBlueskySession)
        .mockResolvedValueOnce(previous as never)
        .mockResolvedValue({
          ...storedOAuthSession('new-refresh', 'atproto'),
          client: 'scoped'
        } as never)
      expect(
        await completeBlueskyOAuth(
          database,
          actor('actor-a'),
          new URLSearchParams('code=c&state=state-refused')
        )
      ).toBe('insufficient_scope')
      expect(writeStoredBlueskySession).toHaveBeenCalledWith(
        database,
        DID,
        previous
      )
      expect(request).toHaveBeenCalledWith('revocation', {
        token: 'new-refresh',
        token_type_hint: 'refresh_token'
      })
      expect(request).not.toHaveBeenCalledWith(
        'revocation',
        expect.objectContaining({ token: 'old-refresh' })
      )
    })

    it('puts back the app-password session when signing in with OAuth is refused', async () => {
      await database.saveBlueskyAccount({
        actorId: 'actor-a',
        did: DID,
        handle: 'alice.example.com',
        pdsUrl: PDS,
        authType: 'app_password',
        domainHandle: true
      })
      const previous = {
        type: 'app_password',
        accessJwt: 'old-access',
        refreshJwt: 'old-refresh'
      }
      const request = vi.fn().mockResolvedValue(undefined)
      mockOAuthClient(
        vi.fn().mockResolvedValue({ session: { did: DID }, state: 'actor-a' }),
        request
      )
      vi.mocked(readStoredBlueskySession)
        .mockResolvedValueOnce(previous as never)
        .mockResolvedValue(
          storedOAuthSession('new-refresh', 'atproto') as never
        )
      expect(
        await completeBlueskyOAuth(
          database,
          actor('actor-a'),
          new URLSearchParams('code=c&state=s')
        )
      ).toBe('insufficient_scope')
      expect(writeStoredBlueskySession).toHaveBeenCalledWith(
        database,
        DID,
        previous
      )
      expect(request).toHaveBeenCalledWith('revocation', {
        token: 'new-refresh',
        token_type_hint: 'refresh_token'
      })
      expect(safeRemoteFetch).not.toHaveBeenCalledWith(
        expect.objectContaining({
          url: expect.stringContaining('deleteSession')
        })
      )
    })

    it('still links when the replaced session cannot be read', async () => {
      await database.saveBlueskyAccount({
        actorId: 'actor-a',
        did: DID,
        handle: 'alice.example.com',
        pdsUrl: PDS,
        authType: 'oauth',
        domainHandle: true
      })
      mockOAuthClient(
        vi.fn().mockResolvedValue({ session: { did: DID }, state: 'actor-a' })
      )
      vi.mocked(readStoredBlueskySession)
        .mockRejectedValueOnce(new Error('cannot decrypt'))
        .mockResolvedValue(storedOAuthSession('new-refresh') as never)
      expect(
        await completeBlueskyOAuth(
          database,
          actor('actor-a'),
          new URLSearchParams('code=c&state=s')
        )
      ).toBe('linked')
    })

    it('revokes the old grant when signing in again replaces it', async () => {
      await database.saveBlueskyAccount({
        actorId: 'actor-a',
        did: DID,
        handle: 'alice.example.com',
        pdsUrl: PDS,
        authType: 'oauth',
        domainHandle: true
      })
      const request = vi.fn().mockResolvedValue(undefined)
      mockOAuthClient(
        vi.fn().mockResolvedValue({ session: { did: DID }, state: 'actor-a' }),
        request
      )
      vi.mocked(readStoredBlueskySession)
        .mockResolvedValueOnce(storedOAuthSession('old-refresh') as never)
        .mockResolvedValueOnce(storedOAuthSession('new-refresh') as never)
      expect(
        await completeBlueskyOAuth(
          database,
          actor('actor-a'),
          new URLSearchParams('code=c&state=s')
        )
      ).toBe('linked')
      expect(request).toHaveBeenCalledWith('revocation', {
        token: 'old-refresh',
        token_type_hint: 'refresh_token'
      })
    })

    it('keeps the old grant when signing in again returns the same one', async () => {
      await database.saveBlueskyAccount({
        actorId: 'actor-a',
        did: DID,
        handle: 'alice.example.com',
        pdsUrl: PDS,
        authType: 'oauth',
        domainHandle: true
      })
      const request = vi.fn().mockResolvedValue(undefined)
      mockOAuthClient(
        vi.fn().mockResolvedValue({ session: { did: DID }, state: 'actor-a' }),
        request
      )
      vi.mocked(readStoredBlueskySession).mockResolvedValue(
        storedOAuthSession('same-refresh') as never
      )
      expect(
        await completeBlueskyOAuth(
          database,
          actor('actor-a'),
          new URLSearchParams('code=c&state=s')
        )
      ).toBe('linked')
      expect(request).not.toHaveBeenCalled()
    })

    it('ends the app-password session when the same account signs in with OAuth', async () => {
      await database.saveBlueskyAccount({
        actorId: 'actor-a',
        did: DID,
        handle: 'alice.example.com',
        pdsUrl: PDS,
        authType: 'app_password',
        domainHandle: true
      })
      const request = vi.fn().mockResolvedValue(undefined)
      mockOAuthClient(
        vi.fn().mockResolvedValue({ session: { did: DID }, state: 'actor-a' }),
        request
      )
      vi.mocked(readStoredBlueskySession)
        .mockResolvedValueOnce({
          type: 'app_password',
          accessJwt: 'old-access',
          refreshJwt: 'old-refresh'
        } as never)
        .mockResolvedValueOnce(storedOAuthSession('new-refresh') as never)
      expect(
        await completeBlueskyOAuth(
          database,
          actor('actor-a'),
          new URLSearchParams('code=c&state=s')
        )
      ).toBe('linked')
      expect(safeRemoteFetch).toHaveBeenCalledWith(
        expect.objectContaining({
          url: `${PDS}xrpc/com.atproto.server.deleteSession`,
          headers: { Authorization: 'Bearer old-refresh' }
        })
      )
      expect(request).not.toHaveBeenCalled()
    })

    it('revokes the previous account’s grant when the link moves to another DID', async () => {
      await database.saveBlueskyAccount({
        actorId: 'actor-a',
        did: 'did:plc:old',
        handle: 'old.example.com',
        pdsUrl: PDS,
        authType: 'oauth',
        domainHandle: true
      })
      const request = vi.fn().mockResolvedValue(undefined)
      mockOAuthClient(
        vi.fn().mockResolvedValue({ session: { did: DID }, state: 'actor-a' }),
        request
      )
      vi.mocked(readStoredBlueskySession)
        .mockResolvedValueOnce(storedOAuthSession('old-refresh') as never)
        .mockResolvedValueOnce(storedOAuthSession('new-refresh') as never)
      expect(
        await completeBlueskyOAuth(
          database,
          actor('actor-a'),
          new URLSearchParams('code=c&state=s')
        )
      ).toBe('linked')
      expect(request).toHaveBeenCalledWith('revocation', {
        token: 'old-refresh',
        token_type_hint: 'refresh_token'
      })
    })
  })

  describe('state, handle check and server handle', () => {
    const linkAlice = (id = 'actor-a') =>
      database.saveBlueskyAccount({
        actorId: id,
        did: DID,
        handle: 'alice.example.com',
        pdsUrl: PDS,
        authType: 'oauth',
        domainHandle: true
      })

    it('reports the link, whether its session is still there, and OAuth availability', async () => {
      vi.mocked(getConfig).mockReturnValue({ host: 'social.example' } as never)
      expect(await getBlueskyAccountState(database, actor('actor-a'))).toEqual({
        oauthAvailable: false,
        account: null,
        instanceHandle: null
      })

      await linkAlice()
      expect(
        (await getBlueskyAccountState(database, actor('actor-a'))).account
      ).toMatchObject({
        did: DID,
        sessionActive: false,
        lastSyncedAt: null,
        syncError: null
      })
      await database.updateBlueskyAccountSync({
        actorId: 'actor-a',
        lastSyncedAt: Date.UTC(2026, 0, 2, 3, 4, 5),
        syncError: 'Bluesky ended this session.'
      })
      expect(
        (await getBlueskyAccountState(database, actor('actor-a'))).account
      ).toMatchObject({
        lastSyncedAt: '2026-01-02T03:04:05.000Z',
        syncError: 'Bluesky ended this session.'
      })
      await database.setBlueskySession({ did: DID, session: 's' })
      expect(
        (await getBlueskyAccountState(database, actor('actor-a'))).account
          ?.sessionActive
      ).toBe(true)
    })

    it('reports a full-access OAuth grant, and only for OAuth', async () => {
      await linkAlice()
      vi.mocked(readStoredBlueskySession).mockResolvedValue({
        type: 'oauth',
        session: { tokenSet: { scope: 'atproto transition:generic' } }
      } as never)
      expect(
        (await getBlueskyAccountState(database, actor('actor-a'))).account
          ?.fullAccess
      ).toBe(true)

      vi.mocked(readStoredBlueskySession).mockResolvedValue({
        type: 'oauth',
        session: { tokenSet: { scope: BLUESKY_OAUTH_SCOPE } }
      } as never)
      expect(
        (await getBlueskyAccountState(database, actor('actor-a'))).account
          ?.fullAccess
      ).toBe(false)

      await database.saveBlueskyAccount({
        actorId: 'actor-a',
        did: DID,
        handle: 'alice.example.com',
        pdsUrl: PDS,
        authType: 'app_password',
        domainHandle: true
      })
      expect(
        (await getBlueskyAccountState(database, actor('actor-a'))).account
          ?.fullAccess
      ).toBe(false)
    })

    it('reports a narrow OAuth link made before blocks and quote settings', async () => {
      await linkAlice()
      const missing = async () =>
        (await getBlueskyAccountState(database, actor('actor-a'))).account
          ?.missingModeration
      vi.mocked(readStoredBlueskySession).mockResolvedValue({
        type: 'oauth',
        session: { tokenSet: { scope: BLUESKY_OAUTH_SCOPE_WITHOUT_MODERATION } }
      } as never)
      expect(await missing()).toBe(true)
      // Signed in since they were asked for and its server refused them:
      // not asked again for a week, so signing in again does not loop.
      const refusedAt = (daysAgo: number) =>
        vi.mocked(readStoredBlueskySession).mockResolvedValue({
          type: 'oauth',
          session: {
            tokenSet: { scope: BLUESKY_OAUTH_SCOPE_WITHOUT_MODERATION }
          },
          moderationAskedAt: new Date(
            Date.now() - daysAgo * 24 * 60 * 60 * 1000
          ).toISOString()
        } as never)
      refusedAt(6)
      expect(await missing()).toBe(false)
      // A week on, a refusal may have passed: asked again.
      refusedAt(8)
      expect(await missing()).toBe(true)
      // An unreadable date asks rather than hides the card for good.
      vi.mocked(readStoredBlueskySession).mockResolvedValue({
        type: 'oauth',
        session: {
          tokenSet: { scope: BLUESKY_OAUTH_SCOPE_WITHOUT_MODERATION }
        },
        moderationAskedAt: 'not a date'
      } as never)
      expect(await missing()).toBe(true)
      vi.mocked(readStoredBlueskySession).mockResolvedValue({
        type: 'oauth',
        session: { tokenSet: { scope: BLUESKY_OAUTH_SCOPE } }
      } as never)
      expect(await missing()).toBe(false)
      // Full access already allows them.
      vi.mocked(readStoredBlueskySession).mockResolvedValue({
        type: 'oauth',
        session: { tokenSet: { scope: 'atproto transition:generic' } }
      } as never)
      expect(await missing()).toBe(false)
      vi.mocked(readStoredBlueskySession).mockResolvedValue({
        type: 'app_password',
        accessJwt: 'a',
        refreshJwt: 'r'
      } as never)
      expect(await missing()).toBe(false)
    })

    it('says whether blocks, mutes and reports reach Bluesky', async () => {
      await linkAlice()
      const allowed = async () =>
        (await getBlueskyAccountState(database, actor('actor-a'))).account
          ?.moderationAllowed
      // Refused at sign-in a day ago: the card is hidden, but they still
      // stay here.
      vi.mocked(readStoredBlueskySession).mockResolvedValue({
        type: 'oauth',
        session: {
          tokenSet: { scope: BLUESKY_OAUTH_SCOPE_WITHOUT_MODERATION }
        },
        moderationAskedAt: new Date(Date.now() - 86_400_000).toISOString()
      } as never)
      expect(await allowed()).toBe(false)
      vi.mocked(readStoredBlueskySession).mockResolvedValue({
        type: 'oauth',
        session: { tokenSet: { scope: BLUESKY_OAUTH_SCOPE } }
      } as never)
      expect(await allowed()).toBe(true)
      vi.mocked(readStoredBlueskySession).mockResolvedValue({
        type: 'oauth',
        session: { tokenSet: { scope: 'atproto transition:generic' } }
      } as never)
      expect(await allowed()).toBe(true)
      vi.mocked(readStoredBlueskySession).mockResolvedValue({
        type: 'app_password',
        accessJwt: 'a',
        refreshJwt: 'r'
      } as never)
      expect(await allowed()).toBe(true)
    })

    it('reports a move-out session as not a live link', async () => {
      vi.mocked(getConfig).mockReturnValue({
        host: 'social.example',
        bluesky: { oauthPrivateKeys: [] },
        secretPhase: 'test-secret-phase'
      } as never)
      await linkAlice()
      // A move in progress stores its session under the DID; it is not a login.
      await database.setBlueskySession({
        did: DID,
        session: encrypt(
          JSON.stringify({ type: 'move-out', pdsUrl: 'https://bsky.social' })
        )
      })
      expect(
        (await getBlueskyAccountState(database, actor('actor-a'))).account
          ?.sessionActive
      ).toBe(false)
    })

    it('allows linking an outside account once the hosted repo moved away', async () => {
      const original = process.env.ACTIVITIES_BLUESKY_PDS
      process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
        'social.example': { enabled: true, hostname: 'pds.social.example' }
      })
      try {
        await database.createPdsRepo({
          did: 'did:plc:moved-away',
          actorId: 'actor-moved',
          domain: 'social.example',
          signingKey: 'encrypted',
          signingKeyDid: 'did:key:z',
          status: 'deactivated',
          plcOperation: JSON.stringify({
            type: 'plc_operation',
            services: {
              atproto_pds: {
                type: 'AtprotoPersonalDataServer',
                endpoint: 'https://bsky.social'
              }
            }
          })
        })
        const authorize = vi
          .fn()
          .mockResolvedValue(new URL('https://auth.example.net/authorize'))
        vi.mocked(getBlueskyOAuthClient).mockReturnValue(
          Promise.resolve({ authorize }) as never
        )
        await startBlueskyOAuth(
          database,
          actor('actor-moved'),
          'alice.example.com'
        )
        expect(authorize).toHaveBeenCalled()
      } finally {
        if (original === undefined) {
          delete process.env.ACTIVITIES_BLUESKY_PDS
        } else {
          process.env.ACTIVITIES_BLUESKY_PDS = original
        }
      }
    })

    it('saves "Post to Bluesky by default", and refuses it without a link', async () => {
      await expect(
        updateBlueskyCrosspostDefault(database, actor('actor-a'), false)
      ).rejects.toMatchObject({ status: 422 })

      await linkAlice()
      expect(
        (await getBlueskyAccountState(database, actor('actor-a'))).account
          ?.crosspostByDefault
      ).toBe(true)
      await updateBlueskyCrosspostDefault(database, actor('actor-a'), false)
      expect(
        (await getBlueskyAccountState(database, actor('actor-a'))).account
          ?.crosspostByDefault
      ).toBe(false)
    })

    it('checks the handle and the DNS record, and stores the current identity', async () => {
      await linkAlice()
      vi.mocked(resolveTxt).mockResolvedValue([[`did=${DID}`]])
      expect(await checkBlueskyHandle(database, actor('actor-a'))).toEqual({
        handle: 'alice.example.com',
        verified: true,
        dnsRecord: true
      })

      // Unverified: the handle the DID document claims, not handle.invalid.
      const identity = await resolve()
      resolve.mockResolvedValueOnce({
        ...identity,
        handle: 'handle.invalid',
        didDoc: { ...identity.didDoc, alsoKnownAs: ['at://alice.example.org'] }
      })
      vi.mocked(resolveTxt).mockRejectedValue(
        Object.assign(new Error('queryTxt ENODATA'), { code: 'ENODATA' })
      )
      expect(await checkBlueskyHandle(database, actor('actor-a'))).toEqual({
        handle: 'alice.example.org',
        verified: false,
        dnsRecord: false
      })
      expect(
        (await database.getBlueskyAccount({ actorId: 'actor-a' }))?.handle
      ).toBe('alice.example.org')
    })

    it('refuses a handle check when federation policy disallows Bluesky', async () => {
      await linkAlice()
      const block = await database.createDomainBlock({
        domain: 'bsky.app',
        severity: 'suspend'
      })
      try {
        await expect(
          checkBlueskyHandle(database, actor('actor-a'))
        ).rejects.toMatchObject({
          status: 422,
          message: 'This server does not allow Bluesky.'
        })
        expect(resolve).not.toHaveBeenCalled()
        expect(safeRemoteFetch).not.toHaveBeenCalled()
        expect(resolveTxt).not.toHaveBeenCalled()
      } finally {
        await database.deleteDomainBlock(block.id)
      }
    })

    it('lowercases a claimed handle and refuses one that is not a handle', async () => {
      await linkAlice()
      vi.mocked(resolveTxt).mockResolvedValue([])
      const identity = await resolve()
      for (const [alias, stored] of [
        ['at://Alice.Example.ORG', 'alice.example.org'],
        ['at://alice.example.org:8080/path', 'handle.invalid'],
        [`at://${'a'.repeat(250)}.example`, 'handle.invalid'],
        // Valid labels, but longer than a handle may be (253).
        [
          `at://${Array(5).fill('a'.repeat(60)).join('.')}.example`,
          'handle.invalid'
        ]
      ]) {
        resolve.mockResolvedValueOnce({
          ...identity,
          handle: 'handle.invalid',
          didDoc: { ...identity.didDoc, alsoKnownAs: [alias] }
        })
        expect(
          (await checkBlueskyHandle(database, actor('actor-a'))).handle
        ).toBe(stored)
      }
    })

    it('tells a record for another DID, and a DNS failure, from a match', async () => {
      await linkAlice()
      vi.mocked(resolveTxt).mockResolvedValue([['did=did:plc:someoneelse']])
      expect(
        (await checkBlueskyHandle(database, actor('actor-a'))).dnsRecord
      ).toBe(false)

      vi.mocked(resolveTxt).mockRejectedValue(
        Object.assign(new Error('queryTxt ESERVFAIL'), { code: 'ESERVFAIL' })
      )
      expect(
        (await checkBlueskyHandle(database, actor('actor-a'))).dnsRecord
      ).toBeNull()
    })

    it('shows the DNS record when the PDS does not say which domains it hands out', async () => {
      vi.mocked(safeRemoteFetch).mockResolvedValue(respond(500, {}))
      resolve.mockResolvedValueOnce({
        ...(await resolve()),
        handle: 'alice.pds.example.net'
      })
      await linkAlice()
      vi.mocked(resolveTxt).mockResolvedValue([])
      await checkBlueskyHandle(database, actor('actor-a'))
      expect(
        (await database.getBlueskyAccount({ actorId: 'actor-a' }))?.domainHandle
      ).toBe(true)
    })

    it('lets only an admin answer for the domain it lives on, one profile per domain', async () => {
      await linkAlice()
      await expect(
        setBlueskyInstanceHandle(database, actor('actor-a'), true)
      ).rejects.toThrow('admin')

      await setBlueskyInstanceHandle(database, actor('actor-a', 'admin'), true)
      expect(
        (await getBlueskyAccountState(database, actor('actor-a', 'admin')))
          .instanceHandle
      ).toEqual({ host: 'social.example', status: 'yours' })
      expect(
        (
          await database.getBlueskyAccountByInstanceHandle({
            host: 'social.example'
          })
        )?.did
      ).toBe(DID)

      await database.saveBlueskyAccount({
        actorId: 'actor-b',
        did: 'did:plc:other',
        handle: 'bob.example.com',
        pdsUrl: PDS,
        authType: 'oauth',
        domainHandle: true
      })
      expect(
        (await getBlueskyAccountState(database, actor('actor-b', 'admin')))
          .instanceHandle?.status
      ).toBe('taken')
      await expect(
        setBlueskyInstanceHandle(database, actor('actor-b', 'admin'), true)
      ).rejects.toMatchObject({ status: 409 })
    })

    it('lets a holder who is no longer an admin let go of the claim', async () => {
      await linkAlice()
      await setBlueskyInstanceHandle(database, actor('actor-a', 'admin'), true)
      await setBlueskyInstanceHandle(database, actor('actor-a'), false)
      expect(
        (await database.getBlueskyAccount({ actorId: 'actor-a' }))
          ?.instanceHandle
      ).toBeNull()
    })

    it('shows a claim the actor can no longer hold, so it can be let go', async () => {
      await linkAlice()
      await setBlueskyInstanceHandle(database, actor('actor-a', 'admin'), true)
      // No longer an admin: the claim answers nothing but is still shown.
      expect(
        (await getBlueskyAccountState(database, actor('actor-a')))
          .instanceHandle
      ).toEqual({ host: 'social.example', status: 'inactive' })
      // Moved to another domain: the same.
      expect(
        (
          await getBlueskyAccountState(
            database,
            actor('actor-a', 'admin', 'moved.example')
          )
        ).instanceHandle
      ).toEqual({ host: 'social.example', status: 'inactive' })
      await setBlueskyInstanceHandle(database, actor('actor-a'), false)
      expect(
        (await getBlueskyAccountState(database, actor('actor-a')))
          .instanceHandle
      ).toBeNull()
    })

    it('claims each served domain separately', async () => {
      await linkAlice()
      await database.saveBlueskyAccount({
        actorId: 'actor-b',
        did: 'did:plc:other',
        handle: 'bob.example.com',
        pdsUrl: PDS,
        authType: 'oauth',
        domainHandle: true
      })
      await setBlueskyInstanceHandle(database, actor('actor-a', 'admin'), true)
      const other = actor('actor-b', 'admin', 'Other.Example')
      expect(
        (await getBlueskyAccountState(database, other)).instanceHandle
      ).toEqual({ host: 'other.example', status: 'free' })
      await setBlueskyInstanceHandle(database, other, true)
      expect(
        (
          await database.getBlueskyAccountByInstanceHandle({
            host: 'other.example'
          })
        )?.did
      ).toBe('did:plc:other')
      expect(
        (
          await database.getBlueskyAccountByInstanceHandle({
            host: 'social.example'
          })
        )?.did
      ).toBe(DID)
    })

    it('never offers a domain spelled other than its canonical form', async () => {
      await linkAlice()
      for (const domain of ['social.example:443', 'social.example.']) {
        expect(
          (
            await getBlueskyAccountState(
              database,
              actor('actor-a', 'admin', domain)
            )
          ).instanceHandle
        ).toBeNull()
      }
    })

    it('never offers a host with a port', async () => {
      await linkAlice()
      const local = actor('actor-a', 'admin', 'localhost:3000')
      expect(
        (await getBlueskyAccountState(database, local)).instanceHandle
      ).toBeNull()
      await expect(
        setBlueskyInstanceHandle(database, local, true)
      ).rejects.toThrow('cannot be a handle')
    })

    it('counts sign-in starts and app-password tries in the same window', async () => {
      const limited = actor('actor-rate-limit-2')
      vi.mocked(getBlueskyOAuthClient).mockReturnValue(
        Promise.resolve({
          authorize: vi
            .fn()
            .mockResolvedValue(new URL('https://auth.example.net/authorize'))
        }) as never
      )
      vi.mocked(safeRemoteFetch).mockResolvedValue(respond(401, {}))
      for (let i = 0; i < 10; i++) {
        await startBlueskyOAuth(database, limited, 'alice.example.com')
        await linkBlueskyAppPassword(database, limited, {
          identifier: 'alice.example.com',
          password: 'abcd-efgh-ijkl-mnop'
        }).catch(() => undefined)
      }
      await expect(
        linkBlueskyAppPassword(database, limited, {
          identifier: 'alice.example.com',
          password: 'abcd-efgh-ijkl-mnop'
        })
      ).rejects.toMatchObject({ status: 429 })
      await expect(
        startBlueskyOAuth(database, limited, 'alice.example.com')
      ).rejects.toMatchObject({ status: 429 })
    })

    it('limits how often one actor reaches other servers', async () => {
      const limited = actor('actor-rate-limit')
      await database.saveBlueskyAccount({
        actorId: limited.id,
        did: 'did:plc:ratelimit',
        handle: 'alice.example.com',
        pdsUrl: PDS,
        authType: 'oauth',
        domainHandle: true
      })
      vi.mocked(resolveTxt).mockResolvedValue([])
      for (let i = 0; i < 20; i++) {
        await checkBlueskyHandle(database, limited)
      }
      await expect(checkBlueskyHandle(database, limited)).rejects.toMatchObject(
        { status: 429 }
      )
      await database.deleteBlueskyAccount({ actorId: limited.id })
    })

    it('unlinks', async () => {
      await linkAlice()
      await unlinkBluesky(database, actor('actor-a'))
      expect(
        await database.getBlueskyAccount({ actorId: 'actor-a' })
      ).toBeNull()
    })

    it('refuses to unlink, check or claim a server handle for a hosted account', async () => {
      await database.saveBlueskyAccount({
        actorId: 'actor-a',
        did: DID,
        handle: 'alice.pds.social.example',
        pdsUrl: 'https://pds.social.example',
        authType: 'hosted',
        domainHandle: false
      })
      const hosted =
        'Your Bluesky account is hosted on this server. Manage it under “Host my Bluesky account here”.'

      await expect(unlinkBluesky(database, actor('actor-a'))).rejects.toThrow(
        hosted
      )
      await expect(
        checkBlueskyHandle(database, actor('actor-a'))
      ).rejects.toMatchObject({ message: hosted, status: 400 })
      await expect(
        setBlueskyInstanceHandle(database, actor('actor-a', 'admin'), true)
      ).rejects.toMatchObject({ message: hosted, status: 400 })
      expect(
        await database.getBlueskyAccount({ actorId: 'actor-a' })
      ).toMatchObject({ authType: 'hosted', instanceHandle: null })
      expect(resolve).not.toHaveBeenCalled()
    })
  })

  describe('unlinkBluesky', () => {
    let testDpopJwk: Jwk

    beforeAll(async () => {
      const key = await JoseKey.generate(['ES256'])
      testDpopJwk = key.privateJwk!
    })

    const deferred = <T = void>() => {
      let resolve!: (value: T | PromiseLike<T>) => void
      let reject!: (reason?: unknown) => void
      const promise = new Promise<T>((res, rej) => {
        resolve = res
        reject = rej
      })
      return { promise, resolve, reject }
    }

    const linkAlice = (
      authType: 'oauth' | 'app_password' | 'hosted',
      did = DID
    ) =>
      database.saveBlueskyAccount({
        actorId: 'actor-a',
        did,
        handle: 'alice.example.com',
        pdsUrl: PDS,
        authType,
        domainHandle: true
      })

    const makeOAuthStoredSession = ({
      accessToken = 'oauth-access',
      refreshToken = 'oauth-refresh'
    }: {
      accessToken?: string
      refreshToken?: string
    } = {}) => ({
      type: 'oauth' as const,
      session: {
        dpopJwk: testDpopJwk,
        authMethod: { method: 'private_key_jwt' as const, kid: 'k1' },
        tokenSet: {
          iss: 'https://bsky.social',
          sub: DID,
          aud: PDS,
          scope: 'atproto transition:generic',
          token_type: 'DPoP' as const,
          access_token: accessToken,
          ...(refreshToken ? { refresh_token: refreshToken } : {})
        }
      }
    })

    const mockOAuthSession = (
      request: ReturnType<typeof vi.fn>,
      {
        refreshToken = 'oauth-refresh',
        revoke = vi.fn().mockResolvedValue(undefined)
      }: {
        refreshToken?: string
        revoke?: ReturnType<typeof vi.fn>
      } = {}
    ) => {
      vi.mocked(readStoredBlueskySession).mockResolvedValue(
        makeOAuthStoredSession({ refreshToken }) as never
      )
      const usingLock = vi.fn(
        async (_name: string, fn: () => Promise<unknown>) => fn()
      )
      const fromIssuer = vi.fn().mockResolvedValue({ request })
      const restore = vi.fn()
      vi.mocked(getBlueskyOAuthClient).mockReturnValue(
        Promise.resolve({
          runtime: { usingLock },
          serverFactory: { fromIssuer },
          restore,
          revoke
        }) as never
      )
      return { usingLock, fromIssuer, restore, revoke }
    }

    it('revokes the OAuth session at Bluesky, then deletes locally', async () => {
      const request = vi.fn().mockResolvedValue(undefined)
      const { usingLock, fromIssuer, restore, revoke } =
        mockOAuthSession(request)
      await linkAlice('oauth')

      await unlinkBluesky(database, actor('actor-a'))

      expect(usingLock).toHaveBeenCalledWith(
        `@atproto-oauth-client-${DID}`,
        expect.any(Function)
      )
      expect(fromIssuer).toHaveBeenCalledWith(
        'https://bsky.social',
        { method: 'private_key_jwt', kid: 'k1' },
        expect.anything(),
        { allowStale: true, signal: expect.any(AbortSignal) }
      )
      expect(request).toHaveBeenNthCalledWith(1, 'revocation', {
        token: 'oauth-refresh',
        token_type_hint: 'refresh_token'
      })
      expect(request).toHaveBeenNthCalledWith(2, 'revocation', {
        token: 'oauth-access',
        token_type_hint: 'access_token'
      })
      expect(restore).not.toHaveBeenCalled()
      expect(revoke).not.toHaveBeenCalled()
      expect(
        await database.getBlueskyAccount({ actorId: 'actor-a' })
      ).toBeNull()
    })

    it('revokes a scoped session through the scoped client', async () => {
      const request = vi.fn().mockResolvedValue(undefined)
      mockOAuthSession(request)
      vi.mocked(readStoredBlueskySession).mockResolvedValue({
        ...makeOAuthStoredSession(),
        client: 'scoped'
      } as never)
      await linkAlice('oauth')

      await unlinkBluesky(database, actor('actor-a'))

      expect(getBlueskyOAuthClient).toHaveBeenCalledWith(
        database,
        'social.example',
        'scoped'
      )
      expect(request).toHaveBeenCalledWith('revocation', {
        token: 'oauth-refresh',
        token_type_hint: 'refresh_token'
      })
    })

    it('revokes the refreshed OAuth tokens read inside the refresh lock', async () => {
      const request = vi.fn().mockResolvedValue(undefined)
      const { usingLock } = mockOAuthSession(request)
      vi.mocked(readStoredBlueskySession)
        .mockResolvedValueOnce(
          makeOAuthStoredSession({
            accessToken: 'stale-access',
            refreshToken: 'stale-refresh'
          }) as never
        )
        .mockResolvedValueOnce(
          makeOAuthStoredSession({
            accessToken: 'fresh-access',
            refreshToken: 'fresh-refresh'
          }) as never
        )
      await linkAlice('oauth')

      await unlinkBluesky(database, actor('actor-a'))

      expect(usingLock).toHaveBeenCalledWith(
        `@atproto-oauth-client-${DID}`,
        expect.any(Function)
      )
      expect(request).toHaveBeenNthCalledWith(1, 'revocation', {
        token: 'fresh-refresh',
        token_type_hint: 'refresh_token'
      })
      expect(request).toHaveBeenNthCalledWith(2, 'revocation', {
        token: 'fresh-access',
        token_type_hint: 'access_token'
      })
    })

    it('still revokes the access token when revoking the refresh token fails, and logs each failure with tokenType', async () => {
      const request = vi
        .fn()
        .mockRejectedValueOnce(new Error('refresh revocation failed'))
        .mockRejectedValueOnce(new Error('access revocation failed'))
      mockOAuthSession(request)
      await linkAlice('oauth')

      await unlinkBluesky(database, actor('actor-a'))

      expect(request).toHaveBeenNthCalledWith(1, 'revocation', {
        token: 'oauth-refresh',
        token_type_hint: 'refresh_token'
      })
      expect(request).toHaveBeenNthCalledWith(2, 'revocation', {
        token: 'oauth-access',
        token_type_hint: 'access_token'
      })
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          did: DID,
          tokenType: 'refresh_token',
          err: expect.objectContaining({ message: 'refresh revocation failed' })
        })
      )
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          did: DID,
          tokenType: 'access_token',
          err: expect.objectContaining({ message: 'access revocation failed' })
        })
      )
      for (const [entry] of vi.mocked(logger.warn).mock.calls) {
        const serialized = JSON.stringify(entry)
        expect(serialized).not.toContain('oauth-refresh')
        expect(serialized).not.toContain('oauth-access')
      }
      expect(
        await database.getBlueskyAccount({ actorId: 'actor-a' })
      ).toBeNull()
    })

    it('deletes the app-password session at the PDS, then deletes locally', async () => {
      vi.mocked(readStoredBlueskySession).mockResolvedValue({
        type: 'app_password',
        accessJwt: APP_PASSWORD_JWT,
        refreshJwt: 'refresh-token'
      })
      await linkAlice('app_password')

      await unlinkBluesky(database, actor('actor-a'))

      expect(safeRemoteFetch).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://pds.example.net/xrpc/com.atproto.server.deleteSession',
          method: 'POST',
          headers: { Authorization: 'Bearer refresh-token' },
          maxRedirects: 0,
          signal: expect.any(AbortSignal)
        })
      )
      expect(
        await database.getBlueskyAccount({ actorId: 'actor-a' })
      ).toBeNull()
    })

    it('still deletes locally when the revoke throws, and logs it', async () => {
      const request = vi
        .fn()
        .mockRejectedValue(new Error('OAuth revocation answered 500'))
      mockOAuthSession(request)
      await linkAlice('oauth')

      await unlinkBluesky(database, actor('actor-a'))

      expect(
        await database.getBlueskyAccount({ actorId: 'actor-a' })
      ).toBeNull()
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          did: DID,
          err: expect.objectContaining({
            message: 'OAuth revocation answered 500'
          })
        })
      )
    })

    it('still deletes locally when the PDS answers an error status', async () => {
      vi.mocked(readStoredBlueskySession).mockResolvedValue({
        type: 'app_password',
        accessJwt: APP_PASSWORD_JWT,
        refreshJwt: 'refresh-token'
      })
      vi.mocked(safeRemoteFetch).mockResolvedValue(respond(500, {}))
      await linkAlice('app_password')

      await unlinkBluesky(database, actor('actor-a'))

      expect(
        await database.getBlueskyAccount({ actorId: 'actor-a' })
      ).toBeNull()
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ did: DID, err: expect.anything() })
      )
    })

    it('still deletes locally when the revoke never answers', async () => {
      const revokeStarted = deferred()
      const request = vi.fn().mockImplementation(() => {
        revokeStarted.resolve()
        return new Promise(() => {})
      })
      mockOAuthSession(request)
      await linkAlice('oauth')

      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const unlink = unlinkBluesky(database, actor('actor-a'))
        await revokeStarted.promise
        await vi.advanceTimersByTimeAsync(5_000)
        await unlink
      } finally {
        vi.useRealTimers()
      }

      expect(
        await database.getBlueskyAccount({ actorId: 'actor-a' })
      ).toBeNull()
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ did: DID, err: expect.anything() })
      )
    })

    it('does not delete a new session written after a slow OAuth revoke times out', async () => {
      const revokeStarted = deferred()
      const slowRevoke = deferred()
      const request = vi.fn().mockImplementation(() => {
        revokeStarted.resolve()
        return slowRevoke.promise
      })
      // Mirrors OAuthClient.revoke's finally { sessionGetter.delStored(sub) }
      // so reverting to client.revoke deletes the replacement session.
      const revoke = vi.fn(async (did: string) => {
        try {
          await slowRevoke.promise
        } finally {
          await database.deleteBlueskySession({ did })
        }
      })
      mockOAuthSession(request, { revoke })
      await linkAlice('oauth')

      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const unlink = unlinkBluesky(database, actor('actor-a'))
        await revokeStarted.promise
        await vi.advanceTimersByTimeAsync(5_000)
        await unlink
      } finally {
        vi.useRealTimers()
      }

      await database.setBlueskySession({ did: DID, session: 'relinked' })
      slowRevoke.resolve()
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(revoke).not.toHaveBeenCalled()
      expect(await database.getBlueskySession({ did: DID })).toBe('relinked')
    })

    it('logs a late OAuth revocation failure that rejects after the deadline', async () => {
      const revokeStarted = deferred()
      const slowRevoke = deferred()
      const request = vi.fn().mockImplementation(() => {
        revokeStarted.resolve()
        return slowRevoke.promise
      })
      mockOAuthSession(request)
      await linkAlice('oauth')

      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const unlink = unlinkBluesky(database, actor('actor-a'))
        await revokeStarted.promise
        await vi.advanceTimersByTimeAsync(5_000)
        await unlink
      } finally {
        vi.useRealTimers()
      }

      slowRevoke.reject(new Error('late 502 from auth server'))
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          did: DID,
          err: expect.objectContaining({
            message: 'late 502 from auth server'
          })
        })
      )
    })

    it('dispatches on stored session type when it differs from account.authType', async () => {
      vi.mocked(readStoredBlueskySession).mockResolvedValue({
        type: 'app_password',
        accessJwt: APP_PASSWORD_JWT,
        refreshJwt: 'refresh-token'
      })
      await linkAlice('oauth')

      await unlinkBluesky(database, actor('actor-a'))

      expect(safeRemoteFetch).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://pds.example.net/xrpc/com.atproto.server.deleteSession',
          headers: { Authorization: 'Bearer refresh-token' }
        })
      )
      expect(getBlueskyOAuthClient).not.toHaveBeenCalled()
    })

    it('skips revocation when the stored session is move-out or missing', async () => {
      vi.mocked(readStoredBlueskySession).mockResolvedValue({
        type: 'move-out',
        pdsUrl: PDS,
        destDid: 'did:plc:dest',
        handle: 'alice.example.com',
        accessJwt: 'a',
        refreshJwt: 'r',
        importedRev: null,
        switchedAt: null
      })
      await linkAlice('oauth')

      await unlinkBluesky(database, actor('actor-a'))

      expect(safeRemoteFetch).not.toHaveBeenCalled()
      expect(getBlueskyOAuthClient).not.toHaveBeenCalled()
      expect(
        await database.getBlueskyAccount({ actorId: 'actor-a' })
      ).toBeNull()
    })

    it('aborts the app-password deleteSession request at the deadline', async () => {
      vi.mocked(readStoredBlueskySession).mockResolvedValue({
        type: 'app_password',
        accessJwt: APP_PASSWORD_JWT,
        refreshJwt: 'refresh-token'
      })
      const revokeStarted = deferred()
      let capturedSignal: AbortSignal | undefined
      vi.mocked(safeRemoteFetch).mockImplementation(({ signal }) => {
        capturedSignal = signal
        revokeStarted.resolve()
        return new Promise(() => {})
      })
      await linkAlice('app_password')

      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const unlink = unlinkBluesky(database, actor('actor-a'))
        await revokeStarted.promise
        expect(capturedSignal).toBeInstanceOf(AbortSignal)
        expect(capturedSignal?.aborted).toBe(false)
        await vi.advanceTimersByTimeAsync(5_000)
        await unlink
      } finally {
        vi.useRealTimers()
      }

      expect(capturedSignal?.aborted).toBe(true)
    })

    it('does not delete a row replaced by another DID during the revoke wait', async () => {
      const revokeStarted = deferred()
      const slowRevoke = deferred()
      const request = vi.fn().mockImplementation(() => {
        revokeStarted.resolve()
        return slowRevoke.promise
      })
      mockOAuthSession(request)
      await linkAlice('oauth', DID)

      const unlink = unlinkBluesky(database, actor('actor-a'))
      await revokeStarted.promise
      await linkAlice('oauth', 'did:plc:other')
      slowRevoke.resolve()
      await unlink

      expect(
        await database.getBlueskyAccount({ actorId: 'actor-a' })
      ).toMatchObject({ did: 'did:plc:other' })
    })

    it('does not delete a hosted row created during the revoke wait', async () => {
      const revokeStarted = deferred()
      const slowRevoke = deferred()
      const request = vi.fn().mockImplementation(() => {
        revokeStarted.resolve()
        return slowRevoke.promise
      })
      mockOAuthSession(request)
      await linkAlice('oauth', DID)

      const unlink = unlinkBluesky(database, actor('actor-a'))
      await revokeStarted.promise
      await database.deleteBlueskyAccount({ actorId: 'actor-a' })
      await linkAlice('hosted', DID)
      slowRevoke.resolve()
      await unlink

      expect(
        await database.getBlueskyAccount({ actorId: 'actor-a' })
      ).toMatchObject({ did: DID, authType: 'hosted' })
    })

    it('reads a real stored app-password session from the DB before deleting locally', async () => {
      const actualClient = await vi.importActual<
        typeof import('@/lib/services/bluesky/client')
      >('@/lib/services/bluesky/client')
      vi.mocked(getConfig).mockReturnValue({
        host: 'social.example',
        secretPhase: 'test-secret-phase',
        bluesky: { oauthPrivateKeys: [] }
      } as never)
      vi.mocked(readStoredBlueskySession).mockImplementation((...args) =>
        actualClient.readStoredBlueskySession(...args)
      )
      try {
        await linkAlice('app_password')
        await actualClient.writeStoredBlueskySession(database, DID, {
          type: 'app_password',
          accessJwt: APP_PASSWORD_JWT,
          refreshJwt: 'real-stored-refresh'
        })

        await unlinkBluesky(database, actor('actor-a'))

        expect(safeRemoteFetch).toHaveBeenCalledWith(
          expect.objectContaining({
            url: 'https://pds.example.net/xrpc/com.atproto.server.deleteSession',
            method: 'POST',
            headers: { Authorization: 'Bearer real-stored-refresh' }
          })
        )
        expect(
          await database.getBlueskyAccount({ actorId: 'actor-a' })
        ).toBeNull()
        expect(await database.getBlueskySession({ did: DID })).toBeNull()
      } finally {
        vi.mocked(readStoredBlueskySession).mockReset()
      }
    })

    it('reads a real stored OAuth session from the DB before deleting locally', async () => {
      const actualClient = await vi.importActual<
        typeof import('@/lib/services/bluesky/client')
      >('@/lib/services/bluesky/client')
      vi.mocked(getConfig).mockReturnValue({
        host: 'social.example',
        secretPhase: 'test-secret-phase',
        bluesky: { oauthPrivateKeys: [] }
      } as never)
      const request = vi.fn().mockResolvedValue(undefined)
      const fromIssuer = vi.fn().mockResolvedValue({ request })
      const usingLock = vi.fn(
        async (_name: string, fn: () => Promise<unknown>) => fn()
      )
      vi.mocked(getBlueskyOAuthClient).mockReturnValue(
        Promise.resolve({
          runtime: { usingLock },
          serverFactory: { fromIssuer }
        }) as never
      )
      vi.mocked(readStoredBlueskySession).mockImplementation((...args) =>
        actualClient.readStoredBlueskySession(...args)
      )
      try {
        await linkAlice('oauth')
        await actualClient.writeStoredBlueskySession(
          database,
          DID,
          makeOAuthStoredSession({
            accessToken: 'real-oauth-access',
            refreshToken: 'real-oauth-refresh'
          }) as never
        )

        await unlinkBluesky(database, actor('actor-a'))

        expect(request).toHaveBeenNthCalledWith(1, 'revocation', {
          token: 'real-oauth-refresh',
          token_type_hint: 'refresh_token'
        })
        expect(request).toHaveBeenNthCalledWith(2, 'revocation', {
          token: 'real-oauth-access',
          token_type_hint: 'access_token'
        })
        expect(
          await database.getBlueskyAccount({ actorId: 'actor-a' })
        ).toBeNull()
        expect(await database.getBlueskySession({ did: DID })).toBeNull()
      } finally {
        vi.mocked(readStoredBlueskySession).mockReset()
      }
    })
  })
})
