import { setHostedBlueskyPds } from '@/lib/stub/mergedBlueskyProfile'
import { Actor } from '@/lib/types/domain/actor'
import { FollowStatus } from '@/lib/types/domain/follow'
import { Status, StatusType } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

import {
  canActorReadStatus,
  isPublicOrUnlisted,
  isStatusPubliclyReadable,
  resolveActorStatusesAudience
} from './statusAccess'

const ACTOR_ID = 'https://example.com/users/author'
const FOLLOWER_ID = 'https://example.com/users/follower'
const FOLLOWERS_URL = `${ACTOR_ID}/followers`

const actor = {
  id: FOLLOWER_ID
} as Actor

const note = ({ id, to, cc }: { id: string; to: string[]; cc: string[] }) =>
  ({
    id,
    actorId: ACTOR_ID,
    actor: {
      id: ACTOR_ID,
      followersUrl: FOLLOWERS_URL
    },
    type: StatusType.enum.Note,
    to,
    cc
  }) as Status

describe('status access helpers', () => {
  it('treats public and unlisted statuses as publicly readable', () => {
    expect(
      isStatusPubliclyReadable(
        note({
          id: `${ACTOR_ID}/statuses/public`,
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: []
        })
      )
    ).toBe(true)

    expect(
      isStatusPubliclyReadable(
        note({
          id: `${ACTOR_ID}/statuses/unlisted`,
          to: [FOLLOWERS_URL],
          cc: [ACTIVITY_STREAM_PUBLIC]
        })
      )
    ).toBe(true)
  })

  it('correctly identifies public and unlisted recipients via isPublicOrUnlisted', () => {
    expect(
      isPublicOrUnlisted({
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: []
      })
    ).toBe(true)
    expect(
      isPublicOrUnlisted({
        to: [FOLLOWERS_URL],
        cc: [ACTIVITY_STREAM_PUBLIC]
      })
    ).toBe(true)
    expect(
      isPublicOrUnlisted({
        to: [FOLLOWERS_URL],
        cc: []
      })
    ).toBe(false)
    expect(
      isPublicOrUnlisted({
        to: [FOLLOWER_ID],
        cc: []
      })
    ).toBe(false)
  })

  it('does not treat followers-only or direct statuses as publicly readable', () => {
    expect(
      isStatusPubliclyReadable(
        note({
          id: `${ACTOR_ID}/statuses/private`,
          to: [FOLLOWERS_URL],
          cc: []
        })
      )
    ).toBe(false)

    expect(
      isStatusPubliclyReadable(
        note({
          id: `${ACTOR_ID}/statuses/direct`,
          to: [FOLLOWER_ID],
          cc: []
        })
      )
    ).toBe(false)
  })

  it('requires both an announce and its original status to be public', () => {
    const privateOriginal = note({
      id: `${ACTOR_ID}/statuses/private-original`,
      to: [FOLLOWERS_URL],
      cc: []
    })

    const announce = {
      id: `${FOLLOWER_ID}/statuses/announce`,
      actorId: FOLLOWER_ID,
      type: StatusType.enum.Announce,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      originalStatus: privateOriginal
    } as unknown as Status

    expect(isStatusPubliclyReadable(announce)).toBe(false)
  })

  it('shows a public Bluesky post, or a boost of one, to signed-in viewers only', async () => {
    const blueskyPost = {
      ...note({
        id: 'https://bsky.app/profile/did:plc:x/post/one',
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: []
      }),
      network: 'bluesky'
    } as Status
    const boost = {
      id: `${FOLLOWER_ID}/statuses/boost-bluesky`,
      actorId: FOLLOWER_ID,
      type: StatusType.enum.Announce,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      originalStatus: blueskyPost
    } as unknown as Status
    const database = { getAcceptedOrRequestedFollow: vi.fn() }

    for (const status of [blueskyPost, boost]) {
      expect(isStatusPubliclyReadable(status)).toBe(false)
      await expect(
        canActorReadStatus({
          database: database as never,
          status,
          currentActor: null
        })
      ).resolves.toBe(false)
      await expect(
        canActorReadStatus({
          database: database as never,
          status,
          currentActor: actor
        })
      ).resolves.toBe(true)
    }
  })

  describe("a hosted account's Bluesky post, signed out (decision 3)", () => {
    const HOSTED_DID = 'did:plc:mayamayamayamayamayamaya'
    const HOSTED_ID = `https://bsky.app/profile/${HOSTED_DID}`
    const hostedPost = {
      ...note({
        id: `${HOSTED_ID}/post/one`,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: []
      }),
      actorId: HOSTED_ID,
      network: 'bluesky',
      blueskyHosted: true
    } as Status
    const activeState = {
      suspendedAt: null,
      deletionStatus: null,
      account: { approvedAt: 1, disabledAt: null, verificationCode: null }
    }
    const hostedDatabase = (
      repo: { actorId: string; status: string; domain?: string } | null,
      state: unknown = activeState
    ) => ({
      getAcceptedOrRequestedFollow: vi.fn(),
      getPdsRepo: vi
        .fn()
        .mockResolvedValue(repo && { domain: 'example.com', ...repo }),
      getPdsRepoStatusActor: vi.fn().mockResolvedValue(state)
    })
    // example.com's embedded PDS is on; off.example.com's is off.
    let restorePds: () => void = () => undefined
    beforeAll(() => {
      restorePds = setHostedBlueskyPds({
        'example.com': true,
        'off.example.com': false
      })
    })
    afterAll(() => restorePds())
    const read = (database: unknown, status: Status) =>
      canActorReadStatus({
        database: database as never,
        status,
        currentActor: null
      })

    it('is readable while the hosted account is active, and never publicly readable', async () => {
      const database = hostedDatabase({ actorId: HOSTED_ID, status: 'active' })
      expect(isStatusPubliclyReadable(hostedPost)).toBe(false)
      await expect(read(database, hostedPost)).resolves.toBe(true)
      expect(database.getPdsRepo).toHaveBeenCalledWith({ did: HOSTED_DID })
    })

    it.each([
      ['there is no hosted repo', null, activeState],
      [
        'the repo is turned off',
        { actorId: HOSTED_ID, status: 'deactivated' },
        activeState
      ],
      [
        'the repo belongs to another actor',
        { actorId: 'https://example.com/users/author', status: 'active' },
        activeState
      ],
      [
        'the account is unapproved',
        { actorId: HOSTED_ID, status: 'active' },
        {
          ...activeState,
          account: { ...activeState.account, approvedAt: null }
        }
      ],
      ['the merge row is gone', { actorId: HOSTED_ID, status: 'active' }, null],
      [
        "the domain's PDS is off",
        { actorId: HOSTED_ID, status: 'active', domain: 'off.example.com' },
        activeState
      ]
    ])('is not readable when %s', async (_name, repo, state) => {
      await expect(read(hostedDatabase(repo, state), hostedPost)).resolves.toBe(
        false
      )
    })

    it('never serves a boost of it, nor a remote Bluesky post, and asks nothing for those', async () => {
      const database = hostedDatabase({ actorId: HOSTED_ID, status: 'active' })
      const boost = {
        id: `${ACTOR_ID}/statuses/boost-hosted`,
        actorId: ACTOR_ID,
        type: StatusType.enum.Announce,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        originalStatus: hostedPost
      } as unknown as Status
      const remote = { ...hostedPost, blueskyHosted: undefined } as Status
      await expect(read(database, boost)).resolves.toBe(false)
      await expect(read(database, remote)).resolves.toBe(false)
      expect(database.getPdsRepo).not.toHaveBeenCalled()
    })

    it('checks each hosted author once per request map', async () => {
      const database = hostedDatabase({ actorId: HOSTED_ID, status: 'active' })
      const hostedBlueskyMemo = new Map<string, Promise<boolean>>()
      const posts = ['one', 'two', 'three'].map(
        (rkey) => ({ ...hostedPost, id: `${HOSTED_ID}/post/${rkey}` }) as Status
      )
      const answers = await Promise.all(
        posts.map((status) =>
          canActorReadStatus({
            database: database as never,
            status,
            currentActor: null,
            hostedBlueskyMemo
          })
        )
      )
      expect(answers).toEqual([true, true, true])
      expect(database.getPdsRepo).toHaveBeenCalledTimes(1)
      expect(database.getPdsRepoStatusActor).toHaveBeenCalledTimes(1)
    })

    it('is not readable when it is not addressed to the public', async () => {
      const database = hostedDatabase({ actorId: HOSTED_ID, status: 'active' })
      await expect(
        read(database, { ...hostedPost, to: [], cc: [] } as Status)
      ).resolves.toBe(false)
    })
  })

  it('allows accepted followers to read followers-only statuses', async () => {
    const database = {
      getAcceptedOrRequestedFollow: vi.fn().mockResolvedValue({
        status: FollowStatus.enum.Accepted
      })
    }
    const status = note({
      id: `${ACTOR_ID}/statuses/private-for-follower`,
      to: [FOLLOWERS_URL],
      cc: []
    })

    await expect(
      canActorReadStatus({
        database: database as never,
        status,
        currentActor: actor
      })
    ).resolves.toBe(true)
  })

  it('does not allow requested followers to read followers-only statuses', async () => {
    const database = {
      getAcceptedOrRequestedFollow: vi.fn().mockResolvedValue({
        status: FollowStatus.enum.Requested
      })
    }
    const status = note({
      id: `${ACTOR_ID}/statuses/private-for-requested-follower`,
      to: [FOLLOWERS_URL],
      cc: []
    })

    await expect(
      canActorReadStatus({
        database: database as never,
        status,
        currentActor: actor
      })
    ).resolves.toBe(false)
  })

  it('allows direct recipients to read direct statuses', async () => {
    const database = {
      getAcceptedOrRequestedFollow: vi.fn()
    }
    const status = note({
      id: `${ACTOR_ID}/statuses/direct-for-recipient`,
      to: [FOLLOWER_ID],
      cc: []
    })

    await expect(
      canActorReadStatus({
        database: database as never,
        status,
        currentActor: actor
      })
    ).resolves.toBe(true)
    expect(database.getAcceptedOrRequestedFollow).not.toHaveBeenCalled()
  })

  it('allows direct recipients to read followers-only statuses', async () => {
    const database = {
      getAcceptedOrRequestedFollow: vi.fn()
    }
    const status = note({
      id: `${ACTOR_ID}/statuses/private-direct-recipient`,
      to: [FOLLOWERS_URL],
      cc: [FOLLOWER_ID]
    })

    await expect(
      canActorReadStatus({
        database: database as never,
        status,
        currentActor: actor
      })
    ).resolves.toBe(true)
    expect(database.getAcceptedOrRequestedFollow).not.toHaveBeenCalled()
  })

  it('recognizes the fallback actor followers audience', async () => {
    const database = {
      getAcceptedOrRequestedFollow: vi.fn().mockResolvedValue({
        status: FollowStatus.enum.Accepted
      })
    }
    const status = {
      ...note({
        id: `${ACTOR_ID}/statuses/private-fallback-followers`,
        to: [FOLLOWERS_URL],
        cc: []
      }),
      actor: {
        id: ACTOR_ID,
        followersUrl: `${ACTOR_ID}/followers-updated`
      }
    } as Status

    await expect(
      canActorReadStatus({
        database: database as never,
        status,
        currentActor: actor
      })
    ).resolves.toBe(true)
  })

  it('does not treat a followers URL naming another account as followers audience', async () => {
    const database = {
      getAcceptedOrRequestedFollow: vi.fn().mockResolvedValue({
        status: FollowStatus.enum.Accepted
      })
    }
    const victimId = 'https://local.test/users/victim'
    const status = {
      ...note({
        id: `${ACTOR_ID}/statuses/direct-to-victim`,
        to: [victimId],
        cc: []
      }),
      actor: { id: ACTOR_ID, followersUrl: victimId }
    } as Status

    await expect(
      canActorReadStatus({
        database: database as never,
        status,
        currentActor: actor
      })
    ).resolves.toBe(false)
  })

  it('uses pre-fetched follower state when provided', async () => {
    const database = {
      getAcceptedOrRequestedFollow: vi.fn()
    }
    const status = note({
      id: `${ACTOR_ID}/statuses/private-prefetched-follower`,
      to: [FOLLOWERS_URL],
      cc: []
    })

    await expect(
      canActorReadStatus({
        database: database as never,
        status,
        currentActor: actor,
        isFollower: true
      })
    ).resolves.toBe(true)
    expect(database.getAcceptedOrRequestedFollow).not.toHaveBeenCalled()
  })

  it('uses pre-fetched follower state for announced originals', async () => {
    const database = {
      getAcceptedOrRequestedFollow: vi.fn()
    }
    const originalStatus = note({
      id: `${ACTOR_ID}/statuses/private-original-for-announce`,
      to: [FOLLOWERS_URL],
      cc: []
    })
    const announce = {
      id: `${FOLLOWER_ID}/statuses/announce-private-original`,
      actorId: FOLLOWER_ID,
      actor: {
        id: FOLLOWER_ID,
        followersUrl: `${FOLLOWER_ID}/followers`
      },
      type: StatusType.enum.Announce,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      originalStatus
    } as unknown as Status

    await expect(
      canActorReadStatus({
        database: database as never,
        status: announce,
        currentActor: actor,
        followerStateByActorId: new Map([[ACTOR_ID, true]])
      })
    ).resolves.toBe(true)
    expect(database.getAcceptedOrRequestedFollow).not.toHaveBeenCalled()
  })

  // Both halves of this module ask the same question through one
  // `isAcceptedFollowerOf`, and the two ids it takes are easy to transpose.
  // Every other test here mocks the lookup to answer the same way whatever it
  // is asked, so a swap would leak the followers-only audience to the wrong
  // side of the relationship with the whole suite still green. These assert the
  // arguments, not the answer.
  describe('follow lookup direction', () => {
    const acceptedFollow = () => ({
      getAcceptedOrRequestedFollow: vi.fn().mockResolvedValue({
        status: FollowStatus.enum.Accepted
      })
    })

    it('asks whether the viewer follows the status author', async () => {
      const database = acceptedFollow()

      await canActorReadStatus({
        database: database as never,
        status: note({
          id: `${ACTOR_ID}/statuses/direction`,
          to: [FOLLOWERS_URL],
          cc: []
        }),
        currentActor: actor
      })

      expect(database.getAcceptedOrRequestedFollow).toHaveBeenCalledWith({
        actorId: FOLLOWER_ID,
        targetActorId: ACTOR_ID
      })
    })

    it('asks whether the viewer follows the profile actor', async () => {
      const database = acceptedFollow()

      const audience = await resolveActorStatusesAudience({
        database: database as never,
        targetActor: { id: ACTOR_ID, followersUrl: FOLLOWERS_URL },
        currentActor: actor
      })

      expect(database.getAcceptedOrRequestedFollow).toHaveBeenCalledWith({
        actorId: FOLLOWER_ID,
        targetActorId: ACTOR_ID
      })
      expect(audience.includeFollowersOnly).toBe(true)
    })
  })

  it("opts the SQL in to hosted accounts' Bluesky posts for a missing viewer only", async () => {
    const database = { getAcceptedOrRequestedFollow: vi.fn() }
    for (const currentActor of [null, undefined]) {
      const audience = await resolveActorStatusesAudience({
        database: database as never,
        targetActor: { id: ACTOR_ID },
        currentActor
      })
      expect(audience).toMatchObject({
        publicOnly: true,
        includeHostedBluesky: true
      })
    }
    const signedIn = await resolveActorStatusesAudience({
      database: database as never,
      targetActor: { id: ACTOR_ID },
      currentActor: actor
    })
    expect(signedIn.includeHostedBluesky).toBe(false)
  })
})
