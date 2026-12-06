import { Secp256k1Keypair, verifySignature } from '@atproto/crypto'
import { NextRequest } from 'next/server'
import crypto from 'node:crypto'

import { getPdsConfig } from '@/lib/config/blueskyPds'
import { resetTrustProxyIpHeadersConfigCacheForTests } from '@/lib/config/trustProxyIpHeaders'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import {
  resetServedDomainsForTests,
  setServedDomainsForTests
} from '@/lib/services/domains/servedDomainSnapshot'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { safeRemoteFetch } from '@/lib/utils/safeRemoteFetch'

import {
  PDS_PREFERENCES_MAX_BYTES,
  PDS_PREFERENCES_MAX_ITEMS,
  handleAccountManagement,
  handleCheckAccountStatus,
  handleGetPreferences,
  handleGetServiceAuth,
  handlePutPreferences,
  handleResolveHandle
} from './accountXrpc'
import { createAppPassword } from './appPasswords'
import type { PdsXrpcHandler } from './dispatch'
import { getHostedHandleAnswer } from './host'
import { createPdsRecord, createPdsRepo } from './repo'
import { handleCreateSession } from './sessionXrpc'

const holder = vi.hoisted(() => ({ db: null as Database | null }))
// Which PDS locks are held, so a test can see a write happen inside one.
const lockState = vi.hoisted(() => ({ held: [] as string[] }))
vi.mock('./lock', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lock')>()
  return {
    ...actual,
    withPdsRepoLock: ((database, key, fn, options) =>
      actual.withPdsRepoLock(
        database,
        key,
        async () => {
          lockState.held.push(key)
          try {
            return await fn()
          } finally {
            lockState.held.splice(lockState.held.indexOf(key), 1)
          }
        },
        options
      )) as typeof actual.withPdsRepoLock
  }
})
vi.mock('@/lib/database', () => ({ getDatabase: () => holder.db }))
vi.mock('@/lib/utils/safeRemoteFetch', () => ({ safeRemoteFetch: vi.fn() }))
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
const OTHER_DOMAIN = 'other.test'
const APPVIEW = 'https://api.bsky.app'

const decodeJwt = (token: string) => {
  const [header, payload, signature] = token.split('.')
  return {
    payload: JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')),
    signingInput: Buffer.from(`${header}.${payload}`, 'utf8'),
    signature: Buffer.from(signature, 'base64url')
  }
}

