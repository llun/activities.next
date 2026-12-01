import { sql } from 'kysely'

import {
  databaseBeforeAll,
  getTestDatabaseTable,
  getTestDatabaseWithInstance
} from '@/lib/database/testUtils'
import { isUniqueConstraintError } from '@/lib/database/utils/isUniqueConstraintError'
import type { PlannedRouteDocument } from '@/lib/fitness/plannedRoute/types'
import { seedDatabase } from '@/lib/stub/database'
import { DatabaseSeed } from '@/lib/stub/scenarios/database'
import { logger } from '@/lib/utils/logger'

import { fitnessPlannedRouteQueries } from './queries'

const route: PlannedRouteDocument = {
  version: 1,
  waypoints: [
    { lat: 13.75, lng: 100.5 },
    { lat: 13.76, lng: 100.51 }
  ],
  legs: [{ kind: 'snapped', line: '_p~iF~ps|U_ulLnnqC', elevation: [3, 4] }]
}

const base = {
  name: 'Loop',
  sport: 'ride',
  distanceMeters: 1234.5,
  previewPolyline: '_p~iF~ps|U',
  route
}

const at = (minutes: number) => new Date(Date.UTC(2026, 0, 1, 0, minutes))

describe('FitnessPlannedRouteDatabase', () => {
  const { actors } = DatabaseSeed
  const table = getTestDatabaseTable()
  const owner = actors.primary.id
  const other = actors.replyAuthor.id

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

    it('round-trips the document and leaves optional fields undefined', async () => {
      const created = await database.createFitnessPlannedRoute({
        actorId: owner,
        ...base,
        currentTime: at(0)
      })
      expect(created).toMatchObject({
        actorId: owner,
        name: 'Loop',
        sport: 'ride',
        distanceMeters: 1234.5,
        route,
        createdAt: at(0).getTime(),
        updatedAt: at(0).getTime()
      })
      expect(created.description).toBeUndefined()
      expect(created.elevationGainMeters).toBeUndefined()
      expect(created.shareToken).toBeUndefined()

      const fetched = await database.getFitnessPlannedRoute({
        id: created.id,
        actorId: owner
      })
      expect(fetched).toEqual(created)
    })

    it('hides the route from another actor for every owner-scoped call', async () => {
      const created = await database.createFitnessPlannedRoute({
        actorId: owner,
        ...base,
        name: 'Private',
        currentTime: at(1)
      })
      const scope = { id: created.id, actorId: other }

      expect(await database.getFitnessPlannedRoute(scope)).toBeNull()
      expect(
        await database.updateFitnessPlannedRoute({ ...scope, name: 'Hacked' })
      ).toBeNull()
      expect(await database.deleteFitnessPlannedRoute(scope)).toBe(false)
      expect(
        await database.setFitnessPlannedRouteShareToken({
          ...scope,
          shareToken: 'stolen'
        })
      ).toBe(false)
      expect(await database.clearFitnessPlannedRouteShareToken(scope)).toBe(
        false
      )

      expect(
        await database.getFitnessPlannedRoute({
          id: created.id,
          actorId: owner
        })
      ).toEqual(created)
    })

    describe('list and count', () => {
      it('lists summaries without the route, newest update first', async () => {
        const actorId = actors.pollAuthor.id
        const first = await database.createFitnessPlannedRoute({
          actorId,
          ...base,
          name: 'first',
          currentTime: at(10)
        })
        const second = await database.createFitnessPlannedRoute({
          actorId,
          ...base,
          name: 'second',
          currentTime: at(20)
        })
        const third = await database.createFitnessPlannedRoute({
          actorId,
          ...base,
          name: 'third',
          currentTime: at(30)
        })
        await database.updateFitnessPlannedRoute({
          id: first.id,
          actorId,
          currentTime: at(40)
        })

        const all = await database.getFitnessPlannedRoutesByActor({ actorId })
        expect(all.map((item) => item.id)).toEqual([
          first.id,
          third.id,
          second.id
        ])
        for (const item of all) expect(item).not.toHaveProperty('route')

        expect(await database.countFitnessPlannedRoutes({ actorId })).toBe(3)
      })

      it('orders routes updated at the same moment by id, so the order is stable', async () => {
        const actorId = actors.extra.id
        const created = await Promise.all(
          ['a', 'b', 'c', 'd', 'e'].map((name) =>
            database.createFitnessPlannedRoute({
              actorId,
              ...base,
              name,
              currentTime: at(90)
            })
          )
        )

        const listed = await database.getFitnessPlannedRoutesByActor({
          actorId
        })
        expect(listed.map((item) => item.id)).toEqual(
          created
            .map((item) => item.id)
            .sort()
            .reverse()
        )
      })

      it('lists every route of an actor holding more than two hundred', async () => {
        const actorId = actors.followRequester.id
        for (let index = 0; index < 201; index += 1) {
          await database.createFitnessPlannedRoute({
            actorId,
            ...base,
            name: `route ${index}`
          })
        }

        expect(
          await database.getFitnessPlannedRoutesByActor({ actorId })
        ).toHaveLength(201)
      })

      it('lets one of five creates in flight together take the last place', async () => {
        // Whatever this actor already holds, one more is allowed.
        const actorId = other
        const maxRoutes =
          (await database.countFitnessPlannedRoutes({ actorId })) + 1

        const results = await Promise.all(
          Array.from({ length: 5 }, (_, index) =>
            database.createFitnessPlannedRouteWithinLimit({
              actorId,
              ...base,
              name: `racer ${index}`,
              maxRoutes
            })
          )
        )

        expect(results.filter(Boolean)).toHaveLength(1)
        expect(await database.countFitnessPlannedRoutes({ actorId })).toBe(
          maxRoutes
        )
        expect(
          await database.createFitnessPlannedRouteWithinLimit({
            actorId,
            ...base,
            maxRoutes
          })
        ).toBeNull()
      })

      it('counts zero for an actor with no routes', async () => {
        expect(
          await database.countFitnessPlannedRoutes({
            actorId: actors.empty.id
          })
        ).toBe(0)
      })
    })

    describe('updateFitnessPlannedRoute', () => {
      it('applies only the present keys and bumps updatedAt', async () => {
        const created = await database.createFitnessPlannedRoute({
          actorId: owner,
          ...base,
          description: 'hills',
          elevationGainMeters: 50,
          elevationLossMeters: 40,
          currentTime: at(50)
        })
        const newRoute: PlannedRouteDocument = { ...route, legs: [] }

        const updated = await database.updateFitnessPlannedRoute({
          id: created.id,
          actorId: owner,
          name: 'Renamed',
          route: newRoute,
          currentTime: at(55)
        })
        expect(updated).toMatchObject({
          name: 'Renamed',
          description: 'hills',
          elevationGainMeters: 50,
          elevationLossMeters: 40,
          distanceMeters: 1234.5,
          route: newRoute,
          createdAt: at(50).getTime(),
          updatedAt: at(55).getTime()
        })

        const cleared = await database.updateFitnessPlannedRoute({
          id: created.id,
          actorId: owner,
          description: null,
          elevationGainMeters: null,
          elevationLossMeters: null,
          currentTime: at(56)
        })
        expect(cleared?.description).toBeUndefined()
        expect(cleared?.elevationGainMeters).toBeUndefined()
        expect(cleared?.elevationLossMeters).toBeUndefined()
        expect(cleared?.route).toEqual(newRoute)
      })

      it('returns null for a missing id', async () => {
        expect(
          await database.updateFitnessPlannedRoute({
            id: 'missing',
            actorId: owner,
            name: 'x'
          })
        ).toBeNull()
      })
    })

    it('deletes the route for its owner and then cannot find it', async () => {
      const created = await database.createFitnessPlannedRoute({
        actorId: owner,
        ...base,
        currentTime: at(60)
      })
      const scope = { id: created.id, actorId: owner }
      expect(await database.deleteFitnessPlannedRoute(scope)).toBe(true)
      expect(await database.getFitnessPlannedRoute(scope)).toBeNull()
      expect(await database.deleteFitnessPlannedRoute(scope)).toBe(false)
    })

    describe('share token', () => {
      it('sets once, looks up by token, clears, and leaves updatedAt alone', async () => {
        const created = await database.createFitnessPlannedRoute({
          actorId: owner,
          ...base,
          currentTime: at(70)
        })
        const scope = { id: created.id, actorId: owner }

        expect(
          await database.setFitnessPlannedRouteShareToken({
            ...scope,
            shareToken: 'token-a'
          })
        ).toBe(true)
        expect(
          await database.setFitnessPlannedRouteShareToken({
            ...scope,
            shareToken: 'token-b'
          })
        ).toBe(false)

        const shared = await database.getFitnessPlannedRouteByShareToken({
          shareToken: 'token-a'
        })
        expect(shared).toMatchObject({
          id: created.id,
          shareToken: 'token-a',
          updatedAt: at(70).getTime()
        })
        expect(
          await database.getFitnessPlannedRouteByShareToken({
            shareToken: 'token-b'
          })
        ).toBeNull()

        expect(await database.clearFitnessPlannedRouteShareToken(scope)).toBe(
          true
        )
        expect(
          await database.getFitnessPlannedRouteByShareToken({
            shareToken: 'token-a'
          })
        ).toBeNull()
        const after = await database.getFitnessPlannedRoute(scope)
        expect(after?.shareToken).toBeUndefined()
        expect(after?.updatedAt).toBe(at(70).getTime())
      })

      it('finds nothing for an empty token', async () => {
        expect(
          await database.getFitnessPlannedRouteByShareToken({ shareToken: '' })
        ).toBeNull()
      })

      it('rejects the same token on a second route with a unique-constraint error', async () => {
        const one = await database.createFitnessPlannedRoute({
          actorId: owner,
          ...base,
          currentTime: at(80)
        })
        const two = await database.createFitnessPlannedRoute({
          actorId: owner,
          ...base,
          currentTime: at(81)
        })
        await database.setFitnessPlannedRouteShareToken({
          id: one.id,
          actorId: owner,
          shareToken: 'dup-token'
        })

        const error = await database
          .setFitnessPlannedRouteShareToken({
            id: two.id,
            actorId: owner,
            shareToken: 'dup-token'
          })
          .then(
            () => null,
            (caught: unknown) => caught
          )
        expect(error).not.toBeNull()
        expect(isUniqueConstraintError(error)).toBe(true)
      })
    })
  })
})

