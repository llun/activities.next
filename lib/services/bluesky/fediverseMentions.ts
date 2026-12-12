// Links the fediverse accounts a post mentions to their Bluesky identity when
// one is provable, so the Bluesky copy can carry a mention facet; an account
// with no provable Bluesky identity gets a link facet to its own profile
// instead. Server-only: reads the database, never the network.
import type { Database } from '@/lib/database/types'
import type { Actor } from '@/lib/types/domain/actor'
import {
  BLUESKY_DID_PATTERN,
  bridgedBlueskyDidOf,
  parseBlueskyActorQuery
} from '@/lib/utils/accountHandle'
import { isLocalAccountActor } from '@/lib/utils/blueskyId'
import { getActorProfileUrl } from '@/lib/utils/getPersonFromActor'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'

import { blueskyDidOf } from './graph'
import { isHostedBlueskyActorPublic } from './hostedPublic'
import {
  type BlueskyFacetFeature,
  type BlueskyFacetOptions,
  findLinks,
  findMentionSpans,
  isMentionBoundary
} from './richText'

export type FediverseMentionTarget =
  | { kind: 'bluesky'; did: string; handle: string | null }
  | { kind: 'link'; uri: string }

export interface FediverseMention {
  name: string
  actorId: string
  target: FediverseMentionTarget
}

export interface PreparedFediverseMentions extends Required<BlueskyFacetOptions> {
  text: string
}

// `@alice.example.social`: one `@` and a dot, the shape of a Bluesky handle.
const BARE_HANDLE_NAME = /^@[^@\s]+\.[^@\s]+$/
// A post mentions a handful of accounts; the rest stay plain text.
const MAX_FEDIVERSE_MENTIONS = 20

const INVALID_HANDLE = 'handle.invalid'

// The atproto handle a stored actor row carries, or null when it holds a DID,
// `handle.invalid` (the placeholder for a handle that no longer resolves) or
// anything else that is not a handle.
const validHandle = (value: string | null | undefined): string | null => {
  if (!value) return null
  const parsed = parseBlueskyActorQuery(value)
  if (!parsed || parsed.startsWith('did:') || parsed === INVALID_HANDLE) {
    return null
  }
  return parsed
}

const httpsUrl = (value: string | null | undefined): string | null => {
  if (!value) return null
  try {
    return new URL(value).protocol === 'https:' ? value : null
  } catch {
    return null
  }
}

/**
 * Where a mentioned fediverse account is on Bluesky, when that is provable: a
 * native Bluesky actor, a Bridgy Fed bridged actor, a fediverse profile merged
 * with a hosted Bluesky account, or (only for the post's own author) the
 * author's linked account. Anyone else is only ever a link to their profile:
 * another account's linked Bluesky account is private and never used.
 */
export const resolveFediverseMentionTarget = async (
  database: Database,
  actorId: string,
  author: Actor
): Promise<FediverseMentionTarget | null> => {
  const actorRow = await database.getActorFromId({ id: actorId })
  const rowHandle = validHandle(actorRow?.username)

  const blueskyDid = blueskyDidOf(actorId)
  if (blueskyDid) {
    return { kind: 'bluesky', did: blueskyDid, handle: rowHandle }
  }

  const bridgedDid = bridgedBlueskyDidOf(actorId)
  if (bridgedDid) {
    return { kind: 'bluesky', did: bridgedDid, handle: rowHandle }
  }

  // Only a merge the rest of the app follows (same account, keyed profile,
  // keyless Bluesky owner: getBlueskyOwnerActorId) and shows a signed-out
  // visitor (the hosted account is active, not suspended, disabled or moved
  // out), as getMergedBlueskyActor does: a Bluesky post is public.
  const ownerId = await database.getBlueskyOwnerActorId({ actorId })
  const mergedDid =
    ownerId !== actorId && (await isHostedBlueskyActorPublic(database, ownerId))
      ? blueskyDidOf(ownerId)
      : null
  if (mergedDid) {
    const mergedRow = await database.getActorFromId({ id: ownerId })
    const handle =
      validHandle(mergedRow?.username) ??
      validHandle((await database.getPdsRepo({ did: mergedDid }))?.handle)
    return { kind: 'bluesky', did: mergedDid, handle }
  }

  if (actorId === author.id) {
    const account = await database.getBlueskyAccount({ actorId: author.id })
    if (account && BLUESKY_DID_PATTERN.test(account.did)) {
      return {
        kind: 'bluesky',
        did: account.did,
        handle: validHandle(account.handle)
      }
    }
  }

  // A remote account's profile is its actor id (what this server reports as
  // its Mastodon `url`; its server answers a browser there); a local one is
  // served at /@username.
  const uri =
    (isLocalAccountActor(actorRow)
      ? httpsUrl(getActorProfileUrl(actorRow))
      : null) ?? httpsUrl(actorId)
  return uri ? { kind: 'link', uri } : null
}

