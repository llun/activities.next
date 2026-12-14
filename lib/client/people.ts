import type { Account } from '@/lib/types/mastodon/account'

// People to follow, for the Explore page's People view. Both helpers throw on
// a non-OK response so the page can tell a failure apart from "nobody to
// suggest" and offer Retry.
const getAccounts = async (path: string): Promise<Account[]> => {
  const response = await fetch(path, {
    method: 'GET',
    headers: { Accept: 'application/json' }
  })
  if (!response.ok) {
    throw new Error(`Failed to load people: ${response.status}`)
  }
  const data = await response.json()
  return Array.isArray(data) ? (data as Account[]) : []
}

// Friends of the people the viewer follows, most shared first
// (https://docs.joinmastodon.org/methods/suggestions/#v1).
export const getFollowSuggestions = (limit: number): Promise<Account[]> =>
  getAccounts(`/api/v1/suggestions?limit=${limit}`)

// This server's own accounts, most recently active first
// (https://docs.joinmastodon.org/methods/directory/).
export const getLocalDirectory = (limit: number): Promise<Account[]> =>
  getAccounts(`/api/v1/directory?local=true&order=active&limit=${limit}`)

/**
 * Suggestions first, then this server's recently active accounts to fill the
 * list: an account that follows nobody yet (the one an empty Home sends here)
 * has no suggestions at all. Each account is listed once; `excludeIds` (the
 * viewer's own actors, by actor id) and an account that opted out of discovery
 * (`discoverable: false`, as Mastodon's directory leaves out) never are.
 */
export const getPeopleToFollow = async (
  limit: number,
  excludeIds: readonly string[] = []
): Promise<Account[]> => {
  // One source failing still lists the other; only both failing is an error.
  const [suggestedResult, localResult] = await Promise.allSettled([
    getFollowSuggestions(limit),
    getLocalDirectory(limit)
  ])
  if (
    suggestedResult.status === 'rejected' &&
    localResult.status === 'rejected'
  ) {
    throw suggestedResult.reason
  }
  const suggested =
    suggestedResult.status === 'fulfilled' ? suggestedResult.value : []
  const local = localResult.status === 'fulfilled' ? localResult.value : []
  const seen = new Set<string>()
  const people: Account[] = []
  for (const account of [...suggested, ...local]) {
    if (seen.has(account.id)) continue
    if (account.discoverable === false) continue
    if (excludeIds.includes(account.id) || excludeIds.includes(account.url)) {
      continue
    }
    seen.add(account.id)
    people.push(account)
  }
  return people.slice(0, limit)
}
