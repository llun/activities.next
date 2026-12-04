import { NextRequest } from 'next/server'

import { getTestSQLDatabaseWithInstance } from '@/lib/database/testUtils'
import { markBlueskyNotificationsSeen } from '@/lib/services/bluesky/notificationsSeen'
import { seedDatabase } from '@/lib/stub/database'
import { ACTOR1_ID, seedActor1 } from '@/lib/stub/seed/actor1'
import { ACTOR2_ID, seedActor2 } from '@/lib/stub/seed/actor2'
import {
  type Notification,
  NotificationType
} from '@/lib/types/database/operations'
import { getMaxTimeOrderedIdForMs, isPublicId } from '@/lib/utils/publicId'

import { GET, POST } from './route'

const { afterCallbacks } = vi.hoisted(() => ({
  afterCallbacks: [] as Array<() => unknown>
}))

vi.mock('next/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next/server')>()
  return {
    ...actual,
    after: (callback: () => unknown) => {
      afterCallbacks.push(callback)
    }
  }
})

vi.mock('@/lib/services/bluesky/notificationsSeen', () => ({
  markBlueskyNotificationsSeen: vi.fn()
}))

const mockGetServerSession = vi.fn()
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockGetServerSession()
}))

let mockDatabase:
  ReturnType<typeof getTestSQLDatabaseWithInstance>['database'] | null = null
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
    secretPhase: 'test-secret'
  })
}))

