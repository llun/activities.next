import { NextRequest } from 'next/server'

import { getTestSQLDatabaseWithInstance } from '@/lib/database/testUtils'
import { TEST_DOMAIN } from '@/lib/stub/const'
import { EXTERNAL_ACTOR1, seedExternal1 } from '@/lib/stub/seed/external1'
import { urlToId } from '@/lib/utils/urlToId'

const { database, db } = getTestSQLDatabaseWithInstance()

const ADMIN_ACTOR_ID = `https://${TEST_DOMAIN}/users/admin`
const TARGET_ACTOR_ID = `https://${TEST_DOMAIN}/users/target`
let adminAccountId = ''

const mockPublish = vi.fn()
const mockGetAdminFromSession = vi.fn()

vi.mock('@/lib/database', () => ({
  getDatabase: () => database
}))
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: vi
    .fn()
    .mockResolvedValue({ user: { email: `admin@${TEST_DOMAIN}` } })
}))
vi.mock('@/lib/utils/getAdminFromSession', () => ({
  getAdminFromSession: (...args: unknown[]) => mockGetAdminFromSession(...args)
}))
vi.mock('@/lib/services/queue', () => ({
  getQueue: () => ({ publish: mockPublish })
}))

// Loaded after the mocks are registered.
let listRoute: typeof import('./route')
let listRouteV2: typeof import('@/app/api/v2/admin/accounts/route')
let idRoute: typeof import('./[id]/route')
let actionRoute: typeof import('./[id]/action/route')
let unsuspendRoute: typeof import('./[id]/unsuspend/route')
let approveRoute: typeof import('./[id]/approve/route')
let rejectRoute: typeof import('./[id]/reject/route')
let enableRoute: typeof import('./[id]/enable/route')
let unsilenceRoute: typeof import('./[id]/unsilence/route')

let uniqueCounter = 0
const makeLocalAccount = async () => {
  uniqueCounter += 1
  const username = `local${uniqueCounter}`
  const accountId = await database.createAccount({
    email: `${username}@${TEST_DOMAIN}`,
    username,
    passwordHash: 'hash',
    domain: TEST_DOMAIN,
    privateKey: 'private',
    publicKey: 'public'
  })
  return {
    accountId,
    actorId: `https://${TEST_DOMAIN}/users/${username}`,
    id: urlToId(`https://${TEST_DOMAIN}/users/${username}`)
  }
}

// The id the Admin::Account entity emits: the actor's UUIDv7 publicId, with
// the legacy colon form as the permanent fallback for pre-backfill rows.
const emittedId = async (actorId: string) => {
  const publicIds = await database.getActorPublicIds({ actorIds: [actorId] })
  return publicIds.get(actorId) ?? urlToId(actorId)
}

const adminRequest = (
  path: string,
  init: { method?: string; body?: unknown } = {}
) =>
  new NextRequest(`https://${TEST_DOMAIN}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      Origin: `https://${TEST_DOMAIN}`,
      'content-type': 'application/json'
    },
    ...(init.body ? { body: JSON.stringify(init.body) } : {})
  })

