'use client'

import { SquarePen } from 'lucide-react'
import { FC } from 'react'

import { Button } from '@/lib/components/ui/button'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from '@/lib/components/ui/tooltip'
import { cn } from '@/lib/utils'

import { useNewPost } from './NewPostContext'

interface Props {
  /**
   * `sidebar`: the 40px keycap at the right of the `xl` sidebar's logo row.
   * `rail`: the 44px keycap under the logo of the `md` icon rail.
   */
  variant: 'sidebar' | 'rail'
}

/**
 * The orange New post pencil keycap of the desktop sidebar and the tablet
 * icon rail, named by its tooltip. It stays small so it does not compete with
 * Timeline's own composer. Renders nothing outside a signed-in `(timeline)`
 * page.
 */
export const NewPostButton: FC<Props> = ({ variant }) => {
  const newPost = useNewPost()
  if (!newPost) return null

  const isRail = variant === 'rail'
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon-lg"
          aria-label="New post"
          aria-keyshortcuts="n"
          onClick={newPost.openNewPost}
          className={cn(
            "shrink-0 [&_svg:not([class*='size-'])]:size-5",
            isRail && 'mb-2 size-11'
          )}
        >
          <SquarePen aria-hidden="true" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side={isRail ? 'right' : 'bottom'}>
        New post (N)
      </TooltipContent>
    </Tooltip>
  )
}