describe('PDS account XRPC handlers', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  const saved = {
    pds: process.env.ACTIVITIES_BLUESKY_PDS,
    keys: process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS
  }

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    holder.db = database
    process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
      [TEST_DOMAIN]: { enabled: true, hostname: PDS_HOSTNAME },
      [OTHER_DOMAIN]: { enabled: true, hostname: `pds.${OTHER_DOMAIN}` }
    })
    process.env.ACTIVITIES_BLUESKY_PDS_SESSION_KEYS = JSON.stringify([
      { kid: 'k1', secret: crypto.randomBytes(32).toString('base64') }
    ])
    for (const domain of [TEST_DOMAIN, OTHER_DOMAIN]) {
      await database.createServedDomain({
        domain,
        status: 'on',
        blueskyHostingPolicy: 'everyone',
        blueskyClientSignIn: true
      })
    }
    // resolveHandle answers a hosted handle only from a fresh snapshot.
    setServedDomainsForTests([TEST_DOMAIN, OTHER_DOMAIN])
  })

  beforeEach(() => {
    vi.mocked(safeRemoteFetch).mockReset()
    vi.mocked(safeRemoteFetch).mockResolvedValue({
      body: JSON.stringify({ did: 'did:plc:fromappview' }),
      bodyTruncated: false,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      statusCode: 200,
      url: ''
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  afterAll(async () => {
    for (const [name, value] of [
      ['ACTIVITIES_BLUESKY_PDS', saved.pds],
      ['ACTIVITIES_BLUESKY_PDS_SESSION_KEYS', saved.keys]
    ] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    resetServedDomainsForTests()
    await testDb.destroy()
  })

  const hosted = async (username: string, domain = TEST_DOMAIN) => {
    await database.createAccount({
      email: `${username}@${domain}`,
      username,
      passwordHash: TEST_PASSWORD_HASH,
      domain,
      privateKey: `priv-${username}`,
      publicKey: `pub-${username}`
    })
    const actor = (await database.getActorFromUsername({ username, domain }))!
    const did = `did:plc:${username
      .replace(/[^a-z]/g, '')
      .padEnd(24, 'a')
      .slice(0, 24)}`
    const handle = `${username}.pds.${domain}`
    const keypair = await Secp256k1Keypair.create({ exportable: true })
    await createPdsRepo(database, {
      did,
      actorId: actor.id,
      domain,
      handle,
      signingKey: keypair
    })
    return { actor, did, handle, keypair }
  }

  const signIn = async (username: string, { privileged = false } = {}) => {
    const account = await hosted(username)
    const { password } = await createAppPassword({
      database,
      did: account.did,
      name: 'Phone',
      privileged
    })
    const res = await handleCreateSession({
      req: new NextRequest(
        `https://${PDS_HOSTNAME}/xrpc/com.atproto.server.createSession`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ identifier: account.handle, password })
        }
      ),
      pdsDomain: getPdsConfig()![TEST_DOMAIN],
      nsid: 'com.atproto.server.createSession',
      isHead: false
    })
    const { accessJwt } = (await res.json()) as { accessJwt: string }
    return { ...account, token: accessJwt }
  }

  const call = (
    handler: PdsXrpcHandler,
    nsid: string,
    {
      method = 'GET',
      token,
      query = '',
      body,
      headers = {}
    }: {
      method?: 'GET' | 'POST'
      token?: string
      query?: string
      body?: unknown
      headers?: Record<string, string>
    } = {}
  ) =>
    handler({
      req: new NextRequest(`https://${PDS_HOSTNAME}/xrpc/${nsid}${query}`, {
        method,
        headers: {
          ...headers,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {})
        },
        ...(body !== undefined
          ? { body: typeof body === 'string' ? body : JSON.stringify(body) }
          : {})
      }),
      pdsDomain: getPdsConfig()![TEST_DOMAIN],
      nsid,
      isHead: false
    })

  const getPreferences = async (token: string) => {
    const res = await call(
      handleGetPreferences,
      'app.bsky.actor.getPreferences',
      {
        token
      }
    )
    expect(res.status).toBe(200)
    return ((await res.json()) as { preferences: unknown[] }).preferences
  }

  const putPreferences = (token: string, body: unknown) =>
    call(handlePutPreferences, 'app.bsky.actor.putPreferences', {
      method: 'POST',
      token,
      body
    })

  describe('preferences', () => {
    const adult = {
      $type: 'app.bsky.actor.defs#adultContentPref',
      enabled: false
    }
    const chat = {
      $type: 'chat.bsky.actor.declaration#prefs',
      allowIncoming: 'following'
    }

    it('round-trips the array and answers putPreferences with an empty 200', async () => {
      const { token } = await signIn('prefs-round-trip')
      expect(await getPreferences(token)).toEqual([])

      const res = await putPreferences(token, { preferences: [adult] })
      expect(res.status).toBe(200)
      expect(await res.text()).toBe('')
      expect(await getPreferences(token)).toEqual([adult])
    })

    it('refuses too many items, items without a $type and arrays over 256 KiB', async () => {
      const { token } = await signIn('prefs-limits')
      const big = 'x'.repeat(PDS_PREFERENCES_MAX_BYTES)
      for (const body of [
        {
          preferences: Array.from(
            { length: PDS_PREFERENCES_MAX_ITEMS + 1 },
            () => adult
          )
        },
        { preferences: [{ enabled: true }] },
        { preferences: [{ $type: 7 }] },
        { preferences: [null] },
        { preferences: [[adult]] },
        { preferences: ['app.bsky.actor.defs#adultContentPref'] },
        { preferences: [{ $type: 'app.bsky.x', big }] },
        { preferences: 'nope' },
        'not json'
      ]) {
        const res = await putPreferences(token, body)
        expect(res.status).toBe(400)
        expect((await res.json()).error).toBe('InvalidRequest')
      }
      expect(await getPreferences(token)).toEqual([])

      const atLimit = await putPreferences(token, {
        preferences: Array.from(
          { length: PDS_PREFERENCES_MAX_ITEMS },
          () => adult
        )
      })
      expect(atLimit.status).toBe(200)
    })

    const personal = {
      $type: 'app.bsky.actor.defs#personalDetailsPref',
      birthDate: '1990-01-01T00:00:00.000Z'
    }
    const muted = { $type: 'app.bsky.actor.defs#mutedWordsPref', items: [] }

    it('hides chat preferences from an unprivileged session and keeps them on its writes', async () => {
      const plain = await signIn('prefs-plain')
      await database.putPdsPreferences({
        did: plain.did,
        preferences: [adult, chat]
      })

      expect(await getPreferences(plain.token)).toEqual([adult])

      // A full-array write of what it saw drops nothing it could not see.
      expect(
        (await putPreferences(plain.token, { preferences: [muted] })).status
      ).toBe(200)
      expect(await database.getPdsPreferences({ did: plain.did })).toEqual([
        muted,
        chat
      ])
      expect(await getPreferences(plain.token)).toEqual([muted])
    })

    it('shows a privileged session chat preferences and keeps them on its writes', async () => {
      const dm = await signIn('prefs-privileged', { privileged: true })
      await database.putPdsPreferences({
        did: dm.did,
        preferences: [adult, chat]
      })
      expect(await getPreferences(dm.token)).toEqual([adult, chat])

      expect(
        (await putPreferences(dm.token, { preferences: [muted] })).status
      ).toBe(200)
      expect(await database.getPdsPreferences({ did: dm.did })).toEqual([
        muted,
        chat
      ])
    })

    it('refuses items outside the app.bsky namespace, as the reference PDS does', async () => {
      const dm = await signIn('prefs-namespace', { privileged: true })
      for (const item of [
        { ...chat, allowIncoming: 'none' },
        { $type: 'com.example.pref' },
        { $type: 'app.bskyx.pref' }
      ]) {
        const res = await putPreferences(dm.token, {
          preferences: [adult, item]
        })
        expect(res.status).toBe(400)
        expect(await res.json()).toEqual({
          error: 'InvalidRequest',
          message: 'Some preferences are not in the app.bsky namespace'
        })
      }
      expect(await getPreferences(dm.token)).toEqual([])
    })

    // The reference PDS refuses personal details to an app password, and every
    // session here is one: 400, and nothing is stored.
    it('never shows personal details and refuses to set them, privileged or not', async () => {
      for (const privileged of [false, true]) {
        const account = await signIn(`prefs-personal-${privileged}`, {
          privileged
        })
        await database.putPdsPreferences({
          did: account.did,
          preferences: [adult, personal]
        })
        expect(await getPreferences(account.token)).toEqual([adult])

        const forged = { ...personal, birthDate: '2015-01-01T00:00:00.000Z' }
        const res = await putPreferences(account.token, {
          preferences: [muted, forged]
        })
        expect(res.status).toBe(400)
        expect(await res.json()).toEqual({
          error: 'InvalidRequest',
          message:
            'Do not have authorization to set preferences: app.bsky.actor.defs#personalDetailsPref'
        })
        expect(await database.getPdsPreferences({ did: account.did })).toEqual([
          adult,
          personal
        ])
      }
    })

    const setBirthDate = async (username: string, birthDate: string | null) => {
      const account = await database.getAccountFromEmail({
        email: `${username}@${TEST_DOMAIN}`
      })
      await database.updateAccountBirthDate({
        accountId: account!.id,
        birthDate
      })
    }

    it('appends declaredAgePref computed from the owning account’s birthdate, never the date', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-11-30T12:00:00.000Z'))
      const account = await signIn('prefs-age')
      await setBirthDate('prefs-age', '2008-11-30')

      const preferences = await getPreferences(account.token)

      expect(preferences).toEqual([
        {
          $type: 'app.bsky.actor.defs#declaredAgePref',
          isOverAge13: true,
          isOverAge16: true,
          isOverAge18: true
        }
      ])
      expect(JSON.stringify(preferences)).not.toContain('2008-11-30')
    })

    it('answers each age threshold on its own', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-11-30T12:00:00.000Z'))
      const account = await signIn('teen-age')
      // 16 today, 18 not yet.
      await setBirthDate('teen-age', '2010-11-30')

      expect(await getPreferences(account.token)).toEqual([
        {
          $type: 'app.bsky.actor.defs#declaredAgePref',
          isOverAge13: true,
          isOverAge16: true,
          isOverAge18: false
        }
      ])
    })

    it('returns no declaredAgePref without a birthdate', async () => {
      const account = await signIn('prefs-no-age')

      expect(await getPreferences(account.token)).toEqual([])
    })

    it('never stores a submitted declaredAgePref and never returns a stored one', async () => {
      const account = await signIn('prefs-age-forged')
      const declared = {
        $type: 'app.bsky.actor.defs#declaredAgePref',
        isOverAge13: true,
        isOverAge16: true,
        isOverAge18: true
      }

      expect(
        (
          await putPreferences(account.token, {
            preferences: [adult, declared]
          })
        ).status
      ).toBe(200)
      expect(await database.getPdsPreferences({ did: account.did })).toEqual([
        adult
      ])

      await database.putPdsPreferences({
        did: account.did,
        preferences: [adult, declared]
      })
      expect(await getPreferences(account.token)).toEqual([adult])
    })

    it('reads, merges and writes under the account’s lock', async () => {
      const { did, token } = await signIn('prefs-lock')
      await database.putPdsPreferences({ did, preferences: [chat] })
      const seen: string[] = []
      const get = vi.spyOn(database, 'getPdsPreferences')
      const put = vi.spyOn(database, 'putPdsPreferences')
      get.mockImplementation(async () => {
        seen.push(`get:${lockState.held.join(',')}`)
        return [chat]
      })
      put.mockImplementation(async ({ preferences }) => {
        seen.push(`put:${lockState.held.join(',')}`)
        return preferences
      })
      try {
        expect(
          (await putPreferences(token, { preferences: [adult] })).status
        ).toBe(200)
      } finally {
        get.mockRestore()
        put.mockRestore()
      }
      expect(seen).toEqual([
        `get:pds-preferences:${did}`,
        `put:pds-preferences:${did}`
      ])
    })

    it('spends the account’s budget on putPreferences', async () => {
      const { token } = await signIn('prefs-limit')
      const consume = vi
        .spyOn(database, 'consumeRateLimit')
        .mockResolvedValueOnce({
          allowed: false,
          retryAfterSeconds: 3,
          limit: 0,
          remaining: 0,
          resetAt: 0,
          durationSeconds: 0
        })
      const res = await putPreferences(token, { preferences: [adult] })
      consume.mockRestore()
      expect(res.status).toBe(429)
      expect(await getPreferences(token)).toEqual([])
    })
  })

  describe('resolveHandle', () => {
    const resolve = (token: string, handle: string) =>
      call(handleResolveHandle, 'com.atproto.identity.resolveHandle', {
        token,
        query: `?handle=${encodeURIComponent(handle)}`
      })

    it('answers a live hosted handle on any domain here without the AppView', async () => {
      const { token, did, handle } = await signIn('resolve-local')
      const other = await hosted('resolve-other', OTHER_DOMAIN)
      for (const [name, expected] of [
        [handle, did],
        [handle.toUpperCase(), did],
        [other.handle, other.did]
      ]) {
        const res = await resolve(token, name)
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ did: expected })
      }
      expect(safeRemoteFetch).not.toHaveBeenCalled()
    })

    // Its own names are never asked elsewhere (they were forwarded before).
    it('refuses its own name a repo that is off or blocked holds, answers a moved one as atproto-did, and asks the AppView for any other', async () => {
      const { token } = await signIn('resolve-asker')
      const off = await hosted('resolve-off')
      await database.updatePdsRepoStatus({
        did: off.did,
        status: 'deactivated'
      })
      const moved = await hosted('resolve-moved')
      await database.updatePdsRepoIdentity({
        did: moved.did,
        plcOperation: JSON.stringify({
          services: {
            atproto_pds: {
              type: 'AtprotoPersonalDataServer',
              endpoint: 'https://bsky.social'
            }
          }
        })
      })
      const suspended = await hosted('resolve-suspended')
      await database.setActorSuspended({
        actorId: suspended.actor.id,
        suspended: true
      })

      for (const handle of [off.handle, suspended.handle]) {
        const res = await resolve(token, handle)
        expect(res.status).toBe(400)
        expect(await res.json()).toEqual({
          error: 'HandleNotFound',
          message: 'Unable to resolve handle'
        })
      }
      // Moved out but still holding the name: atproto-did answers its DID.
      const movedRes = await resolve(token, moved.handle)
      expect(movedRes.status).toBe(200)
      expect(await movedRes.json()).toEqual({ did: moved.did })
      expect(safeRemoteFetch).not.toHaveBeenCalled()

      // A custom handle an off repo holds is not this server's name.
      const custom = 'resolve-off.example.net'
      await database.updatePdsRepoIdentity({ did: off.did, handle: custom })
      for (const handle of [custom, 'alice.bsky.social']) {
        vi.mocked(safeRemoteFetch).mockClear()
        const res = await resolve(token, handle)
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ did: 'did:plc:fromappview' })
        const [options] = vi.mocked(safeRemoteFetch).mock.calls[0]
        expect(options.url).toBe(
          `${APPVIEW}/xrpc/com.atproto.identity.resolveHandle?handle=${handle}`
        )
        // A public method: no service-auth token, and never the app's token.
        expect(options.headers).not.toHaveProperty('Authorization')
        expect(options).toMatchObject({ maxRedirects: 0 })
      }
    })

    it('answers a bare served domain only for a holder that may still hold it, as atproto-did', async () => {
      const { did, actor } = await hosted('resolve-bare')
      await database.updatePdsRepoIdentity({ did, handle: TEST_DOMAIN })
      const setRole = (role: 'admin' | 'user') =>
        testDb.db
          .updateTable('accounts')
          .set({ role })
          .where('id', '=', actor.account!.id)
          .execute()
      try {
        await setRole('admin')
        const held = await resolve('', TEST_DOMAIN)
        expect(held.status).toBe(200)
        expect(await held.json()).toEqual({ did })
        // The shared rule lower-cases a name itself.
        expect(
          await getHostedHandleAnswer(database, TEST_DOMAIN.toUpperCase())
        ).toEqual({ did })

        // Demoted: passed over, so the AppView's view of the domain stands
        // (a linked outside account may hold it through the web app's
        // atproto-did).
        await setRole('user')
        vi.mocked(safeRemoteFetch).mockClear()
        const demoted = await resolve('', TEST_DOMAIN)
        expect(demoted.status).toBe(200)
        expect(await demoted.json()).toEqual({ did: 'did:plc:fromappview' })
        expect(safeRemoteFetch).toHaveBeenCalledTimes(1)
      } finally {
        await database.updatePdsRepoIdentity({ did, handle: null })
      }
    })

    it('answers a <name>.<PDS host> handle only when atproto-did would', async () => {
      const deeper = await hosted('resolve-deeper')
      const served = await hosted('resolve-served')
      const servedName = `served.${PDS_HOSTNAME}`
      await database.updatePdsRepoIdentity({
        did: deeper.did,
        handle: `a.b.${PDS_HOSTNAME}`
      })
      await database.updatePdsRepoIdentity({
        did: served.did,
        handle: servedName
      })
      setServedDomainsForTests([TEST_DOMAIN, OTHER_DOMAIN, servedName])
      try {
        for (const handle of [`a.b.${PDS_HOSTNAME}`, servedName]) {
          const res = await resolve('', handle)
          expect(res.status, handle).toBe(400)
          expect(await res.json()).toEqual({
            error: 'HandleNotFound',
            message: 'Unable to resolve handle'
          })
        }
        expect(safeRemoteFetch).not.toHaveBeenCalled()
      } finally {
        setServedDomainsForTests([TEST_DOMAIN, OTHER_DOMAIN])
      }
    })

    it('never asks the AppView for a name at or below a PDS hostname', async () => {
      for (const handle of [
        `nobody.${PDS_HOSTNAME}`,
        `Nobody.${PDS_HOSTNAME}`,
        PDS_HOSTNAME,
        `deep.nobody.pds.${OTHER_DOMAIN}`
      ]) {
        const res = await resolve('', handle)
        expect(res.status, handle).toBe(400)
        expect(await res.json()).toEqual({
          error: 'HandleNotFound',
          message: 'Unable to resolve handle'
        })
      }
      expect(safeRemoteFetch).not.toHaveBeenCalled()
    })

    it('answers a live hosted custom-domain handle here, in any case', async () => {
      const { did } = await hosted('resolve-custom')
      await database.updatePdsRepoIdentity({
        did,
        handle: 'resolve-custom.example.net'
      })
      const res = await resolve('', 'Resolve-Custom.Example.NET')
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ did })
      expect(safeRemoteFetch).not.toHaveBeenCalled()
    })

    it('answers HandleNotFound, not the AppView, for an inactive holder of a served domain', async () => {
      const { did, actor } = await hosted('resolve-bare-off')
      await database.updatePdsRepoIdentity({ did, handle: TEST_DOMAIN })
      await testDb.db
        .updateTable('accounts')
        .set({ role: 'admin' })
        .where('id', '=', actor.account!.id)
        .execute()
      await database.updatePdsRepoStatus({ did, status: 'deactivated' })
      try {
        const res = await resolve('', TEST_DOMAIN)
        expect(res.status).toBe(400)
        expect(await res.json()).toEqual({
          error: 'HandleNotFound',
          message: 'Unable to resolve handle'
        })
        expect(safeRemoteFetch).not.toHaveBeenCalled()
      } finally {
        await database.updatePdsRepoIdentity({ did, handle: null })
      }
    })

    it('answers a hosted handle on a domain whose PDS is switched off as atproto-did does', async () => {
      const custom = await hosted('resolve-pdsoff', OTHER_DOMAIN)
      await database.updatePdsRepoIdentity({
        did: custom.did,
        handle: 'resolve-pdsoff.example.net'
      })
      const subdomain = await hosted('resolve-pdsoffsub', OTHER_DOMAIN)
      const saved = process.env.ACTIVITIES_BLUESKY_PDS
      process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
        [TEST_DOMAIN]: { enabled: true, hostname: PDS_HOSTNAME },
        [OTHER_DOMAIN]: { enabled: false, hostname: `pds.${OTHER_DOMAIN}` }
      })
      try {
        const answered = await resolve('', 'resolve-pdsoff.example.net')
        expect(answered.status).toBe(200)
        expect(await answered.json()).toEqual({ did: custom.did })
        // atproto-did answers no name below a switched-off PDS hostname.
        const refused = await resolve('', subdomain.handle)
        expect(refused.status).toBe(400)
        expect((await refused.json()).error).toBe('HandleNotFound')
        expect(safeRemoteFetch).not.toHaveBeenCalled()
      } finally {
        process.env.ACTIVITIES_BLUESKY_PDS = saved
      }
    })

    it('runs the holder check for every name while the served-domain snapshot is stale', async () => {
      // A user, not an admin: it may not hold a served domain.
      const { did } = await hosted('resolve-stale')
      await database.updatePdsRepoIdentity({ did, handle: OTHER_DOMAIN })
      // Not fresh: the matcher knows only the configured host, not this row.
      resetServedDomainsForTests()
      try {
        const res = await resolve('', OTHER_DOMAIN)
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ did: 'did:plc:fromappview' })
        expect(safeRemoteFetch).toHaveBeenCalledTimes(1)
      } finally {
        setServedDomainsForTests([TEST_DOMAIN, OTHER_DOMAIN])
        await database.updatePdsRepoIdentity({ did, handle: null })
      }
    })

    it('spends its own smaller per-address budget before asking the AppView', async () => {
      const real = database.consumeRateLimit.bind(database)
      const consume = vi.spyOn(database, 'consumeRateLimit')
      try {
        // A local answer spends only the public-read limit. Without a trusted
        // client IP it hits the shared anonymous fallback, so RateLimit-* is
        // omitted.
        const { handle } = await hosted('resolve-forward-budget')
        const local = await resolve('', handle)
        expect(local.status).toBe(200)
        expect(local.headers.get('RateLimit-Policy')).toBeNull()
        expect(local.headers.get('RateLimit-Limit')).toBeNull()
        expect(consume).toHaveBeenCalledTimes(1)

        consume.mockClear()
        consume.mockImplementationOnce(real).mockResolvedValueOnce({
          allowed: false,
          retryAfterSeconds: 11,
          limit: 0,
          remaining: 0,
          resetAt: 0,
          durationSeconds: 0
        })
        const res = await resolve('', 'alice.bsky.social')
        expect(res.status).toBe(429)
        expect(res.headers.get('Retry-After')).toBe('11')
        expect(res.headers.get('RateLimit-Limit')).toBeNull()
        expect((await res.json()).error).toBe('RateLimitExceeded')
        expect(consume).toHaveBeenCalledTimes(2)
        expect(consume.mock.calls[1][0]).toMatchObject({
          key: expect.stringContaining('pds-resolve-forward:anonymous'),
          limit: 1_500
        })
        expect(safeRemoteFetch).not.toHaveBeenCalled()
      } finally {
        consume.mockRestore()
      }
    })

    it('keeps the AppView budget per client address', async () => {
      process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS = 'true'
      resetTrustProxyIpHeadersConfigCacheForTests()
      const real = database.consumeRateLimit.bind(database)
      const consume = vi.spyOn(database, 'consumeRateLimit')
      const fromClient = (ip: string) =>
        call(handleResolveHandle, 'com.atproto.identity.resolveHandle', {
          query: '?handle=alice.bsky.social',
          headers: { 'x-forwarded-for': ip }
        })
      try {
        expect((await fromClient('203.0.113.10')).status).toBe(200)
        const exhausted = consume.mock.calls
          .map(([params]) => params.key)
          .find((key) => key.includes('pds-resolve-forward:'))!
        expect(exhausted).not.toContain('anonymous')
        consume.mockImplementation(async (params) =>
          params.key === exhausted
            ? {
                allowed: false,
                retryAfterSeconds: 9,
                limit: 0,
                remaining: 0,
                resetAt: 0,
                durationSeconds: 0
              }
            : real(params)
        )
        vi.mocked(safeRemoteFetch).mockClear()
        expect((await fromClient('203.0.113.10')).status).toBe(429)
        expect(safeRemoteFetch).not.toHaveBeenCalled()
        const other = await fromClient('203.0.113.20')
        expect(other.status).toBe(200)
        expect(await other.json()).toEqual({ did: 'did:plc:fromappview' })
        expect(safeRemoteFetch).toHaveBeenCalledTimes(1)
      } finally {
        consume.mockRestore()
        delete process.env.ACTIVITIES_TRUST_PROXY_IP_HEADERS
        resetTrustProxyIpHeadersConfigCacheForTests()
      }
    })

    it("spends a signed-in caller's proxy budget, not the per-address one", async () => {
      const { token } = await signIn('resolve-signed-in')
      const consume = vi.spyOn(database, 'consumeRateLimit')
      try {
        const res = await resolve(token, 'alice.bsky.social')
        expect(res.status).toBe(200)
        const keys = consume.mock.calls.map(([params]) => params.key)
        expect(keys).toHaveLength(2)
        expect(keys[0]).toContain('pds:repo:')
        expect(keys[1]).toContain('pds-proxy:')
      } finally {
        consume.mockRestore()
      }
    })

    it('sends the AppView no gateway header, credential or header outside the allowlist', async () => {
      const { token } = await signIn('resolve-gateway')
      const gateway = {
        'x-activity-next-gateway': 'gateway-secret-value',
        'x-activity-next-host': 'pds.llun.social',
        'x-activity-next-client-ip': '198.51.100.7',
        cookie: 'site=secret',
        'x-forwarded-for': '198.51.100.7',
        'atproto-proxy': 'did:web:api.bsky.app#bsky_appview',
        // The app's own headers go with a proxied call, never with this one.
        'x-atproto-session-id': 'app-session-value',
        'x-bsky-topics': 'app-topics-value'
      }
      const res = await call(
        handleResolveHandle,
        'com.atproto.identity.resolveHandle',
        {
          token,
          query: '?handle=alice.bsky.social',
          headers: { ...gateway, 'accept-language': 'en' }
        }
      )
      expect(res.status).toBe(200)
      const [options] = vi.mocked(safeRemoteFetch).mock.calls[0]
      // A public method: no Authorization at all.
      expect(options.headers).toEqual({ 'accept-language': 'en' })
      const serialized = JSON.stringify(options)
      for (const value of Object.values(gateway)) {
        expect(serialized).not.toContain(value)
      }
      expect(serialized).not.toContain(token)
    })

    it("passes the AppView's 401 through, as before getFeed was shielded", async () => {
      const { token } = await signIn('resolve-unauthorized')
      vi.mocked(safeRemoteFetch).mockResolvedValueOnce({
        body: JSON.stringify({
          error: 'AuthenticationRequired',
          message: 'no'
        }),
        bodyTruncated: false,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        statusCode: 401,
        url: ''
      })
      const res = await resolve(token, 'alice.bsky.social')
      expect(res.status).toBe(401)
    })

    it('answers without a session, as the reference PDS does', async () => {
      const { did, handle } = await hosted('resolve-anonymous')
      const local = await call(
        handleResolveHandle,
        'com.atproto.identity.resolveHandle',
        { query: `?handle=${handle}` }
      )
      expect(local.status).toBe(200)
      expect(await local.json()).toEqual({ did })
      expect(safeRemoteFetch).not.toHaveBeenCalled()

      const outside = await call(
        handleResolveHandle,
        'com.atproto.identity.resolveHandle',
        { query: '?handle=alice.bsky.social' }
      )
      expect(outside.status).toBe(200)
      expect(await outside.json()).toEqual({ did: 'did:plc:fromappview' })
      const [options] = vi.mocked(safeRemoteFetch).mock.calls[0]
      expect(options.url).toBe(
        `${APPVIEW}/xrpc/com.atproto.identity.resolveHandle?handle=alice.bsky.social`
      )
      expect(options.headers).not.toHaveProperty('Authorization')
    })

    it('ignores a token that is not a live session', async () => {
      const { did, handle } = await hosted('resolve-badtoken')
      const res = await resolve('not-a-token', handle)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ did })
    })

    it('treats a DPoP auth failure as no session, not a 500', async () => {
      const savedPds = process.env.ACTIVITIES_BLUESKY_PDS
      process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
        [TEST_DOMAIN]: { enabled: true, hostname: PDS_HOSTNAME, oauth: true },
        [OTHER_DOMAIN]: { enabled: true, hostname: `pds.${OTHER_DOMAIN}` }
      })
      try {
        const res = await call(
          handleResolveHandle,
          'com.atproto.identity.resolveHandle',
          {
            query: '?handle=alice.bsky.social',
            headers: {
              authorization: 'DPoP not-a-token',
              dpop: 'not-a-proof'
            }
          }
        )
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ did: 'did:plc:fromappview' })
      } finally {
        process.env.ACTIVITIES_BLUESKY_PDS = savedPds
      }
    })

    it('spends the shared public-read limit first and answers 429 once it is spent', async () => {
      const { handle } = await hosted('resolve-limited')
      const consume = vi
        .spyOn(database, 'consumeRateLimit')
        .mockResolvedValueOnce({
          allowed: false,
          retryAfterSeconds: 7,
          limit: 0,
          remaining: 0,
          resetAt: 0,
          durationSeconds: 0
        })
      const res = await call(
        handleResolveHandle,
        'com.atproto.identity.resolveHandle',
        { query: `?handle=${handle}` }
      )
      const [{ key }] = consume.mock.calls[0]
      consume.mockRestore()
      expect(res.status).toBe(429)
      expect(res.headers.get('Retry-After')).toBe('7')
      expect((await res.json()).error).toBe('RateLimitExceeded')
      // The public reads' bucket (no trusted client address here).
      expect(key).toContain('pds:repo:anonymous')
      expect(safeRemoteFetch).not.toHaveBeenCalled()
    })

    it('refuses an invalid handle', async () => {
      const { token } = await signIn('resolve-invalid')
      for (const handle of ['', 'no_underscores.test', 'single']) {
        const res = await resolve(token, handle)
        expect(res.status).toBe(400)
        expect((await res.json()).error).toBe('InvalidRequest')
      }
      expect(safeRemoteFetch).not.toHaveBeenCalled()
    })
  })

  describe('getServiceAuth', () => {
    const serviceAuth = (token: string, params: Record<string, string>) =>
      call(handleGetServiceAuth, 'com.atproto.server.getServiceAuth', {
        token,
        query: `?${new URLSearchParams(params)}`
      })

    it('issues a 60-second token bound to the method for each allowed service', async () => {
      const dm = await signIn('service-auth-ok', { privileged: true })
      for (const [aud, lxm] of [
        ['did:web:api.bsky.app', 'app.bsky.feed.getFeedSkeleton'],
        ['did:web:api.bsky.app#bsky_appview', 'app.bsky.actor.getProfile'],
        // An app password's token drops the fragment, whatever it holds.
        ['did:web:api.bsky.app#', 'app.bsky.actor.getProfile'],
        ['did:web:api.bsky.chat', 'chat.bsky.convo.listConvos'],
        [
          'did:plc:ar7c4by46qjdydhdevvrndac',
          'com.atproto.moderation.createReport'
        ],
        ['did:web:video.bsky.app', 'app.bsky.video.getUploadLimits']
      ]) {
        const res = await serviceAuth(dm.token, { aud, lxm })
        expect(res.status).toBe(200)
        const jwt = decodeJwt(((await res.json()) as { token: string }).token)
        expect(jwt.payload).toMatchObject({
          iss: dm.did,
          aud: aud.split('#')[0],
          lxm
        })
        expect(jwt.payload.exp - jwt.payload.iat).toBe(60)
        expect(
          await verifySignature(
            dm.keypair.did(),
            jwt.signingInput,
            jwt.signature
          )
        ).toBe(true)
      }
    })

    it('refuses other audiences, a missing or protected lxm, and chat for an unprivileged session', async () => {
      const plain = await signIn('service-auth-refused')
      for (const params of [
        { lxm: 'app.bsky.actor.getProfile' } as Record<string, string>,
        { aud: 'did:web:evil.example', lxm: 'app.bsky.actor.getProfile' },
        { aud: 'not-a-did', lxm: 'app.bsky.actor.getProfile' },
        { aud: 'did:web:api.bsky.app' },
        { aud: 'did:web:api.bsky.app', lxm: 'not an nsid' },
        {
          aud: 'did:web:api.bsky.app',
          lxm: 'com.atproto.server.createAppPassword'
        },
        {
          aud: 'did:web:api.bsky.app',
          lxm: 'com.atproto.identity.updateHandle'
        },
        {
          aud: 'did:web:api.bsky.app',
          lxm: 'com.atproto.admin.getAccountInfo'
        },
        {
          aud: 'did:web:api.bsky.app',
          lxm: 'com.atproto.temp.checkSignupQueue'
        },
        { aud: 'did:web:api.bsky.chat', lxm: 'chat.bsky.convo.listConvos' },
        { aud: 'did:web:api.bsky.app', lxm: 'chat.bsky.convo.listConvos' }
      ]) {
        const res = await serviceAuth(plain.token, params)
        expect(res.status).toBe(400)
        expect((await res.json()).error).toBe('InvalidRequest')
      }
    })

    it('caps exp at 60 seconds, and at an hour for a video upload', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-11-28T12:00:00.000Z'))
      const now = Math.floor(Date.now() / 1000)
      const { token } = await signIn('service-auth-exp')
      const exp = async (aud: string, lxm: string, seconds: number) => {
        const res = await serviceAuth(token, {
          aud,
          lxm,
          exp: String(now + seconds)
        })
        const body = await res.json()
        return res.status === 200
          ? decodeJwt(body.token).payload.exp - now
          : body.error
      }
      const appView = 'did:web:api.bsky.app'
      const video = 'did:web:video.bsky.app'
      const upload = 'com.atproto.repo.uploadBlob'
      expect(await exp(appView, 'app.bsky.actor.getProfile', 30)).toBe(30)
      expect(await exp(appView, 'app.bsky.actor.getProfile', 60)).toBe(60)
      expect(await exp(appView, 'app.bsky.actor.getProfile', 61)).toBe(
        'BadExpiration'
      )
      expect(await exp(appView, 'app.bsky.actor.getProfile', 0)).toBe(
        'BadExpiration'
      )
      expect(await exp(video, upload, 1800)).toBe(1800)
      // The app sends exp = its own clock + 1,800 s, so a device a few
      // seconds ahead must still be issued a token.
      expect(await exp(video, upload, 1830)).toBe(1830)
      expect(await exp(video, upload, 3600)).toBe(3600)
      expect(await exp(video, upload, 3601)).toBe('BadExpiration')
      expect(await exp(appView, upload, 120)).toBe('BadExpiration')
      expect(await exp(video, 'app.bsky.video.getJobStatus', 120)).toBe(
        'BadExpiration'
      )

      const garbage = await serviceAuth(token, {
        aud: appView,
        lxm: upload,
        exp: 'soon'
      })
      expect(garbage.status).toBe(400)
      expect((await garbage.json()).error).toBe('InvalidRequest')
    })

    it('floors an exp with a fractional part', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-11-28T12:00:00.000Z'))
      const now = Math.floor(Date.now() / 1000)
      const { token } = await signIn('service-auth-fraction')
      const res = await serviceAuth(token, {
        aud: 'did:web:api.bsky.app',
        lxm: 'app.bsky.actor.getProfile',
        exp: `${now + 30}.75`
      })
      expect(res.status).toBe(200)
      const { payload } = decodeJwt(
        ((await res.json()) as { token: string }).token
      )
      expect(payload.exp).toBe(now + 30)
    })

    it('compares lxm with its authority lower-cased', async () => {
      const plain = await signIn('service-auth-case')
      for (const lxm of [
        'COM.ATPROTO.SERVER.createAppPassword',
        'Com.Atproto.Identity.updateHandle',
        'CHAT.BSKY.convo.listConvos'
      ]) {
        const res = await serviceAuth(plain.token, {
          aud: 'did:web:api.bsky.app',
          lxm
        })
        expect(res.status).toBe(400)
        expect((await res.json()).error).toBe('InvalidRequest')
      }
      const res = await serviceAuth(plain.token, {
        aud: 'did:web:api.bsky.app',
        lxm: 'APP.Bsky.actor.getProfile'
      })
      expect(res.status).toBe(200)
      const { payload } = decodeJwt(
        ((await res.json()) as { token: string }).token
      )
      expect(payload.lxm).toBe('app.bsky.actor.getProfile')
    })

    it('issues an upload token for this PDS itself, only for uploadBlob and for up to an hour', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-11-28T12:00:00.000Z'))
      const now = Math.floor(Date.now() / 1000)
      const { did, token } = await signIn('service-auth-own')
      const own = getPdsConfig()![TEST_DOMAIN].did
      expect(own).toBe(`did:web:${PDS_HOSTNAME}`)

      const ok = await serviceAuth(token, {
        aud: own,
        lxm: 'com.atproto.repo.uploadBlob',
        exp: String(now + 3600)
      })
      expect(ok.status).toBe(200)
      const { payload } = decodeJwt(
        ((await ok.json()) as { token: string }).token
      )
      expect(payload).toMatchObject({
        iss: did,
        aud: own,
        lxm: 'com.atproto.repo.uploadBlob',
        exp: now + 3600
      })

      const tooLong = await serviceAuth(token, {
        aud: own,
        lxm: 'com.atproto.repo.uploadBlob',
        exp: String(now + 3601)
      })
      expect((await tooLong.json()).error).toBe('BadExpiration')
      for (const lxm of [
        'com.atproto.repo.createRecord',
        'app.bsky.actor.getProfile'
      ]) {
        const res = await serviceAuth(token, { aud: own, lxm })
        expect(res.status).toBe(400)
        expect((await res.json()).error).toBe('InvalidRequest')
      }
    })
  })

  it('spends the account’s budget on getServiceAuth and checkAccountStatus', async () => {
    const { token } = await signIn('budget-account')
    for (const [handler, nsid, query] of [
      [
        handleGetServiceAuth,
        'com.atproto.server.getServiceAuth',
        '?aud=did:web:api.bsky.app&lxm=app.bsky.actor.getProfile'
      ],
      [handleCheckAccountStatus, 'com.atproto.server.checkAccountStatus', '']
    ] as const) {
      const consume = vi
        .spyOn(database, 'consumeRateLimit')
        .mockResolvedValueOnce({
          allowed: false,
          retryAfterSeconds: 7,
          limit: 0,
          remaining: 0,
          resetAt: 0,
          durationSeconds: 0
        })
      const res = await call(handler, nsid, { token, query })
      consume.mockRestore()
      expect(res.status).toBe(429)
      expect(res.headers.get('retry-after')).toBe('7')
    }
  })

  it('checkAccountStatus answers the local repo’s head and counts', async () => {
    const { did, token } = await signIn('account-status')
    await createPdsRecord(database, {
      did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: 'hello',
        createdAt: '2026-11-28T00:00:00.000Z'
      }
    })
    const repo = (await database.getPdsRepo({ did }))!
    const res = await call(
      handleCheckAccountStatus,
      'com.atproto.server.checkAccountStatus',
      { token }
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual({
      activated: true,
      validDid: true,
      repoCommit: repo.rootCid,
      repoRev: repo.rev,
      repoBlocks: expect.any(Number),
      indexedRecords: 1,
      privateStateValues: 0,
      expectedBlobs: 0,
      importedBlobs: 0
    })
    expect(body.repoBlocks).toBeGreaterThan(1)
  })

  it('points account administration to the website’s Settings', async () => {
    for (const nsid of [
      'com.atproto.server.createAccount',
      'com.atproto.server.deleteAccount',
      'com.atproto.server.updateEmail',
      'com.atproto.server.deactivateAccount',
      'com.atproto.identity.updateHandle',
      'com.atproto.identity.submitPlcOperation'
    ]) {
      const res = await call(handleAccountManagement, nsid, { method: 'POST' })
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({
        error: 'Forbidden',
        message: `Manage your account in Settings › Other networks on ${TEST_DOMAIN}.`
      })
    }
  })

  // resolveHandle is a public read and answers without one (above).
  it('needs an access token for every account read and write', async () => {
    for (const [handler, nsid, method] of [
      [handleGetPreferences, 'app.bsky.actor.getPreferences', 'GET'],
      [handlePutPreferences, 'app.bsky.actor.putPreferences', 'POST'],
      [handleGetServiceAuth, 'com.atproto.server.getServiceAuth', 'GET'],
      [handleCheckAccountStatus, 'com.atproto.server.checkAccountStatus', 'GET']
    ] as const) {
      const res = await call(handler, nsid, { method })
      expect(res.status).toBe(401)
      expect((await res.json()).error).toBe('AuthenticationRequired')
    }
    expect(safeRemoteFetch).not.toHaveBeenCalled()
  })
})
