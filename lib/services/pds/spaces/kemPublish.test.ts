import { P256Keypair, Secp256k1Keypair } from '@atproto/crypto'
import { randomBytes } from 'node:crypto'

import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { writeStoredBlueskySession } from '@/lib/services/bluesky/client'
import {
  PLC_UPDATE_LOCK_MS,
  changeHostedBlueskyHandle,
  createChainedUpdate,
  createHostedBlueskyAccount,
  deactivateHostedBlueskyAccount,
  deleteHostedBlueskyAccount,
  getHostedBlueskyAccountState,
  setHostedBlueskyRecoveryKey
} from '@/lib/services/pds/accounts'
import { decodePdsEvent } from '@/lib/services/pds/events'
import { withPdsRepoLock } from '@/lib/services/pds/lock'
import {
  PLC_DIRECTORY_TIMEOUT_MS,
  type PlcSignedOperation,
  cidForOperation,
  createUpdateOperation,
  verifyPlcOperationSignature
} from '@/lib/services/pds/plc'
import { HOSTED_BLUESKY_RATE_LIMITS } from '@/lib/services/pds/rateLimit'
import { TEST_DOMAIN, TEST_PASSWORD_HASH } from '@/lib/stub/const'
import type { Actor } from '@/lib/types/domain/actor'
import { logger } from '@/lib/utils/logger'
import { safeRemoteFetch } from '@/lib/utils/safeRemoteFetch'

import { publishPdsKemKey, reviewPdsKemPublish } from './kemPublish'

vi.mock('@/lib/utils/safeRemoteFetch', () => ({ safeRemoteFetch: vi.fn() }))
vi.mock('@/lib/services/pds/profile', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  syncHostedBlueskyProfile: vi.fn()
}))
vi.mock('@/lib/services/pds/profileQueue', () => ({
  enqueueHostedBlueskyProfileSync: vi.fn()
}))

const DIRECTORY = 'https://plc.directory'
const ROTATION_KEY_HEX =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
// did:plc's 72 hours.
const RECOVERY_WINDOW_MS = 72 * 60 * 60 * 1000
const PDS_HOSTNAME = `pds.${TEST_DOMAIN}`

const REVIEW_AGAIN =
  'The account changed since this review. Close it and review again.'

type Entry = {
  did: string
  operation: PlcSignedOperation
  cid: string
  nullified: boolean
  createdAt: string
}

