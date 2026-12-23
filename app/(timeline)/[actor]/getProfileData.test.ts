import fetchMock from 'jest-fetch-mock'

import { getActorCollectionCounts } from '@/lib/activities/getActorCollectionCounts'
import { getActorPerson } from '@/lib/activities/getActorPerson'
import { getActorPosts } from '@/lib/activities/getActorPosts'
import { getWebfingerSelf } from '@/lib/activities/getWebfingerSelf'
import {
  databaseBeforeAll,
  getTestDatabaseTable
} from '@/lib/database/testUtils'
import { Database } from '@/lib/database/types'
import { canFederateWithDomain } from '@/lib/services/federation/domainPolicy'
import { getFederationSigningActorSafe } from '@/lib/services/federation/getFederationSigningActor'
import { FederationPolicyUnavailableError } from '@/lib/services/federation/policyUnavailable'
import {
  getServerSoftwareInfo,
  isPeerTubeActor,
  isPixelfedActor
} from '@/lib/services/federation/serverSoftware'
import { queueProfileLinkVerification } from '@/lib/services/profile-links/queueProfileLinkVerification'
import { mockRequests } from '@/lib/stub/activities'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { seedDatabase } from '@/lib/stub/database'
import { DatabaseSeed } from '@/lib/stub/scenarios/database'
import { Actor } from '@/lib/types/activitypub'
import { DEFAULT_GALLERY_SETTINGS } from '@/lib/types/database/gallery'
import { Actor as DomainActor } from '@/lib/types/domain/actor'
import { Attachment } from '@/lib/types/domain/attachment'
import { FollowStatus } from '@/lib/types/domain/follow'
import { Status, StatusNote, StatusType } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { getPersonFromActor } from '@/lib/utils/getPersonFromActor'

import {
  getOwnProfileTabContent,
  getProfileData,
  getProfileIdentity
} from './getProfileData'

// Mock dependencies via Jest module name mapper aliases
vi.mock('@/lib/activities/getActorCollectionCounts')
vi.mock('@/lib/activities/getActorPerson')
vi.mock('@/lib/activities/getActorPosts')
vi.mock('@/lib/activities/getWebfingerSelf')
vi.mock('@/lib/services/federation/domainPolicy')
vi.mock('@/lib/services/federation/getFederationSigningActor')
vi.mock('@/lib/services/federation/serverSoftware', () => ({
  isPixelfedActor: vi.fn().mockResolvedValue(false),
  isPeerTubeActor: vi.fn().mockResolvedValue(false),
  getServerSoftwareInfo: vi.fn().mockResolvedValue(null)
}))
vi.mock('@/lib/services/profile-links/queueProfileLinkVerification', () => ({
  queueProfileLinkVerification: vi.fn()
}))
vi.mock('@/lib/utils/getPersonFromActor')
vi.mock('@/lib/utils/logger', () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn()
  }
}))

