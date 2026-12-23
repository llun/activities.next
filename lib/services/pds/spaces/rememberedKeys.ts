import { PdsError } from '@/lib/services/pds/errors'
import type { PdsRateLimitResult } from '@/lib/services/pds/rateLimit'
import { xrpcRateLimitExceededResponse } from '@/lib/services/pds/xrpc'

// The keys others sign Spaces calls with, a DID's or an app's, as they were
// last read. Anyone can name a DID or an app and so spend the lookups of an
// account or a host: once they are gone, those whose key was read within the
// hour are still served and only the others are refused.

const FOUND_TTL_MS = 10 * 60 * 1000
const MISSING_TTL_MS = 60 * 1000
// How long after it was last read a key still counts while it cannot be read:
// long enough for a short outage, or for forged tokens that spend the lookups,
// not to refuse everyone, short enough that a replaced key stops soon.
const STALE_KEY_MS = 60 * 60 * 1000

/**
 * What a call may have this server ask of others, or write, is spent; answered
 * as a 429.
 */
export class PdsSpaceLookupLimitError extends PdsError {
  constructor(readonly limit: PdsRateLimitResult) {
    super('Rate limit exceeded', 'RateLimitExceeded', 429)
  }

  toResponse(isHead = false): Response {
    return xrpcRateLimitExceededResponse(
      this.limit.retryAfterSeconds,
      isHead,
      this.limit
    )
  }
}

type Entry<T> = {
  found: T | null
  readAt: number
  askedAt: number
  expiresAt: number
}

type Resolve<T> = {
  /** Read again whatever is remembered: it does not match a signature. */
  forceRefresh: boolean
  /** Spends one lookup. */
  spend: () => Promise<PdsRateLimitResult>
  /** The refusal reading `known` again would answer, spending nothing. */
  check: (known: T | null) => Promise<PdsRateLimitResult | null>
  /**
   * The key now, null for none, or undefined when nobody could say. Throws
   * `PdsSpaceLookupLimitError` when another host it must ask has no lookup left.
   */
  read: () => Promise<T | null | undefined>
}

// shortcut: one memory per process, so each instance does its own lookups; move it to the database if lookups show up in the PLC directory's limits.
export class PdsRememberedKeys<T> {
  readonly #entries = new Map<string, Entry<T>>()

  /** `refreshEveryMs`: how soon a key just asked for is read again. */
  constructor(
    private readonly options: { max: number; refreshEveryMs: number }
  ) {}

  clear(): void {
    this.#entries.clear()
  }

  // The least recently used goes first past `max`, so that a flood of names
  // nobody uses cannot push out the ones in use.
  #put(id: string, entry: Entry<T>): void {
    this.#entries.delete(id)
    if (this.#entries.size >= this.options.max) {
      const oldest = this.#entries.keys().next()
      if (!oldest.done) this.#entries.delete(oldest.value)
    }
    this.#entries.set(id, entry)
  }

  #use(id: string): Entry<T> | undefined {
    const entry = this.#entries.get(id)
    if (entry) this.#put(id, entry)
    return entry
  }

  /**
   * The key of `id`, or null for none: a remembered one for 10 minutes (none,
   * for one), else as `read` finds it, for one lookup. When it cannot be read,
   * the last one found counts for an hour after it was; it is asked for again
   * each minute while the directory or host fails, and on each call while
   * there is no lookup to spend. It does not count for a caller that spent its
   * own lookups, who could keep a replaced key good that way. An answer, another
   * key or none, always replaces it. `PdsSpaceLookupLimitError` when there is no
   * lookup for a key that is not remembered, is known to be missing or did not
   * match (`forceRefresh`), so they all read the same.
   */
  async resolve(
    id: string,
    { forceRefresh, spend, check, read }: Resolve<T>
  ): Promise<T | null> {
    const entry = this.#use(id)
    const now = Date.now()
    const isRecent =
      entry &&
      (forceRefresh
        ? entry.askedAt + this.options.refreshEveryMs > now
        : entry.expiresAt > now)
    if (isRecent) {
      if (entry.found && !forceRefresh) return entry.found
      const refusal = await check(entry.found)
      if (refusal) throw new PdsSpaceLookupLimitError(refusal)
      return entry.found
    }

    const limit = await spend()
    if (!limit.allowed) {
      const known =
        forceRefresh || limit.reportable ? null : this.#stillGood(id)
      if (known) return known.found
      throw new PdsSpaceLookupLimitError(limit)
    }
    if (entry) entry.askedAt = now
    let found: T | null | undefined
    let refused: PdsSpaceLookupLimitError | null = null
    try {
      found = await read()
    } catch (error) {
      if (!(error instanceof PdsSpaceLookupLimitError)) throw error
      if (error.limit.reportable) throw error
      refused = error
    }
    const readAt = Date.now()
    if (found === undefined) {
      // Read again: another call may have got an answer since.
      const known = this.#stillGood(id)
      if (known) {
        if (known.expiresAt <= readAt) {
          known.expiresAt = Math.min(
            readAt + MISSING_TTL_MS,
            known.readAt + STALE_KEY_MS
          )
        }
        return known.found
      }
      // Not known to be missing.
      if (refused) throw refused
    }
    this.#put(id, {
      found: found ?? null,
      readAt,
      askedAt: readAt,
      expiresAt: readAt + (found ? FOUND_TTL_MS : MISSING_TTL_MS)
    })
    return found ?? null
  }

  #stillGood(id: string): Entry<T> | null {
    const entry = this.#entries.get(id)
    return entry?.found && entry.readAt + STALE_KEY_MS > Date.now()
      ? entry
      : null
  }
}