describe('publishing the Spaces key', () => {
  const testDb = createTestDatabase()
  const { database, db } = testDb
  const originalPdsEnv = process.env.ACTIVITIES_BLUESKY_PDS
  const originalRotationKey = process.env.ACTIVITIES_BLUESKY_PDS_ROTATION_KEY
  let serverKey: Secp256k1Keypair

  // The stand-in PLC directory: it keeps `did:plc`'s ordering, signature and
  // `If-Match` rules, and a test can break one request with `answerWith`.
  const directory = new Map<string, Entry[]>()
  let posts: { did: string; operation: PlcSignedOperation; ifMatch?: string }[]
  let requests: string[]
  type Answer = { statusCode: number; body?: unknown } | Error | undefined
  let answerWith: (
    method: string,
    path: string,
    accept: () => Promise<Answer>
  ) => Promise<Answer> | Answer

  const standing = (did: string) =>
    (directory.get(did) ?? []).filter((entry) => !entry.nullified)

  const append = async (
    did: string,
    operation: PlcSignedOperation,
    createdAt = Date.now()
  ) => {
    const entry: Entry = {
      did,
      operation,
      cid: await cidForOperation(operation),
      nullified: false,
      createdAt: new Date(createdAt).toISOString()
    }
    directory.set(did, [...(directory.get(did) ?? []), entry])
    return entry
  }

  const dataOf = (did: string) => {
    const { rotationKeys, verificationMethods, alsoKnownAs, services } =
      standing(did).at(-1)!.operation
    return { did, rotationKeys, verificationMethods, alsoKnownAs, services }
  }

  const accept = async (
    did: string,
    operation: PlcSignedOperation,
    ifMatch?: string
  ): Promise<Answer> => {
    const last = standing(did).at(-1)
    if (last) {
      if (ifMatch !== undefined && ifMatch !== `"${last.cid}"`) {
        return { statusCode: 412, body: { message: 'If-Match failed' } }
      }
      if (
        operation.prev !== last.cid ||
        !(await verifyPlcOperationSignature(
          operation,
          last.operation.rotationKeys
        ))
      ) {
        return { statusCode: 400, body: { message: 'Not in order' } }
      }
    }
    await append(did, operation)
    return { statusCode: 200 }
  }

  const answer = async (
    method: string,
    url: string,
    body?: string,
    ifMatch?: string
  ): Promise<Answer> => {
    const [, did, ...rest] = url.slice(DIRECTORY.length).split('/')
    if (method === 'POST') {
      return accept(did, JSON.parse(body!) as PlcSignedOperation, ifMatch)
    }
    if (!directory.has(did)) return { statusCode: 404 }
    switch (rest.join('/')) {
      case 'log/last':
        return { statusCode: 200, body: standing(did).at(-1)!.operation }
      case 'log/audit':
        return { statusCode: 200, body: directory.get(did) }
      case 'data':
        return { statusCode: 200, body: dataOf(did) }
      default:
        throw new Error(`No ${url} here`)
    }
  }

  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    await database.createServedDomain({
      domain: TEST_DOMAIN,
      status: 'on',
      blueskyHostingPolicy: 'everyone'
    })
    serverKey = await Secp256k1Keypair.import(
      Buffer.from(ROTATION_KEY_HEX, 'hex')
    )
  })

  const setPdsEnv = ({
    enabled = true,
    spaces
  }: { enabled?: boolean; spaces?: unknown } = {}) => {
    process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
      [TEST_DOMAIN]: {
        enabled,
        hostname: PDS_HOSTNAME,
        ...(spaces ? { spaces } : {})
      }
    })
  }

  beforeEach(() => {
    setPdsEnv()
    process.env.ACTIVITIES_BLUESKY_PDS_ROTATION_KEY = ROTATION_KEY_HEX
    posts = []
    requests = []
    answerWith = (_method, _path, accept) => accept()
    vi.mocked(safeRemoteFetch)
      .mockReset()
      .mockImplementation(async ({ url, method = 'GET', headers, body }) => {
        const path = url.slice(DIRECTORY.length)
        const ifMatch = (headers as Record<string, string> | undefined)?.[
          'if-match'
        ]
        requests.push(`${method} ${path}`)
        if (method === 'POST') {
          posts.push({
            did: path.slice(1),
            operation: JSON.parse(body as string) as PlcSignedOperation,
            ifMatch
          })
        }
        const result = await answerWith(method, path, () =>
          answer(method, url, body as string | undefined, ifMatch)
        )
        if (result instanceof Error) throw result
        const { statusCode, body: json } = result!
        return {
          body: json === undefined ? '' : JSON.stringify(json),
          bodyTruncated: false,
          headers: {},
          statusCode,
          url
        }
      })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  afterAll(async () => {
    for (const [name, value] of [
      ['ACTIVITIES_BLUESKY_PDS', originalPdsEnv],
      ['ACTIVITIES_BLUESKY_PDS_ROTATION_KEY', originalRotationKey]
    ] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await database.destroy()
  })

  const createActor = async (): Promise<Actor> => {
    const username = `u${randomBytes(6).toString('hex')}`
    await database.createAccount({
      email: `${username}@${TEST_DOMAIN}`,
      username,
      passwordHash: TEST_PASSWORD_HASH,
      domain: TEST_DOMAIN,
      privateKey: `ap-priv-${username}`,
      publicKey: `ap-pub-${username}`
    })
    return (await database.getActorFromUsername({
      username,
      domain: TEST_DOMAIN
    }))!
  }

  // A hosted account on the stand-in directory, listed for Spaces, with the
  // requests its creation made forgotten.
  const hostAccount = async ({ listed = true } = {}) => {
    const actor = await createActor()
    const { repo } = await createHostedBlueskyAccount({
      database,
      actor,
      handle: `${actor.username}.${PDS_HOSTNAME}`
    })
    const { did } = repo!
    setPdsEnv({ spaces: { enabled: true, allowDids: listed ? [did] : [] } })
    posts = []
    requests = []
    return { actor, did }
  }

  const review = (actor: Actor) => reviewPdsKemPublish({ database, actor })
  const publish = (actor: Actor, reviewedPrev: string) =>
    publishPdsKemKey({ database, actor, reviewedPrev })
  const publishedAt = async (did: string) =>
    (await database.getPdsRepoKemKey({ did }))?.kemPublishedAt ?? null
  const identityEvents = async (did: string) =>
    (await database.listPdsEvents({ did, limit: 100 })).filter(
      (event) => event.type === 'identity'
    )

  // An operation someone else signs, as an owner with a recovery key does.
  const changeOutside = async (
    did: string,
    changes: Parameters<typeof createUpdateOperation>[0]['changes'],
    {
      signer = serverKey,
      createdAt = Date.now()
    }: { signer?: Secp256k1Keypair; createdAt?: number } = {}
  ) => {
    const last = standing(did).at(-1)!
    return append(
      did,
      await createUpdateOperation({
        previous: last.operation,
        previousCid: last.cid,
        changes,
        replaceKemKey: true,
        rotationKeypair: signer
      }),
      createdAt
    )
  }

  // Ages every entry, so what follows is judged alone.
  const age = (did: string, ms: number) => {
    for (const entry of directory.get(did)!) {
      entry.createdAt = new Date(Date.parse(entry.createdAt) - ms).toISOString()
    }
  }

  it('covers every directory request and inner wait with the lock', () => {
    // Three steps, each up to twice the timeout, and two 30-second waits for
    // the repo lock.
    expect(PLC_UPDATE_LOCK_MS).toBeGreaterThan(
      3 * 2 * PLC_DIRECTORY_TIMEOUT_MS + 2 * 30_000
    )
  })

  describe('review', () => {
    it('shows the exact change, and signs and submits nothing', async () => {
      const { actor, did } = await hostAccount()
      const last = standing(did).at(-1)!

      const result = await review(actor)

      const stored = (await database.getPdsRepoKemKey({ did }))!
      expect(result).toEqual({
        key: stored.kemKeyDid,
        prev: last.cid,
        alreadyPublished: false,
        checks: {
          canSign: true,
          hostedHere: true,
          unchanged: true,
          noOtherKey: true
        }
      })
      expect(result.key).toMatch(/^did:key:zDn/)
      expect(stored.kemPublishedAt).toBeNull()
      expect(requests.toSorted()).toEqual([
        `GET /${did}/data`,
        `GET /${did}/log/audit`,
        `GET /${did}/log/last`
      ])
      expect(standing(did)).toHaveLength(1)
      // A second review shows the same key.
      expect(await review(actor)).toEqual(result)
    })

    it.each<[string, (did: string) => Promise<unknown> | unknown, string]>([
      [
        'the server’s rotation key is gone',
        async (did) => {
          const owner = await Secp256k1Keypair.create()
          return changeOutside(did, { rotationKeys: [owner.did()] })
        },
        'canSign'
      ],
      [
        'the signing key is another',
        async (did) =>
          changeOutside(did, {
            verificationMethods: {
              atproto: (await Secp256k1Keypair.create()).did()
            }
          }),
        'hostedHere'
      ],
      [
        'the PDS is another server',
        (did) =>
          changeOutside(did, {
            services: {
              atproto_pds: {
                type: 'AtprotoPersonalDataServer',
                endpoint: 'https://pds.elsewhere.example'
              }
            }
          }),
        'hostedHere'
      ],
      [
        'the record names no PDS',
        (did) => changeOutside(did, { services: {} }),
        'hostedHere'
      ],
      [
        'the owner signed an operation less than 72 hours ago',
        async (did) => {
          const owner = await Secp256k1Keypair.create()
          await changeOutside(did, {
            rotationKeys: [owner.did(), serverKey.did()]
          })
          age(did, 2 * RECOVERY_WINDOW_MS)
          await changeOutside(
            did,
            {},
            {
              signer: owner,
              createdAt: Date.now() - RECOVERY_WINDOW_MS + 60_000
            }
          )
        },
        'unchanged'
      ],
      [
        'an operation was undone less than 72 hours ago',
        async (did) => {
          const undone = await changeOutside(did, {})
          undone.nullified = true
        },
        'unchanged'
      ],
      [
        'an operation has no readable date',
        async (did) => {
          const owner = await Secp256k1Keypair.create()
          await changeOutside(did, {
            rotationKeys: [owner.did(), serverKey.did()]
          })
          const entry = await changeOutside(did, {}, { signer: owner })
          entry.createdAt = 'soon'
        },
        'unchanged'
      ],
      [
        'the record lists another Spaces key',
        async (did) =>
          changeOutside(did, {
            verificationMethods: {
              ...standing(did).at(-1)!.operation.verificationMethods,
              atproto_kem: (await P256Keypair.create()).did()
            }
          }),
        'noOtherKey'
      ]
    ])(
      'fails its check, and publishes nothing, when %s',
      async (_name, change, failed) => {
        const { actor, did } = await hostAccount()
        await change(did)
        const before = JSON.stringify(directory.get(did))

        const result = await review(actor)

        expect(result.alreadyPublished).toBe(false)
        expect(
          Object.entries(result.checks)
            .filter(([, passed]) => !passed)
            .map(([name]) => name)
        ).toEqual([failed])
        await expect(publish(actor, result.prev)).rejects.toMatchObject({
          code: 'SpacesKeyConflict',
          statusCode: 409
        })
        expect(posts).toEqual([])
        expect(JSON.stringify(directory.get(did))).toBe(before)
        expect(await publishedAt(did)).toBeNull()
      }
    )

    it('passes once the owner’s own operation is 72 hours old', async () => {
      const { actor, did } = await hostAccount()
      const owner = await Secp256k1Keypair.create()
      await changeOutside(did, { rotationKeys: [owner.did(), serverKey.did()] })
      await changeOutside(did, {}, { signer: owner })
      age(did, RECOVERY_WINDOW_MS)

      expect((await review(actor)).checks.unchanged).toBe(true)
    })

    it.each<[string, (did: string) => (path: string, answer: Answer) => void]>([
      [
        'log and last operation',
        (did) => (path, result) => {
          if (path.endsWith('/log/audit')) {
            ;(result as { body: Entry[] }).body.push({
              ...directory.get(did)![0],
              operation: {
                ...directory.get(did)![0].operation,
                alsoKnownAs: ['at://other.example']
              }
            })
          }
        }
      ],
      [
        'data and last operation',
        () => (path, result) => {
          if (path.endsWith('/data')) {
            ;(result as { body: { alsoKnownAs: string[] } }).body.alsoKnownAs =
              ['at://other.example']
          }
        }
      ]
    ])(
      'asks to try again when the directory’s %s disagree',
      async (_name, breakAnswer) => {
        const { actor, did } = await hostAccount()
        const change = breakAnswer(did)
        answerWith = async (_method, path, accept) => {
          const result = structuredClone(await accept())
          change(path, result)
          return result
        }

        const errorSpy = vi.spyOn(logger, 'error')
        await expect(review(actor)).rejects.toMatchObject({
          code: 'SpacesKeyConflict',
          message:
            'The account’s identity record is changing right now. Try again shortly.'
        })
        expect(errorSpy).not.toHaveBeenCalled()
      }
    )

    it.each<
      [
        string,
        (
          did: string,
          forger: Secp256k1Keypair
        ) => Promise<{ last: PlcSignedOperation; audit: Entry[] }>
      ]
    >([
      [
        'the last operation',
        async (did, forger) => {
          const { operation } = standing(did).at(-1)!
          const last = {
            ...operation,
            rotationKeys: [forger.did(), ...operation.rotationKeys],
            alsoKnownAs: ['at://other.example'],
            sig: 'AAAA'
          }
          const audit = structuredClone(directory.get(did)!)
          Object.assign(audit.at(-1)!, {
            operation: last,
            cid: await cidForOperation(last)
          })
          return { last, audit }
        }
      ],
      [
        // The last one is the server's own, but follows an operation that no
        // key of the account signed.
        'an earlier operation',
        async (did, forger) => {
          const [genesis] = directory.get(did)!
          const forged = await createUpdateOperation({
            previous: genesis.operation,
            previousCid: genesis.cid,
            changes: { rotationKeys: [forger.did(), serverKey.did()] },
            rotationKeypair: forger
          })
          const last = await createUpdateOperation({
            previous: forged,
            previousCid: await cidForOperation(forged),
            changes: {},
            rotationKeypair: serverKey
          })
          const audit = [genesis]
          for (const operation of [forged, last]) {
            audit.push({
              ...genesis,
              operation,
              cid: await cidForOperation(operation)
            })
          }
          return { last, audit }
        }
      ]
    ])(
      'refuses a directory that forges %s, and signs nothing',
      async (_name, forge) => {
        const { actor, did } = await hostAccount()
        const { last, audit } = await forge(
          did,
          await Secp256k1Keypair.create()
        )
        const { rotationKeys, verificationMethods, alsoKnownAs, services } =
          last
        const forged: Record<string, unknown> = {
          'log/last': last,
          'log/audit': audit,
          data: {
            did,
            rotationKeys,
            verificationMethods,
            alsoKnownAs,
            services
          }
        }
        answerWith = (_method, path) => ({
          statusCode: 200,
          body: forged[path.slice(did.length + 2)]
        })

        const errorSpy = vi.spyOn(logger, 'error').mockReturnValue()
        const refusal = {
          code: 'SpacesKeyConflict',
          statusCode: 409,
          message:
            'This account’s identity record could not be verified, so its Spaces key cannot be published.'
        }
        await expect(review(actor)).rejects.toMatchObject(refusal)
        await expect(
          publish(actor, await cidForOperation(last))
        ).rejects.toMatchObject(refusal)
        expect(errorSpy).toHaveBeenCalledTimes(2)
        expect(errorSpy).toHaveBeenLastCalledWith({
          message: 'PLC directory audit log does not prove itself',
          did
        })
        expect(posts).toEqual([])
        expect(await publishedAt(did)).toBeNull()
      }
    )

    it('is limited per account and day', async () => {
      const { actor, did } = await hostAccount()
      const consume = vi.spyOn(database, 'consumeRateLimit')
      await review(actor)
      expect(consume).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          limit: HOSTED_BLUESKY_RATE_LIMITS.spacesKeyReview
        })
      )
      consume.mockResolvedValue({ allowed: false } as never)
      requests = []

      await expect(review(actor)).rejects.toMatchObject({ statusCode: 429 })
      expect(requests).toEqual([])
      expect(await publishedAt(did)).toBeNull()
    })
  })

  describe('refusals before anything is asked or created', () => {
    const expectUntouched = async (
      actor: Actor,
      did: string | null,
      error: object
    ) => {
      await expect(review(actor)).rejects.toMatchObject(error)
      await expect(publish(actor, 'bafyreviewed')).rejects.toMatchObject(error)
      expect(safeRemoteFetch).toHaveBeenCalledTimes(0)
      if (did) expect(await database.getPdsRepoKemKey({ did })).toBeNull()
    }

    it.each<[string, (did: string) => void]>([
      [
        'the account is not in allowDids',
        () =>
          setPdsEnv({
            spaces: {
              enabled: true,
              allowDids: ['did:plc:spacesonlyforthisone2345']
            }
          })
      ],
      [
        'Spaces is off for the domain',
        (did) => setPdsEnv({ spaces: { enabled: false, allowDids: [did] } })
      ],
      ['the domain has no Spaces setting', () => setPdsEnv()]
    ])('makes no request and no key when %s', async (_name, configure) => {
      const { actor, did } = await hostAccount()
      configure(did)
      vi.mocked(safeRemoteFetch).mockClear()

      await expectUntouched(actor, did, {
        code: 'SpacesNotAllowed',
        statusCode: 403
      })
      expect(
        (await getHostedBlueskyAccountState({ database, actor })).spacesKey
      ).toBeNull()
    })

    it('refuses an account turned off, moving, moved or deleted', async () => {
      const { actor, did } = await hostAccount()
      vi.mocked(safeRemoteFetch).mockClear()

      await writeStoredBlueskySession(database, did, {
        type: 'move-out',
        pdsUrl: 'https://dest.pds.example',
        destDid: 'did:web:dest.pds.example',
        handle: 'alice.dest.pds.example',
        accessJwt: 'a',
        refreshJwt: 'r',
        importedRev: null,
        switchedAt: null
      })
      await expectUntouched(actor, did, { code: 'MoveOutPending' })
      await database.deleteBlueskySession({ did })

      await deactivateHostedBlueskyAccount({ database, actor })
      await expectUntouched(actor, did, { code: 'HostedAccountInactive' })

      const repo = (await database.getPdsRepo({ did }))!
      const operation = JSON.parse(repo.plcOperation!) as PlcSignedOperation
      operation.services.atproto_pds.endpoint = 'https://pds.elsewhere.example'
      await database.updatePdsRepoIdentity({
        did,
        plcOperation: JSON.stringify(operation)
      })
      await expectUntouched(actor, did, { code: 'AccountMoved' })
      expect(
        (await getHostedBlueskyAccountState({ database, actor })).spacesKey
      ).toBeNull()

      await deleteHostedBlueskyAccount({ database, actor, confirmHandle: '' })
      await expectUntouched(actor, did, { code: 'HostedAccountNotFound' })
    })

    it('refuses a blocked actor and one whose account this is not', async () => {
      const { actor, did } = await hostAccount()
      const stranger = await createActor()
      vi.mocked(safeRemoteFetch).mockClear()

      await expectUntouched({ ...actor, suspendedAt: Date.now() }, did, {
        code: 'PdsNotAllowed'
      })
      await expectUntouched(
        { ...actor, account: { ...actor.account!, approvedAt: null } },
        did,
        { code: 'PdsNotAllowed' }
      )
      await expectUntouched(stranger, null, { code: 'HostedAccountNotFound' })

      // Suspended since the request read its actor.
      await db
        .updateTable('actors')
        .set({ suspendedAt: new Date() })
        .where('id', '=', actor.id)
        .execute()
      await expectUntouched(actor, did, { code: 'PdsNotAllowed' })
    })

    it('refuses without the server’s rotation key', async () => {
      const { actor, did } = await hostAccount()
      delete process.env.ACTIVITIES_BLUESKY_PDS_ROTATION_KEY
      vi.mocked(safeRemoteFetch).mockClear()

      await expectUntouched(actor, did, { code: 'RotationKeyMissing' })
    })
  })

  describe('publish', () => {
    it('adds only the reviewed key, reads it back, then records it', async () => {
      const { actor, did } = await hostAccount()
      const before = standing(did).at(-1)!
      const eventsBefore = (await identityEvents(did)).length
      const { key, prev } = await review(actor)
      requests = []

      const state = await publish(actor, prev)

      const [genesis, added, ...more] = directory.get(did)!
      expect(more).toEqual([])
      expect(genesis).toEqual(before)
      const { sig, ...operation } = added.operation
      const { sig: _sig, ...previous } = before.operation
      expect(operation).toEqual({
        ...previous,
        verificationMethods: {
          ...previous.verificationMethods,
          atproto_kem: key
        },
        prev
      })
      expect(
        await verifyPlcOperationSignature({ ...operation, sig }, [
          serverKey.did()
        ])
      ).toBe(true)
      expect(posts).toEqual([
        { did, operation: added.operation, ifMatch: `"${prev}"` }
      ])
      expect(requests.slice(-2).toSorted()).toEqual([
        `GET /${did}/data`,
        `GET /${did}/log/audit`
      ])

      const at = await publishedAt(did)
      expect(at).toBeGreaterThan(Date.now() - 60_000)
      expect(state.spacesKey).toEqual({ publishedAt: at })
      expect((await database.getPdsRepo({ did }))!.plcOperation).toBe(
        JSON.stringify(added.operation)
      )
      const events = await identityEvents(did)
      expect(events).toHaveLength(eventsBefore + 1)
      expect(decodePdsEvent(events.at(-1)!)).toMatchObject({
        type: 'identity',
        did,
        handle: `${actor.username}.${PDS_HOSTNAME}`
      })
    })

    it('answers with public data only', async () => {
      const { actor, did } = await hostAccount()
      const reviewed = await review(actor)
      const state = await publish(actor, reviewed.prev)
      const { kemKey } = (await database.getPdsRepoKemKey({ did }))!

      const answers = JSON.stringify([reviewed, state])
      expect(answers).not.toContain(kemKey)
      expect(answers).not.toContain(ROTATION_KEY_HEX)
      expect(answers).not.toMatch(/kemKey"|signingKey"|sig"/)
    })

    it('refuses once the account changed since the review', async () => {
      const { actor, did } = await hostAccount()
      const { prev } = await review(actor)
      await setHostedBlueskyRecoveryKey({
        database,
        actor,
        recoveryKeyDid: (await Secp256k1Keypair.create()).did()
      })
      posts = []

      await expect(publish(actor, prev)).rejects.toMatchObject({
        code: 'SpacesKeyConflict',
        message: REVIEW_AGAIN
      })
      expect(posts).toEqual([])
      expect(await publishedAt(did)).toBeNull()

      // The next review shows the account as it is now, and may be published.
      await publish(actor, (await review(actor)).prev)
      expect(await publishedAt(did)).not.toBeNull()
    })

    it('lets the directory refuse an operation that lost a race (If-Match)', async () => {
      const { actor, did } = await hostAccount()
      const { prev } = await review(actor)
      answerWith = async (method, _path, accept) => {
        // Another operation lands between the last read and the submit.
        if (method === 'POST') await changeOutside(did, {})
        return accept()
      }

      await expect(publish(actor, prev)).rejects.toMatchObject({
        code: 'SpacesKeyConflict',
        message: REVIEW_AGAIN
      })
      expect(posts).toHaveLength(1)
      expect(dataOf(did).verificationMethods).not.toHaveProperty('atproto_kem')
      expect(await publishedAt(did)).toBeNull()
    })

    it('asks to review again when the directory loses the race itself (409)', async () => {
      const { actor, did } = await hostAccount()
      const { prev } = await review(actor)
      answerWith = (method, _path, accept) =>
        method === 'POST'
          ? {
              statusCode: 409,
              body: {
                message:
                  'Proposed prev does not match the most recent operation'
              }
            }
          : accept()

      await expect(publish(actor, prev)).rejects.toMatchObject({
        code: 'SpacesKeyConflict',
        message: REVIEW_AGAIN
      })
      expect(await publishedAt(did)).toBeNull()
    })

    it.each<[string, (method: string, path: string) => Answer]>([
      [
        'the submit gets no answer',
        (method) =>
          method === 'POST' ? new Error('socket hang up') : undefined
      ],
      [
        'the submit gets a 503',
        (method) => (method === 'POST' ? { statusCode: 503 } : undefined)
      ],
      [
        'the log gets no answer on the way back',
        (_method, path) =>
          path.endsWith('/log/audit') ? new Error('timeout') : undefined
      ],
      [
        'the data gets a 502 on the way back',
        (_method, path) =>
          path.endsWith('/data') ? { statusCode: 502 } : undefined
      ]
    ])(
      'says that the key may be published when %s, and finishes later',
      async (_name, fail) => {
        const { actor, did } = await hostAccount()
        const { prev } = await review(actor)
        answerWith = async (method, path, accept) => {
          const result = await accept()
          return (posts.length > 0 && fail(method, path)) || result
        }

        await expect(publish(actor, prev)).rejects.toMatchObject({
          code: 'SpacesKeyConflict',
          statusCode: 409,
          message:
            'The directory did not answer. The key may already be published: wait a minute, then review again.'
        })
        expect(await publishedAt(did)).toBeNull()
        answerWith = (_method, _path, accept) => accept()

        const again = await review(actor)
        expect(again.alreadyPublished).toBe(true)
        await publish(actor, again.prev)
        expect(posts).toHaveLength(1)
        expect(await publishedAt(did)).not.toBeNull()
      }
    )

    it('says that the key may be published when the log read back does not prove itself', async () => {
      const { actor, did } = await hostAccount()
      const { prev } = await review(actor)
      answerWith = async (_method, path, accept) => {
        const result = structuredClone(await accept())
        if (posts.length > 0 && path.endsWith('/log/audit')) {
          ;(result as { body: Entry[] }).body[0].cid = 'bafyother'
        }
        return result
      }
      const errorSpy = vi.spyOn(logger, 'error').mockReturnValue()

      await expect(publish(actor, prev)).rejects.toMatchObject({
        code: 'SpacesKeyConflict',
        statusCode: 409,
        message:
          'The directory’s answer could not be verified. The key may already be published: wait a minute, then review again.'
      })
      expect(errorSpy).toHaveBeenCalledExactlyOnceWith({
        message: 'PLC directory audit log does not prove itself',
        did
      })
      expect(posts).toHaveLength(1)
      expect(await publishedAt(did)).toBeNull()
    })

    it('does not say so for a refusal, or before anything is sent', async () => {
      const { actor } = await hostAccount()
      const { prev } = await review(actor)
      answerWith = (method, _path, accept) =>
        method === 'POST' ? { statusCode: 400 } : accept()
      await expect(publish(actor, prev)).rejects.toMatchObject({
        name: 'PlcDirectoryError'
      })
      answerWith = () => new Error('timeout')
      await expect(publish(actor, prev)).rejects.toMatchObject({
        name: 'PlcDirectoryError'
      })
    })

    it.each<[string, string, (did: string) => Promise<unknown>]>([
      [
        'moved away',
        'AccountMoved',
        async (did) => {
          const repo = (await database.getPdsRepo({ did }))!
          const operation = JSON.parse(repo.plcOperation!) as PlcSignedOperation
          operation.services.atproto_pds.endpoint =
            'https://pds.elsewhere.example'
          await database.updatePdsRepoIdentity({
            did,
            plcOperation: JSON.stringify(operation)
          })
        }
      ],
      [
        'deleted',
        'HostedAccountNotFound',
        (did) => database.updatePdsRepoStatus({ did, status: 'deleted' })
      ]
    ])(
      'does not answer that an account %s meanwhile is published',
      async (_name, code, change) => {
        const { actor, did } = await hostAccount()
        const { prev } = await review(actor)
        answerWith = async (method, _path, accept) => {
          if (method === 'POST') await change(did)
          return accept()
        }

        await expect(publish(actor, prev)).rejects.toMatchObject({ code })
        expect(await publishedAt(did)).toBeNull()
      }
    )

    it('records a key whose accepted answer was lost, with no second operation', async () => {
      const { actor, did } = await hostAccount()
      const eventsBefore = (await identityEvents(did)).length
      const { key, prev } = await review(actor)
      answerWith = async (method, _path, accept) => {
        const result = await accept()
        return method === 'POST' ? new Error('socket hang up') : result
      }
      await expect(publish(actor, prev)).rejects.toMatchObject({
        code: 'SpacesKeyConflict'
      })
      expect(await publishedAt(did)).toBeNull()
      expect(await identityEvents(did)).toHaveLength(eventsBefore)
      answerWith = (_method, _path, accept) => accept()

      const again = await review(actor)
      expect(again).toMatchObject({ key, alreadyPublished: true })
      // Publish pressed again in the open dialog still sends the old `prev`.
      const state = await publish(actor, prev)

      expect(posts).toHaveLength(1)
      expect(standing(did)).toHaveLength(2)
      expect(state.spacesKey!.publishedAt).not.toBeNull()
      expect((await database.getPdsRepo({ did }))!.plcOperation).toBe(
        JSON.stringify(standing(did).at(-1)!.operation)
      )
      expect(await identityEvents(did)).toHaveLength(eventsBefore + 1)

      // Once recorded, another publish changes nothing.
      const at = await publishedAt(did)
      await publish(actor, again.prev)
      expect(posts).toHaveLength(1)
      expect(await publishedAt(did)).toBe(at)
      expect(await identityEvents(did)).toHaveLength(eventsBefore + 1)
    })

    it('signs the very same operation again when it never arrived', async () => {
      const { actor, did } = await hostAccount()
      const { prev } = await review(actor)
      answerWith = (method, _path, accept) =>
        method === 'POST' ? new Error('connect ETIMEDOUT') : accept()
      await expect(publish(actor, prev)).rejects.toThrow()
      answerWith = (_method, _path, accept) => accept()

      await publish(actor, prev)

      expect(posts).toHaveLength(2)
      expect(posts[1].operation).toEqual(posts[0].operation)
      expect(standing(did)).toHaveLength(2)
    })

    it('recovers when this server stops before recording the key', async () => {
      const { actor, did } = await hostAccount()
      const eventsBefore = (await identityEvents(did)).length
      const { prev } = await review(actor)
      vi.spyOn(database, 'publishPdsRepoKemKey').mockRejectedValueOnce(
        new Error('stopped')
      )
      await expect(publish(actor, prev)).rejects.toThrow('stopped')
      expect(await publishedAt(did)).toBeNull()

      await publish(actor, (await review(actor)).prev)

      expect(posts).toHaveLength(1)
      expect(await publishedAt(did)).not.toBeNull()
      expect(await identityEvents(did)).toHaveLength(eventsBefore + 1)
    })

    it.each<
      [string, (entries: Entry[], path: string, body: unknown) => unknown]
    >([
      [
        'data without the key',
        (_entries, path, body) => {
          if (!path.endsWith('/data')) return body
          const data = structuredClone(body) as {
            verificationMethods: Record<string, string>
          }
          delete data.verificationMethods.atproto_kem
          return data
        }
      ],
      [
        'something else changed too',
        (_entries, path, body) =>
          path.endsWith('/data')
            ? { ...(body as object), alsoKnownAs: ['at://other.example'] }
            : body
      ],
      [
        'the operation nullified',
        (_entries, path, body) =>
          path.endsWith('/log/audit')
            ? (body as Entry[]).map((entry, index) =>
                index === 1 ? { ...entry, nullified: true } : entry
              )
            : body
      ],
      [
        'a log that does not have it',
        (_entries, path, body) =>
          path.endsWith('/log/audit') ? (body as Entry[]).slice(0, 1) : body
      ]
    ])(
      'leaves the key unrecorded when it reads back %s',
      async (_name, change) => {
        const { actor, did } = await hostAccount()
        const { prev } = await review(actor)
        answerWith = async (method, path, accept) => {
          const result = await accept()
          return method === 'GET' && posts.length > 0
            ? {
                statusCode: 200,
                body: change(
                  directory.get(did)!,
                  path,
                  (result as { body: unknown }).body
                )
              }
            : result
        }

        await expect(publish(actor, prev)).rejects.toMatchObject({
          code: 'SpacesKeyConflict'
        })
        expect(posts).toHaveLength(1)
        expect(await publishedAt(did)).toBeNull()
      }
    )

    it('makes one operation and one event of publishes at the same time', async () => {
      const { actor, did } = await hostAccount()
      const eventsBefore = (await identityEvents(did)).length
      const { prev } = await review(actor)

      const states = await Promise.all(
        Array.from({ length: 5 }, () => publish(actor, prev))
      )

      expect(posts).toHaveLength(1)
      expect(standing(did)).toHaveLength(2)
      expect(await identityEvents(did)).toHaveLength(eventsBefore + 1)
      const at = await publishedAt(did)
      expect(states.map((state) => state.spacesKey)).toEqual(
        states.map(() => ({ publishedAt: at }))
      )
    })

    it('takes turns with a handle and a recovery key change', async () => {
      const { actor, did } = await hostAccount()
      const { key, prev } = await review(actor)
      const recoveryKeyDid = (await Secp256k1Keypair.create()).did()
      // Every directory request overlaps those of an update that did not wait.
      let active = 0
      let submitting = 0
      let publishHoldsLock!: () => void
      const publishing = new Promise<void>((resolve) => {
        publishHoldsLock = resolve
      })
      answerWith = async (method, _path, accept) => {
        // The publish asks the directory nothing before it has the lock.
        publishHoldsLock()
        active += 1
        if (method === 'POST') submitting = Math.max(submitting, active)
        await new Promise((resolve) => setTimeout(resolve, 5))
        const result = await accept()
        active -= 1
        return result
      }

      const handle = `${actor.username}.${PDS_HOSTNAME}`
      const published = publish(actor, prev)
      // The publish goes first: after another update it must be refused, since
      // the account is no longer as it was reviewed.
      await Promise.race([publishing, published])
      const results = await Promise.allSettled([
        published,
        changeHostedBlueskyHandle({ database, actor, handle }),
        setHostedBlueskyRecoveryKey({ database, actor, recoveryKeyDid })
      ])

      expect(results.map((result) => result.status)).toEqual([
        'fulfilled',
        'fulfilled',
        'fulfilled'
      ])
      expect(submitting).toBe(1)
      expect(standing(did)).toHaveLength(4)
      // The changes after the publish keep the key.
      expect(dataOf(did)).toMatchObject({
        verificationMethods: { atproto_kem: key },
        rotationKeys: [recoveryKeyDid, serverKey.did()]
      })
      expect((await database.getPdsRepo({ did }))!.plcOperation).toBe(
        JSON.stringify(standing(did).at(-1)!.operation)
      )
    })

    it.each<[string, (actor: Actor, prev: string) => Promise<unknown>]>([
      ['the publish', (actor, prev) => publish(actor, prev)],
      [
        'a handle change',
        (actor) =>
          changeHostedBlueskyHandle({
            database,
            actor,
            handle: `${actor.username}.${PDS_HOSTNAME}`
          })
      ],
      [
        'a recovery key change',
        (actor) =>
          setHostedBlueskyRecoveryKey({ database, actor, recoveryKeyDid: null })
      ]
    ])(
      'stops %s when a move started while it waited its turn',
      async (_name, update) => {
        const { actor, did } = await hostAccount()
        const { prev } = await review(actor)
        requests = []

        let waiting!: Promise<unknown>
        // The lock a move holds while it starts.
        await withPdsRepoLock(database, `actor:${actor.id}`, async () => {
          waiting = update(actor, prev).catch((error: unknown) => error)
          await new Promise((resolve) => setTimeout(resolve, 50))
          await writeStoredBlueskySession(database, did, {
            type: 'move-out',
            pdsUrl: 'https://dest.pds.example',
            destDid: 'did:web:dest.pds.example',
            handle: 'alice.dest.pds.example',
            accessJwt: 'a',
            refreshJwt: 'r',
            importedRev: null,
            switchedAt: null
          })
        })

        expect(await waiting).toMatchObject({ code: 'MoveOutPending' })
        expect(requests).toEqual([])
      }
    )

    // Runs `change` while `update` waits for the lock a move holds.
    const whileWaiting = async (
      actor: Actor,
      update: () => Promise<unknown>,
      change: () => Promise<unknown>
    ) => {
      requests = []
      let waiting!: Promise<unknown>
      await withPdsRepoLock(database, `actor:${actor.id}`, async () => {
        waiting = update().catch((error: unknown) => error)
        await new Promise((resolve) => setTimeout(resolve, 50))
        await change()
      })
      return waiting
    }
    const changeHandle = (
      actor: Actor,
      handle = `${actor.username}.${PDS_HOSTNAME}`
    ) => changeHostedBlueskyHandle({ database, actor, handle })
    const removeRecoveryKey = (actor: Actor) =>
      setHostedBlueskyRecoveryKey({ database, actor, recoveryKeyDid: null })

    it.each([
      ['a handle change', (actor: Actor) => changeHandle(actor)],
      ['a recovery key change', removeRecoveryKey]
    ])(
      'refuses %s that waited while its account was replaced, or its profile suspended',
      async (_name, update) => {
        const { actor, did } = await hostAccount()
        // Another account takes the profile's place; the change was not asked
        // for it.
        const replacement = `did:plc:${randomBytes(12)
          .toString('hex')
          .replace(/[0189]/g, 'a')}`
        expect(
          await whileWaiting(
            actor,
            () => update(actor),
            async () => {
              const repo = (await database.getPdsRepo({ did }))!
              await database.updatePdsRepoStatus({ did, status: 'deleted' })
              await database.createPdsRepo({
                did: replacement,
                actorId: repo.actorId,
                domain: repo.domain,
                signingKey: 'v1:other',
                signingKeyDid: repo.signingKeyDid
              })
            }
          )
        ).toMatchObject({ code: 'HostedAccountReplaced', statusCode: 409 })
        expect(requests).toEqual([])

        const other = await hostAccount()
        expect(
          await whileWaiting(
            other.actor,
            () => update(other.actor),
            () =>
              db
                .updateTable('actors')
                .set({ suspendedAt: new Date() })
                .where('id', '=', other.actor.id)
                .execute()
          )
        ).toMatchObject({ code: 'PdsNotAllowed' })
        expect(requests).toEqual([])
      }
    )

    it('stops a handle change when the account was turned off, or the handle taken, while it waited', async () => {
      const { actor, did } = await hostAccount()
      expect(
        await whileWaiting(
          actor,
          () => changeHandle(actor),
          () => database.updatePdsRepoStatus({ did, status: 'deactivated' })
        )
      ).toMatchObject({ code: 'HostedAccountInactive' })
      expect(requests).toEqual([])

      // The profile's PDS name is free until another account takes it.
      const first = await hostAccount()
      const second = await hostAccount()
      const handle = `${first.actor.username}.${PDS_HOSTNAME}`
      await database.updatePdsRepoIdentity({ did: first.did, handle: null })
      expect(
        await whileWaiting(
          first.actor,
          () => changeHandle(first.actor, handle),
          () => database.updatePdsRepoIdentity({ did: second.did, handle })
        )
      ).toMatchObject({ code: 'HandleTaken' })
      expect(requests).toEqual([])
    })

    it('allows five operations a day, and still records one that landed', async () => {
      const { actor, did } = await hostAccount()
      const { prev } = await review(actor)
      let land = false
      const losePosts: typeof answerWith = async (method, _path, accept) => {
        if (method !== 'POST') return accept()
        if (land) await accept()
        return new Error('timeout')
      }
      answerWith = losePosts
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        land = attempt === 5
        await expect(publish(actor, prev)).rejects.toThrow()
      }
      expect(posts).toHaveLength(5)

      await publish(actor, prev)
      expect(await publishedAt(did)).not.toBeNull()

      // The same budget with nothing landed: the sixth sends nothing.
      answerWith = (_method, _path, accept) => accept()
      const other = await hostAccount()
      const reviewed = await review(other.actor)
      answerWith = losePosts
      land = false
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        await expect(publish(other.actor, reviewed.prev)).rejects.toThrow()
      }
      posts = []
      await expect(publish(other.actor, reviewed.prev)).rejects.toMatchObject({
        statusCode: 429
      })
      expect(posts).toEqual([])
    })
  })

  describe('a published key', () => {
    it('stays published, with no operation, when Spaces is turned off', async () => {
      const { actor, did } = await hostAccount()
      await publish(actor, (await review(actor)).prev)
      const at = await publishedAt(did)
      posts = []

      setPdsEnv({ spaces: { enabled: true, allowDids: [] } })
      expect(
        (await getHostedBlueskyAccountState({ database, actor })).spacesKey
      ).toBeNull()
      setPdsEnv({ spaces: { enabled: true, allowDids: [did] } })
      expect(
        (await getHostedBlueskyAccountState({ database, actor })).spacesKey
      ).toEqual({ publishedAt: at })

      expect(posts).toEqual([])
      expect(dataOf(did).verificationMethods).toHaveProperty('atproto_kem')
    })

    it('is never dropped or changed by an update of this server', async () => {
      const { actor, did } = await hostAccount()
      const { atproto } = dataOf(did).verificationMethods
      const { key, prev } = await review(actor)
      await publish(actor, prev)

      for (const verificationMethods of [
        { atproto },
        { atproto, atproto_kem: (await P256Keypair.create()).did() }
      ] as Record<string, string>[]) {
        await expect(
          createChainedUpdate(did, serverKey, { verificationMethods })
        ).rejects.toMatchObject({ code: 'SpacesKeyKept' })
      }
      await expect(
        createChainedUpdate(did, serverKey, {
          verificationMethods: { atproto, atproto_kem: key }
        })
      ).resolves.toMatchObject({
        verificationMethods: { atproto, atproto_kem: key }
      })
    })
  })
})
