import type { SearchDocumentEntityType } from '@/lib/database/domains/search/types'
import {
  MAX_SEARCH_QUERY_TOKENS,
  MAX_SEARCH_TOKEN_LENGTH
} from '@/lib/utils/searchQueryLimits'
import { normalizeHashtagSearchName } from '@/lib/utils/text/mastodonHashtag'

// Pure helpers shared by the search queries, featured tags and trends.

export const getSearchDocumentId = ({
  entityType,
  entityId
}: {
  entityType: SearchDocumentEntityType
  entityId: string
}) => `${entityType}:${entityId}`

// Lowercased, compatibility forms folded (ﬁ → fi, full-width → ASCII) and the
// Latin, Greek and Cyrillic accents dropped, so `cafe` finds `café` on
// PostgreSQL's 'simple' config as it does on SQLite's FTS5 unicode61. Only the
// Combining Diacritical Marks block goes: Thai and Lao vowels and tone marks and the
// kana voicing marks are part of the letter, and NFC puts Hangul syllables and
// voiced kana back together. Document text and query tokens are both folded.
export const foldSearchText = (value: string) =>
  value
    .normalize('NFKD')
    // After NFKD, which can yield capitals from characters with no case
    // (𝐍𝐎𝐓, ™): an uppercase NOT, AND or OR token is FTS5 query syntax.
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, '')
    // NFKD splits Thai and Lao SARA AM (ำ, ຳ) into a combining NIKHAHIT and
    // SARA AA, which NFC does not rejoin: put the vowel back whole.
    .replace(/\u0e4d\u0e32/g, '\u0e33')
    .replace(/\u0ecd\u0eb2/g, '\u0eb3')
    .normalize('NFC')

export const normalizeSearchText = (value: string) =>
  foldSearchText(value).replace(/\s+/g, ' ').trim()

// The folded words of `value` in order, repeats kept (a phrase needs them),
// each cut to MAX_SEARCH_TOKEN_LENGTH characters. A mark after a letter (a Thai
// tone, a Hindi vowel) and a zero-width non-joiner between letters (Persian
// `می‌خواهم`) are part of their word, as PostgreSQL's parser indexes them: split
// there, the word finds nothing.
export const getSearchWords = (value: string): string[] =>
  foldSearchText(value.trim())
    .match(/[\p{L}\p{N}_](?:[\p{L}\p{M}\p{N}_]|\u200c(?=[\p{L}\p{N}_]))*/gu)
    ?.map((token) => token.slice(0, MAX_SEARCH_TOKEN_LENGTH)) ?? []

// At most MAX_SEARCH_QUERY_TOKENS distinct tokens, each cut to
// MAX_SEARCH_TOKEN_LENGTH characters: the tokens are ANDed into the database
// query, so keeping the first few still narrows results while an attacker can't
// make the database parse thousands of terms.
export const getSearchTokens = (value: string): string[] =>
  Array.from(new Set(getSearchWords(value))).slice(0, MAX_SEARCH_QUERY_TOKENS)

// Escapes `\`, `%` and `_` for a LIKE pattern written with `escape '\'`.
export const escapeLikePattern = (value: string) =>
  value.replace(/[\\%_]/g, '\\$&')

// A hashtag's name as search, featured tags and trends key it.
export { normalizeHashtagSearchName }

// tags.nameNormalized holds a hashtag as `#name` or, in older rows, `name`;
// these are the values to look it up by.
export const getHashtagStorageNames = (hashtag: string) => {
  const name = normalizeHashtagSearchName(hashtag)
  return name ? [name, `#${name}`] : []
}
