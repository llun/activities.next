import type { LocalDomainScope } from '@/lib/database/kysely/visibility/domainScope'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import {
  getInstanceContactAccount,
  getInstanceStats
} from '@/lib/services/mastodon/instance'
import { getCachedLocalPublicStatusesCount } from '@/lib/services/timelines/localPublicCount'
import { Timeline } from '@/lib/services/timelines/types'
import {
  getCachedTrendingTags,
  resetTrendingTagsCacheForTests
} from '@/lib/services/trends/trendingTagsCache'
import { TEST_DOMAIN } from '@/lib/stub/const'
import { FollowStatus } from '@/lib/types/domain/follow'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

import { getLocalDomainScope, getPaidDomain } from './localScope'

const OTHER = 'other.example'
const PAID = 'paid.example'
const PAID_2 = 'second-paid.example'
const REMOTE = 'remote.example'
const LOCAL_DOMAINS = [TEST_DOMAIN, OTHER, PAID, PAID_2]
const ALL = [...LOCAL_DOMAINS, REMOTE]

const nameOn = (domain: string) => `zq${domain.replace(/[^a-z]/g, '')}`
const actorOn = (domain: string) => `https://${domain}/users/${nameOn(domain)}`
const domainOf = (id: string) => new URL(id).host
const domainsOf = (ids: string[]) => [...new Set(ids.map(domainOf))].sort()
const sorted = (domains: string[]) => [...domains].sort()

