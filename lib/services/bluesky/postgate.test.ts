import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { SYNC_BLUESKY_POSTGATE_JOB_NAME } from '@/lib/jobs/names'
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
import { isBlueskyAllowed } from '@/lib/services/bluesky/policy'
import {
  POSTGATE_COLLECTION,
  POSTGATE_DISABLE_RULE,
  deleteBlueskyPostgate,
  enqueueBlueskyPostgateSync,
  syncBlueskyPostgate,
  writeNewCopyPostgate
} from '@/lib/services/bluesky/postgate'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import type { Actor } from '@/lib/types/domain/actor'
import type { QuoteApprovalPolicy } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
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
const OTHER_DID = `did:plc:${'b'.repeat(24)}`
const GATE_CID = `bafyrei${'g'.repeat(52)}`

let counter = 0

describe('Bluesky copy quote settings', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  let actor: Actor
  const get = vi.fn()
  const post = vi.fn()

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    await database.createAccount({
      email: `gate@${TEST_DOMAIN}`,
      username: 'gate',
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: 'privateKey-gate',
      publicKey: 'publicKey-gate'
    })
    actor = (await database.getActorFromId({
      id: `https://${TEST_DOMAIN}/users/gate`
    })) as Actor
  })

  afterAll(async () => {
    await database.destroy()
  })

  const link = (authType: 'oauth' | 'app_password' | 'hosted', did = OWN_DID) =>
    database.saveBlueskyAccount({
      actorId: actor.id,
      did,
      handle: 'gate.bsky.social',
      pdsUrl: 'https://pds.example.net/',
      authType,
      domainHandle: false
    })

  // A public post with a posted copy; returns its id and the copy's uri.
  const postedCopy = async ({
    policy,
    did = OWN_DID,
    state = 'posted'
  }: {
    policy?: QuoteApprovalPolicy
    did?: string
    state?: 'posted' | 'pending'
  } = {}) => {
    const id = `${actor.id}/statuses/gate-${++counter}`
    await database.createNote({
      id,
      url: `https://${TEST_DOMAIN}/@gate/${counter}`,
      actorId: actor.id,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      text: 'A ride'
    })
    if (policy) {
      await database.updateStatusQuoteApprovalPolicy({
        statusId: id,
        quoteApprovalPolicy: policy
      })
    }
    await database.claimBlueskyCrosspost({
      statusId: id,
      actorId: actor.id,
      did
    })
    const rkey = `3lgate${String(counter).padStart(7, '0')}`
    const uri = `at://${did}/app.bsky.feed.post/${rkey}`
    if (state === 'posted') {
      const attemptId = await database.beginBlueskyCrosspostAttempt({
        statusId: id
      })
      await database.markBlueskyCrosspostPosted({
        statusId: id,
        attemptId: attemptId!,
        uri,
        cid: `bafyrei${'c'.repeat(52)}`
      })
    }
    return { id, uri, rkey }
  }

  const notFound = () =>
    new BlueskyRequestError(
      'com.atproto.repo.getRecord',
      400,
      'RecordNotFound',
      'Could not locate record'
    )

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.mocked(isBlueskyAllowed).mockResolvedValue(true)
    vi.mocked(readStoredBlueskySession).mockResolvedValue({
      type: 'oauth',
      client: 'scoped',
      session: { tokenSet: { scope: BLUESKY_OAUTH_SCOPE } }
    } as never)
    get.mockRejectedValue(notFound())
    post.mockResolvedValue({})
    vi.mocked(getBlueskyAgent).mockResolvedValue({
      did: OWN_DID,
      pdsUrl: 'https://pds.example.net/',
      get,
      post
    } as unknown as BlueskyAgent)
    await link('oauth')
  })

  it.each<QuoteApprovalPolicy>(['followers', 'nobody'])(
    'turns quoting off on the copy of a post %s may quote',
    async (policy) => {
      const { id, uri, rkey } = await postedCopy({ policy })
      await syncBlueskyPostgate(database, id)
      expect(post).toHaveBeenCalledTimes(1)
      expect(post).toHaveBeenCalledWith('com.atproto.repo.createRecord', {
        repo: OWN_DID,
        collection: POSTGATE_COLLECTION,
        rkey,
        record: {
          $type: POSTGATE_COLLECTION,
          createdAt: expect.any(String),
          post: uri,
          embeddingRules: [{ $type: POSTGATE_DISABLE_RULE }]
        }
      })
    }
  )

  it('writes nothing for a post anyone may quote', async () => {
    const { id } = await postedCopy()
    await syncBlueskyPostgate(database, id)
    expect(post).not.toHaveBeenCalled()
  })

  it('lets anyone quote again, keeping the quotes detached on Bluesky', async () => {
    const { id, uri, rkey } = await postedCopy({ policy: 'nobody' })
    await database.updateStatusQuoteApprovalPolicy({
      statusId: id,
      quoteApprovalPolicy: 'public'
    })
    const detached = [`at://${OTHER_DID}/app.bsky.feed.post/3lquote`]
    get.mockResolvedValue({
      cid: GATE_CID,
      value: {
        $type: POSTGATE_COLLECTION,
        createdAt: '2026-12-01T00:00:00.000Z',
        post: uri,
        embeddingRules: [{ $type: POSTGATE_DISABLE_RULE }],
        detachedEmbeddingUris: detached
      }
    })
    await syncBlueskyPostgate(database, id)
    expect(post).toHaveBeenCalledWith('com.atproto.repo.putRecord', {
      repo: OWN_DID,
      collection: POSTGATE_COLLECTION,
      rkey,
      record: {
        $type: POSTGATE_COLLECTION,
        createdAt: '2026-12-01T00:00:00.000Z',
        post: uri,
        embeddingRules: [],
        detachedEmbeddingUris: detached
      },
      swapRecord: GATE_CID
    })
  })

  it('adds the rule to a gate Bluesky already holds', async () => {
    const { id, uri } = await postedCopy({ policy: 'followers' })
    get.mockResolvedValue({
      cid: GATE_CID,
      value: {
        $type: POSTGATE_COLLECTION,
        createdAt: '2026-12-01T00:00:00.000Z',
        post: uri,
        detachedEmbeddingUris: []
      }
    })
    await syncBlueskyPostgate(database, id)
    expect(post).toHaveBeenCalledWith(
      'com.atproto.repo.putRecord',
      expect.objectContaining({
        record: expect.objectContaining({
          embeddingRules: [{ $type: POSTGATE_DISABLE_RULE }],
          detachedEmbeddingUris: []
        }),
        swapRecord: GATE_CID
      })
    )
  })

  it('writes nothing when the gate already says the same', async () => {
    const { id, uri } = await postedCopy({ policy: 'nobody' })
    get.mockResolvedValue({
      cid: GATE_CID,
      value: {
        $type: POSTGATE_COLLECTION,
        post: uri,
        embeddingRules: [{ $type: POSTGATE_DISABLE_RULE }]
      }
    })
    await syncBlueskyPostgate(database, id)
    expect(post).not.toHaveBeenCalled()
  })

  it('leaves the copy alone for a link made before the postgate scope', async () => {
    vi.mocked(readStoredBlueskySession).mockResolvedValue({
      type: 'oauth',
      client: 'scoped',
      session: { tokenSet: { scope: BLUESKY_OAUTH_SCOPE_WITHOUT_MODERATION } }
    } as never)
    const { id } = await postedCopy({ policy: 'nobody' })
    await syncBlueskyPostgate(database, id)
    expect(get).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })

  it('writes through an app password or a hosted account', async () => {
    vi.mocked(readStoredBlueskySession).mockResolvedValue({
      type: 'app_password',
      accessJwt: 'a',
      refreshJwt: 'r'
    } as never)
    await link('app_password')
    const first = await postedCopy({ policy: 'nobody' })
    await syncBlueskyPostgate(database, first.id)
    vi.mocked(readStoredBlueskySession).mockResolvedValue(null)
    await link('hosted')
    const second = await postedCopy({ policy: 'nobody' })
    await syncBlueskyPostgate(database, second.id)
    expect(post).toHaveBeenCalledTimes(2)
  })

  it('leaves a copy that is not posted, or another account’s, alone', async () => {
    const pending = await postedCopy({ policy: 'nobody', state: 'pending' })
    await syncBlueskyPostgate(database, pending.id)
    const other = await postedCopy({ policy: 'nobody', did: OTHER_DID })
    await syncBlueskyPostgate(database, other.id)
    expect(post).not.toHaveBeenCalled()
  })

  it('writes no gate when the copy is deleted while the sync waits', async () => {
    const { id } = await postedCopy({ policy: 'nobody' })
    const real = database.getBlueskyCrosspost.bind(database)
    const spy = vi
      .spyOn(database, 'getBlueskyCrosspost')
      // The first read sees the copy; the one under the lock finds it gone.
      .mockImplementationOnce(real)
      .mockResolvedValueOnce(null)
    try {
      await syncBlueskyPostgate(database, id)
      // Both reads ran: the sync reached the check under the lock.
      expect(spy).toHaveBeenCalledTimes(2)
    } finally {
      spy.mockRestore()
    }
    expect(post).not.toHaveBeenCalled()
  })

  it('writes no gate when the copy is replaced while the sync waits', async () => {
    const { id } = await postedCopy({ policy: 'nobody' })
    const real = database.getBlueskyCrosspost.bind(database)
    const first = await real({ statusId: id })
    const spy = vi
      .spyOn(database, 'getBlueskyCrosspost')
      // The one under the lock finds a newer copy at another address.
      .mockImplementationOnce(real)
      .mockResolvedValueOnce({
        ...first!,
        uri: `at://${OWN_DID}/app.bsky.feed.post/3lgatereplaced`
      })
    try {
      await syncBlueskyPostgate(database, id)
      // Both reads ran: the sync reached the check under the lock.
      expect(spy).toHaveBeenCalledTimes(2)
    } finally {
      spy.mockRestore()
    }
    expect(post).not.toHaveBeenCalled()
  })

  it('says so when a new copy’s gate can be neither written nor queued', async () => {
    const closed = await postedCopy({ policy: 'nobody' })
    post.mockRejectedValueOnce(
      new BlueskyRequestError(
        'com.atproto.repo.createRecord',
        502,
        'UpstreamFailure'
      )
    )
    queue.publish.mockRejectedValueOnce(new Error('queue down'))
    const error = vi.spyOn(logger, 'error')
    await expect(
      writeNewCopyPostgate(database, closed.id)
    ).resolves.toBeUndefined()
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining('stays quotable on Bluesky'),
        statusId: closed.id
      })
    )
  })

  it('fails a setting change when its sync cannot be queued', async () => {
    const { id } = await postedCopy()
    queue.publish.mockRejectedValueOnce(new Error('queue down'))
    await expect(enqueueBlueskyPostgateSync(database, id)).rejects.toThrow(
      'queue down'
    )
  })

  it('gives a new copy its gate, and queues another try when that fails', async () => {
    const open = await postedCopy()
    await writeNewCopyPostgate(database, open.id)
    expect(get).not.toHaveBeenCalled()

    const closed = await postedCopy({ policy: 'nobody' })
    post.mockRejectedValueOnce(
      new BlueskyRequestError(
        'com.atproto.repo.createRecord',
        502,
        'UpstreamFailure'
      )
    )
    await expect(
      writeNewCopyPostgate(database, closed.id)
    ).resolves.toBeUndefined()
    expect(queue.publish).toHaveBeenCalledWith({
      id: expect.any(String),
      name: SYNC_BLUESKY_POSTGATE_JOB_NAME,
      data: { statusId: closed.id }
    })
  })

  it('queues a sync only for a posted copy', async () => {
    const pending = await postedCopy({ state: 'pending' })
    await enqueueBlueskyPostgateSync(database, pending.id)
    expect(queue.publish).not.toHaveBeenCalled()
    const posted = await postedCopy()
    await enqueueBlueskyPostgateSync(database, posted.id)
    await enqueueBlueskyPostgateSync(database, posted.id)
    expect(queue.publish).toHaveBeenCalledTimes(2)
    // Each change is its own job.
    const [[first], [second]] = queue.publish.mock.calls
    expect(first.id).not.toBe(second.id)
  })

  it('deletes the gate beside a deleted copy, gone or not', async () => {
    const agent = { did: OWN_DID, get, post } as unknown as BlueskyAgent
    const uri = `at://${OWN_DID}/app.bsky.feed.post/3lgone`
    await deleteBlueskyPostgate(agent, uri)
    expect(post).toHaveBeenCalledWith('com.atproto.repo.deleteRecord', {
      repo: OWN_DID,
      collection: POSTGATE_COLLECTION,
      rkey: '3lgone'
    })
    post.mockRejectedValueOnce(notFound())
    await expect(deleteBlueskyPostgate(agent, uri)).resolves.toBeUndefined()
    post.mockRejectedValueOnce(
      new BlueskyRequestError(
        'com.atproto.repo.createRecord',
        502,
        'UpstreamFailure'
      )
    )
    const info = vi.spyOn(logger, 'info')
    await expect(deleteBlueskyPostgate(agent, uri)).resolves.toBeUndefined()
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Could not delete the quote settings of a deleted Bluesky copy'
      })
    )
  })
})
