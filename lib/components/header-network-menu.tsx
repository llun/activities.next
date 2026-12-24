'use client'

import dynamic from 'next/dynamic'
import { FC } from 'react'

import type { NetworkMenuProps } from '@/lib/components/network-menu'
import { LazyChunkBoundary } from '@/lib/components/posts/lazy-chunk-boundary'

// Only an actor with a linked Bluesky account (Home) or a merged profile (its
// lists) has a network menu, so its dropdown stays out of every other first
// load. SSR stays on, so the server's header is complete; after a client
// navigation the placeholder holds the trigger's box until the chunk arrives.
const NetworkMenu = dynamic(
  () =>
    import('@/lib/components/network-menu').then(
      (module) => module.NetworkMenu
    ),
  {
    loading: () => (
      <span
        aria-hidden="true"
        className="skeleton block h-(--control-h) w-44 shrink-0 rounded-md max-sm:w-14"
      />
    )
  }
)

/**
 * `NetworkMenu` in a page header's action row. A chunk that cannot load says
 * so in a bubble under the header instead of stretching the row or the bar.
 */
export const HeaderNetworkMenu: FC<Omit<NetworkMenuProps, 'inActionRow'>> = (
  props
) => (
  // `self-center`: a title row that aligns to its top (the signed-out lists)
  // still centres the menu on the title block, as a `PageHeader` row does.
  <span className="relative block shrink-0 self-center">
    <LazyChunkBoundary className="absolute right-0 top-full z-50 mt-2 w-64 max-w-[calc(100vw-2rem)] bg-background">
      <NetworkMenu {...props} inActionRow />
    </LazyChunkBoundary>
  </span>
)
