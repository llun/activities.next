// The one hashtag grammar: what a hashtag is in a post written here, in a note
// from another server, in a tag page or feed address and in the API. Pure and
// without imports, because client components and proxy.ts (Edge runtime) use it.

// Port of Mastodon's Tag::HASHTAG_NAME_RE and HASHTAG_INVALID_CHARS_RE
// (app/models/tag.rb). In Onigmo [[:alpha:]] is \p{Alphabetic}, [[:alnum:]] is
// \p{Alphabetic}\p{Nd} and [[:word:]] is \p{Alphabetic}\p{M}\p{Nd}\p{Pc}.
const WORD = '\\p{Alphabetic}\\p{M}\\p{Nd}\\p{Pc}'
// HASHTAG_SEPARATORS: underscore, middle dot, katakana middle dot, ZWNJ.
const SEPARATORS = '_\\u00B7\\u30FB\\u200C'
// HASHTAG_INVALID_CHARS_RE: [^[:alnum:]\u0E47-\u0E4E SEPARATORS]. Marks other
// than the Thai ones are stripped, as Mastodon does.
export const HASHTAG_INVALID_CHARS_RE = new RegExp(
  `[^\\p{Alphabetic}\\p{Nd}\\u0E47-\\u0E4E${SEPARATORS}]`,
  'gu'
)

// Per-character classes; each is a single non-backtracking class.
const WORD_CHAR = new RegExp(`^[${WORD}]$`, 'u')
const SEPARATOR_CHAR = new RegExp(`^[${SEPARATORS}]$`, 'u')
const ALPHABETIC_CHAR = /^\p{Alphabetic}$/u

const IS_WORD = 1
const IS_SEPARATOR = 2
const IS_ALPHABETIC = 4

const classCache = new Map<string, number>()
const classify = (char: string): number => {
  const cached = classCache.get(char)
  if (cached !== undefined) return cached
  const flags =
    (WORD_CHAR.test(char) ? IS_WORD : 0) |
    (SEPARATOR_CHAR.test(char) ? IS_SEPARATOR : 0) |
    (ALPHABETIC_CHAR.test(char) ? IS_ALPHABETIC : 0)
  // Bounded, so names full of distinct characters cannot grow it.
  if (classCache.size < 4096) classCache.set(char, flags)
  return flags
}

// Mastodon's HASHTAG_NAME_RE is /\A(FIRST|LAST)\z/i with
//   FIRST = [W_][WS]*[A S][WS]*[W_]   LAST = [W_]*[A][W_]*
// where W is word, S a separator and A alphabetic ('_' is both). Run as a
// regex the overlapping classes backtrack quadratically on a 255 character
// name, so this is the equivalent single pass. Every character must be a word
// character or separator, and then either
//  - every character is a word character and one is alphabetic (LAST), or
//  - the name has 3+ characters, starts and ends with a word character and an
//    inner character is alphabetic or a separator (FIRST).
// Uncapped (no length limit), exported so the tests can time it on very long
// names.
export const matchesHashtagName = (name: string): boolean => {
  let count = 0
  let allWord = true
  let anyAlphabetic = false
  let firstIsWord = false
  let lastIsWord = false
  let innerAlphabeticOrSeparator = false
  // Whether the previous character, if it was not the first, is alphabetic or
  // a separator. It is inner once another character follows it.
  let previousQualifies = false
  for (const char of name) {
    const flags = classify(char)
    if (!(flags & (IS_WORD | IS_SEPARATOR))) return false
    if (previousQualifies) innerAlphabeticOrSeparator = true
    previousQualifies =
      count > 0 && (flags & (IS_ALPHABETIC | IS_SEPARATOR)) > 0
    if (!(flags & IS_WORD)) allWord = false
    if (flags & IS_ALPHABETIC) anyAlphabetic = true
    if (count === 0) firstIsWord = (flags & IS_WORD) > 0
    lastIsWord = (flags & IS_WORD) > 0
    count++
  }
  if (allWord && anyAlphabetic) return true
  return count >= 3 && firstIsWord && lastIsWord && innerAlphabeticOrSeparator
}

const foldHashtagName = (name: string): string =>
  name
    .normalize('NFKC')
    .toLowerCase()
    .replace(HASHTAG_INVALID_CHARS_RE, '')
    // Stripping can leave two characters side by side that compose.
    .normalize('NFKC')
    // NFKC splits Thai and Lao SARA AM (ำ, ຳ) in two; put the vowel back whole,
    // the way it is typed and already stored.
    .replace(/\u0e4d\u0e32/g, '\u0e33')
    .replace(/\u0ecd\u0eb2/g, '\u0eb3')

