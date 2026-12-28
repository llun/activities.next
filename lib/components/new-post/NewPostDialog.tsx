'use client'

import { X } from 'lucide-react'
import { FC, useCallback, useState } from 'react'
import { createPortal } from 'react-dom'

import { PostBox } from '@/lib/components/post-box/post-box'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle
} from '@/lib/components/ui/dialog'
import type { ActorProfile } from '@/lib/types/domain/actor'
import type { Status } from '@/lib/types/domain/status'

export interface NewPostDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  host: string
  profile: ActorProfile
  isMediaUploadEnabled: boolean
  /** The post was created: the dialog has nothing left to show. */
  onPosted: (status: Status) => void
  /** Puts focus back where it was before New post opened. */
  onCloseAutoFocus: () => void
}

const noop = () => {}

/**
 * The New post composer, opened from anywhere but Timeline: a dialog from
 * `md` up, a full-screen sheet on phones.
 *
 * The composer is rendered once, into a node of its own that moves into the
 * dialog each time it opens. Closing the dialog therefore unmounts nothing:
 * what was written stays in the composer (and keeps autosaving to Drafts)
 * until it is posted or cleared, so the next New post continues it.
 */
export const NewPostDialog: FC<NewPostDialogProps> = ({
  open,
  onOpenChange,
  host,
  profile,
  isMediaUploadEnabled,
  onPosted,
  onCloseAutoFocus
}) => {
  const [node] = useState(() =>
    typeof document === 'undefined' ? null : document.createElement('div')
  )
  const attach = useCallback(
    (slot: HTMLDivElement | null) => {
      if (slot && node && node.parentNode !== slot) slot.appendChild(node)
    },
    [node]
  )
  const close = useCallback(() => onOpenChange(false), [onOpenChange])

  return (
    <>
      {node
        ? createPortal(
            <PostBox
              host={host}
              profile={profile}
              isMediaUploadEnabled={isMediaUploadEnabled}
              onDiscardReply={noop}
              onDiscardQuote={noop}
              onDiscardEdit={noop}
              onPostCreated={onPosted}
              onPostUpdated={noop}
              onHandedOff={close}
              isVisible={open}
            />,
            node
          )
        : null}
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          data-new-post-dialog=""
          className="flex flex-col gap-0 p-0 sm:max-w-[640px] max-md:inset-0 max-md:h-dvh max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:border-0 max-md:pt-[env(safe-area-inset-top,0px)] max-md:pb-[env(safe-area-inset-bottom,0px)] max-md:data-[state=open]:slide-in-from-bottom-4 max-md:data-[state=open]:animation-duration-(--motion-slow) md:top-[12vh] md:max-h-[76vh] md:translate-y-0"
          showCloseButton={false}
          onOpenAutoFocus={(event) => {
            const field = node?.querySelector('textarea')
            if (!field) return
            event.preventDefault()
            field.focus({ preventScroll: true })
            const end = field.value.length
            field.setSelectionRange(end, end)
          }}
          onCloseAutoFocus={(event) => {
            // No DialogTrigger to return to: the provider knows the opener.
            event.preventDefault()
            onCloseAutoFocus()
          }}
        >
          {/* Phone: Close then the title, like the compact bar's menu button
              and title. From md: the title, with Close at the far end. */}
          <div className="flex min-h-14 shrink-0 items-center gap-1 border-b pr-4 pl-2 md:min-h-0 md:flex-row-reverse md:justify-between md:border-b-0 md:px-5 md:pt-4 md:pb-1">
            <DialogClose
              aria-label="Close"
              className="flex size-11 shrink-0 items-center justify-center rounded-sm text-foreground hover:bg-muted focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring md:-mr-2 md:size-9 md:text-muted-foreground md:hover:text-foreground"
            >
              <X className="size-5 md:size-4" />
            </DialogClose>
            <DialogTitle className="text-lg font-semibold">
              New post
            </DialogTitle>
            <DialogDescription className="sr-only">
              Closing keeps what you wrote for the next New post. It is also
              saved in Drafts.
            </DialogDescription>
          </div>
          <div ref={attach} className="min-h-0 flex-1 overflow-y-auto p-4" />
        </DialogContent>
      </Dialog>
    </>
  )
}
