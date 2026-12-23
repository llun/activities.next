import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import type { AccountImportObjectStore } from '@/lib/services/accountImport/objectStore'
import {
  type AccountImportPhaseContext,
  runProfilePhase,
  runStatusesPhase
} from '@/lib/services/accountImport/phases'
import { createInitialImportProgress } from '@/lib/services/accountImport/progress'
import {
  buildZip,
  sourceOf
} from '@/lib/services/accountImport/zip/testing/fixtures'
import {
  checkServices,
  createPng,
  fetchChecks,
  requestsTo,
  stubCheckServices
} from '@/lib/services/contentChecks/testing/checkServices'
import { saveMedia } from '@/lib/services/medias'
import { seedDatabase } from '@/lib/stub/database'
import { seedActor1 } from '@/lib/stub/seed/actor1'
import type { Actor } from '@/lib/types/domain/actor'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

// An archive must not be a way around the checks of an account's plan.

vi.mock('@/lib/utils/safeRemoteFetch', () => ({
  safeRemoteFetch: (options: never) => fetchChecks(options)
}))
vi.mock('@/lib/services/actors/actorUpdate', () => ({
  publishActorUpdate: vi.fn()
}))
vi.mock('@/lib/services/medias', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  saveMedia: vi.fn().mockResolvedValue(null)
}))

const SOURCE = 'https://source.test/users/archive'

