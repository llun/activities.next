/** eslint-disable @typescript-eslint/no-explicit-any */
import fetchMock, { enableFetchMocks } from 'jest-fetch-mock'

import {
  acceptFollow,
  block,
  buildAnnounceActivity,
  buildDeleteStatusActivity,
  buildUndoAnnounceActivity,
  buildUpdateNoteActivity,
  deleteActor,
  deleteStatus,
  follow,
  followRelay,
  getNote,
  rejectFollow,
  sendAnnounce,
  sendFlag,
  sendLike,
  sendNote,
  sendPollVotes,
  sendReaction,
  sendUndoLike,
  sendUndoReaction,
  sendUpdateNote,
  unblock,
  unfollow,
  unfollowRelay
} from '@/lib/activities'
import { CreateStatus } from '@/lib/activities/createStatus'
import { compactActivityPub } from '@/lib/activities/jsonld'
import { BaseNoteSchema } from '@/lib/activities/note'
import { NOTE_ACTIVITY_CONTEXT } from '@/lib/activities/noteContext'
import { getTestSQLDatabase } from '@/lib/database/testUtils'
import type { Database } from '@/lib/database/types'
import { DELIVER_ACTIVITY_JOB_NAME } from '@/lib/jobs/names'
import { getQueue } from '@/lib/services/queue'
import { ACTIVITY_JSON_HEADERS, mockRequests } from '@/lib/stub/activities'
import { MockActor } from '@/lib/stub/actor'
import { TEST_SHARED_INBOX, seedDatabase } from '@/lib/stub/database'
import { MockMastodonActivityPubNote } from '@/lib/stub/note'
import { MockActivityPubPerson } from '@/lib/stub/person'
import { seedActor1 } from '@/lib/stub/seed/actor1'
import { Actor } from '@/lib/types/domain/actor'
import { Block as DomainBlock } from '@/lib/types/domain/block'
import { Follow } from '@/lib/types/domain/follow'
import { Relay } from '@/lib/types/domain/relay'
import {
  Status,
  StatusAnnounce,
  StatusPoll,
  StatusType,
  fromNote
} from '@/lib/types/domain/status'
import { getNoteFromStatus } from '@/lib/utils/getNoteFromStatus'
import { logger } from '@/lib/utils/logger'

const ACTIVITY_STREAM_PUBLIC = 'https://www.w3.org/ns/activitystreams#Public'

const mockRelay = (overrides: Partial<Relay> = {}): Relay => ({
  id: 'relay-1',
  inboxUrl: 'https://relay.example/inbox',
  actorId: null,
  state: 'idle',
  followActivityId: null,
  lastError: null,
  createdAt: Date.now(),
  updatedAt: Date.now(),
  ...overrides
})

let mockDatabase: Database | null = null
vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

enableFetchMocks()

