// The `<meta name="fediverse:creator" content="@user@domain">` credit a page
// gives its author (the tag Mastodon reads for a link preview's "More from"
// row). The value is whatever the linked page says, so it is parsed strictly:
// one handle, an ASCII username and a real hostname, or nothing at all.

// Usernames across fediverse software: Mastodon mints [a-z0-9_], others allow
// dots and dashes. Anything else (spaces, a second '@', a path) is not a handle.
const USERNAME_PATTERN = /^[A-Za-z0-9_](?:[A-Za-z0-9_.-]{0,62}[A-Za-z0-9_])?$/
const DOMAIN_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const MAX_DOMAIN_LENGTH = 253

export interface FediverseCreatorHandle {
  username: string
  domain: string
}

/**
 * Parse a `fediverse:creator` value into `{ username, domain }`, or null when
 * it is not exactly one `@user@domain` handle (the leading `@` is optional).
 * The domain is lowercased and IDNA-normalized through the URL parser; a port,
 * a path, an IP literal or a bare single-label host is refused.
 */
export const parseFediverseCreator = (
  value: string | null | undefined
): FediverseCreatorHandle | null => {
  if (!value) return null
  const trimmed = value.trim()
  const handle = trimmed.startsWith('@') ? trimmed.slice(1) : trimmed
  const parts = handle.split('@')
  if (parts.length !== 2) return null
  const [username, rawDomain] = parts
  if (!USERNAME_PATTERN.test(username)) return null
  if (!rawDomain || rawDomain.length > MAX_DOMAIN_LENGTH) return null
  // A port, a path, a query, an IPv6 literal or whitespace: not a domain.
  if (/[\s/\\?#:[\]%]/.test(rawDomain)) return null

  let hostname: string
  try {
    hostname = new URL(`https://${rawDomain}`).hostname
  } catch {
    return null
  }
  // An ASCII domain must come back as itself, lowercased; an internationalized
  // one comes back as its punycode form, which the label check below reads.
  // oxlint-disable-next-line no-control-regex
  const isAscii = /^[\x00-\x7f]*$/.test(rawDomain)
  if (isAscii && hostname !== rawDomain.toLowerCase()) return null
  const labels = hostname.split('.')
  if (labels.length < 2) return null
  if (!labels.every((label) => DOMAIN_LABEL_PATTERN.test(label))) return null
  // An IPv4 literal is not a fediverse domain.
  if (labels.every((label) => /^\d+$/.test(label))) return null

  return { username, domain: hostname }
}

/** The stored form: `user@domain`, no leading `@`. */
export const formatFediverseCreator = ({
  username,
  domain
}: FediverseCreatorHandle): string => `${username}@${domain}`
