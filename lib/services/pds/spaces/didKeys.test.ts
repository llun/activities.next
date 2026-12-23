import { P256Keypair, Secp256k1Keypair } from '@atproto/crypto'

import type { Database } from '@/lib/database/types'
import {
  type SafeRemoteFetchResult,
  safeRemoteFetch
} from '@/lib/utils/safeRemoteFetch'

import {
  resetPdsDidKeyCacheForTests,
  resolvePdsSpaceSigningKey
} from './didKeys'

vi.mock('@/lib/utils/safeRemoteFetch', () => {
  const safeRemoteFetch = vi.fn()
  return { safeRemoteFetch, createSafeRemoteFetch: () => safeRemoteFetch }
})

const PLC = `did:plc:${'k'.repeat(24)}`
const WEB = 'did:web:keys.example'
const HOSTED_KEY = 'did:key:zHostedRowKey'
const REQ = new Request('https://pds.social.example/xrpc/x')

const hostedRow = (overrides: Record<string, unknown> = {}) => ({
  did: PLC,
  domain: 'social.example',
  handle: 'keys.pds.social.example',
  status: 'active',
  signingKeyDid: HOSTED_KEY,
  plcOperation: null,
  ...overrides
})

const databaseWith = (repo: unknown = null) => {
  const left = { allowed: true, remaining: 1 }
  const consumeRateLimit = vi.fn(async () => left)
  return {
    consumeRateLimit,
    database: {
      getPdsRepo: async () => repo,
      checkRateLimit: async () => left,
      consumeRateLimit
    } as unknown as Database
  }
}

const answer = (value: unknown, statusCode = 200): SafeRemoteFetchResult => ({
  body: JSON.stringify(value),
  bodyTruncated: false,
  headers: {},
  statusCode,
  url: ''
})

const plcData = (key: string | undefined, did = PLC) =>
  answer({
    did,
    rotationKeys: [],
    verificationMethods: key ? { atproto: key } : {},
    alsoKnownAs: [],
    services: {}
  })

const lookups = () => vi.mocked(safeRemoteFetch).mock.calls.length

// The hosted account the call that needs the key is about.
const ABOUT = 'did:plc:aboutaboutaboutaboutabou'

