import fetchMock, { enableFetchMocks } from 'jest-fetch-mock'
import { NextRequest } from 'next/server'

import { recordActorIfNeeded } from '@/lib/actions/utils'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { Database } from '@/lib/database/types'
import { JOBS } from '@/lib/jobs'
import {
  CREATE_ANNOUNCE_JOB_NAME,
  CREATE_NOTE_JOB_NAME,
  CREATE_POLL_JOB_NAME,
  CREATE_POLL_VOTE_JOB_NAME,
  DELETE_OBJECT_JOB_NAME,
  EMOJI_REACTION_JOB_NAME,
  LIKE_JOB_NAME,
  MOVE_ACTOR_JOB_NAME,
  RECEIVE_FLAG_JOB_NAME,
  UPDATE_NOTE_JOB_NAME
} from '@/lib/jobs/names'
import {
  resetServedDomainsForTests,
  setServedDomainsForTests
} from '@/lib/services/domains/servedDomainSnapshot'
import type { JobMessage } from '@/lib/services/queue/type'
import { Timeline } from '@/lib/services/timelines/types'
import { TEST_SHARED_INBOX, seedDatabase } from '@/lib/stub/database'
import {
  FEDIVERSE_ACTIVITIES,
  FEDIVERSE_ACTORS,
  FEDIVERSE_FOLLOWS,
  FEDIVERSE_OBJECTS,
  mockFediverseRequests
} from '@/lib/stub/fediverse'
import { ACTOR1_ID } from '@/lib/stub/seed/actor1'
import { ACTOR3_ID } from '@/lib/stub/seed/actor3'
import { FollowStatus } from '@/lib/types/domain/follow'
import { StatusType } from '@/lib/types/domain/status'

import { POST } from './route'

enableFetchMocks()

const LOCAL_POST_ID = `${ACTOR1_ID}/statuses/post-1`

const { mockPublish, testDatabase } = vi.hoisted(() => ({
  mockPublish: vi.fn(),
  testDatabase: { current: null as Database | null }
}))

vi.mock('@/lib/services/queue', () => ({
  getQueue: () => ({ publish: mockPublish })
}))

// Signature verification is covered by the guard's own tests. Here the sender
// is taken to be the activity's actor, as it is for a direct delivery, so the
// route, the job matcher and the job all see what a real delivery produces.
vi.mock('@/lib/services/guards/ActivityPubVerifyGuard', () => ({
  ActivityPubVerifySenderGuard:
    (
      handle: (
        req: NextRequest,
        context: {
          activityBody: unknown
          database: Database
          forwarded: boolean
          params: Promise<{}>
          verifiedSenderActorId: string
        }
      ) => Promise<Response>
    ) =>
    async (req: NextRequest, context: { params: Promise<{}> }) => {
      const activityBody = await req.clone().json()
      if (!testDatabase.current) throw new Error('database is not ready')
      return handle(req, {
        activityBody,
        database: testDatabase.current,
        forwarded: false,
        params: context.params,
        verifiedSenderActorId: activityBody.actor
      })
    }
}))

const deliver = async (activity: object) => {
  mockPublish.mockClear()
  const response = await POST(
    new NextRequest('https://llun.test/api/inbox', {
      method: 'POST',
      headers: { 'content-type': 'application/activity+json' },
      body: JSON.stringify(activity)
    }),
    { params: Promise.resolve({}) }
  )
  expect(response.status).toBe(202)
  const messages = mockPublish.mock.calls.map(([message]) => message)
  expect(messages.length).toBeLessThanOrEqual(1)
  return messages[0] as JobMessage | undefined
}

const asArray = (value: unknown) =>
  value === undefined ? [] : Array.isArray(value) ? value : [value]

const deliverAndRun = async (database: Database, activity: object) => {
  const message = await deliver(activity)
  if (message) await JOBS[message.name](database, message)
  return message
}

