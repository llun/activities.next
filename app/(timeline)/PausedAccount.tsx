'use client'

import dynamic from 'next/dynamic'
import { usePathname } from 'next/navigation'
import { FC, ReactNode } from 'react'

import { BackLink } from '@/lib/components/back-link'
import { MAIN_CONTENT_ID } from '@/lib/components/layout/mainContent'
import { LazyChunkBoundary } from '@/lib/components/posts/lazy-chunk-boundary'
import { BILLING_PATH } from '@/lib/services/billing/plans'

import {
  EXPORT_PATH,
  MOVING_PATH,
  type PausedCardProps
} from './pausedCardProps'

// Split out: signing out pulls in the auth client and the drafts code, which
// every page would otherwise carry (see the route JS budgets).
const PausedCard = dynamic<PausedCardProps>(() =>
  import('./PausedCard').then((mod) => mod.PausedCard)
)

// The pages that keep working, and the papers the member agreed to.
const OPEN_PATHS = [
  BILLING_PATH,
  EXPORT_PATH,
  MOVING_PATH,
  '/terms-of-service',
  '/privacy-policy'
]

/**
 * The web app of an account whose plan has not been paid for so long that only
 * paying, exporting, moving away and signing out are left. Chosen here by the
 * address, because a layout stays as it is while its reader moves between
 * pages. It hides pages and guards nothing: what such an account may do is
 * decided where it is done (`lib/services/billing/access.ts`).
 */
export const PausedAccount: FC<PausedCardProps & { children: ReactNode }> = ({
  children,
  ...card
}) => {
  const pathname = usePathname()
  if (!OPEN_PATHS.includes(pathname)) {
    return (
      <LazyChunkBoundary>
        <PausedCard {...card} />
      </LazyChunkBoundary>
    )
  }
  return (
    <main
      data-page-slot=""
      id={MAIN_CONTENT_ID}
      className="mx-auto min-h-dvh w-full max-w-content px-4 pb-6 outline-none"
    >
      <BackLink href="/" className="py-3" accessibleName="Back to start" />
      {children}
    </main>
  )
}
