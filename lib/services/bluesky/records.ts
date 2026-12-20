// Mapping from Bluesky (atproto) records and views to the ids, HTML and
// attachments this server stores them as, and the one place that stores an
// AppView post or profile view. Everything here reads data from another
// server, so each value is checked before it is used.
import type { BlueskyPostAttachment } from '@/lib/database/domains/bluesky/types'
import type { Database } from '@/lib/database/types'
import { BLUESKY_VIDEO_MEDIA_TYPE } from '@/lib/types/domain/attachment'
import {
  BLUESKY_DID_PATTERN,
  parseBlueskyActorQuery
} from '@/lib/utils/accountHandle'
import { BLUESKY_DOMAIN, BLUESKY_PROFILE_PREFIX } from '@/lib/utils/blueskyId'
import { parseBlueskyPostLabels } from '@/lib/utils/blueskyLabels'
import { logger } from '@/lib/utils/logger'
import { toLoggableError } from '@/lib/utils/toLoggableError'
import { isRecord } from '@/lib/utils/typeGuards'

import { queueBlueskyPostVersions } from './postVersionsQueue'

export { isBlueskyId } from '@/lib/utils/blueskyId'

export const DID_PATTERN = /^did:[a-z]+:[A-Za-z0-9._:%-]+$/
// The atproto record-key syntax.
const RKEY_PATTERN = /^[A-Za-z0-9._:~-]{1,512}$/
// The actor and status id, username, name and media URL columns are
// varchar(255) on PostgreSQL: a longer value would fail the whole write.
const MAX_COLUMN_LENGTH = 255

export const blueskyActorId = (did: string) => `${BLUESKY_PROFILE_PREFIX}${did}`

// The DID of a https://bsky.app/profile/<did> actor id; null for any other
// id under bsky.app (a post id has that prefix too).
export const blueskyDidFromActorId = (actorId: string): string | null => {
  if (!actorId.startsWith(BLUESKY_PROFILE_PREFIX)) return null
  const did = actorId.slice(BLUESKY_PROFILE_PREFIX.length)
  return DID_PATTERN.test(did) && blueskyActorId(did) === actorId ? did : null
}

export const blueskyPostId = (did: string, rkey: string) =>
  `${BLUESKY_PROFILE_PREFIX}${did}/post/${rkey}`

// The at:// uri of the post a blueskyPostId names, or null for any other id.
export const blueskyPostUriFromId = (statusId: string): string | null => {
  if (!statusId.startsWith(BLUESKY_PROFILE_PREFIX)) return null
  const match = /^([^/?#]+)\/post\/([^/?#]+)$/.exec(
    statusId.slice(BLUESKY_PROFILE_PREFIX.length)
  )
  return match ? `at://${match[1]}/app.bsky.feed.post/${match[2]}` : null
}

// at://<did>/<collection>/<rkey>; an authority that is a handle is refused,
// since the stored ids are keyed on the DID.
export const parseAtUri = (
  uri: string
): { did: string; collection: string; rkey: string } | null => {
  const match = /^at:\/\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)$/.exec(uri)
  if (!match || !DID_PATTERN.test(match[1]) || !RKEY_PATTERN.test(match[3])) {
    return null
  }
  return { did: match[1], collection: match[2], rkey: match[3] }
}

// The public bsky.app URL of a post record uri, or null when it is not one.
export const blueskyPostWebUrl = (uri: string): string | null => {
  const at = parseAtUri(uri)
  return at && at.collection === 'app.bsky.feed.post'
    ? `https://${BLUESKY_DOMAIN}/profile/${at.did}/post/${at.rkey}`
    : null
}

export const optionalString = (value: unknown) =>
  typeof value === 'string' ? value : undefined

export const escapeHtml = (text: string) =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

const textToHtml = (text: string) => escapeHtml(text).replace(/\r?\n/g, '<br>')

const MAX_CARD_URL_LENGTH = 2048
const MAX_CARD_TITLE_LENGTH = 300

const LINK_ATTRS = 'rel="nofollow noopener noreferrer" target="_blank"'