describe('getProfileData', () => {
  const mockDatabase = {
    getActorFromUsername: vi.fn(),
    // No merge row: the profile has one network.
    getBlueskyOwnerActorId: vi.fn(),
    getActorStatuses: vi.fn(),
    getActorStatusesCount: vi.fn(),
    getAttachmentsForActor: vi.fn(),
    getActorFollowingCount: vi.fn(),
    getActorFollowersCount: vi.fn(),
    getActorHasFitnessData: vi.fn(),
    getActorHasGalleryMedia: vi.fn(),
    getActorHasVisibleGalleryAlbums: vi.fn(),
    getGallerySettings: vi.fn(),
    getAcceptedOrRequestedFollow: vi.fn(),
    getStatusesByIds: vi.fn(),
    setActorCounters: vi.fn(),
    getActorFromId: vi.fn(),
    updateActor: vi.fn(),
    createActor: vi.fn()
  } as unknown as Database

  const mockLocalActor = {
    id: 'local-actor-id',
    username: 'localuser',
    domain: 'example.com',
    account: { email: 'user@example.com' }, // Has account, indicating local actor
    name: 'Local User',
    summary: 'A local user',
    iconUrl: 'https://example.com/icon.png',
    headerImageUrl: 'https://example.com/header.png'
  }

  const mockRemoteActor = {
    id: 'remote-actor-id',
    username: 'remoteuser',
    domain: 'remote.com',
    account: null, // No account, indicating remote actor
    name: 'Remote User',
    summary: 'A remote user'
  }

  // No `@context`: the AP Actor schema deliberately does not model it — the
  // compaction step owns it and nothing here reads it — so carrying one made
  // this literal fail to type against `Actor`.
  const mockPerson: Actor = {
    type: 'Person',
    id: 'https://remote.com/users/remoteuser',
    preferredUsername: 'remoteuser',
    name: 'Remote User',
    summary: 'A remote user',
    inbox: 'https://remote.com/users/remoteuser/inbox',
    outbox: 'https://remote.com/users/remoteuser/outbox',
    followers: 'https://remote.com/users/remoteuser/followers',
    following: 'https://remote.com/users/remoteuser/following',
    publicKey: {
      id: 'https://remote.com/users/remoteuser#main-key',
      owner: 'https://remote.com/users/remoteuser',
      publicKeyPem: '-----BEGIN PUBLIC KEY-----\nMOCK\n-----END PUBLIC KEY-----'
    }
  }

  // The dedicated headless instance actor used to sign server-to-server
  // federation fetches (never the viewer's user actor).
  const mockFederationSigningActor = {
    id: 'https://example.com/users/__instance__',
    type: 'Service',
    username: '__instance__',
    domain: 'example.com',
    privateKey: 'instance-private-key'
  } as unknown as DomainActor

  const mockStatuses: Status[] = []
  const mockAttachments: Attachment[] = []

  beforeEach(() => {
    vi.clearAllMocks()
    // Creating a newly discovered remote actor asks the actor's host for its
    // WebFinger (`confirmActorHandle`); the stub confirms
    // `<name>@<host>` -> `https://<host>/users/<name>`.
    fetchMock.resetMocks()
    mockRequests(fetchMock)
    // `canFederateWithDomain` comes from an auto-mocked module (a vi.mock-factory
    // fn), so it is not reset by restoreAllMocks — set its default explicitly.
    // Default to allowed so the existing remote-branch tests are unaffected.
    ;(canFederateWithDomain as jest.Mock).mockResolvedValue(true)
    // The remote branch now decides update-vs-create by looking up person.id.
    // Default to an existing row (update path); tests exercising creation
    // override this to null.
    ;(mockDatabase.getActorFromId as jest.Mock).mockResolvedValue({
      id: 'https://remote.com/users/remoteuser'
    })
    ;(mockDatabase.getActorStatuses as jest.Mock).mockResolvedValue(
      mockStatuses
    )
    ;(mockDatabase.getActorStatusesCount as jest.Mock).mockResolvedValue(0)
    ;(mockDatabase.getAttachmentsForActor as jest.Mock).mockResolvedValue(
      mockAttachments
    )
    ;(mockDatabase.getActorFollowingCount as jest.Mock).mockResolvedValue(10)
    ;(mockDatabase.getActorFollowersCount as jest.Mock).mockResolvedValue(20)
    ;(mockDatabase.getActorHasFitnessData as jest.Mock).mockResolvedValue(false)
    vi.mocked(mockDatabase.getActorHasGalleryMedia).mockReset()
    vi.mocked(mockDatabase.getActorHasGalleryMedia).mockResolvedValue(false)
    vi.mocked(mockDatabase.getActorHasVisibleGalleryAlbums).mockReset()
    vi.mocked(mockDatabase.getActorHasVisibleGalleryAlbums).mockResolvedValue(
      false
    )
    vi.mocked(mockDatabase.getGallerySettings).mockReset()
    vi.mocked(mockDatabase.getGallerySettings).mockResolvedValue({
      ...DEFAULT_GALLERY_SETTINGS
    })
    ;(mockDatabase.setActorCounters as jest.Mock).mockResolvedValue(undefined)
    ;(mockDatabase.getAcceptedOrRequestedFollow as jest.Mock).mockResolvedValue(
      null
    )
    ;(mockDatabase.createActor as jest.Mock)
      .mockReset()
      .mockResolvedValue(mockRemoteActor)
    ;(mockDatabase.updateActor as jest.Mock)
      .mockReset()
      .mockResolvedValue(mockRemoteActor)
    ;(getPersonFromActor as jest.Mock).mockReturnValue(mockPerson)
    vi.mocked(getServerSoftwareInfo).mockResolvedValue(null)
    vi.mocked(isPixelfedActor).mockResolvedValue(false)
  })

  describe('when actor is local (has account)', () => {
    beforeEach(() => {
      ;(mockDatabase.getActorFromUsername as jest.Mock).mockResolvedValue(
        mockLocalActor
      )
    })

    it('should return profile data for logged in user', async () => {
      const result = await getProfileData(
        mockDatabase,
        '@localuser@example.com',
        true,
        { currentActor: null, visitedDomain: undefined }
      )

      expect(result).not.toBeNull()
      expect(result?.isInternalAccount).toBe(true)
      expect(mockDatabase.getActorFromUsername).toHaveBeenCalledWith({
        username: 'localuser',
        domain: 'example.com'
      })
      // Should not call remote APIs
      expect(getWebfingerSelf).not.toHaveBeenCalled()
      expect(getActorPerson).not.toHaveBeenCalled()
    })

    it('returns the stored links as HTML with their verification as ISO time', async () => {
      ;(mockDatabase.getActorFromUsername as jest.Mock).mockResolvedValue({
        ...mockLocalActor,
        fields: [
          {
            name: 'Blog',
            value: 'https://blog.example',
            verifiedAt: Date.UTC(2026, 9, 17, 12, 30)
          },
          { name: 'Pronouns', value: 'they <3 them' }
        ]
      })

      const result = await getProfileData(
        mockDatabase,
        '@localuser@example.com',
        true,
        { currentActor: null, visitedDomain: undefined }
      )

      expect(result?.profileFields).toEqual([
        {
          name: 'Blog',
          value: expect.stringContaining('href="https://blog.example"'),
          verifiedAt: '2026-10-17T12:30:00.000Z'
        },
        { name: 'Pronouns', value: 'they &lt;3 them', verifiedAt: null }
      ])
    })

    it('should return profile data for anonymous user', async () => {
      const result = await getProfileData(
        mockDatabase,
        '@localuser@example.com',
        false,
        { currentActor: null, visitedDomain: undefined }
      )

      expect(result).not.toBeNull()
      expect(result?.isInternalAccount).toBe(true)
      expect(mockDatabase.getActorFromUsername).toHaveBeenCalledWith({
        username: 'localuser',
        domain: 'example.com'
      })
      // Should not call remote APIs
      expect(getWebfingerSelf).not.toHaveBeenCalled()
      expect(getActorPerson).not.toHaveBeenCalled()
    })

    it('should return serverSoftware as activities.next for local actors', async () => {
      const result = await getProfileData(
        mockDatabase,
        '@localuser@example.com',
        true,
        { currentActor: null, visitedDomain: undefined }
      )

      expect(result?.serverSoftware).toEqual({
        name: 'activities.next',
        version: expect.any(String)
      })
    })

    it('returns isMediaOnly as false for internal local accounts', async () => {
      const result = await getProfileData(
        mockDatabase,
        '@localuser@example.com',
        true,
        { currentActor: null, visitedDomain: undefined }
      )

      expect(result).not.toBeNull()
      expect(result?.isInternalAccount).toBe(true)
      expect(result?.isMediaService).toBe(false)
      expect(result?.isPeerTube).toBe(false)
      expect(result?.isMediaOnly).toBe(false)
    })

    it('should return hasFitnessData as false when actor has no fitness data', async () => {
      ;(mockDatabase.getActorHasFitnessData as jest.Mock).mockResolvedValue(
        false
      )
      const result = await getProfileData(
        mockDatabase,
        '@localuser@example.com',
        true,
        { currentActor: null, visitedDomain: undefined }
      )

      expect(result).not.toBeNull()
      expect(result?.hasFitnessData).toBe(false)
    })

    it('should return hasFitnessData as true when actor has fitness data', async () => {
      ;(mockDatabase.getActorHasFitnessData as jest.Mock).mockResolvedValue(
        true
      )
      const result = await getProfileData(
        mockDatabase,
        '@localuser@example.com',
        true,
        { currentActor: null, visitedDomain: undefined }
      )

      expect(result).not.toBeNull()
      expect(result?.hasFitnessData).toBe(true)
    })

    describe('profile tab visibility', () => {
      const load = (isLoggedIn = true) =>
        getProfileData(mockDatabase, '@localuser@example.com', isLoggedIn, {
          currentActor: null,
          visitedDomain: undefined
        })

      it('shows every tab when the owner set no flag', async () => {
        const result = await load()

        expect(result?.tabVisibility).toEqual({
          replies: true,
          media: true,
          gallery: true,
          fitness: true
        })
      })

      it('reads each flag from the actor, a stored false hiding only its tab', async () => {
        ;(mockDatabase.getActorFromUsername as jest.Mock).mockResolvedValue({
          ...mockLocalActor,
          showReplies: false,
          showMedia: true,
          showGallery: false,
          showFitness: true
        })

        const result = await load()

        expect(result?.tabVisibility).toEqual({
          replies: false,
          media: true,
          gallery: false,
          fitness: true
        })
      })

      it('skips the gallery queries when the Gallery tab is hidden', async () => {
        ;(mockDatabase.getActorFromUsername as jest.Mock).mockResolvedValue({
          ...mockLocalActor,
          showGallery: false
        })
        vi.mocked(mockDatabase.getActorHasGalleryMedia).mockResolvedValue(true)

        const result = await load()

        expect(mockDatabase.getActorHasGalleryMedia).not.toHaveBeenCalled()
        expect(
          mockDatabase.getActorHasVisibleGalleryAlbums
        ).not.toHaveBeenCalled()
        expect(mockDatabase.getGallerySettings).not.toHaveBeenCalled()
        expect(result?.gallerySubviews).toEqual([])
      })

      it('skips the fitness query when the Fitness tab is hidden', async () => {
        ;(mockDatabase.getActorFromUsername as jest.Mock).mockResolvedValue({
          ...mockLocalActor,
          showFitness: false
        })
        ;(mockDatabase.getActorHasFitnessData as jest.Mock).mockResolvedValue(
          true
        )

        const result = await load()

        expect(mockDatabase.getActorHasFitnessData).not.toHaveBeenCalled()
        expect(result?.hasFitnessData).toBeFalse()
      })

      it('skips the attachments query when the Media tab is hidden', async () => {
        ;(mockDatabase.getActorFromUsername as jest.Mock).mockResolvedValue({
          ...mockLocalActor,
          showMedia: false
        })

        const result = await load()

        expect(mockDatabase.getAttachmentsForActor).not.toHaveBeenCalled()
        expect(result?.attachments).toEqual([])
      })

      it('still runs every query for a tab that is shown', async () => {
        await load()

        expect(mockDatabase.getAttachmentsForActor).toHaveBeenCalledTimes(1)
        expect(mockDatabase.getActorHasFitnessData).toHaveBeenCalledTimes(1)
        expect(mockDatabase.getActorHasGalleryMedia).toHaveBeenCalledTimes(1)
      })
    })

    // The profile page used to call getActorStatuses with only currentActorId,
    // which is hydration-only. With none of publicOnly/visibleToActorId/
    // includeFollowersOnly set, the query applies no visibility predicate at
    // all, so a logged-out visitor's profile page server-rendered the actor's
    // followers-only posts and direct messages — and getAttachmentsForActor,
    // called the same way, put those posts' images in the Media tab.
    //
    // These assert the ARGUMENTS rather than the rows because the defect was a
    // missing argument: the database layer was behaving exactly as asked.
    describe('status pagination', () => {
      const publicNote = (index: number) =>
        ({
          id: `https://example.com/users/localuser/statuses/${index}`,
          actorId: mockLocalActor.id,
          type: StatusType.enum.Note,
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: []
        }) as unknown as Status

      it('hands back the last status of a full first page as the next max_id cursor', async () => {
        const page = Array.from({ length: 30 }, (_, index) => publicNote(index))
        ;(mockDatabase.getActorStatuses as jest.Mock).mockResolvedValue(page)

        const result = await getProfileData(
          mockDatabase,
          '@localuser@example.com',
          false,
          { currentActor: null, visitedDomain: undefined }
        )

        expect(mockDatabase.getActorStatuses).toHaveBeenCalledWith(
          expect.objectContaining({ limit: 30 })
        )
        expect(result?.statusPagination).toEqual({
          nextPageUrl: null,
          prevPageUrl: null,
          nextMaxStatusId: page[29].id
        })
      })

      it('offers no next page when the first page is not full', async () => {
        ;(mockDatabase.getActorStatuses as jest.Mock).mockResolvedValue([
          publicNote(0),
          publicNote(1)
        ])

        const result = await getProfileData(
          mockDatabase,
          '@localuser@example.com',
          false,
          { currentActor: null, visitedDomain: undefined }
        )

        expect(result?.statusPagination.nextMaxStatusId).toBeNull()
      })
    })

    describe('status and attachment visibility', () => {
      const followersUrl = 'https://example.com/users/localuser/followers'
      const localActorWithFollowers = {
        ...mockLocalActor,
        followersUrl
      }

      const viewer = {
        id: 'viewer-actor-id',
        username: 'viewer',
        domain: 'example.com'
      } as unknown as DomainActor

      const owner = {
        id: mockLocalActor.id,
        username: 'localuser',
        domain: 'example.com'
      } as unknown as DomainActor

      beforeEach(() => {
        ;(mockDatabase.getActorFromUsername as jest.Mock).mockResolvedValue(
          localActorWithFollowers
        )
      })

      const visibilityArgsFor = (mock: jest.Mock) => {
        const [args] = mock.mock.calls.at(-1) as [Record<string, unknown>]
        return {
          publicOnly: args.publicOnly,
          visibleToActorId: args.visibleToActorId,
          includeFollowersOnly: args.includeFollowersOnly,
          followersAudience: args.followersAudience
        }
      }

      it('restricts a logged-out visitor to publicly readable statuses', async () => {
        await getProfileData(mockDatabase, '@localuser@example.com', false, {
          currentActor: null,
          visitedDomain: undefined
        })

        expect(
          visibilityArgsFor(mockDatabase.getActorStatuses as jest.Mock)
        ).toEqual({
          publicOnly: true,
          visibleToActorId: null,
          includeFollowersOnly: false,
          followersAudience: followersUrl
        })
      })

      it('restricts a logged-out visitor to publicly readable attachments', async () => {
        await getProfileData(mockDatabase, '@localuser@example.com', false, {
          currentActor: null,
          visitedDomain: undefined
        })

        expect(
          visibilityArgsFor(mockDatabase.getAttachmentsForActor as jest.Mock)
        ).toEqual({
          publicOnly: true,
          visibleToActorId: null,
          includeFollowersOnly: false,
          followersAudience: followersUrl
        })
        // The profile page leaves the query's own default (25).
        const calls = vi.mocked(mockDatabase.getAttachmentsForActor).mock.calls
        expect(calls).not.toHaveLength(0)
        expect(calls.at(-1)![0].limit).toBeUndefined()
      })

      it('scopes a signed-in non-follower to what is addressed to them', async () => {
        await getProfileData(mockDatabase, '@localuser@example.com', true, {
          currentActor: viewer,
          visitedDomain: undefined
        })

        expect(
          visibilityArgsFor(mockDatabase.getActorStatuses as jest.Mock)
        ).toEqual({
          publicOnly: false,
          visibleToActorId: viewer.id,
          includeFollowersOnly: false,
          followersAudience: followersUrl
        })
      })

      it('admits followers-only statuses once the viewer follows the actor', async () => {
        ;(
          mockDatabase.getAcceptedOrRequestedFollow as jest.Mock
        ).mockResolvedValue({ status: FollowStatus.enum.Accepted })

        await getProfileData(mockDatabase, '@localuser@example.com', true, {
          currentActor: viewer,
          visitedDomain: undefined
        })

        expect(
          visibilityArgsFor(mockDatabase.getActorStatuses as jest.Mock)
        ).toEqual({
          publicOnly: false,
          visibleToActorId: viewer.id,
          includeFollowersOnly: true,
          followersAudience: followersUrl
        })
      })

      it('keeps a requested-but-not-accepted follow out of the followers audience', async () => {
        ;(
          mockDatabase.getAcceptedOrRequestedFollow as jest.Mock
        ).mockResolvedValue({ status: FollowStatus.enum.Requested })

        await getProfileData(mockDatabase, '@localuser@example.com', true, {
          currentActor: viewer,
          visitedDomain: undefined
        })

        expect(
          visibilityArgsFor(mockDatabase.getActorStatuses as jest.Mock)
            .includeFollowersOnly
        ).toBe(false)
      })

      // All three visibility arguments falsy is what makes the query unfiltered,
      // which is how the owner sees their own private posts. It is the one case
      // that must NOT be narrowed.
      it('leaves the owner viewing their own profile unfiltered', async () => {
        await getProfileData(mockDatabase, '@localuser@example.com', true, {
          currentActor: owner,
          visitedDomain: undefined
        })

        expect(
          visibilityArgsFor(mockDatabase.getActorStatuses as jest.Mock)
        ).toEqual({
          publicOnly: false,
          visibleToActorId: null,
          includeFollowersOnly: false,
          followersAudience: followersUrl
        })
        expect(mockDatabase.getAcceptedOrRequestedFollow).not.toHaveBeenCalled()
      })

      // The Fitness tab appears off `hasFitnessData`, so the flag must be asked
      // for the viewer's audience: an unscoped answer tells a stranger that an
      // actor with only private activities has fitness data at all.
      it('asks whether fitness data exists for the logged-out audience only', async () => {
        await getProfileData(mockDatabase, '@localuser@example.com', false, {
          currentActor: null,
          visitedDomain: undefined
        })

        expect(
          visibilityArgsFor(mockDatabase.getActorHasFitnessData as jest.Mock)
        ).toEqual({
          publicOnly: true,
          visibleToActorId: null,
          includeFollowersOnly: false,
          followersAudience: followersUrl
        })
      })

      it('asks whether fitness data exists for the signed-in follower audience', async () => {
        ;(
          mockDatabase.getAcceptedOrRequestedFollow as jest.Mock
        ).mockResolvedValue({ status: FollowStatus.enum.Accepted })

        await getProfileData(mockDatabase, '@localuser@example.com', true, {
          currentActor: viewer,
          visitedDomain: undefined
        })

        expect(
          visibilityArgsFor(mockDatabase.getActorHasFitnessData as jest.Mock)
        ).toEqual({
          publicOnly: false,
          visibleToActorId: viewer.id,
          includeFollowersOnly: true,
          followersAudience: followersUrl
        })
      })

      it('leaves the owner fitness-data check unfiltered', async () => {
        await getProfileData(mockDatabase, '@localuser@example.com', true, {
          currentActor: owner,
          visitedDomain: undefined
        })

        expect(
          visibilityArgsFor(mockDatabase.getActorHasFitnessData as jest.Mock)
        ).toMatchObject({
          publicOnly: false,
          visibleToActorId: null,
          includeFollowersOnly: false
        })
      })

      // The Gallery tab is a disclosure too: it is offered off a check run for
      // the viewer's own audience, never the owner's.
      it.each([
        {
          description: 'a logged-out visitor',
          isLoggedIn: false,
          currentActor: null,
          following: false,
          expected: {
            kind: 'viewer',
            publicOnly: true,
            visibleToActorId: null,
            includeFollowersOnly: false,
            followersAudience: followersUrl
          }
        },
        {
          description: 'a signed-in follower',
          isLoggedIn: true,
          currentActor: viewer,
          following: true,
          expected: {
            kind: 'viewer',
            publicOnly: false,
            visibleToActorId: viewer.id,
            includeFollowersOnly: true,
            followersAudience: followersUrl
          }
        },
        {
          description: 'the owner',
          isLoggedIn: true,
          currentActor: owner,
          following: false,
          expected: { kind: 'owner' }
        }
      ])(
        'asks whether gallery media exists for $description',
        async ({ isLoggedIn, currentActor, following, expected }) => {
          if (following) {
            ;(
              mockDatabase.getAcceptedOrRequestedFollow as jest.Mock
            ).mockResolvedValue({ status: FollowStatus.enum.Accepted })
          }

          await getProfileData(
            mockDatabase,
            '@localuser@example.com',
            isLoggedIn,
            { currentActor, visitedDomain: undefined }
          )

          expect(mockDatabase.getActorHasGalleryMedia).toHaveBeenCalledWith({
            actorId: mockLocalActor.id,
            audience: expected
          })
        }
      )

      it('offers no gallery and reads no gallery settings without gallery media', async () => {
        const result = await getProfileData(
          mockDatabase,
          '@localuser@example.com',
          false,
          { currentActor: null, visitedDomain: undefined }
        )

        expect(result?.gallerySubviews).toEqual([])
        expect(mockDatabase.getGallerySettings).not.toHaveBeenCalled()
      })

      it.each([
        {
          description: 'a visitor with the map and life list private',
          currentActor: null,
          settings: { mapPublic: false, lifeListPublic: false },
          expected: ['subjects', 'recent']
        },
        {
          description: 'a visitor with the map and life list public',
          currentActor: null,
          settings: { mapPublic: true, lifeListPublic: true },
          expected: ['subjects', 'recent', 'map', 'life-list']
        },
        {
          description: 'the owner with both private',
          currentActor: owner,
          settings: { mapPublic: false, lifeListPublic: false },
          expected: ['subjects', 'recent', 'map', 'life-list']
        }
      ])(
        'offers the gallery subviews to $description',
        async ({ currentActor, settings, expected }) => {
          vi.mocked(mockDatabase.getActorHasGalleryMedia).mockResolvedValue(
            true
          )
          vi.mocked(mockDatabase.getGallerySettings).mockResolvedValue({
            ...DEFAULT_GALLERY_SETTINGS,
            ...settings
          })

          const result = await getProfileData(
            mockDatabase,
            '@localuser@example.com',
            true,
            { currentActor, visitedDomain: undefined }
          )

          expect(result?.gallerySubviews).toEqual(expected)
        }
      )

      describe('the Albums chip', () => {
        it('is offered after Recent when the viewer can open an album', async () => {
          vi.mocked(mockDatabase.getActorHasGalleryMedia).mockResolvedValue(
            true
          )
          vi.mocked(
            mockDatabase.getActorHasVisibleGalleryAlbums
          ).mockResolvedValue(true)
          vi.mocked(mockDatabase.getGallerySettings).mockResolvedValue({
            ...DEFAULT_GALLERY_SETTINGS,
            mapPublic: true
          })

          const result = await getProfileData(
            mockDatabase,
            '@localuser@example.com',
            false,
            { currentActor: null, visitedDomain: undefined }
          )

          expect(result?.gallerySubviews).toEqual([
            'subjects',
            'recent',
            'albums',
            'map'
          ])
        })

        it('is left out when the viewer can open no album', async () => {
          vi.mocked(mockDatabase.getActorHasGalleryMedia).mockResolvedValue(
            true
          )

          const result = await getProfileData(
            mockDatabase,
            '@localuser@example.com',
            false,
            { currentActor: null, visitedDomain: undefined }
          )

          expect(result?.gallerySubviews).not.toContain('albums')
          expect(result?.gallerySubviews).toEqual(
            expect.arrayContaining(['subjects', 'recent'])
          )
        })

        it('asks for the viewer’s own audience, never the owner’s', async () => {
          vi.mocked(mockDatabase.getActorHasGalleryMedia).mockResolvedValue(
            true
          )
          ;(
            mockDatabase.getAcceptedOrRequestedFollow as jest.Mock
          ).mockResolvedValue({ status: FollowStatus.enum.Accepted })

          await getProfileData(mockDatabase, '@localuser@example.com', true, {
            currentActor: viewer,
            visitedDomain: undefined
          })

          expect(
            mockDatabase.getActorHasVisibleGalleryAlbums
          ).toHaveBeenCalledWith({
            actorId: mockLocalActor.id,
            audience: {
              kind: 'viewer',
              publicOnly: false,
              visibleToActorId: viewer.id,
              includeFollowersOnly: true,
              followersAudience: followersUrl
            }
          })
        })

        it('is not asked for when the Gallery tab is hidden', async () => {
          ;(mockDatabase.getActorFromUsername as jest.Mock).mockResolvedValue({
            ...mockLocalActor,
            showGallery: false
          })

          await getProfileData(mockDatabase, '@localuser@example.com', false, {
            currentActor: null,
            visitedDomain: undefined
          })

          expect(
            mockDatabase.getActorHasVisibleGalleryAlbums
          ).not.toHaveBeenCalled()
        })

        it('offers only Albums when there is no in-gallery media but visible albums exist', async () => {
          vi.mocked(mockDatabase.getActorHasGalleryMedia).mockResolvedValue(
            false
          )
          vi.mocked(
            mockDatabase.getActorHasVisibleGalleryAlbums
          ).mockResolvedValue(true)

          const result = await getProfileData(
            mockDatabase,
            '@localuser@example.com',
            false,
            { currentActor: null, visitedDomain: undefined }
          )

          expect(result?.gallerySubviews).toEqual(['albums'])
          expect(mockDatabase.getGallerySettings).not.toHaveBeenCalled()
        })
      })

      it('still hydrates viewer interaction state from the signed-in actor', async () => {
        await getProfileData(mockDatabase, '@localuser@example.com', true, {
          currentActor: viewer,
          visitedDomain: undefined
        })

        expect(mockDatabase.getActorStatuses).toHaveBeenCalledWith(
          expect.objectContaining({ currentActorId: viewer.id })
        )
      })

      // Second layer: the SQL scope filters on a status's own recipients, which
      // cannot see through a boost. canActorReadStatus follows the announce
      // chain, so a status the query hands back anyway is still dropped.
      it('drops a status the query returned that the viewer may not read', async () => {
        const followersOnlyStatus = {
          id: 'https://example.com/users/localuser/statuses/secret',
          type: StatusType.enum.Note,
          actorId: mockLocalActor.id,
          to: [followersUrl],
          cc: [],
          text: 'followers only'
        } as unknown as Status
        ;(mockDatabase.getActorStatuses as jest.Mock).mockResolvedValue([
          followersOnlyStatus
        ])

        const result = await getProfileData(
          mockDatabase,
          '@localuser@example.com',
          false,
          { currentActor: null, visitedDomain: undefined }
        )

        expect(result?.statuses).toEqual([])
      })

      it('returns viewer-scoped pinnedStatuses (a followers-only pinned post is hidden from a non-follower)', async () => {
        const publicPinnedNote = {
          id: 'https://example.com/users/localuser/statuses/pinned-public',
          type: StatusType.enum.Note,
          actorId: mockLocalActor.id,
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: [],
          text: 'public pinned post'
        } as unknown as Status

        const followersOnlyPinnedNote = {
          id: 'https://example.com/users/localuser/statuses/pinned-followers',
          type: StatusType.enum.Note,
          // A URL id: the followers URL is trusted only on the author's host.
          actorId: 'https://example.com/users/localuser',
          actor: {
            ...localActorWithFollowers,
            id: 'https://example.com/users/localuser'
          },
          to: [followersUrl],
          cc: [],
          text: 'followers only pinned post'
        } as unknown as Status

        ;(mockDatabase.getActorStatuses as jest.Mock).mockImplementation(
          (params: { pinned?: boolean }) => {
            if (params.pinned) {
              return Promise.resolve([
                publicPinnedNote,
                followersOnlyPinnedNote
              ])
            }
            return Promise.resolve([])
          }
        )

        const nonFollowerResult = await getProfileData(
          mockDatabase,
          '@localuser@example.com',
          true,
          { currentActor: viewer, visitedDomain: undefined }
        )

        expect(nonFollowerResult?.pinnedStatuses).toEqual([publicPinnedNote])

        ;(
          mockDatabase.getAcceptedOrRequestedFollow as jest.Mock
        ).mockResolvedValue({ status: FollowStatus.enum.Accepted })

        const followerResult = await getProfileData(
          mockDatabase,
          '@localuser@example.com',
          true,
          { currentActor: viewer, visitedDomain: undefined }
        )

        expect(followerResult?.pinnedStatuses).toEqual([
          publicPinnedNote,
          followersOnlyPinnedNote
        ])
      })
    })
  })

  describe('when actor is remote (no account)', () => {
    beforeEach(() => {
      ;(mockDatabase.getActorFromUsername as jest.Mock).mockResolvedValue(
        mockRemoteActor
      )
      ;(getWebfingerSelf as jest.Mock).mockResolvedValue(
        'https://remote.com/users/remoteuser'
      )
      ;(getActorPerson as jest.Mock).mockResolvedValue(mockPerson)
      ;(getActorPosts as jest.Mock).mockResolvedValue({
        statuses: mockStatuses,
        statusesCount: null
      })
      ;(getActorCollectionCounts as jest.Mock).mockResolvedValue({
        followersCount: 20,
        followingCount: 10,
        statusesCount: null
      })
      ;(getFederationSigningActorSafe as jest.Mock).mockResolvedValue(
        mockFederationSigningActor
      )
    })

    it('should return profile data for logged in user', async () => {
      const result = await getProfileData(
        mockDatabase,
        '@remoteuser@remote.com',
        true,
        { currentActor: null, visitedDomain: undefined }
      )

      expect(result).not.toBeNull()
      expect(result?.isInternalAccount).toBe(false)
      // A remote profile keeps its plain feed: no reply-parent previews.
      expect(result).not.toHaveProperty('timelineContext')
      // Remote pins (`featured`) are not ingested, so none are loaded.
      expect(result?.pinnedStatuses).toBeUndefined()
      expect(mockDatabase.getActorFromUsername).toHaveBeenCalledWith({
        username: 'remoteuser',
        domain: 'remote.com'
      })
      // Should call remote APIs
      expect(getWebfingerSelf).toHaveBeenCalledWith({
        account: 'remoteuser@remote.com'
      })
      expect(getActorPerson).toHaveBeenCalledWith({
        actorId: 'https://remote.com/users/remoteuser',
        signingActor: mockFederationSigningActor
      })
    })

    describe('profile links', () => {
      const LINKED_URL = 'https://blog.example/'
      const linkedValue = `<a href="${LINKED_URL}">${LINKED_URL}</a>`
      const personWithLinks = (value: string): Actor => ({
        ...mockPerson,
        attachment: [{ type: 'PropertyValue', name: 'Blog', value }]
      })

      it('takes the verification from the stored field with the same name and value', async () => {
        ;(getActorPerson as jest.Mock).mockResolvedValue(
          personWithLinks(linkedValue)
        )
        ;(mockDatabase.getActorFromId as jest.Mock).mockResolvedValue({
          id: mockPerson.id,
          fields: [
            {
              name: 'Blog',
              value: linkedValue,
              verifiedAt: Date.UTC(2026, 9, 17, 12, 30)
            }
          ]
        })

        const result = await getProfileData(
          mockDatabase,
          '@remoteuser@remote.com',
          true,
          { currentActor: null, visitedDomain: undefined }
        )

        expect(result?.profileFields).toEqual([
          {
            name: 'Blog',
            value: linkedValue,
            verifiedAt: '2026-10-17T12:30:00.000Z'
          }
        ])
      })

      it('shows a changed value as not verified', async () => {
        ;(getActorPerson as jest.Mock).mockResolvedValue(
          personWithLinks(linkedValue)
        )
        ;(mockDatabase.getActorFromId as jest.Mock).mockResolvedValue({
          id: mockPerson.id,
          fields: [{ name: 'Blog', value: 'old', verifiedAt: 1700000000000 }]
        })

        const result = await getProfileData(
          mockDatabase,
          '@remoteuser@remote.com',
          true,
          { currentActor: null, visitedDomain: undefined }
        )

        expect(result?.profileFields).toEqual([
          { name: 'Blog', value: linkedValue, verifiedAt: null }
        ])
      })

      it('queues the link check with the stored and the fetched fields', async () => {
        ;(getActorPerson as jest.Mock).mockResolvedValue(
          personWithLinks(linkedValue)
        )
        const stored = [{ name: 'Blog', value: 'old' }]
        ;(mockDatabase.getActorFromId as jest.Mock).mockResolvedValue({
          id: mockPerson.id,
          fields: stored
        })

        await getProfileData(mockDatabase, '@remoteuser@remote.com', true, {
          currentActor: null,
          visitedDomain: undefined
        })

        expect(queueProfileLinkVerification).toHaveBeenCalledWith({
          actorId: mockPerson.id,
          before: stored,
          after: [{ name: 'Blog', value: linkedValue }],
          remote: true,
          renderCheckedAt: null
        })
      })

      it('passes the stored linksCheckedAt so a recent check suppresses the queue', async () => {
        ;(getActorPerson as jest.Mock).mockResolvedValue(
          personWithLinks(linkedValue)
        )
        const checkedAt = Date.now() - 60_000
        ;(mockDatabase.getActorFromId as jest.Mock).mockResolvedValue({
          id: mockPerson.id,
          fields: [{ name: 'Blog', value: linkedValue }],
          // updatedAt is old, but only linksCheckedAt is the gate.
          updatedAt: Date.now() - 10 * 86_400_000,
          linksCheckedAt: checkedAt
        })

        await getProfileData(mockDatabase, '@remoteuser@remote.com', true, {
          currentActor: null,
          visitedDomain: undefined
        })

        expect(queueProfileLinkVerification).toHaveBeenCalledWith(
          expect.objectContaining({ remote: true, renderCheckedAt: checkedAt })
        )
      })
    })

    it('signs all remote federation fetches with the dedicated instance actor', async () => {
      // Remote actors hosted on authorized-fetch ("secure mode") instances
      // reject unsigned requests with 401. Federation fetches must therefore be
      // signed by the headless instance actor — never the viewer's user actor,
      // which may be absent or unservable — so the profile resolves instead of
      // 404ing. See getFederationSigningActor.
      await getProfileData(mockDatabase, '@remoteuser@remote.com', true, {
        currentActor: null,
        visitedDomain: 'visited.example'
      })

      expect(getFederationSigningActorSafe).toHaveBeenCalledWith(
        mockDatabase,
        expect.any(String),
        { domain: 'visited.example' }
      )
      expect(getActorPerson).toHaveBeenCalledWith({
        actorId: 'https://remote.com/users/remoteuser',
        signingActor: mockFederationSigningActor
      })
      expect(getActorPosts).toHaveBeenCalledWith({
        database: mockDatabase,
        person: mockPerson,
        pageUrl: undefined,
        signingActor: mockFederationSigningActor
      })
      expect(getActorCollectionCounts).toHaveBeenCalledWith({
        person: mockPerson,
        signingActor: mockFederationSigningActor
      })
    })

    it('resolves serverSoftware for remote actors', async () => {
      vi.mocked(getServerSoftwareInfo).mockResolvedValueOnce({
        name: 'mastodon',
        version: '4.3.0'
      })

      const result = await getProfileData(
        mockDatabase,
        '@remoteuser@remote.com',
        true,
        { currentActor: null, visitedDomain: undefined }
      )

      expect(getServerSoftwareInfo).toHaveBeenCalledWith('remote.com')
      expect(result?.serverSoftware).toEqual({
        name: 'mastodon',
        version: '4.3.0'
      })
    })

    it('persists the fetched profile snapshot and collection counts for known actors', async () => {
      ;(getActorCollectionCounts as jest.Mock).mockResolvedValue({
        followersCount: 5370,
        followingCount: 519,
        statusesCount: null
      })

      const result = await getProfileData(
        mockDatabase,
        '@remoteuser@remote.com',
        true,
        { currentActor: null, visitedDomain: undefined }
      )

      expect(result).toMatchObject({
        followersCount: 5370,
        followingCount: 519
      })
      // Same field set recordActorIfNeeded persists (getPersistableProfile),
      // so both refresh paths write consistent snapshots.
      expect(mockDatabase.updateActor).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: mockPerson.id,
          name: 'Remote User',
          summary: 'A remote user',
          manuallyApprovesFollowers: false,
          fields: []
        })
      )
      expect(mockDatabase.setActorCounters).toHaveBeenCalledWith({
        actorId: mockPerson.id,
        followersCount: 5370,
        followingCount: 519,
        statusCount: null
      })
    })

    it('preserves null followersCount and followingCount when collections are private or inaccessible', async () => {
      ;(getActorCollectionCounts as jest.Mock).mockResolvedValue({
        followersCount: null,
        followingCount: null,
        statusesCount: 100
      })

      const result = await getProfileData(
        mockDatabase,
        '@remoteuser@remote.com',
        true,
        { currentActor: null, visitedDomain: undefined }
      )

      expect(result).toMatchObject({
        followersCount: null,
        followingCount: null,
        statusesCount: 100
      })
      expect(mockDatabase.setActorCounters).toHaveBeenCalledWith({
        actorId: mockPerson.id,
        followersCount: null,
        followingCount: null,
        statusCount: 100
      })
    })

    it('creates newly discovered remote actor in database when persistedActor does not exist', async () => {
      ;(mockDatabase.getActorFromUsername as jest.Mock).mockResolvedValue(null)
      // No row under person.id yet — the create branch.
      ;(mockDatabase.getActorFromId as jest.Mock).mockResolvedValue(null)
      ;(getActorCollectionCounts as jest.Mock).mockResolvedValue({
        followersCount: 100,
        followingCount: 50,
        statusesCount: 10
      })

      const result = await getProfileData(
        mockDatabase,
        '@remoteuser@remote.com',
        true,
        { currentActor: null, visitedDomain: undefined }
      )

      expect(result).not.toBeNull()
      expect(mockDatabase.createActor).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: mockPerson.id,
          username: mockPerson.preferredUsername,
          domain: 'remote.com',
          name: 'Remote User',
          summary: 'A remote user'
        })
      )
      expect(mockDatabase.setActorCounters).toHaveBeenCalledWith({
        actorId: mockPerson.id,
        followersCount: 100,
        followingCount: 50,
        statusCount: 10
      })
    })

    it('passes the requested remote status page cursor to the outbox loader', async () => {
      await getProfileData(mockDatabase, '@remoteuser@remote.com', true, {
        currentActor: null,
        visitedDomain: undefined,
        statusPageUrl:
          'https://remote.com/users/remoteuser/outbox?page=true&max_id=1'
      })

      expect(getActorPosts).toHaveBeenCalledWith({
        database: mockDatabase,
        person: mockPerson,
        pageUrl:
          'https://remote.com/users/remoteuser/outbox?page=true&max_id=1',
        signingActor: mockFederationSigningActor
      })
    })

    describe('viewer state overlay', () => {
      const viewer = {
        id: 'viewer-actor-id',
        username: 'viewer',
        domain: 'example.com'
      } as unknown as DomainActor

      const remoteActorId = 'https://remote.com/users/remoteuser'

      const liveNote: Status = {
        id: `${remoteActorId}/statuses/stored-liked`,
        actorId: remoteActorId,
        actor: null,
        to: [],
        cc: [],
        edits: [],
        isLocalActor: false,
        createdAt: 100,
        updatedAt: 100,
        type: StatusType.enum.Note,
        url: `${remoteActorId}/statuses/stored-liked`,
        text: 'Live status content',
        summary: null,
        reply: '',
        replies: [],
        actorAnnounceStatusId: null,
        isActorLiked: false,
        isActorBookmarked: false,
        totalLikes: 0,
        totalShares: 0,
        attachments: [],
        tags: []
      }

      beforeEach(() => {
        ;(getActorPosts as jest.Mock).mockResolvedValueOnce({
          statuses: [liveNote],
          statusesCount: 1,
          nextPageUrl: null,
          prevPageUrl: null
        })
      })

      it('a stored, liked status comes back with isActorLiked true on the first page, keeping its live text', async () => {
        ;(mockDatabase.getStatusesByIds as jest.Mock).mockResolvedValueOnce([
          {
            id: liveNote.id,
            actorId: remoteActorId,
            to: [ACTIVITY_STREAM_PUBLIC],
            cc: [],
            type: StatusType.enum.Note,
            isActorLiked: true,
            isActorBookmarked: false,
            actorAnnounceStatusId: null,
            totalLikes: 1,
            text: 'Stale stored text that must not overwrite live'
          }
        ])

        const result = await getProfileData(
          mockDatabase,
          '@remoteuser@remote.com',
          true,
          { currentActor: viewer, visitedDomain: undefined }
        )

        expect(mockDatabase.getStatusesByIds).toHaveBeenCalledWith({
          statusIds: [liveNote.id],
          currentActorId: viewer.id,
          withReplies: false
        })
        expect(result?.statuses).toHaveLength(1)
        expect(result?.statuses[0].id).toBe(liveNote.id)
        const note = result?.statuses[0] as StatusNote
        expect(note.isActorLiked).toBe(true)
        expect(note.totalLikes).toBe(1)
        expect(note.text).toBe('Live status content')
      })

      it('a signed-out call leaves the live flags alone', async () => {
        const result = await getProfileData(
          mockDatabase,
          '@remoteuser@remote.com',
          true,
          { currentActor: null, visitedDomain: undefined }
        )

        expect(mockDatabase.getStatusesByIds).not.toHaveBeenCalled()
        const note = result?.statuses[0] as StatusNote
        expect(note.isActorLiked).toBe(false)
        expect(note.isActorBookmarked).toBe(false)
      })
    })

    // `getProfileIdentity` returns no statuses, so it must not pay for the
    // stored viewer-state overlay on them.
    describe('profile identity', () => {
      const viewer = {
        id: 'viewer-actor-id',
        username: 'viewer',
        domain: 'example.com'
      } as unknown as DomainActor

      const liveNote: Status = {
        id: 'https://remote.com/users/remoteuser/statuses/live-1',
        actorId: 'https://remote.com/users/remoteuser',
        actor: null,
        to: [],
        cc: [],
        edits: [],
        isLocalActor: false,
        createdAt: 100,
        updatedAt: 100,
        type: StatusType.enum.Note,
        url: 'https://remote.com/users/remoteuser/statuses/live-1',
        text: 'Live status content',
        summary: null,
        reply: '',
        replies: [],
        actorAnnounceStatusId: null,
        isActorLiked: false,
        isActorBookmarked: false,
        totalLikes: 0,
        totalShares: 0,
        attachments: [],
        tags: []
      }

      it('never calls getStatusesByIds, even for a signed-in viewer', async () => {
        ;(getActorPosts as jest.Mock).mockResolvedValueOnce({
          statuses: [liveNote],
          statusesCount: 1
        })

        const result = await getProfileIdentity(
          mockDatabase,
          '@remoteuser@remote.com',
          true,
          { currentActor: viewer, visitedDomain: undefined }
        )

        expect(result).not.toBeNull()
        expect(result?.person.id).toBe(mockPerson.id)
        expect(mockDatabase.getStatusesByIds).not.toHaveBeenCalled()
      })
    })

    // The overlay is best-effort: a failed stored-row lookup must not fail the
    // profile, it just leaves the live flags as the outbox reported them.
    it('returns the live statuses when getStatusesByIds rejects', async () => {
      const viewer = {
        id: 'viewer-actor-id',
        username: 'viewer',
        domain: 'example.com'
      } as unknown as DomainActor
      const liveNote: Status = {
        id: 'https://remote.com/users/remoteuser/statuses/live-2',
        actorId: 'https://remote.com/users/remoteuser',
        actor: null,
        to: [],
        cc: [],
        edits: [],
        isLocalActor: false,
        createdAt: 100,
        updatedAt: 100,
        type: StatusType.enum.Note,
        url: 'https://remote.com/users/remoteuser/statuses/live-2',
        text: 'Live status content',
        summary: null,
        reply: '',
        replies: [],
        actorAnnounceStatusId: null,
        isActorLiked: false,
        isActorBookmarked: false,
        totalLikes: 0,
        totalShares: 0,
        attachments: [],
        tags: []
      }
      ;(getActorPosts as jest.Mock).mockResolvedValueOnce({
        statuses: [liveNote],
        statusesCount: 1
      })
      ;(mockDatabase.getStatusesByIds as jest.Mock).mockRejectedValueOnce(
        new Error('stored row lookup failed')
      )

      const result = await getProfileData(
        mockDatabase,
        '@remoteuser@remote.com',
        true,
        { currentActor: viewer, visitedDomain: undefined }
      )

      expect(mockDatabase.getStatusesByIds).toHaveBeenCalled()
      expect(result?.statuses).toEqual([liveNote])
    })

    // A remote actor's attachments are whatever their statuses brought here
    // when they federated in, which includes followers-only posts delivered to
    // a local follower. `getActorPosts` reads the remote outbox (public by
    // construction), so the attachment query is the only one that needs
    // scoping — and it is reached on a different branch from the local one, so
    // it needs its own coverage.
    it('scopes a remote actor gallery to what the viewer may read', async () => {
      const viewer = {
        id: 'viewer-actor-id',
        username: 'viewer',
        domain: 'example.com'
      } as unknown as DomainActor

      await getProfileData(mockDatabase, '@remoteuser@remote.com', true, {
        currentActor: viewer,
        visitedDomain: undefined
      })

      expect(mockDatabase.getAttachmentsForActor).toHaveBeenCalledWith({
        actorId: mockPerson.id,
        publicOnly: false,
        visibleToActorId: viewer.id,
        includeFollowersOnly: false,
        followersAudience: mockPerson.followers
      })
    })

    it('restricts a remote actor gallery to public attachments with no viewer', async () => {
      await getProfileData(mockDatabase, '@remoteuser@remote.com', true, {
        currentActor: null,
        visitedDomain: undefined
      })

      expect(mockDatabase.getAttachmentsForActor).toHaveBeenCalledWith(
        expect.objectContaining({
          publicOnly: true,
          visibleToActorId: null,
          includeFollowersOnly: false
        })
      )
    })

    it('offers no gallery for remote actors', async () => {
      const result = await getProfileData(
        mockDatabase,
        '@remoteuser@remote.com',
        true,
        { currentActor: null, visitedDomain: undefined }
      )

      expect(result?.gallerySubviews).toEqual([])
      expect(mockDatabase.getActorHasGalleryMedia).not.toHaveBeenCalled()
    })

    it('should return hasFitnessData as false for remote actors', async () => {
      const result = await getProfileData(
        mockDatabase,
        '@remoteuser@remote.com',
        true,
        { currentActor: null, visitedDomain: undefined }
      )

      expect(result).not.toBeNull()
      expect(result?.hasFitnessData).toBe(false)
    })

    it('returns isPixelfed as true and falls back to status attachments when DB attachments are empty', async () => {
      vi.mocked(isPixelfedActor).mockResolvedValueOnce(true)
      const mockAttachment: Attachment = {
        id: 'att-1',
        actorId: mockPerson.id,
        statusId: 'status-1',
        type: 'Document',
        mediaType: 'image/jpeg',
        url: 'https://pixelfed.example/image.jpg',
        name: 'Sample',
        createdAt: 1000,
        updatedAt: 1000
      }
      vi.mocked(getActorPosts).mockResolvedValueOnce({
        statuses: [
          {
            id: 'status-1',
            url: 'https://pixelfed.example/p/user/1',
            actorId: mockPerson.id,
            actor: null,
            type: StatusType.enum.Note,
            text: 'Test',
            to: [],
            cc: [],
            edits: [],
            reply: '',
            replies: [],
            totalReplies: 1,
            actorAnnounceStatusId: null,
            isActorLiked: false,
            isActorBookmarked: false,
            totalLikes: 5,
            totalShares: 2,
            attachments: [mockAttachment],
            tags: [],
            createdAt: 1000,
            updatedAt: 1000,
            isLocalActor: false
          }
        ],
        statusesCount: 1,
        nextPageUrl: null,
        prevPageUrl: null
      })
      vi.mocked(mockDatabase.getAttachmentsForActor).mockResolvedValueOnce([])

      const result = await getProfileData(
        mockDatabase,
        '@remoteuser@remote.com',
        true,
        { currentActor: null, visitedDomain: undefined }
      )

      expect(result).not.toBeNull()
      expect(result?.isPixelfed).toBe(true)
      expect(result?.isMediaService).toBe(true)
      expect(result?.isMediaOnly).toBe(true)
      expect(result?.attachments).toEqual([mockAttachment])
    })

    it('returns isMediaOnly as true when isPeerTubeActor is true', async () => {
      vi.mocked(isPeerTubeActor).mockResolvedValueOnce(true)
      const mockAttachment: Attachment = {
        id: 'att-video-1',
        actorId: mockPerson.id,
        statusId: 'status-video-1',
        type: 'Document',
        mediaType: 'video/mp4',
        url: 'https://peertube.example/video.mp4',
        name: 'PeerTube Video',
        createdAt: 1000,
        updatedAt: 1000
      }
      vi.mocked(getActorPosts).mockResolvedValueOnce({
        statuses: [
          {
            id: 'status-video-1',
            url: 'https://peertube.example/videos/watch/1',
            actorId: mockPerson.id,
            actor: null,
            type: StatusType.enum.Note,
            text: 'Video description',
            to: [],
            cc: [],
            edits: [],
            reply: '',
            replies: [],
            totalReplies: 0,
            actorAnnounceStatusId: null,
            isActorLiked: false,
            isActorBookmarked: false,
            totalLikes: 10,
            totalShares: 3,
            attachments: [mockAttachment],
            tags: [],
            createdAt: 1000,
            updatedAt: 1000,
            isLocalActor: false
          }
        ],
        statusesCount: 1,
        nextPageUrl: null,
        prevPageUrl: null
      })
      vi.mocked(mockDatabase.getAttachmentsForActor).mockResolvedValueOnce([])

      const result = await getProfileData(
        mockDatabase,
        '@remoteuser@remote.com',
        true,
        { currentActor: null, visitedDomain: undefined }
      )

      expect(result).not.toBeNull()
      expect(result?.isPeerTube).toBe(true)
      expect(result?.isMediaService).toBe(true)
      expect(result?.isMediaOnly).toBe(true)
      expect(result?.attachments).toEqual([mockAttachment])
    })

    it('filters out non-visual attachments in fallback attachments', async () => {
      vi.mocked(isPeerTubeActor).mockResolvedValueOnce(true)
      const mockVideoAttachment: Attachment = {
        id: 'att-video-1',
        actorId: mockPerson.id,
        statusId: 'status-video-1',
        type: 'Document',
        mediaType: 'video/mp4',
        url: 'https://peertube.example/video.mp4',
        name: 'PeerTube Video',
        createdAt: 1000,
        updatedAt: 1000
      }
      const mockAudioAttachment: Attachment = {
        id: 'att-audio-1',
        actorId: mockPerson.id,
        statusId: 'status-video-1',
        type: 'Document',
        mediaType: 'audio/mp3',
        url: 'https://peertube.example/audio.mp3',
        name: 'Audio Track',
        createdAt: 1000,
        updatedAt: 1000
      }
      vi.mocked(getActorPosts).mockResolvedValueOnce({
        statuses: [
          {
            id: 'status-video-1',
            url: 'https://peertube.example/videos/watch/1',
            actorId: mockPerson.id,
            actor: null,
            type: StatusType.enum.Note,
            text: 'Video description',
            to: [],
            cc: [],
            edits: [],
            reply: '',
            replies: [],
            totalReplies: 0,
            actorAnnounceStatusId: null,
            isActorLiked: false,
            isActorBookmarked: false,
            totalLikes: 10,
            totalShares: 3,
            attachments: [mockVideoAttachment, mockAudioAttachment],
            tags: [],
            createdAt: 1000,
            updatedAt: 1000,
            isLocalActor: false
          }
        ],
        statusesCount: 1,
        nextPageUrl: null,
        prevPageUrl: null
      })
      vi.mocked(mockDatabase.getAttachmentsForActor).mockResolvedValueOnce([])

      const result = await getProfileData(
        mockDatabase,
        '@remoteuser@remote.com',
        true,
        { currentActor: null, visitedDomain: undefined }
      )

      expect(result).not.toBeNull()
      expect(result?.attachments).toEqual([mockVideoAttachment])
    })

    it('should return null for anonymous user without calling remote APIs', async () => {
      const result = await getProfileData(
        mockDatabase,
        '@remoteuser@remote.com',
        false,
        { currentActor: null, visitedDomain: undefined }
      )

      expect(result).toBeNull()
      expect(mockDatabase.getActorFromUsername).toHaveBeenCalledWith({
        username: 'remoteuser',
        domain: 'remote.com'
      })
      // Should NOT call expensive remote APIs — including the signer, so an
      // anonymous page view never resolves or provisions the instance actor.
      expect(getWebfingerSelf).not.toHaveBeenCalled()
      expect(getFederationSigningActorSafe).not.toHaveBeenCalled()
      expect(getActorPerson).not.toHaveBeenCalled()
      expect(getActorPosts).not.toHaveBeenCalled()
      expect(getActorCollectionCounts).not.toHaveBeenCalled()
    })

    it('omits the signing actor entirely when no instance actor is available', async () => {
      // getFederationSigningActorSafe owns the warn-and-degrade handling and
      // returns undefined when the instance actor could not be resolved. The
      // fetch must then fall back to an unsigned request (no `signingActor`
      // key at all) rather than passing `signingActor: undefined` downstream.
      ;(getFederationSigningActorSafe as jest.Mock).mockResolvedValue(undefined)

      const result = await getProfileData(
        mockDatabase,
        '@remoteuser@remote.com',
        true,
        { currentActor: null, visitedDomain: undefined }
      )

      expect(result).not.toBeNull()
      const personCall = (getActorPerson as jest.Mock).mock.calls[0][0]
      expect(personCall).toEqual({
        actorId: 'https://remote.com/users/remoteuser'
      })
      expect('signingActor' in personCall).toBe(false)
      const postsCall = (getActorPosts as jest.Mock).mock.calls[0][0]
      expect('signingActor' in postsCall).toBe(false)
    })

    // Fix A: the update-vs-create decision is keyed on the id actually written
    // (person.id), not on the handle persistedActor was resolved from, and the
    // insert survives a concurrent loser + a federation gate fronts the fetch.
    describe('remote actor persistence hardening', () => {
      // A split-domain deployment: the handle is @llun@llun.dev but the actor
      // id lives on social.llun.dev, so getActorFromUsername (keyed on the
      // handle domain) misses while getActorFromId (keyed on person.id) hits.
      const splitDomainPerson: Actor = {
        ...mockPerson,
        id: 'https://social.llun.dev/users/llun',
        preferredUsername: 'llun'
      }

      it('updates the existing row keyed on person.id, not the handle, on a split-domain host', async () => {
        // Handle lookup misses (its domain differs from the stored id's host).
        ;(mockDatabase.getActorFromUsername as jest.Mock).mockResolvedValue(
          null
        )
        ;(getWebfingerSelf as jest.Mock).mockResolvedValue(splitDomainPerson.id)
        ;(getActorPerson as jest.Mock).mockResolvedValue(splitDomainPerson)
        // A row already exists under person.id.
        ;(mockDatabase.getActorFromId as jest.Mock).mockResolvedValue({
          id: splitDomainPerson.id
        })

        const result = await getProfileData(
          mockDatabase,
          '@llun@llun.dev',
          true,
          { currentActor: null, visitedDomain: undefined }
        )

        expect(result).not.toBeNull()
        expect(mockDatabase.getActorFromId).toHaveBeenCalledWith({
          id: splitDomainPerson.id
        })
        expect(mockDatabase.updateActor).toHaveBeenCalledWith(
          expect.objectContaining({ actorId: splitDomainPerson.id })
        )
        expect(mockDatabase.createActor).not.toHaveBeenCalled()
      })

      it('recovers by updating when a concurrent insert already claimed the id', async () => {
        ;(mockDatabase.getActorFromUsername as jest.Mock).mockResolvedValue(
          null
        )
        // No row when we look, so we take the create branch...
        ;(mockDatabase.getActorFromId as jest.Mock).mockResolvedValue(null)
        // ...but a concurrent render wins the insert first.
        ;(mockDatabase.createActor as jest.Mock).mockRejectedValue(
          Object.assign(new Error('UNIQUE constraint failed: actors.id'), {
            code: 'SQLITE_CONSTRAINT_UNIQUE'
          })
        )

        const result = await getProfileData(
          mockDatabase,
          '@remoteuser@remote.com',
          true,
          { currentActor: null, visitedDomain: undefined }
        )

        expect(result).not.toBeNull()
        expect(mockDatabase.createActor).toHaveBeenCalled()
        expect(mockDatabase.updateActor).toHaveBeenCalledWith(
          expect.objectContaining({ actorId: mockPerson.id })
        )
      })

      it.each([
        ['a private key', { privateKey: 'local-private-key' }],
        ['an account', { account: { id: 'account-id' } }]
      ])(
        'never writes a fetched profile onto a local actor row (one with %s)',
        async (_label, localFields) => {
          // A remote handle whose WebFinger resolves to one of OUR actor ids.
          const localPerson: Actor = {
            ...mockPerson,
            id: 'https://example.com/users/alice',
            publicKey: {
              id: 'https://example.com/users/alice#main-key',
              owner: 'https://example.com/users/alice',
              publicKeyPem: 'ATTACKER KEY'
            }
          }
          ;(mockDatabase.getActorFromUsername as jest.Mock).mockResolvedValue(
            null
          )
          ;(getWebfingerSelf as jest.Mock).mockResolvedValue(localPerson.id)
          ;(getActorPerson as jest.Mock).mockResolvedValue(localPerson)
          ;(mockDatabase.getActorFromId as jest.Mock).mockResolvedValue({
            id: localPerson.id,
            ...localFields
          })

          const result = await getProfileData(
            mockDatabase,
            '@setup@evil.example',
            true,
            { currentActor: null, visitedDomain: undefined }
          )

          expect(result).not.toBeNull()
          expect(mockDatabase.updateActor).not.toHaveBeenCalled()
          expect(mockDatabase.createActor).not.toHaveBeenCalled()
          expect(mockDatabase.setActorCounters).not.toHaveBeenCalled()
        }
      )

      // The alias's collections are as untrusted as its key: an existing row
      // reached through a `self` link that is not its id gets no writes at all,
      // counters included. getProfileData.actorBinding.test.ts covers the key.
      it('writes nothing, counters included, for an existing row reached through an alias', async () => {
        ;(mockDatabase.getActorFromUsername as jest.Mock).mockResolvedValue(
          null
        )
        ;(getWebfingerSelf as jest.Mock).mockResolvedValue(
          'https://remote.com/media/upload.json'
        )

        const result = await getProfileData(
          mockDatabase,
          '@x@evil.example',
          true,
          { currentActor: null, visitedDomain: undefined }
        )

        expect(result?.person).toBe(mockPerson)
        expect(mockDatabase.updateActor).not.toHaveBeenCalled()
        expect(mockDatabase.createActor).not.toHaveBeenCalled()
        expect(mockDatabase.setActorCounters).not.toHaveBeenCalled()
      })

      it('rethrows a non-unique insert error', async () => {
        ;(mockDatabase.getActorFromUsername as jest.Mock).mockResolvedValue(
          null
        )
        ;(mockDatabase.getActorFromId as jest.Mock).mockResolvedValue(null)
        ;(mockDatabase.createActor as jest.Mock).mockRejectedValue(
          new Error('connection reset')
        )

        await expect(
          getProfileData(mockDatabase, '@remoteuser@remote.com', true, {
            currentActor: null,
            visitedDomain: undefined
          })
        ).rejects.toThrow('connection reset')
      })

      it('does not fetch or persist an actor from a non-federatable domain', async () => {
        ;(canFederateWithDomain as jest.Mock).mockResolvedValue(false)

        const result = await getProfileData(
          mockDatabase,
          '@remoteuser@remote.com',
          true,
          { currentActor: null, visitedDomain: undefined }
        )

        expect(result).toBeNull()
        expect(getActorPerson).not.toHaveBeenCalled()
        expect(mockDatabase.createActor).not.toHaveBeenCalled()
        expect(mockDatabase.updateActor).not.toHaveBeenCalled()
      })

      it('returns null when federation policy cannot be decided for a remote profile', async () => {
        ;(canFederateWithDomain as jest.Mock).mockRejectedValue(
          new FederationPolicyUnavailableError()
        )

        const result = await getProfileData(
          mockDatabase,
          '@remoteuser@remote.com',
          true,
          { currentActor: null, visitedDomain: undefined }
        )

        expect(result).toBeNull()
        expect(getActorPerson).not.toHaveBeenCalled()
      })

      it('rethrows any other federation check failure', async () => {
        ;(canFederateWithDomain as jest.Mock).mockRejectedValue(
          new Error('settings exploded')
        )

        await expect(
          getProfileData(mockDatabase, '@remoteuser@remote.com', true, {
            currentActor: null,
            visitedDomain: undefined
          })
        ).rejects.toThrow('settings exploded')
      })

      // The WebFinger id can be federatable while the server's own canonical
      // person.id lands on a host that is not — the id actually written. The
      // second gate must refuse that after the fetch, before any persist.
      it('refuses to persist when person.id resolves to a non-federatable host', async () => {
        ;(mockDatabase.getActorFromUsername as jest.Mock).mockResolvedValue(
          null
        )
        ;(getWebfingerSelf as jest.Mock).mockResolvedValue(
          'https://llun.dev/users/llun'
        )
        ;(getActorPerson as jest.Mock).mockResolvedValue(splitDomainPerson)
        ;(canFederateWithDomain as jest.Mock).mockImplementation(
          async (_database: unknown, value: string) =>
            !value.includes('social.llun.dev')
        )

        const result = await getProfileData(
          mockDatabase,
          '@llun@llun.dev',
          true,
          { currentActor: null, visitedDomain: undefined }
        )

        expect(result).toBeNull()
        // The first gate passed, so the fetch happened...
        expect(getActorPerson).toHaveBeenCalled()
        // ...but the person.id gate refused the write.
        expect(mockDatabase.createActor).not.toHaveBeenCalled()
        expect(mockDatabase.updateActor).not.toHaveBeenCalled()
      })

      it('resolves without persisting when handle confirmation hits unavailable federation policy for a never-stored actor', async () => {
        const personWithAlias: Actor = {
          ...mockPerson,
          webfinger: 'remoteuser@alias.test'
        }
        ;(mockDatabase.getActorFromUsername as jest.Mock).mockResolvedValue(
          null
        )
        ;(mockDatabase.getActorFromId as jest.Mock).mockResolvedValue(null)
        ;(getActorPerson as jest.Mock).mockResolvedValue(personWithAlias)
        fetchMock.mockResponseOnce(async () => ({
          status: 404,
          body: 'Not Found'
        }))
        ;(canFederateWithDomain as jest.Mock).mockImplementation(
          async (_database: unknown, value: string) => {
            if (value.includes('alias.test')) {
              throw new FederationPolicyUnavailableError()
            }
            return true
          }
        )

        const result = await getProfileData(
          mockDatabase,
          '@remoteuser@remote.com',
          true,
          { currentActor: null, visitedDomain: undefined }
        )

        expect(result?.person).toEqual(personWithAlias)
        expect(mockDatabase.createActor).not.toHaveBeenCalled()
        expect(mockDatabase.updateActor).not.toHaveBeenCalled()
        expect(mockDatabase.setActorCounters).not.toHaveBeenCalled()
      })
    })
  })

  describe('when actor does not exist', () => {
    beforeEach(() => {
      ;(mockDatabase.getActorFromUsername as jest.Mock).mockResolvedValue(null)
      ;(getWebfingerSelf as jest.Mock).mockResolvedValue(null)
    })

    it('should return null for logged in user', async () => {
      const result = await getProfileData(
        mockDatabase,
        '@nonexistent@example.com',
        true,
        { currentActor: null, visitedDomain: undefined }
      )

      expect(result).toBeNull()
      expect(getWebfingerSelf).toHaveBeenCalledWith({
        account: 'nonexistent@example.com'
      })
    })

    it('should return null for anonymous user', async () => {
      const result = await getProfileData(
        mockDatabase,
        '@nonexistent@example.com',
        false,
        { currentActor: null, visitedDomain: undefined }
      )

      expect(result).toBeNull()
      // Should not call remote APIs for anonymous user
      expect(getWebfingerSelf).not.toHaveBeenCalled()
    })
  })

  describe('default parameter behavior', () => {
    it('should default isLoggedIn to true for backward compatibility', async () => {
      ;(mockDatabase.getActorFromUsername as jest.Mock).mockResolvedValue(
        mockRemoteActor
      )
      ;(getWebfingerSelf as jest.Mock).mockResolvedValue(
        'https://remote.com/users/remoteuser'
      )
      ;(getActorPerson as jest.Mock).mockResolvedValue(mockPerson)
      ;(getActorPosts as jest.Mock).mockResolvedValue({
        statuses: mockStatuses,
        statusesCount: 0
      })
      ;(getActorCollectionCounts as jest.Mock).mockResolvedValue({
        followersCount: 20,
        followingCount: 10,
        statusesCount: 0
      })
      ;(getFederationSigningActorSafe as jest.Mock).mockResolvedValue(
        mockFederationSigningActor
      )

      // Call without isLoggedIn parameter
      const result = await getProfileData(
        mockDatabase,
        '@remoteuser@remote.com',
        undefined,
        { currentActor: null, visitedDomain: undefined }
      )

      expect(result).not.toBeNull()
      // Should have called remote APIs since default is true
      expect(getWebfingerSelf).toHaveBeenCalled()
    })
  })
})

