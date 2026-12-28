import {
  databaseBeforeAll,
  getTestDatabaseTable
} from '@/lib/database/testUtils'
import {
  type GalleryAudience,
  OWNER_GALLERY_AUDIENCE,
  PUBLIC_GALLERY_AUDIENCE
} from '@/lib/services/gallery/galleryAudience'
import { getGalleryLifeList } from '@/lib/services/gallery/galleryQueries'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR6_ID } from '@/lib/stub/seed/actor6'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

describe('life list first photos', () => {
  const table = getTestDatabaseTable()

  beforeAll(async () => {
    await databaseBeforeAll(table)
  })

  describe.each(table)('%s', (_, database) => {
    const owner = { id: ACTOR6_ID }
    const followersUrl = `${owner.id}/followers`
    const follower: GalleryAudience = {
      kind: 'viewer',
      publicOnly: false,
      visibleToActorId: 'https://llun.test/users/somebody',
      includeFollowersOnly: true,
      followersAudience: followersUrl
    }

    const addSighting = async ({
      name,
      subject,
      day,
      to = [ACTIVITY_STREAM_PUBLIC],
      sensitive,
      summary,
      description = '',
      mediaType = 'image/jpeg',
      thumbnailUrl
    }: {
      name: string
      subject: string
      day: number
      to?: string[]
      sensitive?: boolean
      summary?: string
      description?: string
      mediaType?: string
      thumbnailUrl?: string
    }) => {
      const media = await database.createMedia({
        actorId: owner.id,
        original: {
          path: `/test/first-${name}`,
          bytes: 1000,
          mimeType: mediaType,
          metaData: { width: 400, height: 300 }
        },
        details: {
          inGallery: true,
          subjectName: subject,
          subjectCategory: 'bird',
          takenAt: Date.UTC(2026, 0, day, 12)
        }
      })
      const statusId = `${owner.id}/statuses/first-${name}`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId: owner.id,
        to,
        cc: [],
        text: name,
        ...(summary ? { summary } : {}),
        ...(sensitive ? { sensitive } : {})
      })
      await database.createAttachment({
        actorId: owner.id,
        statusId,
        mediaType,
        url: `https://media.test/first-${name}`,
        width: 400,
        height: 300,
        name: description,
        mediaId: media!.id,
        ...(thumbnailUrl ? { thumbnailUrl } : {})
      })
      return statusId
    }

    beforeAll(async () => {
      await seedDatabase(database)
      await addSighting({
        name: 'robin-1',
        subject: 'Robin',
        day: 1,
        description: 'A robin on a fence',
        thumbnailUrl: 'https://media.test/first-robin-1-small'
      })
      await addSighting({ name: 'robin-2', subject: 'Robin', day: 2 })
      await addSighting({
        name: 'wren-followers',
        subject: 'Wren',
        day: 3,
        to: [followersUrl]
      })
      await addSighting({ name: 'wren-public', subject: 'Wren', day: 4 })
      // The later photo of these is an ordinary one: it must not stand in.
      await addSighting({
        name: 'owl-sensitive',
        subject: 'Owl',
        day: 5,
        sensitive: true
      })
      await addSighting({ name: 'owl-plain', subject: 'Owl', day: 6 })
      await addSighting({
        name: 'crow-warned',
        subject: 'Crow',
        day: 7,
        summary: 'Dead bird'
      })
      await addSighting({
        name: 'heron-video',
        subject: 'Heron',
        day: 8,
        mediaType: 'video/mp4'
      })
      const gone = await addSighting({
        name: 'swan-deleted',
        subject: 'Swan',
        day: 9
      })
      await addSighting({ name: 'swan-kept', subject: 'Swan', day: 10 })
      await database.deleteStatus({ statusId: gone })
    })

    afterAll(async () => {
      await database.destroy()
    })

    const photos = async (
      audience: GalleryAudience,
      as: { id: string; sensitizedAt?: number | null } = owner
    ) => {
      const { entries } = await getGalleryLifeList({
        database,
        owner: as,
        audience,
        withFirstPhotos: true
      })
      return Object.fromEntries(
        entries.map((entry) => [entry.name, entry.firstPhoto])
      )
    }

    it('gives each row the small picture and description of its first sighting', async () => {
      const list = await photos(PUBLIC_GALLERY_AUDIENCE)
      expect(list.Robin).toEqual({
        url: 'https://media.test/first-robin-1-small',
        alt: 'A robin on a fence'
      })
      // The first one was deleted with its post.
      expect(list.Swan).toEqual({
        url: 'https://media.test/first-swan-kept',
        alt: null
      })
    })

    it('shows a viewer the first sighting they may see', async () => {
      const [visitor, follows] = await Promise.all([
        photos(PUBLIC_GALLERY_AUDIENCE),
        photos(follower)
      ])
      expect(visitor.Wren?.url).toBe('https://media.test/first-wren-public')
      expect(follows.Wren?.url).toBe('https://media.test/first-wren-followers')
    })

    it.each([
      ['a visitor', PUBLIC_GALLERY_AUDIENCE],
      ['the owner', OWNER_GALLERY_AUDIENCE]
    ])(
      'gives %s no picture for a sensitive, warned or pictureless one',
      async (_viewer, audience) => {
        const list = await photos(audience)
        expect(list.Owl).toBeNull()
        expect(list.Crow).toBeNull()
        expect(list.Heron).toBeNull()
      }
    )

    it('gives no pictures for an account marked sensitive', async () => {
      const list = await photos(PUBLIC_GALLERY_AUDIENCE, {
        ...owner,
        sensitizedAt: 1
      })
      expect(Object.values(list).every((photo) => photo === null)).toBeTrue()
    })

    it('reads the photos of the whole list in one call, and only when asked', async () => {
      const read = vi.spyOn(database, 'getGalleryMediaByIds')
      try {
        await photos(PUBLIC_GALLERY_AUDIENCE)
        expect(read).toHaveBeenCalledTimes(1)
        read.mockClear()
        const { entries } = await getGalleryLifeList({
          database,
          owner,
          audience: PUBLIC_GALLERY_AUDIENCE
        })
        expect(read).not.toHaveBeenCalled()
        expect(entries[0]).not.toHaveProperty('firstPhoto')
      } finally {
        read.mockRestore()
      }
    })
  })
})