describe('paid domains apart', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb

  // Every profile posts one public note tagged with a shared tag and one of its
  // own; `viewer` follows someone who follows all of them.
  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    for (const domain of LOCAL_DOMAINS) {
      await database.createAccount({
        email: `member@${domain}`,
        username: nameOn(domain),
        passwordHash: 'password-hash',
        domain,
        privateKey: `private-key-${domain}`,
        publicKey: `public-key-${domain}`
      })
    }
    for (const id of [actorOn(REMOTE), `https://${REMOTE}/users/friend`]) {
      await database.createActor({
        actorId: id,
        username: id.split('/').pop()!,
        domain: REMOTE,
        inboxUrl: `${id}/inbox`,
        sharedInboxUrl: `https://${REMOTE}/inbox`,
        followersUrl: `${id}/followers`,
        publicKey: 'public-key',
        createdAt: 1
      })
    }
    const now = Date.now()
    for (const [index, domain] of ALL.entries()) {
      const id = `${actorOn(domain)}/statuses/1`
      await database.createNote({
        id,
        url: id,
        actorId: actorOn(domain),
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: `zqshared words from ${domain}`,
        createdAt: now - (index + 1) * 1000
      })
      for (const name of ['zqshared', nameOn(domain)]) {
        await database.createTag({
          statusId: id,
          type: 'hashtag',
          name: `#${name}`,
          value: `https://${domain}/tags/${name}`
        })
      }
      await database.createLike({ actorId: actorOn(REMOTE), statusId: id })
      await database.indexStatusSearchDocument({ statusId: id })
      await database.indexActorSearchDocument({ id: actorOn(domain) })
    }
    await database.indexHashtagSearchDocuments({
      hashtags: ['zqshared', ...ALL.map(nameOn)]
    })
    for (const id of ALL.map(actorOn)) {
      const { settings } = await db
        .selectFrom('actors')
        .select('settings')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
      const stored =
        typeof settings === 'string' ? JSON.parse(settings) : settings
      await db
        .updateTable('actors')
        .set({
          settings: JSON.stringify({
            ...stored,
            discoverable: true,
            indexable: true
          })
        })
        .where('id', '=', id)
        .execute()
    }
    for (const domain of ALL) {
      await database.indexActorSearchDocument({ id: actorOn(domain) })
      await database.indexStatusSearchDocument({
        statusId: `${actorOn(domain)}/statuses/1`
      })
    }
  })

  const setPlans = async (domains: string[]) => {
    await db.deleteFrom('domains').execute()
    for (const domain of domains) {
      await database.createServedDomain({ domain, signupPlan: 'shared' })
    }
  }

  beforeEach(async () => {
    resetTrendingTagsCacheForTests()
    await setPlans([PAID, PAID_2])
  })

  afterAll(async () => {
    await database.destroy()
  })

  it.each([
    [PAID, { only: PAID }],
    ['PAID.example', { only: PAID }],
    [TEST_DOMAIN, { except: [PAID, PAID_2] }],
    [OTHER, { except: [PAID, PAID_2] }],
    [null, { except: [PAID, PAID_2] }]
  ])('scopes the views of %s', async (host, scope) => {
    await expect(getLocalDomainScope(database, host)).resolves.toEqual(scope)
  })

  it('has no scope while no domain sells a plan, and never takes the primary for one', async () => {
    await setPlans([TEST_DOMAIN])
    await expect(getLocalDomainScope(database, TEST_DOMAIN)).resolves.toBeNull()
    await expect(getPaidDomain(database, TEST_DOMAIN)).resolves.toBeNull()
    await setPlans([])
    await database.createServedDomain({ domain: PAID })
    await expect(getLocalDomainScope(database, PAID)).resolves.toBeNull()
    await expect(getPaidDomain(database, PAID)).resolves.toBeNull()
  })

  // What each host lists: this server's own profiles, and for the views that
  // also carry remote content (`withRemote`) the remote one too.
  const hosts: [string, string | null, string[]][] = [
    ['without a paid domain', null, LOCAL_DOMAINS],
    ['on the primary', TEST_DOMAIN, [TEST_DOMAIN, OTHER]],
    ['on another free domain', OTHER, [TEST_DOMAIN, OTHER]],
    ['on a paid domain', PAID, [PAID]]
  ]

  describe.each(hosts)('%s', (_, host, local) => {
    let scope: LocalDomainScope | null = null
    const withRemote = sorted([...local, REMOTE])

    beforeEach(async () => {
      scope = host ? await getLocalDomainScope(database, host) : null
    })

    it('lists the local public timeline', async () => {
      const statuses = await database.getTimeline({
        timeline: Timeline.LOCAL_PUBLIC,
        scope
      })
      expect(domainsOf(statuses.map(({ id }) => id))).toEqual(sorted(local))
      await expect(
        database.getLocalPublicStatusesCount(100, scope)
      ).resolves.toBe(local.length)
    })

    it('leaves the federated timeline alone', async () => {
      const statuses = await database.getTimeline({
        timeline: Timeline.FEDERATED_PUBLIC,
        scope
      })
      const unscoped = await database.getTimeline({
        timeline: Timeline.FEDERATED_PUBLIC
      })
      expect(statuses.map(({ id }) => id)).toEqual(unscoped.map(({ id }) => id))
    })

    it('trends its own posts and tags', async () => {
      const ids = await database.getTrendingStatusCandidateIds({
        days: 7,
        scope
      })
      expect(domainsOf(ids)).toEqual(sorted(local))

      const expected = host === PAID ? local : [...local, REMOTE]
      const tags = await database.getTrendingTags({
        days: 7,
        limit: 20,
        offset: 0,
        scope
      })
      expect(tags.find(({ name }) => name === 'zqshared')?.uses).toBe(
        expected.length
      )
      expect(sorted(tags.map(({ name }) => name))).toEqual(
        sorted(['zqshared', ...expected.map(nameOn)])
      )
      const history = await database.getTagDailyHistory({
        names: ['zqshared'],
        days: 7,
        scope
      })
      expect(
        history.get('zqshared')?.reduce((sum, { uses }) => sum + uses, 0)
      ).toBe(expected.length)
    })

    it.each([true, false])(
      'lists its directory (local=%s)',
      async (isLocal) => {
        const actors = await database.getLocalMastodonActors({
          localDomain: host ?? TEST_DOMAIN,
          limit: 40,
          offset: 0,
          order: 'new',
          local: isLocal,
          scope
        })
        const found = new Set(actors.map(({ username }) => username))
        expect(ALL.filter((domain) => found.has(nameOn(domain)))).toEqual(
          isLocal && host === null
            ? [TEST_DOMAIN]
            : isLocal
              ? local.filter((domain) => domain === host)
              : host === PAID
                ? local
                : [...local, REMOTE]
        )
      }
    )

    it('finds accounts, posts and tags', async () => {
      const accounts = await database.searchAccountIds({
        q: 'zq',
        limit: 20,
        scope
      })
      expect(domainsOf(accounts)).toEqual(withRemote)

      const statuses = await database.searchStatusIds({
        q: 'zqshared',
        limit: 20,
        currentActorId: 'https://remote.example/users/nobody',
        scope
      })
      expect(domainsOf(statuses)).toEqual(withRemote)

      const tags = await database.searchHashtags({ q: 'zq', limit: 20, scope })
      expect(sorted(tags.map(({ name }) => name))).toEqual(
        sorted(['zqshared', ...withRemote.map(nameOn)])
      )
      const linkHost = host === PAID ? PAID : TEST_DOMAIN
      expect(new Set(tags.map(({ url }) => domainOf(url)))).toEqual(
        new Set([linkHost])
      )
    })

    it('lists a tag’s posts', async () => {
      const statuses = await database.getStatusesByHashtag({
        hashtag: 'zqshared',
        limit: 20,
        scope
      })
      expect(domainsOf(statuses.map(({ id }) => id))).toEqual(withRemote)
      const own = await database.getStatusesByHashtag({
        hashtag: 'zqshared',
        limit: 20,
        local: true,
        scope
      })
      expect(domainsOf(own.map(({ id }) => id))).toEqual(sorted(local))
      // Without a scope it reads the running counter, which this seed skips.
      if (scope) {
        await expect(
          database.getHashtagCounter({ hashtag: 'zqshared', scope })
        ).resolves.toBe(withRemote.length)
      }
    })

    it('counts its own users and posts', async () => {
      await expect(database.getNodeInfoStats({ scope })).resolves.toEqual({
        totalUsers: local.length,
        localPosts: local.length,
        activeMonth: local.length,
        activeHalfyear: local.length
      })
    })

    it('suggests its own profiles', async () => {
      const friend = `https://${REMOTE}/users/friend`
      const viewer = actorOn(host ?? OTHER)
      await db.deleteFrom('follows').execute()
      for (const [actorId, targetActorId] of [
        [viewer, friend],
        ...ALL.map((domain) => [friend, actorOn(domain)])
      ]) {
        await database.createFollow({
          actorId,
          targetActorId,
          status: FollowStatus.enum.Accepted,
          inbox: `${actorId}/inbox`,
          sharedInbox: `${actorId}/inbox`
        })
      }
      const suggestions = await database.getFriendsOfFriendsSuggestions({
        actorId: viewer,
        limit: 20,
        scope
      })
      const expected = (host === PAID ? local : [...local, REMOTE]).filter(
        (domain) => actorOn(domain) !== viewer
      )
      expect(
        domainsOf(suggestions.map(({ targetActorId }) => targetActorId))
      ).toEqual(sorted(expected))
    })
  })

  it('never names the other domains of this server as peers', async () => {
    const peersOn = async (host: string) =>
      database.getInstancePeers({
        localDomain: host,
        scope: await getLocalDomainScope(database, host)
      })
    await expect(peersOn(PAID)).resolves.toEqual([REMOTE])
    await expect(peersOn(TEST_DOMAIN)).resolves.toEqual([OTHER, REMOTE].sort())
    await setPlans([])
    await expect(peersOn(TEST_DOMAIN)).resolves.toEqual(
      [OTHER, PAID, PAID_2, REMOTE].sort()
    )
  })

  it('never serves one host the cached answer of another', async () => {
    const [primary, paid] = await Promise.all(
      [TEST_DOMAIN, PAID].map((host) => getLocalDomainScope(database, host))
    )
    const tagUses = async (scope: LocalDomainScope | null) =>
      (
        await getCachedTrendingTags(database, {
          days: 7,
          limit: 20,
          offset: 0,
          scope
        })
      ).trendingTags.find(({ name }) => name === 'zqshared')?.uses

    // Twice: the second round is answered from the caches.
    for (let round = 0; round < 2; round++) {
      await expect(tagUses(primary)).resolves.toBe(3)
      await expect(tagUses(paid)).resolves.toBe(1)
      await expect(
        getCachedLocalPublicStatusesCount(database, 10, primary)
      ).resolves.toBe(2)
      await expect(
        getCachedLocalPublicStatusesCount(database, 10, paid)
      ).resolves.toBe(1)
      await expect(getInstanceStats(database, PAID)).resolves.toMatchObject({
        userCount: 1,
        statusCount: 1,
        domainCount: 1
      })
      await expect(
        getInstanceStats(database, TEST_DOMAIN)
      ).resolves.toMatchObject({ userCount: 2, statusCount: 2, domainCount: 2 })
    }
  })

  describe('contact account', () => {
    const contactOn = async (host: string) =>
      (await getInstanceContactAccount(database, host))?.username ?? null

    beforeEach(async () => {
      await db.updateTable('accounts').set({ role: 'admin' }).execute()
    })

    it('names the server’s admin on a free domain and nobody on a paid one', async () => {
      await expect(contactOn(TEST_DOMAIN)).resolves.not.toBeNull()
      await expect(contactOn(OTHER)).resolves.not.toBeNull()
      await expect(contactOn(PAID)).resolves.toBeNull()
    })

    it('names only a usable profile of the paid domain itself', async () => {
      const setContact = (contactActorId: string) =>
        database.updateServedDomain({ domain: PAID, contactActorId })

      await setContact(actorOn(PAID))
      await expect(contactOn(PAID)).resolves.toBe(nameOn(PAID))
      await setContact(actorOn(TEST_DOMAIN))
      await expect(contactOn(PAID)).resolves.toBeNull()

      await setContact(actorOn(PAID))
      await db
        .updateTable('actors')
        .set({ suspendedAt: new Date() })
        .where('id', '=', actorOn(PAID))
        .execute()
      await expect(contactOn(PAID)).resolves.toBeNull()
      await db.updateTable('actors').set({ suspendedAt: null }).execute()
    })
  })
})
