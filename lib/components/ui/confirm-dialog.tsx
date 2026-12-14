'use client'

import { Loader2 } from 'lucide-react'
import {
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState
} from 'react'

import { Alert } from '@/lib/components/surface/Alert'
import { Button } from '@/lib/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/lib/components/ui/dialog'

export interface ConfirmDialogProps {
  open: boolean
  /** Names the thing: "Delete filter “Spoilers”?" */
  title: ReactNode
  /** One sentence of consequence: "Posts it hides show again." */
  description?: ReactNode
  /** The confirm button's verb: "Delete filter". */
  confirmLabel: string
  cancelLabel?: string
  /** Styles the confirm button for something that can't be undone. */
  destructive?: boolean
  /** Keeps the confirm button disabled (a handle that has not been typed). */
  confirmDisabled?: boolean
  /** Title of the error `Alert` when `onConfirm` throws ("Couldn’t delete filter"). */
  errorTitle?: string
  /** Extra content between the description and the buttons. */
  children?: ReactNode
  /** The person dismissed the dialog: Cancel, Escape or a click outside. */
  onCancel: () => void
  /**
   * The person confirmed. A returned promise keeps the dialog open with the
   * confirm button busy until it settles: the caller closes the dialog when it
   * resolves, and a rejection shows its message as an `Alert` in the dialog.
   */
  onConfirm: () => void | Promise<unknown>
  /**
   * Where focus goes when the dialog closes. By default it returns to the
   * element that had it when the dialog opened (the trigger); pass this when
   * that element is gone, such as a dropdown menu row.
   */
  returnFocusRef?: RefObject<HTMLElement | null>
}

const errorMessage = (error: unknown) =>
  error instanceof Error && error.message
    ? error.message
    : 'Something went wrong. Try again.'

const TABBABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * The page's controls after `opener` (nearest first), then those before it
 * (nearest first), leaving out any open dialog's.
 */
const focusFallbacks = (opener: HTMLElement) => {
  const controls = Array.from(
    document.querySelectorAll<HTMLElement>(TABBABLE)
  ).filter(
    (element) => element !== opener && !element.closest('[role="dialog"]')
  )
  const after = controls.filter(
    (element) =>
      opener.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING
  )
  const before = controls
    .filter(
      (element) =>
        opener.compareDocumentPosition(element) &
        Node.DOCUMENT_POSITION_PRECEDING
    )
    .reverse()
  return [...after, ...before]
}

/**
 * The kit's yes/no question before a destructive or hard-to-undo action:
 * a title naming the thing, one sentence of consequence, Cancel and a confirm
 * button with a verb. 440px wide like every shared `Dialog`.
 */
export const ConfirmDialog = ({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  destructive = false,
  confirmDisabled = false,
  errorTitle,
  children,
  onCancel,
  onConfirm,
  returnFocusRef
}: ConfirmDialogProps) => {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The element that had focus when the dialog opened (its trigger). Radix
  // only returns focus to a `DialogTrigger`, and these dialogs open from
  // state. A layout effect runs before the dialog's focus scope moves focus.
  const openerRef = useRef<HTMLElement | null>(null)
  // Where focus goes if the confirmed action removes the opener (a deleted
  // row's button): the nearest control after it, else before it.
  const fallbacksRef = useRef<HTMLElement[]>([])
  useLayoutEffect(() => {
    if (open && document.activeElement instanceof HTMLElement) {
      openerRef.current = document.activeElement
      fallbacksRef.current = focusFallbacks(document.activeElement)
    }
  }, [open])

  // Each opening starts clean. Reset while rendering the opening, not in an
  // effect, so a reopened dialog never paints the last error first.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setPending(false)
      setError(null)
    }
  }

  const runConfirm = async () => {
    // Closed but still on screen for its exit animation: a second press must
    // not run the action again.
    if (pending || !open) return
    setError(null)
    let result: void | Promise<unknown>
    try {
      result = onConfirm()
    } catch (cause) {
      setError(errorMessage(cause))
      return
    }
    if (!(result instanceof Promise)) return
    setPending(true)
    try {
      await result
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onCancel()
      }}
    >
      <DialogContent
        showCloseButton={false}
        {...(description ? {} : { 'aria-describedby': undefined })}
        className="motion-reduce:animate-none"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          const opener = openerRef.current
          const target =
            returnFocusRef?.current ??
            (opener?.isConnected
              ? opener
              : fallbacksRef.current.find((element) => element.isConnected))
          target?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? (
            <DialogDescription>{description}</DialogDescription>
          ) : null}
        </DialogHeader>
        {children}
        {error ? (
          <Alert title={errorTitle ?? `Couldn’t ${confirmLabel.toLowerCase()}`}>
            {error}
          </Alert>
        ) : null}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={onCancel}
          >
            {cancelLabel}
          </Button>
          <Button
            type="button"
            variant={destructive ? 'destructive' : 'default'}
            disabled={confirmDisabled}
            aria-disabled={pending || undefined}
            aria-busy={pending || undefined}
            onClick={() => void runConfirm()}
          >
            {pending ? (
              <Loader2 className="animate-spin" aria-hidden="true" />
            ) : null}
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
