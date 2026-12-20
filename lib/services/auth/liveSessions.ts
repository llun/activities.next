// The session tokens this process has just found live in the database, so that
// proxy.ts, which has no database, can tell a real session from a cookie that
// only carries a valid signature. On globalThis because Next bundles the proxy,
// the pages and the route handlers as separate module graphs. This needs the
// proxy on the Node.js runtime, Next 16's default, in the server's own process.
// No imports: proxy.ts loads this.

export const LIVE_SESSION_TTL_MS = 10 * 60_000
const MAX_LIVE_SESSIONS = 10_000

const STATE_KEY = Symbol.for('activities.next.liveSessions')
const globalState = globalThis as typeof globalThis & {
  [STATE_KEY]?: Map<string, number>
}
const liveSessions = (globalState[STATE_KEY] ??= new Map<string, number>())

export const markSessionLive = (token: string): void => {
  // Re-inserted, so the first key is always the one confirmed longest ago.
  liveSessions.delete(token)
  liveSessions.set(token, Date.now() + LIVE_SESSION_TTL_MS)
  if (liveSessions.size <= MAX_LIVE_SESSIONS) return
  const [oldest] = liveSessions.keys()
  liveSessions.delete(oldest)
}

export const isSessionLive = (token: string): boolean =>
  (liveSessions.get(token) ?? 0) > Date.now()

export const resetLiveSessionsForTests = (): void => liveSessions.clear()
