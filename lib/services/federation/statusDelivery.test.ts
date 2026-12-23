import { getActorPerson } from '@/lib/activities/getActorPerson'
import { Database } from '@/lib/database/types'
import { Actor } from '@/lib/types/domain/actor'
import { Status } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

import {
  getExplicitRecipientInboxes,
  getFederatedStatusDeliveryInboxes
} from './statusDelivery'

vi.mock('@/lib/activities/getActorPerson', () => ({
  getActorPerson: vi.fn()
}))

const makeActor = (id: string, overrides: Partial<Actor> = {}): Actor => ({
  id,
  type: 'Person',
  username: id.split('/').pop() ?? 'user',
  domain: new URL(id).host,
  name: 'Test User',
  summary: '',
  followersUrl: `${id}/followers`,
  inboxUrl: `${id}/inbox`,
  sharedInboxUrl: `https://${new URL(id).host}/inbox`,
  followingCount: 0,
  followersCount: 0,
  statusCount: 0,
  lastStatusAt: null,
  createdAt: 0,
  publicKey: 'public-key',
  updatedAt: 0,
  ...overrides
})

const makeStatus = (overrides: Partial<Status>): Status =>
  ({
    id: 'https://local.test/users/alice/statuses/1',
    actorId: 'https://local.test/users/alice',
    actor: null,
    type: 'Note',
    url: 'https://local.test/users/alice/statuses/1',
    text: 'hello',
    summary: null,
    to: [],
    cc: [],
    edits: [],
    reply: '',
    replies: [],
    actorAnnounceStatusId: null,
    isActorLiked: false,
    isActorBookmarked: false,
    totalLikes: 0,
    totalShares: 0,
    attachments: [],
    tags: [],
    isLocalActor: true,
    createdAt: 0,
    updatedAt: 0,
    ...overrides
  }) as Status

const makeDatabase = (overrides: Partial<Database>): Database =>
  ({
    getActorsFromIds: vi.fn().mockResolvedValue([]),
    getFollowersInbox: vi.fn().mockResolvedValue([]),
    getAcceptedRelays: vi.fn().mockResolvedValue([]),
    getDomainBlocksForDomains: vi.fn().mockResolvedValue({}),
    // Read by federation policy; an unreadable settings table fails closed.
    getAllServerSettings: vi.fn().mockResolvedValue([]),
    getDomainAllowsForDomains: vi.fn().mockResolvedValue({}),
    getFederationSigningActor: vi.fn().mockResolvedValue(null),
    ...overrides
  }) as Database

