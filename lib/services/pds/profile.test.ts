import { Secp256k1Keypair } from '@atproto/crypto'
import { cidForRawBytes } from '@atproto/lex-data'
import sharp from 'sharp'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { SYNC_HOSTED_BLUESKY_PROFILE_JOB_NAME } from '@/lib/jobs/names'
import { readStoredImage } from '@/lib/services/medias/readStoredMedia'
import {
  createPdsRepo,
  getPdsRecordValue,
  putPdsRecord
} from '@/lib/services/pds'
import { uploadPdsBlob } from '@/lib/services/pds/blobs'
import {
  HOSTED_PROFILE_COLLECTION,
  HOSTED_PROFILE_RKEY,
  HOSTED_VISIBILITY_COLLECTION,
  HOSTED_VISIBILITY_RKEY,
  backfillHostedBlueskyProfile,
  buildHostedBlueskyProfileRecord,
  syncHostedBlueskyProfile
} from '@/lib/services/pds/profile'
import { getQueue } from '@/lib/services/queue'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import type { Actor } from '@/lib/types/domain/actor'
import {
  countBlueskyGraphemes,
  countBlueskyUtf8Bytes
} from '@/lib/utils/blueskyText'

vi.mock('@/lib/services/queue', () => ({ getQueue: vi.fn() }))
vi.mock('@/lib/services/medias/readStoredMedia', () => ({
  readStoredImage: vi.fn()
}))
vi.mock('@/lib/services/pds/blobs', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/services/pds/blobs')>()
  return { ...actual, uploadPdsBlob: vi.fn() }
})
vi.mock('@/lib/services/domains/servedDomainSnapshot', async (original) => ({
  ...(await original<object>()),
  getServedHostConfig: () => ({ host: TEST_DOMAIN })
}))

const PROFILE_URL = `https://${TEST_DOMAIN}/@profile-sync`

// Deterministic noise, so a re-encode test does not flake on a lucky seed.
const noise = (width: number, height: number, channels: number) => {
  const buffer = Buffer.alloc(width * height * channels)
  let state = 0x9e3779b9
  for (let index = 0; index < buffer.length; index += 1) {
    state ^= state << 13
    state >>>= 0
    state ^= state >>> 17
    state ^= state << 5
    state >>>= 0
    buffer[index] = state & 0xff
  }
  return buffer
}

describe('buildHostedBlueskyProfileRecord', () => {
  it('cuts the display name to the lexicon limits', () => {
    const record = buildHostedBlueskyProfileRecord({
      actor: { name: 'a'.repeat(100) },
      profileUrl: PROFILE_URL
    })
    expect(record.displayName).toBe('a'.repeat(64))

    const emoji = buildHostedBlueskyProfileRecord({
      actor: { name: '👨‍👩‍👧‍👦'.repeat(64) },
      profileUrl: PROFILE_URL
    })
    expect(
      countBlueskyGraphemes(emoji.displayName as string)
    ).toBeLessThanOrEqual(64)
    expect(
      countBlueskyUtf8Bytes(emoji.displayName as string)
    ).toBeLessThanOrEqual(640)
  })

  it('turns the HTML bio into plain text and appends the profile link', () => {
    const record = buildHostedBlueskyProfileRecord({
      actor: { summary: '<p>Hello <strong>world</strong></p>' },
      profileUrl: PROFILE_URL
    })
    expect(record.description).toBe(`Hello world\n\n${PROFILE_URL}`)
  })

  it('cuts a long bio to 256 graphemes and 2560 bytes, keeping the link', () => {
    const record = buildHostedBlueskyProfileRecord({
      actor: { summary: `<p>${'a'.repeat(400)}</p>` },
      profileUrl: PROFILE_URL
    })
    const description = record.description as string
    expect(description.endsWith(`\n\n${PROFILE_URL}`)).toBe(true)
    expect(countBlueskyGraphemes(description)).toBeLessThanOrEqual(256)
    expect(countBlueskyUtf8Bytes(description)).toBeLessThanOrEqual(2560)
  })

  it('omits the images when there are none, and keeps them when given', () => {
    const bare = buildHostedBlueskyProfileRecord({
      actor: { name: 'Alice' },
      profileUrl: PROFILE_URL
    })
    expect(bare).not.toHaveProperty('avatar')
    expect(bare).not.toHaveProperty('banner')

    const avatar = {
      $type: 'blob' as const,
      ref: {
        $link: 'bafyreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
      },
      mimeType: 'image/jpeg',
      size: 10
    }
    const withImages = buildHostedBlueskyProfileRecord({
      actor: { name: 'Alice' },
      profileUrl: PROFILE_URL,
      avatar,
      banner: avatar
    })
    expect(withImages.avatar).toEqual(avatar)
    expect(withImages.banner).toEqual(avatar)
  })
})