// The attribute marks a paragraph added for an embed, so the post's own text
// (the one Bluesky edits) can be read back without it
// (`blueskyStatusHtmlToRecordText`). Sanitizing for display drops it.
export const BLUESKY_EMBED_PARAGRAPH_ATTRIBUTE = 'data-bluesky-embed'

const linkParagraph = (href: string, label: string, className?: string) =>
  `<p ${BLUESKY_EMBED_PARAGRAPH_ATTRIBUTE}${className ? ` class="${className}"` : ''}><a href="${escapeHtml(href)}" ${LINK_ATTRS}>${escapeHtml(label)}</a></p>`

const httpUrl = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:'
      ? url.toString()
      : null
  } catch {
    return null
  }
}

// A stored media URL (avatar, banner, image): https only, and short enough
// for its column.
const mediaUrl = (value: unknown): string | null => {
  const url = httpUrl(value)
  return url?.startsWith('https:') && url.length <= MAX_COLUMN_LENGTH
    ? url
    : null
}

// The href a facet links its text to, or null when it has no feature this
// server renders.
const facetHref = (features: unknown): string | null => {
  if (!Array.isArray(features)) return null
  for (const feature of features) {
    if (!isRecord(feature)) continue
    switch (feature.$type) {
      case 'app.bsky.richtext.facet#link': {
        const href = httpUrl(feature.uri)
        if (href) return href
        break
      }
      case 'app.bsky.richtext.facet#mention':
        if (typeof feature.did === 'string' && DID_PATTERN.test(feature.did)) {
          return blueskyActorId(feature.did)
        }
        break
      case 'app.bsky.richtext.facet#tag':
        if (typeof feature.tag === 'string' && feature.tag) {
          return `https://${BLUESKY_DOMAIN}/hashtag/${encodeURIComponent(feature.tag)}`
        }
        break
    }
  }
  return null
}

// A post's text and facets as HTML. Facet indexes count UTF-8 bytes, not
// UTF-16 code units, so the text is sliced as bytes.
export const blueskyPostToHtml = (text: string, facets?: unknown): string => {
  if (!text) return ''
  const bytes = new TextEncoder().encode(text)
  const decoder = new TextDecoder()
  const slice = (start: number, end: number) =>
    decoder.decode(bytes.subarray(start, end))

  const links = (Array.isArray(facets) ? facets : [])
    .flatMap((facet) => {
      if (!isRecord(facet) || !isRecord(facet.index)) return []
      const { byteStart, byteEnd } = facet.index
      if (
        !Number.isInteger(byteStart) ||
        !Number.isInteger(byteEnd) ||
        (byteStart as number) < 0 ||
        (byteEnd as number) <= (byteStart as number) ||
        (byteEnd as number) > bytes.length
      ) {
        return []
      }
      const href = facetHref(facet.features)
      return href
        ? [{ start: byteStart as number, end: byteEnd as number, href }]
        : []
    })
    .sort((a, b) => a.start - b.start)

  let html = ''
  let cursor = 0
  for (const link of links) {
    // Overlapping facets: the earlier one wins.
    if (link.start < cursor) continue
    html += textToHtml(slice(cursor, link.start))
    html += `<a href="${escapeHtml(link.href)}" ${LINK_ATTRS}>${textToHtml(slice(link.start, link.end))}</a>`
    cursor = link.end
  }
  html += textToHtml(slice(cursor, bytes.length))
  return `<p>${html}</p>`
}

const positiveInteger = (value: unknown) =>
  Number.isInteger(value) && (value as number) > 0
    ? (value as number)
    : undefined

// One image of an `images#view` or `gallery#view` as an attachment. The two
// views differ only in the thumbnail's key (`thumb` vs `thumbnail`).
const imageAttachment = (
  image: Record<string, unknown>,
  thumbnail: unknown
): BlueskyPostAttachment[] => {
  const url = mediaUrl(image.fullsize)
  if (!url) return []
  const aspectRatio = isRecord(image.aspectRatio) ? image.aspectRatio : {}
  const width = positiveInteger(aspectRatio.width)
  const height = positiveInteger(aspectRatio.height)
  return [
    {
      url,
      thumbnailUrl: mediaUrl(thumbnail),
      // The Bluesky CDN serves feed images as JPEG.
      mediaType: 'image/jpeg',
      ...(width && height ? { width, height } : null),
      ...(typeof image.alt === 'string' && image.alt
        ? { description: image.alt }
        : null)
    }
  ]
}

