'use client'

import { Cloud, Globe, Layers, ListFilter } from 'lucide-react'
import { FC } from 'react'

import { SectionNavSelect } from '@/lib/components/section-nav-select'
import type { ProfileNetwork } from '@/lib/services/profiles/profileNetwork'
import type { ProfileTab } from '@/lib/types/domain/profileTabs'

interface Props {
  /** `/@user@domain`. */
  path: string
  active: ProfileNetwork
  /** The open tab, which the other networks' links keep. */
  tab: ProfileTab
}

const NETWORKS = [
  { id: 'all', label: 'All networks', icon: Layers },
  { id: 'activitypub', label: 'Fediverse', icon: Globe },
  { id: 'bluesky', label: 'Bluesky', icon: Cloud }
] as const

// All networks and Posts are the defaults, so neither is in the address.
const viewHref = (path: string, network: ProfileNetwork, tab: ProfileTab) => {
  const query = new URLSearchParams()
  if (network !== 'all') query.set('network', network)
  if (tab !== 'posts') query.set('tab', tab)
  return query.size > 0 ? `${path}?${query}` : path
}

/**
 * A merged profile's network choice, at the end of the tab row. Real links
 * (`?network=`), so the server renders each view, on the tab that is open.
 */
export const ProfileNetworkMenu: FC<Props> = ({ path, active, tab }) => (
  <SectionNavSelect
    label="Show this profile on"
    triggerIcon={ListFilter}
    compact
    align="end"
    className="ml-auto w-auto shrink-0 sm:w-44"
    active={active}
    tabs={NETWORKS.map((network) => ({
      ...network,
      href: viewHref(path, network.id, tab)
    }))}
  />
)
