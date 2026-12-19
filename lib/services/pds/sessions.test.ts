import crypto from 'node:crypto'

import { MAX_PDS_REPLACED_REFRESH_TOKENS_PER_SESSION } from '@/lib/database/domains/pds/queries'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { getCompatibleTime } from '@/lib/database/utils/getCompatibleTime'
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
    ).resolves.toEqual({
      did,
      sid: tokens.sid,
      privileged: true,
      status: 'active',
      kind: 'app-password'
    })
    expect(tokens.status).toBe('active')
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
    // Expiry is checked before scope: a scope no method accepts is still
    // ExpiredToken once it is past its exp, and InvalidToken before.
    const claims = decodePart(tokens.accessJwt, 1)
    await expectCode(
      verifyPdsAccessToken(
        database,
        signWith(k1, { typ: 'at+jwt' }, { ...claims, scope: 'com.atproto.x' }),
        OPTIONS
      ),
      'ExpiredToken'
    )
  })

  it('answers ExpiredToken for a status-only token past its exp, on every method', async () => {
    const { actor, appPassword } = await signIn('session-expired-takendown')
    await database.setActorSuspended({ actorId: actor.id, suspended: true })
    const takendown = await createPdsSession({
      database,
      domain: TEST_DOMAIN,
      appPassword,
      allowTakendown: true
    })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + (PDS_ACCESS_TOKEN_TTL_SECONDS + 1) * 1000)
    for (const allowInactive of [false, true]) {
      await expectCode(
        verifyPdsAccessToken(database, takendown.accessJwt, {
          ...OPTIONS,
          allowInactive
        }),
        'ExpiredToken'
      )
    }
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
    // Freeze the clock before sign-in: expiries are whole seconds, so a real
    // clock that ticks past a second between sign-in and the jump below would
    // make the difference 3,601 s.
    vi.useFakeTimers({ toFake: ['Date'] })
    const start = Date.now()
    const { did, tokens } = await signIn('session-rotate')
    const before = await database.getPdsSession({ id: tokens.sid })

    vi.setSystemTime(start + 60 * 60 * 1000)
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

  it('lasts 120 minutes for an access token and 90 days for a refresh token', async () => {
    const { tokens } = await signIn('session-lifetimes')
    const access = decodePart(tokens.accessJwt, 1)
    const refresh = decodePart(tokens.refreshJwt, 1)
    expect(access.exp - access.iat).toBe(7200)
    expect(refresh.exp - refresh.iat).toBe(90 * 24 * 60 * 60)
  })

  it('keeps both tabs signed in: a token replaced two rotations ago still refreshes in its grace', async () => {
    const { tokens } = await signIn('session-two-tabs')
    vi.useFakeTimers({ toFake: ['Date'] })
    const start = Date.now()

    // Tab A refreshes R1 -> R2 at 15 minutes and R2 -> R3 at 30 minutes.
    vi.setSystemTime(start + 15 * 60 * 1000)
    const r2 = await refreshPdsSession(database, tokens.refreshJwt, OPTIONS)
    vi.setSystemTime(start + 30 * 60 * 1000)
    const r3 = await refreshPdsSession(database, r2.refreshJwt, OPTIONS)

    // Tab B wakes with R1 at 31 minutes: it gets R2, the token R1's first use got.
    vi.setSystemTime(start + 31 * 60 * 1000)
    const tabB = await refreshPdsSession(database, tokens.refreshJwt, OPTIONS)
    expect(decodePart(tabB.refreshJwt, 1).jti).toBe(
      decodePart(r2.refreshJwt, 1).jti
    )
    await expect(
      verifyPdsAccessToken(database, tabB.accessJwt, OPTIONS)
    ).resolves.toMatchObject({ sid: tokens.sid })
    expect(await database.getPdsSession({ id: tokens.sid })).not.toBeNull()

    // Tab A's R3 still refreshes.
    const r4 = await refreshPdsSession(database, r3.refreshJwt, OPTIONS)
    expect(r4.sid).toBe(tokens.sid)
  })

  it('still writes the old single slot, and keeps at most the cap of replaced tokens per session', async () => {
    const { tokens } = await signIn('session-cap')
    const firstJti = decodePart(tokens.refreshJwt, 1).jti
    let current = tokens.refreshJwt
    // A second apart, so each replaced token's grace ends after the last one's.
    vi.useFakeTimers({ toFake: ['Date'] })
    const start = Date.now()
    for (let i = 0; i <= MAX_PDS_REPLACED_REFRESH_TOKENS_PER_SESSION; i++) {
      vi.setSystemTime(start + i * 1000)
      current = (await refreshPdsSession(database, current, OPTIONS)).refreshJwt
    }
    const session = await testDb.db
      .selectFrom('pds_sessions')
      .select([
        'currentRefreshJti',
        'previousRefreshJti',
        'previousRefreshGraceExpiresAt'
      ])
      .where('id', '=', tokens.sid)
      .executeTakeFirstOrThrow()
    // The previous release reads only this slot while a deploy rolls out.
    expect(session.currentRefreshJti).toBe(decodePart(current, 1).jti)
    expect(session.previousRefreshJti).not.toBeNull()
    expect(getCompatibleTime(session.previousRefreshGraceExpiresAt!)).toBe(
      start +
        MAX_PDS_REPLACED_REFRESH_TOKENS_PER_SESSION * 1000 +
        PDS_REFRESH_GRACE_MS
    )
    const kept = await testDb.db
      .selectFrom('pds_session_refresh_tokens')
      .select('jti')
      .where('sessionId', '=', tokens.sid)
      .execute()
    expect(kept).toHaveLength(MAX_PDS_REPLACED_REFRESH_TOKENS_PER_SESSION)
    expect(kept.map((row) => row.jti)).toContain(session.previousRefreshJti)
    // The oldest replaced token went past the cap: refused, session kept.
    await expectCode(
      refreshPdsSession(database, tokens.refreshJwt, OPTIONS),
      'ExpiredToken'
    )
    expect(kept.map((row) => row.jti)).not.toContain(firstJti)
    expect(await database.getPdsSession({ id: tokens.sid })).not.toBeNull()
  })

  it('answers a token the previous release replaced into the old slot, during a rolling deploy', async () => {
    const { tokens } = await signIn('session-legacy-slot')
    const replacedJti = decodePart(tokens.refreshJwt, 1).jti
    vi.useFakeTimers({ toFake: ['Date'] })
    const rotatedAt = Date.now()
    // What the previous release writes when it rotates: the old slot only.
    await testDb.db
      .updateTable('pds_sessions')
      .set({
        currentRefreshJti: 'legacy-next-jti',
        previousRefreshJti: replacedJti,
        previousRefreshGraceExpiresAt: new Date(
          rotatedAt + PDS_REFRESH_GRACE_MS
        )
      })
      .where('id', '=', tokens.sid)
      .execute()

    const again = await refreshPdsSession(database, tokens.refreshJwt, OPTIONS)
    expect(decodePart(again.refreshJwt, 1).jti).toBe('legacy-next-jti')

    vi.setSystemTime(rotatedAt + PDS_REFRESH_GRACE_MS + 1000)
    await expectCode(
      refreshPdsSession(database, tokens.refreshJwt, OPTIONS),
      'ExpiredToken'
    )
    expect(await database.getPdsSession({ id: tokens.sid })).not.toBeNull()
  })

  it('keeps a token the previous release replaced when this release rotates next, and refuses a slot without a grace', async () => {
    const { tokens } = await signIn('session-legacy-carry')
    vi.useFakeTimers({ toFake: ['Date'] })
    const start = Date.now()
    const r2 = await refreshPdsSession(database, tokens.refreshJwt, OPTIONS)
    const r2Jti = decodePart(r2.refreshJwt, 1).jti
    // The previous release rotates R2 -> R3 into the old slot alone.
    vi.setSystemTime(start + 60 * 1000)
    await testDb.db
      .updateTable('pds_sessions')
      .set({
        currentRefreshJti: 'old-release-r3',
        previousRefreshJti: r2Jti,
        previousRefreshGraceExpiresAt: new Date(
          start + 60 * 1000 + PDS_REFRESH_GRACE_MS
        )
      })
      .where('id', '=', tokens.sid)
      .execute()
    // This release rotates R3 -> R4, moving the slot on.
    vi.setSystemTime(start + 2 * 60 * 1000)
    await database.rotatePdsSessionRefresh({
      id: tokens.sid,
      expectedJti: 'old-release-r3',
      nextJti: 'new-release-r4',
      graceExpiresAt: Date.now() + PDS_REFRESH_GRACE_MS,
      expiresAt: Date.now() + PDS_REFRESH_TOKEN_TTL_SECONDS * 1000
    })

    // A tab still holding R2 gets R3, the token that replaced it.
    const tab = await refreshPdsSession(database, r2.refreshJwt, OPTIONS)
    expect(decodePart(tab.refreshJwt, 1).jti).toBe('old-release-r3')
    // R2 keeps its own grace from the previous release's rotation, no more.
    vi.setSystemTime(start + 60 * 1000 + PDS_REFRESH_GRACE_MS + 1)
    await expectCode(
      refreshPdsSession(database, r2.refreshJwt, OPTIONS),
      'ExpiredToken'
    )

    // A slot naming a token with no grace answers nothing.
    await testDb.db
      .updateTable('pds_sessions')
      .set({
        previousRefreshJti: 'no-grace',
        previousRefreshGraceExpiresAt: null
      })
      .where('id', '=', tokens.sid)
      .execute()
    await expect(
      database.getPdsReplacedRefreshToken({
        sessionId: tokens.sid,
        jti: 'no-grace'
      })
    ).resolves.toBeNull()
    // ... and a rotation does not carry it over.
    await expect(
      database.rotatePdsSessionRefresh({
        id: tokens.sid,
        expectedJti: 'new-release-r4',
        nextJti: 'new-release-r5',
        graceExpiresAt: Date.now() + PDS_REFRESH_GRACE_MS,
        expiresAt: Date.now() + PDS_REFRESH_TOKEN_TTL_SECONDS * 1000
      })
    ).resolves.toBe(true)
    const carried = await testDb.db
      .selectFrom('pds_session_refresh_tokens')
      .select('jti')
      .where('jti', '=', 'no-grace')
      .execute()
    expect(carried).toEqual([])
  })

  it('answers a replaced token at exactly the end of its grace, and refuses it a millisecond later', async () => {
    const { tokens } = await signIn('session-grace-edge')
    vi.useFakeTimers({ toFake: ['Date'] })
    const rotatedAt = Date.now()
    const first = await refreshPdsSession(database, tokens.refreshJwt, OPTIONS)
    vi.setSystemTime(rotatedAt + PDS_REFRESH_GRACE_MS)
    const atEdge = await refreshPdsSession(database, tokens.refreshJwt, OPTIONS)
    expect(decodePart(atEdge.refreshJwt, 1).jti).toBe(
      decodePart(first.refreshJwt, 1).jti
    )
    vi.setSystemTime(rotatedAt + PDS_REFRESH_GRACE_MS + 1)
    await expectCode(
      refreshPdsSession(database, tokens.refreshJwt, OPTIONS),
      'ExpiredToken'
    )
  })

  it("tidies a session's replaced tokens past their grace, and finds a replaced token only in its own session", async () => {
    const { tokens } = await signIn('session-tidy')
    const { tokens: other } = await signIn('session-tidy-other')
    const firstJti = decodePart(tokens.refreshJwt, 1).jti
    const r2 = await refreshPdsSession(database, tokens.refreshJwt, OPTIONS)
    await expect(
      database.getPdsReplacedRefreshToken({
        sessionId: other.sid,
        jti: firstJti
      })
    ).resolves.toBeNull()

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + PDS_REFRESH_GRACE_MS + 1000)
    await refreshPdsSession(database, r2.refreshJwt, OPTIONS)
    const kept = await testDb.db
      .selectFrom('pds_session_refresh_tokens')
      .select('jti')
      .where('sessionId', '=', tokens.sid)
      .execute()
    expect(kept.map((row) => row.jti)).toEqual([
      decodePart(r2.refreshJwt, 1).jti
    ])
  })

  it('answers a replaced token of any generation with the same next token, without rotating', async () => {
    expect(PDS_REFRESH_GRACE_MS).toBe(2 * 60 * 60 * 1000)
    const { did, tokens } = await signIn('session-grace')
    const first = await refreshPdsSession(database, tokens.refreshJwt, OPTIONS)
    await refreshPdsSession(database, first.refreshJwt, OPTIONS)
    const before = await database.getPdsSession({ id: tokens.sid })
    const info = vi.spyOn(logger, 'info')

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 60 * 60 * 1000)
    const firstJti = decodePart(first.refreshJwt, 1).jti
    // Each replaced token twice: its next token both times.
    for (const [replaced, nextJti] of [
      [tokens.refreshJwt, firstJti],
      [tokens.refreshJwt, firstJti],
      [first.refreshJwt, before!.currentRefreshJti],
      [first.refreshJwt, before!.currentRefreshJti]
    ]) {
      const again = await refreshPdsSession(database, replaced, OPTIONS)
      expect(decodePart(again.refreshJwt, 1).jti).toBe(nextJti)
      expect(decodePart(again.refreshJwt, 1).exp * 1000).toBe(before!.expiresAt)
      await expect(
        verifyPdsAccessToken(database, again.accessJwt, OPTIONS)
      ).resolves.toMatchObject({ sid: tokens.sid })
    }
    expect(
      (await database.getPdsSession({ id: tokens.sid }))!.currentRefreshJti
    ).toBe(before!.currentRefreshJti)
    expect(info).toHaveBeenCalledWith({
      message:
        'PDS refresh token reused within grace; its replacement reissued',
      did,
      sid: tokens.sid
    })
  })

  it('answers ExpiredToken for a replaced token past its grace, and keeps the session', async () => {
    const { tokens } = await signIn('session-past-grace')
    vi.useFakeTimers({ toFake: ['Date'] })
    const rotatedAt = Date.now()
    const first = await refreshPdsSession(database, tokens.refreshJwt, OPTIONS)

    vi.setSystemTime(rotatedAt + PDS_REFRESH_GRACE_MS + 1000)
    const warn = vi.spyOn(logger, 'warn')
    await expectCode(
      refreshPdsSession(database, tokens.refreshJwt, OPTIONS),
      'ExpiredToken'
    )
    expect(warn).not.toHaveBeenCalled()
    expect(await database.getPdsSession({ id: tokens.sid })).not.toBeNull()
    const next = await refreshPdsSession(database, first.refreshJwt, OPTIONS)
    expect(next.sid).toBe(tokens.sid)
    // Signing out with a replaced token past its grace is refused too.
    await expectCode(
      verifyPdsRefreshToken(database, tokens.refreshJwt, OPTIONS),
      'InvalidToken'
    )
  })

  it('signs out with a replaced token in its grace, ending every token of the session', async () => {
    const { did, tokens } = await signIn('session-signout-replaced')
    const first = await refreshPdsSession(database, tokens.refreshJwt, OPTIONS)
    await expect(
      verifyPdsRefreshToken(database, tokens.refreshJwt, OPTIONS)
    ).resolves.toEqual({ did, sid: tokens.sid })
    await deletePdsSession(database, { did, sid: tokens.sid })
    for (const token of [tokens.refreshJwt, first.refreshJwt]) {
      await expectCode(
        refreshPdsSession(database, token, OPTIONS),
        'InvalidToken'
      )
    }
    const replaced = await testDb.db
      .selectFrom('pds_session_refresh_tokens')
      .selectAll()
      .where('sessionId', '=', tokens.sid)
      .execute()
    expect(replaced).toEqual([])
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
    // Exactly one rotation: the original token is the only one replaced.
    const replaced = await testDb.db
      .selectFrom('pds_session_refresh_tokens')
      .select(['jti', 'nextJti'])
      .where('sessionId', '=', tokens.sid)
      .execute()
    expect(replaced).toEqual([
      { jti: originalJti, nextJti: session!.currentRefreshJti }
    ])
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

  it('signs a deactivated account in with its status, and a suspended one only with allowTakendown', async () => {
    const { did, actor, appPassword, tokens } = await signIn('session-blocked')
    const create = (allowTakendown?: boolean) =>
      createPdsSession({
        database,
        domain: TEST_DOMAIN,
        appPassword,
        allowTakendown
      })

    await database.updatePdsRepoStatus({ did, status: 'deactivated' })
    const deactivated = await create()
    expect(deactivated.status).toBe('deactivated')
    const refreshed = await refreshPdsSession(
      database,
      tokens.refreshJwt,
      OPTIONS
    )
    expect(refreshed.status).toBe('deactivated')
    // Only getSession reads the status; every other method still refuses.
    await expectCode(
      verifyPdsAccessToken(database, deactivated.accessJwt, OPTIONS),
      'AccountDeactivated'
    )
    await expect(
      verifyPdsAccessToken(database, deactivated.accessJwt, {
        ...OPTIONS,
        allowInactive: true
      })
    ).resolves.toMatchObject({ did, status: 'deactivated' })

    await database.updatePdsRepoStatus({ did, status: 'active' })
    await database.setActorSuspended({ actorId: actor.id, suspended: true })
    await expectCode(create(), 'AccountTakedown')
    await expectCode(create(false), 'AccountTakedown')
    const takendown = await create(true)
    expect(takendown.status).toBe('takendown')
    // Its takendown-scoped access token reaches no other method: the account
    // error, which the app refreshes on.
    await expectCode(
      verifyPdsAccessToken(database, takendown.accessJwt, OPTIONS),
      'AccountTakedown'
    )
  })

  // As on Bluesky's PDS: a taken-down sign-in only reads its own status,
  // refreshes to another such pair and signs out, and never turns into a
  // working session.
  it('gives a taken-down sign-in a session that only reads its status, refreshes and signs out', async () => {
    const { did, actor, appPassword } = await signIn('session-takendown')
    await database.setActorSuspended({ actorId: actor.id, suspended: true })
    const takendown = await createPdsSession({
      database,
      domain: TEST_DOMAIN,
      appPassword,
      allowTakendown: true
    })
    expect(decodePart(takendown.accessJwt, 1).scope).toBe(
      'com.atproto.takendown'
    )
    expect(decodePart(takendown.refreshJwt, 1).scope).toBe(
      'com.atproto.refreshTakendown'
    )
    // The session row is written: getSession and deleteSession need it.
    expect(await database.getPdsSession({ id: takendown.sid })).toMatchObject({
      did
    })
    const getSession = () =>
      verifyPdsAccessToken(database, takendown.accessJwt, {
        ...OPTIONS,
        allowInactive: true
      })
    await expect(getSession()).resolves.toMatchObject({
      did,
      status: 'takendown'
    })
    // The official app refreshes on any 401: it gets another status-only pair.
    const refreshed = await refreshPdsSession(
      database,
      takendown.refreshJwt,
      OPTIONS
    )
    expect(refreshed).toMatchObject({ sid: takendown.sid, status: 'takendown' })
    expect(decodePart(refreshed.accessJwt, 1).scope).toBe(
      'com.atproto.takendown'
    )
    expect(decodePart(refreshed.refreshJwt, 1).scope).toBe(
      'com.atproto.refreshTakendown'
    )
    await expectCode(
      verifyPdsAccessToken(database, refreshed.accessJwt, OPTIONS),
      'AccountTakedown'
    )
    await expect(
      verifyPdsAccessToken(database, refreshed.accessJwt, {
        ...OPTIONS,
        allowInactive: true
      })
    ).resolves.toMatchObject({ did, status: 'takendown' })

    // Once the block is lifted the access tokens are expired everywhere and
    // the refresh tokens refused: the app signs in again with its app
    // password, so the session never becomes a normal one.
    await database.setActorSuspended({ actorId: actor.id, suspended: false })
    await expectCode(getSession(), 'ExpiredToken')
    await expectCode(
      verifyPdsAccessToken(database, takendown.accessJwt, OPTIONS),
      'ExpiredToken'
    )
    for (const token of [refreshed.refreshJwt, takendown.refreshJwt]) {
      await expectCode(
        refreshPdsSession(database, token, OPTIONS),
        'InvalidToken'
      )
    }
    // Nor while the account is turned off instead.
    await database.updatePdsRepoStatus({ did, status: 'deactivated' })
    await expectCode(getSession(), 'ExpiredToken')
    await expectCode(
      verifyPdsAccessToken(database, takendown.accessJwt, OPTIONS),
      'ExpiredToken'
    )
    await expectCode(
      refreshPdsSession(database, refreshed.refreshJwt, OPTIONS),
      'InvalidToken'
    )

    await expect(
      verifyPdsRefreshToken(database, refreshed.refreshJwt, OPTIONS)
    ).resolves.toEqual({ did, sid: takendown.sid })
  })

  it('downgrades a session whose account was taken down after it signed in to a status-only pair', async () => {
    const { did, actor, tokens } = await signIn('session-suspended-later')
    await database.setActorSuspended({ actorId: actor.id, suspended: true })

    const refreshed = await refreshPdsSession(
      database,
      tokens.refreshJwt,
      OPTIONS
    )
    expect(refreshed).toMatchObject({ sid: tokens.sid, status: 'takendown' })
    expect(decodePart(refreshed.accessJwt, 1).scope).toBe(
      'com.atproto.takendown'
    )
    expect(decodePart(refreshed.refreshJwt, 1).scope).toBe(
      'com.atproto.refreshTakendown'
    )
    await expectCode(
      verifyPdsAccessToken(database, refreshed.accessJwt, OPTIONS),
      'AccountTakedown'
    )
    await expect(
      verifyPdsAccessToken(database, tokens.accessJwt, {
        ...OPTIONS,
        allowInactive: true
      })
    ).resolves.toMatchObject({ did, status: 'takendown' })
    await expectCode(
      verifyPdsAccessToken(database, tokens.accessJwt, OPTIONS),
      'AccountTakedown'
    )

    // Lifting the block does not turn the downgraded pair back into a session.
    await database.setActorSuspended({ actorId: actor.id, suspended: false })
    await expectCode(
      refreshPdsSession(database, refreshed.refreshJwt, OPTIONS),
      'InvalidToken'
    )
  })

  it('answers a replaced token within its grace with the status: deactivated, and a status-only pair while taken down', async () => {
    const off = await signIn('session-grace-off')
    await database.updatePdsRepoStatus({ did: off.did, status: 'deactivated' })
    const rotated = await refreshPdsSession(
      database,
      off.tokens.refreshJwt,
      OPTIONS
    )
    const replay = await refreshPdsSession(
      database,
      off.tokens.refreshJwt,
      OPTIONS
    )
    expect(replay.status).toBe('deactivated')
    expect(decodePart(replay.refreshJwt, 1)).toMatchObject({
      scope: 'com.atproto.refresh',
      jti: decodePart(rotated.refreshJwt, 1).jti
    })

    const { actor, appPassword } = await signIn('session-grace-takendown')
    await database.setActorSuspended({ actorId: actor.id, suspended: true })
    const takendown = await createPdsSession({
      database,
      domain: TEST_DOMAIN,
      appPassword,
      allowTakendown: true
    })
    const next = await refreshPdsSession(
      database,
      takendown.refreshJwt,
      OPTIONS
    )
    const again = await refreshPdsSession(
      database,
      takendown.refreshJwt,
      OPTIONS
    )
    expect(again.status).toBe('takendown')
    expect(decodePart(again.accessJwt, 1).scope).toBe('com.atproto.takendown')
    expect(decodePart(again.refreshJwt, 1)).toMatchObject({
      scope: 'com.atproto.refreshTakendown',
      jti: decodePart(next.refreshJwt, 1).jti
    })
  })

  it('keeps a privileged app password privileged across a rotation and a replay in grace', async () => {
    const { tokens } = await signIn('session-privileged-refresh', true)
    const rotated = await refreshPdsSession(
      database,
      tokens.refreshJwt,
      OPTIONS
    )
    const replay = await refreshPdsSession(database, tokens.refreshJwt, OPTIONS)
    expect(decodePart(replay.refreshJwt, 1).jti).toBe(
      decodePart(rotated.refreshJwt, 1).jti
    )
    for (const { accessJwt } of [rotated, replay]) {
      expect(decodePart(accessJwt, 1).scope).toBe(
        'com.atproto.appPassPrivileged'
      )
      await expect(
        verifyPdsAccessToken(database, accessJwt, OPTIONS)
      ).resolves.toMatchObject({ sid: tokens.sid, privileged: true })
    }
  })

  it('gives a privileged app password of a taken-down account only status-only tokens', async () => {
    const { actor, tokens, appPassword } = await signIn(
      'session-privileged-takendown',
      true
    )
    await database.setActorSuspended({ actorId: actor.id, suspended: true })
    const signedIn = await createPdsSession({
      database,
      domain: TEST_DOMAIN,
      appPassword,
      allowTakendown: true
    })
    // A session signed in while active is downgraded on refresh too.
    const downgraded = await refreshPdsSession(
      database,
      tokens.refreshJwt,
      OPTIONS
    )
    const replayed = await refreshPdsSession(
      database,
      tokens.refreshJwt,
      OPTIONS
    )
    for (const pair of [signedIn, downgraded, replayed]) {
      expect(decodePart(pair.accessJwt, 1).scope).toBe('com.atproto.takendown')
      expect(decodePart(pair.refreshJwt, 1).scope).toBe(
        'com.atproto.refreshTakendown'
      )
      await expectCode(
        verifyPdsAccessToken(database, pair.accessJwt, OPTIONS),
        'AccountTakedown'
      )
    }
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

  it('prunes sessions whose refresh token has expired, with their replaced tokens', async () => {
    const { tokens } = await signIn('session-prune')
    await refreshPdsSession(database, tokens.refreshJwt, OPTIONS)
    expect(await pruneExpiredPdsSessions(database)).toBe(0)
    expect(
      await pruneExpiredPdsSessions(database, {
        now: Date.now() + (PDS_REFRESH_TOKEN_TTL_SECONDS + 86400) * 1000
      })
    ).toBeGreaterThanOrEqual(1)
    expect(await database.getPdsSession({ id: tokens.sid })).toBeNull()
    const replaced = await testDb.db
      .selectFrom('pds_session_refresh_tokens')
      .select('jti')
      .where('sessionId', '=', tokens.sid)
      .execute()
    expect(replaced).toEqual([])
  })
})