const imagesFromView = (view: unknown): BlueskyPostAttachment[] => {
  if (!isRecord(view)) return []
  if (
    view.$type === 'app.bsky.embed.images#view' &&
    Array.isArray(view.images)
  ) {
    return view.images.flatMap((image) =>
      isRecord(image) ? imageAttachment(image, image.thumb) : []
    )
  }
  if (
    view.$type === 'app.bsky.embed.gallery#view' &&
    Array.isArray(view.items)
  ) {
    return view.items.flatMap((item) =>
      isRecord(item) && item.$type === 'app.bsky.embed.gallery#viewImage'
        ? imageAttachment(item, item.thumbnail)
        : []
    )
  }
  return []
}

// A video as one attachment: the thumbnail is what the post shows (with a play
// mark linking to the post on Bluesky), the playlist is what Mastodon API
// clients play. Without a usable thumbnail and playlist the post keeps its
// text link instead.
const videoFromView = (view: unknown): BlueskyPostAttachment[] => {
  if (!isRecord(view) || view.$type !== 'app.bsky.embed.video#view') return []
  const thumbnailUrl = mediaUrl(view.thumbnail)
  const url = mediaUrl(view.playlist)
  if (!thumbnailUrl || !url) return []
  const aspectRatio = isRecord(view.aspectRatio) ? view.aspectRatio : {}
  const width = positiveInteger(aspectRatio.width)
  const height = positiveInteger(aspectRatio.height)
  return [
    {
      url,
      thumbnailUrl,
      mediaType: BLUESKY_VIDEO_MEDIA_TYPE,
      ...(width && height ? { width, height } : null),
      ...(typeof view.alt === 'string' && view.alt
        ? { description: view.alt }
        : null)
    }
  ]
}

// The media of a post's embed view, also inside a quote's media: images and
// gallery items as pictures, a video as its poster. Other embeds (external
// cards, quotes) are rendered as links by `blueskyEmbedLinksHtml` instead.
export const blueskyImagesFromEmbed = (
  embed: unknown
): BlueskyPostAttachment[] => {
  if (!isRecord(embed)) return []
  const view =
    embed.$type === 'app.bsky.embed.recordWithMedia#view' ? embed.media : embed
  return [...imagesFromView(view), ...videoFromView(view)]
}

const POST_COLLECTION = 'app.bsky.feed.post'
const INVALID_HANDLE = 'handle.invalid'

// A post record this server wrote for a status: the same record type and the
// status's own createdAt. A deterministic rkey can collide with a foreign
// record, so a delete of one is only safe once this holds.
export const isOwnBlueskyPostRecord = (
  value: unknown,
  expectedCreatedAt: string
): boolean =>
  isRecord(value) &&
  value.$type === POST_COLLECTION &&
  value.createdAt === expectedCreatedAt

const externalLinkHtml = (
  embed: Record<string, unknown>,
  postHtml: string
): string => {
  if (!isRecord(embed.external)) return ''
  const href = httpUrl(embed.external.uri)
  // The author picks the card: keep it to a sane size in the shared row.
  if (!href || href.length > MAX_CARD_URL_LENGTH) return ''
  if (postHtml.includes(`href="${escapeHtml(href)}"`)) return ''
  const title = optionalString(embed.external.title)?.trim()
  return linkParagraph(
    href,
    title ? Array.from(title).slice(0, MAX_CARD_TITLE_LENGTH).join('') : href
  )
}

// A video with a usable thumbnail is stored as a poster attachment instead, so
// only one without one keeps the text link to the post on Bluesky.
const videoLinkHtml = (view: unknown, postUrl: string): string => {
  if (videoFromView(view).length > 0) return ''
  const href = httpUrl(postUrl)
  return href ? linkParagraph(href, 'Video on Bluesky') : ''
}

