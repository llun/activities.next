import { FC } from 'react'

import { BlueskyMark } from '@/lib/components/bluesky-mark'
import { cn } from '@/lib/utils'
import { BLUESKY_DOMAIN } from '@/lib/utils/blueskyId'

interface Props {
  /** The full handle, with or without its leading `@`: `name@domain`. */
  handle: string
  className?: string
}

// The muted handle line under a name in an account row (follow lists, search,
// notifications). A Bluesky account drops the `@bsky.app` its handle carries
// and shows the Bluesky mark instead, as the post header does; any other
// account shows its full `@name@domain`.
export const AccountHandle: FC<Props> = ({ handle, className }) => {
  const bare = handle.replace(/^@/, '')
  const at = bare.lastIndexOf('@')
  const isBluesky =
    at > 0 && bare.slice(at + 1).toLowerCase() === BLUESKY_DOMAIN
  return (
    <span
      className={cn(
        'flex min-w-0 items-center gap-1 text-muted-foreground',
        className
      )}
    >
      {isBluesky ? <BlueskyMark /> : null}
      <span className="truncate">@{isBluesky ? bare.slice(0, at) : bare}</span>
    </span>
  )
}
