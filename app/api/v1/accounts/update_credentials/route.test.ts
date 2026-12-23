import { NextRequest } from 'next/server'
import sharp from 'sharp'

import { getTestSQLDatabase } from '@/lib/database/testUtils'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { deleteServerSetting } from '@/lib/database/testing/fixtures'
import { publishActorUpdate } from '@/lib/services/actors/actorUpdate'
import { deleteMediaFile, saveMedia } from '@/lib/services/medias'
import { StorageFullError } from '@/lib/services/medias/errors'
import { uploadImageFixture } from '@/lib/services/medias/uploadImage.fixture'
import { enqueueHostedBlueskyProfileSync } from '@/lib/services/pds/profileQueue'
import { queueProfileLinkVerification } from '@/lib/services/profile-links/queueProfileLinkVerification'
import { invalidateServerSettingsCache } from '@/lib/services/serverSettings'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID, seedActor1 } from '@/lib/stub/seed/actor1'

import { PATCH } from './route'

vi.mock('@/lib/services/pds/profileQueue', () => ({
  enqueueHostedBlueskyProfileSync: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('@/lib/services/actors/actorUpdate', () => ({
  publishActorUpdate: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('@/lib/services/profile-links/queueProfileLinkVerification', () => ({
  queueProfileLinkVerification: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('@/lib/services/medias', () => ({
  saveMedia: vi.fn(),
  deleteMediaFile: vi.fn()
}))

// Profile images are decoded before they are saved, so a fixture has to be a
// real image rather than bytes merely labelled `image/png`.
const pngBlob = async () =>
  new Blob(
    [
      new Uint8Array(
        await sharp({
          create: { width: 4, height: 4, channels: 3, background: '#808080' }
        })
          .png()
          .toBuffer()
      )
    ],
    { type: 'image/png' }
  )

const mockGetServerSession = vi.fn()
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockGetServerSession()
}))

let mockDatabase: ReturnType<typeof getTestSQLDatabase> | null = null
vi.mock('@/lib/database', () => ({
  getDatabase: () => mockDatabase
}))

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({
    get: vi.fn().mockReturnValue(undefined)
  })
}))

vi.mock('better-auth/oauth2', () => ({
  verifyBearerToken: vi.fn()
}))

vi.mock('@/lib/config', () => ({
  getBaseURL: vi.fn().mockReturnValue('https://llun.test'),
  getConfig: vi.fn().mockReturnValue({
    allowEmails: [],
    host: 'llun.test',
    trustedHosts: ['alias.llun.test'],
    secretPhase: 'test-secret'
  })
}))

describe('PATCH /api/v1/accounts/update_credentials', () => {
  const { database, db } = createTestDatabase({ backend: 'sqlite' })

  beforeAll(async () => {
    await database.migrate()
    await seedDatabase(database)
    mockDatabase = database
  })

  afterAll(async () => {
    mockDatabase = null
    await database.destroy()
  })

  beforeEach(async () => {
    vi.clearAllMocks()
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor1.email }
    })
    await deleteServerSetting(db, { key: 'media.maxFileSize' })
    invalidateServerSettingsCache(database)
  })

  const createRequest = (form: FormData) => {
    const req = new NextRequest(
      'https://llun.test/api/v1/accounts/update_credentials',
      {
        method: 'PATCH',
        headers: { origin: 'https://llun.test' }
      }
    )
    // jest / undici cannot materialise a multipart body from a FormData object
    // passed to NextRequest — mock formData() directly, matching the pattern
    // used in app/api/v1/statuses/route.test.ts.
    Object.defineProperty(req, 'formData', {
      value: vi.fn().mockResolvedValue(form)
    })
    return req
  }

  it('requires authentication', async () => {
    mockGetServerSession.mockResolvedValue(null)
    const form = new FormData()
    form.set('display_name', 'Nope')
    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })
    expect(response.status).toBe(401)
  })

  it('updates display name and note and returns the credential account', async () => {
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    const form = new FormData()
    form.set('display_name', 'New Name')
    form.set('note', 'New bio')
    form.set('locked', 'true')

    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(200)
    expect(updateActor).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: ACTOR1_ID,
        name: 'New Name',
        summary: 'New bio',
        manuallyApprovesFollowers: true
      })
    )
    const data = await response.json()
    expect(data).toEqual(expect.objectContaining({ id: expect.any(String) }))
    expect(publishActorUpdate).toHaveBeenCalledWith({ actorId: ACTOR1_ID })
    updateActor.mockRestore()
  })

  it('sends no Update(Person) when only settings remote servers never see change', async () => {
    const form = new FormData()
    form.set('source[quote_policy]', 'followers')
    form.set('source[language]', 'th')
    form.set('show_media', 'false')
    form.set('avatar_description', 'Alt text')

    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(200)
    expect(publishActorUpdate).not.toHaveBeenCalled()
  })

  it('trims avatar_description and header_description', async () => {
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    const form = new FormData()
    form.set('avatar_description', '  Alt text  ')
    form.set('header_description', '\tHeader alt\n')

    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(200)
    expect(updateActor).toHaveBeenCalledWith(
      expect.objectContaining({
        avatarDescription: 'Alt text',
        headerDescription: 'Header alt'
      })
    )
  })

  it('sends an Update(Person) when discoverable is switched off, though the session actor does not carry it', async () => {
    // The session guard builds a partial actor (no discoverable flag), so the
    // change must be measured against the stored actor.
    await database.updateActor({ actorId: ACTOR1_ID, discoverable: true })
    vi.mocked(publishActorUpdate).mockClear()

    const form = new FormData()
    form.set('discoverable', 'false')
    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(200)
    expect(publishActorUpdate).toHaveBeenCalledTimes(1)
  })

  it('queues the hosted Bluesky opt-out sync when an unset discoverable is switched off, though the Person is unchanged', async () => {
    const stored = await database.getActorFromId({ id: ACTOR1_ID })
    if (!stored) throw new Error('actor not found')
    vi.spyOn(database, 'updateActorWithPrevious').mockResolvedValueOnce({
      before: { ...stored, discoverable: undefined },
      after: { ...stored, discoverable: false }
    })
    vi.mocked(publishActorUpdate).mockClear()
    vi.mocked(enqueueHostedBlueskyProfileSync).mockClear()

    const form = new FormData()
    form.set('discoverable', 'false')
    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(200)
    expect(publishActorUpdate).not.toHaveBeenCalled()
    expect(enqueueHostedBlueskyProfileSync).toHaveBeenCalledWith({
      actorId: ACTOR1_ID
    })
  })

  it('decides the Update from the row read under the save lock, not an earlier read', async () => {
    const stored = await database.getActorFromId({ id: ACTOR1_ID })
    if (!stored) throw new Error('actor not found')
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    // A concurrent save left the name at 'Locked'; this save writes 'Saved'.
    updateActor.mockResolvedValueOnce({
      before: { ...stored, name: 'Locked' },
      after: { ...stored, name: 'Saved' }
    })
    const form = new FormData()
    form.set('display_name', 'Saved')
    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })
    expect(response.status).toBe(200)
    expect(publishActorUpdate).toHaveBeenCalledTimes(1)

    vi.mocked(publishActorUpdate).mockClear()
    updateActor.mockResolvedValueOnce({
      before: { ...stored, name: 'Saved' },
      after: { ...stored, name: 'Saved' }
    })
    await PATCH(createRequest(form), { params: Promise.resolve({}) })
    expect(publishActorUpdate).not.toHaveBeenCalled()
    updateActor.mockRestore()
  })

  it('sends exactly one Update(Person) for a change and none when it is saved again', async () => {
    const form = () => {
      const next = new FormData()
      next.set('display_name', 'Federated once')
      return next
    }

    await PATCH(createRequest(form()), { params: Promise.resolve({}) })
    expect(publishActorUpdate).toHaveBeenCalledTimes(1)

    await PATCH(createRequest(form()), { params: Promise.resolve({}) })
    expect(publishActorUpdate).toHaveBeenCalledTimes(1)
  })

  it('persists source[quote_policy] as the default quote policy and echoes it in source', async () => {
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    const form = new FormData()
    form.set('source[quote_policy]', 'followers')

    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(200)
    expect(updateActor).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: ACTOR1_ID,
        defaultQuotePolicy: 'followers'
      })
    )
    const data = await response.json()
    expect(data.source.quote_policy).toBe('followers')
    updateActor.mockRestore()
  })

  it('accepts a request with no recognized fields without error', async () => {
    const response = await PATCH(createRequest(new FormData()), {
      params: Promise.resolve({})
    })
    expect(response.status).toBe(200)
  })

  it('keeps the existing image when media storage returns nothing', async () => {
    const saveMediaMock = saveMedia as jest.Mock
    // Unconfigured storage: saveMedia yields nothing, so no icon/header URL.
    saveMediaMock.mockResolvedValue(null)
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    const form = new FormData()
    form.set('display_name', 'With Avatar')
    form.set('avatar', await pngBlob(), 'avatar.png')

    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(200)
    expect(updateActor).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'With Avatar' })
    )
    expect(updateActor).toHaveBeenCalledWith(
      expect.not.objectContaining({
        iconUrl: expect.anything(),
        headerImageUrl: expect.anything()
      })
    )
    updateActor.mockRestore()
  })

  it('unlocks the account when locked=false', async () => {
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    const form = new FormData()
    form.set('locked', 'false')

    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(200)
    expect(updateActor).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: ACTOR1_ID,
        manuallyApprovesFollowers: false
      })
    )
    updateActor.mockRestore()
  })

  it('accepts a JSON body with boolean locked', async () => {
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    const req = new NextRequest(
      'https://llun.test/api/v1/accounts/update_credentials',
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: 'https://llun.test'
        },
        body: JSON.stringify({ display_name: 'JSON Name', locked: true })
      }
    )

    const response = await PATCH(req, { params: Promise.resolve({}) })

    expect(response.status).toBe(200)
    expect(updateActor).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'JSON Name',
        manuallyApprovesFollowers: true
      })
    )
    updateActor.mockRestore()
  })

  it('ignores a verifiedAt or verified_at sent in a JSON field', async () => {
    const req = new NextRequest(
      'https://llun.test/api/v1/accounts/update_credentials',
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: 'https://llun.test'
        },
        body: JSON.stringify({
          fields_attributes: [
            {
              name: 'Blog',
              value: 'https://forged.example',
              verifiedAt: 1700000000000
            },
            {
              name: 'Site',
              value: 'https://forged2.example',
              verified_at: '2023-11-14T22:13:20.000Z'
            }
          ]
        })
      }
    )

    const response = await PATCH(req, { params: Promise.resolve({}) })

    expect(response.status).toBe(200)
    const stored = await database.getActorFromId({ id: ACTOR1_ID })
    expect(stored?.fields).toEqual([
      { name: 'Blog', value: 'https://forged.example' },
      { name: 'Site', value: 'https://forged2.example' }
    ])
    const data = await response.json()
    expect(
      data.fields.map((f: { verified_at: unknown }) => f.verified_at)
    ).toEqual([null, null])
  })

  it('rejects malformed JSON body with 400', async () => {
    const req = new NextRequest(
      'https://llun.test/api/v1/accounts/update_credentials',
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: 'https://llun.test'
        },
        body: 'not json'
      }
    )

    const response = await PATCH(req, { params: Promise.resolve({}) })

    expect(response.status).toBe(400)
  })

  it('ignores unknown/unexpected fields (no mass assignment)', async () => {
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    const req = new NextRequest(
      'https://llun.test/api/v1/accounts/update_credentials',
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: 'https://llun.test'
        },
        body: JSON.stringify({
          display_name: 'Safe',
          id: 'attacker',
          role: 'admin',
          privateKey: 'x',
          publicKey: 'y'
        })
      }
    )

    const response = await PATCH(req, { params: Promise.resolve({}) })

    expect(response.status).toBe(200)
    expect(updateActor).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Safe' })
    )
    expect(updateActor).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: expect.anything() })
    )
    expect(updateActor).not.toHaveBeenCalledWith(
      expect.objectContaining({ role: expect.anything() })
    )
    expect(updateActor).not.toHaveBeenCalledWith(
      expect.objectContaining({ privateKey: expect.anything() })
    )
    expect(updateActor).not.toHaveBeenCalledWith(
      expect.objectContaining({ publicKey: expect.anything() })
    )
    updateActor.mockRestore()
  })

  it('treats locked=on as locked (HTML checkbox form)', async () => {
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    const form = new FormData()
    form.set('locked', 'on')

    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(200)
    expect(updateActor).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: ACTOR1_ID,
        manuallyApprovesFollowers: true
      })
    )
    updateActor.mockRestore()
  })

  it('treats locked=off as unlocked (HTML checkbox form)', async () => {
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    const form = new FormData()
    form.set('locked', 'off')

    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(200)
    expect(updateActor).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: ACTOR1_ID,
        manuallyApprovesFollowers: false
      })
    )
    updateActor.mockRestore()
  })

  it('uploads avatar/header via the media-save path and stores the URLs', async () => {
    const saveMediaMock = saveMedia as jest.Mock
    saveMediaMock
      .mockResolvedValueOnce({ url: 'https://llun.test/media/avatar.png' })
      .mockResolvedValueOnce({ url: 'https://llun.test/media/header.png' })
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')

    const form = new FormData()
    form.set('avatar', await pngBlob(), 'avatar.png')
    form.set('header', await pngBlob(), 'header.png')

    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(200)
    expect(saveMediaMock).toHaveBeenCalledTimes(2)
    expect(updateActor).toHaveBeenCalledWith(
      expect.objectContaining({
        iconUrl: 'https://llun.test/media/avatar.png',
        headerImageUrl: 'https://llun.test/media/header.png'
      })
    )
    updateActor.mockRestore()
  })

  it.each(['webp', 'gif', 'avif'] as const)(
    'accepts a real %s avatar upload',
    async (format) => {
      const saveMediaMock = saveMedia as jest.Mock
      saveMediaMock.mockResolvedValueOnce({
        url: 'https://llun.test/media/avatar.webp'
      })
      const bytes = await uploadImageFixture(format)
      const form = new FormData()
      form.set(
        'avatar',
        new Blob([new Uint8Array(bytes)], { type: `image/${format}` }),
        `avatar.${format}`
      )

      const response = await PATCH(createRequest(form), {
        params: Promise.resolve({})
      })

      expect(response.status).toBe(200)
      expect(saveMediaMock).toHaveBeenCalledTimes(1)
    }
  )

  it.each([
    [
      'HEIC',
      async () => new Blob(['heic-bytes'], { type: 'image/heic' }),
      'avatar.heic'
    ],
    [
      'PNG declared as WebP',
      async () =>
        new Blob([new Uint8Array(await uploadImageFixture('png'))], {
          type: 'image/webp'
        }),
      'avatar.webp'
    ]
  ])(
    'rejects a %s avatar upload with 422 before saving',
    async (_, makeBlob, filename) => {
      const saveMediaMock = saveMedia as jest.Mock
      const form = new FormData()
      form.set('avatar', await makeBlob(), filename)

      const response = await PATCH(createRequest(form), {
        params: Promise.resolve({})
      })

      expect(response.status).toBe(422)
      expect(await response.json()).toEqual({ error: expect.any(String) })
      expect(saveMediaMock).not.toHaveBeenCalled()
    }
  )

  it('rejects an avatar file that fails media validation with 422', async () => {
    const saveMediaMock = saveMedia as jest.Mock
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    const form = new FormData()
    // text/plain is not an accepted media type, so MediaSchema rejects it.
    form.set(
      'avatar',
      new Blob(['not-an-image'], { type: 'text/plain' }),
      'a.txt'
    )

    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(422)
    expect(saveMediaMock).not.toHaveBeenCalled()
    expect(updateActor).not.toHaveBeenCalled()
    updateActor.mockRestore()
  })

  it('says so when an image does not fit in the storage', async () => {
    const error = 'This does not fit in your storage.'
    ;(saveMedia as jest.Mock).mockRejectedValueOnce(new StorageFullError(error))
    const form = new FormData()
    form.set('avatar', await pngBlob(), 'avatar.png')

    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(422)
    await expect(response.json()).resolves.toEqual({ error })
  })

  // Regression (F138): MediaSchema admits video and audio and only checks the
  // declared type, and saveMedia's parser errors were unhandled — so bytes
  // merely labelled `image/png` were a 500, after the avatar had already been
  // stored if it was the header that failed.
  it('rejects unreadable bytes labelled as an image with 422, saving nothing', async () => {
    const saveMediaMock = saveMedia as jest.Mock
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    const form = new FormData()
    form.set('avatar', await pngBlob(), 'avatar.png')
    form.set(
      'header',
      new Blob(['<html>not an image</html>'], { type: 'image/png' }),
      'header.png'
    )

    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(422)
    expect(await response.json()).toEqual({ error: 'Invalid image file' })
    expect(saveMediaMock).not.toHaveBeenCalled()
    expect(updateActor).not.toHaveBeenCalled()
    updateActor.mockRestore()
  })

  it('rejects a video as an avatar with 422', async () => {
    const saveMediaMock = saveMedia as jest.Mock
    const form = new FormData()
    form.set(
      'avatar',
      new Blob(['video-bytes'], { type: 'video/mp4' }),
      'avatar.mp4'
    )

    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(422)
    expect(saveMediaMock).not.toHaveBeenCalled()
  })

  it('answers a storage failure with a handled 500 and discards the saved avatar', async () => {
    const saveMediaMock = saveMedia as jest.Mock
    const avatar = await database.createMedia({
      actorId: ACTOR1_ID,
      original: {
        path: 'medias/avatar-orphan.webp',
        bytes: 10,
        mimeType: 'image/png',
        metaData: { width: 4, height: 4 }
      }
    })
    saveMediaMock
      .mockResolvedValueOnce({
        id: avatar!.id,
        url: 'https://llun.test/api/v1/files/medias/avatar-orphan.webp'
      })
      .mockRejectedValueOnce(new Error('S3 PutObject failed'))
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    const form = new FormData()
    form.set('avatar', await pngBlob(), 'avatar.png')
    form.set('header', await pngBlob(), 'header.png')

    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'Internal Server Error' })
    expect(updateActor).not.toHaveBeenCalled()
    const actor = await database.getActorFromId({ id: ACTOR1_ID })
    expect(
      await database.getMediaByIdForAccount({
        mediaId: avatar!.id,
        accountId: actor!.account!.id
      })
    ).toBeNull()
    expect(deleteMediaFile).toHaveBeenCalledWith(
      database,
      'medias/avatar-orphan.webp'
    )
    updateActor.mockRestore()
  })

  it('rejects an avatar over the admin-configured media.maxFileSize with 422', async () => {
    const saveMediaMock = saveMedia as jest.Mock
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    // The avatar blob below is 12 bytes.
    await database.setServerSettings([{ key: 'media.maxFileSize', value: 4 }])
    invalidateServerSettingsCache(database)

    const form = new FormData()
    form.set(
      'avatar',
      new Blob(['avatar-bytes'], { type: 'image/png' }),
      'avatar.png'
    )

    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(422)
    expect(saveMediaMock).not.toHaveBeenCalled()
    expect(updateActor).not.toHaveBeenCalled()
    updateActor.mockRestore()
  })

  it('rejects more than four profile fields with 422', async () => {
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    const form = new FormData()
    for (let i = 0; i < 5; i += 1) {
      form.set(`fields_attributes[${i}][name]`, `n${i}`)
      form.set(`fields_attributes[${i}][value]`, `v${i}`)
    }

    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(422)
    expect(updateActor).not.toHaveBeenCalled()
    expect(publishActorUpdate).not.toHaveBeenCalled()
    updateActor.mockRestore()
  })

  it('rejects more than 100 attribution_domains with 422', async () => {
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    const form = new FormData()
    for (let i = 0; i < 101; i += 1) {
      form.append('attribution_domains[]', `domain${i}.example.com`)
    }

    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(422)
    expect(updateActor).not.toHaveBeenCalled()
    updateActor.mockRestore()
  })

  it('rejects an attribution domain longer than 255 characters with 422', async () => {
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    const form = new FormData()
    form.append('attribution_domains[]', 'a'.repeat(256))

    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(422)
    expect(updateActor).not.toHaveBeenCalled()
    updateActor.mockRestore()
  })

  it('queues the link check when fields_attributes are sent', async () => {
    const form = new FormData()
    form.set('fields_attributes[0][name]', 'Website')
    form.set('fields_attributes[0][value]', 'https://queued.example')

    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(200)
    expect(queueProfileLinkVerification).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: ACTOR1_ID,
        after: [{ name: 'Website', value: 'https://queued.example' }]
      })
    )
  })

  it('queues no link check and sends no Update when the actor is gone mid-save', async () => {
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    updateActor.mockResolvedValueOnce({ before: null, after: null })
    const form = new FormData()
    form.set('fields_attributes[0][name]', 'Website')
    form.set('fields_attributes[0][value]', 'https://gone.example')

    await PATCH(createRequest(form), { params: Promise.resolve({}) })

    expect(queueProfileLinkVerification).not.toHaveBeenCalled()
    expect(publishActorUpdate).not.toHaveBeenCalled()
    updateActor.mockRestore()
  })

  it('does not queue the link check when no fields are sent', async () => {
    const form = new FormData()
    form.set('display_name', 'Someone')

    await PATCH(createRequest(form), { params: Promise.resolve({}) })

    expect(queueProfileLinkVerification).not.toHaveBeenCalled()
  })

  it('persists fields_attributes, bot, discoverable and source defaults (multipart)', async () => {
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    const form = new FormData()
    form.set('fields_attributes[0][name]', 'Website')
    form.set('fields_attributes[0][value]', 'https://example.com')
    form.set('fields_attributes[1][name]', 'Pronouns')
    form.set('fields_attributes[1][value]', 'they/them')
    form.set('bot', 'true')
    form.set('discoverable', 'false')
    form.set('source[privacy]', 'private')
    form.set('source[sensitive]', 'true')
    form.set('source[language]', 'th')

    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(200)
    expect(updateActor).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: ACTOR1_ID,
        fields: [
          { name: 'Website', value: 'https://example.com' },
          { name: 'Pronouns', value: 'they/them' }
        ],
        bot: true,
        discoverable: false,
        defaultPrivacy: 'private',
        defaultSensitive: true,
        defaultLanguage: 'th'
      })
    )

    const data = await response.json()
    // CredentialAccount carries a role and the reflected fields/source.
    expect(data.role).toEqual(
      expect.objectContaining({ id: expect.any(String) })
    )
    // `fields[].value` is HTML (a URL becomes Mastodon's link markup);
    // `source.fields` keeps what was typed.
    expect(data.fields).toEqual([
      {
        name: 'Website',
        value:
          '<a href="https://example.com" target="_blank" rel="nofollow noopener me" translate="no"><span class="invisible">https://</span><span class="">example.com</span><span class="invisible"></span></a>',
        verified_at: null
      },
      { name: 'Pronouns', value: 'they/them', verified_at: null }
    ])
    expect(data.source.fields).toEqual([
      { name: 'Website', value: 'https://example.com', verified_at: null },
      { name: 'Pronouns', value: 'they/them', verified_at: null }
    ])
    expect(data.source.privacy).toBe('private')
    updateActor.mockRestore()
  })

  it('persists indexable and hide_collections flags (multipart)', async () => {
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    const form = new FormData()
    form.set('indexable', 'true')
    form.set('hide_collections', 'true')

    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(200)
    expect(updateActor).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: ACTOR1_ID,
        indexable: true,
        hideCollections: true
      })
    )
    const data = await response.json()
    expect(data.indexable).toBe(true)
    expect(data.hide_collections).toBe(true)
    updateActor.mockRestore()
  })

  it.each([
    {
      description:
        'collects repeated attribution_domains[] multipart entries into an array',
      key: 'attribution_domains[]'
    },
    {
      description:
        'collects repeated bare attribution_domains multipart entries into an array',
      key: 'attribution_domains'
    }
  ])('$description', async ({ key }) => {
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    const form = new FormData()
    form.append(key, 'Blog.example.com ')
    form.append(key, 'news.example.com')

    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(200)
    expect(updateActor).toHaveBeenCalledWith(
      expect.objectContaining({
        attributionDomains: ['blog.example.com', 'news.example.com']
      })
    )
    updateActor.mockRestore()
  })

  it('deduplicates attribution_domains and drops empty/whitespace entries', async () => {
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    const form = new FormData()
    form.append('attribution_domains[]', 'blog.example.com')
    form.append('attribution_domains[]', 'BLOG.example.com')
    form.append('attribution_domains[]', '   ')
    form.append('attribution_domains[]', 'blog.example.com')

    const response = await PATCH(createRequest(form), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(200)
    expect(updateActor).toHaveBeenCalledWith(
      expect.objectContaining({
        attributionDomains: ['blog.example.com']
      })
    )
    updateActor.mockRestore()
  })

  it('accepts modern fields via a JSON body and clears attribution domains with []', async () => {
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    const req = new NextRequest(
      'https://llun.test/api/v1/accounts/update_credentials',
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: 'https://llun.test'
        },
        body: JSON.stringify({
          indexable: false,
          hide_collections: false,
          attribution_domains: []
        })
      }
    )

    const response = await PATCH(req, { params: Promise.resolve({}) })

    expect(response.status).toBe(200)
    expect(updateActor).toHaveBeenCalledWith(
      expect.objectContaining({
        indexable: false,
        hideCollections: false,
        attributionDomains: []
      })
    )
    // The spied updateActor calls through to the real test DB, so the response
    // reflects the persisted values: a stored `false` must serialize as `false`,
    // not `null` — the one branch a `?? null` -> `|| null` regression would break.
    const data = await response.json()
    expect(data.indexable).toBe(false)
    expect(data.hide_collections).toBe(false)
    updateActor.mockRestore()
  })

  it('accepts fields_attributes via a JSON body', async () => {
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    const req = new NextRequest(
      'https://llun.test/api/v1/accounts/update_credentials',
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: 'https://llun.test'
        },
        body: JSON.stringify({
          fields_attributes: [{ name: 'Site', value: 'https://a.test' }]
        })
      }
    )

    const response = await PATCH(req, { params: Promise.resolve({}) })

    expect(response.status).toBe(200)
    expect(updateActor).toHaveBeenCalledWith(
      expect.objectContaining({
        fields: [{ name: 'Site', value: 'https://a.test' }]
      })
    )
    updateActor.mockRestore()
  })

  it('drops blank profile field rows but keeps a name with an empty value', async () => {
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    const req = new NextRequest(
      'https://llun.test/api/v1/accounts/update_credentials',
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: 'https://llun.test'
        },
        body: JSON.stringify({
          fields_attributes: [
            { name: '', value: '' },
            { name: '  ', value: ' ' },
            { name: 'Pronouns', value: '' }
          ]
        })
      }
    )

    const response = await PATCH(req, { params: Promise.resolve({}) })

    expect(response.status).toBe(200)
    expect(updateActor).toHaveBeenCalledWith(
      expect.objectContaining({ fields: [{ name: 'Pronouns', value: '' }] })
    )
    updateActor.mockRestore()
  })

  it('accepts an empty JSON body as a no-op (200)', async () => {
    const updateActor = vi.spyOn(database, 'updateActorWithPrevious')
    const req = new NextRequest(
      'https://llun.test/api/v1/accounts/update_credentials',
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: 'https://llun.test'
        },
        body: ''
      }
    )

    const response = await PATCH(req, { params: Promise.resolve({}) })

    expect(response.status).toBe(200)
    expect(updateActor).not.toHaveBeenCalledWith(
      expect.objectContaining({
        name: expect.anything()
      })
    )
    expect(updateActor).not.toHaveBeenCalledWith(
      expect.objectContaining({
        summary: expect.anything()
      })
    )
    expect(updateActor).not.toHaveBeenCalledWith(
      expect.objectContaining({
        manuallyApprovesFollowers: expect.anything()
      })
    )
    updateActor.mockRestore()
  })

  it('localizes the returned acct to the access domain', async () => {
    const req = new NextRequest(
      'https://llun.test/api/v1/accounts/update_credentials',
      {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: 'https://llun.test',
          'x-forwarded-host': 'alias.llun.test'
        },
        body: JSON.stringify({})
      }
    )

    const response = await PATCH(req, { params: Promise.resolve({}) })

    expect(response.status).toBe(200)
    const data = await response.json()
    // Actor1 lives on llun.test; seen through the alias access domain the acct
    // must be qualified, matching verify_credentials behavior.
    expect(data.acct).toBe('test1@llun.test')
  })
})
