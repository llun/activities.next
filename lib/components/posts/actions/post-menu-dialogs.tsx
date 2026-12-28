'use client'

import { Loader2 } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { FC, RefObject, useEffect, useState } from 'react'

import { block, deleteStatus, mute } from '@/lib/client'
import { updateListPlaces } from '@/lib/client/listPlaceChanges'
import {
  BlueskyModerationNote,
  useBlueskyModerationReach
} from '@/lib/components/bluesky/BlueskyModerationNote'
import { Alert } from '@/lib/components/surface/Alert'
import { Button } from '@/lib/components/ui/button'
import { Checkbox } from '@/lib/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/lib/components/ui/dialog'
import { Label } from '@/lib/components/ui/label'
import type { Status, StatusNote, StatusPoll } from '@/lib/types/domain/status'
import type { Relationship as MastodonRelationship } from '@/lib/types/mastodon/account/relationship'

// A dialog opened by a plain button (no DialogTrigger) sends focus back to
// that button when it closes, instead of to the page.
const returnFocusTo = (ref?: RefObject<HTMLElement | null>) =>
  ref
    ? (event: Event) => {
        const element = ref.current
        if (!element?.isConnected) return
        event.preventDefault()
        element.focus()
      }
    : undefined

const errorAlert = (error: string | null) =>
  error ? <Alert title={error} /> : null

interface MuteDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  actorName: string
  targetActorId: string
  onMuted: (relationship: MastodonRelationship) => void
  /** Where focus goes when it closes, for a dialog opened by a plain button. */
  returnFocusRef?: RefObject<HTMLElement | null>
  /** The signed-in actor: says whether a Bluesky account is muted there too. */
  viewerActorId?: string
  /** A Bluesky account's handle, named in that line. */
  targetHandle?: string
}

export const MuteDialog: FC<MuteDialogProps> = ({
  open,
  onOpenChange,
  actorName,
  targetActorId,
  onMuted,
  returnFocusRef,
  viewerActorId,
  targetHandle
}) => {
  const router = useRouter()
  const { reach } = useBlueskyModerationReach(
    targetActorId,
    viewerActorId,
    open
  )
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notifications, setNotifications] = useState(true)

  useEffect(() => {
    if (open) {
      setError(null)
      setNotifications(true)
    }
  }, [open])

  const onMute = async () => {
    setSubmitting(true)
    setError(null)
    try {
      const next = await mute({ targetActorId, notifications })
      if (!next || !next.muting) {
        setError('Failed to mute account. Please try again.')
        return
      }
      onMuted(next)
      onOpenChange(false)
      router.refresh()
    } catch {
      setError('Failed to mute account. Please try again.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (submitting) return
        onOpenChange(next)
      }}
    >
      <DialogContent onCloseAutoFocus={returnFocusTo(returnFocusRef)}>
        <DialogHeader>
          <DialogTitle>Mute {actorName}?</DialogTitle>
          <DialogDescription>
            Posts from this account will be hidden from your timelines. They can
            still see and reply to your posts.
            <BlueskyModerationNote
              action="mute"
              reach={reach}
              targetHandle={targetHandle}
            />
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2">
          <Checkbox
            id="mute-hide-notifications"
            checked={notifications}
            onChange={(e) => setNotifications(e.target.checked)}
          />
          <Label htmlFor="mute-hide-notifications" className="font-normal">
            Also hide notifications from this account
          </Label>
        </div>
        {errorAlert(error)}
        <DialogFooter separated>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={submitting}
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={() => void onMute()}
            disabled={submitting}
          >
            {submitting ? <Loader2 className="animate-spin" /> : null}
            Mute
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

interface BlockDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  actorName: string
  targetActorId: string
  onBlocked: (relationship: MastodonRelationship) => void
  /** Where focus goes when it closes, for a dialog opened by a plain button. */
  returnFocusRef?: RefObject<HTMLElement | null>
  /** The signed-in actor: says whether a Bluesky account is blocked there too. */
  viewerActorId?: string
  /** A Bluesky account's handle, named in that line. */
  targetHandle?: string
}

export const BlockDialog: FC<BlockDialogProps> = ({
  open,
  onOpenChange,
  actorName,
  targetActorId,
  onBlocked,
  returnFocusRef,
  viewerActorId,
  targetHandle
}) => {
  const router = useRouter()
  const { reach } = useBlueskyModerationReach(
    targetActorId,
    viewerActorId,
    open
  )
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (open) setError(null)
  }, [open])

  const onBlock = async () => {
    setSubmitting(true)
    setError(null)
    try {
      const next = await block({ targetActorId })
      if (!next || !next.blocking) {
        setError('Failed to block account. Please try again.')
        return
      }
      onBlocked(next)
      onOpenChange(false)
      router.refresh()
    } catch {
      setError('Failed to block account. Please try again.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (submitting) return
        onOpenChange(next)
      }}
    >
      <DialogContent onCloseAutoFocus={returnFocusTo(returnFocusRef)}>
        <DialogHeader>
          <DialogTitle>Block {actorName}?</DialogTitle>
          <DialogDescription>
            They will not be able to follow you or see your posts, and you will
            not see posts or notifications from them.
            <BlueskyModerationNote
              action="block"
              reach={reach}
              targetHandle={targetHandle}
            />
          </DialogDescription>
        </DialogHeader>
        {errorAlert(error)}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={submitting}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            onClick={() => void onBlock()}
            disabled={submitting}
          >
            {submitting ? <Loader2 className="animate-spin" /> : null}
            Block
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

interface DeleteDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  status: StatusNote | StatusPoll
  onPostDeleted?: (status: Status) => void
}

export const DeleteDialog: FC<DeleteDialogProps> = ({
  open,
  onOpenChange,
  status,
  onPostDeleted
}) => {
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (open) setError(null)
  }, [open])

  const onDelete = async () => {
    setSubmitting(true)
    setError(null)
    let deleted = false
    try {
      deleted = await deleteStatus({ statusId: status.id })
      if (!deleted) {
        setError('Failed to delete post. Please try again.')
      }
    } catch {
      setError('Failed to delete post. Please try again.')
    } finally {
      setSubmitting(false)
    }
    // Run success side-effects outside the try so a throwing onPostDeleted
    // callback can't mislabel a delete that already succeeded.
    if (deleted) {
      updateListPlaces(status.id, null)
      onOpenChange(false)
      onPostDeleted?.(status)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (submitting) return
        onOpenChange(next)
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete this post?</DialogTitle>
          <DialogDescription>
            This can&apos;t be undone. The post will be removed from your
            profile and the timelines of anyone who follows you.
          </DialogDescription>
        </DialogHeader>
        {errorAlert(error)}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={submitting}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            onClick={() => void onDelete()}
            disabled={submitting}
          >
            {submitting ? <Loader2 className="animate-spin" /> : null}
            Delete
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
