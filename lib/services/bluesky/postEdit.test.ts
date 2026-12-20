import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { EDIT_BLUESKY_POST_JOB_NAME } from '@/lib/jobs/names'
import {
  type BlueskyAgent,
  BlueskyRequestError,
  getBlueskyAgent
} from '@/lib/services/bluesky/agent'
import { blueskyEditNotShownGroupKey } from '@/lib/services/bluesky/editNotShownGroupKey'
import { isBlueskyAllowed } from '@/lib/services/bluesky/policy'
import {
  BLUESKY_EDIT_CHANGED_ELSEWHERE_MESSAGE,
  BLUESKY_EDIT_CONFIRM_TRIES,
  BLUESKY_EDIT_COPY_GONE_MESSAGE,
  BLUESKY_EDIT_GIVE_UP_MS,
  BLUESKY_EDIT_LATE_MESSAGE,
  BLUESKY_EDIT_NOT_SHOWN_MESSAGE,
  BLUESKY_EDIT_TIMED_OUT_MESSAGE,
  enqueueBlueskyPostEdit,
  sendBlueskyPostEdit,
  sweepBlueskyPostEdits
} from '@/lib/services/bluesky/postEdit'
import { BLUESKY_EDIT_FACETS_MESSAGE } from '@/lib/services/bluesky/postEditRule'
import { storeBlueskyPostView } from '@/lib/services/bluesky/records'
import {
  BLUESKY_REPLY_ACCOUNT_CHANGED_MESSAGE,
  BLUESKY_REPLY_UNEXPECTED_MESSAGE,
  readPublicPostByUri
} from '@/lib/services/bluesky/replyWrite'
import { sendNotificationAlerts } from '@/lib/services/notifications/sendNotificationAlerts'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import type { Actor } from '@/lib/types/domain/actor'
import type { StatusNote } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import {
  BLUESKY_EDIT_REASONS,
  BLUESKY_EDIT_WINDOW_MS
} from '@/lib/utils/blueskyEditEligibility'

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

