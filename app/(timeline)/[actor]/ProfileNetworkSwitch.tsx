import { FC } from 'react'

import { SegmentedLinks } from '@/lib/components/surface/SegmentedLinks'
import {
  type FollowListNetwork,
  profileNetworkQuery
} from '@/lib/services/profiles/profileNetwork'

interface Props {
  // A list under the profile (`/@user@domain/followers`).
  path: string
  active: FollowListNetwork
}

const NETWORKS: { value: FollowListNetwork; label: string }[] = [
  { value: 'activitypub', label: 'Fediverse' },
  { value: 'bluesky', label: 'Bluesky' }
]

// The network switch of a merged profile's Followers and Following pages, in
// Home's order and labels (the profile itself has ProfileNetworkMenu). Real
// links (`?network=`), so the server renders each view; not prefetched, since
// each is a per-user dynamic route. SegmentedLinks, not the client
// SegmentedControl, so the switch adds no client JavaScript to the list pages.
export const ProfileNetworkSwitch: FC<Props> = ({ path, active }) => (
  <SegmentedLinks
    prefetch={false}
    size="sm"
    aria-label="Show this profile on"
    value={active}
    items={NETWORKS.map(({ value, label }) => ({
      value,
      label,
      href: `${path}${profileNetworkQuery(value, 'activitypub')}`
    }))}
  />
)
