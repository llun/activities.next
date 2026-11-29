// The network a merged profile (a fediverse profile and the Bluesky account it
// hosts, joined by a `bluesky_profile_merges` row) is viewed on. Dependency
// free, so the server page, the statuses route and client components share it.

/** The profile's switch: both networks, or one of them. */
export type ProfileNetwork = 'all' | 'activitypub' | 'bluesky'

/** The Followers and Following pages have no merged list: one network each. */
export type FollowListNetwork = Exclude<ProfileNetwork, 'all'>

export const parseProfileNetwork = (value: unknown): ProfileNetwork =>
  value === 'activitypub' || value === 'bluesky' ? value : 'all'

export const parseFollowListNetwork = (value: unknown): FollowListNetwork =>
  value === 'bluesky' ? 'bluesky' : 'activitypub'

/** `?network=` for a profile or list link; the default network has none. */
export const profileNetworkQuery = (
  network: ProfileNetwork,
  defaultNetwork: ProfileNetwork = 'all'
) => (network === defaultNetwork ? '' : `?network=${network}`)
