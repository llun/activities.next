import { createLucideIcon } from 'lucide-react'

import { cn } from '@/lib/utils'

/**
 * Bluesky's butterfly as an icon of the app's own set (24px grid, 2px stroke),
 * so it takes the same props and classes as any other icon; `fill-current`
 * makes it the solid logo. The outline is the logo path of Bluesky's own app
 * (bluesky-social/social-app, `src/view/icons/Logo.tsx`) scaled to the grid,
 * with each wing starting and ending on the centre seam so that the stroke
 * leaves the seam out.
 */
export const BlueskyIcon = createLucideIcon({
  name: 'bluesky',
  size: 24,
  node: [
    [
      'path',
      {
        d: 'M12 16.354C12 16.248 11.959 16.367 11.872 16.625C11.399 18.017 9.554 23.452 5.333 19.107C3.111 16.82 4.14 14.532 8.185 13.842C5.871 14.237 3.269 13.584 2.556 11.024C2.35 10.288 2 5.753 2 5.141C2 2.072 4.681 3.037 6.335 4.283C8.628 6.01 11.095 9.512 12 11.391',
        key: 'left-wing'
      }
    ],
    [
      'path',
      {
        d: 'M12 16.354C12 16.248 12.041 16.367 12.128 16.625C12.601 18.017 14.446 23.452 18.667 19.107C20.889 16.82 19.86 14.532 15.815 13.842C18.129 14.237 20.731 13.584 21.444 11.024C21.65 10.288 22 5.753 22 5.141C22 2.072 19.319 3.037 17.665 4.283C15.372 6.01 12.905 9.512 12 11.391',
        key: 'right-wing'
      }
    ]
  ]
})

/**
 * The Bluesky network mark: a small butterfly before a short handle, in place
 * of a "Bluesky" chip. Its `title` and hidden text name the network to a
 * reader.
 */
export const BlueskyMark = ({ className }: { className?: string }) => (
  <span
    title="Bluesky"
    className={cn(
      'inline-flex shrink-0 items-center text-muted-foreground',
      className
    )}
  >
    <BlueskyIcon className="size-3.5" aria-hidden="true" />
    <span className="sr-only">Bluesky</span>
  </span>
)