// The argument tests above pin what is asked; this pins what the answer is,
// end to end on a real database: the tab's presence must not tell a stranger
// that a followers-only gallery photo exists.
describe('getProfileData gallery presence', () => {
  const { actors } = DatabaseSeed
  const table = getTestDatabaseTable()

  beforeAll(async () => {
    await databaseBeforeAll(table)
  })

  describe.each(table)('%s', (_, database) => {
    const ownerId = actors.empty.id
    const handle = '@test6@llun.test'

    beforeAll(async () => {
      await seedDatabase(database)
      await database.createFollow({
        actorId: actors.extra.id,
        targetActorId: ownerId,
        inbox: `${ownerId}/inbox`,
        sharedInbox: `https://${TEST_DOMAIN}/inbox`,
        status: FollowStatus.enum.Accepted
      })

      const statusId = `${ownerId}/statuses/profile-gallery-followers`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: ownerId,
        to: [`${ownerId}/followers`],
        cc: [],
        text: 'followers only'
      })
      const media = await database.createMedia({
        actorId: ownerId,
        original: {
          path: '/test/profile-gallery.jpg',
          bytes: 10,
          mimeType: 'image/jpeg',
          metaData: { width: 10, height: 10 }
        },
        details: { inGallery: true, subjectName: 'Red Fox' }
      })
      await database.createAttachment({
        actorId: ownerId,
        statusId,
        mediaType: 'image/jpeg',
        url: '/test/profile-gallery.jpg',
        mediaId: media!.id
      })
      // A public post with no gallery media must not make the tab appear.
      await database.createNote({
        id: `${ownerId}/statuses/profile-gallery-public`,
        url: `${ownerId}/statuses/profile-gallery-public`,
        actorId: ownerId,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'public'
      })
    })

    afterAll(async () => {
      await database.destroy()
    })

    const presenceFor = async (viewerId: string | null) => {
      const currentActor = viewerId
        ? await database.getActorFromId({ id: viewerId })
        : null
      const result = await getProfileData(database, handle, true, {
        currentActor,
        visitedDomain: undefined
      })
      return {
        gallerySubviews: result?.gallerySubviews
      }
    }

    it.each([
      {
        description: 'a logged-out visitor',
        viewerId: null,
        expected: { gallerySubviews: [] }
      },
      {
        description: 'a signed-in stranger',
        viewerId: actors.replyAuthor.id,
        expected: { gallerySubviews: [] }
      },
      {
        description: 'a follower',
        viewerId: actors.extra.id,
        // `mapPublic` is on by default, `lifeListPublic` off.
        expected: {
          gallerySubviews: ['subjects', 'recent', 'map']
        }
      },
      {
        description: 'the owner',
        viewerId: ownerId,
        expected: {
          gallerySubviews: ['subjects', 'recent', 'map', 'life-list']
        }
      }
    ])('answers $description', async ({ viewerId, expected }) => {
      expect(await presenceFor(viewerId)).toEqual(expected)
    })
  })
})

