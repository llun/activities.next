import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { getComparePageData } from '@/lib/services/fitness-files/compareFiles'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID } from '@/lib/stub/seed/actor1'
import { ACTOR2_ID } from '@/lib/stub/seed/actor2'
import type { Actor } from '@/lib/types/domain/actor'

describe('getComparePageData', () => {
  const { database, db, prepare } = createTestDatabase()
  let actor1: Actor

  const createFile = async (
    actorId: string,
    name: string,
    {
      completed = true,
      start = '2026-03-01T08:00:00.000Z'
    }: { completed?: boolean; start?: string } = {}
  ) => {
    const file = await database.createFitnessFile({
      actorId,
      path: `fitness/${name}.fit`,
      fileName: `${name}.fit`,
      fileType: 'fit',
      mimeType: 'application/vnd.ant.fit',
      bytes: 1_024
    })
    await database.updateFitnessFileActivityData(file!.id, {
      activityType: 'cycling',
      activityStartTime: new Date(start),
      totalDurationSeconds: 3_600
    })
    if (completed) {
      await database.updateFitnessFileProcessingStatus(file!.id, 'completed')
    }
    return file!.id
  }

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    actor1 = (await database.getActorFromId({ id: ACTOR1_ID })) as Actor
  })

  afterAll(async () => {
    await database.destroy()
  })

  it('returns the viewer’s own files in the order asked, and counts the rest', async () => {
    const trainer = await createFile(ACTOR1_ID, 'compare-trainer')
    const app = await createFile(ACTOR1_ID, 'compare-app', {
      start: '2026-03-01T08:00:04.000Z'
    })
    const someoneElses = await createFile(ACTOR2_ID, 'compare-other')
    const processing = await createFile(ACTOR1_ID, 'compare-processing', {
      completed: false
    })

    const data = await getComparePageData(database, {
      actor: actor1,
      fileIds: [app, someoneElses, trainer, processing, 'missing-id']
    })

    expect(data.files.map((file) => file.id)).toEqual([app, trainer])
    expect(data.unavailableCount).toBe(3)
    const [first] = data.files
    expect(first.title).toBe('compare-app.fit')
    expect(first.startTime).toBe(Date.parse('2026-03-01T08:00:04.000Z'))
    expect(first.durationSeconds).toBe(3_600)
    expect(first.statusPath).toBeNull()
  })

  it('counts the owner’s deleted files as unavailable', async () => {
    const deleted = await createFile(ACTOR1_ID, 'compare-deleted')
    await database.deleteFitnessFile({ id: deleted })

    const data = await getComparePageData(database, {
      actor: actor1,
      fileIds: [deleted]
    })
    expect(data.files).toEqual([])
    expect(data.unavailableCount).toBe(1)
    expect(data.candidates.map((file) => file.id)).not.toContain(deleted)
  })

  it('counts a file from the viewer’s other profile on the same account as theirs', async () => {
    const secondProfile = 'https://llun.test/users/compare-second-profile'
    await database.createActor({
      actorId: secondProfile,
      username: 'compare-second-profile',
      domain: 'llun.test',
      followersUrl: `${secondProfile}/followers`,
      inboxUrl: `${secondProfile}/inbox`,
      sharedInboxUrl: `${secondProfile}/inbox`,
      publicKey: 'second-profile-public-key',
      privateKey: 'second-profile-private-key',
      createdAt: Date.now()
    })
    await db
      .updateTable('actors')
      .set({ accountId: actor1.account!.id })
      .where('id', '=', secondProfile)
      .execute()
    const file = await createFile(secondProfile, 'compare-second-profile')

    const data = await getComparePageData(database, {
      actor: actor1,
      fileIds: [file]
    })
    expect(data.files.map((item) => item.id)).toEqual([file])
    expect(data.unavailableCount).toBe(0)
  })

  it('offers only the viewer’s completed files in the picker', async () => {
    const data = await getComparePageData(database, {
      actor: actor1,
      fileIds: []
    })
    const ids = data.candidates.map((file) => file.fileName)
    expect(ids).toContain('compare-trainer.fit')
    expect(ids).not.toContain('compare-other.fit')
    expect(ids).not.toContain('compare-processing.fit')
  })
})
