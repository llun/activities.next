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

  const importPost = async (to: string[] = [ACTIVITY_STREAM_PUBLIC]) => {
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
              content: '<p>From elsewhere</p>'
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
