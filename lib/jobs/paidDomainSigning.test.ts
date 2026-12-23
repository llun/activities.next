import { block, forwardActivity, sendFlag, unblock } from '@/lib/activities'
import { getActorPerson } from '@/lib/activities/getActorPerson'
import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { createPollVoteJob } from '@/lib/jobs/createPollVoteJob'
import { forwardActivityJob } from '@/lib/jobs/forwardActivityJob'
import { moveActorJob } from '@/lib/jobs/moveActorJob'
import {
  CREATE_POLL_VOTE_JOB_NAME,
  FORWARD_ACTIVITY_JOB_NAME,
  MOVE_ACTOR_JOB_NAME,
  SEND_BLOCK_JOB_NAME,
  SEND_FLAG_JOB_NAME,
  SEND_QUOTE_ACCEPT_JOB_NAME,
  SEND_QUOTE_REJECT_JOB_NAME,
  SEND_QUOTE_REQUEST_JOB_NAME,
  SEND_QUOTE_REVOKE_JOB_NAME,
  SEND_UNBLOCK_JOB_NAME
} from '@/lib/jobs/names'
import { sendBlockJob } from '@/lib/jobs/sendBlockJob'
import { sendFlagJob } from '@/lib/jobs/sendFlagJob'
import { sendQuoteAcceptJob } from '@/lib/jobs/sendQuoteAcceptJob'
import { sendQuoteRejectJob } from '@/lib/jobs/sendQuoteRejectJob'
import { sendQuoteRequestJob } from '@/lib/jobs/sendQuoteRequestJob'
import { sendQuoteRevokeJob } from '@/lib/jobs/sendQuoteRevokeJob'
import { sendUnblockJob } from '@/lib/jobs/sendUnblockJob'
import {
  getForwardActivityJobMessages,
  groupForwardingTargets
} from '@/lib/services/federation/forwardingDelivery'
import { getFederationSigningActorId } from '@/lib/services/federation/instanceActor'
import { TEST_DOMAIN } from '@/lib/stub/const'
import type { Actor } from '@/lib/types/domain/actor'
import { ACTIVITY_STREAM_PUBLIC } from '@/lib/utils/activitystream'

vi.mock('@/lib/activities', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/activities')>()),
  block: vi.fn(),
  unblock: vi.fn(),
  sendFlag: vi.fn(),
  forwardActivity: vi.fn(),
  sendQuoteAccept: vi.fn(),
  sendQuoteReject: vi.fn(),
  sendQuoteRequest: vi.fn(),
  sendQuoteRevoke: vi.fn()
}))

vi.mock('@/lib/activities/getActorPerson', () => ({ getActorPerson: vi.fn() }))

const FREE = 'free.example'
const PAID = 'paid.example'
const REMOTE = 'https://remote.example/users/alice'
const REMOTE_POST = `${REMOTE}/statuses/1`

const memberOf = (domain: string) => `https://${domain}/users/member`

