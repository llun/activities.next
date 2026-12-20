import crypto from 'node:crypto'

import { APP_RATE_LIMIT_KEY_PREFIX } from '@/lib/database/domains/rateLimit/types'
import type { Database } from '@/lib/database/types'
import { BLUESKY_PROFILE_PREFIX } from '@/lib/utils/blueskyId'
import {
  type BlueskyLabelPrefs,
  parseBlueskyLabelPrefs
} from '@/lib/utils/blueskyLabels'
import { logger } from '@/lib/utils/logger'
import { isRecord } from '@/lib/utils/typeGuards'

import {
  type BlueskyAgent,
  BlueskyRequestError,
  BlueskyUnexpectedAnswerError
} from './agent'
import { optionalString, parseAtUri } from './records'

export const BLUESKY_VIEWER_READ_TIMEOUT_MS = 3_000
const VIEWER_POSTS_BATCH_SIZE = 25
const VIEWER_POSTS_CONCURRENCY = 4
// Bounds the matching work an oversized preferences answer can cause.
const MAX_MUTED_WORDS = 1_000
const MAX_MUTED_WORD_LENGTH = 10_000
// Longer text (no valid post text is) counts as matching any active word,
// rather than costing a word-by-word match.
const MAX_MATCHED_TEXT_LENGTH = 10_000
// Thread requests that may read with the viewer's session; past it they show
// what they showed before these reads existed.
export const BLUESKY_VIEWER_MODERATION_RATE_LIMIT = {
  limit: 120,
  windowMs: 15 * 60 * 1000
}

/**
 * Spends one of the viewer's moderation reads; false once spent. Thread reads
 * and label preference reads (one per page load) count separately.
 */
export const consumeBlueskyViewerModerationRead = async (
  database: Database,
  actorId: string,
  purpose: 'thread' | 'label-preferences' = 'thread'
) => {
  const digest = crypto.createHash('sha256').update(actorId).digest('hex')
  const name =
    purpose === 'thread'
      ? 'bluesky-viewer-moderation'
      : 'bluesky-label-preferences'
  const { allowed } = await database.consumeRateLimit({
    key: `${APP_RATE_LIMIT_KEY_PREFIX}${name}:${digest}`,
    keyPrefix: APP_RATE_LIMIT_KEY_PREFIX,
    ...BLUESKY_VIEWER_MODERATION_RATE_LIMIT
  })
  return allowed
}

const MUTED_WORDS_PREF = 'app.bsky.actor.defs#mutedWordsPref'
const HIDDEN_POSTS_PREF = 'app.bsky.actor.defs#hiddenPostsPref'
const POST_COLLECTION = 'app.bsky.feed.post'

export type BlueskyMutedWord = {
  value: string
  targets: string[]
  actorTarget?: string
  expiresAt?: string
}

export type BlueskyModerationPrefs = {
  hiddenPosts: Set<string>
  mutedWords: BlueskyMutedWord[]
  labels: BlueskyLabelPrefs
}

// A PDS's error text or a JSON.parse error of its answer can quote the viewer's preferences or posts: log fixed-text errors whole, others by class and status only.
const loggableReadError = (error: unknown) =>
  error instanceof BlueskyUnexpectedAnswerError ||
  (error instanceof Error && error.name === 'TimeoutError')
    ? { err: error }
    : {
        err: new Error(error instanceof Error ? error.name : 'Unknown error'),
        ...(error instanceof BlueskyRequestError && {
          status: error.status,
          xrpcError: error.error
        })
      }

const boundedRead = async <T>(
  read: () => Promise<T>,
  message: string,
  timeoutMs = BLUESKY_VIEWER_READ_TIMEOUT_MS
) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              Object.assign(new Error('Timeout'), { name: 'TimeoutError' })
            ),
          timeoutMs
        )
      })
    ])
  } catch (error) {
    logger.warn({ message, ...loggableReadError(error) })
    return null
  } finally {
    clearTimeout(timer)
  }
}