describe('getFederatedStatusDeliveryInboxes', () => {
  beforeEach(() => {
    vi.mocked(getActorPerson).mockResolvedValue(null)
  })

  it('forwards public statuses to accepted relay inboxes', async () => {
    const currentActor = makeActor('https://local.test/users/alice', {
      privateKey: 'private-key'
    })
    const database = makeDatabase({
      getAcceptedRelays: vi.fn().mockResolvedValue([
        {
          id: 'r1',
          inboxUrl: 'https://relay.example/inbox',
          state: 'accepted'
        }
      ])
    })

    const inboxes = await getFederatedStatusDeliveryInboxes({
      database,
      currentActor,
      status: makeStatus({ to: [ACTIVITY_STREAM_PUBLIC] })
    })

    expect(inboxes).toContain('https://relay.example/inbox')
  })

  it('does not forward unlisted statuses to relays', async () => {
    const currentActor = makeActor('https://local.test/users/alice', {
      privateKey: 'private-key'
    })
    const database = makeDatabase({
      getAcceptedRelays: vi.fn().mockResolvedValue([
        {
          id: 'r1',
          inboxUrl: 'https://relay.example/inbox',
          state: 'accepted'
        }
      ]),
      getFollowersInbox: vi
        .fn()
        .mockResolvedValue(['https://remote.test/inbox'])
    })

    const inboxes = await getFederatedStatusDeliveryInboxes({
      database,
      currentActor,
      status: makeStatus({
        to: [`${currentActor.id}/followers`],
        cc: [ACTIVITY_STREAM_PUBLIC]
      })
    })

    // Followers still receive it; relays do not.
    expect(inboxes).toContain('https://remote.test/inbox')
    expect(inboxes).not.toContain('https://relay.example/inbox')
  })

  it('does not forward non-public statuses to relays', async () => {
    const currentActor = makeActor('https://local.test/users/alice', {
      privateKey: 'private-key'
    })
    const remoteActor = makeActor('https://remote.test/users/bob')
    const getAcceptedRelays = vi
      .fn()
      .mockResolvedValue([
        { id: 'r1', inboxUrl: 'https://relay.example/inbox', state: 'accepted' }
      ])
    const database = makeDatabase({
      getAcceptedRelays,
      getActorsFromIds: vi.fn(async ({ ids }) =>
        ids.includes(remoteActor.id) ? [remoteActor] : []
      )
    })

    const inboxes = await getFederatedStatusDeliveryInboxes({
      database,
      currentActor,
      status: makeStatus({ to: [remoteActor.id] })
    })

    expect(inboxes).not.toContain('https://relay.example/inbox')
    expect(getAcceptedRelays).not.toHaveBeenCalled()
  })

  it('delivers direct statuses only to explicit remote recipients', async () => {
    const currentActor = makeActor('https://local.test/users/alice', {
      privateKey: 'private-key'
    })
    const remoteActor = makeActor('https://remote.test/users/bob')
    const localRecipient = makeActor('https://local.test/users/carol', {
      privateKey: 'private-key'
    })
    const database = makeDatabase({
      getActorsFromIds: vi.fn(async ({ ids }: { ids: string[] }) => {
        return ids
          .map((id) => {
            if (id === remoteActor.id) return remoteActor
            if (id === localRecipient.id) return localRecipient
            return null
          })
          .filter((actor): actor is Actor => actor !== null)
      })
    })

    const inboxes = await getFederatedStatusDeliveryInboxes({
      database,
      currentActor,
      status: makeStatus({
        to: [currentActor.id, remoteActor.id, localRecipient.id]
      })
    })

    expect(inboxes).toEqual([remoteActor.sharedInboxUrl])
    expect(database.getFollowersInbox).not.toHaveBeenCalled()
  })

  it('loads explicit recipient actors in one database query', async () => {
    const currentActor = makeActor('https://local.test/users/alice', {
      privateKey: 'private-key'
    })
    const actorIds = Array.from(
      { length: 10 },
      (_, index) => `https://remote-${index}.test/users/bob`
    )
    const database = makeDatabase({
      getActorsFromIds: vi.fn(async ({ ids }) => ids.map(makeActor))
    })

    await getFederatedStatusDeliveryInboxes({
      database,
      currentActor,
      status: makeStatus({ to: actorIds })
    })

    expect(database.getActorsFromIds).toHaveBeenCalledTimes(1)
    expect(database.getActorsFromIds).toHaveBeenCalledWith({ ids: actorIds })
    expect(getActorPerson).not.toHaveBeenCalled()
  })

  it('signs the profile lookup of a never-seen recipient with the federation signer', async () => {
    const currentActor = makeActor('https://local.test/users/alice', {
      privateKey: 'private-key'
    })
    const signer = makeActor('https://local.test/actor', {
      privateKey: 'signer-key'
    })
    const unknownId = 'https://gts.test/users/bob'
    const database = makeDatabase({
      getPaidDomainNames: vi.fn().mockResolvedValue([]),
      getFederationSigningActor: vi.fn().mockResolvedValue(signer)
    })
    vi.mocked(getActorPerson).mockResolvedValue({
      id: unknownId,
      type: 'Person',
      inbox: `${unknownId}/inbox`
    } as never)

    const inboxes = await getFederatedStatusDeliveryInboxes({
      database,
      currentActor,
      status: makeStatus({ to: [unknownId] })
    })

    expect(getActorPerson).toHaveBeenCalledWith({
      actorId: unknownId,
      signingActor: signer
    })
    expect(inboxes).toEqual([`${unknownId}/inbox`])
  })

  it('never looks up or delivers to a Bluesky recipient', async () => {
    const currentActor = makeActor('https://local.test/users/alice', {
      privateKey: 'private-key'
    })
    const stored = makeActor('https://bsky.app/profile/did:plc:abc')
    const missing = 'https://bsky.app/profile/did:plc:def'
    const database = makeDatabase({
      getActorsFromIds: vi.fn().mockResolvedValue([stored])
    })

    const inboxes = await getFederatedStatusDeliveryInboxes({
      database,
      currentActor,
      status: makeStatus({ to: [stored.id, missing] })
    })

    expect(getActorPerson).not.toHaveBeenCalled()
    expect(inboxes).toEqual([])
  })

  it('does not look up a never-seen recipient on a suspended domain', async () => {
    const currentActor = makeActor('https://local.test/users/alice', {
      privateKey: 'private-key'
    })
    const blockedId = 'https://blocked.test/users/mallory'
    const database = makeDatabase({
      getDomainBlocksForDomains: vi.fn().mockResolvedValue({
        'blocked.test': {
          id: 'block-1',
          domain: 'blocked.test',
          type: 'block',
          severity: 'suspend',
          rejectMedia: false,
          rejectReports: false,
          privateComment: null,
          publicComment: null,
          obfuscate: false,
          source: null,
          createdAt: 0,
          updatedAt: 0
        }
      })
    })

    const inboxes = await getFederatedStatusDeliveryInboxes({
      database,
      currentActor,
      status: makeStatus({ to: [blockedId] })
    })

    // Policy runs before the signed fetch, so the blocked host never sees an
    // instance-signed request.
    expect(getActorPerson).not.toHaveBeenCalled()
    expect(inboxes).toEqual([])
  })

  it('does not resolve the federation signer when every recipient is cached', async () => {
    const currentActor = makeActor('https://local.test/users/alice', {
      privateKey: 'private-key'
    })
    const remoteActor = makeActor('https://remote.test/users/bob')
    const database = makeDatabase({
      getActorsFromIds: vi.fn().mockResolvedValue([remoteActor])
    })

    await getFederatedStatusDeliveryInboxes({
      database,
      currentActor,
      status: makeStatus({ to: [remoteActor.id] })
    })

    expect(database.getFederationSigningActor).not.toHaveBeenCalled()
  })

  it('bounds explicit recipient remote profile lookups', async () => {
    const currentActor = makeActor('https://local.test/users/alice', {
      privateKey: 'private-key'
    })
    const actorIds = Array.from(
      { length: 10 },
      (_, index) => `https://remote-${index}.test/users/bob`
    )
    let activeLookups = 0
    let maxActiveLookups = 0
    const database = makeDatabase({
      getActorsFromIds: vi.fn().mockResolvedValue([])
    })
    vi.mocked(getActorPerson).mockImplementation(async ({ actorId }) => {
      activeLookups += 1
      maxActiveLookups = Math.max(maxActiveLookups, activeLookups)
      await new Promise((resolve) => setTimeout(resolve, 1))
      activeLookups -= 1
      return {
        id: actorId,
        type: 'Person',
        inbox: `${actorId}/inbox`,
        endpoints: {
          sharedInbox: `https://${new URL(actorId).host}/inbox`
        }
      } as never
    })

    await getFederatedStatusDeliveryInboxes({
      database,
      currentActor,
      status: makeStatus({ to: actorIds })
    })

    expect(maxActiveLookups).toBeLessThanOrEqual(8)
  })

  it('delivers to inboxes of remote accounts that interacted with the status when statusId is provided', async () => {
    const currentActor = makeActor('https://local.test/users/alice', {
      privateKey: 'private-key'
    })
    const liker = makeActor('https://remote-like.test/users/bob')
    const reblogger = makeActor('https://remote-reblog.test/users/carol')
    const replier = makeActor('https://remote-reply.test/users/dave')
    const quoter = makeActor('https://remote-quote.test/users/eve')
    const statusId = 'https://local.test/users/alice/statuses/1'

    const database = makeDatabase({
      getFavouritedBy: vi
        .fn()
        .mockResolvedValue([{ actorId: liker.id, createdAt: 1 }]),
      getRebloggedBy: vi
        .fn()
        .mockResolvedValue([{ actorId: reblogger.id, statusId: 's1' }]),
      getStatusReplies: vi
        .fn()
        .mockResolvedValue([
          makeStatus({ id: 'reply-1', actorId: replier.id })
        ]),
      getQuotingStatusIds: vi.fn().mockResolvedValue(['quote-1']),
      getStatusesByIds: vi
        .fn()
        .mockResolvedValue([makeStatus({ id: 'quote-1', actorId: quoter.id })]),
      getActorsFromIds: vi.fn(async ({ ids }: { ids: string[] }) => {
        const actorMap: Record<string, Actor> = {
          [liker.id]: liker,
          [reblogger.id]: reblogger,
          [replier.id]: replier,
          [quoter.id]: quoter
        }
        return ids.map((id) => actorMap[id]).filter((a): a is Actor => !!a)
      })
    })

    const inboxes = await getFederatedStatusDeliveryInboxes({
      database,
      currentActor,
      status: makeStatus({ to: [ACTIVITY_STREAM_PUBLIC] }),
      statusId
    })

    expect(inboxes).toContain(liker.sharedInboxUrl)
    expect(inboxes).toContain(reblogger.sharedInboxUrl)
    expect(inboxes).toContain(replier.sharedInboxUrl)
    expect(inboxes).toContain(quoter.sharedInboxUrl)
  })

  it('does not fan out to interacted accounts for private statuses even if statusId is provided', async () => {
    const currentActor = makeActor('https://local.test/users/alice', {
      privateKey: 'private-key'
    })
    const liker = makeActor('https://remote-like.test/users/bob')
    const statusId = 'https://local.test/users/alice/statuses/1'
    const getFavouritedBy = vi
      .fn()
      .mockResolvedValue([{ actorId: liker.id, createdAt: 1 }])

    const database = makeDatabase({
      getFavouritedBy
    })

    const inboxes = await getFederatedStatusDeliveryInboxes({
      database,
      currentActor,
      status: makeStatus({ to: [`${currentActor.id}/followers`] }),
      statusId
    })

    expect(inboxes).not.toContain(liker.sharedInboxUrl)
    expect(getFavouritedBy).not.toHaveBeenCalled()
  })
})

