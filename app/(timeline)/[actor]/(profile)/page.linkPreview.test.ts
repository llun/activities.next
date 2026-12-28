import { getTestSQLDatabase } from '@/lib/database/testUtils'
import type { Database } from '@/lib/database/types'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID, seedActor1 } from '@/lib/stub/seed/actor1'
import { ACTOR2_ID, seedActor2 } from '@/lib/stub/seed/actor2'
import { FollowStatus } from '@/lib/types/domain/follow'

import { generateMetadata } from './page'

// The seed actors live on the instance's own host.
const LOCAL_DOMAIN = seedActor1.domain

const mockDatabase = vi.hoisted(() => ({ current: null as Database | null }))
const mockVisitedIdentity = vi.hoisted(() =>
  vi.fn(async () => ({
    domain: 'llun.test',
    source: 'primary' as 'primary' | 'database',
    name: 'Acme Social',
    description: '',
    contactEmail: '',
    emailFromAddress: null,
    isPaid: false,
    termsOfService: null,
    privacyPolicy: null,
    disabledFeatures: []
  }))
)
const mockSession = vi.hoisted(() => vi.fn(async () => null as unknown))

vi.mock('@/lib/config', () => ({
  getConfig: vi.fn(() => ({
    host: 'llun.test',
    trustedHosts: ['paid.example'],
    allowActorDomains: ['paid.example'],
    secretPhase: 'test-secret',
    allowEmails: []
  })),
  getBaseURL: vi.fn(() => 'https://llun.test'),
  buildBaseURL: (host: string) => `https://${host}`
}))

vi.mock('@/lib/services/domains/domainIdentity', () => ({
  getVisitedDomainIdentity: mockVisitedIdentity
}))

vi.mock('@/lib/services/domains/servedDomainSnapshot', () => ({
  getServedHostConfig: vi.fn(() => ({
    host: 'llun.test',
    trustedHosts: ['paid.example']
  }))
}))

vi.mock('@/lib/services/federation/domainPolicy', () => ({
  isLocalFederationDomain: vi.fn(
    async (_db: unknown, domain: string) =>
      domain.toLowerCase() === 'llun.test' ||
      domain.toLowerCase() === 'paid.example'
  )
}))

vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase.current
}))

vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: mockSession
}))

vi.mock('@/app/(timeline)/[actor]/(profile)/profileFeed', () => ({
  getProfileFeedUrl: vi.fn(async () => null),
  getProfileFitnessFeedUrl: vi.fn(async () => null)
}))

