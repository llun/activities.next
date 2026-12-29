import { SpanStatusCode, trace } from '@opentelemetry/api'
import type { Metadata, Viewport } from 'next'
import { headers } from 'next/headers'
import { Suspense } from 'react'

import { SkipLink } from '@/lib/components/layout/skip-link'
import { InAppHistoryTracker } from '@/lib/components/navigation-history/InAppHistoryTracker'
import { ChunkLoadErrorListener } from '@/lib/components/offline/ChunkLoadErrorListener'
import { ServiceWorkerRegistration } from '@/lib/components/offline/ServiceWorkerRegistration'
import { ThemeProvider } from '@/lib/components/theme'
import {
  THEME_COLOR_DARK,
  THEME_COLOR_DARK_MEDIA,
  THEME_COLOR_LIGHT,
  THEME_COLOR_LIGHT_MEDIA,
  THEME_INIT_SCRIPT
} from '@/lib/components/theme/theme-core'
import { WebVitals } from '@/lib/components/web-vitals/WebVitals'
import {
  getDomainDisplayName,
  getDomainShortName
} from '@/lib/services/domains/domainDisplayName'
import { getVisitedDomainIdentity } from '@/lib/services/domains/domainIdentity'
import { withVersion } from '@/lib/utils/version'

import './globals.css'

// `viewportFit: 'cover'` lets the page run edge to edge. Without it iOS
// Safari stops the layout viewport at the safe area, so from iOS 26 its
// floating address bar sits on a solid band below the page, and every
// `env(safe-area-inset-*)` in the app reads 0. With it the insets are real,
// so whatever must stay clear of the notch, the home indicator or the bar
// pads by them (see `.safe-area-*` in globals.css).
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 2,
  viewportFit: 'cover',
  // The browser chrome and an installed PWA's title bar follow the colour
  // scheme. The manifest keeps a static `#ffffff` (it has no media queries);
  // these metas override it live, and ThemeProvider rewrites them when the
  // reader picks light or dark explicitly.
  themeColor: [
    { media: THEME_COLOR_LIGHT_MEDIA, color: THEME_COLOR_LIGHT },
    { media: THEME_COLOR_DARK_MEDIA, color: THEME_COLOR_DARK }
  ]
}

const icons: Metadata['icons'] = {
  icon: [
    { url: withVersion('/favicon.ico'), sizes: 'any' },
    { url: withVersion('/icon-192.png'), sizes: '192x192', type: 'image/png' }
  ],
  shortcut: [withVersion('/favicon.ico')],
  apple: [
    {
      url: withVersion('/apple-touch-icon.png'),
      sizes: '180x180',
      type: 'image/png'
    }
  ]
}

// Pages set only their own name ("Notifications", "Settings") and the
// template appends the name of the domain the page is visited on (Admin ›
// Served domains, else Admin › Server settings), so a narrow tab leads with the page. Safari
// trims a leading site name from tab titles, so the old "Activities.next: App"
// on the home shell showed as a bare "App". Reading the visited host makes
// every page request-time, which they already were (see `yarn build`'s route
// table); the server settings and domain identity caches keep most of them
// off the database. The member's home page and `/app` opt out: their title is
// the short name alone, which a browser suggests for a bookmark.
// Next fills the template with `template.replace(/%s/g, pageTitle)` and has no
// escape for a literal `%s`, so a name such as "100%s Club" would swallow the
// page title. A zero-width space between the two characters keeps it visibly
// the same and stops it matching.
const escapeTitleTemplate = (name: string) => name.replace(/%s/g, '%\u200Bs')

export const generateMetadata = async (): Promise<Metadata> => {
  const identity = await getVisitedDomainIdentity()
  const name = getDomainDisplayName(identity)
  return {
    title: {
      default: name,
      template: `%s · ${escapeTitleTemplate(name)}`
    },
    manifest: '/manifest.webmanifest',
    icons,
    // iOS labels a home screen icon with this, else with the page title. Not
    // `appleWebApp`, which also emits a status bar tag.
    other: { 'apple-mobile-web-app-title': getDomainShortName(identity) }
  }
}

export default async function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode
}>) {
  const span = trace.getActiveSpan()
  if (span) {
    span.setStatus({ code: SpanStatusCode.OK })
  }

  // The per-request nonce proxy.ts puts on the request. Next tags its own
  // scripts with it; the theme bootstrap below needs it explicitly.
  const nonce = (await headers()).get('x-nonce') ?? undefined

  return (
    // suppressHydrationWarning: the anti-FOUC script below sets the `.dark` class
    // and `color-scheme` on <html> before hydration, so the server markup (no
    // class) legitimately differs from the client's first paint.
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Apply the persisted theme in <head> so it runs before the body is
            parsed — eliminating any flash of light mode for dark-mode users.
            Runs synchronously ahead of the bundle. */}
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }}
        />
      </head>
      <body>
        <SkipLink />
        <ThemeProvider>
          {/* Lets a history-based Back tell an in-app return from a direct
              entry; spans every route group, renders nothing. */}
          <InAppHistoryTracker />
          <ServiceWorkerRegistration />
          <ChunkLoadErrorListener />
          {/* Mounts the sampled Web Vitals reporter, and only while
              ACTIVITIES_WEB_VITALS_SAMPLE_RATE is above zero; renders nothing
              otherwise. Its own boundary keeps it off the page's critical
              path. */}
          <Suspense fallback={null}>
            <WebVitals />
          </Suspense>
          {children}
        </ThemeProvider>
      </body>
    </html>
  )
}
