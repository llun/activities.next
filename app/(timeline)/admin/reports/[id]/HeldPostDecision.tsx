'use client'

import { useState } from 'react'

import {
  HeldPostBody,
  heldPostAudience
} from '@/lib/components/drafts/HeldPostBody'
import { FormattedTime } from '@/lib/components/formatted-time'
import { Button } from '@/lib/components/ui/button'
import type { HeldPost } from '@/lib/types/mastodon/heldPost'

const STATES: Record<HeldPost['state'], string> = {
  waiting: 'The checks could not be made yet and are tried again.',
  held: 'Only its author can see it until you decide.',
  released: 'It was published by a moderator and goes out now.',
  published: 'It is published.',
  failed:
    'It could not be published any more, for example because the post it replies to is gone.',
  upheld: 'A moderator decided not to publish it.'
}

interface Props {
  post: HeldPost
  busy: boolean
  onRelease: () => void
  onUphold: () => void
}

/** A post that a check kept back, with the moderator's two answers. */
export const HeldPostDecision = ({
  post,
  busy,
  onRelease,
  onUphold
}: Props) => {
  // A post can be here for pictures nobody wants to come across by accident.
  const [showsMedia, setShowsMedia] = useState(false)
  const pictures = post.media_attachments.length
  const canUphold = post.state === 'held' || post.state === 'waiting'
  const canRelease = canUphold || post.state === 'upheld'
  const audience = heldPostAudience(post)

  return (
    <>
      <div className="space-y-1 text-sm">
        <p className="font-medium">{STATES[post.state]}</p>
        <p className="text-muted-foreground break-words">
          {post.reasons.length > 0
            ? `Reason: ${post.reasons.join(', ')}. `
            : null}
          Written <FormattedTime value={post.created_at} format="dateTime" />
          {audience ? `, ${audience}` : null}.
        </p>
      </div>
      <HeldPostBody
        post={showsMedia ? post : { ...post, media_attachments: [] }}
      />
      {pictures > 0 && !showsMedia ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setShowsMedia(true)}
        >
          Show {pictures} attachment{pictures === 1 ? '' : 's'}
        </Button>
      ) : null}
      {post.appeal ? (
        <p className="text-sm break-words whitespace-pre-wrap">
          <span className="font-medium">Note from the author:</span>{' '}
          {post.appeal.text}
        </p>
      ) : null}
      {canRelease ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" disabled={busy} onClick={onRelease}>
            Publish
          </Button>
          {canUphold ? (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onUphold}
            >
              Don&apos;t publish
            </Button>
          ) : null}
        </div>
      ) : null}
    </>
  )
}
