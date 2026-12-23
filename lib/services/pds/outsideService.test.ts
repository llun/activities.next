import { logger } from '@/lib/utils/logger'
import {
  type SafeRemoteFetchResult,
  safeRemoteFetch
} from '@/lib/utils/safeRemoteFetch'

import {
  forgetOutsideServiceOrigin,
  readDidWebDocument,
  resolveOutsideServiceOrigin
} from './outsideService'

vi.mock('@/lib/utils/safeRemoteFetch', () => {
  const safeRemoteFetch = vi.fn()
  return {
    safeRemoteFetch,
    // The fetch built for hosts an app chose: here it is the same mock.
    createSafeRemoteFetch: () => safeRemoteFetch
  }
})

const FOUND_MS = 10 * 60 * 1000
const MISSING_MS = 60 * 1000
const CACHED_SERVICES = 10_000
const ACCOUNT = `did:plc:${'a'.repeat(24)}`
const OTHER_ACCOUNT = `did:plc:${'b'.repeat(24)}`

const allowed = async () => ({
  allowed: true,
  retryAfterSeconds: 0,
  limit: 0,
  remaining: 0,
  resetAt: 0,
  durationSeconds: 0
})

// The DID document of a did:web, naming each service at its address.
const didDocument = (
  did: string,
  services: Record<string, string>
): SafeRemoteFetchResult => ({
  body: JSON.stringify({
    id: did,
    service: Object.entries(services).map(([id, serviceEndpoint]) => ({
      id: `#${id}`,
      type: 'Service',
      serviceEndpoint
    }))
  }),
  bodyTruncated: false,
  headers: {},
  statusCode: 200,
  url: ''
})

// Every did:web host answers a document naming a labeler at `mod.<host>`.
const answerEveryHost = () =>
  vi.mocked(safeRemoteFetch).mockImplementation(async ({ url }) => {
    const { hostname } = new URL(url)
    return didDocument(`did:web:${hostname}`, {
      atproto_labeler: `https://mod.${hostname}`
    })
  })

const lookups = () => vi.mocked(safeRemoteFetch).mock.calls.length

const labeler = (did: string, spend = allowed, account = ACCOUNT) =>
  resolveOutsideServiceOrigin(did, 'atproto_labeler', account, spend)

