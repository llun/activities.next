import Image from 'next/image'
import Link from 'next/link'
import { FC } from 'react'

import { SignInLink } from '@/lib/components/auth/SignInLink'
import { Posts } from '@/lib/components/posts/posts'
import { Button } from '@/lib/components/ui/button'
import type { Status } from '@/lib/types/domain/status'

interface LandingPublicFeedProps {
  /** The host the feed is named after. */
  host: string
  /** From `getVisitedBrandAssetSrc('/logo-nav.png')`. */
  logoSrc: string
  currentTime: number
  statuses: Status[]
  /** Whether the bar's phone buttons offer "Create account" beside "Sign in". */
  signupOpen: boolean
}

/**
 * Left column of the logged-out landing when the server has public posts: a
 * read-only preview of the server's recent public timeline. It reuses the same
 * `Posts` component the signed-in timeline uses, with `showActions={false}` and
 * no `currentActor`, so logged-out visitors see real posts without interactive
 * controls. Real interactions live behind sign-in (the right column).
 *
 * Below `md` that column is under the whole feed, so the sticky bar carries the
 * sign-in and sign-up links too, as `PublicTopBar` does on the other
 * logged-out pages.
 */
export const LandingPublicFeed: FC<LandingPublicFeedProps> = ({
  host,
  logoSrc,
  currentTime,
  statuses,
  signupOpen
}) => {
  return (
    // No `h-full` / `min-h-full`: the wrapper must grow to the whole feed so the
    // sticky bar below can stick for the full scroll of the (md+) scrolling
    // column. A viewport-tall wrapper confines the bar to the first screen.
    <div className="flex flex-col">
      <div className="sticky top-0 z-20 flex items-center gap-2.5 border-b bg-surface-chrome px-5 py-3.5 backdrop-blur">
        <Image
          src={logoSrc}
          alt=""
          aria-hidden="true"
          width={28}
          height={28}
          className="h-7 w-7 shrink-0 object-contain"
        />
        <div className="min-w-0">
          <h1 className="truncate text-sm font-semibold leading-tight">
            {host}
          </h1>
          <div className="truncate text-xs text-muted-foreground">
            Recent posts<span className="max-md:hidden"> on this server</span>
          </div>
        </div>
        <div className="ml-auto flex shrink-0 gap-1.5 md:hidden">
          <Button asChild variant="outline" size="sm" className="px-2.5">
            <SignInLink>Sign in</SignInLink>
          </Button>
          {signupOpen ? (
            <Button asChild size="sm" className="px-2.5">
              <Link href="/auth/signup">Create account</Link>
            </Button>
          ) : null}
        </div>
      </div>

      {/* The posts are the post list frame like every other list of posts: a
          flat `rounded-lg border` card in the column's gutter from `md` up,
          full-bleed below `md` as everywhere. The column itself has no padding
          on a phone (the frame's mobile margin resolves to nothing there), so
          the gutter is `md:p-5` only. */}
      <div className="md:p-5">
        <Posts
          host={host}
          currentTime={currentTime}
          statuses={statuses}
          prioritizeFirstMedia
          showActions={false}
          showReadOnlyStats
        />
      </div>

      <div className="px-5 py-4 text-center text-xs text-muted-foreground">
        Sign in to see the full timeline, reply, and follow across the
        Fediverse.
      </div>
    </div>
  )
}
