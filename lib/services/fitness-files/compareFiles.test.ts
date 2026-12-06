import { randomUUID } from 'crypto'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import {
  canCompareStatusRecordings,
  getComparePageData
} from '@/lib/services/fitness-files/compareFiles'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID } from '@/lib/stub/seed/actor1'
import { ACTOR2_ID } from '@/lib/stub/seed/actor2'
import type { Actor } from '@/lib/types/domain/actor'
import type { Status } from '@/lib/types/domain/status'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

describe('getComparePageData', () => {
  const { database, prepare } = createTestDatabase()
  let actor1: Actor
  let actor2: Actor

  const createStatus = async (actorId: string, text: string) => {
    const id = `${actorId}/statuses/${randomUUID()}`
    await database.createNote({
      id,
      url: id,
      actorId,
      text,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: []
    })
    return (await database.getStatus({ statusId: id, withReplies: false }))!
  }

  const createFile = async (
    actorId: string,
    statusId: string | undefined,
    name: string,
    {
      completed = true,
      primary = false,
      start = '2026-03-01T08:00:00.000Z'
    }: { completed?: boolean; primary?: boolean; start?: string } = {}
  ) => {
    const file = await database.createFitnessFile({
      actorId,
      statusId,
      path: `fitness/${name}.fit`,
      fileName: `${name}.fit`,
      fileType: 'fit',
      mimeType: 'application/vnd.ant.fit',
      bytes: 1_024
    })
    await database.updateFitnessFilePrimary(file!.id, primary)
    await database.updateFitnessFileActivityData(file!.id, {
      activityType: 'cycling',
      activityStartTime: new Date(start),
      totalDurationSeconds: 3_600,
      totalDistanceMeters: 30_000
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
    actor2 = (await database.getActorFromId({ id: ACTOR2_ID })) as Actor
  })

  afterAll(async () => {
    await database.destroy()
  })

  it('compares only the activity’s own processed recordings, primary first', async () => {
    const status = await createStatus(ACTOR1_ID, 'Morning trainer ride')
    const app = await createFile(ACTOR1_ID, status.id, 'ride-app', {
      start: '2026-03-01T08:00:04.000Z'
    })
    const trainer = await createFile(ACTOR1_ID, status.id, 'ride-trainer', {
      primary: true
    })
    await createFile(ACTOR1_ID, status.id, 'ride-processing', {
      completed: false
    })
    const otherStatus = await createStatus(ACTOR1_ID, 'Another day')
    const otherActivity = await createFile(
      ACTOR1_ID,
      otherStatus.id,
      'another-day'
    )
    const unposted = await createFile(ACTOR1_ID, undefined, 'unposted')

    const data = await getComparePageData(database, {
      actor: actor1,
      status,
      fileIds: []
    })
    expect(data.files.map((file) => file.id)).toEqual([trainer, app])
    expect(data.candidates).toEqual([])
    expect(data.recordingCount).toBe(2)
    expect(data.unavailableCount).toBe(0)
    expect(data.activityTitle).toBe('Morning trainer ride')
    expect(data.files[0]).toMatchObject({
      label: 'ride-trainer.fit',
      isPrimary: true,
      startTime: Date.parse('2026-03-01T08:00:00.000Z'),
      durationSeconds: 3_600,
      distanceMeters: 30_000
    })

    // Asked-for files of another activity, or of none, are never shown.
    const asked = await getComparePageData(database, {
      actor: actor1,
      status,
      fileIds: [app, otherActivity, unposted, 'missing-id']
    })
    expect(asked.files.map((file) => file.id)).toEqual([app])
    expect(asked.unavailableCount).toBe(3)
    expect(asked.candidates.map((file) => file.id)).toEqual([trainer])
  })

  it('shows the first four when an activity has more, and offers the rest', async () => {
    const status = await createStatus(ACTOR1_ID, 'Five devices')
    const ids: string[] = []
    for (const [index, name] of ['a', 'b', 'c', 'd', 'e'].entries()) {
      ids.push(
        await createFile(ACTOR1_ID, status.id, `five-${name}`, {
          primary: index === 0,
          start: `2026-03-02T08:00:0${index}.000Z`
        })
      )
    }

    const data = await getComparePageData(database, {
      actor: actor1,
      status,
      fileIds: []
    })
    expect(data.files.map((file) => file.id)).toEqual(ids.slice(0, 4))
    expect(data.candidates.map((file) => file.id)).toEqual([ids[4]])
    expect(data.recordingCount).toBe(5)
  })

  it('leaves out deleted recordings', async () => {
    const status = await createStatus(ACTOR1_ID, 'With a deleted file')
    const kept = await createFile(ACTOR1_ID, status.id, 'kept', {
      primary: true
    })
    const deleted = await createFile(ACTOR1_ID, status.id, 'deleted')
    await database.deleteFitnessFile({ id: deleted })

    const data = await getComparePageData(database, {
      actor: actor1,
      status,
      fileIds: [kept, deleted]
    })
    expect(data.files.map((file) => file.id)).toEqual([kept])
    expect(data.unavailableCount).toBe(1)
    expect(data.recordingCount).toBe(1)
  })

  it('leaves out a recording on the post that another actor owns', async () => {
    const status = await createStatus(ACTOR1_ID, 'Shared by mistake')
    const own = await createFile(ACTOR1_ID, status.id, 'own', {
      primary: true
    })
    const foreign = await createFile(ACTOR2_ID, status.id, 'foreign')

    const data = await getComparePageData(database, {
      actor: actor1,
      status,
      fileIds: [own, foreign]
    })
    expect(data.files.map((file) => file.id)).toEqual([own])
    expect(data.candidates).toEqual([])
    expect(data.unavailableCount).toBe(1)
    expect(data.recordingCount).toBe(1)
  })

  describe('canCompareStatusRecordings', () => {
    let status: Status

    beforeAll(async () => {
      status = await createStatus(ACTOR1_ID, 'Owner check')
    })

    it('lets only the post’s owner compare', () => {
      expect(canCompareStatusRecordings(status, actor1)).toBe(true)
      expect(canCompareStatusRecordings(status, actor2)).toBe(false)
      expect(canCompareStatusRecordings(status, null)).toBe(false)
    })

    it('refuses a status from another server', () => {
      expect(
        canCompareStatusRecordings(
          { ...status, isLocalActor: false } as Status,
          actor1
        )
      ).toBe(false)
    })
  })
})
