import crypto from 'node:crypto'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { logger } from '@/lib/utils/logger'

import { createAppPassword, verifyAppPassword } from './appPasswords'
import { pruneExpiredPdsSessions } from './retention'
import {
  PDS_ACCESS_TOKEN_TTL_SECONDS,
  PDS_REFRESH_GRACE_MS,
  PDS_REFRESH_TOKEN_TTL_SECONDS,
  createPdsSession,
  deletePdsSession,
  refreshPdsSession,
  verifyPdsAccessToken,
  verifyPdsRefreshToken
} from './sessions'

vi.mock('@/lib/services/auth/passwordHash', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/services/auth/passwordHash')>()
  const bcrypt = (await import('bcrypt')).default
  return {
    ...actual,
    hashPassword: (password: string) => bcrypt.hash(password, 4)
  }
})

const PDS_HOSTNAME = `pds.${TEST_DOMAIN}`
const AUD = `did:web:${PDS_HOSTNAME}`
const OPTIONS = { domain: TEST_DOMAIN }

// Generated per run: tests never carry a real secret.
const sessionKey = (kid: string) => ({
  kid,
  secret: crypto.randomBytes(32).toString('base64')
})
const setSessionKeys = (keys: Array<{ kid: string; secret: string }>) => {
  process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS = JSON.stringify(keys)
}
const setPds = (enabled = true) => {
  process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
    [TEST_DOMAIN]: { enabled, hostname: PDS_HOSTNAME }
  })
}

const decodePart = (token: string, index: 0 | 1) =>
  JSON.parse(Buffer.from(token.split('.')[index], 'base64url').toString())

// A token signed with a real session key, for claims the service never issues.
const signWith = (
  key: { kid: string; secret: string },
  header: Record<string, unknown>,
  claims: Record<string, unknown>
) => {
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64url')
  const input = `${encode({ alg: 'HS256', kid: key.kid, ...header })}.${encode(claims)}`
  const signature = crypto
    .createHmac('sha256', Buffer.from(key.secret, 'base64'))
    .update(input)
    .digest('base64url')
  return `${input}.${signature}`
}

const expectCode = async (promise: Promise<unknown>, code: string) => {
  await expect(promise).rejects.toMatchObject({ code })
}