describe('getProfileData album presence', () => {
  const { actors } = DatabaseSeed
  const table = getTestDatabaseTable()

  beforeAll(async () => {
    await databaseBeforeAll(table)
  })

  describe.each(table)('%s', (_, database) => {
    const followerId = actors.extra.id
    const strangerId = actors.replyAuthor.id
    const mentionedId = actors.pollAuthor.id

    beforeAll(async () => {
      await seedDatabase(database)
    })

    afterAll(async () => {
      await database.destroy()
    })

    const createOwner = async (
      tag: string,
      overrides: Partial<Parameters<Database['createAccount']>[0]> = {}
    ) => {
      const username = `album-presence-${tag}-${crypto.randomUUID().slice(0, 8)}`
      const domain = 'llun.test'
      const actorId = `https://${domain}/users/${username}`
      await database.createAccount({
        email: `${username}@${domain}`,
        username,
        passwordHash: TEST_PASSWORD_HASH,
        domain,
        privateKey: `privateKey-${username}`,
        publicKey: `publicKey-${username}`,
        ...overrides
      })
      await database.createFollow({
        actorId: followerId,
        targetActorId: actorId,
        inbox: `${actorId}/inbox`,
        sharedInbox: `https://${domain}/inbox`,
        status: FollowStatus.enum.Accepted
      })
      return {
        actorId,
        username,
        handle: `@${username}@${domain}`,
        followersUrl: `${actorId}/followers`
      }
    }

    const presenceFor = async (handle: string, viewerId: string | null) => {
      const currentActor = viewerId
        ? await database.getActorFromId({ id: viewerId })
        : null
      const result = await getProfileData(
        database,
        handle,
        Boolean(currentActor),
        { currentActor, visitedDomain: undefined }
      )
      return {
        gallerySubviews: result?.gallerySubviews
      }
    }

    it('shows only albums to a logged-out visitor when an actor has a public album with hidden-from-gallery photo on a public post', async () => {
      const owner = await createOwner('public-hidden')
      const media = await database.createMedia({
        actorId: owner.actorId,
        original: {
          path: '/test/public-hidden.jpg',
          bytes: 10,
          mimeType: 'image/jpeg',
          metaData: { width: 10, height: 10 }
        },
        details: { inGallery: false }
      })
      const statusId = `${owner.actorId}/statuses/public-hidden-post`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: owner.actorId,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'public post'
      })
      await database.createAttachment({
        actorId: owner.actorId,
        statusId,
        mediaType: 'image/jpeg',
        url: '/test/public-hidden.jpg',
        mediaId: media!.id
      })
      const album = await database.createGalleryAlbumWithinLimit({
        actorId: owner.actorId,
        title: 'Public Album',
        visibility: 'public',
        limit: 50
      })
      if (album.status !== 'created') throw new Error('album not created')
      await database.addGalleryAlbumItems({
        albumId: album.album.id,
        actorId: owner.actorId,
        mediaIds: [media!.id],
        limit: 100
      })

      const presence = await presenceFor(owner.handle, null)
      expect(presence).toEqual({
        gallerySubviews: ['albums']
      })
    })

    it('shows no Gallery tab to a logged-out visitor and shows albums to a follower when the photo is followers-only', async () => {
      const owner = await createOwner('followers-hidden')
      const media = await database.createMedia({
        actorId: owner.actorId,
        original: {
          path: '/test/followers-hidden.jpg',
          bytes: 10,
          mimeType: 'image/jpeg',
          metaData: { width: 10, height: 10 }
        },
        details: { inGallery: false }
      })
      const statusId = `${owner.actorId}/statuses/followers-hidden-post`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: owner.actorId,
        to: [owner.followersUrl],
        cc: [],
        text: 'followers only'
      })
      await database.createAttachment({
        actorId: owner.actorId,
        statusId,
        mediaType: 'image/jpeg',
        url: '/test/followers-hidden.jpg',
        mediaId: media!.id
      })
      const album = await database.createGalleryAlbumWithinLimit({
        actorId: owner.actorId,
        title: 'Followers Album',
        visibility: 'public',
        limit: 50
      })
      if (album.status !== 'created') throw new Error('album not created')
      await database.addGalleryAlbumItems({
        albumId: album.album.id,
        actorId: owner.actorId,
        mediaIds: [media!.id],
        limit: 100
      })

      expect(await presenceFor(owner.handle, null)).toEqual({
        gallerySubviews: []
      })
      expect(await presenceFor(owner.handle, followerId)).toEqual({
        gallerySubviews: ['albums']
      })
    })

    it('shows albums for a direct post only to the mentioned actor and owner, and not to visitors', async () => {
      const owner = await createOwner('direct-hidden')
      const media = await database.createMedia({
        actorId: owner.actorId,
        original: {
          path: '/test/direct-hidden.jpg',
          bytes: 10,
          mimeType: 'image/jpeg',
          metaData: { width: 10, height: 10 }
        },
        details: { inGallery: false }
      })
      const statusId = `${owner.actorId}/statuses/direct-hidden-post`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: owner.actorId,
        to: [mentionedId],
        cc: [],
        text: 'direct note'
      })
      await database.createAttachment({
        actorId: owner.actorId,
        statusId,
        mediaType: 'image/jpeg',
        url: '/test/direct-hidden.jpg',
        mediaId: media!.id
      })
      const album = await database.createGalleryAlbumWithinLimit({
        actorId: owner.actorId,
        title: 'Direct Album',
        visibility: 'public',
        limit: 50
      })
      if (album.status !== 'created') throw new Error('album not created')
      await database.addGalleryAlbumItems({
        albumId: album.album.id,
        actorId: owner.actorId,
        mediaIds: [media!.id],
        limit: 100
      })

      expect(await presenceFor(owner.handle, mentionedId)).toEqual({
        gallerySubviews: ['albums']
      })
      expect(await presenceFor(owner.handle, owner.actorId)).toEqual({
        gallerySubviews: ['albums']
      })
      expect(await presenceFor(owner.handle, strangerId)).toEqual({
        gallerySubviews: []
      })
      expect(await presenceFor(owner.handle, null)).toEqual({
        gallerySubviews: []
      })
    })

    it('shows no chip to visitors for a deleted post or unposted media', async () => {
      // Deleted post
      const ownerDeleted = await createOwner('deleted-post')
      const mediaDeleted = await database.createMedia({
        actorId: ownerDeleted.actorId,
        original: {
          path: '/test/deleted.jpg',
          bytes: 10,
          mimeType: 'image/jpeg',
          metaData: { width: 10, height: 10 }
        },
        details: { inGallery: false }
      })
      const statusId = `${ownerDeleted.actorId}/statuses/deleted-post`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: ownerDeleted.actorId,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'to be deleted'
      })
      await database.createAttachment({
        actorId: ownerDeleted.actorId,
        statusId,
        mediaType: 'image/jpeg',
        url: '/test/deleted.jpg',
        mediaId: mediaDeleted!.id
      })
      const albumDeleted = await database.createGalleryAlbumWithinLimit({
        actorId: ownerDeleted.actorId,
        title: 'Deleted Post Album',
        visibility: 'public',
        limit: 50
      })
      if (albumDeleted.status !== 'created')
        throw new Error('album not created')
      await database.addGalleryAlbumItems({
        albumId: albumDeleted.album.id,
        actorId: ownerDeleted.actorId,
        mediaIds: [mediaDeleted!.id],
        limit: 100
      })
      await database.deleteStatus({ statusId })

      expect(await presenceFor(ownerDeleted.handle, null)).toEqual({
        gallerySubviews: []
      })

      // Unposted media
      const ownerUnposted = await createOwner('unposted-media')
      const mediaUnposted = await database.createMedia({
        actorId: ownerUnposted.actorId,
        original: {
          path: '/test/unposted.jpg',
          bytes: 10,
          mimeType: 'image/jpeg',
          metaData: { width: 10, height: 10 }
        },
        details: { inGallery: false }
      })
      const albumUnposted = await database.createGalleryAlbumWithinLimit({
        actorId: ownerUnposted.actorId,
        title: 'Unposted Media Album',
        visibility: 'public',
        limit: 50
      })
      if (albumUnposted.status !== 'created')
        throw new Error('album not created')
      await database.addGalleryAlbumItems({
        albumId: albumUnposted.album.id,
        actorId: ownerUnposted.actorId,
        mediaIds: [mediaUnposted!.id],
        limit: 100
      })

      expect(await presenceFor(ownerUnposted.handle, null)).toEqual({
        gallerySubviews: []
      })
    })

    it('shows albums to the owner for their own album of hidden photos', async () => {
      const owner = await createOwner('owner-hidden')
      const media = await database.createMedia({
        actorId: owner.actorId,
        original: {
          path: '/test/owner-hidden.jpg',
          bytes: 10,
          mimeType: 'image/jpeg',
          metaData: { width: 10, height: 10 }
        },
        details: { inGallery: false }
      })
      const statusId = `${owner.actorId}/statuses/owner-hidden-post`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: owner.actorId,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'owner hidden'
      })
      await database.createAttachment({
        actorId: owner.actorId,
        statusId,
        mediaType: 'image/jpeg',
        url: '/test/owner-hidden.jpg',
        mediaId: media!.id
      })
      const album = await database.createGalleryAlbumWithinLimit({
        actorId: owner.actorId,
        title: 'Owner Album',
        visibility: 'public',
        limit: 50
      })
      if (album.status !== 'created') throw new Error('album not created')
      await database.addGalleryAlbumItems({
        albumId: album.album.id,
        actorId: owner.actorId,
        mediaIds: [media!.id],
        limit: 100
      })

      expect(await presenceFor(owner.handle, owner.actorId)).toEqual({
        gallerySubviews: ['albums']
      })
    })

    it('never makes the chip appear for visitors when an album is private', async () => {
      const owner = await createOwner('private-album')
      const media = await database.createMedia({
        actorId: owner.actorId,
        original: {
          path: '/test/private-album.jpg',
          bytes: 10,
          mimeType: 'image/jpeg',
          metaData: { width: 10, height: 10 }
        },
        details: { inGallery: false }
      })
      const statusId = `${owner.actorId}/statuses/private-album-post`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: owner.actorId,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'public post'
      })
      await database.createAttachment({
        actorId: owner.actorId,
        statusId,
        mediaType: 'image/jpeg',
        url: '/test/private-album.jpg',
        mediaId: media!.id
      })
      const album = await database.createGalleryAlbumWithinLimit({
        actorId: owner.actorId,
        title: 'Private Album',
        visibility: 'private',
        limit: 50
      })
      if (album.status !== 'created') throw new Error('album not created')
      await database.addGalleryAlbumItems({
        albumId: album.album.id,
        actorId: owner.actorId,
        mediaIds: [media!.id],
        limit: 100
      })

      expect(await presenceFor(owner.handle, null)).toEqual({
        gallerySubviews: []
      })
      expect(await presenceFor(owner.handle, strangerId)).toEqual({
        gallerySubviews: []
      })
      expect(await presenceFor(owner.handle, followerId)).toEqual({
        gallerySubviews: []
      })
    })

    it('leaves the subview list unchanged for an actor with in-gallery media', async () => {
      const owner = await createOwner('in-gallery-media')
      const media = await database.createMedia({
        actorId: owner.actorId,
        original: {
          path: '/test/in-gallery.jpg',
          bytes: 10,
          mimeType: 'image/jpeg',
          metaData: { width: 10, height: 10 }
        },
        details: { inGallery: true }
      })
      const statusId = `${owner.actorId}/statuses/in-gallery-post`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: owner.actorId,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'in gallery post'
      })
      await database.createAttachment({
        actorId: owner.actorId,
        statusId,
        mediaType: 'image/jpeg',
        url: '/test/in-gallery.jpg',
        mediaId: media!.id
      })
      const album = await database.createGalleryAlbumWithinLimit({
        actorId: owner.actorId,
        title: 'Album with In-Gallery Photo',
        visibility: 'public',
        limit: 50
      })
      if (album.status !== 'created') throw new Error('album not created')
      await database.addGalleryAlbumItems({
        albumId: album.album.id,
        actorId: owner.actorId,
        mediaIds: [media!.id],
        limit: 100
      })

      expect(await presenceFor(owner.handle, null)).toEqual({
        gallerySubviews: ['subjects', 'recent', 'albums', 'map']
      })
      expect(await presenceFor(owner.handle, owner.actorId)).toEqual({
        gallerySubviews: ['subjects', 'recent', 'albums', 'map', 'life-list']
      })
    })

    it('offers no Gallery tab when gallery is turned off in profile settings, regardless of albums', async () => {
      const owner = await createOwner('gallery-off')
      await database.updateActor({
        actorId: owner.actorId,
        showGallery: false
      })
      const media = await database.createMedia({
        actorId: owner.actorId,
        original: {
          path: '/test/gallery-off.jpg',
          bytes: 10,
          mimeType: 'image/jpeg',
          metaData: { width: 10, height: 10 }
        },
        details: { inGallery: false }
      })
      const statusId = `${owner.actorId}/statuses/gallery-off-post`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: owner.actorId,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'gallery off post'
      })
      await database.createAttachment({
        actorId: owner.actorId,
        statusId,
        mediaType: 'image/jpeg',
        url: '/test/gallery-off.jpg',
        mediaId: media!.id
      })
      const album = await database.createGalleryAlbumWithinLimit({
        actorId: owner.actorId,
        title: 'Public Album with Hidden Photo',
        visibility: 'public',
        limit: 50
      })
      if (album.status !== 'created') throw new Error('album not created')
      await database.addGalleryAlbumItems({
        albumId: album.album.id,
        actorId: owner.actorId,
        mediaIds: [media!.id],
        limit: 100
      })

      expect(await presenceFor(owner.handle, null)).toEqual({
        gallerySubviews: []
      })
      expect(await presenceFor(owner.handle, owner.actorId)).toEqual({
        gallerySubviews: []
      })
    })
  })
})

