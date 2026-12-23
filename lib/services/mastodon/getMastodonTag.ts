import { getConfig } from '@/lib/config'
import type { LocalDomainScope } from '@/lib/database/kysely/visibility/domainScope'
import { Tag, TagHistory } from '@/lib/types/mastodon/tag'

const getTagUrl = (
  name: string,
  scope: LocalDomainScope | null | undefined
): string => {
  const host = scope && 'only' in scope ? scope.only : getConfig().host
  const baseURL = host.includes('://') ? host : `https://${host}`
  return `${baseURL}/tags/${encodeURIComponent(name)}`
}

// Builds a Mastodon Tag entity. https://docs.joinmastodon.org/entities/Tag/
// `history` defaults to empty for callers that do not compute the seven-day
// usage window (see lib/services/trends/tagHistory.ts getTagHistory). `featuring`
// (4.4.0) is optional: callers that do not look the state up simply omit it.
export const getMastodonTag = (
  name: string,
  following: boolean,
  history: TagHistory[] = [],
  featuring?: boolean,
  // A paid domain's tags link to itself; every other domain's to the primary.
  scope?: LocalDomainScope | null
): Tag =>
  Tag.parse({
    name: name.replace(/^#+/, ''),
    url: getTagUrl(name.replace(/^#+/, ''), scope),
    history,
    following,
    ...(featuring !== undefined ? { featuring } : null)
  })
