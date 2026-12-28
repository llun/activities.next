import type { Actor } from '@/lib/types/domain/actor'

import { getProfileFitnessFeedUrl } from './profileFeed'

const mockDatabase = vi.hoisted(() => ({ getActorHasFitnessData: vi.fn() }))
const mockGetFeedActor = vi.hoisted(() => vi.fn())

vi.mock('@/lib/database', () => ({ getDatabase: () => mockDatabase }))
vi.mock('@/lib/config', () => ({
  buildBaseURL: (host: string) => `https://${host}`
}))
vi.mock('@/lib/services/rss/feedActor', () => ({
  getFeedActor: mockGetFeedActor
}))

describe('getProfileFitnessFeedUrl', () => {
  const river = {
    id: 'https://llun.test/users/river',
    username: 'river',
    domain: 'llun.test'
  } as Actor

  beforeEach(() => {
    vi.clearAllMocks()
    mockGetFeedActor.mockResolvedValue(river)
    mockDatabase.getActorHasFitnessData.mockResolvedValue(true)
  })

  it('is the feed of a profile with activities everyone may read', async () => {
    expect(await getProfileFitnessFeedUrl('river', 'llun.test')).toBe(
      'https://llun.test/@river/fitness.rss'
    )
    expect(mockDatabase.getActorHasFitnessData).toHaveBeenCalledWith({
      actorId: river.id,
      publicOnly: true
    })
  })

  it('is null without a public feed, with the tab hidden or nothing public', async () => {
    mockGetFeedActor.mockResolvedValue(null)
    expect(await getProfileFitnessFeedUrl('river', 'llun.test')).toBeNull()

    mockGetFeedActor.mockResolvedValue({ ...river, showFitness: false })
    expect(await getProfileFitnessFeedUrl('river', 'llun.test')).toBeNull()

    mockGetFeedActor.mockResolvedValue(river)
    mockDatabase.getActorHasFitnessData.mockResolvedValue(false)
    expect(await getProfileFitnessFeedUrl('river', 'llun.test')).toBeNull()
  })
})