// Every job reads the remote side as the instance actor of the profile it works
// for, so a paid domain's remote peers never meet the primary's.
describe('instance actor of the jobs sent for a profile', () => {
  const testDb = createTestDatabase()
  const { database } = testDb

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    await database.createServedDomain({ domain: PAID, signupPlan: 'shared' })
    await database.createServedDomain({ domain: FREE })
    for (const domain of [TEST_DOMAIN, FREE, PAID]) {
      await database.createAccount({
        email: `member@${domain}`,
        username: 'member',
        passwordHash: 'password-hash',
        domain,
        privateKey: `private-${domain}`,
        publicKey: `public-${domain}`
      })
      await database.createNote({
        id: `${memberOf(domain)}/statuses/1`,
        url: `${memberOf(domain)}/statuses/1`,
        actorId: memberOf(domain),
        to: [ACTIVITY_STREAM_PUBLIC],
        cc: [],
        text: 'A quote'
      })
      await database.createBlock({
        actorId: memberOf(domain),
        targetActorId: REMOTE,
        uri: `${memberOf(domain)}#blocks/1`
      })
    }
    await database.createActor({
      actorId: REMOTE,
      username: 'alice',
      domain: 'remote.example',
      inboxUrl: `${REMOTE}/inbox`,
      sharedInboxUrl: 'https://remote.example/inbox',
      followersUrl: `${REMOTE}/followers`,
      publicKey: 'public-key',
      createdAt: 1
    })
    await database.createNote({
      id: REMOTE_POST,
      url: REMOTE_POST,
      actorId: REMOTE,
      to: [ACTIVITY_STREAM_PUBLIC],
      cc: [],
      text: 'Quote me'
    })
  })

  afterAll(async () => {
    await database.destroy()
  })

  const run = (
    job: typeof sendBlockJob,
    name: string,
    data: unknown,
    signingDomain?: string
  ) => job(database, { id: name, name, data, signingDomain })

  const personSigner = () =>
    vi.mocked(getActorPerson).mock.calls[0]?.[0].signingActor as Actor
  const quote = (domain: string) => ({
    actorId: memberOf(domain),
    quotingActorId: REMOTE,
    quoteRequestId: `${REMOTE}#quote-request`,
    quotedStatusId: `${memberOf(domain)}/statuses/1`,
    instrumentId: REMOTE_POST
  })

  const cases: [string, (domain: string) => Promise<Actor | undefined>][] = [
    [
      'block',
      async (domain) => {
        await run(sendBlockJob, SEND_BLOCK_JOB_NAME, {
          actorId: memberOf(domain),
          targetActorId: REMOTE,
          uri: `${memberOf(domain)}#blocks/1`
        })
        return vi.mocked(block).mock.calls[0][0].signingActor
      }
    ],
    [
      'unblock',
      async (domain) => {
        await run(sendUnblockJob, SEND_UNBLOCK_JOB_NAME, {
          actorId: memberOf(domain),
          block: await database.getBlock({
            actorId: memberOf(domain),
            targetActorId: REMOTE
          })
        })
        return vi.mocked(unblock).mock.calls[0][2]
      }
    ],
    [
      'quote accept',
      async (domain) => {
        await run(sendQuoteAcceptJob, SEND_QUOTE_ACCEPT_JOB_NAME, {
          ...quote(domain),
          stampId: `${memberOf(domain)}/quote_authorizations/1`
        })
        return personSigner()
      }
    ],
    [
      'quote reject',
      async (domain) => {
        await run(sendQuoteRejectJob, SEND_QUOTE_REJECT_JOB_NAME, quote(domain))
        return personSigner()
      }
    ],
    [
      'quote request',
      async (domain) => {
        await run(sendQuoteRequestJob, SEND_QUOTE_REQUEST_JOB_NAME, {
          actorId: memberOf(domain),
          statusId: `${memberOf(domain)}/statuses/1`,
          quotedStatusId: REMOTE_POST
        })
        return personSigner()
      }
    ],
    [
      'quote revoke',
      async (domain) => {
        await run(sendQuoteRevokeJob, SEND_QUOTE_REVOKE_JOB_NAME, {
          actorId: memberOf(domain),
          quotingActorId: REMOTE,
          stampId: `${memberOf(domain)}/quote_authorizations/1`
        })
        return personSigner()
      }
    ],
    [
      'flag',
      async (domain) => {
        await run(
          sendFlagJob,
          SEND_FLAG_JOB_NAME,
          {
            reportId: '1',
            targetActorId: REMOTE,
            statusIds: [],
            content: 'spam'
          },
          domain
        )
        const [params] = vi.mocked(sendFlag).mock.calls[0]
        // The report is sent as, and its id is on, the same instance actor.
        expect(params.currentActor.id).toBe(params.signingActor?.id)
        expect(params.uri).toStartWith(`${params.signingActor?.id}#`)
        return params.signingActor
      }
    ],
    [
      'move received on the domain',
      async (domain) => {
        await run(
          moveActorJob,
          MOVE_ACTOR_JOB_NAME,
          {
            actor: REMOTE,
            object: REMOTE,
            target: 'https://remote.example/users/alice2'
          },
          domain
        )
        return personSigner()
      }
    ],
    [
      'poll vote from a voter not stored yet',
      async (domain) => {
        const poll = `${memberOf(domain)}/statuses/poll`
        const voter = `https://remote.example/users/voter-${domain}`
        await database.createPoll({
          id: poll,
          url: poll,
          actorId: memberOf(domain),
          text: 'Which one?',
          to: [ACTIVITY_STREAM_PUBLIC],
          cc: [],
          reply: '',
          choices: ['A', 'B'],
          pollType: 'oneOf',
          endAt: Date.now() + 60_000,
          createdAt: Date.now()
        })
        await run(createPollVoteJob, CREATE_POLL_VOTE_JOB_NAME, {
          id: `${voter}/votes/1`,
          type: 'Note',
          attributedTo: voter,
          inReplyTo: poll,
          name: 'A',
          content: '',
          to: [memberOf(domain)],
          cc: [],
          published: new Date().toISOString(),
          tag: []
        }).catch(() => undefined)
        return personSigner()
      }
    ],
    [
      'forward without a local profile’s key',
      async (domain) => {
        await run(
          forwardActivityJob,
          FORWARD_ACTIVITY_JOB_NAME,
          {
            activity: { id: `${REMOTE}/activities/1` },
            inboxes: [`${REMOTE}/inbox`]
          },
          domain
        )
        return vi.mocked(forwardActivity).mock.calls[0][0].signingActor
      }
    ]
  ]

  it('forwards for each side of a paid domain on its own', async () => {
    const targets = [memberOf(FREE), memberOf(PAID), memberOf(TEST_DOMAIN)]
    const groups = await groupForwardingTargets(database, targets)
    expect(groups).toEqual([
      {
        targetLocalActorIds: [memberOf(FREE), memberOf(TEST_DOMAIN)],
        idSuffix: ''
      },
      {
        targetLocalActorIds: [memberOf(PAID)],
        signingDomain: PAID,
        idSuffix: '-group-1'
      }
    ])
    expect(await groupForwardingTargets(database, [])).toEqual([])
    expect(
      getForwardActivityJobMessages({
        id: 'forward',
        activity: {},
        inboxes: [`${REMOTE}/inbox`],
        localActorId: memberOf(PAID),
        signingDomain: PAID
      })[0].signingDomain
    ).toBe(PAID)

    const read = vi.spyOn(database, 'getPaidDomainNames').mockResolvedValue([])
    expect(await groupForwardingTargets(database, targets)).toEqual([
      { targetLocalActorIds: targets, idSuffix: '' }
    ])
    read.mockRestore()
  })

  it.each(cases)('%s', async (_, signerOf) => {
    for (const [domain, signedBy] of [
      [PAID, PAID],
      [FREE, TEST_DOMAIN],
      [TEST_DOMAIN, TEST_DOMAIN]
    ]) {
      vi.clearAllMocks()
      vi.mocked(block).mockResolvedValue({ ok: true, uri: 'uri' } as never)
      vi.mocked(unblock).mockResolvedValue(true as never)
      vi.mocked(sendFlag).mockResolvedValue({ ok: true } as never)
      vi.mocked(getActorPerson).mockResolvedValue(null as never)
      expect((await signerOf(domain))?.id).toBe(
        getFederationSigningActorId(signedBy)
      )
    }
  })
})
