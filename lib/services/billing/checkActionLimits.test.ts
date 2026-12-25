import type { BlueskyAccount } from '@/lib/database/domains/blueskyAccount/types'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { Actor } from '@/lib/types/domain/actor'
import { FollowStatus } from '@/lib/types/domain/follow'
import type { Status } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import type { MastodonVisibility } from '@/lib/utils/getVisibility'

import {
  type PostLimitInput,
  checkFollowLimit,
  checkFollowingTotal,
  checkInteractionLimit,
  checkMediaUploadLimit,
  checkPostLimits
} from './checkActionLimits'
import type { BillingPlan } from './plans'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

describe('action limits of a plan', () => {
  const { database, prepare, destroy, db } = createTestDatabase()
  let sequence = 0
  // Whole hours ahead of the clock, so no window ends inside a test.
  const now = Date.now() + 100 * DAY_MS

  beforeAll(async () => {
    await prepare()
    await database.migrate()
  })

  afterAll(async () => {
    await destroy()
  })

  const createActor = async (
    plan: BillingPlan | null,
    { ageDays = 0, posts = 0 }: { ageDays?: number; posts?: number } = {}
  ): Promise<Actor> => {
    const username = `member${++sequence}`
    const accountId = await database.createAccount({
      email: `${username}@mail.example`,
      username,
      domain: 'pay.example',
      passwordHash: 'hash',
      privateKey: 'private',
      publicKey: 'public'
    })
    if (plan) {
      await database.saveBillingSubscription({
        accountId,
        plan,
        status: 'active',
        provider: 'stripe',
        paidPeriods: 1
      })
    }
    const actor = (await database.getActorsForAccount({ accountId }))[0]
    for (let index = 0; index < posts; index++) {
      await database.createNote({
        id: `${actor.id}/statuses/${index}`,
        url: `${actor.id}/statuses/${index}`,
        actorId: actor.id,
        text: 'Hello',
        to: [],
        cc: []
      })
    }
    return {
      ...actor,
      account: {
        ...actor.account!,
        emailVerified: true,
        createdAt: now - ageDays * DAY_MS
      }
    }
  }

  const post = (
    actor: Actor,
    input: Partial<PostLimitInput> = {},
    at: number = now
  ) =>
    checkPostLimits(
      database,
      actor,
      async () => ({ text: 'Hello', visibility: 'public', ...input }),
      at
    )

  const before = (
    text: string,
    visibility: MastodonVisibility = 'public',
    mentionedActorIds: string[] = []
  ) => ({ text, visibility, mentionedActorIds })

  const parentPost = (author: Actor, to: string[]) =>
    ({
      type: 'Note',
      actorId: author.id,
      actor: author,
      to,
      cc: []
    }) as unknown as Status

  const follow = (from: Actor, target: Actor) =>
    database.createFollow({
      actorId: from.id,
      targetActorId: target.id,
      status: FollowStatus.enum.Accepted,
      inbox: `${from.id}/inbox`,
      sharedInbox: 'https://pay.example/inbox'
    })

  it('leaves an account without a plan alone, after one read', async () => {
    const actor = await createActor(null)
    const consume = vi.spyOn(database, 'consumeRateLimit')
    const getInput = vi.fn()
    await expect(
      checkPostLimits(database, actor, getInput, now)
    ).resolves.toBeNull()
    await expect(checkInteractionLimit(database, actor)).resolves.toBeNull()
    await expect(checkMediaUploadLimit(database, actor)).resolves.toBeNull()
    await expect(
      checkFollowLimit(database, actor, 'https://far.example/u/a')
    ).resolves.toBeNull()
    expect(getInput).not.toHaveBeenCalled()
    expect(consume).not.toHaveBeenCalled()
    consume.mockRestore()
  })

  it('refuses the post past the hour, then allows the next hour until the day is used up', async () => {
    const actor = await createActor('shared')
    for (let hour = 0; hour < 4; hour++) {
      const at = now + hour * (HOUR_MS + 1)
      for (let index = 0; index < 10; index++) {
        await expect(post(actor, {}, at)).resolves.toBeNull()
      }
      if (hour > 0) continue
      const refusal = await post(actor, {}, at)
      expect(refusal?.error).toBe(
        'You can post up to 10 times per hour. Try again later.'
      )
      expect(refusal?.retry).toMatchObject({ afterSeconds: 3600, limit: 10 })
    }
    await expect(
      post(actor, {}, now + 5 * (HOUR_MS + 1))
    ).resolves.toMatchObject({ retry: { limit: 40 } })
  })

  it('uses nothing up for a post it refuses', async () => {
    const actor = await createActor('shared')
    // The day's 5 links go, one a post, and the sixth post is refused for them.
    for (let index = 0; index < 5; index++) {
      await expect(
        post(actor, { text: `https://a.example/${index}` })
      ).resolves.toBeNull()
    }
    for (let index = 0; index < 8; index++) {
      await expect(
        post(actor, { text: 'https://a.example/next' })
      ).resolves.toMatchObject({ retry: { limit: 5 } })
    }
    // 5 of the hour's 10 posts are left.
    for (let index = 0; index < 5; index++) {
      await expect(post(actor)).resolves.toBeNull()
    }
    await expect(post(actor)).resolves.toMatchObject({ retry: { limit: 10 } })
  })

  it('refuses the action another request took the last place of', async () => {
    const actor = await createActor('shared')
    const results = await Promise.all(
      Array.from({ length: 12 }, () =>
        checkMediaUploadLimit(database, actor, 1, now)
      )
    )
    expect(results.filter((refusal) => refusal === null)).toHaveLength(10)
  })

  it('counts several files at once', async () => {
    const actor = await createActor('shared')
    await expect(
      checkMediaUploadLimit(database, actor, 9, now)
    ).resolves.toBeNull()
    await expect(
      checkMediaUploadLimit(database, actor, 2, now)
    ).resolves.toMatchObject({ retry: { limit: 10 } })
    await expect(
      checkMediaUploadLimit(database, actor, 1, now)
    ).resolves.toBeNull()
  })

  it('counts per account, and a used-up action leaves the others alone', async () => {
    const [actor, other] = [
      await createActor('shared'),
      await createActor('shared')
    ]
    for (let index = 0; index < 30; index++) {
      await expect(
        checkInteractionLimit(database, actor, now)
      ).resolves.toBeNull()
    }
    await expect(
      checkInteractionLimit(database, actor, now)
    ).resolves.toMatchObject({ retry: { limit: 30 } })
    await expect(
      checkInteractionLimit(database, other, now)
    ).resolves.toBeNull()
    await expect(post(actor)).resolves.toBeNull()
  })

  it('limits uploads to 10 a day for a new account', async () => {
    const actor = await createActor('shared')
    for (let index = 0; index < 10; index++) {
      await expect(
        checkMediaUploadLimit(database, actor, 1, now)
      ).resolves.toBeNull()
    }
    await expect(
      checkMediaUploadLimit(database, actor, 1, now)
    ).resolves.toMatchObject({ retry: { limit: 10 } })
  })

  it('allows one link in a post of a new account, and any number later', async () => {
    const text = 'https://a.example and [b](https://b.example/x)'
    const actor = await createActor('shared')
    await expect(post(actor, { text })).resolves.toEqual({
      error: 'New accounts can put up to 1 link in a post.',
      retry: null
    })
    // The same link twice is one link; an edit counts only what it adds.
    await expect(
      post(actor, { text: 'www.a.example www.a.example' })
    ).resolves.toBeNull()
    await expect(
      post(actor, { text, previous: before(text) })
    ).resolves.toBeNull()

    const older = await createActor('shared', { ageDays: 8, posts: 5 })
    await expect(post(older, { text })).resolves.toBeNull()
  })

  it('does not count hashtags as links', async () => {
    await expect(
      post(await createActor('shared'), {
        text: '#one #two https://a.example'
      })
    ).resolves.toBeNull()
  })

  it.each([
    String.raw`[a](https\://a.example) [b](https\://b.example)`,
    '[a](&#104;ttps://a.example) [b](&#104;ttps://b.example)',
    '<a href="https://a.example">a</a> <a class="mention" href=https://b.example>b</a>',
    '[a][1] [b][2]\n\n[1]: https://a.example\n[2]: https://b.example'
  ])('counts the links a reader gets: %s', async (text) => {
    await expect(
      post(await createActor('shared'), { text })
    ).resolves.toMatchObject({ retry: null })
  })

  it('does not count a link again when a post stored as HTML is edited', async () => {
    const actor = await createActor('shared')
    await expect(
      post(actor, {
        text: 'https://a.example/?a=1&b=2 www.b.example @somebody!',
        previous: before(
          '<p><a href="https://a.example/?a=1&amp;b=2" rel="nofollow">a</a> <a href="http://www.b.example">b</a></p>'
        )
      })
    ).resolves.toBeNull()
  })

  it('counts mentions of people who do not follow the author', async () => {
    const actor = await createActor('shared')
    const [follower, stranger] = [
      await createActor(null),
      await createActor(null)
    ]
    await follow(follower, actor)
    const text = `@${follower.username}@pay.example @${stranger.username} @me@far.example @${actor.username}`
    await expect(post(actor, { text })).resolves.toBeNull()
    await expect(
      post(actor, { text: `${text} @you@far.example` })
    ).resolves.toEqual({
      error: "You can mention up to 2 people who don't follow you in a post.",
      retry: null
    })

    // Two were counted above; the author of the post replied to is not.
    const reply = {
      text: `@${stranger.username} @one@far.example @two@far.example`,
      parent: parentPost(stranger, [ACTIVITY_STREAM_PUBLIC])
    }
    await expect(post(actor, reply)).resolves.toBeNull()
    await expect(post(actor, reply)).resolves.toMatchObject({
      retry: { limit: 5 }
    })
  })

  it('does not take an address or a link for a mention', async () => {
    const actor = await createActor('shared')
    const local = await createActor(null)
    await expect(
      post(actor, {
        text: 'a@mail.example b@mail.example c@mail.example https://video.example/@channel'
      })
    ).resolves.toBeNull()
    // With the full stop of a sentence it is still the same person.
    await expect(
      post(actor, {
        text: `@me@far.example. @me@far.example, @${local.username}@pay.example. @${local.username}`
      })
    ).resolves.toBeNull()
  })

  it('counts everyone a direct post reaches', async () => {
    const actor = await createActor('shared')
    const stranger = await createActor(null)
    const refused = { retry: { limit: 0 } }
    const text = `@${stranger.username} hi`

    // An edit that turns a public post direct.
    await expect(
      post(actor, {
        text,
        previous: before(text),
        visibility: 'direct'
      })
    ).resolves.toMatchObject(refused)
    await expect(
      post(actor, {
        text: `${text}!`,
        previous: before(text, 'direct'),
        visibility: 'direct'
      })
    ).resolves.toBeNull()

    // A reply to one's own direct post goes to that post's readers.
    const parent = parentPost(actor, [stranger.id])
    await expect(
      post(actor, { visibility: 'direct', parent })
    ).resolves.toMatchObject(refused)
    // Naming somebody else sends it to them alone, and so does a parent that
    // was not direct.
    const friend = await createActor(null)
    await follow(friend, actor)
    await expect(
      post(actor, {
        text: `@${friend.username} hi`,
        visibility: 'direct',
        parent
      })
    ).resolves.toBeNull()
    await expect(
      post(actor, {
        visibility: 'direct',
        parent: parentPost(actor, [ACTIVITY_STREAM_PUBLIC, stranger.id])
      })
    ).resolves.toBeNull()

    // A name in the content warning addresses nobody.
    await expect(
      post(actor, {
        summary: `@${friend.username}`,
        visibility: 'direct',
        parent
      })
    ).resolves.toMatchObject(refused)

    await follow(stranger, actor)
    await expect(
      post(actor, { visibility: 'direct', parent })
    ).resolves.toBeNull()
  })

  it('counts who a post turned direct reaches without naming them', async () => {
    const actor = await createActor('shared')
    const stranger = await createActor(null)
    const refused = { retry: { limit: 0 } }
    const turned = (input: Partial<PostLimitInput>) =>
      post(actor, { text: 'Buy my stuff', visibility: 'direct', ...input })
    // Mentioned before, or the author of the public post it replies to.
    await expect(
      turned({ previous: before('hi', 'public', [stranger.id]) })
    ).resolves.toMatchObject(refused)
    await expect(
      turned({
        previous: before('nice', 'public', [stranger.id]),
        parent: parentPost(stranger, [ACTIVITY_STREAM_PUBLIC])
      })
    ).resolves.toMatchObject(refused)
    // The readers of the author's own direct post it replies to.
    await expect(
      turned({
        previous: before('note to self'),
        parent: parentPost(actor, [stranger.id])
      })
    ).resolves.toMatchObject(refused)
  })

  it('counts the links of a text whatever its content warning opens', async () => {
    const actor = await createActor('shared')
    const text = 'https://a.example https://b.example'
    for (const summary of ['```', '<!--', '[']) {
      await expect(post(actor, { text, summary })).resolves.toMatchObject({
        retry: null
      })
    }
    await expect(
      post(actor, { text: 'https://a.example', summary: 'https://b.example' })
    ).resolves.toMatchObject({ retry: null })
  })

  it('counts Bluesky handles once a Bluesky account is linked', async () => {
    const actor = await createActor('shared')
    const text = '@a.bsky.social @b.bsky.social, @c.bsky.social'
    await expect(
      post(actor, { text: `${text} me@d.example` })
    ).resolves.toBeNull()
    const linked = vi
      .spyOn(database, 'getBlueskyAccount')
      .mockResolvedValue({} as BlueskyAccount)
    try {
      await expect(post(actor, { text })).resolves.toMatchObject({
        retry: null
      })
      await expect(
        post(actor, { text, previous: before(text) })
      ).resolves.toBeNull()
      await expect(
        post(actor, {
          text: '@a-a.example@bsky.app @b-b.example@bsky.app @c-c.example@bsky.app'
        })
      ).resolves.toMatchObject({ retry: null })
      await expect(post(actor, { summary: text })).resolves.toMatchObject({
        retry: null
      })
      // One person, however the handle is written.
      await expect(
        post(actor, {
          text: '@a.example@bsky.app @a.example @b.example@bsky.app'
        })
      ).resolves.toBeNull()
      // Only a public post goes to Bluesky.
      const friend = await createActor(null)
      await follow(friend, actor)
      await expect(
        post(actor, {
          text: `@${friend.username} see @nytimes.example`,
          visibility: 'direct'
        })
      ).resolves.toBeNull()
    } finally {
      linked.mockRestore()
    }
  })

  it('counts follow requests nobody answered towards the cap', async () => {
    const actor = await createActor('shared')
    const count = vi
      .spyOn(database, 'getActorFollowingCount')
      .mockResolvedValue(499)
    try {
      const target = 'https://far.example/u/next'
      await expect(
        checkFollowingTotal(database, actor, target, now)
      ).resolves.toBeNull()
      await database.createFollow({
        actorId: actor.id,
        targetActorId: 'https://far.example/u/locked',
        status: FollowStatus.enum.Requested,
        inbox: 'https://far.example/inbox',
        sharedInbox: 'https://far.example/inbox'
      })
      await expect(
        checkFollowingTotal(database, actor, target, now)
      ).resolves.toMatchObject({ retry: null })
    } finally {
      count.mockRestore()
    }
  })

  it('does not count boosts towards the first posts of an account', async () => {
    const actor = await createActor('shared', { ageDays: 8, posts: 4 })
    const other = await createActor(null, { posts: 1 })
    await database.createAnnounce({
      id: `${actor.id}/statuses/boost`,
      actorId: actor.id,
      to: [],
      cc: [],
      originalStatusId: `${other.id}/statuses/0`
    })
    await expect(
      database.countActorPosts({ actorId: actor.id, limit: 5 })
    ).resolves.toBe(4)
    const text = 'https://a.example https://b.example'
    await expect(post(actor, { text })).resolves.toMatchObject({ retry: null })
  })

  it('keeps a new account from messaging strangers on its first day', async () => {
    const actor = await createActor('shared')
    const stranger = await createActor(null)
    const direct = {
      text: `@${stranger.username} hi`,
      visibility: 'direct'
    } as const
    await expect(post(actor, direct)).resolves.toMatchObject({
      retry: { afterSeconds: 24 * 60 * 60, limit: 0 }
    })
    // A public post of theirs is no invitation, one addressed to the author is.
    const parent = parentPost(stranger, [])
    await expect(post(actor, { ...direct, parent })).resolves.not.toBeNull()
    await expect(
      post(actor, { ...direct, parent: parentPost(stranger, [actor.id]) })
    ).resolves.toBeNull()

    const later = now + DAY_MS
    for (let index = 0; index < 3; index++) {
      await expect(post(actor, direct, later)).resolves.toBeNull()
    }
    await expect(post(actor, direct, later)).resolves.toMatchObject({
      retry: { limit: 3 }
    })
  })

  it('caps how many people a profile follows, but not changes to a follow', async () => {
    const actor = await createActor('shared')
    const target = await createActor(null)
    const count = vi
      .spyOn(database, 'getActorFollowingCount')
      .mockResolvedValue(500)
    try {
      const refusal = { error: 'You can follow up to 500 people.', retry: null }
      await expect(
        checkFollowLimit(database, actor, target.id, now)
      ).resolves.toEqual(refusal)
      await expect(
        checkFollowingTotal(database, actor, target.id, now)
      ).resolves.toEqual(refusal)
      await follow(actor, target)
      await expect(
        checkFollowLimit(database, actor, target.id, now)
      ).resolves.toBeNull()
    } finally {
      count.mockRestore()
    }
  })

  it('lets a popular profile on the domain plan follow 1.1 times its followers', async () => {
    const actor = await createActor('domain')
    const following = vi
      .spyOn(database, 'getActorFollowingCount')
      .mockResolvedValue(8_000)
    const followers = vi
      .spyOn(database, 'getActorFollowersCount')
      .mockResolvedValue(8_000)
    try {
      const target = 'https://far.example/u/a'
      await expect(
        checkFollowLimit(database, actor, target, now)
      ).resolves.toBeNull()
      followers.mockResolvedValue(7_000)
      await expect(
        checkFollowLimit(database, actor, target, now)
      ).resolves.toEqual({
        error: 'You can follow up to 7700 people.',
        retry: null
      })
    } finally {
      following.mockRestore()
      followers.mockRestore()
    }
  })

  it('does not count imported follows, only new ones a person makes', async () => {
    const actor = await createActor('shared')
    for (let index = 0; index < 20; index++) {
      await expect(
        checkFollowingTotal(database, actor, 'https://far.example/u/a', now)
      ).resolves.toBeNull()
    }
    for (let index = 0; index < 15; index++) {
      await expect(
        checkFollowLimit(database, actor, 'https://far.example/u/a', now)
      ).resolves.toBeNull()
    }
    await expect(
      checkFollowLimit(database, actor, 'https://far.example/u/a', now)
    ).resolves.toMatchObject({ retry: { limit: 15 } })
  })

  it('takes a level off after a moderator restricts the account', async () => {
    const actor = await createActor('shared', { ageDays: 8, posts: 5 })
    const text = 'https://a.example https://b.example'
    await expect(post(actor, { text })).resolves.toBeNull()
    await database.createModerationAction({
      targetActorId: actor.id,
      moderatorAccountId: 'staff',
      action: 'none'
    })
    await expect(
      database.getLatestSanctionAt({ accountId: actor.account!.id })
    ).resolves.toBeNull()
    await database.createModerationAction({
      targetActorId: actor.id,
      moderatorAccountId: 'staff',
      action: 'silence'
    })
    const at = await database.getLatestSanctionAt({
      accountId: actor.account!.id
    })
    expect(at).toBeGreaterThan(Date.now() - HOUR_MS)
    // The account's dates are ahead of the clock here, so move the action too.
    await db
      .updateTable('moderation_actions')
      .set({ createdAt: new Date(now) })
      .where('targetActorId', '=', actor.id)
      .execute()
    await expect(post(actor, { text })).resolves.toMatchObject({ retry: null })
  })
})