/**
 * The key a hashtag is stored, counted, searched, followed and linked by, so
 * every spelling of it is one tag. Mastodon's HashtagNormalizer without its
 * ASCII folding: NFKC and lowercase, then the invalid characters stripped. An
 * ASCII name is only lowercased. Folding a key again gives the same key.
 */
export const normalizeHashtagSearchName = (hashtag: string): string => {
  const bare = hashtag.trim().replace(/^#+/, '')
  const lower = bare.toLowerCase()
  if (/^\p{ASCII}*$/u.test(bare)) return lower
  // An old row may hold a name with nothing valid in it, such as an emoji.
  return foldHashtagName(bare) || lower
}

// The hashtag-name limit of the varchar(255) name columns (`tags`,
// `followed_tags`, `featured_tags`).
export const MAX_HASHTAG_NAME_LENGTH = 255

/**
 * Whether `name` (without `#`) is a hashtag, by Mastodon's rule: the name and
 * its folded key both have the shape, and both fit their column behind a `#`.
 */
export const isHashtagName = (name: string): boolean => {
  if (name.length >= MAX_HASHTAG_NAME_LENGTH) return false
  // The stored name is composed, which makes a few letters two (`क़`).
  if (name.normalize('NFC').length >= MAX_HASHTAG_NAME_LENGTH) return false
  if (!matchesHashtagName(name)) return false
  const key = foldHashtagName(name)
  return key.length < MAX_HASHTAG_NAME_LENGTH && matchesHashtagName(key)
}

// The longest run that can be a name: it ends in a word character, so a
// trailing separator stays text. `#` with U+FE0F is the keycap emoji. The
// inner class only backtracks over trailing separators, so this is linear.
const HASHTAG_AT_START = new RegExp(
  `^#(?!\\uFE0F)([${WORD}](?:[${WORD}${SEPARATORS}]*[${WORD}])?)`,
  'u'
)

/**
 * Where a hashtag may start. Marked runs it on the rest of the text for every
 * token, so it looks for the `#` first and only then at what is around it.
 */
export const HASHTAG_START_REGEX = new RegExp(
  `#(?<=(?:^|[\\s>])#)(?=[${WORD}])`,
  'u'
)

/** The hashtag name `text` starts with, or null when its `#` starts none. */
export const readHashtagName = (text: string): string | null => {
  const name = HASHTAG_AT_START.exec(text)?.[1]
  return name && isHashtagName(name) ? name : null
}

export const getHashtagUrl = (baseURL: string, name: string): string =>
  `${baseURL}/tags/${encodeURIComponent(normalizeHashtagSearchName(name))}`

// Upper bound for the *raw* (still percent-encoded) path param before decoding.
// A single Unicode codepoint in the hashtag alphabet is up to 4 UTF-8 bytes,
// and each byte percent-encodes to 3 chars, so a valid 255-codepoint name can
// be up to 255 * 4 * 3 = 3060 encoded chars; 4096 leaves margin for a leading
// `#`. Capping the raw param on 255 (as the decoded limit) would prematurely
// 400 valid Unicode tags like #日本語 (9 encoded chars per character); the
// decoded name is what must obey MAX_HASHTAG_NAME_LENGTH. Still bounded so an
// unbounded param can't reach decodeURIComponent.
export const MAX_ENCODED_HASHTAG_PARAM_LENGTH = 4096

// The names the API looks up, follows and features: every hashtag, and any
// other run of letters and numbers. The API has always taken an all-number
// name, so one that is followed can still be unfollowed.
export const isMastodonHashtagName = (name: string): boolean =>
  (/^[\p{L}\p{N}_]+$/u.test(name) || matchesHashtagName(name)) &&
  name.normalize('NFC').length <= MAX_HASHTAG_NAME_LENGTH &&
  normalizeHashtagSearchName(name).length <= MAX_HASHTAG_NAME_LENGTH

/**
 * Normalize a dynamic route param into a bare, validated hashtag name. The App
 * Router hands path segments over percent-encoded (the same reason other
 * routes call decodeURIComponent on their params), so decode first, then strip
 * a leading `#`. Returns null when the value cannot be decoded, exceeds the
 * decoded length limit, or is not a valid Mastodon hashtag name.
 */
export const normalizeHashtagParam = (param: string): string | null => {
  let decoded: string
  try {
    decoded = decodeURIComponent(param)
  } catch {
    return null
  }
  const name = decoded.replace(/^#+/, '').normalize('NFC')
  return name.length <= MAX_HASHTAG_NAME_LENGTH && isMastodonHashtagName(name)
    ? name
    : null
}

/**
 * The hashtag a tag page or feed address names, or null when there is no such
 * page: a hashtag of a post, so not an all-number name.
 */
export const getHashtagPageName = (param: string): string | null => {
  const name = normalizeHashtagParam(param)
  return name && isHashtagName(name) ? name : null
}