// The profile's Replies tab is decided by walking each reply's self-reply
// chain; the walk must only pass through ancestors this viewer may read, so
// the SSR page must hand the classification the viewer's own audience.
describe('getProfileData replies tab audience', () => {
  const { actors } = DatabaseSeed
  const table = getTestDatabaseTable()

  beforeAll(async () => {
    await databaseBeforeAll(table)
  })

  describe.each(table)('%s', (_, database) => {
    const followerId = actors.extra.id
    const strangerId = actors.replyAuthor.id
    const addressedId = actors.pollAuthor.id

    beforeAll(async () => {
      await seedDatabase(database)
    })

    afterAll(async () => {
      await database.destroy()
    })

    // A local account followed by `followerId`, with a public reply to
    // someone else, a self-reply under it addressed to `middleTo`, and a
    // public self-reply leaf under that.
    const createOwnerWithChain = async (
      tag: string,
      middleTo: (actorId: string) => string[]
    ) => {
      const username = `replies-tab-${tag}-${crypto.randomUUID().slice(0, 8)}`
      const domain = 'llun.test'
      const actorId = `https://${domain}/users/${username}`
      await database.createAccount({
        email: `${username}@${domain}`,
        username,
        passwordHash: TEST_PASSWORD_HASH,
        domain,
        privateKey: `privateKey-${username}`,
        publicKey: `publicKey-${username}`
      })
      await database.createFollow({
        actorId: followerId,
        targetActorId: actorId,
        inbox: `${actorId}/inbox`,
        sharedInbox: `https://${domain}/inbox`,
        status: FollowStatus.enum.Accepted
      })
      const toOtherId = `${actorId}/statuses/to-other`
      const middleId = `${actorId}/statuses/middle`
      const leafId = `${actorId}/statuses/leaf`
      const now = Date.now()
      await database.createNote({
        id: toOtherId,
        url: toOtherId,
        actorId,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'reply to someone else',
        reply: `${strangerId}/statuses/replies-tab-parent`,
        createdAt: now - 3
      })
      await database.createNote({
        id: middleId,
        url: middleId,
        actorId,
        to: middleTo(actorId),
        cc: [],
        text: 'restricted self-reply',
        reply: toOtherId,
        createdAt: now - 2
      })
      await database.createNote({
        id: leafId,
        url: leafId,
        actorId,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'public self-reply',
        reply: middleId,
        createdAt: now - 1
      })
      return { actorId, handle: `@${username}@${domain}`, leafId }
    }

    const leafOnRepliesFor = async (
      owner: { handle: string; leafId: string },
      viewerId: string | null
    ) => {
      const currentActor = viewerId
        ? await database.getActorFromId({ id: viewerId })
        : null
      const result = await getProfileData(
        database,
        owner.handle,
        Boolean(currentActor),
        { currentActor, visitedDomain: undefined }
      )
      expect(result?.statuses.map((status) => status.id)).toContain(
        owner.leafId
      )
      return result?.repliesTabStatusIds?.includes(owner.leafId)
    }

    it.each([
      { description: 'the owner', viewer: 'owner', onReplies: true },
      { description: 'a follower', viewer: 'follower', onReplies: true },
      {
        description: 'a signed-in non-follower',
        viewer: 'stranger',
        onReplies: false
      },
      { description: 'a signed-out visitor', viewer: null, onReplies: false }
    ])(
      'walks a followers-only ancestor only for $description',
      async ({ viewer, onReplies }) => {
        const owner = await createOwnerWithChain('followers', (actorId) => [
          `${actorId}/followers`
        ])
        const viewerIds: Record<string, string> = {
          owner: owner.actorId,
          follower: followerId,
          stranger: strangerId
        }

        expect(
          await leafOnRepliesFor(owner, viewer ? viewerIds[viewer] : null)
        ).toBe(onReplies)
      }
    )

    it.each([
      {
        description: 'the viewer it is addressed to',
        viewerId: addressedId,
        onReplies: true
      },
      {
        description: 'a follower it is not addressed to',
        viewerId: followerId,
        onReplies: false
      }
    ])(
      'walks a direct ancestor only for $description',
      async ({ viewerId, onReplies }) => {
        const owner = await createOwnerWithChain('direct', () => [addressedId])

        expect(await leafOnRepliesFor(owner, viewerId)).toBe(onReplies)
      }
    )
  })
})

