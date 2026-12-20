import type { Report } from '@/lib/database/domains/report/types'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import {
  SEND_BLUESKY_REPORT_JOB_NAME,
  SYNC_BLUESKY_RELATION_JOB_NAME
} from '@/lib/jobs/names'
import {
  type BlueskyAgent,
  BlueskyRequestError,
  getBlueskyAgent
} from '@/lib/services/bluesky/agent'
import {
  BLUESKY_OAUTH_SCOPE,
  BLUESKY_OAUTH_SCOPE_WITHOUT_MODERATION,
  readStoredBlueskySession
} from '@/lib/services/bluesky/client'
import {
  enqueueBlueskyRelationSync,
  enqueueBlueskyReport,
  sendBlueskyReport,
  syncBlueskyRelation
} from '@/lib/services/bluesky/moderation'
import { isBlueskyAllowed } from '@/lib/services/bluesky/policy'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import type { Actor } from '@/lib/types/domain/actor'
import { logger } from '@/lib/utils/logger'

vi.mock('@/lib/services/bluesky/agent', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getBlueskyAgent: vi.fn()
}))
vi.mock('@/lib/services/bluesky/client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readStoredBlueskySession: vi.fn()
}))
vi.mock('@/lib/services/bluesky/policy', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isBlueskyAllowed: vi.fn()
}))
const queue = { publish: vi.fn(), runsInline: false }
vi.mock('@/lib/services/queue', () => ({ getQueue: vi.fn(() => queue) }))

const OWN_DID = `did:plc:${'a'.repeat(24)}`
const TARGET_DID = `did:plc:${'t'.repeat(24)}`
const TARGET = `https://bsky.app/profile/${TARGET_DID}`
const BLOCK_URI = `at://${OWN_DID}/app.bsky.graph.block/3lblock0000001`