// The paragraphs a quoted post was stored as before quotes became quote edges
// (with the embed attribute, and before that without it): a post stored then
// and met again gets the edge, and its paragraph becomes
// `quotedPostLinkParagraph` (setBlueskyPostQuote).
export const legacyQuotedPostLinkParagraphs = (quotedStatusId: string) => [
  linkParagraph(quotedStatusId, 'Quoted post'),
  `<p><a href="${escapeHtml(quotedStatusId)}" ${LINK_ATTRS}>Quoted post</a></p>`
]

// The link to a quoted post, marked as Mastodon's quote fallback
// (`quote-inline`): the quote card hides it wherever the quote edge is stored,
// and it stays the only clue where it is not (an edit-history version, a
// client that cannot show quotes).
export const quotedPostLinkParagraph = (quotedStatusId: string) =>
  linkParagraph(quotedStatusId, 'Quoted post', 'quote-inline')

const quotedPostLinkHtml = (recordView: unknown): string => {
  if (!isRecord(recordView) || !isRecord(recordView.record)) return ''
  const quoted = recordView.record
  if (quoted.$type !== 'app.bsky.embed.record#viewRecord') return ''
  const at = parseAtUri(optionalString(quoted.uri) ?? '')
  if (!at || at.collection !== POST_COLLECTION) return ''
  const quotedStatusId = blueskyPostId(at.did, at.rkey)
  // Too long to be a quote edge (blueskyQuoteFromEmbed), so no card hides it.
  return quotedStatusId.length > MAX_COLUMN_LENGTH
    ? linkParagraph(quotedStatusId, 'Quoted post')
    : quotedPostLinkParagraph(quotedStatusId)
}

export type BlueskyQuote = {
  quotedStatusId: string
  // `accepted` for a post the AppView shows (or hides from this viewer only:
  // a block is between two accounts, and the stored post is everyone's here),
  // `deleted` for a post it no longer has, `revoked` for a quote its author
  // detached (postgate `detachedEmbeddingUris`).
  state: 'accepted' | 'deleted' | 'revoked'
  // The quoted post as a post view, when the AppView embedded it whole.
  quotedPost: (BlueskyPostView & { embedKnown: boolean }) | null
}

// A quote embed's viewRecord as a post view (app.bsky.feed.defs#postView): the
// record is under `value` and the embed under `embeds`. A viewRecord inside
// another quote has no `embeds` key (the AppView stops at one level), so its
// embed is unknown rather than absent: `embedKnown` says which.
const postViewFromViewRecord = (
  viewRecord: Record<string, unknown>
): (BlueskyPostView & { embedKnown: boolean }) | null => {
  const embeds = viewRecord.embeds
  const post = parseBlueskyPostView({
    uri: viewRecord.uri,
    cid: viewRecord.cid,
    author: viewRecord.author,
    record: viewRecord.value,
    ...(Array.isArray(embeds) && embeds.length > 0
      ? { embed: embeds[0] }
      : null),
    indexedAt: viewRecord.indexedAt,
    likeCount: viewRecord.likeCount,
    repostCount: viewRecord.repostCount,
    replyCount: viewRecord.replyCount,
    quoteCount: viewRecord.quoteCount,
    labels: viewRecord.labels
  })
  return post ? { ...post, embedKnown: Array.isArray(embeds) } : null
}

const QUOTE_STATES: Record<string, BlueskyQuote['state']> = {
  'app.bsky.embed.record#viewRecord': 'accepted',
  'app.bsky.embed.record#viewBlocked': 'accepted',
  'app.bsky.embed.record#viewNotFound': 'deleted',
  'app.bsky.embed.record#viewDetached': 'revoked'
}

/**
 * The post a post's embed view quotes (`record#view`, or the record of a
 * `recordWithMedia#view`); null when it quotes nothing, or something other
 * than a post (a feed, a list, a starter pack).
 */
