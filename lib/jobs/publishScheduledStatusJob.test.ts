import fetchMock, { enableFetchMocks } from 'jest-fetch-mock'

import { StatusPublishFailedError } from '@/lib/database/domains/idempotency/types'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { seedIdempotencyKey } from '@/lib/database/testing/idempotencyTestHelpers'
import { publishScheduledStatusJob } from '@/lib/jobs/publishScheduledStatusJob'
import { getQueue } from '@/lib/services/queue'
import { mockRequests } from '@/lib/stub/activities'
import { seedDatabase } from '@/lib/stub/database'
import { seedActor1 } from '@/lib/stub/seed/actor1'
import { ACTOR2_ID } from '@/lib/stub/seed/actor2'
import { ACTOR3_ID } from '@/lib/stub/seed/actor3'
import { Actor } from '@/lib/types/domain/actor'
import { Status, StatusPoll } from '@/lib/types/domain/status'
import { ScheduledStatusParams } from '@/lib/types/mastodon/scheduledStatus'
import { getHashFromString } from '@/lib/utils/getHashFromString'
import { generatePublicId } from '@/lib/utils/publicId'
import { urlToId } from '@/lib/utils/urlToId'

import { PUBLISH_SCHEDULED_STATUS_JOB_NAME } from './names'

const hasText = (status: Status, text: string): boolean =>
  'text' in status &&
  typeof status.text === 'string' &&
  status.text.includes(text)

enableFetchMocks()

vi.mock('@/lib/services/queue', () => ({
  getQueue: vi.fn().mockReturnValue({
    publish: vi.fn().mockResolvedValue(undefined)
  })
}))

