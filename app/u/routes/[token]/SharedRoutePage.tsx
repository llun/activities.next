import { ChevronRight, Eye, Route } from 'lucide-react'
import Link from 'next/link'
import { FC } from 'react'

import { CopyLinkButton } from '@/app/u/heatmaps/[token]/CopyLinkButton'
import { DownloadRouteGpxButton } from '@/lib/components/fitness/DownloadRouteGpxButton'
import { PlannedRouteOverview } from '@/lib/components/fitness/PlannedRouteOverview'
import { Logo } from '@/lib/components/layout/logo'
import { MAIN_CONTENT_ID } from '@/lib/components/layout/mainContent'
import { Frame } from '@/lib/components/surface/Frame'
import { Button } from '@/lib/components/ui/button'
import { getSportLabel } from '@/lib/services/fitness-files/sportTypes'
import type { PublicMapProvider } from '@/lib/utils/mapProvider'

import { SharedRouteView } from './sharedRouteView'

export interface SharedRoutePageProps {
  view: SharedRouteView
  mapProvider: PublicMapProvider
  /** Whether the instance accepts new sign-ups (gates the Create-account CTAs). */
  signupOpen: boolean
  signinUrl: string
  signupUrl: string
  /** Logo URL from `getBrandAssetSrc` (see SharedHeatmapPage). */
  logoSrc: string
}

/**
 * The public, read-only destination for a shared planned route (at
 * `/u/routes/<token>`), in the shared heatmap page's frame: logged-out chrome,
 * the route's whole line, its totals at default speeds, its elevation and
 * description, the owner's handle, and a join CTA.
 */
export const SharedRoutePage: FC<SharedRoutePageProps> = ({
  view,
  mapProvider,
  signupOpen,
  signinUrl,
  signupUrl,
  logoSrc
}) => {
  const { name, description, sport, owner, publicUrl } = view

  return (
    <div className="relative min-h-dvh">
      {/* Branded backdrop, as on the shared heatmap page. */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 -z-10 bg-no-repeat dark:opacity-25"
        style={{
          backgroundImage:
            'radial-gradient(1400px 800px at 10% var(--backdrop-top), hsl(24 95% 95% / 0.9), transparent 60%),' +
            'radial-gradient(1100px 800px at 90% var(--backdrop-top), hsl(200 80% 94% / 0.8), transparent 55%)'
        }}
      />

      <header className="sticky top-0 z-30 border-b bg-surface-chrome backdrop-blur">
        <div className="mx-auto flex h-14 max-w-[840px] items-center gap-3 px-4 sm:px-6">
          <Logo size="md" src={logoSrc} />
          <div className="ml-auto flex items-center gap-2">
            <Button asChild variant="outline" size="sm">
              <Link href={signinUrl}>Sign in</Link>
            </Button>
            {signupOpen && (
              <Button asChild size="sm">
                <Link href={signupUrl}>Create account</Link>
              </Button>
            )}
          </div>
        </div>
      </header>

      <main
        id={MAIN_CONTENT_ID}
        className="mx-auto max-w-[840px] px-4 py-6 outline-none sm:px-6 sm:py-8"
      >
        <div className="mb-4 inline-flex items-center gap-1.5 rounded-sm border bg-background/70 px-2.5 py-1 text-xs font-medium text-muted-foreground">
          <Eye className="size-3" /> Public route · anyone with the link can
          view
        </div>

        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <span className="flex size-12 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
              <Route className="size-6" />
            </span>
            <div className="min-w-0">
              <h1 className="text-xl font-semibold tracking-tight break-words">
                {name}
              </h1>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="flex size-5 items-center justify-center rounded-full bg-muted-foreground text-[10px] font-semibold text-background"
                  >
                    {owner.initials}
                  </span>
                  <span className="font-medium text-foreground">
                    {owner.handle}
                  </span>
                </span>
                <span className="text-muted-foreground/60">·</span>
                <span>{getSportLabel(sport)}</span>
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <CopyLinkButton url={publicUrl} />
            <DownloadRouteGpxButton
              name={name}
              description={description}
              sport={sport}
              doc={view.doc}
            />
          </div>
        </div>

        <div className="mt-5 space-y-6">
          <PlannedRouteOverview
            name={name}
            doc={view.doc}
            mapProvider={mapProvider}
            distanceMeters={view.distanceMeters}
            elevationGainMeters={view.elevationGainMeters}
            elevationLossMeters={view.elevationLossMeters}
            movingSeconds={view.movingSeconds}
          />

          {description && (
            <p className="whitespace-pre-line break-words text-sm leading-relaxed">
              {description}
            </p>
          )}

          <Frame className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-4 bg-primary/5 p-5">
              <div className="flex items-start gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <Route className="size-5" />
                </span>
                <div>
                  <h2 className="text-sm font-semibold">
                    Plan your own routes
                  </h2>
                  <p className="mt-0.5 max-w-md text-sm leading-relaxed text-muted-foreground">
                    Draw a ride, run or walk on the map with Activities, see its
                    distance and climb, and take it with you as a GPX file.
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {signupOpen && (
                  <Button asChild size="sm">
                    <Link href={signupUrl}>Create account</Link>
                  </Button>
                )}
                <Button asChild variant="outline" size="sm">
                  <Link href={signinUrl}>
                    Sign in <ChevronRight className="size-4" />
                  </Link>
                </Button>
              </div>
            </div>
          </Frame>
        </div>
      </main>

      <footer className="mx-auto max-w-[840px] px-4 pb-10 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-6 text-sm text-muted-foreground">
          <span>
            <strong className="font-semibold text-foreground">
              Activities
            </strong>{' '}
            — a self-hosted social + fitness server on the Fediverse.
          </span>
        </div>
      </footer>
    </div>
  )
}
