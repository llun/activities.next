import fetchMock, { enableFetchMocks } from 'jest-fetch-mock'
import { NextRequest } from 'next/server'

import { POST as PERSONAL_POST } from '@/app/api/users/[username]/inbox/route'
import { recordActorIfNeeded } from '@/lib/actions/utils'
import { QUOTE_ACTIVITY_CONTEXT } from '@/lib/activities/quoteContext'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { Database } from '@/lib/database/types'
import { SEND_UPDATE_NOTE_JOB_NAME } from '@/lib/jobs/names'
import {
  resetServedDomainsForTests,
  setServedDomainsForTests
} from '@/lib/services/domains/servedDomainSnapshot'
import { TEST_SHARED_INBOX, seedDatabase } from '@/lib/stub/database'
import {
  FEDIVERSE_ACTORS,
  FEDIVERSE_FOLLOWS,
  FEDIVERSE_OBJECTS,
  mockFediverseRequests
} from '@/lib/stub/fediverse'
import { ACTOR1_ID, seedActor1 } from '@/lib/stub/seed/actor1'
import { FollowStatus } from '@/lib/types/domain/follow'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

import { POST as SHARED_POST } from './route'

enableFetchMocks()

const { mockPublish, testDatabase } = vi.hoisted(() => ({
  mockPublish: vi.fn(),
  testDatabase: { current: null as Database | null }
}))

let mockVerifiedSenderOverride: string | undefined

vi.mock('@/lib/database', () => ({
  getDatabase: () => testDatabase.current
}))

vi.mock('@/lib/services/queue', () => ({
  getQueue: () => ({ publish: mockPublish })
}))

vi.mock('@/lib/services/guards/ActivityPubVerifyGuard', () => ({
  ActivityPubVerifySenderGuard:
    (
      handle: (
        req: NextRequest,
        context: {
          activityBody: unknown
          database: Database
          forwarded: boolean
          params: Promise<Record<string, string>>
          verifiedSenderActorId: string
        }
      ) => Promise<Response>
    ) =>
    async (
      req: NextRequest,
      context: { params: Promise<Record<string, string>> }
    ) => {
      const activityBody = await req.clone().json()
      if (!testDatabase.current) throw new Error('database is not ready')
      return handle(req, {
        activityBody,
        database: testDatabase.current,
        forwarded: false,
        params: context.params,
        verifiedSenderActorId: mockVerifiedSenderOverride ?? activityBody.actor
      })
    }
}))

const deliverShared = (activity: object, host = 'llun.test') =>
  SHARED_POST(
    new NextRequest(`https://${host}/api/inbox`, {
      method: 'POST',
      headers: {
        host,
        'content-type': 'application/activity+json'
      },
      body: JSON.stringify(activity)
    }),
    { params: Promise.resolve({}) }
  )

const deliverPersonal = (
  username: string,
  activity: object,
  host = 'llun.test'
) =>
  PERSONAL_POST(
    new NextRequest(`https://${host}/api/users/${username}/inbox`, {
      method: 'POST',
      headers: {
        host,
        'content-type': 'application/activity+json'
      },
      body: JSON.stringify(activity)
    }),
    { params: Promise.resolve({ username }) }
  )

const getOutboundActivityPosts = () =>
  fetchMock.mock.calls
    .map(([input, init]) => {
      const url = typeof input === 'string' ? input : (input as Request).url
      const method =
        init?.method ??
        (typeof input === 'string' ? 'GET' : (input as Request).method)
      const headers = new Headers(
        init?.headers ??
          (typeof input === 'string' ? undefined : (input as Request).headers)
      )
      const body = typeof init?.body === 'string' ? init.body : undefined
      return { url, method: method.toUpperCase(), headers, body }
    })
    .filter((call) => call.method === 'POST')

