// Builds Bluesky rich-text facets (links, #tags, @handle mentions) with UTF-8
// byte offsets. Mentions are resolved to DIDs through the public AppView only;
// unresolved mentions remain plain text.
import { isRecord } from '@/lib/utils/typeGuards'

import { getPublicProfiles } from './appview'
import { DID_PATTERN } from './records'

export type BlueskyFacetFeature =
  | { $type: 'app.bsky.richtext.facet#link'; uri: string }
  | { $type: 'app.bsky.richtext.facet#mention'; did: string }
  | { $type: 'app.bsky.richtext.facet#tag'; tag: string }

export interface BlueskyFacet {
  index: {
    byteStart: number
    byteEnd: number
  }
  features: [BlueskyFacetFeature]
}

export interface RawSpan {
  start: number
  end: number
}

interface LinkCandidate extends RawSpan {
  kind: 'link'
  uri: string
}

interface MentionCandidate extends RawSpan {
  kind: 'mention'
  handle: string
}

interface TagCandidate extends RawSpan {
  kind: 'tag'
  tag: string
}

const MAX_HANDLE_LENGTH = 253
const MAX_TAG_BYTES = 640
const MAX_TAG_GRAPHEMES = 64

const textEncoder = new TextEncoder()
const graphemeSegmenter = new Intl.Segmenter(undefined, {
  granularity: 'grapheme'
})

const countGraphemes = (value: string): number => {
  let count = 0
  for (const _ of graphemeSegmenter.segment(value)) {
    count += 1
  }
  return count
}

const utf8Length = (value: string): number =>
  textEncoder.encode(value).byteLength

const overlaps = (a: RawSpan, b: RawSpan): boolean =>
  a.start < b.end && b.start < a.end

// Trims trailing sentence punctuation and unmatched closing brackets from a
// matched URL candidate, keeping balanced parentheses (e.g. Wikipedia links).
const trimUrlCandidate = (raw: string): string => {
  let url = raw
  while (url.length > 0) {
    const last = url[url.length - 1]
    if (/[.,;:!?'"\u2019\u201d]/.test(last)) {
      url = url.slice(0, -1)
      continue
    }
    if (last === ')' || last === ']' || last === '}') {
      const open = last === ')' ? '(' : last === ']' ? '[' : '{'
      const openCount = url.split(open).length - 1
      const closeCount = url.split(last).length - 1
      if (closeCount > openCount) {
        url = url.slice(0, -1)
        continue
      }
    }
    break
  }
  return url
}

const isValidHttpUrl = (value: string): boolean => {
  try {
    const parsed = new URL(value)
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      parsed.hostname.length > 0
    )
  } catch {
    return false
  }
}

