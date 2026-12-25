/** @vitest-size medium */
import http from 'node:http'
import net from 'node:net'
import type { AddressInfo } from 'node:net'

import {
  STREAMING_UPGRADE_REJECTION,
  isMastodonStreamingPath,
  rejectMastodonStreamingUpgrades
} from './streamingUpgrade'

const INSTALLED = Symbol.for('activities.next.streamingUpgradeRejection')

const sendUpgrade = (port: number, path: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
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
    // Installed once, however many bundles call it.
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
    await new Promise<void>((resolve) => server.close(() => resolve()))
    const prototype = http.Server.prototype as unknown as Record<
      string | symbol,
      unknown
    >
    delete prototype.emit
    delete prototype[INSTALLED]
  })

  beforeEach(() => {
    onUpgrade.mockClear()
  })

  it('answers a streaming WebSocket upgrade at once with a 404', async () => {
    const response = await sendUpgrade(
      port,
      '/api/v1/streaming?stream=public:local'
    )

    expect(response).toBe(STREAMING_UPGRADE_REJECTION)
    expect(response.startsWith('HTTP/1.1 404 Not Found\r\n')).toBe(true)
    expect(response).toContain('{"error":"This server has no streaming API"}')
    expect(onUpgrade).not.toHaveBeenCalled()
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
