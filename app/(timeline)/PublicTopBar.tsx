import { SignInLink } from '@/lib/components/auth/SignInLink'
import { SignUpLink } from '@/lib/components/auth/SignUpLink'
import { Logo } from '@/lib/components/layout/logo'
import { Button } from '@/lib/components/ui/button'
import { getDatabase } from '@/lib/database'
import { getDomainOwnName } from '@/lib/services/domains/domainDisplayName'
import { getVisitedDomainIdentity } from '@/lib/services/domains/domainIdentity'
import { getVisitedBrandAssetSrc } from '@/lib/services/domains/visitedHost'
import { getVisitedSignUpDomain } from '@/lib/services/domains/visitedSignUpDomain'
import { getResolvedServerSettings } from '@/lib/services/serverSettings'
import { cn } from '@/lib/utils'

import { PUBLIC_COLUMN_WIDTH_CLASS } from './publicColumn'

// Public top bar shown to logged-out visitors in place of the app nav sidebar:
// a slim sticky bar with the brand logo and Sign in / Create account links to
// the real auth routes, matching the web-public design. The "Create account"
// CTA is hidden when sign-ups on the visited domain are closed.
export const PublicTopBar = async () => {
  // Sign-ups of the domain this page is visited on: a domain whose sign-ups
  // are closed hides the link even when the primary's are open. Without a
  // database there are no domain rows, so the primary's settings answer.
  const database = getDatabase()
  const registrationOpen = database
    ? (await getVisitedSignUpDomain(database)).open
    : (await getResolvedServerSettings()).registrations.open
  // Absolute logo URL on the canonical origin (ACTIVITIES_HOST) so it resolves
  // even when this page is served on a CDN alias domain, matching PublicFooter.
  // In `next dev` it stays root-relative so it loads from the browser's origin,
  // and on a paid domain, which never names the configured host.
  const logoSrc = await getVisitedBrandAssetSrc('/logo-nav.png')
  const domainName = getDomainOwnName(await getVisitedDomainIdentity())
  return (
    <header
      data-public-top-bar=""
      className="sticky top-0 z-30 border-b bg-surface-chrome backdrop-blur"
    >
      {/* The same width as PublicShell's content column (full width below
          `md`, then the reading width), so the logo and the CTAs line up with
          the page under them. */}
      <div
        className={cn(
          'mx-auto flex h-16 w-full items-center gap-3 px-4',
          PUBLIC_COLUMN_WIDTH_CLASS
        )}
      >
        <Logo size="md" src={logoSrc} name={domainName} />
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Button asChild variant="outline" size="sm">
            <SignInLink>Sign in</SignInLink>
          </Button>
          {registrationOpen && (
            <Button asChild size="sm">
              <SignUpLink>Create account</SignUpLink>
            </Button>
          )}
        </div>
      </div>
    </header>
  )
}