describe('admin accounts API', () => {
  beforeAll(async () => {
    await database.migrate()
    adminAccountId = await database.createAccount({
      email: `admin@${TEST_DOMAIN}`,
      username: 'admin',
      passwordHash: 'hash',
      domain: TEST_DOMAIN,
      privateKey: 'private',
      publicKey: 'public'
    })
    await db
      .updateTable('accounts')
      .set({ role: 'admin' })
      .where('id', '=', adminAccountId)
      .execute()
    await database.createAccount({
      email: `target@${TEST_DOMAIN}`,
      username: 'target',
      passwordHash: 'hash',
      domain: TEST_DOMAIN,
      privateKey: 'private',
      publicKey: 'public'
    })
    await database.createActor(seedExternal1)

    listRoute = await import('./route')
    listRouteV2 = await import('@/app/api/v2/admin/accounts/route')
    idRoute = await import('./[id]/route')
    actionRoute = await import('./[id]/action/route')
    unsuspendRoute = await import('./[id]/unsuspend/route')
    approveRoute = await import('./[id]/approve/route')
    rejectRoute = await import('./[id]/reject/route')
    enableRoute = await import('./[id]/enable/route')
    unsilenceRoute = await import('./[id]/unsilence/route')
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(() => {
    mockPublish.mockReset()
    mockGetAdminFromSession.mockResolvedValue({
      id: adminAccountId,
      defaultActorId: ADMIN_ACTOR_ID
    })
  })

  it('lists accounts and round-trips the id space through GET :id', async () => {
    const listResponse = await listRoute.GET(
      adminRequest('/api/v1/admin/accounts'),
      {
        params: Promise.resolve({})
      }
    )
    expect(listResponse.status).toBe(200)
    const list = await listResponse.json()
    const ids = list.map((account: { id: string }) => account.id)
    expect(ids).toContain(await emittedId(TARGET_ACTOR_ID))
    expect(ids).toContain(await emittedId(EXTERNAL_ACTOR1))

    // The legacy colon id is still accepted as the path param even though the
    // entity now emits the publicId.
    const id = urlToId(TARGET_ACTOR_ID)
    const getResponse = await idRoute.GET(
      adminRequest(`/api/v1/admin/accounts/${id}`),
      { params: Promise.resolve({ id }) }
    )
    expect(getResponse.status).toBe(200)
    const entity = await getResponse.json()
    expect(entity.id).toBe(await emittedId(TARGET_ACTOR_ID))
    expect(entity.username).toBe('target')
    expect(entity.domain).toBeNull()
  })

  it('applies a suspend action, records the audit row, and 422s disabling a remote account', async () => {
    const target = await makeLocalAccount()
    const suspend = await actionRoute.POST(
      adminRequest(`/api/v1/admin/accounts/${target.id}/action`, {
        method: 'POST',
        body: { type: 'suspend', text: 'spam' }
      }),
      { params: Promise.resolve({ id: target.id }) }
    )
    expect(suspend.status).toBe(200)

    const refreshed = await database.getAdminAccount({
      actorId: target.actorId
    })
    expect(refreshed?.actor.suspendedAt).toBeTruthy()
    const audit = await db
      .selectFrom('moderation_actions')
      .selectAll()
      .where('targetActorId', '=', target.actorId)
      .executeTakeFirstOrThrow()
    expect(audit.action).toBe('suspend')
    expect(audit.moderatorAccountId).toBe(adminAccountId)

    // disable is local-only — a remote target 422s.
    const remoteId = urlToId(EXTERNAL_ACTOR1)
    const disableRemote = await actionRoute.POST(
      adminRequest(`/api/v1/admin/accounts/${remoteId}/action`, {
        method: 'POST',
        body: { type: 'disable' }
      }),
      { params: Promise.resolve({ id: remoteId }) }
    )
    expect(disableRemote.status).toBe(422)
  })

  it('unsuspends a suspended account and 422s unsuspending an active one', async () => {
    const target = await makeLocalAccount()
    await database.setActorSuspended({
      actorId: target.actorId,
      suspended: true
    })
    const unsuspend = await unsuspendRoute.POST(
      adminRequest(`/api/v1/admin/accounts/${target.id}/unsuspend`, {
        method: 'POST'
      }),
      { params: Promise.resolve({ id: target.id }) }
    )
    expect(unsuspend.status).toBe(200)
    const entity = await unsuspend.json()
    expect(entity.suspended).toBe(false)

    // Now it is active — a second unsuspend 422s.
    const again = await unsuspendRoute.POST(
      adminRequest(`/api/v1/admin/accounts/${target.id}/unsuspend`, {
        method: 'POST'
      }),
      { params: Promise.resolve({ id: target.id }) }
    )
    expect(again.status).toBe(422)
  })

  it('maps v2 origin=remote to remote actors and short-circuits role_ids[] to empty', async () => {
    const remoteOnly = await listRouteV2.GET(
      adminRequest('/api/v2/admin/accounts?origin=remote'),
      { params: Promise.resolve({}) }
    )
    expect(remoteOnly.status).toBe(200)
    const remoteList = await remoteOnly.json()
    const remoteIds = remoteList.map((account: { id: string }) => account.id)
    expect(remoteIds).toContain(await emittedId(EXTERNAL_ACTOR1))
    expect(remoteIds).not.toContain(await emittedId(TARGET_ACTOR_ID))

    // No roles subsystem: a role_ids[] filter can never match — empty page.
    const byRole = await listRouteV2.GET(
      adminRequest('/api/v2/admin/accounts?role_ids[]=3'),
      { params: Promise.resolve({}) }
    )
    expect(byRole.status).toBe(200)
    expect(await byRole.json()).toEqual([])
  })

  // listAdminAccountsResponse emits the same id the Admin::Account entity
  // carries (now the actor's publicId), and nothing ever decoded
  // max_id/since_id/min_id back before getAdminAccounts' exact
  // `where('id', ...)` cursor lookup — so a page 2 request with the emitted
  // cursor silently ignored it and returned page 1 again. This round-trips the
  // emitted cursor through the accept side, whatever encoding it carries.
  it.each([
    {
      description: 'v1',
      get: () => listRoute.GET,
      path: '/api/v1/admin/accounts'
    },
    {
      description: 'v2',
      get: () => listRouteV2.GET,
      path: '/api/v2/admin/accounts'
    }
  ])(
    'paginates past page 1 using the emitted Link-header max_id cursor ($description)',
    async ({ get, path }) => {
      await makeLocalAccount()
      await makeLocalAccount()
      await makeLocalAccount()

      const page1 = await get()(adminRequest(`${path}?limit=1`), {
        params: Promise.resolve({})
      })
      expect(page1.status).toBe(200)
      const page1Accounts = await page1.json()
      expect(page1Accounts).toHaveLength(1)

      const link = page1.headers.get('link') ?? ''
      const nextMatch = /<([^>]+)>;\s*rel="next"/.exec(link)
      expect(nextMatch).not.toBeNull()
      const nextUrl = new URL(nextMatch![1])
      const maxId = nextUrl.searchParams.get('max_id')
      expect(maxId).toBeTruthy()

      const page2 = await get()(
        adminRequest(`${path}?limit=1&max_id=${maxId}`),
        { params: Promise.resolve({}) }
      )
      expect(page2.status).toBe(200)
      const page2Accounts = await page2.json()
      expect(page2Accounts).toHaveLength(1)
      // The cursor must have advanced past page 1's account, not returned it
      // again.
      expect(page2Accounts[0].id).not.toBe(page1Accounts[0].id)
    }
  )

  it.each([
    { description: 'approve on a remote account 422s', route: 'approve' },
    { description: 'reject on a remote account 422s', route: 'reject' },
    { description: 'enable on a remote account 422s', route: 'enable' }
  ])('$description', async ({ route }) => {
    const remoteId = urlToId(EXTERNAL_ACTOR1)
    const req = adminRequest(`/api/v1/admin/accounts/${remoteId}/${route}`, {
      method: 'POST'
    })
    const params = { params: Promise.resolve({ id: remoteId }) }
    const handler =
      route === 'approve'
        ? approveRoute.POST
        : route === 'reject'
          ? rejectRoute.POST
          : enableRoute.POST
    const response = await handler(req, params)
    expect(response.status).toBe(422)
  })

  it('rejects a pending account (deletes it) but 422s an already-approved one', async () => {
    const active = await makeLocalAccount()
    const activeReject = await rejectRoute.POST(
      adminRequest(`/api/v1/admin/accounts/${active.id}/reject`, {
        method: 'POST'
      }),
      { params: Promise.resolve({ id: active.id }) }
    )
    expect(activeReject.status).toBe(422)

    const pending = await makeLocalAccount()
    await db
      .updateTable('accounts')
      .set({ approvedAt: null })
      .where('id', '=', pending.accountId)
      .execute()
    const pendingReject = await rejectRoute.POST(
      adminRequest(`/api/v1/admin/accounts/${pending.id}/reject`, {
        method: 'POST'
      }),
      { params: Promise.resolve({ id: pending.id }) }
    )
    expect(pendingReject.status).toBe(200)
    // The account and its actor are gone.
    expect(
      await database.getAdminAccount({ actorId: pending.actorId })
    ).toBeNull()
  })

  it('enables a disabled account and unsilences a silenced one', async () => {
    const disabled = await makeLocalAccount()
    await database.setAccountDisabled({
      accountId: disabled.accountId,
      disabled: true
    })
    const enabled = await enableRoute.POST(
      adminRequest(`/api/v1/admin/accounts/${disabled.id}/enable`, {
        method: 'POST'
      }),
      { params: Promise.resolve({ id: disabled.id }) }
    )
    expect(enabled.status).toBe(200)
    expect((await enabled.json()).disabled).toBe(false)

    const silenced = await makeLocalAccount()
    await database.setActorSilenced({
      actorId: silenced.actorId,
      silenced: true
    })
    const unsilenced = await unsilenceRoute.POST(
      adminRequest(`/api/v1/admin/accounts/${silenced.id}/unsilence`, {
        method: 'POST'
      }),
      { params: Promise.resolve({ id: silenced.id }) }
    )
    expect(unsilenced.status).toBe(200)
    expect((await unsilenced.json()).silenced).toBe(false)
  })

  it('resolves a linked report when an action carries report_id', async () => {
    const target = await makeLocalAccount()
    const report = await database.createReport({
      actorId: ADMIN_ACTOR_ID,
      targetActorId: target.actorId
    })

    const response = await actionRoute.POST(
      adminRequest(`/api/v1/admin/accounts/${target.id}/action`, {
        method: 'POST',
        body: { type: 'silence', report_id: report.id }
      }),
      { params: Promise.resolve({ id: target.id }) }
    )
    expect(response.status).toBe(200)

    const resolved = await db
      .selectFrom('reports')
      .selectAll()
      .where('id', '=', report.id)
      .executeTakeFirstOrThrow()
    expect(resolved.actionTaken).toBe(true)
    expect(resolved.actionTakenByActorId).toBe(ADMIN_ACTOR_ID)
  })

  it('requires suspension before DELETE and then schedules the purge job', async () => {
    const target = await makeLocalAccount()

    const tooEarly = await idRoute.DELETE(
      adminRequest(`/api/v1/admin/accounts/${target.id}`, { method: 'DELETE' }),
      { params: Promise.resolve({ id: target.id }) }
    )
    expect(tooEarly.status).toBe(422)
    expect(mockPublish).not.toHaveBeenCalled()

    await database.setActorSuspended({
      actorId: target.actorId,
      suspended: true
    })
    const deleted = await idRoute.DELETE(
      adminRequest(`/api/v1/admin/accounts/${target.id}`, { method: 'DELETE' }),
      { params: Promise.resolve({ id: target.id }) }
    )
    expect(deleted.status).toBe(200)
    expect(mockPublish).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'DeleteActorJob' })
    )
  })

  it('refuses to restrict or delete the admin’s own account', async () => {
    const ownId = urlToId(ADMIN_ACTOR_ID)
    for (const type of ['suspend', 'silence', 'disable', 'sensitive']) {
      const response = await actionRoute.POST(
        adminRequest(`/api/v1/admin/accounts/${ownId}/action`, {
          method: 'POST',
          body: { type }
        }),
        { params: Promise.resolve({ id: ownId }) }
      )
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({
        error: 'You cannot moderate your own account'
      })
    }
    const own = await database.getAdminAccount({ actorId: ADMIN_ACTOR_ID })
    expect(own?.actor.suspendedAt).toBeFalsy()
    expect(own?.actor.silencedAt).toBeFalsy()

    // Refused before the suspension check, which would answer 422.
    const deleted = await idRoute.DELETE(
      adminRequest(`/api/v1/admin/accounts/${ownId}`, { method: 'DELETE' }),
      { params: Promise.resolve({ id: ownId }) }
    )
    expect(deleted.status).toBe(403)
    expect(mockPublish).not.toHaveBeenCalled()
  })
})
