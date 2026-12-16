import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { fillBlueskyPostVersionsJob } from '@/lib/jobs/fillBlueskyPostVersionsJob'
import { FILL_BLUESKY_POST_VERSIONS_JOB_NAME } from '@/lib/jobs/names'
import { BlueskyRequestError } from '@/lib/services/bluesky/agent'
import { appViewGet } from '@/lib/services/bluesky/appview'
import {
  earlierBlueskyPostVersions,
  fillBlueskyPostVersions,
  getBlueskyPostVersions
} from '@/lib/services/bluesky/postVersions'
import {
  BLUESKY_POST_VERSIONS_COOLDOWN_MS,
  getBlueskyPostVersionsJobId,
  queueBlueskyPostVersions,
  resetBlueskyPostVersionsQueueForTesting
} from '@/lib/services/bluesky/postVersionsQueue'
import {
  type BlueskyPostView,
  blueskyPostId,
  parseBlueskyPostView,
  storeBlueskyPostView
} from '@/lib/services/bluesky/records'
import type { Status } from '@/lib/types/domain/status'

vi.mock('@/lib/services/bluesky/appview', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/services/bluesky/appview')>()),
  appViewGet: vi.fn()
}))

const publish = vi.fn()
const queueState = { runsInline: false }
vi.mock('@/lib/services/queue', () => ({
  getQueue: () => ({ publish, runsInline: queueState.runsInline })
}))

const DID = 'did:plc:versionsauthorabcdefghij'
const uriOf = (rkey: string) => `at://${DID}/app.bsky.feed.post/${rkey}`

// One version of a post as getPostVersions shows it: `editedAt` is absent on
// the original, and `indexedAt` is always the original's.
const versionView = (
  rkey: string,
  cid: string,
  text: string,
  {
    editedAt,
    alt,
    sensitive
  }: { editedAt?: string; alt?: string; sensitive?: boolean } = {}
) => ({
  uri: uriOf(rkey),
  cid,
  author: { did: DID, handle: 'versions.bsky.social' },
  record: {
    $type: 'app.bsky.feed.post',
    text,
    createdAt: '2026-12-01T00:00:00.000Z'
  },
  embed: {
    $type: 'app.bsky.embed.images#view',
    images: [
      {
        fullsize: `https://cdn.bsky.app/img/feed_fullsize/plain/${DID}/${rkey}@jpeg`,
        thumb: `https://cdn.bsky.app/img/feed_thumbnail/plain/${DID}/${rkey}@jpeg`,
        alt: alt ?? ''
      }
    ]
  },
  indexedAt: '2026-12-01T00:00:01.000Z',
  ...(editedAt ? { editedAt } : null),
  ...(sensitive
    ? { labels: [{ src: DID, uri: uriOf(rkey), val: 'nudity' }] }
    : null)
})

const parsed = (value: unknown) =>
  parseBlueskyPostView(value) as BlueskyPostView

describe('earlierBlueskyPostVersions', () => {
  const v3 = parsed(
    versionView('3kv', 'cid-v3', 'third', {
      editedAt: '2026-12-01T00:04:00.000Z',
      alt: 'alt three'
    })
  )
  const v2 = parsed(
    versionView('3kv', 'cid-v2', 'second', {
      editedAt: '2026-12-01T00:02:00.000Z',
      alt: 'alt two'
    })
  )
  const v1 = parsed(versionView('3kv', 'cid-v1', 'first', { alt: 'alt one' }))

  it('lists the versions before the stored one, oldest first, each superseded at the next one’s editedAt', () => {
    expect(earlierBlueskyPostVersions([v3, v2, v1], 'cid-v3')).toEqual([
      {
        text: '<p>first</p>',
        sensitive: false,
        descriptions: ['alt one'],
        supersededAt: Date.parse('2026-12-01T00:02:00.000Z')
      },
      {
        text: '<p>second</p>',
        sensitive: false,
        descriptions: ['alt two'],
        supersededAt: Date.parse('2026-12-01T00:04:00.000Z')
      }
    ])
  })

  it('starts from the stored version when the AppView has a newer one', () => {
    expect(
      earlierBlueskyPostVersions([v3, v2, v1], 'cid-v2').map(
        (version) => version.text
      )
    ).toEqual(['<p>first</p>'])
  })

  it('lists nothing when the stored version is not listed or is the original', () => {
    expect(earlierBlueskyPostVersions([v3, v2, v1], 'cid-gone')).toEqual([])
    expect(earlierBlueskyPostVersions([v3, v2, v1], 'cid-v1')).toEqual([])
  })

  it('lists nothing when a newer version has no editedAt to date it by', () => {
    const undated = parsed(versionView('3kv', 'cid-v2', 'second'))
    expect(earlierBlueskyPostVersions([undated, v1], 'cid-v2')).toEqual([])
  })
})

