// Bluesky's AppView takes an edit of a post only when the new record keeps
// everything but its text, its languages, any `alt` text, the byte ranges of
// its facets and its self-labels, of which it may only add (`validatePostEdit`
// in bluesky-social/atproto, packages/bsky/src/data-plane/server/indexing/
// post-edit.ts). A refused edit leaves the repo holding the new record while
// the AppView keeps showing the old one, so the edit job checks first and
// writes nothing it would refuse.
import { BLUESKY_EDIT_REASONS } from '@/lib/utils/blueskyEditEligibility'
import { isRecord } from '@/lib/utils/typeGuards'

export const BLUESKY_EDIT_FACETS_MESSAGE =
  'Bluesky can’t change the links, mentions or tags of a post.'

// The record as the AppView compares it: what an edit may change removed,
// and empty values pruned.
const editTree = (record: Record<string, unknown>): unknown => {
  const tree = JSON.parse(JSON.stringify(record)) as Record<string, unknown>
  delete tree.$type
  delete tree.text
  delete tree.langs
  delete tree.labels
  if (Array.isArray(tree.facets)) {
    for (const facet of tree.facets) {
      if (isRecord(facet)) delete facet.index
    }
  }
  deleteKeyDeep(tree, 'alt')
  return pruneEmpty(tree)
}

const deleteKeyDeep = (value: unknown, key: string): void => {
  if (Array.isArray(value)) {
    for (const child of value) deleteKeyDeep(child, key)
  } else if (isRecord(value)) {
    delete value[key]
    for (const child of Object.values(value)) deleteKeyDeep(child, key)
  }
}

// As the AppView prunes: an empty array or object goes, but an array keeps
// its length even when its items were pruned.
const pruneEmpty = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    const values = value.map(pruneEmpty)
    return values.length ? values : undefined
  }
  if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      const pruned = pruneEmpty(child)
      if (pruned === undefined) delete value[key]
      else value[key] = pruned
    }
    return Object.keys(value).length ? value : undefined
  }
  return value
}

// The first top-level key where the two trees differ, or null.
const firstDifference = (
  previous: unknown,
  next: unknown,
  key: string | null = null
): string | null => {
  if (previous === undefined || next === undefined) {
    return previous === next ? null : (key ?? 'record')
  }
  if (Array.isArray(previous)) {
    if (!Array.isArray(next) || previous.length !== next.length) {
      return key ?? 'record'
    }
    for (let index = 0; index < previous.length; index++) {
      if (firstDifference(previous[index], next[index], key ?? 'record')) {
        return key ?? 'record'
      }
    }
    return null
  }
  if (isRecord(previous)) {
    if (!isRecord(next)) return key ?? 'record'
    for (const child of Object.keys(previous).sort()) {
      if (firstDifference(previous[child], next[child], key ?? child)) {
        return key ?? child
      }
    }
    for (const child of Object.keys(next).sort()) {
      if (!(child in previous)) return key ?? child
    }
    return null
  }
  return Object.is(previous, next) ? null : (key ?? 'record')
}

const selfLabelValues = (record: Record<string, unknown>): Set<string> => {
  const labels = record.labels
  if (!isRecord(labels) || !Array.isArray(labels.values)) return new Set()
  return new Set(
    labels.values.flatMap((label) =>
      isRecord(label) && typeof label.val === 'string' ? [label.val] : []
    )
  )
}

/**
 * Why Bluesky's AppView would refuse `next` as an edit of `previous`, or
 * null when it would take it.
 */
export const getBlueskyEditRefusal = (
  previous: Record<string, unknown>,
  next: Record<string, unknown>,
  refusedMessage: string
): string | null => {
  const changed = firstDifference(editTree(previous), editTree(next))
  if (changed === 'facets') return BLUESKY_EDIT_FACETS_MESSAGE
  if (changed === 'embed') return BLUESKY_EDIT_REASONS.media
  if (changed) return refusedMessage
  const nextLabels = selfLabelValues(next)
  for (const label of selfLabelValues(previous)) {
    if (!nextLabels.has(label)) return BLUESKY_EDIT_REASONS.sensitiveOff
  }
  return null
}
