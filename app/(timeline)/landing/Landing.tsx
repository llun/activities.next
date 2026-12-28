import { FC } from 'react'

import { MAIN_CONTENT_ID } from '@/lib/components/layout/mainContent'
import type { PlanPrices } from '@/lib/services/billing/plans'
import type { Status } from '@/lib/types/domain/status'

import { LandingAuthPanel } from './LandingAuthPanel'
import { LandingHero } from './LandingHero'
import { LandingPublicFeed } from './LandingPublicFeed'

interface LandingProps {
  host: string
  /** The brand hero's logo and the feed bar's, from `getVisitedBrandAssetSrc`. */
  heroLogoSrc: string
  feedLogoSrc: string
  currentTime: number
  /** Recent public statuses to preview. Empty → the brand hero is shown. */
  statuses: Status[]
  serviceName: string
  /**
   * Whether the server is accepting new account sign-ups. When `false`, the
   * auth card drops the "Create account" path for a sign-in-only "registration
   * closed" notice. Defaults to open.
   */
  signupOpen?: boolean
  /** Closed only because the domain took as many sign-ups today as it may. */
  signupFull?: boolean
  /** What an account costs where sign-ups have to be paid for. */
  prices?: PlanPrices | null
  /** What it gives, one line each (`getPlanIncluded`). */
  included?: string[]
  /** Which of the two documents the domain has, for the agreement line. */
  agreement?: { terms: boolean; privacy: boolean }
  /** Whether Fitness is on for this server and domain. */
  hasFitness: boolean
  /** A domain that sells a plan, which is nobody's own server. */
  paidDomain?: { description: string } | null
  /** The visited domain, named in the "sign-ups are closed" notice. */
  domain?: string
}

/**
 * Logged-out landing: a full-bleed split with the auth card on the right and,
 * on the left, either a preview of the server's public timeline (when there are
 * public posts) or a brand hero. Mirrors the design system's web-landing kit
 * (`feed.html` / `index.html`, plus the `*-registration-closed.html` variants).
 * Sits on the body's signature dual-tint gradient; the auth column is
 * translucent so the backdrop reads through.
 */
export const Landing: FC<LandingProps> = ({
  host,
  heroLogoSrc,
  feedLogoSrc,
  currentTime,
  statuses,
  serviceName,
  signupOpen = true,
  signupFull = false,
  prices = null,
  included,
  agreement,
  hasFitness,
  paidDomain = null,
  domain
}) => {
  const hasPublicPosts = statuses.length > 0
  return (
    <main
      id={MAIN_CONTENT_ID}
      className="grid min-h-dvh grid-cols-1 outline-none md:h-dvh md:grid-cols-[1.1fr_1fr]"
    >
      <div className="flex min-h-0 flex-col md:overflow-y-auto">
        {hasPublicPosts ? (
          <LandingPublicFeed
            host={host}
            logoSrc={feedLogoSrc}
            currentTime={currentTime}
            statuses={statuses}
            signupOpen={signupOpen}
          />
        ) : (
          <LandingHero
            logoSrc={heroLogoSrc}
            serviceName={serviceName}
            paidDomain={paidDomain}
            hasFitness={hasFitness}
          />
        )}
      </div>
      <div className="flex min-h-0 flex-col bg-background/80 md:overflow-y-auto">
        <LandingAuthPanel
          serviceName={serviceName}
          signupOpen={signupOpen}
          signupFull={signupFull}
          prices={prices}
          included={included}
          agreement={agreement}
          domain={domain}
        />
      </div>
    </main>
  )
}
