import dns from 'node:dns'
import { Resolver, lookup } from 'node:dns/promises'

import { DEFAULT_RESOLVE_HOST_TIMEOUT_MS } from '@/lib/utils/safeRemoteFetch'

import {
  guardedPushLookup,
  isAllowedPushEndpoint,
  isDeliverablePushEndpoint,
  pushDeliveryAgent
} from './pushEndpoint'

// Regression (F125): push endpoints were accepted as any `z.string().url()`
// and POSTed to on every notification, straight from the server.
const RESTRICTED_ENDPOINTS = [
  'http://push.example.com/endpoint',
  'https://user:pass@push.example.com/endpoint',
  'https://localhost/endpoint',
  'https://push.internal/endpoint',
  'https://127.0.0.1/endpoint',
  'https://10.0.0.5/endpoint',
  'https://169.254.169.254/latest/meta-data',
  'https://[::1]/endpoint',
  'not a url'
]

// A name's resolution arms a deadline; the mocked name servers answer at once,
// so it is cleared before it could fire.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('isAllowedPushEndpoint', () => {
  it('accepts a public https push service', async () => {
    await expect(
      isAllowedPushEndpoint('https://push.example.com/endpoint/abc')
    ).resolves.toBe(true)
  })

  it.each(RESTRICTED_ENDPOINTS)('refuses %s', async (endpoint: string) => {
    await expect(isAllowedPushEndpoint(endpoint)).resolves.toBe(false)
  })

  it('refuses a name that resolves to a private address', async () => {
    vi.mocked(lookup).mockResolvedValueOnce([
      { address: '10.1.2.3', family: 4 }
    ] as never)

    await expect(
      isAllowedPushEndpoint('https://push.attacker.example/endpoint')
    ).resolves.toBe(false)
  })
})

describe('isDeliverablePushEndpoint', () => {
  it('accepts a public https push service name', () => {
    expect(isDeliverablePushEndpoint('https://push.example.com/x')).toBe(true)
  })

  it.each(RESTRICTED_ENDPOINTS)('refuses %s', (endpoint: string) => {
    expect(isDeliverablePushEndpoint(endpoint)).toBe(false)
  })
})

describe('guardedPushLookup', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.mocked(lookup).mockReset()
  })

  type LookupOptions = { all?: boolean; family?: number }

  const resolve = (hostname: string, options: LookupOptions = {}) =>
    new Promise<{
      error: NodeJS.ErrnoException | null
      address: unknown
      family: unknown
    }>((done) => {
      guardedPushLookup(hostname, options, (error, address, family) =>
        done({ error, address, family })
      )
    })

  // The name servers the shared resolver asks: mocked globally to answer
  // what `lookup` answers, the whole record whatever the caller asked for.
  const stubLookup = (addresses: { address: string; family: number }[]) =>
    vi.mocked(lookup).mockResolvedValue(addresses as never)

  // Node's net layer calls the lookup with `all: true` when it races address
  // families (autoSelectFamily, on by default in Node 24) and without it
  // otherwise; the guard must refuse a mixed record either way.
  const CALLER_OPTIONS: [string, LookupOptions][] = [
    ['default options', {}],
    ['all: true', { all: true }]
  ]

  // Checked at CONNECT time, on the addresses the socket will use, so a
  // record rebound to a private address after subscribe is still refused.
  it.each(CALLER_OPTIONS)(
    'refuses a host that resolves to a private address (%s)',
    async (_, options) => {
      stubLookup([{ address: '192.168.1.10', family: 4 }])

      const { error } = await resolve('push.example.com', options)

      expect(error?.message).toMatch(/restricted address/)
    }
  )

  it.each(CALLER_OPTIONS)(
    'refuses a host when any one of its addresses is private (%s)',
    async (_, options) => {
      // The public answer comes FIRST: a guard that looked only at the
      // address the socket would pick by default would let this through.
      stubLookup([
        { address: '93.184.216.34', family: 4 },
        { address: '127.0.0.1', family: 4 }
      ])

      const { error } = await resolve('push.example.com', options)

      expect(error?.message).toMatch(/restricted address/)
    }
  )

  it('passes a public address through as (address, family) by default', async () => {
    stubLookup([{ address: '93.184.216.34', family: 4 }])

    const { error, address, family } = await resolve('push.example.com')

    expect(error).toBeNull()
    expect(address).toBe('93.184.216.34')
    expect(family).toBe(4)
  })

  it('passes the public record through as an array when asked for all', async () => {
    const record = [
      { address: '93.184.216.34', family: 4 },
      { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 }
    ]
    stubLookup(record)

    const { error, address } = await resolve('push.example.com', {
      all: true
    })

    expect(error).toBeNull()
    expect(address).toEqual(record)
  })

  it('answers only the family the caller asked for', async () => {
    stubLookup([
      { address: '93.184.216.34', family: 4 },
      { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 }
    ])

    const { error, address } = await resolve('push.example.com', {
      all: true,
      family: 6
    })

    expect(error).toBeNull()
    expect(address).toEqual([
      { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 }
    ])
  })

  it('answers ENOTFOUND, as dns.lookup does, when no address is of the family asked for', async () => {
    stubLookup([{ address: '93.184.216.34', family: 4 }])

    const { error } = await resolve('push.example.com', { family: 6 })

    expect(error).toMatchObject({
      code: 'ENOTFOUND',
      message: 'Unable to resolve remote host'
    })
  })

  it('refuses a private address of the family not asked for', async () => {
    // A guard that checked only the addresses of the asked family would
    // pass this record: its one IPv4 address is public.
    stubLookup([
      { address: '93.184.216.34', family: 4 },
      { address: 'fd00::1', family: 6 }
    ])

    const { error } = await resolve('push.example.com', { family: 4 })

    expect(error).toMatchObject({ code: 'ERESTRICTEDADDRESS' })
    expect(error?.name).toBe('RestrictedPushAddressError')
  })

  it('asks the name servers with a deadline instead of dns.lookup', async () => {
    const systemLookup = vi.spyOn(dns, 'lookup')
    const cancel = vi.spyOn(Resolver.prototype, 'cancel')
    // A name server that does not answer until the deadline cancels it.
    const resolve4 = vi
      .spyOn(Resolver.prototype, 'resolve4')
      .mockImplementation(
        () =>
          new Promise<string[]>((_resolve, reject) => {
            cancel.mockImplementation(() =>
              reject(
                Object.assign(new Error('cancelled'), { code: 'ECANCELLED' })
              )
            )
          })
      )
    vi.spyOn(Resolver.prototype, 'resolve6').mockRejectedValue(
      Object.assign(new Error('no data'), { code: 'ENODATA' })
    )

    const answer = resolve('push.example.com')
    await vi.advanceTimersByTimeAsync(DEFAULT_RESOLVE_HOST_TIMEOUT_MS - 1)
    expect(cancel).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    const { error } = await answer

    expect(resolve4).toHaveBeenCalledWith('push.example.com')
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(error?.message).toBe('Remote host name did not resolve in time')
    expect(systemLookup).not.toHaveBeenCalled()
  })

  it('is the lookup the delivery agent connects through', () => {
    expect(
      (pushDeliveryAgent as unknown as { options: { lookup?: unknown } })
        .options.lookup
    ).toBe(guardedPushLookup)
  })

  it('never keeps a delivery connection for another notification', () => {
    expect(pushDeliveryAgent).toMatchObject({
      keepAlive: false,
      options: expect.objectContaining({ maxCachedSessions: 0 })
    })
  })
})