describe('/api/v1/markers', () => {
  const { database, db } = getTestSQLDatabaseWithInstance()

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
    afterCallbacks.splice(0)
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor1.email }
    })
    await db.deleteFrom('markers').execute()
    await database.deleteBlueskyAccount({ actorId: ACTOR1_ID })
  })

  it('GET returns an empty object when nothing is set', async () => {
    const response = await GET(
      new NextRequest(
        'https://llun.test/api/v1/markers?timeline[]=home&timeline[]=notifications'
      ),
      { params: Promise.resolve({}) }
    )
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({})
  })

  it('POST accepts form-encoded body and upserts the marker', async () => {
    const formResponse = await POST(
      new NextRequest('https://llun.test/api/v1/markers', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          origin: 'https://llun.test'
        },
        body: new URLSearchParams({ 'home[last_read_id]': '9999' })
      }),
      { params: Promise.resolve({}) }
    )
    expect(formResponse.status).toBe(200)
    const formPosted = await formResponse.json()
    expect(formPosted.home).toEqual(
      expect.objectContaining({ last_read_id: '9999' })
    )
  })

  it('POST upserts and GET reads back the marker', async () => {
    const postResponse = await POST(
      new NextRequest('https://llun.test/api/v1/markers', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://llun.test'
        },
        body: JSON.stringify({ home: { last_read_id: '4321' } })
      }),
      { params: Promise.resolve({}) }
    )
    expect(postResponse.status).toBe(200)
    const posted = await postResponse.json()
    expect(posted.home).toEqual(
      expect.objectContaining({ last_read_id: '4321', version: 1 })
    )

    const getResponse = await GET(
      new NextRequest('https://llun.test/api/v1/markers?timeline[]=home'),
      { params: Promise.resolve({}) }
    )
    const fetched = await getResponse.json()
    expect(fetched.home.last_read_id).toBe('4321')
  })

  it('POST writes both home and notifications in one call', async () => {
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor2.email }
    })
    const notification = await database.createNotification({
      actorId: ACTOR2_ID,
      type: NotificationType.enum.follow,
      sourceActorId: ACTOR1_ID
    })
    const response = await POST(
      new NextRequest('https://llun.test/api/v1/markers', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://llun.test'
        },
        body: JSON.stringify({
          home: { last_read_id: 'H1' },
          notifications: { last_read_id: notification.id }
        })
      }),
      { params: Promise.resolve({}) }
    )
    expect(response.status).toBe(200)
    const data = await response.json()
    expect(data.home.last_read_id).toBe('H1')
    expect(data.notifications.last_read_id).toBe(notification.id)
  })

  describe('notifications marker guard', () => {
    const postNotificationsMarker = (lastReadId: string) =>
      POST(
        new NextRequest('https://llun.test/api/v1/markers', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: 'https://llun.test'
          },
          body: JSON.stringify({
            notifications: { last_read_id: lastReadId }
          })
        }),
        { params: Promise.resolve({}) }
      )

    // A v4 id that names no notification: what a client still holding ids
    // cached before notification ids became time-ordered would send.
    const staleId = '5f0c2a54-3d55-4e57-9d3c-0b8e7f6a1c2d'

    it('accepts a time-ordered (UUIDv7) id', async () => {
      const id = '019a0000-0000-7000-8000-000000000001'
      const response = await postNotificationsMarker(id)
      expect(response.status).toBe(200)
      expect((await response.json()).notifications.last_read_id).toBe(id)
    })

    it('accepts a form-encoded notifications[last_read_id]', async () => {
      const id = '019a0000-0000-7000-8000-000000000003'
      const response = await POST(
        new NextRequest('https://llun.test/api/v1/markers', {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            origin: 'https://llun.test'
          },
          body: new URLSearchParams({ 'notifications[last_read_id]': id })
        }),
        { params: Promise.resolve({}) }
      )
      expect(response.status).toBe(200)
      expect((await response.json()).notifications).toEqual(
        expect.objectContaining({ last_read_id: id })
      )
    })

    it('stores an uppercased UUIDv7 in lowercase', async () => {
      const id = '019A0000-0000-7000-8000-00000000000A'
      const response = await postNotificationsMarker(id)
      expect((await response.json()).notifications.last_read_id).toBe(
        id.toLowerCase()
      )
    })

    it('stores an epoch-ms most_recent_notification_id as the newest v7 id of that millisecond', async () => {
      // Phanpy posts `'' + most_recent_notification_id`, which this server
      // emits as the group's newest createdAt in epoch ms.
      const createdAt = Date.UTC(2026, 9, 9, 12, 0, 0, 123)
      const response = await postNotificationsMarker(String(createdAt))

      const expected = getMaxTimeOrderedIdForMs(createdAt)
      expect(expected).toBe('01a12088-d27b-7fff-bfff-ffffffffffff')
      expect(isPublicId(expected)).toBe(true)
      expect((await response.json()).notifications.last_read_id).toBe(expected)
    })

    it('rejects an all-digit value that is not a plausible epoch ms', async () => {
      const response = await postNotificationsMarker('9999')
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({})
    })

    it('keeps the stored marker for an epoch-ms value beyond the future bound', async () => {
      const kept = '019a0000-0000-7000-8000-000000000004'
      await postNotificationsMarker(kept)

      const response = await postNotificationsMarker(
        String(Date.now() + 2 * 86400000)
      )

      expect(response.status).toBe(200)
      const [stored] = await database.getMarkers({
        actorId: ACTOR1_ID,
        timelines: ['notifications']
      })
      expect(stored).toMatchObject({ lastReadId: kept, version: 1 })
    })

    it("accepts a non-v7 id naming one of the caller's own notifications", async () => {
      // A v4 row the previous build wrote and nothing has rewritten yet.
      const id = 'c0ffee00-0000-4000-8000-000000000000'
      await db
        .insertInto('notifications')
        .values({
          id,
          actorId: ACTOR1_ID,
          type: NotificationType.enum.follow,
          sourceActorId: ACTOR2_ID
        })
        .execute()

      const response = await postNotificationsMarker(id)
      expect((await response.json()).notifications.last_read_id).toBe(id)
    })

    it('keeps the stored marker when given a stale id, without an error', async () => {
      const kept = '019a0000-0000-7000-8000-000000000002'
      await postNotificationsMarker(kept)

      const response = await postNotificationsMarker(staleId)

      expect(response.status).toBe(200)
      const posted = await response.json()
      expect(posted.notifications).toEqual(
        expect.objectContaining({ last_read_id: kept, version: 1 })
      )
      const [stored] = await database.getMarkers({
        actorId: ACTOR1_ID,
        timelines: ['notifications']
      })
      expect(stored).toMatchObject({ lastReadId: kept, version: 1 })
    })

    it("does not accept another actor's notification id", async () => {
      const othersId = 'beef0000-0000-4000-8000-000000000000'
      await db
        .insertInto('notifications')
        .values({
          id: othersId,
          actorId: ACTOR2_ID,
          type: NotificationType.enum.follow,
          sourceActorId: ACTOR1_ID
        })
        .execute()

      const response = await postNotificationsMarker(othersId)

      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({})
      await expect(
        database.getMarkers({
          actorId: ACTOR1_ID,
          timelines: ['notifications']
        })
      ).resolves.toEqual([])
    })
  })

  describe('Bluesky unread count', () => {
    const postNotificationsMarker = (lastReadId: string) =>
      POST(
        new NextRequest('https://llun.test/api/v1/markers', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: 'https://llun.test'
          },
          body: JSON.stringify({
            notifications: { last_read_id: lastReadId }
          })
        }),
        { params: Promise.resolve({}) }
      )

    const runAfter = async () => {
      for (const callback of afterCallbacks.splice(0)) await callback()
    }

    const linkBluesky = () =>
      database.saveBlueskyAccount({
        actorId: ACTOR1_ID,
        did: 'did:plc:reader',
        handle: 'reader.bsky.social',
        pdsUrl: 'https://pds.example.net/',
        authType: 'app_password',
        domainHandle: false
      })

    it('calls the helper when the notifications marker moves for a linked actor', async () => {
      await linkBluesky()
      const id = '019a0000-0000-7000-8000-000000000010'

      await postNotificationsMarker(id)
      // Only after the response.
      expect(markBlueskyNotificationsSeen).not.toHaveBeenCalled()
      await runAfter()

      expect(markBlueskyNotificationsSeen).toHaveBeenCalledTimes(1)
      const [, actorArg, isRead] = vi.mocked(markBlueskyNotificationsSeen).mock
        .calls[0]
      expect(actorArg.id).toBe(ACTOR1_ID)
      const row = (rowId: string, fields: Partial<Notification> = {}) =>
        ({
          id: rowId,
          isRead: false,
          filtered: false,
          ...fields
        }) as Notification
      expect(isRead(row('019a0000-0000-7000-8000-00000000000f'))).toBe(true)
      // The marker's own notification is read.
      expect(isRead(row(id))).toBe(true)
      expect(isRead(row('019a0000-0000-7000-8000-000000000011'))).toBe(false)
      // Read earlier, above the marker.
      expect(
        isRead(row('019a0000-0000-7000-8000-000000000011', { isRead: true }))
      ).toBe(true)
      // A filtered notification is not in the list the marker is about.
      expect(
        isRead(row('019a0000-0000-7000-8000-00000000000f', { filtered: true }))
      ).toBe(false)
    })

    it('does not call it when the marker moves back', async () => {
      await linkBluesky()
      await postNotificationsMarker('019a0000-0000-7000-8000-000000000020')
      await runAfter()
      await postNotificationsMarker('019a0000-0000-7000-8000-00000000001f')
      await runAfter()

      expect(markBlueskyNotificationsSeen).toHaveBeenCalledTimes(1)
    })

    it('compares with a stored marker in upper case as the same id', async () => {
      await linkBluesky()
      await database.upsertMarker({
        actorId: ACTOR1_ID,
        timeline: 'notifications',
        lastReadId: '019B0000-0000-7000-8000-000000000020'
      })

      await postNotificationsMarker('019a0000-0000-7000-8000-000000000010')
      await runAfter()

      expect(markBlueskyNotificationsSeen).not.toHaveBeenCalled()
    })

    it('does not call it for a legacy notification id kept as the marker', async () => {
      await linkBluesky()
      const legacy = await database.createNotification({
        actorId: ACTOR1_ID,
        type: NotificationType.enum.follow,
        sourceActorId: ACTOR2_ID
      })
      const legacyId = 'c0ffee00-0000-4000-8000-0000000000aa'
      await db
        .updateTable('notifications')
        .set({ id: legacyId })
        .where('id', '=', legacy.id)
        .execute()

      await postNotificationsMarker(legacyId)
      await runAfter()

      expect(markBlueskyNotificationsSeen).not.toHaveBeenCalled()
    })

    it('does not call it when the marker does not move', async () => {
      await linkBluesky()
      const id = '019a0000-0000-7000-8000-000000000012'

      await postNotificationsMarker(id)
      await runAfter()
      await postNotificationsMarker(id)
      await runAfter()

      expect(markBlueskyNotificationsSeen).toHaveBeenCalledTimes(1)
    })

    it('does not call it for an actor without a link', async () => {
      await postNotificationsMarker('019a0000-0000-7000-8000-000000000013')
      await runAfter()

      expect(markBlueskyNotificationsSeen).not.toHaveBeenCalled()
    })
  })

  it('GET ignores invalid timeline values', async () => {
    const response = await GET(
      new NextRequest('https://llun.test/api/v1/markers?timeline[]=garbage'),
      { params: Promise.resolve({}) }
    )
    expect(response.status).toBe(200)
    const data = await response.json()
    expect(data).toEqual({})
  })

  it('GET accepts bare timeline param (no brackets)', async () => {
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor2.email }
    })
    await POST(
      new NextRequest('https://llun.test/api/v1/markers', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://llun.test'
        },
        body: JSON.stringify({ home: { last_read_id: 'Z' } })
      }),
      { params: Promise.resolve({}) }
    )
    const response = await GET(
      new NextRequest('https://llun.test/api/v1/markers?timeline=home'),
      { params: Promise.resolve({}) }
    )
    expect(response.status).toBe(200)
    const data = await response.json()
    expect(data.home.last_read_id).toBe('Z')
  })

  it('GET without timeline[] returns empty object even when markers exist', async () => {
    // First POST a marker so one exists for this actor
    await POST(
      new NextRequest('https://llun.test/api/v1/markers', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://llun.test'
        },
        body: JSON.stringify({ home: { last_read_id: 'X1' } })
      }),
      { params: Promise.resolve({}) }
    )
    // GET with no timeline[] param must return {}
    const response = await GET(
      new NextRequest('https://llun.test/api/v1/markers'),
      { params: Promise.resolve({}) }
    )
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({})
  })

  it('POST with malformed JSON body returns 400', async () => {
    const response = await POST(
      new NextRequest('https://llun.test/api/v1/markers', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://llun.test'
        },
        body: 'not json'
      }),
      { params: Promise.resolve({}) }
    )
    expect(response.status).toBe(400)
  })

  it('POST with empty body returns 200 and empty object', async () => {
    const response = await POST(
      new NextRequest('https://llun.test/api/v1/markers', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://llun.test'
        },
        body: ''
      }),
      { params: Promise.resolve({}) }
    )
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({})
  })

  it('POST rejects an oversized last_read_id with 422 and stores nothing', async () => {
    const response = await POST(
      new NextRequest('https://llun.test/api/v1/markers', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://llun.test'
        },
        body: JSON.stringify({ home: { last_read_id: 'x'.repeat(5000) } })
      }),
      { params: Promise.resolve({}) }
    )
    expect(response.status).toBe(422)
    expect(await db.selectFrom('markers').select('id').execute()).toHaveLength(
      0
    )
  })

  it('POST rejects a body over the size cap with 413 before parsing it', async () => {
    const response = await POST(
      new NextRequest('https://llun.test/api/v1/markers', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://llun.test'
        },
        body: JSON.stringify({ home: { last_read_id: 'x'.repeat(200_000) } })
      }),
      { params: Promise.resolve({}) }
    )
    expect(response.status).toBe(413)
  })

  it('POST accepts a multipart body', async () => {
    const form = new FormData()
    form.set('home[last_read_id]', 'MP1')
    const response = await POST(
      new NextRequest('https://llun.test/api/v1/markers', {
        method: 'POST',
        headers: { origin: 'https://llun.test' },
        body: form
      }),
      { params: Promise.resolve({}) }
    )
    expect(response.status).toBe(200)
    expect((await response.json()).home.last_read_id).toBe('MP1')
  })
})
