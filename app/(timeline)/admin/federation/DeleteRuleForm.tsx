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

// The nearest wildcard rule that could still cover a domain once its own rule
// is gone: rules match the domain itself, then every `*.ancestor` up to `*`,
// never the bare parent. Nothing is broader than `*` itself.
export const coveringWildcard = (domain: string) => {
  if (domain === '*') return null
  const labels = domain.replace(/^\*\./, '').split('.')
  return labels.length > 1 ? `*.${labels.slice(1).join('.')}` : '*'
}

// What deleting the rule changes, for the confirm step. The most specific rule
// for a domain wins, so a wildcard rule may apply once this one is gone: the
// text never promises more than this rule's own effect.
export const describeRuleDelete = ({
  kind,
  domain,
  severity,
  rejectReports,
  federationMode
}: {
  kind: 'block' | 'allow'
  domain: string
  severity?: string
  rejectReports?: boolean
  federationMode?: string
}) => {
  const wildcard = coveringWildcard(domain)
  // Any wider wildcard covers the domain too, not only the nearest one.
  const wildcards = wildcard === '*' ? '*' : `${wildcard} or a wider wildcard`
  if (kind === 'allow') {
    const exceptions = wildcard
      ? `unless it is among the Allowed servers above or an allow for ${wildcards} covers it`
      : 'unless it is among the Allowed servers above'
    return `While the server federates only with allowed domains, it stops federating with this one, ${exceptions}.`
  }
  const effects: string[] = []
  if (severity === 'suspend') {
    effects.push(
      federationMode === 'allowlist'
        ? 'This server federates with it again only if it is allowed.'
        : 'This server federates with it again.'
    )
  } else if (severity === 'silence') {
    effects.push('Its posts show in search again.')
  }
  if (rejectReports) effects.push('Its reports reach you again.')
  if (effects.length === 0) effects.push('The block and its note are removed.')
  if (wildcard) {
    effects.push(
      `If a block for ${wildcards} covers it, that block applies instead.`
    )
  }
  return effects.join(' ')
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
        description={describeRuleDelete({
          kind,
          domain,
          severity,
          rejectReports,
          federationMode
        })}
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