describe('FitnessPlannedRoute storage details', () => {
  const tools = getTestDatabaseWithInstance(true)
  const { database, db } = tools
  const actorId = 'https://planned-routes.test/users/rider'

  beforeAll(async () => {
    await tools.prepare()
    await database.migrate()
    await db
      .insertInto('actors')
      .values({ id: actorId, username: 'rider', domain: 'planned-routes.test' })
      .execute()
  })

  afterAll(async () => {
    await database.destroy()
  })

  it('reads a route column that is not a document as empty, and logs it', async () => {
    const logged = vi.spyOn(logger, 'error').mockImplementation(() => {})
    const created = await database.createFitnessPlannedRoute({
      actorId,
      ...base
    })
    const empty = { version: 1, waypoints: [], legs: [] }

    for (const text of ['not json', '[1,2]', '{"waypoints":1,"legs":[]}']) {
      await db
        .updateTable('fitness_planned_routes')
        .set({ route: text })
        .where('id', '=', created.id)
        .execute()
      const fetched = await database.getFitnessPlannedRoute({
        id: created.id,
        actorId
      })
      expect(fetched?.route).toEqual(empty)
    }

    expect(logged).toHaveBeenCalledTimes(3)
    expect(logged).toHaveBeenLastCalledWith({
      message: 'A planned route document is unreadable',
      routeId: created.id,
      err: expect.any(Error)
    })
    logged.mockRestore()
  })

  it('finds nothing for a token holding a NUL, without asking the database', async () => {
    // PostgreSQL refuses a NUL in a parameter, so the lookup must not send one.
    const untouched = new Proxy(
      {},
      {
        get: () => {
          throw new Error('the database was queried')
        }
      }
    ) as Parameters<
      typeof fitnessPlannedRouteQueries.getFitnessPlannedRouteByShareToken
    >[0]

    await expect(
      fitnessPlannedRouteQueries.getFitnessPlannedRouteByShareToken(untouched, {
        shareToken: 'abc\u0000def'
      })
    ).resolves.toBeNull()
  })

  it('removes an actor’s routes when the actor row is deleted', async () => {
    // SQLite leaves foreign keys off; the pool holds one connection so the
    // pragma stays on for this isolated database. PostgreSQL always enforces.
    if (process.env.TEST_DATABASE_TYPE !== 'pg') {
      await sql`PRAGMA foreign_keys = ON`.execute(db)
    }
    // An actor of its own: the other tests here keep using the shared one,
    // whichever order they run in.
    const leaving = 'https://planned-routes.test/users/leaving'
    await db
      .insertInto('actors')
      .values({
        id: leaving,
        username: 'leaving',
        domain: 'planned-routes.test'
      })
      .execute()
    const created = await database.createFitnessPlannedRoute({
      actorId: leaving,
      ...base
    })

    await db.deleteFrom('actors').where('id', '=', leaving).execute()

    expect(
      await database.getFitnessPlannedRoute({
        id: created.id,
        actorId: leaving
      })
    ).toBeNull()
    expect(await database.countFitnessPlannedRoutes({ actorId: leaving })).toBe(
      0
    )
  })
})