describe('getExplicitRecipientInboxes', () => {
  beforeEach(() => {
    vi.mocked(getActorPerson).mockResolvedValue(null)
  })

  it('returns only named remote recipients, never followers or relays', async () => {
    const currentActor = makeActor('https://local.test/users/alice', {
      privateKey: 'private-key'
    })
    const remoteActor = makeActor('https://remote.test/users/bob')
    const localRecipient = makeActor('https://local.test/users/carol', {
      privateKey: 'private-key'
    })
    const getFollowersInbox = vi
      .fn()
      .mockResolvedValue(['https://follower.example/inbox'])
    const getAcceptedRelays = vi
      .fn()
      .mockResolvedValue([
        { id: 'r1', inboxUrl: 'https://relay.example/inbox', state: 'accepted' }
      ])
    const database = makeDatabase({
      getFollowersInbox,
      getAcceptedRelays,
      getActorsFromIds: vi.fn(async ({ ids }: { ids: string[] }) =>
        ids
          .map((id) => {
            if (id === remoteActor.id) return remoteActor
            if (id === localRecipient.id) return localRecipient
            return null
          })
          .filter((actor): actor is Actor => actor !== null)
      )
    })

    // A public + followers audience would expand followers/relays in
    // getFederatedStatusDeliveryInboxes; getExplicitRecipientInboxes must not.
    const inboxes = await getExplicitRecipientInboxes({
      database,
      currentActor,
      status: makeStatus({
        to: [
          ACTIVITY_STREAM_PUBLIC,
          `${currentActor.id}/followers`,
          currentActor.id,
          remoteActor.id,
          localRecipient.id
        ]
      })
    })

    expect(inboxes).toEqual([remoteActor.sharedInboxUrl])
    expect(getFollowersInbox).not.toHaveBeenCalled()
    expect(getAcceptedRelays).not.toHaveBeenCalled()
  })
})

