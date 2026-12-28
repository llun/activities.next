'use client'

import { FC, FormEvent, ReactNode, useState } from 'react'

import { AuthCardActions, AuthCardBody } from '@/app/(nosidebar)/AuthCard'
import { requestConfirmationEmail } from '@/lib/client'
import { Alert } from '@/lib/components/surface/Alert'
import { FormRow } from '@/lib/components/surface/FormRow'
import { Button } from '@/lib/components/ui/button'
import { Input } from '@/lib/components/ui/input'

interface Props {
  /** The muted line under the button ("Already confirmed? Sign in"). */
  footer?: ReactNode
  /** The page the new link comes back to (see `getReturnPath`). */
  returnPath?: string
}

// Asks for the confirmation email again. The server answers the same for any
// address, so the success message says "if".
export const ResendConfirmationForm: FC<Props> = ({ footer, returnPath }) => {
  const [email, setEmail] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [isSending, setIsSending] = useState(false)

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (isSending) return
    setError('')
    setMessage('')
    setIsSending(true)
    try {
      const result = await requestConfirmationEmail({
        email,
        redirectBack: returnPath
      })
      setMessage(result.message)
    } catch (caught) {
      setError(
        caught instanceof Error && caught.message
          ? caught.message
          : "Couldn't send the email"
      )
    } finally {
      setIsSending(false)
    }
  }

  return (
    // method="post" keeps the address out of the URL if the form is ever
    // submitted natively (the input has no `name`, so nothing is sent).
    <form onSubmit={handleSubmit} method="post">
      <AuthCardBody>
        <FormRow stacked className="p-0" label="Email" htmlFor="email">
          <Input
            id="email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />
        </FormRow>
        {/* Sending needs the page's script: the proxy refuses a bare POST to
            a page. */}
        <noscript>
          <p className="text-muted-foreground text-sm">
            Turn on JavaScript in your browser to send the email again.
          </p>
        </noscript>
        {error ? <Alert title={error} /> : null}
        {message ? (
          <Alert tone="success" title="Check your email">
            {message}
          </Alert>
        ) : null}
      </AuthCardBody>
      <AuthCardActions>
        <Button type="submit" className="w-full" disabled={isSending}>
          {isSending ? 'Sending…' : 'Send confirmation email'}
        </Button>
        {footer}
      </AuthCardActions>
    </form>
  )
}
