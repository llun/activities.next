import { Rss } from 'lucide-react'
import { FC } from 'react'

import { Button } from '@/lib/components/ui/button'

interface Props {
  /** The feed, absolute on the domain it belongs to. */
  href: string
  /** Names the feed when the page has more than one. */
  label?: string
  /** The size of the controls beside it. */
  size?: 'icon' | 'icon-sm'
}

/**
 * A page's link to its RSS feed: an outline icon button beside the header's
 * other controls, the same height as they are. A plain link, so a feed reader
 * extension or the browser's own handler can take it.
 */
export const RssLink: FC<Props> = ({
  href,
  label = 'RSS feed',
  size = 'icon'
}) => (
  <Button variant="outline" size={size} asChild className="shrink-0">
    <a href={href} type="application/rss+xml" aria-label={label} title={label}>
      <Rss aria-hidden="true" />
    </a>
  </Button>
)