const parseMutedWord = (item: unknown): BlueskyMutedWord | null => {
  if (
    !isRecord(item) ||
    typeof item.value !== 'string' ||
    !item.value ||
    item.value.length > MAX_MUTED_WORD_LENGTH ||
    !Array.isArray(item.targets)
  )
    return null
  const targets = item.targets.filter((t) => t === 'content' || t === 'tag')
  if (!targets.length) return null
  const { actorTarget, expiresAt } = item
  if (
    actorTarget !== undefined &&
    actorTarget !== 'all' &&
    actorTarget !== 'exclude-following'
  )
    return null
  const expiresAtMs =
    typeof expiresAt === 'string' ? Date.parse(expiresAt) : undefined
  if (
    expiresAt != null &&
    (expiresAtMs === undefined || !Number.isFinite(expiresAtMs))
  )
    return null
  return {
    value: item.value,
    targets,
    actorTarget,
    // In UTC, so the string comparison with now below holds for any offset.
    expiresAt:
      expiresAtMs === undefined
        ? undefined
        : new Date(expiresAtMs).toISOString()
  }
}

export const parseBlueskyModerationPrefs = (
  answer: unknown
): BlueskyModerationPrefs => {
  const hiddenPosts = new Set<string>()
  const mutedWords: BlueskyMutedWord[] = []
  const preferences =
    isRecord(answer) && Array.isArray(answer.preferences)
      ? answer.preferences
      : []
  for (const pref of preferences) {
    if (!isRecord(pref) || !Array.isArray(pref.items)) continue
    if (pref.$type === MUTED_WORDS_PREF) {
      for (const item of pref.items) {
        if (mutedWords.length >= MAX_MUTED_WORDS) break
        const word = parseMutedWord(item)
        if (word) mutedWords.push(word)
      }
    } else if (pref.$type === HIDDEN_POSTS_PREF) {
      for (const item of pref.items) {
        if (
          typeof item === 'string' &&
          parseAtUri(item)?.collection === POST_COLLECTION
        )
          hiddenPosts.add(item)
      }
    }
  }
  return { hiddenPosts, mutedWords, labels: parseBlueskyLabelPrefs(answer) }
}

export const readBlueskyModerationPrefs = (agent: BlueskyAgent) =>
  boundedRead(
    async () =>
      parseBlueskyModerationPrefs(
        await agent.get('app.bsky.actor.getPreferences')
      ),
    'Could not read Bluesky moderation preferences'
  )

/** The viewer's label preferences, or null when Bluesky did not answer. */
export const readBlueskyLabelPrefs = (agent: BlueskyAgent) =>
  boundedRead(
    async () =>
      parseBlueskyLabelPrefs(await agent.get('app.bsky.actor.getPreferences')),
    'Could not read Bluesky label preferences'
  )

export const readBlueskyViewerPosts = (
  agent: BlueskyAgent,
  uris: string[],
  timeoutMs?: number
) =>
  boundedRead(
    async () => {
      const unique = [...new Set(uris)]
      const batches: string[][] = []
      for (
        let start = 0;
        start < unique.length;
        start += VIEWER_POSTS_BATCH_SIZE
      ) {
        batches.push(unique.slice(start, start + VIEWER_POSTS_BATCH_SIZE))
      }
      const views = new Map<string, Record<string, unknown>>()
      const readBatch = async (batch: string[]) => {
        const answer = await agent.get<unknown>('app.bsky.feed.getPosts', {
          uris: batch
        })
        if (!isRecord(answer) || !Array.isArray(answer.posts)) {
          throw new BlueskyUnexpectedAnswerError('app.bsky.feed.getPosts')
        }
        for (const post of answer.posts) {
          if (
            isRecord(post) &&
            typeof post.uri === 'string' &&
            batch.includes(post.uri)
          )
            views.set(post.uri, post)
        }
      }
      for (
        let start = 0;
        start < batches.length;
        start += VIEWER_POSTS_CONCURRENCY
      ) {
        await Promise.all(
          batches.slice(start, start + VIEWER_POSTS_CONCURRENCY).map(readBatch)
        )
      }
      return views
    },
    'Could not read Bluesky viewer state for posts',
    timeoutMs
  )

export const blueskyPostUriFromStatusId = (id: string) => {
  if (!id.startsWith(BLUESKY_PROFILE_PREFIX)) return null
  const [did, kind, rkey, extra] = id
    .slice(BLUESKY_PROFILE_PREFIX.length)
    .split('/')
  if (kind !== 'post' || !rkey || extra !== undefined) return null
  const uri = `at://${did}/${POST_COLLECTION}/${rkey}`
  return parseAtUri(uri) ? uri : null
}

// Languages that do not use spaces the way word-based filtering expects.
const LANGUAGE_EXCEPTIONS = ['ja', 'zh', 'ko', 'th', 'vi']
const PUNCTUATION = /\p{P}/u
const WORD_BOUNDARY = /[\s\n\t\r\f\v]+?/g

