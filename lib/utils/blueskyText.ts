// Bluesky post length rules, shared between the server reply service and
// browser composers. Keep this module browser-safe (no Node/server imports).

export const BLUESKY_MAX_GRAPHEMES = 300
export const BLUESKY_MAX_UTF8_BYTES = 3000

export const BLUESKY_TOO_LONG_MESSAGE =
  'Bluesky allows 300 characters. Shorten the reply to post it.'

export const BLUESKY_REPLY_POSTED_NOT_STORED_MESSAGE =
  'Your reply is on Bluesky. It will show here after the next sync.'

export const BLUESKY_REPLY_SAVED_NOT_SHOWN_MESSAGE =
  'Your reply is saved and is being posted to Bluesky. Refresh to see it.'

export const BLUESKY_REPLY_DISABLED_MESSAGE =
  'Bluesky does not let you reply to this post.'

export const BLUESKY_QUOTE_DISABLED_MESSAGE =
  'Bluesky does not let you quote this post.'

export const BLUESKY_QUOTE_TOO_LONG_MESSAGE =
  'Bluesky allows 300 characters. Shorten the quote to post it.'

export const BLUESKY_REPLY_QUEUE_DISABLED_REASON =
  'Bluesky replies and quotes are posted right away, not queued.'

// A Bluesky post (a cross-post's copy or a reply) carries at most this many
// images: Bluesky's apps take 10 (app.bsky.embed.gallery's lexicon 20).
export const BLUESKY_MAX_POST_IMAGES = 10

export const BLUESKY_REPLY_ATTACHMENTS_BLOCKED_MESSAGE =
  'Bluesky replies and quotes take images only. Remove the other media to post.'

// Whether a composer attachment can go in a Bluesky reply: images only.
export const isBlueskyReplyAttachment = (attachment: { mediaType: string }) =>
  attachment.mediaType.toLowerCase().startsWith('image/')

export const BLUESKY_CROSSPOST_CUT_MESSAGE =
  "Longer than Bluesky's 300 characters: the Bluesky copy is cut at a sentence end, with a link to this post."

const graphemeSegmenter = new Intl.Segmenter(undefined, {
  granularity: 'grapheme'
})
const textEncoder = new TextEncoder()

/** Counts user-perceived characters (Unicode grapheme clusters), as Bluesky does. */
export const countBlueskyGraphemes = (text: string): number => {
  let count = 0
  for (const _ of graphemeSegmenter.segment(text)) {
    count += 1
  }
  return count
}

/** Counts UTF-8 bytes, matching Bluesky's 3000-byte record limit. */
export const countBlueskyUtf8Bytes = (text: string): number =>
  textEncoder.encode(text).byteLength

export interface BlueskyReplyLengthState {
  remaining: number
  overBlueskyLimit: boolean
  overInstanceLimit: boolean
  withinLimits: boolean
  errorMessage: string | null
}

/**
 * Evaluates a Bluesky reply against both the instance `.length` limit and
 * Bluesky's 300-grapheme / 3000-byte limits.
 */
export const getBlueskyReplyLengthState = (
  text: string,
  maxStatusCharacters: number
): BlueskyReplyLengthState => {
  const graphemes = countBlueskyGraphemes(text)
  const utf8Bytes = countBlueskyUtf8Bytes(text)
  const overBlueskyLimit =
    graphemes > BLUESKY_MAX_GRAPHEMES || utf8Bytes > BLUESKY_MAX_UTF8_BYTES
  const overInstanceLimit = text.length > maxStatusCharacters
  const remaining = Math.min(
    maxStatusCharacters - text.length,
    BLUESKY_MAX_GRAPHEMES - graphemes
  )

  let errorMessage: string | null = null
  if (
    overInstanceLimit &&
    (!overBlueskyLimit || maxStatusCharacters < BLUESKY_MAX_GRAPHEMES)
  ) {
    errorMessage = `Text character limit of ${maxStatusCharacters} exceeded`
  } else if (overBlueskyLimit) {
    errorMessage = BLUESKY_TOO_LONG_MESSAGE
  }

  return {
    remaining,
    overBlueskyLimit,
    overInstanceLimit,
    withinLimits: !overBlueskyLimit && !overInstanceLimit,
    errorMessage
  }
}

/**
 * Whether a cross-post of this text would be cut. Counts the raw text: the
 * server strips Markdown markers first, so this can warn early (and the
 * warning never blocks posting).
 *
 * The server also appends a link to the original post for a poll
 * (`Vote here: <url>`), a quote of a fediverse post, a content warning and
 * dropped media. Pass the link the composer knows as `appendedLink` so those
 * cases warn too. When a content warning is on and non-empty, pass the warning
 * text and the post's link instead of the body, since the server sends only
 * the warning plus the link (and still cuts it if that exceeds the limit);
 * dropped media is not predicted here.
 */
export const isOverBlueskyLimit = (
  text: string,
  appendedLink?: string | null
): boolean => {
  const full = appendedLink ? `${text}\n\n${appendedLink}` : text
  return (
    countBlueskyUtf8Bytes(full) > BLUESKY_MAX_UTF8_BYTES ||
    countBlueskyGraphemes(full) > BLUESKY_MAX_GRAPHEMES
  )
}

// A Bluesky reply failure that means the reply was kept (saved here, or
// already on Bluesky): the composer locks the draft instead of resending it.
export const BLUESKY_REPLY_LOCKING_MESSAGES: readonly string[] = [
  BLUESKY_REPLY_POSTED_NOT_STORED_MESSAGE,
  BLUESKY_REPLY_SAVED_NOT_SHOWN_MESSAGE
]
