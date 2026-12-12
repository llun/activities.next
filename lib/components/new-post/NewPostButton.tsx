'use client'

import { SquarePen } from 'lucide-react'
import { FC } from 'react'

import { Button } from '@/lib/components/ui/button'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from '@/lib/components/ui/tooltip'

import { useNewPost } from './NewPostContext'

interface Props {
  /** `sidebar`: the full-width button under the logo. `rail`: the icon. */
  variant: 'sidebar' | 'rail'
}

/**
 * The orange New post keycap under the logo of the desktop sidebar and the
 * tablet icon rail. Renders nothing outside a signed-in `(timeline)` page.
 */
export const NewPostButton: FC<Props> = ({ variant }) => {
  const newPost = useNewPost()
  if (!newPost) return null

  if (variant === 'rail') {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            size="icon-lg"
            aria-label="New post"
            aria-keyshortcuts="n"
            onClick={newPost.openNewPost}
            className="mb-2 size-11 [&_svg:not([class*='size-'])]:size-5"
          >
            <SquarePen aria-hidden="true" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="right">New post (N)</TooltipContent>
      </Tooltip>
    )
  }

  return (
    <div className="px-3 pb-4">
      <Button
        type="button"
        size="lg"
        aria-keyshortcuts="n"
        title="New post (N)"
        onClick={newPost.openNewPost}
        className="w-full font-semibold"
      >
        <SquarePen aria-hidden="true" />
        New post
      </Button>
    </div>
  )
}