describe('Bluesky post edit job', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  let actor: Actor
  const get = vi.fn()
  const post = vi.fn()

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    await database.createAccount({
      email: `editor@${TEST_DOMAIN}`,
      username: 'editor',
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: 'privateKey-editor',
      publicKey: 'publicKey-editor'
    })
    actor = (await database.getActorFromId({
      id: `https://${TEST_DOMAIN}/users/editor`
    })) as Actor
    // Linked with a session whose grant covers rewriting a post.
    await database.saveBlueskyAccount({
      actorId: actor.id,
      did: OWN_DID,
      handle: 'editor.bsky.social',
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
  })

  // A public note whose copy is posted, and the copy's record as Bluesky
  // holds it.
  const crossposted = async ({
    text = 'Edited text',
    summary
  }: { text?: string; summary?: string } = {}) => {
    const id = `${actor.id}/statuses/edit-${++counter}`
    await database.createNote({
      id,
      url: `https://${TEST_DOMAIN}/@editor/${counter}`,
      actorId: actor.id,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      text,
      ...(summary ? { summary } : {})
    })
    const uri = `at://${OWN_DID}/app.bsky.feed.post/3kedit${counter}`
    await database.claimBlueskyCrosspost({
      statusId: id,
      actorId: actor.id,
      did: OWN_DID
    })
    const attemptId = await database.beginBlueskyCrosspostAttempt({
      statusId: id
    })
    await database.markBlueskyCrosspostPosted({
      statusId: id,
      attemptId: attemptId ?? '',
      uri,
      cid: BASE_CID
    })
    const status = (await database.getStatus({
      statusId: id,
      withReplies: false
    })) as StatusNote
    return { status, uri }
  }

  const claim = async (status: StatusNote, uri: string) => {
    await database.claimBlueskyPostEdit({
      uri,
      statusId: status.id,
      actorId: actor.id,
      did: OWN_DID,
      baseCid: BASE_CID
    })
  }

  const oldRecord = (text = 'Original text') => ({
    $type: 'app.bsky.feed.post',
    text,
    createdAt: CREATED_AT
  })

  const answerGetRecord = (value: object, recordCid = BASE_CID) =>
    get.mockImplementation(async (nsid: string) => {
      if (nsid === 'com.atproto.repo.getRecord') {
        return { cid: recordCid, value }
      }
      throw new Error(`unexpected ${nsid}`)
    })

  const putCalls = () =>
    post.mock.calls.filter(([nsid]) => nsid === 'com.atproto.repo.putRecord')

  const publishedIds = () =>
    queue.publish.mock.calls.map((call) => (call[0] as { id: string }).id)

  const showOnAppView = (uri: string, shownCid: string) =>
    vi.mocked(readPublicPostByUri).mockResolvedValue({
      uri,
      cid: shownCid,
      at: { did: OWN_DID }
    } as Awaited<ReturnType<typeof readPublicPostByUri>>)

  const notifications = async (status: StatusNote) =>
    (await database.getNotifications({ actorId: actor.id, limit: 50 })).filter(
      (notification) =>
        notification.type === 'bluesky_edit_not_shown' &&
        notification.statusId === status.id
    )

  // Runs `run` with the link's session granted (or not) rewriting a post.
  const withEditGrant = async (
    canEditPosts: boolean,
    run: () => Promise<void>
  ) => {
    await database.setBlueskySession({
      did: OWN_DID,
      session: 'encrypted',
      canEditPosts
    })
    try {
      await run()
    } finally {
      await database.setBlueskySession({
        did: OWN_DID,
        session: 'encrypted',
        canEditPosts: true
      })
    }
  }

  describe('enqueueBlueskyPostEdit', () => {
    it('claims nothing for a link whose grant can’t rewrite a post', async () => {
      const { status, uri } = await crossposted()

      await withEditGrant(false, () =>
        enqueueBlueskyPostEdit(database, {
          actor,
          before: { ...status, text: 'Original text' },
          after: status
        })
      )

      expect(await database.getBlueskyPostEdit({ uri })).toBeNull()
      expect(queue.publish).not.toHaveBeenCalled()
    })

    it('still records a copy that stopped matching while the link can’t send', async () => {
      const { status, uri } = await crossposted({ summary: 'spoilers' })

      await withEditGrant(false, () =>
        enqueueBlueskyPostEdit(database, {
          actor,
          before: { ...status, summary: null },
          after: status
        })
      )

      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'skipped',
        error: BLUESKY_EDIT_REASONS.contentWarning
      })
      expect(queue.publish).not.toHaveBeenCalled()
    })

    it('claims the edit and queues the job', async () => {
      const { status, uri } = await crossposted()

      await enqueueBlueskyPostEdit(database, {
        actor,
        before: { ...status, text: 'Original text' },
        after: status
      })

      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'pending',
        baseCid: BASE_CID,
        did: OWN_DID
      })
      expect(queue.publish).toHaveBeenCalledWith(
        expect.objectContaining({
          name: EDIT_BLUESKY_POST_JOB_NAME,
          data: { uri }
        })
      )
    })

    it('sends no second edit', async () => {
      const { status, uri } = await crossposted()
      await claim(status, uri)

      await enqueueBlueskyPostEdit(database, {
        actor,
        before: status,
        after: { ...status, text: 'Again' }
      })

      expect(queue.publish).not.toHaveBeenCalled()
    })

    it('sends nothing when sending edits is off', async () => {
      vi.stubEnv('ACTIVITIES_BLUESKY_SEND_EDITS', 'false')
      try {
        const { status, uri } = await crossposted()

        await enqueueBlueskyPostEdit(database, {
          actor,
          before: status,
          after: { ...status, text: 'Again' }
        })

        expect(await database.getBlueskyPostEdit({ uri })).toBeNull()
      } finally {
        vi.unstubAllEnvs()
      }
    })

    it('sends nothing once the five minutes are over', async () => {
      const { status, uri } = await crossposted()
      const now = Date.now()
      vi.spyOn(Date, 'now').mockReturnValue(now + BLUESKY_EDIT_WINDOW_MS + 1)

      await enqueueBlueskyPostEdit(database, {
        actor,
        before: status,
        after: { ...status, text: 'Again' }
      })

      expect(await database.getBlueskyPostEdit({ uri })).toBeNull()
    })

    it('claims nothing when the copy belongs to another actor', async () => {
      const { status, uri } = await crossposted()
      // A copy of the post made by another account: not this actor's to edit.
      await testDb.db
        .updateTable('bluesky_crossposts')
        .set({ actorId: `https://${TEST_DOMAIN}/users/someone-else` })
        .where('statusId', '=', status.id)
        .execute()

      await enqueueBlueskyPostEdit(database, {
        actor,
        before: status,
        after: { ...status, text: 'Again' }
      })

      expect(await database.getBlueskyPostEdit({ uri })).toBeNull()
      expect(queue.publish).not.toHaveBeenCalled()
    })

    it('closes the copy to edits when a content warning is added, and keeps it closed', async () => {
      const { status, uri } = await crossposted()
      await database.updateNote({
        statusId: status.id,
        text: status.text,
        summary: 'Spoilers',
        sensitive: false
      })
      const warned = (await database.getStatus({
        statusId: status.id,
        withReplies: false
      })) as StatusNote

      await enqueueBlueskyPostEdit(database, {
        actor,
        before: status,
        after: warned
      })

      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'skipped',
        error: BLUESKY_EDIT_REASONS.contentWarning
      })
      expect(queue.publish).not.toHaveBeenCalled()

      // A later text-only edit changes nothing the copy could take.
      await database.updateNote({
        statusId: status.id,
        text: 'Later text',
        summary: 'Spoilers',
        sensitive: false
      })
      const later = (await database.getStatus({
        statusId: status.id,
        withReplies: false
      })) as StatusNote
      await enqueueBlueskyPostEdit(database, {
        actor,
        before: warned,
        after: later
      })

      expect(queue.publish).not.toHaveBeenCalled()
      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'skipped'
      })
    })

    it('claims a freed edit again under a new job id', async () => {
      const { status, uri } = await crossposted({
        text: 'Hidden body, edited',
        summary: 'Spoilers'
      })
      // The claim's time is in the job id, so pin it for both claims.
      const claimedAt = Date.now()
      const now = vi.spyOn(Date, 'now').mockReturnValue(claimedAt)
      await enqueueBlueskyPostEdit(database, {
        actor,
        before: { ...status, text: 'Original text' },
        after: status
      })
      // The copy of a post behind a content warning says only the warning, so
      // this edit changes nothing there and the run frees its claim.
      answerGetRecord({
        $type: 'app.bsky.feed.post',
        text: `Spoilers\n\n${status.url}`,
        facets: [
          {
            features: [
              { $type: 'app.bsky.richtext.facet#link', uri: status.url }
            ],
            index: { byteStart: 10, byteEnd: 10 + status.url.length }
          }
        ],
        createdAt: CREATED_AT
      })
      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })
      expect(await database.getBlueskyPostEdit({ uri })).toBeNull()

      now.mockReturnValue(claimedAt + 1_000)
      await enqueueBlueskyPostEdit(database, {
        actor,
        before: status,
        after: { ...status, text: 'Hidden body, edited again' }
      })

      // A queue keeps finished ids, so the second claim cannot reuse the first.
      expect(publishedIds()).toHaveLength(2)
      expect(publishedIds()[1]).not.toBe(publishedIds()[0])
      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'pending'
      })
    })
  })

  describe('sendBlueskyPostEdit', () => {
    it('rewrites the record, waits for Bluesky to show it and refreshes the copy', async () => {
      const { status, uri } = await crossposted({ text: 'Edited **text**' })
      await claim(status, uri)
      answerGetRecord(oldRecord())
      post.mockResolvedValue({ uri, cid: NEW_CID })
      vi.mocked(readPublicPostByUri)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          uri,
          cid: NEW_CID,
          at: { did: OWN_DID }
        } as Awaited<ReturnType<typeof readPublicPostByUri>>)

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      expect(putCalls()).toEqual([
        [
          'com.atproto.repo.putRecord',
          expect.objectContaining({
            repo: OWN_DID,
            swapRecord: BASE_CID,
            record: expect.objectContaining({
              text: expect.stringContaining('Edited text'),
              createdAt: CREATED_AT
            })
          })
        ]
      ])
      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'shown',
        newCid: NEW_CID
      })
      expect(
        (await database.getBlueskyCrosspost({ statusId: status.id }))?.cid
      ).toBe(NEW_CID)
      expect(storeBlueskyPostView).toHaveBeenCalledWith(
        database,
        expect.objectContaining({ cid: NEW_CID }),
        { refresh: true }
      )
      expect(await notifications(status)).toHaveLength(0)
    })

    it('gives up, telling the author, when a later edit here changed the images or warning', async () => {
      const { status, uri } = await crossposted()
      await database.claimBlueskyPostEdit({
        uri,
        statusId: status.id,
        actorId: actor.id,
        did: OWN_DID,
        baseCid: BASE_CID,
        // The claimed edit left the post without a content warning.
        snapshot: JSON.stringify({
          isPoll: false,
          summary: null,
          sensitive: false,
          attachments: []
        })
      })
      // A later edit, which stayed here, added one.
      await database.updateNote({
        statusId: status.id,
        text: 'Edited text',
        summary: 'spoilers'
      })
      answerGetRecord(oldRecord())

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      expect(get).not.toHaveBeenCalled()
      expect(putCalls()).toHaveLength(0)
      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'not_shown',
        error: BLUESKY_EDIT_REASONS.contentWarning
      })
      expect(await notifications(status)).toHaveLength(1)
    })

    it('adopts a lost answer even after a later edit here changed the warning', async () => {
      const { status, uri } = await crossposted()
      await database.claimBlueskyPostEdit({
        uri,
        statusId: status.id,
        actorId: actor.id,
        did: OWN_DID,
        baseCid: BASE_CID,
        snapshot: JSON.stringify({
          isPoll: false,
          summary: null,
          sensitive: false,
          attachments: []
        })
      })
      answerGetRecord(oldRecord())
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
      // A later edit, which stayed here, added a warning.
      await database.updateNote({
        statusId: status.id,
        text: 'Edited text',
        summary: 'spoilers'
      })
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

    it('writes nothing once the link can’t rewrite a post', async () => {
      const { status, uri } = await crossposted()
      await claim(status, uri)
      answerGetRecord(oldRecord())

      await withEditGrant(false, () =>
        sendBlueskyPostEdit(database, uri, { sleep: noSleep })
      )

      expect(putCalls()).toHaveLength(0)
      expect(await database.getBlueskyPostEdit({ uri })).toBeNull()
      expect(await notifications(status)).toHaveLength(0)
    })

    it('sends through an account hosted here, which keeps no session', async () => {
      const { status, uri } = await crossposted()
      await claim(status, uri)
      await database.deleteBlueskySession({ did: OWN_DID })
      await database.saveBlueskyAccount({
        actorId: actor.id,
        did: OWN_DID,
        handle: 'editor.bsky.social',
        pdsUrl: 'https://pds.example',
        authType: 'hosted',
        domainHandle: false
      })
      answerGetRecord(oldRecord())
      post.mockResolvedValue({ uri, cid: NEW_CID })
      showOnAppView(uri, NEW_CID)
      try {
        await sendBlueskyPostEdit(database, uri, { sleep: noSleep })
      } finally {
        await database.saveBlueskyAccount({
          actorId: actor.id,
          did: OWN_DID,
          handle: 'editor.bsky.social',
          pdsUrl: 'https://pds.example',
          authType: 'oauth',
          domainHandle: false
        })
        await database.setBlueskySession({
          did: OWN_DID,
          session: 'encrypted',
          canEditPosts: true
        })
      }

      expect(putCalls()).toHaveLength(1)
      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'shown'
      })
    })

    it('writes nothing for an actor that may no longer act', async () => {
      const { status, uri } = await crossposted()
      await claim(status, uri)
      answerGetRecord(oldRecord())
      vi.spyOn(database, 'getActorFromId').mockResolvedValueOnce({
        ...actor,
        deletionStatus: 'scheduled'
      } as Actor)

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      expect(get).not.toHaveBeenCalled()
      expect(putCalls()).toHaveLength(0)
      expect(await database.getBlueskyPostEdit({ uri })).toBeNull()
    })

    it('refuses a getRecord answer whose cid is not a CID', async () => {
      const { status, uri } = await crossposted()
      await claim(status, uri)
      answerGetRecord(oldRecord(), 'x'.repeat(300))

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      expect(putCalls()).toHaveLength(0)
      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'not_shown',
        error: BLUESKY_REPLY_UNEXPECTED_MESSAGE
      })
    })

    it('tells the author when Bluesky keeps the earlier version', async () => {
      const { status, uri } = await crossposted()
      await claim(status, uri)
      answerGetRecord(oldRecord())
      post.mockResolvedValue({ uri, cid: NEW_CID })
      showOnAppView(uri, BASE_CID)

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      expect(readPublicPostByUri).toHaveBeenCalledTimes(15)
      expect(BLUESKY_EDIT_CONFIRM_TRIES).toBe(15)
      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'not_shown',
        error: BLUESKY_EDIT_NOT_SHOWN_MESSAGE
      })
      expect(await notifications(status)).toEqual([
        expect.objectContaining({
          groupKey: blueskyEditNotShownGroupKey(uri)
        })
      ])
      expect(sendNotificationAlerts).toHaveBeenCalledWith(
        expect.objectContaining({
          events: [expect.objectContaining({ type: 'bluesky_edit_not_shown' })]
        })
      )
    })

    it('emails the reason, the post and its Bluesky link', async () => {
      const { status, uri } = await crossposted({ text: 'Edited **text**' })
      await claim(status, uri)
      answerGetRecord(oldRecord())
      post.mockResolvedValue({ uri, cid: NEW_CID })
      showOnAppView(uri, BASE_CID)

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      const email = vi.mocked(sendNotificationAlerts).mock.calls[0]?.[0]
        .events[0]?.emailContent
      expect(email?.recipientEmail).toBe(`editor@${TEST_DOMAIN}`)
      expect(email?.text).toContain(BLUESKY_EDIT_NOT_SHOWN_MESSAGE)
      expect(email?.text).toContain('Edited text')
      expect(email?.text).toContain(
        `https://bsky.app/profile/${OWN_DID}/post/${uri.split('/').pop()}`
      )
    })

    it('drops a queued edit when sending edits is turned off', async () => {
      const { status, uri } = await crossposted()
      await claim(status, uri)
      vi.stubEnv('ACTIVITIES_BLUESKY_SEND_EDITS', 'false')
      try {
        await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

        expect(await database.getBlueskyPostEdit({ uri })).toBeNull()
        expect(get).not.toHaveBeenCalled()
        expect(post).not.toHaveBeenCalled()
      } finally {
        vi.unstubAllEnvs()
      }
    })

    it('gives up quietly when the copy was deleted on Bluesky', async () => {
      const { status, uri } = await crossposted()
      await claim(status, uri)
      get.mockRejectedValue(
        new BlueskyRequestError(
          'com.atproto.repo.getRecord',
          400,
          'RecordNotFound'
        )
      )

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'not_shown',
        error: BLUESKY_EDIT_COPY_GONE_MESSAGE
      })
      expect(await notifications(status)).toHaveLength(0)
      expect(sendNotificationAlerts).not.toHaveBeenCalled()
    })

    it('adopts a lost answer even after a later edit here', async () => {
      const { status, uri } = await crossposted({ text: 'Edited **text**' })
      await claim(status, uri)
      answerGetRecord(oldRecord())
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
      // The hash of the record the write left there, for a later run to match.
      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'pending',
        recordHash: expect.any(String)
      })

      // Edited here again: the record the copy holds is the first run's, not
      // this run's, and it is still this edit's own write.
      await database.updateNote({
        statusId: status.id,
        text: 'Edited later **text**',
        summary: null,
        sensitive: false
      })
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

    it('gives up when the copy was changed somewhere else', async () => {
      const { status, uri } = await crossposted()
      await claim(status, uri)
      answerGetRecord(oldRecord('Changed in the Bluesky app'), cid('x'))

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      expect(putCalls()).toHaveLength(0)
      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'not_shown',
        error: BLUESKY_EDIT_CHANGED_ELSEWHERE_MESSAGE
      })
    })

    it('gives up when the swap is refused', async () => {
      const { status, uri } = await crossposted()
      await claim(status, uri)
      answerGetRecord(oldRecord())
      post.mockRejectedValue(
        new BlueskyRequestError(
          'com.atproto.repo.putRecord',
          400,
          'InvalidSwap',
          'Record was at bafy…'
        )
      )

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'not_shown',
        error: BLUESKY_EDIT_CHANGED_ELSEWHERE_MESSAGE
      })
    })

    it('adopts its own record when the answer to the write was lost', async () => {
      const { status, uri } = await crossposted()
      await claim(status, uri)
      answerGetRecord(oldRecord())
      // The write lands, but its answer is lost: the queue retries the job.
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

    it('does not send an edit whose job runs after the five minutes', async () => {
      const { status, uri } = await crossposted()
      await claim(status, uri)
      const now = Date.now()
      vi.spyOn(Date, 'now').mockReturnValue(now + 6 * 60 * 1000)

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      expect(get).not.toHaveBeenCalled()
      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'not_shown',
        error: BLUESKY_EDIT_LATE_MESSAGE
      })
    })

    it('adopts a lost answer even when the retry runs after the five minutes', async () => {
      const { status, uri } = await crossposted()
      await claim(status, uri)
      answerGetRecord(oldRecord())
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
      const now = Date.now()
      vi.spyOn(Date, 'now').mockReturnValue(now + 6 * 60 * 1000)

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      expect(putCalls()).toHaveLength(0)
      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'shown',
        newCid: NEW_CID
      })
    })

    it('gives up late, writing nothing, when an earlier write did not land', async () => {
      const { status, uri } = await crossposted()
      await claim(status, uri)
      answerGetRecord(oldRecord())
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
      post.mockClear()
      const now = Date.now()
      vi.spyOn(Date, 'now').mockReturnValue(now + 6 * 60 * 1000)

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      expect(putCalls()).toHaveLength(0)
      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'not_shown',
        error: BLUESKY_EDIT_LATE_MESSAGE
      })
    })

    it('frees the edit when nothing on the copy changed', async () => {
      // The copy of a post behind a content warning says only the warning.
      const { status, uri } = await crossposted({
        text: 'Hidden body, edited',
        summary: 'Spoilers'
      })
      await claim(status, uri)
      answerGetRecord({
        $type: 'app.bsky.feed.post',
        text: `Spoilers\n\n${status.url}`,
        facets: [
          {
            features: [
              { $type: 'app.bsky.richtext.facet#link', uri: status.url }
            ],
            index: { byteStart: 10, byteEnd: 10 + status.url.length }
          }
        ],
        createdAt: CREATED_AT
      })

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      expect(putCalls()).toHaveLength(0)
      expect(await database.getBlueskyPostEdit({ uri })).toBeNull()
    })

    it('gives up, writing nothing, an edit here that adds a link to the copy', async () => {
      const { status, uri } = await crossposted({
        text: 'Edited, see https://example.com'
      })
      await claim(status, uri)
      answerGetRecord(oldRecord())

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      expect(putCalls()).toHaveLength(0)
      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'not_shown',
        error: BLUESKY_EDIT_FACETS_MESSAGE
      })
      expect(await notifications(status)).toHaveLength(1)
    })

    it('gives up when another Bluesky account is linked now', async () => {
      const { status, uri } = await crossposted()
      await claim(status, uri)
      vi.mocked(getBlueskyAgent).mockResolvedValue({
        did: OTHER_DID,
        get,
        post
      } as unknown as BlueskyAgent)

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'not_shown',
        error: BLUESKY_REPLY_ACCOUNT_CHANGED_MESSAGE
      })
    })

    it('leaves a transient failure to the queue', async () => {
      const { status, uri } = await crossposted()
      await claim(status, uri)
      answerGetRecord(oldRecord())
      post.mockRejectedValue(
        new BlueskyRequestError(
          'com.atproto.repo.putRecord',
          502,
          'UpstreamFailure',
          'Bad gateway'
        )
      )

      await expect(
        sendBlueskyPostEdit(database, uri, { sleep: noSleep })
      ).rejects.toBeInstanceOf(BlueskyRequestError)

      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'pending'
      })
      expect(await notifications(status)).toHaveLength(0)
    })

    it('sets alt text and adds the graphic-media label on a sensitive post', async () => {
      const { status, uri } = await crossposted()
      await database.updateNote({
        statusId: status.id,
        text: status.text,
        summary: null,
        sensitive: true
      })
      for (const index of [1, 2]) {
        await database.createAttachment({
          actorId: actor.id,
          statusId: status.id,
          mediaType: 'image/png',
          url: `https://${TEST_DOMAIN}/files/photo-${index}.png`,
          width: 4,
          height: 2,
          name: `new alt ${index}`,
          createdAt: Date.now() + index
        })
      }
      await claim(status, uri)
      const image = (index: number) => ({
        image: { $type: 'blob', ref: { $link: cid(String(index)) } },
        alt: `old alt ${index}`,
        aspectRatio: { width: 4, height: 2 }
      })
      answerGetRecord({
        ...oldRecord(),
        embed: { $type: 'app.bsky.embed.images', images: [image(1), image(2)] }
      })
      post.mockResolvedValue({ uri, cid: NEW_CID })
      showOnAppView(uri, NEW_CID)

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      const record = putCalls()[0]?.[1].record
      expect(record.embed.images).toEqual([
        { ...image(1), alt: 'new alt 1' },
        { ...image(2), alt: 'new alt 2' }
      ])
      expect(record.labels).toEqual({
        $type: 'com.atproto.label.defs#selfLabels',
        values: [{ val: 'graphic-media' }]
      })
    })

    it('keeps an activity’s stats card as the last image, with its own alt text', async () => {
      const { status, uri } = await crossposted()
      await database.updateNote({
        statusId: status.id,
        text: status.text,
        summary: null,
        sensitive: true
      })
      const file = await database.createFitnessFile({
        actorId: actor.id,
        statusId: status.id,
        path: `fitness/edit-${counter}.fit`,
        fileName: 'ride.fit',
        fileType: 'fit',
        mimeType: 'application/vnd.ant.fit',
        bytes: 100
      })
      await database.updateFitnessFileActivityData(file!.id, {
        totalDistanceMeters: 42_712,
        activityType: 'ride'
      })
      await database.updateFitnessFileProcessingStatus(file!.id, 'completed')
      await database.createAttachment({
        actorId: actor.id,
        statusId: status.id,
        mediaType: 'image/png',
        url: `https://${TEST_DOMAIN}/files/photo-1.png`,
        width: 4,
        height: 2,
        name: 'new alt 1',
        createdAt: Date.now() + 1
      })
      await claim(status, uri)
      const photo = {
        image: { $type: 'blob', ref: { $link: cid('1') } },
        alt: 'old alt 1',
        aspectRatio: { width: 4, height: 2 }
      }
      const card = {
        image: { $type: 'blob', ref: { $link: cid('9') } },
        alt: 'Stats card: Ride, Original text. Distance 42.7 km.',
        aspectRatio: { width: 1200, height: 675 }
      }
      answerGetRecord({
        ...oldRecord(),
        embed: { $type: 'app.bsky.embed.images', images: [photo, card] }
      })
      post.mockResolvedValue({ uri, cid: NEW_CID })
      showOnAppView(uri, NEW_CID)

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      const record = putCalls()[0]?.[1].record
      expect(record.embed.images).toEqual([
        { ...photo, alt: 'new alt 1' },
        card
      ])
      // No link back: the card is not a photo the copy left out.
      expect(record.text).toBe('Edited text')
      expect(record.labels).toEqual({
        $type: 'com.atproto.label.defs#selfLabels',
        values: [{ val: 'graphic-media' }]
      })
    })

    it('adds no graphic-media label to a copy whose only image is the stats card, even with its activity file gone', async () => {
      const { status, uri } = await crossposted()
      await database.updateNote({
        statusId: status.id,
        text: status.text,
        summary: null,
        sensitive: true
      })
      await claim(status, uri)
      const card = {
        image: { $type: 'blob', ref: { $link: cid('9') } },
        alt: 'Stats card: Ride. Distance 42.7 km.',
        aspectRatio: { width: 1200, height: 675 }
      }
      answerGetRecord({
        ...oldRecord(),
        embed: { $type: 'app.bsky.embed.images', images: [card] }
      })
      post.mockResolvedValue({ uri, cid: NEW_CID })
      showOnAppView(uri, NEW_CID)

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      const record = putCalls()[0]?.[1].record
      expect(record.embed.images).toEqual([card])
      expect(record).not.toHaveProperty('labels')
      expect(record.text).toBe('Edited text')
    })

    it('keeps the stats card last in a gallery copy and pairs the photos’ alt text', async () => {
      const { status, uri } = await crossposted()
      const indexes = [1, 2, 3, 4]
      for (const index of indexes) {
        await database.createAttachment({
          actorId: actor.id,
          statusId: status.id,
          mediaType: 'image/png',
          url: `https://${TEST_DOMAIN}/files/photo-${index}.png`,
          width: 4,
          height: 2,
          name: `new alt ${index}`,
          createdAt: Date.now() + index
        })
      }
      await claim(status, uri)
      const item = (index: number) => ({
        $type: 'app.bsky.embed.gallery#image',
        image: { $type: 'blob', ref: { $link: cid(String(index)) } },
        alt: `old alt ${index}`,
        aspectRatio: { width: 4, height: 2 }
      })
      const card = {
        $type: 'app.bsky.embed.gallery#image',
        image: { $type: 'blob', ref: { $link: cid('9') } },
        alt: 'Stats card: Ride. Distance 42.7 km.',
        aspectRatio: { width: 1200, height: 675 }
      }
      answerGetRecord({
        ...oldRecord(),
        embed: {
          $type: 'app.bsky.embed.gallery',
          items: [...indexes.map(item), card]
        }
      })
      post.mockResolvedValue({ uri, cid: NEW_CID })
      showOnAppView(uri, NEW_CID)

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      const record = putCalls()[0]?.[1].record
      expect(record.embed.items).toEqual([
        ...indexes.map((index) => ({
          ...item(index),
          alt: `new alt ${index}`
        })),
        card
      ])
      expect(record.text).toBe('Edited text')
    })

    it('keeps the alt text of a gallery copy in step', async () => {
      const { status, uri } = await crossposted()
      const indexes = [1, 2, 3, 4, 5, 6]
      for (const index of indexes) {
        await database.createAttachment({
          actorId: actor.id,
          statusId: status.id,
          mediaType: 'image/png',
          url: `https://${TEST_DOMAIN}/files/photo-${index}.png`,
          width: 4,
          height: 2,
          name: `new alt ${index}`,
          createdAt: Date.now() + index
        })
      }
      await claim(status, uri)
      const item = (index: number) => ({
        $type: 'app.bsky.embed.gallery#image',
        image: { $type: 'blob', ref: { $link: cid(String(index)) } },
        alt: `old alt ${index}`,
        aspectRatio: { width: 4, height: 2 }
      })
      answerGetRecord({
        ...oldRecord(),
        embed: { $type: 'app.bsky.embed.gallery', items: indexes.map(item) }
      })
      post.mockResolvedValue({ uri, cid: NEW_CID })
      showOnAppView(uri, NEW_CID)

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      const record = putCalls()[0]?.[1].record
      expect(record.embed.$type).toBe('app.bsky.embed.gallery')
      expect(record.embed.images).toBeUndefined()
      expect(record.embed.items).toEqual(
        indexes.map((index) => ({ ...item(index), alt: `new alt ${index}` }))
      )
    })
  })

  describe('a copy that quotes another copy', () => {
    it('keeps the quote embed, adds no link to the quoted post and keeps alt text under its media', async () => {
      const quotedId = `${actor.id}/statuses/edit-quoted-${++counter}`
      await database.createNote({
        id: quotedId,
        url: `https://${TEST_DOMAIN}/@editor/quoted-${counter}`,
        actorId: actor.id,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'Quoted'
      })
      const { status, uri } = await crossposted({ text: 'Quoting, edited' })
      await database.createStatusQuote({
        statusId: status.id,
        quotedStatusId: quotedId,
        state: 'accepted'
      })
      await database.createAttachment({
        actorId: actor.id,
        statusId: status.id,
        mediaType: 'image/png',
        url: `https://${TEST_DOMAIN}/files/quote-photo.png`,
        width: 4,
        height: 2,
        name: 'new alt',
        createdAt: Date.now()
      })
      await claim(status, uri)
      const quotedRef = {
        $type: 'app.bsky.embed.record',
        record: {
          uri: `at://${OWN_DID}/app.bsky.feed.post/3kquotedcopy`,
          cid: BASE_CID
        }
      }
      const image = {
        image: { $type: 'blob', ref: { $link: cid('1') } },
        alt: 'old alt',
        aspectRatio: { width: 4, height: 2 }
      }
      answerGetRecord({
        ...oldRecord('Quoting'),
        embed: {
          $type: 'app.bsky.embed.recordWithMedia',
          record: quotedRef,
          media: { $type: 'app.bsky.embed.images', images: [image] }
        }
      })
      post.mockResolvedValue({ uri, cid: NEW_CID })
      showOnAppView(uri, NEW_CID)

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      const record = putCalls()[0]?.[1].record
      expect(record.text).toBe('Quoting, edited')
      expect(record.embed).toEqual({
        $type: 'app.bsky.embed.recordWithMedia',
        record: quotedRef,
        media: {
          $type: 'app.bsky.embed.images',
          images: [{ ...image, alt: 'new alt' }]
        }
      })
    })
    it('keeps a quote embed with no media and adds no link to the quoted post', async () => {
      const quotedId = `${actor.id}/statuses/edit-quoted-${++counter}`
      await database.createNote({
        id: quotedId,
        url: `https://${TEST_DOMAIN}/@editor/quoted-${counter}`,
        actorId: actor.id,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'Quoted'
      })
      const { status, uri } = await crossposted({ text: 'Plain quote, edited' })
      await database.createStatusQuote({
        statusId: status.id,
        quotedStatusId: quotedId,
        state: 'accepted'
      })
      await claim(status, uri)
      const embed = {
        $type: 'app.bsky.embed.record',
        record: {
          uri: `at://${OWN_DID}/app.bsky.feed.post/3kplainquoted`,
          cid: BASE_CID
        }
      }
      answerGetRecord({ ...oldRecord('Plain quote'), embed })
      post.mockResolvedValue({ uri, cid: NEW_CID })
      showOnAppView(uri, NEW_CID)

      await sendBlueskyPostEdit(database, uri, { sleep: noSleep })

      const record = putCalls()[0]?.[1].record
      expect(record.text).toBe('Plain quote, edited')
      expect(record.embed).toEqual(embed)
    })
  })

  describe('sweepBlueskyPostEdits', () => {
    it('gives up an edit that has not moved for 30 minutes', async () => {
      const { status, uri } = await crossposted()
      await claim(status, uri)

      await sweepBlueskyPostEdits(
        database,
        Date.now() + BLUESKY_EDIT_GIVE_UP_MS + 1
      )

      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'not_shown',
        error: BLUESKY_EDIT_TIMED_OUT_MESSAGE
      })
      expect(await notifications(status)).toHaveLength(1)
    })

    it('leaves a recent edit alone', async () => {
      const { status, uri } = await crossposted()
      await claim(status, uri)

      await sweepBlueskyPostEdits(database)

      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'pending'
      })
    })

    it('gives up only at the 30 minute cutoff', async () => {
      const { status, uri } = await crossposted()
      await claim(status, uri)
      const claimedAt = Date.now()

      await sweepBlueskyPostEdits(database, claimedAt + 29 * 60 * 1000)
      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'pending'
      })

      await sweepBlueskyPostEdits(database, claimedAt + 31 * 60 * 1000)
      expect(await database.getBlueskyPostEdit({ uri })).toMatchObject({
        state: 'not_shown',
        error: BLUESKY_EDIT_TIMED_OUT_MESSAGE
      })
    })
  })
})