describe('content checks of an account import', () => {
  const { database, db, prepare, destroy } = createTestDatabase({
    backend: 'sqlite'
  })
  let actor: Actor

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    actor = (await database.getActorFromEmail({ email: seedActor1.email }))!
  })

  beforeEach(async () => {
    checkServices.reset()
    stubCheckServices()
    vi.mocked(saveMedia).mockClear()
    await db.deleteFrom('account_import_items').execute()
    await db.deleteFrom('account_imports').execute()
    await database.saveBillingSubscription({
      accountId: actor.account!.id,
      plan: 'shared',
      status: 'active',
      provider: 'manual'
    })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  afterAll(async () => {
    await destroy()
  })

  let imports = 0
  const createContext = async (
    archive: Buffer = Buffer.alloc(0)
  ): Promise<AccountImportPhaseContext> => {
    imports += 1
    // An account has one running import at a time.
    await db.deleteFrom('account_imports').execute()
    const id = `import-${imports}`
    await database.createAccountImport({
      id,
      accountId: actor.account!.id,
      actorId: actor.id,
      options: '{"profile":true}'
    })
    await database.updateAccountImport({
      id,
      status: 'running',
      kind: 'mastodon'
    })
    return {
      database,
      objectStore: {
        openSource: async () => sourceOf(archive)
      } as unknown as AccountImportObjectStore,
      accountImport: (await database.getAccountImport({
        id,
        actorId: actor.id
      }))!,
      now: () => Date.now(),
      deadline: Number.MAX_SAFE_INTEGER,
      renew: async () => {}
    }
  }

  const importPost = async (
    to: string[] = [ACTIVITY_STREAM_PUBLIC],
    object: object = {}
  ) => {
    const context = await createContext()
    const sourceId = `${SOURCE}/statuses/${imports}`
    await database.upsertAccountImportItems({
      importId: context.accountImport.id,
      actorId: actor.id,
      items: [
        {
          kind: 'status',
          sourceId,
          position: 1,
          data: JSON.stringify({
            id: `${sourceId}/activity`,
            type: 'Create',
            actor: SOURCE,
            published: '2024-02-03T04:05:06.000Z',
            to,
            cc: [`${SOURCE}/followers`],
            object: {
              id: sourceId,
              type: 'Note',
              attributedTo: SOURCE,
              published: '2024-02-03T04:05:06.000Z',
              to,
              cc: [`${SOURCE}/followers`],
              content: '<p>From elsewhere</p>',
              ...object
            }
          })
        }
      ]
    })
    await runStatusesPhase(
      context,
      {
        ...createInitialImportProgress(),
        sourceActorId: SOURCE,
        sourceFollowersUrl: `${SOURCE}/followers`,
        statusOrder: 'oldest-first',
        catalogStage: 'done'
      },
      null
    )
    const [item] = await database.getAccountImportItems({
      importId: context.accountImport.id,
      limit: 1
    })
    return item
  }

  const importAvatar = async () => {
    const context = await createContext(
      buildZip([
        {
          name: 'actor.json',
          data: Buffer.from(
            JSON.stringify({
              id: SOURCE,
              type: 'Person',
              preferredUsername: 'archive',
              icon: { type: 'Image', mediaType: 'image/png', url: 'avatar.png' }
            })
          )
        },
        { name: 'avatar.png', data: await createPng() }
      ])
    )
    return runProfilePhase(context, createInitialImportProgress())
  }

  it('leaves out a post the checks object to', async () => {
    checkServices.text = 'hold'
    expect(await importPost()).toMatchObject({
      state: 'skipped',
      reason: 'content_refused'
    })
  })

  it('marks a sensitive post', async () => {
    checkServices.text = 'sensitive'
    const { state, targetId } = await importPost()
    expect(state).toBe('done')
    expect(await database.getStatus({ statusId: targetId! })).toMatchObject({
      sensitive: true
    })
  })

  it('leaves a post it could not check for the next import', async () => {
    checkServices.text = 'down'
    expect(await importPost()).toMatchObject({ state: 'failed' })
  })

  it('does not read a post for followers', async () => {
    checkServices.text = 'hold'
    expect(await importPost([`${SOURCE}/followers`])).toMatchObject({
      state: 'done'
    })
    expect(requestsTo('text')).toEqual([])
  })

  describe('earlier versions', () => {
    const EDITED = '2024-02-03T05:05:06.000Z'

    // A post of our own archive format whose earlier version had a photo.
    const importEdited = async (mediaId: string) => {
      const context = await createContext()
      await database.updateAccountImport({
        id: context.accountImport.id,
        kind: 'activities.next'
      })
      const sourceId = `${SOURCE}/statuses/${imports}`
      const published = '2024-02-03T04:05:06.000Z'
      await database.upsertAccountImportItems({
        importId: context.accountImport.id,
        actorId: actor.id,
        items: [
          { kind: 'own-media', sourceId: 'archived', position: 1, data: '{}' },
          {
            kind: 'status',
            sourceId,
            position: 2,
            data: JSON.stringify({
              id: sourceId,
              publicId: null,
              type: 'Note',
              actorId: SOURCE,
              visibility: 'public',
              to: [ACTIVITY_STREAM_PUBLIC],
              cc: [],
              createdAt: published,
              updatedAt: EDITED,
              url: sourceId,
              inReplyTo: null,
              text: 'After',
              summary: null,
              sensitive: false,
              language: null,
              applicationName: null,
              applicationWebsite: null,
              pinned: false,
              quote: null,
              quoteApprovalPolicy: 'public',
              tags: [],
              attachments: [],
              poll: null,
              edits: [
                {
                  text: 'Before',
                  summary: null,
                  sensitive: false,
                  attachments: [
                    {
                      type: 'Document',
                      mediaId,
                      url: `${SOURCE}/a.png`,
                      mediaType: 'image/png',
                      name: 'A photo'
                    }
                  ],
                  pollOptions: null,
                  supersededAt: EDITED
                }
              ]
            })
          }
        ]
      })
      const items = await database.getAccountImportItems({
        importId: context.accountImport.id,
        limit: 2
      })
      const [photo] = items.filter(({ kind }) => kind === 'own-media')
      await database.markAccountImportItem({
        id: photo.id,
        state: 'done',
        targetId: ownMediaId
      })
      await runStatusesPhase(
        {
          ...context,
          accountImport: (await database.getAccountImport({
            id: context.accountImport.id,
            actorId: actor.id
          }))!
        },
        {
          ...createInitialImportProgress(),
          sourceActorId: SOURCE,
          statusOrder: 'oldest-first',
          catalogStage: 'done'
        },
        null
      )
      const [status] = (
        await database.getAccountImportItems({
          importId: context.accountImport.id,
          limit: 2
        })
      ).filter(({ kind }) => kind === 'status')
      return status
    }

    let ownMediaId = ''
    beforeEach(async () => {
      const media = await database.createMedia({
        actorId: actor.id,
        original: {
          path: `own-${imports}.png`,
          bytes: 1,
          mimeType: 'image/png',
          metaData: { width: 1, height: 1 }
        }
      })
      ownMediaId = String(media!.id)
    })
    const find = (verdict: 'ok' | 'hold') =>
      database.saveMediaCheck({
        path: `own-${imports}.png`,
        mediaId: ownMediaId,
        verdict,
        reasons: []
      })
    const historyPictures = async (statusId: string) =>
      (await database.getStatusEditHistory({ statusId })).flatMap(
        ({ attachments }) => attachments?.map(({ mediaId }) => mediaId) ?? []
      )

    it('are checked with the pictures they show', async () => {
      await find('hold')
      expect(await importEdited('archived')).toMatchObject({
        state: 'skipped',
        reason: 'content_refused'
      })
    })

    it('keep the photos imported with them', async () => {
      await find('ok')
      const { state, targetId } = await importEdited('archived')
      expect(state).toBe('done')
      expect(await historyPictures(targetId!)).toEqual([ownMediaId])
    })

    it('cannot name another upload of the account', async () => {
      await find('hold')
      const { state, targetId } = await importEdited(ownMediaId)
      expect(state).toBe('done')
      expect(await historyPictures(targetId!)).toEqual([])
    })
  })

  it('leaves out an avatar the checks object to', async () => {
    checkServices.image = 'hold'
    expect(await importAvatar()).toMatchObject({
      imageSkipReasons: ['content_refused']
    })
    checkServices.image = 'down'
    await expect(importAvatar()).rejects.toThrow('cannot be checked')
    expect(saveMedia).not.toHaveBeenCalled()

    checkServices.image = 'ok'
    await importAvatar()
    expect(saveMedia).toHaveBeenCalledTimes(1)
  })
})
