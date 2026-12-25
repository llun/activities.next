import { NextRequest } from 'next/server'

import { getInboxJobId } from '@/app/api/inbox/getInboxJobId'
import { PROCESS_FORWARDED_ACTIVITY_JOB_NAME } from '@/lib/jobs/names'
import {
  resetServedDomainsForTests,
  setServedDomainsForTests
} from '@/lib/services/domains/servedDomainSnapshot'
import { FederationPolicyUnavailableError } from '@/lib/services/federation/policyUnavailable'
import { setupRecordingTracer } from '@/lib/testing/recordingTracer'
import { getHashFromString } from '@/lib/utils/getHashFromString'

import { POST } from './route'

const mockCanFederateWithDomain = vi.fn()
const mockGetRelayByActorId = vi.fn()
const mockGetModerationStatesForActors = vi.fn()
const mockGetPaidDomainNames = vi.fn()
const mockGetActorFromId = vi.fn()
const mockGetStatusQuoteByQuoteRequestId = vi.fn()
const mockGetRelayByFollowActivityId = vi.fn()
const mockDatabase = {
  getPaidDomainNames: () => mockGetPaidDomainNames(),
  getRelayByActorId: (...params: unknown[]) => mockGetRelayByActorId(...params),
  getModerationStatesForActors: (...params: unknown[]) =>
    mockGetModerationStatesForActors(...params),
  getActorFromId: (...params: unknown[]) => mockGetActorFromId(...params),
  getStatusQuoteByQuoteRequestId: (...params: unknown[]) =>
    mockGetStatusQuoteByQuoteRequestId(...params),
  getRelayByFollowActivityId: (...params: unknown[]) =>
    mockGetRelayByFollowActivityId(...params)
}
const mockPublish = vi.fn()
const mockScheduleFollowersSync = vi.fn()
const mockDefaultActivityBody = Symbol('defaultActivityBody')
let mockActivityBody: unknown = mockDefaultActivityBody
let mockConsumeRequestBody = false
let mockVerifiedSenderActorId = 'https://allowed.test/users/a'
let mockForwarded = false

const { mockLogger } = vi.hoisted(() => ({
  mockLogger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: vi.fn().mockReturnThis()
  }
}))

vi.mock('@/lib/utils/logger', () => ({
  logger: mockLogger
}))

vi.mock('@/lib/services/federation/domainPolicy', () => ({
  canFederateWithDomain: (...params: unknown[]) =>
    mockCanFederateWithDomain(...params)
}))

vi.mock('@/lib/services/guards/ActivityPubVerifyGuard', () => ({
  ActivityPubVerifySenderGuard:
    (
      handle: (
        req: NextRequest,
        context: {
          activityBody: unknown
          database: typeof mockDatabase
          forwarded: boolean
          params: Promise<{}>
          verifiedSenderActorId: string
        }
      ) => Promise<Response> | Response
    ) =>
    async (req: NextRequest, context: { params: Promise<{}> }) => {
      const activityBody =
        mockActivityBody === mockDefaultActivityBody
          ? await req
              .clone()
              .json()
              .catch(() => null)
          : mockActivityBody

      if (mockConsumeRequestBody) {
        await req.text().catch(() => null)
      }

      return handle(req, {
        activityBody,
        database: mockDatabase,
        forwarded: mockForwarded,
        params: context.params,
        verifiedSenderActorId: mockVerifiedSenderActorId
      })
    }
}))

vi.mock('@/lib/services/federation/followersSync/inbound', () => ({
  scheduleFollowersSync: (...params: unknown[]) =>
    mockScheduleFollowersSync(...params)
}))

vi.mock('@/lib/services/queue', () => ({
  getQueue: () => ({ publish: mockPublish })
}))

const createRequest = (actor: unknown, host = 'activities.local') => {
  const actorId =
    typeof actor === 'string'
      ? actor
      : typeof actor === 'object' &&
          actor !== null &&
          'id' in actor &&
          typeof actor.id === 'string'
        ? actor.id
        : 'https://invalid.test/users/a'

  return new NextRequest(`https://${host}/api/inbox`, {
    method: 'POST',
    headers: {
      host,
      'content-type': 'application/json',
      signature:
        'keyId="https://remote.test/users/a#main-key",algorithm="rsa-sha256",headers="(request-target) host date",signature="signature"'
    },
    body: JSON.stringify({
      id: `${actorId}/activities/create-1`,
      type: 'Create',
      actor,
      object: {
        id: `${actorId}/statuses/1`,
        type: 'Note',
        attributedTo: actorId
      }
    })
  })
}

