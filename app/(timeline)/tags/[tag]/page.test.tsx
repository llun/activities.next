import type { ReactElement } from 'react'

import Page, { generateMetadata } from './page'

const database = {
  getStatusesByHashtag: vi.fn().mockResolvedValue([]),
  getHashtagCounter: vi.fn().mockResolvedValue(3),
  getActorSettings: vi.fn().mockResolvedValue(null),
  isFollowingTag: vi.fn().mockResolvedValue(true)
}

vi.mock('@/lib/config', () => ({
  getConfig: vi.fn(() => ({ host: 'llun.test' })),
  buildBaseURL: vi.fn((host: string) => `https://${host}`)
}))
vi.mock('@/lib/database', () => ({ getDatabase: vi.fn(() => database) }))
vi.mock('next/headers', () => ({
  headers: vi.fn().mockResolvedValue(new Headers({ host: 'llun.test' }))
}))
vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('notFound')
  })
}))
vi.mock('@/lib/services/guards/headerHost', () => ({
  headerHost: vi.fn(() => 'llun.test')
}))
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: vi.fn().mockResolvedValue(null)
}))
vi.mock('@/lib/utils/getActorFromSession', () => ({
  getActorFromSession: vi.fn().mockResolvedValue({ id: 'viewer' })
}))
vi.mock('@/lib/types/domain/actor', () => ({
  getActorProfile: vi.fn(() => ({ id: 'viewer' }))
}))
vi.mock('@/lib/services/domains/localScope', () => ({
  getVisitedLocalDomainScope: vi.fn().mockResolvedValue(null)
}))
vi.mock('@/lib/services/statuses/prepareWebStatuses', () => ({
  prepareStatusesForWeb: vi.fn(() => [])
}))
vi.mock('@/lib/services/timelines/getFilteredTimelinePage', () => ({
  getFilteredStatusPage: vi.fn(
    async ({
      fetchBatch
    }: {
      fetchBatch: (page: { limit: number }) => Promise<unknown[]>
    }) => ({
      statuses: await fetchBatch({ limit: 20 }),
      nextMaxStatusId: null
    })
  )
}))
vi.mock('./HashtagTimeline', () => ({ HashtagTimeline: () => null }))

const props = (tag: string) => ({ params: Promise.resolve({ tag }) })

describe('/tags/[tag]', () => {
  beforeEach(() => vi.clearAllMocks())

  // The App Router hands the segment over percent-encoded.
  it.each([
    ['running', 'running'],
    ['eisv%C3%B6gel', 'eisvögel'],
    ['eisvo%CC%88gel', 'eisvögel'],
    ['%E0%B8%84%E0%B9%88%E0%B8%B3', 'ค่ำ'],
    ['%E6%97%A5%E6%9C%AC%E8%AA%9E', '日本語']
  ])('opens %s as #%s', async (param, tag) => {
    const element = (await Page(props(param))) as ReactElement<{
      tag: string
      postCount: number
      isFollowing: boolean
    }>

    expect(element.props).toMatchObject({
      tag,
      postCount: 3,
      isFollowing: true,
      feedUrl: `https://llun.test/tags/${encodeURIComponent(tag)}.rss`
    })
    expect(database.getStatusesByHashtag).toHaveBeenCalledWith(
      expect.objectContaining({ hashtag: tag })
    )
    expect(database.getHashtagCounter).toHaveBeenCalledWith(
      expect.objectContaining({ hashtag: tag })
    )
    expect(database.isFollowingTag).toHaveBeenCalledWith({
      actorId: 'viewer',
      name: tag
    })

    expect(await generateMetadata(props(param))).toEqual({
      title: `#${tag}`,
      alternates: {
        types: {
          'application/rss+xml': [
            {
              url: `https://llun.test/tags/${encodeURIComponent(tag)}.rss`,
              title: `#${tag} (RSS)`
            }
          ]
        }
      }
    })
  })

  it.each(['2024', 'a-b', '%zz', '%F0%9F%8E%89', 'a'.repeat(300)])(
    'has no page for %s',
    async (param) => {
      await expect(Page(props(param))).rejects.toThrow('notFound')
      expect(await generateMetadata(props(param))).toEqual({
        title: 'Not found'
      })
    }
  )
})
