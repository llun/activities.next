'use client'

import { FC } from 'react'

import { NetworkMenu } from '@/lib/components/network-menu'
import type { ProfileNetwork } from '@/lib/services/profiles/profileNetwork'
import type { ProfileTab } from '@/lib/types/domain/profileTabs'

interface Props {
  /** `/@user@domain`. */
  path: string
  active: ProfileNetwork
  /** The open tab, which the other networks' links keep. */
  tab: ProfileTab
}

const NETWORKS = ['all', 'activitypub', 'bluesky'] as const

// All networks and Posts are the defaults, so neither is in the address.
const viewHref = (path: string, network: ProfileNetwork, tab: ProfileTab) => {
  const query = new URLSearchParams()
  if (network !== 'all') query.set('network', network)
  if (tab !== 'posts') query.set('tab', tab)
  return query.size > 0 ? `${path}?${query}` : path
}

/**
 * A merged profile's network choice, at the end of the tab row, on the tab
 * that is open.
 */
export const ProfileNetworkMenu: FC<Props> = ({ path, active, tab }) => (
  <NetworkMenu
    label="Show this profile on"
    className="ml-auto"
    active={active}
    links={NETWORKS.map((id) => ({ id, href: viewHref(path, id, tab) }))}
  />
)
