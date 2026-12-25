import bcrypt from 'bcrypt'
import { NextRequest } from 'next/server'
import crypto from 'node:crypto'

import { POST as tokenRoutePost } from '@/app/(nosidebar)/oauth/token/route'
import { createApplication } from '@/app/api/v1/apps/createApplication'
import type { SuccessResponse } from '@/app/api/v1/apps/types'
import {
  type TestDatabase,
  createTestDatabase
} from '@/lib/database/testing/createTestDatabase'

// Every Mastodon client signs in through these grants, and until now nothing
// exercised them: `app/(nosidebar)/oauth/token/route.test.ts` mocks `getAuth`, so
// the whole better-auth OAuth surface was untested. A better-auth 1.7 upgrade
// consequently shipped a green suite while approving consent 500'd on every
// request — the plugin had started writing `oauthConsent.requestedUserInfoClaims`
// and the column did not exist.
//
// So this drives the real better-auth handler end to end against a database
// built from the committed schema dump (on the suite's backend, so PostgreSQL's
// foreign keys are enforced too): sign in, authorize, approve consent,
// exchange the code. Each step's DB writes are what the assertions are really
// about, which is why the flow is followed all the way to an access token
// rather than stopping at the first 200.
//
// The `client_credentials` grant is driven the same way, and for the same
// reason: the 1.7 upgrade moved its scope ceiling to a column nothing wrote, so
// every app token request started coming back `unauthorized_client` with the
// suite still green.
const HOST = 'test.example.com'
const BASE_URL = `https://${HOST}`
const EMAIL = 'oauth-flow@example.com'
const PASSWORD = 'testpassword123'
// The lowest cost bcrypt accepts: fixtures only need a valid hash, and
// bcrypt.compare reads the cost from it (production hashes at 10).
const TEST_BCRYPT_COST = 4
const CLIENT_ID = 'flow-test-client'
const CLIENT_SECRET = 'flow-test-secret'
const REDIRECT_URI = 'https://client.example.com/callback'
const LEGACY_GRANT_TYPES = [
  'authorization_code',
  'client_credentials',
  'refresh_token'
]

const holder = vi.hoisted(() => ({
  testDb: null as TestDatabase | null
}))

vi.mock('@/lib/config', () => ({
  getConfig: () => ({
    host: HOST,
    serviceName: 'Activities.next Test',
    secretPhase: 'test-secret-phrase-that-is-long-enough-1234567890',
    trustedHosts: [],
    auth: { enableCredential: true }
  }),
  getBaseURL: () => BASE_URL
}))

vi.mock('@/lib/database', () => ({
  getKysely: () => holder.testDb?.db,
  getDatabase: () => holder.testDb?.database ?? null
}))

// Mirrors `hashClientSecret` in app/api/v1/apps/createApplication.ts, which is
// what actually populates this column — storing the plaintext would make the
// token exchange fail for a reason that has nothing to do with the flow.
const hashClientSecret = (secret: string) =>
  crypto
    .createHash('sha256')
    .update(secret)
    .digest()
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

