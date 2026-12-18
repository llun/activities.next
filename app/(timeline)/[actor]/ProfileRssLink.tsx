import { Rss } from 'lucide-react'
import { FC } from 'react'

import { Button } from '@/lib/components/ui/button'

interface Props {
  /** The profile's feed, absolute on the actor's own domain. */
  href: string
}

/**
 * The profile header's link to its RSS feed, for every visitor, signed in or
 * not: an outline icon button beside the Follow/Edit controls, the same
 * height as they are. A plain link, so a feed reader extension or the
 * browser's own handler can take it.
 */
export const ProfileRssLink: FC<Props> = ({ href }) => (
  <Button variant="outline" size="icon" asChild className="shrink-0">
    <a
      href={href}
      type="application/rss+xml"
      aria-label="RSS feed"
      title="RSS feed"
    >
      <Rss aria-hidden="true" />
    </a>
  </Button>
)
