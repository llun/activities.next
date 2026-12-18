import {
  type TestDatabaseTable,
  databaseBeforeAll
} from '@/lib/database/testUtils'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { withStaleFirstRead } from '@/lib/database/testing/staleRead'
import type { Database } from '@/lib/database/types'
import type { TrainingLoadInputs } from '@/lib/fitness/trainingLoad'
import { seedDatabase } from '@/lib/stub/database'

import { fitnessTrainingLoadQueries, parseHeartRateHistogram } from './queries'

const DAY_MS = 24 * 60 * 60 * 1000

const INPUTS: TrainingLoadInputs = {
  powerSeconds: 3600,
  normalizedPower: 250,
  heartRateSeconds: 3600,
  heartRateHistogram: [
    [140, 1800],
    [160, 1800]
  ]
}

describe('FitnessTrainingLoadDatabase', () => {
  const testDb = createTestDatabase()
  const table: TestDatabaseTable = [
    [testDb.backend, testDb.database, testDb.prepare]
  ]

  beforeAll(async () => {
    await databaseBeforeAll(table)
  })

  describe.each(table)('%s', (_, database) => {
    beforeAll(async () => {
      await seedDatabase(database)
    })

    afterAll(async () => {
      await database.destroy()
    })

    let sequence = 0

    const createActor = async (db: Database) => {
      sequence += 1
      const username = `load-${sequence}`
      const actorId = `https://llun.test/users/${username}`
      await db.createActor({
        actorId,
        username,
        domain: 'llun.test',
        inboxUrl: `${actorId}/inbox`,
        followersUrl: `${actorId}/followers`,
        sharedInboxUrl: 'https://llun.test/inbox',
        publicKey: `public-key-${username}`,
        privateKey: `private-key-${username}`,
        createdAt: Date.now()
      })
      return actorId
    }

    const createActivity = async ({
      actorId,
      activityDate,
      inputs = INPUTS,
      primary = true
    }: {
      actorId: string
      activityDate: number
      inputs?: TrainingLoadInputs
      primary?: boolean
    }) => {
      sequence += 1
      const statusId = `${actorId}/statuses/load-${sequence}`
      await database.createNote({
        id: statusId,
        url: statusId,
        actorId,
        to: [],
        cc: [],
        text: `Load ${sequence}`
      })
      const file = await database.createFitnessFile({
        actorId,
        statusId,
        path: `fitness/load-${sequence}.fit`,
        fileName: `load-${sequence}.fit`,
        fileType: 'fit',
        mimeType: 'application/vnd.ant.fit',
        bytes: 256
      })
      const fitnessFileId = file!.id
      await database.updateFitnessFileProcessingStatus(
        fitnessFileId,
        'completed'
      )
      if (!primary)
        await database.updateFitnessFilePrimary(fitnessFileId, false)
      await database.replaceFitnessFileLoad({
        fitnessFileId,
        actorId,
        statusId,
        activityType: 'ride',
        activityDate,
        inputs
      })
      return { fitnessFileId, statusId }
    }

    it('stores and reads back one activity’s inputs, replacing them on a reprocess', async () => {
      const actorId = await createActor(database)
      const activityDate = Date.now() - DAY_MS
      const { fitnessFileId, statusId } = await createActivity({
        actorId,
        activityDate
      })
      await database.replaceFitnessFileLoad({
        fitnessFileId,
        actorId,
        statusId,
        activityType: 'ride',
        activityDate,
        inputs: { ...INPUTS, normalizedPower: 260 }
      })

      expect(await database.getFitnessFileLoads({ actorId })).toEqual([
        {
          fitnessFileId,
          statusId,
          activityType: 'ride',
          activityDate,
          ...INPUTS,
          normalizedPower: 260
        }
      ])
      expect(
        await database.getFitnessFileLoadIds({
          fitnessFileIds: [fitnessFileId, 'missing']
        })
      ).toEqual([fitnessFileId])
    })

    it('keeps no row for an activity without power or heart rate', async () => {
      const actorId = await createActor(database)
      const { fitnessFileId } = await createActivity({
        actorId,
        activityDate: Date.now(),
        inputs: {
          powerSeconds: null,
          normalizedPower: null,
          heartRateSeconds: null,
          heartRateHistogram: null
        }
      })
      expect(
        await database.getFitnessFileLoadIds({
          fitnessFileIds: [fitnessFileId]
        })
      ).toEqual([])

      // A reprocess that finds no power or heart rate drops the old row.
      const other = await createActivity({ actorId, activityDate: Date.now() })
      await database.replaceFitnessFileLoad({
        fitnessFileId: other.fitnessFileId,
        actorId,
        statusId: other.statusId,
        activityType: 'ride',
        activityDate: Date.now(),
        inputs: {
          powerSeconds: null,
          normalizedPower: null,
          heartRateSeconds: null,
          heartRateHistogram: null
        }
      })
      expect(
        await database.getFitnessFileLoadIds({
          fitnessFileIds: [other.fitnessFileId]
        })
      ).toEqual([])
    })

    it('reads only countable activities in the window, oldest first', async () => {
      const actorId = await createActor(database)
      const now = Date.now()
      const old = await createActivity({
        actorId,
        activityDate: now - 40 * DAY_MS
      })
      const recent = await createActivity({
        actorId,
        activityDate: now - 2 * DAY_MS
      })
      const newer = await createActivity({
        actorId,
        activityDate: now - DAY_MS
      })
      await createActivity({
        actorId,
        activityDate: now - DAY_MS,
        primary: false
      })
      const deleted = await createActivity({
        actorId,
        activityDate: now - DAY_MS
      })
      await database.deleteFitnessFile({ id: deleted.fitnessFileId })

      expect(
        (await database.getFitnessFileLoads({ actorId })).map(
          (load) => load.fitnessFileId
        )
      ).toEqual([old.fitnessFileId, recent.fitnessFileId, newer.fitnessFileId])
      expect(
        (
          await database.getFitnessFileLoads({
            actorId,
            since: now - 30 * DAY_MS,
            until: now - DAY_MS
          })
        ).map((load) => load.fitnessFileId)
      ).toEqual([recent.fitnessFileId])
    })

    it('loses a deleted file’s row and refuses to store one for it', async () => {
      const actorId = await createActor(database)
      const { fitnessFileId, statusId } = await createActivity({
        actorId,
        activityDate: Date.now()
      })
      await database.deleteFitnessFile({ id: fitnessFileId })

      expect(
        await database.getFitnessFileLoadIds({
          fitnessFileIds: [fitnessFileId]
        })
      ).toEqual([])
      await expect(
        database.replaceFitnessFileLoad({
          fitnessFileId,
          actorId,
          statusId,
          activityType: 'ride',
          activityDate: Date.now(),
          inputs: INPUTS
        })
      ).rejects.toThrow('deleted fitness file')
    })

    it('refuses to store a load for a file no longer on the post', async () => {
      // A post deleted while its file was processing detaches the file; the
      // job's write for the old post must not leave an orphan row.
      const actorId = await createActor(database)
      const { fitnessFileId } = await createActivity({
        actorId,
        activityDate: Date.now()
      })
      await expect(
        database.replaceFitnessFileLoad({
          fitnessFileId,
          actorId,
          statusId: 'https://example.test/statuses/deleted',
          activityType: 'ride',
          activityDate: Date.now(),
          inputs: INPUTS
        })
      ).rejects.toThrow('no longer on its post')
      // The row written for the post the file is on is left as it was.
      expect(
        await database.getFitnessFileLoadIds({
          fitnessFileIds: [fitnessFileId]
        })
      ).toEqual([fitnessFileId])
    })

    it('dates threshold changes and skips one that changes nothing', async () => {
      const actorId = await createActor(database)
      const thresholds = {
        functionalThresholdPower: 250,
        maxHeartRate: 186,
        restingHeartRate: 52
      }

      expect(
        await database.recordFitnessThresholds({
          actorId,
          effectiveFrom: 1000,
          ...thresholds
        })
      ).toBe(true)
      expect(
        await database.recordFitnessThresholds({
          actorId,
          effectiveFrom: 2000,
          ...thresholds
        })
      ).toBe(false)
      expect(
        await database.recordFitnessThresholds({
          actorId,
          effectiveFrom: 3000,
          ...thresholds,
          functionalThresholdPower: 270
        })
      ).toBe(true)
      // A value dated before the history differs from nothing in effect then.
      expect(
        await database.recordFitnessThresholds({
          actorId,
          effectiveFrom: 500,
          ...thresholds,
          functionalThresholdPower: 230
        })
      ).toBe(true)
      // The same moment again replaces that entry.
      expect(
        await database.recordFitnessThresholds({
          actorId,
          effectiveFrom: 3000,
          ...thresholds,
          functionalThresholdPower: 275
        })
      ).toBe(true)

      expect(await database.getFitnessThresholdHistory({ actorId })).toEqual([
        { effectiveFrom: 500, ...thresholds, functionalThresholdPower: 230 },
        { effectiveFrom: 1000, ...thresholds },
        { effectiveFrom: 3000, ...thresholds, functionalThresholdPower: 275 }
      ])
    })

    it('keeps the values a first dated save replaces, from the epoch on', async () => {
      const actorId = await createActor(database)
      const before = {
        functionalThresholdPower: 250,
        maxHeartRate: 186,
        restingHeartRate: null
      }
      expect(
        await database.recordFitnessThresholds({
          actorId,
          effectiveFrom: 5000,
          ...before,
          functionalThresholdPower: 270,
          previous: before
        })
      ).toBe(true)
      expect(await database.getFitnessThresholdHistory({ actorId })).toEqual([
        { effectiveFrom: 0, ...before },
        { effectiveFrom: 5000, ...before, functionalThresholdPower: 270 }
      ])
    })

    it('writes nothing for a first save that keeps the values, or has none', async () => {
      const kept = await createActor(database)
      const values = {
        functionalThresholdPower: 250,
        maxHeartRate: 186,
        restingHeartRate: 52
      }
      expect(
        await database.recordFitnessThresholds({
          actorId: kept,
          effectiveFrom: 5000,
          ...values,
          previous: values
        })
      ).toBe(false)
      expect(
        await database.getFitnessThresholdHistory({ actorId: kept })
      ).toEqual([])

      const empty = await createActor(database)
      const none = {
        functionalThresholdPower: null,
        maxHeartRate: null,
        restingHeartRate: null
      }
      expect(
        await database.recordFitnessThresholds({
          actorId: empty,
          effectiveFrom: 5000,
          ...none,
          previous: null
        })
      ).toBe(false)
      expect(
        await database.getFitnessThresholdHistory({ actorId: empty })
      ).toEqual([])
    })

    describe('past values', () => {
      const values = {
        functionalThresholdPower: 250,
        maxHeartRate: 186,
        restingHeartRate: 52
      }

      it('records the settings from now before the first past value', async () => {
        const actorId = await createActor(database)
        const result = await database.savePastFitnessThresholds({
          actorId,
          effectiveFrom: 1000,
          ...values,
          functionalThresholdPower: 230,
          current: values,
          now: 9000
        })
        expect(result).toMatchObject({
          ok: true,
          entry: { effectiveFrom: 1000, source: 'manual' }
        })

        const entries = await database.getFitnessThresholdHistoryEntries({
          actorId
        })
        expect(entries).toEqual([
          {
            id: expect.any(String),
            effectiveFrom: 1000,
            ...values,
            functionalThresholdPower: 230,
            source: 'manual'
          },
          {
            id: expect.any(String),
            effectiveFrom: 9000,
            ...values,
            source: 'settings'
          }
        ])
        // The training load reads both the same way.
        expect(await database.getFitnessThresholdHistory({ actorId })).toEqual(
          entries.map(({ id: _id, source: _source, ...rest }) => rest)
        )
      })

      it('records empty settings too, so the past value never becomes the one in use', async () => {
        const actorId = await createActor(database)
        await database.savePastFitnessThresholds({
          actorId,
          effectiveFrom: 1000,
          ...values,
          current: null,
          now: 9000
        })
        const entries = await database.getFitnessThresholdHistoryEntries({
          actorId
        })
        expect(entries.map((entry) => entry.effectiveFrom)).toEqual([
          1000, 9000
        ])
        expect(entries[1]).toMatchObject({
          functionalThresholdPower: null,
          maxHeartRate: null,
          restingHeartRate: null
        })
      })

      it('refuses a first value from now on and writes nothing', async () => {
        const actorId = await createActor(database)
        expect(
          await database.savePastFitnessThresholds({
            actorId,
            effectiveFrom: 9000,
            ...values,
            current: values,
            now: 9000
          })
        ).toEqual({ ok: false, error: 'not_before_current' })
        expect(
          await database.getFitnessThresholdHistoryEntries({ actorId })
        ).toEqual([])
      })

      it('edits and removes a past entry but never the one in use', async () => {
        const actorId = await createActor(database)
        await database.recordFitnessThresholds({
          actorId,
          effectiveFrom: 5000,
          ...values,
          previous: { ...values, functionalThresholdPower: 240 }
        })
        const [epoch, inUse] = await database.getFitnessThresholdHistoryEntries(
          { actorId }
        )
        expect(epoch).toMatchObject({ effectiveFrom: 0, source: 'settings' })

        expect(
          await database.savePastFitnessThresholds({
            actorId,
            id: epoch.id,
            effectiveFrom: 2000,
            ...values,
            functionalThresholdPower: 235,
            current: values,
            now: 9000
          })
        ).toEqual({
          ok: true,
          entry: {
            id: epoch.id,
            effectiveFrom: 2000,
            ...values,
            functionalThresholdPower: 235,
            source: 'manual'
          }
        })

        expect(
          await database.savePastFitnessThresholds({
            actorId,
            id: inUse.id,
            effectiveFrom: 1000,
            ...values,
            current: values,
            now: 9000
          })
        ).toEqual({ ok: false, error: 'in_use' })
        expect(
          await database.deleteFitnessThresholds({ actorId, id: inUse.id })
        ).toEqual({ ok: false, error: 'in_use' })

        expect(
          await database.deleteFitnessThresholds({ actorId, id: epoch.id })
        ).toEqual({ ok: true })
        expect(
          await database.getFitnessThresholdHistoryEntries({ actorId })
        ).toEqual([inUse])
      })

      it('refuses a date on or after the one in use, or one another entry has', async () => {
        const actorId = await createActor(database)
        await database.recordFitnessThresholds({
          actorId,
          effectiveFrom: 5000,
          ...values,
          previous: { ...values, functionalThresholdPower: 240 }
        })
        const save = (effectiveFrom: number, id?: string) =>
          database.savePastFitnessThresholds({
            actorId,
            id,
            effectiveFrom,
            ...values,
            current: values,
            now: 9000
          })

        expect(await save(5000)).toEqual({
          ok: false,
          error: 'not_before_current'
        })
        expect(await save(6000)).toEqual({
          ok: false,
          error: 'not_before_current'
        })
        expect(await save(0)).toEqual({ ok: false, error: 'date_taken' })

        const added = await save(3000)
        if (!added.ok) throw new Error('expected the past value to save')
        // Keeping its own date is not a clash.
        expect(await save(3000, added.entry.id)).toMatchObject({ ok: true })
        expect(await save(0, added.entry.id)).toEqual({
          ok: false,
          error: 'date_taken'
        })
      })

      it('answers date_taken, not an error, when another save takes the instant after the check', async () => {
        const actorId = await createActor(database)
        await database.recordFitnessThresholds({
          actorId,
          effectiveFrom: 5000,
          ...values,
          previous: { ...values, functionalThresholdPower: 240 }
        })
        const params = {
          actorId,
          effectiveFrom: 3000,
          ...values,
          current: values,
          now: 9000
        }
        await expect(
          database.savePastFitnessThresholds(params)
        ).resolves.toMatchObject({ ok: true })
        // The check does not see that save, as if it landed just after the
        // check ran: the unique index stops this one.
        const racing = withStaleFirstRead(
          testDb.db,
          'fitness_threshold_history',
          (rows) => rows.filter((row) => row.source !== 'manual')
        )

        await expect(
          fitnessTrainingLoadQueries.savePastFitnessThresholds(racing, params)
        ).resolves.toEqual({ ok: false, error: 'date_taken' })
        await expect(
          database.getFitnessThresholdHistoryEntries({ actorId })
        ).resolves.toHaveLength(3)
      })

      it('finds no entry of another actor', async () => {
        const owner = await createActor(database)
        const other = await createActor(database)
        await database.recordFitnessThresholds({
          actorId: owner,
          effectiveFrom: 5000,
          ...values,
          previous: { ...values, functionalThresholdPower: 240 }
        })
        const [epoch] = await database.getFitnessThresholdHistoryEntries({
          actorId: owner
        })

        expect(
          await database.deleteFitnessThresholds({
            actorId: other,
            id: epoch.id
          })
        ).toEqual({ ok: false, error: 'not_found' })
        expect(
          await database.savePastFitnessThresholds({
            actorId: other,
            id: epoch.id,
            effectiveFrom: 1000,
            ...values,
            current: values,
            now: 9000
          })
        ).toEqual({ ok: false, error: 'not_found' })
        // Asking with an id records nothing for the other actor either.
        expect(
          await database.getFitnessThresholdHistoryEntries({ actorId: other })
        ).toEqual([])
        expect(
          await database.getFitnessThresholdHistoryEntries({ actorId: owner })
        ).toHaveLength(2)
      })
    })
  })
})

describe('parseHeartRateHistogram', () => {
  it.each([
    [
      '[[140,30],[141,2.5]]',
      [
        [140, 30],
        [141, 2.5]
      ]
    ],
    ['[]', null],
    ['[[140]]', null],
    ['[[140,"30"]]', null],
    ['{}', null],
    ['not json', null],
    [null, null]
  ])('reads %s as %o', (value, expected) => {
    expect(parseHeartRateHistogram(value)).toEqual(expected)
  })
})
