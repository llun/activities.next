import type { DomainIdentity } from './domainIdentity'

/**
 * The name to show for a domain's identity: its name (Admin › Served domains, else
 * Admin › Server settings), or the domain itself when the name is blank, as NodeInfo
 * and the sign-up "Join" line do. Page titles, the web app manifest, the
 * sign-in heading, the landing, the passkey relying party name and the 2FA
 * issuer all use it.
 */
export const getDomainDisplayName = (
  identity: Pick<DomainIdentity, 'name' | 'domain'>
): string => identity.name.trim() || identity.domain

/** What the software is called where a domain has no name of its own. */
export const PRODUCT_NAME = 'Activities'

/** The server's name until an admin (or ACTIVITIES_SERVICE_NAME) sets one. */
export const DEFAULT_SERVER_NAME = 'Activities.next'

/** Its description until then (ACTIVITIES_SERVICE_DESCRIPTION). */
export const DEFAULT_SERVER_DESCRIPTION =
  'Personal activity pub server with Next.js'

/**
 * The name to put beside the logo and in the public footers: what the front
 * page and the page titles call the domain, or null while nobody named it (the
 * software's own name, or none), when those places say "Activities". Null too
 * while the domain's settings cannot be read: the name is then the primary's.
 */
export const getDomainOwnName = (
  identity: Pick<DomainIdentity, 'name' | 'isUnresolved'>
): string | null => {
  if (identity.isUnresolved) return null
  const name = identity.name.trim()
  return name && name !== DEFAULT_SERVER_NAME && name !== PRODUCT_NAME
    ? name
    : null
}

/** The longest short name an admin can set (Admin › Server settings). */
export const MAX_SHORT_NAME_LENGTH = 15

// A home screen shows about 12 characters under an icon; a cut that keeps
// fewer than 4 says too little to name the app.
const MAX_LABEL_LENGTH = 12
const MIN_LABEL_LENGTH = 4

/**
 * The label under the installed app's icon (the web app manifest's
 * `short_name` and `apple-mobile-web-app-title`) and the title of the home page
 * a member bookmarks: the server's short name, or the display name, cut at a
 * dot or a space when it is too long. A name with no such break is used in
 * full. Lengths count code points.
 */
export const getDomainShortName = (
  identity: Pick<DomainIdentity, 'name' | 'shortName' | 'domain'>
): string => {
  if (identity.shortName) return identity.shortName

  const name = getDomainDisplayName(identity)
  const characters = [...name]
  if (characters.length <= MAX_LABEL_LENGTH) return name

  for (let end = MAX_LABEL_LENGTH; end >= MIN_LABEL_LENGTH; end--) {
    if (!/[.\s]/.test(characters[end])) continue
    const label = characters
      .slice(0, end)
      .join('')
      .replace(/[\s\p{P}|]+$/u, '')
    if ([...label].length >= MIN_LABEL_LENGTH) return label
  }
  return name
}