// The SSR profile previews each reply's parent, as Home and lists do, and the
// preview must be scoped to the viewer who asked: the page is served to
// signed-out visitors and strangers as well.
describe('getProfileData reply-parent previews', () => {
  const { actors } = DatabaseSeed
  const table = getTestDatabaseTable()

  beforeAll(async () => {
    await databaseBeforeAll(table)
  })

  describe.each(table)('%s', (_, database) => {
    const followerId = actors.extra.id
    const strangerId = actors.replyAuthor.id

    beforeAll(async () => {
      await seedDatabase(database)
    })

    afterAll(async () => {
      await database.destroy()
    })

    const createLocalAccount = async (tag: string) => {
      const username = `${tag}-${crypto.randomUUID().slice(0, 8)}`
      const domain = 'llun.test'
      await database.createAccount({
        email: `${username}@${domain}`,
        username,
        passwordHash: TEST_PASSWORD_HASH,
        domain,
        privateKey: `privateKey-${username}`,
        publicKey: `publicKey-${username}`
      })
      return {
        actorId: `https://${domain}/users/${username}`,
        handle: `@${username}@${domain}`
      }
    }

    // A profile owner's public replies to a public and to a followers-only
    // post by another local account, which `followerId` follows.
    const seedProfile = async () => {
      const owner = await createLocalAccount('preview-owner')
      const parentAuthor = await createLocalAccount('preview-parent')
      await database.createFollow({
        actorId: followerId,
        targetActorId: parentAuthor.actorId,
        inbox: `${parentAuthor.actorId}/inbox`,
        sharedInbox: `https://llun.test/inbox`,
        status: FollowStatus.enum.Accepted
      })
      const publicParentId = `${parentAuthor.actorId}/statuses/public`
      const privateParentId = `${parentAuthor.actorId}/statuses/followers`
      const now = Date.now()
      await database.createNote({
        id: publicParentId,
        url: publicParentId,
        actorId: parentAuthor.actorId,
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'Public parent',
        createdAt: now - 10
      })
      await database.createNote({
        id: privateParentId,
        url: privateParentId,
        actorId: parentAuthor.actorId,
        to: [`${parentAuthor.actorId}/followers`],
        cc: [],
        text: 'Followers-only parent',
        createdAt: now - 9
      })
      for (const [index, parentId] of [
        publicParentId,
        privateParentId
      ].entries()) {
        const replyId = `${owner.actorId}/statuses/reply-${index}`
        await database.createNote({
          id: replyId,
          url: replyId,
          actorId: owner.actorId,
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: [],
          text: 'A reply',
          reply: parentId,
          createdAt: now - index
        })
      }
      return { owner, publicParentId, privateParentId }
    }

    const previewedFor = async (handle: string, viewerId: string | null) => {
      const currentActor = viewerId
        ? await database.getActorFromId({ id: viewerId })
        : null
      const result = await getProfileData(
        database,
        handle,
        Boolean(currentActor),
        { currentActor, visitedDomain: undefined }
      )
      expect(result?.statuses).toHaveLength(2)
      return [
        ...new Set(
          Object.values(result?.timelineContext?.ancestorsById ?? {}).map(
            (preview) => preview.id
          )
        )
      ].sort()
    }

    it.each([
      { description: 'a signed-out visitor', viewer: null, private: false },
      {
        description: 'a signed-in non-follower',
        viewer: 'stranger',
        private: false
      },
      { description: 'a follower', viewer: 'follower', private: true }
    ])(
      'previews the followers-only parent only for $description',
      async ({ viewer, private: seesPrivate }) => {
        const { owner, publicParentId, privateParentId } = await seedProfile()
        const viewerIds: Record<string, string> = {
          follower: followerId,
          stranger: strangerId
        }

        expect(
          await previewedFor(owner.handle, viewer ? viewerIds[viewer] : null)
        ).toEqual(
          (seesPrivate
            ? [publicParentId, privateParentId]
            : [publicParentId]
          ).sort()
        )
      }
    )
  })
})

