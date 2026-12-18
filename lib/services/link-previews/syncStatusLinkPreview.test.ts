import { Database } from '@/lib/database/types'
import { FETCH_LINK_PREVIEW_JOB_NAME } from '@/lib/jobs/names'
import { fetchLinkPreviewInline } from '@/lib/services/link-previews/fetchLinkPreview'
import { syncStatusLinkPreview } from '@/lib/services/link-previews/syncStatusLinkPreview'
import { LinkPreviewRecord } from '@/lib/types/database/operations'
import { Status } from '@/lib/types/domain/status'
import { getHashFromString } from '@/lib/utils/getHashFromString'

const publish = vi.fn()
const runsInline = { value: false }

vi.mock('@/lib/services/link-previews/fetchLinkPreview', () => ({
  fetchLinkPreviewInline: vi.fn()
}))

vi.mock('@/lib/services/queue', () => ({
  getQueue: () => ({
    get runsInline() {
      return runsInline.value
    },
    publish,
    handle: vi.fn()
  })
}))

const resolvedSettings = {
  network: { linkPreviews: true }
}

vi.mock('@/lib/services/serverSettings', () => ({
  getResolvedServerSettings: vi.fn(async () => resolvedSettings)
}))

const deleteStatusLinkPreview = vi.fn()
// `resolveStatusPreviewUrl` looks the quoted status up to exclude its web URL
// as well as its ActivityPub id. Without this the quote test below throws,
// syncStatusLinkPreview swallows it, and "publish was not called" passes for
// entirely the wrong reason.
const getStatus = vi.fn().mockResolvedValue(null)
// `resolveStatusPreviewUrl` reads the status's tags back from the database
// rather than trusting the object it was handed, because the remote ingest path
// passes one whose tags have not been written yet. Same trap as `getStatus`
// above: leave it out and every "publish was called" assertion here fails, or
// worse, a "was not called" one passes for the wrong reason.
const getTags = vi.fn().mockResolvedValue([])
const getStatusLinkPreviews = vi.fn().mockResolvedValue(new Map())
const linkStatusLinkPreview = vi.fn().mockResolvedValue(undefined)
const mockedFetchInline = vi.mocked(fetchLinkPreviewInline)
const database = {
  deleteStatusLinkPreview,
  getStatus,
  getTags,
  getStatusLinkPreviews,
  linkStatusLinkPreview
} as unknown as Database

const makePreviewRecord = (
  overrides: Partial<LinkPreviewRecord> = {}
): LinkPreviewRecord => ({
  urlHash: getHashFromString('https://example.com/article'),
  url: 'https://example.com/article',
  type: 'link',
  title: 'Example Article',
  description: 'Summary',
  siteName: 'Example',
  authorName: null,
  authorUrl: null,
  fediverseCreator: null,
  imageUrl: 'https://cdn.example.com/card.jpg',
  imageWidth: 1200,
  imageHeight: 630,
  publishedAt: null,
  fetchStatus: 'completed',
  error: null,
  createdAt: 1_000,
  updatedAt: 1_000,
  ...overrides
})

const makeStatus = (overrides: Partial<Status> = {}): Status =>
  ({
    id: 'https://llun.test/users/me/statuses/1',
    type: 'Note',
    actorId: 'https://llun.test/users/me',
    isLocalActor: true,
    text: 'Read https://example.com/article today',
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides
  }) as unknown as Status