export const blueskyQuoteFromEmbed = (embed: unknown): BlueskyQuote | null => {
  if (!isRecord(embed)) return null
  const recordView =
    embed.$type === 'app.bsky.embed.recordWithMedia#view'
      ? embed.record
      : embed.$type === 'app.bsky.embed.record#view'
        ? embed
        : null
  if (!isRecord(recordView) || !isRecord(recordView.record)) return null
  const quoted = recordView.record
  const state = QUOTE_STATES[String(quoted.$type)]
  if (!state) return null
  const at = parseAtUri(optionalString(quoted.uri) ?? '')
  if (!at || at.collection !== POST_COLLECTION) return null
  const quotedStatusId = blueskyPostId(at.did, at.rkey)
  if (quotedStatusId.length > MAX_COLUMN_LENGTH) return null
  const quotedPost =
    quoted.$type === 'app.bsky.embed.record#viewRecord'
      ? postViewFromViewRecord(quoted)
      : null
  return {
    quotedStatusId,
    state,
    // Only the post the uri names: a viewRecord for another one is not it.
    quotedPost: quotedPost?.uri === quoted.uri ? quotedPost : null
  }
}

const mediaEmbedLinkHtml = (
  media: unknown,
  postUrl: string,
  postHtml: string
): string => {
  if (!isRecord(media)) return ''
  switch (media.$type) {
    case 'app.bsky.embed.external#view':
      return externalLinkHtml(media, postHtml)
    case 'app.bsky.embed.video#view':
      return videoLinkHtml(media, postUrl)
    default:
      return ''
  }
}

// Extra HTML paragraphs appended to a post for embeds that are not media
// attachments (external link cards, quoted posts, a video without a poster).
// Skips an external card whose URI already appears as a link in `postHtml`.
export const blueskyEmbedLinksHtml = (
  embed: unknown,
  postUrl: string,
  postHtml = ''
): string => {
  if (!isRecord(embed)) return ''
  switch (embed.$type) {
    case 'app.bsky.embed.external#view':
      return externalLinkHtml(embed, postHtml)
    case 'app.bsky.embed.record#view':
      return quotedPostLinkHtml(embed)
    case 'app.bsky.embed.recordWithMedia#view':
      return (
        mediaEmbedLinkHtml(embed.media, postUrl, postHtml) +
        quotedPostLinkHtml(embed.record)
      )
    case 'app.bsky.embed.video#view':
      return videoLinkHtml(embed, postUrl)
    default:
      return ''
  }
}

// Bluesky's content-warning labels for adult and graphic media.
const SENSITIVE_LABELS = new Set([
  'porn',
  'sexual',
  'nudity',
  'graphic-media',
  'gore',
  '!warn'
])

const labelValues = (labels: unknown): unknown[] =>
  Array.isArray(labels)
    ? labels.map((label) => (isRecord(label) ? label.val : undefined))
    : []

/**
 * Whether a post carries a content-warning label: a moderation label on the
 * AppView view (`labels[].val`) or the author's own self-label
 * (`record.labels.values[].val`).
 */
export const isBlueskyPostSensitive = (view: unknown): boolean => {
  if (!isRecord(view)) return false
  const record = isRecord(view.record) ? view.record : {}
  const selfLabels = isRecord(record.labels) ? record.labels.values : undefined
  return [...labelValues(view.labels), ...labelValues(selfLabels)].some(
    (value) => typeof value === 'string' && SENSITIVE_LABELS.has(value)
  )
}

const optionalCount = (value: unknown) =>
  Number.isInteger(value) && (value as number) >= 0
    ? (value as number)
    : undefined

/**
 * Stores the author of an AppView profile view (app.bsky.actor.defs#profileView
 * and its basic and detailed forms) and returns its actor id; null when the
 * view names no valid DID. Pass `full` for a detailed view (getProfiles): its
 * missing description or banner then clears the stored one, where a basic view
 * (a post's author) carries neither and keeps them.
 */
