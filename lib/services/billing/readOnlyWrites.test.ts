import { NextRequest } from 'next/server'
import fs from 'node:fs'
import path from 'node:path'

import { POST as shareHeatmap } from '@/app/api/v1/accounts/[id]/fitness-route-heatmap/share/route'
import { POST as setName } from '@/app/api/v1/accounts/name/route'
import {
  PATCH as editProfile,
  POST as setProfile
} from '@/app/api/v1/accounts/profile/route'
import { POST as setReading } from '@/app/api/v1/accounts/reading-preferences/route'
import { POST as presignArchive } from '@/app/api/v1/fitness/strava/archive/presigned/route'
import { POST as bookmark } from '@/app/api/v1/statuses/[id]/bookmark/route'
import {
  DELETE as deletePost,
  GET as getPost
} from '@/app/api/v1/statuses/[id]/route'
import { POST as createStatus } from '@/app/api/v1/statuses/route'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Database } from '@/lib/database/types'
import { seedDatabase } from '@/lib/stub/database'
import { DatabaseSeed } from '@/lib/stub/scenarios/database'
import { seedActor1 } from '@/lib/stub/seed/actor1'
import { urlToId } from '@/lib/utils/urlToId'

import { DAY_MS } from './access'
import {
  READ_ONLY_ERROR,
  isAccountReadOnly,
  isAllowedWhenReadOnly
} from './readOnlyWrites'

const mockGetServerSession = vi.fn()
vi.mock('@/lib/services/auth/getSession', async () => ({
  getServerAuthSession: () => mockGetServerSession()
}))

let mockDatabase: Database | null = null
vi.mock('@/lib/database', async () => ({ getDatabase: () => mockDatabase }))

vi.mock('@/lib/config', async () => ({
  getBaseURL: () => 'https://llun.test',
  getConfig: () => ({ host: 'llun.test', allowEmails: [] })
}))

vi.mock('@/lib/services/queue', async () => ({
  getQueue: () => ({ publish: vi.fn(), dropsDelayedJobs: false })
}))

vi.mock('next/headers', async () => ({
  cookies: vi.fn().mockResolvedValue({ get: () => undefined })
}))

type Handler = (
  req: NextRequest,
  context: { params: Promise<Record<string, string>> }
) => Promise<Response> | Response

const WRITE_METHODS = /export const (POST|PUT|PATCH)\b/g
const getWriteMethods = (route: string) =>
  [
    ...fs.readFileSync(`app${route}/route.ts`, 'utf8').matchAll(WRITE_METHODS)
  ].map(([, method]) => method)

// Every route a signed-in person writes through, as `/api/v1/x/[id]`.
const writeRoutes = fs
  .readdirSync('app/api', { recursive: true, encoding: 'utf8' })
  .filter((file) => path.basename(file) === 'route.ts')
  .map((file) => `/api/${path.dirname(file)}`)
  .filter((route) => getWriteMethods(route).length > 0)
  .toSorted()

