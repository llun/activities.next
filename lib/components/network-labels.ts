import type { ProfileNetwork } from '@/lib/services/profiles/profileNetwork'

// The network menu's labels, apart from the menu: `HeaderNetworkMenu` loads
// the menu as its own chunk, and the offline shell names a network without it.
export const NETWORK_LABELS: Record<ProfileNetwork, string> = {
  all: 'All networks',
  activitypub: 'Fediverse',
  bluesky: 'Bluesky'
}