describe('fediverse interop: shared inbox', () => {
  let database: Database

  beforeEach(async () => {
    const created = createTestDatabase()
    database = created.database
    await created.prepare()
    await database.migrate()
    await seedDatabase(database)
    testDatabase.current = database
    mockPublish.mockReset()
    mockPublish.mockResolvedValue(undefined)
    fetchMock.resetMocks()
    mockFediverseRequests(fetchMock)
    setServedDomainsForTests(['llun.test'])
  })

  afterEach(async () => {
    resetServedDomainsForTests()
    testDatabase.current = null
    await database.destroy()
  })

  describe('posts', () => {
    it.each([
      {
        description: 'mastodon Create(Note)',
        activity: FEDIVERSE_ACTIVITIES.mastodonCreateNote,
        text: 'Hello from Mastodon',
        attachments: 0
      },
      {
        description: 'misskey Create(Note)',
        activity: FEDIVERSE_ACTIVITIES.misskeyCreateNote,
        text: 'Hello from Misskey',
        attachments: 1
      },
      {
        description: 'lemmy Create(Page)',
        activity: FEDIVERSE_ACTIVITIES.lemmyCreatePage,
        text: 'This is a post in the /c/tenforward community',
        attachments: 0
      },
      {
        description: 'peertube Create(Video) attributed to account and channel',
        activity: FEDIVERSE_ACTIVITIES.peertubeCreateVideo,
        text: 'television',
        attachments: 1
      },
      {
        description: 'peertube Create(Note) comment',
        activity: FEDIVERSE_ACTIVITIES.peertubeCreateComment,
        text: 'Great episode',
        attachments: 0
      },
      {
        description: 'pixelfed Create(Note) with an Image attachment',
        activity: FEDIVERSE_ACTIVITIES.pixelfedCreateNote,
        text: 'Sunset over the bay',
        attachments: 1
      },
      {
        description: 'pleroma Create(Note)',
        activity: FEDIVERSE_ACTIVITIES.pleromaCreateNote,
        text: 'Pleroma says hi',
        attachments: 0
      },
      {
        description: 'gotosocial Create(Note) with single-value to and cc',
        activity: FEDIVERSE_ACTIVITIES.gotosocialCreateNote,
        text: 'hello everyone!',
        attachments: 0
      },
      {
        description: 'funkwhale Create(Audio)',
        activity: FEDIVERSE_ACTIVITIES.funkwhaleCreateAudio,
        text: 'Night Drive',
        attachments: 1
      },
      {
        description: 'mobilizon Create(Event)',
        activity: FEDIVERSE_ACTIVITIES.mobilizonCreateEvent,
        text: 'Fedi Meetup',
        attachments: 0
      }
    ])('$description is stored', async ({ activity, text, attachments }) => {
      const message = await deliverAndRun(database, activity)
      expect(message?.name).toBe(CREATE_NOTE_JOB_NAME)

      const status = await database.getStatus({ statusId: activity.object.id })
      expect(status).toMatchObject({
        id: activity.object.id,
        type: StatusType.enum.Note,
        actorId: activity.actor
      })
      if (status?.type !== StatusType.enum.Note) return
      expect(status.text).toContain(text)
      expect(status.attachments).toHaveLength(attachments)
      const { to, cc } = activity.object as { to?: unknown; cc?: unknown }
      expect(status.to).toEqual(asArray(to))
      expect(status.cc).toEqual(asArray(cc))
    })

    it('mastodon Update(Note) updates the stored status', async () => {
      await deliverAndRun(database, FEDIVERSE_ACTIVITIES.mastodonCreateNote)
      const message = await deliverAndRun(
        database,
        FEDIVERSE_ACTIVITIES.mastodonUpdateNote
      )
      expect(message?.name).toBe(UPDATE_NOTE_JOB_NAME)

      const status = await database.getStatus({
        statusId: FEDIVERSE_OBJECTS.mastodonNote.id
      })
      if (status?.type !== StatusType.enum.Note) throw new Error('not a note')
      expect(status.text).toContain('Edited from Mastodon')
    })

    it('mastodon Delete(Tombstone) deletes the stored status', async () => {
      await deliverAndRun(database, FEDIVERSE_ACTIVITIES.mastodonCreateNote)
      const message = await deliverAndRun(
        database,
        FEDIVERSE_ACTIVITIES.mastodonDeleteNote
      )
      expect(message?.name).toBe(DELETE_OBJECT_JOB_NAME)

      expect(
        await database.getStatus({
          statusId: FEDIVERSE_OBJECTS.mastodonNote.id
        })
      ).toBeNull()
    })

    it('friendica followers-only Create(Note) lands on follower timeline without a direct conversation', async () => {
      await recordActorIfNeeded({
        actorId: FEDIVERSE_ACTORS.friendica.id,
        database
      })
      await database.createFollow({
        actorId: ACTOR1_ID,
        targetActorId: FEDIVERSE_ACTORS.friendica.id,
        inbox: `${ACTOR1_ID}/inbox`,
        sharedInbox: TEST_SHARED_INBOX,
        status: FollowStatus.enum.Accepted
      })

      const activity = FEDIVERSE_ACTIVITIES.friendicaCreateNote
      const message = await deliverAndRun(database, activity)
      expect(message?.name).toBe(CREATE_NOTE_JOB_NAME)

      const mainTimeline = await database.getTimeline({
        timeline: Timeline.MAIN,
        actorId: ACTOR1_ID
      })
      expect(mainTimeline.some((s) => s.id === activity.object.id)).toBe(true)

      const directTimeline = await database.getTimeline({
        timeline: Timeline.DIRECT,
        actorId: ACTOR1_ID
      })
      expect(directTimeline.some((s) => s.id === activity.object.id)).toBe(
        false
      )

      const conversations = await database.getDirectConversations({
        actorId: ACTOR1_ID
      })
      expect(
        conversations.some(
          (conversation) => conversation.lastStatus.id === activity.object.id
        )
      ).toBe(false)
    })
  })

  describe('Audio and Event objects', () => {
    it('mobilizon Create(Event) keeps the start time and place', async () => {
      const activity = FEDIVERSE_ACTIVITIES.mobilizonCreateEvent
      await deliverAndRun(database, activity)

      const status = await database.getStatus({ statusId: activity.object.id })
      if (status?.type !== StatusType.enum.Note) throw new Error('not a note')
      expect(status.text).toContain('2026-11-01T18:00:00Z')
      expect(status.text).toContain('Community Hall')
    })

    it('funkwhale Create(Audio) stores the playable file', async () => {
      const activity = FEDIVERSE_ACTIVITIES.funkwhaleCreateAudio
      await deliverAndRun(database, activity)

      const status = await database.getStatus({ statusId: activity.object.id })
      if (status?.type !== StatusType.enum.Note) throw new Error('not a note')
      expect(status.attachments[0]).toMatchObject({
        mediaType: 'audio/ogg',
        url: 'https://funkwhale.test/api/v1/listen/1.ogg'
      })
    })
  })

  describe('boosts', () => {
    it.each([
      {
        description: 'misskey renote',
        activity: FEDIVERSE_ACTIVITIES.misskeyRenote,
        originalId: FEDIVERSE_OBJECTS.misskeyNote.id
      },
      {
        description: 'lemmy community Announce(Create(Page))',
        activity: FEDIVERSE_ACTIVITIES.lemmyAnnounceCreatePage,
        originalId: FEDIVERSE_OBJECTS.lemmyPage.id
      },
      {
        description: 'peertube channel Announce(Video)',
        activity: FEDIVERSE_ACTIVITIES.peertubeAnnounceVideo,
        originalId: FEDIVERSE_OBJECTS.peertubeVideo.id
      },
      {
        description: 'pixelfed Announce',
        activity: FEDIVERSE_ACTIVITIES.pixelfedAnnounce,
        originalId: FEDIVERSE_OBJECTS.pixelfedNote.id
      },
      {
        description: 'pleroma Announce',
        activity: FEDIVERSE_ACTIVITIES.pleromaAnnounce,
        originalId: FEDIVERSE_OBJECTS.pleromaNote.id
      }
    ])(
      '$description stores the boost and its original',
      async ({ activity, originalId }) => {
        const message = await deliverAndRun(database, activity)
        expect(message?.name).toBe(CREATE_ANNOUNCE_JOB_NAME)

        const boost = await database.getStatus({ statusId: activity.id })
        expect(boost).toMatchObject({
          type: StatusType.enum.Announce,
          actorId: activity.actor
        })
        if (boost?.type !== StatusType.enum.Announce) return
        expect(boost.originalStatus.id).toBe(originalId)
      }
    )
  })

  describe('emoji reactions', () => {
    it.each([
      {
        description: 'misskey Like with a unicode reaction',
        activity: FEDIVERSE_ACTIVITIES.misskeyReaction,
        name: '👍'
      },
      {
        description: 'misskey Like with a custom emoji reaction',
        activity: FEDIVERSE_ACTIVITIES.misskeyReactionCustomEmoji,
        name: 'blobcat@misskey.test'
      },
      {
        description: 'pleroma EmojiReact',
        activity: FEDIVERSE_ACTIVITIES.pleromaEmojiReact,
        name: '🔥'
      },
      {
        description: 'pleroma EmojiReact with a custom emoji',
        activity: FEDIVERSE_ACTIVITIES.pleromaEmojiReactCustom,
        name: 'blobfox@pleroma.test'
      }
    ])('$description is recorded', async ({ activity, name }) => {
      const message = await deliverAndRun(database, activity)
      expect(message?.name).toBe(EMOJI_REACTION_JOB_NAME)

      const reactions = await database.getStatusReactionActors({
        statusId: LOCAL_POST_ID
      })
      expect(reactions).toContainEqual(
        expect.objectContaining({ actorId: activity.actor, name })
      )
    })

    it('pleroma Undo(EmojiReact) removes the reaction', async () => {
      await deliverAndRun(database, FEDIVERSE_ACTIVITIES.pleromaEmojiReact)
      const message = await deliverAndRun(
        database,
        FEDIVERSE_ACTIVITIES.pleromaUndoEmojiReact
      )
      expect(message?.name).toBe(EMOJI_REACTION_JOB_NAME)

      const reactions = await database.getStatusReactionActors({
        statusId: LOCAL_POST_ID
      })
      expect(reactions).not.toContainEqual(
        expect.objectContaining({
          actorId: FEDIVERSE_ACTIVITIES.pleromaUndoEmojiReact.actor
        })
      )
    })
  })

  // Lemmy communities relay every vote as Announce(Like). There is no post to
  // boost, so nothing is stored for it.
  it('lemmy community Announce(Like) stores nothing', async () => {
    const activity = FEDIVERSE_ACTIVITIES.lemmyAnnounceLike
    // Dropped at the inbox, never handed to the boost path to fetch the vote.
    expect(await deliverAndRun(database, activity)).toBeUndefined()

    expect(await database.getStatus({ statusId: activity.id })).toBeNull()
    expect(
      await database.getStatus({ statusId: activity.object.object })
    ).toBeNull()
  })

  describe('account migration', () => {
    it('mastodon Move routes to the move job', async () => {
      const message = await deliver(FEDIVERSE_ACTIVITIES.mastodonMove)

      expect(message).toMatchObject({
        name: MOVE_ACTOR_JOB_NAME,
        data: {
          actor: FEDIVERSE_ACTIVITIES.mastodonMove.actor,
          object: FEDIVERSE_ACTIVITIES.mastodonMove.object,
          target: FEDIVERSE_ACTIVITIES.mastodonMove.target
        },
        verifiedSenderActorId: FEDIVERSE_ACTIVITIES.mastodonMove.actor
      })
    })

    it('drops a Move whose object is not the signer', async () => {
      const message = await deliver({
        ...FEDIVERSE_ACTIVITIES.mastodonMove,
        object: 'https://mastodon.test/users/bob'
      })

      expect(message).toBeUndefined()
    })
  })

  describe('favourites', () => {
    it.each([
      {
        description: 'mastodon Like',
        activity: FEDIVERSE_ACTIVITIES.mastodonLike
      },
      {
        description: 'lemmy vote Like',
        activity: FEDIVERSE_ACTIVITIES.lemmyLike
      },
      {
        description: 'pixelfed Like',
        activity: FEDIVERSE_ACTIVITIES.pixelfedLike
      },
      {
        description: 'gotosocial Like',
        activity: FEDIVERSE_ACTIVITIES.gotosocialLike
      }
    ])('$description becomes a favourite', async ({ activity }) => {
      const message = await deliverAndRun(database, activity)
      expect(message?.name).toBe(LIKE_JOB_NAME)

      expect(
        await database.isActorLikedStatus({
          actorId: activity.actor,
          statusId: LOCAL_POST_ID
        })
      ).toBe(true)
      expect(await database.getLikeCount({ statusId: LOCAL_POST_ID })).toBe(1)
    })

    it('stores a Like once when it arrives at the shared inbox twice', async () => {
      const activity = FEDIVERSE_ACTIVITIES.gotosocialLike
      await deliverAndRun(database, activity)
      await deliverAndRun(database, activity)

      expect(await database.getLikeCount({ statusId: LOCAL_POST_ID })).toBe(1)
    })

    it('removes the favourite on Undo(Like)', async () => {
      const like = FEDIVERSE_ACTIVITIES.pixelfedLike
      await deliverAndRun(database, like)
      await deliverAndRun(database, {
        id: `${like.id}/undo`,
        type: 'Undo',
        actor: like.actor,
        object: like
      })

      expect(
        await database.isActorLikedStatus({
          actorId: like.actor,
          statusId: LOCAL_POST_ID
        })
      ).toBe(false)
      expect(await database.getLikeCount({ statusId: LOCAL_POST_ID })).toBe(0)
    })

    it('removes the favourite on mastodon Undo(Like)', async () => {
      await deliverAndRun(database, FEDIVERSE_ACTIVITIES.mastodonLike)
      await deliverAndRun(database, FEDIVERSE_ACTIVITIES.mastodonUndoLike)

      expect(
        await database.isActorLikedStatus({
          actorId: FEDIVERSE_ACTIVITIES.mastodonLike.actor,
          statusId: LOCAL_POST_ID
        })
      ).toBe(false)
      expect(await database.getLikeCount({ statusId: LOCAL_POST_ID })).toBe(0)
    })

    it('ignores a Like of a remote object', async () => {
      const remoteObject = 'https://lemmy.test/post/123'
      const activity = {
        ...FEDIVERSE_ACTIVITIES.lemmyLike,
        object: remoteObject
      }
      await deliverAndRun(database, activity)

      expect(await database.getLikeCount({ statusId: remoteObject })).toBe(0)
      expect(
        await database.isActorLikedStatus({
          actorId: activity.actor,
          statusId: remoteObject
        })
      ).toBe(false)
    })
  })

  describe('polls and quotes', () => {
    it('mastodon Create(Question) stores the poll and its options', async () => {
      const activity = FEDIVERSE_ACTIVITIES.mastodonCreateQuestion
      const message = await deliverAndRun(database, activity)
      expect(message?.name).toBe(CREATE_POLL_JOB_NAME)

      const status = await database.getStatus({ statusId: activity.object.id })
      expect(status).toMatchObject({
        id: activity.object.id,
        type: StatusType.enum.Poll,
        actorId: activity.actor,
        pollType: 'oneOf'
      })
      if (status?.type !== StatusType.enum.Poll) return
      expect(status.text).toContain('Which fediverse protocol?')
      expect(status.choices.map((c) => c.title)).toEqual([
        'ActivityPub',
        'OStatus'
      ])
    })

    it('mastodon Create(Note) poll vote counts on the local poll', async () => {
      const localPollId = `${ACTOR3_ID}/statuses/poll-1`
      const message = await deliverAndRun(
        database,
        FEDIVERSE_ACTIVITIES.mastodonVote
      )
      expect(message?.name).toBe(CREATE_POLL_VOTE_JOB_NAME)

      const poll = await database.getStatus({ statusId: localPollId })
      if (poll?.type !== StatusType.enum.Poll) throw new Error('not a poll')
      expect(poll.choices[0]).toMatchObject({
        title: 'Yes',
        totalVotes: 1
      })
    })

    it('mastodon Create(Note) FEP-044f quote stores the quote link', async () => {
      await deliverAndRun(database, FEDIVERSE_ACTIVITIES.mastodonCreateNote)
      const activity = FEDIVERSE_ACTIVITIES.mastodonCreateQuote
      const message = await deliverAndRun(database, activity)
      expect(message?.name).toBe(CREATE_NOTE_JOB_NAME)

      const status = await database.getStatus({ statusId: activity.object.id })
      expect(status?.type).toBe(StatusType.enum.Note)

      const quoteEdge = await database.getStatusQuote({
        statusId: activity.object.id
      })
      expect(quoteEdge).toMatchObject({
        quotedStatusId: FEDIVERSE_OBJECTS.mastodonNote.id,
        state: 'accepted'
      })
    })
  })

  describe('remote reports (Flag)', () => {
    it.each([
      {
        description: 'mastodon Flag from the instance actor',
        activity: FEDIVERSE_ACTIVITIES.mastodonFlag,
        comment: 'Repeatedly posts spam links',
        statusIds: [LOCAL_POST_ID]
      },
      {
        description: 'misskey Flag of an account',
        activity: FEDIVERSE_ACTIVITIES.misskeyFlag,
        comment: 'Harassment in replies',
        statusIds: []
      }
    ])(
      '$description becomes a local report',
      async ({ activity, comment, statusIds }) => {
        const message = await deliverAndRun(database, activity)
        expect(message?.name).toBe(RECEIVE_FLAG_JOB_NAME)

        const reports = await database.getAdminReports({
          accountId: activity.actor
        })
        expect(reports).toHaveLength(1)
        expect(reports[0]).toMatchObject({
          actorId: activity.actor,
          targetActorId: ACTOR1_ID,
          category: 'other',
          comment,
          statusIds
        })
      }
    )

    it('a redelivered Flag does not create a second report', async () => {
      const activity = FEDIVERSE_ACTIVITIES.mastodonFlag
      await deliverAndRun(database, activity)
      await deliverAndRun(database, activity)

      expect(
        await database.getAdminReports({ accountId: activity.actor })
      ).toHaveLength(1)
    })

    it('a Flag of a remote account is acknowledged and ignored', async () => {
      const activity = {
        ...FEDIVERSE_ACTIVITIES.mastodonFlag,
        object: ['https://pleroma.test/users/lanodan']
      }
      await deliverAndRun(database, activity)

      expect(
        await database.getAdminReports({ accountId: activity.actor })
      ).toHaveLength(0)
    })
  })

  describe('follows, blocks and handshakes', () => {
    it.each(
      Object.entries(FEDIVERSE_FOLLOWS).map(([description, activity]) => ({
        description,
        activity
      }))
    )(
      '$description creates a follower at the shared inbox',
      async ({ activity }) => {
        await deliver(activity)

        const follow = await database.getAcceptedOrRequestedFollow({
          actorId: activity.actor,
          targetActorId: ACTOR1_ID
        })
        expect(follow).toMatchObject({
          actorId: activity.actor,
          targetActorId: ACTOR1_ID
        })
      }
    )

    it.each([
      {
        description: 'lemmy Group Accept with an embedded Follow',
        activity: FEDIVERSE_ACTIVITIES.lemmyAcceptFollow,
        followId: '11111111-1111-4111-8111-111111111111',
        targetActorId: FEDIVERSE_ACTORS.lemmyGroup.id
      },
      {
        description: 'pixelfed Accept with an embedded Follow',
        activity: FEDIVERSE_ACTIVITIES.pixelfedAcceptFollow,
        followId: '22222222-2222-4222-8222-222222222222',
        targetActorId: FEDIVERSE_ACTORS.pixelfed.id
      },
      {
        description: 'gotosocial Accept with a bare Follow id',
        activity: FEDIVERSE_ACTIVITIES.gotosocialAcceptFollow,
        followId: '33333333-3333-4333-8333-333333333333',
        targetActorId: FEDIVERSE_ACTORS.gotosocial.id
      }
    ])(
      '$description marks the outbound follow Accepted',
      async ({ activity, followId, targetActorId }) => {
        await database.createFollow({
          id: followId,
          actorId: ACTOR1_ID,
          targetActorId,
          inbox: `${ACTOR1_ID}/inbox`,
          sharedInbox: TEST_SHARED_INBOX,
          status: FollowStatus.enum.Requested
        })

        await deliver(activity)

        const updated = await database.getFollowFromId({ followId })
        expect(updated?.status).toBe(FollowStatus.enum.Accepted)
      }
    )

    it('gotosocial Reject marks the outbound follow Rejected', async () => {
      const followId = '44444444-4444-4444-8444-444444444444'
      await database.createFollow({
        id: followId,
        actorId: ACTOR1_ID,
        targetActorId: FEDIVERSE_ACTORS.gotosocial.id,
        inbox: `${ACTOR1_ID}/inbox`,
        sharedInbox: TEST_SHARED_INBOX,
        status: FollowStatus.enum.Requested
      })

      await deliver(FEDIVERSE_ACTIVITIES.gotosocialRejectFollow)

      const updated = await database.getFollowFromId({ followId })
      expect(updated?.status).toBe(FollowStatus.enum.Rejected)
    })

    it.each([
      {
        description: 'pixelfed Undo(Follow)',
        follow: FEDIVERSE_FOLLOWS.pixelfedFollow,
        undo: FEDIVERSE_ACTIVITIES.pixelfedUndoFollow
      },
      {
        description: 'gotosocial Undo(Follow)',
        follow: FEDIVERSE_FOLLOWS.gotosocialFollow,
        undo: FEDIVERSE_ACTIVITIES.gotosocialUndoFollow
      },
      {
        description: 'lemmy Undo(Follow)',
        follow: FEDIVERSE_FOLLOWS.lemmyFollow,
        undo: FEDIVERSE_ACTIVITIES.lemmyUndoFollow
      }
    ])('$description removes the follow', async ({ follow, undo }) => {
      await deliver(follow)
      expect(
        await database.getAcceptedOrRequestedFollow({
          actorId: follow.actor,
          targetActorId: ACTOR1_ID
        })
      ).not.toBeNull()

      await deliver(undo)

      expect(
        await database.getAcceptedOrRequestedFollow({
          actorId: follow.actor,
          targetActorId: ACTOR1_ID
        })
      ).toBeNull()
    })

    it('Undo(Follow) by bare follow id string removes the follow', async () => {
      const followId = '55555555-5555-4555-8555-555555555555'
      await database.createFollow({
        id: followId,
        actorId: FEDIVERSE_ACTORS.gotosocial.id,
        targetActorId: ACTOR1_ID,
        inbox: FEDIVERSE_ACTORS.gotosocial.inbox,
        sharedInbox: FEDIVERSE_ACTORS.gotosocial.endpoints.sharedInbox,
        status: FollowStatus.enum.Accepted
      })

      await deliver({
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: 'https://gts.test/users/the_mighty_zork/undo/ref-follow-1',
        type: 'Undo',
        actor: FEDIVERSE_ACTORS.gotosocial.id,
        object: `https://gts.test/follows/${followId}`
      })

      const updated = await database.getFollowFromId({ followId })
      expect(updated?.status).toBe(FollowStatus.enum.Undo)
    })

    it.each([
      {
        description: 'pixelfed Block and Undo(Block)',
        block: FEDIVERSE_ACTIVITIES.pixelfedBlock,
        undoBlock: FEDIVERSE_ACTIVITIES.pixelfedUndoBlock
      },
      {
        description: 'gotosocial Block and Undo(Block)',
        block: FEDIVERSE_ACTIVITIES.gotosocialBlock,
        undoBlock: FEDIVERSE_ACTIVITIES.gotosocialUndoBlock
      }
    ])(
      '$description stores and removes the block',
      async ({ block, undoBlock }) => {
        await deliver(block)
        expect(
          await database.isBlocking({
            actorId: block.actor,
            targetActorId: ACTOR1_ID
          })
        ).toBe(true)

        await deliver(undoBlock)
        expect(
          await database.isBlocking({
            actorId: block.actor,
            targetActorId: ACTOR1_ID
          })
        ).toBe(false)
      }
    )

    it('Undo(Block) by bare block URI string removes the block', async () => {
      const block = FEDIVERSE_ACTIVITIES.pixelfedBlock
      await deliver(block)
      expect(
        await database.isBlocking({
          actorId: block.actor,
          targetActorId: ACTOR1_ID
        })
      ).toBe(true)

      await deliver({
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: 'https://pixelfed.test/users/dansup#undo-block/ref-1',
        type: 'Undo',
        actor: block.actor,
        object: block.id
      })

      expect(
        await database.isBlocking({
          actorId: block.actor,
          targetActorId: ACTOR1_ID
        })
      ).toBe(false)
    })
  })

  describe('activities the shared inbox acknowledges without a job', () => {
    it.each([
      {
        description: 'pleroma ChatMessage',
        activity: FEDIVERSE_ACTIVITIES.pleromaCreateChatMessage
      }
    ])('$description', async ({ activity }) => {
      expect(await deliver(activity)).toBeUndefined()
    })
  })

  describe('no real RSA key generation', () => {
    it('never calls node crypto keygen during a delivery', async () => {
      const nodeCrypto = (await import('node:crypto')).default
      const spy = vi.spyOn(nodeCrypto, 'generateKeyPair')
      try {
        await deliverAndRun(database, FEDIVERSE_ACTIVITIES.misskeyCreateNote)
        expect(spy).not.toHaveBeenCalled()
      } finally {
        spy.mockRestore()
      }
    })
  })
})
