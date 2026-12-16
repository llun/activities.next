/** @vitest-size medium */
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { blueskyPostId } from '@/lib/services/bluesky/records'
import { getMastodonStatus } from '@/lib/services/mastodon/getMastodonStatus'
import { getFilteredTimelinePage } from '@/lib/services/timelines/getFilteredTimelinePage'
import { mainTimelineRule } from '@/lib/services/timelines/main'
import { Timeline } from '@/lib/services/timelines/types'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { Status, StatusType } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

// Home groups a fediverse post P and its Bluesky copy Q into one entry, after
// the block, mute, moderation and hide filters (blueskyPairGrouping.ts).
describe('Home groups a post and its Bluesky copy', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
  })

  afterAll(async () => {
    await database.destroy()
  })

  let sequence = 0
  const BASE = Date.now() - 60 * 60 * 1000

  const createProfile = async (username: string) => {
    await database.createAccount({
      email: `${username}@${TEST_DOMAIN}`,
      username,
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: `priv-${username}`,
      publicKey: `pub-${username}`
    })
    return `https://${TEST_DOMAIN}/users/${username}`
  }

  // Maya (A) with a hosted Bluesky account (B, merged with A), and Noor.
  // With `linked`, Maya links an outside Bluesky account instead; with
  // `ownRepo`, her hosted account is still on the profile (the shape before
  // the ownership migration, no merge row).
  const seed = async ({
    linked = false,
    ownRepo = false
  }: { linked?: boolean; ownRepo?: boolean } = {}) => {
    sequence += 1
    const name = `maya${sequence}`
    const maya = await createProfile(name)
    const noor = await createProfile(`noor${sequence}`)
    const did = `did:plc:${name
      .replace(/\d/g, (digit) => 'abcdefghij'[Number(digit)])
      .padEnd(24, 'q')}`
    const handle = `${name}.pds.${TEST_DOMAIN}`
    if (ownRepo) {
      await database.createPdsRepo({
        did,
        actorId: maya,
        domain: TEST_DOMAIN,
        handle,
        signingKey: `v1:key-${name}`,
        signingKeyDid: `did:key:zQ3sh${name}`,
        status: 'active'
      })
    } else if (!linked) {
      await database.initializePdsRepo({
        did,
        actorId: maya,
        domain: TEST_DOMAIN,
        signingKey: 'v1:key',
        signingKeyDid: `did:key:zQ3sh${name}`,
        rootCid: 'bafy-root',
        rev: '3k00000000001',
        handle,
        blocks: [],
        events: []
      })
    }
    await database.saveBlueskyAccount({
      actorId: maya,
      did,
      handle,
      pdsUrl: linked ? 'https://pds.example.net/' : `https://${TEST_DOMAIN}`,
      authType: linked ? 'app_password' : 'hosted',
      domainHandle: false
    })
    const bluesky = (await database.upsertBlueskyActor({
      did,
      handle
    })) as string

    const blueskyPost = async (rkey: string, text: string, at: number) =>
      (await database.upsertBlueskyPost({
        uri: `at://${did}/app.bsky.feed.post/${rkey}`,
        cid: `cid-${rkey}`,
        did,
        rkey,
        actorId: bluesky,
        text: `<p>${text}</p>`,
        createdAt: at,
        attachments: []
      }))!.statusId
    const fediversePost = async (rkey: string, text: string) => {
      const id = `${maya}/statuses/${rkey}`
      await database.createNote({
        id,
        url: id,
        actorId: maya,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text
      })
      return id
    }
    // P and its posted copy Q, both dated `at`.
    const pair = async (rkey: string, text: string, at: number) => {
      const p = await fediversePost(rkey, text)
      await database.claimBlueskyCrosspost({ statusId: p, actorId: maya, did })
      const attemptId = await database.beginBlueskyCrosspostAttempt({
        statusId: p
      })
      await database.markBlueskyCrosspostPosted({
        statusId: p,
        attemptId: attemptId!,
        uri: `at://${did}/app.bsky.feed.post/${rkey}`,
        cid: `cid-${rkey}`
      })
      const q = await blueskyPost(rkey, text, at)
      return { p, q }
    }
    const addToHome = async (
      actorId: string,
      statusId: string,
      createdAt: number
    ) => {
      const status = await database.getStatus({ statusId })
      await database.createTimelineStatus({
        actorId,
        status: status!,
        timeline: Timeline.MAIN,
        createdAt
      })
    }
    return {
      maya,
      noor,
      did,
      handle,
      bluesky,
      blueskyPost,
      fediversePost,
      pair,
      addToHome
    }
  }

  const ids = (statuses: Status[]) => statuses.map((status) => status.id)

  const readHome = (
    actorId: string,
    params: Partial<Parameters<typeof getFilteredTimelinePage>[0]> = {}
  ) =>
    getFilteredTimelinePage({
      database,
      timeline: Timeline.MAIN,
      actorId,
      filterContext: 'home',
      ...params
    })

  // Walks the whole Home with the web cursor, `limit` rows a page.
  const readAllPages = async (actorId: string, limit: number) => {
    const seen: string[] = []
    let maxStatusId: string | null = null
    for (let page = 0; page < 20; page++) {
      const result = await readHome(actorId, { limit, maxStatusId })
      seen.push(...ids(result.statuses))
      if (!result.nextMaxStatusId) break
      maxStatusId = result.nextMaxStatusId
    }
    return seen
  }

  it('shows the pair once, as the fediverse post with the Bluesky label, beside posts on one network', async () => {
    const s = await seed()
    const { p, q } = await s.pair('3kpairone', 'Rangefinder', BASE + 3000)
    const blueskyOnly = await s.blueskyPost('3konly', 'Only here', BASE + 2000)
    const fediverseOnly = await s.fediversePost('fedonly', 'Only there')
    for (const viewer of [s.noor, s.maya]) {
      await s.addToHome(viewer, p, BASE + 3000)
      await s.addToHome(viewer, q, BASE + 3000)
      await s.addToHome(viewer, blueskyOnly, BASE + 2000)
      await s.addToHome(viewer, fediverseOnly, BASE + 1000)
    }

    for (const viewer of [s.noor, s.maya]) {
      const { statuses } = await readHome(viewer)
      expect(ids(statuses)).toEqual([p, blueskyOnly, fediverseOnly])
      const qRow = await database.getStatus({ statusId: q })
      expect(statuses[0]).toMatchObject({
        blueskyCopy: {
          url: `https://bsky.app/profile/${s.did}/post/3kpairone`,
          statusId: q,
          path: `/@${encodeURIComponent(qRow!.actor!.username)}@bsky.app/${qRow!.publicId}`
        }
      })
      expect(statuses[1]).not.toHaveProperty('fediverseCopy')
      expect(statuses[1]).not.toHaveProperty('blueskyCopy')
    }

    // A page reads the pairs once, batched, whatever it holds.
    const statements = await testDb.captureQueries(async () => {
      const page = await database.getStatusesByIds({
        statusIds: [p, q, blueskyOnly, fediverseOnly],
        currentActorId: s.noor
      })
      expect(page[1]).toHaveProperty('fediverseCopy.statusId', p)
    })
    expect(
      statements.filter(
        (statement) =>
          statement.sql.includes('bluesky_crossposts') &&
          statement.sql.includes('bluesky_accounts') &&
          statement.sql.includes('"apStatusId"')
      )
    ).toHaveLength(1)

    // The copy, read on its own, links back to the fediverse post.
    const pRow = await database.getStatus({ statusId: p })
    expect(
      await database.getStatus({ statusId: q, currentActorId: s.noor })
    ).toMatchObject({
      fediverseCopy: {
        statusId: p,
        url: p,
        path: `/@${pRow!.actor!.username}@${TEST_DOMAIN}/${pRow!.publicId}`
      }
    })
  })

  it('gives a signed-out viewer only the copy’s bsky.app link, and Mastodon apps neither field', async () => {
    const s = await seed()
    const { p, q } = await s.pair('3ksignedout', 'Signed out', BASE + 1000)
    const url = `https://bsky.app/profile/${s.did}/post/3ksignedout`

    const single = await database.getStatus({ statusId: p })
    expect(single?.blueskyCopy).toEqual({ url, statusId: null, path: null })
    expect(await database.getStatus({ statusId: q })).not.toHaveProperty(
      'fediverseCopy'
    )
    const page = await database.getStatusesByIds({ statusIds: [p, q] })
    expect(page[0].blueskyCopy).toEqual({ url, statusId: null, path: null })
    expect(page[1]).not.toHaveProperty('fediverseCopy')

    // A signed-in viewer gets both, and a Mastodon app neither.
    const [post, copy] = await database.getStatusesByIds({
      statusIds: [p, q],
      currentActorId: s.noor
    })
    expect(post.blueskyCopy?.statusId).toBe(q)
    expect(copy.fediverseCopy?.statusId).toBe(p)
    for (const status of [post, copy]) {
      const mastodon = await getMastodonStatus(database, status, s.noor)
      expect(mastodon).not.toBeNull()
      expect(mastodon).not.toHaveProperty('blueskyCopy')
      expect(mastodon).not.toHaveProperty('fediverseCopy')
      expect(JSON.stringify(mastodon)).not.toContain('Copy"')
    }
  })

  it('links the copy back only while its fediverse post is stored and public', async () => {
    const s = await seed()
    const narrowed = await s.pair('3knarrowed', 'Narrowed', BASE + 1000)
    const gone = await s.pair('3kgone', 'Gone', BASE + 2000)
    const copies = async () =>
      database.getStatusesByIds({
        statusIds: [narrowed.q, gone.q],
        currentActorId: s.noor
      })
    expect(
      (await copies()).map((status) => status.fediverseCopy?.statusId)
    ).toEqual([narrowed.p, gone.p])

    // Public moved from `to` to `cc` (unlisted), and a post row gone while
    // its cross-post row is still there.
    await db
      .updateTable('recipients')
      .set({ type: 'cc' })
      .where('statusId', '=', narrowed.p)
      .where('type', '=', 'to')
      .execute()
    await db.deleteFrom('statuses').where('id', '=', gone.p).execute()
    for (const status of await copies()) {
      expect(status).not.toHaveProperty('fediverseCopy')
    }
    const single = await database.getStatus({
      statusId: gone.q,
      currentActorId: s.noor
    })
    expect(single).not.toHaveProperty('fediverseCopy')
  })

  it('serves the pair exactly once across a page boundary, either way round, and fills the page', async () => {
    const s = await seed()
    const newer = await s.fediversePost('newer', 'Newer')
    // P is the last row of page 1 and Q the first of page 2 ...
    const first = await s.pair('3kfirst', 'First', BASE + 5000)
    // ... and then Q last, P first (Q's Home row is newer).
    const second = await s.pair('3ksecond', 'Second', BASE + 3000)
    const older = await s.fediversePost('older', 'Older')
    await s.addToHome(s.noor, newer, BASE + 6000)
    await s.addToHome(s.noor, first.p, BASE + 5001)
    await s.addToHome(s.noor, first.q, BASE + 5000)
    await s.addToHome(s.noor, second.q, BASE + 3001)
    await s.addToHome(s.noor, second.p, BASE + 3000)
    await s.addToHome(s.noor, older, BASE + 1000)

    // limit 2: [newer, P1] | [Q1 dropped, Q2 dropped, P2 ... ] filled to 2.
    const pageOne = await readHome(s.noor, { limit: 2 })
    expect(ids(pageOne.statuses)).toEqual([newer, first.p])
    const pageTwo = await readHome(s.noor, {
      limit: 2,
      maxStatusId: pageOne.nextMaxStatusId
    })
    expect(ids(pageTwo.statuses)).toEqual([second.p, older])

    for (const limit of [1, 2, 3, 4]) {
      expect(await readAllPages(s.noor, limit)).toEqual([
        newer,
        first.p,
        second.p,
        older
      ])
    }

    // A dropped copy is a valid cursor: paging below it skips nothing.
    const belowCopy = await readHome(s.noor, { maxStatusId: second.q })
    expect(ids(belowCopy.statuses)).toEqual([second.p, older])
    // since_id and min_id above a cursor never serve the copy either.
    const sinceOlder = await readHome(s.noor, { sinceStatusId: older })
    expect(ids(sinceOlder.statuses)).toEqual([newer, first.p, second.p])
    const minFromOlder = await readHome(s.noor, {
      minStatusId: older,
      limit: 1
    })
    expect(ids(minFromOlder.statuses)).toEqual([second.p])
    const minFromCopy = await readHome(s.noor, {
      minStatusId: second.p,
      limit: 1
    })
    expect(ids(minFromCopy.statuses)).toEqual([first.p])
  })

  it('groups only after the filters: a muted, blocked, listed, hidden or unreadable half leaves the other', async () => {
    // Noor mutes A and follows B: she sees Q.
    const muted = await seed()
    const mutedPair = await muted.pair('3kmuted', 'Muted', BASE + 1000)
    await muted.addToHome(muted.noor, mutedPair.p, BASE + 1000)
    await muted.addToHome(muted.noor, mutedPair.q, BASE + 1000)
    await database.createMute({
      actorId: muted.noor,
      targetActorId: muted.maya,
      notifications: true,
      endsAt: null
    })
    expect(ids((await readHome(muted.noor)).statuses)).toEqual([mutedPair.q])

    // Noor blocks B and follows A: she sees P.
    const blocked = await seed()
    const blockedPair = await blocked.pair('3kblocked', 'Blocked', BASE + 1000)
    await blocked.addToHome(blocked.noor, blockedPair.p, BASE + 1000)
    await blocked.addToHome(blocked.noor, blockedPair.q, BASE + 1000)
    await database.createBlock({
      actorId: blocked.noor,
      targetActorId: blocked.bluesky,
      uri: `${blocked.noor}/blocks/b`
    })
    expect(ids((await readHome(blocked.noor)).statuses)).toEqual([
      blockedPair.p
    ])

    // A is in an exclusive list: P leaves Home, Q stays.
    const listed = await seed()
    const listedPair = await listed.pair('3klisted', 'Listed', BASE + 1000)
    await listed.addToHome(listed.noor, listedPair.p, BASE + 1000)
    await listed.addToHome(listed.noor, listedPair.q, BASE + 1000)
    const list = await database.createList({
      actorId: listed.noor,
      title: 'Cameras',
      exclusive: true
    })
    await database.addListAccounts({
      listId: list.id,
      actorId: listed.noor,
      targetActorIds: [listed.maya]
    })
    expect(ids((await readHome(listed.noor)).statuses)).toEqual([listedPair.q])

    // A "hide" filter matching only P (the copy's text differs) shows Q; one
    // matching both hides both.
    const hidden = await seed()
    const hiddenPair = await hidden.pair('3khidden', 'Shutter', BASE + 1000)
    await db
      .updateTable('statuses')
      .set({ content: JSON.stringify({ text: '<p>Lens</p>' }) })
      .where('id', '=', hiddenPair.q)
      .execute()
    await hidden.addToHome(hidden.noor, hiddenPair.p, BASE + 1000)
    await hidden.addToHome(hidden.noor, hiddenPair.q, BASE + 1000)
    const filter = await database.createFilter({
      actorId: hidden.noor,
      title: 'No shutters',
      context: ['home'],
      filterAction: 'hide',
      expiresAt: null,
      keywords: [{ keyword: 'Shutter' }]
    })
    expect(ids((await readHome(hidden.noor)).statuses)).toEqual([hiddenPair.q])
    await database.addFilterKeyword({
      actorId: hidden.noor,
      filterId: filter.id,
      keyword: 'Lens'
    })
    expect(ids((await readHome(hidden.noor)).statuses)).toEqual([])

    // P was filtered out on an earlier page: Q is still checked by id.
    const across = await seed()
    const acrossPair = await across.pair('3kacross', 'Across', BASE + 1000)
    await across.addToHome(across.noor, acrossPair.p, BASE + 1001)
    await across.addToHome(across.noor, acrossPair.q, BASE + 1000)
    await database.createMute({
      actorId: across.noor,
      targetActorId: across.maya,
      notifications: true,
      endsAt: null
    })
    expect(await readAllPages(across.noor, 1)).toEqual([acrossPair.q])
  })

  it('keeps the copy when the post is not in this Home, and does not group a network view', async () => {
    const s = await seed()
    const { p, q } = await s.pair('3knet', 'Network', BASE + 1000)
    // Noor follows only B: Q, ungrouped.
    await s.addToHome(s.noor, q, BASE + 1000)
    expect(ids((await readHome(s.noor)).statuses)).toEqual([q])
    // Maya's own Home holds both; each network view shows its own half.
    await s.addToHome(s.maya, p, BASE + 1000)
    await s.addToHome(s.maya, q, BASE + 1000)
    expect(ids((await readHome(s.maya)).statuses)).toEqual([p])
    expect(
      ids((await readHome(s.maya, { network: 'bluesky' })).statuses)
    ).toEqual([q])
    expect(
      ids((await readHome(s.maya, { network: 'activitypub' })).statuses)
    ).toEqual([p])
    // Only Home groups: the direct feed passes no membership check.
    await database.createTimelineStatus({
      actorId: s.maya,
      status: (await database.getStatus({ statusId: p }))!,
      timeline: Timeline.DIRECT
    })
    await database.createTimelineStatus({
      actorId: s.maya,
      status: (await database.getStatus({ statusId: q }))!,
      timeline: Timeline.DIRECT
    })
    expect(
      ids(
        (
          await getFilteredTimelinePage({
            database,
            timeline: Timeline.DIRECT,
            actorId: s.maya
          })
        ).statuses
      ).sort()
    ).toEqual([p, q].sort())
  })

  it('hides both halves when the profile is suspended, and keeps both when it is silenced', async () => {
    const s = await seed()
    const { p, q } = await s.pair('3kmod', 'Moderated', BASE + 2000)
    const blueskyOnly = await s.blueskyPost('3kmodonly', 'B only', BASE + 1000)
    await s.addToHome(s.noor, p, BASE + 2000)
    await s.addToHome(s.noor, q, BASE + 2000)
    await s.addToHome(s.noor, blueskyOnly, BASE + 1000)

    await database.setActorSuspended({ actorId: s.maya, suspended: true })
    expect(ids((await readHome(s.noor)).statuses)).toEqual([])
    expect(
      ids((await readHome(s.noor, { network: 'bluesky' })).statuses)
    ).toEqual([])
    await database.setActorSuspended({ actorId: s.maya, suspended: false })

    await database.setActorSilenced({ actorId: s.maya, silenced: true })
    expect(ids((await readHome(s.noor)).statuses)).toEqual([p, blueskyOnly])
  })

  it('hides both halves when a profile with an outside-linked Bluesky account is suspended', async () => {
    const s = await seed({ linked: true })
    const { p, q } = await s.pair('3klinkedmod', 'Linked', BASE + 2000)
    const blueskyOnly = await s.blueskyPost('3klinkedonly', 'B', BASE + 1000)
    await s.addToHome(s.noor, p, BASE + 2000)
    await s.addToHome(s.noor, q, BASE + 2000)
    await s.addToHome(s.noor, blueskyOnly, BASE + 1000)
    expect(ids((await readHome(s.noor)).statuses)).toEqual([p, blueskyOnly])

    await database.setActorSuspended({ actorId: s.maya, suspended: true })
    expect(ids((await readHome(s.noor)).statuses)).toEqual([])
    expect(
      ids((await readHome(s.noor, { network: 'bluesky' })).statuses)
    ).toEqual([])
  })

  it('keeps a purged suspended profile’s Bluesky posts out of Home, and a purge of an unmoderated profile changes nothing', async () => {
    const bluesky = async (actorId: string) =>
      db
        .selectFrom('actors')
        .select(['suspendedAt', 'silencedAt', 'sensitizedAt'])
        .where('id', '=', actorId)
        .executeTakeFirstOrThrow()

    const suspended = await seed({ linked: true })
    const kept = await suspended.blueskyPost('3kpurged', 'B', BASE + 1000)
    await suspended.addToHome(suspended.noor, kept, BASE + 1000)
    await database.setActorSuspended({
      actorId: suspended.maya,
      suspended: true
    })
    await database.setActorSilenced({ actorId: suspended.maya, silenced: true })
    expect(ids((await readHome(suspended.noor)).statuses)).toEqual([])
    await database.deleteActorData({ actorId: suspended.maya })
    expect(
      await database.getBlueskyAccountByDid({ did: suspended.did })
    ).toBeNull()
    expect(await bluesky(suspended.bluesky)).toMatchObject({
      suspendedAt: expect.anything(),
      silencedAt: expect.anything(),
      sensitizedAt: null
    })
    expect(ids((await readHome(suspended.noor)).statuses)).toEqual([])

    const plain = await seed({ linked: true })
    const shown = await plain.blueskyPost('3kplainpurge', 'B', BASE + 1000)
    await plain.addToHome(plain.noor, shown, BASE + 1000)
    await database.deleteActorData({ actorId: plain.maya })
    expect(await bluesky(plain.bluesky)).toEqual({
      suspendedAt: null,
      silencedAt: null,
      sensitizedAt: null
    })
    expect(ids((await readHome(plain.noor)).statuses)).toEqual([shown])
  })

  it.each([
    ['merged hosted', {}],
    ['profile-owned hosted', { ownRepo: true }]
  ])(
    'keeps a purged suspended profile’s %s Bluesky actor suspended after the purge',
    async (_shape, options) => {
      const s = await seed(options)
      await database.setActorSuspended({ actorId: s.maya, suspended: true })

      // The purge also deletes the DID's stored posts, so what this proves is
      // the state left on the Bluesky actor.
      await database.deleteActorData({ actorId: s.maya })
      expect(await database.getBlueskyAccountByDid({ did: s.did })).toBeNull()
      const states = await database.getModerationStatesForActors({
        actorIds: [s.bluesky]
      })
      expect(states.get(s.bluesky)?.suspendedAt).toEqual(expect.any(Number))
    }
  )

  it('carries a purged profile’s moderation only to the DIDs it held', async () => {
    const actorState = async (actorId: string) =>
      db
        .selectFrom('actors')
        .select(['suspendedAt', 'silencedAt'])
        .where('id', '=', actorId)
        .executeTakeFirstOrThrow()

    const purged = await seed({ linked: true })
    // Another profile's outside link and another profile's merged hosted
    // account.
    const otherLinked = await seed({ linked: true })
    const otherHosted = await seed()
    // A Bluesky owner with its own account row, named by a merge row that
    // points at the purged profile but is not valid (the owner is on no
    // account, so the merge is not followed).
    const strayDid = 'did:plc:straymergeownerqqqqqqqqq'
    const stray = (await database.upsertBlueskyActor({
      did: strayDid,
      handle: 'stray.bsky.social'
    })) as string
    await db
      .insertInto('bluesky_accounts')
      .values({
        actorId: stray,
        did: strayDid,
        handle: 'stray.bsky.social',
        pdsUrl: 'https://pds.example.net/',
        authType: 'app_password'
      })
      .execute()
    await db
      .insertInto('bluesky_profile_merges')
      .values({
        apActorId: purged.maya,
        blueskyActorId: stray,
        generation: 'stray'
      })
      .execute()

    await database.setActorSuspended({ actorId: purged.maya, suspended: true })
    await database.setActorSilenced({ actorId: purged.maya, silenced: true })
    await database.deleteActorData({ actorId: purged.maya })

    expect(await actorState(purged.bluesky)).toEqual({
      suspendedAt: expect.anything(),
      silencedAt: expect.anything()
    })
    for (const actorId of [otherLinked.bluesky, otherHosted.bluesky, stray]) {
      expect(await actorState(actorId)).toEqual({
        suspendedAt: null,
        silencedAt: null
      })
    }
  })

  it('shows the two halves apart after a split, and as one again after a merge', async () => {
    const s = await seed()
    const { p, q } = await s.pair('3ksplit', 'Split', BASE + 1000)
    await s.addToHome(s.noor, p, BASE + 1001)
    await s.addToHome(s.noor, q, BASE + 1000)
    const merge = await db
      .selectFrom('bluesky_profile_merges')
      .selectAll()
      .where('apActorId', '=', s.maya)
      .executeTakeFirstOrThrow()

    await db
      .deleteFrom('bluesky_profile_merges')
      .where('apActorId', '=', s.maya)
      .execute()
    const split = await readHome(s.noor)
    expect(ids(split.statuses)).toEqual([p, q])
    expect(split.statuses[0]).not.toHaveProperty('blueskyCopy')

    await db
      .insertInto('bluesky_profile_merges')
      .values({ ...merge, createdAt: new Date(merge.createdAt) })
      .execute()
    expect(ids((await readHome(s.noor)).statuses)).toEqual([p])
  })

  it('still drops the owner’s boost of a Bluesky post already in Home, now that the own copy is there', async () => {
    const s = await seed()
    const { q } = await s.pair('3kboost', 'Boosted', BASE + 1000)
    await s.addToHome(s.maya, q, BASE + 1000)
    const maya = await database.getActorFromId({ id: s.maya })
    const original = await database.getStatus({ statusId: q })
    const boost = {
      ...original!,
      id: `${s.maya}/statuses/boost-of-copy`,
      actorId: s.maya,
      type: StatusType.enum.Announce,
      originalStatus: original!
    } as unknown as Status
    expect(
      await mainTimelineRule({ database, currentActor: maya!, status: boost })
    ).toBeNull()
    expect(blueskyPostId(s.did, '3kboost')).toBe(q)
  })
})
