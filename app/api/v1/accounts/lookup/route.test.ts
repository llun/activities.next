/** @vitest-size medium */
import { NextRequest } from 'next/server'

import {
  SEARCH_RESOLVE_LIMIT,
  checkSearchResolveRateLimit,
  resetSearchResolveRateLimitForTests
} from '@/app/api/v2/search/rateLimit'
import { resetRefreshRemoteActorStateForTesting } from '@/lib/services/actors/refreshRemoteActor'
import type { Actor } from '@/lib/types/domain/actor'
import type { Account as MastodonAccount } from '@/lib/types/mastodon/account'

import { GET as routeGet } from './route'

const GET = (req: NextRequest) => routeGet(req, { params: Promise.resolve({}) })

const mockGetActorFromUsername = vi.fn()
const mockGetActorFromId = vi.fn()
const mockGetMastodonActorFromId = vi.fn()
const mockGetWebfingerSelf = vi.fn()
const mockRecordActorIfNeeded = vi.fn()
const mockGetServerSession = vi.fn()
const mockGetAllServerSettings = vi.fn()
const mockStoredToken = vi.fn()
const mockResolveBlueskyProfile = vi.fn()
const oauthActor = {
  id: 'https://llun.test/users/oauth-user',
  username: 'oauth-user',
  domain: 'llun.test',
  followersUrl: 'https://llun.test/users/oauth-user/followers',
  inboxUrl: 'https://llun.test/users/oauth-user/inbox',
  sharedInboxUrl: 'https://llun.test/inbox',
  followingCount: 0,
  followersCount: 0,
  statusCount: 0,
  lastStatusAt: null,
  createdAt: 1,
  publicKey: 'public-key',
  updatedAt: 1,
  // A token's actor is a local profile of the account it was issued to.
  account: {
    id: 'oauth-account',
    email: 'oauth-account@llun.test',
    emailVerified: true,
    createdAt: 1,
    updatedAt: 1
  }
}

vi.mock('@/lib/database', () => ({
  getDatabase: () => ({
    getOAuthAccessTokenByHash: () => mockStoredToken(),
    getActorFromUsername: mockGetActorFromUsername,
    getActorFromId: mockGetActorFromId,
    getMastodonActorFromId: mockGetMastodonActorFromId,
    // No merge row: no actor here has a Bluesky account merged in.
    getBlueskyOwnerActorId: async ({ actorId }: { actorId: string }) => actorId,
    // No hosted repo: no Bluesky account here is hosted on this server.
    getPdsRepo: async () => null,
    getPdsRepoStatusActor: async () => null,
    // Read by the served-domain check through the server-settings resolver.
    getAllServerSettings: mockGetAllServerSettings
  })
}))

vi.mock('@/lib/config', () => ({
  getBaseURL: () => 'https://llun.test',
  getConfig: () => ({ host: 'llun.test', trustedHosts: ['custom.llun.test'] })
}))

vi.mock('better-auth/oauth2', () => ({
  verifyBearerToken: vi.fn()
}))

vi.mock('@/lib/activities/getWebfingerSelf', () => ({
  getWebfingerSelf: (...args: unknown[]) => mockGetWebfingerSelf(...args)
}))

vi.mock('@/lib/actions/utils', () => ({
  recordActorIfNeeded: (...args: unknown[]) => mockRecordActorIfNeeded(...args)
}))

vi.mock('@/lib/services/bluesky/profiles', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveBlueskyProfile: (...args: unknown[]) =>
    mockResolveBlueskyProfile(...args)
}))

vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockGetServerSession()
}))

// A session viewer is resolved to an ACTOR and state-checked, not trusted for
// merely having a session — so these tests have to supply one.
const mockGetActorFromSession = vi.fn()
vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: (...args: unknown[]) => mockGetActorFromSession(...args)
}))

const sessionViewer = {
  id: 'https://llun.test/users/viewer',
  username: 'viewer',
  domain: 'llun.test',
  account: {
    id: 'account-viewer',
    email: 'user@llun.test',
    verificationCode: '',
    emailVerified: true,
    twoFactorEnabled: false,
    createdAt: 1,
    updatedAt: 1
  }
}

