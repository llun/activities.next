// Mastodon's account grammar, in parts, so the tokenizer and the global regex
// (convertMarkdownText), every other reader (getMentions, the reply and limit
// checks) and the composer's @ suggestions agree on what a mention is. No
// imports: the composer loads this without the Markdown renderer.
//
// A username is letters, digits and underscore, with `.` and `-` allowed only
// inside (`alice.smith`, `alice-smith`), so a sentence's full stop is never
// part of one. A domain is a host name — dot-separated labels of letters,
// digits and inner hyphens — with the optional port this server's own handles
// carry (`localhost:3000`).
export const MENTION_USERNAME = '[a-zA-Z0-9_](?:[a-zA-Z0-9_.-]*[a-zA-Z0-9_])?'
const HOST_LABEL = '[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?'
export const MENTION_DOMAIN = `${HOST_LABEL}(?:\\.${HOST_LABEL})*(?::\\d{1,5})?`

// Scripts written without spaces, or with endings joined to a name: a letter of
// one beside a handle (`@bob@example.comさん`) is prose, not part of it.
export const PROSE_LETTER = `[${[
  'Han',
  'Hiragana',
  'Katakana',
  'Hangul',
  'Thai',
  'Lao',
  'Khmer',
  'Myanmar'
]
  .map((script) => `\\p{Script=${script}}`)
  .join('')}]`

// A mention never starts right after one of these (Mastodon's rule, and `@`),
// so the `@` of an address (`me@example.com`), a link (`/@bob`) or a longer
// handle (`x@y@z`) starts nothing, while `.@bob` and `(@bob)` are mentions. An
// underscore alone is emphasis (`_@bob hello_`), not part of a word.
export const NOT_BEFORE_MENTION = `(?!${PROSE_LETTER})[\\p{L}\\p{N}@=/]_*`