describe('activities', () => {
  const database = getTestSQLDatabase()
  let actor1: Actor | null = null

  beforeAll(async () => {
    await database.migrate()
    await seedDatabase(database)
    mockDatabase = database

    actor1 = await database.getActorFromEmail({ email: seedActor1.email })
  })

  afterAll(async () => {
    if (!database) return
    mockDatabase = null
    await database.destroy()
  })

  beforeEach(async () => {
    fetchMock.resetMocks()
    mockRequests(fetchMock)
    await database.clearDeliveryFailuresForDomain({ domain: 'somewhere.test' })
  })

  describe('getNote', () => {
    it('refuses a Bluesky id without any request', async () => {
      fetchMock.mockClear()
      // Without the guard the signer refuses the id and getNote logs it.
      const errorSpy = vi.spyOn(logger, 'error')
      expect(
        await getNote({
          statusId: 'https://bsky.app/profile/did:plc:abc/post/3k44'
        })
      ).toBeNull()
      expect(fetchMock).not.toHaveBeenCalled()
      expect(errorSpy).not.toHaveBeenCalled()
      errorSpy.mockRestore()
    })

    it('returns note when fetch succeeds', async () => {
      const statusId = 'https://llun.test/users/test/statuses/123'
      const result = await getNote({ statusId })

      expect(result).not.toBeNull()
      expect(result?.content).toBeDefined()
    })

    it('returns null when fetch returns non-200', async () => {
      fetchMock.mockResponseOnce('', { status: 404 })
      const result = await getNote({ statusId: 'https://notfound.test/note' })

      expect(result).toBeNull()
    })

    describe('content type gate', () => {
      // A user upload on the origin's own domain can serve a well-formed note
      // body, but only as a type the uploader picks. The same body labelled
      // ActivityPub is read ('returns note when fetch succeeds' above and the
      // control below).
      const statusId = 'https://victim.test/users/alice/statuses/1'
      const note = MockMastodonActivityPubNote({
        id: statusId,
        from: 'https://victim.test/users/alice',
        content: '<p>uploaded</p>',
        withContext: true
      })

      it('reads a note labelled application/activity+json', async () => {
        fetchMock.mockResponseOnce(JSON.stringify(note), {
          status: 200,
          headers: ACTIVITY_JSON_HEADERS
        })

        const result = await getNote({ statusId })

        expect(result?.id).toEqual(statusId)
      })

      it.each(['application/json', 'application/octet-stream', 'text/plain'])(
        'refuses a note served as %s',
        async (contentType) => {
          fetchMock.mockResponseOnce(JSON.stringify(note), {
            status: 200,
            headers: { 'content-type': contentType }
          })

          expect(await getNote({ statusId })).toBeNull()
          expect(fetchMock).toHaveBeenCalledTimes(1)
        }
      )
    })

    it('logs an unreachable remote as a warn with the error and returns null', async () => {
      // A failed connect throws an AggregateError with an empty message, so
      // the error object itself has to go with the log line.
      const unreachable = new AggregateError([new Error('ECONNREFUSED')], '')
      fetchMock.mockReject(unreachable)
      const warnSpy = vi.spyOn(logger, 'warn')
      const statusId = 'https://unreachable.test/notes/1'

      expect(await getNote({ statusId })).toBeNull()
      expect(warnSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Failed to fetch a remote note',
          statusId,
          err: expect.objectContaining({ name: 'AggregateError' })
        })
      )
      warnSpy.mockRestore()
    })

    describe('when the requested URL redirects', () => {
      // An open redirect on the claimed origin must not let another host
      // answer for it: callers bind the note's id and attributedTo to the
      // URL they asked for, so a cross-host hop would forge both.
      const redirectingUrl = 'https://victim.test/redirect'
      const forgedNote = MockMastodonActivityPubNote({
        id: 'https://victim.test/users/alice/statuses/forged',
        from: 'https://victim.test/users/alice',
        content: '<p>forged</p>',
        withContext: true
      })
      const redirectTo = (location: string) => {
        fetchMock.mockResponse(async (req) =>
          req.url === redirectingUrl
            ? { status: 302, headers: { location }, body: '' }
            : {
                status: 200,
                body: JSON.stringify(forgedNote),
                headers: ACTIVITY_JSON_HEADERS
              }
        )
      }

      it('refuses a note served after a cross-host redirect', async () => {
        redirectTo('https://attacker.test/forged')

        expect(await getNote({ statusId: redirectingUrl })).toBeNull()
        expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([
          redirectingUrl
        ])
      })

      it('follows a same-host redirect', async () => {
        redirectTo('https://victim.test/users/alice/statuses/forged')

        const result = await getNote({ statusId: redirectingUrl })
        expect(result?.id).toEqual(forgedNote.id)
      })
    })
  })

  describe('sendNote', () => {
    it.each(['Create', 'Update'] as const)(
      'preserves declared language maps in the serialized %s delivery',
      async (type) => {
        const actor = MockActor({})
        const status = {
          ...fromNote(
            MockMastodonActivityPubNote({
              content: '<p>สวัสดี</p>',
              summary: 'คำเตือน'
            })
          ),
          language: 'th',
          detectedLanguage: 'en'
        }
        if (type === 'Create') {
          const note = getNoteFromStatus(status)
          if (!note || note.type !== 'Note') fail('Expected a Note')
          await sendNote({
            currentActor: actor,
            inbox: TEST_SHARED_INBOX,
            note
          })
        } else {
          await sendUpdateNote({
            currentActor: actor,
            inbox: TEST_SHARED_INBOX,
            status
          })
        }

        const body = fetchMock.mock.lastCall?.[1]?.body
        const activity = JSON.parse(String(body)) as CreateStatus
        expect(activity.type).toBe(type)
        expect(activity.object.contentMap).toEqual({
          th: activity.object.content
        })
        expect(activity.object.summaryMap).toEqual({ th: 'คำเตือน' })
        const compacted = await compactActivityPub(activity)
        const note = BaseNoteSchema.parse(compacted.object)
        expect(note.contentMap).toEqual({ th: activity.object.content })
        expect(note.summaryMap).toEqual({ th: 'คำเตือน' })
      }
    )

    it('fetch to shared inbox', async () => {
      const actor = MockActor({})
      const note = MockMastodonActivityPubNote({
        content: '<p>Hello</p>',
        to: ['https://www.w3.org/ns/activitystreams#Public'],
        cc: ['https://chat.llun.dev/users/me/followers']
      })

      await sendNote({
        currentActor: actor,
        inbox: TEST_SHARED_INBOX,
        note
      })
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const [, options] = fetchMock.mock.lastCall as any
      const { body } = options
      const data = JSON.parse(body) as CreateStatus
      // The note carries FEP-044f terms (interactionPolicy always, the quote
      // aliases when it quotes), so the activity must declare the context that
      // defines them: a receiver that compacts drops every undefined term, with
      // no error anywhere. Nothing about the delivered content reveals this, so
      // it is asserted here or not at all. The note context supersets the quote
      // one and adds the attachment and tag terms the same Note carries.
      expect(data['@context']).toEqual(NOTE_ACTIVITY_CONTEXT)
      const object = data.object
      expect(object.content).toEqual('<p>Hello</p>')
      expect(object.to).toContain(
        'https://www.w3.org/ns/activitystreams#Public'
      )
      expect(object.cc).toContain('https://chat.llun.dev/users/me/followers')
    })
  })

  describe('sendUpdateNote', () => {
    // An edit re-federates the whole note. Pixelfed shows every attachment of
    // an Update and Mastodon keeps the first 4 itself, so the Update carries
    // every stored photo, in order, and still drops fitness attachments.
    it('carries every non-fitness attachment of an edited multi-photo post', async () => {
      const actor = MockActor({})
      const statusId = `${actor.id}/statuses/edited-photo-set`
      const createdAt = 1700000000000
      const attachment = (
        id: string,
        mediaType: string,
        url: string,
        name: string
      ) => ({
        id,
        actorId: actor.id,
        statusId,
        type: 'Document',
        mediaType,
        url,
        width: 100,
        height: 80,
        name,
        createdAt,
        updatedAt: createdAt
      })
      const photoUrls = Array.from(
        { length: 7 },
        (_, index) =>
          `https://llun.test/api/v1/files/medias/photo-${index}.webp`
      )
      const photos = photoUrls.map((url, index) =>
        attachment(`photo-${index}`, 'image/webp', url, `Photo ${index}`)
      )
      const fitness = attachment(
        'fitness',
        'application/gpx+xml',
        '/api/v1/fitness-files/fitness-file-id',
        'activity.gpx'
      )
      const status = {
        id: statusId,
        type: StatusType.enum.Note,
        actorId: actor.id,
        url: statusId,
        text: 'Edited ride with a full photo set',
        summary: null,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [`${actor.id}/followers`],
        reply: '',
        attachments: [...photos.slice(0, 2), fitness, ...photos.slice(2)],
        tags: [],
        replies: [],
        edits: [],
        createdAt,
        updatedAt: createdAt + 60_000
      } as unknown as Status

      await sendUpdateNote({
        currentActor: actor,
        inbox: TEST_SHARED_INBOX,
        status
      })

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const [, options] = fetchMock.mock.lastCall as any
      const data = JSON.parse(options.body)
      expect(data.type).toBe('Update')
      expect(
        data.object.attachment.map((item: { url: string }) => item.url)
      ).toEqual(photoUrls)
    })
  })

  describe('sendAnnounce', () => {
    it('returns null for non-Announce status type', async () => {
      const actor = MockActor({})
      const status = {
        id: 'https://llun.test/statuses/123',
        type: StatusType.enum.Note,
        actorId: actor.id,
        to: [],
        cc: [],
        createdAt: Date.now()
      }

      const result = await sendAnnounce({
        currentActor: actor,
        inbox: TEST_SHARED_INBOX,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        status: status as any
      })

      expect(result).toBeNull()
    })

    it('sends announce for Announce status type', async () => {
      const actor = MockActor({})
      const originalStatus = {
        id: 'https://llun.test/statuses/original',
        type: StatusType.enum.Note,
        actorId: 'https://llun.test/users/someone',
        to: ['https://www.w3.org/ns/activitystreams#Public'],
        cc: []
      }
      const status = {
        id: 'https://llun.test/statuses/123',
        type: StatusType.enum.Announce,
        actorId: actor.id,
        to: ['https://www.w3.org/ns/activitystreams#Public'],
        cc: [],
        createdAt: Date.now(),
        originalStatus
      }

      await sendAnnounce({
        currentActor: actor,
        inbox: TEST_SHARED_INBOX,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        status: status as any
      })

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const [url, options] = fetchMock.mock.lastCall as any
      expect(url).toEqual(TEST_SHARED_INBOX)
      expect(options.method).toEqual('POST')

      const body = JSON.parse(options.body)
      expect(body.type).toEqual('Announce')
      expect(body.object).toEqual(originalStatus.id)
    })
  })

  describe('deleteStatus', () => {
    it('sends delete request to inbox', async () => {
      const actor = MockActor({})
      const statusId = 'https://llun.test/statuses/to-delete'

      await deleteStatus({
        currentActor: actor,
        inbox: TEST_SHARED_INBOX,
        statusId
      })

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const [url, options] = fetchMock.mock.lastCall as any
      expect(url).toEqual(TEST_SHARED_INBOX)
      expect(options.method).toEqual('POST')

      const body = JSON.parse(options.body)
      expect(body.type).toEqual('Delete')
      expect(body.object.id).toEqual(statusId)
      expect(body.object.type).toEqual('Tombstone')
    })
  })

  describe('deleteActor', () => {
    it('sends a Delete of the actor to the inbox', async () => {
      const actor = MockActor({})

      await expect(
        deleteActor({ currentActor: actor, inbox: TEST_SHARED_INBOX })
      ).resolves.toBe(true)

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const [url, options] = fetchMock.mock.lastCall as any
      expect(url).toEqual(TEST_SHARED_INBOX)
      expect(JSON.parse(options.body)).toMatchObject({
        id: `${actor.id}#delete`,
        type: 'Delete',
        actor: actor.id,
        object: actor.id,
        to: [ACTIVITY_STREAM_PUBLIC]
      })
    })
  })

  describe('follow', () => {
    it('sends follow request to user inbox', async () => {
      if (!actor1) fail('Actor1 is required')

      const targetId = 'https://somewhere.test/actors/test1'
      await follow('follow-id', actor1, targetId)
      const firstCall = fetchMock.mock.calls[0]
      expect(firstCall[0]).toEqual(targetId)

      const secondCall = fetchMock.mock.calls[1]
      expect(secondCall[0]).toEqual('https://somewhere.test/actors/test1/inbox')
      expect(secondCall[1]).toMatchObject({
        method: 'POST'
      })

      const followBody = JSON.parse(secondCall[1]?.body as string)
      expect(followBody).toMatchObject({
        id: 'https://llun.test/follow-id',
        type: 'Follow',
        actor: actor1.id,
        object: targetId
      })
    })

    it('returns false when target inbox not found', async () => {
      if (!actor1) fail('Actor1 is required')

      fetchMock.mockResponseOnce('', { status: 404 })
      const result = await follow(
        'follow-id',
        actor1,
        'https://notfound.test/users/nobody'
      )

      expect(result).toBe(false)
    })
  })

  describe('unfollow', () => {
    it('sends undo follow request', async () => {
      if (!actor1) fail('Actor1 is required')

      const followRecord = {
        id: 'follow-123',
        actorId: actor1.id,
        targetActorId: 'https://somewhere.test/actors/test1',
        inbox: 'https://somewhere.test/actors/test1/inbox',
        status: 'Accepted',
        createdAt: Date.now(),
        updatedAt: Date.now()
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await unfollow(actor1, followRecord as any)

      const calls = fetchMock.mock.calls
      const undoCall = calls.find((call) => {
        if (!call[1]?.body) return false
        const body = JSON.parse(call[1].body as string)
        return body.type === 'Undo'
      })

      expect(undoCall).toBeDefined()
      const body = JSON.parse(undoCall![1]?.body as string)
      expect(body.type).toEqual('Undo')
      expect(body.id).toEqual(`${actor1.id}#follows/${followRecord.id}/undo`)
      expect(body.object.type).toEqual('Follow')
    })
  })

  describe('followRelay', () => {
    it('sends a Follow of the Public collection to the relay inbox', async () => {
      const signingActor = MockActor({})
      const relay = mockRelay()

      fetchMock.mockResponseOnce('', { status: 202 })
      const result = await followRelay(relay, signingActor)

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const [url, options] = fetchMock.mock.lastCall as any
      expect(url).toEqual(relay.inboxUrl)
      expect(options.method).toEqual('POST')

      const body = JSON.parse(options.body)
      expect(body.type).toEqual('Follow')
      expect(body.actor).toEqual(signingActor.id)
      expect(body.object).toEqual(ACTIVITY_STREAM_PUBLIC)
      expect(body.id).toEqual(result.followActivityId)
      expect(result.ok).toBe(true)
    })

    it.each([201, 204])(
      'accepts any 2xx (%i) from the relay',
      async (status) => {
        fetchMock.mockResponseOnce(async () => ({ status }))
        const result = await followRelay(mockRelay(), MockActor({}))
        expect(result.ok).toBe(true)
      }
    )

    it('rejects non-2xx responses', async () => {
      fetchMock.mockResponseOnce('', { status: 403 })
      const result = await followRelay(mockRelay(), MockActor({}))
      expect(result.ok).toBe(false)
    })
  })

  describe('unfollowRelay', () => {
    it('sends Undo(Follow) reusing the stored follow id', async () => {
      const signingActor = MockActor({})
      const relay = mockRelay({
        actorId: 'https://relay.example/actor',
        state: 'accepted',
        followActivityId: 'https://llun.test/relay-follow-1'
      })

      fetchMock.mockResponseOnce('', { status: 202 })
      const ok = await unfollowRelay(relay, signingActor)

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const [url, options] = fetchMock.mock.lastCall as any
      expect(url).toEqual(relay.inboxUrl)

      const body = JSON.parse(options.body)
      expect(body.type).toEqual('Undo')
      expect(body.object.type).toEqual('Follow')
      expect(body.object.id).toEqual('https://llun.test/relay-follow-1')
      expect(body.object.object).toEqual(ACTIVITY_STREAM_PUBLIC)
      expect(ok).toBe(true)
    })
  })

  describe('acceptFollow', () => {
    it('sends accept response', async () => {
      if (!actor1) fail('Actor1 is required')

      const followRequest = {
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: 'https://somewhere.test/follows/123',
        type: 'Follow' as const,
        actor: 'https://somewhere.test/actors/requester',
        object: actor1.id
      }

      const accepted = await acceptFollow(
        actor1,
        'https://somewhere.test/actors/requester/inbox',
        followRequest
      )
      expect(accepted).toBe(true)

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const [url, options] = fetchMock.mock.lastCall as any
      expect(url).toEqual('https://somewhere.test/actors/requester/inbox')

      const body = JSON.parse(options.body)
      expect(body.type).toEqual('Accept')
      expect(body.object.id).toEqual(followRequest.id)
    })

    it('treats both 200 OK and 202 Accepted as success', async () => {
      if (!actor1) fail('Actor1 is required')

      const followRequest = {
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: 'https://somewhere.test/follows/123',
        type: 'Follow' as const,
        actor: 'https://somewhere.test/actors/requester',
        object: actor1.id
      }

      fetchMock.mockResponseOnce(JSON.stringify({}), { status: 200 })
      const result200 = await acceptFollow(
        actor1,
        'https://somewhere.test/actors/requester/inbox',
        followRequest
      )
      expect(result200).toBe(true)

      fetchMock.mockResponseOnce(JSON.stringify({}), { status: 202 })
      const result202 = await acceptFollow(
        actor1,
        'https://somewhere.test/actors/requester/inbox',
        followRequest
      )
      expect(result202).toBe(true)

      fetchMock.mockResponseOnce(JSON.stringify({}), { status: 500 })
      const result500 = await acceptFollow(
        actor1,
        'https://somewhere.test/actors/requester/inbox',
        followRequest
      )
      expect(result500).toBe(false)
    })
  })

  describe('rejectFollow', () => {
    it('sends reject response', async () => {
      if (!actor1) fail('Actor1 is required')

      const followRequest = {
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: 'https://somewhere.test/follows/456',
        type: 'Follow' as const,
        actor: 'https://somewhere.test/actors/requester',
        object: actor1.id
      }

      const rejected = await rejectFollow(
        actor1,
        'https://somewhere.test/actors/requester/inbox',
        followRequest
      )
      expect(rejected).toBe(true)

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const [url, options] = fetchMock.mock.lastCall as any
      expect(url).toEqual('https://somewhere.test/actors/requester/inbox')

      const body = JSON.parse(options.body)
      expect(body.type).toEqual('Reject')
      expect(body.object.id).toEqual(followRequest.id)
    })

    it('treats both 200 OK and 202 Accepted as success', async () => {
      if (!actor1) fail('Actor1 is required')

      const followRequest = {
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: 'https://somewhere.test/follows/456',
        type: 'Follow' as const,
        actor: 'https://somewhere.test/actors/requester',
        object: actor1.id
      }

      fetchMock.mockResponseOnce(JSON.stringify({}), { status: 200 })
      const result200 = await rejectFollow(
        actor1,
        'https://somewhere.test/actors/requester/inbox',
        followRequest
      )
      expect(result200).toBe(true)

      fetchMock.mockResponseOnce(JSON.stringify({}), { status: 202 })
      const result202 = await rejectFollow(
        actor1,
        'https://somewhere.test/actors/requester/inbox',
        followRequest
      )
      expect(result202).toBe(true)

      fetchMock.mockResponseOnce(JSON.stringify({}), { status: 400 })
      const result400 = await rejectFollow(
        actor1,
        'https://somewhere.test/actors/requester/inbox',
        followRequest
      )
      expect(result400).toBe(false)
    })
  })

  describe('sendLike', () => {
    it('sends like to status author inbox', async () => {
      if (!actor1) fail('Actor1 is required')
      const statusActor = {
        id: 'https://somewhere.test/actors/author',
        inboxUrl: 'https://somewhere.test/actors/author/inbox'
      }
      const status = {
        id: 'https://somewhere.test/statuses/liked',
        actor: statusActor
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await sendLike({ currentActor: actor1, status: status as any })

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const [url, options] = fetchMock.mock.lastCall as any
      expect(url).toEqual(statusActor.inboxUrl)

      const body = JSON.parse(options.body)
      expect(body.type).toEqual('Like')
      expect(body.object).toEqual(status.id)
    })

    it('does nothing when status has no actor', async () => {
      if (!actor1) fail('Actor1 is required')
      const status = {
        id: 'https://somewhere.test/statuses/orphan',
        actor: null
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await sendLike({ currentActor: actor1, status: status as any })

      // Should not have made any requests
      expect(fetchMock.mock.calls.length).toBe(0)
    })
  })

  describe('sendFlag', () => {
    it('posts a Flag activity to the inbox resolved from the target person', async () => {
      if (!actor1) fail('Actor1 is required')
      const targetId = 'https://somewhere.test/actors/test1'
      const statusId = 'https://somewhere.test/actors/test1/statuses/1'
      // Resolve a person whose inbox is deliberately NOT `${targetId}/inbox`,
      // so this pins the getActorPerson lookup rather than the guessed
      // fallback (actors on subpath/group deployments have custom inboxes).
      const resolvedInbox = 'https://somewhere.test/custom-delivery/test1'
      fetchMock.mockResponseOnce(
        JSON.stringify({
          ...MockActivityPubPerson({ id: targetId }),
          inbox: resolvedInbox
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/activity+json' }
        }
      )

      const result = await sendFlag({
        uri: `${actor1.id}#reports/report-1`,
        currentActor: actor1,
        targetActorId: targetId,
        objects: [targetId, statusId],
        content: 'spam report',
        signingActor: actor1
      })

      const flagCall = fetchMock.mock.calls.find((call) => {
        if (!call[1]?.body) return false
        return JSON.parse(call[1].body as string).type === 'Flag'
      })
      expect(flagCall?.[0]).toEqual(resolvedInbox)
      const body = JSON.parse(flagCall![1]!.body as string)
      expect(body).toMatchObject({
        id: `${actor1.id}#reports/report-1`,
        type: 'Flag',
        actor: actor1.id,
        object: [targetId, statusId],
        content: 'spam report'
      })
      expect(result.uri).toBe(`${actor1.id}#reports/report-1`)
    })

    it.each([
      {
        description: 'is ok on a 202 Accepted inbox response',
        status: 202,
        expectedOk: true
      },
      {
        description: 'is ok on a 200 OK inbox response',
        status: 200,
        expectedOk: true
      },
      {
        description: 'is not ok on a 400 Bad Request inbox response',
        status: 400,
        expectedOk: false
      }
    ])(
      'falls back to {actor}/inbox and $description',
      async ({ status, expectedOk }) => {
        if (!actor1) fail('Actor1 is required')
        const targetId = 'https://notfound.test/users/nobody'
        // 1st fetch: the getActorPerson lookup fails, so sendFlag posts to the
        // `${targetActorId}/inbox` fallback. 2nd fetch: that inbox POST, whose
        // status decides `ok` (ActivityPub servers answer 200 or 202).
        fetchMock.mockResponseOnce('', { status: 404 })
        fetchMock.mockResponseOnce('', { status })

        const result = await sendFlag({
          uri: `${actor1.id}#reports/report-2`,
          currentActor: actor1,
          targetActorId: targetId,
          objects: targetId,
          content: '',
          signingActor: actor1
        })

        const flagCall = fetchMock.mock.calls.find((call) => {
          if (!call[1]?.body) return false
          return JSON.parse(call[1].body as string).type === 'Flag'
        })
        expect(flagCall?.[0]).toEqual(`${targetId}/inbox`)
        expect(result.ok).toBe(expectedOk)
      }
    )
  })

  describe('sendUndoLike', () => {
    it('sends undo like to status author inbox', async () => {
      if (!actor1) fail('Actor1 is required')
      const statusActor = {
        id: 'https://somewhere.test/actors/author',
        inboxUrl: 'https://somewhere.test/actors/author/inbox'
      }
      const status = {
        id: 'https://somewhere.test/statuses/unliked',
        actor: statusActor
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await sendUndoLike({ currentActor: actor1, status: status as any })

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const [url, options] = fetchMock.mock.lastCall as any
      expect(url).toEqual(statusActor.inboxUrl)

      const body = JSON.parse(options.body)
      expect(body.type).toEqual('Undo')
      expect(body.object.type).toEqual('Like')
    })

    it('uses the exact Like activity id from sendLike for the Undo id and embedded object', async () => {
      if (!actor1) fail('Actor1 is required')
      const statusActor = {
        id: 'https://somewhere.test/actors/author',
        inboxUrl: 'https://somewhere.test/actors/author/inbox'
      }
      const status = {
        id: 'https://somewhere.test/statuses/liked-and-unliked',
        actor: statusActor
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await sendLike({ currentActor: actor1, status: status as any })
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const likeBody = JSON.parse((fetchMock.mock.lastCall as any)[1].body)

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await sendUndoLike({ currentActor: actor1, status: status as any })
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const undoBody = JSON.parse((fetchMock.mock.lastCall as any)[1].body)

      expect(likeBody.id).toMatch(
        new RegExp(`^${actor1.id}#likes/[0-9a-f]{32}$`)
      )
      expect(undoBody.object.id).toBe(likeBody.id)
      expect(undoBody.id).toBe(`${likeBody.id}/undo`)
    })

    it('does nothing when status has no actor', async () => {
      if (!actor1) fail('Actor1 is required')
      const status = {
        id: 'https://somewhere.test/statuses/orphan',
        actor: null
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await sendUndoLike({ currentActor: actor1, status: status as any })

      // Should not have made any requests
      expect(fetchMock.mock.calls.length).toBe(0)
    })
  })

  describe('queued interaction sends and pure activity builders', () => {
    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('publishes DELIVER_ACTIVITY with per-call ids for sendLike, sendUndoLike, sendReaction, sendUndoReaction, and sendPollVotes', async () => {
      if (!actor1) fail('Actor1 is required')
      const queue = getQueue()
      const publishSpy = vi.spyOn(queue, 'publish').mockResolvedValue(undefined)
      const targetInbox = 'https://somewhere.test/actors/author/inbox'
      const remoteStatus = {
        id: 'https://somewhere.test/statuses/target-1',
        actorId: 'https://somewhere.test/actors/author',
        actor: {
          id: 'https://somewhere.test/actors/author',
          inboxUrl: targetInbox
        }
      }
      const remotePoll = {
        ...remoteStatus,
        type: StatusType.enum.Poll,
        choices: [
          { title: 'Option A', totalVotes: 0 },
          { title: 'Option B', totalVotes: 0 }
        ]
      }

      await sendLike({
        currentActor: actor1,
        status: remoteStatus as unknown as Status
      })
      await sendUndoLike({
        currentActor: actor1,
        status: remoteStatus as unknown as Status
      })
      await sendReaction({
        currentActor: actor1,
        status: remoteStatus as unknown as Status,
        reaction: '🔥',
        customEmoji: null
      })
      await sendUndoReaction({
        currentActor: actor1,
        status: remoteStatus as unknown as Status,
        reaction: '🔥',
        customEmoji: null
      })
      await sendPollVotes({
        currentActor: actor1,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        status: remotePoll as any,
        choices: [0, 1]
      })

      expect(publishSpy).toHaveBeenCalledTimes(6)
      expect(new Set(publishSpy.mock.calls.map(([msg]) => msg.id)).size).toBe(6)
      for (const [msg] of publishSpy.mock.calls) {
        expect(msg.name).toBe(DELIVER_ACTIVITY_JOB_NAME)
        const data = msg.data as {
          inbox: string
          actorId: string
          activity: { id: string }
        }
        expect(data.inbox).toBe(targetInbox)
        expect(data.actorId).toBe(actor1.id)
        expect(msg.id).toEqual(expect.any(String))
      }
    })

    it('publishes different delivery job ids for two sendLike calls on the same status', async () => {
      if (!actor1) fail('Actor1 is required')
      const publishSpy = vi
        .spyOn(getQueue(), 'publish')
        .mockResolvedValue(undefined)
      const status = {
        id: 'https://somewhere.test/statuses/repeated-like',
        actorId: 'https://somewhere.test/actors/author',
        actor: {
          id: 'https://somewhere.test/actors/author',
          inboxUrl: 'https://somewhere.test/actors/author/inbox'
        }
      } as unknown as Status
      await sendLike({ currentActor: actor1, status })
      await sendLike({ currentActor: actor1, status })
      expect(publishSpy).toHaveBeenCalledTimes(2)
      const [first, second] = publishSpy.mock.calls.map(([message]) => message)
      expect(first.data).toEqual(second.data)
      expect(first.id).not.toBe(second.id)
    })

    it('swallows and logs inline NoQueue salvageable failures without throwing', async () => {
      if (!actor1) fail('Actor1 is required')
      const errorSpy = vi.spyOn(logger, 'error')
      const targetInbox = 'https://somewhere.test/actors/author/inbox'
      const remoteStatus = {
        id: 'https://somewhere.test/statuses/inline-fail-1',
        actorId: 'https://somewhere.test/actors/author',
        actor: {
          id: 'https://somewhere.test/actors/author',
          inboxUrl: targetInbox
        },
        type: StatusType.enum.Poll,
        choices: [{ title: 'Yes', totalVotes: 0 }]
      }

      fetchMock.resetMocks()
      fetchMock.mockResponse('', { status: 503 })

      await expect(
        sendLike({
          currentActor: actor1,
          status: remoteStatus as unknown as Status
        })
      ).resolves.toBeUndefined()
      await expect(
        sendUndoLike({
          currentActor: actor1,
          status: remoteStatus as unknown as Status
        })
      ).resolves.toBeUndefined()
      await expect(
        sendReaction({
          currentActor: actor1,
          status: remoteStatus as unknown as Status,
          reaction: '🎉',
          customEmoji: null
        })
      ).resolves.toBeUndefined()
      await expect(
        sendUndoReaction({
          currentActor: actor1,
          status: remoteStatus as unknown as Status,
          reaction: '🎉',
          customEmoji: null
        })
      ).resolves.toBeUndefined()
      await expect(
        sendPollVotes({
          currentActor: actor1,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          status: remoteStatus as any,
          choices: [0]
        })
      ).resolves.toBeUndefined()

      expect(fetchMock).toHaveBeenCalledTimes(5)
      expect(errorSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          inbox: targetInbox,
          logPrefix: 'sendLike',
          err: expect.objectContaining({
            message: expect.stringContaining('503')
          })
        }),
        '[sendLike] Failed to deliver activity'
      )
    })

    it('builds deterministic Update, Delete, Announce, and Undo(Announce) activities', async () => {
      if (!actor1) fail('Actor1 is required')
      const status = await database.getStatus({
        statusId: `${actor1.id}/statuses/post-1`,
        withReplies: false
      })
      if (!status) fail('Status is required')

      const update = buildUpdateNoteActivity({
        status,
        updatedAtMs: 1700000001234
      })
      expect(update?.id).toBe(`${status.id}#updates/1700000001234`)
      expect(update?.type).toBe('Update')

      const del = buildDeleteStatusActivity({
        actorId: actor1.id,
        statusId: status.id
      })
      expect(del).toMatchObject({
        id: `${status.id}#delete`,
        type: 'Delete',
        actor: actor1.id,
        to: [ACTIVITY_STREAM_PUBLIC]
      })

      expect(buildAnnounceActivity({ status })).toBeNull()
      const announceActivity = buildAnnounceActivity({
        status: {
          id: `${actor1.id}/statuses/ann-1`,
          actorId: actor1.id,
          actor: actor1,
          type: StatusType.enum.Announce,
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: [],
          edits: [],
          originalStatus: status as any,
          isLocalActor: true,
          createdAt: 1700000000000,
          updatedAt: 1700000000000
        }
      })
      expect(announceActivity?.id).toBe(`${actor1.id}/statuses/ann-1/activity`)
      expect(
        buildAnnounceActivity({
          status: {
            id: `${actor1.id}/statuses/ann-bsky`,
            actorId: actor1.id,
            actor: actor1,
            type: StatusType.enum.Announce,
            to: [ACTIVITY_STREAM_PUBLIC],
            cc: [],
            edits: [],
            originalStatus: {
              ...status,
              network: 'bluesky'
            } as unknown as Status,
            isLocalActor: true,
            createdAt: 1700000000000,
            updatedAt: 1700000000000
          }
        })
      ).toBeNull()

      const undo = buildUndoAnnounceActivity({
        actorId: actor1.id,
        announce: {
          id: `${actor1.id}/statuses/ann-1`,
          actorId: actor1.id,
          createdAt: 1700000000000,
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: [],
          originalStatus: { id: status.id }
        }
      })
      expect(undo.id).toBe(`${actor1.id}/statuses/ann-1#undo`)
      expect(undo.object.id).toBe(`${actor1.id}/statuses/ann-1/activity`)
    })
  })

  describe('inbox delivery failures', () => {
    // The senders log "[name] message" strings. The shared logger also carries
    // structured errors from unrelated modules (a request() reads the server
    // settings, which this test database has no table for), and those land
    // whenever the settings failure cache has expired, so only string messages
    // belong to the sender under test.
    const senderErrors = (spy: { mock: { calls: unknown[][] } }) =>
      spy.mock.calls.filter(([message]) => typeof message === 'string')

    const unfollowTargetId = 'https://somewhere.test/actors/test1'
    const unfollowRecord = {
      id: 'follow-123',
      actorId: 'https://llun.test/users/test1',
      targetActorId: unfollowTargetId,
      inbox: `${unfollowTargetId}/inbox`,
      status: 'Accepted',
      createdAt: Date.now(),
      updatedAt: Date.now()
    }

    // Fire-and-forget senders resolve with nothing whatever the inbox says.
    // `inbox` is where the activity must land; `logsTimeout` is whether an
    // ETIMEDOUT is logged (sendNote and deleteStatus silence it).
    const fireAndForget = [
      {
        name: 'sendNote',
        inbox: TEST_SHARED_INBOX,
        logsTimeout: false,
        send: () =>
          sendNote({
            currentActor: MockActor({}),
            inbox: TEST_SHARED_INBOX,
            note: MockMastodonActivityPubNote({
              content: '<p>Hello</p>',
              to: [ACTIVITY_STREAM_PUBLIC]
            })
          })
      },
      {
        name: 'deleteStatus',
        inbox: TEST_SHARED_INBOX,
        logsTimeout: false,
        send: () =>
          deleteStatus({
            currentActor: MockActor({}),
            inbox: TEST_SHARED_INBOX,
            statusId: 'https://llun.test/statuses/to-delete'
          })
      }
    ]

    describe.each(fireAndForget)(
      '$name',
      ({ name, inbox, logsTimeout, send }) => {
        afterEach(() => {
          vi.restoreAllMocks()
        })

        // These senders ignore the status code, so one failing status covers
        // the shared postActivityToInbox path.
        it('resolves quietly after a failing response, with a single delivery attempt', async () => {
          const errorSpy = vi.spyOn(logger, 'error')
          fetchMock.resetMocks()
          fetchMock.mockResponse('', { status: 500 })

          await expect(send()).resolves.toBeUndefined()

          expect(fetchMock).toHaveBeenCalledTimes(1)
          expect(fetchMock.mock.calls[0][0]).toEqual(inbox)
          expect(fetchMock.mock.calls[0][1]?.method).toEqual('POST')
          expect(senderErrors(errorSpy)).toEqual([])
        })

        it('resolves and logs the failure under its own name when the network fails', async () => {
          const errorSpy = vi.spyOn(logger, 'error')
          fetchMock.resetMocks()
          fetchMock.mockReject(new Error('connection reset'))

          await expect(send()).resolves.toBeUndefined()

          expect(senderErrors(errorSpy)).toEqual([
            [expect.stringContaining(`[${name}]`)]
          ])
        })

        it(`${logsTimeout ? 'logs' : 'silences'} an ETIMEDOUT from a slow inbox`, async () => {
          const errorSpy = vi.spyOn(logger, 'error')
          fetchMock.resetMocks()
          fetchMock.mockReject(
            Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })
          )

          await expect(send()).resolves.toBeUndefined()

          expect(senderErrors(errorSpy)).toHaveLength(logsTimeout ? 1 : 0)
        })
      }
    )

    describe('deleteActor', () => {
      afterEach(() => {
        vi.restoreAllMocks()
      })

      it.each([200, 202])(
        'reports delivery on a %i response',
        async (status) => {
          fetchMock.resetMocks()
          fetchMock.mockResponse('', { status })

          await expect(
            deleteActor({
              currentActor: MockActor({}),
              inbox: TEST_SHARED_INBOX
            })
          ).resolves.toBe(true)
        }
      )

      it.each([400, 410, 500, 503])(
        'reports non-delivery on a %i response',
        async (status) => {
          const errorSpy = vi.spyOn(logger, 'error')
          fetchMock.resetMocks()
          fetchMock.mockResponse('', { status })

          await expect(
            deleteActor({
              currentActor: MockActor({}),
              inbox: TEST_SHARED_INBOX
            })
          ).resolves.toBe(false)
          expect(fetchMock).toHaveBeenCalledTimes(1)
          expect(senderErrors(errorSpy)).toEqual([])
        }
      )

      it('reports non-delivery on a 401 response after the double-knock', async () => {
        const errorSpy = vi.spyOn(logger, 'error')
        fetchMock.resetMocks()
        fetchMock.mockResponse('', { status: 401 })

        await expect(
          deleteActor({
            currentActor: MockActor({}),
            inbox: TEST_SHARED_INBOX
          })
        ).resolves.toBe(false)
        // Knock 1 (cavage) and Knock 2 (rfc9421) both ran.
        expect(fetchMock).toHaveBeenCalledTimes(2)
        expect(senderErrors(errorSpy)).toEqual([])
      })

      it.each([
        ['a network failure', new Error('connection reset')],
        [
          'a timeout',
          Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })
        ]
      ])('reports non-delivery without logging on %s', async (_, error) => {
        const errorSpy = vi.spyOn(logger, 'error')
        fetchMock.resetMocks()
        fetchMock.mockReject(error)

        await expect(
          deleteActor({ currentActor: MockActor({}), inbox: TEST_SHARED_INBOX })
        ).resolves.toBe(false)
        // The account is deleted right after this call, so a failed delivery
        // is recorded on the span only.
        expect(senderErrors(errorSpy)).toEqual([])
      })
    })

    describe('unfollow', () => {
      afterEach(() => {
        vi.restoreAllMocks()
      })

      const person = () =>
        JSON.stringify({
          ...MockActivityPubPerson({ id: unfollowTargetId }),
          inbox: 'https://somewhere.test/custom-delivery/test1'
        })

      const queuePerson = () => {
        fetchMock.resetMocks()
        fetchMock.mockResponseOnce(person(), {
          status: 200,
          headers: ACTIVITY_JSON_HEADERS
        })
      }

      it.each([200, 202])(
        'reports delivery on a %i response',
        async (status) => {
          if (!actor1) fail('Actor1 is required')
          queuePerson()
          fetchMock.mockResponseOnce('', { status })

          await expect(
            unfollow(actor1, unfollowRecord as unknown as Follow)
          ).resolves.toBe(true)
          const [url, options] = fetchMock.mock.calls[1]
          expect(url).toEqual('https://somewhere.test/custom-delivery/test1')
          expect(options?.method).toEqual('POST')
        }
      )

      it.each([400, 404, 410, 500])(
        'reports non-delivery on a %i response',
        async (status) => {
          if (!actor1) fail('Actor1 is required')
          queuePerson()
          fetchMock.mockResponseOnce('', { status })

          await expect(
            unfollow(actor1, unfollowRecord as unknown as Follow)
          ).resolves.toBe(false)
        }
      )

      it('falls back to {target}/inbox when the target actor cannot be fetched', async () => {
        if (!actor1) fail('Actor1 is required')
        fetchMock.resetMocks()
        fetchMock.mockResponseOnce('', { status: 404 })
        fetchMock.mockResponseOnce('', { status: 202 })

        await expect(
          unfollow(actor1, unfollowRecord as unknown as Follow)
        ).resolves.toBe(true)
        expect(fetchMock.mock.calls[1][0]).toEqual(`${unfollowTargetId}/inbox`)
      })

      it('reports non-delivery and logs under unfollow when the network fails', async () => {
        if (!actor1) fail('Actor1 is required')
        const errorSpy = vi.spyOn(logger, 'error')
        queuePerson()
        fetchMock.mockRejectOnce(new Error('connection reset'))

        await expect(
          unfollow(actor1, unfollowRecord as unknown as Follow)
        ).resolves.toBe(false)
        expect(errorSpy).toHaveBeenCalledWith(
          expect.stringContaining('[unfollow]')
        )
      })
    })

    describe('Bluesky early refusals', () => {
      const bskyActorId =
        'https://bsky.app/profile/did:plc:abcdefghijklmnopqrstuvwx'
      const bskyPostId = `${bskyActorId}/post/3kxyz`

      it('skips sendLike, sendUndoLike, sendReaction, sendUndoReaction, and sendPollVotes for Bluesky statuses and boosts wrapping them', async () => {
        if (!actor1) fail('Actor1 is required')
        const publishSpy = vi
          .spyOn(getQueue(), 'publish')
          .mockResolvedValue(undefined)
        fetchMock.resetMocks()

        const bskyOriginal = {
          id: bskyPostId,
          url: bskyPostId,
          actorId: bskyActorId,
          actor: {
            ...MockActor({ id: bskyActorId }),
            username: 'alice.bsky.social',
            domain: 'bsky.app',
            inboxUrl: 'https://somewhere.test/unexpected-inbox'
          },
          type: StatusType.enum.Note,
          text: 'Bluesky post',
          summary: null,
          to: [],
          cc: [],
          edits: [],
          reply: '',
          replies: [],
          actorAnnounceStatusId: null,
          isActorLiked: false,
          isActorBookmarked: false,
          totalLikes: 0,
          totalShares: 0,
          attachments: [],
          tags: [],
          isLocalActor: false,
          network: 'bluesky' as const,
          createdAt: Date.now(),
          updatedAt: Date.now()
        }

        // Local Announce wrapping the Bluesky post: its outer `actor` has a real inboxUrl.
        const localBoostOfBsky: StatusAnnounce = {
          id: `${actor1.id}/statuses/local-boost-bsky`,
          actorId: actor1.id,
          actor: actor1,
          type: StatusType.enum.Announce,
          to: [],
          cc: [],
          edits: [],
          originalStatus: bskyOriginal,
          isLocalActor: true,
          createdAt: Date.now(),
          updatedAt: Date.now()
        }

        const bskyPoll: StatusPoll = {
          ...bskyOriginal,
          type: StatusType.enum.Poll,
          choices: [
            {
              statusId: bskyPostId,
              title: 'Yes',
              totalVotes: 0,
              createdAt: Date.now(),
              updatedAt: Date.now()
            }
          ],
          endAt: Date.now() + 60_000,
          pollType: 'oneOf'
        }

        await sendLike({ currentActor: actor1, status: localBoostOfBsky })
        await sendUndoLike({ currentActor: actor1, status: localBoostOfBsky })
        await sendReaction({
          currentActor: actor1,
          status: localBoostOfBsky,
          reaction: '🔥',
          customEmoji: null
        })
        await sendUndoReaction({
          currentActor: actor1,
          status: localBoostOfBsky,
          reaction: '🔥',
          customEmoji: null
        })
        await sendPollVotes({
          currentActor: actor1,
          status: bskyPoll,
          choices: [0]
        })

        expect(publishSpy).not.toHaveBeenCalled()
        expect(fetchMock).not.toHaveBeenCalled()
        publishSpy.mockRestore()
      })

      it('returns early without falling back to {target}/inbox for unfollow, block, sendFlag, and unblock targeting a Bluesky actor', async () => {
        if (!actor1) fail('Actor1 is required')
        const errorSpy = vi.spyOn(logger, 'error')
        fetchMock.resetMocks()

        await expect(
          unfollow(actor1, {
            id: 'follow-bsky',
            actorId: actor1.id,
            actorHost: actor1.domain,
            targetActorId: bskyActorId,
            targetActorHost: 'bsky.app',
            status: 'Undo',
            inbox: '',
            sharedInbox: '',
            createdAt: Date.now(),
            updatedAt: Date.now()
          } as unknown as Follow)
        ).resolves.toBe(false)

        await expect(
          block({
            uri: `${actor1.id}#blocks/bsky`,
            currentActor: actor1,
            targetActorId: bskyActorId
          })
        ).resolves.toEqual({ ok: false, uri: `${actor1.id}#blocks/bsky` })

        await expect(
          sendFlag({
            uri: `${actor1.id}#reports/bsky`,
            currentActor: actor1,
            targetActorId: bskyActorId,
            objects: [bskyActorId],
            content: 'report'
          })
        ).resolves.toEqual({ ok: false, uri: `${actor1.id}#reports/bsky` })

        await expect(
          unblock(actor1, {
            id: 'block-bsky',
            actorId: actor1.id,
            targetActorId: bskyActorId,
            uri: `${actor1.id}#blocks/bsky`,
            createdAt: Date.now(),
            updatedAt: Date.now()
          } as DomainBlock)
        ).resolves.toBe(false)

        expect(fetchMock).not.toHaveBeenCalled()
        expect(errorSpy).not.toHaveBeenCalled()
        errorSpy.mockRestore()
      })
    })
  })
})
