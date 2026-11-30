import { Cloud } from 'lucide-react'

import { cn } from '@/lib/utils'

/**
 * The Bluesky network mark: a small cloud before a short handle, in place of a
 * "Bluesky" chip. Its `title` and hidden text name the network to a reader.
 */
export const BlueskyMark = ({ className }: { className?: string }) => (
  <span
    title="Bluesky"
    className={cn(
      'inline-flex shrink-0 items-center text-muted-foreground',
      className
    )}
  >
    <Cloud className="size-3.5" aria-hidden="true" />
    <span className="sr-only">Bluesky</span>
  </span>
)
