import { SYNC_HOSTED_BLUESKY_PROFILE_JOB_NAME } from '@/lib/jobs/names'
import { enqueueHostedBlueskyProfileSync } from '@/lib/services/pds/profileQueue'
import { getQueue } from '@/lib/services/queue'

vi.mock('@/lib/services/queue', () => ({ getQueue: vi.fn() }))

describe('enqueueHostedBlueskyProfileSync', () => {
  const publish = vi.fn()

  beforeEach(() => {
    publish.mockReset().mockResolvedValue(undefined)
    vi.mocked(getQueue).mockReturnValue({ publish } as never)
    vi.useFakeTimers({ now: 1_700_000_000_000 })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('gives the job that turns discovery back on its own id, so a plain sync in the same millisecond does not dedupe it', async () => {
    await enqueueHostedBlueskyProfileSync({ actorId: 'actor-1' })
    await enqueueHostedBlueskyProfileSync({
      actorId: 'actor-1',
      discoveryOptedIn: true
    })

    const [plain, optIn] = publish.mock.calls.map(([job]) => job)
    expect(plain.id).not.toBe(optIn.id)
    expect(plain).toMatchObject({
      name: SYNC_HOSTED_BLUESKY_PROFILE_JOB_NAME,
      data: { actorId: 'actor-1' }
    })
    expect(plain.data).not.toHaveProperty('discoveryOptedIn')
    expect(optIn.data).toEqual({ actorId: 'actor-1', discoveryOptedIn: true })
  })

  it('leaves the flag out when discovery was not turned back on', async () => {
    await enqueueHostedBlueskyProfileSync({
      actorId: 'actor-1',
      discoveryOptedIn: false
    })
    await enqueueHostedBlueskyProfileSync({ actorId: 'actor-1' })

    const [first, second] = publish.mock.calls.map(([job]) => job)
    expect(first.data).toEqual({ actorId: 'actor-1' })
    expect(first.id).toBe(second.id)
  })
})
