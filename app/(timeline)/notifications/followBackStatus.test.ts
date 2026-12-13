import { resolveFollowBackStatus } from './followBackStatus'

const makeDatabase = ({
  follow = null,
  blueskyFollow = null
}: {
  follow?: { status: string } | null
  blueskyFollow?: object | null
} = {}) => ({
  getAcceptedOrRequestedFollow: vi.fn().mockResolvedValue(follow),
  getBlueskyFollow: vi.fn().mockResolvedValue(blueskyFollow)
})

describe('resolveFollowBackStatus', () => {
  const viewer = 'https://llun.test/users/viewer'

  it('reads the follows table for a fediverse follower', async () => {
    const database = makeDatabase({ follow: { status: 'Accepted' } })
    await expect(
      resolveFollowBackStatus(
        database as never,
        viewer,
        'https://remote.test/users/alice'
      )
    ).resolves.toBe('following')
    expect(database.getBlueskyFollow).not.toHaveBeenCalled()
  })

  it('says requested for a pending follow, else not following', async () => {
    await expect(
      resolveFollowBackStatus(
        makeDatabase({ follow: { status: 'Requested' } }) as never,
        viewer,
        'https://remote.test/users/alice'
      )
    ).resolves.toBe('requested')
    await expect(
      resolveFollowBackStatus(
        makeDatabase() as never,
        viewer,
        'https://remote.test/users/alice'
      )
    ).resolves.toBe('not_following')
  })

  it('reads bluesky_follows for a Bluesky follower', async () => {
    const source = 'https://bsky.app/profile/did:plc:alice'
    const database = makeDatabase({ blueskyFollow: { targetActorId: source } })
    await expect(
      resolveFollowBackStatus(database as never, viewer, source)
    ).resolves.toBe('following')
    expect(database.getBlueskyFollow).toHaveBeenCalledWith({
      actorId: viewer,
      targetActorId: source
    })
    expect(database.getAcceptedOrRequestedFollow).not.toHaveBeenCalled()
    await expect(
      resolveFollowBackStatus(makeDatabase() as never, viewer, source)
    ).resolves.toBe('not_following')
  })
})