describe('syncHostedBlueskyProfile', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  const originalPdsEnv = process.env.ACTIVITIES_BLUESKY_PDS
  const publish = vi.fn()

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
  })

  beforeEach(() => {
    process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
      [TEST_DOMAIN]: {
        enabled: true,
        hostname: `pds.${TEST_DOMAIN}`,
        allowEmails: [],
        allowActors: [
          'profile-write',
          'profile-discovery',
          'profile-app-optout',
          'profile-app-optout-off',
          'profile-optout-off',
          'profile-keep',
          'profile-images',
          'profile-inactive',
          'profile-plain',
          'profile-webp',
          'profile-large-avatar',
          'profile-disabled',
          'profile-overlap',
          'profile-stale-image',
          'backfill-missing',
          'backfill-present',
          'backfill-disabled'
        ].map((username) => `${username}@${TEST_DOMAIN}`)
      }
    })
    publish.mockReset().mockResolvedValue(undefined)
    vi.mocked(getQueue).mockReturnValue({ publish } as never)
    vi.mocked(readStoredImage).mockReset()
    vi.mocked(uploadPdsBlob).mockReset()
    // Registers the blob row as a real upload does, so a record may name it.
    vi.mocked(uploadPdsBlob).mockImplementation(
      async (blobDatabase, { did, bytes, mimeType }) => {
        const ref = await cidForRawBytes(Buffer.from(bytes))
        await blobDatabase.createPdsBlob({
          did,
          cid: ref.toString(),
          mimeType,
          size: bytes.byteLength,
          storageKey: `key-${ref.toString()}`
        })
        return {
          cid: ref.toString(),
          mimeType,
          size: bytes.byteLength,
          storageKey: `key-${ref.toString()}`,
          blob: { $type: 'blob', ref, mimeType, size: bytes.byteLength }
        }
      }
    )
  })

  afterAll(async () => {
    if (originalPdsEnv === undefined) {
      delete process.env.ACTIVITIES_BLUESKY_PDS
    } else {
      process.env.ACTIVITIES_BLUESKY_PDS = originalPdsEnv
    }
    await database.destroy()
  })

  const createActor = async (username: string) => {
    await database.createAccount({
      email: `${username}@${TEST_DOMAIN}`,
      username,
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: `ap-priv-${username}`,
      publicKey: `ap-pub-${username}`
    })
    const actor = (await database.getActorFromUsername({
      username,
      domain: TEST_DOMAIN
    })) as Actor
    return actor
  }

  const createHosted = async (username: string) => {
    const actor = await createActor(username)
    const did = `did:plc:${username
      .replace(/[^a-z]/g, '')
      .padEnd(24, 'a')
      .slice(0, 24)}`
    await createPdsRepo(database, {
      did,
      actorId: actor.id,
      domain: TEST_DOMAIN,
      handle: `${username}.pds.${TEST_DOMAIN}`,
      signingKey: await Secp256k1Keypair.create({ exportable: true })
    })
    return { actor, did }
  }

  const readProfile = (did: string) =>
    getPdsRecordValue(database, {
      did,
      collection: HOSTED_PROFILE_COLLECTION,
      rkey: HOSTED_PROFILE_RKEY
    })

  it('writes the record once and skips an unchanged second run', async () => {
    const { actor, did } = await createHosted('profile-write')
    await database.updateActor({
      actorId: actor.id,
      name: 'Alice',
      summary: '<p>Hi there</p>'
    })

    await syncHostedBlueskyProfile(database, actor.id)
    const first = await readProfile(did)
    expect(first?.value).toMatchObject({
      $type: HOSTED_PROFILE_COLLECTION,
      displayName: 'Alice',
      description: `Hi there\n\nhttps://${TEST_DOMAIN}/@profile-write`
    })
    const rev = (await database.getPdsRepo({ did }))?.rev

    await syncHostedBlueskyProfile(database, actor.id)
    expect((await database.getPdsRepo({ did }))?.rev).toBe(rev)
    expect((await readProfile(did))?.cid).toBe(first?.cid)
  })

  it('writes the algorithmic opt-out while the profile is not discoverable, and removes its own record once it is again', async () => {
    const { actor, did } = await createHosted('profile-discovery')
    const readVisibility = () =>
      getPdsRecordValue(database, {
        did,
        collection: HOSTED_VISIBILITY_COLLECTION,
        rkey: HOSTED_VISIBILITY_RKEY
      })

    await syncHostedBlueskyProfile(database, actor.id)
    expect(await readVisibility()).toBeNull()

    await database.updateActor({ actorId: actor.id, discoverable: false })
    await syncHostedBlueskyProfile(database, actor.id)
    expect((await readVisibility())?.value).toEqual({
      $type: HOSTED_VISIBILITY_COLLECTION,
      hideFromAlgorithmicRecommendations: true
    })
    const rev = (await database.getPdsRepo({ did }))?.rev
    await syncHostedBlueskyProfile(database, actor.id)
    expect((await database.getPdsRepo({ did }))?.rev).toBe(rev)

    await database.updateActor({ actorId: actor.id, discoverable: true })
    await syncHostedBlueskyProfile(database, actor.id)
    expect(await readVisibility()).toBeNull()
    expect(
      (await database.getActorSettings({ actorId: actor.id }))?.blueskyOptOutDid
    ).toBe('')
  })

  it('removes its opt-out on the first sync after the account is turned back on', async () => {
    const { actor, did } = await createHosted('profile-optout-off')
    await database.updateActor({ actorId: actor.id, discoverable: false })
    await syncHostedBlueskyProfile(database, actor.id)

    await database.updatePdsRepoStatus({ did, status: 'deactivated' })
    await database.updateActor({ actorId: actor.id, discoverable: true })
    await syncHostedBlueskyProfile(database, actor.id)
    expect(
      (await database.getActorSettings({ actorId: actor.id }))?.blueskyOptOutDid
    ).toBe(did)
    await database.updatePdsRepoStatus({ did, status: 'active' })
    expect(
      await getPdsRecordValue(database, {
        did,
        collection: HOSTED_VISIBILITY_COLLECTION,
        rkey: HOSTED_VISIBILITY_RKEY
      })
    ).not.toBeNull()

    await syncHostedBlueskyProfile(database, actor.id)
    expect(
      await getPdsRecordValue(database, {
        did,
        collection: HOSTED_VISIBILITY_COLLECTION,
        rkey: HOSTED_VISIBILITY_RKEY
      })
    ).toBeNull()
  })

  it('leaves an opt-out the Bluesky app wrote as its own when discovery is turned off here, and keeps it when turned on', async () => {
    const { actor, did } = await createHosted('profile-app-optout-off')
    await putPdsRecord(database, {
      did,
      collection: HOSTED_VISIBILITY_COLLECTION,
      rkey: HOSTED_VISIBILITY_RKEY,
      record: {
        $type: HOSTED_VISIBILITY_COLLECTION,
        hideFromAlgorithmicRecommendations: true
      }
    })

    await database.updateActor({ actorId: actor.id, discoverable: false })
    await syncHostedBlueskyProfile(database, actor.id)
    expect(
      (await database.getActorSettings({ actorId: actor.id }))?.blueskyOptOutDid
    ).toBeUndefined()
    await database.updateActor({ actorId: actor.id, discoverable: true })
    await syncHostedBlueskyProfile(database, actor.id)

    expect(
      await getPdsRecordValue(database, {
        did,
        collection: HOSTED_VISIBILITY_COLLECTION,
        rkey: HOSTED_VISIBILITY_RKEY
      })
    ).not.toBeNull()
  })

  it('keeps an opt-out record the Bluesky app wrote while the profile here is discoverable', async () => {
    const { actor, did } = await createHosted('profile-app-optout')
    await putPdsRecord(database, {
      did,
      collection: HOSTED_VISIBILITY_COLLECTION,
      rkey: HOSTED_VISIBILITY_RKEY,
      record: {
        $type: HOSTED_VISIBILITY_COLLECTION,
        hideFromAlgorithmicRecommendations: true
      }
    })

    await database.updateActor({ actorId: actor.id, name: 'New name' })
    await syncHostedBlueskyProfile(database, actor.id)
    await database.updateActor({ actorId: actor.id, discoverable: true })
    await syncHostedBlueskyProfile(database, actor.id)

    expect(
      (
        await getPdsRecordValue(database, {
          did,
          collection: HOSTED_VISIBILITY_COLLECTION,
          rkey: HOSTED_VISIBILITY_RKEY
        })
      )?.value
    ).toEqual({
      $type: HOSTED_VISIBILITY_COLLECTION,
      hideFromAlgorithmicRecommendations: true
    })
  })

  it('keeps the fields the Bluesky app wrote and still updates the ones it owns', async () => {
    const { actor, did } = await createHosted('profile-keep')
    const pinnedPost = {
      uri: `at://${did}/app.bsky.feed.post/3kpinnedpost001`,
      cid: (await cidForRawBytes(Buffer.from('pinned'))).toString()
    }
    await putPdsRecord(database, {
      did,
      collection: HOSTED_PROFILE_COLLECTION,
      rkey: HOSTED_PROFILE_RKEY,
      record: {
        $type: HOSTED_PROFILE_COLLECTION,
        displayName: 'Name from the app',
        description: 'Bio from the app',
        pronouns: 'they/them',
        pinnedPost
      }
    })
    await database.updateActor({
      actorId: actor.id,
      name: 'Fediverse name',
      summary: '<p>Fediverse bio</p>'
    })

    await syncHostedBlueskyProfile(database, actor.id)

    expect((await readProfile(did))?.value).toEqual({
      $type: HOSTED_PROFILE_COLLECTION,
      displayName: 'Fediverse name',
      description: `Fediverse bio\n\nhttps://${TEST_DOMAIN}/@profile-keep`,
      pronouns: 'they/them',
      pinnedPost
    })
  })

  it('uploads the avatar and banner as blobs', async () => {
    const { actor, did } = await createHosted('profile-images')
    const png = await sharp({
      create: { width: 4, height: 4, channels: 3, background: '#ffffff' }
    })
      .png()
      .toBuffer()
    vi.mocked(readStoredImage).mockResolvedValue({
      buffer: png,
      mimeType: 'image/png'
    })
    vi.spyOn(database, 'ownsAccountExportMediaPath').mockResolvedValue(true)
    await database.updateActor({
      actorId: actor.id,
      iconUrl: `https://${TEST_DOMAIN}/api/v1/files/avatar.png`,
      headerImageUrl: `https://${TEST_DOMAIN}/api/v1/files/header.png`
    })

    await syncHostedBlueskyProfile(database, actor.id)

    const record = (await readProfile(did))?.value
    expect(record?.avatar).toMatchObject({ $type: 'blob' })
    expect(record?.banner).toMatchObject({ $type: 'blob' })
    expect(uploadPdsBlob).toHaveBeenCalledTimes(2)
  })

  it('re-fits a WebP that grows past the limit when converted to JPEG', async () => {
    const { actor, did } = await createHosted('profile-webp')
    const size = 1500
    const raw = Buffer.alloc(size * size * 3)
    let seed = 123456789
    for (let i = 0; i < raw.length; i++) {
      seed = (1103515245 * seed + 12345) & 0x7fffffff
      raw[i] = seed & 0xff
    }
    const webp = await sharp(raw, {
      raw: { width: size, height: size, channels: 3 }
    })
      .webp({ quality: 60 })
      .toBuffer()
    expect(webp.byteLength).toBeLessThanOrEqual(1_000_000)
    vi.mocked(readStoredImage).mockResolvedValue({
      buffer: webp,
      mimeType: 'image/webp'
    })
    vi.spyOn(database, 'ownsAccountExportMediaPath').mockResolvedValue(true)
    await database.updateActor({
      actorId: actor.id,
      iconUrl: `https://${TEST_DOMAIN}/api/v1/files/avatar.webp`
    })

    await syncHostedBlueskyProfile(database, actor.id)

    const [, uploaded] = vi.mocked(uploadPdsBlob).mock.calls[0]
    expect(uploaded.mimeType).toBe('image/jpeg')
    expect(uploaded.bytes.byteLength).toBeLessThanOrEqual(1_000_000)
    const avatar = (await readProfile(did))?.value?.avatar as {
      mimeType: string
      size: number
    }
    expect(avatar.mimeType).toBe('image/jpeg')
    expect(avatar.size).toBeLessThanOrEqual(1_000_000)
  })

  it('fits an avatar between 1 MB and 2 MB down to 1,000,000 bytes', async () => {
    const { actor, did } = await createHosted('profile-large-avatar')
    const png = await sharp(noise(700, 700, 3), {
      raw: { width: 700, height: 700, channels: 3 }
    })
      .png()
      .toBuffer()
    expect(png.byteLength).toBeGreaterThan(1_000_000)
    expect(png.byteLength).toBeLessThanOrEqual(2_000_000)
    vi.mocked(readStoredImage).mockResolvedValue({
      buffer: png,
      mimeType: 'image/png'
    })
    vi.spyOn(database, 'ownsAccountExportMediaPath').mockResolvedValue(true)
    await database.updateActor({
      actorId: actor.id,
      iconUrl: `https://${TEST_DOMAIN}/api/v1/files/avatar-large.png`
    })

    await syncHostedBlueskyProfile(database, actor.id)

    const [, uploaded] = vi.mocked(uploadPdsBlob).mock.calls[0]
    expect(uploaded.bytes.byteLength).toBeLessThanOrEqual(1_000_000)
    const avatar = (await readProfile(did))?.value?.avatar as { size: number }
    expect(avatar.size).toBeLessThanOrEqual(1_000_000)
  })

  it('skips a repo whose domain PDS is disabled', async () => {
    const { actor, did } = await createHosted('profile-disabled')
    await database.updateActor({ actorId: actor.id, name: 'Alice' })
    process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
      [TEST_DOMAIN]: {
        enabled: false,
        hostname: `pds.${TEST_DOMAIN}`,
        allowEmails: [],
        allowActors: []
      }
    })

    await expect(
      syncHostedBlueskyProfile(database, actor.id)
    ).resolves.toBeUndefined()

    expect(
      await database.getPdsRecord({
        did,
        collection: HOSTED_PROFILE_COLLECTION,
        rkey: HOSTED_PROFILE_RKEY
      })
    ).toBeNull()
  })

  it('keeps the newest profile when two syncs overlap', async () => {
    const { actor, did } = await createHosted('profile-overlap')
    await database.updateActor({ actorId: actor.id, name: 'First' })

    const first = syncHostedBlueskyProfile(database, actor.id)
    await database.updateActor({ actorId: actor.id, name: 'Second' })
    const second = syncHostedBlueskyProfile(database, actor.id)
    await Promise.all([first, second])

    expect((await readProfile(did))?.value).toMatchObject({
      displayName: 'Second'
    })
  })

  it('writes nothing when the avatar changes after the images were prepared', async () => {
    const { actor, did } = await createHosted('profile-stale-image')
    const png = await sharp({
      create: { width: 4, height: 4, channels: 3, background: '#ffffff' }
    })
      .png()
      .toBuffer()
    vi.mocked(readStoredImage).mockResolvedValue({
      buffer: png,
      mimeType: 'image/png'
    })
    vi.spyOn(database, 'ownsAccountExportMediaPath').mockResolvedValue(true)
    await database.updateActor({
      actorId: actor.id,
      name: 'Alice',
      iconUrl: `https://${TEST_DOMAIN}/api/v1/files/avatar.png`
    })
    await syncHostedBlueskyProfile(database, actor.id)
    const before = await readProfile(did)
    expect(before?.value?.avatar).toMatchObject({ $type: 'blob' })

    // The avatar edit lands while the images are being prepared, before the
    // locked write.
    vi.mocked(uploadPdsBlob).mockImplementationOnce(async () => {
      // The name changes too, so a write would change the record: without the
      // guard this run would publish the new name with the stale avatar blob.
      await database.updateActor({
        actorId: actor.id,
        name: 'Alice renamed',
        iconUrl: `https://${TEST_DOMAIN}/api/v1/files/avatar-new.png`
      })
      return {
        cid: 'cid',
        mimeType: 'image/png',
        size: png.byteLength,
        storageKey: 'key',
        blob: {
          $type: 'blob',
          ref: await cidForRawBytes(Buffer.from(png)),
          mimeType: 'image/png',
          size: png.byteLength
        }
      }
    })

    await syncHostedBlueskyProfile(database, actor.id)

    const after = await readProfile(did)
    expect(after?.cid).toBe(before?.cid)
    expect(after?.value?.avatar).toEqual(before?.value?.avatar)
  })

  it('skips a repo that is not active', async () => {
    const { actor, did } = await createHosted('profile-inactive')
    await database.updatePdsRepoStatus({ did, status: 'deactivated' })
    await database.updateActor({ actorId: actor.id, discoverable: false })

    await syncHostedBlueskyProfile(database, actor.id)

    expect(
      await database.getPdsRecord({
        did,
        collection: HOSTED_VISIBILITY_COLLECTION,
        rkey: HOSTED_VISIBILITY_RKEY
      })
    ).toBeNull()

    expect(
      await database.getPdsRecord({
        did,
        collection: HOSTED_PROFILE_COLLECTION,
        rkey: HOSTED_PROFILE_RKEY
      })
    ).toBeNull()
  })

  it('skips an actor with no hosted repo', async () => {
    const actor = await createActor('profile-plain')

    await expect(
      syncHostedBlueskyProfile(database, actor.id)
    ).resolves.toBeUndefined()
  })
})

