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
      session: { tokenSet: { scope } }
    } as never)

  // getProfile's viewer state names the user's block record, or none.
  const viewerBlocking = (uri?: string) =>
    get.mockImplementation(async (nsid: string) => {
      if (nsid === 'app.bsky.actor.getProfile') {
        return { did: TARGET_DID, viewer: uri ? { blocking: uri } : {} }
      }
      throw new Error(`unexpected ${nsid}`)
    })

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.mocked(isBlueskyAllowed).mockResolvedValue(true)
    grant(BLUESKY_OAUTH_SCOPE)
    get.mockReset()
    post.mockReset().mockResolvedValue({})
    viewerBlocking()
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
      get.mockRejectedValueOnce(
        new BlueskyRequestError('app.bsky.actor.getProfile', 400)
      )
      await syncBlueskyRelation(database, actor.id, TARGET, 'block')
      expect(post).toHaveBeenCalledWith(
        'com.atproto.repo.createRecord',
        expect.anything()
      )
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

    it('leaves Bluesky alone for a mute with an end', async () => {
      await database.createMute({
        actorId: actor.id,
        targetActorId: TARGET,
        notifications: true,
        endsAt: Date.now() + 60_000
      })
      await syncBlueskyRelation(database, actor.id, TARGET, 'mute')
      expect(post).not.toHaveBeenCalled()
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
