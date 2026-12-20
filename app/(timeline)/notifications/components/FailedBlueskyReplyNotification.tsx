'use client'

import { FC } from 'react'

import type { FailedBlueskyReply } from '@/app/(timeline)/notifications/failedBlueskyReply'
import { Button } from '@/lib/components/ui/button'
import { useCopyToClipboard } from '@/lib/hooks/useCopyToClipboard'

interface Props {
  reply?: FailedBlueskyReply
}

// The row's verb: a quote that replied to nothing is called a quote.
export const failedBlueskyWriteVerb = (
  reply: FailedBlueskyReply | undefined,
  replyVerb: string
) =>
  reply?.kind === 'quote' ? 'Your quote was not posted to Bluesky' : replyVerb

// The body of a `bluesky_reply_failed` row: why Bluesky did not take the reply
// and the reply's own text, which is gone from the thread, with a Copy text
// action so it can be posted again. The row itself opens the post it answered.
export const FailedBlueskyReplyNotification: FC<Props> = ({ reply }) => {
  const { copied, copy } = useCopyToClipboard()
  if (!reply) {
    return (
      <p className="mt-1.5 text-sm text-muted-foreground">
        The text of this reply is no longer available.
      </p>
    )
  }
  return (
    <div className="mt-2 space-y-2">
      {reply.reason && (
        <p className="text-sm text-muted-foreground">{reply.reason}</p>
      )}
      {reply.text.trim() ? (
        <>
          <blockquote className="line-clamp-6 whitespace-pre-wrap break-words rounded-lg border bg-muted/40 p-2.5 text-sm leading-snug text-foreground">
            {reply.text}
          </blockquote>
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto p-0 text-sm"
            onClick={() => void copy(reply.text)}
          >
            {copied ? 'Copied' : 'Copy text'}
          </Button>
        </>
      ) : (
        // A reply may be images alone: there is no text to quote or copy.
        <p className="text-sm text-muted-foreground">
          {reply.kind === 'quote'
            ? 'This quote had images and no text.'
            : 'This reply had images and no text.'}
        </p>
      )}
    </div>
  )
}