describe('getOwnProfileTabContent', () => {
  const mockDatabase = {
    getAttachmentsForActor: vi.fn(),
    getActorHasFitnessData: vi.fn(),
    getActorHasGalleryMedia: vi.fn(),
    getActorHasVisibleGalleryAlbums: vi.fn()
  } as unknown as Database

  const owner = {
    id: 'local-actor-id',
    username: 'localuser',
    domain: 'example.com',
    account: { email: 'user@example.com' }
  } as unknown as DomainActor

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(mockDatabase.getAttachmentsForActor).mockResolvedValue([])
    vi.mocked(mockDatabase.getActorHasFitnessData).mockResolvedValue(false)
    vi.mocked(mockDatabase.getActorHasGalleryMedia).mockResolvedValue(false)
    vi.mocked(mockDatabase.getActorHasVisibleGalleryAlbums).mockResolvedValue(
      false
    )
  })

  it('reports the tabs that have content', async () => {
    vi.mocked(mockDatabase.getAttachmentsForActor).mockResolvedValue([
      { id: 'attachment-id' } as Attachment
    ])
    vi.mocked(mockDatabase.getActorHasFitnessData).mockResolvedValue(true)
    vi.mocked(mockDatabase.getActorHasGalleryMedia).mockResolvedValue(true)

    expect(await getOwnProfileTabContent(mockDatabase, owner)).toEqual({
      hasMedia: true,
      hasGallery: true,
      hasFitness: true
    })
  })

  it('reports nothing when there is no content', async () => {
    expect(await getOwnProfileTabContent(mockDatabase, owner)).toEqual({
      hasMedia: false,
      hasGallery: false,
      hasFitness: false
    })
  })

  it('counts an album as gallery content', async () => {
    vi.mocked(mockDatabase.getActorHasVisibleGalleryAlbums).mockResolvedValue(
      true
    )

    expect(
      (await getOwnProfileTabContent(mockDatabase, owner)).hasGallery
    ).toBe(true)
  })

  it('queries every tab even when the saved switches are off', async () => {
    await getOwnProfileTabContent(mockDatabase, {
      ...owner,
      showReplies: false,
      showMedia: false,
      showGallery: false,
      showFitness: false
    } as DomainActor)

    expect(mockDatabase.getAttachmentsForActor).toHaveBeenCalledTimes(1)
    expect(mockDatabase.getActorHasFitnessData).toHaveBeenCalledTimes(1)
    expect(mockDatabase.getActorHasGalleryMedia).toHaveBeenCalledTimes(1)
    expect(mockDatabase.getActorHasVisibleGalleryAlbums).toHaveBeenCalledTimes(
      1
    )
  })

  it('asks for a single attachment', async () => {
    await getOwnProfileTabContent(mockDatabase, owner)

    expect(mockDatabase.getAttachmentsForActor).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: 'local-actor-id', limit: 1 })
    )
  })

  it('scopes every query to the owner, who sees their own private posts', async () => {
    await getOwnProfileTabContent(mockDatabase, owner)

    expect(mockDatabase.getAttachmentsForActor).toHaveBeenCalledWith({
      actorId: 'local-actor-id',
      limit: 1,
      publicOnly: false,
      visibleToActorId: null,
      includeFollowersOnly: false,
      followersAudience: null,
      includeHostedBluesky: false
    })
    expect(mockDatabase.getActorHasFitnessData).toHaveBeenCalledWith({
      actorId: 'local-actor-id',
      publicOnly: false,
      visibleToActorId: null,
      includeFollowersOnly: false,
      followersAudience: null
    })
    expect(mockDatabase.getActorHasGalleryMedia).toHaveBeenCalledWith({
      actorId: 'local-actor-id',
      audience: { kind: 'owner' }
    })
    expect(mockDatabase.getActorHasVisibleGalleryAlbums).toHaveBeenCalledWith({
      actorId: 'local-actor-id',
      audience: { kind: 'owner' }
    })
  })
})