describe('writes of a read-only account', () => {
  it('allows exactly these routes', () => {
    // A route that appears here is open to an account that does not pay. Check
    // that nobody else sees what it changes before adding it.
    expect(
      writeRoutes.flatMap((route) =>
        getWriteMethods(route)
          .filter((method) => isAllowedWhenReadOnly(method, route))
          .map((method) => `${method} ${route}`)
      )
    ).toMatchInlineSnapshot(`
      [
        "POST /api/oauth/userinfo",
        "POST /api/v1/account/archives",
        "POST /api/v1/accounts/[id]/block",
        "POST /api/v1/accounts/[id]/mute",
        "POST /api/v1/accounts/[id]/note",
        "POST /api/v1/accounts/[id]/remove_from_followers",
        "POST /api/v1/accounts/[id]/unblock",
        "POST /api/v1/accounts/[id]/unendorse",
        "POST /api/v1/accounts/[id]/unfollow",
        "POST /api/v1/accounts/[id]/unmute",
        "POST /api/v1/accounts/[id]/unpin",
        "POST /api/v1/accounts/aliases",
        "POST /api/v1/accounts/birthdate",
        "POST /api/v1/accounts/email",
        "POST /api/v1/accounts/email-notifications",
        "POST /api/v1/accounts/email/verify",
        "POST /api/v1/accounts/migration",
        "POST /api/v1/accounts/navigation-preferences",
        "POST /api/v1/accounts/password",
        "POST /api/v1/accounts/profile",
        "POST /api/v1/accounts/push-notifications",
        "POST /api/v1/accounts/reading-preferences",
        "POST /api/v1/actors/cancel-deletion",
        "POST /api/v1/actors/default",
        "POST /api/v1/actors/delete",
        "POST /api/v1/actors/switch",
        "POST /api/v1/announcements/[id]/dismiss",
        "POST /api/v1/billing/checkout",
        "POST /api/v1/billing/portal",
        "POST /api/v1/billing/refresh",
        "POST /api/v1/billing/storage",
        "POST /api/v1/billing/storage/quote",
        "POST /api/v1/bluesky/hosted/move",
        "POST /api/v1/bookmark_folders",
        "PATCH /api/v1/bookmark_folders/[id]",
        "POST /api/v1/conversations/[id]/read",
        "POST /api/v1/domain_blocks",
        "POST /api/v1/emails/confirmations",
        "POST /api/v1/filters",
        "PUT /api/v1/filters/[id]",
        "PATCH /api/v1/filters/[id]",
        "POST /api/v1/fitness/general",
        "POST /api/v1/follow_requests/[id]/reject",
        "POST /api/v1/gallery/albums/membership",
        "PUT /api/v1/gallery/settings",
        "POST /api/v1/held_posts/[id]/appeal",
        "POST /api/v1/markers",
        "POST /api/v1/notifications",
        "POST /api/v1/notifications/[id]",
        "POST /api/v1/notifications/[id]/dismiss",
        "POST /api/v1/notifications/clear",
        "PUT /api/v1/notifications/policy",
        "PATCH /api/v1/notifications/policy",
        "POST /api/v1/notifications/read",
        "POST /api/v1/notifications/requests/[id]/accept",
        "POST /api/v1/notifications/requests/[id]/dismiss",
        "POST /api/v1/notifications/requests/accept",
        "POST /api/v1/notifications/requests/dismiss",
        "POST /api/v1/push/subscribe",
        "POST /api/v1/push/subscription",
        "PUT /api/v1/push/subscription",
        "POST /api/v1/reports",
        "POST /api/v1/statuses/[id]/bookmark",
        "PUT /api/v1/statuses/[id]/bookmark_folder",
        "POST /api/v1/statuses/[id]/mute",
        "POST /api/v1/statuses/[id]/quotes/[quoting_status_id]/revoke",
        "POST /api/v1/statuses/[id]/translate",
        "POST /api/v1/statuses/[id]/unbookmark",
        "POST /api/v1/statuses/[id]/unfavourite",
        "POST /api/v1/statuses/[id]/unmute",
        "POST /api/v1/statuses/[id]/unpin",
        "POST /api/v1/statuses/[id]/unreact/[name]",
        "POST /api/v1/statuses/[id]/unreblog",
        "POST /api/v1/statuses/reconcile",
        "POST /api/v1/tags/[tag]/unfeature",
        "POST /api/v1/tags/[tag]/unfollow",
        "POST /api/v2/filters",
        "PUT /api/v2/filters/[id]",
        "PATCH /api/v2/filters/[id]",
        "POST /api/v2/filters/[id]/keywords",
        "POST /api/v2/filters/[id]/statuses",
        "PUT /api/v2/filters/keywords/[id]",
        "PATCH /api/v2/filters/keywords/[id]",
        "POST /api/v2/notifications/[group_key]/dismiss",
        "PATCH /api/v2/notifications/policy",
        "PUT /api/v2/notifications/policy",
      ]
    `)
  })

  it('is refused by every other route that finds out itself who asks', () => {
    // These do not go through a guard, which would have refused it.
    const unguarded = writeRoutes.filter((route) => {
      const source = fs.readFileSync(`app${route}/route.ts`, 'utf8')
      return (
        /resolveSession(Actor|Account)\(|getServerAuthSession\(/.test(source) &&
        !/(AuthenticatedGuard|OAuthGuard\w*)[(<]/.test(source)
      )
    })
    expect(unguarded).toContain('/api/v1/fitness/strava/archive/presigned')
    expect(
      unguarded.filter(
        (route) =>
          getWriteMethods(route).some(
            (method) => !isAllowedWhenReadOnly(method, route)
          ) &&
          !fs
            .readFileSync(`app${route}/route.ts`, 'utf8')
            .includes('await refuseReadOnlyWrite(')
      )
    ).toEqual([])
  })

  it('allows POST under both addresses of the OpenID user info', () => {
    expect(isAllowedWhenReadOnly('POST', '/oauth/userinfo')).toBe(true)
  })

  it.each(['GET', 'HEAD', 'OPTIONS', 'DELETE'])('allows every %s', (method) => {
    expect(isAllowedWhenReadOnly(method, '/api/v1/statuses')).toBe(true)
  })

  it.each([
    '/api/v1/statuses',
    '/api/v1/accounts/1/follow',
    '/api/v1/accounts/1/unmute/x',
    '/x/api/v1/markers'
  ])('refuses POST %s', (route) => {
    expect(isAllowedWhenReadOnly('POST', route)).toBe(false)
  })

  describe('through the routes', () => {
    const { database, prepare, destroy } = createTestDatabase()
    const post = urlToId(`${DatabaseSeed.actors.primary.id}/statuses/post-1`)
    let accountId: string

    beforeAll(async () => {
      await prepare()
      await database.migrate()
      await seedDatabase(database)
      mockDatabase = database
      mockGetServerSession.mockResolvedValue({
        user: { email: seedActor1.email }
      })
      const actor = await database.getActorFromEmail({
        email: seedActor1.email
      })
      accountId = actor!.account!.id
    })

    afterAll(async () => {
      await destroy()
    })

    const lapse = (daysAgo: number) =>
      database.saveBillingSubscription({
        accountId,
        plan: 'domain',
        status: 'canceled',
        provider: 'stripe',
        lapsedAt: Date.now() - daysAgo * DAY_MS
      })

    const send = (
      handler: unknown,
      method: string,
      route: string,
      params: Record<string, string> = {},
      body: object = {}
    ) =>
      (handler as Handler)(
        new NextRequest(`https://llun.test${route}`, {
          method,
          headers: {
            origin: 'https://llun.test',
            'content-type': 'application/json'
          },
          ...(method === 'GET' ? {} : { body: JSON.stringify(body) })
        }),
        { params: Promise.resolve(params) }
      )
    const createPost = () =>
      send(createStatus, 'POST', '/api/v1/statuses', {}, { status: 'Hi' })

    it('lets an account without a plan, or in its grace days, post', async () => {
      expect((await createPost()).status).toBe(200)
      await lapse(13)
      expect((await createPost()).status).toBe(200)
    })

    it.each([15, 50, 100])(
      'refuses publishing %i days after payment stopped',
      async (days) => {
        await lapse(days)
        for (const response of [
          await createPost(),
          await send(setName, 'POST', '/api/v1/accounts/name'),
          await send(
            shareHeatmap,
            'POST',
            `/api/v1/accounts/${post}/fitness-route-heatmap/share`,
            { id: post }
          ),
          await send(
            presignArchive,
            'POST',
            '/api/v1/fitness/strava/archive/presigned'
          )
        ]) {
          expect(response.status).toBe(403)
          await expect(response.json()).resolves.toEqual({
            error: READ_ONLY_ERROR
          })
        }
      }
    )

    it('refuses an account that never paid', async () => {
      await database.saveBillingSubscription({
        accountId,
        plan: 'domain',
        status: 'pending',
        provider: 'stripe'
      })
      expect((await createPost()).status).toBe(403)
    })

    it('still lets it read, change its settings, save a post and delete its own', async () => {
      await lapse(50)
      const route = `/api/v1/statuses/${post}`
      for (const response of [
        await send(getPost, 'GET', route, { id: post }),
        await send(bookmark, 'POST', `${route}/bookmark`, { id: post }),
        await send(
          setReading,
          'POST',
          '/api/v1/accounts/reading-preferences',
          {},
          { expandSpoilers: true }
        ),
        await send(deletePost, 'DELETE', route, { id: post })
      ]) {
        expect(response.status).not.toBe(403)
        expect(response.status).toBeLessThan(500)
      }
      await expect(
        database.getStatus({
          statusId: `${DatabaseSeed.actors.primary.id}/statuses/post-1`
        })
      ).resolves.toBeNull()
    })

    it('lets it hide its profile but not change what the profile says', async () => {
      await lapse(50)
      const saveProfile = (fields: Record<string, string>) => {
        const body = new FormData()
        for (const [name, value] of Object.entries(fields))
          body.set(name, value)
        return (setProfile as Handler)(
          new NextRequest('https://llun.test/api/v1/accounts/profile', {
            method: 'POST',
            headers: { origin: 'https://llun.test' },
            body
          }),
          { params: Promise.resolve({}) }
        )
      }
      const approves = async () =>
        (await database.getActorFromEmail({ email: seedActor1.email }))!
          .manuallyApprovesFollowers
      for (const fields of [
        { name: 'New name' },
        { summary: '' },
        { iconUrl: '' },
        { 'fields[0][name]': 'Site', 'fields[0][value]': 'https://a.test' }
      ] as Record<string, string>[]) {
        expect(
          (await saveProfile({ ...fields, manuallyApprovesFollowers: 'on' }))
            .status
        ).toBe(403)
      }
      expect(
        (await send(editProfile, 'PATCH', '/api/v1/accounts/profile')).status
      ).toBe(403)
      await saveProfile({ manuallyApprovesFollowers: 'on' })
      await expect(approves()).resolves.toBe(true)
    })

    it('is over once the plan is paid', async () => {
      await lapse(50)
      await expect(isAccountReadOnly(database, accountId)).resolves.toBe(true)
      await database.saveBillingSubscription({
        accountId,
        plan: 'domain',
        status: 'active',
        provider: 'stripe'
      })
      expect((await createPost()).status).toBe(200)
    })
  })

  it('never applies without an account', async () => {
    await expect(
      isAccountReadOnly({ getBillingSubscription: vi.fn() }, null)
    ).resolves.toBe(false)
  })
})