describe('resolvePdsSpaceSigningKey', () => {
  let key: string

  beforeAll(async () => {
    key = (await Secp256k1Keypair.create()).did()
  })

  beforeEach(() => {
    resetPdsDidKeyCacheForTests()
    vi.mocked(safeRemoteFetch).mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('answers a repo hosted here from its row, a refresh included', async () => {
    for (const status of ['active', 'deactivated', 'takendown']) {
      const { database, consumeRateLimit } = databaseWith(hostedRow({ status }))
      for (const refresh of [false, true]) {
        expect(
          await resolvePdsSpaceSigningKey(database, REQ, PLC, {
            about: ABOUT,
            forceRefresh: refresh
          })
        ).toBe(HOSTED_KEY)
      }
      expect(consumeRateLimit).not.toHaveBeenCalled()
    }
    expect(lookups()).toBe(0)
  })

  it('asks the directory about a repo that was deleted or moved out', async () => {
    vi.mocked(safeRemoteFetch).mockResolvedValue(plcData(key))
    for (const repo of [
      hostedRow({ status: 'deleted' }),
      hostedRow({
        handle: null,
        plcOperation: JSON.stringify({
          services: { atproto_pds: { endpoint: 'https://elsewhere.example' } }
        })
      })
    ]) {
      resetPdsDidKeyCacheForTests()
      expect(
        await resolvePdsSpaceSigningKey(databaseWith(repo).database, REQ, PLC, {
          about: ABOUT
        })
      ).toBe(key)
    }
    expect(lookups()).toBe(2)
  })

  it('remembers a key for 10 minutes and a missing one for one', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 0 })
    const { database, consumeRateLimit } = databaseWith()
    const resolve = () =>
      resolvePdsSpaceSigningKey(database, REQ, PLC, { about: ABOUT })

    vi.mocked(safeRemoteFetch).mockResolvedValue(plcData(undefined))
    await expect(resolve()).rejects.toMatchObject({
      code: 'BadJwtIss',
      statusCode: 401
    })
    vi.mocked(safeRemoteFetch).mockResolvedValue(plcData(key))
    vi.setSystemTime(60_000 - 1)
    await expect(resolve()).rejects.toThrow()
    expect(lookups()).toBe(1)

    vi.setSystemTime(60_000)
    expect(await resolve()).toBe(key)
    vi.setSystemTime(60_000 + 10 * 60_000 - 1)
    expect(await resolve()).toBe(key)
    expect(lookups()).toBe(2)
    vi.setSystemTime(60_000 + 10 * 60_000)
    expect(await resolve()).toBe(key)
    expect(lookups()).toBe(3)
    // Each network read is budgeted, for the client and the account.
    expect(consumeRateLimit).toHaveBeenCalledTimes(6)
  })

  describe('while the directory or host fails', () => {
    const MINUTE = 60_000
    let newKey: string

    beforeAll(async () => {
      newKey = (await P256Keypair.create()).did()
    })

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'], now: 0 })
    })

    // The answers that say nothing about the DID.
    const failures: [string, () => Promise<SafeRemoteFetchResult>][] = [
      ['no connection', () => Promise.reject(new Error('down'))],
      ['a server error', async () => answer({}, 503)],
      ['too many requests', async () => answer({}, 429)],
      ['a timeout answer', async () => answer({}, 408)]
    ]

    it.each(failures)(
      'keeps the last key for an hour after it was read, asking each minute (%s)',
      async (_name, fail) => {
        const { database, consumeRateLimit } = databaseWith()
        for (const [did, found] of [
          [PLC, plcData(key)],
          [
            WEB,
            answer({
              id: WEB,
              verificationMethod: [
                {
                  id: '#atproto',
                  type: 'Multikey',
                  publicKeyMultibase: key.slice('did:key:'.length)
                }
              ]
            })
          ]
        ] as const) {
          const resolve = () =>
            resolvePdsSpaceSigningKey(database, REQ, did, { about: ABOUT })
          vi.setSystemTime(0)
          vi.mocked(safeRemoteFetch).mockReset().mockResolvedValue(found)
          consumeRateLimit.mockClear()
          expect(await resolve()).toBe(key)

          vi.mocked(safeRemoteFetch).mockImplementation(fail)
          vi.setSystemTime(10 * MINUTE)
          expect(await resolve()).toBe(key)
          expect(lookups()).toBe(2)
          vi.setSystemTime(11 * MINUTE - 1)
          expect(await resolve()).toBe(key)
          expect(lookups()).toBe(2)
          vi.setSystemTime(11 * MINUTE)
          expect(await resolve()).toBe(key)
          expect(lookups()).toBe(3)
          // Every read is paid for, a failed one too, and at a host of the
          // DID's own from its budget as well.
          expect(consumeRateLimit).toHaveBeenCalledTimes(did === WEB ? 9 : 6)

          // The hour counts from the last good read, not from a failed one.
          vi.setSystemTime(60 * MINUTE - 1)
          expect(await resolve()).toBe(key)
          vi.setSystemTime(60 * MINUTE)
          await expect(resolve()).rejects.toMatchObject({ code: 'BadJwtIss' })
        }
      }
    )

    it('keeps it when a bad signature asks for a fresh read', async () => {
      const { database } = databaseWith()
      vi.mocked(safeRemoteFetch).mockResolvedValue(plcData(key))
      await resolvePdsSpaceSigningKey(database, REQ, PLC, { about: ABOUT })
      vi.mocked(safeRemoteFetch).mockRejectedValue(new Error('down'))
      expect(
        await resolvePdsSpaceSigningKey(database, REQ, PLC, {
          about: ABOUT,
          forceRefresh: true
        })
      ).toBe(key)
      expect(lookups()).toBe(2)
      // It is still fresh: the failed read took nothing off its 10 minutes.
      vi.setSystemTime(10 * MINUTE - 1)
      expect(
        await resolvePdsSpaceSigningKey(database, REQ, PLC, { about: ABOUT })
      ).toBe(key)
      expect(lookups()).toBe(2)
    })

    it('gives it up for any answer about the DID: another key, none, or no such DID', async () => {
      const { database } = databaseWith()
      const resolve = (refresh = false) =>
        resolvePdsSpaceSigningKey(database, REQ, PLC, {
          about: ABOUT,
          forceRefresh: refresh
        })
      for (const [response, expected] of [
        [plcData(newKey), newKey],
        [plcData(undefined), null],
        [plcData('did:key:zNotAKey'), null],
        [answer({ message: 'DID not registered' }, 404), null],
        [answer({ message: 'DID not available' }, 410), null]
      ] as const) {
        for (const refresh of [true, false]) {
          resetPdsDidKeyCacheForTests()
          vi.setSystemTime(0)
          vi.mocked(safeRemoteFetch).mockResolvedValue(plcData(key))
          expect(await resolve()).toBe(key)
          if (!refresh) vi.setSystemTime(10 * MINUTE)
          vi.mocked(safeRemoteFetch).mockResolvedValue(response)
          if (expected) expect(await resolve(refresh)).toBe(expected)
          else await expect(resolve(refresh)).rejects.toThrow()
          // The old key does not come back when the directory fails next.
          vi.mocked(safeRemoteFetch).mockRejectedValue(new Error('down'))
          vi.setSystemTime(Date.now() + 10 * MINUTE)
          if (expected) expect(await resolve(true)).toBe(expected)
          else await expect(resolve(true)).rejects.toThrow()
        }
      }
    })

    it('never puts an old key back over one another call has just read', async () => {
      const { database } = databaseWith()
      vi.mocked(safeRemoteFetch).mockResolvedValue(plcData(key))
      await resolvePdsSpaceSigningKey(database, REQ, PLC, { about: ABOUT })
      const refresh = () =>
        resolvePdsSpaceSigningKey(database, REQ, PLC, {
          about: ABOUT,
          forceRefresh: true
        })
      let failLater = (_error: Error) => {}
      vi.mocked(safeRemoteFetch)
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              failLater = reject
            })
        )
        .mockResolvedValueOnce(plcData(newKey))
      const slow = refresh()
      await vi.waitFor(() => expect(lookups()).toBe(2))
      expect(await refresh()).toBe(newKey)
      failLater(new Error('down'))
      expect(await slow).toBe(newKey)
      expect(
        await resolvePdsSpaceSigningKey(database, REQ, PLC, { about: ABOUT })
      ).toBe(newKey)
    })
  })

  it('takes no key from an answer about another DID, a failure, or an unusable key', async () => {
    const { database } = databaseWith()
    for (const [did, response] of [
      [PLC, plcData(key, `did:plc:${'z'.repeat(24)}`)],
      [PLC, plcData('did:key:zNotAKey')],
      [PLC, answer({ message: 'not found' }, 404)],
      [WEB, answer({ id: WEB }, 500)],
      [WEB, answer({ id: WEB })],
      [
        WEB,
        answer({
          id: WEB,
          verificationMethod: [
            { id: '#other', type: 'Multikey', publicKeyMultibase: key.slice(8) }
          ]
        })
      ],
      [
        WEB,
        answer({
          id: WEB,
          verificationMethod: [
            { id: '#atproto', type: 'JsonWebKey', publicKeyMultibase: 'z1' }
          ]
        })
      ]
    ] as const) {
      resetPdsDidKeyCacheForTests()
      vi.mocked(safeRemoteFetch).mockResolvedValue(response)
      await expect(
        resolvePdsSpaceSigningKey(database, REQ, did, { about: ABOUT }),
        response.body
      ).rejects.toMatchObject({ code: 'BadJwtIss', statusCode: 401 })
    }
  })

  it('refuses a DID over 512 characters before reading anything', async () => {
    const getPdsRepo = vi.fn(async () => null)
    const database = { getPdsRepo } as unknown as Database
    const did = (length: number) => 'did:web:'.padEnd(length, 'a')
    await expect(
      resolvePdsSpaceSigningKey(database, REQ, did(513), { about: ABOUT })
    ).rejects.toMatchObject({ code: 'BadJwtIss', statusCode: 401 })
    expect(getPdsRepo).not.toHaveBeenCalled()
    // One of 512 is looked for here, and names no host to ask.
    await expect(
      resolvePdsSpaceSigningKey(database, REQ, did(512), { about: ABOUT })
    ).rejects.toMatchObject({ code: 'BadJwtIss', statusCode: 401 })
    expect(getPdsRepo).toHaveBeenCalledTimes(1)
    expect(lookups()).toBe(0)
  })

  it('reads a P-256 key from a did:web document naming it by fragment alone', async () => {
    const webKey = (await P256Keypair.create()).did()
    vi.mocked(safeRemoteFetch).mockResolvedValue(
      answer({
        id: WEB,
        verificationMethod: [
          {
            id: '#atproto',
            type: 'Multikey',
            publicKeyMultibase: webKey.slice('did:key:'.length)
          }
        ]
      })
    )
    expect(
      await resolvePdsSpaceSigningKey(databaseWith().database, REQ, WEB, {
        about: ABOUT
      })
    ).toBe(webKey)
  })
})
