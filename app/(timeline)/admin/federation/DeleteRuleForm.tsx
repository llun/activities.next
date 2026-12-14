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
  /** A block's severity: Suspend stops federation, Silence hides it from search. */
  severity?: string
  /** Whether a block also drops the domain's reports. */
  rejectReports?: boolean
  /** The server's federation mode: in `allowlist` only allowed domains federate. */
  federationMode?: string
}

// What deleting the rule changes, for the confirm step. The most specific rule
// for a domain wins, so a broader rule (`*.parent`) may apply once this one is
// gone: the text never promises more than this rule's own effect.
export const describeRuleDelete = (
  kind: 'block' | 'allow',
  severity?: string,
  rejectReports?: boolean,
  federationMode?: string
) => {
  if (kind === 'allow') {
    return 'While the server federates only with allowed domains, it stops federating with this one. If a broader allow (such as one for its parent domain) covers it, that allow still applies.'
  }
  const effects: string[] = []
  if (severity === 'suspend') {
    effects.push(
      federationMode === 'allowlist'
        ? 'This server federates with it again only if it is on the allowed list.'
        : 'This server federates with it again.'
    )
  } else if (severity === 'silence') {
    effects.push('Its posts show in search again.')
  }
  if (rejectReports) effects.push('Its reports reach you again.')
  if (effects.length === 0) effects.push('The block and its note are removed.')
  return `${effects.join(' ')} If a broader rule (such as one for its parent domain) covers it, that rule applies instead.`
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
  severity,
  rejectReports,
  federationMode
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
        description={describeRuleDelete(
          kind,
          severity,
          rejectReports,
          federationMode
        )}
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