const LINK_REGEX = /(^|[\s([<"'\u2018\u201c])(https?:\/\/[^\s<>]+)/g

export const findLinks = (text: string): LinkCandidate[] => {
  const links: LinkCandidate[] = []
  for (const match of text.matchAll(LINK_REGEX)) {
    const prefix = match[1]
    const rawUrl = match[2]
    const start = (match.index ?? 0) + prefix.length
    const trimmed = trimUrlCandidate(rawUrl)
    if (!trimmed || !isValidHttpUrl(trimmed)) continue
    links.push({
      kind: 'link',
      start,
      end: start + trimmed.length,
      uri: trimmed
    })
  }
  return links
}

// A mention name (`@user@domain`, `@user`) stands alone when nothing that could
// be part of a handle precedes or follows it, so a truncated `@user@doma` or a
// longer handle never matches it.
const NAME_BEFORE_REGEX = /[\p{L}\p{N}_.@/-]/u
const NAME_AFTER_REGEX = /[\p{L}\p{N}_@-]/u
const ALPHANUMERIC_REGEX = /[\p{L}\p{N}]/u

export const isMentionBoundary = (
  text: string,
  start: number,
  end: number
): boolean => {
  const before = start > 0 ? text[start - 1] : ''
  if (before && NAME_BEFORE_REGEX.test(before)) return false
  const after = text[end] ?? ''
  if (after && NAME_AFTER_REGEX.test(after)) return false
  return !(after === '.' && ALPHANUMERIC_REGEX.test(text[end + 1] ?? ''))
}

/**
 * The spans of `name` in `text`, case-insensitively, at mention boundaries and
 * outside `occupied`. Case is folded per candidate, not on the whole text, so
 * offsets stay those of `text`; a name whose lowercase form changes length
 * (non-ASCII, which no handle is) simply never matches.
 */
export const findMentionSpans = (
  text: string,
  name: string,
  occupied: RawSpan[]
): RawSpan[] => {
  const spans: RawSpan[] = []
  if (!name) return spans
  const needle = name.toLowerCase()
  for (let start = 0; start <= text.length - needle.length; start += 1) {
    const end = start + needle.length
    if (text.slice(start, end).toLowerCase() !== needle) continue
    if (!isMentionBoundary(text, start, end)) continue
    if (occupied.some((item) => overlaps(item, { start, end }))) continue
    spans.push({ start, end })
  }
  return spans
}

// ATProto handle syntax: dot-separated ASCII hostname labels, final TLD label
// starting with a letter. Boundary prevents matching email addresses
// (user@example.com) or Fediverse double-@ handles (@user@bsky.app).
const HANDLE_TLD_REGEX = /^[a-zA-Z][a-zA-Z0-9-]{0,61}[a-zA-Z0-9]?$/
const MENTION_REGEX =
  /(^|[^\p{L}\p{N}_.@/-])(@([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+))/gu
const BSKY_ACCT_MENTION_REGEX =
  /(^|[^\p{L}\p{N}_.@/-])(@([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+))@bsky\.app(?![a-zA-Z0-9@-]|\.[a-zA-Z0-9])/giu

/**
 * Rewrites Mastodon-style `@<handle>@bsky.app` mentions (prefilled by Mastodon
 * clients from a Bluesky account's `handle@bsky.app` acct) to `@<handle>`,
 * skipping URLs and invalid handles.
 */
export const normalizeBlueskyMentions = (text: string): string => {
  if (!text.toLowerCase().includes('@bsky.app')) return text
  const links = findLinks(text)
  return text.replace(
    BSKY_ACCT_MENTION_REGEX,
    (
      match,
      prefix: string,
      mention: string,
      handle: string,
      offset: number
    ) => {
      const start = offset + prefix.length
      const end = offset + match.length
      if (links.some((link) => overlaps(link, { start, end }))) {
        return match
      }
      if (handle.length > MAX_HANDLE_LENGTH) return match
      const tld = handle.slice(handle.lastIndexOf('.') + 1)
      if (!HANDLE_TLD_REGEX.test(tld)) return match
      return `${prefix}${mention}`
    }
  )
}

const findMentions = (
  text: string,
  occupied: RawSpan[]
): MentionCandidate[] => {
  const mentions: MentionCandidate[] = []
  for (const match of text.matchAll(MENTION_REGEX)) {
    const prefix = match[1]
    const full = match[2]
    const handle = match[3]
    const start = (match.index ?? 0) + prefix.length
    const end = start + full.length
    // Avoid matching the leading `@user.tld` of `@user.tld@domain` or another
    // handle character immediately following.
    const nextChar = text[end]
    if (nextChar === '@' || (nextChar && /[a-zA-Z0-9-]/.test(nextChar))) {
      continue
    }
    if (handle.length > MAX_HANDLE_LENGTH) continue
    const tld = handle.slice(handle.lastIndexOf('.') + 1)
    if (!HANDLE_TLD_REGEX.test(tld)) continue
    const span = { start, end }
    if (occupied.some((item) => overlaps(item, span))) continue
    mentions.push({
      kind: 'mention',
      start,
      end,
      handle: handle.toLowerCase()
    })
  }
  return mentions
}

/** The Bluesky handles a post would mention there, lowercase. */
export const findBlueskyHandles = (text: string): string[] => [
  ...new Set(findMentions(text, findLinks(text)).map(({ handle }) => handle))
]

// Mastodon's separators (middle dots and ZWNJ) belong to a tag inside it, so a
// tag of the post is whole on Bluesky too.
const TAG_REGEX =
  /(^|[^\p{L}\p{M}\p{N}_#])(#([\p{L}\p{M}\p{N}_]+(?:[\u00B7\u30FB\u200C]+[\p{L}\p{M}\p{N}_]+)*))/gu

const findTags = (text: string, occupied: RawSpan[]): TagCandidate[] => {
  const tags: TagCandidate[] = []
  for (const match of text.matchAll(TAG_REGEX)) {
    const prefix = match[1]
    const full = match[2]
    const tag = match[3]
    const start = (match.index ?? 0) + prefix.length
    const end = start + full.length
    // Purely numeric tokens like #123 are not hashtags in ATProto.
    if (/^\d+$/.test(tag)) continue
    if (utf8Length(tag) > MAX_TAG_BYTES) continue
    if (countGraphemes(tag) > MAX_TAG_GRAPHEMES) continue
    const span = { start, end }
    if (occupied.some((item) => overlaps(item, span))) continue
    tags.push({
      kind: 'tag',
      start,
      end,
      tag
    })
  }
  return tags
}

const resolveMentionDids = async (
  handles: string[]
): Promise<Map<string, string>> => {
  const unique = [...new Set(handles)]
  const resolved = new Map<string, string>()
  if (unique.length === 0) return resolved
  const profiles = await getPublicProfiles(unique)
  for (const profile of profiles) {
    if (!isRecord(profile)) continue
    const { did, handle } = profile
    if (
      typeof did !== 'string' ||
      !DID_PATTERN.test(did) ||
      typeof handle !== 'string'
    ) {
      continue
    }
    resolved.set(handle.toLowerCase(), did)
  }
  return resolved
}

// The fediverse mentions the caller already resolved (`@user@domain` -> its
// facet), found with the same boundaries so a truncated or in-URL mention never
// matches.
const findFediverseMentions = (
  text: string,
  occupied: RawSpan[],
  facets: Map<string, BlueskyFacetFeature> | undefined
): Array<RawSpan & { feature: BlueskyFacetFeature }> => {
  const found: Array<RawSpan & { feature: BlueskyFacetFeature }> = []
  if (!facets) return found
  for (const [name, feature] of facets) {
    for (const span of findMentionSpans(text, name, [...occupied, ...found])) {
      found.push({ ...span, feature })
    }
  }
  return found
}

export interface BlueskyFacetOptions {
  // Mention handling already known: a handle's DID (never asked of the AppView
  // again) and the facet of a fediverse mention that stays as it is typed.
  knownHandles?: Map<string, string>
  fediverseFacets?: Map<string, BlueskyFacetFeature>
}

/**
 * Computes sorted, non-overlapping Bluesky facets for `text` using UTF-8 byte
 * offsets. Priority on overlap: links > fediverse mentions > mentions > tags.
 */
export const buildBlueskyFacets = async (
  text: string,
  { knownHandles, fediverseFacets }: BlueskyFacetOptions = {}
): Promise<BlueskyFacet[]> => {
  if (!text) return []

  const links = findLinks(text)
  const occupied: RawSpan[] = [...links]
  const fediverse = findFediverseMentions(text, occupied, fediverseFacets)
  occupied.push(...fediverse)
  const mentionCandidates = findMentions(text, occupied)

  const didByHandle = await resolveMentionDids(
    mentionCandidates
      .filter((item) => !knownHandles?.has(item.handle))
      .map((item) => item.handle)
  )
  for (const [handle, did] of knownHandles ?? []) {
    didByHandle.set(handle, did)
  }
  const mentions: Array<MentionCandidate & { did: string }> = []
  for (const candidate of mentionCandidates) {
    const did = didByHandle.get(candidate.handle)
    if (!did) continue
    mentions.push({ ...candidate, did })
    occupied.push(candidate)
  }

  const tags = findTags(text, occupied)

  const all: Array<{
    start: number
    end: number
    feature: BlueskyFacetFeature
  }> = [
    ...links.map((item) => ({
      start: item.start,
      end: item.end,
      feature: {
        $type: 'app.bsky.richtext.facet#link' as const,
        uri: item.uri
      }
    })),
    ...fediverse.map((item) => ({
      start: item.start,
      end: item.end,
      feature: item.feature
    })),
    ...mentions.map((item) => ({
      start: item.start,
      end: item.end,
      feature: {
        $type: 'app.bsky.richtext.facet#mention' as const,
        did: item.did
      }
    })),
    ...tags.map((item) => ({
      start: item.start,
      end: item.end,
      feature: {
        $type: 'app.bsky.richtext.facet#tag' as const,
        tag: item.tag
      }
    }))
  ]

  all.sort((a, b) => a.start - b.start)

  const facets: BlueskyFacet[] = []
  let lastEnd = 0
  for (const item of all) {
    if (item.start < lastEnd) continue
    const byteStart = utf8Length(text.slice(0, item.start))
    const byteEnd = byteStart + utf8Length(text.slice(item.start, item.end))
    facets.push({
      index: { byteStart, byteEnd },
      features: [item.feature]
    })
    lastEnd = item.end
  }
  return facets
}
