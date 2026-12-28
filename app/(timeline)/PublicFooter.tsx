import Image from 'next/image'
import Link from 'next/link'

import { RunsOnLine } from '@/lib/components/layout/RunsOnLine'
import { getDomainOwnName } from '@/lib/services/domains/domainDisplayName'
import { getVisitedDomainIdentity } from '@/lib/services/domains/domainIdentity'
import { getVisitedBrandAssetSrc } from '@/lib/services/domains/visitedHost'
import { cn } from '@/lib/utils'

import { PUBLIC_COLUMN_WIDTH_CLASS } from './publicColumn'

// Public footer shown to logged-out visitors, matching the web-public design:
// a single bordered card with the brand line, the visited domain's terms of
// service and privacy policy (each only when it has one) and a link to the
// project source. There is no About page.
export const PublicFooter = async () => {
  const identity = await getVisitedDomainIdentity()
  // Absolute URL on the configured host (ACTIVITIES_HOST) so the logo resolves
  // against the canonical origin even when served behind a CDN on an alias
  // domain, where a root-relative `/logo-nav.png` may be redirected away. In
  // `next dev` it stays root-relative so it loads from the browser's origin, and
  // on a paid domain, which never names the configured host.
  const logoSrc = await getVisitedBrandAssetSrc('/logo-nav.png')
  return (
    // Matches PublicShell/PublicTopBar's column width.
    <footer
      className={cn('mx-auto w-full px-4 py-8', PUBLIC_COLUMN_WIDTH_CLASS)}
    >
      <div className="rounded-xl border bg-background/70 px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
          <div className="flex items-center gap-2 text-muted-foreground">
            <Image
              src={logoSrc}
              alt=""
              aria-hidden="true"
              width={20}
              height={20}
              className="h-5 w-5 shrink-0 object-contain"
            />
            <span>
              <RunsOnLine domainName={getDomainOwnName(identity)} />
            </span>
          </div>
          <nav
            aria-label="Footer"
            className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1"
          >
            {identity.termsOfService ? (
              <Link href="/terms-of-service" className="hover:text-foreground">
                Terms
              </Link>
            ) : null}
            {identity.privacyPolicy ? (
              <Link href="/privacy-policy" className="hover:text-foreground">
                Privacy
              </Link>
            ) : null}
            <a
              href="https://github.com/llun/activities.next"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-foreground"
            >
              Source
            </a>
          </nav>
        </div>
      </div>
    </footer>
  )
}