describe('OAuth provider token grants', () => {
  const db = () => {
    if (!holder.testDb) throw new Error('The test database is not ready')
    return holder.testDb.db
  }
  let accountId: string
  let actorId: string
  const jar: Record<string, string> = {}

  const absorb = (response: Response) => {
    const header = response.headers.get('set-cookie')
    if (!header) return
    for (const raw of header.split(/,(?=[^;]+?=)/)) {
      const [pair] = raw.split(';')
      const index = pair.indexOf('=')
      jar[pair.slice(0, index).trim()] = pair.slice(index + 1).trim()
    }
  }

  const call = async (path: string, init: RequestInit = {}) => {
    const { getAuth } = await import('@/lib/services/auth/auth')
    const response = await getAuth(BASE_URL).handler(
      new Request(`${BASE_URL}/api/auth${path}`, {
        ...init,
        headers: {
          origin: BASE_URL,
          cookie: Object.entries(jar)
            .map(([name, value]) => `${name}=${value}`)
            .join('; '),
          ...(init.headers as Record<string, string> | undefined)
        }
      })
    )
    absorb(response)
    return {
      status: response.status,
      location: response.headers.get('location'),
      text: await response.text()
    }
  }

  beforeAll(async () => {
    const testDb = createTestDatabase()
    await testDb.prepare()
    await testDb.database.migrate()
    holder.testDb = testDb

    accountId = await testDb.database.createAccount({
      domain: HOST,
      email: EMAIL,
      username: 'oauthflow',
      passwordHash: await bcrypt.hash(PASSWORD, TEST_BCRYPT_COST),
      publicKey: 'test-public-key',
      privateKey: 'test-private-key'
    })
    const actor = await db()
      .selectFrom('actors')
      .select('id')
      .where('accountId', '=', accountId)
      .executeTakeFirst()
    if (!actor?.id) throw new Error('OAuth flow fixture actor was not created')
    actorId = actor.id

    await db()
      .insertInto('oauthClient')
      .values({
        id: crypto.randomUUID(),
        clientId: CLIENT_ID,
        clientSecret: hashClientSecret(CLIENT_SECRET),
        name: 'Flow Test',
        redirectUris: JSON.stringify([REDIRECT_URI]),
        scopes: JSON.stringify(['read', 'write']),
        // The grant list every registration recorded before `refresh_token`
        // was dropped from OAUTH_GRANT_TYPES. Registrations are never
        // rewritten, so the authorization code flow below must keep working
        // for this shape.
        grantTypes: JSON.stringify(LEGACY_GRANT_TYPES),
        type: 'web',
        disabled: false
      })
      .execute()
  })

  afterAll(async () => {
    await holder.testDb?.destroy()
  })

  // The first sign-in, authorize, consent and token exchange for CLIENT_ID. It
  // runs once: the refresh-token check and the second-session check below both
  // read what this flow left in the database.
  describe('authorization code flow', () => {
    type CallResult = Awaited<ReturnType<typeof call>>
    const parseBody = <T>(text: string): T => {
      try {
        return JSON.parse(text) as T
      } catch {
        return {} as T
      }
    }

    let signIn: CallResult
    let authorize: CallResult
    let consent: CallResult
    let code: string | null
    let token: CallResult
    let tokenBody: {
      access_token?: string
      token_type?: string
      scope?: string
    }

    beforeAll(async () => {
      signIn = await call('/sign-in/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: EMAIL, password: PASSWORD })
      })

      // PKCE is mandatory for this provider, so a flow without it never reaches
      // the code path under test.
      const codeVerifier = crypto.randomBytes(32).toString('base64url')
      const codeChallenge = crypto
        .createHash('sha256')
        .update(codeVerifier)
        .digest('base64url')

      authorize = await call(
        `/oauth2/authorize?${new URLSearchParams({
          client_id: CLIENT_ID,
          redirect_uri: REDIRECT_URI,
          response_type: 'code',
          scope: 'read write',
          state: 'state-value',
          code_challenge: codeChallenge,
          code_challenge_method: 'S256'
        })}`,
        { method: 'GET', redirect: 'manual' }
      )

      // AuthorizeCard forwards that signed query back with the approval; without
      // it the consent endpoint answers "missing oauth query".
      const oauthQuery = authorize.location?.slice(
        authorize.location.indexOf('?')
      )
      consent = await call('/oauth2/consent', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          accept: true,
          scope: 'read write',
          oauth_query: oauthQuery
        })
      })

      const consentBody = parseBody<{ url?: string }>(consent.text)
      code = consentBody.url
        ? new URL(consentBody.url).searchParams.get('code')
        : null

      token = await call('/oauth2/token', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          // This client is registered for client_secret_basic.
          authorization: `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: code as string,
          redirect_uri: REDIRECT_URI,
          code_verifier: codeVerifier
        }).toString()
      })
      tokenBody = parseBody(token.text)
    })

    it('issues an access token through authorize, consent and token exchange', async () => {
      expect(signIn.status).toBe(200)

      // Redirects to our own consent screen, carrying better-auth's signed query.
      expect(authorize.status).toBe(302)
      expect(authorize.location).toContain('/oauth/authorize?')

      // The regression this guards: approving consent INSERTs an oauthConsent
      // row, so a column the plugin writes and the schema lacks surfaces here as
      // a 500 and the authorize page falls through to `server_error`.
      expect(consent.status).toBe(200)
      expect(code).toBeTruthy()

      // Writes an oauthAccessToken row, which is the second place a missing
      // plugin column shows up.
      expect(token.status).toBe(200)
      expect(tokenBody.access_token).toBeTruthy()
      expect(tokenBody.token_type).toBe('Bearer')
      expect(tokenBody.scope).toBe('read write')

      // Scoped to this client: the app-token test shares the table, and an
      // unscoped first() returns its client_credentials row (userId null) when
      // that test happens to run first.
      const stored = await db()
        .selectFrom('oauthAccessToken')
        .selectAll()
        .where('clientId', '=', CLIENT_ID)
        .executeTakeFirst()
      expect(stored).toBeDefined()
      expect(stored?.userId).toBe(accountId)
      expect(stored?.referenceId).toBe(actorId)
    })

    it('does not mint a refresh token', async () => {
      // No refresh token: better-auth mints one only for `offline_access`, which
      // this server does not offer, so the `refresh_token` grant is neither
      // advertised nor served (see OAUTH_GRANT_TYPES).
      const refreshTokens = await db()
        .selectFrom('oauthRefreshToken')
        .selectAll()
        .where('clientId', '=', CLIENT_ID)
        .execute()
      expect(refreshTokens).toEqual([])
    })

    it('reuses stored consent for a second session without losing the actor reference', async () => {
      // A new browser session must be able to authorize the same client without
      // losing the actor reference that was bound to the first consent. With an
      // existing consent, better-auth redirects straight to the client with a
      // code; it must not show the consent page again or mint an actor-less token.
      for (const name of Object.keys(jar)) delete jar[name]
      const secondSignIn = await call('/sign-in/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: EMAIL, password: PASSWORD })
      })
      expect(secondSignIn.status).toBe(200)

      const secondCodeVerifier = crypto.randomBytes(32).toString('base64url')
      const secondCodeChallenge = crypto
        .createHash('sha256')
        .update(secondCodeVerifier)
        .digest('base64url')
      const secondAuthorize = await call(
        `/oauth2/authorize?${new URLSearchParams({
          client_id: CLIENT_ID,
          redirect_uri: REDIRECT_URI,
          response_type: 'code',
          scope: 'read write',
          state: 'second-state-value',
          code_challenge: secondCodeChallenge,
          code_challenge_method: 'S256'
        })}`,
        { method: 'GET', redirect: 'manual' }
      )
      expect(secondAuthorize.status).toBe(302)
      expect(secondAuthorize.location).toContain(`${REDIRECT_URI}?`)
      expect(secondAuthorize.location).not.toContain('/oauth/authorize?')

      const secondCode = secondAuthorize.location
        ? new URL(secondAuthorize.location).searchParams.get('code')
        : null
      expect(secondCode).toBeTruthy()

      const secondToken = await call('/oauth2/token', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          authorization: `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: secondCode as string,
          redirect_uri: REDIRECT_URI,
          code_verifier: secondCodeVerifier
        }).toString()
      })
      expect(secondToken.status).toBe(200)

      const tokens = await db()
        .selectFrom('oauthAccessToken')
        .select(['userId', 'referenceId'])
        .where('clientId', '=', CLIENT_ID)
        .execute()
      expect(tokens).toHaveLength(2)
      expect(tokens).toEqual([
        { userId: accountId, referenceId: actorId },
        { userId: accountId, referenceId: actorId }
      ])
    })

    // Signing out deletes the session row, and the access token minted from
    // that session points at it through `oauthAccessToken.sessionId`, a
    // foreign key with no ON DELETE action. PostgreSQL refuses that delete
    // (23503) unless the adapter detaches the token first; the app keeps its
    // token either way. Runs last: it ends the session the tests above use.
    it('signs out a session that minted an access token', async () => {
      const tokensFor = () =>
        db()
          .selectFrom('oauthAccessToken')
          .select(['id', 'sessionId'])
          .where('clientId', '=', CLIENT_ID)
          .orderBy('id')
          .execute()
      const before = await tokensFor()
      const sessionsBefore = await db()
        .selectFrom('sessions')
        .select('id')
        .execute()
      // Not vacuous: the signed-in session minted one of these tokens.
      const sessionIds = new Set(sessionsBefore.map((row) => row.id))
      expect(
        before.filter(
          (row) => row.sessionId !== null && sessionIds.has(row.sessionId)
        ).length
      ).toBeGreaterThan(0)

      const signOut = await call('/sign-out', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}'
      })
      expect(signOut.status).toBe(200)

      const remaining = new Set(
        (await db().selectFrom('sessions').select('id').execute()).map(
          (row) => row.id
        )
      )
      expect(remaining.size).toBe(sessionsBefore.length - 1)
      const [signedOut] = [...sessionIds].filter((id) => !remaining.has(id))
      const after = await tokensFor()
      // Every token survives; only the signed-out session's is detached.
      expect(after).toEqual(
        before.map((row) => ({
          ...row,
          sessionId: row.sessionId === signedOut ? null : row.sessionId
        }))
      )
      expect(before.some((row) => row.sessionId === signedOut)).toBe(true)
    })
  })

  // A Mastodon client asks for an app-level token before any user is involved:
  // Ivory posts `grant_type=client_credentials` with the credentials
  // `POST /api/v1/apps` just handed it, and only then offers to sign a user in.
  // better-auth 1.7 gates that grant on a server-owned `clientCredentialsScopes`
  // ceiling — a column 1.6 did not have and which the registration path has to
  // populate, or the request comes back `400 unauthorized_client` and the client
  // never reaches the sign-in step. So this registers through the real
  // production path rather than inserting a row, because the row that path
  // writes is exactly what the regression was about.
  it('issues an app token for a client registered through /api/v1/apps', async () => {
    const registration = await createApplication({
      client_name: 'Client Credentials Test',
      redirect_uris: 'com.example.app:/request_token/callback',
      scopes: 'read write follow push'
    })
    expect(registration.type).toBe('success')
    const application = registration as SuccessResponse

    const token = await call('/oauth2/token', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        // The production proxy strips `cookie` before forwarding, so this grant
        // is authenticated by the client credentials alone. Sending none also
        // keeps the test independent of the session the flow above left behind.
        cookie: ''
      },
      // The parameters Ivory sends, `redirect_uri` included — it posts the same
      // body it would for an authorization code exchange.
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: application.client_id,
        client_secret: application.client_secret,
        redirect_uri: 'com.example.app:/request_token/callback',
        scope: 'read write follow push'
      }).toString()
    })
    expect(token.status).toBe(200)

    const tokenBody = JSON.parse(token.text) as {
      access_token?: string
      scope?: string
    }
    expect(tokenBody.access_token).toBeTruthy()
    expect(tokenBody.scope).toBe('read write follow push')

    // An app token carries no user, which is what `OAuthAppGuard` reads to tell
    // one apart from a user-delegated token.
    const stored = await db()
      .selectFrom('oauthAccessToken')
      .selectAll()
      .where('clientId', '=', application.client_id)
      .executeTakeFirst()
    expect(stored).toBeDefined()
    expect(stored?.userId ?? null).toBeNull()
  })

  // Registrations made before `refresh_token` left OAUTH_GRANT_TYPES still list
  // it, and clients cache them indefinitely. Such a row must still get an app
  // token, and the token endpoint must refuse the refresh grant as unsupported
  // rather than route it to a handler that can never succeed: this server
  // issues no refresh tokens (better-auth mints one only for `offline_access`,
  // which is not in its scope vocabulary).
  it('serves a legacy registration but refuses the refresh_token grant', async () => {
    const clientId = 'legacy-grant-client'
    const clientSecret = 'legacy-grant-secret'
    await db()
      .insertInto('oauthClient')
      .values({
        id: crypto.randomUUID(),
        clientId,
        clientSecret: hashClientSecret(clientSecret),
        name: 'Legacy Grants',
        redirectUris: JSON.stringify([REDIRECT_URI]),
        scopes: JSON.stringify(['read']),
        clientCredentialsScopes: JSON.stringify(['read']),
        grantTypes: JSON.stringify(LEGACY_GRANT_TYPES),
        responseTypes: JSON.stringify(['code']),
        tokenEndpointAuthMethod: 'client_secret_post',
        disabled: false
      })
      .execute()

    const tokenRequest = (body: Record<string, string>) =>
      call('/oauth2/token', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          cookie: ''
        },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          ...body
        }).toString()
      })

    const appToken = await tokenRequest({
      grant_type: 'client_credentials',
      scope: 'read'
    })
    expect(appToken.status).toBe(200)
    expect(
      (JSON.parse(appToken.text) as { access_token?: string }).access_token
    ).toBeTruthy()

    const refresh = await tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: 'not-a-real-refresh-token'
    })
    expect(refresh.status).toBe(400)
    expect(JSON.parse(refresh.text)).toMatchObject({
      error: 'unsupported_grant_type'
    })
  })
  // The id_token must honour the scopes the user actually approved. The consent
  // screen lets the user untick `email`; userinfo already gated the claim on the
  // granted scope, but `customIdTokenClaims` returned it unconditionally, so an
  // openid-only grant still handed the account address to the relying party.
  describe('id_token email claim', () => {
    const issueIdToken = async ({
      clientId,
      requestedScope,
      approvedScope
    }: {
      clientId: string
      requestedScope: string
      approvedScope: string
    }) => {
      const clientSecret = `${clientId}-secret`
      await db()
        .insertInto('oauthClient')
        .values({
          id: crypto.randomUUID(),
          clientId,
          clientSecret: hashClientSecret(clientSecret),
          name: 'OIDC Flow',
          redirectUris: JSON.stringify([REDIRECT_URI]),
          scopes: JSON.stringify(['openid', 'profile', 'email']),
          grantTypes: JSON.stringify(['authorization_code']),
          type: 'web',
          disabled: false
        })
        .execute()

      for (const name of Object.keys(jar)) delete jar[name]
      const signIn = await call('/sign-in/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: EMAIL, password: PASSWORD })
      })
      expect(signIn.status).toBe(200)

      const codeVerifier = crypto.randomBytes(32).toString('base64url')
      const codeChallenge = crypto
        .createHash('sha256')
        .update(codeVerifier)
        .digest('base64url')
      const authorize = await call(
        `/oauth2/authorize?${new URLSearchParams({
          client_id: clientId,
          redirect_uri: REDIRECT_URI,
          response_type: 'code',
          scope: requestedScope,
          state: 'oidc-state',
          nonce: 'oidc-nonce',
          code_challenge: codeChallenge,
          code_challenge_method: 'S256'
        })}`,
        { method: 'GET', redirect: 'manual' }
      )
      expect(authorize.status).toBe(302)
      const oauthQuery = authorize.location?.slice(
        authorize.location.indexOf('?')
      )
      const consent = await call('/oauth2/consent', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          accept: true,
          scope: approvedScope,
          oauth_query: oauthQuery
        })
      })
      expect(consent.status).toBe(200)
      const consentBody = JSON.parse(consent.text) as { url?: string }
      const code = consentBody.url
        ? new URL(consentBody.url).searchParams.get('code')
        : null
      expect(code).toBeTruthy()

      const token = await call('/oauth2/token', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: code as string,
          redirect_uri: REDIRECT_URI,
          code_verifier: codeVerifier
        }).toString()
      })
      expect(token.status).toBe(200)
      const { id_token: idToken } = JSON.parse(token.text) as {
        id_token?: string
      }
      expect(idToken).toBeTruthy()
      return JSON.parse(
        Buffer.from((idToken as string).split('.')[1], 'base64url').toString()
      ) as Record<string, unknown>
    }

    it('omits email from the id_token when the user did not approve email', async () => {
      const claims = await issueIdToken({
        clientId: 'oidc-openid-only-client',
        requestedScope: 'openid email',
        approvedScope: 'openid'
      })
      expect(claims.sub).toBe(accountId)
      expect(claims).not.toHaveProperty('email')
      expect(claims).not.toHaveProperty('email_verified')
    })

    it('includes email in the id_token when email was approved', async () => {
      const claims = await issueIdToken({
        clientId: 'oidc-email-client',
        requestedScope: 'openid email',
        approvedScope: 'openid email'
      })
      expect(claims.email).toBe(EMAIL)
      expect(claims).toHaveProperty('email_verified')
    })
  })

  describe('POST /oauth/token Basic authentication for client_secret_post clients', () => {
    const basicHeader = (clientId: string, clientSecret: string) => {
      const formEncode = (value: string) =>
        new URLSearchParams({ v: value }).toString().slice(2)
      const encoded = Buffer.from(
        `${formEncode(clientId)}:${formEncode(clientSecret)}`,
        'utf8'
      ).toString('base64')
      return `Basic ${encoded}`
    }

    it('issues a token via Basic auth for an app registered by /api/v1/apps and refuses a wrong secret', async () => {
      const registration = await createApplication({
        client_name: 'Basic Auth Client',
        redirect_uris: 'https://client.example.com/callback',
        scopes: 'read'
      })
      expect(registration.type).toBe('success')
      const app = registration as SuccessResponse

      const okRes = await tokenRoutePost(
        new NextRequest(`${BASE_URL}/oauth/token`, {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            authorization: basicHeader(app.client_id, app.client_secret)
          },
          body: new URLSearchParams({
            grant_type: 'client_credentials',
            scope: 'read'
          }).toString()
        })
      )
      expect(okRes.status).toBe(200)
      expect(okRes.headers.get('Cache-Control')).toBe('no-store')
      const okBody = (await okRes.json()) as {
        access_token?: string
        scope?: string
      }
      expect(okBody.access_token).toBeTruthy()
      expect(okBody.scope).toBe('read')

      const badRes = await tokenRoutePost(
        new NextRequest(`${BASE_URL}/oauth/token`, {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            authorization: basicHeader(
              app.client_id,
              `${app.client_secret}-wrong`
            )
          },
          body: new URLSearchParams({
            grant_type: 'client_credentials',
            scope: 'read'
          }).toString()
        })
      )
      expect(badRes.status).toBe(401)
      expect(badRes.headers.get('WWW-Authenticate')).toMatch(
        /^Basic realm=".+"$/
      )
      await expect(badRes.json()).resolves.toMatchObject({
        error: 'invalid_client'
      })
    })

    it('issues a token via Basic auth when client_id and client_secret contain :, %, +, and non-ASCII characters', async () => {
      const clientId = 'basic:id%20+test'
      const clientSecret = 'sec:ret%25+café'
      await db()
        .insertInto('oauthClient')
        .values({
          id: crypto.randomUUID(),
          clientId,
          clientSecret: hashClientSecret(clientSecret),
          name: 'Encoded Basic Client',
          redirectUris: JSON.stringify([REDIRECT_URI]),
          scopes: JSON.stringify(['read']),
          clientCredentialsScopes: JSON.stringify(['read']),
          grantTypes: JSON.stringify(['client_credentials']),
          responseTypes: JSON.stringify(['code']),
          tokenEndpointAuthMethod: 'client_secret_post',
          disabled: false
        })
        .execute()

      const res = await tokenRoutePost(
        new NextRequest(`${BASE_URL}/oauth/token`, {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            authorization: basicHeader(clientId, clientSecret)
          },
          body: new URLSearchParams({
            grant_type: 'client_credentials',
            scope: 'read'
          }).toString()
        })
      )
      expect(res.status).toBe(200)
      const body = (await res.json()) as { access_token?: string }
      expect(body.access_token).toBeTruthy()
    })
  })
})
