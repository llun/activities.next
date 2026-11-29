import { deleteStatusFromUserInput } from '@/lib/actions/deleteStatus'
import { updateNoteVisibilityFromUserInput } from '@/lib/actions/updateNoteVisibility'
import { getConfig } from '@/lib/config'
import type { DatabaseQueueConfig } from '@/lib/config/queue'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { deleteBlueskyCrosspostJob } from '@/lib/jobs/deleteBlueskyCrosspostJob'
import { DELETE_BLUESKY_CROSSPOST_JOB_NAME } from '@/lib/jobs/names'
import {
  type BlueskyAgent,
  getBlueskyAgent
} from '@/lib/services/bluesky/agent'
import { getPublicPosts } from '@/lib/services/bluesky/appview'
import {
  applyRepoWritesToNativeCopies,
  listOwnBlueskyPostUris,
  reconcileOwnBlueskyPosts
} from '@/lib/services/bluesky/nativeCopies'
import { isBlueskyAllowed } from '@/lib/services/bluesky/policy'
import {
  blueskyPostId,
  parseBlueskyPostView,
  storeBlueskyPostView
} from '@/lib/services/bluesky/records'
import { getQueue } from '@/lib/services/queue'
import { DatabaseQueue } from '@/lib/services/queue/database'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import type { Actor } from '@/lib/types/domain/actor'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

vi.mock('@/lib/services/bluesky/appview', () => ({ getPublicPosts: vi.fn() }))
vi.mock('@/lib/services/bluesky/agent', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getBlueskyAgent: vi.fn()
}))
vi.mock('@/lib/services/bluesky/policy', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isBlueskyAllowed: vi.fn()
}))
vi.mock('@/lib/services/queue', () => ({ getQueue: vi.fn() }))

const POST = 'app.bsky.feed.post'

const didOf = (name: string) =>
  `did:plc:${name
    .replace(/[^a-z]/g, '')
    .padEnd(24, 'n')
    .slice(0, 24)}`

// What the public AppView answers for each post uri.
const appView = new Map<string, unknown>()
const viewOf = (uri: string, handle: string) => {
  const [, , did] = uri.split('/')
  return {
    uri,
    cid: `cid-${uri.split('/').pop()}`,
    author: { did, handle },
    record: {
      $type: POST,
      text: 'A post',
      createdAt: '2026-11-01T00:00:00.000Z'
    },
    indexedAt: '2026-11-01T00:00:00.000Z'
  }
}