describe('backfillHostedBlueskyProfile', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  const originalPdsEnv = process.env.ACTIVITIES_BLUESKY_PDS
  const publish = vi.fn()

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
  })

  beforeEach(() => {
    process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
      [TEST_DOMAIN]: {
        enabled: true,
        hostname: `pds.${TEST_DOMAIN}`,
        allowEmails: [],
        allowActors: [
          'profile-write',
          'profile-images',
          'profile-inactive',
          'profile-plain',
          'profile-webp',
          'profile-large-avatar',
          'profile-disabled',
          'profile-overlap',
          'backfill-missing',
          'backfill-present',
          'backfill-disabled'
        ].map((username) => `${username}@${TEST_DOMAIN}`)
      }
    })
    publish.mockReset().mockResolvedValue(undefined)
    vi.mocked(getQueue).mockReturnValue({ publish } as never)
  })

  afterAll(async () => {
    if (originalPdsEnv === undefined) {
      delete process.env.ACTIVITIES_BLUESKY_PDS
    } else {
      process.env.ACTIVITIES_BLUESKY_PDS = originalPdsEnv
    }
    await database.destroy()
  })

  const createHosted = async (username: string) => {
    await database.createAccount({
      email: `${username}@${TEST_DOMAIN}`,
      username,
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: `ap-priv-${username}`,
      publicKey: `ap-pub-${username}`
    })
    const actor = (await database.getActorFromUsername({
      username,
      domain: TEST_DOMAIN
    })) as Actor
    const did = `did:plc:${username
      .replace(/[^a-z]/g, '')
      .padEnd(24, 'a')
      .slice(0, 24)}`
    await createPdsRepo(database, {
      did,
      actorId: actor.id,
      domain: TEST_DOMAIN,
      handle: `${username}.pds.${TEST_DOMAIN}`,
      signingKey: await Secp256k1Keypair.create({ exportable: true })
    })
    return { actor, did }
  }

  it('queues the sync when the repo has no profile record', async () => {
    const { actor } = await createHosted('backfill-missing')

    await backfillHostedBlueskyProfile(database, actor)

    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        name: SYNC_HOSTED_BLUESKY_PROFILE_JOB_NAME,
        data: { actorId: actor.id }
      })
    )
  })

  it('does nothing when the record already exists', async () => {
    const { actor } = await createHosted('backfill-present')
    await syncHostedBlueskyProfile(database, actor.id)
    publish.mockClear()

    await backfillHostedBlueskyProfile(database, actor)

    expect(publish).not.toHaveBeenCalled()
  })

  it('does not queue when the domain PDS is disabled', async () => {
    const { actor } = await createHosted('backfill-disabled')
    process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
      [TEST_DOMAIN]: {
        enabled: false,
        hostname: `pds.${TEST_DOMAIN}`,
        allowEmails: [],
        allowActors: []
      }
    })

    await backfillHostedBlueskyProfile(database, actor)

    expect(publish).not.toHaveBeenCalled()
  })
})
