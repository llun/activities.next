import { FC } from 'react'

import { SegmentedControl } from '@/lib/components/surface/SegmentedControl'
import {
  type ProfileNetwork,
  profileNetworkQuery
} from '@/lib/services/profiles/profileNetwork'

interface Props {
  // `/@user@domain`, or a list under it (`/@user@domain/followers`).
  path: string
  active: ProfileNetwork
  // The Followers and Following pages have no All.
  withAll?: boolean
}

// A merged profile's network switch, in Home's order and labels. Real links
// (`?network=`), so the server renders each view; not prefetched, since each
// is a per-user dynamic route.
export const ProfileNetworkSwitch: FC<Props> = ({
  path,
  active,
  withAll = true
}) => {
  const defaultNetwork: ProfileNetwork = withAll ? 'all' : 'activitypub'
  const networks: { value: ProfileNetwork; label: string }[] = [
    ...(withAll ? [{ value: 'all' as const, label: 'All' }] : []),
    { value: 'activitypub', label: 'Fediverse' },
    { value: 'bluesky', label: 'Bluesky' }
  ]
  return (
    <SegmentedControl
      asLinks
      prefetch={false}
      size="sm"
      aria-label="Show this profile on"
      value={active}
      items={networks.map(({ value, label }) => ({
        value,
        label,
        href: `${path}${profileNetworkQuery(value, defaultNetwork)}`
      }))}
    />
  )
}