describe('shared inbox relationship route behaviour', () => {
  let database: Database

  beforeEach(async () => {
    const created = createTestDatabase()
    database = created.database
    await created.prepare()
    await database.migrate()
    await seedDatabase(database)
    testDatabase.current = database
    mockVerifiedSenderOverride = undefined
    mockPublish.mockReset()
    fetchMock.resetMocks()
    mockFediverseRequests(fetchMock)
    setServedDomainsForTests(['llun.test', 'second.test'])
  })

  afterEach(async () => {
    resetServedDomainsForTests()
    testDatabase.current = null
    await database.destroy()
  })

  it('creates a Requested follow without sending Accept for a locked account', async () => {
    await database.updateActor({
      actorId: ACTOR1_ID,
      manuallyApprovesFollowers: true
    })

    const response = await deliverShared(FEDIVERSE_FOLLOWS.pixelfedFollow)
    expect(response.status).toBe(202)

    const follow = await database.getAcceptedOrRequestedFollow({
      actorId: FEDIVERSE_FOLLOWS.pixelfedFollow.actor,
      targetActorId: ACTOR1_ID
    })
    expect(follow?.status).toBe(FollowStatus.enum.Requested)
    expect(getOutboundActivityPosts()).toHaveLength(0)

    const notifications = await database.getNotifications({
      actorId: ACTOR1_ID,
      limit: 10
    })
    expect(
      notifications.filter(
        (n) =>
          n.type === 'follow_request' &&
          n.sourceActorId === FEDIVERSE_FOLLOWS.pixelfedFollow.actor
      )
    ).toHaveLength(1)
  })

  it('resolves a target hosted on a second served domain and signs outbound Accept with its domain', async () => {
    await database.createAccount({
      email: 'second@second.test',
      username: 'seconduser',
      passwordHash: 'hash',
      domain: 'second.test',
      privateKey: seedActor1.privateKey,
      publicKey: seedActor1.publicKey
    })
    const secondActorId = 'https://second.test/users/seconduser'
    await database.updateActor({
      actorId: secondActorId,
      manuallyApprovesFollowers: false
    })

    const follow = {
      ...FEDIVERSE_FOLLOWS.gotosocialFollow,
      id: 'https://gts.test/users/the_mighty_zork/follow/second-domain-1',
      object: secondActorId,
      to: secondActorId
    }

    // Delivered to the primary host's shared inbox, targeting the second domain's actor.
    const response = await deliverShared(follow, 'llun.test')
    expect(response.status).toBe(202)

    const stored = await database.getAcceptedOrRequestedFollow({
      actorId: follow.actor,
      targetActorId: secondActorId
    })
    expect(stored?.status).toBe(FollowStatus.enum.Accepted)

    const posts = getOutboundActivityPosts()
    expect(posts).toHaveLength(1)
    expect(posts[0].headers.get('signature')).toContain(
      `keyId="${secondActorId}#main-key"`
    )
    expect(JSON.parse(posts[0].body ?? '{}')).toMatchObject({
      type: 'Accept',
      actor: secondActorId
    })
  })

  it('ignores with 202 and no side effects when the Follow target is not hosted here', async () => {
    const response = await deliverShared({
      ...FEDIVERSE_FOLLOWS.pixelfedFollow,
      object: FEDIVERSE_ACTORS.gotosocial.id
    })
    expect(response.status).toBe(202)

    const stored = await database.getAcceptedOrRequestedFollow({
      actorId: FEDIVERSE_FOLLOWS.pixelfedFollow.actor,
      targetActorId: FEDIVERSE_ACTORS.gotosocial.id
    })
    expect(stored).toBeNull()
    expect(getOutboundActivityPosts()).toHaveLength(0)
  })

  it('ignores with 202 and no side effects when the local target is suspended', async () => {
    await database.setActorSuspended({ actorId: ACTOR1_ID, suspended: true })

    const response = await deliverShared(FEDIVERSE_FOLLOWS.pixelfedFollow)
    expect(response.status).toBe(202)

    const stored = await database.getAcceptedOrRequestedFollow({
      actorId: FEDIVERSE_FOLLOWS.pixelfedFollow.actor,
      targetActorId: ACTOR1_ID
    })
    expect(stored).toBeNull()
    expect(getOutboundActivityPosts()).toHaveLength(0)

    const notifications = await database.getNotifications({
      actorId: ACTOR1_ID,
      limit: 10
    })
    expect(notifications).toHaveLength(0)
  })

  it('ignores a Follow of a profile on a domain that is no longer served', async () => {
    await database.createAccount({
      email: 'gone@gone.test',
      username: 'gone',
      passwordHash: 'hash',
      domain: 'gone.test',
      privateKey: seedActor1.privateKey,
      publicKey: seedActor1.publicKey
    })
    const object = 'https://gone.test/users/gone'

    const response = await deliverShared({
      ...FEDIVERSE_FOLLOWS.pixelfedFollow,
      object
    })

    expect(response.status).toBe(202)
    await expect(
      database.getAcceptedOrRequestedFollow({
        actorId: FEDIVERSE_FOLLOWS.pixelfedFollow.actor,
        targetActorId: object
      })
    ).resolves.toBeNull()
  })

  it('refuses a Follow whose actor is not the verified signer', async () => {
    mockVerifiedSenderOverride = FEDIVERSE_ACTORS.gotosocial.id

    const response = await deliverShared(FEDIVERSE_FOLLOWS.pixelfedFollow)

    expect(response.status).toBe(403)
    await expect(
      database.getAcceptedOrRequestedFollow({
        actorId: FEDIVERSE_FOLLOWS.pixelfedFollow.actor,
        targetActorId: ACTOR1_ID
      })
    ).resolves.toBeNull()
  })

  it('ignores with 202 and no side effects when the remote sender is suspended', async () => {
    await recordActorIfNeeded({
      actorId: FEDIVERSE_ACTORS.pixelfed.id,
      database
    })
    await database.setActorSuspended({
      actorId: FEDIVERSE_ACTORS.pixelfed.id,
      suspended: true
    })

    const response = await deliverShared(FEDIVERSE_FOLLOWS.pixelfedFollow)
    expect(response.status).toBe(202)

    const stored = await database.getAcceptedOrRequestedFollow({
      actorId: FEDIVERSE_FOLLOWS.pixelfedFollow.actor,
      targetActorId: ACTOR1_ID
    })
    expect(stored).toBeNull()
  })

  it('returns 403 and no side effects for a Follow from a blocked domain', async () => {
    await database.createDomainBlock({
      domain: 'pixelfed.test',
      severity: 'suspend'
    })

    const response = await deliverShared(FEDIVERSE_FOLLOWS.pixelfedFollow)
    expect(response.status).toBe(403)

    const stored = await database.getAcceptedOrRequestedFollow({
      actorId: FEDIVERSE_FOLLOWS.pixelfedFollow.actor,
      targetActorId: ACTOR1_ID
    })
    expect(stored).toBeNull()
  })

  it('returns 403 and leaves state intact when Undo embeds a Follow or Block with a mismatched actor', async () => {
    await deliverShared(FEDIVERSE_FOLLOWS.pixelfedFollow)

    const undoFollowResponse = await deliverShared({
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: 'https://gts.test/users/the_mighty_zork/undo/forged-follow',
      type: 'Undo',
      actor: FEDIVERSE_ACTORS.gotosocial.id,
      object: FEDIVERSE_FOLLOWS.pixelfedFollow
    })
    expect(undoFollowResponse.status).toBe(403)
    expect(
      await database.getAcceptedOrRequestedFollow({
        actorId: FEDIVERSE_FOLLOWS.pixelfedFollow.actor,
        targetActorId: ACTOR1_ID
      })
    ).not.toBeNull()

    const undoBlockResponse = await deliverShared({
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: 'https://gts.test/users/the_mighty_zork/undo/forged-block',
      type: 'Undo',
      actor: FEDIVERSE_ACTORS.gotosocial.id,
      object: {
        id: 'https://pixelfed.test/users/dansup#block/736419587328737403',
        type: 'Block',
        actor: FEDIVERSE_ACTORS.pixelfed.id,
        object: ACTOR1_ID
      }
    })
    expect(undoBlockResponse.status).toBe(403)
  })

  it('ignores an Accept sent by someone who was not followed', async () => {
    const followId = '66666666-6666-4666-8666-666666666666'
    await database.createFollow({
      id: followId,
      actorId: ACTOR1_ID,
      targetActorId: FEDIVERSE_ACTORS.pixelfed.id,
      inbox: `${ACTOR1_ID}/inbox`,
      sharedInbox: TEST_SHARED_INBOX,
      status: FollowStatus.enum.Requested
    })

    // GoToSocial actor tries to Accept a follow that targeted Pixelfed.
    const response = await deliverShared({
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: 'https://gts.test/users/the_mighty_zork/accept/forged-1',
      type: 'Accept',
      actor: FEDIVERSE_ACTORS.gotosocial.id,
      object: {
        id: `https://llun.test/follows/${followId}`,
        type: 'Follow',
        actor: ACTOR1_ID,
        object: FEDIVERSE_ACTORS.pixelfed.id
      }
    })
    expect(response.status).toBe(202)

    const follow = await database.getFollowFromId({ followId })
    expect(follow?.status).toBe(FollowStatus.enum.Requested)
  })

  it('handles a relay Accept and Reject at the shared inbox only when pending', async () => {
    const relay = await database.createRelay({
      inboxUrl: 'https://relay.example/inbox'
    })
    const followActivityId = 'https://llun.test/relay-follow-shared-1'
    await database.updateRelay({
      id: relay.id,
      state: 'pending',
      followActivityId
    })

    const acceptResponse = await deliverShared({
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: 'https://relay.example/activities/accept-1',
      type: 'Accept',
      actor: 'https://relay.example/actor',
      object: {
        id: followActivityId,
        type: 'Follow',
        actor: 'https://llun.test/users/__instance__',
        object: ACTIVITY_STREAM_PUBLIC
      }
    })
    expect(acceptResponse.status).toBe(202)

    const accepted = await database.getRelayById({ id: relay.id })
    expect(accepted?.state).toBe('accepted')
    expect(accepted?.actorId).toBe('https://relay.example/actor')

    // A later Reject on a non-pending relay must not change state.
    const lateReject = await deliverShared({
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: 'https://relay.example/activities/reject-late',
      type: 'Reject',
      actor: 'https://relay.example/actor',
      object: followActivityId
    })
    expect(lateReject.status).toBe(202)
    expect((await database.getRelayById({ id: relay.id }))?.state).toBe(
      'accepted'
    )
  })

  it('handles a quote Accept at the shared inbox with the local quoting author signing domain', async () => {
    await database.createServedDomain({
      domain: 'second.test',
      signupPlan: 'shared'
    })
    await database.createAccount({
      email: 'quoter@second.test',
      username: 'quoter',
      passwordHash: 'hash',
      domain: 'second.test',
      privateKey: seedActor1.privateKey,
      publicKey: seedActor1.publicKey
    })
    const quoterId = 'https://second.test/users/quoter'
    const quotingStatusId = `${quoterId}/statuses/quote-1`
    const quotedStatusId = FEDIVERSE_OBJECTS.mastodonNote.id
    const quoteRequestId = `${quotingStatusId}#quote-request`
    const stampUri = `${quotedStatusId}/quote-authorization-1`

    await database.createNote({
      id: quotedStatusId,
      url: quotedStatusId,
      actorId: FEDIVERSE_ACTORS.mastodon.id,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      text: 'Quoted post'
    })
    await database.createNote({
      id: quotingStatusId,
      url: quotingStatusId,
      actorId: quoterId,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      text: 'Quoting this'
    })
    await database.createStatusQuote({
      statusId: quotingStatusId,
      quotedStatusId,
      state: 'pending',
      quoteRequestId
    })

    // Serve the QuoteAuthorization stamp document and capture signing header.
    fetchMock.mockResponse(async (req) => {
      if (req.url === stampUri) {
        return {
          status: 200,
          headers: { 'content-type': 'application/activity+json' },
          body: JSON.stringify({
            '@context': QUOTE_ACTIVITY_CONTEXT,
            id: stampUri,
            type: 'QuoteAuthorization',
            attributedTo: FEDIVERSE_ACTORS.mastodon.id,
            interactingObject: quotingStatusId,
            interactionTarget: quotedStatusId
          })
        }
      }
      return { status: 404, body: '' }
    })

    const response = await deliverShared(
      {
        '@context': QUOTE_ACTIVITY_CONTEXT,
        id: 'https://mastodon.test/activities/accept-quote-1',
        type: 'Accept',
        actor: FEDIVERSE_ACTORS.mastodon.id,
        object: quoteRequestId,
        result: stampUri
      },
      'llun.test'
    )
    expect(response.status).toBe(202)

    const edge = await database.getStatusQuote({ statusId: quotingStatusId })
    expect(edge).toMatchObject({
      state: 'accepted',
      authorizationUri: stampUri
    })
    expect(mockPublish).toHaveBeenCalledWith(
      expect.objectContaining({
        name: SEND_UPDATE_NOTE_JOB_NAME,
        data: { actorId: quoterId, statusId: quotingStatusId }
      })
    )
    // Verify the stamp GET was signed with the quoting author's domain (`second.test`),
    // not the request Host (`llun.test`).
    const stampFetchCall = fetchMock.mock.calls.find(
      ([input]) =>
        (typeof input === 'string' ? input : (input as Request).url) ===
        stampUri
    )
    expect(stampFetchCall).toBeDefined()
    const stampHeaders = new Headers(
      stampFetchCall?.[1]?.headers ??
        (typeof stampFetchCall?.[0] === 'string'
          ? undefined
          : (stampFetchCall?.[0] as Request).headers)
    )
    expect(stampHeaders.get('signature')).toContain('https://second.test/')
  })

  describe('duplicate Follow delivered to both personal and shared inboxes', () => {
    const countFollowsAndNotifications = async (followerActorId: string) => {
      const followers = await database.getFollowers({
        targetActorId: ACTOR1_ID,
        limit: 20
      })
      const matchingFollows = followers.filter(
        (follow) => follow.actorId === followerActorId
      )
      const notifications = await database.getNotifications({
        actorId: ACTOR1_ID,
        limit: 20
      })
      const matchingNotifications = notifications.filter(
        (n) =>
          (n.type === 'follow' || n.type === 'follow_request') &&
          n.sourceActorId === followerActorId
      )
      return {
        followCount: matchingFollows.length,
        notificationCount: matchingNotifications.length
      }
    }

    beforeEach(async () => {
      // Pre-record remote actor (as HTTP signature verification does before
      // inbox delivery) and use auto-accept so follows appear in getFollowers.
      await recordActorIfNeeded({
        actorId: FEDIVERSE_ACTORS.pixelfed.id,
        database
      })
      await database.updateActor({
        actorId: ACTOR1_ID,
        manuallyApprovesFollowers: false
      })
    })

    it('personal inbox then shared inbox leaves one follow row and notifies once', async () => {
      const follow = FEDIVERSE_FOLLOWS.pixelfedFollow
      expect((await deliverPersonal(seedActor1.username, follow)).status).toBe(
        202
      )
      expect((await deliverShared(follow)).status).toBe(202)

      expect(await countFollowsAndNotifications(follow.actor)).toEqual({
        followCount: 1,
        notificationCount: 1
      })
    })

    it('shared inbox then personal inbox leaves one follow row and notifies once', async () => {
      const follow = FEDIVERSE_FOLLOWS.pixelfedFollow
      expect((await deliverShared(follow)).status).toBe(202)
      expect((await deliverPersonal(seedActor1.username, follow)).status).toBe(
        202
      )

      expect(await countFollowsAndNotifications(follow.actor)).toEqual({
        followCount: 1,
        notificationCount: 1
      })
    })

    it('concurrent delivery to personal and shared inboxes leaves one follow row and notifies once', async () => {
      const follow = FEDIVERSE_FOLLOWS.pixelfedFollow
      const [personalRes, sharedRes] = await Promise.all([
        deliverPersonal(seedActor1.username, follow),
        deliverShared(follow)
      ])
      expect(personalRes.status).toBe(202)
      expect(sharedRes.status).toBe(202)

      expect(await countFollowsAndNotifications(follow.actor)).toEqual({
        followCount: 1,
        notificationCount: 1
      })
    })
  })
})
