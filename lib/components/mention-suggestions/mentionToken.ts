import type { Account as MastodonAccount } from '@/lib/types/mastodon/account'
import { NOT_BEFORE_MENTION } from '@/lib/utils/text/mentionGrammar'

/** The handle being typed: `start` is its `@`, `end` the caret. */
export interface MentionToken {
  start: number
  end: number
  /** What follows the `@`: part of a name, or `name@part.of.host`. */
  query: string
}

// A name may be typed in any script (it also matches display names); the host
// part is a host name.
const TOKEN_REGEX = /@([\p{L}\p{M}\p{N}_.-]*(?:@[\p{L}\p{N}.:-]*)?)$/u
const NOT_BEFORE_REGEX = new RegExp(`${NOT_BEFORE_MENTION}$`, 'u')
const LINK_REGEX = /(?:\w:\/\/|www\.)\S*$/i
const GOES_ON_REGEX = /^[\p{L}\p{N}_@]/u

/**
 * The mention the caret is at the end of, by the same rules the server reads
 * mentions with: never the `@` of an email address, nor one inside a link.
 */
export const findMentionToken = (
  value: string,
  caret: number
): MentionToken | null => {
  const before = value.slice(0, caret)
  const match = TOKEN_REGEX.exec(before)
  if (!match || !match[1]) return null
  const lead = before.slice(0, match.index)
  if (NOT_BEFORE_REGEX.test(lead) || LINK_REGEX.test(lead)) return null
  // The caret is inside a word already written: there is nothing to complete.
  if (GOES_ON_REGEX.test(value.slice(caret))) return null
  return { start: match.index, end: caret, query: match[1] }
}

/**
 * The handle to write for an account. The API leaves the host off for an
 * account of the site the page was opened on, but the server reads a bare
 * `@name` on the author's own host, which can be another one.
 */
export const getMentionHandle = (
  { acct }: Pick<MastodonAccount, 'acct'>,
  authorDomain: string,
  siteHost: string
) =>
  acct.includes('@') || siteHost.toLowerCase() === authorDomain.toLowerCase()
    ? acct
    : `${acct}@${siteHost}`

// Letters compared without their accents, as the search index does.
const fold = (value: string) =>
  value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()

/**
 * Whether the account is one the query names. The search also finds words of a
 * bio, which is no reason to suggest somebody here.
 */
export const matchesMention = (
  {
    acct,
    username,
    display_name: name
  }: Pick<MastodonAccount, 'acct' | 'username' | 'display_name'>,
  query: string,
  siteHost: string
) => {
  const wanted = fold(query)
  return (
    fold(acct.includes('@') ? acct : `${username}@${siteHost}`).includes(
      wanted
    ) || fold(name).includes(wanted)
  )
}
