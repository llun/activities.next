'use client'

import { FC, ReactNode, createContext, useContext, useMemo } from 'react'

import {
  DEFAULT_MAX_STATUS_CHARACTERS,
  MAX_POLL_EXPIRATION_SECONDS,
  MAX_POLL_OPTIONS,
  MAX_POLL_OPTION_CHARS,
  MAX_STORED_MEDIA_ATTACHMENTS,
  MIN_POLL_EXPIRATION_SECONDS
} from '@/lib/services/mastodon/constants'
import { MAX_FILE_SIZE } from '@/lib/services/medias/constants'

/**
 * The client-visible slice of the resolved server settings (see
 * `lib/services/serverSettings`, resolved env -> database -> default).
 *
 * A Server Component reads the resolved values once — the `(timeline)` layout
 * publishes them here — so authoring UI deep in the tree can size itself to the
 * instance's configured limits without every intermediate component threading a
 * prop. Keep this to values the browser genuinely needs; it is not a mirror of
 * `ResolvedServerSettings`.
 *
 * These values drive UX only, never authorization: the same resolved limits are
 * enforced server-side on every status create/edit route
 * (`validateStatusContentLimits`) and on every upload endpoint
 * (`exceedsMaxMediaUploadSize`), so a missing or stale provider can only make
 * the client optimistic, never let something through.
 *
 * `maxMediaAttachments` is the one exception: no route enforces this resolved
 * value. Both create/edit paths — `POST`/`PUT /api/v1/statuses[/:id]` — fall back to the fixed
 * `MAX_STORED_MEDIA_ATTACHMENTS` ceiling instead. So for this field a stale or
 * missing provider lets media through up to that ceiling rather than up to the
 * configured number. See "Database-backed server settings" in
 * `docs/environment-variables.md` for the full explanation.
 */
export interface InstanceLimits {
  /** Resolved `posts.maxCharacters` — the composer's character budget. */
  maxStatusCharacters: number
  /** Resolved `media.maxFileSize` in bytes — the upload picker's size budget. */
  maxMediaFileSize: number
  /**
   * Resolved `posts.maxMediaAttachments` — how many attachments the media
   * picker lets a single status carry. This is the same value the instance
   * entity advertises as `max_media_attachments`, so the built-in composer
   * caps itself exactly where a third-party Mastodon client would.
   */
  maxMediaAttachments: number
  /** Resolved `polls.maxOptions` — how many choices the poll editor offers. */
  maxPollOptions: number
  /** Resolved `polls.maxCharactersPerOption`. */
  maxPollOptionCharacters: number
  /** Resolved `polls.minExpirationSeconds` — bounds the duration picker. */
  minPollExpirationSeconds: number
  /** Resolved `polls.maxExpirationSeconds` — bounds the duration picker. */
  maxPollExpirationSeconds: number
  /** How many profiles the account's plan includes; null without a plan. */
  maxProfiles: number | null
}

export const DEFAULT_INSTANCE_LIMITS: InstanceLimits = {
  maxStatusCharacters: DEFAULT_MAX_STATUS_CHARACTERS,
  maxMediaFileSize: MAX_FILE_SIZE,
  maxMediaAttachments: MAX_STORED_MEDIA_ATTACHMENTS,
  maxPollOptions: MAX_POLL_OPTIONS,
  maxPollOptionCharacters: MAX_POLL_OPTION_CHARS,
  minPollExpirationSeconds: MIN_POLL_EXPIRATION_SECONDS,
  maxPollExpirationSeconds: MAX_POLL_EXPIRATION_SECONDS,
  maxProfiles: null
}

// Rendering without a provider yields the defaults, so a consumer is never left
// without a limit and the composer keeps working on any surface that is not
// wrapped.
const InstanceLimitsContext = createContext<InstanceLimits>(
  DEFAULT_INSTANCE_LIMITS
)

// The value crosses the server/client boundary, so treat anything that is not a
// positive integer as "not configured" and fall back to the default rather than
// rendering a NaN or negative counter.
const positiveIntegerOr = (value: number | undefined, fallback: number) =>
  typeof value === 'number' && Number.isInteger(value) && value > 0
    ? value
    : fallback

interface ProviderProps {
  maxStatusCharacters?: number
  maxMediaFileSize?: number
  maxMediaAttachments?: number
  maxPollOptions?: number
  maxPollOptionCharacters?: number
  minPollExpirationSeconds?: number
  maxPollExpirationSeconds?: number
  maxProfiles?: number | null
  children: ReactNode
}

export const InstanceLimitsProvider: FC<ProviderProps> = ({
  maxStatusCharacters,
  maxMediaFileSize,
  maxMediaAttachments,
  maxPollOptions,
  maxPollOptionCharacters,
  minPollExpirationSeconds,
  maxPollExpirationSeconds,
  maxProfiles = null,
  children
}) => {
  // Memoized so the context reference is stable across unrelated re-renders of
  // the layout, which would otherwise re-render every consumer.
  const value = useMemo<InstanceLimits>(
    () => ({
      maxStatusCharacters: positiveIntegerOr(
        maxStatusCharacters,
        DEFAULT_INSTANCE_LIMITS.maxStatusCharacters
      ),
      maxMediaFileSize: positiveIntegerOr(
        maxMediaFileSize,
        DEFAULT_INSTANCE_LIMITS.maxMediaFileSize
      ),
      maxMediaAttachments: positiveIntegerOr(
        maxMediaAttachments,
        DEFAULT_INSTANCE_LIMITS.maxMediaAttachments
      ),
      maxPollOptions: positiveIntegerOr(
        maxPollOptions,
        DEFAULT_INSTANCE_LIMITS.maxPollOptions
      ),
      maxPollOptionCharacters: positiveIntegerOr(
        maxPollOptionCharacters,
        DEFAULT_INSTANCE_LIMITS.maxPollOptionCharacters
      ),
      minPollExpirationSeconds: positiveIntegerOr(
        minPollExpirationSeconds,
        DEFAULT_INSTANCE_LIMITS.minPollExpirationSeconds
      ),
      maxPollExpirationSeconds: positiveIntegerOr(
        maxPollExpirationSeconds,
        DEFAULT_INSTANCE_LIMITS.maxPollExpirationSeconds
      ),
      maxProfiles
    }),
    [
      maxStatusCharacters,
      maxMediaFileSize,
      maxMediaAttachments,
      maxPollOptions,
      maxPollOptionCharacters,
      minPollExpirationSeconds,
      maxPollExpirationSeconds,
      maxProfiles
    ]
  )

  return (
    <InstanceLimitsContext.Provider value={value}>
      {children}
    </InstanceLimitsContext.Provider>
  )
}

/** Reads the surrounding instance limits, or the defaults without a provider. */
export const useInstanceLimits = (): InstanceLimits =>
  useContext(InstanceLimitsContext)