describe('syncStatusLinkPreview', () => {
  beforeEach(() => {
    publish.mockReset()
    deleteStatusLinkPreview.mockReset()
    getStatus.mockReset()
    getStatus.mockResolvedValue(null)
    getStatusLinkPreviews.mockReset()
    getStatusLinkPreviews.mockResolvedValue(new Map())
    linkStatusLinkPreview.mockReset()
    mockedFetchInline.mockReset()
    mockedFetchInline.mockResolvedValue({
      record: null,
      fromCache: false,
      timedOut: true
    })
    runsInline.value = false
    resolvedSettings.network.linkPreviews = true
  })

  it('enqueues a fetch for the first link in a local status', async () => {
    await syncStatusLinkPreview({ database, status: makeStatus() })

    expect(publish).toHaveBeenCalledTimes(1)
    expect(publish.mock.calls[0][0]).toMatchObject({
      name: FETCH_LINK_PREVIEW_JOB_NAME,
      data: {
        statusId: 'https://llun.test/users/me/statuses/1',
        url: 'https://example.com/article'
      }
    })
  })

  it('enqueues a fetch for a link in a remote status body', async () => {
    await syncStatusLinkPreview({
      database,
      status: makeStatus({
        isLocalActor: false,
        text: '<p>See <a href="https://example.com/remote">this</a></p>'
      })
    })

    expect(publish.mock.calls[0][0]).toMatchObject({
      data: { url: 'https://example.com/remote' }
    })
  })

  it('does not enqueue anything for a status with no link', async () => {
    await syncStatusLinkPreview({
      database,
      status: makeStatus({ text: 'Just some words' })
    })

    expect(publish).not.toHaveBeenCalled()
  })

  it('does not enqueue when the instance has link previews turned off', async () => {
    resolvedSettings.network.linkPreviews = false

    await syncStatusLinkPreview({ database, status: makeStatus() })

    expect(publish).not.toHaveBeenCalled()
  })

  it('skips the url of the quoted status so the quote card is not duplicated', async () => {
    await syncStatusLinkPreview({
      database,
      status: makeStatus({
        text: 'Look https://remote.example/users/a/statuses/9',
        quote: {
          quotedStatusId: 'https://remote.example/users/a/statuses/9',
          state: 'accepted'
        }
      })
    })

    expect(publish).not.toHaveBeenCalled()
  })

  it('drops an existing card when an edit removed the last link', async () => {
    await syncStatusLinkPreview({
      database,
      status: makeStatus({ text: 'No links any more' })
    })

    expect(deleteStatusLinkPreview).toHaveBeenCalledWith({
      statusId: 'https://llun.test/users/me/statuses/1'
    })
  })

  describe('a card that no longer matches the post', () => {
    // The `!url` cleanup only covered an edit that removed the LAST link. An
    // edit that swapped one link for another left the old card attached, and
    // with fetching turned off nothing ever replaced it — so the post rendered
    // a full-width card for a page it no longer mentions, permanently.
    it('drops a card whose url the edit replaced, even with fetching off', async () => {
      resolvedSettings.network.linkPreviews = false
      getStatusLinkPreviews.mockResolvedValue(
        new Map([
          [
            'https://llun.test/users/me/statuses/1',
            { urlHash: getHashFromString('https://example.com/old') }
          ]
        ])
      )

      await syncStatusLinkPreview({
        database,
        status: makeStatus({ text: 'Now https://example.com/new' })
      })

      expect(deleteStatusLinkPreview).toHaveBeenCalledWith({
        statusId: 'https://llun.test/users/me/statuses/1'
      })
      expect(publish).not.toHaveBeenCalled()
    })

    // The stored card's `url` is where the content came from AFTER redirects,
    // while `urlHash` keys the url the post actually links. Comparing the
    // former would drop a good card on every edit for any shortened or
    // redirecting link — this pins that the comparison uses the hash.
    it('keeps the card of a redirecting link, whose stored url differs', async () => {
      getStatusLinkPreviews.mockResolvedValue(
        new Map([
          [
            'https://llun.test/users/me/statuses/1',
            {
              urlHash: getHashFromString('https://example.com/article'),
              url: 'https://final-destination.example/the-real-article'
            }
          ]
        ])
      )

      await syncStatusLinkPreview({ database, status: makeStatus() })

      expect(deleteStatusLinkPreview).not.toHaveBeenCalled()
    })

    it('keeps a card whose url the edit did not change', async () => {
      getStatusLinkPreviews.mockResolvedValue(
        new Map([
          [
            'https://llun.test/users/me/statuses/1',
            { urlHash: getHashFromString('https://example.com/article') }
          ]
        ])
      )

      await syncStatusLinkPreview({ database, status: makeStatus() })

      expect(deleteStatusLinkPreview).not.toHaveBeenCalled()
    })
  })

  it('ignores an Announce, whose card belongs to the original status', async () => {
    await syncStatusLinkPreview({
      database,
      status: {
        id: 'https://llun.test/users/me/statuses/2',
        type: 'Announce',
        actorId: 'https://llun.test/users/me',
        originalStatus: makeStatus()
      } as unknown as Status
    })

    expect(publish).not.toHaveBeenCalled()
  })

  it('delays a remote fetch so many servers do not stampede one link', async () => {
    await syncStatusLinkPreview({
      database,
      status: makeStatus({
        isLocalActor: false,
        text: '<p><a href="https://example.com/popular">x</a></p>'
      })
    })

    const message = publish.mock.calls[0][0]
    expect(message.delaySeconds).toBeGreaterThan(0)
    expect(message.delaySeconds).toBeLessThanOrEqual(60)
  })

  it('does not delay a local post, whose author is waiting for the card', async () => {
    await syncStatusLinkPreview({ database, status: makeStatus() })

    expect(publish.mock.calls[0][0].delaySeconds).toBeUndefined()
  })

  it('never delays when the queue runs jobs inline, which drops delayed messages', async () => {
    runsInline.value = true

    await syncStatusLinkPreview({
      database,
      status: makeStatus({
        isLocalActor: false,
        text: '<p><a href="https://example.com/popular">x</a></p>'
      })
    })

    expect(publish.mock.calls[0][0].delaySeconds).toBeUndefined()
  })

  it('never throws when the queue rejects, so posting is not broken by it', async () => {
    publish.mockRejectedValue(new Error('queue down'))

    await expect(
      syncStatusLinkPreview({ database, status: makeStatus() })
    ).resolves.toEqual({ linkPreview: null, pending: false })
  })

  it('never throws when reading settings fails', async () => {
    const { getResolvedServerSettings } = await vi.importMock<
      typeof import('@/lib/services/serverSettings')
    >('@/lib/services/serverSettings')
    vi.mocked(getResolvedServerSettings).mockRejectedValueOnce(
      new Error('settings down')
    )

    await expect(
      syncStatusLinkPreview({ database, status: makeStatus() })
    ).resolves.toEqual({ linkPreview: null, pending: false })
    expect(publish).not.toHaveBeenCalled()
  })

  it('gives the same status and url a stable job id so redeliveries dedupe', async () => {
    await syncStatusLinkPreview({ database, status: makeStatus() })
    const firstId = publish.mock.calls[0][0].id

    publish.mockReset()
    await syncStatusLinkPreview({ database, status: makeStatus() })

    expect(publish.mock.calls[0][0].id).toBe(firstId)
  })

  it('gives a different job id when an edit points at a different url', async () => {
    await syncStatusLinkPreview({ database, status: makeStatus() })
    const firstId = publish.mock.calls[0][0].id

    publish.mockReset()
    await syncStatusLinkPreview({
      database,
      status: makeStatus({ text: 'Now https://example.com/other' })
    })

    expect(publish.mock.calls[0][0].id).not.toBe(firstId)
  })

  it('enqueues work again when returning to a previous URL (URL A -> B -> A sequence) while preserving redelivery stability', async () => {
    // 1. Initial status with URL A at revision 1000
    const statusRev1 = makeStatus({
      updatedAt: 1_000,
      text: 'First version https://example.com/url-a'
    })
    await syncStatusLinkPreview({ database, status: statusRev1 })
    const jobA1Id = publish.mock.calls[0][0].id

    // Redelivery of revision 1 produces stable id
    publish.mockReset()
    await syncStatusLinkPreview({ database, status: statusRev1 })
    expect(publish.mock.calls[0][0].id).toBe(jobA1Id)

    // 2. Status edited to URL B at revision 2000
    publish.mockReset()
    const statusRev2 = makeStatus({
      updatedAt: 2_000,
      text: 'Second version https://example.com/url-b'
    })
    await syncStatusLinkPreview({ database, status: statusRev2 })
    const jobBId = publish.mock.calls[0][0].id
    expect(jobBId).not.toBe(jobA1Id)

    // 3. Status edited BACK to URL A at revision 3000
    publish.mockReset()
    const statusRev3 = makeStatus({
      updatedAt: 3_000,
      text: 'Third version back to https://example.com/url-a'
    })
    await syncStatusLinkPreview({ database, status: statusRev3 })
    const jobA2Id = publish.mock.calls[0][0].id

    // Job ID for URL A at revision 3 must NOT collide with revision 1, so it can enqueue again
    expect(jobA2Id).not.toBe(jobA1Id)
    expect(jobA2Id).not.toBe(jobBId)

    // Redelivery of revision 3 is stable
    publish.mockReset()
    await syncStatusLinkPreview({ database, status: statusRev3 })
    expect(publish.mock.calls[0][0].id).toBe(jobA2Id)
  })

  describe('inline link preview resolution', () => {
    it('re-verifies status and links a cache hit immediately without enqueueing', async () => {
      const status = makeStatus()
      const record = makePreviewRecord()
      mockedFetchInline.mockResolvedValueOnce({
        record,
        fromCache: true,
        timedOut: false
      })
      getStatus.mockResolvedValueOnce(status)

      const result = await syncStatusLinkPreview({
        database,
        status
      })

      expect(getStatus).toHaveBeenCalledWith({
        statusId: status.id,
        withReplies: false
      })
      expect(linkStatusLinkPreview).toHaveBeenCalledWith({
        statusId: 'https://llun.test/users/me/statuses/1',
        urlHash: record.urlHash
      })
      expect(publish).not.toHaveBeenCalled()
      expect(result).toEqual({
        linkPreview: {
          url: record.url,
          title: record.title,
          description: record.description,
          type: record.type,
          siteName: record.siteName,
          authorName: null,
          authorUrl: null,
          imageUrl: record.imageUrl,
          imageWidth: record.imageWidth,
          imageHeight: record.imageHeight,
          publishedAt: null,
          authors: []
        },
        pending: false
      })
    })

    it('skips linking on a cache hit when the status was edited or deleted concurrently', async () => {
      const status = makeStatus()
      const record = makePreviewRecord()
      mockedFetchInline.mockResolvedValueOnce({
        record,
        fromCache: true,
        timedOut: false
      })
      getStatus.mockResolvedValueOnce(
        makeStatus({ text: 'Edited to remove the link' })
      )

      const result = await syncStatusLinkPreview({ database, status })

      expect(linkStatusLinkPreview).not.toHaveBeenCalled()
      expect(publish).not.toHaveBeenCalled()
      expect(result).toEqual({ linkPreview: null, pending: false })
    })

    it('re-verifies current status URL after an inline HTTP fetch before linking', async () => {
      const status = makeStatus()
      const record = makePreviewRecord()
      mockedFetchInline.mockResolvedValueOnce({
        record,
        fromCache: false,
        timedOut: false
      })
      getStatus.mockResolvedValueOnce(status)

      const result = await syncStatusLinkPreview({ database, status })

      expect(getStatus).toHaveBeenCalledWith({
        statusId: status.id,
        withReplies: false
      })
      expect(linkStatusLinkPreview).toHaveBeenCalledWith({
        statusId: status.id,
        urlHash: record.urlHash
      })
      expect(publish).not.toHaveBeenCalled()
      expect(result.pending).toBe(false)
      expect(result.linkPreview?.title).toBe('Example Article')
    })

    it('skips linking when status was edited or deleted mid-fetch', async () => {
      const status = makeStatus()
      const record = makePreviewRecord()
      mockedFetchInline.mockResolvedValueOnce({
        record,
        fromCache: false,
        timedOut: false
      })
      getStatus.mockResolvedValueOnce(
        makeStatus({ text: 'Edited to https://example.com/different' })
      )

      const result = await syncStatusLinkPreview({ database, status })

      expect(linkStatusLinkPreview).not.toHaveBeenCalled()
      expect(publish).not.toHaveBeenCalled()
      expect(result).toEqual({ linkPreview: null, pending: false })
    })

    it('skips enqueueing when inline fetch hit negative cache or failed in budget', async () => {
      mockedFetchInline.mockResolvedValueOnce({
        record: null,
        fromCache: false,
        timedOut: false
      })

      const result = await syncStatusLinkPreview({
        database,
        status: makeStatus()
      })

      expect(linkStatusLinkPreview).not.toHaveBeenCalled()
      expect(publish).not.toHaveBeenCalled()
      expect(result).toEqual({ linkPreview: null, pending: false })
    })

    it('links preserved expired card and schedules refresh when inline refresh times out', async () => {
      const status = makeStatus()
      const record = makePreviewRecord()
      mockedFetchInline.mockResolvedValueOnce({
        record,
        fromCache: false,
        timedOut: true
      })
      getStatus.mockResolvedValueOnce(status)

      const result = await syncStatusLinkPreview({ database, status })

      expect(linkStatusLinkPreview).toHaveBeenCalledWith({
        statusId: status.id,
        urlHash: record.urlHash
      })
      expect(publish).toHaveBeenCalledTimes(1)
      expect(result).toEqual({
        linkPreview: expect.objectContaining({ title: 'Example Article' }),
        pending: false
      })
    })

    it('returns an existing matching completed card when fetching is turned off', async () => {
      resolvedSettings.network.linkPreviews = false
      const record = makePreviewRecord()
      getStatusLinkPreviews.mockResolvedValueOnce(
        new Map([['https://llun.test/users/me/statuses/1', record]])
      )

      const result = await syncStatusLinkPreview({
        database,
        status: makeStatus()
      })

      expect(mockedFetchInline).not.toHaveBeenCalled()
      expect(result).toEqual({
        linkPreview: expect.objectContaining({ title: 'Example Article' }),
        pending: false
      })
    })

    it('reads back the linked card after inline queue execution', async () => {
      runsInline.value = true
      const status = makeStatus()
      const record = makePreviewRecord()
      getStatusLinkPreviews
        .mockResolvedValueOnce(new Map())
        .mockResolvedValueOnce(new Map([[status.id, record]]))

      const result = await syncStatusLinkPreview({ database, status })

      expect(mockedFetchInline).not.toHaveBeenCalled()
      expect(publish).toHaveBeenCalledTimes(1)
      expect(result).toEqual({
        linkPreview: expect.objectContaining({ title: 'Example Article' }),
        pending: false
      })
    })
  })
})
