import { NextRequest } from 'next/server'

import type { Config } from '@/lib/config'
import { getTestSQLDatabase } from '@/lib/database/testUtils'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { deleteServerSetting } from '@/lib/database/testing/fixtures'
import { invalidateDomainIdentityCache } from '@/lib/services/domains/domainIdentity'
import {
  SERVED_DOMAIN_REFRESH_MS,
  refreshServedDomains,
  resetServedDomainsForTests
} from '@/lib/services/domains/servedDomainSnapshot'
import { MAX_STORED_MEDIA_ATTACHMENTS } from '@/lib/services/mastodon/constants'
import { invalidateServerSettingsCache } from '@/lib/services/serverSettings'

import { GET } from './route'

let mockDatabase: ReturnType<typeof getTestSQLDatabase> | null = null
vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

vi.mock('@/lib/config', () => ({
  getConfig: vi.fn(),
  buildBaseURL: (host: string) => `https://${host}`
}))

const baseConfig = {
  host: 'llun.test',
  trustedHosts: ['alias.llun.test'],
  serviceName: undefined,
  serviceDescription: undefined,
  languages: ['en'],
  mediaStorage: undefined,
  registrationOpen: true,
  push: {
    vapidPublicKey: 'test-vapid-public-key',
    vapidPrivateKey: 'test-vapid-private-key',
    vapidEmail: 'mailto:push@llun.test'
  },
  email: { type: 'smtp', serviceFromAddress: 'admin@llun.test' }
}

const params = { params: Promise.resolve({}) }

