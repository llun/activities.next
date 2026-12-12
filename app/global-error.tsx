'use client'

import { useEffect } from 'react'

import { handleBoundaryError } from '@/lib/client/chunkLoadRecovery'
import {
  BackToHomeButton,
  ErrorPage,
  errorBoundaryMeta
} from '@/lib/components/error-page'
import { Button } from '@/lib/components/ui/button'

import './globals.css'

// Top-level error boundary. Unlike `error.tsx` it replaces the root layout, so
// it has to render its own `<html>`/`<head>`/`<body>` — including the charset,
// viewport, and document title, since `app/layout.tsx`'s metadata no longer
// applies here (without the viewport tag the page renders zoomed-out on mobile).
// Importing `globals.css` keeps the design-system tokens, fonts, and backdrop.
// `retry` fetches and re-renders the root, so Try again recovers from a passing failure;
// Back to home is the way out when it keeps failing.
export default function GlobalError({
  error,
  retry
}: {
  error: Error & { digest?: string }
  retry: () => void
}) {
  useEffect(() => {
    handleBoundaryError(error, 'global-error')
  }, [error])

  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        {/* No maximum-scale: do not restrict zoom (WCAG 1.4.4 Resize Text). */}
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>Something isn&apos;t working · Activities.next</title>
      </head>
      <body>
        {/* global-error replaces the root layout entirely, so it owns the only
            <main> landmark on the page. */}
        <main>
          <ErrorPage
            code="generic"
            meta={errorBoundaryMeta('unexpected error', error)}
            actions={
              <>
                <Button type="button" onClick={() => retry()}>
                  Try again
                </Button>
                <BackToHomeButton variant="outline" />
              </>
            }
          />
        </main>
      </body>
    </html>
  )
}
