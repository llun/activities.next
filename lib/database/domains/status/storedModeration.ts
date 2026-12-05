import { getCompatibleJSON } from '@/lib/database/utils/getCompatibleJSON'
import { BlueskyLabel, MAX_BLUESKY_LABELS } from '@/lib/utils/blueskyLabels'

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
    const label = BlueskyLabel.safeParse(entry)
    if (label.success) labels.push(label.data)
  }
  return labels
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
