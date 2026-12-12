'use client'

import { useEffect } from 'react'

import { handleBoundaryError } from '@/lib/client/chunkLoadRecovery'
import {
  BackToHomeButton,
  ErrorPage,
  errorBoundaryMeta
} from '@/lib/components/error-page'
import { MAIN_CONTENT_ID } from '@/lib/components/layout/mainContent'
import { Button } from '@/lib/components/ui/button'

// Route-segment error boundary. Renders the design-system 500 page; when Next
// attaches a `digest` to the error we surface it on the technical-detail line so
// it can be matched against server logs (and the raw message in development).
//
// `retry` fetches and re-renders the segment, so Try again recovers from a passing failure
// without a reload; Back to home is the way out when it keeps failing.
export default function Error({
  error,
  retry
}: {
  error: Error & { digest?: string }
  retry: () => void
}) {
  useEffect(() => {
    handleBoundaryError(error, 'error')
  }, [error])

  // Wrap in <main> for the page landmark: this root boundary renders inside the
  // root layout (which has no <main>), so there is no nesting risk.
  return (
    <main id={MAIN_CONTENT_ID} className="outline-none">
      <ErrorPage
        code="500"
        meta={errorBoundaryMeta('500', error)}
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
  )
}
