/** @vitest-size medium */
import { readFileSync } from 'node:fs'
import http2 from 'node:http2'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { createSafeRemoteFetch } from './safeRemoteFetch'

// `safeRemoteFetch` resolves a hostname once, checks every answer, and pins the
// result into the connection through `createFixedDnsLookup` so the transport
// cannot resolve the name again (the DNS-rebinding race). This drives the
// real `safeRemoteFetch` against a real TLS server that speaks HTTP/2 and
// HTTP/1.1, and proves the transport actually consults the pinned lookup on
// both paths: a connection of its own over HTTP/1.1 by default, and one
// shared HTTP/2 session with `reuseConnections`.
//
// The URL names `localhost`; the injected resolver pins 127.0.0.1, where the
// server listens. The lookup handed to `got` is wrapped so the test can see it
// being called: a transport that resolved the name itself would never call it.
const fixtureDir = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '__fixtures__/pinnedLookup'
)
const cert = readFileSync(path.join(fixtureDir, 'cert.pem'))
const key = readFileSync(path.join(fixtureDir, 'key.pem'))

const { lookupCalls } = vi.hoisted(() => ({ lookupCalls: [] as string[] }))

// The guard rejects a non-public address, but this test is about the transport
// honouring the pinned lookup, not the address policy (covered elsewhere).
vi.mock('@/lib/utils/unsafeAddress', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/utils/unsafeAddress')>()
  return { ...actual, isUnsafeAddress: () => false }
})

// `got` is mocked globally; use the real one, accepting only the test-only
// self-signed certificate. The `dnsLookup` the transport passes is wrapped so
// the test can observe it, then delegated to unchanged. One wrapper per
// lookup: got keys an HTTP/2 session on the lookup function.
vi.mock('got', async () => {
  const actual = await vi.importActual<typeof import('got')>('got')
  const observedLookups = new WeakMap<object, (...args: unknown[]) => void>()
  const observe = (dnsLookup: (...args: unknown[]) => void) => {
    let observed = observedLookups.get(dnsLookup)
    if (!observed) {
      observed = (...args: unknown[]) => {
        lookupCalls.push(String(args[0]))
        return dnsLookup(...args)
      }
      observedLookups.set(dnsLookup, observed)
    }
    return observed
  }
  return {
    __esModule: true,
    default: {
      stream: (url: string, options: Record<string, unknown>) => {
        const dnsLookup = options.dnsLookup as
          ((...args: unknown[]) => void) | undefined
        const observedLookup = dnsLookup ? observe(dnsLookup) : undefined
        return actual.default.stream(url, {
          ...options,
          ...(observedLookup ? { dnsLookup: observedLookup } : {}),
          https: { rejectUnauthorized: false }
        })
      }
    }
  }
})

describe('pinned DNS lookup', () => {
  let server: http2.Http2SecureServer
  let port: number
  let connections = 0
  const requests: string[] = []
  const sessions = new Set<http2.ServerHttp2Session>()

  beforeAll(async () => {
    server = http2.createSecureServer({ allowHTTP1: true, cert, key })
    server.on('secureConnection', () => {
      connections += 1
    })
    server.on('session', (session) => {
      sessions.add(session)
      session.once('close', () => sessions.delete(session))
    })
    server.on('request', (request, response) => {
      requests.push(`${request.httpVersion} ${request.url}`)
      response.writeHead(200, { 'content-type': 'text/plain' })
      response.end('pinned')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
  })

  afterAll(async () => {
    for (const session of sessions) session.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  const safeRemoteFetch = createSafeRemoteFetch({
    resolveHost: async () => [{ address: '127.0.0.1', family: 4 }]
  })

  it('connects to the pinned address over a connection of its own by default', async () => {
    lookupCalls.length = 0
    const before = connections

    for (const path of ['/own-1', '/own-2']) {
      const result = await safeRemoteFetch({
        timeoutInMilliseconds: 5000,
        url: `https://localhost:${port}${path}`
      })
      expect(result.statusCode).toBe(200)
      expect(result.body).toBe('pinned')
    }

    expect(requests).toEqual(
      expect.arrayContaining(['1.1 /own-1', '1.1 /own-2'])
    )
    // One connection per request: the first was not kept for the second.
    expect(connections - before).toBe(2)
    expect(lookupCalls).toContain('localhost')
  })

  it('connects to the pinned address over one shared HTTP/2 session when it reuses connections', async () => {
    lookupCalls.length = 0
    const before = connections

    for (const path of ['/pinned-1', '/pinned-2', '/pinned-3']) {
      const result = await safeRemoteFetch({
        reuseConnections: true,
        timeoutInMilliseconds: 5000,
        url: `https://localhost:${port}${path}`
      })
      expect(result.statusCode).toBe(200)
      expect(result.body).toBe('pinned')
    }

    expect(requests).toEqual(
      expect.arrayContaining([
        '2.0 /pinned-1',
        '2.0 /pinned-2',
        '2.0 /pinned-3'
      ])
    )
    // The three requests shared one session.
    expect(connections - before).toBe(1)
    // The HTTP/2 transport asked the pinned lookup for `localhost` instead of
    // resolving it itself.
    expect(lookupCalls).toContain('localhost')
  })
})