vi.mock('@/lib/services/timelines', () => ({
  addStatusToTimelines: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('@/lib/services/notifications/sendNotificationAlerts', () => ({
  sendNotificationAlerts: vi.fn()
}))

const baseParams = (
  overrides: Partial<ScheduledStatusParams> = {}
): ScheduledStatusParams => ({
  text: 'Scheduled post',
  poll: null,
  media_ids: null,
  sensitive: null,
  spoiler_text: null,
  visibility: 'public',
  in_reply_to_id: null,
  language: null,
  application_id: null,
  scheduled_at: null,
  idempotency: null,
  with_rate_limit: false,
  ...overrides
})

describe('publishScheduledStatusJob', () => {
  const { database, db, prepare } = createTestDatabase()
  let actor1: Actor

  beforeAll(async () => {
    await prepare()
    await database.migrate()
    await seedDatabase(database)
    actor1 = (await database.getActorFromUsername({
      username: seedActor1.username,
      domain: seedActor1.domain
    })) as Actor
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    fetchMock.resetMocks()
    mockRequests(fetchMock)
  })

  it('publishes a due scheduled status and removes the scheduled row', async () => {
    const text = `Due scheduled note ${Date.now()}`
    const scheduled = await database.createScheduledStatus({
      actorId: actor1.id,
      scheduledAt: Date.now() - 1_000,
      params: baseParams({ text, visibility: 'unlisted' })
    })

    await publishScheduledStatusJob(database, {
      id: 'job-due',
      name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
      data: { scheduledStatusId: scheduled.id }
    })

    const statuses = await database.getActorStatuses({ actorId: actor1.id })
    const published = statuses.find((status) => hasText(status, text))
    expect(published).toBeDefined()
    expect(published?.actorId).toBe(actor1.id)

    const row = await database.getScheduledStatusById({ id: scheduled.id })
    expect(row).toBeNull()
  })

  it.each([
    ['post', null],
    [
      'poll',
      {
        options: ['a', 'b'],
        expires_in: 3600,
        multiple: false,
        hide_totals: false
      }
    ]
  ])(
    'gives a scheduled %s the author’s default for who can quote it',
    async (kind, poll) => {
      const text = `Scheduled ${kind}, quotable by no one ${Date.now()}`
      await database.updateActor({
        actorId: actor1.id,
        defaultQuotePolicy: 'nobody'
      })
      try {
        const scheduled = await database.createScheduledStatus({
          actorId: actor1.id,
          scheduledAt: Date.now() - 1_000,
          params: baseParams({ text, poll })
        })

        await publishScheduledStatusJob(database, {
          id: 'job-quote-policy',
          name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
          data: { scheduledStatusId: scheduled.id }
        })

        const statuses = await database.getActorStatuses({ actorId: actor1.id })
        expect(statuses.find((status) => hasText(status, text))).toMatchObject({
          quoteApprovalPolicy: 'nobody'
        })
      } finally {
        await database.updateActor({
          actorId: actor1.id,
          defaultQuotePolicy: 'public'
        })
      }
    }
  )

  it('publishes a due scheduled poll and removes the scheduled row', async () => {
    const text = `Due scheduled poll ${Date.now()}`
    const options = ['Red', 'Green', 'Blue']
    const scheduled = await database.createScheduledStatus({
      actorId: actor1.id,
      scheduledAt: Date.now() - 1_000,
      params: baseParams({
        text,
        poll: {
          options,
          expires_in: 3600,
          multiple: false,
          hide_totals: false
        }
      })
    })

    await publishScheduledStatusJob(database, {
      id: 'job-poll',
      name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
      data: { scheduledStatusId: scheduled.id }
    })

    const statuses = await database.getActorStatuses({ actorId: actor1.id })
    const published = statuses.find((status) => hasText(status, text))
    expect(published).toBeDefined()
    expect(published?.type).toBe('Poll')
    const choices = (published as { choices: { title: string }[] }).choices
    expect(choices.map((choice) => choice.title)).toEqual(options)

    const row = await database.getScheduledStatusById({ id: scheduled.id })
    expect(row).toBeNull()
  })

  it('keeps a due scheduled status queued without publishing when its author has moved', async () => {
    const text = `Scheduled before the move ${Date.now()}`
    const scheduled = await database.createScheduledStatus({
      actorId: actor1.id,
      scheduledAt: Date.now() - 1_000,
      params: baseParams({ text })
    })
    await database.updateActor({ actorId: actor1.id, movedTo: ACTOR2_ID })
    try {
      await publishScheduledStatusJob(database, {
        id: 'job-moved',
        name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
        data: { scheduledStatusId: scheduled.id }
      })
    } finally {
      await database.updateActor({ actorId: actor1.id, movedTo: null })
    }

    const statuses = await database.getActorStatuses({ actorId: actor1.id })
    expect(statuses.find((status) => hasText(status, text))).toBeUndefined()
    expect(
      await database.getScheduledStatusById({ id: scheduled.id })
    ).toMatchObject({ id: scheduled.id, actorId: actor1.id })
    expect(
      await database.getScheduledStatuses({ actorId: actor1.id, limit: 100 })
    ).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: scheduled.id })])
    )
    expect(getQueue().publish).not.toHaveBeenCalled()
    await database.deleteScheduledStatus({
      id: scheduled.id,
      actorId: actor1.id
    })
  })

  it('keeps a due scheduled status while its author is read-only, and publishes it when that is over', async () => {
    const text = `Scheduled before the lapse ${Date.now()}`
    const scheduled = await database.createScheduledStatus({
      actorId: actor1.id,
      scheduledAt: Date.now() - 1_000,
      params: baseParams({ text })
    })
    const run = () =>
      publishScheduledStatusJob(database, {
        id: 'job-read-only',
        name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
        data: { scheduledStatusId: scheduled.id }
      })
    const countPublished = async () =>
      (await database.getActorStatuses({ actorId: actor1.id })).filter(
        (status) => hasText(status, text)
      ).length

    await database.saveBillingSubscription({
      accountId: actor1.account!.id,
      plan: 'domain',
      provider: 'stripe',
      status: 'canceled',
      lapsedAt: Date.now() - 20 * 24 * 60 * 60 * 1000
    })
    try {
      await run()
      await expect(countPublished()).resolves.toBe(0)
      await expect(
        database.getScheduledStatusById({ id: scheduled.id })
      ).resolves.toMatchObject({ id: scheduled.id })
    } finally {
      await db.deleteFrom('billing_subscriptions').execute()
    }
    await run()
    await expect(countPublished()).resolves.toBe(1)
  })

  it('re-enqueues an early moved delivery so it publishes after the redirect clears', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-25T12:00:00.000Z'))
    const text = 'Scheduled within the early delivery window'
    const scheduledAt = Date.now() + 30_000
    const scheduled = await database.createScheduledStatus({
      actorId: actor1.id,
      scheduledAt,
      params: baseParams({ text })
    })
    await database.updateActor({ actorId: actor1.id, movedTo: ACTOR2_ID })

    try {
      await publishScheduledStatusJob(database, {
        id: 'job-moved-early',
        name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
        data: { scheduledStatusId: scheduled.id, scheduledAt }
      })

      expect(
        await database.getScheduledStatusById({ id: scheduled.id })
      ).toMatchObject({ id: scheduled.id, scheduledAt })
      expect(
        (await database.getActorStatuses({ actorId: actor1.id })).some(
          (status) => hasText(status, text)
        )
      ).toBe(false)
      expect(getQueue().publish).toHaveBeenCalledTimes(1)
      const replacement = (getQueue().publish as jest.Mock).mock.calls[0][0]
      expect(replacement).toMatchObject({
        id: getHashFromString(`job-moved-early:${scheduledAt}:reenqueue`),
        name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
        data: { scheduledStatusId: scheduled.id, scheduledAt }
      })
      expect(replacement.delaySeconds).toBeGreaterThan(0)

      await database.updateActor({ actorId: actor1.id, movedTo: null })
      vi.setSystemTime(new Date(scheduledAt + 1_000))
      await publishScheduledStatusJob(database, replacement)

      expect(
        (await database.getActorStatuses({ actorId: actor1.id })).filter(
          (status) => hasText(status, text)
        )
      ).toHaveLength(1)
      await expect(
        database.getScheduledStatusById({ id: scheduled.id })
      ).resolves.toBeNull()
    } finally {
      await database.updateActor({ actorId: actor1.id, movedTo: null })
      await database.deleteScheduledStatus({
        id: scheduled.id,
        actorId: actor1.id
      })
      vi.useRealTimers()
    }
  })

  it('delays a moved delivery by at least one second when its due time is less than a second away', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-25T12:00:00.000Z'))
    const scheduledAt = Date.now() + 500
    const scheduled = await database.createScheduledStatus({
      actorId: actor1.id,
      scheduledAt,
      params: baseParams({ text: 'Moved near-due scheduled note' })
    })
    await database.updateActor({ actorId: actor1.id, movedTo: ACTOR2_ID })

    try {
      await publishScheduledStatusJob(database, {
        id: 'job-moved-near-due',
        name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
        data: { scheduledStatusId: scheduled.id, scheduledAt }
      })

      expect(getQueue().publish).toHaveBeenCalledTimes(1)
      expect((getQueue().publish as jest.Mock).mock.calls[0][0]).toMatchObject({
        delaySeconds: 1,
        data: { scheduledStatusId: scheduled.id, scheduledAt }
      })
      expect(
        await database.getScheduledStatusById({ id: scheduled.id })
      ).toMatchObject({ id: scheduled.id })
    } finally {
      await database.updateActor({ actorId: actor1.id, movedTo: null })
      await database.deleteScheduledStatus({
        id: scheduled.id,
        actorId: actor1.id
      })
      vi.useRealTimers()
    }
  })

  describe('in_reply_to_id resolution', () => {
    // Regression coverage for the pre-existing bug: the stored params carry
    // whatever id form the client originally posted, and
    // createNoteFromUserInput does an exact `where('id', …)` lookup with no
    // decoding of its own — so an unresolved colon-form/publicId
    // in_reply_to_id would silently publish as a non-reply.
    it.each([
      {
        description: 'colon form',
        toParam: (parentId: string) => urlToId(parentId)
      },
      {
        description: 'publicId form',
        toParam: async (parentId: string) => {
          const parent = await database.getStatus({ statusId: parentId })
          if (!parent?.publicId) {
            throw new Error('seeded parent status is missing a publicId')
          }
          return parent.publicId
        }
      }
    ])(
      'publishes as a reply when in_reply_to_id is stored in $description',
      async ({ toParam }) => {
        const parent = await database.createNote({
          id: `${actor1.id}/statuses/scheduled-reply-parent-${generatePublicId()}`,
          url: `${actor1.id}/statuses/scheduled-reply-parent-${generatePublicId()}`,
          actorId: actor1.id,
          text: 'parent post',
          to: ['https://www.w3.org/ns/activitystreams#Public'],
          cc: []
        })
        const inReplyToId = await toParam(parent.id)
        const text = `Scheduled reply ${Date.now()}`
        const scheduled = await database.createScheduledStatus({
          actorId: actor1.id,
          scheduledAt: Date.now() - 1_000,
          params: baseParams({ text, in_reply_to_id: inReplyToId })
        })

        await publishScheduledStatusJob(database, {
          id: `job-reply-${generatePublicId()}`,
          name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
          data: { scheduledStatusId: scheduled.id }
        })

        const statuses = await database.getActorStatuses({
          actorId: actor1.id
        })
        const published = statuses.find((status) => hasText(status, text))
        expect(published).toBeDefined()
        expect((published as { reply: string }).reply).toBe(parent.id)
      }
    )
  })

  it('carries poll hide_totals through to the published poll', async () => {
    const text = `Hidden totals scheduled poll ${Date.now()}`
    const scheduled = await database.createScheduledStatus({
      actorId: actor1.id,
      scheduledAt: Date.now() - 1_000,
      params: baseParams({
        text,
        poll: {
          options: ['Yes', 'No'],
          expires_in: 3600,
          multiple: false,
          hide_totals: true
        }
      })
    })

    await publishScheduledStatusJob(database, {
      id: 'job-poll-hide-totals',
      name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
      data: { scheduledStatusId: scheduled.id }
    })

    const statuses = await database.getActorStatuses({ actorId: actor1.id })
    const published = statuses.find((status) =>
      hasText(status, text)
    ) as StatusPoll
    expect(published.hideTotals).toBe(true)
  })

  it('drops the scheduled row without publishing when its Idempotency-Key belongs to a deleted status', async () => {
    const text = `Deleted-key scheduled note ${Date.now()}`
    const idempotency = `idem-${Date.now()}`
    const scheduled = await database.createScheduledStatus({
      actorId: actor1.id,
      scheduledAt: Date.now() - 1_000,
      params: baseParams({ text, idempotency })
    })
    const row = await database.getScheduledStatusById({ id: scheduled.id })
    // The key survives the deletion of the status it created, and matches
    // this job's content, so only the deleted status stops it.
    await seedIdempotencyKey(db, {
      actorId: actor1.id,
      key: idempotency,
      statusId: `${actor1.id}/statuses/already-deleted`,
      contentHash: getHashFromString(JSON.stringify(row!.params))
    })

    await publishScheduledStatusJob(database, {
      id: 'job-deleted-key',
      name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
      data: { scheduledStatusId: scheduled.id }
    })

    const after = await database.getActorStatuses({ actorId: actor1.id })
    expect(after.some((status) => hasText(status, text))).toBe(false)
    await expect(
      database.getScheduledStatusById({ id: scheduled.id })
    ).resolves.toBeNull()
  })

  it('publishes afresh instead of dropping the row when its key’s create is discarded during the lookup', async () => {
    const text = `Discarded-key scheduled note ${Date.now()}`
    const idempotency = `idem-discarded-${Date.now()}`
    const scheduled = await database.createScheduledStatus({
      actorId: actor1.id,
      scheduledAt: Date.now() - 1_000,
      params: baseParams({ text, idempotency })
    })
    const row = await database.getScheduledStatusById({ id: scheduled.id })
    // An overlapping delivery's create, still 'pending', with this job's key.
    const pendingId = `${actor1.id}/statuses/discarded-during-lookup`
    await database.createNoteWithResult({
      id: pendingId,
      url: pendingId,
      actorId: actor1.id,
      text,
      to: [],
      cc: [],
      idempotency: {
        key: idempotency,
        contentHash: getHashFromString(JSON.stringify(row!.params))
      }
    })
    // It is discarded after this job read the key, before it read the status.
    const getStatus = database.getStatus.bind(database)
    const getStatusSpy = vi
      .spyOn(database, 'getStatus')
      .mockImplementationOnce(async (params) => {
        await database.discardUnpublishedStatus({
          actorId: actor1.id,
          statusId: pendingId,
          idempotencyKey: idempotency
        })
        return getStatus(params)
      })

    try {
      await publishScheduledStatusJob(database, {
        id: 'job-discarded-key',
        name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
        data: { scheduledStatusId: scheduled.id }
      })
    } finally {
      getStatusSpy.mockRestore()
    }

    const after = await database.getActorStatuses({ actorId: actor1.id })
    const published = after.filter((status) => hasText(status, text))
    expect(published).toHaveLength(1)
    expect(published[0].id).not.toBe(pendingId)
    await expect(
      database.getScheduledStatusById({ id: scheduled.id })
    ).resolves.toBeNull()
  })

  it('keeps the row and fails the job when the post is saved but not sent, and the retry sends it', async () => {
    const text = `Publish-failed scheduled note ${Date.now()}`
    const scheduled = await database.createScheduledStatus({
      actorId: actor1.id,
      scheduledAt: Date.now() - 1_000,
      params: baseParams({ text })
    })
    const message = {
      id: 'job-publish-failed',
      name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
      data: { scheduledStatusId: scheduled.id }
    }
    const key = { actorId: actor1.id, key: `scheduled-${scheduled.id}` }
    vi.mocked(getQueue().publish).mockRejectedValueOnce(
      new Error('Queue unavailable')
    )

    await expect(
      publishScheduledStatusJob(database, message)
    ).rejects.toBeInstanceOf(StatusPublishFailedError)
    await expect(
      database.getScheduledStatusById({ id: scheduled.id })
    ).resolves.not.toBeNull()
    await expect(database.getIdempotencyKey(key)).resolves.toMatchObject({
      state: 'publish_failed'
    })

    await publishScheduledStatusJob(database, message)

    const after = await database.getActorStatuses({ actorId: actor1.id })
    expect(after.filter((status) => hasText(status, text))).toHaveLength(1)
    await expect(database.getIdempotencyKey(key)).resolves.toMatchObject({
      state: 'complete'
    })
    await expect(
      database.getScheduledStatusById({ id: scheduled.id })
    ).resolves.toBeNull()
  })

  it('claims the row-derived key for a scheduled poll too', async () => {
    const text = `Keyed scheduled poll ${Date.now()}`
    const scheduled = await database.createScheduledStatus({
      actorId: actor1.id,
      scheduledAt: Date.now() - 1_000,
      params: baseParams({
        text,
        poll: {
          options: ['Up', 'Down'],
          expires_in: 3600,
          multiple: false,
          hide_totals: false
        }
      })
    })

    await publishScheduledStatusJob(database, {
      id: 'job-keyed-poll',
      name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
      data: { scheduledStatusId: scheduled.id }
    })

    const published = (
      await database.getActorStatuses({ actorId: actor1.id })
    ).find((status) => hasText(status, text))
    await expect(
      database.getIdempotencyKey({
        actorId: actor1.id,
        key: `scheduled-${scheduled.id}`
      })
    ).resolves.toMatchObject({ statusId: published?.id, state: 'complete' })
  })

  it('drops the scheduled row without publishing when its Idempotency-Key was used for different content', async () => {
    const text = `Conflicting-key scheduled note ${Date.now()}`
    const idempotency = `idem-conflict-${Date.now()}`
    const [existing] = await database.getActorStatuses({ actorId: actor1.id })
    await seedIdempotencyKey(db, {
      actorId: actor1.id,
      key: idempotency,
      statusId: existing.id,
      contentHash: 'hash-of-other-content'
    })
    const scheduled = await database.createScheduledStatus({
      actorId: actor1.id,
      scheduledAt: Date.now() - 1_000,
      params: baseParams({ text, idempotency })
    })

    await publishScheduledStatusJob(database, {
      id: 'job-conflict-key',
      name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
      data: { scheduledStatusId: scheduled.id }
    })

    const after = await database.getActorStatuses({ actorId: actor1.id })
    expect(after.some((status) => hasText(status, text))).toBe(false)
    await expect(
      database.getScheduledStatusById({ id: scheduled.id })
    ).resolves.toBeNull()
  })

  it('claims a row-derived key bound to the params, so a retry after a crash does not publish twice', async () => {
    const text = `Default-idempotent scheduled note ${Date.now()}`
    const params = baseParams({ text, idempotency: null })
    const scheduled = await database.createScheduledStatus({
      actorId: actor1.id,
      scheduledAt: Date.now() - 1_000,
      params
    })
    const message = {
      id: 'job-default-idempotent',
      name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
      data: { scheduledStatusId: scheduled.id }
    }
    // The job dies after creating the status, before removing the row.
    const deleteRow = vi
      .spyOn(database, 'deleteScheduledStatus')
      .mockRejectedValueOnce(new Error('crashed'))
    try {
      await expect(
        publishScheduledStatusJob(database, message)
      ).rejects.toThrow('crashed')
    } finally {
      deleteRow.mockRestore()
    }
    const claim = await database.getIdempotencyKey({
      actorId: actor1.id,
      key: `scheduled-${scheduled.id}`
    })
    const row = await database.getScheduledStatusById({ id: scheduled.id })
    expect(claim?.contentHash).toBe(
      getHashFromString(JSON.stringify(row!.params))
    )

    await publishScheduledStatusJob(database, message)

    const after = await database.getActorStatuses({ actorId: actor1.id })
    const published = after.filter((status) => hasText(status, text))
    expect(published).toHaveLength(1)
    expect(published[0].id).toBe(claim?.statusId)
    await expect(
      database.getScheduledStatusById({ id: scheduled.id })
    ).resolves.toBeNull()
  })

  it('discards an obsolete job whose scheduledAt no longer matches the row', async () => {
    const text = `Rescheduled away ${Date.now()}`
    const scheduled = await database.createScheduledStatus({
      actorId: actor1.id,
      scheduledAt: Date.now() - 1_000,
      params: baseParams({ text })
    })

    await publishScheduledStatusJob(database, {
      id: 'job-obsolete',
      name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
      // A scheduledAt that does not match the stored row — this job is from a
      // previous schedule and must be discarded without publishing.
      data: {
        scheduledStatusId: scheduled.id,
        scheduledAt: Date.now() - 999_999
      }
    })

    const statuses = await database.getActorStatuses({ actorId: actor1.id })
    expect(statuses.some((status) => hasText(status, text))).toBe(false)
    expect(getQueue().publish).not.toHaveBeenCalled()
    // The row is left intact for the current schedule's own job to publish.
    const row = await database.getScheduledStatusById({ id: scheduled.id })
    expect(row).not.toBeNull()
  })

  it('publishes when the job scheduledAt matches the row', async () => {
    const text = `Matching schedule ${Date.now()}`
    const scheduledAt = Date.now() - 1_000
    const scheduled = await database.createScheduledStatus({
      actorId: actor1.id,
      scheduledAt,
      params: baseParams({ text })
    })

    await publishScheduledStatusJob(database, {
      id: 'job-matching',
      name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
      data: { scheduledStatusId: scheduled.id, scheduledAt }
    })

    const statuses = await database.getActorStatuses({ actorId: actor1.id })
    expect(statuses.some((status) => hasText(status, text))).toBe(true)
    const row = await database.getScheduledStatusById({ id: scheduled.id })
    expect(row).toBeNull()
  })

  it('is a no-op for an unknown scheduled status id', async () => {
    await expect(
      publishScheduledStatusJob(database, {
        id: 'job-missing',
        name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
        data: { scheduledStatusId: 'does-not-exist' }
      })
    ).resolves.toBeUndefined()

    expect(getQueue().publish).not.toHaveBeenCalled()
  })

  it('re-enqueues without publishing when the scheduled time is still far ahead', async () => {
    const text = `Future scheduled note ${Date.now()}`
    const scheduled = await database.createScheduledStatus({
      actorId: actor1.id,
      scheduledAt: Date.now() + 10 * 60 * 1000,
      params: baseParams({ text })
    })

    await publishScheduledStatusJob(database, {
      id: 'job-early',
      name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
      data: { scheduledStatusId: scheduled.id }
    })

    // Re-enqueued with the remaining delay, not published.
    expect(getQueue().publish).toHaveBeenCalledTimes(1)
    const publishArgs = (getQueue().publish as jest.Mock).mock.calls[0][0]
    expect(publishArgs).toMatchObject({
      name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
      data: { scheduledStatusId: scheduled.id }
    })
    expect(publishArgs.delaySeconds).toBeGreaterThan(60)
    // The early re-enqueue uses a distinct dedup id derived from message.id and
    // scheduledAt so it cannot collide with the job currently executing or the
    // original enqueue id.
    const expectedReenqueueId = getHashFromString(
      `job-early:${scheduled.scheduledAt}:reenqueue`
    )
    expect(publishArgs.id).toBe(expectedReenqueueId)
    expect(publishArgs.id).not.toBe('job-early')
    expect(publishArgs.id).not.toBe(
      getHashFromString(`${scheduled.id}-${scheduled.scheduledAt}`)
    )

    // No status was published and the scheduled row still exists.
    const statuses = await database.getActorStatuses({ actorId: actor1.id })
    expect(statuses.some((status) => hasText(status, text))).toBe(false)
    const row = await database.getScheduledStatusById({ id: scheduled.id })
    expect(row).not.toBeNull()
  })

  it('produces distinct replacement IDs for repeated early delivery and identical IDs on redelivery', async () => {
    const text = `Future scheduled note repeated early ${Date.now()}`
    const scheduled = await database.createScheduledStatus({
      actorId: actor1.id,
      scheduledAt: Date.now() + 15 * 60 * 1000,
      params: baseParams({ text })
    })

    // First early execution
    await publishScheduledStatusJob(database, {
      id: 'job-early-gen1',
      name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
      data: {
        scheduledStatusId: scheduled.id,
        scheduledAt: scheduled.scheduledAt
      }
    })

    const gen1Publish = (getQueue().publish as jest.Mock).mock.calls[0][0]
    const gen1ReplacementId = gen1Publish.id
    expect(gen1ReplacementId).toBe(
      getHashFromString(`job-early-gen1:${scheduled.scheduledAt}:reenqueue`)
    )
    expect(gen1ReplacementId).not.toBe('job-early-gen1')

    // Parent redelivery: identical message ID produces identical replacement ID
    await publishScheduledStatusJob(database, {
      id: 'job-early-gen1',
      name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
      data: {
        scheduledStatusId: scheduled.id,
        scheduledAt: scheduled.scheduledAt
      }
    })
    const redeliveryPublish = (getQueue().publish as jest.Mock).mock.calls[1][0]
    expect(redeliveryPublish.id).toBe(gen1ReplacementId)

    // Repeated early delivery: the replacement job itself fires prematurely
    await publishScheduledStatusJob(database, {
      id: gen1ReplacementId,
      name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
      data: {
        scheduledStatusId: scheduled.id,
        scheduledAt: scheduled.scheduledAt
      }
    })
    const gen2Publish = (getQueue().publish as jest.Mock).mock.calls[2][0]
    const gen2ReplacementId = gen2Publish.id
    expect(gen2ReplacementId).toBe(
      getHashFromString(
        `${gen1ReplacementId}:${scheduled.scheduledAt}:reenqueue`
      )
    )
    expect(gen2ReplacementId).not.toBe(gen1ReplacementId)
    expect(gen2ReplacementId).not.toBe('job-early-gen1')
  })

  it('drops the scheduled row without publishing when the actor no longer exists', async () => {
    const scheduled = await database.createScheduledStatus({
      actorId: 'https://llun.test/users/ghost-actor',
      scheduledAt: Date.now() - 1_000,
      params: baseParams({ text: `Orphan scheduled note ${Date.now()}` })
    })

    await publishScheduledStatusJob(database, {
      id: 'job-actor-missing',
      name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
      data: { scheduledStatusId: scheduled.id }
    })

    expect(getQueue().publish).not.toHaveBeenCalled()
    const row = await database.getScheduledStatusById({ id: scheduled.id })
    expect(row).toBeNull()
  })

  it('drops the scheduled row without publishing when the media can no longer be resolved', async () => {
    const text = `Missing media scheduled note ${Date.now()}`
    const scheduled = await database.createScheduledStatus({
      actorId: actor1.id,
      scheduledAt: Date.now() - 1_000,
      params: baseParams({ text, media_ids: ['999999999'] })
    })

    await publishScheduledStatusJob(database, {
      id: 'job-media-missing',
      name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
      data: { scheduledStatusId: scheduled.id }
    })

    const statuses = await database.getActorStatuses({ actorId: actor1.id })
    expect(statuses.some((status) => hasText(status, text))).toBe(false)
    const row = await database.getScheduledStatusById({ id: scheduled.id })
    expect(row).toBeNull()
  })

  it('drops the scheduled row without publishing when status creation returns null', async () => {
    // A direct-visibility note with no resolvable mentions is unpublishable:
    // createNoteFromUserInput returns null. The job must still clear the row.
    const text = `Direct with no mentions ${Date.now()}`
    const scheduled = await database.createScheduledStatus({
      actorId: actor1.id,
      scheduledAt: Date.now() - 1_000,
      params: baseParams({ text, visibility: 'direct' })
    })

    await publishScheduledStatusJob(database, {
      id: 'job-null-status',
      name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
      data: { scheduledStatusId: scheduled.id }
    })

    const statuses = await database.getActorStatuses({ actorId: actor1.id })
    expect(statuses.some((status) => hasText(status, text))).toBe(false)
    const row = await database.getScheduledStatusById({ id: scheduled.id })
    expect(row).toBeNull()
  })

  it.each([
    { label: 'note', poll: null },
    {
      label: 'poll',
      poll: {
        options: ['a', 'b'],
        expires_in: 3600,
        multiple: false,
        hide_totals: false
      }
    }
  ])(
    'does not publish a scheduled $label reply into a direct thread the actor cannot read',
    async ({ label, poll }) => {
      const parentId = `${ACTOR2_ID}/statuses/private-dm-${label}-${Date.now()}`
      await database.createNote({
        id: parentId,
        url: parentId,
        actorId: ACTOR2_ID,
        text: 'between actor2 and actor3 only',
        to: [ACTOR3_ID],
        cc: []
      })
      const text = `Hijack attempt ${label} ${Date.now()}`
      const scheduled = await database.createScheduledStatus({
        actorId: actor1.id,
        scheduledAt: Date.now() - 1_000,
        params: baseParams({
          text,
          poll,
          visibility: 'direct',
          in_reply_to_id: parentId
        })
      })

      await publishScheduledStatusJob(database, {
        id: `job-unreadable-reply-${label}`,
        name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
        data: { scheduledStatusId: scheduled.id }
      })

      const statuses = await database.getActorStatuses({ actorId: actor1.id })
      expect(statuses.some((status) => hasText(status, text))).toBe(false)
      expect(
        await database.getScheduledStatusById({ id: scheduled.id })
      ).toBeNull()
    }
  )

  it.each([
    { label: 'note', poll: null },
    {
      label: 'poll',
      poll: {
        options: ['a', 'b'],
        expires_in: 3600,
        multiple: false,
        hide_totals: false
      }
    }
  ])(
    'drops a scheduled $label reply whose parent was deleted, sending nothing',
    async ({ label, poll }) => {
      const parent = await database.createNote({
        id: `${actor1.id}/statuses/deleted-parent-${label}-${generatePublicId()}`,
        url: `${actor1.id}/statuses/deleted-parent-${label}-${generatePublicId()}`,
        actorId: actor1.id,
        text: 'parent that will be deleted',
        to: [`${actor1.id}/followers`],
        cc: []
      })
      const text = `Orphaned scheduled ${label} reply ${Date.now()}`
      const scheduled = await database.createScheduledStatus({
        actorId: actor1.id,
        scheduledAt: Date.now() - 1_000,
        params: baseParams({
          text,
          poll,
          visibility: 'private',
          in_reply_to_id: parent.id
        })
      })
      await database.deleteStatus({ statusId: parent.id })
      const publish = getQueue().publish as ReturnType<typeof vi.fn>
      publish.mockClear()

      await publishScheduledStatusJob(database, {
        id: `job-orphaned-reply-${label}`,
        name: PUBLISH_SCHEDULED_STATUS_JOB_NAME,
        data: { scheduledStatusId: scheduled.id }
      })

      const statuses = await database.getActorStatuses({ actorId: actor1.id })
      expect(statuses.some((status) => hasText(status, text))).toBe(false)
      expect(publish).not.toHaveBeenCalled()
      expect(
        await database.getScheduledStatusById({ id: scheduled.id })
      ).toBeNull()
    }
  )
})
