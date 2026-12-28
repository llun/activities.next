import { getTestSQLDatabase } from '@/lib/database/testUtils'
import type { Database } from '@/lib/database/types'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID, seedActor1 } from '@/lib/stub/seed/actor1'
import { ACTOR2_ID, seedActor2 } from '@/lib/stub/seed/actor2'
import { EXTERNAL_ACTOR1 } from '@/lib/stub/seed/external1'
import { FollowStatus } from '@/lib/types/domain/follow'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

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

vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  })
}))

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

vi.mock('@/lib/services/domains/localDomains', () => ({
  isLocalDomain: vi.fn(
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

vi.mock('@/lib/services/queue', () => ({
  getQueue: vi.fn()
}))

vi.mock('./Header', () => ({ Header: () => null }))
vi.mock('./RemoteStatusLoading', () => ({ RemoteStatusLoading: () => null }))
vi.mock('./StatusBox', () => ({ StatusBox: () => null }))

describe('local status page link previews (generateMetadata)', () => {
  let database: Database
  let seq = 0

  const nextId = (prefix: string) => `${prefix}-${++seq}`

  const createLocalNote = async (options: {
    actorId?: string
    text?: string
    summary?: string | null
    sensitive?: boolean
    to?: string[]
    cc?: string[]
    attachments?: {
      mediaType: string
      url: string
      width?: number
      height?: number
      name?: string
      thumbnailUrl?: string | null
      isRouteMap?: boolean
      mediaId?: string
    }[]
  }) => {
    const actorId = options.actorId ?? ACTOR1_ID
    const slug = nextId('note')
    const statusId = `${actorId}/statuses/${slug}`
    const actor = await database.getActorFromId({ id: actorId })
    const url = `https://${actor!.domain}/@${actor!.username}/${slug}`
    const note = await database.createNote({
      id: statusId,
      url,
      actorId,
      text: options.text ?? 'Hello world',
      summary: options.summary ?? '',
      sensitive: options.sensitive ?? false,
      to: options.to ?? [ACTIVITY_STREAM_PUBLIC],
      cc: options.cc ?? []
    })
    const createdAttachments = []
    const createdAt = Date.now()
    const attachments = options.attachments ?? []
    for (const [index, att] of attachments.entries()) {
      createdAttachments.push(
        await database.createAttachment({
          actorId,
          statusId: note.id,
          mediaType: att.mediaType,
          url: att.url,
          width: att.width,
          height: att.height,
          name: att.name ?? '',
          thumbnailUrl: att.thumbnailUrl,
          isRouteMap: att.isRouteMap,
          mediaId: att.mediaId,
          // A post's attachments read back in createdAt order; fixing it keeps
          // "the first photo" deterministic.
          createdAt: createdAt + index
        })
      )
    }
    return { note, attachments: createdAttachments }
  }

  beforeAll(async () => {
    database = getTestSQLDatabase()
    await database.migrate()
    await seedDatabase(database)
    mockDatabase.current = database
    await database.updateActor({
      actorId: ACTOR1_ID,
      name: 'Alice Runner',
      iconUrl: 'https://llun.test/api/v1/files/alice-avatar.webp',
      summary: '<p>Trail runner</p>'
    })
    await database.updateActor({
      actorId: ACTOR2_ID,
      name: 'Bob Cyclist',
      iconUrl: 'https://llun.test/api/v1/files/bob-avatar.webp'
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

  it('builds a summary_large_image card with the first photo, fitted dimensions and alt text', async () => {
    const { note, attachments } = await createLocalNote({
      text: '<p>Morning sunrise over the ridge</p>',
      attachments: [
        {
          mediaType: 'image/webp',
          url: 'https://llun.test/api/v1/files/sunrise.webp',
          width: 2400,
          height: 1600,
          name: 'Orange sunrise over mountains'
        },
        {
          mediaType: 'image/webp',
          url: 'https://llun.test/api/v1/files/second.webp',
          width: 1000,
          height: 1000,
          name: 'Second photo'
        }
      ]
    })

    const metadata = await generateMetadata({
      params: Promise.resolve({
        actor: `@${seedActor1.username}@${LOCAL_DOMAIN}`,
        status: note.publicId!
      })
    })

    const expectedTitle = `Alice Runner (@${seedActor1.username}@${LOCAL_DOMAIN})`
    const expectedImage = {
      url: `https://llun.test/api/v1/statuses/${note.publicId}/preview-image/${attachments[0].id}`,
      width: 1200,
      height: 800,
      type: 'image/jpeg',
      alt: 'Orange sunrise over mountains'
    }

    // The page's own <title> is not part of the card.
    expect(metadata.title).toBe('Alice Runner: Morning sunrise over the ridge')
    expect(metadata.description).toBe('Morning sunrise over the ridge')
    expect(metadata.openGraph).toMatchObject({
      type: 'article',
      title: expectedTitle,
      description: 'Morning sunrise over the ridge',
      siteName: 'Acme Social',
      url: `https://llun.test/@${seedActor1.username}@${LOCAL_DOMAIN}/${note.publicId}`,
      images: [expectedImage]
    })
    expect(metadata.twitter).toEqual({
      card: 'summary_large_image',
      title: expectedTitle,
      description: 'Morning sunrise over the ridge',
      images: [expectedImage]
    })
  })

  it('never enlarges og:image dimensions for a small photo', async () => {
    const { note, attachments } = await createLocalNote({
      text: 'Small sketch',
      attachments: [
        {
          mediaType: 'image/png',
          url: 'https://llun.test/api/v1/files/small.png',
          width: 640,
          height: 480,
          name: 'Pencil sketch'
        }
      ]
    })

    const metadata = await generateMetadata({
      params: Promise.resolve({
        actor: `@${seedActor1.username}@${LOCAL_DOMAIN}`,
        status: note.publicId!
      })
    })

    expect(metadata.openGraph?.images).toEqual([
      {
        url: `https://llun.test/api/v1/statuses/${note.publicId}/preview-image/${attachments[0].id}`,
        width: 640,
        height: 480,
        type: 'image/jpeg',
        alt: 'Pencil sketch'
      }
    ])
  })

  it('picks the first photo rather than the route map on a ride or run with photos', async () => {
    const { note, attachments } = await createLocalNote({
      text: '10k morning run',
      attachments: [
        {
          mediaType: 'image/webp',
          url: 'https://llun.test/api/v1/files/route-map.webp',
          width: 1200,
          height: 900,
          name: 'Activity route map',
          isRouteMap: true
        },
        {
          mediaType: 'image/webp',
          url: 'https://llun.test/api/v1/files/trail-photo.webp',
          width: 3000,
          height: 2000,
          name: 'Forest trail'
        }
      ]
    })

    const metadata = await generateMetadata({
      params: Promise.resolve({
        actor: `@${seedActor1.username}@${LOCAL_DOMAIN}`,
        status: note.publicId!
      })
    })

    expect(metadata.twitter).toMatchObject({ card: 'summary_large_image' })
    expect(metadata.openGraph?.images).toEqual([
      {
        url: `https://llun.test/api/v1/statuses/${note.publicId}/preview-image/${attachments[1].id}`,
        width: 1200,
        height: 800,
        type: 'image/jpeg',
        alt: 'Forest trail'
      }
    ])
  })

  it('uses the route map attachment when a ride or run has no photos', async () => {
    const { note, attachments } = await createLocalNote({
      text: 'Evening loop',
      attachments: [
        {
          mediaType: 'image/webp',
          url: 'https://llun.test/api/v1/files/loop-map.webp',
          width: 1600,
          height: 1200,
          name: 'Loop around the park',
          isRouteMap: true
        }
      ]
    })

    const metadata = await generateMetadata({
      params: Promise.resolve({
        actor: `@${seedActor1.username}@${LOCAL_DOMAIN}`,
        status: note.publicId!
      })
    })

    expect(metadata.twitter).toMatchObject({ card: 'summary_large_image' })
    expect(metadata.openGraph?.images).toEqual([
      {
        url: `https://llun.test/api/v1/statuses/${note.publicId}/preview-image/${attachments[0].id}`,
        width: 1200,
        height: 900,
        type: 'image/jpeg',
        alt: 'Loop around the park'
      }
    ])
  })

  it('uses a summary card with the author avatar for a text-only post', async () => {
    const { note } = await createLocalNote({
      text: 'Just a quiet text thought.'
    })

    const metadata = await generateMetadata({
      params: Promise.resolve({
        actor: `@${seedActor1.username}@${LOCAL_DOMAIN}`,
        status: note.publicId!
      })
    })

    const expectedTitle = `Alice Runner (@${seedActor1.username}@${LOCAL_DOMAIN})`
    expect(metadata.openGraph).toMatchObject({
      type: 'article',
      title: expectedTitle,
      description: 'Just a quiet text thought.',
      images: [{ url: 'https://llun.test/api/v1/files/alice-avatar.webp' }]
    })
    expect(metadata.twitter).toEqual({
      card: 'summary',
      title: expectedTitle,
      description: 'Just a quiet text thought.',
      images: [{ url: 'https://llun.test/api/v1/files/alice-avatar.webp' }]
    })
  })

  it('never cuts an emoji in half in a long description', async () => {
    const { note } = await createLocalNote({ text: 'a' + '🐦'.repeat(200) })
    const { description } = await generateMetadata({
      params: Promise.resolve({
        actor: `@${seedActor1.username}@${LOCAL_DOMAIN}`,
        status: note.publicId!
      })
    })
    expect(description).toBe('a' + '🐦'.repeat(158) + '…')
  })

  it('keeps the card and canonical link of a post by a moved account', async () => {
    const { note } = await createLocalNote({
      actorId: ACTOR2_ID,
      text: 'Moved'
    })
    await database.updateActor({
      actorId: ACTOR2_ID,
      movedTo: 'https://other.example/users/moved'
    })
    const metadata = await generateMetadata({
      params: Promise.resolve({
        actor: `@${seedActor2.username}@${LOCAL_DOMAIN}`,
        status: note.publicId!
      })
    })
    await database.updateActor({ actorId: ACTOR2_ID, movedTo: null })

    expect(metadata.openGraph?.description).toBe('Moved')
    expect(metadata.alternates?.canonical).toBeTruthy()
    expect(metadata.robots).toBeUndefined()
  })

  it('gives an unlisted post the same preview as a public one while keeping noindex', async () => {
    const { note, attachments } = await createLocalNote({
      text: 'Unlisted photo share',
      to: [`${ACTOR1_ID}/followers`],
      cc: [ACTIVITY_STREAM_PUBLIC],
      attachments: [
        {
          mediaType: 'image/jpeg',
          url: 'https://llun.test/api/v1/files/unlisted.webp',
          width: 1200,
          height: 800,
          name: 'Quiet street'
        }
      ]
    })

    const metadata = await generateMetadata({
      params: Promise.resolve({
        actor: `@${seedActor1.username}@${LOCAL_DOMAIN}`,
        status: note.publicId!
      })
    })

    expect(metadata.robots).toEqual({ index: false, follow: false })
    expect(metadata.alternates?.canonical).toBeUndefined()
    expect(metadata.description).toBe('Unlisted photo share')
    expect(metadata.openGraph?.images).toEqual([
      {
        url: `https://llun.test/api/v1/statuses/${note.publicId}/preview-image/${attachments[0].id}`,
        width: 1200,
        height: 800,
        type: 'image/jpeg',
        alt: 'Quiet street'
      }
    ])
    expect(metadata.twitter).toMatchObject({
      card: 'summary_large_image',
      description: 'Unlisted photo share'
    })
  })

  it('produces identical tags for owner, follower, and signed-out visitor', async () => {
    const { note } = await createLocalNote({
      text: 'Same card for every viewer',
      attachments: [
        {
          mediaType: 'image/jpeg',
          url: 'https://llun.test/api/v1/files/shared.webp',
          width: 1000,
          height: 500,
          name: 'Shared view'
        }
      ]
    })
    const args = {
      params: Promise.resolve({
        actor: `@${seedActor1.username}@${LOCAL_DOMAIN}`,
        status: note.publicId!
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

  it('shows only the content warning text and no image at all when CW is set', async () => {
    const { note } = await createLocalNote({
      summary: 'Spoilers for chapter 5',
      text: 'Secret plot twist text',
      attachments: [
        {
          mediaType: 'image/webp',
          url: 'https://llun.test/api/v1/files/spoiler.webp',
          width: 1200,
          height: 800,
          name: 'Spoiler image'
        }
      ]
    })

    const metadata = await generateMetadata({
      params: Promise.resolve({
        actor: `@${seedActor1.username}@${LOCAL_DOMAIN}`,
        status: note.publicId!
      })
    })

    expect(metadata.description).toBe('Spoilers for chapter 5')
    expect(metadata.description).not.toContain('Secret plot twist')
    expect(metadata.openGraph?.images).toBeUndefined()
    expect(metadata.twitter).toEqual({
      card: 'summary',
      title: `Alice Runner (@${seedActor1.username}@${LOCAL_DOMAIN})`,
      description: 'Spoilers for chapter 5'
    })
  })

  it('falls back to the avatar card with no media image for a sensitive post', async () => {
    const { note } = await createLocalNote({
      text: 'Sensitive photo caption',
      sensitive: true,
      attachments: [
        {
          mediaType: 'image/webp',
          url: 'https://llun.test/api/v1/files/sensitive.webp',
          width: 1200,
          height: 800,
          name: 'Hidden alt'
        }
      ]
    })

    const metadata = await generateMetadata({
      params: Promise.resolve({
        actor: `@${seedActor1.username}@${LOCAL_DOMAIN}`,
        status: note.publicId!
      })
    })

    expect(metadata.description).toBe('Sensitive photo caption')
    expect(metadata.openGraph?.images).toEqual([
      { url: 'https://llun.test/api/v1/files/alice-avatar.webp' }
    ])
    expect(metadata.twitter).toMatchObject({
      card: 'summary',
      images: [{ url: 'https://llun.test/api/v1/files/alice-avatar.webp' }]
    })
  })

  it('uses the stored video thumbnail when the first attachment is a video with no photos, else the avatar card', async () => {
    const withThumb = await createLocalNote({
      text: 'Clip with poster',
      attachments: [
        {
          mediaType: 'video/mp4',
          url: 'https://llun.test/api/v1/files/clip.mp4',
          thumbnailUrl: 'https://llun.test/api/v1/files/clip-thumb.webp',
          width: 1920,
          height: 1080,
          name: 'Waves crashing'
        }
      ]
    })
    const withoutThumb = await createLocalNote({
      text: 'Clip without poster',
      attachments: [
        {
          mediaType: 'video/mp4',
          url: 'https://llun.test/api/v1/files/clip2.mp4',
          thumbnailUrl: null,
          width: 1920,
          height: 1080,
          name: 'Dark clip'
        }
      ]
    })

    const metaWithThumb = await generateMetadata({
      params: Promise.resolve({
        actor: `@${seedActor1.username}@${LOCAL_DOMAIN}`,
        status: withThumb.note.publicId!
      })
    })
    expect(metaWithThumb.twitter).toMatchObject({ card: 'summary_large_image' })
    expect(metaWithThumb.openGraph?.images).toEqual([
      {
        url: `https://llun.test/api/v1/statuses/${withThumb.note.publicId}/preview-image/${withThumb.attachments[0].id}`,
        type: 'image/jpeg',
        alt: 'Waves crashing'
      }
    ])

    const metaWithoutThumb = await generateMetadata({
      params: Promise.resolve({
        actor: `@${seedActor1.username}@${LOCAL_DOMAIN}`,
        status: withoutThumb.note.publicId!
      })
    })
    expect(metaWithoutThumb.twitter).toMatchObject({
      card: 'summary',
      images: [{ url: 'https://llun.test/api/v1/files/alice-avatar.webp' }]
    })
  })

  it('uses poll text for a Poll status', async () => {
    const slug = nextId('poll')
    const poll = await database.createPoll({
      id: `${ACTOR1_ID}/statuses/${slug}`,
      url: `https://llun.test/@${seedActor1.username}/${slug}`,
      actorId: ACTOR1_ID,
      text: 'Best weekend trail?',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      choices: ['Ridge loop', 'Coastal path'],
      endAt: Date.now() + 86_400_000
    })

    const metadata = await generateMetadata({
      params: Promise.resolve({
        actor: `@${seedActor1.username}@${LOCAL_DOMAIN}`,
        status: poll.publicId!
      })
    })

    expect(metadata.description).toBe('Best weekend trail?')
    expect(metadata.openGraph).toMatchObject({
      title: `Alice Runner (@${seedActor1.username}@${LOCAL_DOMAIN})`,
      description: 'Best weekend trail?'
    })
    expect(metadata.twitter).toMatchObject({ card: 'summary' })
  })

  it('follows the boosted post on a local boost page', async () => {
    const { note, attachments } = await createLocalNote({
      actorId: ACTOR2_ID,
      text: 'Bob original mountain shot',
      attachments: [
        {
          mediaType: 'image/webp',
          url: 'https://llun.test/api/v1/files/bob-shot.webp',
          width: 2000,
          height: 1000,
          name: 'Mountain peak'
        }
      ]
    })
    const boostSlug = nextId('boost')
    const boost = await database.createAnnounce({
      id: `${ACTOR1_ID}/statuses/${boostSlug}`,
      actorId: ACTOR1_ID,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      originalStatusId: note.id
    })

    const metadata = await generateMetadata({
      params: Promise.resolve({
        actor: `@${seedActor1.username}@${LOCAL_DOMAIN}`,
        status: boost!.publicId!
      })
    })

    const expectedTitle = `Bob Cyclist (@${seedActor2.username}@${LOCAL_DOMAIN})`
    expect(metadata.openGraph).toMatchObject({
      title: expectedTitle,
      description: 'Bob original mountain shot',
      images: [
        {
          url: `https://llun.test/api/v1/statuses/${note.publicId}/preview-image/${attachments[0].id}`,
          width: 1200,
          height: 600,
          type: 'image/jpeg',
          alt: 'Mountain peak'
        }
      ]
    })
    expect(metadata.twitter).toMatchObject({ card: 'summary_large_image' })
  })

  it('names a paid domain instead of the primary and emits absolute media URLs', async () => {
    const paidAccountId = await database.createAccount({
      email: 'ivy@paid.example',
      username: 'ivy',
      domain: 'paid.example',
      privateKey: 'paid-priv',
      publicKey: 'paid-pub',
      passwordHash: 'hash',
      verificationCode: null
    })
    const ivy = await database.getActorFromUsername({
      username: 'ivy',
      domain: 'paid.example'
    })
    expect(paidAccountId).toBeTruthy()
    await database.updateActor({
      actorId: ivy!.id,
      name: 'Ivy Paid',
      iconUrl: 'https://llun.test/api/v1/files/ivy-avatar.webp'
    })
    const { note, attachments } = await createLocalNote({
      actorId: ivy!.id,
      text: 'Hello from paid domain',
      attachments: [
        {
          mediaType: 'image/jpeg',
          url: 'https://paid.example/api/v1/files/ivy-photo.webp',
          width: 1200,
          height: 800,
          name: 'Paid view'
        }
      ]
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
      params: Promise.resolve({
        actor: '@ivy@paid.example',
        status: note.publicId!
      })
    })

    expect(metadata.openGraph).toMatchObject({
      siteName: 'Paid Club',
      url: `https://paid.example/@ivy@paid.example/${note.publicId}`,
      images: [
        {
          url: `https://paid.example/api/v1/statuses/${note.publicId}/preview-image/${attachments[0].id}`,
          width: 1200,
          height: 800,
          type: 'image/jpeg',
          alt: 'Paid view'
        }
      ]
    })
    expect(JSON.stringify(metadata)).not.toContain('llun.test')
  })

  it('returns identical generic output with no card for private, pending, filtered, bad-author, mismatched non-public, and unknown posts', async () => {
    const actorHandle = `@${seedActor1.username}@${LOCAL_DOMAIN}`
    const expectedGeneric = (statusParam: string) => {
      const pageUrl = `https://llun.test/${encodeURIComponent(actorHandle)}/${encodeURIComponent(statusParam)}`
      return {
        title: `${actorHandle} post`,
        description: `View ${actorHandle}'s post on Acme Social`,
        robots: { index: false, follow: false },
        alternates: {
          types: {
            'application/json+oembed': `https://llun.test/api/oembed?url=${encodeURIComponent(pageUrl)}`
          }
        }
      }
    }

    // 1. Unknown post
    const unknownMeta = await generateMetadata({
      params: Promise.resolve({
        actor: actorHandle,
        status: '01955555-5555-7555-8555-000000000000'
      })
    })
    expect(unknownMeta).toEqual(
      expectedGeneric('01955555-5555-7555-8555-000000000000')
    )

    // 2. Followers-only post
    const followersOnly = await createLocalNote({
      text: 'Private followers secret',
      to: [`${ACTOR1_ID}/followers`],
      cc: []
    })
    expect(
      await generateMetadata({
        params: Promise.resolve({
          actor: actorHandle,
          status: followersOnly.note.publicId!
        })
      })
    ).toEqual(expectedGeneric(followersOnly.note.publicId!))

    // 3. Direct post
    const direct = await createLocalNote({
      text: 'Direct message secret',
      to: [ACTOR2_ID],
      cc: []
    })
    expect(
      await generateMetadata({
        params: Promise.resolve({
          actor: actorHandle,
          status: direct.note.publicId!
        })
      })
    ).toEqual(expectedGeneric(direct.note.publicId!))

    // 4. Pending (held) post
    const held = await database.createHeldPost({
      id: '01955555-5555-7555-8555-111111111111',
      actorId: ACTOR1_ID,
      state: 'held',
      reasons: ['review'],
      draft: {
        text: 'Pending secret text',
        summary: null,
        sensitive: false,
        visibility: 'public',
        mediaIds: [],
        poll: null,
        language: null,
        applicationId: null
      }
    })
    expect(
      await generateMetadata({
        params: Promise.resolve({
          actor: actorHandle,
          status: held.id
        })
      })
    ).toEqual(expectedGeneric(held.id))

    // 5. Server-filtered-out post
    const filter = await database.createServerFilter({
      title: 'Block secretword',
      context: ['public', 'thread'],
      filterAction: 'hide',
      expiresAt: null,
      keywords: [{ keyword: 'secretblockedword', wholeWord: true }]
    })
    const filtered = await createLocalNote({
      text: 'Contains secretblockedword inside'
    })
    expect(
      await generateMetadata({
        params: Promise.resolve({
          actor: actorHandle,
          status: filtered.note.publicId!
        })
      })
    ).toEqual(expectedGeneric(filtered.note.publicId!))
    await database.deleteServerFilter({ id: filter.id })

    // 6. Non-public statusMatchesPathActor mismatch (ACTOR2's private post under ACTOR1's path)
    const otherPrivate = await createLocalNote({
      actorId: ACTOR2_ID,
      text: 'Bob private text',
      to: [`${ACTOR2_ID}/followers`],
      cc: []
    })
    expect(
      await generateMetadata({
        params: Promise.resolve({
          actor: actorHandle,
          status: otherPrivate.note.publicId!
        })
      })
    ).toEqual(expectedGeneric(otherPrivate.note.publicId!))

    // 7. Suspended, deleting, disabled, unconfirmed authors
    const restrictedAuthors: {
      username: string
      setup: (actorId: string, accountId: string) => Promise<void>
    }[] = [
      {
        username: 'suspendedauthor',
        setup: async (actorId) => {
          await database.setActorSuspended({ actorId, suspended: true })
        }
      },
      {
        username: 'deletingauthor',
        setup: async (actorId) => {
          await database.scheduleActorDeletion({
            actorId,
            scheduledAt: new Date(Date.now() + 86_400_000)
          })
        }
      },
      {
        username: 'disabledauthor',
        setup: async (_actorId, accountId) => {
          await database.setAccountDisabled({ accountId, disabled: true })
        }
      },
      {
        username: 'unconfirmedauthor',
        setup: async () => {
          // Created with verificationCode below
        }
      }
    ]

    for (const item of restrictedAuthors) {
      const accountId = await database.createAccount({
        email: `${item.username}@${LOCAL_DOMAIN}`,
        username: item.username,
        domain: LOCAL_DOMAIN,
        privateKey: `${item.username}-priv`,
        publicKey: `${item.username}-pub`,
        passwordHash: 'hash',
        verificationCode: item.username === 'unconfirmedauthor' ? 'code' : null
      })
      const createdActor = await database.getActorFromUsername({
        username: item.username,
        domain: LOCAL_DOMAIN
      })
      await item.setup(createdActor!.id, accountId)
      const { note } = await createLocalNote({
        actorId: createdActor!.id,
        text: `Should not appear for ${item.username}`
      })
      const handle = `@${item.username}@${LOCAL_DOMAIN}`
      const pageUrl = `https://llun.test/${encodeURIComponent(handle)}/${encodeURIComponent(note.publicId!)}`
      const meta = await generateMetadata({
        params: Promise.resolve({ actor: handle, status: note.publicId! })
      })
      expect(meta).toEqual({
        title: `${handle} post`,
        description: `View ${handle}'s post on Acme Social`,
        robots: { index: false, follow: false },
        alternates: {
          types: {
            'application/json+oembed': `https://llun.test/api/oembed?url=${encodeURIComponent(pageUrl)}`
          }
        }
      })
    }
  })

  describe('page title', () => {
    const actorHandle = `@${seedActor1.username}@${LOCAL_DOMAIN}`
    const neutralTitle = `${actorHandle} post`
    const getTitle = async (actor: string, status: string) =>
      (await generateMetadata({ params: Promise.resolve({ actor, status }) }))
        .title

    it.each([
      {
        description: 'an unlisted post by its words',
        post: {
          text: 'Quiet lap',
          to: [`${ACTOR1_ID}/followers`],
          cc: [ACTIVITY_STREAM_PUBLIC]
        },
        title: 'Alice Runner: Quiet lap'
      },
      {
        description: 'a post behind a content warning by the warning alone',
        post: { text: 'The killer is known', summary: 'Film ending' },
        title: 'Alice Runner: Film ending'
      },
      {
        description: 'a sensitive post neutrally',
        post: { text: 'Words not to show', sensitive: true },
        title: neutralTitle
      },
      {
        description: 'a followers-only post neutrally',
        post: { text: 'Secret words', to: [`${ACTOR1_ID}/followers`] },
        title: neutralTitle
      },
      {
        description: 'a direct post neutrally',
        post: { text: 'Secret words', to: [ACTOR2_ID] },
        title: neutralTitle
      }
    ])('titles $description', async ({ post, title }) => {
      const { note } = await createLocalNote(post)
      expect(await getTitle(actorHandle, note.publicId!)).toBe(title)
    })

    describe('of a remote post', () => {
      const remoteActor = `@${EXTERNAL_ACTOR1.split('/').pop()}@${new URL(EXTERNAL_ACTOR1).host}`
      const createRemoteNote = async (options: {
        text: string
        summary?: string
        sensitive?: boolean
        to?: string[]
      }) => {
        const slug = nextId('remote-title')
        const note = await database.createNote({
          id: `${EXTERNAL_ACTOR1}/statuses/${slug}`,
          url: `https://somewhere.test/@test1/${slug}`,
          actorId: EXTERNAL_ACTOR1,
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: [],
          ...options
        })
        return note.publicId!
      }

      it('is its author and first words', async () => {
        const status = await createRemoteNote({
          text: '<p>Hi <span class="h-card"><a href="https://a.test/@sam">@<span>sam</span></a></span>, a note</p>'
        })
        expect(await getTitle(remoteActor, status)).toMatch(
          /: Hi @sam, a note$/
        )
      })

      const getTags = async (actor: string, status: string) => {
        const { title, description } = await generateMetadata({
          params: Promise.resolve({ actor, status })
        })
        return { title, description }
      }
      const neutralTags = (actor: string) => ({
        title: `${actor} post`,
        description: `View ${actor}'s post on Acme Social`
      })

      it.each([
        { description: 'sensitive', options: { sensitive: true } },
        {
          description: 'followers-only',
          options: { to: [`${EXTERNAL_ACTOR1}/followers`] }
        }
      ])('stays neutral for a $description one', async ({ options }) => {
        const status = await createRemoteNote({ text: 'Hidden', ...options })
        expect(await getTags(remoteActor, status)).toEqual(
          neutralTags(remoteActor)
        )
      })

      it('says the content warning alone of a sensitive one', async () => {
        const status = await createRemoteNote({
          text: 'The ending',
          summary: 'Film talk',
          sensitive: true
        })
        const tags = await getTags(remoteActor, status)
        expect(tags.title).toMatch(/: Film talk$/)
        expect(tags.description).toBe('Film talk')
      })

      it('stays neutral for one a server filter hides', async () => {
        const filter = await database.createServerFilter({
          title: 'Block remoteword',
          context: ['public', 'thread'],
          filterAction: 'hide',
          expiresAt: null,
          keywords: [{ keyword: 'remoteblockedword', wholeWord: true }]
        })
        const status = await createRemoteNote({ text: 'A remoteblockedword' })
        const tags = await getTags(remoteActor, status)
        await database.deleteServerFilter({ id: filter.id })
        expect(tags).toEqual(neutralTags(remoteActor))
      })

      it.each([
        {
          description: 'suspended',
          set: (on: boolean) =>
            database.setActorSuspended({
              actorId: EXTERNAL_ACTOR1,
              suspended: on
            })
        },
        {
          description: 'sensitized',
          set: (on: boolean) =>
            database.setActorSensitized({
              actorId: EXTERNAL_ACTOR1,
              sensitized: on
            })
        }
      ])('stays neutral for a $description author', async ({ set }) => {
        const status = await createRemoteNote({ text: 'Words not to show' })
        await set(true)
        const tags = await getTags(remoteActor, status)
        await set(false)
        expect(tags).toEqual(neutralTags(remoteActor))
        expect((await getTags(remoteActor, status)).description).toBe(
          'Words not to show'
        )
      })

      const setDisabled = async (actorId: string, disabled: boolean) => {
        const actor = await database.getActorFromId({ id: actorId })
        await database.setAccountDisabled({
          accountId: actor!.account!.id,
          disabled
        })
      }
      const createBoost = async (actorId: string, originalStatusId: string) => {
        const boost = await database.createAnnounce({
          id: `${actorId}/statuses/${nextId('boost')}`,
          actorId,
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: [],
          originalStatusId
        })
        return boost!.publicId!
      }

      it('stays neutral for its boost of a post by a disabled local author', async () => {
        const { note } = await createLocalNote({ text: 'Boosted words' })
        const boost = await createBoost(EXTERNAL_ACTOR1, note.id)
        await setDisabled(ACTOR1_ID, true)
        const tags = await getTags(remoteActor, boost)
        const { robots, alternates } = await generateMetadata({
          params: Promise.resolve({ actor: remoteActor, status: boost })
        })
        await setDisabled(ACTOR1_ID, false)
        expect(tags).toEqual(neutralTags(remoteActor))
        expect(robots).toEqual({ index: false, follow: false })
        expect(alternates?.canonical).toBeUndefined()
        expect(await getTags(remoteActor, boost)).toEqual({
          title: 'Alice Runner: Boosted words',
          description: 'Boosted words'
        })
      })

      it('stays neutral for a boost by a suspended remote account', async () => {
        const { note } = await createLocalNote({ text: 'Boosted words' })
        const boost = await createBoost(EXTERNAL_ACTOR1, note.id)
        await database.setActorSuspended({
          actorId: EXTERNAL_ACTOR1,
          suspended: true
        })
        const tags = await getTags(remoteActor, boost)
        await database.setActorSuspended({
          actorId: EXTERNAL_ACTOR1,
          suspended: false
        })
        expect(tags).toEqual(neutralTags(remoteActor))
        expect((await getTags(remoteActor, boost)).description).toBe(
          'Boosted words'
        )
      })

      it('stays neutral for a boost of it by a disabled local account', async () => {
        const slug = await createRemoteNote({ text: 'Remote words' })
        const note = await database.getStatusFromPublicId({ publicId: slug })
        const boost = await createBoost(ACTOR1_ID, note!.id)
        await setDisabled(ACTOR1_ID, true)
        const tags = await getTags(actorHandle, boost)
        await setDisabled(ACTOR1_ID, false)
        expect(tags).toEqual(neutralTags(actorHandle))
        expect((await getTags(actorHandle, boost)).description).toBe(
          'Remote words'
        )
      })
    })
  })

  it('does not add OG or Twitter cards for remote posts', async () => {
    const slug = nextId('remote')
    const remoteNote = await database.createNote({
      id: `${EXTERNAL_ACTOR1}/statuses/${slug}`,
      url: `https://somewhere.test/@test1/${slug}`,
      actorId: EXTERNAL_ACTOR1,
      text: '<p>Remote server post</p>',
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: []
    })

    const metadata = await generateMetadata({
      params: Promise.resolve({
        actor: '@test1@somewhere.test',
        status: remoteNote.publicId!
      })
    })

    expect(metadata.openGraph).toBeUndefined()
    expect(metadata.twitter).toBeUndefined()
  })
})
