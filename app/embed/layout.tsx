import { Metadata } from 'next'
import { FC, ReactNode } from 'react'

import { MAIN_CONTENT_ID } from '@/lib/components/layout/mainContent'

// Chrome-less, full-viewport shell for embeddable widgets. It sits directly
// under the root layout (which only renders <html>/<body>), so it inherits none
// of the app navigation. Public embeds are not search-indexed.
export const metadata: Metadata = {
  robots: { index: false, follow: false }
}

interface EmbedLayoutProps {
  children: ReactNode
}

const EmbedLayout: FC<EmbedLayoutProps> = ({ children }) => (
  <main
    id={MAIN_CONTENT_ID}
    className="h-dvh w-full overflow-hidden bg-background outline-none"
  >
    {children}
  </main>
)

export default EmbedLayout