describe('reply delivery to a parent author and its community', () => {
  it('delivers a public reply to the parent author and the community shared inboxes', async () => {
    const currentActor = makeActor('https://local.test/users/alice', {
      privateKey: 'private-key'
    })
    const author = makeActor('https://lemmy.test/u/picard', {
      sharedInboxUrl: 'https://lemmy.test/inbox'
    })
    const community = makeActor('https://other.test/c/tenforward', {
      type: 'Group',
      sharedInboxUrl: 'https://other.test/inbox'
    })
    const database = makeDatabase({
      getActorsFromIds: vi.fn().mockResolvedValue([author, community])
    })

    const inboxes = await getFederatedStatusDeliveryInboxes({
      database,
      currentActor,
      status: makeStatus({
        to: [ACTIVITY_STREAM_PUBLIC, currentActor.followersUrl],
        cc: [currentActor.followersUrl, author.id, community.id]
      })
    })

    expect(inboxes).toEqual(
      expect.arrayContaining([
        'https://lemmy.test/inbox',
        'https://other.test/inbox'
      ])
    )
  })

  it('delivers a followers-only reply to the parent author only', async () => {
    const currentActor = makeActor('https://local.test/users/alice', {
      privateKey: 'private-key'
    })
    const author = makeActor('https://lemmy.test/u/picard')
    const database = makeDatabase({
      getActorsFromIds: vi.fn().mockResolvedValue([author])
    })

    const inboxes = await getFederatedStatusDeliveryInboxes({
      database,
      currentActor,
      status: makeStatus({
        to: [currentActor.followersUrl, author.id],
        cc: []
      })
    })

    expect(inboxes).toEqual([author.sharedInboxUrl])
  })
})
