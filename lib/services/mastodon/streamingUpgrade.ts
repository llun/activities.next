import http from 'node:http'
import type { Duplex } from 'node:stream'

import { rejectUpgrade } from '@/lib/utils/rejectUpgrade'

/**
 * Mastodon's streaming API. This server has none: `/api/v1/instance` gives an
 * empty `urls.streaming_api`, so clients poll. Some clients open a WebSocket
 * here anyway. Next.js leaves an upgrade request it has no route for open
 * (a custom WebSocket server might want it), so each attempt hung until the
 * host's request timeout. Answer it at once with a 404 in Mastodon's error
 * shape.
 */
const MASTODON_STREAMING_PATH = '/api/v1/streaming'

const REJECTION_BODY = JSON.stringify({
  error: 'This server has no streaming API'
})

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

// On the prototype, not in the module: Next can load more than one copy of this
// module, and a second one must not wrap the first one's wrapper.
const INSTALLED = Symbol.for('activities.next.streamingUpgradeRejection')

type PatchedPrototype = http.Server & { [INSTALLED]?: true }

/**
 * Answers WebSocket upgrades to the streaming API on every `http.Server` in
 * this process, before any `upgrade` listener sees them. Next's standalone
 * server owns its `http.Server`, so the only place to reach it is the shared
 * prototype; every other upgrade goes on to the server's own listeners.
 *
 * shortcut: an upgrade that arrives before instrumentation has run (a cold
 * start listens first) still hangs, and so does one on an `https.Server`
 * (`next dev --experimental-https`), which has its own prototype. Give Next a
 * custom server with its own upgrade listener if either starts to matter.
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
        rejectUpgrade(
          socket,
          404,
          'Not Found',
          REJECTION_BODY,
          [],
          'application/json; charset=utf-8'
        )
        return true
      }
    }
    return emit.call(this, event, ...args)
  } as typeof prototype.emit
  prototype[INSTALLED] = true
}