describe('Bluesky blocks, mutes and reports', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  let actor: Actor
  const get = vi.fn()
  const post = vi.fn()

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    await database.createAccount({
      email: `mod@${TEST_DOMAIN}`,
      username: 'mod',
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: 'privateKey-mod',
      publicKey: 'publicKey-mod'
    })
    actor = (await database.getActorFromId({
      id: `https://${TEST_DOMAIN}/users/mod`
    })) as Actor
  })

  afterAll(async () => {
    await database.destroy()
  })

  const link = (authType: 'oauth' | 'app_password' | 'hosted') =>
    database.saveBlueskyAccount({
      actorId: actor.id,
      did: OWN_DID,
      handle: 'mod.bsky.social',
      pdsUrl: 'https://pds.example.net/',
      authType,
      domainHandle: false
    })

  const grant = (scope: string) =>
    vi.mocked(readStoredBlueskySession).mockResolvedValue({
      type: 'oauth',
      client: 'scoped',
      session: { tokenSet: { scope } }
    } as never)

  // The user's repo holds its block records at once; getProfile's viewer
  // state names one only once the AppView has seen it (set by hand here).
  let repoBlocks: { rkey: string; subject: string }[] = []
  let viewer: string | undefined
  let profileError: Error | null = null
  // Puts the records on a second page, after an empty first one.
  let paged = false
  // Answers every page with the same cursor, as a broken PDS might.
  let stuck = false
  const viewerBlocking = (uri?: string) => {
    viewer = uri
  }
  const fakeBluesky = () => {
    repoBlocks = []
    viewer = undefined
    profileError = null
    paged = false
    stuck = false
    get.mockImplementation(
      async (nsid: string, params?: { cursor?: string }) => {
        if (nsid === 'com.atproto.repo.listRecords') {
          if (stuck) return { records: [], cursor: 'again' }
          if (paged && !params?.cursor) return { records: [], cursor: 'page-2' }
          return {
            records: [
              {
                uri: `at://${OWN_DID}/app.bsky.graph.block/3lunrelated001`,
                value: { subject: `did:plc:${'u'.repeat(24)}` }
              },
              ...repoBlocks.map(({ rkey, subject }) => ({
                uri: `at://${OWN_DID}/app.bsky.graph.block/${rkey}`,
                value: { $type: 'app.bsky.graph.block', subject }
              }))
            ]
          }
        }
        if (nsid === 'app.bsky.actor.getProfile') {
          if (profileError) throw profileError
          return { did: TARGET_DID, viewer: viewer ? { blocking: viewer } : {} }
        }
        throw new Error(`unexpected ${nsid}`)
      }
    )
    post.mockImplementation(
      async (
        nsid: string,
        input: { rkey?: string; record?: { subject: string } }
      ) => {
        if (nsid === 'com.atproto.repo.createRecord') {
          repoBlocks.push({
            rkey: `3lnew${repoBlocks.length}`,
            subject: input.record!.subject
          })
        }
        if (nsid === 'com.atproto.repo.deleteRecord') {
          repoBlocks = repoBlocks.filter((b) => b.rkey !== input.rkey)
        }
        return {}
      }
    )
  }

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.mocked(isBlueskyAllowed).mockResolvedValue(true)
    grant(BLUESKY_OAUTH_SCOPE)
    get.mockReset()
    post.mockReset()
    fakeBluesky()
    vi.mocked(getBlueskyAgent).mockResolvedValue({
      did: OWN_DID,
      pdsUrl: 'https://pds.example.net/',
      get,
      post
    } as unknown as BlueskyAgent)
    await link('oauth')
    await database.deleteBlock({ actorId: actor.id, targetActorId: TARGET })
    await database.deleteMute({ actorId: actor.id, targetActorId: TARGET })
  })

  const block = () =>
    database.createBlock({
      actorId: actor.id,
      targetActorId: TARGET,
      uri: `${actor.id}#blocks/1`
    })

  describe('blocks', () => {
    it('writes a block record for a Bluesky account blocked here', async () => {
      await block()
      await syncBlueskyRelation(database, actor.id, TARGET, 'block')
      expect(post).toHaveBeenCalledTimes(1)
      expect(post).toHaveBeenCalledWith('com.atproto.repo.createRecord', {
        repo: OWN_DID,
        collection: 'app.bsky.graph.block',
        record: {
          $type: 'app.bsky.graph.block',
          subject: TARGET_DID,
          createdAt: expect.any(String)
        }
      })
    })

    it('adopts a block already made in another app', async () => {
      await block()
      viewerBlocking(BLOCK_URI)
      await syncBlueskyRelation(database, actor.id, TARGET, 'block')
      expect(post).not.toHaveBeenCalled()
    })

    it('deletes the block record once unblocked here', async () => {
      viewerBlocking(BLOCK_URI)
      await syncBlueskyRelation(database, actor.id, TARGET, 'block')
      expect(post).toHaveBeenCalledWith('com.atproto.repo.deleteRecord', {
        repo: OWN_DID,
        collection: 'app.bsky.graph.block',
        rkey: '3lblock0000001'
      })
    })

    it('never deletes a block record of another repo', async () => {
      viewerBlocking(`at://${TARGET_DID}/app.bsky.graph.block/3lother000001`)
      await syncBlueskyRelation(database, actor.id, TARGET, 'block')
      expect(post).not.toHaveBeenCalled()
    })

    it('tolerates a block record already deleted, and retries an outage', async () => {
      viewerBlocking(BLOCK_URI)
      post.mockRejectedValueOnce(
        new BlueskyRequestError(
          'com.atproto.repo.deleteRecord',
          400,
          'RecordNotFound'
        )
      )
      await expect(
        syncBlueskyRelation(database, actor.id, TARGET, 'block')
      ).resolves.toBeUndefined()
      get.mockRejectedValueOnce(
        new BlueskyRequestError('app.bsky.actor.getProfile', 503)
      )
      await expect(
        syncBlueskyRelation(database, actor.id, TARGET, 'block')
      ).rejects.toBeInstanceOf(BlueskyRequestError)
    })

    it('writes a block when Bluesky cannot show the account', async () => {
      await block()
      profileError = new BlueskyRequestError('app.bsky.actor.getProfile', 400)
      await syncBlueskyRelation(database, actor.id, TARGET, 'block')
      expect(post).toHaveBeenCalledWith(
        'com.atproto.repo.createRecord',
        expect.anything()
      )
    })

    it('writes one record when the AppView has not seen the first yet', async () => {
      await block()
      await syncBlueskyRelation(database, actor.id, TARGET, 'block')
      await syncBlueskyRelation(database, actor.id, TARGET, 'block')
      expect(
        post.mock.calls.filter(
          ([nsid]) => nsid === 'com.atproto.repo.createRecord'
        )
      ).toHaveLength(1)
    })

    it('deletes every block record of the account, seen or not', async () => {
      repoBlocks = [
        { rkey: '3lfirst0000001', subject: TARGET_DID },
        { rkey: '3lsecond000001', subject: TARGET_DID }
      ]
      // Gone from the account here, an account Bluesky no longer shows.
      profileError = new BlueskyRequestError('app.bsky.actor.getProfile', 400)
      await syncBlueskyRelation(database, actor.id, TARGET, 'block')
      expect(repoBlocks).toEqual([])
      expect(post).toHaveBeenCalledTimes(2)
    })

    it('finds a block record past the first page', async () => {
      await block()
      paged = true
      repoBlocks = [{ rkey: '3lpaged0000001', subject: TARGET_DID }]
      await syncBlueskyRelation(database, actor.id, TARGET, 'block')
      expect(post).not.toHaveBeenCalled()
      expect(get).toHaveBeenCalledWith('com.atproto.repo.listRecords', {
        repo: OWN_DID,
        collection: 'app.bsky.graph.block',
        limit: 100,
        cursor: 'page-2'
      })
    })

    it('stops paging when the cursor repeats', async () => {
      await block()
      stuck = true
      await syncBlueskyRelation(database, actor.id, TARGET, 'block')
      expect(
        get.mock.calls.filter(
          ([nsid]) => nsid === 'com.atproto.repo.listRecords'
        )
      ).toHaveLength(2)
    })

    it('stops at the first record of an account that stays blocked', async () => {
      await block()
      paged = true
      repoBlocks = [{ rkey: '3lpaged0000001', subject: TARGET_DID }]
      get.mockImplementationOnce(async () => ({
        records: [
          {
            uri: `at://${OWN_DID}/app.bsky.graph.block/3lfirstpage001`,
            value: { subject: TARGET_DID }
          }
        ],
        cursor: 'page-2'
      }))
      await syncBlueskyRelation(database, actor.id, TARGET, 'block')
      expect(get).toHaveBeenCalledTimes(1)
      expect(post).not.toHaveBeenCalled()
    })

    it.each([401, 408, 429, 503])('retries a %i', async (status) => {
      await block()
      post.mockRejectedValueOnce(
        new BlueskyRequestError('com.atproto.repo.createRecord', status)
      )
      await expect(
        syncBlueskyRelation(database, actor.id, TARGET, 'block')
      ).rejects.toBeInstanceOf(BlueskyRequestError)
    })

    it('reports a refusal once instead of retrying it', async () => {
      await block()
      const error = vi.spyOn(logger, 'error')
      post.mockRejectedValueOnce(
        new BlueskyRequestError(
          'com.atproto.repo.createRecord',
          400,
          'InvalidRequest'
        )
      )
      await expect(
        syncBlueskyRelation(database, actor.id, TARGET, 'block')
      ).resolves.toBeUndefined()
      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Bluesky refused the block' })
      )
      error.mockRestore()
      // The lock is free again for the next change.
      await syncBlueskyRelation(database, actor.id, TARGET, 'block')
      expect(repoBlocks).toHaveLength(1)
    })
  })

  describe('mutes', () => {
    it('mutes and unmutes the account on Bluesky', async () => {
      await database.createMute({
        actorId: actor.id,
        targetActorId: TARGET,
        notifications: true,
        endsAt: null
      })
      await syncBlueskyRelation(database, actor.id, TARGET, 'mute')
      expect(post).toHaveBeenLastCalledWith('app.bsky.graph.muteActor', {
        actor: TARGET_DID
      })
      await database.deleteMute({ actorId: actor.id, targetActorId: TARGET })
      await syncBlueskyRelation(database, actor.id, TARGET, 'mute')
      expect(post).toHaveBeenLastCalledWith('app.bsky.graph.unmuteActor', {
        actor: TARGET_DID
      })
    })

    it('unmutes on Bluesky once the mute here has an end', async () => {
      await database.createMute({
        actorId: actor.id,
        targetActorId: TARGET,
        notifications: true,
        endsAt: Date.now() + 60_000
      })
      await syncBlueskyRelation(database, actor.id, TARGET, 'mute')
      expect(post).toHaveBeenCalledWith('app.bsky.graph.unmuteActor', {
        actor: TARGET_DID
      })
    })
  })

  it('leaves Bluesky alone for a link without the scope, another account or a refused server', async () => {
    await block()
    grant(BLUESKY_OAUTH_SCOPE_WITHOUT_MODERATION)
    await syncBlueskyRelation(database, actor.id, TARGET, 'block')
    grant(BLUESKY_OAUTH_SCOPE)
    await syncBlueskyRelation(
      database,
      actor.id,
      `https://${TEST_DOMAIN}/users/someone`,
      'block'
    )
    vi.mocked(isBlueskyAllowed).mockResolvedValue(false)
    await syncBlueskyRelation(database, actor.id, TARGET, 'block')
    expect(post).not.toHaveBeenCalled()
  })

  it('blocks through an app password or a hosted account', async () => {
    await block()
    vi.mocked(readStoredBlueskySession).mockResolvedValue(null)
    for (const authType of ['app_password', 'hosted'] as const) {
      await link(authType)
      repoBlocks = []
      await syncBlueskyRelation(database, actor.id, TARGET, 'block')
    }
    expect(post).toHaveBeenCalledTimes(2)
  })

  describe('reports', () => {
    const report = (overrides: Partial<Report> = {}) =>
      vi.spyOn(database, 'getReportById').mockResolvedValue({
        id: 'report-1',
        actorId: actor.id,
        targetActorId: TARGET,
        category: 'spam',
        comment: ' Selling things ',
        forward: true,
        statusIds: [],
        ruleIds: [],
        actionTaken: false,
        domain: 'bsky.app',
        assignedActorId: null,
        actionTakenAt: null,
        actionTakenByActorId: null,
        ...overrides
      } as Report)

    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('sends a report of the account to Bluesky moderation', async () => {
      report()
      await sendBlueskyReport(database, 'report-1')
      expect(post).toHaveBeenCalledWith('com.atproto.moderation.createReport', {
        reasonType: 'com.atproto.moderation.defs#reasonSpam',
        reason: 'Selling things',
        subject: { $type: 'com.atproto.admin.defs#repoRef', did: TARGET_DID }
      })
    })

    it('sends the reported post by its record', async () => {
      const statusId = `${TARGET}/post/3lpost00000001`
      const uri = `at://${TARGET_DID}/app.bsky.feed.post/3lpost00000001`
      report({ statusIds: [statusId], category: 'legal', comment: '' })
      vi.spyOn(database, 'getBlueskyRecordByStatusId').mockResolvedValue({
        statusId,
        uri,
        cid: 'bafypostcid',
        createdAt: 0
      })
      await sendBlueskyReport(database, 'report-1')
      expect(post).toHaveBeenCalledWith('com.atproto.moderation.createReport', {
        reasonType: 'com.atproto.moderation.defs#reasonViolation',
        subject: {
          $type: 'com.atproto.repo.strongRef',
          uri,
          cid: 'bafypostcid'
        }
      })
    })

    it('sends the account for a post of another account or with no record', async () => {
      const otherDid = `did:plc:${'o'.repeat(24)}`
      const otherPost = `https://bsky.app/profile/${otherDid}/post/3lpost00000002`
      const ownPost = `${TARGET}/post/3lpost00000003`
      report({ statusIds: [otherPost, ownPost] })
      const lookup = vi
        .spyOn(database, 'getBlueskyRecordByStatusId')
        .mockImplementation(async ({ statusId }) => ({
          statusId,
          uri: `at://${otherDid}/app.bsky.feed.post/3lpost00000002`,
          cid: 'bafyother',
          createdAt: 0
        }))
      await sendBlueskyReport(database, 'report-1')
      expect(post).toHaveBeenCalledWith(
        'com.atproto.moderation.createReport',
        expect.objectContaining({
          subject: { $type: 'com.atproto.admin.defs#repoRef', did: TARGET_DID }
        })
      )
      // The other account's post is never even looked up.
      expect(lookup).toHaveBeenCalledTimes(1)
      expect(lookup).toHaveBeenCalledWith({ statusId: ownPost })
    })

    it('reports a refused report once instead of retrying it', async () => {
      report()
      const error = vi.spyOn(logger, 'error')
      post.mockRejectedValueOnce(
        new BlueskyRequestError(
          'com.atproto.moderation.createReport',
          400,
          'InvalidRequest'
        )
      )
      await expect(
        sendBlueskyReport(database, 'report-1')
      ).resolves.toBeUndefined()
      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Bluesky moderation refused the report'
        })
      )
      post.mockRejectedValueOnce(
        new BlueskyRequestError('com.atproto.moderation.createReport', 502)
      )
      await expect(sendBlueskyReport(database, 'report-1')).rejects.toThrow()
    })

    it('keeps a report here when not forwarded, or the link lacks the scope', async () => {
      report({ forward: false })
      await sendBlueskyReport(database, 'report-1')
      report()
      grant(BLUESKY_OAUTH_SCOPE_WITHOUT_MODERATION)
      await sendBlueskyReport(database, 'report-1')
      expect(post).not.toHaveBeenCalled()
    })
  })

  describe('queueing', () => {
    it('queues a change only for a Bluesky account with a link', async () => {
      await enqueueBlueskyRelationSync(database, actor.id, TARGET, 'mute')
      expect(queue.publish).toHaveBeenCalledWith(
        expect.objectContaining({
          name: SYNC_BLUESKY_RELATION_JOB_NAME,
          data: { actorId: actor.id, targetActorId: TARGET, kind: 'mute' }
        })
      )
      queue.publish.mockClear()
      await enqueueBlueskyRelationSync(
        database,
        actor.id,
        `https://${TEST_DOMAIN}/users/someone`,
        'block'
      )
      await database.deleteBlueskyAccount({ actorId: actor.id })
      await enqueueBlueskyRelationSync(database, actor.id, TARGET, 'block')
      expect(queue.publish).not.toHaveBeenCalled()
    })

    it('reports a queue failure as an error and never throws', async () => {
      const error = vi.spyOn(logger, 'error').mockImplementation(() => {})
      queue.publish.mockRejectedValueOnce(new Error('queue down'))
      await expect(
        enqueueBlueskyRelationSync(database, actor.id, TARGET, 'block')
      ).resolves.toBeUndefined()
      queue.publish.mockRejectedValueOnce(new Error('queue down'))
      await expect(
        enqueueBlueskyReport(database, 'report-1', actor.id)
      ).resolves.toBeUndefined()
      expect(error).toHaveBeenCalledTimes(2)
      error.mockRestore()
    })

    it('queues a report once per report', async () => {
      await enqueueBlueskyReport(database, 'report-1', actor.id)
      await enqueueBlueskyReport(database, 'report-1', actor.id)
      const ids = queue.publish.mock.calls.map(([job]) => job.id)
      expect(ids[0]).toBe(ids[1])
      expect(queue.publish).toHaveBeenCalledWith(
        expect.objectContaining({
          name: SEND_BLUESKY_REPORT_JOB_NAME,
          data: { reportId: 'report-1' }
        })
      )
    })
  })
})