export const storeBlueskyAuthor = async (
  database: Database,
  profile: unknown,
  { full = false }: { full?: boolean } = {}
): Promise<string | null> => {
  if (!isRecord(profile)) return null
  const did = optionalString(profile.did)
  if (
    !did ||
    !BLUESKY_DID_PATTERN.test(did) ||
    blueskyActorId(did).length > MAX_COLUMN_LENGTH
  ) {
    return null
  }
  // The AppView only reports a handle whose DNS or well-known record points
  // back at this DID (and whose DID document names the handle), so its handle
  // is trusted. An unverified one (`handle.invalid`) or one that is not a
  // hostname stores the DID as the username instead: it never takes a handle
  // from another row.
  const claimed = optionalString(profile.handle)?.toLowerCase()
  const handle =
    claimed &&
    claimed !== INVALID_HANDLE &&
    parseBlueskyActorQuery(claimed) === claimed
      ? claimed
      : did
  const description = optionalString(profile.description)
  const banner = mediaUrl(profile.banner)
  const name = optionalString(profile.displayName)
  return database.upsertBlueskyActor({
    did,
    handle,
    name: name ? Array.from(name).slice(0, MAX_COLUMN_LENGTH).join('') : null,
    summary: description
      ? blueskyPostToHtml(description)
      : full
        ? null
        : undefined,
    iconUrl: mediaUrl(profile.avatar),
    headerImageUrl: banner ?? (full ? null : undefined),
    followersCount: optionalCount(profile.followersCount),
    followingCount: optionalCount(profile.followsCount),
    postsCount: optionalCount(profile.postsCount)
  })
}

/**
 * A post view (app.bsky.feed.defs#postView) whose record is a post by the
 * view's author; null for anything else (a not-found or blocked post, another
 * record type).
 */
export const parseBlueskyPostView = (value: unknown) => {
  if (!isRecord(value) || !isRecord(value.author) || !isRecord(value.record)) {
    return null
  }
  const { uri, cid, author, record } = value
  if (
    typeof uri !== 'string' ||
    typeof cid !== 'string' ||
    record.$type !== POST_COLLECTION
  ) {
    return null
  }
  const at = parseAtUri(uri)
  if (!at || at.collection !== POST_COLLECTION || at.did !== author.did) {
    return null
  }
  return { uri, cid, at, author, record, view: value }
}

export type BlueskyPostView = NonNullable<
  ReturnType<typeof parseBlueskyPostView>
>

/**
 * What a post view is stored as: its text and links as HTML, its media, and
 * whether a label hides that media. Also how an earlier version of an edited
 * post reads in its edit history (postVersions.ts).
 */
export const blueskyPostContent = (post: BlueskyPostView) => {
  const postUrl = blueskyPostId(post.at.did, post.at.rkey)
  const postHtml = blueskyPostToHtml(
    optionalString(post.record.text) ?? '',
    post.record.facets
  )
  return {
    text: postHtml + blueskyEmbedLinksHtml(post.view.embed, postUrl, postHtml),
    attachments: blueskyImagesFromEmbed(post.view.embed),
    sensitive: isBlueskyPostSensitive(post.view)
  }
}

/**
 * Stores an AppView post view and its author, and returns the status id; null
 * when the author or post cannot be stored (an id too long for its column, or
 * a copy tombstoned when its fediverse post was deleted or narrowed). A
 * reply links to its Bluesky parent's status id whether or not the parent is
 * stored. `refresh` rewrites a hosted post stored under another cid from this
 * view; any other post is rewritten when the view's `editedAt` is newer than
 * the stored version (see `upsertBlueskyPost`). A quote stores the post it
 * quotes too, one level deep, and the quote edge between them
 * (`storeBlueskyQuote`).
 */
