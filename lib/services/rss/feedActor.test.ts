import type { Database } from '@/lib/database/types'
import type { Actor } from '@/lib/types/domain/actor'

import { getFeedActor, hasPublicFeeds } from './feedActor'

const localActor = (overrides: Partial<Actor> = {}): Actor =>
  ({
    id: 'https://llun.social/users/river',
    type: 'Person',
    username: 'river',
    domain: 'llun.social',
    followersUrl: 'https://llun.social/users/river/followers',
    inboxUrl: 'https://llun.social/users/river/inbox',
    sharedInboxUrl: 'https://llun.social/inbox',
    followingCount: 0,
    followersCount: 0,
    statusCount: 0,
    lastStatusAt: null,
    createdAt: 0,
    updatedAt: 0,
    publicKey: 'public-key',
    privateKey: 'private-key',
    account: { id: 'account-1', email: 'river@llun.social' },
    ...overrides
  }) as Actor

describe('hasPublicFeeds', () => {
  it('offers feeds for an active local account', () => {
    expect(hasPublicFeeds(localActor())).toBe(true)
    // Silence only keeps an actor off public timelines; its profile stays.
    expect(hasPublicFeeds(localActor({ silencedAt: 1 }))).toBe(true)
  })

  it.each([
    ['a missing actor', null],
    [
      'a remote actor',
      localActor({
        id: 'https://mastodon.social/users/river',
        domain: 'mastodon.social',
        privateKey: undefined,
        account: undefined
      })
    ],
    [
      'a hosted Bluesky actor',
      localActor({ id: 'https://bsky.app/profile/did:plc:abc' })
    ],
    [
      'the federation signing actor',
      localActor({
        type: 'Application',
        username: '__instance__',
        account: undefined
      })
    ],
    ['a suspended actor', localActor({ suspendedAt: 1 })],
    [
      'a disabled account',
      localActor({
        account: { id: 'a', email: 'e', disabledAt: 1 } as Actor['account']
      })
    ],
    [
      'an unconfirmed account',
      localActor({
        account: {
          id: 'a',
          email: 'e',
          verificationCode: 'code',
          emailVerified: false
        } as Actor['account']
      })
    ],
    [
      'an actor scheduled for deletion',
      localActor({ deletionStatus: 'scheduled' })
    ],
    ['an actor being deleted', localActor({ deletionStatus: 'deleting' })],
    [
      'an actor that moved away',
      localActor({ movedTo: 'https://elsewhere.example/users/river' })
    ]
  ])('offers none for %s', (_label, actor) => {
    expect(hasPublicFeeds(actor)).toBe(false)
  })
})

describe('getFeedActor', () => {
  const getActorFromUsername = vi.fn()
  const database = { getActorFromUsername } as unknown as Database

  beforeEach(() => {
    getActorFromUsername.mockReset()
  })

  it('resolves the username on the requested domain', async () => {
    getActorFromUsername.mockResolvedValue(localActor())

    await expect(
      getFeedActor(database, { username: 'River', domain: 'llun.social' })
    ).resolves.toMatchObject({ id: 'https://llun.social/users/river' })
    expect(getActorFromUsername).toHaveBeenCalledWith({
      username: 'River',
      domain: 'llun.social'
    })
  })

  it('answers null for an actor without feeds', async () => {
    getActorFromUsername.mockResolvedValue(localActor({ suspendedAt: 1 }))

    await expect(
      getFeedActor(database, { username: 'river', domain: 'llun.social' })
    ).resolves.toBeNull()
  })

  it('never resolves a reserved signing-actor name', async () => {
    getActorFromUsername.mockResolvedValue(localActor())

    await expect(
      getFeedActor(database, {
        username: '__INSTANCE__',
        domain: 'llun.social'
      })
    ).resolves.toBeNull()
    expect(getActorFromUsername).not.toHaveBeenCalled()
  })
})
