'use client'

import { Loader2, Trash2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { useFormStatus } from 'react-dom'

import { Button } from '@/lib/components/ui/button'
import { ConfirmDialog } from '@/lib/components/ui/confirm-dialog'

interface Props {
  /** The server action that deletes the rule, given its `id`. */
  action: (formData: FormData) => Promise<void>
  id: string
  domain: string
  kind: 'block' | 'allow'
  /** A block's severity: only Suspend changes federation. */
  severity?: string
}

// What deleting the rule changes, for the confirm step.
export const describeRuleDelete = (
  kind: 'block' | 'allow',
  severity?: string
) => {
  if (kind === 'allow') {
    return 'While the server federates only with allowed domains, it stops federating with this one.'
  }
  if (severity === 'suspend') {
    return 'This server federates with it again under the server’s federation mode.'
  }
  return 'Only its note is removed: Silence and Noop never stopped federation.'
}

const DeleteButton = ({
  label,
  onClick
}: {
  label: string
  onClick: () => void
}) => {
  const { pending } = useFormStatus()
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={label}
      aria-busy={pending || undefined}
      aria-disabled={pending || undefined}
      onClick={() => {
        if (!pending) onClick()
      }}
    >
      {pending ? (
        <Loader2 className="animate-spin" aria-hidden="true" />
      ) : (
        <Trash2 aria-hidden="true" />
      )}
    </Button>
  )
}

// A domain block or allow's delete button: it asks first, then posts the row's
// form to the server action.
export const DeleteRuleForm = ({
  action,
  id,
  domain,
  kind,
  severity
}: Props) => {
  const formRef = useRef<HTMLFormElement>(null)
  const [open, setOpen] = useState(false)
  return (
    <form ref={formRef} action={action}>
      <input type="hidden" name="id" value={id} />
      <DeleteButton
        label={`Delete ${kind} for ${domain}`}
        onClick={() => setOpen(true)}
      />
      <ConfirmDialog
        open={open}
        title={`Delete the ${kind} for ${domain}?`}
        description={describeRuleDelete(kind, severity)}
        confirmLabel={`Delete ${kind}`}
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
