import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { EDIT_BLUESKY_POST_JOB_NAME } from '@/lib/jobs/names'
import { BlueskyActionError } from '@/lib/services/bluesky/actionErrors'
import {
  type BlueskyAgent,
  BlueskyRequestError,
  getBlueskyAgent
} from '@/lib/services/bluesky/agent'
import {
  BLUESKY_OWN_EDIT_LANGUAGE_MESSAGE,
  BlueskyNotOwnPostError,
  editOwnBlueskyPost
} from '@/lib/services/bluesky/ownPostEdit'
import { isBlueskyAllowed } from '@/lib/services/bluesky/policy'
import {
  BLUESKY_EDIT_LATE_MESSAGE,
  BLUESKY_EDIT_NOT_SHOWN_MESSAGE,
  BLUESKY_OWN_EDIT_ALT_MESSAGE,
  buildOwnEditedRecord,
  sendBlueskyPostEdit
} from '@/lib/services/bluesky/postEdit'
import { BLUESKY_EDIT_FACETS_MESSAGE } from '@/lib/services/bluesky/postEditRule'
import { storeBlueskyPostView } from '@/lib/services/bluesky/records'
import {
  BLUESKY_EDIT_REFUSED_MESSAGE,
  BlueskyReplyRateLimitError
} from '@/lib/services/bluesky/reply'
import { readPublicPostByUri } from '@/lib/services/bluesky/replyWrite'
import { sendNotificationAlerts } from '@/lib/services/notifications/sendNotificationAlerts'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import type { Actor } from '@/lib/types/domain/actor'
import type { StatusNote } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import {
  BLUESKY_EDIT_REASONS,
  BLUESKY_EDIT_WINDOW_MS
} from '@/lib/utils/blueskyEditEligibility'
import { BLUESKY_PROFILE_PREFIX } from '@/lib/utils/blueskyId'

vi.mock('@/lib/services/bluesky/agent', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getBlueskyAgent: vi.fn()
}))

vi.mock('@/lib/services/bluesky/policy', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isBlueskyAllowed: vi.fn()
}))

vi.mock('@/lib/services/bluesky/replyWrite', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readPublicPostByUri: vi.fn()
}))

vi.mock('@/lib/services/bluesky/records', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  storeBlueskyPostView: vi.fn()
}))

vi.mock('@/lib/services/notifications/sendNotificationAlerts', () => ({
  sendNotificationAlerts: vi.fn()
}))

const queue = { publish: vi.fn(), runsInline: false }
vi.mock('@/lib/services/queue', () => ({ getQueue: vi.fn(() => queue) }))

const OWN_DID = `did:plc:${'a'.repeat(24)}`
const OTHER_DID = `did:plc:${'o'.repeat(24)}`
const cid = (letter: string) => `bafyrei${letter.repeat(52)}`
const BASE_CID = cid('b')
const NEW_CID = cid('n')
const CREATED_AT = '2026-12-16T08:00:00.000Z'
const noSleep = async () => undefined

let counter = 0

