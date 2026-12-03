import got from 'got'
import { Readable } from 'node:stream'

import {
  OUTSIDE_SERVICE_TIMEOUT_MS,
  outsideServiceFetch
} from './outsideService'

const dns = vi.hoisted(() => ({
  options: [] as unknown[],
  resolve4: vi.fn(),
  resolve6: vi.fn(),
  cancel: vi.fn()
}))

// `safeRemoteFetch` itself is real here: only the name servers are not.
vi.mock('node:dns/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:dns/promises')>()),
  // One name server, whatever this machine has, so the timeout is the whole.
  getServers: () => ['127.0.0.1'],
  Resolver: class {
    // Which resolver this is, in the order they were made.
    index = dns.options.length
    resolve4 = dns.resolve4
    resolve6 = dns.resolve6
    cancel = () => dns.cancel(this.index)

    constructor(options: unknown) {
      dns.options.push(options)
    }
  }
}))

const dnsError = (code: string) =>
  Object.assign(new Error(`query ${code}`), { code })

// A call that would take a real connection if the address were accepted.
const call = () =>
  outsideServiceFetch({
    url: 'https://labeler.example/xrpc/com.atproto.moderation.createReport',
    maxRedirects: 0,
    timeoutInMilliseconds: 50
  })

describe('outsideServiceFetch', () => {
  beforeEach(() => {
    // The lookup's deadline is a timer no test waits for.
    vi.useFakeTimers()
    dns.options.length = 0
    dns.resolve4.mockReset()
    dns.resolve6.mockReset()
    dns.cancel.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('asks the name servers itself, once each, with the outside timeout', async () => {
    dns.resolve4.mockRejectedValue(dnsError('ENOTFOUND'))
    dns.resolve6.mockRejectedValue(dnsError('ENOTFOUND'))
    await expect(call()).rejects.toThrow()
    expect(dns.options).toEqual([
      { timeout: OUTSIDE_SERVICE_TIMEOUT_MS, tries: 1 }
    ])
    expect(dns.resolve4).toHaveBeenCalledWith('labeler.example')
    expect(dns.resolve6).toHaveBeenCalledWith('labeler.example')
  })

  it('refuses a name that does not resolve as it refuses a private address', async () => {
    const cases: Array<[string, () => void, string]> = [
      [
        'no such name',
        () => {
          dns.resolve4.mockRejectedValue(dnsError('ENOTFOUND'))
          dns.resolve6.mockRejectedValue(dnsError('ENODATA'))
        },
        'Unable to resolve remote host'
      ],
      [
        'the name servers did not answer',
        () => {
          dns.resolve4.mockRejectedValue(dnsError('ETIMEOUT'))
          dns.resolve6.mockRejectedValue(dnsError('ESERVFAIL'))
        },
        'Unable to resolve remote host'
      ],
      [
        'a private IPv4 address',
        () => {
          dns.resolve4.mockResolvedValue(['10.0.0.1'])
          dns.resolve6.mockRejectedValue(dnsError('ENODATA'))
        },
        'Unsafe remote address: 10.0.0.1'
      ],
      [
        'a private IPv6 address',
        () => {
          dns.resolve4.mockRejectedValue(dnsError('ENODATA'))
          dns.resolve6.mockResolvedValue(['fd00::1'])
        },
        'Unsafe remote address: fd00::1'
      ],
      [
        'a private address beside a public one',
        () => {
          dns.resolve4.mockResolvedValue(['8.8.8.8'])
          dns.resolve6.mockResolvedValue(['fd00::1'])
        },
        'Unsafe remote address: fd00::1'
      ]
    ]
    for (const [name, answer, message] of cases) {
      answer()
      const error = await call().catch((caught: unknown) => caught)
      // One error code for all of them: the answer an app gets does not tell
      // a name inside this server's network from one that does not exist.
      expect([name, error]).toEqual([
        name,
        expect.objectContaining({ code: 'ERR_UNSAFE_REMOTE_URL', message })
      ])
    }
  })

  it('gives a lookup the timeout and no longer, whatever the name servers do', async () => {
    let cancelPending = () => {}
    const pending = () =>
      new Promise<string[]>((_resolve, reject) => {
        const previous = cancelPending
        cancelPending = () => {
          previous()
          reject(dnsError('ECANCELLED'))
        }
      })
    dns.resolve4.mockImplementation(pending)
    dns.resolve6.mockImplementation(pending)
    dns.cancel.mockImplementation(() => cancelPending())

    const refused = expect(call()).rejects.toMatchObject({
      code: 'ERR_UNSAFE_REMOTE_URL'
    })
    await vi.advanceTimersByTimeAsync(OUTSIDE_SERVICE_TIMEOUT_MS - 1)
    expect(dns.cancel).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(dns.cancel).toHaveBeenCalledTimes(1)
    await refused
  })

  it('gives each lookup a resolver and a deadline of its own', async () => {
    // Each lookup asks twice, so resolver `index` holds two of these.
    const rejecters: Array<() => void> = []
    const pending = () =>
      new Promise<string[]>((_resolve, reject) => {
        rejecters.push(() => reject(dnsError('ECANCELLED')))
      })
    dns.resolve4.mockImplementation(pending)
    dns.resolve6.mockImplementation(pending)
    dns.cancel.mockImplementation((index: number) => {
      rejecters[index * 2]()
      rejecters[index * 2 + 1]()
    })
    const settled = (lookup: Promise<unknown>) =>
      lookup.then(
        () => 'answered',
        (error: { code?: string }) => error.code
      )

    const first = settled(call())
    await vi.advanceTimersByTimeAsync(1000)
    const second = settled(call())
    expect(dns.options).toHaveLength(2)

    // The first lookup's deadline ends the first lookup only.
    await vi.advanceTimersByTimeAsync(OUTSIDE_SERVICE_TIMEOUT_MS - 1000)
    expect(dns.cancel.mock.calls).toEqual([[0]])
    expect(await first).toBe('ERR_UNSAFE_REMOTE_URL')

    await vi.advanceTimersByTimeAsync(1000)
    expect(dns.cancel.mock.calls).toEqual([[0], [1]])
    expect(await second).toBe('ERR_UNSAFE_REMOTE_URL')
  })

  it('leaves no timer behind once the name servers answered', async () => {
    dns.resolve4.mockResolvedValue(['10.0.0.1'])
    dns.resolve6.mockRejectedValue(dnsError('ENODATA'))
    await expect(call()).rejects.toMatchObject({
      code: 'ERR_UNSAFE_REMOTE_URL'
    })
    expect(vi.getTimerCount()).toBe(0)
    expect(dns.cancel).not.toHaveBeenCalled()
  })

  it('never reuses a connection, even when the caller asks to', async () => {
    dns.resolve4.mockResolvedValue(['93.184.216.34'])
    dns.resolve6.mockRejectedValue(dnsError('ENODATA'))
    const stream = vi.spyOn(got, 'stream').mockImplementation((() => {
      const response = new Readable({ read() {} })
      process.nextTick(() => {
        response.emit('response', { headers: {}, statusCode: 200 })
        response.push('ok')
        response.push(null)
      })
      return response
    }) as never)

    await expect(
      outsideServiceFetch({
        url: 'https://labeler.example/xrpc/app.bsky.labeler.getServices',
        reuseConnections: true,
        timeoutInMilliseconds: 50
      })
    ).resolves.toMatchObject({ body: 'ok' })

    expect(stream).toHaveBeenCalledTimes(1)
    // got.stream(url, options)
    expect((stream.mock.calls[0] as unknown[])[1]).toMatchObject({
      agent: { https: expect.objectContaining({ keepAlive: false }) },
      http2: false
    })
    stream.mockRestore()
  })
})