// Each test names hosts no other test uses: the remembered addresses outlive
// a test.
describe('resolveOutsideServiceOrigin', () => {
  beforeEach(() => {
    vi.mocked(safeRemoteFetch).mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('keeps the addresses of two services of one DID apart', async () => {
    const did = 'did:web:both.example'
    vi.mocked(safeRemoteFetch).mockResolvedValue(
      didDocument(did, {
        atproto_labeler: 'https://mod.both.example',
        bsky_fg: 'https://feeds.both.example'
      })
    )
    expect(await labeler(did)).toBe('https://mod.both.example')
    expect(
      await resolveOutsideServiceOrigin(did, 'bsky_fg', ACCOUNT, allowed)
    ).toBe('https://feeds.both.example')
  })

  it('remembers an address for the account that asked, and no other', async () => {
    answerEveryHost()
    const did = 'did:web:own.example'
    const spend = vi.fn(allowed)

    await labeler(did, spend)
    await labeler(did, spend)
    expect(lookups()).toBe(1)

    // Another account's call is neither answered nor made quicker by it.
    expect(await labeler(did, spend, OTHER_ACCOUNT)).toBe(
      'https://mod.own.example'
    )
    expect(lookups()).toBe(2)
    expect(spend).toHaveBeenCalledTimes(2)
  })

  it('reads an address again once told to forget it, a missing one too', async () => {
    const did = 'did:web:forgotten.example'
    vi.mocked(safeRemoteFetch).mockResolvedValue(didDocument(did, {}))
    expect(await labeler(did)).toBeNull()
    answerEveryHost()
    forgetOutsideServiceOrigin(did, 'atproto_labeler', OTHER_ACCOUNT)
    expect(await labeler(did)).toBeNull()
    forgetOutsideServiceOrigin(did, 'atproto_labeler', ACCOUNT)
    expect(await labeler(did)).toBe('https://mod.forgotten.example')
  })

  it('ends a lookup with the caller’s signal', async () => {
    const { signal } = new AbortController()
    vi.mocked(safeRemoteFetch).mockRejectedValue(new Error('no network'))
    for (const did of [
      'did:web:deadline.example',
      `did:plc:${'d'.repeat(24)}`
    ]) {
      await resolveOutsideServiceOrigin(did, 'bsky_fg', ACCOUNT, allowed, {
        signal
      })
      expect(vi.mocked(safeRemoteFetch).mock.calls.at(-1)![0].signal, did).toBe(
        signal
      )
    }
  })

  it('remembers a found address for 10 minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 0 })
    answerEveryHost()
    const did = 'did:web:found.example'

    expect(await labeler(did)).toBe('https://mod.found.example')
    vi.setSystemTime(FOUND_MS - 1)
    await labeler(did)
    expect(lookups()).toBe(1)

    vi.setSystemTime(FOUND_MS)
    await labeler(did)
    expect(lookups()).toBe(2)
  })

  it('asks about a service it could not find again after one minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 0 })
    const did = 'did:web:missing.example'
    // Not found, whatever the body of the answer says.
    vi.mocked(safeRemoteFetch).mockResolvedValue({
      ...didDocument(did, { atproto_labeler: 'https://mod.missing.example' }),
      statusCode: 404
    })

    expect(await labeler(did)).toBeNull()
    vi.setSystemTime(MISSING_MS - 1)
    await labeler(did)
    expect(lookups()).toBe(1)

    vi.setSystemTime(MISSING_MS)
    await labeler(did)
    expect(lookups()).toBe(2)
  })

  it('drops only the oldest address once it remembers as many as it may', async () => {
    answerEveryHost()
    const dids = Array.from(
      { length: CACHED_SERVICES + 1 },
      (_, index) => `did:web:cap-${index}.example`
    )
    // That many new addresses push out whatever was remembered before them.
    for (const did of dids.slice(0, CACHED_SERVICES)) await labeler(did)
    const before = lookups()

    await labeler(dids[CACHED_SERVICES])
    await labeler(dids[1])
    expect(lookups() - before).toBe(1)

    await labeler(dids[0])
    expect(lookups() - before).toBe(2)
  })

  it('neither asks about nor remembers a DID no directory holds', async () => {
    answerEveryHost()
    const info = vi.spyOn(logger, 'info')
    const spend = vi.fn(allowed)
    const kept = 'did:web:kept.example'
    await labeler(kept)

    const unusable = [
      'did:plc:abc',
      'did:plc:ABCDEFGHIJKLMNOPQRSTUVWX',
      `did:plc:${'a'.repeat(25)}`,
      'did:key:zQ3shokFTS3brHcDQrn82RUDfCZESWL1ZdCEJwekUDPQiYBme',
      'did:web:localhost',
      'did:web:labeler.example%3A8443',
      // A label of 64 characters, and a name of 255.
      `did:web:${'a'.repeat(64)}.example`,
      `did:web:${`${'a'.repeat(60)}.`.repeat(4)}example.com`
    ]
    for (let index = 0; index < CACHED_SERVICES; index += 1) {
      unusable.push(`did:plc:A${index}`)
    }
    for (const did of unusable) expect(await labeler(did, spend)).toBeNull()

    // Still remembered: none of them took its place.
    await labeler(kept)
    expect(lookups()).toBe(1)
    expect(spend).not.toHaveBeenCalled()
    expect(info).not.toHaveBeenCalled()
  })

  it('takes a host name of 253 characters with labels of 63', async () => {
    const host = `${`${'a'.repeat(63)}.`.repeat(3)}${'b'.repeat(57)}.com`
    expect(host).toHaveLength(253)
    const did = `did:web:${host}`
    vi.mocked(safeRemoteFetch).mockResolvedValue(
      didDocument(did, { atproto_labeler: `https://${host}` })
    )
    expect(await labeler(did)).toBe(`https://${host}`)
  })

  it('spends the caller’s lookup budget only for an address it has to ask for', async () => {
    answerEveryHost()
    const spend = vi.fn(allowed)
    const did = 'did:web:budget.example'
    await labeler(did, spend)
    await labeler(did, spend)
    expect(spend).toHaveBeenCalledTimes(1)

    const refusal = {
      allowed: false,
      retryAfterSeconds: 42,
      limit: 0,
      remaining: 0,
      resetAt: 0,
      durationSeconds: 0
    }
    const refused = 'did:web:budget-spent.example'
    expect(await labeler(refused, async () => refusal)).toBe(refusal)
    expect(lookups()).toBe(1)
    // A refusal is not remembered as a missing service.
    expect(await labeler(refused)).toBe('https://mod.budget-spent.example')
  })

  it('says once, and not as a warning, that an address could not be read', async () => {
    const info = vi.spyOn(logger, 'info')
    const warn = vi.spyOn(logger, 'warn')
    vi.mocked(safeRemoteFetch).mockRejectedValue(new Error('connect ETIMEDOUT'))
    const did = 'did:web:unreadable.example'

    expect(await labeler(did)).toBeNull()
    expect(await labeler(did)).toBeNull()
    expect(info).toHaveBeenCalledTimes(1)
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({ did, serviceId: 'atproto_labeler' })
    )
    expect(warn).not.toHaveBeenCalled()
  })

  it('leaves the DID and the error itself out of the log for a private lookup', async () => {
    const info = vi.spyOn(logger, 'info')
    const did = 'did:web:private.example'
    vi.mocked(safeRemoteFetch).mockRejectedValue(
      Object.assign(new Error('connect ECONNREFUSED private.example'), {
        code: 'ECONNREFUSED'
      })
    )
    expect(
      await resolveOutsideServiceOrigin(did, 'atproto_pds', ACCOUNT, allowed, {
        isPrivate: true
      })
    ).toBeNull()
    expect(info.mock.calls).toEqual([
      [
        {
          message: expect.any(String),
          serviceId: 'atproto_pds',
          error: 'Error',
          code: 'ECONNREFUSED',
          statusCode: null
        }
      ]
    ])

    // An answer has no code: its status says what went wrong.
    vi.mocked(safeRemoteFetch).mockResolvedValue({
      ...didDocument(did, {}),
      statusCode: 503
    })
    for (const [asked, error] of [
      ['did:web:private-down.example', 'Error'],
      [`did:plc:${'p'.repeat(24)}`, 'PlcDirectoryError']
    ]) {
      info.mockClear()
      expect(
        await resolveOutsideServiceOrigin(
          asked,
          'atproto_pds',
          ACCOUNT,
          allowed,
          { isPrivate: true }
        )
      ).toBeNull()
      expect(info.mock.calls).toEqual([
        [
          {
            message: expect.any(String),
            serviceId: 'atproto_pds',
            error,
            code: null,
            statusCode: 503
          }
        ]
      ])
    }
  })

  it('takes only an https origin on a public host name and the default port', async () => {
    const endpoints: Array<[string, string | null]> = [
      ['https://mod.example', 'https://mod.example'],
      ['https://mod.example/', 'https://mod.example'],
      ['https://mod.example:443', 'https://mod.example'],
      ['https://MOD.example', 'https://mod.example'],
      ['http://mod.example', null],
      ['https://user:pass@mod.example', null],
      ['https://mod.example/api', null],
      ['https://mod.example/?a=1', null],
      ['https://mod.example:8443', null],
      ['https://203.0.113.7', null],
      ['https://[2001:db8::1]', null],
      ['https://mod', null],
      ['https://localhost', null],
      ['mod.example', null]
    ]
    for (const [index, [serviceEndpoint, origin]] of endpoints.entries()) {
      const did = `did:web:endpoint-${index}.example`
      vi.mocked(safeRemoteFetch).mockResolvedValue(
        didDocument(did, { atproto_labeler: serviceEndpoint })
      )
      expect([serviceEndpoint, await labeler(did)]).toEqual([
        serviceEndpoint,
        origin
      ])
    }
  })
})

describe('readDidWebDocument', () => {
  it('tells a host that has no document from one that cannot say', async () => {
    const did = 'did:web:document.example'
    const answers = (statusCode: number) =>
      vi
        .mocked(safeRemoteFetch)
        .mockResolvedValue({ ...didDocument(did, {}), statusCode })
    answers(200)
    expect(await readDidWebDocument(did)).toMatchObject({ id: did })
    for (const status of [301, 403, 404, 410]) {
      answers(status)
      expect(await readDidWebDocument(did), String(status)).toBeNull()
    }
    for (const status of [408, 429, 500, 503]) {
      answers(status)
      await expect(readDidWebDocument(did), String(status)).rejects.toThrow()
    }
  })
})