/**
 * Resolves the mentioned accounts in parallel, once per name, at most
 * MAX_FEDIVERSE_MENTIONS of them. A resolution failure drops that mention only:
 * it never fails the post.
 */
export const resolveFediverseMentions = async (
  database: Database,
  author: Actor,
  candidates: Array<{ name: string; actorId: string }>
): Promise<FediverseMention[]> => {
  const unique = new Map<string, { name: string; actorId: string }>()
  for (const candidate of candidates) {
    if (!candidate.name || !candidate.actorId) continue
    const key = candidate.name.toLowerCase()
    if (unique.has(key)) continue
    if (unique.size >= MAX_FEDIVERSE_MENTIONS) break
    unique.set(key, candidate)
  }
  const resolved = await Promise.all(
    [...unique.values()].map(async (candidate) => {
      try {
        const target = await resolveFediverseMentionTarget(
          database,
          candidate.actorId,
          author
        )
        return target ? { ...candidate, target } : null
      } catch (error) {
        logger.warn({
          message: 'Could not resolve a mentioned account for Bluesky',
          actorId: candidate.actorId,
          err: toLoggableError(error)
        })
        return null
      }
    })
  )
  return resolved.filter((mention): mention is FediverseMention => !!mention)
}

// Strips the run of the author's own mentions that opens a self-reply, plus the
// punctuation and whitespace after them: the fediverse copy needs them to
// address the author, the Bluesky copy is already a reply to them. A text that
// is nothing but those mentions is kept, so the copy is never left empty.
const dropLeadingSelfMentions = (
  text: string,
  mentions: FediverseMention[],
  selfIds: Set<string>
): string => {
  const selfNames = mentions
    .filter((mention) => selfIds.has(mention.actorId))
    .map((mention) => mention.name.toLowerCase())
  if (selfNames.length === 0) return text

  const skipSpaces = (from: number) => {
    let index = from
    while (index < text.length && /\s/.test(text[index])) index += 1
    return index
  }

  let cursor = skipSpaces(0)
  let dropped = false
  for (;;) {
    const name = selfNames.find(
      (candidate) =>
        text.slice(cursor, cursor + candidate.length).toLowerCase() ===
          candidate &&
        isMentionBoundary(text, cursor, cursor + candidate.length)
    )
    if (name === undefined) break
    cursor = cursor + name.length
    if (/[,:;]/.test(text[cursor] ?? '')) cursor += 1
    cursor = skipSpaces(cursor)
    dropped = true
  }
  return dropped && cursor < text.length ? text.slice(cursor) : text
}

/**
 * Rewrites the mentioned accounts whose Bluesky handle is known to `@<handle>`
 * and records the facets the Bluesky copy needs for the rest: a mention facet
 * for an account Bluesky knows but whose handle we do not, a link facet for one
 * with no provable Bluesky identity. Mentions inside a URL, cut by the caller's
 * length limit or typed differently are left alone.
 */
export const prepareFediverseMentions = (
  text: string,
  mentions: FediverseMention[],
  {
    dropLeadingSelfIds,
    rewrite = true
  }: { dropLeadingSelfIds?: Set<string>; rewrite?: boolean } = {}
): PreparedFediverseMentions => {
  const knownHandles = new Map<string, string>()
  const fediverseFacets = new Map<string, BlueskyFacetFeature>()
  const body = dropLeadingSelfIds
    ? dropLeadingSelfMentions(text, mentions, dropLeadingSelfIds)
    : text
  const links = findLinks(body)
  const rewrites: Array<{ start: number; end: number; text: string }> = []

  for (const mention of mentions) {
    const spans = findMentionSpans(body, mention.name, links)
    if (spans.length === 0) continue
    const { target } = mention
    // A name typed like a handle (`@alice.example.social`) keeps its text: the
    // stored handle may be stale, and the facet's DID does not depend on it.
    if (
      rewrite &&
      target.kind === 'bluesky' &&
      target.handle &&
      !BARE_HANDLE_NAME.test(mention.name)
    ) {
      knownHandles.set(target.handle.toLowerCase(), target.did)
      for (const span of spans) {
        rewrites.push({ ...span, text: `@${target.handle}` })
      }
      continue
    }
    fediverseFacets.set(
      mention.name.toLowerCase(),
      target.kind === 'bluesky'
        ? { $type: 'app.bsky.richtext.facet#mention', did: target.did }
        : { $type: 'app.bsky.richtext.facet#link', uri: target.uri }
    )
  }

  rewrites.sort((a, b) => a.start - b.start)
  let prepared = ''
  let cursor = 0
  for (const rewrite of rewrites) {
    if (rewrite.start < cursor) continue
    prepared += body.slice(cursor, rewrite.start) + rewrite.text
    cursor = rewrite.end
  }
  prepared += body.slice(cursor)

  return { text: prepared, knownHandles, fediverseFacets }
}