describe('own Bluesky posts as native copies', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb
  const remotePost = vi.fn()

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(() => {
    appView.clear()
    vi.mocked(getPublicPosts)
      .mockReset()
      .mockImplementation(async (uris) =>
        uris.flatMap((uri) => (appView.has(uri) ? [appView.get(uri)] : []))
      )
    vi.mocked(isBlueskyAllowed).mockReset().mockResolvedValue(true)
    remotePost.mockReset().mockResolvedValue({})
    const queueConfig: DatabaseQueueConfig = { type: 'database', maxRetries: 3 }
    vi.mocked(getConfig).mockReturnValue({
      ...getConfig(),
      queue: queueConfig
    })
    vi.mocked(getQueue).mockReturnValue(
      new DatabaseQueue(queueConfig, database)
    )
  })

  const createProfile = async (username: string) => {
    await database.createAccount({
      email: `${username}@${TEST_DOMAIN}`,
      username,
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: `priv-${username}`,
      publicKey: `pub-${username}`
    })
    return (await database.getActorFromId({
      id: `https://${TEST_DOMAIN}/users/${username}`
    })) as Actor
  }

  const hostedProfile = async (username: string) => {
    const actor = await createProfile(username)
    const did = didOf(username)
    const handle = `${username}.pds.${TEST_DOMAIN}`
    await database.initializePdsRepo({
      did,
      actorId: actor.id,
      domain: TEST_DOMAIN,
      signingKey: 'v1:key',
      signingKeyDid: `did:key:zQ3sh${username}`,
      rootCid: 'bafy-root',
      rev: '3k00000000001',
      handle,
      blocks: [],
      events: []
    })
    await database.saveBlueskyAccount({
      actorId: actor.id,
      did,
      handle,
      pdsUrl: `https://${TEST_DOMAIN}`,
      authType: 'hosted',
      domainHandle: false
    })
    return { actor, did, handle }
  }

  const linkedProfile = async (username: string) => {
    const actor = await createProfile(username)
    const did = didOf(username)
    const handle = `${username}.bsky.social`
    await database.saveBlueskyAccount({
      actorId: actor.id,
      did,
      handle,
      pdsUrl: 'https://pds.example.net/',
      authType: 'app_password',
      domainHandle: false
    })
    vi.mocked(getBlueskyAgent).mockResolvedValue({
      did,
      pdsUrl: 'https://pds.example.net/',
      get: vi.fn(),
      post: remotePost
    } as unknown as BlueskyAgent)
    return { actor, did, handle }
  }

  const addRepoPost = (did: string, rkey: string) =>
    db
      .insertInto('pds_records')
      .values({ did, collection: POST, rkey, cid: `cid-${rkey}`, repoRev: '1' })
      .execute()

  // A public post P of `actor`, cross-posted to `did` (the crosspost job's
  // database steps), with the copy's view published on the AppView.
  const crosspostedPost = async (
    actor: Actor,
    did: string,
    handle: string,
    rkey: string
  ) => {
    const statusId = `${actor.id}/statuses/${rkey}`
    await database.createNote({
      id: statusId,
      url: statusId,
      actorId: actor.id,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [`${actor.id}/followers`],
      text: 'A post'
    })
    const uri = `at://${did}/${POST}/${rkey}`
    await markPosted(actor, did, statusId, uri)
    appView.set(uri, viewOf(uri, handle))
    return { statusId, uri, copyId: blueskyPostId(did, rkey) }
  }

  const markPosted = async (
    actor: Actor,
    did: string,
    statusId: string,
    uri: string
  ) => {
    await database.claimBlueskyCrosspost({ statusId, actorId: actor.id, did })
    const attemptId = await database.beginBlueskyCrosspostAttempt({ statusId })
    await database.markBlueskyCrosspostPosted({
      statusId,
      attemptId: attemptId!,
      uri,
      cid: `cid-${uri.split('/').pop()}`
    })
  }

  const runDeleteJob = (actor: Actor, uri: string) =>
    deleteBlueskyCrosspostJob(database, {
      id: `job-${uri}`,
      name: DELETE_BLUESKY_CROSSPOST_JOB_NAME,
      data: { actorId: actor.id, uri }
    })

  const queuedDeleteUris = async () =>
    (
      await db
        .selectFrom('queue_jobs')
        .select('payload')
        .where('name', '=', DELETE_BLUESKY_CROSSPOST_JOB_NAME)
        .execute()
    ).map((row) => {
      const payload =
        typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload
      return (payload as { data: { uri: string } }).data.uri
    })

  describe('reconcileOwnBlueskyPosts', () => {
    it('asks the AppView only for the hosted repo posts not stored or tombstoned', async () => {
      const { actor, did, handle } = await hostedProfile('reconhosted')
      for (const rkey of ['3kreca', '3krecb', '3krecc']) {
        await addRepoPost(did, rkey)
      }
      const [stored, tombstoned, missing] = ['3kreca', '3krecb', '3krecc'].map(
        (rkey) => `at://${did}/${POST}/${rkey}`
      )
      // A like record in the repo is not a post.
      await db
        .insertInto('pds_records')
        .values({
          did,
          collection: 'app.bsky.feed.like',
          rkey: '3kreclike',
          cid: 'cid-like',
          repoRev: '1'
        })
        .execute()
      await storeBlueskyPostView(
        database,
        parseBlueskyPostView(viewOf(stored, handle))!
      )
      await database.deleteBlueskyNativeCopy({ uri: tombstoned })
      appView.set(missing, viewOf(missing, handle))

      await reconcileOwnBlueskyPosts(database, actor)

      expect(getPublicPosts).toHaveBeenCalledTimes(1)
      expect(getPublicPosts).toHaveBeenCalledWith([missing])
      expect(
        await database.getStatus({ statusId: blueskyPostId(did, '3krecc') })
      ).toMatchObject({ actorId: `https://bsky.app/profile/${did}` })
      // Stored, not added to the actor's Home.
      expect(
        await database.isBlueskyPostInHome({
          actorId: actor.id,
          statusId: blueskyPostId(did, '3krecc')
        })
      ).toBe(false)
    })

    it("stores an outside link's posted cross-post, and asks again for one the AppView does not return yet", async () => {
      const { actor, did, handle } = await linkedProfile('reconlinked')
      const indexed = await crosspostedPost(actor, did, handle, '3krecindexed')
      const late = await crosspostedPost(actor, did, handle, '3kreclate')
      appView.delete(late.uri)
      // A cross-post on a DID the account no longer holds is not its own post.
      const foreign = `${actor.id}/statuses/3krecforeign`
      await database.createNote({
        id: foreign,
        url: foreign,
        actorId: actor.id,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'Old account'
      })
      await markPosted(
        actor,
        didOf('reconold'),
        foreign,
        `at://${didOf('reconold')}/${POST}/3krecforeign`
      )

      await reconcileOwnBlueskyPosts(database, actor)

      expect(getPublicPosts).toHaveBeenCalledWith(
        expect.arrayContaining([indexed.uri, late.uri])
      )
      expect(vi.mocked(getPublicPosts).mock.calls[0][0]).toHaveLength(2)
      expect(await database.getStatus({ statusId: indexed.copyId })).not.toBe(
        null
      )
      expect(await database.getStatus({ statusId: late.copyId })).toBeNull()

      vi.mocked(getPublicPosts).mockClear()
      appView.set(late.uri, viewOf(late.uri, handle))
      await reconcileOwnBlueskyPosts(database, actor)

      expect(getPublicPosts).toHaveBeenCalledWith([late.uri])
      expect(await database.getStatus({ statusId: late.copyId })).not.toBe(null)
    })

    it('stores only the posts it asked for', async () => {
      const { actor, did, handle } = await linkedProfile('reconasked')
      const asked = await crosspostedPost(actor, did, handle, '3krecasked')
      const extra = `at://${didOf('reconextra')}/${POST}/3krecextra`
      vi.mocked(getPublicPosts).mockResolvedValueOnce([
        viewOf(asked.uri, handle),
        viewOf(extra, 'reconextra.bsky.social')
      ])

      await reconcileOwnBlueskyPosts(database, actor)

      expect(await database.getStatus({ statusId: asked.copyId })).not.toBe(
        null
      )
      expect(await database.getBlueskyRecordByUri({ uri: extra })).toBeNull()
    })

    it('lists nothing for a limit below 1', async () => {
      const hosted = await hostedProfile('limithosted')
      await addRepoPost(hosted.did, '3klimit')
      const linked = await linkedProfile('limitlinked')
      await crosspostedPost(linked.actor, linked.did, linked.handle, '3klimitl')
      for (const { actor, did } of [hosted, linked]) {
        const account = (await database.getBlueskyAccount({
          actorId: actor.id
        }))!
        expect(account.did).toBe(did)
        for (const limit of [0, -1]) {
          expect(
            await listOwnBlueskyPostUris(database, {
              actorId: actor.id,
              account,
              limit
            })
          ).toEqual([])
        }
      }
    })

    it('never throws', async () => {
      const { actor, did, handle } = await linkedProfile('reconfails')
      await crosspostedPost(actor, did, handle, '3krecfails')
      vi.mocked(getPublicPosts).mockRejectedValue(new Error('AppView down'))

      await expect(
        reconcileOwnBlueskyPosts(database, actor)
      ).resolves.toBeUndefined()
    })
  })

  describe('applyRepoWritesToNativeCopies', () => {
    // The repo's record of `rkey` rewritten by an app: a new cid, and the
    // AppView's view of it when `indexed`.
    const rewrite = async (
      did: string,
      handle: string,
      rkey: string,
      text: string,
      { indexed = true } = {}
    ) => {
      const uri = `at://${did}/${POST}/${rkey}`
      const cid = `cid-${rkey}-${text}`
      await db
        .updateTable('pds_records')
        .set({ cid })
        .where('did', '=', did)
        .where('rkey', '=', rkey)
        .execute()
      if (indexed) {
        const view = viewOf(uri, handle)
        appView.set(uri, { ...view, cid, record: { ...view.record, text } })
      }
      return uri
    }

    const storedCopy = async (did: string, handle: string, rkey: string) => {
      await addRepoPost(did, rkey)
      const uri = `at://${did}/${POST}/${rkey}`
      await storeBlueskyPostView(
        database,
        parseBlueskyPostView(viewOf(uri, handle))!
      )
      return { uri, copyId: blueskyPostId(did, rkey) }
    }

    it('rewrites the stored copy of a post an app updated', async () => {
      const { did, handle } = await hostedProfile('copyedit')
      const { copyId } = await storedCopy(did, handle, '3kedit')
      const uri = await rewrite(did, handle, '3kedit', 'Edited')

      await applyRepoWritesToNativeCopies(database, did, [uri])

      expect((await database.getStatus({ statusId: copyId }))?.text).toContain(
        'Edited'
      )
      expect((await database.getBlueskyRecordByUri({ uri }))?.cid).toBe(
        'cid-3kedit-Edited'
      )
    })

    it('leaves the copy until the AppView has the new version, and the next Home sync rewrites it', async () => {
      const { actor, did, handle } = await hostedProfile('copylate')
      const { copyId } = await storedCopy(did, handle, '3klate')
      appView.set(
        `at://${did}/${POST}/3klate`,
        viewOf(`at://${did}/${POST}/3klate`, handle)
      )
      const uri = await rewrite(did, handle, '3klate', 'Later', {
        indexed: false
      })

      await applyRepoWritesToNativeCopies(database, did, [uri])

      expect((await database.getStatus({ statusId: copyId }))?.text).toContain(
        'A post'
      )

      await rewrite(did, handle, '3klate', 'Later')
      await reconcileOwnBlueskyPosts(database, actor)

      expect((await database.getStatus({ statusId: copyId }))?.text).toContain(
        'Later'
      )
    })

    it('keeps a post an app deleted and wrote again live when the delete is handled last', async () => {
      const { did, handle } = await hostedProfile('copyagain')
      const { copyId } = await storedCopy(did, handle, '3kagain')
      // Deleted, then written again under the same key: the repo has it.
      const uri = await rewrite(did, handle, '3kagain', 'Again')

      // The create's follow-up, then the delete's.
      await applyRepoWritesToNativeCopies(database, did, [uri])
      await applyRepoWritesToNativeCopies(database, did, [uri])

      expect(await database.isBlueskyRecordTombstoned({ uri })).toBe(false)
      expect((await database.getStatus({ statusId: copyId }))?.text).toContain(
        'Again'
      )
    })

    it('removes and tombstones the copy of a post no longer in the repo, whatever the write', async () => {
      const { did, handle } = await hostedProfile('copygone')
      const { uri, copyId } = await storedCopy(did, handle, '3kgone')
      await db
        .deleteFrom('pds_records')
        .where('did', '=', did)
        .where('rkey', '=', '3kgone')
        .execute()

      await applyRepoWritesToNativeCopies(database, did, [uri])

      expect(await database.getStatus({ statusId: copyId })).toBeNull()
      expect(await database.isBlueskyRecordTombstoned({ uri })).toBe(true)
    })

    it("ignores another repo's post", async () => {
      const { did, handle } = await hostedProfile('copyowner')
      const { uri, copyId } = await storedCopy(did, handle, '3kowner')
      await db
        .deleteFrom('pds_records')
        .where('did', '=', did)
        .where('rkey', '=', '3kowner')
        .execute()

      await applyRepoWritesToNativeCopies(database, didOf('copyother'), [uri])

      expect(await database.getStatus({ statusId: copyId })).not.toBeNull()
      expect(await database.isBlueskyRecordTombstoned({ uri })).toBe(false)
    })
  })

  describe('the copy follows its fediverse post', () => {
    it('removes and tombstones the copy when the post is deleted, before the job runs; the job is then a no-op here', async () => {
      const { actor, did, handle } = await linkedProfile('deletecopy')
      const pair = await crosspostedPost(actor, did, handle, '3kdelcopy')
      await reconcileOwnBlueskyPosts(database, actor)
      expect(await database.getStatus({ statusId: pair.copyId })).not.toBe(null)

      await deleteStatusFromUserInput({
        currentActor: actor,
        statusId: pair.statusId,
        database
      })

      expect(await queuedDeleteUris()).toContain(pair.uri)
      expect(await database.getStatus({ statusId: pair.copyId })).toBeNull()
      expect(await database.isBlueskyRecordTombstoned({ uri: pair.uri })).toBe(
        true
      )
      // A stale AppView answer (Home sync, a thread, an author feed) does not
      // bring it back, and neither does the next reconcile.
      expect(
        await storeBlueskyPostView(
          database,
          parseBlueskyPostView(viewOf(pair.uri, handle))!
        )
      ).toBeNull()
      expect(await database.getStatus({ statusId: pair.copyId })).toBeNull()

      await runDeleteJob(actor, pair.uri)
      expect(remotePost).toHaveBeenCalledWith('com.atproto.repo.deleteRecord', {
        repo: did,
        collection: POST,
        rkey: '3kdelcopy'
      })
      expect(await database.isBlueskyRecordTombstoned({ uri: pair.uri })).toBe(
        true
      )
    })

    it('removes the copy when the post is narrowed, and stores it again once the same record is posted again', async () => {
      const { actor, did, handle } = await linkedProfile('narrowcopy')
      const pair = await crosspostedPost(actor, did, handle, '3knarcopy')
      await reconcileOwnBlueskyPosts(database, actor)

      await updateNoteVisibilityFromUserInput({
        statusId: pair.statusId,
        currentActor: actor,
        visibility: 'private',
        database
      })

      expect(await queuedDeleteUris()).toContain(pair.uri)
      expect(await database.getStatus({ statusId: pair.copyId })).toBeNull()
      expect(await database.isBlueskyRecordTombstoned({ uri: pair.uri })).toBe(
        true
      )

      // Widened and cross-posted again under the same deterministic rkey.
      await updateNoteVisibilityFromUserInput({
        statusId: pair.statusId,
        currentActor: actor,
        visibility: 'public',
        database
      })
      await markPosted(actor, did, pair.statusId, pair.uri)
      await reconcileOwnBlueskyPosts(database, actor)

      expect(await database.getStatus({ statusId: pair.copyId })).not.toBe(null)
    })

    it('never fails the delete when removing the local copy fails', async () => {
      const { actor, did, handle } = await linkedProfile('copyfails')
      const pair = await crosspostedPost(actor, did, handle, '3kcopyfails')
      const spy = vi
        .spyOn(database, 'deleteBlueskyNativeCopy')
        .mockRejectedValueOnce(new Error('database busy'))

      try {
        await expect(
          deleteStatusFromUserInput({
            currentActor: actor,
            statusId: pair.statusId,
            database
          })
        ).resolves.toBeUndefined()
      } finally {
        spy.mockRestore()
      }
      expect(await database.getStatus({ statusId: pair.statusId })).toBeNull()
      // The queued job removes it after the remote delete.
      expect(await queuedDeleteUris()).toContain(pair.uri)
    })

    it('removes the copy on a queue other than the database one too', async () => {
      const queue = { publish: vi.fn().mockResolvedValue(undefined) }
      vi.mocked(getQueue).mockReturnValue(queue as never)
      vi.mocked(getConfig).mockReturnValue({ ...getConfig(), queue: undefined })
      const { actor, did, handle } = await linkedProfile('otherqueue')
      const deleted = await crosspostedPost(actor, did, handle, '3koqdeleted')
      const narrowed = await crosspostedPost(actor, did, handle, '3koqnarrowed')
      await reconcileOwnBlueskyPosts(database, actor)

      await deleteStatusFromUserInput({
        currentActor: actor,
        statusId: deleted.statusId,
        database
      })
      await updateNoteVisibilityFromUserInput({
        statusId: narrowed.statusId,
        currentActor: actor,
        visibility: 'private',
        database
      })

      for (const pair of [deleted, narrowed]) {
        expect(queue.publish).toHaveBeenCalledWith(
          expect.objectContaining({
            name: DELETE_BLUESKY_CROSSPOST_JOB_NAME,
            data: expect.objectContaining({ uri: pair.uri })
          })
        )
        expect(await database.getStatus({ statusId: pair.copyId })).toBeNull()
        expect(
          await database.isBlueskyRecordTombstoned({ uri: pair.uri })
        ).toBe(true)
      }
    })

    it('removes the narrowed copy before publishing, so a failed publish still leaves it gone', async () => {
      const queue = {
        publish: vi.fn().mockRejectedValue(new Error('queue down'))
      }
      vi.mocked(getQueue).mockReturnValue(queue as never)
      vi.mocked(getConfig).mockReturnValue({ ...getConfig(), queue: undefined })
      const { actor, did, handle } = await linkedProfile('publishfails')
      const pair = await crosspostedPost(actor, did, handle, '3kpubfails')
      await reconcileOwnBlueskyPosts(database, actor)

      await updateNoteVisibilityFromUserInput({
        statusId: pair.statusId,
        currentActor: actor,
        visibility: 'private',
        database,
        publish: false
      })

      expect(queue.publish).toHaveBeenCalled()
      expect(await database.getStatus({ statusId: pair.copyId })).toBeNull()
      expect(await database.isBlueskyRecordTombstoned({ uri: pair.uri })).toBe(
        true
      )
      // The row stays for a later delete to retry the remote copy.
      expect(
        await database.getBlueskyCrosspost({ statusId: pair.statusId })
      ).not.toBeNull()
    })

    it('removes only the narrowed copy, never the stored replies below it', async () => {
      const { actor, did, handle } = await linkedProfile('narrowthread')
      const pair = await crosspostedPost(actor, did, handle, '3knthread')
      await reconcileOwnBlueskyPosts(database, actor)
      const replies: string[] = []
      for (const rkey of ['3knthreadb', '3knthreadc']) {
        replies.push(
          (await database.upsertBlueskyPost({
            uri: `at://${did}/${POST}/${rkey}`,
            cid: `cid-${rkey}`,
            did,
            rkey,
            actorId: `https://bsky.app/profile/${did}`,
            text: '<p>more</p>',
            createdAt: Date.now(),
            replyToStatusId: replies.at(-1) ?? pair.copyId,
            attachments: []
          }))!.statusId
        )
      }

      await updateNoteVisibilityFromUserInput({
        statusId: pair.statusId,
        currentActor: actor,
        visibility: 'private',
        database
      })

      expect(await database.getStatus({ statusId: pair.copyId })).toBeNull()
      for (const statusId of replies) {
        expect(await database.getStatus({ statusId })).not.toBeNull()
      }
    })

    it('leaves the copy of an unlinked account alone, and the job deletes nothing', async () => {
      const { actor, did, handle } = await linkedProfile('unlinkcopy')
      const pair = await crosspostedPost(actor, did, handle, '3kunlcopy')
      await reconcileOwnBlueskyPosts(database, actor)
      await database.deleteBlueskyAccount({ actorId: actor.id })

      await deleteStatusFromUserInput({
        currentActor: actor,
        statusId: pair.statusId,
        database
      })
      await runDeleteJob(actor, pair.uri)

      expect(await database.getStatus({ statusId: pair.copyId })).not.toBe(null)
      expect(await database.isBlueskyRecordTombstoned({ uri: pair.uri })).toBe(
        false
      )
      expect(remotePost).not.toHaveBeenCalled()
    })

    it('leaves the copy of a split hosted profile alone (decision 6)', async () => {
      const { actor, did, handle } = await hostedProfile('splitcopy')
      const pair = await crosspostedPost(actor, did, handle, '3ksplcopy')
      await addRepoPost(did, '3ksplcopy')
      await reconcileOwnBlueskyPosts(database, actor)
      expect(await database.getStatus({ statusId: pair.copyId })).not.toBe(null)
      await db
        .deleteFrom('bluesky_profile_merges')
        .where('apActorId', '=', actor.id)
        .execute()

      await updateNoteVisibilityFromUserInput({
        statusId: pair.statusId,
        currentActor: actor,
        visibility: 'private',
        database
      })
      await deleteStatusFromUserInput({
        currentActor: actor,
        statusId: pair.statusId,
        database
      })

      expect(await database.getStatus({ statusId: pair.copyId })).not.toBe(null)
      expect(await database.isBlueskyRecordTombstoned({ uri: pair.uri })).toBe(
        false
      )
    })
  })
})