export const storeBlueskyPostView = async (
  database: Database,
  post: BlueskyPostView & { embedKnown?: boolean },
  {
    refresh = false,
    quoted = false
  }: {
    refresh?: boolean
    // Stored as the post another one quotes: its own quote gets its edge,
    // but the post it quotes is not stored.
    quoted?: boolean
  } = {}
): Promise<string | null> => {
  const { record } = post
  const parentUri =
    isRecord(record.reply) && isRecord(record.reply.parent)
      ? (optionalString(record.reply.parent.uri) ?? '')
      : ''
  const parent = parentUri ? parseAtUri(parentUri) : null
  // Always the Bluesky parent, also when it is the copy of a local post: the
  // post page shows a grouped pair's Bluesky replies under the local post
  // (getStatusContext), and after a split they belong under the copy.
  const replyToStatusId =
    parent?.collection === POST_COLLECTION
      ? blueskyPostId(parent.did, parent.rkey)
      : null
  const postUrl = blueskyPostId(post.at.did, post.at.rkey)
  if (
    postUrl.length > MAX_COLUMN_LENGTH ||
    (replyToStatusId?.length ?? 0) > MAX_COLUMN_LENGTH ||
    post.cid.length > MAX_COLUMN_LENGTH
  ) {
    return null
  }
  const actorId = await storeBlueskyAuthor(database, post.author)
  if (!actorId) return null
  const now = Date.now()
  const createdAt =
    Date.parse(optionalString(record.createdAt) ?? '') ||
    Date.parse(optionalString(post.view.indexedAt) ?? '') ||
    now
  const { text, attachments, sensitive } = blueskyPostContent(post)
  // When the AppView indexed this version of an edited post. A clock ahead of
  // ours must not make the edit look newer than it is.
  const editedAtMs = Date.parse(optionalString(post.view.editedAt) ?? '')
  const editedAt = Number.isFinite(editedAtMs)
    ? Math.min(editedAtMs, now)
    : undefined
  const stored = await database.upsertBlueskyPost({
    uri: post.uri,
    cid: post.cid,
    did: post.at.did,
    rkey: post.at.rkey,
    actorId,
    text,
    // A clock ahead of ours must not pin the post to the top of a feed.
    createdAt: Math.min(createdAt, now),
    replyToStatusId,
    attachments,
    sensitive,
    labels: parseBlueskyPostLabels(post.view),
    editedAt,
    refresh
  })
  // A tombstoned copy (removed with its fediverse post) is never stored again.
  if (!stored) return null
  const { statusId } = stored
  // A post first stored already edited has no history here yet: its earlier
  // versions come from the AppView, in a job of their own (postVersionsQueue.ts
  // says when a store asks for them).
  if (editedAt !== undefined) {
    await queueBlueskyPostVersions(database, {
      uri: post.uri,
      cid: post.cid,
      statusId,
      editedAt,
      created: stored.created
    })
  }
  await database.setBlueskyPostCounts({
    statusId,
    likes: optionalCount(post.view.likeCount),
    reposts: optionalCount(post.view.repostCount),
    replies: optionalCount(post.view.replyCount)
  })
  if (post.embedKnown !== false) {
    // The quote is extra: a failure to store it must not lose the post.
    try {
      await storeBlueskyQuote(database, statusId, post.view.embed, { quoted })
    } catch (error) {
      logger.error({
        message: 'Failed to store the quote of a Bluesky post',
        statusId,
        err: toLoggableError(error)
      })
    }
  }
  return statusId
}

/**
 * Makes the quote edge of a stored Bluesky post match its embed view: the post
 * it quotes, as `accepted`, `deleted` or `revoked`, or no edge when it quotes
 * no post. The quoted post is stored too, unless this post is itself a quoted
 * one (the AppView embeds one level).
 */
const storeBlueskyQuote = async (
  database: Database,
  statusId: string,
  embed: unknown,
  { quoted }: { quoted: boolean }
) => {
  const quote = blueskyQuoteFromEmbed(embed)
  // Never its own quote: a post cannot embed itself, but the view is not ours.
  if (quote?.quotedStatusId === statusId) return
  // A post Bluesky's moderators hid is not stored for the card to show (the
  // card shows no labels); its edge stays, as for a blocked one.
  if (
    quote?.quotedPost &&
    !quoted &&
    !parseBlueskyPostLabels(quote.quotedPost.view).some(
      (label) => label.val === '!hide'
    )
  ) {
    await storeBlueskyPostView(database, quote.quotedPost, { quoted: true })
  }
  await database.setBlueskyPostQuote({
    statusId,
    quote: quote
      ? {
          quotedStatusId: quote.quotedStatusId,
          state: quote.state,
          legacyLinkHtml: legacyQuotedPostLinkParagraphs(quote.quotedStatusId),
          linkHtml: quotedPostLinkParagraph(quote.quotedStatusId)
        }
      : null
  })
}
