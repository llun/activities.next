/** @vitest-size medium */
import http from 'node:http'
import net from 'node:net'
import type { AddressInfo } from 'node:net'

import {
  isMastodonStreamingPath,
  rejectMastodonStreamingUpgrades
} from './streamingUpgrade'

const INSTALLED = Symbol.for('activities.next.streamingUpgradeRejection')

const openUpgrade = (
  port: number,
  path: string,
  { allowHalfOpen = false }: { allowHalfOpen?: boolean } = {}
): net.Socket => {
  const options = { port, host: '127.0.0.1', allowHalfOpen }
  const socket = net.connect(options, () => {
    socket.write(
      [
        `GET ${path} HTTP/1.1`,
        'Host: localhost',
        'Connection: Upgrade',
        'Upgrade: websocket',
        'Sec-WebSocket-Version: 13',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
        '',
        ''
      ].join('\r\n')
    )
  })
  return socket
}

const sendUpgrade = (port: number, path: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const socket = openUpgrade(port, path)
    let received = ''
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => {
      received += chunk
    })
    socket.on('end', () => resolve(received))
    socket.on('error', reject)
    socket.setTimeout(2000, () => {
      socket.destroy()
      resolve(received)
    })
  })

describe('isMastodonStreamingPath', () => {
  it.each([
    '/api/v1/streaming',
    '/api/v1/streaming?stream=public:local',
    '/api/v1/streaming/',
    '/api/v1/streaming/health'
  ])('matches %s', (url) => {
    expect(isMastodonStreamingPath(url)).toBe(true)
  })

  it.each([
    '/api/v1/streamingx',
    '/api/v1/statuses',
    '/xrpc/com.atproto.sync.subscribeRepos',
    '/_next/webpack-hmr',
    undefined
  ])('does not match %s', (url) => {
    expect(isMastodonStreamingPath(url)).toBe(false)
  })
})

describe('rejectMastodonStreamingUpgrades', () => {
  let server: http.Server
  let port: number
  const onUpgrade = vi.fn((_request, socket: net.Socket) => {
    socket.end('HTTP/1.1 101 Switching Protocols\r\n\r\n')
  })

  beforeAll(async () => {
    rejectMastodonStreamingUpgrades()
    server = http.createServer((_request, response) => {
      response.statusCode = 404
      response.end('not found')
    })
    server.on('upgrade', onUpgrade)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
  })

  afterAll(async () => {
    const prototype = http.Server.prototype as unknown as Record<
      string | symbol,
      unknown
    >
    delete prototype.emit
    delete prototype[INSTALLED]
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  beforeEach(() => {
    onUpgrade.mockClear()
  })

  it('answers a streaming WebSocket upgrade at once with a 404', async () => {
    const response = await sendUpgrade(
      port,
      '/api/v1/streaming?stream=public:local'
    )

    const [head, body] = response.split('\r\n\r\n')
    expect(head.startsWith('HTTP/1.1 404 Not Found\r\n')).toBe(true)
    expect(head).toContain('Content-Type: application/json; charset=utf-8')
    expect(body).toBe('{"error":"This server has no streaming API"}')
    expect(onUpgrade).not.toHaveBeenCalled()
  })

  it('closes the connection even when the client keeps its side open', async () => {
    const closed = new Promise<void>((resolve) => {
      server.once('connection', (socket) => socket.once('close', resolve))
    })

    const client = openUpgrade(port, '/api/v1/streaming', {
      allowHalfOpen: true
    })
    client.resume()

    await closed
    client.destroy()
  })

  it('wraps the prototype once, however many copies of the module call it', async () => {
    const { emit } = http.Server.prototype
    vi.resetModules()
    const copy = await import('./streamingUpgrade')
    expect(copy.rejectMastodonStreamingUpgrades).not.toBe(
      rejectMastodonStreamingUpgrades
    )

    copy.rejectMastodonStreamingUpgrades()

    expect(http.Server.prototype.emit).toBe(emit)
  })

  it('passes every other upgrade to the server listeners', async () => {
    const response = await sendUpgrade(
      port,
      '/xrpc/com.atproto.sync.subscribeRepos'
    )

    expect(response).toContain('101 Switching Protocols')
    expect(onUpgrade).toHaveBeenCalledTimes(1)
  })

  it('leaves plain requests alone', async () => {
    const { status, body } = await new Promise<{
      status?: number
      body: string
    }>((resolve, reject) => {
      http
        .get(`http://127.0.0.1:${port}/api/v1/streaming`, (response) => {
          let body = ''
          response.setEncoding('utf8')
          response.on('data', (chunk) => {
            body += chunk
          })
          response.on('end', () =>
            resolve({ status: response.statusCode, body })
          )
        })
        .on('error', reject)
    })

    expect(status).toBe(404)
    expect(body).toBe('not found')
  })
})