describe('getBlueskyPostVersions', () => {
  beforeEach(() => {
    vi.mocked(appViewGet).mockReset()
  })

  it('reads the versions of the post from the AppView', async () => {
    vi.mocked(appViewGet).mockResolvedValue({
      uri: uriOf('3kread'),
      versions: [
        versionView('3kread', 'cid-v2', 'second', {
          editedAt: '2026-12-01T00:02:00.000Z'
        }),
        versionView('3kread', 'cid-v1', 'first')
      ]
    })

    const versions = await getBlueskyPostVersions(uriOf('3kread'))

    expect(appViewGet).toHaveBeenCalledWith('app.bsky.feed.getPostVersions', {
      uri: uriOf('3kread')
    })
    expect(versions?.map((version) => version.cid)).toEqual([
      'cid-v2',
      'cid-v1'
    ])
  })

  it.each([
    ['a view of another post', versionView('3kother', 'cid-x', 'someone else')],
    ['a malformed view', { uri: uriOf('3kread') }]
  ])(
    'takes no version when one of them is %s, since each is dated by its neighbour',
    async (_name, stray) => {
      vi.mocked(appViewGet).mockResolvedValue({
        uri: uriOf('3kread'),
        versions: [
          versionView('3kread', 'cid-v3', 'third', {
            editedAt: '2026-12-01T00:04:00.000Z'
          }),
          stray,
          versionView('3kread', 'cid-v1', 'first')
        ]
      })

      expect(await getBlueskyPostVersions(uriOf('3kread'))).toEqual([])
    }
  )

  it('answers null for a post the AppView does not have, and throws any other error', async () => {
    vi.mocked(appViewGet).mockRejectedValueOnce(
      new BlueskyRequestError('app.bsky.feed.getPostVersions', 400, 'NotFound')
    )
    expect(await getBlueskyPostVersions(uriOf('3kgone'))).toBeNull()

    vi.mocked(appViewGet).mockRejectedValueOnce(
      new BlueskyRequestError('app.bsky.feed.getPostVersions', 502)
    )
    await expect(getBlueskyPostVersions(uriOf('3kgone'))).rejects.toThrow(
      BlueskyRequestError
    )
  })
})

