import { getCompatibleJSON } from '@/lib/database/utils/getCompatibleJSON'
import {
  type BlueskyLabel,
  MAX_BLUESKY_LABELS,
  isBlueskyLabel
} from '@/lib/utils/blueskyLabels'

// A stored post's labels, or undefined when the column is NULL, not a string,
// or not a JSON array (a row written by something else): never throw on a bad
// value, and keep only the entries that are labels.
export const storedBlueskyLabels = (
  value: unknown
): BlueskyLabel[] | undefined => {
  if (typeof value !== 'string') return undefined
  let parsed: unknown
  try {
    parsed = getCompatibleJSON<unknown>(value)
  } catch {
    return undefined
  }
  if (!Array.isArray(parsed)) return undefined
  const labels: BlueskyLabel[] = []
  for (const entry of parsed) {
    if (labels.length >= MAX_BLUESKY_LABELS) break
    if (isBlueskyLabel(entry)) {
      labels.push({
        val: entry.val,
        src: entry.src,
        ...(entry.exp !== undefined ? { exp: entry.exp } : {})
      })
    }
  }
  return labels
}

/**
 * Whether a stored post has a content warning. Never throws: content that
 * cannot be read counts as one, so what leaves such posts out fails closed.
 */
export const hasStoredContentWarning = (content: unknown): boolean => {
  if (content === null || content === undefined) return false
  try {
    const summary = getCompatibleJSON<{ summary?: unknown }>(
      content as string | Record<string, unknown>
    )?.summary
    return typeof summary === 'string' && summary.trim() !== ''
  } catch {
    return true
  }
}

export interface StoredPostModerationInputs {
  statusSensitive: boolean
  statusBlueskyLabels?: BlueskyLabel[]
}

// Per-viewer moderation inputs read off a `statuses` row joined to a media or
// gallery query. Never throws on bad JSON.
export const storedPostModerationInputs = ({
  content,
  network,
  blueskyLabels
}: {
  content: unknown
  network: unknown
  blueskyLabels: unknown
}): StoredPostModerationInputs => {
  let statusSensitive = false
  if (content !== null && content !== undefined) {
    try {
      const parsed = getCompatibleJSON<{ sensitive?: unknown }>(
        content as string | Record<string, unknown>
      )
      statusSensitive = parsed?.sensitive === true
    } catch {
      statusSensitive = false
    }
  }
  const parsedLabels =
    network === 'bluesky' ? storedBlueskyLabels(blueskyLabels) : undefined
  return {
    statusSensitive,
    ...(parsedLabels !== undefined ? { statusBlueskyLabels: parsedLabels } : {})
  }
}
