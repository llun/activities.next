import { Metadata } from 'next'

import { BackToHomeButton, ErrorPage } from '@/lib/components/error-page'
import { MAIN_CONTENT_ID } from '@/lib/components/layout/mainContent'
import { getDatabase } from '@/lib/database'
import { getServerAuthSession } from '@/lib/services/auth/getSession'
import { getActorFromSession } from '@/lib/utils/getActorFromSession'

export const metadata: Metadata = {
  title: "We couldn't find that page"
}

// A notFound() under this group renders here, in the group layout's children
// slot. Signed in, that slot is inside the app shell's <main>, so the page
// adds no landmark of its own (the root not-found's <main> would nest a second
// one there). Signed out, the group layout draws no chrome and the sub-layout
// that would have (PublicShell) is replaced along with the page, so this page
// is the only main, as the root not-found is for an unmatched URL.
export default async function NotFound() {
  const database = getDatabase()
  const actor = database
    ? await getActorFromSession(database, await getServerAuthSession())
    : null

  if (actor) {
    return (
      <div data-page-slot="whole">
        <ErrorPage
          code="404"
          fillViewport={false}
          actions={<BackToHomeButton />}
        />
      </div>
    )
  }
  return (
    <main id={MAIN_CONTENT_ID} className="outline-none">
      <ErrorPage code="404" actions={<BackToHomeButton />} />
    </main>
  )
}