describe('local profile page link previews (generateMetadata)', () => {
  let database: Database

  beforeAll(async () => {
    database = getTestSQLDatabase()
    await database.migrate()
    await seedDatabase(database)
    mockDatabase.current = database
    await database.updateActor({
      actorId: ACTOR1_ID,
      name: 'Alice Runner',
      summary: '<p>Trail runner &amp; photographer.<br/>Based in Alps.</p>',
      iconUrl: 'https://llun.test/api/v1/files/alice-avatar.webp',
      avatarDescription: 'Alice smiling on a ridge'
    })
    await database.updateActor({
      actorId: ACTOR2_ID,
      name: 'Bob NoAvatar',
      summary: '<p>Minimal bio</p>',
      iconUrl: null
    })
    await database.createFollow({
      actorId: ACTOR2_ID,
      targetActorId: ACTOR1_ID,
      inbox: `${ACTOR2_ID}/inbox`,
      sharedInbox: 'https://llun.test/inbox',
      status: FollowStatus.enum.Accepted
    })
  })

  afterAll(async () => {
    mockDatabase.current = null
    await database.destroy()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockSession.mockResolvedValue(null)
    mockVisitedIdentity.mockResolvedValue({
      domain: LOCAL_DOMAIN,
      source: 'primary',
      name: 'Acme Social',
      description: '',
      contactEmail: '',
      emailFromAddress: null,
      isPaid: false,
      termsOfService: null,
      privacyPolicy: null,
      disabledFeatures: []
    })
  })

  it('builds a summary card with avatar, display name + handle, and plain-text bio', async () => {
    const metadata = await generateMetadata({
      params: Promise.resolve({
        actor: `@${seedActor1.username}@${LOCAL_DOMAIN}`
      })
    })

    const expectedTitle = `Alice Runner (@${seedActor1.username}@${LOCAL_DOMAIN})`
    const expectedDescription = 'Trail runner & photographer. Based in Alps.'
    const expectedImage = {
      url: 'https://llun.test/api/v1/files/alice-avatar.webp',
      alt: 'Alice smiling on a ridge'
    }

    // The page's own <title> is not part of the card and stays as it was.
    expect(metadata.title).toBe(`@${seedActor1.username}@${LOCAL_DOMAIN}`)
    expect(metadata.description).toBe(expectedDescription)
    expect(metadata.openGraph).toEqual({
      type: 'profile',
      username: seedActor1.username,
      title: expectedTitle,
      description: expectedDescription,
      siteName: 'Acme Social',
      url: `https://llun.test/@${seedActor1.username}@${LOCAL_DOMAIN}`,
      images: [expectedImage]
    })
    expect(metadata.twitter).toEqual({
      card: 'summary',
      title: expectedTitle,
      description: expectedDescription,
      images: [expectedImage]
    })
  })

  it('omits image tags when the profile has no avatar', async () => {
    const metadata = await generateMetadata({
      params: Promise.resolve({
        actor: `@${seedActor2.username}@${LOCAL_DOMAIN}`
      })
    })

    const expectedTitle = `Bob NoAvatar (@${seedActor2.username}@${LOCAL_DOMAIN})`
    expect(metadata.openGraph).toEqual({
      type: 'profile',
      username: seedActor2.username,
      title: expectedTitle,
      description: 'Minimal bio',
      siteName: 'Acme Social',
      url: `https://llun.test/@${seedActor2.username}@${LOCAL_DOMAIN}`
    })
    expect(metadata.openGraph?.images).toBeUndefined()
    expect(metadata.twitter).toEqual({
      card: 'summary',
      title: expectedTitle,
      description: 'Minimal bio'
    })
  })

  it('produces identical tags for owner, follower, and signed-out visitor', async () => {
    const args = {
      params: Promise.resolve({
        actor: `@${seedActor1.username}@${LOCAL_DOMAIN}`
      })
    }

    mockSession.mockResolvedValue(null)
    const signedOut = await generateMetadata(args)

    mockSession.mockResolvedValue({ user: { email: seedActor1.email } })
    const owner = await generateMetadata(args)

    mockSession.mockResolvedValue({ user: { email: seedActor2.email } })
    const follower = await generateMetadata(args)

    expect(owner).toEqual(signedOut)
    expect(follower).toEqual(signedOut)
    expect(mockSession).not.toHaveBeenCalled()
  })

  it('names a paid domain instead of the primary and rewrites local avatar URLs onto it', async () => {
    await database.createAccount({
      email: 'ivy-profile@paid.example',
      username: 'ivyprofile',
      domain: 'paid.example',
      privateKey: 'paid-priv',
      publicKey: 'paid-pub',
      passwordHash: 'hash',
      verificationCode: null
    })
    const ivy = await database.getActorFromUsername({
      username: 'ivyprofile',
      domain: 'paid.example'
    })
    await database.updateActor({
      actorId: ivy!.id,
      name: 'Ivy Domain',
      summary: '<p>On paid domain</p>',
      iconUrl: 'https://llun.test/api/v1/files/ivy-profile-avatar.webp'
    })

    mockVisitedIdentity.mockResolvedValue({
      domain: 'paid.example',
      source: 'database',
      name: 'Paid Club',
      description: '',
      contactEmail: '',
      emailFromAddress: null,
      isPaid: true,
      termsOfService: null,
      privacyPolicy: null,
      disabledFeatures: []
    })

    const metadata = await generateMetadata({
      params: Promise.resolve({ actor: '@ivyprofile@paid.example' })
    })

    expect(metadata.openGraph).toMatchObject({
      siteName: 'Paid Club',
      url: 'https://paid.example/@ivyprofile@paid.example',
      images: [
        { url: 'https://paid.example/api/v1/files/ivy-profile-avatar.webp' }
      ]
    })
    expect(JSON.stringify(metadata)).not.toContain('llun.test')
  })

  it('respects privacy settings and never leaks counts or private content', async () => {
    await database.createAccount({
      email: 'private-user@llun.test',
      username: 'privateuser',
      domain: LOCAL_DOMAIN,
      privateKey: 'priv',
      publicKey: 'pub',
      passwordHash: 'hash',
      verificationCode: null
    })
    const privateActor = await database.getActorFromUsername({
      username: 'privateuser',
      domain: LOCAL_DOMAIN
    })
    await database.updateActor({
      actorId: privateActor!.id,
      name: 'Locked Profile',
      summary: '<p>Public bio line</p>',
      manuallyApprovesFollowers: true,
      discoverable: false,
      indexable: false,
      hideCollections: true
    })

    const metadata = await generateMetadata({
      params: Promise.resolve({ actor: `@privateuser@${LOCAL_DOMAIN}` })
    })

    expect(metadata.openGraph).toMatchObject({
      type: 'profile',
      title: `Locked Profile (@privateuser@${LOCAL_DOMAIN})`,
      description: 'Public bio line'
    })
    expect(JSON.stringify(metadata)).not.toMatch(/followers|following/i)
  })

  it('keeps the card of a moved profile, which everyone can still open', async () => {
    await database.createAccount({
      email: `profmoved@${LOCAL_DOMAIN}`,
      username: 'profmoved',
      domain: LOCAL_DOMAIN,
      privateKey: 'priv',
      publicKey: 'pub',
      passwordHash: 'hash',
      verificationCode: null
    })
    const actor = await database.getActorFromUsername({
      username: 'profmoved',
      domain: LOCAL_DOMAIN
    })
    await database.updateActor({
      actorId: actor!.id,
      name: 'Moved',
      movedTo: 'https://other.example/users/profmoved'
    })

    const metadata = await generateMetadata({
      params: Promise.resolve({ actor: `@profmoved@${LOCAL_DOMAIN}` })
    })
    expect(metadata.openGraph?.title).toBe(`Moved (@profmoved@${LOCAL_DOMAIN})`)
    expect(metadata.other).toBeUndefined()
  })

  it('returns bare metadata without cards for suspended, deleting, disabled, unconfirmed, unknown, remote and Bluesky profiles', async () => {
    const cases: {
      username: string
      setup: (actorId: string, accountId: string) => Promise<void>
    }[] = [
      {
        username: 'profsuspended',
        setup: async (actorId) => {
          await database.setActorSuspended({ actorId, suspended: true })
        }
      },
      {
        username: 'profdeleting',
        setup: async (actorId) => {
          await database.scheduleActorDeletion({
            actorId,
            scheduledAt: new Date(Date.now() + 86_400_000)
          })
        }
      },
      {
        username: 'profdisabled',
        setup: async (_actorId, accountId) => {
          await database.setAccountDisabled({ accountId, disabled: true })
        }
      },
      {
        username: 'profunconfirmed',
        setup: async () => {}
      }
    ]

    for (const item of cases) {
      const accountId = await database.createAccount({
        email: `${item.username}@${LOCAL_DOMAIN}`,
        username: item.username,
        domain: LOCAL_DOMAIN,
        privateKey: 'priv',
        publicKey: 'pub',
        passwordHash: 'hash',
        verificationCode: item.username === 'profunconfirmed' ? 'code' : null
      })
      const actor = await database.getActorFromUsername({
        username: item.username,
        domain: LOCAL_DOMAIN
      })
      await database.updateActor({
        actorId: actor!.id,
        name: 'Hidden Name',
        summary: '<p>Hidden Bio</p>',
        iconUrl: 'https://llun.test/api/v1/files/hidden.webp'
      })
      await item.setup(actor!.id, accountId)

      const meta = await generateMetadata({
        params: Promise.resolve({ actor: `@${item.username}@${LOCAL_DOMAIN}` })
      })
      expect(meta).toEqual({ title: `@${item.username}@${LOCAL_DOMAIN}` })
    }

    // Unknown local profile
    expect(
      await generateMetadata({
        params: Promise.resolve({ actor: `@nobody@${LOCAL_DOMAIN}` })
      })
    ).toEqual({ title: `@nobody@${LOCAL_DOMAIN}` })

    // Another server's profile this server knows
    await database.createActor({
      actorId: 'https://other.example/users/remote',
      username: 'remote',
      domain: 'other.example',
      name: 'Hidden Name',
      summary: '<p>Hidden Bio</p>',
      inboxUrl: 'https://other.example/users/remote/inbox',
      sharedInboxUrl: 'https://other.example/inbox',
      followersUrl: 'https://other.example/users/remote/followers',
      publicKey: 'pub',
      createdAt: Date.now()
    })
    const remote = await generateMetadata({
      params: Promise.resolve({ actor: '@remote@other.example' })
    })
    expect(remote.description).toBeUndefined()
    expect(remote.openGraph).toBeUndefined()
    expect(remote.twitter).toBeUndefined()

    // Bluesky network view on local profile
    const bskyView = await generateMetadata({
      params: Promise.resolve({
        actor: `@${seedActor1.username}@${LOCAL_DOMAIN}`
      }),
      searchParams: Promise.resolve({ network: 'bluesky' })
    })
    expect(bskyView.openGraph).toBeUndefined()
    expect(bskyView.twitter).toBeUndefined()
  })
})