describe('the history of a Bluesky post first stored already edited', () => {
  const testDb = createTestDatabase()
  const { database } = testDb

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(() => {
    publish.mockReset()
    vi.mocked(appViewGet).mockReset()
    resetBlueskyPostVersionsQueueForTesting()
  })

  afterEach(() => {
    queueState.runsInline = false
    vi.restoreAllMocks()
  })

  const editedView = (rkey: string) =>
    parsed(
      versionView(rkey, 'cid-v2', 'second', {
        editedAt: '2026-12-01T00:02:00.000Z',
        alt: 'alt two'
      })
    )

  it('queues the earlier versions once, when the post is first stored', async () => {
    const now = Date.parse('2026-12-16T12:30:00.000Z')
    vi.spyOn(Date, 'now').mockReturnValue(now)
    const view = editedView('3kqueue')

    await storeBlueskyPostView(database, view)
    await storeBlueskyPostView(database, view)

    expect(publish).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenCalledWith({
      id: getBlueskyPostVersionsJobId(uriOf('3kqueue'), 'cid-v2', now),
      name: FILL_BLUESKY_POST_VERSIONS_JOB_NAME,
      data: { uri: uriOf('3kqueue'), cid: 'cid-v2' }
    })
  })

  it('asks nothing on a later store once the edit is a day old', async () => {
    const editedAt = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString()
    const view = parsed(versionView('3kold', 'cid-v2', 'second', { editedAt }))

    await storeBlueskyPostView(database, view)
    resetBlueskyPostVersionsQueueForTesting()
    await storeBlueskyPostView(database, view)

    expect(publish).toHaveBeenCalledTimes(1)
  })

  it('asks at most once an hour while the history stays empty, under a new job id each hour', async () => {
    const start = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
    const editedAt = new Date(start - 60 * 1000).toISOString()
    const view = parsed(
      versionView('3kcooldown', 'cid-v2', 'second', { editedAt })
    )

    await storeBlueskyPostView(database, view)
    await storeBlueskyPostView(database, view)
    expect(publish).toHaveBeenCalledTimes(1)

    clock.mockReturnValue(start + BLUESKY_POST_VERSIONS_COOLDOWN_MS)
    await storeBlueskyPostView(database, view)

    expect(publish).toHaveBeenCalledTimes(2)
    expect(publish.mock.calls[1][0].id).not.toBe(publish.mock.calls[0][0].id)
  })

  it('keeps the hourly cooldown when a job that runs inline fails', async () => {
    queueState.runsInline = true
    publish.mockRejectedValue(new Error('AppView down'))
    const editedAt = new Date(Date.now() - 60 * 1000).toISOString()
    const view = parsed(
      versionView('3kinlinefail', 'cid-v2', 'second', { editedAt })
    )

    await storeBlueskyPostView(database, view)
    await new Promise((resolve) => setTimeout(resolve, 0))
    await storeBlueskyPostView(database, view)

    expect(publish).toHaveBeenCalledTimes(1)
  })

  it('logs an AppView failure in the job instead of throwing it', async () => {
    await storeBlueskyPostView(database, editedView('3kdown'))
    vi.mocked(appViewGet).mockRejectedValue(
      new BlueskyRequestError('app.bsky.feed.getPostVersions', 502)
    )

    expect(
      await fillBlueskyPostVersions(database, {
        uri: uriOf('3kdown'),
        cid: 'cid-v2'
      })
    ).toBe(0)
  })

  it('asks for a status stored again after its history was filled', async () => {
    const editedAt = Date.now() - 60 * 1000
    const version = {
      uri: uriOf('3krecreated'),
      cid: 'cid-v2',
      statusId: blueskyPostId(DID, '3krecreated'),
      editedAt
    }
    // An earlier status of the post was seen with its history filled.
    vi.spyOn(database, 'getStatusEditHistory').mockResolvedValueOnce([
      {} as Awaited<ReturnType<typeof database.getStatusEditHistory>>[number]
    ])
    await queueBlueskyPostVersions(database, { ...version, created: false })
    expect(publish).not.toHaveBeenCalled()

    await queueBlueskyPostVersions(database, { ...version, created: true })

    expect(publish).toHaveBeenCalledTimes(1)
  })

  it('does not wait on a job that runs inline', async () => {
    queueState.runsInline = true
    publish.mockReturnValue(new Promise(() => {}))

    expect(await storeBlueskyPostView(database, editedView('3kinline'))).toBe(
      blueskyPostId(DID, '3kinline')
    )
    expect(publish).toHaveBeenCalledTimes(1)
  })

  it('asks again on a later store of a recent edit until its history is filled', async () => {
    const editedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString()
    const view = parsed(
      versionView('3kretry', 'cid-v2', 'second', { editedAt })
    )
    publish.mockRejectedValueOnce(new Error('queue down'))

    await storeBlueskyPostView(database, view)
    await storeBlueskyPostView(database, view)

    expect(publish).toHaveBeenCalledTimes(2)

    vi.mocked(appViewGet).mockResolvedValue({
      uri: uriOf('3kretry'),
      versions: [
        versionView('3kretry', 'cid-v2', 'second', { editedAt }),
        versionView('3kretry', 'cid-v1', 'first')
      ]
    })
    await fillBlueskyPostVersions(database, {
      uri: uriOf('3kretry'),
      cid: 'cid-v2'
    })
    resetBlueskyPostVersionsQueueForTesting()
    await storeBlueskyPostView(database, view)
    const historyReads = vi.spyOn(database, 'getStatusEditHistory')
    await storeBlueskyPostView(database, view)

    expect(publish).toHaveBeenCalledTimes(2)
    // Once the history is seen filled, later stores do not read it again.
    expect(historyReads).not.toHaveBeenCalled()
  })

  it('queues nothing for a post that was never edited', async () => {
    await storeBlueskyPostView(
      database,
      parsed(versionView('3kplain', 'cid-v1', 'first'))
    )
    expect(publish).not.toHaveBeenCalled()
  })

  it('still stores the post when the job cannot be queued', async () => {
    publish.mockRejectedValueOnce(new Error('queue down'))
    expect(
      await storeBlueskyPostView(database, editedView('3kqueuedown'))
    ).toBe(blueskyPostId(DID, '3kqueuedown'))
  })

  it('fills the history from the AppView’s earlier versions', async () => {
    const statusId = (await storeBlueskyPostView(
      database,
      editedView('3kfill')
    )) as string
    vi.mocked(appViewGet).mockResolvedValue({
      uri: uriOf('3kfill'),
      versions: [
        versionView('3kfill', 'cid-v2', 'second', {
          editedAt: '2026-12-01T00:02:00.000Z',
          alt: 'alt two'
        }),
        versionView('3kfill', 'cid-v1', 'first', { alt: 'alt one' })
      ]
    })

    expect(
      await fillBlueskyPostVersions(database, {
        uri: uriOf('3kfill'),
        cid: 'cid-v2'
      })
    ).toBe(1)

    const status = (await database.getStatus({ statusId })) as Status
    expect(status && 'text' in status ? status.text : null).toBe(
      '<p>second</p>'
    )
    expect(status.edits).toHaveLength(1)
    expect(status.edits[0]).toMatchObject({ text: '<p>first</p>' })
    expect(status.updatedAt).toBe(Date.parse('2026-12-01T00:02:00.000Z'))
  })

  it('keeps each earlier version’s sensitivity and alt text, through the job', async () => {
    const statusId = (await storeBlueskyPostView(
      database,
      editedView('3kjob')
    )) as string
    vi.mocked(appViewGet).mockResolvedValue({
      uri: uriOf('3kjob'),
      versions: [
        versionView('3kjob', 'cid-v2', 'second', {
          editedAt: '2026-12-01T00:02:00.000Z',
          alt: 'alt two'
        }),
        versionView('3kjob', 'cid-v1', 'first', {
          alt: 'alt one',
          sensitive: true
        })
      ]
    })

    await fillBlueskyPostVersionsJob(database, {
      id: 'job',
      name: FILL_BLUESKY_POST_VERSIONS_JOB_NAME,
      data: { uri: uriOf('3kjob'), cid: 'cid-v2' }
    })

    const [revision] = await database.getStatusEditHistory({ statusId })
    expect(revision).toMatchObject({
      text: '<p>first</p>',
      sensitive: true,
      supersededAt: Date.parse('2026-12-01T00:02:00.000Z')
    })
    expect(revision.attachments?.map((attachment) => attachment.name)).toEqual([
      'alt one'
    ])
  })

  it('ignores a job without a uri and cid', async () => {
    await fillBlueskyPostVersionsJob(database, {
      id: 'job',
      name: FILL_BLUESKY_POST_VERSIONS_JOB_NAME,
      data: { uri: uriOf('3kjob') }
    })
    expect(appViewGet).not.toHaveBeenCalled()
  })

  it('dates the newest earlier version by the stored edit time, not a later one', async () => {
    const statusId = (await storeBlueskyPostView(
      database,
      editedView('3kclock')
    )) as string

    await database.addBlueskyPostVersions({
      uri: uriOf('3kclock'),
      cid: 'cid-v2',
      versions: [
        {
          text: '<p>first</p>',
          sensitive: false,
          descriptions: null,
          supersededAt: Date.parse('2026-12-01T00:05:00.000Z')
        }
      ]
    })

    const [revision] = await database.getStatusEditHistory({ statusId })
    expect(revision.supersededAt).toBe(Date.parse('2026-12-01T00:02:00.000Z'))
  })

  it('dates no older version after the stored edit time either', async () => {
    const statusId = (await storeBlueskyPostView(
      database,
      editedView('3kclock2')
    )) as string

    await database.addBlueskyPostVersions({
      uri: uriOf('3kclock2'),
      cid: 'cid-v2',
      versions: [
        {
          text: '<p>first</p>',
          sensitive: false,
          descriptions: null,
          supersededAt: Date.parse('2026-12-01T00:04:00.000Z')
        },
        {
          text: '<p>between</p>',
          sensitive: false,
          descriptions: null,
          supersededAt: Date.parse('2026-12-01T00:05:00.000Z')
        }
      ]
    })

    const revisions = await database.getStatusEditHistory({ statusId })
    expect(revisions.map((revision) => revision.supersededAt)).toEqual([
      Date.parse('2026-12-01T00:02:00.000Z'),
      Date.parse('2026-12-01T00:02:00.000Z')
    ])
  })

  it('asks the AppView nothing once the post is stored as another version', async () => {
    await storeBlueskyPostView(database, editedView('3kstale'))

    expect(
      await fillBlueskyPostVersions(database, {
        uri: uriOf('3kstale'),
        cid: 'cid-v1'
      })
    ).toBe(0)
    expect(appViewGet).not.toHaveBeenCalled()
  })
})
