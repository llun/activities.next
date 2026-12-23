'use client'

import { formatDistance } from 'date-fns/formatDistance'
import { Check, Clock, Copy, MessageSquare, Trash2 } from 'lucide-react'
import { FC, FormEvent, useId, useState } from 'react'

import { appealHeldPost, deleteHeldPost } from '@/lib/client/heldPosts'
import {
  HeldPostBody,
  heldPostAudience
} from '@/lib/components/drafts/HeldPostBody'
import { Button } from '@/lib/components/ui/button'
import { ConfirmDialog } from '@/lib/components/ui/confirm-dialog'
import { Label } from '@/lib/components/ui/label'
import { Textarea } from '@/lib/components/ui/textarea'
import { useCopyToClipboard } from '@/lib/hooks/useCopyToClipboard'
import type { HeldPost } from '@/lib/types/mastodon/heldPost'

/** The most characters the appeal endpoint takes. */
const MAX_NOTE_CHARS = 1_000

const TITLES: Record<HeldPost['state'], string> = {
  waiting: 'This post is still being checked',
  held: 'A moderator has to look at this post',
  upheld: 'A moderator decided not to publish this post',
  failed: 'This post could not be published',
  released: 'This post is about to go out',
  published: 'This post is out'
}

interface Props {
  post: HeldPost
  currentTime: number
  /** Something changed on the server: read the posts again. */
  onChanged: () => void
  /** A failure for the list to show above its box, or null once it worked. */
  onError: (message: string | null) => void
}

/** One post of the author's that a check kept back. */
export const HeldPostRow: FC<Props> = ({
  post,
  currentTime,
  onChanged,
  onError
}) => {
  const [writingNote, setWritingNote] = useState(false)
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const { copied, copy } = useCopyToClipboard()
  const noteId = useId()
  const isLost = post.state === 'failed' || post.state === 'upheld'

  const written = [
    `Written ${formatDistance(Date.parse(post.created_at), currentTime)} ago`,
    heldPostAudience(post)
  ]
    .filter(Boolean)
    .join(', ')
  const reason =
    post.reasons.length > 0 && post.state !== 'failed'
      ? `Reason: ${post.reasons.join(', ')}. `
      : ''

  const onSendNote = async (event: FormEvent) => {
    event.preventDefault()
    if (!note.trim() || sending) return
    setSending(true)
    try {
      await appealHeldPost(post.id, note.trim())
      setWritingNote(false)
      onError(null)
      onChanged()
    } catch (error) {
      onError((error as Error).message)
    } finally {
      setSending(false)
    }
  }

  return (
    <div data-slot="held-post-row" className="space-y-2">
      <div className="flex items-start gap-2">
        <Clock
          aria-hidden
          className="text-muted-foreground mt-0.5 size-4 shrink-0"
        />
        <div className="min-w-0">
          <p className="text-sm font-medium">{TITLES[post.state]}</p>
          <p className="text-muted-foreground text-sm break-words">
            {reason}
            {written}.
          </p>
        </div>
      </div>

      <HeldPostBody post={post} />

      {post.appeal ? (
        <p className="text-muted-foreground text-sm break-words whitespace-pre-wrap">
          Your note: {post.appeal.text}
        </p>
      ) : null}

      {writingNote ? (
        <form
          onSubmit={(event) => void onSendNote(event)}
          className="space-y-2"
        >
          <Label htmlFor={noteId}>Note for the moderator</Label>
          <Textarea
            id={noteId}
            value={note}
            maxLength={MAX_NOTE_CHARS}
            autoFocus
            disabled={sending}
            onChange={(event) => setNote(event.target.value)}
          />
          <p className="text-muted-foreground text-xs">
            Say why this post should go out. You can send one note.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" disabled={!note.trim() || sending}>
              Send note
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={sending}
              onClick={() => setWritingNote(false)}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {post.can_appeal ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setWritingNote(true)}
            >
              <MessageSquare aria-hidden />
              {post.state === 'upheld'
                ? 'Ask for another look'
                : 'Add a note for the moderator'}
            </Button>
          ) : null}
          {isLost && post.text ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void copy(post.text)}
            >
              {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
              {copied ? 'Copied' : 'Copy'}
            </Button>
          ) : null}
          {post.can_delete ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setConfirmingDelete(true)}
            >
              <Trash2 aria-hidden />
              Delete
            </Button>
          ) : null}
        </div>
      )}

      <ConfirmDialog
        open={confirmingDelete}
        title="Delete this post?"
        description="It is not published, and nobody can look at it any more."
        cancelLabel="Keep post"
        confirmLabel="Delete"
        errorTitle="Couldn't delete the post"
        destructive
        onCancel={() => setConfirmingDelete(false)}
        onConfirm={async () => {
          await deleteHeldPost(post.id)
          setConfirmingDelete(false)
          onChanged()
        }}
      />
    </div>
  )
}
