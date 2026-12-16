import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { FILL_BLUESKY_POST_VERSIONS_JOB_NAME } from '@/lib/jobs/names'
import { BlueskyRequestError } from '@/lib/services/bluesky/agent'
import { appViewGet } from '@/lib/services/bluesky/appview'
import {
  earlierBlueskyPostVersions,
  fillBlueskyPostVersions,
  getBlueskyPostVersions
} from '@/lib/services/bluesky/postVersions'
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
vi.mock('@/lib/services/queue', () => ({
  getQueue: () => ({ publish })
}))

const DID = 'did:plc:versionsauthorabcdefghij'
const uriOf = (rkey: string) => `at://${DID}/app.bsky.feed.post/${rkey}`

// One version of a post as getPostVersions shows it: `editedAt` is absent on
// the original, and `indexedAt` is always the original's.
const versionView = (
  rkey: string,
  cid: string,
  text: string,
  { editedAt, alt }: { editedAt?: string; alt?: string } = {}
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
  ...(editedAt ? { editedAt } : null)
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

  it('reads the versions of the post from the AppView, dropping views of any other post', async () => {
    vi.mocked(appViewGet).mockResolvedValue({
      uri: uriOf('3kread'),
      versions: [
        versionView('3kread', 'cid-v2', 'second', {
          editedAt: '2026-12-01T00:02:00.000Z'
        }),
        versionView('3kother', 'cid-x', 'someone else'),
        { uri: uriOf('3kread') },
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
  })

  const editedView = (rkey: string) =>
    parsed(
      versionView(rkey, 'cid-v2', 'second', {
        editedAt: '2026-12-01T00:02:00.000Z',
        alt: 'alt two'
      })
    )

  it('queues the earlier versions once, when the post is first stored', async () => {
    const view = editedView('3kqueue')

    await storeBlueskyPostView(database, view)
    await storeBlueskyPostView(database, view)

    expect(publish).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        name: FILL_BLUESKY_POST_VERSIONS_JOB_NAME,
        data: { uri: uriOf('3kqueue'), cid: 'cid-v2' }
      })
    )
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
