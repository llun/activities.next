'use client'

import { Globe, Layers, ListFilter } from 'lucide-react'

import { BlueskyIcon } from '@/lib/components/bluesky-mark'
import { NETWORK_LABELS } from '@/lib/components/network-labels'
import { SectionNavSelect } from '@/lib/components/section-nav-select'
import type { ProfileNetwork } from '@/lib/services/profiles/profileNetwork'
import { cn } from '@/lib/utils'

const NETWORKS = {
  all: { label: NETWORK_LABELS.all, icon: Layers },
  activitypub: { label: NETWORK_LABELS.activitypub, icon: Globe },
  bluesky: { label: NETWORK_LABELS.bluesky, icon: BlueskyIcon }
} as const

export interface NetworkMenuProps {
  /** Accessible name of the menu's landmark ("Show posts from"). */
  label: string
  active: ProfileNetwork
  /**
   * The networks offered, in order, each with the address of its view. The
   * first is the default view: the compact trigger is tinted on any other.
   */
  links: readonly { id: ProfileNetwork; href: string }[]
  /** In a page header's action row, beside Refresh (see `SectionNavSelect`). */
  inActionRow?: boolean
  className?: string
}

/**
 * The one network choice (All networks · Fediverse · Bluesky) of a view that
 * can show either network: Home, a merged profile and its Followers and
 * Following. Real links (`?network=`), so the server renders each view. Below
 * `sm` it is an icon button, tinted while one network is chosen.
 */
export const NetworkMenu = ({
  label,
  active,
  links,
  inActionRow,
  className
}: NetworkMenuProps) => (
  <SectionNavSelect
    label={label}
    triggerIcon={ListFilter}
    compact
    inActionRow={inActionRow}
    align="end"
    className={cn('w-auto shrink-0 sm:w-44', className)}
    active={active}
    tabs={links.map(({ id, href }) => ({ id, href, ...NETWORKS[id] }))}
  />
)