// Upstream's /(?:^\p{P}+|\p{P}+$)/gu, without its quadratic backtracking on
// long runs of punctuation in untrusted text.
const trimPunctuation = (word: string) => {
  const chars = [...word]
  let start = 0
  let end = chars.length
  while (start < end && PUNCTUATION.test(chars[start])) start++
  while (end > start && PUNCTUATION.test(chars[end - 1])) end--
  return chars.slice(start, end).join('')
}

const tagValues = (facets: unknown): string[] => {
  if (!Array.isArray(facets)) return []
  const tags: string[] = []
  for (const facet of facets) {
    if (!isRecord(facet) || !Array.isArray(facet.features)) continue
    for (const feature of facet.features) {
      if (
        isRecord(feature) &&
        feature.$type === 'app.bsky.richtext.facet#tag' &&
        typeof feature.tag === 'string'
      ) {
        tags.push(feature.tag)
      }
    }
  }
  return tags
}

export type BlueskyMutedWordMatchInput = {
  mutedWords: BlueskyMutedWord[]
  text: string
  facets?: unknown
  outlineTags?: unknown
  languages?: unknown
  actor?: unknown
}

// A port of matchMuteWords from @atproto/api 0.33.0 moderation/mutewords.js.
export const matchesBlueskyMutedWord = ({
  mutedWords,
  text,
  facets,
  outlineTags,
  languages,
  actor
}: BlueskyMutedWordMatchInput): boolean => {
  const language =
    Array.isArray(languages) && typeof languages[0] === 'string'
      ? languages[0]
      : ''
  const exception = LANGUAGE_EXCEPTIONS.includes(language)
  const tags = [
    ...(Array.isArray(outlineTags)
      ? outlineTags.filter((tag): tag is string => typeof tag === 'string')
      : []),
    ...tagValues(facets)
  ].map((tag) => tag.toLowerCase())
  const postText = text.toLowerCase()
  const oversized = text.length > MAX_MATCHED_TEXT_LENGTH
  const following =
    isRecord(actor) && isRecord(actor.viewer)
      ? Boolean(actor.viewer.following)
      : false

  let words: { word: string; trimmed: string }[] | undefined
  const now = new Date().toISOString()
  outer: for (const muteWord of mutedWords) {
    const mutedWord = muteWord.value.toLowerCase()
    if (muteWord.expiresAt && muteWord.expiresAt < now) {
      continue
    }
    if (muteWord.actorTarget === 'exclude-following' && following) continue
    // `content` applies to tags as well.
    if (tags.includes(mutedWord)) return true
    if (!muteWord.targets.includes('content')) continue
    // Not matched word by word, so a word past the cut cannot slip through.
    if (oversized) return true
    if ((mutedWord.length === 1 || exception) && postText.includes(mutedWord)) {
      return true
    }
    if (mutedWord.length > postText.length) continue
    if (mutedWord === postText) return true
    if (/(?:\s|\p{P})+?/u.test(mutedWord) && postText.includes(mutedWord)) {
      return true
    }
    words ??= postText
      .split(WORD_BOUNDARY)
      .map((word) => ({ word, trimmed: trimPunctuation(word) }))
    for (const { word, trimmed: wordTrimmedPunctuation } of words) {
      if (word === mutedWord) return true
      if (mutedWord === wordTrimmedPunctuation) return true
      if (mutedWord.length > wordTrimmedPunctuation.length) continue
      if (/\p{P}+/u.test(wordTrimmedPunctuation)) {
        // `and/or` must not match `Andor`.
        if (/[/]+/.test(wordTrimmedPunctuation)) continue outer
        const spacedWord = wordTrimmedPunctuation.replace(/\p{P}+/gu, ' ')
        if (spacedWord === mutedWord) return true
        const contiguousWord = spacedWord.replace(/\s/gu, '')
        if (contiguousWord === mutedWord) return true
        const wordParts = wordTrimmedPunctuation.split(/\p{P}+/u)
        for (const wordPart of wordParts) {
          if (wordPart === mutedWord) return true
        }
      }
    }
  }
  return false
}

const quotedRecord = (embed: unknown) => {
  if (!isRecord(embed) || !isRecord(embed.record)) return null
  if (
    embed.$type !== 'app.bsky.embed.record#view' &&
    embed.$type !== 'app.bsky.embed.recordWithMedia#view'
  )
    return null
  const record =
    embed.record.$type === 'app.bsky.embed.record#viewRecord'
      ? embed.record
      : embed.record.record
  return isRecord(record) && record.$type === 'app.bsky.embed.record#viewRecord'
    ? record
    : null
}

