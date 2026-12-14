'use client'

import { Loader2, Trash2 } from 'lucide-react'
import { type ComponentProps, type ReactNode, useRef, useState } from 'react'
import { useFormStatus } from 'react-dom'

import {
  removeRelayAction,
  subscribeRelayAction,
  unsubscribeRelayAction
} from '@/app/(timeline)/admin/relays/actions'
import { Button } from '@/lib/components/ui/button'
import { ConfirmDialog } from '@/lib/components/ui/confirm-dialog'

type FormAction = (formData: FormData) => Promise<void>

interface PendingButtonProps extends Omit<
  ComponentProps<typeof Button>,
  'children'
> {
  icon?: ReactNode
  children?: ReactNode
}

// A row button that shows its form is posting: a spinner in place of its icon,
// busy and inert (`aria-disabled`, so focus stays on it) until the action's
// redirect reloads the list. Subscribing and unsubscribing reach the relay over
// the network and can take a few seconds.
const PendingButton = ({
  icon,
  children,
  onClick,
  ...props
}: PendingButtonProps) => {
  const { pending } = useFormStatus()
  return (
    <Button
      {...props}
      aria-busy={pending || undefined}
      aria-disabled={pending || undefined}
      onClick={(event) => {
        if (pending) {
          event.preventDefault()
          return
        }
        onClick?.(event)
      }}
    >
      {pending ? <Loader2 className="animate-spin" aria-hidden="true" /> : icon}
      {children}
    </Button>
  )
}

interface ConfirmedFormProps {
  action: FormAction
  relayId: string
  title: string
  description: string
  confirmLabel: string
  trigger: Omit<PendingButtonProps, 'type' | 'onClick'>
}

// A row form whose button asks first: the dialog gates the submit, and the
// form itself still posts the server action, so its pending state shows on
// the row's button.
const ConfirmedForm = ({
  action,
  relayId,
  title,
  description,
  confirmLabel,
  trigger
}: ConfirmedFormProps) => {
  const formRef = useRef<HTMLFormElement>(null)
  const [open, setOpen] = useState(false)
  return (
    <form ref={formRef} action={action}>
      <input type="hidden" name="id" value={relayId} />
      <PendingButton {...trigger} type="button" onClick={() => setOpen(true)} />
      <ConfirmDialog
        open={open}
        title={title}
        description={description}
        confirmLabel={confirmLabel}
        destructive
        onCancel={() => setOpen(false)}
        onConfirm={() => {
          setOpen(false)
          formRef.current?.requestSubmit()
        }}
      />
    </form>
  )
}

interface Props {
  relayId: string
  inboxUrl: string
  canSubscribe: boolean
}

export const RelayActions = ({ relayId, inboxUrl, canSubscribe }: Props) => (
  <div className="flex shrink-0 items-center gap-2">
    {canSubscribe ? (
      <form action={subscribeRelayAction}>
        <input type="hidden" name="id" value={relayId} />
        <PendingButton type="submit" variant="outline" size="sm">
          Subscribe
        </PendingButton>
      </form>
    ) : (
      <ConfirmedForm
        action={unsubscribeRelayAction}
        relayId={relayId}
        title={`Unsubscribe from ${inboxUrl}?`}
        description="Your public posts stop going to this relay, and its posts stop coming in. You can subscribe again later."
        confirmLabel="Unsubscribe"
        trigger={{ variant: 'outline', size: 'sm', children: 'Unsubscribe' }}
      />
    )}
    <ConfirmedForm
      action={removeRelayAction}
      relayId={relayId}
      title={`Remove relay ${inboxUrl}?`}
      description="The relay is unsubscribed and taken off this list."
      confirmLabel="Remove relay"
      trigger={{
        variant: 'ghost',
        size: 'icon',
        'aria-label': `Remove relay ${inboxUrl}`,
        icon: <Trash2 aria-hidden="true" />
      }}
    />
  </div>
)
