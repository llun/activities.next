import crypto from 'crypto'

import {
  createFreshDatabaseRunner,
  createSigningAccount,
  seedActorTestDatabase
} from '@/lib/database/domains/actor/actorTestHelpers'
import {
  databaseBeforeAll,
  getTestDatabaseTable
} from '@/lib/database/testUtils'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { CounterKey } from '@/lib/database/utils/counter'
import { decodePdsEvent } from '@/lib/services/pds/events'
import { listTimelineKey } from '@/lib/services/timelines/types'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import { type StatusPoll } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

describe('ActorDatabase deletion', () => {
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

    beforeAll(async () => {
      await seedActorTestDatabase(database)
    })

    describe('deleteActor', () => {
      it('deletes actor by id', async () => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const username = `delete-${suffix}`
        const actorId = `https://${TEST_DOMAIN}/users/${username}`

        await database.createAccount({
          email: `${username}@${TEST_DOMAIN}`,
          username,
          passwordHash: TEST_PASSWORD_HASH,
          domain: TEST_DOMAIN,
          privateKey: `privateKey-${suffix}`,
          publicKey: `publicKey-${suffix}`
        })

        await database.deleteActor({ actorId })
        const deleted = await database.getActorFromId({ id: actorId })
        expect(deleted).toBeNull()
      })
    })

    describe('scheduleOwnedActorDeletion', () => {
      const createProfiles = async (on = database) => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const accountId = await on.createAccount({
          email: `owned-${suffix}@${TEST_DOMAIN}`,
          username: `owned-a-${suffix}`,
          passwordHash: TEST_PASSWORD_HASH,
          domain: TEST_DOMAIN,
          privateKey: 'privateKey',
          publicKey: 'publicKey'
        })
        const second = await on.createActorForAccount({
          accountId,
          username: `owned-b-${suffix}`,
          domain: TEST_DOMAIN,
          privateKey: 'privateKey',
          publicKey: 'publicKey'
        })
        return {
          accountId,
          first: `https://${TEST_DOMAIN}/users/owned-a-${suffix}`,
          second
        }
      }

      it('keeps one profile when all are deleted at the same time', async () => {
        const { accountId, first, second } = await createProfiles()
        const results = await Promise.all(
          [first, second].map((actorId) =>
            database.scheduleOwnedActorDeletion({
              accountId,
              actorId,
              scheduledAt: null
            })
          )
        )
        expect(results.toSorted()).toEqual(['last', 'scheduled'])
      })

      it('does not count a hosted Bluesky identity as a profile that stays', async () => {
        await withFreshDatabaseAndInstance(async (freshDatabase, db) => {
          const { accountId, first, second } =
            await createProfiles(freshDatabase)
          // Its row belongs to the account and has no key.
          await db
            .updateTable('actors')
            .set({ privateKey: null })
            .where('id', '=', second)
            .execute()
          const schedule = (actorId: string) =>
            freshDatabase.scheduleOwnedActorDeletion({
              accountId,
              actorId,
              scheduledAt: null
            })
          await expect(schedule(first)).resolves.toBe('last')
          await expect(schedule(second)).resolves.toBe('not-found')
          await expect(
            freshDatabase.setDefaultActor({ accountId, actorId: second })
          ).resolves.toBe(false)
        })
      })

      it('never deletes the profile that becomes the default meanwhile', async () => {
        const { accountId, second } = await createProfiles()
        const [isDefault, result] = await Promise.all([
          database.setDefaultActor({ accountId, actorId: second }),
          database.scheduleOwnedActorDeletion({
            accountId,
            actorId: second,
            scheduledAt: null
          })
        ])
        expect([
          [true, 'default'],
          [false, 'scheduled']
        ]).toContainEqual([isDefault, result])
      })

      it('changes nothing about a profile of another account', async () => {
        const { accountId } = await createProfiles()
        const other = await createProfiles()
        await expect(
          database.scheduleOwnedActorDeletion({
            accountId,
            actorId: other.second,
            scheduledAt: null
          })
        ).resolves.toBe('not-found')
        await expect(
          database.setDefaultActor({ accountId, actorId: other.second })
        ).resolves.toBe(false)
        await expect(
          database.getActorDeletionStatus({ id: other.second })
        ).resolves.toMatchObject({ status: null })
      })
    })

    describe('scheduleActorDeletion', () => {
      it('schedules immediate deletion', async () => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const username = `schedule-del-${suffix}`
        const actorId = `https://${TEST_DOMAIN}/users/${username}`

        await database.createAccount({
          email: `${username}@${TEST_DOMAIN}`,
          username,
          passwordHash: TEST_PASSWORD_HASH,
          domain: TEST_DOMAIN,
          privateKey: `privateKey-${suffix}`,
          publicKey: `publicKey-${suffix}`
        })

        await database.scheduleActorDeletion({ actorId, scheduledAt: null })
        const status = await database.getActorDeletionStatus({ id: actorId })
        expect(status?.status).toEqual('scheduled')
        expect(status?.scheduledAt).toBeNull()
      })
    })

    describe('cancelActorDeletion', () => {
      it('cancels scheduled deletion', async () => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const username = `cancel-del-${suffix}`
        const actorId = `https://${TEST_DOMAIN}/users/${username}`

        await database.createAccount({
          email: `${username}@${TEST_DOMAIN}`,
          username,
          passwordHash: TEST_PASSWORD_HASH,
          domain: TEST_DOMAIN,
          privateKey: `privateKey-${suffix}`,
          publicKey: `publicKey-${suffix}`
        })

        await database.scheduleActorDeletion({ actorId, scheduledAt: null })
        await database.cancelActorDeletion({ actorId })
        const status = await database.getActorDeletionStatus({ id: actorId })
        expect(status?.status).toBeNull()
        expect(status?.scheduledAt).toBeNull()
      })
    })

    describe('startActorDeletion', () => {
      it('starts deletion process', async () => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const username = `start-del-${suffix}`
        const actorId = `https://${TEST_DOMAIN}/users/${username}`

        await database.createAccount({
          email: `${username}@${TEST_DOMAIN}`,
          username,
          passwordHash: TEST_PASSWORD_HASH,
          domain: TEST_DOMAIN,
          privateKey: `privateKey-${suffix}`,
          publicKey: `publicKey-${suffix}`
        })

        await database.scheduleActorDeletion({ actorId, scheduledAt: null })
        await database.startActorDeletion({ actorId })
        const status = await database.getActorDeletionStatus({ id: actorId })
        expect(status?.status).toEqual('deleting')
      })
    })

    describe('hosted repo account events', () => {
      const createHostedActor = async (prefix: string) => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const username = `${prefix}-${suffix}`
        const actorId = `https://${TEST_DOMAIN}/users/${username}`
        await database.createAccount({
          email: `${username}@${TEST_DOMAIN}`,
          username,
          passwordHash: TEST_PASSWORD_HASH,
          domain: TEST_DOMAIN,
          privateKey: `privateKey-${suffix}`,
          publicKey: `publicKey-${suffix}`
        })
        const did = `did:web:${username}.pds.${TEST_DOMAIN}`
        await database.createPdsRepo({
          did,
          actorId,
          domain: TEST_DOMAIN,
          signingKey: `v1:key-${suffix}`,
          signingKeyDid: `did:key:zQ3sh${suffix}`
        })
        return { actorId, did }
      }

      it('announces a scheduled deletion as #account active false deactivated', async () => {
        const { actorId, did } = await createHostedActor('schedule-hosted')

        await database.scheduleActorDeletion({ actorId, scheduledAt: null })

        const events = (await database.listPdsEvents({ did })).map(
          decodePdsEvent
        )
        expect(events).toHaveLength(1)
        expect(events[0]).toMatchObject({
          type: 'account',
          did,
          active: false,
          status: 'deactivated'
        })
      })

      it('keeps a taken-down repo announced as taken down when its deletion is scheduled', async () => {
        const { actorId, did } = await createHostedActor('schedule-takendown')
        await database.updatePdsRepoStatus({ did, status: 'takendown' })

        await database.scheduleActorDeletion({ actorId, scheduledAt: null })

        const events = (await database.listPdsEvents({ did })).map(
          decodePdsEvent
        )
        expect(events.at(-1)).toMatchObject({
          type: 'account',
          did,
          active: false,
          status: 'takendown'
        })
      })

      it('announces a cancelled deletion as #account active true', async () => {
        const { actorId, did } = await createHostedActor('cancel-hosted')

        await database.scheduleActorDeletion({ actorId, scheduledAt: null })
        await database.cancelActorDeletion({ actorId })

        const events = (await database.listPdsEvents({ did })).map(
          decodePdsEvent
        )
        expect(events.map((event) => event.type)).toEqual([
          'account',
          'account'
        ])
        expect(events[1]).toMatchObject({
          type: 'account',
          did,
          active: true
        })
      })

      it('does not announce active when the repo is still turned off', async () => {
        const { actorId, did } = await createHostedActor('cancel-off-hosted')

        await database.scheduleActorDeletion({ actorId, scheduledAt: null })
        await database.updatePdsRepoStatus({ did, status: 'deactivated' })
        await database.cancelActorDeletion({ actorId })

        const events = (await database.listPdsEvents({ did })).map(
          decodePdsEvent
        )
        expect(
          events.filter((event) => event.type === 'account' && event.active)
        ).toEqual([])
      })

      it('appends no event for an actor with no hosted repo', async () => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const username = `no-repo-${suffix}`
        const actorId = `https://${TEST_DOMAIN}/users/${username}`
        await database.createAccount({
          email: `${username}@${TEST_DOMAIN}`,
          username,
          passwordHash: TEST_PASSWORD_HASH,
          domain: TEST_DOMAIN,
          privateKey: `privateKey-${suffix}`,
          publicKey: `publicKey-${suffix}`
        })

        const before = (await database.getPdsEventSeqBounds()).newest
        await database.scheduleActorDeletion({ actorId, scheduledAt: null })
        expect((await database.getPdsEventSeqBounds()).newest).toBe(before)
      })
    })

    describe('getNodeInfoStats', () => {
      it('increments totalUsers and localPosts counters on create', async () => {
        const statsBefore = await database.getNodeInfoStats()

        const suffix = crypto.randomUUID().slice(0, 8)
        const username = `nodeinfo-${suffix}`
        const actorId = `https://${TEST_DOMAIN}/users/${username}`

        await database.createAccount({
          email: `${username}@${TEST_DOMAIN}`,
          username,
          passwordHash: TEST_PASSWORD_HASH,
          domain: TEST_DOMAIN,
          privateKey: `privateKey-${suffix}`,
          publicKey: `publicKey-${suffix}`
        })

        const statusId = `${actorId}/statuses/nodeinfo-${suffix}`
        await database.createNote({
          id: statusId,
          url: statusId,
          actorId,
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: [],
          text: 'NodeInfo test status'
        })

        const statsAfter = await database.getNodeInfoStats()
        expect(statsAfter.totalUsers).toBe(statsBefore.totalUsers + 1)
        expect(statsAfter.localPosts).toBe(statsBefore.localPosts + 1)
      })

      it('does not count external actors in local stats', async () => {
        const statsBefore = await database.getNodeInfoStats()

        const suffix = crypto.randomUUID().slice(0, 8)
        const externalActorId = `https://external-${suffix}.example/users/ext`

        await database.createActor({
          actorId: externalActorId,
          username: `ext-${suffix}`,
          domain: `external-${suffix}.example`,
          followersUrl: `${externalActorId}/followers`,
          inboxUrl: `${externalActorId}/inbox`,
          sharedInboxUrl: `${externalActorId}/inbox`,
          publicKey: 'externalPublicKey',
          createdAt: Date.now()
        })

        const statsAfter = await database.getNodeInfoStats()
        expect(statsAfter.totalUsers).toBe(statsBefore.totalUsers)
        expect(statsAfter.localPosts).toBe(statsBefore.localPosts)
      })
    })

    describe('deleteActorData', () => {
      it('removes reactions other actors left on the deleted actor statuses', async () => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const username = `delete-reacted-${suffix}`
        const actorId = `https://${TEST_DOMAIN}/users/${username}`
        const statusId = `${actorId}/statuses/reacted-${suffix}`
        const reactorId = `https://remote.test/users/reactor-${suffix}`

        await database.createAccount({
          email: `${username}@${TEST_DOMAIN}`,
          username,
          passwordHash: TEST_PASSWORD_HASH,
          domain: TEST_DOMAIN,
          privateKey: `privateKey-${suffix}`,
          publicKey: `publicKey-${suffix}`
        })
        await database.createNote({
          id: statusId,
          url: statusId,
          actorId,
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: [],
          text: 'Status others reacted to'
        })
        await database.createStatusReaction({
          statusId,
          actorId: reactorId,
          name: `react-${suffix}`
        })
        expect(
          await database.getStatusReactionRollups({ statusIds: [statusId] })
        ).toHaveLength(1)

        await database.deleteActorData({ actorId })

        // The per-status cleanup branch: the reaction belongs to a remote actor,
        // so only the statusId sweep can remove it.
        expect(
          await database.getStatusReactionRollups({ statusIds: [statusId] })
        ).toEqual([])
      })

      it('unlinks the deleted actor’s Bluesky account and keeps other links', async () => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const username = `delete-bsky-${suffix}`
        const actorId = `https://${TEST_DOMAIN}/users/${username}`
        const peerActorId = `https://${TEST_DOMAIN}/users/delete-bsky-peer-${suffix}`
        await database.createAccount({
          email: `${username}@${TEST_DOMAIN}`,
          username,
          passwordHash: TEST_PASSWORD_HASH,
          domain: TEST_DOMAIN,
          privateKey: `privateKey-${suffix}`,
          publicKey: `publicKey-${suffix}`
        })
        for (const [id, did] of [
          [actorId, `did:plc:gone${suffix}`],
          [peerActorId, `did:plc:kept${suffix}`]
        ]) {
          await database.saveBlueskyAccount({
            actorId: id,
            did,
            handle: `${suffix}.example.com`,
            pdsUrl: 'https://pds.example.net/',
            authType: 'oauth',
            domainHandle: true
          })
          await database.setBlueskySession({ did, session: 'stored' })
        }

        await database.deleteActorData({ actorId })

        expect(await database.getBlueskyAccount({ actorId })).toBeNull()
        expect(
          await database.getBlueskySession({ did: `did:plc:gone${suffix}` })
        ).toBeNull()
        expect(
          await database.getBlueskyAccount({ actorId: peerActorId })
        ).toMatchObject({ did: `did:plc:kept${suffix}` })
        expect(
          await database.getBlueskySession({ did: `did:plc:kept${suffix}` })
        ).toBe('stored')
      })

      it('removes Bluesky follows the deleted actor made or received', async () => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const username = `delete-bsky-follow-${suffix}`
        const actorId = `https://${TEST_DOMAIN}/users/${username}`
        const peerActorId = `https://${TEST_DOMAIN}/users/peer-${suffix}`
        const blueskyId = `https://bsky.app/profile/did:plc:t${suffix}`
        await database.createAccount({
          email: `${username}@${TEST_DOMAIN}`,
          username,
          passwordHash: TEST_PASSWORD_HASH,
          domain: TEST_DOMAIN,
          privateKey: `privateKey-${suffix}`,
          publicKey: `publicKey-${suffix}`
        })
        const follows = [
          [actorId, blueskyId],
          [peerActorId, actorId],
          [peerActorId, blueskyId]
        ]
        for (const [followerId, targetActorId] of follows) {
          await database.createBlueskyFollow({
            actorId: followerId,
            targetActorId,
            uri: `at://did:plc:f${suffix}/app.bsky.graph.follow/${crypto.randomUUID().slice(0, 8)}`
          })
        }

        await database.deleteActorData({ actorId })

        expect(
          await database.getBlueskyFollow({ actorId, targetActorId: blueskyId })
        ).toBeNull()
        expect(
          await database.getBlueskyFollow({
            actorId: peerActorId,
            targetActorId: actorId
          })
        ).toBeNull()
        expect(
          await database.getBlueskyFollow({
            actorId: peerActorId,
            targetActorId: blueskyId
          })
        ).not.toBeNull()
      })

      it('removes Bluesky interactions made by the deleted actor', async () => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const username = `delete-bsky-interact-${suffix}`
        const actorId = `https://${TEST_DOMAIN}/users/${username}`
        const peerActorId = `https://${TEST_DOMAIN}/users/peer-interact-${suffix}`
        const statusId = `https://bsky.app/profile/did:plc:p${suffix}/post/3k1`
        await database.createAccount({
          email: `${username}@${TEST_DOMAIN}`,
          username,
          passwordHash: TEST_PASSWORD_HASH,
          domain: TEST_DOMAIN,
          privateKey: `privateKey-${suffix}`,
          publicKey: `publicKey-${suffix}`
        })
        await database.createBlueskyInteraction({
          actorId,
          statusId,
          kind: 'like',
          uri: `at://did:plc:i${suffix}/app.bsky.feed.like/1`
        })
        await database.createBlueskyInteraction({
          actorId,
          statusId,
          kind: 'repost',
          uri: `at://did:plc:i${suffix}/app.bsky.feed.repost/1`
        })
        await database.createBlueskyInteraction({
          actorId: peerActorId,
          statusId,
          kind: 'like',
          uri: `at://did:plc:peer${suffix}/app.bsky.feed.like/1`
        })

        await database.deleteActorData({ actorId })

        expect(
          await database.getBlueskyInteraction({
            actorId,
            statusId,
            kind: 'like'
          })
        ).toBeNull()
        expect(
          await database.getBlueskyInteraction({
            actorId,
            statusId,
            kind: 'repost'
          })
        ).toBeNull()
        expect(
          await database.getBlueskyInteraction({
            actorId: peerActorId,
            statusId,
            kind: 'like'
          })
        ).not.toBeNull()
      })

      it('removes account notes referencing the deleted actor on either side', async () => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const username = `delete-note-${suffix}`
        const actorId = `https://${TEST_DOMAIN}/users/${username}`
        const peerActorId = `https://${TEST_DOMAIN}/users/delete-note-peer-${suffix}`

        await database.createAccount({
          email: `${username}@${TEST_DOMAIN}`,
          username,
          passwordHash: TEST_PASSWORD_HASH,
          domain: TEST_DOMAIN,
          privateKey: `privateKey-${suffix}`,
          publicKey: `publicKey-${suffix}`
        })
        await database.createAccount({
          email: `peer-${suffix}@${TEST_DOMAIN}`,
          username: `delete-note-peer-${suffix}`,
          passwordHash: TEST_PASSWORD_HASH,
          domain: TEST_DOMAIN,
          privateKey: `privateKey-peer-${suffix}`,
          publicKey: `publicKey-peer-${suffix}`
        })

        // Note authored by the actor, and a note targeting the actor.
        await database.upsertAccountNote({
          actorId,
          targetActorId: peerActorId,
          comment: 'note I wrote'
        })
        await database.upsertAccountNote({
          actorId: peerActorId,
          targetActorId: actorId,
          comment: 'note about me'
        })

        await database.deleteActorData({ actorId })

        await expect(
          database.getAccountNote({ actorId, targetActorId: peerActorId })
        ).resolves.toBe('')
        await expect(
          database.getAccountNote({
            actorId: peerActorId,
            targetActorId: actorId
          })
        ).resolves.toBe('')
      })

      it('removes actor migrations belonging to the deleted actor only', async () => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const actorId = `https://${TEST_DOMAIN}/users/delete-mig-${suffix}`
        const otherActorId = `https://${TEST_DOMAIN}/users/other-mig-${suffix}`
        const migration = (id: string, owner: string) => ({
          id,
          actorId: owner,
          targetActorId: 'https://elsewhere.test/users/new',
          targetAcct: 'new@elsewhere.test',
          kind: 'move' as const,
          followersCount: 1
        })
        await database.createAccount({
          email: `delete-mig-${suffix}@${TEST_DOMAIN}`,
          username: `delete-mig-${suffix}`,
          passwordHash: TEST_PASSWORD_HASH,
          domain: TEST_DOMAIN,
          privateKey: `privateKey-${suffix}`,
          publicKey: `publicKey-${suffix}`
        })
        await database.createActorMigration(migration(`mig-${suffix}`, actorId))
        await database.createActorMigration(
          migration(`mig-other-${suffix}`, otherActorId)
        )

        await database.deleteActorData({ actorId })

        expect(await database.getActorMigrations({ actorId })).toEqual([])
        expect(
          await database.getActorMigrations({ actorId: otherActorId })
        ).toHaveLength(1)
      })

      it('removes bulk imports and bulk import rows belonging to the deleted actor', async () => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const username = `delete-bulk-${suffix}`
        const actorId = `https://${TEST_DOMAIN}/users/${username}`
        const otherUsername = `other-bulk-${suffix}`
        const otherActorId = `https://${TEST_DOMAIN}/users/${otherUsername}`

        await database.createAccount({
          email: `${username}@${TEST_DOMAIN}`,
          username,
          passwordHash: TEST_PASSWORD_HASH,
          domain: TEST_DOMAIN,
          privateKey: `privateKey-${suffix}`,
          publicKey: `publicKey-${suffix}`
        })
        await database.createAccount({
          email: `${otherUsername}@${TEST_DOMAIN}`,
          username: otherUsername,
          passwordHash: TEST_PASSWORD_HASH,
          domain: TEST_DOMAIN,
          privateKey: `privateKey-other-${suffix}`,
          publicKey: `publicKey-other-${suffix}`
        })

        const importId = crypto.randomUUID()
        const otherImportId = crypto.randomUUID()

        await database.createBulkImport({
          id: importId,
          actorId,
          type: 'following',
          overwrite: false,
          originalFilename: 'test.csv',
          rows: [{ acct: 'user1@example.com' }, { acct: 'user2@example.com' }]
        })

        await database.createBulkImport({
          id: otherImportId,
          actorId: otherActorId,
          type: 'following',
          overwrite: false,
          originalFilename: 'test2.csv',
          rows: [{ acct: 'user3@example.com' }]
        })

        expect(await database.getBulkImports({ actorId })).toHaveLength(1)
        expect(
          await database.getBulkImports({ actorId: otherActorId })
        ).toHaveLength(1)
        expect(
          await database.getBulkImportRows({
            importId,
            fromRowIndex: 0,
            limit: 10
          })
        ).toHaveLength(2)

        await database.deleteActorData({ actorId })

        expect(await database.getBulkImports({ actorId })).toEqual([])
        expect(
          await database.getBulkImportRows({
            importId,
            fromRowIndex: 0,
            limit: 10
          })
        ).toEqual([])

        // Other actor's import and rows must survive untouched
        expect(
          await database.getBulkImports({ actorId: otherActorId })
        ).toHaveLength(1)
        expect(
          await database.getBulkImportRows({
            importId: otherImportId,
            fromRowIndex: 0,
            limit: 10
          })
        ).toHaveLength(1)
      })

      it('removes account imports and their items belonging to the deleted actor', async () => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const username = `delete-import-${suffix}`
        const actorId = `https://${TEST_DOMAIN}/users/${username}`
        const otherUsername = `other-import-${suffix}`
        const otherActorId = `https://${TEST_DOMAIN}/users/${otherUsername}`

        const accountId = await database.createAccount({
          email: `${username}@${TEST_DOMAIN}`,
          username,
          passwordHash: TEST_PASSWORD_HASH,
          domain: TEST_DOMAIN,
          privateKey: `privateKey-${suffix}`,
          publicKey: `publicKey-${suffix}`
        })
        const otherAccountId = await database.createAccount({
          email: `${otherUsername}@${TEST_DOMAIN}`,
          username: otherUsername,
          passwordHash: TEST_PASSWORD_HASH,
          domain: TEST_DOMAIN,
          privateKey: `privateKey-other-${suffix}`,
          publicKey: `publicKey-other-${suffix}`
        })

        await database.createAccountImport({
          id: `import-${suffix}`,
          accountId,
          actorId,
          options: '{}'
        })
        await database.upsertAccountImportItems({
          importId: `import-${suffix}`,
          actorId,
          items: [{ kind: 'status', sourceId: 'source-1', position: 0 }]
        })
        await database.createAccountImport({
          id: `other-import-${suffix}`,
          accountId: otherAccountId,
          actorId: otherActorId,
          options: '{}'
        })

        expect(
          await database.listAccountImports({ actorId, limit: 10 })
        ).toHaveLength(1)
        expect(
          await database.getAccountImportItems({
            importId: `import-${suffix}`,
            limit: 10
          })
        ).toHaveLength(1)

        await database.deleteActorData({ actorId })

        expect(
          await database.listAccountImports({ actorId, limit: 10 })
        ).toEqual([])
        expect(
          await database.getAccountImportItems({
            importId: `import-${suffix}`,
            limit: 10
          })
        ).toEqual([])
        // The other actor's import survives.
        expect(
          await database.listAccountImports({
            actorId: otherActorId,
            limit: 10
          })
        ).toHaveLength(1)
      })

      describe('deleting an actor that owns statuses, relationships and counters', () => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const username = `delete-data-${suffix}`
        const actorId = `https://${TEST_DOMAIN}/users/${username}`
        const peerUsername = `delete-data-peer-${suffix}`
        const peerActorId = `https://${TEST_DOMAIN}/users/${peerUsername}`
        const targetStatusId = `${peerActorId}/statuses/delete-data-target-${suffix}`
        const pollStatusId = `${peerActorId}/statuses/delete-data-poll-${suffix}`
        const replyStatusId = `${actorId}/statuses/reply-${suffix}`
        const actorHashtag = `actor-delete-${suffix}`

        let accountId: string | undefined
        let editedMediaId = ''
        let before: Awaited<ReturnType<typeof readCounters>>
        let after: Awaited<ReturnType<typeof readCounters>>

        const readCounters = async () => {
          const [
            followers,
            following,
            likes,
            reblogs,
            replies,
            hashtagCount,
            mediaUsage,
            nodeInfo
          ] = await Promise.all([
            database.getActorFollowersCount({ actorId: peerActorId }),
            database.getActorFollowingCount({ actorId: peerActorId }),
            database.getLikeCount({ statusId: targetStatusId }),
            database.getStatusReblogsCount({ statusId: targetStatusId }),
            database.getStatusRepliesCount({ statusId: targetStatusId }),
            database.getHashtagCounter({ hashtag: actorHashtag }),
            database.getStorageUsageForAccount({ accountId: accountId! }),
            database.getNodeInfoStats()
          ])
          return {
            followers,
            following,
            likes,
            reblogs,
            replies,
            hashtagCount,
            mediaUsage,
            nodeInfo
          }
        }

        beforeAll(async () => {
          await database.createAccount({
            email: `${username}@${TEST_DOMAIN}`,
            username,
            passwordHash: TEST_PASSWORD_HASH,
            domain: TEST_DOMAIN,
            privateKey: `privateKey-${suffix}`,
            publicKey: `publicKey-${suffix}`
          })
          await database.createAccount({
            email: `${peerUsername}@${TEST_DOMAIN}`,
            username: peerUsername,
            passwordHash: TEST_PASSWORD_HASH,
            domain: TEST_DOMAIN,
            privateKey: `privateKey-peer-${suffix}`,
            publicKey: `publicKey-peer-${suffix}`
          })

          await database.createNote({
            id: targetStatusId,
            url: targetStatusId,
            actorId: peerActorId,
            to: [ACTIVITY_STREAM_PUBLIC],
            cc: [],
            text: 'Target status'
          })
          await database.createPoll({
            id: pollStatusId,
            url: pollStatusId,
            actorId: peerActorId,
            to: [ACTIVITY_STREAM_PUBLIC],
            cc: [],
            text: 'Peer poll',
            choices: ['Yes', 'No'],
            endAt: Date.now() + 60_000
          })

          await database.createNote({
            id: replyStatusId,
            url: replyStatusId,
            actorId,
            to: [ACTIVITY_STREAM_PUBLIC],
            cc: [],
            text: 'Reply from actor to delete',
            reply: targetStatusId
          })
          await database.createTag({
            statusId: replyStatusId,
            type: 'hashtag',
            name: `#${actorHashtag}`,
            value: `https://${TEST_DOMAIN}/tags/${actorHashtag}`
          })
          await database.increaseHashtagCounter({ hashtag: actorHashtag })
          await database.createAnnounce({
            id: `${actorId}/statuses/reblog-${suffix}`,
            actorId,
            to: [ACTIVITY_STREAM_PUBLIC],
            cc: [],
            originalStatusId: targetStatusId
          })
          await database.createLike({
            actorId,
            statusId: targetStatusId
          })
          await database.createFollow({
            actorId,
            targetActorId: peerActorId,
            inbox: `${actorId}/inbox`,
            sharedInbox: `${actorId}/inbox`,
            status: 'Accepted'
          })
          await database.createFollow({
            actorId: peerActorId,
            targetActorId: actorId,
            inbox: `${peerActorId}/inbox`,
            sharedInbox: `${peerActorId}/inbox`,
            status: 'Accepted'
          })
          const media = await database.createMedia({
            actorId,
            original: {
              path: `/tmp/delete-data-${suffix}.jpg`,
              bytes: 1700,
              mimeType: 'image/jpeg',
              metaData: { width: 100, height: 100 }
            }
          })
          editedMediaId = media!.id
          await expect(
            database.recordPollVotes({
              statusId: pollStatusId,
              actorId,
              choices: [0]
            })
          ).resolves.toBeTrue()
          await database.createPollAnswer({
            statusId: pollStatusId,
            actorId,
            choice: 0
          })

          const actor = await database.getActorFromId({ id: actorId })
          accountId = actor?.account?.id
          expect(accountId).toBeDefined()
          // A photo edit moves the 1700-byte upload into `media_edit_files`
          // and makes a 300-byte render the live file.
          await expect(
            database.applyMediaEdit({
              mediaId: editedMediaId,
              accountId: accountId!,
              baseVersion: 0,
              saveId: 'delete-data-edit',
              recipe: '{"v":1}',
              render: {
                path: `/tmp/delete-data-${suffix}-edit.webp`,
                bytes: 300,
                mimeType: 'image/webp',
                width: 100,
                height: 100,
                blurhash: null,
                focus: null
              }
            })
          ).resolves.toMatchObject({ status: 'ok' })
          await expect(
            database.hasActorVoted({ statusId: pollStatusId, actorId })
          ).resolves.toBeTrue()
          const pollBeforeDelete = (await database.getStatus({
            statusId: pollStatusId,
            currentActorId: peerActorId
          })) as StatusPoll
          expect(pollBeforeDelete.choices[0]).toMatchObject({ totalVotes: 1 })

          before = await readCounters()

          await database.deleteActorData({ actorId })

          after = await readCounters()
        })

        it('rolls back the deleted actor poll votes and the choice tally', async () => {
          await expect(
            database.hasActorVoted({ statusId: pollStatusId, actorId })
          ).resolves.toBeFalse()
          await expect(
            database.getActorPollVotes({ statusId: pollStatusId, actorId })
          ).resolves.toEqual([])
          const pollAfterDelete = (await database.getStatus({
            statusId: pollStatusId,
            currentActorId: peerActorId
          })) as StatusPoll
          expect(pollAfterDelete.choices[0]).toMatchObject({ totalVotes: 0 })
        })

        it('decrements the hashtag counter and the account media usage', () => {
          expect(after.hashtagCount).toBe(before.hashtagCount - 1)
          // The upload kept by the edit (1700) and the live render (300).
          expect(after.mediaUsage).toBe(before.mediaUsage - 2000)
        })

        it('removes the photo edit rows of the actor media', async () => {
          await expect(
            database.listMediaEditFiles({ mediaIds: [editedMediaId] })
          ).resolves.toEqual([])
        })
      })

      describe('deleting owned status-scoped data', () => {
        const testDb = createTestDatabase({ backend: 'sqlite' })
        const { db, database: sqlDatabase } = testDb
        const actorId = 'https://remote.test/users/delete-actor-status-data'
        const voterId = 'https://remote.test/users/delete-actor-voter'
        const noteId = `${actorId}/statuses/history-cleanup`
        const pollId = `${actorId}/statuses/poll-cleanup`
        const queries: string[] = []
        const currentTime = new Date()
        const countRows = async (
          tableName:
            | 'status_history'
            | 'poll_answers'
            | 'poll_voters'
            | 'notifications'
            | 'direct_conversation_statuses'
            | 'fitness_files',
          statusId: string
        ) => {
          const row = await db
            .selectFrom(tableName)
            .select((eb) => eb.fn.countAll<number>().as('count'))
            .where('statusId', '=', statusId)
            .executeTakeFirst()
          return Number(row?.count ?? 0)
        }

        beforeAll(async () => {
          await sqlDatabase.migrate()
          await sqlDatabase.createActor({
            actorId,
            username: 'delete-actor-status-data',
            domain: 'remote.test',
            followersUrl: `${actorId}/followers`,
            inboxUrl: `${actorId}/inbox`,
            sharedInboxUrl: 'https://remote.test/inbox',
            publicKey: 'public-key',
            createdAt: Date.now()
          })
          await sqlDatabase.createActor({
            actorId: voterId,
            username: 'delete-actor-voter',
            domain: 'remote.test',
            followersUrl: `${voterId}/followers`,
            inboxUrl: `${voterId}/inbox`,
            sharedInboxUrl: 'https://remote.test/inbox',
            publicKey: 'voter-public-key',
            createdAt: Date.now()
          })
          await sqlDatabase.createNote({
            id: noteId,
            url: noteId,
            actorId,
            to: [ACTIVITY_STREAM_PUBLIC],
            cc: [],
            text: 'Original history cleanup note'
          })
          await sqlDatabase.updateNote({
            statusId: noteId,
            text: 'Updated history cleanup note'
          })
          await sqlDatabase.createPoll({
            id: pollId,
            url: pollId,
            actorId,
            to: [ACTIVITY_STREAM_PUBLIC],
            cc: [],
            text: 'Poll cleanup',
            choices: ['One', 'Two'],
            endAt: Date.now() + 60_000
          })
          await sqlDatabase.recordPollVotes({
            statusId: pollId,
            actorId: voterId,
            choices: [0]
          })
          await db
            .insertInto('notifications')
            .values({
              id: 'delete-actor-status-notification',
              actorId: voterId,
              type: 'mention',
              sourceActorId: voterId,
              statusId: noteId,
              createdAt: currentTime,
              updatedAt: currentTime
            })
            .execute()
          await db
            .insertInto('direct_conversation_statuses')
            .values({
              conversationId: 'delete-actor-status-conversation',
              statusId: noteId,
              createdAt: currentTime,
              updatedAt: currentTime
            })
            .execute()
          await db
            .insertInto('fitness_files')
            .values({
              id: 'delete-actor-status-fitness-file',
              actorId: voterId,
              statusId: noteId,
              path: '/tmp/delete-actor-status.fit',
              fileName: 'delete-actor-status.fit',
              fileType: 'fit',
              mimeType: 'application/octet-stream',
              bytes: 100,
              createdAt: currentTime,
              updatedAt: currentTime
            })
            .execute()
          await db
            .insertInto('counters')
            .values(
              [noteId, pollId]
                .flatMap((statusId) => [
                  CounterKey.totalLike(statusId),
                  CounterKey.totalReblog(statusId),
                  CounterKey.totalReply(statusId)
                ])
                .map((id) => ({
                  id,
                  value: 1,
                  createdAt: currentTime,
                  updatedAt: currentTime
                }))
            )
            .execute()

          await expect(countRows('status_history', noteId)).resolves.toBe(1)
          await expect(countRows('poll_answers', pollId)).resolves.toBe(1)
          await expect(countRows('poll_voters', pollId)).resolves.toBe(1)
          await expect(countRows('notifications', noteId)).resolves.toBe(1)
          await expect(
            countRows('direct_conversation_statuses', noteId)
          ).resolves.toBe(1)
          await expect(countRows('fitness_files', noteId)).resolves.toBe(1)

          const statements = await testDb.captureQueries(() =>
            sqlDatabase.deleteActorData({ actorId })
          )
          queries.push(...statements.map(({ sql }) => sql.toLowerCase()))
        })

        afterAll(async () => {
          await testDb.destroy()
        })

        it('removes status-scoped rows and nulls the fitness file statusId', async () => {
          await expect(countRows('status_history', noteId)).resolves.toBe(0)
          await expect(countRows('poll_answers', pollId)).resolves.toBe(0)
          await expect(countRows('poll_voters', pollId)).resolves.toBe(0)
          await expect(countRows('notifications', noteId)).resolves.toBe(0)
          await expect(
            countRows('direct_conversation_statuses', noteId)
          ).resolves.toBe(0)
          await expect(countRows('fitness_files', noteId)).resolves.toBe(0)
          await expect(
            db
              .selectFrom('fitness_files')
              .select('statusId')
              .where('id', '=', 'delete-actor-status-fitness-file')
              .executeTakeFirst()
          ).resolves.toEqual({ statusId: null })
          await expect(
            db
              .selectFrom('counters')
              .select((eb) => eb.fn.countAll<number>().as('count'))
              .where(
                'id',
                'in',
                [noteId, pollId].flatMap((statusId) => [
                  CounterKey.totalLike(statusId),
                  CounterKey.totalReblog(statusId),
                  CounterKey.totalReply(statusId)
                ])
              )
              .executeTakeFirst()
              .then((row) => Number(row?.count ?? 0))
          ).resolves.toBe(0)
        })

        it('cleans status-scoped tables with direct statusId deletes (query shape)', () => {
          const hasDirectStatusIdDelete = (tableName: string) =>
            queries.some(
              (sql) =>
                sql.startsWith('delete') &&
                sql.includes(`"${tableName}"`) &&
                sql.includes('"statusid" in') &&
                !sql.includes('"actorid" in')
            )
          expect(hasDirectStatusIdDelete('status_history')).toBe(true)
          expect(hasDirectStatusIdDelete('poll_answers')).toBe(true)
          expect(hasDirectStatusIdDelete('poll_voters')).toBe(true)
          expect(hasDirectStatusIdDelete('notifications')).toBe(true)
          expect(hasDirectStatusIdDelete('direct_conversation_statuses')).toBe(
            true
          )
          expect(
            queries.some(
              (sql) =>
                sql.startsWith('update') &&
                sql.includes('"fitness_files"') &&
                sql.includes('"statusid" in')
            )
          ).toBe(true)
          expect(
            queries.some(
              (sql) =>
                sql.startsWith('delete') &&
                sql.includes('"counters"') &&
                sql.includes('"id" in')
            )
          ).toBe(true)
        })
      })

      it('removes list memberships of the deleted actor and the lists it owned', async () => {
        await withFreshDatabaseAndInstance(async (freshDatabase, db) => {
          const deletedId = `https://${TEST_DOMAIN}/users/list-deleted`
          const ownerId = `https://${TEST_DOMAIN}/users/list-owner`
          const memberId = `https://${TEST_DOMAIN}/users/list-member`
          for (const actorId of [deletedId, ownerId, memberId]) {
            await createSigningAccount(
              freshDatabase,
              actorId.split('/').pop() as string
            )
          }
          const memberStatusId = `${memberId}/statuses/list-member-post`
          await freshDatabase.createNote({
            id: memberStatusId,
            url: memberStatusId,
            actorId: memberId,
            to: [ACTIVITY_STREAM_PUBLIC],
            cc: [],
            text: 'Member post'
          })

          // Another owner's list holding the deleted actor and a member who
          // stays, and a list the deleted actor owns with a backfilled feed.
          const ownerList = await freshDatabase.createList({
            actorId: ownerId,
            title: 'Owner list'
          })
          await freshDatabase.addListAccounts({
            listId: ownerList.id,
            actorId: ownerId,
            targetActorIds: [deletedId, memberId]
          })
          const deletedList = await freshDatabase.createList({
            actorId: deletedId,
            title: 'Deleted actor list'
          })
          await freshDatabase.addListAccounts({
            listId: deletedList.id,
            actorId: deletedId,
            targetActorIds: [memberId]
          })
          await expect(
            db
              .selectFrom('timelines')
              .selectAll()
              .where('timeline', '=', listTimelineKey(deletedList.id))
              .execute()
          ).resolves.toHaveLength(1)

          await freshDatabase.deleteActorData({ actorId: deletedId })

          await expect(
            db
              .selectFrom('list_accounts')
              .selectAll()
              .where((eb) =>
                eb.or([
                  eb('targetActorId', '=', deletedId),
                  eb('actorId', '=', deletedId),
                  eb('listId', '=', deletedList.id)
                ])
              )
              .execute()
          ).resolves.toEqual([])
          await expect(
            db
              .selectFrom('lists')
              .selectAll()
              .where('actorId', '=', deletedId)
              .execute()
          ).resolves.toEqual([])
          await expect(
            db
              .selectFrom('timelines')
              .selectAll()
              .where('timeline', '=', listTimelineKey(deletedList.id))
              .execute()
          ).resolves.toEqual([])
          // The other owner's list, its surviving member and that member's
          // feed rows are untouched.
          await expect(
            freshDatabase.getLists({ actorId: ownerId })
          ).resolves.toEqual([expect.objectContaining({ id: ownerList.id })])
          await expect(
            db
              .selectFrom('list_accounts')
              .select('targetActorId')
              .where('listId', '=', ownerList.id)
              .execute()
              .then((rows) => rows.map((row) => row.targetActorId))
          ).resolves.toEqual([memberId])
          await expect(
            db
              .selectFrom('timelines')
              .select('statusId')
              .where('actorId', '=', ownerId)
              .where('timeline', '=', listTimelineKey(ownerList.id))
              .execute()
              .then((rows) => rows.map((row) => row.statusId))
          ).resolves.toEqual([memberStatusId])
        })
      })

      it('deletes markers when actor is deleted', async () => {
        const suffix = crypto.randomUUID().slice(0, 8)
        const username = `delete-markers-${suffix}`
        const actorId = `https://${TEST_DOMAIN}/users/${username}`

        await database.createAccount({
          email: `${username}@${TEST_DOMAIN}`,
          username,
          passwordHash: TEST_PASSWORD_HASH,
          domain: TEST_DOMAIN,
          privateKey: `privateKey-${suffix}`,
          publicKey: `publicKey-${suffix}`
        })

        await database.upsertMarker({
          actorId,
          timeline: 'home',
          lastReadId: 'marker-delete-test'
        })
        await database.upsertMarker({
          actorId,
          timeline: 'notifications',
          lastReadId: 'marker-delete-test-2'
        })

        const before = await database.getMarkers({
          actorId,
          timelines: ['home', 'notifications']
        })
        expect(before).toHaveLength(2)

        await database.deleteActorData({ actorId })

        const after = await database.getMarkers({
          actorId,
          timelines: ['home', 'notifications']
        })
        expect(after).toEqual([])
      })
    })
  })
})
