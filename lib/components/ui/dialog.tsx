'use client'

import * as DialogPrimitive from '@radix-ui/react-dialog'
import { XIcon } from 'lucide-react'
import * as React from 'react'

import { FOCUS_RING_CLASS } from '@/lib/components/ui/focusRing'
import { useRemovalFade } from '@/lib/components/ui/useRemovalFade'
import { cn } from '@/lib/utils'

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 animation-duration-(--motion-base) ease-(--ease-enter) data-[state=closed]:animation-duration-(--motion-fast) data-[state=closed]:ease-(--ease-exit) fixed inset-0 z-50 bg-black/50',
        className
      )}
      {...props}
    />
  )
}

/**
 * The control a dialog opening now goes back to: what has focus, or for a
 * menu's row, which goes away with its menu, the button that opened the menu.
 */
const findOpener = () => {
  let opener = document.activeElement
  let menu = opener?.closest('[role="menu"]')
  while (menu) {
    opener = document.getElementById(menu.getAttribute('aria-labelledby') ?? '')
    menu = opener?.closest('[role="menu"]')
  }
  return opener
}

/**
 * `DialogPrimitive.Content` that gives keyboard focus back when it closes.
 * Radix only returns focus to a `DialogTrigger`, and most dialogs here open
 * from state, so theirs would drop to the page. A sheet with a look of its own
 * uses this in place of the primitive. An `onCloseAutoFocus` that calls
 * `preventDefault()` places focus itself.
 */
function DialogSurface({
  onCloseAutoFocus,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content>) {
  // The portal mounts this as the dialog opens. Read before the commit: an
  // `autoFocus` field inside takes focus ahead of every effect here.
  const [opener] = React.useState(findOpener)
  return (
    <DialogPrimitive.Content
      onCloseAutoFocus={(event) => {
        onCloseAutoFocus?.(event)
        if (event.defaultPrevented) return
        // Not a control that went away meanwhile, and not when the page has
        // already moved focus somewhere else on purpose.
        if (
          !(opener instanceof HTMLElement) ||
          opener === document.body ||
          !document.activeElement?.contains(opener)
        ) {
          return
        }
        event.preventDefault()
        opener.focus({ preventScroll: true })
      }}
      {...props}
    />
  )
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  ref,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean
}) {
  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay ref={useRemovalFade()} />
      <DialogSurface
        ref={useRemovalFade(ref)}
        data-slot="dialog-content"
        className={cn(
          'bg-background dark:bg-card data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=open]:slide-in-from-bottom-1 animation-duration-(--motion-base) ease-(--ease-enter) data-[state=closed]:animation-duration-(--motion-fast) data-[state=closed]:ease-(--ease-exit) fixed top-[50%] left-[50%] z-50 grid w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 rounded-none border border-overlay-border p-6 outline-none sm:max-w-[440px]',
          className
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            className={cn(
              // A 32px target (44px on touch screens) around the 16px icon,
              // centred where the bare icon used to sit.
              "text-muted-foreground hover:text-foreground hover:bg-accent absolute top-2 right-2 inline-flex size-8 cursor-pointer items-center justify-center rounded-sm transition-colors pointer-coarse:top-1 pointer-coarse:right-1 pointer-coarse:size-11 disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
              FOCUS_RING_CLASS
            )}
          >
            <XIcon />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        )}
      </DialogSurface>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-header"
      className={cn('flex flex-col gap-2 text-center sm:text-left', className)}
      {...props}
    />
  )
}

function DialogFooter({
  className,
  separated = false,
  ...props
}: React.ComponentProps<'div'> & {
  /**
   * The footer of a dialog that holds form fields: a top border running edge
   * to edge of the `p-6` content, with the buttons in the band below it. It
   * adds no margin of its own: the space above the rule is the 16px of the
   * content's `gap-4` (or a form's `space-y-4`), so keep the wrapper above it
   * free of extra bottom padding.
   */
  separated?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        'flex flex-col-reverse gap-2 sm:flex-row sm:justify-end',
        separated && '-mx-6 -mb-6 border-t px-6 py-4',
        className
      )}
      {...props}
    />
  )
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn('text-lg leading-none font-semibold', className)}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn('text-muted-foreground text-sm', className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogSurface,
  DialogTitle,
  DialogTrigger
}
