import crypto from 'crypto'

import {
  createActorPublicIdReader,
  createFreshDatabaseRunner,
  createSigningAccount,
  seedActorTestDatabase
} from '@/lib/database/domains/actor/actorTestHelpers'
import {
  databaseBeforeAll,
  getTestDatabaseTable
} from '@/lib/database/testUtils'
import { FEDERATION_SIGNING_ACTOR_USERNAME } from '@/lib/services/federation/instanceActor'
import {
  EXTERNAL_ACTORS,
  TEST_DOMAIN,
  TEST_DOMAIN_2,
  TEST_PASSWORD_HASH,
  TEST_USERNAME3
} from '@/lib/stub/const'
import { FollowStatus } from '@/lib/types/domain/follow'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'
import { getISOTimeUTC } from '@/lib/utils/getISOTimeUTC'
import { urlToId } from '@/lib/utils/urlToId'

describe('ActorDatabase mastodon actors', () => {
  const table = getTestDatabaseTable()

  beforeAll(async () => {
    await databaseBeforeAll(table)
  })

  afterAll(async () => {
    await Promise.all(table.map((item) => item[1].destroy()))
  })

  describe.each(table)('%s', (backendName, database) => {
    const withFreshDatabase = createFreshDatabaseRunner(backendName)
    const withFreshDatabaseAndInstance = withFreshDatabase

    // publicIds are minted at insert and random per run, so expectations read
    // them back off the stored row instead of hard-coding a literal.
    const getActorPublicId = createActorPublicIdReader(database)

    beforeAll(async () => {
      await seedActorTestDatabase(database)
    })

    describe('mastodon actor', () => {
      it('returns mastodon actor from id', async () => {
        const actor = await database.getMastodonActorFromId({
          id: `https://${TEST_DOMAIN}/users/${TEST_USERNAME3}`
        })

        expect(actor).toMatchObject({
          id: await getActorPublicId(
            `https://${TEST_DOMAIN}/users/${TEST_USERNAME3}`
          ),
          username: TEST_USERNAME3,
          acct: TEST_USERNAME3,
          url: `https://${TEST_DOMAIN}/users/${TEST_USERNAME3}`,
          display_name: '',
          note: '',
          avatar: '',
          avatar_static: '',
          header: '',
          header_static: '',
          locked: false,
          fields: [],
          emojis: [],
          bot: false,
          group: false,
          discoverable: true,
          noindex: false,
          created_at: expect.toBeString(),
          last_status_at: null,
          statuses_count: 0,
          followers_count: 0,
          following_count: 0
        })
      })

      it('serializes uri, roles, indexable and hide_collections with defaults', async () => {
        const id = `https://${TEST_DOMAIN}/users/${TEST_USERNAME3}`
        const actor = await database.getMastodonActorFromId({ id })

        expect(actor).toMatchObject({
          uri: id,
          roles: [],
          indexable: false,
          hide_collections: null
        })
        expect(actor?.source.attribution_domains).toEqual([])
      })

      it('serializes persisted modern flags and attribution domains', async () => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const username = `modern-serialize-${suffix}`
        const actorId = `https://${TEST_DOMAIN}/users/${username}`
        await createSigningAccount(database, username)
        await database.updateActor({
          actorId,
          indexable: true,
          hideCollections: true,
          attributionDomains: ['blog.example.com']
        })

        const actor = await database.getMastodonActorFromId({ id: actorId })

        expect(actor).toMatchObject({
          indexable: true,
          hide_collections: true
        })
        expect(actor?.source.attribution_domains).toEqual(['blog.example.com'])
      })

      it('serializes custom emojis from actor settings tags', async () => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const username = `emoji-actor-${suffix}`
        const actorId = `https://${TEST_DOMAIN}/users/${username}`
        await createSigningAccount(database, username)
        await database.updateActor({
          actorId,
          tags: [
            {
              type: 'emoji',
              name: ':blobcat:',
              value: 'https://example.com/emojis/blobcat.png'
            }
          ]
        })

        const actor = await database.getMastodonActorFromId({ id: actorId })
        expect(actor?.emojis).toEqual([
          {
            shortcode: 'blobcat',
            url: 'https://example.com/emojis/blobcat.png',
            static_url: 'https://example.com/emojis/blobcat.png',
            visible_in_picker: true,
            category: null
          }
        ])
      })

      it('automatically resolves local custom emoji when display name is updated', async () => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const username = `autoresolve-${suffix}`
        const actorId = `https://${TEST_DOMAIN}/users/${username}`
        await createSigningAccount(database, username)

        await database.createCustomEmoji({
          shortcode: 'partyblob',
          url: 'https://example.com/partyblob.png',
          staticUrl: 'https://example.com/partyblob.png'
        })

        await database.updateActor({
          actorId,
          name: 'Alice :partyblob:'
        })

        const actor = await database.getActorFromId({ id: actorId })
        expect(actor?.tags).toEqual([
          {
            type: 'emoji',
            name: ':partyblob:',
            value: 'https://example.com/partyblob.png'
          }
        ])

        const mastodonActor = await database.getMastodonActorFromId({
          id: actorId
        })
        expect(mastodonActor?.emojis).toEqual([
          {
            shortcode: 'partyblob',
            url: 'https://example.com/partyblob.png',
            static_url: 'https://example.com/partyblob.png',
            visible_in_picker: true,
            category: null
          }
        ])
      })

      it('automatically resolves local custom emoji when profile fields are updated', async () => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const username = `autoresolve-fields-${suffix}`
        const actorId = `https://${TEST_DOMAIN}/users/${username}`
        await createSigningAccount(database, username)

        await database.createCustomEmoji({
          shortcode: 'fieldblob',
          url: 'https://example.com/fieldblob.png',
          staticUrl: 'https://example.com/fieldblob.png'
        })

        await database.updateActor({
          actorId,
          fields: [{ name: 'Pronouns', value: ':fieldblob:' }]
        })

        const actor = await database.getActorFromId({ id: actorId })
        expect(actor?.tags).toEqual([
          {
            type: 'emoji',
            name: ':fieldblob:',
            value: 'https://example.com/fieldblob.png'
          }
        ])
      })

      it('emits a local actor field value as linkified HTML and keeps source.fields raw', async () => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const username = `profile-links-${suffix}`
        const actorId = `https://${TEST_DOMAIN}/users/${username}`
        await createSigningAccount(database, username)

        await database.updateActor({
          actorId,
          fields: [
            { name: 'Web', value: 'https://example.com/me' },
            { name: 'Pronouns', value: 'they <3 & them' }
          ]
        })

        const account = await database.getMastodonActorFromId({ id: actorId })
        expect(account?.fields).toEqual([
          {
            name: 'Web',
            value:
              '<a href="https://example.com/me" target="_blank" rel="nofollow noopener me" translate="no"><span class="invisible">https://</span><span class="">example.com/me</span><span class="invisible"></span></a>',
            verified_at: null
          },
          {
            name: 'Pronouns',
            value: 'they &lt;3 &amp; them',
            verified_at: null
          }
        ])
        expect(account?.source.fields).toEqual([
          { name: 'Web', value: 'https://example.com/me', verified_at: null },
          { name: 'Pronouns', value: 'they <3 & them', verified_at: null }
        ])
      })

      it('sanitizes a remote actor field value instead of linkifying it', async () => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const actorId = `https://remote-${suffix}.example/users/linker`
        await database.createActor({
          actorId,
          username: 'linker',
          domain: `remote-${suffix}.example`,
          followersUrl: `${actorId}/followers`,
          inboxUrl: `${actorId}/inbox`,
          sharedInboxUrl: `${actorId}/inbox`,
          publicKey: 'linkerPublicKey',
          fields: [
            { name: 'Plain', value: 'https://plain.example' },
            {
              name: 'Link',
              value:
                '<a href="https://blog.example/">blog</a><script>x</script>'
            }
          ],
          createdAt: Date.now()
        })

        const account = await database.getMastodonActorFromId({ id: actorId })
        expect(account?.fields.map((field) => field.value)).toEqual([
          'https://plain.example',
          '<a href="https://blog.example/">blog</a>'
        ])
      })

      it('stores movedTo and alsoKnownAs and sets moved to a stored target', async () => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const create = (name: string, extra: object = {}) =>
          database.createActor({
            actorId: `https://remote-${suffix}.example/users/${name}`,
            username: name,
            domain: `remote-${suffix}.example`,
            followersUrl: `https://remote-${suffix}.example/users/${name}/followers`,
            inboxUrl: `https://remote-${suffix}.example/users/${name}/inbox`,
            sharedInboxUrl: `https://remote-${suffix}.example/inbox`,
            publicKey: `${name}PublicKey`,
            createdAt: Date.now(),
            ...extra
          })
        const oldId = `https://remote-${suffix}.example/users/old`
        const newId = `https://remote-${suffix}.example/users/new`
        const created = await create('old', {
          movedTo: newId,
          alsoKnownAs: [newId]
        })
        expect(created?.movedTo).toBe(newId)
        expect(created?.alsoKnownAs).toEqual([newId])

        // Target not stored yet: no `moved`.
        expect(
          (await database.getMastodonActorFromId({ id: oldId }))?.moved
        ).toBeFalsy()

        await create('new')
        const account = await database.getMastodonActorFromId({ id: oldId })
        expect(account?.moved?.uri).toBe(newId)
        expect(account?.moved).not.toHaveProperty('moved')
        expect(
          (await database.getMastodonActorFromId({ id: newId }))?.moved
        ).toBeFalsy()

        // A refresh without them clears the move.
        await database.updateActor({
          actorId: oldId,
          movedTo: null,
          alsoKnownAs: []
        })
        const cleared = await database.getActorFromId({ id: oldId })
        expect(cleared?.movedTo).toBeUndefined()
        expect(cleared?.alsoKnownAs).toBeUndefined()
        expect(
          (await database.getMastodonActorFromId({ id: oldId }))?.moved
        ).toBeFalsy()
      })

      it('batches moved accounts, reusing loaded rows and counting the target', async () => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const host = `remote-b-${suffix}.example`
        const create = (name: string, extra: object = {}) =>
          database.createActor({
            actorId: `https://${host}/users/${name}`,
            username: name,
            domain: host,
            followersUrl: `https://${host}/users/${name}/followers`,
            inboxUrl: `https://${host}/users/${name}/inbox`,
            sharedInboxUrl: `https://${host}/inbox`,
            publicKey: `${name}PublicKey`,
            createdAt: Date.now(),
            ...extra
          })
        const oldId = `https://${host}/users/old`
        const newId = `https://${host}/users/new`
        await create('old', { movedTo: newId })
        await create('new')
        const accounts = await database.getMastodonActorsFromIds({
          ids: [oldId, newId]
        })
        expect(accounts).toHaveLength(2)
        expect(accounts[0].moved?.uri).toBe(newId)
        expect(accounts[0].moved?.followers_count).toBe(
          accounts[1].followers_count
        )
        expect(accounts[0].moved?.statuses_count).toBe(
          accounts[1].statuses_count
        )
        expect(accounts[1].moved).toBeFalsy()
      })

      it('hides moved for a suspended origin or a suspended target', async () => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const host = `remote-s-${suffix}.example`
        const create = (name: string, extra: object = {}) =>
          database.createActor({
            actorId: `https://${host}/users/${name}`,
            username: name,
            domain: host,
            followersUrl: `https://${host}/users/${name}/followers`,
            inboxUrl: `https://${host}/users/${name}/inbox`,
            sharedInboxUrl: `https://${host}/inbox`,
            publicKey: `${name}PublicKey`,
            createdAt: Date.now(),
            ...extra
          })
        const id = (name: string) => `https://${host}/users/${name}`
        await create('target')
        await create('origin', { movedTo: id('target') })
        expect(
          (await database.getMastodonActorFromId({ id: id('origin') }))?.moved
            ?.uri
        ).toBe(id('target'))

        await database.setActorSuspended({
          actorId: id('origin'),
          suspended: true
        })
        expect(
          (await database.getMastodonActorFromId({ id: id('origin') }))?.moved
        ).toBeFalsy()
        await database.setActorSuspended({
          actorId: id('origin'),
          suspended: false
        })

        await database.setActorSuspended({
          actorId: id('target'),
          suspended: true
        })
        expect(
          (await database.getMastodonActorFromId({ id: id('origin') }))?.moved
        ).toBeFalsy()
      })

      it('skips a moved target that is a Bluesky actor in single and batch reads', async () => {
        await withFreshDatabase(async (database, db) => {
          const suffix = crypto.randomUUID().slice(0, 8)
          const host = `remote-bsky-move-${suffix}.example`
          const did = `did:plc:${suffix.padEnd(24, 'b')}`
          const bskyActorId = (await database.upsertBlueskyActor({
            did,
            handle: `moved-${suffix}.bsky.social`,
            name: 'Bluesky Target'
          })) as string

          const originId = `https://${host}/users/origin`
          await database.createActor({
            actorId: originId,
            username: 'origin',
            domain: host,
            followersUrl: `https://${host}/users/origin/followers`,
            inboxUrl: `https://${host}/users/origin/inbox`,
            sharedInboxUrl: `https://${host}/inbox`,
            publicKey: 'originPublicKey',
            createdAt: Date.now(),
            movedTo: bskyActorId
          })

          // Single-actor lookup must not embed the Bluesky row as `moved`.
          const single = await database.getMastodonActorFromId({ id: originId })
          expect(single?.moved).toBeFalsy()

          // Batch lookup that also loads the Bluesky row must still omit `moved`.
          const batch = await database.getMastodonActorsFromIds({
            ids: [originId, bskyActorId]
          })
          expect(batch).toHaveLength(2)
          expect(batch[0].moved).toBeFalsy()

          // A stored row with network='bluesky' and a non-bsky.app id is also
          // skipped: only the network marks it, not the id's shape.
          const customOriginId = `https://${host}/users/origin2`
          const bskyIdOnlyTarget = `https://other.example/users/bsky-${suffix}`
          await database.createActor({
            actorId: bskyIdOnlyTarget,
            username: `bsky-only-${suffix}`,
            domain: 'other.example',
            followersUrl: `${bskyIdOnlyTarget}/followers`,
            inboxUrl: `${bskyIdOnlyTarget}/inbox`,
            sharedInboxUrl: `${bskyIdOnlyTarget}/inbox`,
            publicKey: 'k',
            createdAt: Date.now()
          })
          await db
            .updateTable('actors')
            .set({ network: 'bluesky' })
            .where('id', '=', bskyIdOnlyTarget)
            .execute()
          await database.createActor({
            actorId: customOriginId,
            username: 'origin2',
            domain: host,
            followersUrl: `https://${host}/users/origin2/followers`,
            inboxUrl: `https://${host}/users/origin2/inbox`,
            sharedInboxUrl: `https://${host}/inbox`,
            publicKey: 'origin2PublicKey',
            createdAt: Date.now(),
            movedTo: bskyIdOnlyTarget
          })
          expect(
            (await database.getMastodonActorFromId({ id: customOriginId }))
              ?.moved
          ).toBeFalsy()

          // Any bsky.app movedTo is skipped by its host alone, even one that is
          // not a profile id and whose stored row is not marked as Bluesky.
          const urlOnlyTarget = `https://bsky.app/starter-pack/${suffix}`
          await database.createActor({
            actorId: urlOnlyTarget,
            username: `url-only-${suffix}`,
            domain: 'bsky.app',
            followersUrl: '',
            inboxUrl: '',
            sharedInboxUrl: '',
            publicKey: '',
            createdAt: Date.now()
          })
          const urlOriginId = `https://${host}/users/origin3`
          await database.createActor({
            actorId: urlOriginId,
            username: 'origin3',
            domain: host,
            followersUrl: `https://${host}/users/origin3/followers`,
            inboxUrl: `https://${host}/users/origin3/inbox`,
            sharedInboxUrl: `https://${host}/inbox`,
            publicKey: 'origin3PublicKey',
            createdAt: Date.now(),
            movedTo: urlOnlyTarget
          })
          expect(
            (await database.getMastodonActorFromId({ id: urlOriginId }))?.moved
          ).toBeFalsy()
        })
      })

      it('serializes suspended actors with suspended: true and silenced actors with limited: true', async () => {
        await withFreshDatabase(async (database) => {
          const suffix = crypto.randomUUID().slice(0, 8)
          const suspendedUsername = `suspended-${suffix}`
          const silencedUsername = `silenced-${suffix}`
          await createSigningAccount(database, suspendedUsername)
          await createSigningAccount(database, silencedUsername)
          const suspendedId = `https://${TEST_DOMAIN}/users/${suspendedUsername}`
          const silencedId = `https://${TEST_DOMAIN}/users/${silencedUsername}`
          await database.setActorSuspended({
            actorId: suspendedId,
            suspended: true
          })
          await database.setActorSilenced({
            actorId: silencedId,
            silenced: true
          })

          const suspended = await database.getMastodonActorFromId({
            id: suspendedId
          })
          const silenced = await database.getMastodonActorFromId({
            id: silencedId
          })

          expect(suspended?.suspended).toBe(true)
          expect(suspended?.limited).toBeUndefined()
          expect(silenced?.limited).toBe(true)
          expect(silenced?.suspended).toBeUndefined()
        })
      })

      it('excludes suspended and silenced actors from getLocalMastodonActors', async () => {
        await withFreshDatabase(async (database) => {
          const suffix = crypto.randomUUID().slice(0, 8)
          const activeUsername = `active-${suffix}`
          const suspendedUsername = `dir-suspended-${suffix}`
          const silencedUsername = `dir-silenced-${suffix}`
          await createSigningAccount(database, activeUsername)
          await createSigningAccount(database, suspendedUsername)
          await createSigningAccount(database, silencedUsername)
          await database.setActorSuspended({
            actorId: `https://${TEST_DOMAIN}/users/${suspendedUsername}`,
            suspended: true
          })
          await database.setActorSilenced({
            actorId: `https://${TEST_DOMAIN}/users/${silencedUsername}`,
            silenced: true
          })

          const actors = await database.getLocalMastodonActors({
            localDomain: TEST_DOMAIN,
            limit: 40,
            offset: 0
          })
          const usernames = actors.map((actor) => actor.username)
          expect(usernames).toContain(activeUsername)
          expect(usernames).not.toContain(suspendedUsername)
          expect(usernames).not.toContain(silencedUsername)
        })
      })

      it('returns mastodon actors from ids in request order', async () => {
        await withFreshDatabase(async (database) => {
          const suffix = crypto.randomUUID().slice(0, 8)
          const username = `bulk-${suffix}`
          const localActorId = `https://${TEST_DOMAIN}/users/${username}`
          const remoteActorId = `https://remote-${suffix}.example/users/alice`
          const statusId = `${localActorId}/statuses/1`

          await database.createAccount({
            email: `${username}@${TEST_DOMAIN}`,
            username,
            passwordHash: TEST_PASSWORD_HASH,
            domain: TEST_DOMAIN,
            privateKey: `privateKey-${suffix}`,
            publicKey: `publicKey-${suffix}`
          })
          await database.createActor({
            actorId: remoteActorId,
            username: 'alice',
            domain: `remote-${suffix}.example`,
            followersUrl: `${remoteActorId}/followers`,
            inboxUrl: `${remoteActorId}/inbox`,
            sharedInboxUrl: `${remoteActorId}/inbox`,
            publicKey: `remotePublicKey-${suffix}`,
            createdAt: Date.now()
          })
          await database.createNote({
            id: statusId,
            url: statusId,
            actorId: localActorId,
            to: [ACTIVITY_STREAM_PUBLIC],
            cc: [],
            text: 'Bulk account lookup test'
          })
          await database.createFollow({
            actorId: remoteActorId,
            targetActorId: localActorId,
            inbox: `${remoteActorId}/inbox`,
            sharedInbox: `${remoteActorId}/inbox`,
            status: FollowStatus.enum.Accepted
          })
          await database.createFollow({
            actorId: localActorId,
            targetActorId: remoteActorId,
            inbox: `${localActorId}/inbox`,
            sharedInbox: `https://${TEST_DOMAIN}/inbox`,
            status: FollowStatus.enum.Accepted
          })

          const actors = await database.getMastodonActorsFromIds({
            ids: [
              remoteActorId,
              'https://missing.example/users/not-found',
              localActorId,
              remoteActorId
            ]
          })

          expect(actors.map((actor) => actor.url)).toEqual([
            remoteActorId,
            localActorId,
            remoteActorId
          ])
          expect(actors[1]).toMatchObject({
            url: localActorId,
            last_status_at: expect.toBeString(),
            statuses_count: 1,
            followers_count: 1,
            following_count: 1
          })
        })
      })

      it('returns the latest actor status timestamp from a grouped lookup', async () => {
        await withFreshDatabase(async (database) => {
          const suffix = crypto.randomUUID().slice(0, 8)
          const username = `latest-status-${suffix}`
          const actorId = `https://${TEST_DOMAIN}/users/${username}`
          const olderCreatedAt = Date.parse('2026-05-16T00:00:00.000Z')
          const newerCreatedAt = Date.parse('2026-05-17T00:00:00.000Z')

          await createSigningAccount(database, username)
          await database.createNote({
            id: `${actorId}/statuses/older`,
            url: `${actorId}/statuses/older`,
            actorId,
            to: [ACTIVITY_STREAM_PUBLIC],
            cc: [],
            text: 'Older status',
            createdAt: olderCreatedAt
          })
          await database.createNote({
            id: `${actorId}/statuses/newer`,
            url: `${actorId}/statuses/newer`,
            actorId,
            to: [ACTIVITY_STREAM_PUBLIC],
            cc: [],
            text: 'Newer status',
            createdAt: newerCreatedAt
          })

          const [mastodonActor] = await database.getMastodonActorsFromIds({
            ids: [actorId]
          })

          expect(mastodonActor.last_status_at).toBe(
            getISOTimeUTC(newerCreatedAt, true)
          )
        })
      })

      it('falls back to the legacy id for an actor that predates the backfill', async () => {
        await withFreshDatabaseAndInstance(async (freshDatabase, db) => {
          const actorId = `https://${TEST_DOMAIN}/users/legacy-account-id`
          await freshDatabase.createActor({
            actorId,
            username: 'legacy-account-id',
            domain: TEST_DOMAIN,
            followersUrl: `${actorId}/followers`,
            inboxUrl: `${actorId}/inbox`,
            sharedInboxUrl: `https://${TEST_DOMAIN}/inbox`,
            publicKey: 'public-key',
            createdAt: Date.now()
          })
          await db
            .updateTable('actors')
            .set({
              publicId: null
            })
            .where('id', '=', actorId)
            .execute()

          const actor = await freshDatabase.getMastodonActorFromId({
            id: actorId
          })

          expect(actor?.id).toBe(urlToId(actorId))
          expect(actor?.url).toBe(actorId)
        })
      })

      it('returns local headless signer as undiscoverable bot account', async () => {
        await withFreshDatabase(async (database) => {
          const signingActor = await database.getFederationSigningActor()
          expect(signingActor).toBeTruthy()

          const actor = await database.getMastodonActorFromId({
            id: signingActor!.id
          })

          expect(actor).toMatchObject({
            username: FEDERATION_SIGNING_ACTOR_USERNAME,
            bot: true,
            group: false,
            discoverable: false,
            noindex: true,
            statuses_count: 0,
            followers_count: 0,
            following_count: 0
          })
        })
      })

      it('maps remote ActivityPub actor types to Mastodon fields', async () => {
        await withFreshDatabase(async (database) => {
          const suffix = crypto.randomUUID().slice(0, 8)
          const serviceActorId = `https://remote-${suffix}.example/users/service`
          const groupActorId = `https://remote-${suffix}.example/users/group`

          await database.createActor({
            actorId: serviceActorId,
            type: 'Service',
            username: 'service',
            domain: `remote-${suffix}.example`,
            followersUrl: `${serviceActorId}/followers`,
            inboxUrl: `${serviceActorId}/inbox`,
            sharedInboxUrl: `${serviceActorId}/inbox`,
            publicKey: 'servicePublicKey',
            createdAt: Date.now()
          })
          await database.createActor({
            actorId: groupActorId,
            type: 'Group',
            username: 'group',
            domain: `remote-${suffix}.example`,
            followersUrl: `${groupActorId}/followers`,
            inboxUrl: `${groupActorId}/inbox`,
            sharedInboxUrl: `${groupActorId}/inbox`,
            publicKey: 'groupPublicKey',
            createdAt: Date.now()
          })

          const serviceActor = await database.getMastodonActorFromId({
            id: serviceActorId
          })
          const groupActor = await database.getMastodonActorFromId({
            id: groupActorId
          })

          expect(serviceActor).toMatchObject({
            acct: `service@remote-${suffix}.example`,
            bot: true,
            group: false,
            discoverable: true,
            noindex: false
          })
          expect(groupActor).toMatchObject({
            acct: `group@remote-${suffix}.example`,
            bot: false,
            group: true,
            discoverable: true,
            noindex: false
          })
        })
      })

      it('qualifies the acct of a hosted actor on a non-configured domain', async () => {
        await withFreshDatabase(async (database) => {
          const suffix = crypto.randomUUID().slice(0, 8)
          const username = `multi-${suffix}`
          await database.createAccount({
            email: `${username}@${TEST_DOMAIN}`,
            username,
            passwordHash: TEST_PASSWORD_HASH,
            domain: TEST_DOMAIN,
            privateKey: `privateKey-${suffix}`,
            publicKey: `publicKey-${suffix}`
          })
          const account = await database.getAccountFromEmail({
            email: `${username}@${TEST_DOMAIN}`
          })
          const aliasActorId = await database.createActorForAccount({
            accountId: account!.id,
            username,
            domain: TEST_DOMAIN_2,
            privateKey: `aliasPriv-${suffix}`,
            publicKey: `aliasPub-${suffix}`
          })

          const homeActor = await database.getMastodonActorFromId({
            id: `https://${TEST_DOMAIN}/users/${username}`
          })
          const aliasActor = await database.getMastodonActorFromId({
            id: aliasActorId
          })

          // The actor on the configured host keeps a bare acct...
          expect(homeActor?.acct).toBe(username)
          // ...but the same account's actor on a different domain must be
          // qualified, so a Mastodon client treats them as distinct accounts
          // instead of collapsing them into one (blank) switcher row.
          expect(aliasActor?.acct).toBe(`${username}@${TEST_DOMAIN_2}`)
        })
      })

      it('treats a configured-host actor as local case-insensitively', async () => {
        await withFreshDatabase(async (database) => {
          const suffix = crypto.randomUUID().slice(0, 8)
          const username = `case-${suffix}`
          await database.createAccount({
            email: `${username}@${TEST_DOMAIN}`,
            username,
            passwordHash: TEST_PASSWORD_HASH,
            domain: TEST_DOMAIN,
            privateKey: `privateKey-${suffix}`,
            publicKey: `publicKey-${suffix}`
          })
          const account = await database.getAccountFromEmail({
            email: `${username}@${TEST_DOMAIN}`
          })
          // Same domain as the configured host but in a different letter case.
          // A different username: the handle ledger folds domains, so the
          // account cannot hold two actors with one username on case-variant
          // spellings of a domain any more — the point here is that the
          // upper-case domain still reads as local.
          const upperUsername = `${username}-upper`
          const upperActorId = await database.createActorForAccount({
            accountId: account!.id,
            username: upperUsername,
            domain: TEST_DOMAIN.toUpperCase(),
            privateKey: `upperPriv-${suffix}`,
            publicKey: `upperPub-${suffix}`
          })

          const actor = await database.getMastodonActorFromId({
            id: upperActorId
          })
          // Domains are case-insensitive, so this is still a local actor → bare.
          expect(actor?.acct).toBe(upperUsername)
        })
      })

      it('lowercases the domain in a qualified acct', async () => {
        await withFreshDatabase(async (database) => {
          const suffix = crypto.randomUUID().slice(0, 8)
          const username = `mixed-${suffix}`
          const mixedDomain = `Alias-${suffix}.Example`
          await database.createAccount({
            email: `${username}@${TEST_DOMAIN}`,
            username,
            passwordHash: TEST_PASSWORD_HASH,
            domain: TEST_DOMAIN,
            privateKey: `privateKey-${suffix}`,
            publicKey: `publicKey-${suffix}`
          })
          const account = await database.getAccountFromEmail({
            email: `${username}@${TEST_DOMAIN}`
          })
          const actorId = await database.createActorForAccount({
            accountId: account!.id,
            username,
            domain: mixedDomain,
            privateKey: `mixedPriv-${suffix}`,
            publicKey: `mixedPub-${suffix}`
          })

          const actor = await database.getMastodonActorFromId({ id: actorId })
          // Non-configured domain → qualified, with the domain canonicalized.
          expect(actor?.acct).toBe(`${username}@${mixedDomain.toLowerCase()}`)
        })
      })
    })

    describe('external actors', () => {
      it('creates actor without account in the database and returns deprecated actor model', async () => {
        const actor = await database.getActorFromId({
          id: EXTERNAL_ACTORS[0].id
        })
        expect(actor).toMatchObject({
          username: EXTERNAL_ACTORS[0].username,
          domain: EXTERNAL_ACTORS[0].domain,
          followersUrl: EXTERNAL_ACTORS[0].followers_url,
          inboxUrl: EXTERNAL_ACTORS[0].inbox_url,
          sharedInboxUrl: EXTERNAL_ACTORS[0].inbox_url,
          publicKey: 'publicKey'
        })
      })

      it('creates actor without account in the database and returns mastodon actor model', async () => {
        const currentTime = Date.now()
        await database.createActor({
          actorId: EXTERNAL_ACTORS[1].id,
          username: EXTERNAL_ACTORS[1].username,
          name: EXTERNAL_ACTORS[1].name,
          domain: EXTERNAL_ACTORS[1].domain,
          followersUrl: EXTERNAL_ACTORS[1].followers_url,
          inboxUrl: EXTERNAL_ACTORS[1].inbox_url,
          sharedInboxUrl: EXTERNAL_ACTORS[1].inbox_url,
          publicKey: 'publicKey',
          createdAt: currentTime
        })
        const actor = await database.getMastodonActorFromId({
          id: EXTERNAL_ACTORS[1].id
        })
        expect(actor).toEqual({
          id: await getActorPublicId(EXTERNAL_ACTORS[1].id),
          username: EXTERNAL_ACTORS[1].username,
          acct: `${EXTERNAL_ACTORS[1].username}@${EXTERNAL_ACTORS[1].domain}`,
          url: EXTERNAL_ACTORS[1].id,
          uri: EXTERNAL_ACTORS[1].id,
          display_name: EXTERNAL_ACTORS[1].name,
          note: '',
          avatar: '',
          avatar_static: '',
          avatar_description: '',
          header: '',
          header_static: '',
          header_description: '',

          locked: true,
          fields: [],
          emojis: [],

          bot: false,
          group: false,
          discoverable: true,
          noindex: false,
          roles: [],
          indexable: false,
          hide_collections: null,

          source: {
            fields: [],
            follow_requests_count: 0,
            language: 'en',
            note: '',
            privacy: 'public',
            sensitive: false,
            quote_policy: 'public',
            attribution_domains: []
          },

          created_at: getISOTimeUTC(currentTime),
          last_status_at: null,

          statuses_count: 0,
          followers_count: 0,
          following_count: 0
        })
      })
    })

    describe('notification policy', () => {
      it('returns the all-accept default when unset', async () => {
        const policy = await database.getNotificationPolicy({
          actorId: `https://${TEST_DOMAIN}/users/policy-unset`
        })
        expect(policy).toEqual({
          for_not_following: 'accept',
          for_not_followers: 'accept',
          for_new_accounts: 'accept',
          for_private_mentions: 'accept',
          for_limited_accounts: 'accept'
        })
      })

      it('merges partial updates over the existing policy', async () => {
        const username = `policy-${crypto.randomUUID().slice(0, 8)}`
        const policyActorId = `https://${TEST_DOMAIN}/users/${username}`
        await createSigningAccount(database, username)

        await database.updateNotificationPolicy({
          actorId: policyActorId,
          for_not_following: 'filter'
        })
        await database.updateNotificationPolicy({
          actorId: policyActorId,
          for_new_accounts: 'drop'
        })

        const policy = await database.getNotificationPolicy({
          actorId: policyActorId
        })
        expect(policy).toEqual({
          for_not_following: 'filter',
          for_not_followers: 'accept',
          for_new_accounts: 'drop',
          for_private_mentions: 'accept',
          for_limited_accounts: 'accept'
        })
      })
    })
  })
})