export const isBlueskyAuthorHidden = (author: unknown): boolean => {
  if (!isRecord(author) || !isRecord(author.viewer)) return false
  const { muted, blocking, blockedBy } = author.viewer
  return (
    muted === true ||
    blocking === true ||
    Boolean(optionalString(blocking)) ||
    blockedBy === true
  )
}

export const isBlueskyReplyDisabled = (view: unknown): boolean =>
  isRecord(view) && isRecord(view.viewer) && view.viewer.replyDisabled === true

// The quoted post's postgate stops new quotes (`embeddingRules`): the AppView
// would detach one written anyway.
export const isBlueskyQuoteDisabled = (view: unknown): boolean =>
  isRecord(view) &&
  isRecord(view.viewer) &&
  view.viewer.embeddingDisabled === true

const matchesMedia = (
  embed: unknown,
  mutedWords: BlueskyMutedWord[],
  actor: unknown,
  languages: unknown
) => {
  if (!isRecord(embed)) return false
  const match = (text: unknown) =>
    typeof text === 'string' &&
    matchesBlueskyMutedWord({ mutedWords, text, actor, languages })
  switch (embed.$type) {
    case 'app.bsky.embed.images':
    case 'app.bsky.embed.images#view':
      return (
        Array.isArray(embed.images) &&
        embed.images.some((image) => isRecord(image) && match(image.alt))
      )
    case 'app.bsky.embed.gallery':
    case 'app.bsky.embed.gallery#view':
      return (
        Array.isArray(embed.items) &&
        embed.items.some(
          (item) =>
            isRecord(item) &&
            (item.$type === 'app.bsky.embed.gallery#image' ||
              item.$type === 'app.bsky.embed.gallery#viewImage') &&
            match(item.alt)
        )
      )
    case 'app.bsky.embed.external':
    case 'app.bsky.embed.external#view':
      return (
        isRecord(embed.external) &&
        matchesBlueskyMutedWord({
          mutedWords,
          actor,
          text: [
            optionalString(embed.external.title),
            optionalString(embed.external.description)
          ].join(' ')
        })
      )
    default:
      return false
  }
}

const matchesPost = (
  record: unknown,
  mutedWords: BlueskyMutedWord[],
  actor: unknown
) =>
  isRecord(record) &&
  record.$type === POST_COLLECTION &&
  matchesBlueskyMutedWord({
    mutedWords,
    actor,
    text: optionalString(record.text) ?? '',
    facets: record.facets,
    outlineTags: record.tags,
    languages: record.langs
  })

export const isBlueskyPostHiddenForViewer = (
  view: unknown,
  prefs: BlueskyModerationPrefs | null,
  viewerDid: string
): boolean => {
  if (!isRecord(view)) return false
  if (isBlueskyAuthorHidden(view.author)) return true
  if (!prefs) return false
  const quote = quotedRecord(view.embed)
  if (
    prefs.hiddenPosts.has(optionalString(view.uri) ?? '') ||
    prefs.hiddenPosts.has(optionalString(quote?.uri) ?? '')
  )
    return true
  const { mutedWords } = prefs
  if (
    !mutedWords.length ||
    (isRecord(view.author) && view.author.did === viewerDid)
  )
    return false
  const record =
    isRecord(view.record) && view.record.$type === POST_COLLECTION
      ? view.record
      : null
  if (
    matchesPost(record, mutedWords, view.author) ||
    matchesMedia(record?.embed, mutedWords, view.author, record?.langs)
  )
    return true
  const embed = isRecord(view.embed) ? view.embed : null
  if (!quote) return matchesMedia(embed, mutedWords, view.author, record?.langs)
  const value =
    isRecord(quote.value) && quote.value.$type === POST_COLLECTION
      ? quote.value
      : null
  if (matchesPost(value, mutedWords, quote.author)) return true
  if (value && isRecord(value.embed)) {
    const wrapped = value.embed.$type === 'app.bsky.embed.recordWithMedia'
    if (
      matchesMedia(
        wrapped ? value.embed.media : value.embed,
        mutedWords,
        quote.author,
        wrapped ? [] : value.langs
      )
    )
      return true
  }
  // As @atproto/api's post.js does: a quote-with-media post's media is checked only beside a readable quote, against the quoted author.
  return (
    embed?.$type === 'app.bsky.embed.recordWithMedia#view' &&
    matchesMedia(embed.media, mutedWords, quote.author, record?.langs)
  )
}