describe('GET /api/v1/accounts/lookup', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetActorFromId.mockReset()
    mockGetActorFromId.mockResolvedValue(null)
    mockGetActorFromUsername.mockReset()
    resetRefreshRemoteActorStateForTesting()
    mockGetAllServerSettings.mockReset()
    mockGetAllServerSettings.mockResolvedValue([])
    mockGetServerSession.mockResolvedValue(null)
    mockGetActorFromSession.mockResolvedValue(null)
    mockStoredToken.mockResolvedValue(null)
  })

  it('uses the normalized username for @user local lookup', async () => {
    const actor = { id: 'https://llun.test/users/test1' }
    const account = { id: 'test1', username: 'test1', acct: 'test1' }
    mockGetActorFromUsername.mockResolvedValue(actor)
    mockGetMastodonActorFromId.mockResolvedValue(account)

    const response = await GET(
      new NextRequest('https://llun.test/api/v1/accounts/lookup?acct=@test1')
    )

    expect(response.status).toBe(200)
    expect(mockGetActorFromUsername).toHaveBeenCalledWith({
      username: 'test1',
      domain: 'llun.test'
    })
  })

  it('uses headerHost for local lookup when handle has no domain', async () => {
    const actor = { id: 'https://custom.llun.test/users/null' }
    const account = { id: 'null', username: 'null', acct: 'null' }
    mockGetActorFromUsername.mockResolvedValue(actor)
    mockGetMastodonActorFromId.mockResolvedValue(account)

    const response = await GET(
      new NextRequest(
        'https://custom.llun.test/api/v1/accounts/lookup?acct=null',
        {
          headers: { host: 'custom.llun.test' }
        }
      )
    )

    expect(response.status).toBe(200)
    expect(mockGetActorFromUsername).toHaveBeenCalledWith({
      username: 'null',
      domain: 'custom.llun.test'
    })
  })

  it('returns the current account for a replaced handle and its immutable actor URL', async () => {
    const actor = {
      id: 'https://old.example/users/original',
      username: 'current-name',
      domain: 'llun.test',
      privateKey: 'private-key',
      account: { id: 'account-id' }
    }
    const account = {
      id: 'current-public-id',
      username: 'current-name',
      acct: 'current-name',
      url: actor.id
    }
    mockGetActorFromUsername.mockResolvedValue(actor)
    mockGetMastodonActorFromId.mockResolvedValue(account)

    const oldHandleResponse = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/lookup?acct=original%40old.example'
      )
    )

    expect(oldHandleResponse.status).toBe(200)
    expect(await oldHandleResponse.json()).toMatchObject({
      username: 'current-name'
    })
    expect(mockGetActorFromUsername).toHaveBeenCalledWith({
      username: 'original',
      domain: 'old.example'
    })

    mockGetActorFromUsername.mockReset()
    mockGetActorFromId.mockResolvedValue(actor)

    const actorUrlResponse = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/lookup?acct=https%3A%2F%2Fold.example%2Fusers%2Foriginal'
      )
    )

    expect(actorUrlResponse.status).toBe(200)
    expect(await actorUrlResponse.json()).toMatchObject({
      username: 'current-name'
    })
    expect(mockGetActorFromId).toHaveBeenCalledWith({ id: actor.id })
    expect(mockGetActorFromUsername).not.toHaveBeenCalled()
  })

  it('resolves lookup when acct is an ActivityPub actor URL', async () => {
    const actor = { id: 'https://llun.test/users/test1' }
    const account = { id: 'test1', username: 'test1', acct: 'test1' }
    mockGetActorFromUsername.mockResolvedValue(actor)
    mockGetMastodonActorFromId.mockResolvedValue(account)

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/lookup?acct=https%3A%2F%2Fllun.test%2Fusers%2Ftest1'
      )
    )

    expect(response.status).toBe(200)
    expect(mockGetActorFromUsername).toHaveBeenCalledWith({
      username: 'test1',
      domain: 'llun.test'
    })
  })

  it('resolves lookup when acct is a profile URL', async () => {
    const actor = { id: 'https://llun.test/users/test1' }
    const account = { id: 'test1', username: 'test1', acct: 'test1' }
    mockGetActorFromUsername.mockResolvedValue(actor)
    mockGetMastodonActorFromId.mockResolvedValue(account)

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/lookup?acct=https%3A%2F%2Fllun.test%2F%40test1'
      )
    )

    expect(response.status).toBe(200)
    expect(mockGetActorFromUsername).toHaveBeenCalledWith({
      username: 'test1',
      domain: 'llun.test'
    })
  })

  it('returns 400 when acct is a non-account URL', async () => {
    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/lookup?acct=https%3A%2F%2Fllun.test%2Fusers%2Ftest1%2Fstatuses%2F123'
      )
    )

    expect(response.status).toBe(400)
    expect(mockGetActorFromUsername).not.toHaveBeenCalled()
  })

  it('does not remotely resolve handles for trusted instance domains', async () => {
    mockGetActorFromUsername.mockResolvedValue(null)
    mockStoredToken.mockResolvedValue({
      expiresAt: Date.now() + 60_000,
      referenceId: 'https://llun.test/users/oauth-user',
      scopes: 'read'
    })
    mockGetActorFromId.mockResolvedValue(oauthActor)

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/lookup?acct=missing@custom.llun.test&resolve=true',
        { headers: { Authorization: 'Bearer read-accounts-token' } }
      )
    )

    expect(response.status).toBe(404)
    expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
  })

  // `federation.allowActorDomains` is not "our domains": in allowlist mode
  // the admin form lists remote servers there, so an unknown handle on one is
  // still resolved remotely.
  it('remotely resolves handles on a remote server in allowActorDomains', async () => {
    mockGetAllServerSettings.mockResolvedValue([
      {
        key: 'federation.allowActorDomains',
        value: ['llun.test', 'mastodon.example']
      }
    ])
    mockGetActorFromUsername.mockResolvedValue(null)
    mockGetWebfingerSelf.mockResolvedValue(null)
    mockStoredToken.mockResolvedValue({
      expiresAt: Date.now() + 60_000,
      referenceId: 'https://llun.test/users/oauth-user',
      scopes: 'read'
    })
    mockGetActorFromId.mockResolvedValue(oauthActor)

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/lookup?acct=missing@mastodon.example&resolve=true',
        { headers: { Authorization: 'Bearer read-accounts-token' } }
      )
    )

    expect(response.status).toBe(404)
    expect(mockGetWebfingerSelf).toHaveBeenCalledWith({
      account: 'missing@mastodon.example'
    })
  })

  it('rejects handles with more than one username/domain separator', async () => {
    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/lookup?acct=user@host@domain'
      )
    )

    expect(response.status).toBe(400)
    expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
  })

  it('does not remotely resolve unauthenticated lookup requests', async () => {
    mockGetActorFromUsername.mockResolvedValue(null)
    mockGetWebfingerSelf.mockResolvedValue('https://remote.test/users/person')
    mockRecordActorIfNeeded.mockResolvedValue({
      id: 'https://remote.test/users/person'
    })

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/lookup?acct=person@remote.test&resolve=true'
      )
    )

    expect(response.status).toBe(404)
    expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
  })

  it('does not remotely resolve for a token whose account is unconfirmed', async () => {
    // `OptionalOAuthGuard` downgrades an unconfirmed token to the anonymous
    // path — it still INVOKES the handler, with `currentActor: null`. This
    // route's authorization flag is set from that actor, never from the fact
    // that the handler ran: reading the invocation let an account nobody has
    // verified make this instance issue WebFinger lookups and signed remote
    // fetches at addresses of its choosing. `POST /api/v1/apps` is
    // unauthenticated and registration hands out a token, so that is reachable
    // by an anonymous party.
    mockGetActorFromUsername.mockResolvedValue(null)
    mockStoredToken.mockResolvedValue({
      expiresAt: Date.now() + 60_000,
      referenceId: 'https://llun.test/users/oauth-user',
      scopes: 'read'
    })
    mockGetActorFromId.mockResolvedValue({
      ...oauthActor,
      account: {
        id: 'account-1',
        email: 'pending@llun.test',
        verificationCode: 'pending-confirmation-code',
        twoFactorEnabled: false,
        createdAt: 1,
        updatedAt: 1
      }
    })
    mockGetWebfingerSelf.mockResolvedValue('https://remote.test/users/person')

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/lookup?acct=person@remote.test&resolve=true',
        { headers: { Authorization: 'Bearer unconfirmed-token' } }
      )
    )

    // Answered exactly as an anonymous request is, and — the assertion that
    // matters — no outbound federation was triggered. A status-only assertion
    // would not distinguish the fix.
    expect(response.status).toBe(404)
    expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
  })

  it('allows bearer tokens with read scope to remotely resolve accounts', async () => {
    const actor = { id: 'https://remote.test/users/person' }
    const account = {
      id: 'person',
      username: 'person',
      acct: 'person@remote.test'
    }
    mockGetActorFromUsername.mockResolvedValue(null)
    mockStoredToken.mockResolvedValue({
      expiresAt: Date.now() + 60_000,
      referenceId: 'https://llun.test/users/oauth-user',
      scopes: 'read'
    })
    mockGetActorFromId.mockResolvedValue(oauthActor)
    mockGetWebfingerSelf.mockResolvedValue('https://remote.test/users/person')
    mockRecordActorIfNeeded.mockResolvedValue(actor)
    mockGetMastodonActorFromId.mockResolvedValue(account)

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/lookup?acct=person@remote.test&resolve=true',
        { headers: { Authorization: 'Bearer read-accounts-token' } }
      )
    )

    expect(response.status).toBe(200)
    expect(mockGetWebfingerSelf).toHaveBeenCalledWith({
      account: 'person@remote.test'
    })
    expect(mockGetServerSession).not.toHaveBeenCalled()
    expect(await response.json()).toEqual(account)
  })

  it('allows bearer tokens with read:accounts scope to remotely resolve accounts', async () => {
    const actor = { id: 'https://remote.test/users/person' }
    const account = {
      id: 'person',
      username: 'person',
      acct: 'person@remote.test'
    }
    mockGetActorFromUsername.mockResolvedValue(null)
    mockStoredToken.mockResolvedValue({
      expiresAt: Date.now() + 60_000,
      referenceId: 'https://llun.test/users/oauth-user',
      scopes: 'read:accounts'
    })
    mockGetActorFromId.mockResolvedValue(oauthActor)
    mockGetWebfingerSelf.mockResolvedValue('https://remote.test/users/person')
    mockRecordActorIfNeeded.mockResolvedValue(actor)
    mockGetMastodonActorFromId.mockResolvedValue(account)

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/lookup?acct=person@remote.test&resolve=true',
        { headers: { Authorization: 'Bearer read-accounts-token' } }
      )
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(account)
  })

  it('does not remotely resolve for a session whose account is unconfirmed', async () => {
    // A session is not re-validated after it is created, so a cohort account
    // that signs in and then re-points its own address — which makes it
    // pending — kept driving outbound WebFinger and signed remote fetches here
    // through the session it already held. The bearer branch withholds exactly
    // that capability from a pending account; this branch has to agree.
    mockGetActorFromUsername.mockResolvedValue(null)
    mockGetServerSession.mockResolvedValue({
      user: { email: 'user@llun.test' }
    })
    mockGetActorFromSession.mockResolvedValue({
      ...sessionViewer,
      account: {
        ...sessionViewer.account,
        verificationCode: 'pending-confirmation-code',
        emailVerified: false
      }
    })
    mockGetWebfingerSelf.mockResolvedValue('https://remote.test/users/person')

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/lookup?acct=person@remote.test&resolve=true'
      )
    )

    expect(response.status).toBe(404)
    expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
  })

  it('does not remotely resolve for a session whose actor is suspended', async () => {
    mockGetActorFromUsername.mockResolvedValue(null)
    mockGetServerSession.mockResolvedValue({
      user: { email: 'user@llun.test' }
    })
    mockGetActorFromSession.mockResolvedValue({
      ...sessionViewer,
      suspendedAt: Date.now()
    })
    mockGetWebfingerSelf.mockResolvedValue('https://remote.test/users/person')

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/lookup?acct=person@remote.test&resolve=true'
      )
    )

    expect(response.status).toBe(404)
    expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
  })

  it('refreshes a known remote actor for session viewers before serialization', async () => {
    const storedActor = {
      id: 'https://remote.test/users/person',
      account: null,
      privateKey: ''
    }
    const refreshedActor = { ...storedActor, name: 'Fresh Person' }
    const account = {
      id: 'person',
      username: 'person',
      acct: 'person@remote.test'
    }
    mockGetActorFromUsername.mockResolvedValue(storedActor)
    mockGetServerSession.mockResolvedValue({
      user: { email: 'user@llun.test' }
    })
    mockGetActorFromSession.mockResolvedValue(sessionViewer)
    mockRecordActorIfNeeded.mockResolvedValue(refreshedActor)
    mockGetMastodonActorFromId.mockResolvedValue(account)

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/lookup?acct=person@remote.test'
      )
    )

    expect(response.status).toBe(200)
    expect(mockRecordActorIfNeeded).toHaveBeenCalledWith({
      actorId: storedActor.id,
      database: expect.anything(),
      signingActor: expect.objectContaining({
        id: 'https://llun.test/users/viewer'
      })
    })
    // No webfinger needed for a known actor.
    expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
  })

  it('refreshes a known remote actor for bearer viewers with read scope', async () => {
    const storedActor = {
      id: 'https://remote.test/users/person',
      account: null,
      privateKey: ''
    }
    const account = {
      id: 'person',
      username: 'person',
      acct: 'person@remote.test'
    }
    mockGetActorFromUsername.mockResolvedValue(storedActor)
    mockStoredToken.mockResolvedValue({
      expiresAt: Date.now() + 60_000,
      referenceId: 'https://llun.test/users/oauth-user',
      scopes: 'read'
    })
    mockGetActorFromId.mockResolvedValue(oauthActor)
    mockRecordActorIfNeeded.mockResolvedValue(storedActor)
    mockGetMastodonActorFromId.mockResolvedValue(account)

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/lookup?acct=person@remote.test',
        { headers: { Authorization: 'Bearer read-token' } }
      )
    )

    expect(response.status).toBe(200)
    expect(mockRecordActorIfNeeded).toHaveBeenCalledWith({
      actorId: storedActor.id,
      database: expect.anything(),
      signingActor: expect.objectContaining({
        id: 'https://llun.test/users/oauth-user'
      })
    })
  })

  it('serves a known remote actor to anonymous viewers without refreshing', async () => {
    const storedActor = {
      id: 'https://remote.test/users/person',
      account: null,
      privateKey: ''
    }
    const account = {
      id: 'person',
      username: 'person',
      acct: 'person@remote.test'
    }
    mockGetActorFromUsername.mockResolvedValue(storedActor)
    mockGetMastodonActorFromId.mockResolvedValue(account)

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/lookup?acct=person@remote.test'
      )
    )

    expect(response.status).toBe(200)
    expect(mockRecordActorIfNeeded).not.toHaveBeenCalled()
  })

  it('does not refresh account-backed local actors', async () => {
    const localActor = {
      id: 'https://llun.test/users/test1',
      account: { id: 'account-id' },
      privateKey: 'private-key'
    }
    const account = { id: 'test1', username: 'test1', acct: 'test1' }
    mockGetActorFromUsername.mockResolvedValue(localActor)
    mockGetServerSession.mockResolvedValue({
      user: { email: 'user@llun.test' }
    })
    mockGetActorFromSession.mockResolvedValue(sessionViewer)
    mockGetMastodonActorFromId.mockResolvedValue(account)

    const response = await GET(
      new NextRequest('https://llun.test/api/v1/accounts/lookup?acct=test1')
    )

    expect(response.status).toBe(200)
    expect(mockRecordActorIfNeeded).not.toHaveBeenCalled()
    // Internal actors skip the auth check entirely.
    expect(mockGetServerSession).not.toHaveBeenCalled()
  })

  it('serves the stored actor when the refresh fails', async () => {
    const storedActor = {
      id: 'https://remote.test/users/person',
      account: null,
      privateKey: ''
    }
    const account = {
      id: 'person',
      username: 'person',
      acct: 'person@remote.test'
    }
    mockGetActorFromUsername.mockResolvedValue(storedActor)
    mockGetServerSession.mockResolvedValue({
      user: { email: 'user@llun.test' }
    })
    mockGetActorFromSession.mockResolvedValue(sessionViewer)
    mockRecordActorIfNeeded.mockRejectedValue(new Error('remote down'))
    mockGetMastodonActorFromId.mockResolvedValue(account)

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/lookup?acct=person@remote.test'
      )
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(account)
  })

  it('serves a stored actor when an invalid bearer token is sent (matching Mastodon)', async () => {
    const storedActor = {
      id: 'https://remote.test/users/person',
      account: null,
      privateKey: ''
    }
    mockGetActorFromUsername.mockResolvedValue(storedActor)
    mockGetMastodonActorFromId.mockResolvedValue({
      id: 'https://remote.test/users/person',
      username: 'person',
      acct: 'person@remote.test',
      url: 'https://remote.test/users/person'
    } as MastodonAccount)
    // Default mockStoredToken (null) makes any presented bearer invalid.

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/lookup?acct=person@remote.test',
        { headers: { Authorization: 'Bearer expired-token' } }
      )
    )

    expect(response.status).toBe(200)
    expect(mockGetActorFromUsername).toHaveBeenCalled()
  })

  it('refuses remote resolution with 404 for bearer tokens with insufficient scope', async () => {
    mockGetActorFromUsername.mockResolvedValue(null)
    mockStoredToken.mockResolvedValue({
      expiresAt: Date.now() + 60_000,
      referenceId: 'https://llun.test/users/oauth-user',
      scopes: 'write'
    })

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/lookup?acct=person@remote.test&resolve=true',
        { headers: { Authorization: 'Bearer write-token' } }
      )
    )

    expect(response.status).toBe(404)
    expect(mockGetServerSession).not.toHaveBeenCalled()
    expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
  })

  it('rejects a suspended actor with 403 even for stored lookups', async () => {
    mockGetActorFromUsername.mockResolvedValue({
      id: 'https://remote.test/users/person',
      account: null,
      privateKey: ''
    })
    mockStoredToken.mockResolvedValue({
      expiresAt: Date.now() + 60_000,
      referenceId: 'https://llun.test/users/suspended-user',
      scopes: 'read'
    })
    mockGetActorFromId.mockResolvedValue({
      ...oauthActor,
      id: 'https://llun.test/users/suspended-user',
      suspendedAt: Date.now(),
      account: {
        id: 'account-suspended',
        email: 'suspended@llun.test',
        createdAt: 1,
        updatedAt: 1
      }
    } as unknown as Actor)

    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/accounts/lookup?acct=person@remote.test',
        { headers: { Authorization: 'Bearer suspended-token' } }
      )
    )

    expect(response.status).toBe(403)
  })

  describe('Bluesky accounts', () => {
    const blueskyActor = {
      id: 'https://bsky.app/profile/did:plc:abcdefghijklmnopqrstuvwx',
      username: 'river.bsky.social',
      domain: 'bsky.app',
      account: null,
      privateKey: ''
    }
    const account = {
      id: 'river',
      username: 'river.bsky.social',
      acct: 'river.bsky.social@bsky.app'
    }
    const signIn = () => {
      mockGetServerSession.mockResolvedValue({
        user: { email: 'user@llun.test' }
      })
      mockGetActorFromSession.mockResolvedValue(sessionViewer)
    }

    it('finds a stored handle@bsky.app without contacting anyone', async () => {
      mockGetActorFromUsername.mockResolvedValue(blueskyActor)
      mockRecordActorIfNeeded.mockResolvedValue(blueskyActor)
      mockGetMastodonActorFromId.mockResolvedValue(account)
      signIn()

      const response = await GET(
        new NextRequest(
          'https://llun.test/api/v1/accounts/lookup?acct=river.bsky.social@bsky.app&resolve=true'
        )
      )

      expect(response.status).toBe(200)
      expect(mockGetActorFromUsername).toHaveBeenCalledWith({
        username: 'river.bsky.social',
        domain: 'bsky.app'
      })
      expect(mockResolveBlueskyProfile).not.toHaveBeenCalled()
      expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
      expect(await response.json()).toMatchObject({
        acct: 'river.bsky.social@bsky.app'
      })
    })

    it.each([
      'river.bsky.social@bsky.app',
      'https://bsky.app/profile/river.bsky.social'
    ])(
      'resolves an unknown %s through the viewer linked account',
      async (acct) => {
        mockGetActorFromUsername.mockResolvedValue(null)
        mockResolveBlueskyProfile.mockResolvedValue(blueskyActor.id)
        mockGetActorFromId.mockImplementation(async ({ id }) =>
          id === blueskyActor.id ? blueskyActor : null
        )
        mockGetMastodonActorFromId.mockResolvedValue(account)
        signIn()

        const response = await GET(
          new NextRequest(
            `https://llun.test/api/v1/accounts/lookup?acct=${encodeURIComponent(acct)}&resolve=true`
          )
        )

        expect(response.status).toBe(200)
        expect(mockResolveBlueskyProfile).toHaveBeenCalledWith(
          expect.anything(),
          sessionViewer,
          acct
        )
        expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
      }
    )

    it('does not show a stored Bluesky account to a signed-out viewer', async () => {
      mockGetActorFromUsername.mockResolvedValue(blueskyActor)
      mockGetMastodonActorFromId.mockResolvedValue(account)

      const response = await GET(
        new NextRequest(
          'https://llun.test/api/v1/accounts/lookup?acct=river.bsky.social@bsky.app'
        )
      )

      expect(response.status).toBe(404)
      expect(mockGetMastodonActorFromId).not.toHaveBeenCalled()
    })

    it('counts AppView resolves against the search resolve limit', async () => {
      resetSearchResolveRateLimitForTests()
      for (let i = 0; i < SEARCH_RESOLVE_LIMIT; i++) {
        checkSearchResolveRateLimit(sessionViewer.id)
      }
      mockGetActorFromUsername.mockResolvedValue(null)
      mockResolveBlueskyProfile.mockResolvedValue(blueskyActor.id)
      signIn()

      const response = await GET(
        new NextRequest(
          'https://llun.test/api/v1/accounts/lookup?acct=river.bsky.social@bsky.app&resolve=true'
        )
      )
      resetSearchResolveRateLimitForTests()

      expect(response.status).toBe(429)
      expect(response.headers.get('Retry-After')).toBeTruthy()
      expect(mockResolveBlueskyProfile).not.toHaveBeenCalled()
    })

    it('answers 404 for an unknown Bluesky handle when signed out', async () => {
      mockGetActorFromUsername.mockResolvedValue(null)

      const response = await GET(
        new NextRequest(
          'https://llun.test/api/v1/accounts/lookup?acct=river.bsky.social@bsky.app&resolve=true'
        )
      )

      expect(response.status).toBe(404)
      expect(mockResolveBlueskyProfile).not.toHaveBeenCalled()
      expect(mockGetWebfingerSelf).not.toHaveBeenCalled()
    })
  })
})
