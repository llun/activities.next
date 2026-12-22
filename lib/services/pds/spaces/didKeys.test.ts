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
  const consumeRateLimit = vi.fn(async () => ({ allowed: true }))
  return {
    consumeRateLimit,
    database: {
      getPdsRepo: async () => repo,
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
          await resolvePdsSpaceSigningKey(database, REQ, PLC, refresh)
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
        await resolvePdsSpaceSigningKey(databaseWith(repo).database, REQ, PLC)
      ).toBe(key)
    }
    expect(lookups()).toBe(2)
  })

  it('remembers a key for 10 minutes and a missing one for one', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 0 })
    const { database, consumeRateLimit } = databaseWith()
    const resolve = () => resolvePdsSpaceSigningKey(database, REQ, PLC)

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
    // One budgeted lookup per network read.
    expect(consumeRateLimit).toHaveBeenCalledTimes(3)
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
        resolvePdsSpaceSigningKey(database, REQ, did),
        response.body
      ).rejects.toMatchObject({ code: 'BadJwtIss', statusCode: 401 })
    }
  })

  it('refuses a DID over 512 characters before reading anything', async () => {
    const getPdsRepo = vi.fn(async () => null)
    const database = { getPdsRepo } as unknown as Database
    const did = (length: number) => 'did:web:'.padEnd(length, 'a')
    await expect(
      resolvePdsSpaceSigningKey(database, REQ, did(513))
    ).rejects.toMatchObject({ code: 'BadJwtIss', statusCode: 401 })
    expect(getPdsRepo).not.toHaveBeenCalled()
    // One of 512 is looked for here, and names no host to ask.
    await expect(
      resolvePdsSpaceSigningKey(database, REQ, did(512))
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
      await resolvePdsSpaceSigningKey(databaseWith().database, REQ, WEB)
    ).toBe(webKey)
  })
})