describe('editing your own Bluesky post', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  let actor: Actor
  const get = vi.fn()
  const post = vi.fn()

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    await database.createAccount({
      email: `owner@${TEST_DOMAIN}`,
      username: 'owner',
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: 'privateKey-owner',
      publicKey: 'publicKey-owner'
    })
    actor = (await database.getActorFromId({
      id: `https://${TEST_DOMAIN}/users/owner`
    })) as Actor
    await database.saveBlueskyAccount({
      actorId: actor.id,
      did: OWN_DID,
      handle: 'owner.bsky.social',
      pdsUrl: 'https://pds.example',
      authType: 'oauth',
      domainHandle: false
    })
    await database.setBlueskySession({
      did: OWN_DID,
      session: 'encrypted',
      canEditPosts: true
    })
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    get.mockReset()
    post.mockReset()
    vi.mocked(getBlueskyAgent).mockResolvedValue({
      did: OWN_DID,
      get,
      post
    } as unknown as BlueskyAgent)
    vi.mocked(isBlueskyAllowed).mockResolvedValue(true)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  // A post the account `did` wrote on Bluesky, stored here as it was read.
  const blueskyPost = async ({
    did = OWN_DID,
    createdAt = Date.now() - 60_000,
    images = 0
  }: { did?: string; createdAt?: number; images?: number } = {}) => {
    const rkey = `3kown${++counter}`
    const uri = `at://${did}/app.bsky.feed.post/${rkey}`
    const stored = await database.upsertBlueskyPost({
      uri,
      cid: BASE_CID,
      did,
      rkey,
      actorId: `${BLUESKY_PROFILE_PREFIX}${did}`,
      text: '<p>Original text</p>',
      createdAt,
      attachments: Array.from({ length: images }, (_, index) => ({
        url: `https://cdn.example/${rkey}-${index}.jpg`,
        mediaType: 'image/jpeg',
        description: `alt ${index}`
      }))
    })
    const status = (await database.getStatus({
      statusId: stored?.statusId ?? '',
      withReplies: false
    })) as StatusNote
    return { status, uri }
  }

  const answerGetRecord = (value: object, recordCid = BASE_CID) =>
    get.mockImplementation(async (nsid: string) => {
      if (nsid === 'com.atproto.repo.getRecord') {
        return { cid: recordCid, value }
      }
      throw new Error(`unexpected ${nsid}`)
    })

  const putCalls = () =>
    post.mock.calls.filter(([nsid]) => nsid === 'com.atproto.repo.putRecord')

  const showOnAppView = (uri: string, shownCid: string) =>
    vi.mocked(readPublicPostByUri).mockResolvedValue({
      uri,
      cid: shownCid,
      at: { did: OWN_DID }
    } as Awaited<ReturnType<typeof readPublicPostByUri>>)

  describe('editOwnBlueskyPost', () => {
    it('claims the edit, queues the job and answers the edited post', async () => {
      const { status, uri } = await blueskyPost()

      const edited = await editOwnBlueskyPost(database, actor, status, {
        text: 'New text #tag',
        language: 'th'
      })

      expect(edited).toMatchObject({
        id: status.id,
        text: expect.stringContaining('New text'),
        language: 'th'
      })
      const edit = await database.getBlueskyPostEdit({ uri })
      expect(edit).toMatchObject({
        state: 'pending',
        baseCid: BASE_CID,
        did: OWN_DID,
        statusId: status.id
      })
      expect(JSON.parse(edit?.snapshot ?? '')).toMatchObject({
        kind: 'own',
        text: 'New text #tag',
        langs: ['th'],
        // A text edit leaves Bluesky's alt text as it is.
        alts: null,
        facets: [expect.objectContaining({ index: expect.any(Object) })]
      })
      expect(queue.publish).toHaveBeenCalledWith(
        expect.objectContaining({
          name: EDIT_BLUESKY_POST_JOB_NAME,
          data: { uri }
        })
      )
      // Not stored: the stored post changes once Bluesky shows the edit.
      expect(
        await database.getStatus({ statusId: status.id, withReplies: false })
      ).toMatchObject({ text: '<p>Original text</p>' })
    })

    it('keeps the record’s text when only the alt text changes', async () => {
      const { status, uri } = await blueskyPost({ images: 2 })

      const edited = (await editOwnBlueskyPost(database, actor, status, {
        mediaIds: status.attachments.map((attachment) => attachment.id),
        mediaAttributes: [
          { id: status.attachments[1]?.id ?? '', description: 'a heron' }
        ]
      })) as StatusNote

      expect(edited.attachments.map((attachment) => attachment.name)).toEqual([
        'alt 0',
        'a heron'
      ])
      expect(
        JSON.parse((await database.getBlueskyPostEdit({ uri }))?.snapshot ?? '')
      ).toEqual({
        kind: 'own',
        text: null,
        facets: null,
        langs: null,
        alts: ['alt 0', 'a heron']
      })
    })

    it('refuses someone else’s Bluesky post', async () => {
      const { status, uri } = await blueskyPost({ did: OTHER_DID })

      await expect(
        editOwnBlueskyPost(database, actor, status, { text: 'Mine now' })
      ).rejects.toBeInstanceOf(BlueskyNotOwnPostError)
      expect(await database.getBlueskyPostEdit({ uri })).toBeNull()
    })

    it('refuses a post of another account linked here', async () => {
      await database.createAccount({
        email: `other@${TEST_DOMAIN}`,
        username: 'other',
        passwordHash: TEST_PASSWORD_HASH,
        domain: TEST_DOMAIN,
        privateKey: 'privateKey-other',
        publicKey: 'publicKey-other'
      })
      await database.saveBlueskyAccount({
        actorId: `https://${TEST_DOMAIN}/users/other`,
        did: OTHER_DID,
        handle: 'other.bsky.social',
        pdsUrl: 'https://pds.example',
        authType: 'hosted',
        domainHandle: false
      })
      const { status, uri } = await blueskyPost({ did: OTHER_DID })

      await expect(
        editOwnBlueskyPost(database, actor, status, { text: 'Mine now' })
      ).rejects.toBeInstanceOf(BlueskyNotOwnPostError)
      expect(await database.getBlueskyPostEdit({ uri })).toBeNull()
    })

    it('refuses the Bluesky copy of a cross-post', async () => {
      const { status, uri } = await blueskyPost()
      const noteId = `${actor.id}/statuses/copied-${counter}`
      await database.createNote({
        id: noteId,
        url: noteId,
        actorId: actor.id,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'Original text'
      })
      await database.claimBlueskyCrosspost({
        statusId: noteId,
        actorId: actor.id,
        did: OWN_DID
      })
      const attemptId = await database.beginBlueskyCrosspostAttempt({
        statusId: noteId
      })
      await database.markBlueskyCrosspostPosted({
        statusId: noteId,
        attemptId: attemptId ?? '',
        uri,
        cid: BASE_CID
      })

      await expect(
        editOwnBlueskyPost(database, actor, status, { text: 'Split' })
      ).rejects.toThrow(BLUESKY_EDIT_REFUSED_MESSAGE)
      expect(await database.getBlueskyPostEdit({ uri })).toBeNull()
    })

    it('refuses a reply Bluesky does not have yet', async () => {
      const { status, uri } = await blueskyPost()
      // A reply written here has no cid until Bluesky has it.
      await testDb.db
        .updateTable('bluesky_records')
        .set({ cid: '' })
        .where('uri', '=', uri)
        .execute()

      await expect(
        editOwnBlueskyPost(database, actor, status, { text: 'Too soon' })
      ).rejects.toThrow(BLUESKY_EDIT_REFUSED_MESSAGE)
    })

    it('answers a lost claim as the post’s second edit', async () => {
      const { status, uri } = await blueskyPost()
      await database.claimBlueskyPostEdit({
        uri,
        statusId: status.id,
        actorId: actor.id,
        did: OWN_DID,
        baseCid: BASE_CID
      })
      // Read before the other edit's claim landed.
      vi.spyOn(database, 'getBlueskyPostEdit').mockResolvedValueOnce(null)

      await expect(
        editOwnBlueskyPost(database, actor, status, { text: 'Second' })
      ).rejects.toThrow(BLUESKY_EDIT_REASONS.alreadyEdited)
      expect(queue.publish).not.toHaveBeenCalled()
    })

    it('takes an empty media_ids as keeping the images', async () => {
      const { status, uri } = await blueskyPost({ images: 1 })

      await editOwnBlueskyPost(database, actor, status, {
        text: 'Still with its picture',
        mediaIds: []
      })
      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'pending'
      })
    })

    it('normalizes the language and refuses one Bluesky can’t use', async () => {
      const { status, uri } = await blueskyPost()

      await expect(
        editOwnBlueskyPost(database, actor, status, {
          language: 'not a language'
        })
      ).rejects.toThrow(BLUESKY_OWN_EDIT_LANGUAGE_MESSAGE)
      expect(await database.getBlueskyPostEdit({ uri })).toBeNull()

      const edited = await editOwnBlueskyPost(database, actor, status, {
        language: 'en_US'
      })
      expect((edited as StatusNote).language).toBe('en-US')
      expect(
        JSON.parse((await database.getBlueskyPostEdit({ uri }))?.snapshot ?? '')
      ).toMatchObject({ langs: ['en-US'], text: null, alts: null })
    })

    it('refuses when the link can’t rewrite a post', async () => {
      const { status, uri } = await blueskyPost()
      await database.setBlueskySession({
        did: OWN_DID,
        session: 'encrypted',
        canEditPosts: false
      })
      try {
        await expect(
          editOwnBlueskyPost(database, actor, status, { text: 'New' })
        ).rejects.toThrow(BLUESKY_EDIT_REFUSED_MESSAGE)
      } finally {
        await database.setBlueskySession({
          did: OWN_DID,
          session: 'encrypted',
          canEditPosts: true
        })
      }
      expect(await database.getBlueskyPostEdit({ uri })).toBeNull()
    })

    it('refuses when the account’s edit budget is spent', async () => {
      const { status, uri } = await blueskyPost()
      const spy = vi.spyOn(database, 'consumeRateLimit').mockResolvedValue({
        allowed: false,
        retryAfterSeconds: 60,
        limit: 30,
        remaining: 0,
        resetAt: 0,
        durationSeconds: 900
      })

      await expect(
        editOwnBlueskyPost(database, actor, status, { text: 'New' })
      ).rejects.toBeInstanceOf(BlueskyReplyRateLimitError)
      expect(spy).toHaveBeenCalledTimes(1)
      expect(await database.getBlueskyPostEdit({ uri })).toBeNull()
      expect(queue.publish).not.toHaveBeenCalled()
    })

    it('keeps the claimed edit and answers the post when queueing fails', async () => {
      const { status, uri } = await blueskyPost()
      queue.publish.mockRejectedValueOnce(new Error('queue down'))

      const edited = await editOwnBlueskyPost(database, actor, status, {
        text: 'Queued later'
      })

      expect(queue.publish).toHaveBeenCalledTimes(1)
      expect(edited).toMatchObject({
        id: status.id,
        text: expect.stringContaining('Queued later')
      })
      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'pending'
      })
    })

    it('does not take another holder’s skip reason as its own', async () => {
      const { status, uri } = await blueskyPost()
      await database.claimBlueskyPostEdit({
        uri,
        statusId: status.id,
        actorId: `https://${TEST_DOMAIN}/users/other`,
        did: OWN_DID,
        baseCid: BASE_CID
      })
      await testDb.db
        .updateTable('bluesky_post_edits')
        .set({ state: 'skipped', error: 'secret' })
        .where('uri', '=', uri)
        .execute()

      await expect(
        editOwnBlueskyPost(database, actor, status, { text: 'New' })
      ).rejects.toThrow(BLUESKY_EDIT_REASONS.alreadyEdited)
    })

    it('refuses when sending edits is off', async () => {
      vi.stubEnv('ACTIVITIES_BLUESKY_SEND_EDITS', 'false')
      const { status } = await blueskyPost()

      await expect(
        editOwnBlueskyPost(database, actor, status, { text: 'New' })
      ).rejects.toThrow(BLUESKY_EDIT_REFUSED_MESSAGE)
    })

    it('refuses after the five minutes', async () => {
      const { status } = await blueskyPost({
        createdAt: Date.now() - BLUESKY_EDIT_WINDOW_MS - 1000
      })

      await expect(
        editOwnBlueskyPost(database, actor, status, { text: 'New' })
      ).rejects.toThrow(BLUESKY_EDIT_REASONS.windowOver)
    })

    it('takes one edit only', async () => {
      const { status } = await blueskyPost()
      await editOwnBlueskyPost(database, actor, status, { text: 'First' })

      await expect(
        editOwnBlueskyPost(database, actor, status, { text: 'Second' })
      ).rejects.toThrow(BLUESKY_EDIT_REASONS.alreadyEdited)
    })

    it('refuses a post already edited on Bluesky', async () => {
      const { status, uri } = await blueskyPost()
      const at = uri.split('/')
      // Read again after an edit made in the Bluesky app: its history here.
      await database.upsertBlueskyPost({
        uri,
        cid: NEW_CID,
        did: OWN_DID,
        rkey: at[at.length - 1] ?? '',
        actorId: status.actorId,
        text: '<p>Edited in the app</p>',
        createdAt: status.createdAt,
        attachments: [],
        editedAt: Date.now()
      })
      const stored = (await database.getStatus({
        statusId: status.id,
        withReplies: false
      })) as StatusNote
      expect(stored.edits.length).toBeGreaterThan(0)

      await expect(
        editOwnBlueskyPost(database, actor, stored, { text: 'Again' })
      ).rejects.toThrow(BLUESKY_EDIT_REASONS.alreadyEdited)
      expect(await database.getBlueskyPostEdit({ uri })).toBeNull()
    })

    it('refuses a change to the images, warning or labels', async () => {
      const { status } = await blueskyPost({ images: 2 })
      const ids = status.attachments.map((attachment) => attachment.id)

      await expect(
        editOwnBlueskyPost(database, actor, status, {
          mediaIds: [...ids].reverse()
        })
      ).rejects.toThrow(BLUESKY_EDIT_REASONS.media)
      await expect(
        editOwnBlueskyPost(database, actor, status, { mediaIds: ids.slice(1) })
      ).rejects.toThrow(BLUESKY_EDIT_REASONS.media)
      await expect(
        editOwnBlueskyPost(database, actor, status, {
          spoilerText: 'spoilers'
        })
      ).rejects.toThrow(BLUESKY_EDIT_REASONS.contentWarning)
      await expect(
        editOwnBlueskyPost(database, actor, status, { sensitive: true })
      ).rejects.toThrow(BLUESKY_EDIT_REASONS.contentWarning)
    })

    it('refuses empty or too long text', async () => {
      const { status } = await blueskyPost()

      await expect(
        editOwnBlueskyPost(database, actor, status, { text: '   ' })
      ).rejects.toBeInstanceOf(BlueskyActionError)
      await expect(
        editOwnBlueskyPost(database, actor, status, { text: 'x'.repeat(301) })
      ).rejects.toBeInstanceOf(BlueskyActionError)
    })
  })

  describe('sendBlueskyPostEdit for an own post', () => {
    const claimOwn = async (status: StatusNote, text = 'New text') => {
      await editOwnBlueskyPost(database, actor, status, { text })
      queue.publish.mockClear()
    }

    it('writes the claimed text, keeping the rest of the record', async () => {
      const { status, uri } = await blueskyPost()
      await claimOwn(status, 'New text')
      const reply = {
        root: { uri: 'at://x/app.bsky.feed.post/1', cid: BASE_CID },
        parent: { uri: 'at://x/app.bsky.feed.post/1', cid: BASE_CID }
      }
      answerGetRecord({
        $type: 'app.bsky.feed.post',
        text: 'Original text',
        langs: ['en'],
        reply,
        createdAt: CREATED_AT
      })
      post.mockResolvedValue({ uri, cid: NEW_CID })
      showOnAppView(uri, NEW_CID)

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      expect(putCalls()).toEqual([
        [
          'com.atproto.repo.putRecord',
          expect.objectContaining({
            repo: OWN_DID,
            swapRecord: BASE_CID,
            record: {
              $type: 'app.bsky.feed.post',
              text: 'New text',
              langs: ['en'],
              reply,
              createdAt: CREATED_AT
            }
          })
        ]
      ])
      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'shown',
        newCid: NEW_CID
      })
      expect(storeBlueskyPostView).toHaveBeenCalledWith(
        database,
        expect.objectContaining({ cid: NEW_CID }),
        { refresh: true }
      )
    })

    it('adopts its own record when the answer to the write was lost', async () => {
      const { status, uri } = await blueskyPost()
      await claimOwn(status)
      answerGetRecord({
        $type: 'app.bsky.feed.post',
        text: 'Original text',
        createdAt: CREATED_AT
      })
      post.mockRejectedValue(
        new BlueskyRequestError(
          'com.atproto.repo.putRecord',
          504,
          'UpstreamTimeout',
          'Gateway timeout'
        )
      )
      await expect(
        sendBlueskyPostEdit(database, uri, { sleep: noSleep })
      ).rejects.toBeInstanceOf(BlueskyRequestError)
      const written = putCalls()[0]?.[1].record
      post.mockClear()
      answerGetRecord(written, NEW_CID)
      showOnAppView(uri, NEW_CID)

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      expect(putCalls()).toHaveLength(0)
      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'shown',
        newCid: NEW_CID
      })
    })

    it('does not write the Bluesky copy of a cross-post', async () => {
      const { status, uri } = await blueskyPost()
      await claimOwn(status, 'Split')
      const noteId = `${actor.id}/statuses/copied-${counter}`
      await database.createNote({
        id: noteId,
        url: noteId,
        actorId: actor.id,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'Original text'
      })
      await database.claimBlueskyCrosspost({
        statusId: noteId,
        actorId: actor.id,
        did: OWN_DID
      })
      const attemptId = await database.beginBlueskyCrosspostAttempt({
        statusId: noteId
      })
      await database.markBlueskyCrosspostPosted({
        statusId: noteId,
        attemptId: attemptId ?? '',
        uri,
        cid: BASE_CID
      })
      answerGetRecord({
        $type: 'app.bsky.feed.post',
        text: 'Original text',
        createdAt: CREATED_AT
      })
      post.mockResolvedValue({ uri, cid: NEW_CID })
      showOnAppView(uri, NEW_CID)

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      expect(putCalls()).toHaveLength(0)
      // Given up rather than written: never sent or shown.
      expect(
        ['sent', 'shown'].includes(
          (await database.getBlueskyPostEdit({ uri }))?.state ?? ''
        )
      ).toBe(false)
    })

    it('gives up, writing nothing, alt text the record’s media cannot take', async () => {
      const { status, uri } = await blueskyPost({ images: 1 })
      const attachmentId = status.attachments[0]?.id as string
      await editOwnBlueskyPost(database, actor, status, {
        mediaAttributes: [{ id: attachmentId, description: 'New alt' }]
      })
      queue.publish.mockClear()
      answerGetRecord({
        $type: 'app.bsky.feed.post',
        text: 'Original text',
        createdAt: CREATED_AT
      })

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      expect(putCalls()).toHaveLength(0)
      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'not_shown',
        error: BLUESKY_OWN_EDIT_ALT_MESSAGE
      })
    })

    it('gives up, writing nothing, an edit that changes the post’s links, mentions or tags', async () => {
      const { status, uri } = await blueskyPost()
      await claimOwn(status, 'New text without the link')
      answerGetRecord({
        $type: 'app.bsky.feed.post',
        text: 'Original text https://example.com',
        facets: [
          {
            index: { byteStart: 14, byteEnd: 33 },
            features: [
              {
                $type: 'app.bsky.richtext.facet#link',
                uri: 'https://example.com'
              }
            ]
          }
        ],
        createdAt: CREATED_AT
      })

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      expect(putCalls()).toHaveLength(0)
      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'not_shown',
        error: BLUESKY_EDIT_FACETS_MESSAGE
      })
    })

    it('keeps the $type Bluesky’s app writes on each facet, so the edit is written', async () => {
      const { status, uri } = await blueskyPost()
      await claimOwn(status, 'Fixed the text https://example.com')
      answerGetRecord({
        $type: 'app.bsky.feed.post',
        text: 'Fxied text https://example.com',
        facets: [
          {
            $type: 'app.bsky.richtext.facet',
            index: { byteStart: 11, byteEnd: 30 },
            features: [
              {
                $type: 'app.bsky.richtext.facet#link',
                uri: 'https://example.com'
              }
            ]
          }
        ],
        createdAt: CREATED_AT
      })

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      expect(putCalls()).toHaveLength(1)
      expect(putCalls()[0][1].record.facets).toEqual([
        {
          $type: 'app.bsky.richtext.facet',
          index: { byteStart: 15, byteEnd: 34 },
          features: [
            {
              $type: 'app.bsky.richtext.facet#link',
              uri: 'https://example.com'
            }
          ]
        }
      ])
    })

    it('does not send once the post’s five minutes are over', async () => {
      const { status, uri } = await blueskyPost()
      await claimOwn(status)
      vi.spyOn(Date, 'now').mockReturnValue(status.createdAt + 6 * 60 * 1000)

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      expect(get).not.toHaveBeenCalled()
      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'not_shown',
        error: BLUESKY_EDIT_LATE_MESSAGE
      })
    })

    it('tells the author, quoting the edit, when Bluesky keeps the earlier version', async () => {
      const { status, uri } = await blueskyPost()
      await claimOwn(status, 'The version Bluesky kept out')
      answerGetRecord({
        $type: 'app.bsky.feed.post',
        text: 'Original text',
        createdAt: CREATED_AT
      })
      post.mockResolvedValue({ uri, cid: NEW_CID })
      showOnAppView(uri, BASE_CID)

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'not_shown',
        error: BLUESKY_EDIT_NOT_SHOWN_MESSAGE
      })
      const notifications = (
        await database.getNotifications({ actorId: actor.id, limit: 50 })
      ).filter(
        (notification) =>
          notification.type === 'bluesky_edit_not_shown' &&
          notification.statusId === status.id
      )
      expect(notifications).toHaveLength(1)
      // The email quotes the edit, which was never stored here.
      expect(
        JSON.stringify(vi.mocked(sendNotificationAlerts).mock.calls[0]?.[0])
      ).toContain('The version Bluesky kept out')
    })

    it('drops the edit when the post is gone', async () => {
      const { status, uri } = await blueskyPost()
      await claimOwn(status)
      await database.deleteBlueskyNativeCopy({ uri })

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      expect(post).not.toHaveBeenCalled()
      expect(await database.getBlueskyPostEdit({ uri })).toBeNull()
    })
  })

  describe('buildOwnEditedRecord', () => {
    const images = {
      $type: 'app.bsky.embed.images',
      images: [
        { alt: 'old 0', image: { ref: 'a' } },
        { alt: 'old 1', image: { ref: 'b' } }
      ]
    }

    it('sets each image’s alt text, in order', () => {
      expect(
        buildOwnEditedRecord(
          { text: 'Same', embed: images, langs: ['en'] },
          {
            kind: 'own',
            text: null,
            facets: null,
            langs: null,
            alts: ['a', 'b']
          }
        )
      ).toEqual({
        text: 'Same',
        langs: ['en'],
        embed: {
          $type: 'app.bsky.embed.images',
          images: [
            { alt: 'a', image: { ref: 'a' } },
            { alt: 'b', image: { ref: 'b' } }
          ]
        }
      })
    })

    it('sets the alt text of a quote’s images', () => {
      const quote = {
        $type: 'app.bsky.embed.recordWithMedia',
        record: { record: { uri: 'at://x/app.bsky.feed.post/1', cid: 'c' } },
        media: images
      }
      expect(
        buildOwnEditedRecord(
          { text: 'Same', embed: quote },
          {
            kind: 'own',
            text: null,
            facets: null,
            langs: null,
            alts: ['a', 'b']
          }
        )
      ).toEqual({
        text: 'Same',
        embed: {
          ...quote,
          media: {
            $type: 'app.bsky.embed.images',
            images: [
              { alt: 'a', image: { ref: 'a' } },
              { alt: 'b', image: { ref: 'b' } }
            ]
          }
        }
      })
    })

    it('keeps the record’s alt text when none changed', () => {
      expect(
        buildOwnEditedRecord(
          { text: 'Old', embed: images },
          {
            kind: 'own',
            text: 'New',
            facets: [],
            langs: null,
            alts: null
          }
        )
      ).toEqual({ text: 'New', embed: images })
    })

    it('refuses alt text that no longer pairs up with the media, rather than dropping it', () => {
      const edit = {
        kind: 'own' as const,
        text: null,
        facets: null,
        langs: [],
        alts: ['a']
      }
      expect(() =>
        buildOwnEditedRecord({ text: 'Same', embed: images }, edit)
      ).toThrow(BLUESKY_OWN_EDIT_ALT_MESSAGE)
      expect(() =>
        buildOwnEditedRecord(
          {
            text: 'Same',
            embed: {
              $type: 'app.bsky.embed.external',
              external: { uri: 'https://example.com' }
            }
          },
          edit
        )
      ).toThrow(BLUESKY_OWN_EDIT_ALT_MESSAGE)
      expect(() => buildOwnEditedRecord({ text: 'Same' }, edit)).toThrow(
        BLUESKY_OWN_EDIT_ALT_MESSAGE
      )
    })

    it('sets each gallery item’s alt text, in order', () => {
      const gallery = {
        $type: 'app.bsky.embed.gallery',
        items: [
          { $type: 'app.bsky.embed.gallery#image', alt: 'old', image: 'a' },
          { $type: 'app.bsky.embed.gallery#image', alt: 'old', image: 'b' }
        ]
      }
      expect(
        buildOwnEditedRecord(
          { text: 'Same', embed: gallery },
          {
            kind: 'own',
            text: null,
            facets: null,
            langs: null,
            alts: ['a', 'b']
          }
        )
      ).toEqual({
        text: 'Same',
        embed: {
          $type: 'app.bsky.embed.gallery',
          items: [
            { $type: 'app.bsky.embed.gallery#image', alt: 'a', image: 'a' },
            { $type: 'app.bsky.embed.gallery#image', alt: 'b', image: 'b' }
          ]
        }
      })
    })

    it('sets a video’s alt text', () => {
      const video = { $type: 'app.bsky.embed.video', video: { ref: 'v' } }
      expect(
        buildOwnEditedRecord(
          { text: 'Same', embed: video },
          {
            kind: 'own',
            text: null,
            facets: null,
            langs: null,
            alts: ['A clip']
          }
        )
      ).toEqual({ text: 'Same', embed: { ...video, alt: 'A clip' } })
    })

    it('keeps the record’s languages when the edit names one of them, and replaces them otherwise', () => {
      const edit = (langs: string[]) => ({
        kind: 'own' as const,
        text: null,
        facets: null,
        langs,
        alts: null
      })
      expect(
        buildOwnEditedRecord(
          { text: 'Same', langs: ['th', 'en'] },
          edit(['en'])
        )
      ).toEqual({ text: 'Same', langs: ['th', 'en'] })
      expect(
        buildOwnEditedRecord({ text: 'Same', langs: ['ja'] }, edit(['en']))
      ).toEqual({ text: 'Same', langs: ['en'] })
      expect(
        buildOwnEditedRecord({ text: 'Same', langs: ['en-US'] }, edit(['en']))
      ).toEqual({ text: 'Same', langs: ['en-US'] })
      expect(
        buildOwnEditedRecord({ text: 'Same', langs: ['EN'] }, edit(['en']))
      ).toEqual({ text: 'Same', langs: ['EN'] })
      expect(
        buildOwnEditedRecord({ text: 'Same', langs: ['en'] }, edit(['en-GB']))
      ).toEqual({ text: 'Same', langs: ['en-GB'] })
      expect(
        buildOwnEditedRecord({ text: 'Same', langs: ['ja'] }, edit([]))
      ).toEqual({ text: 'Same' })
    })
  })
})