describe('POST /api/inbox', () => {
  let harness: ReturnType<typeof setupRecordingTracer>

  beforeEach(() => {
    harness = setupRecordingTracer()
    vi.clearAllMocks()
    mockActivityBody = mockDefaultActivityBody
    mockConsumeRequestBody = false
    mockVerifiedSenderActorId = 'https://allowed.test/users/a'
    mockForwarded = false
    mockPublish.mockReset()
    mockGetRelayByActorId.mockResolvedValue(null)
    mockGetPaidDomainNames.mockResolvedValue([])
    mockGetModerationStatesForActors.mockResolvedValue(new Map())
    mockGetActorFromId.mockResolvedValue(null)
    mockGetStatusQuoteByQuoteRequestId.mockResolvedValue(null)
    mockGetRelayByFollowActivityId.mockResolvedValue(null)
  })

  afterEach(() => {
    harness.cleanup()
  })

  it.each([
    ['paid.example', 'paid.example'],
    ['free.example', undefined]
  ])(
    'tells the job of a delivery to %s to sign as %s',
    async (host, expected) => {
      setServedDomainsForTests(['paid.example', 'free.example'])
      mockCanFederateWithDomain.mockResolvedValue(true)
      mockGetPaidDomainNames.mockResolvedValue(['paid.example'])
      try {
        await POST(createRequest('https://allowed.test/users/a', host), {
          params: Promise.resolve({})
        })
      } finally {
        resetServedDomainsForTests()
      }

      expect(mockPublish).toHaveBeenCalledTimes(1)
      expect(mockPublish.mock.calls[0][0].signingDomain).toBe(expected)
    }
  )

  it('hands the verified sender to the followers synchronization hook', async () => {
    mockCanFederateWithDomain.mockResolvedValue(true)
    const request = createRequest('https://allowed.test/users/a')

    await POST(request, { params: Promise.resolve({}) })

    expect(mockScheduleFollowersSync).toHaveBeenCalledWith(request, {
      database: mockDatabase,
      verifiedSenderActorId: 'https://allowed.test/users/a'
    })
  })

  it('hands the signer, not the activity actor, to the hook on a forwarded delivery', async () => {
    mockCanFederateWithDomain.mockResolvedValue(true)
    mockVerifiedSenderActorId = 'https://forwarder.test/users/f'
    mockForwarded = true
    mockActivityBody = {
      id: 'https://author.test/users/a/statuses/1/activity',
      type: 'Create',
      actor: 'https://author.test/users/a',
      object: {
        id: 'https://author.test/users/a/statuses/1',
        type: 'Note',
        attributedTo: 'https://author.test/users/a'
      }
    }
    const request = createRequest('https://author.test/users/a')

    await POST(request, { params: Promise.resolve({}) })

    expect(mockScheduleFollowersSync).toHaveBeenCalledWith(request, {
      database: mockDatabase,
      verifiedSenderActorId: 'https://forwarder.test/users/f'
    })
  })

  describe('suspended remote sender', () => {
    it('returns 202 without queueing when the verified sender actor is suspended', async () => {
      mockCanFederateWithDomain.mockResolvedValue(true)
      mockVerifiedSenderActorId = 'https://allowed.test/users/a'
      mockGetModerationStatesForActors.mockResolvedValue(
        new Map([
          [
            'https://allowed.test/users/a',
            {
              suspendedAt: 1_700_000_000_000,
              silencedAt: null,
              sensitizedAt: null
            }
          ]
        ])
      )

      const response = await POST(
        createRequest('https://allowed.test/users/a'),
        {
          params: Promise.resolve({})
        }
      )

      expect(response.status).toBe(202)
      expect(mockPublish).not.toHaveBeenCalled()
    })
  })

  describe('relay Announce routing', () => {
    const RELAY_ACTOR = 'https://relay.example/actor'
    const relayAnnounceBody = {
      id: `${RELAY_ACTOR}/announce/1`,
      type: 'Announce',
      actor: RELAY_ACTOR,
      published: '2024-01-01T00:00:00Z',
      object: 'https://somewhere.test/statuses/relayed',
      to: ['https://www.w3.org/ns/activitystreams#Public'],
      cc: []
    }

    it('routes an accepted relay Announce to the relay ingest job', async () => {
      mockCanFederateWithDomain.mockResolvedValue(true)
      mockVerifiedSenderActorId = RELAY_ACTOR
      mockActivityBody = relayAnnounceBody
      mockGetRelayByActorId.mockResolvedValue({
        id: 'relay-1',
        actorId: RELAY_ACTOR,
        state: 'accepted'
      })

      const response = await POST(createRequest(RELAY_ACTOR), {
        params: Promise.resolve({})
      })

      expect(response.status).toBe(202)
      expect(mockGetRelayByActorId).toHaveBeenCalledWith({
        actorId: RELAY_ACTOR
      })
      // Namespaced, so a relay cannot pick an activity id that hashes onto an
      // internal job key.
      expect(mockPublish).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'RelayAnnounceJob',
          id: getInboxJobId(relayAnnounceBody.id)
        })
      )
      expect(getInboxJobId(relayAnnounceBody.id)).not.toEqual(
        getHashFromString(relayAnnounceBody.id)
      )
    })

    it('does not route an Announce from a non-relay sender to the relay ingest job', async () => {
      mockCanFederateWithDomain.mockResolvedValue(true)
      mockVerifiedSenderActorId = RELAY_ACTOR
      mockActivityBody = relayAnnounceBody
      mockGetRelayByActorId.mockResolvedValue(null)

      const response = await POST(createRequest(RELAY_ACTOR), {
        params: Promise.resolve({})
      })

      expect(response.status).toBe(202)
      expect(mockPublish).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'CreateAnnounceJob' })
      )
    })

    it('acknowledges a known-but-not-accepted relay Announce without boosting it', async () => {
      mockCanFederateWithDomain.mockResolvedValue(true)
      mockVerifiedSenderActorId = RELAY_ACTOR
      mockActivityBody = relayAnnounceBody
      mockGetRelayByActorId.mockResolvedValue({
        id: 'relay-1',
        actorId: RELAY_ACTOR,
        state: 'pending'
      })

      const response = await POST(createRequest(RELAY_ACTOR), {
        params: Promise.resolve({})
      })

      // A known relay's Announce must never fall through to the boost path, so
      // no job (relay ingest OR CreateAnnounce) is enqueued.
      expect(response.status).toBe(202)
      expect(mockPublish).not.toHaveBeenCalled()
    })
  })

  it('rejects activities from blocked actor domains', async () => {
    mockCanFederateWithDomain.mockResolvedValue(false)

    const response = await POST(createRequest('https://blocked.test/users/a'), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(403)
    expect(mockPublish).not.toHaveBeenCalled()
    expect(harness.recordedSpans).toHaveLength(1)
    expect(harness.recordedSpans[0].name).toBe('api.sharedInbox')
    expect(harness.recordedSpans[0].attributes).toMatchObject({
      'inbox.reject_reason': 'domain_not_federatable',
      'inbox.actor_id': 'https://blocked.test/users/a',
      'inbox.sender_actor_id': 'https://allowed.test/users/a',
      'inbox.activity_id': 'https://blocked.test/users/a/activities/create-1',
      'inbox.activity_type': 'Create',
      'inbox.activity_object_id': 'https://blocked.test/users/a/statuses/1'
    })
  })

  it.each([undefined, null, '', 42, {}])(
    'rejects activities without a valid actor identity',
    async (actor) => {
      const response = await POST(createRequest(actor), {
        params: Promise.resolve({})
      })

      expect(response.status).toBe(400)
      expect(mockCanFederateWithDomain).not.toHaveBeenCalled()
      expect(mockPublish).not.toHaveBeenCalled()
      expect(harness.recordedSpans).toHaveLength(1)
      expect(harness.recordedSpans[0].name).toBe('api.sharedInbox')
      expect(harness.recordedSpans[0].attributes).toMatchObject({
        'inbox.reject_reason': 'invalid_activity_body',
        'inbox.error': 'missing_actor',
        'inbox.sender_actor_id': 'https://allowed.test/users/a'
      })
    }
  )

  it('gracefully accepts transient activities missing an id with 202 Accepted', async () => {
    mockCanFederateWithDomain.mockResolvedValue(true)
    mockActivityBody = {
      type: 'Add',
      actor: 'https://allowed.test/users/a',
      target: 'https://allowed.test/users/a/collections/featured',
      object: {
        id: 'https://allowed.test/users/a/collection_items/1',
        type: 'FeaturedItem'
      }
    }

    const response = await POST(createRequest('https://allowed.test/users/a'), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(202)
    expect(mockCanFederateWithDomain).toHaveBeenCalledWith(
      mockDatabase,
      'https://allowed.test/users/a'
    )
    expect(mockPublish).not.toHaveBeenCalled()
    expect(harness.recordedSpans).toHaveLength(1)
    expect(harness.recordedSpans[0].attributes).toMatchObject({
      'inbox.reject_reason': 'unsupported_activity_shape',
      'inbox.activity_type': 'Add',
      'inbox.activity_actor': 'https://allowed.test/users/a',
      'inbox.activity_target_id':
        'https://allowed.test/users/a/collections/featured',
      'inbox.sender_actor_id': 'https://allowed.test/users/a'
    })
  })

  it('rejects activities with a non-string id with 400 Bad Request', async () => {
    mockActivityBody = {
      id: 12345,
      type: 'Create',
      actor: 'https://allowed.test/users/a'
    }

    const response = await POST(createRequest('https://allowed.test/users/a'), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(400)
    expect(harness.recordedSpans[0].attributes).toMatchObject({
      'inbox.reject_reason': 'invalid_activity_body',
      'inbox.error': 'invalid_id',
      'inbox.sender_actor_id': 'https://allowed.test/users/a'
    })
  })

  it('rejects activities missing a type with detailed error attribute', async () => {
    mockActivityBody = {
      id: 'https://allowed.test/users/a/activities/1',
      actor: 'https://allowed.test/users/a'
    }

    const response = await POST(createRequest('https://allowed.test/users/a'), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(400)
    expect(harness.recordedSpans[0].attributes).toMatchObject({
      'inbox.reject_reason': 'invalid_activity_body',
      'inbox.error': 'missing_type',
      'inbox.activity_id': 'https://allowed.test/users/a/activities/1',
      'inbox.sender_actor_id': 'https://allowed.test/users/a'
    })
  })

  it('rejects invalid JSON without enqueueing a job', async () => {
    const response = await POST(
      new NextRequest('https://activities.local/api/inbox', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          signature:
            'keyId="https://remote.test/users/a#main-key",algorithm="rsa-sha256",headers="(request-target) host date",signature="signature"'
        },
        body: '{"actor":"https://remote.test/users/a",'
      }),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(400)
    expect(mockCanFederateWithDomain).not.toHaveBeenCalled()
    expect(mockPublish).not.toHaveBeenCalled()
    expect(harness.recordedSpans).toHaveLength(1)
    expect(harness.recordedSpans[0].attributes).toMatchObject({
      'inbox.reject_reason': 'invalid_activity_body'
    })
  })

  it('uses the verified guard activity body after the request body is consumed', async () => {
    const actor = 'https://allowed.test/users/a'
    mockCanFederateWithDomain.mockResolvedValue(true)
    mockActivityBody = {
      id: `${actor}/activities/create-1`,
      type: 'Create',
      actor,
      object: {
        id: `${actor}/statuses/1`,
        type: 'Note',
        attributedTo: actor
      }
    }
    mockConsumeRequestBody = true

    const response = await POST(createRequest(actor), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(202)
    expect(mockCanFederateWithDomain).toHaveBeenCalledWith(mockDatabase, actor)
    expect(mockPublish).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'CreateNoteJob' })
    )
    expect(
      harness.recordedSpans[0].attributes['inbox.reject_reason']
    ).toBeUndefined()
  })

  it('enqueues activities whose actor is an object with an id', async () => {
    mockCanFederateWithDomain.mockResolvedValue(true)

    const response = await POST(
      createRequest({
        id: 'https://allowed.test/users/a',
        type: 'Person'
      }),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(202)
    expect(mockCanFederateWithDomain).toHaveBeenCalledWith(
      mockDatabase,
      'https://allowed.test/users/a'
    )
    expect(mockPublish).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'CreateNoteJob' })
    )
  })

  it('enqueues activities from allowed actor domains', async () => {
    mockCanFederateWithDomain.mockResolvedValue(true)

    const response = await POST(createRequest('https://allowed.test/users/a'), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(202)
    expect(mockPublish).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'CreateNoteJob' })
    )
  })

  it('carries the verified sender identity into queued jobs', async () => {
    const actor = 'https://allowed.test/users/a'
    mockCanFederateWithDomain.mockResolvedValue(true)
    mockVerifiedSenderActorId = `${actor}#main-key`
    mockActivityBody = {
      id: `${actor}/activities/create-1`,
      type: 'Create',
      actor,
      object: {
        id: `${actor}/statuses/1`,
        type: 'Note',
        attributedTo: actor
      }
    }

    const response = await POST(createRequest(actor), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(202)
    expect(mockPublish).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'CreateNoteJob',
        verifiedSenderActorId: actor
      })
    )
  })

  it('queues remote reports (Flag) signed by the reporting instance actor', async () => {
    const actor = 'https://mastodon.example/actor'
    mockCanFederateWithDomain.mockResolvedValue(true)
    mockVerifiedSenderActorId = actor
    mockActivityBody = {
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: 'https://mastodon.example/flag-1',
      type: 'Flag',
      actor,
      content: 'Spam',
      object: [
        'https://allowed.test/users/a',
        'https://allowed.test/users/a/statuses/1'
      ]
    }

    const response = await POST(createRequest(actor), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(202)
    expect(mockPublish).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'ReceiveFlagJob',
        verifiedSenderActorId: actor,
        data: expect.objectContaining({
          actor,
          object: [
            'https://allowed.test/users/a',
            'https://allowed.test/users/a/statuses/1'
          ],
          content: 'Spam'
        })
      })
    )
  })

  it('does not queue a Flag whose actor differs from the verified signer', async () => {
    mockCanFederateWithDomain.mockResolvedValue(true)
    mockVerifiedSenderActorId = 'https://mastodon.example/actor'
    mockActivityBody = {
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: 'https://mastodon.example/flag-2',
      type: 'Flag',
      actor: 'https://other.example/actor',
      object: 'https://allowed.test/users/a'
    }

    const response = await POST(createRequest('https://other.example/actor'), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(202)
    expect(mockPublish).not.toHaveBeenCalled()
  })

  it('acknowledges with 202 without queueing when Create Note inner object actor does not match the verified sender', async () => {
    const actor = 'https://allowed.test/users/a'
    mockCanFederateWithDomain.mockResolvedValue(true)
    mockVerifiedSenderActorId = actor
    mockActivityBody = {
      id: `${actor}/activities/create-1`,
      type: 'Create',
      actor,
      object: {
        id: `${actor}/statuses/1`,
        type: 'Note',
        actor: 'https://spoofed.test/users/mallory',
        attributedTo: actor
      }
    }

    const response = await POST(createRequest(actor), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(202)
    expect(mockPublish).not.toHaveBeenCalled()
  })

  it('acknowledges with 202 without queueing when a direct Create Note claims a cross-origin or local object id', async () => {
    const actor = 'https://allowed.test/users/a'
    mockCanFederateWithDomain.mockResolvedValue(true)
    mockVerifiedSenderActorId = actor
    mockActivityBody = {
      id: `${actor}/activities/create-squat`,
      type: 'Create',
      actor,
      object: {
        id: 'https://test.llun.dev/users/alice/statuses/squat',
        type: 'Note',
        attributedTo: actor,
        content: 'Local squat'
      }
    }

    const response = await POST(createRequest(actor), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(202)
    expect(mockPublish).not.toHaveBeenCalled()
  })

  it('acknowledges with 202 without queueing when a direct Announce claims a cross-origin activity id', async () => {
    const actor = 'https://allowed.test/users/a'
    mockCanFederateWithDomain.mockResolvedValue(true)
    mockVerifiedSenderActorId = actor
    mockActivityBody = {
      id: 'https://victim.test/users/bob/statuses/forged-boost',
      type: 'Announce',
      actor,
      object: 'https://other.test/users/carol/statuses/1'
    }

    const response = await POST(createRequest(actor), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(202)
    expect(mockPublish).not.toHaveBeenCalled()
  })

  it('acknowledges with 202 without queueing and writes a countable log line when activity type is unsupported', async () => {
    const actor = 'https://allowed.test/users/a'
    mockCanFederateWithDomain.mockResolvedValue(true)
    mockVerifiedSenderActorId = actor
    mockActivityBody = {
      id: `${actor}/activities/unsupported-1`,
      type: 'Dislike',
      actor,
      object: {
        id: `${actor}/statuses/1`,
        type: 'Note'
      }
    }

    const response = await POST(createRequest(actor), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(202)
    expect(mockPublish).not.toHaveBeenCalled()
    expect(harness.recordedSpans).toHaveLength(1)
    expect(harness.recordedSpans[0].name).toBe('api.sharedInbox')
    expect(harness.recordedSpans[0].attributes).toMatchObject({
      'inbox.reject_reason': 'unsupported_activity_shape',
      'inbox.activity_id': `${actor}/activities/unsupported-1`,
      'inbox.activity_type': 'Dislike',
      'inbox.activity_object_id': `${actor}/statuses/1`,
      'inbox.sender_actor_id': actor
    })
    expect(mockLogger.info).toHaveBeenCalledWith({
      message: 'Shared inbox dropped unsupported activity shape',
      activityType: 'Dislike',
      objectType: 'Note',
      senderHost: 'allowed.test'
    })
    // Never log the activity body.
    const loggedArg = mockLogger.info.mock.calls[0][0] as Record<
      string,
      unknown
    >
    expect(loggedArg).not.toHaveProperty('body')
    expect(loggedArg).not.toHaveProperty('activity')
    expect(loggedArg).not.toHaveProperty('activityBody')
  })

  it('returns 500 (retryable) when a relationship handler throws', async () => {
    const actor = 'https://allowed.test/users/a'
    mockCanFederateWithDomain.mockResolvedValue(true)
    mockVerifiedSenderActorId = actor
    mockGetActorFromId.mockRejectedValueOnce(new Error('db down'))
    mockActivityBody = {
      id: `${actor}/follows/1`,
      type: 'Follow',
      actor,
      object: 'https://activities.local/users/llun'
    }

    const response = await POST(createRequest(actor), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(500)
    expect(harness.recordedSpans[0].attributes).toMatchObject({
      'inbox.reject_reason': 'handler_exception',
      'inbox.error': 'db down'
    })
  })

  it('rethrows FederationPolicyUnavailableError from a relationship handler', async () => {
    const actor = 'https://allowed.test/users/a'
    mockCanFederateWithDomain.mockResolvedValue(true)
    mockVerifiedSenderActorId = actor
    mockGetActorFromId.mockRejectedValueOnce(
      new FederationPolicyUnavailableError()
    )
    mockActivityBody = {
      id: `${actor}/follows/1`,
      type: 'Follow',
      actor,
      object: 'https://activities.local/users/llun'
    }

    await expect(
      POST(createRequest(actor), {
        params: Promise.resolve({})
      })
    ).rejects.toThrow(FederationPolicyUnavailableError)
  })

  it('records exception, reject reason, and logs error when shared inbox handler throws', async () => {
    mockPublish.mockRejectedValue(new Error('queue publish failed'))
    mockCanFederateWithDomain.mockResolvedValue(true)

    const response = await POST(createRequest('https://allowed.test/users/a'), {
      params: Promise.resolve({})
    })

    expect(response.status).toBe(400)
    expect(harness.recordedSpans).toHaveLength(1)
    expect(harness.recordedSpans[0].name).toBe('api.sharedInbox')
    expect(harness.recordedSpans[0].attributes).toMatchObject({
      'inbox.reject_reason': 'handler_exception',
      'inbox.sender_actor_id': 'https://allowed.test/users/a',
      'inbox.activity_id': 'https://allowed.test/users/a/activities/create-1',
      'inbox.activity_type': 'Create',
      'inbox.error': 'queue publish failed'
    })
    expect(harness.recordedSpans[0].exception).toEqual(
      new Error('queue publish failed')
    )
    expect(mockLogger.error).toHaveBeenCalledWith({
      err: expect.any(Error),
      message: 'Shared inbox handler threw',
      senderActorId: 'https://allowed.test/users/a'
    })
    expect(mockLogger.error.mock.calls[0][0].err.message).toBe(
      'queue publish failed'
    )
  })

  it('rethrows a policy-unavailable error so the sender retries with a 5xx', async () => {
    mockCanFederateWithDomain.mockRejectedValueOnce(
      new FederationPolicyUnavailableError()
    )

    await expect(
      POST(createRequest('https://allowed.test/users/a'), {
        params: Promise.resolve({})
      })
    ).rejects.toThrow(FederationPolicyUnavailableError)
    expect(mockPublish).not.toHaveBeenCalled()
  })

  describe('forwarded activity handling', () => {
    const author = 'https://writing.example/users/ninetiger'
    const forwarder = 'https://mstdn.social/users/grickle'

    it('routes a forwarded Create to the forwarded-activity job', async () => {
      mockCanFederateWithDomain.mockResolvedValue(true)
      mockVerifiedSenderActorId = forwarder
      mockForwarded = true
      const activityId = `${author}/statuses/1/activity`
      mockActivityBody = {
        id: activityId,
        type: 'Create',
        actor: author,
        object: {
          id: `${author}/statuses/1`,
          type: 'Note',
          attributedTo: author
        }
      }

      const response = await POST(createRequest(author), {
        params: Promise.resolve({})
      })

      expect(response.status).toBe(202)
      expect(mockPublish).toHaveBeenCalledTimes(1)
      expect(mockPublish).toHaveBeenCalledWith(
        expect.objectContaining({
          name: PROCESS_FORWARDED_ACTIVITY_JOB_NAME,
          id: getInboxJobId(activityId, '#forwarded')
        })
      )
      expect(mockPublish.mock.calls[0][0]).not.toHaveProperty(
        'verifiedSenderActorId'
      )
    })

    it('routes a forwarded Delete to the forwarded-activity job', async () => {
      mockCanFederateWithDomain.mockResolvedValue(true)
      mockVerifiedSenderActorId = forwarder
      mockForwarded = true
      const activityId = `${author}/statuses/1/delete`
      mockActivityBody = {
        id: activityId,
        type: 'Delete',
        actor: author,
        object: `${author}/statuses/1`
      }

      const response = await POST(createRequest(author), {
        params: Promise.resolve({})
      })

      expect(response.status).toBe(202)
      expect(mockPublish).toHaveBeenCalledTimes(1)
      expect(mockPublish).toHaveBeenCalledWith(
        expect.objectContaining({
          name: PROCESS_FORWARDED_ACTIVITY_JOB_NAME,
          id: getInboxJobId(activityId, '#forwarded')
        })
      )
      expect(mockPublish.mock.calls[0][0]).not.toHaveProperty(
        'verifiedSenderActorId'
      )
    })

    it('acknowledges and drops a forwarded Announce', async () => {
      mockCanFederateWithDomain.mockResolvedValue(true)
      mockVerifiedSenderActorId = forwarder
      mockForwarded = true
      mockActivityBody = {
        id: `${author}/statuses/1/announce`,
        type: 'Announce',
        actor: author,
        object: `${author}/statuses/1`
      }

      const response = await POST(createRequest(author), {
        params: Promise.resolve({})
      })

      expect(response.status).toBe(202)
      expect(mockPublish).not.toHaveBeenCalled()
    })

    it('still rejects a forwarded delivery from a non-federatable domain', async () => {
      mockCanFederateWithDomain.mockResolvedValue(false)
      mockVerifiedSenderActorId = forwarder
      mockForwarded = true
      mockActivityBody = {
        id: `${author}/statuses/1/activity`,
        type: 'Create',
        actor: author,
        object: {
          id: `${author}/statuses/1`,
          type: 'Note'
        }
      }

      const response = await POST(createRequest(author), {
        params: Promise.resolve({})
      })

      expect(response.status).toBe(403)
      expect(mockPublish).not.toHaveBeenCalled()
    })
  })
})