describe('GET /api/v2/instance', () => {
  const { database, db } = createTestDatabase({ backend: 'sqlite' })

  beforeAll(async () => {
    await database.migrate()
    mockDatabase = database
  })

  afterAll(async () => {
    mockDatabase = null
    await database.destroy()
  })

  beforeEach(async () => {
    const config =
      await vi.importMock<typeof import('@/lib/config')>('@/lib/config')
    vi.mocked(config.getConfig).mockReturnValue(baseConfig as unknown as Config)
  })

  it('advertises WebP, GIF and AVIF but not HEIC', async () => {
    const response = await GET(
      new NextRequest('https://llun.test/api/v2/instance'),
      params
    )
    const types = (await response.json()).configuration.media_attachments
      .supported_mime_types
    expect(types).toEqual(
      expect.arrayContaining(['image/webp', 'image/gif', 'image/avif'])
    )
    expect(types).not.toContain('image/heic')
  })

  it('serves the instance payload for an unauthenticated request', async () => {
    // No OAuthGuard mock: the route must work without any Authorization header,
    // matching Mastodon's public v2 instance endpoint. If a guard is ever
    // re-added, this tokenless request would fail.
    const response = await GET(
      new NextRequest('https://llun.test/api/v2/instance'),
      params
    )
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      domain: 'llun.test'
    })
  })

  it.each([
    {
      name: 'the configured host by default',
      headers: {} as Record<string, string>,
      expected: 'llun.test'
    },
    {
      name: 'a trusted forwarded host',
      headers: { 'x-forwarded-host': 'alias.llun.test' },
      expected: 'alias.llun.test'
    },
    {
      name: 'the configured host when the forwarded host is untrusted',
      headers: { 'x-forwarded-host': 'evil.example' },
      expected: 'llun.test'
    }
  ])('reports $name', async ({ headers, expected }) => {
    const response = await GET(
      new NextRequest('https://llun.test/api/v2/instance', { headers }),
      params
    )
    await expect(response.json()).resolves.toMatchObject({
      domain: expected
    })
  })

  it('passes the request domain to getInstanceStats', async () => {
    const peersSpy = vi
      .spyOn(database, 'getInstancePeers')
      .mockResolvedValue([])
    try {
      await GET(
        new NextRequest('https://llun.test/api/v2/instance', {
          headers: { 'x-forwarded-host': 'alias.llun.test' }
        }),
        params
      )
      expect(peersSpy).toHaveBeenCalledWith({
        localDomain: 'alias.llun.test',
        scope: null
      })
    } finally {
      peersSpy.mockRestore()
    }
  })

  it('includes stored instance rules in position order', async () => {
    const second = await database.createInstanceRule({
      text: 'Be kind to each other',
      hint: 'Harassment is not tolerated',
      position: 2
    })
    const first = await database.createInstanceRule({
      text: 'No spam',
      hint: '',
      position: 1
    })

    const response = await GET(
      new NextRequest('https://llun.test/api/v2/instance'),
      params
    )
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.rules).toEqual([
      { id: first.id, text: 'No spam', hint: '' },
      {
        id: second.id,
        text: 'Be kind to each other',
        hint: 'Harassment is not tolerated'
      }
    ])
  })

  it('completes the v2 entity with usage, thumbnail, icon and api versions', async () => {
    const response = await GET(
      new NextRequest('https://llun.test/api/v2/instance'),
      params
    )
    const body = await response.json()
    expect(body.usage).toEqual({ users: { active_month: 0 } })
    expect(body.thumbnail).toEqual({
      url: 'https://llun.test/logo.png',
      description: `The ${body.title} logo`,
      versions: {
        '@1x': 'https://llun.test/logo.png',
        '@2x': 'https://llun.test/logo.png'
      }
    })
    expect(body.icon).toEqual([
      { src: 'https://llun.test/icon-192.png', size: '192x192' },
      { src: 'https://llun.test/icon-512.png', size: '512x512' }
    ])
    expect(body.api_versions).toEqual({ mastodon: 7 })
  })

  it('serves the Mastodon 4.6 account and alt-text limits while staying on API version 7', async () => {
    const response = await GET(
      new NextRequest('https://llun.test/api/v2/instance'),
      params
    )
    const body = await response.json()
    expect(body.configuration.accounts).toEqual({
      max_display_name_length: 255,
      max_note_length: 500,
      max_featured_tags: 10,
      max_pinned_statuses: expect.any(Number),
      max_profile_fields: 4,
      profile_field_name_limit: 255,
      profile_field_value_limit: 2047
    })
    expect(body.configuration.media_attachments.description_limit).toBe(1500)
    // Version 10 promises Collections, which this server does not serve.
    expect(body.api_versions.mastodon).toBe(7)
  })

  it('advertises Mastodon 4.5 quote support via api_versions without a streaming capability', async () => {
    const response = await GET(
      new NextRequest('https://llun.test/api/v2/instance'),
      params
    )
    const body = await response.json()
    // Mastodon clients gate quote authoring on api_versions.mastodon >= 7 (4.5).
    expect(body.api_versions.mastodon).toBeGreaterThanOrEqual(7)
    // Streaming stays un-advertised so clients fall back to REST polling.
    expect(body.configuration.urls.streaming).toBe('')
  })

  it('serves streaming and vapid configuration', async () => {
    const response = await GET(
      new NextRequest('https://llun.test/api/v2/instance'),
      params
    )
    const body = await response.json()
    expect(body.configuration.urls).toEqual({
      streaming: '',
      terms_of_service: null,
      privacy_policy: null
    })
    expect(body.configuration.vapid).toEqual({
      public_key: 'test-vapid-public-key'
    })
  })

  // Mastodon 4.4's REST::InstanceSerializer#configuration lists the policy
  // pages under urls, on the domain the request arrived on.
  it('links the policy pages of the visited domain once they are set', async () => {
    await database.setServerSettings([
      { key: 'policies.termsOfService', value: 'Be excellent' },
      { key: 'policies.privacyPolicy', value: 'No logs' }
    ])
    invalidateServerSettingsCache(database)
    try {
      const body = await (
        await GET(
          new NextRequest('https://llun.test/api/v2/instance', {
            headers: { 'x-forwarded-host': 'alias.llun.test' }
          }),
          params
        )
      ).json()
      expect(body.configuration.urls).toEqual({
        streaming: '',
        terms_of_service: 'https://alias.llun.test/terms-of-service',
        privacy_policy: 'https://alias.llun.test/privacy-policy'
      })
    } finally {
      await deleteServerSetting(db, { key: 'policies.termsOfService' })
      await deleteServerSetting(db, { key: 'policies.privacyPolicy' })
      invalidateServerSettingsCache(database)
    }
  })

  it('advertises the stored media ceiling as max_media_attachments', async () => {
    const response = await GET(
      new NextRequest('https://llun.test/api/v2/instance'),
      params
    )
    const body = await response.json()
    expect(body.configuration.statuses.max_media_attachments).toBe(
      MAX_STORED_MEDIA_ATTACHMENTS
    )
  })

  it('serves the contact email with a null account when no admin exists', async () => {
    const response = await GET(
      new NextRequest('https://llun.test/api/v2/instance'),
      params
    )
    const body = await response.json()
    expect(body.contact).toEqual({ email: 'admin@llun.test', account: null })
  })

  it.each([
    {
      description: 'reports registrations enabled when registration is open',
      registrationOpen: true
    },
    {
      description: 'reports registrations closed when registration is closed',
      registrationOpen: false
    }
  ])('$description', async ({ registrationOpen }) => {
    // Registration state is resolved from server settings (env -> db ->
    // default), so drive it through a stored setting rather than getConfig.
    await database.setServerSettings([
      {
        key: 'registrations.open',
        value: registrationOpen
      }
    ])
    invalidateServerSettingsCache(database)
    try {
      const response = await GET(
        new NextRequest('https://llun.test/api/v2/instance'),
        params
      )
      const body = await response.json()
      expect(body.registrations).toEqual({
        enabled: registrationOpen,
        approval_required: false,
        message: null,
        url: null
      })
    } finally {
      await deleteServerSetting(db, { key: 'registrations.open' })
      invalidateServerSettingsCache(database)
    }
  })

  it('echoes database-backed post and poll limits in configuration', async () => {
    await database.setServerSettings([
      {
        key: 'posts.maxCharacters',
        value: 1000
      },
      { key: 'polls.maxOptions', value: 6 }
    ])
    invalidateServerSettingsCache(database)
    try {
      const response = await GET(
        new NextRequest('https://llun.test/api/v2/instance'),
        params
      )
      const body = await response.json()
      expect(body.configuration.statuses.max_characters).toBe(1000)
      expect(body.configuration.polls.max_options).toBe(6)
    } finally {
      await deleteServerSetting(db, { key: 'posts.maxCharacters' })
      await deleteServerSetting(db, { key: 'polls.maxOptions' })
      invalidateServerSettingsCache(database)
    }
  })

  it('returns empty rules instead of failing when the database is unavailable', async () => {
    mockDatabase = null
    try {
      const response = await GET(
        new NextRequest('https://llun.test/api/v2/instance'),
        params
      )
      expect(response.status).toBe(200)
      const body = await response.json()
      expect(body.domain).toBe('llun.test')
      expect(body.rules).toEqual([])
      expect(body.usage).toEqual({ users: { active_month: 0 } })
      expect(body.contact).toEqual({
        email: 'admin@llun.test',
        account: null
      })
    } finally {
      mockDatabase = database
    }
  })

  it('maps usage.users.active_month from the active-month stat, not another counter', async () => {
    // Distinct counters so a wrong-field mapping (e.g. active_month = userCount)
    // is caught; with the empty test DB all four are 0 and indistinguishable.
    const nodeInfoSpy = vi
      .spyOn(database, 'getNodeInfoStats')
      .mockResolvedValue({
        totalUsers: 9,
        activeMonth: 6,
        activeHalfyear: 8,
        localPosts: 15
      })
    const peersSpy = vi
      .spyOn(database, 'getInstancePeers')
      .mockResolvedValue(['a.test', 'b.test', 'c.test', 'd.test'])
    try {
      const response = await GET(
        new NextRequest('https://llun.test/api/v2/instance'),
        params
      )
      const body = await response.json()
      expect(body.usage.users.active_month).toBe(6)
    } finally {
      nodeInfoSpy.mockRestore()
      peersSpy.mockRestore()
    }
  })

  it('describes the visited domain with its own identity and policies', async () => {
    invalidateDomainIdentityCache(database)
    await database.createServedDomain({
      domain: 'alias.llun.test',
      name: 'Alias Club',
      description: 'The alias',
      contactEmail: 'hello@alias.llun.test',
      termsOfService: 'Alias terms',
      termsOfServiceUpdatedAt: Date.UTC(2026, 0, 1)
    })
    const visit = async (host: string) =>
      (
        await GET(
          new NextRequest('https://llun.test/api/v2/instance', {
            headers: { host }
          }),
          params
        )
      ).json()
    try {
      const alias = await visit('alias.llun.test')
      expect(alias).toMatchObject({
        domain: 'alias.llun.test',
        title: 'Alias Club',
        description: 'The alias',
        contact: { email: 'hello@alias.llun.test' }
      })
      expect(alias.configuration.urls).toMatchObject({
        terms_of_service: 'https://alias.llun.test/terms-of-service',
        privacy_policy: null
      })

      const primary = await visit('llun.test')
      expect(primary).toMatchObject({
        title: 'Activities.next',
        contact: { email: 'admin@llun.test' }
      })
      expect(primary.configuration.urls.terms_of_service).toBeNull()
    } finally {
      await database.deleteServedDomain({ domain: 'alias.llun.test' })
      invalidateDomainIdentityCache(database)
    }
  })

  it('reports the registrations of the domain the request arrived on', async () => {
    const request = () =>
      new NextRequest('https://llun.test/api/v2/instance', {
        headers: { host: 'alias.llun.test' }
      })
    // No row: an env domain's sign-ups are closed until an admin opens them.
    const closed = await (await GET(request(), params)).json()
    expect(closed.registrations.enabled).toBe(false)

    await database.createServedDomain({
      domain: 'alias.llun.test',
      signupsOpen: true
    })
    try {
      const open = await (await GET(request(), params)).json()
      expect(open.registrations.enabled).toBe(true)
    } finally {
      await database.deleteServedDomain({ domain: 'alias.llun.test' })
    }
  })

  // A stale snapshot would not trust the visited Admin › Served domains host yet and
  // describe the primary instead.
  it('refreshes a stale snapshot before reading the visited host', async () => {
    // Loaded before photos.llun.test was turned on, so it does not list it.
    await refreshServedDomains(database)
    await database.createServedDomain({
      domain: 'photos.llun.test',
      status: 'on',
      signupsOpen: false
    })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + SERVED_DOMAIN_REFRESH_MS + 1)
    try {
      const body = await (
        await GET(
          new NextRequest('https://llun.test/api/v2/instance', {
            headers: { host: 'photos.llun.test' }
          }),
          params
        )
      ).json()
      expect(body.domain).toBe('photos.llun.test')
      expect(body.registrations.enabled).toBe(false)
    } finally {
      vi.useRealTimers()
      resetServedDomainsForTests()
      await database.deleteServedDomain({ domain: 'photos.llun.test' })
    }
  })

  it('lists the server rules, then the visited domain’s own, on that host only', async () => {
    const own = await database.createInstanceRule({
      domain: 'alias.llun.test',
      text: 'Alias only',
      hint: 'Only here',
      position: 0
    })
    const elsewhere = await database.createInstanceRule({
      domain: 'other.llun.test',
      text: 'Elsewhere only',
      hint: '',
      position: 0
    })
    const rulesOn = async (host: string) =>
      (
        await (
          await GET(
            new NextRequest('https://llun.test/api/v2/instance', {
              headers: { host }
            }),
            params
          )
        ).json()
      ).rules as { id: string; text: string; hint: string }[]
    try {
      const alias = await rulesOn('alias.llun.test')
      const primary = await rulesOn('llun.test')

      // Server rules first, then the domain's own, ids unique.
      expect(alias.at(-1)).toEqual({
        id: own.id,
        text: 'Alias only',
        hint: 'Only here'
      })
      expect(alias.slice(0, -1)).toEqual(primary)
      expect(new Set(alias.map((rule) => rule.id)).size).toBe(alias.length)
      expect(primary.map((rule) => rule.id)).not.toContain(own.id)
      expect(alias.map((rule) => rule.id)).not.toContain(elsewhere.id)
    } finally {
      await database.deleteInstanceRule({ id: own.id })
      await database.deleteInstanceRule({ id: elsewhere.id })
    }
  })
})
