import http from 'node:http'
import type { Duplex } from 'node:stream'

/**
 * Mastodon's streaming API. This server has none: `/api/v1/instance` gives an
 * empty `urls.streaming_api`, so clients poll. Some clients open a WebSocket
 * here anyway. Next.js leaves an upgrade request it has no route for open
 * (a custom WebSocket server might want it), so each attempt hung until the
 * host's request timeout (60 s on Cloud Run, logged as a 504). Answer it at
 * once with the same 404 a plain GET gets.
 */
export const MASTODON_STREAMING_PATH = '/api/v1/streaming'

const REJECTION_BODY = JSON.stringify({
  error: 'This server has no streaming API'
})

export const STREAMING_UPGRADE_REJECTION = [
  'HTTP/1.1 404 Not Found',
  'Content-Type: application/json; charset=utf-8',
  `Content-Length: ${Buffer.byteLength(REJECTION_BODY)}`,
  'Connection: close',
  '',
  REJECTION_BODY
].join('\r\n')

export const isMastodonStreamingPath = (
  rawUrl: string | undefined
): boolean => {
  let pathname: string
  try {
    pathname = new URL(rawUrl ?? '/', 'http://localhost').pathname
  } catch {
    return false
  }
  return (
    pathname === MASTODON_STREAMING_PATH ||
    pathname.startsWith(`${MASTODON_STREAMING_PATH}/`)
  )
}

// Shared across bundles (Next's server chunks and pds-server.js load this
// module separately), so the wrapper is installed once per process.
const INSTALLED = Symbol.for('activities.next.streamingUpgradeRejection')

type PatchedPrototype = http.Server & { [INSTALLED]?: true }

/**
 * Answers WebSocket upgrades to the streaming API on every `http.Server` in
 * this process, before any `upgrade` listener sees them. Next's standalone
 * server owns its `http.Server`, so the only place to reach it is the shared
 * prototype; every other upgrade goes on to the server's own listeners.
 */
export const rejectMastodonStreamingUpgrades = (): void => {
  const prototype = http.Server.prototype as PatchedPrototype
  if (prototype[INSTALLED]) return
  const emit = prototype.emit
  prototype.emit = function (
    this: http.Server,
    event: string | symbol,
    ...args: unknown[]
  ): boolean {
    if (event === 'upgrade') {
      const [request, socket] = args as [http.IncomingMessage, Duplex]
      if (isMastodonStreamingPath(request.url)) {
        // A reset while the answer is written must not become an uncaught
        // socket error.
        socket.on('error', () => {})
        socket.end(STREAMING_UPGRADE_REJECTION)
        return true
      }
    }
    return emit.call(this, event, ...args)
  } as typeof prototype.emit
  prototype[INSTALLED] = true
}
