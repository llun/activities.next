'use client'

import { useRef } from 'react'

import { FOCUS_RING_CLASS } from '@/lib/components/ui/focusRing'
import type { Actor, Status } from '@/lib/types/database'
import type { ActorProfile } from '@/lib/types/domain/actor'
import { cn } from '@/lib/utils'
import { scrollBehavior } from '@/lib/utils/scrollBehavior'

import { Post } from './post'

const ARROW_CLASS = cn(
  'inline-flex items-center justify-center rounded-sm p-1 text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:size-11',
  FOCUS_RING_CLASS
)

export interface BoostCarouselProps {
  statuses: Status[]
  currentActor?: ActorProfile | Actor
  onReply?: (status: Status) => void
  onBoost?: (status: Status) => void
  onLike?: (status: Status) => void
  onBookmark?: (status: Status) => void
  onDelete?: (status: Status) => void
  onOpenStatus?: (status: Status) => void
}

export function BoostCarousel({
  statuses,
  currentActor,
  onReply,
  onBoost,
  onLike,
  onBookmark,
  onDelete,
  onOpenStatus
}: BoostCarouselProps) {
  const scrollRef = useRef<HTMLDivElement>(null)

  if (!statuses || statuses.length === 0) return null

  const handleScroll = (offset: number) => {
    scrollRef.current?.scrollBy({ left: offset, behavior: scrollBehavior() })
  }

  return (
    <div className="relative my-4 max-w-full overflow-hidden rounded-xl border border-border bg-muted/20 p-3">
      <div className="flex items-center justify-between pb-2 mb-2 border-b border-border/50">
        <span className="text-sm font-semibold text-muted-foreground">
          Reposts ({statuses.length})
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label="Previous reposts"
            onClick={() => handleScroll(-300)}
            className={ARROW_CLASS}
          >
            ←
          </button>
          <button
            type="button"
            aria-label="Next reposts"
            onClick={() => handleScroll(300)}
            className={ARROW_CLASS}
          >
            →
          </button>
        </div>
      </div>
      <div
        ref={scrollRef}
        role="region"
        aria-label="Reposts carousel"
        tabIndex={0}
        className={cn(
          'flex gap-3 overflow-x-auto scroll-smooth snap-x snap-mandatory py-1',
          FOCUS_RING_CLASS
        )}
      >
        {statuses.map((status) => (
          <div
            key={status.id}
            data-post-row={status.id}
            className="snap-start shrink-0 w-[280px] sm:w-[320px] rounded-lg border border-border bg-card p-3"
          >
            <Post
              status={status}
              currentActor={currentActor}
              onReply={onReply}
              onBoost={onBoost}
              onLike={onLike}
              onBookmark={onBookmark}
              onDelete={onDelete}
              onOpenStatus={onOpenStatus}
            />
          </div>
        ))}
      </div>
    </div>
  )
}