describe('PDS app sessions', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  const originalPdsEnv = process.env.ACTIVITIES_BLUESKY_PDS
  const originalSessionKeys = process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS
  const k1 = sessionKey('k1')

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
  })

  beforeEach(() => {
    setPds()
    setSessionKeys([k1])
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  afterAll(async () => {
    for (const [name, value] of [
      ['ACTIVITIES_BLUESKY_PDS', originalPdsEnv],
      ['ACTIVITIES_BLUESKY_PDS_SESSION_KEYS', originalSessionKeys]
    ] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await testDb.destroy()
  })

  // A hosted account with an app password, signed in once.
  const signIn = async (username: string, privileged = false) => {
    await database.createAccount({
      email: `${username}@${TEST_DOMAIN}`,
      username,
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: `priv-${username}`,
      publicKey: `pub-${username}`
    })
    const actor = await database.getActorFromUsername({
      username,
      domain: TEST_DOMAIN
    })
    if (!actor) throw new Error(`Missing actor ${username}`)
    const did = `did:plc:${username}`
    await database.createPdsRepo({
      did,
      actorId: actor.id,
      domain: TEST_DOMAIN,
      signingKey: `v1:key-${username}`,
      signingKeyDid: `did:key:zQ3sh${username}`,
      status: 'active'
    })
    const { password } = await createAppPassword({
      database,
      did,
      name: 'Phone',
      privileged
    })
    const appPassword = (await verifyAppPassword({ database, did, password }))!
    const tokens = await createPdsSession({
      database,
      domain: TEST_DOMAIN,
      appPassword
    })
    return { actor, did, appPassword, tokens }
  }

  it('issues tokens from the app password row and the domain, with the claims apps read', async () => {
    const { did, appPassword, tokens } = await signIn('session-roundtrip', true)

    expect(decodePart(tokens.accessJwt, 0)).toEqual({
      alg: 'HS256',
      typ: 'at+jwt',
      kid: 'k1'
    })
    const access = decodePart(tokens.accessJwt, 1)
    expect(access).toMatchObject({
      scope: 'com.atproto.appPassPrivileged',
      sub: did,
      aud: AUD,
      sid: tokens.sid
    })
    expect(access.exp - access.iat).toBe(PDS_ACCESS_TOKEN_TTL_SECONDS)
    expect(decodePart(tokens.refreshJwt, 0).typ).toBe('refresh+jwt')
    const refresh = decodePart(tokens.refreshJwt, 1)
    expect(refresh).toMatchObject({ scope: 'com.atproto.refresh', aud: AUD })
    expect(refresh.exp - refresh.iat).toBe(PDS_REFRESH_TOKEN_TTL_SECONDS)

    const session = await database.getPdsSession({ id: tokens.sid })
    expect(session).toMatchObject({
      did,
      appPasswordId: appPassword.id,
      currentRefreshJti: refresh.jti,
      expiresAt: refresh.exp * 1000
    })
    const [listed] = await database.listPdsAppPasswords({ did })
    expect(listed.lastUsedAt).not.toBeNull()

    await expect(
      verifyPdsAccessToken(database, tokens.accessJwt, OPTIONS)
    ).resolves.toEqual({ did, sid: tokens.sid, privileged: true })
  })

  it('refuses to sign in an app password whose DID has no repo on the domain', async () => {
    const { appPassword } = await signIn('session-otherrepo')
    await expectCode(
      createPdsSession({
        database,
        domain: TEST_DOMAIN,
        appPassword: { ...appPassword, did: 'did:plc:somebodyelse' }
      }),
      'AccountNotFound'
    )
  })

  it('answers ExpiredToken for a good token past its exp', async () => {
    const { tokens } = await signIn('session-expired')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + (PDS_ACCESS_TOKEN_TTL_SECONDS + 1) * 1000)
    await expectCode(
      verifyPdsAccessToken(database, tokens.accessJwt, OPTIONS),
      'ExpiredToken'
    )
  })

  it('answers InvalidToken for a tampered, mistyped, misaddressed or unknown-key token', async () => {
    const { did, tokens } = await signIn('session-tampered')
    const [header, payload, signature] = tokens.accessJwt.split('.')
    const claims = decodePart(tokens.accessJwt, 1)
    const forged = Buffer.from(
      JSON.stringify({ ...claims, sub: 'did:plc:x' })
    ).toString('base64url')
    const flipped = `${signature.slice(0, -2)}${signature.endsWith('AA') ? 'BB' : 'AA'}`

    for (const token of [
      `${header}.${forged}.${signature}`,
      `${header}.${payload}.${flipped}`,
      `${header}.${payload}`,
      'not-a-token',
      tokens.refreshJwt,
      signWith(k1, { typ: 'at+jwt' }, { ...claims, aud: 'did:web:other' }),
      signWith(k1, { typ: 'jwt' }, claims),
      signWith(k1, { typ: 'at+jwt' }, { ...claims, scope: 'com.atproto.x' })
    ]) {
      await expectCode(
        verifyPdsAccessToken(database, token, OPTIONS),
        'InvalidToken'
      )
    }
    // A domain with no PDS has no audience to accept.
    await expectCode(
      verifyPdsAccessToken(database, tokens.accessJwt, {
        domain: 'other.example'
      }),
      'InvalidToken'
    )
    // An access token is no refresh token either.
    await expectCode(
      refreshPdsSession(database, tokens.accessJwt, OPTIONS),
      'InvalidToken'
    )

    setSessionKeys([sessionKey('k9')])
    await expectCode(
      verifyPdsAccessToken(database, tokens.accessJwt, OPTIONS),
      'InvalidToken'
    )
    expect(await database.getPdsSession({ id: tokens.sid })).toMatchObject({
      did
    })
  })

  it('refuses access for a suspended, disabled or turned-off account and while the PDS is off', async () => {
    const suspended = await signIn('session-verify-suspended')
    await database.setActorSuspended({
      actorId: suspended.actor.id,
      suspended: true
    })
    await expectCode(
      verifyPdsAccessToken(database, suspended.tokens.accessJwt, OPTIONS),
      'AccountTakedown'
    )

    const disabled = await signIn('session-verify-disabled')
    await database.setAccountDisabled({
      accountId: disabled.actor.account!.id,
      disabled: true
    })
    await expectCode(
      verifyPdsAccessToken(database, disabled.tokens.accessJwt, OPTIONS),
      'AccountTakedown'
    )

    const off = await signIn('session-verify-off')
    await database.updatePdsRepoStatus({ did: off.did, status: 'deactivated' })
    await expectCode(
      verifyPdsAccessToken(database, off.tokens.accessJwt, OPTIONS),
      'AccountDeactivated'
    )

    const pdsOff = await signIn('session-verify-pdsoff')
    setPds(false)
    await expectCode(
      verifyPdsAccessToken(database, pdsOff.tokens.accessJwt, OPTIONS),
      'AccountNotFound'
    )
  })

  it('answers InvalidToken once the app password is revoked or the session deleted', async () => {
    const revoked = await signIn('session-revoked')
    await database.deletePdsAppPassword({ did: revoked.did, name: 'Phone' })
    await expectCode(
      verifyPdsAccessToken(database, revoked.tokens.accessJwt, OPTIONS),
      'InvalidToken'
    )

    const signedOut = await signIn('session-signedout')
    await expect(
      deletePdsSession(database, {
        did: signedOut.did,
        sid: signedOut.tokens.sid
      })
    ).resolves.toBe(true)
    await expectCode(
      verifyPdsAccessToken(database, signedOut.tokens.accessJwt, OPTIONS),
      'InvalidToken'
    )
  })

  it('verifies a refresh token without rotating it, and deletes a session only for its own DID', async () => {
    const { did, tokens } = await signIn('session-signout')
    const before = await database.getPdsSession({ id: tokens.sid })

    await expect(
      verifyPdsRefreshToken(database, tokens.refreshJwt, OPTIONS)
    ).resolves.toEqual({ did, sid: tokens.sid })
    expect(await database.getPdsSession({ id: tokens.sid })).toEqual(before)
    await expectCode(
      verifyPdsRefreshToken(database, tokens.accessJwt, OPTIONS),
      'InvalidToken'
    )

    await expect(
      deletePdsSession(database, {
        did: 'did:plc:someoneelse',
        sid: tokens.sid
      })
    ).resolves.toBe(false)
    expect(await database.getPdsSession({ id: tokens.sid })).not.toBeNull()
    await expect(
      deletePdsSession(database, { did, sid: tokens.sid })
    ).resolves.toBe(true)
    await expectCode(
      verifyPdsRefreshToken(database, tokens.refreshJwt, OPTIONS),
      'InvalidToken'
    )
  })

  it('rotates the refresh token and renews the session expiry', async () => {
    const { did, tokens } = await signIn('session-rotate')
    const before = await database.getPdsSession({ id: tokens.sid })

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 60 * 60 * 1000)
    const rotated = await refreshPdsSession(
      database,
      tokens.refreshJwt,
      OPTIONS
    )
    expect(rotated.sid).toBe(tokens.sid)
    expect(decodePart(rotated.refreshJwt, 1).jti).not.toBe(
      decodePart(tokens.refreshJwt, 1).jti
    )
    await expect(
      verifyPdsAccessToken(database, rotated.accessJwt, OPTIONS)
    ).resolves.toMatchObject({ did, sid: tokens.sid, privileged: false })

    const after = await database.getPdsSession({ id: tokens.sid })
    expect(after!.expiresAt - before!.expiresAt).toBe(60 * 60 * 1000)
    expect(after!.expiresAt).toBe(decodePart(rotated.refreshJwt, 1).exp * 1000)
  })

  it('answers the replaced token in the grace with the current tokens, and revokes it after', async () => {
    expect(PDS_REFRESH_GRACE_MS).toBe(2 * 60 * 60 * 1000)
    const { did, tokens } = await signIn('session-grace')
    const first = await refreshPdsSession(database, tokens.refreshJwt, OPTIONS)
    const info = vi.spyOn(logger, 'info')

    // Inside the 2-hour grace (1 hour later): a new access token and the
    // current refresh token, without rotating.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 60 * 60 * 1000)
    const again = await refreshPdsSession(database, tokens.refreshJwt, OPTIONS)
    expect(again.sid).toBe(tokens.sid)
    expect(decodePart(again.refreshJwt, 1).jti).toBe(
      decodePart(first.refreshJwt, 1).jti
    )
    await expect(
      verifyPdsAccessToken(database, again.accessJwt, OPTIONS)
    ).resolves.toMatchObject({ sid: tokens.sid })
    expect(info).toHaveBeenCalledWith({
      message: 'PDS refresh token reused within grace; current tokens reissued',
      did,
      sid: tokens.sid
    })
    // It did not rotate: the token handed back still refreshes.
    const second = await refreshPdsSession(database, again.refreshJwt, OPTIONS)

    // After the 2-hour grace, the replaced token is a replay: the session ends.
    vi.setSystemTime(Date.now() + 2 * 60 * 60 * 1000 + 1000)
    const warn = vi.spyOn(logger, 'warn')
    await expectCode(
      refreshPdsSession(database, first.refreshJwt, OPTIONS),
      'InvalidToken'
    )
    expect(warn).toHaveBeenCalledWith({
      message: 'PDS refresh token reused; session revoked',
      did,
      sid: tokens.sid
    })
    expect(await database.getPdsSession({ id: tokens.sid })).toBeNull()
    await expectCode(
      refreshPdsSession(database, second.refreshJwt, OPTIONS),
      'InvalidToken'
    )
  })

  it('treats a refresh older than the previous one as a replay even inside the 2-hour grace', async () => {
    const { tokens } = await signIn('session-older')
    const first = await refreshPdsSession(database, tokens.refreshJwt, OPTIONS)
    await refreshPdsSession(database, first.refreshJwt, OPTIONS)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 60 * 60 * 1000)
    await expectCode(
      refreshPdsSession(database, tokens.refreshJwt, OPTIONS),
      'InvalidToken'
    )
    expect(await database.getPdsSession({ id: tokens.sid })).toBeNull()
  })

  it('rotates once for two concurrent refreshes with the same token, and keeps the session', async () => {
    const { tokens } = await signIn('session-concurrent')
    const originalJti = decodePart(tokens.refreshJwt, 1).jti

    const results = await Promise.allSettled([
      refreshPdsSession(database, tokens.refreshJwt, OPTIONS),
      refreshPdsSession(database, tokens.refreshJwt, OPTIONS)
    ])

    const session = await database.getPdsSession({ id: tokens.sid })
    expect(session).not.toBeNull()
    // Exactly one rotation: the original token is the previous one.
    expect(session!.previousRefreshJti).toBe(originalJti)
    const fulfilled = results.flatMap((result) =>
      result.status === 'fulfilled' ? [result.value] : []
    )
    expect(fulfilled.length).toBeGreaterThanOrEqual(1)
    for (const value of fulfilled) {
      expect(decodePart(value.refreshJwt, 1).jti).toBe(
        session!.currentRefreshJti
      )
    }
    for (const result of results) {
      if (result.status === 'rejected') {
        expect(result.reason).toMatchObject({ code: 'InvalidToken' })
      }
    }
  })

  it('keeps verifying old-key tokens after rotation and signs with the new key', async () => {
    const { tokens } = await signIn('session-keyrotation')
    setSessionKeys([sessionKey('k2'), k1])

    await expect(
      verifyPdsAccessToken(database, tokens.accessJwt, OPTIONS)
    ).resolves.toMatchObject({ sid: tokens.sid })
    const refreshed = await refreshPdsSession(
      database,
      tokens.refreshJwt,
      OPTIONS
    )
    expect(decodePart(refreshed.accessJwt, 0).kid).toBe('k2')
    await expect(
      verifyPdsAccessToken(database, refreshed.accessJwt, OPTIONS)
    ).resolves.toMatchObject({ sid: tokens.sid })
  })

  it('gives no session to a deactivated or suspended account', async () => {
    const { did, actor, appPassword, tokens } = await signIn('session-blocked')
    const create = () =>
      createPdsSession({ database, domain: TEST_DOMAIN, appPassword })

    await database.updatePdsRepoStatus({ did, status: 'deactivated' })
    await expectCode(create(), 'AccountDeactivated')
    await expectCode(
      refreshPdsSession(database, tokens.refreshJwt, OPTIONS),
      'AccountDeactivated'
    )

    await database.updatePdsRepoStatus({ did, status: 'active' })
    await database.setActorSuspended({ actorId: actor.id, suspended: true })
    await expectCode(create(), 'AccountTakedown')
  })

  it('refuses tokens without session keys, naming the variable only in one server warning', async () => {
    const { appPassword, tokens } = await signIn('session-nokeys')
    delete process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS
    const warn = vi.spyOn(logger, 'warn')

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const error = await createPdsSession({
        database,
        domain: TEST_DOMAIN,
        appPassword
      }).catch((caught: unknown) => caught)
      expect(error).toMatchObject({
        code: 'SessionKeysMissing',
        message:
          'Signing in from Bluesky apps is not configured on this server.'
      })
    }
    const keyWarnings = warn.mock.calls.filter(([entry]) =>
      JSON.stringify(entry).includes('ACTIVITIES_BLUESKY_PDS_SESSION_KEYS')
    )
    expect(keyWarnings).toHaveLength(1)
    await expectCode(
      verifyPdsAccessToken(database, tokens.accessJwt, OPTIONS),
      'InvalidToken'
    )
  })

  it('prunes sessions whose refresh token has expired', async () => {
    const { tokens } = await signIn('session-prune')
    expect(await pruneExpiredPdsSessions(database)).toBe(0)
    expect(
      await pruneExpiredPdsSessions(database, {
        now: Date.now() + 31 * 24 * 60 * 60 * 1000
      })
    ).toBeGreaterThanOrEqual(1)
    expect(await database.getPdsSession({ id: tokens.sid })).toBeNull()
  })
})
