import { ChevronRight } from 'lucide-react'
import Link from 'next/link'
import { FC, HTMLAttributes, ReactNode } from 'react'

import { cn } from '@/lib/utils'

import { Frame } from './Frame'

/** The standard padding of a list row, shared with `TableFrame`'s first cell. */
export const FRAMED_LIST_ITEM_CLASS = 'px-4 py-3'

interface FramedListProps {
  /** A bar under the rows: a "Show more" control, a count. */
  footer?: ReactNode
  /** The faint `bg-muted/40` panel instead of the page background. */
  muted?: boolean
  className?: string
  /** `FramedListItem`s. */
  children: ReactNode
  'aria-label'?: string
  'aria-labelledby'?: string
}

/**
 * Every list is one frame with hairlines between its rows, never separate
 * cards: the shape Home and the Fitness recent activities already have.
 */
export const FramedList: FC<FramedListProps> = ({
  footer,
  muted,
  className,
  children,
  ...aria
}) => (
  <Frame
    footer={footer}
    muted={muted}
    className={cn('overflow-hidden', className)}
  >
    <ul className="divide-y" {...aria}>
      {children}
    </ul>
  </Frame>
)

interface FramedListItemProps {
  /** Turns the whole row into a link with a hover state. */
  href?: string
  /** Passed to the link; `false` for a row repeated per item (see architecture). */
  prefetch?: boolean
  /**
   * With `href`: a trailing chevron, so the row reads as a way in without a
   * hover (a touch screen has none). The content goes in a flex row before it.
   */
  chevron?: boolean
  /** With `href`: handlers for the link, such as a chunk preload on hover. */
  linkProps?: Pick<
    HTMLAttributes<HTMLAnchorElement>,
    'onPointerEnter' | 'onPointerDown' | 'onFocus'
  >
  className?: string
  children: ReactNode
}

/** One row of a `FramedList`. */
export const FramedListItem: FC<FramedListItemProps> = ({
  href,
  prefetch,
  chevron = false,
  linkProps,
  className,
  children
}) => (
  <li>
    {href ? (
      <Link
        href={href}
        prefetch={prefetch}
        {...linkProps}
        className={cn(
          'hover:bg-muted focus-visible:ring-ring/50 block outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-inset',
          FRAMED_LIST_ITEM_CLASS,
          chevron && 'flex items-center gap-3',
          !chevron && className
        )}
      >
        {chevron ? (
          <>
            <div className={cn('min-w-0 flex-1', className)}>{children}</div>
            <ChevronRight
              data-slot="row-chevron"
              className="text-muted-foreground size-4 shrink-0"
              aria-hidden="true"
            />
          </>
        ) : (
          children
        )}
      </Link>
    ) : (
      <div className={cn(FRAMED_LIST_ITEM_CLASS, className)}>{children}</div>
    )}
  </li>
)
