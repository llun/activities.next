import { EyeOff } from 'lucide-react'
import { FC } from 'react'

import { cn } from '@/lib/utils'

interface Props {
  isReply: boolean
  className?: string
}

// What a thread shows in place of a post this viewer's Bluesky label settings
// hide: one muted row, with no author, content or actions.
export const HiddenPostRow: FC<Props> = ({ isReply, className }) => (
  <div
    data-hidden-post=""
    className={cn(
      'flex items-center gap-2 rounded-md border border-border/70 bg-muted/30 px-3 py-2 text-sm text-muted-foreground',
      className
    )}
  >
    <EyeOff className="size-4 shrink-0" aria-hidden="true" />
    <span>{isReply ? 'Reply' : 'Post'} hidden by your Bluesky settings</span>
  </div>
)
